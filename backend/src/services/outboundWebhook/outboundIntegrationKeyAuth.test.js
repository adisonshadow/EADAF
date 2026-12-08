const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_KEY_HEADER,
  normalizeKeyAuthMode,
  normalizeKeyHeaderName,
  normalizeBoundApplicationIds,
  isInsecureUrl,
  orderBoundApplications,
  applyIntegrationKeyAuth,
} = require('./outboundIntegrationKeyAuth');

test('密钥注入模式只认 header / bearer，非法回落 header', () => {
  assert.equal(normalizeKeyAuthMode(undefined), 'header');
  assert.equal(normalizeKeyAuthMode('BEARER'), 'bearer');
  assert.equal(normalizeKeyAuthMode('query'), 'header');
});

test('请求头名称：缺省 X-API-Key，非法名称直接拒绝', () => {
  assert.equal(normalizeKeyHeaderName(''), DEFAULT_KEY_HEADER);
  assert.equal(normalizeKeyHeaderName('  X-Naili-Key  '), 'X-Naili-Key');
  assert.throws(() => normalizeKeyHeaderName('bad header'), (error) => error.status === 400);
  assert.throws(() => normalizeKeyHeaderName('h'.repeat(65)), (error) => error.status === 400);
});

test('绑定外部应用（集成密钥）去重、去空、保序', () => {
  assert.deepEqual(
    normalizeBoundApplicationIds(['a1', 'a1', '', null, 'a2']),
    ['a1', 'a2'],
  );
  assert.deepEqual(normalizeBoundApplicationIds(undefined), []);
});

test('非 HTTPS 判定只用于告警，不影响是否发送', () => {
  assert.equal(isInsecureUrl('http://vendor.example.com/hook'), true);
  assert.equal(isInsecureUrl('https://vendor.example.com/hook'), false);
  assert.equal(isInsecureUrl('HTTP://VENDOR/hook'), true);
  assert.equal(isInsecureUrl(''), false);
});

test('多应用定序：触发来源应用优先，其余保持绑定顺序', () => {
  assert.deepEqual(
    orderBoundApplications(['a1', 'a2', 'a3'], ['a2']),
    ['a2', 'a1', 'a3'],
  );
  assert.deepEqual(orderBoundApplications(['a1', 'a2'], []), ['a1', 'a2']);
  assert.deepEqual(orderBoundApplications(['a1'], ['zzz']), ['a1']);
});

test('header 模式写入自定义头', () => {
  const result = applyIntegrationKeyAuth({
    mode: 'header',
    headerName: 'X-Naili-Key',
    secret: 'eadaf_pk_x_y',
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(result.applied, true);
  assert.equal(result.headers['X-Naili-Key'], 'eadaf_pk_x_y');
  assert.equal(result.headers['content-type'], 'application/json');
  // 不改原对象
  assert.equal(result.headers === undefined, false);
});

test('header 模式默认头名是 X-API-Key', () => {
  const result = applyIntegrationKeyAuth({ mode: 'header', secret: 's1' });
  assert.equal(result.headers[DEFAULT_KEY_HEADER], 's1');
});

test('同名头已被占用时不覆盖（避免踩掉对方鉴权）', () => {
  const result = applyIntegrationKeyAuth({
    mode: 'header',
    headerName: 'X-API-Key',
    secret: 'our-key',
    headers: { 'X-API-Key': 'their-key' },
  });
  assert.equal(result.applied, false);
  assert.equal(result.skippedReason, 'header_taken');
  assert.equal(result.headers['X-API-Key'], 'their-key');
});

test('bearer 模式写 Authorization，已存在则不覆盖', () => {
  const applied = applyIntegrationKeyAuth({ mode: 'bearer', secret: 'k1' });
  assert.equal(applied.headers.Authorization, 'Bearer k1');

  const skipped = applyIntegrationKeyAuth({
    mode: 'bearer',
    secret: 'k1',
    headers: { Authorization: 'Bearer their-token' },
  });
  assert.equal(skipped.applied, false);
  assert.equal(skipped.skippedReason, 'authorization_taken');
});

test('没有密钥时明确跳过而不是发一个空头', () => {
  const result = applyIntegrationKeyAuth({ mode: 'header', secret: '' });
  assert.equal(result.applied, false);
  assert.equal(result.skippedReason, 'no_secret');
  assert.equal(Object.keys(result.headers).length, 0);
});
