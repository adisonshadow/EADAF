const test = require('node:test');
const assert = require('node:assert/strict');
const { redactFields, REDACTED } = require('./redactFields');

test('按敏感键名脱敏，并保留其余字段', () => {
  const out = redactFields({
    name: 'app',
    app_secret: 'sk-real',
    sso_config: { client_secret: 'cs-real', client_id: 'cid' },
  });
  assert.equal(out.app_secret, REDACTED);
  assert.equal(out.sso_config.client_secret, REDACTED);
  assert.equal(out.sso_config.client_id, 'cid');
  assert.equal(out.name, 'app');
});

test('点路径脱敏', () => {
  const out = redactFields(
    { sso_config: { client_secret: 'sec', name: 'x' }, password_hash: 'h' },
    ['sso_config.client_secret'],
  );
  assert.equal(out.sso_config.client_secret, REDACTED);
  assert.equal(out.password_hash, REDACTED);
  assert.equal(out.sso_config.name, 'x');
});

test('超长字符串截断', () => {
  const out = redactFields({ note: 'a'.repeat(3000) });
  assert.ok(out.note.length < 3000);
  assert.ok(out.note.includes('[truncated]'));
});

test('Date 保持原样，不会退化成 {}（应用列表 updated_at 曾因此显示 Invalid Date）', () => {
  const createdAt = new Date('2026-12-01T08:32:00.228Z');
  const updatedAt = new Date('2026-12-01T09:59:59.462Z');
  const out = redactFields({
    code: 'NALIVAE',
    created_at: createdAt,
    updated_at: updatedAt,
    list: [updatedAt],
    nested: { updated_at: updatedAt },
  });

  assert.ok(out.created_at instanceof Date);
  assert.equal(out.updated_at.getTime(), updatedAt.getTime());
  assert.ok(out.nested.updated_at instanceof Date);
  assert.ok(out.list[0] instanceof Date);

  const serialized = JSON.parse(JSON.stringify(out));
  assert.equal(serialized.updated_at, '2026-12-01T09:59:59.462Z');
  assert.equal(serialized.created_at, '2026-12-01T08:32:00.228Z');
});

test('顶层是 Date 时也不退化成 {}', () => {
  const value = new Date('2026-12-01T09:59:59.462Z');
  const out = redactFields(value);
  assert.ok(out instanceof Date);
  assert.equal(out.getTime(), value.getTime());
});

test('Buffer 保持原样，不会被拆成按字节的对象', () => {
  const raw = Buffer.from('abc');
  const out = redactFields({ raw });
  assert.ok(Buffer.isBuffer(out.raw));
  assert.equal(out.raw.toString(), 'abc');
});

test('脱敏返回新对象，不改动入参', () => {
  const source = { name: 'app', app_secret: 'sk-real', updated_at: new Date() };
  const out = redactFields(source);
  assert.notEqual(out, source);
  assert.equal(out.app_secret, REDACTED);
  assert.equal(source.app_secret, 'sk-real');
  assert.ok(source.updated_at instanceof Date);
});
