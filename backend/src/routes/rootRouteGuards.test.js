const test = require('node:test');
const assert = require('node:assert/strict');
const requireSuperAdmin = require('../middlewares/requireSuperAdmin');
const requireDeveloperSecretAdmin = require('../middlewares/requireDeveloperSecretAdmin');
const systemRoutes = require('./systemRoutes');
const appTransferRoutes = require('./appTransferRoutes');
const platformTransferRoutes = require('./platformTransferRoutes');
const adminThreeMemberApprovalRoutes = require('./adminThreeMemberApprovalRoutes');

/**
 * R0 路由级硬门禁（权限 v3 §5）：
 * - 开发者密钥全部管理 / 明文：直接超管；
 * - 集成密钥创建 / 轮换 / 重新生成 / 明文 / 删除：直接超管（列表 / 启停 / 改名保留现有守卫）；
 * - 备份恢复、平台数据导入导出、应用整包导出 / 导入：直接超管；
 * - 三员关闭 / 恢复备份审批的根确认：直接超管。
 *
 * 通过路由栈断言，防止后续改动把 requireSuperAdmin 从路由上漏掉。
 */

function findLayer(router, method, path) {
  const upper = String(method).toUpperCase();
  return router.stack.find((layer) => layer.path === path && (layer.methods || []).includes(upper));
}

function assertHasMiddleware(router, method, path, middleware, label) {
  const layer = findLayer(router, method, path);
  assert.ok(layer, `${label} 路由应存在: ${method} ${path}`);
  assert.ok(
    layer.stack.some((fn) => fn === middleware),
    `${label} 必须显式挂载 ${middleware.name || '目标'} 中间件`,
  );
}

// --- 开发者密钥 ---------------------------------------------------------------

for (const [method, path] of [
  ['GET', '/api/v1/system/developer-secrets'],
  ['POST', '/api/v1/system/developer-secrets'],
  ['PATCH', '/api/v1/system/developer-secrets/:id'],
  ['DELETE', '/api/v1/system/developer-secrets/:id'],
]) {
  test(`开发者密钥路由 R0：${method} ${path}`, () => {
    assertHasMiddleware(systemRoutes, method, path, requireDeveloperSecretAdmin, '开发者密钥');
  });
}

// --- 集成密钥 ---------------------------------------------------------------

for (const [method, path] of [
  ['POST', '/api/v1/system/integration-keys'],
  ['POST', '/api/v1/system/integration-keys/:id/rotate'],
  ['POST', '/api/v1/system/integration-keys/:id/regenerate'],
  ['GET', '/api/v1/system/integration-keys/:id/secret'],
  ['DELETE', '/api/v1/system/integration-keys/:id'],
]) {
  test(`集成密钥 R0 路由：${method} ${path} 显式 requireSuperAdmin`, () => {
    assertHasMiddleware(systemRoutes, method, path, requireSuperAdmin, '集成密钥 R0');
  });
}

test('集成密钥列表 / 启停 / 改名保留现有守卫（不叠加根门禁，便于后续降级 L1）', () => {
  for (const [method, path] of [
    ['GET', '/api/v1/system/integration-keys'],
    ['GET', '/api/v1/system/integration-keys/:id'],
    ['PUT', '/api/v1/system/integration-keys/:id'],
    ['POST', '/api/v1/system/integration-keys/:id/status'],
  ]) {
    const layer = findLayer(systemRoutes, method, path);
    assert.ok(layer, `路由应存在: ${method} ${path}`);
    assert.equal(layer.stack.includes(requireSuperAdmin), false, `${method} ${path} 本轮不强制根门禁`);
  }
});

// --- 备份恢复 / 平台迁移 / 应用整包 -------------------------------------------

test('备份恢复：POST /api/v1/system/backups/restore 必须直接超管', () => {
  assertHasMiddleware(systemRoutes, 'POST', '/api/v1/system/backups/restore', requireSuperAdmin, '备份恢复');
});

for (const [method, path] of [
  ['POST', '/api/v1/system/app-transfer/export'],
  ['POST', '/api/v1/system/app-transfer/preview'],
  ['POST', '/api/v1/system/app-transfer/import'],
]) {
  test(`应用整包 R0：${method} ${path}`, () => {
    assertHasMiddleware(appTransferRoutes, method, path, requireSuperAdmin, '应用整包');
  });
}

for (const [method, path] of [
  ['POST', '/api/v1/system/platform-transfer/export'],
  ['POST', '/api/v1/system/platform-transfer/preview'],
  ['POST', '/api/v1/system/platform-transfer/import'],
]) {
  test(`平台数据迁移 R0：${method} ${path}`, () => {
    assertHasMiddleware(platformTransferRoutes, method, path, requireSuperAdmin, '平台迁移');
  });
}

// --- 三员审批 R0 根确认 -------------------------------------------------------

test('三员 R0 审批根确认端点：仅直接超管', () => {
  assertHasMiddleware(
    adminThreeMemberApprovalRoutes,
    'GET',
    '/api/v1/admin/three-member-approvals/root-pending',
    requireSuperAdmin,
    '待超管确认列表',
  );
  assertHasMiddleware(
    adminThreeMemberApprovalRoutes,
    'POST',
    '/api/v1/admin/three-member-approvals/:id/root-confirm',
    requireSuperAdmin,
    '根确认',
  );
});

test('通用审批路由仍保留（审批流程可用），且不与根确认路径冲突', () => {
  const rootConfirm = findLayer(adminThreeMemberApprovalRoutes, 'POST', '/api/v1/admin/three-member-approvals/:id/root-confirm');
  const decide = findLayer(adminThreeMemberApprovalRoutes, 'POST', '/api/v1/admin/three-member-approvals/:id/:decision');
  assert.ok(rootConfirm);
  assert.ok(decide);
  assert.ok(
    adminThreeMemberApprovalRoutes.stack.indexOf(rootConfirm) < adminThreeMemberApprovalRoutes.stack.indexOf(decide),
    'root-confirm 必须先于 :id/:decision 注册',
  );
});
