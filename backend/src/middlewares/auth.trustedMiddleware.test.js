const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const auth = require('./auth');
const config = require('../config');
const { Application, User } = require('../models');

/**
 * auth 中间件集成回归（mock 验签后的查库，不连库）：
 * - `?app=` 只做候选 / 一致性校验，不能为平台令牌建立应用上下文；
 * - 验签后的 application_id / OAuth azp·aud 才是可信应用上下文；
 * - `?app=` 与令牌声明不一致仍 401 APP_CONTEXT_INVALID。
 */

const SECRET = config.api.security.jwtSecret;
const APP_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_APP_ID = '22222222-2222-4222-8222-222222222222';

function sign(payload) {
  return jwt.sign(payload, SECRET, { algorithm: 'HS256', expiresIn: '5m' });
}

function makeCtx(token, { app } = {}) {
  return {
    headers: { authorization: `Bearer ${token}` },
    query: app ? { app } : {},
    method: 'GET',
    url: '/api/v1/auth/check',
    path: '/api/v1/auth/check',
    ip: '127.0.0.1',
    state: {},
    status: 200,
    body: null,
  };
}

function mockLookups(t) {
  t.after(() => t.mock.restoreAll());
  t.mock.method(Application, 'findOne', async (options) => {
    const id = options?.where?.application_id;
    if (id === APP_ID) {
      return {
        application_id: APP_ID,
        name: 'SSO App',
        code: 'APP_ONE',
        status: 'ACTIVE',
        sso_enabled: true,
      };
    }
    return null;
  });
  t.mock.method(User, 'findByPk', async () => ({
    user_id: 'u-1',
    status: 'ACTIVE',
    must_change_password: false,
    three_member_role: null,
  }));
}

test('平台用户令牌 + 有效 ?app=：认证通过，但不会建立可信应用上下文', async (t) => {
  mockLookups(t);
  const token = sign({ user_id: 'u-1', username: 'alice' });
  const ctx = makeCtx(token, { app: APP_ID });
  let downstream = false;
  await auth(ctx, async () => { downstream = true; });

  assert.equal(ctx.status, 200);
  assert.equal(downstream, true);
  assert.equal(ctx.state.trustedApplicationId, null);
  assert.equal(ctx.state.ssoApplicationId, null);
  assert.equal(ctx.state.user.user_id, 'u-1');
});

test('SSO 用户令牌 application_id：建立可信应用上下文', async (t) => {
  mockLookups(t);
  const token = sign({ user_id: 'u-1', application_id: APP_ID });
  const ctx = makeCtx(token);
  let downstream = false;
  await auth(ctx, async () => { downstream = true; });

  assert.equal(downstream, true);
  assert.equal(ctx.state.trustedApplicationId, APP_ID);
  assert.equal(ctx.state.ssoApplicationId, APP_ID);
});

test('SSO 用户令牌 + ?app= 指向其他应用：401 APP_CONTEXT_INVALID', async (t) => {
  mockLookups(t);
  const token = sign({ user_id: 'u-1', application_id: APP_ID });
  const ctx = makeCtx(token, { app: OTHER_APP_ID });
  let downstream = false;
  await auth(ctx, async () => { downstream = true; });

  assert.equal(ctx.status, 401);
  assert.equal(ctx.body.error_code, 'APP_CONTEXT_INVALID');
  assert.equal(downstream, false);
  assert.equal(ctx.state.trustedApplicationId, undefined);
});

test('OAuth 令牌（azp+aud，RS256 由平台公钥签发场景以 HS256 等价验签模拟）：映射到真实应用', async (t) => {
  mockLookups(t);
  const token = sign({ sub: 'u-1', azp: APP_ID, aud: APP_ID });
  const ctx = makeCtx(token);
  let downstream = false;
  await auth(ctx, async () => { downstream = true; });

  assert.equal(downstream, true);
  assert.equal(ctx.state.user.user_id, 'u-1');
  assert.equal(ctx.state.trustedApplicationId, APP_ID);
});

test('OAuth 令牌 azp/aud 映射不到真实应用：不建立应用上下文（仍按普通用户认证）', async (t) => {
  mockLookups(t);
  const token = sign({ sub: 'u-1', azp: '33333333-3333-4333-8333-333333333333', aud: '33333333-3333-4333-8333-333333333333' });
  const ctx = makeCtx(token);
  let downstream = false;
  await auth(ctx, async () => { downstream = true; });

  assert.equal(downstream, true);
  assert.equal(ctx.state.trustedApplicationId, null);
});

test('?app= 指向不存在 / 未启用 SSO 的应用：沿用 401 APP_CONTEXT_INVALID', async (t) => {
  mockLookups(t);
  const token = sign({ user_id: 'u-1' });
  const ctx = makeCtx(token, { app: '99999999-9999-4999-8999-999999999999' });
  let downstream = false;
  await auth(ctx, async () => { downstream = true; });

  assert.equal(ctx.status, 401);
  assert.equal(ctx.body.error_code, 'APP_CONTEXT_INVALID');
  assert.equal(downstream, false);
});
