const test = require('node:test');
const assert = require('node:assert/strict');
const { createGuard } = require('./requireDeveloperSecretAdmin');

/**
 * R0 根权限（D13）：开发者密钥全部管理 / 查看只允许直接超级管理员，
 * 或开发者密钥本身（根等效凭据）。三员系统管理员 / 安全保密管理员不再放行。
 */

function makeCtx(overrides = {}) {
  return { status: 200, body: null, state: {}, ...overrides };
}

function authWith(state = {}) {
  return async (ctx, next) => {
    ctx.state = { ...ctx.state, ...state };
    await next();
  };
}

test('非超管（含三员系统管理员）不能管理或查看开发者密钥', async () => {
  let nextCalled = false;
  const guard = createGuard(authWith({ user: { user_id: 'u-sysadmin', three_member_role: 'system_admin' } }), async () => false);
  const ctx = makeCtx();
  await guard(ctx, () => { nextCalled = true; });
  assert.equal(ctx.status, 403);
  assert.match(ctx.body.message, /只有超级管理员/);
  assert.equal(nextCalled, false);
});

test('直接超级管理员可以管理开发者密钥', async () => {
  let nextCalled = false;
  const guard = createGuard(authWith({ user: { user_id: 'u-root' } }), async () => true);
  const ctx = makeCtx();
  await guard(ctx, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(ctx.status, 200);
});

test('开发者密钥本身保留管理能力（根等效）', async () => {
  let nextCalled = false;
  let superAdminChecked = false;
  const guard = createGuard(
    authWith({
      user: { user_id: 'u-creator' },
      developerSecret: { secret_id: 'sec-1', name: 'dev' },
    }),
    async () => { superAdminChecked = true; return false; },
  );
  const ctx = makeCtx();
  await guard(ctx, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(superAdminChecked, false);
});

test('应用令牌被拒 403', async () => {
  let nextCalled = false;
  const guard = createGuard(authWith({ application: { application_id: 'app-1' } }), async () => true);
  const ctx = makeCtx();
  await guard(ctx, () => { nextCalled = true; });
  assert.equal(ctx.status, 403);
  assert.match(ctx.body.message, /应用令牌或集成密钥/);
  assert.equal(nextCalled, false);
});

test('集成密钥自身被拒 403', async () => {
  let nextCalled = false;
  const guard = createGuard(authWith({ integrationKey: { key_id: 'k-1' }, isIntegrationKey: true }), async () => true);
  const ctx = makeCtx();
  await guard(ctx, () => { nextCalled = true; });
  assert.equal(ctx.status, 403);
  assert.equal(nextCalled, false);
});

test('认证失败时不进入鉴权、不调用 next', async () => {
  let nextCalled = false;
  const authFn = async (ctx) => {
    ctx.status = 401;
    ctx.body = { code: 401, message: '未提供认证令牌', data: null };
  };
  const guard = createGuard(authFn, async () => true);
  const ctx = makeCtx();
  await guard(ctx, () => { nextCalled = true; });
  assert.equal(ctx.status, 401);
  assert.equal(nextCalled, false);
});
