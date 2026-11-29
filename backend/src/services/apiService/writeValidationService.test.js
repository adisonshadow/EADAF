'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateEntityWrite } = require('./writeValidationService');

const entity = {
  code: 'TEST:demo:Thing',
  fields: [
    { fieldKey: 'id', typeormConfig: { type: 'uuid', primary: true, nullable: false } },
    { fieldKey: 'name', typeormConfig: { type: 'varchar', length: 8, nullable: false } },
    { fieldKey: 'status', typeormConfig: { type: 'varchar', nullable: false }, columnInfo: { enumConfig: { enumCode: 'TEST:Status' } } },
    { fieldKey: 'qty', typeormConfig: { type: 'integer', nullable: true } },
    { fieldKey: 'enabled', typeormConfig: { type: 'boolean', nullable: false }, columnInfo: { defaultValue: true } },
  ],
};
const enumMap = new Map([['TEST:Status', { items: { NEW: '新建', DONE: '完成' } }]]);

test('off 模式不校验', () => {
  const r = validateEntityWrite({ entity, enumMap, body: { status: 'BOGUS' }, operation: 'create', mode: 'off' });
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 0);
});

test('reject 模式：必填、枚举、长度、类型', () => {
  const r = validateEntityWrite({
    entity,
    enumMap,
    body: { name: '123456789', status: 'BOGUS', qty: 'abc' },
    operation: 'create',
    mode: 'reject',
  });
  const fields = r.errors.map((e) => e.field).sort();
  assert.deepEqual(fields, ['name', 'qty', 'status']);
  assert.match(r.errors.find((e) => e.field === 'name').message, /超过上限/);
  assert.match(r.errors.find((e) => e.field === 'status').message, /不在枚举/);
  assert.match(r.errors.find((e) => e.field === 'qty').message, /整数/);
});

test('reject 模式：create 检查必填，update 只校验提供的字段', () => {
  const created = validateEntityWrite({ entity, enumMap, body: { status: 'NEW' }, operation: 'create', mode: 'reject' });
  assert.ok(created.errors.some((e) => e.field === 'name' && /必填/.test(e.message)));
  const updated = validateEntityWrite({ entity, enumMap, body: { status: 'NEW' }, operation: 'updateOne', mode: 'reject' });
  assert.equal(updated.errors.length, 0);
});

test('warn 模式：问题进 warnings，不阻止', () => {
  const r = validateEntityWrite({ entity, enumMap, body: { status: 'BOGUS' }, operation: 'create', mode: 'warn' });
  assert.equal(r.errors.length, 0);
  assert.ok(r.warnings.some((e) => e.field === 'status'));
});
