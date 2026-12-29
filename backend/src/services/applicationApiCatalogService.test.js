const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isCollectionPipelineAllowedForApp,
  isServiceVisibleInPublicCatalog,
} = require('./applicationApiCatalogService');

/**
 * 采集管道在文档里的人可见性，必须与运行时 audit 同一口径：
 * - 未开来源限制 → 所有人可见；
 * - 开了 + 白名单命中 → 可见；
 * - 开了 + 白名单为空 → 谁都提交不了，文档也不该列（旧实现这里直接放行）。
 */
test('未开启来源限制：所有应用可见', () => {
  assert.equal(isCollectionPipelineAllowedForApp({ restrictSources: false }, 'app-1'), true);
  assert.equal(isCollectionPipelineAllowedForApp({ restrict_sources: false }, 'app-1'), true);
});

test('开启限制且白名单命中：可见', () => {
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true, applicationIds: ['app-1'] }, 'app-1'),
    true,
  );
});

test('开启限制但白名单为空：不可见（与运行时拒绝一致）', () => {
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true, applicationIds: [] }, 'app-1'),
    false,
  );
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true }, 'app-1'),
    false,
  );
});

test('开启限制但应用不在白名单：不可见', () => {
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true, applicationIds: ['app-2'] }, 'app-1'),
    false,
  );
});

/**
 * 公开文档 v3：存在 application_permissions 时业务 API 可见性以 BUSINESS_API 授权为准；
 * 没有任何权限行时回退旧 api_data_scope（迁移前兼容，避免公开文档整体消失）。
 */
test('新权限模型已生效：只显示 BUSINESS_API 显式授权的 API，忽略 api_data_scope', () => {
  const options = {
    useNewPermissions: true,
    businessCodes: new Set(['crm:customer:list']),
    apiDataScope: { domainCodes: ['crm'], serviceCodes: [] },
  };
  assert.equal(isServiceVisibleInPublicCatalog('crm:customer:list', options), true);
  assert.equal(isServiceVisibleInPublicCatalog('crm:customer:create', options), false);
  // 即使服务在旧数据域内，也不因数据域出现在文档里
  assert.equal(isServiceVisibleInPublicCatalog('crm:customer:delete', options), false);
});

test('新权限模型已生效但未授权任何业务 API：文档不显示业务 API（不静默回退数据域）', () => {
  const options = {
    useNewPermissions: true,
    businessCodes: new Set(),
    apiDataScope: { domainCodes: ['crm'], serviceCodes: ['crm:customer:list'] },
  };
  assert.equal(isServiceVisibleInPublicCatalog('crm:customer:list', options), false);
});

test('迁移前（无 application_permissions 行）：回退旧 api_data_scope 匹配', () => {
  const options = {
    useNewPermissions: false,
    businessCodes: null,
    apiDataScope: { domainCodes: ['crm'], serviceCodes: ['hr:employee:list'] },
  };
  assert.equal(isServiceVisibleInPublicCatalog('crm:customer:list', options), true);
  assert.equal(isServiceVisibleInPublicCatalog('hr:employee:list', options), true);
  assert.equal(isServiceVisibleInPublicCatalog('hr:employee:create', options), false);
});
