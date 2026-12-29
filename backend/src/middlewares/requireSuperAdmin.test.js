const test = require('node:test');
const assert = require('node:assert/strict');
const { UserRole, Role } = require('../models');
const requireSuperAdmin = require('./requireSuperAdmin');

/**
 * R0 根门禁：只认直接绑定的 SUPER_ADMIN；应用令牌、三员职责、普通用户一律拒绝。
 * 该中间件被备份恢复、平台迁移、应用整包、集成密钥创建 / 轮换等路由显式使用。
 */

test('直接超级管理员放行', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(UserRole, 'findAll', async () => [{ role_id: 'r-super' }]);
  t.mock.method(Role, 'findAll', async () => [{ code: 'SUPER_ADMIN' }]);
  let nextCalled = false;
  const ctx = { state: { user: { user_id: 'u-root' } } };
  await requireSuperAdmin(ctx, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(ctx.status, undefined);
});

test('普通用户 / 三员系统管理员（无直接 SUPER_ADMIN）拒绝 403', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(UserRole, 'findAll', async () => [{ role_id: 'r-admin' }]);
  t.mock.method(Role, 'findAll', async () => [{ code: 'SYSTEM_ADMIN' }]);
  let nextCalled = false;
  const ctx = { state: { user: { user_id: 'u-sysadmin', three_member_role: 'system_admin' } } };
  await requireSuperAdmin(ctx, () => { nextCalled = true; });
  assert.equal(ctx.status, 403);
  assert.match(ctx.body.message, /仅超级管理员/);
  assert.equal(nextCalled, false);
});

test('应用令牌拒绝 403', async () => {
  let nextCalled = false;
  const ctx = { state: { application: { application_id: 'app-1' }, isApplicationToken: true } };
  await requireSuperAdmin(ctx, () => { nextCalled = true; });
  assert.equal(ctx.status, 403);
  assert.equal(nextCalled, false);
});

test('未认证用户 401', async () => {
  let nextCalled = false;
  const ctx = { state: {} };
  await requireSuperAdmin(ctx, () => { nextCalled = true; });
  assert.equal(ctx.status, 401);
  assert.equal(nextCalled, false);
});

test('开发者密钥是根等效凭据，直接放行', async () => {
  let nextCalled = false;
  const ctx = { state: { developerSecret: { secret_id: 'sec-1' } } };
  await requireSuperAdmin(ctx, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
