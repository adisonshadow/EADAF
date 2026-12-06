const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SECRET_PREFIX,
  isIntegrationKeyToken,
  hashSecret,
  generateSecret,
  secretPrefixOf,
  secretSuffixOf,
  isExpired,
  formatKey,
  buildKeyPrincipal,
} = require('./integrationKeyService');

test('密钥形态：eadaf_pk_ + 12 位识别前缀 + 64 位随机串', () => {
  const secret = generateSecret();
  assert.ok(secret.startsWith(SECRET_PREFIX));
  const body = secret.slice(SECRET_PREFIX.length);
  const [hint, random, ...rest] = body.split('_');
  assert.equal(hint.length, 12);
  assert.equal(random.length, 64);
  assert.equal(rest.length, 0);
  assert.match(hint, /^[0-9a-f]{12}$/);
  assert.match(random, /^[0-9a-f]{64}$/);
});

test('每次生成都不同', () => {
  const set = new Set(Array.from({ length: 20 }, () => generateSecret()));
  assert.equal(set.size, 20);
});

test('前缀判定只认 eadaf_pk_', () => {
  assert.equal(isIntegrationKeyToken(generateSecret()), true);
  assert.equal(isIntegrationKeyToken('eadaf_dev_abcdef123456_' + 'a'.repeat(64)), false);
  assert.equal(isIntegrationKeyToken('eyJhbGciOiJIUzI1NiJ9.x.y'), false);
  assert.equal(isIntegrationKeyToken(''), false);
  assert.equal(isIntegrationKeyToken(null), false);
});

test('哈希稳定且不泄露明文', () => {
  const secret = generateSecret();
  const hashed = hashSecret(secret);
  assert.equal(hashed, hashSecret(secret));
  assert.match(hashed, /^[0-9a-f]{64}$/);
  assert.ok(!hashed.includes(secret));
});

test('掩码前缀保留识别段、尾 4 位可辨认', () => {
  const secret = `eadaf_pk_abcdef123456_${'9'.repeat(60)}wxyz`;
  assert.equal(secretPrefixOf(secret), 'eadaf_pk_abcdef123456');
  assert.equal(secretSuffixOf(secret), 'wxyz');
  assert.ok(!secretPrefixOf(secret).includes('999999'));
});

test('过期判定：无过期时间视为长期有效', () => {
  assert.equal(isExpired({ expires_at: null }), false);
  assert.equal(isExpired({}), false);
  assert.equal(isExpired({ expires_at: new Date(Date.now() - 1000) }), true);
  assert.equal(isExpired({ expires_at: new Date(Date.now() + 60_000) }), false);
});

test('formatKey 输出掩码字段，绝不包含明文', () => {
  const secret = generateSecret();
  const row = {
    key_id: 'key-1',
    application_id: 'app-1',
    code: 'vendor_v001',
    name: '生产物流',
    key_hash: hashSecret(secret),
    key_enc: 'iv:tag:data',
    key_prefix: secretPrefixOf(secret),
    key_suffix: secretSuffixOf(secret),
    status: 'ACTIVE',
    is_default: 1,
    expires_at: null,
    rate_limit_per_min: 600,
    remark: null,
    last_used_at: null,
    last_used_ip: null,
    last_revealed_at: null,
    last_revealed_by: null,
    created_by: null,
    created_by_name: null,
    created_at: new Date('2026-12-06T00:00:00Z'),
    updated_at: null,
  };
  const item = formatKey(row);
  assert.equal(item.id, 'key-1');
  assert.equal(item.isDefault, true);
  assert.equal(item.prefix, secretPrefixOf(secret));
  assert.equal(item.suffix, secretSuffixOf(secret));
  assert.equal(item.rateLimitPerMin, 600);
  const serialized = JSON.stringify(item);
  assert.ok(!serialized.includes(secret), '返回值不能包含明文');
  assert.ok(!serialized.includes('key_enc'), '返回值不能暴露密文字段');
  assert.ok(!serialized.includes('key_hash'), '返回值不能暴露哈希字段');
});

test('鉴权主体只带应用标识，不带授权列表与明文', () => {
  const principal = buildKeyPrincipal({
    key_id: 'key-1',
    application_id: 'app-1',
    code: 'vendor_v001',
    name: '生产物流',
    is_default: false,
    key_enc: 'should-not-leak',
  });
  assert.deepEqual(principal, {
    key_id: 'key-1',
    application_id: 'app-1',
    code: 'vendor_v001',
    name: '生产物流',
    is_default: false,
  });
});
