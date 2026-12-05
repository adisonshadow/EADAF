#!/usr/bin/env node
/**
 * 自检：`node scripts/verify-auth-secret-candidates.js`
 *
 * 锁住 2026-12 起的验签规则：用户令牌统一由平台密钥签名，应用密钥不再参与验签。
 * - HS256 平台密钥（平台会话 / 应用 Token / SSO 用户 JWT）；
 * - RS256 平台公钥（OAuth Phase 2 的 /oauth/token 用户令牌）。
 * `?app=` 只带应用元信息，不改变候选密钥。
 */
const assert = require('node:assert/strict');

process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const { buildSecretCandidates } = require('../src/middlewares/auth');

const PLATFORM = 'platform-secret';
const PUBLIC_KEY = '-----BEGIN PUBLIC KEY----- stub -----END PUBLIC KEY-----';
const APP_A = { application: { application_id: 'app-a' } };

const keysOf = (input) => buildSecretCandidates(input).map((candidate) => candidate.key);

// 1) 平台会话 / SSO 用户 JWT：只有平台对称密钥
assert.deepEqual(keysOf({ platformSecret: PLATFORM }), [PLATFORM]);

// 2) 即使调用方带所谓应用密钥，也不能成为候选
assert.deepEqual(
  keysOf({
    claimedApp: { application: { application_id: 'app-a' }, secret: 'secret-a' },
    platformSecret: PLATFORM,
  }),
  [PLATFORM],
  '应用密钥不得参与用户 JWT 验签',
);

// 3) ?app= 只带应用元信息
const withQueryApp = buildSecretCandidates({ queryApp: APP_A, platformSecret: PLATFORM });
assert.deepEqual(withQueryApp.map((c) => c.key), [PLATFORM]);
assert.equal(withQueryApp[0].application.application_id, 'app-a');

// 4) Phase 2：平台公钥作为第二候选，只能验 RS256
const withPublicKey = buildSecretCandidates({
  queryApp: APP_A,
  platformSecret: PLATFORM,
  platformPublicKey: PUBLIC_KEY,
});
assert.deepEqual(withPublicKey.map((c) => c.key), [PLATFORM, PUBLIC_KEY]);
assert.deepEqual(withPublicKey.map((c) => c.algorithms), [['HS256', 'HS384', 'HS512'], ['RS256']]);
assert.deepEqual(withPublicKey.map((c) => c.source), ['platform', 'platform']);

// 5) 不产生空密钥候选
assert.deepEqual(keysOf({ platformSecret: '' }), []);

console.log('verify-auth-secret-candidates ok：用户令牌只走平台密钥 / 平台公钥，应用密钥不再参与验签');
