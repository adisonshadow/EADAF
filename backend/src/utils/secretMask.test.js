const test = require('node:test');
const assert = require('node:assert/strict');
const {
  maskSecret,
  isMaskedSecret,
  stripUnchangedSecretFields,
} = require('./secretMask');

test('长密钥保留头 8 位与尾 4 位', () => {
  assert.equal(maskSecret('sk-d62b3abcdefghijklmnopqrstuvwxyzeb59'), 'sk-d62b3*****eb59');
  assert.equal(
    maskSecret('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    '01234567*****cdef',
  );
});

test('短密钥不会完整回显', () => {
  assert.equal(maskSecret('abc'), '*****');
  assert.equal(maskSecret('abcdefghijkl'), 'ab*****kl');
  assert.ok(!maskSecret('abcdefghijkl').includes('abcdefghijkl'));
});

test('空值返回 null', () => {
  assert.equal(maskSecret(null), null);
  assert.equal(maskSecret(undefined), null);
  assert.equal(maskSecret(''), null);
});

test('能识别掩码值，避免把展示值写回', () => {
  assert.equal(isMaskedSecret('sk-d62b3*****eb59'), true);
  assert.equal(isMaskedSecret('sk-real-secret'), false);
  assert.equal(isMaskedSecret(''), false);
  assert.equal(isMaskedSecret(undefined), false);
});

test('提交掩码或空字段时视为未修改，真实新密钥保留', () => {
  assert.deepEqual(
    stripUnchangedSecretFields(
      { app_secret: 'sk-d62b3*****eb59', app_key: 'app-key' },
      ['app_secret'],
    ),
    { app_key: 'app-key' },
  );
  assert.deepEqual(
    stripUnchangedSecretFields({ app_secret: undefined, app_key: 'app-key' }, ['app_secret']),
    { app_key: 'app-key' },
  );
  assert.deepEqual(
    stripUnchangedSecretFields({ app_secret: 'sk-new-real-secret' }, ['app_secret']),
    { app_secret: 'sk-new-real-secret' },
  );
  assert.equal(stripUnchangedSecretFields(undefined, ['app_secret']), undefined);
});
