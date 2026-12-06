const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeMethod,
  normalizePath,
  normalizeBaseUrl,
  normalizeAuthType,
  normalizeTags,
  pickFields,
  formatForCatalog,
} = require('./applicationExternalApiService');

test('方法只接受标准 5 种，大小写归一，缺省为 GET', () => {
  assert.equal(normalizeMethod('post'), 'POST');
  assert.equal(normalizeMethod(' get '), 'GET');
  assert.equal(normalizeMethod(''), 'GET');
  assert.equal(normalizeMethod(undefined), 'GET');
  assert.throws(() => normalizeMethod('TRACE'), (error) => error.status === 400);
});

test('路径：补前导 /，:id 与 {id} 统一为 {id}', () => {
  assert.equal(normalizePath('api/orders'), '/api/orders');
  assert.equal(normalizePath('/api/orders/:orderNo'), '/api/orders/{orderNo}');
  assert.equal(normalizePath('/api/orders/{orderNo}'), '/api/orders/{orderNo}');
});

test('路径：拒绝空格 / query / hash / 不配对大括号', () => {
  assert.throws(() => normalizePath('/api/a b'), (error) => error.status === 400);
  assert.throws(() => normalizePath('/api/x?y=1'), (error) => error.status === 400);
  assert.throws(() => normalizePath('/api/x#frag'), (error) => error.status === 400);
  assert.throws(() => normalizePath('/api/{id'), (error) => error.status === 400);
});

test('服务地址：只收 http(s)，去掉尾部斜杠', () => {
  assert.equal(normalizeBaseUrl('https://api.example.com/'), 'https://api.example.com');
  assert.equal(normalizeBaseUrl('http://api.example.com/base/'), 'http://api.example.com/base');
  assert.throws(() => normalizeBaseUrl('ftp://api.example.com'), (error) => error.status === 400);
  assert.throws(() => normalizeBaseUrl('not-a-url'), (error) => error.status === 400);
  assert.throws(() => normalizeBaseUrl(''), (error) => error.status === 400);
});

test('鉴权类型三选一，默认 integration_key', () => {
  assert.equal(normalizeAuthType(undefined), 'integration_key');
  assert.equal(normalizeAuthType('bearer'), 'bearer');
  assert.throws(() => normalizeAuthType('oauth2'), (error) => error.status === 400);
});

test('标签去重去空，最多 10 个', () => {
  assert.deepEqual(normalizeTags(['集成', '集成', '', '订单']), ['集成', '订单']);
  assert.deepEqual(normalizeTags('a,b,a'), ['a', 'b']);
  assert.deepEqual(normalizeTags(undefined), []);
});

test('pickFields：JSON 字段接受对象或 JSON 字符串，非法字符串报错', () => {
  const payload = pickFields({
    method: 'post',
    path: '/x',
    baseUrl: 'https://a.example.com',
    summary: ' 测试 ',
    requestExample: '{"a":1}',
    responseSchema: { type: 'object' },
    tags: ['x'],
  });
  assert.equal(payload.method, 'POST');
  assert.equal(payload.summary, '测试');
  assert.deepEqual(payload.request_example, { a: 1 });
  assert.deepEqual(payload.response_schema, { type: 'object' });

  assert.throws(
    () => pickFields({ requestExample: '{bad json' }),
    (error) => error.status === 400 && /不是合法 JSON/.test(error.message),
  );
});

test('formatForCatalog：补 code/label/fullPath，便于左侧树与文档展示', () => {
  const item = formatForCatalog({
    id: 'api-1',
    application_id: 'app-1',
    method: 'POST',
    path: '/api/x/{id}',
    base_url: 'https://api.example.com',
    summary: '示例',
    auth_type: 'integration_key',
    auth_note: null,
    tags: ['t'],
    status: 'enabled',
    sort_order: 0,
  });
  assert.equal(item.code, 'POST /api/x/{id}');
  assert.equal(item.label, 'POST /api/x/{id}');
  assert.equal(item.fullPath, 'https://api.example.com/api/x/{id}');
  assert.equal(item.baseUrl, 'https://api.example.com');
  assert.equal(item.authType, 'integration_key');
});

test('formatForCatalog 不泄露管理字段', () => {
  const item = formatForCatalog({
    id: 'api-1',
    method: 'GET',
    path: '/x',
    base_url: 'https://a.example.com',
    summary: 's',
    auth_type: 'none',
    status: 'enabled',
    sort_order: 0,
    created_by: 'user-1',
  });
  const serialized = JSON.stringify(item);
  assert.ok(!serialized.includes('created_by'));
  assert.ok(!serialized.includes('user-1'));
});
