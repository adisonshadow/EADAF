const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractTrustedApplicationClaim,
  resolveTrustedApplicationId,
  resolveTrustedApplicationContext,
} = require('./auth');

/**
 * 可信应用上下文（权限 v3 前置条件）：
 * - `?app=` 只用于定位 / 一致性校验，不能建立应用上下文；
 * - 平台 SSO 用户令牌的 `application_id`、OAuth 的 `azp` / `aud` 是唯一来源；
 * - OAuth azp/aud 必须映射到真实 ACTIVE + 启用 SSO 的应用；
 * - 平台控制台令牌（aud=eadaf-console）没有应用归属。
 */

const queryAppOf = (applicationId) => ({
  application: { application_id: applicationId, name: `app-${applicationId}` },
});

test('平台用户令牌没有应用声明：?app= 不能建立可信应用上下文', async () => {
  const payload = { user_id: 'u-1', username: 'alice' };
  assert.equal(extractTrustedApplicationClaim(payload), null);
  assert.equal(resolveTrustedApplicationId(payload), null);

  const result = await resolveTrustedApplicationContext({
    payload,
    queryApp: queryAppOf('app-1'),
  });
  assert.deepEqual(result, { trustedApplicationId: null, queryMismatch: false });
});

test('平台 SSO 用户令牌：application_id 是可信来源', async () => {
  const payload = { user_id: 'u-1', application_id: 'app-1' };
  assert.deepEqual(extractTrustedApplicationClaim(payload), {
    applicationId: 'app-1',
    source: 'application_id',
  });
  assert.equal(resolveTrustedApplicationId(payload), 'app-1');

  const result = await resolveTrustedApplicationContext({ payload });
  assert.deepEqual(result, { trustedApplicationId: 'app-1', queryMismatch: false });
});

test('?app= 与令牌 application_id 不一致：标记 queryMismatch（调用方 401）', async () => {
  const result = await resolveTrustedApplicationContext({
    payload: { user_id: 'u-1', application_id: 'app-1' },
    queryApp: queryAppOf('app-2'),
  });
  assert.deepEqual(result, { trustedApplicationId: null, queryMismatch: true });
});

test('?app= 与令牌 application_id 一致时保留应用上下文', async () => {
  const result = await resolveTrustedApplicationContext({
    payload: { user_id: 'u-1', application_id: 'app-1' },
    queryApp: queryAppOf('app-1'),
  });
  assert.deepEqual(result, { trustedApplicationId: 'app-1', queryMismatch: false });
});

test('OAuth 令牌：azp 必须与 aud 一致才建立应用归属', async () => {
  assert.deepEqual(
    extractTrustedApplicationClaim({ sub: 'u-1', azp: 'app-1', aud: 'app-1' }),
    { applicationId: 'app-1', source: 'azp' },
  );
  assert.deepEqual(
    extractTrustedApplicationClaim({ sub: 'u-1', azp: 'app-1', aud: ['app-1', 'eadaf-console'] }),
    { applicationId: 'app-1', source: 'azp' },
  );
  assert.equal(
    extractTrustedApplicationClaim({ sub: 'u-1', azp: 'app-1', aud: 'app-2' }),
    null,
  );
  assert.equal(
    extractTrustedApplicationClaim({ sub: 'u-1', azp: 'app-1' }),
    null,
  );
});

test('OAuth 令牌：只有 aud 时仅接受单一非控制台受众，歧义不建上下文', async () => {
  assert.deepEqual(
    extractTrustedApplicationClaim({ sub: 'u-1', aud: 'app-1' }),
    { applicationId: 'app-1', source: 'aud' },
  );
  assert.equal(extractTrustedApplicationClaim({ sub: 'u-1', aud: 'eadaf-console' }), null);
  assert.equal(extractTrustedApplicationClaim({ sub: 'u-1', aud: ['eadaf-console'] }), null);
  assert.equal(extractTrustedApplicationClaim({ sub: 'u-1', aud: ['app-1', 'app-2'] }), null);
  assert.equal(extractTrustedApplicationClaim({ sub: 'u-1', aud: 'eadaf-console', azp: 'app-1' }), null);
});

test('应用令牌（type=application）不参与用户可信应用上下文解析', () => {
  assert.equal(
    extractTrustedApplicationClaim({ type: 'application', application_id: 'app-1' }),
    null,
  );
});

test('OAuth azp/aud 需服务端映射到真实启用 SSO 的应用；映射不到则不命中', async () => {
  const seen = [];
  const findApplication = async (applicationId) => {
    seen.push(applicationId);
    return applicationId === 'app-real' ? { application: { application_id: 'app-real' } } : null;
  };

  const mapped = await resolveTrustedApplicationContext({
    payload: { sub: 'u-1', azp: 'app-real', aud: 'app-real' },
    findApplication,
  });
  assert.deepEqual(mapped, { trustedApplicationId: 'app-real', queryMismatch: false });
  assert.deepEqual(seen, ['app-real']);

  const missing = await resolveTrustedApplicationContext({
    payload: { sub: 'u-1', azp: 'app-unknown', aud: 'app-unknown' },
    findApplication,
  });
  assert.deepEqual(missing, { trustedApplicationId: null, queryMismatch: false });

  const audOnly = await resolveTrustedApplicationContext({
    payload: { sub: 'u-1', aud: 'app-real' },
    findApplication,
  });
  assert.deepEqual(audOnly, { trustedApplicationId: 'app-real', queryMismatch: false });
});

test('OAuth 令牌 + ?app= 不一致同样标记 queryMismatch', async () => {
  const result = await resolveTrustedApplicationContext({
    payload: { sub: 'u-1', azp: 'app-1', aud: 'app-1' },
    queryApp: queryAppOf('app-2'),
    findApplication: async () => ({ application: { application_id: 'app-1' } }),
  });
  assert.deepEqual(result, { trustedApplicationId: null, queryMismatch: true });
});
