const test = require('node:test');
const assert = require('node:assert/strict');
const gate = require('./modelValidationGate');

const entity = (code, validated, extra = {}) => ({
  id: `id-${code}`,
  code,
  label: code.split(':').pop(),
  entity_kind: 'er_table',
  entity_info: validated ? { modelValidated: true } : {},
  ...extra,
});

test('只有 entity_info.modelValidated === true 才算通过', () => {
  assert.equal(gate.isEntityModelValidated(entity('a:B', true)), true);
  assert.equal(gate.isEntityModelValidated(entity('a:B', false)), false);
  assert.equal(gate.isEntityModelValidated({ entity_info: { modelValidated: 'true' } }), false);
  assert.equal(gate.isEntityModelValidated(null), false);
  // Sequelize 实例
  const inst = entity('a:C', true);
  inst.toJSON = () => ({ ...inst });
  assert.equal(gate.isEntityModelValidated(inst), true);
});

test('collectUnvalidatedEntities 过滤 json_schema 与已通过实体', () => {
  const rows = [
    entity('NLAPP:account:User', true),
    entity('NLAPP:asset:Coupon', false),
    entity('NLAPP:ops:Config', false, { entity_kind: 'json_schema' }),
  ];
  const out = gate.collectUnvalidatedEntities(rows);
  assert.equal(out.length, 1);
  assert.equal(out[0].code, 'NLAPP:asset:Coupon');
  assert.equal(out[0].scope, 'NLAPP');
});

test('按域汇总未通过实体', () => {
  const out = gate.collectUnvalidatedEntities([
    entity('NLAPP:asset:Coupon', false),
    entity('NLAPP:asset:Checkin', false),
    entity('FPCU:device:Device', false),
    entity('FPCU:app:App', true),
  ]);
  const scopes = gate.summarizeByScope(out);
  assert.deepEqual(scopes.map((s) => [s.scope, s.count]), [['NLAPP', 2], ['FPCU', 1]]);
  assert.deepEqual(scopes[0].codes, ['NLAPP:asset:Coupon', 'NLAPP:asset:Checkin']);
});

test('门槛提示明确要求先问用户，且给出 allowUnvalidated 的放行方式', () => {
  const unvalidated = gate.collectUnvalidatedEntities([entity('NLAPP:asset:Coupon', false)]);
  const payload = gate.buildGatePayload(unvalidated);
  assert.equal(payload.ok, false);
  assert.equal(payload.kind, 'business_error');
  assert.equal(payload.error.code, gate.MODEL_NOT_VALIDATED);
  assert.match(payload.error.message, /NLAPP/);
  assert.match(payload.error.message, /不能直接物化/);
  assert.match(payload.error.hint, /ask_user/);
  assert.match(payload.error.hint, /allowUnvalidated=true/);
  assert.match(payload.error.hint, /人工确认检验通过/);
  assert.equal(payload.data.scopes[0].scope, 'NLAPP');
});

test('buildGateError 带 code 与未通过清单，便于前端弹 confirm', () => {
  const unvalidated = gate.collectUnvalidatedEntities([entity('NLAPP:asset:Coupon', false)]);
  const err = gate.buildGateError(unvalidated);
  assert.equal(err.code, gate.MODEL_NOT_VALIDATED);
  assert.equal(err.unvalidated.length, 1);
  assert.match(err.message, /NLAPP:asset:Coupon/);
});
