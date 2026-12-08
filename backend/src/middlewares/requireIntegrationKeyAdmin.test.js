const test = require('node:test');
const assert = require('node:assert/strict');
const { createGuard } = require('./requireIntegrationKeyAdmin');

/**
 * 回归：外部应用（集成密钥）管理接口必须「先认证、再鉴权」。
 *
 * 历史 bug：直接挂 requireDutyOrSuperAdmin 而没有 auth，它读不到 ctx.state.user，
 * 直接回 401「未认证」——前端把 401 当会话失效，一进页面就被踢下线。
 */

function makeCtx(overrides = {}) {
  return {
    status: 200,
    body: null,
    state: {},
    ...overrides,
  };
}

test('认证失败时不进入鉴权、不调用 next（由 auth 决定 401）', async () => {
  let guardCalled = false;
  let nextCalled = false;
  const authFn = async (ctx) => {
    ctx.status = 401;
    ctx.body = { code: 401, message: '未提供认证令牌', data: null };
  };
  const guard = createGuard(authFn, async () => { guardCalled = true; });
  const ctx = makeCtx();

  await guard(ctx, () => { nextCalled = true; });

  assert.equal(ctx.status, 401);
  assert.equal(ctx.body.message, '未提供认证令牌');
  assert.equal(guardCalled, false, '认证失败不应继续走鉴权');
  assert.equal(nextCalled, false);
});

test('合法用户通过鉴权后才会调用 next（不会停在 401）', async () => {
  let guardCalled = false;
  let nextCalled = false;
  const authFn = async (ctx, next) => {
    ctx.state.user = { user_id: 'u-1' };
    await next();
  };
  const dutyGuard = async (ctx, next) => { guardCalled = true; await next(); };
  const ctx = makeCtx();

  await createGuard(authFn, dutyGuard)(ctx, () => { nextCalled = true; });

  assert.equal(guardCalled, true);
  assert.equal(nextCalled, true);
  assert.equal(ctx.status, 200);
});

test('应用令牌被拒 403，且不进入鉴权', async () => {
  let guardCalled = false;
  const authFn = async (ctx, next) => {
    ctx.state.application = { application_id: 'app-1' };
    await next();
  };
  const ctx = makeCtx();

  await createGuard(authFn, async () => { guardCalled = true; })(ctx, () => {});

  assert.equal(ctx.status, 403);
  assert.match(ctx.body.message, /无权管理外部应用/);
  assert.equal(guardCalled, false);
});

test('集成密钥自身也不能管理密钥（403）', async () => {
  let guardCalled = false;
  const authFn = async (ctx, next) => {
    ctx.state.integrationKey = { key_id: 'k-1' };
    ctx.state.isIntegrationKey = true;
    await next();
  };
  const ctx = makeCtx();

  await createGuard(authFn, async () => { guardCalled = true; })(ctx, () => {});

  assert.equal(ctx.status, 403);
  assert.equal(guardCalled, false);
});

test('reveal 模式：没有用户主体时 401，不进入鉴权', async () => {
  let guardCalled = false;
  const authFn = async (ctx, next) => { await next(); };
  const ctx = makeCtx();

  await createGuard(authFn, async () => { guardCalled = true; }, { reveal: true })(ctx, () => {});

  assert.equal(ctx.status, 401);
  assert.equal(guardCalled, false);
});

test('reveal 模式：超管仍由 dutyGuard 判定（空职责列表）', async () => {
  let guardCalled = false;
  const authFn = async (ctx, next) => {
    ctx.state.user = { user_id: 'u-1' };
    await next();
  };
  const ctx = makeCtx();

  await createGuard(authFn, async (ctx, next) => { guardCalled = true; await next(); }, { reveal: true })(
    ctx,
    () => {},
  );

  assert.equal(guardCalled, true);
});
