const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveAppVersion } = require('./packRuntime');

test('应用包版本优先取 package.json，忽略 eadaf.app.yaml 的 version', () => {
  assert.deepEqual(resolveAppVersion('0.2.3', '9.9.9'), {
    version: '0.2.3',
    source: 'package.json（应用仓库根）',
  });
});

test('package.json 没有 version 时才回退 eadaf.app.yaml', () => {
  assert.deepEqual(resolveAppVersion(null, '1.2.3'), {
    version: '1.2.3',
    source: 'eadaf.app.yaml（可选回退，package.json 无 version）',
  });
});

test('两处都没有 version 时用 0.0.0', () => {
  assert.deepEqual(resolveAppVersion(null, null), {
    version: '0.0.0',
    source: '默认 0.0.0',
  });
});

test('空白 version 视为没有', () => {
  assert.equal(resolveAppVersion('   ', '   ').version, '0.0.0');
  assert.equal(resolveAppVersion('', '2.0.0').version, '2.0.0');
});
