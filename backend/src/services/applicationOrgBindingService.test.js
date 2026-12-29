'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const org = require('./applicationOrgBindingService');

const ID_A = '550e8400-e29b-41d4-a716-446655440001';
const ID_B = '550e8400-e29b-41d4-a716-446655440002';
const ID_C = '550e8400-e29b-41d4-a716-446655440003';
const ID_D = '550e8400-e29b-41d4-a716-446655440004';
const ID_E = '550e8400-e29b-41d4-a716-446655440005';
const ID_F = '550e8400-e29b-41d4-a716-446655440006';

test('normalizeIdList：去重 / 去空白 / UUID 校验', () => {
  assert.deepEqual(org.normalizeIdList([` ${ID_A} `, ID_A, ID_B]), [ID_A, ID_B]);
  assert.throws(() => org.normalizeIdList('nope'), /必须为数组/);
  assert.throws(() => org.normalizeIdList([ID_A, 'bad-id']), /非法 UUID/);
  assert.deepEqual(org.normalizeIdList([null, '', undefined]), []);
});

test('normalizeCreateDepartmentInput：名称 / 上级 / 状态校验', () => {
  const input = org.normalizeCreateDepartmentInput({ name: ' 销售部 ', description: ' desc ', status: 'disabled' });
  assert.deepEqual(input, { name: '销售部', parent_id: null, description: 'desc', status: 'DISABLED' });
  assert.deepEqual(org.normalizeCreateDepartmentInput({ name: 'X', parent_id: ID_A }), {
    name: 'X',
    parent_id: ID_A,
    description: null,
    status: 'ACTIVE',
  });
  assert.throws(() => org.normalizeCreateDepartmentInput({ name: '   ' }), /名称不能为空/);
  assert.throws(() => org.normalizeCreateDepartmentInput({ name: 'x'.repeat(101) }), /不能超过 100/);
  assert.throws(() => org.normalizeCreateDepartmentInput({ name: 'X', parent_id: 'bad' }), /parent_id 格式无效/);
  assert.throws(() => org.normalizeCreateDepartmentInput({ name: 'X', status: 'DELETED' }), /只能为 ACTIVE 或 DISABLED/);
  assert.throws(() => org.normalizeCreateDepartmentInput({ name: 'X', description: 123 }), /description 必须为字符串/);
});

test('resolveAvailability：已删除 > 过期 > 停用 > 可用', () => {
  const now = new Date('2026-12-30T00:00:00Z');
  assert.deepEqual(
    org.resolveAvailability({ status: 'ACTIVE', deleted_at: new Date('2026-01-01') }, now),
    { usable: false, effectiveStatus: 'DELETED', unavailableReason: 'deleted' },
  );
  assert.deepEqual(
    org.resolveAvailability({
      status: 'ACTIVE',
      is_temporary: true,
      expires_at: new Date('2026-12-29T00:00:00Z'),
    }, now),
    { usable: false, effectiveStatus: 'EXPIRED', unavailableReason: 'expired' },
  );
  assert.deepEqual(
    org.resolveAvailability({ status: 'DISABLED' }, now),
    { usable: false, effectiveStatus: 'DISABLED', unavailableReason: 'disabled' },
  );
  assert.deepEqual(
    org.resolveAvailability({
      status: 'ACTIVE',
      is_temporary: true,
      expires_at: new Date('2026-12-31T00:00:00Z'),
    }, now),
    { usable: true, effectiveStatus: 'ACTIVE', unavailableReason: null },
  );
});

test('computeSubtreeCounts：统计子树内生效组织数（含自身），与运行时时序口径一致', () => {
  const now = new Date('2026-12-30T00:00:00Z');
  const departments = [
    { department_id: ID_A, name: '总部', parent_id: null, status: 'ACTIVE' },
    { department_id: ID_B, name: '销售部', parent_id: ID_A, status: 'ACTIVE' },
    { department_id: ID_C, name: '停用组', parent_id: ID_B, status: 'DISABLED' },
    { department_id: ID_D, name: '过期组', parent_id: ID_B, status: 'ACTIVE', is_temporary: true, expires_at: new Date('2026-12-01T00:00:00Z') },
    // 已删除的绑定根：下级不会经它获得访问，自身生效数按 0 计
    { department_id: ID_E, name: '已删除组', parent_id: null, status: 'ACTIVE', deleted_at: new Date('2026-01-01') },
    { department_id: ID_F, name: '已删除组的下级', parent_id: ID_E, status: 'ACTIVE' },
  ];
  const counts = org.computeSubtreeCounts(departments, now);
  assert.deepEqual(counts.get(ID_A), { effectiveCount: 2, descendantCount: 4 });
  assert.deepEqual(counts.get(ID_B), { effectiveCount: 1, descendantCount: 3 });
  assert.deepEqual(counts.get(ID_C), { effectiveCount: 0, descendantCount: 1 });
  assert.deepEqual(counts.get(ID_D), { effectiveCount: 0, descendantCount: 1 });
  assert.deepEqual(counts.get(ID_E), { effectiveCount: 0, descendantCount: 0 });
  // 独立绑定的下级仍可生效（不受已删除父级影响）
  assert.deepEqual(counts.get(ID_F), { effectiveCount: 1, descendantCount: 1 });
});

test('computeSubtreeCounts：停用 / 过期根自身不计入，但可用下级仍计入', () => {
  const now = new Date('2026-12-30T00:00:00Z');
  const counts = org.computeSubtreeCounts([
    { department_id: ID_A, name: '停用根', parent_id: null, status: 'DISABLED' },
    { department_id: ID_B, name: '可用子部门', parent_id: ID_A, status: 'ACTIVE' },
  ], now);
  assert.deepEqual(counts.get(ID_A), { effectiveCount: 1, descendantCount: 2 });
});

test('formatOrganizationItem：保留不可用组织并带 unavailable_reason / effectiveCount', () => {
  const now = new Date('2026-12-30T00:00:00Z');
  const counts = new Map([[ID_A, { effectiveCount: 2, descendantCount: 3 }]]);
  const active = org.formatOrganizationItem(
    { department_id: ID_A, name: '总部', parent_id: null, status: 'ACTIVE' },
    { created_at: '2026-12-01T00:00:00.000Z' },
    { parentName: null, counts, now },
  );
  assert.equal(active.name, '总部');
  assert.equal(active.include_descendants, true);
  assert.equal(active.effective_status, 'ACTIVE');
  assert.equal(active.unavailable_reason, null);
  assert.equal(active.effectiveCount, 2);
  assert.equal(active.descendantCount, 3);
  assert.equal(active.usable, true);

  const deleted = org.formatOrganizationItem(
    { department_id: ID_B, name: '已删组织', parent_id: ID_A, status: 'ACTIVE', deleted_at: new Date('2026-02-01') },
    null,
    { parentName: '总部', counts, now },
  );
  assert.equal(deleted.effective_status, 'DELETED');
  assert.equal(deleted.unavailable_reason, 'deleted');
  assert.equal(deleted.usable, false);
  assert.equal(deleted.effectiveCount, 0);
  assert.equal(deleted.parent_name, '总部');
});

test('assertOrganizationAllowed：未限制 / 范围内 / 越界', () => {
  assert.doesNotThrow(() => org.assertOrganizationAllowed({ all: true, allowedIds: null }, [ID_A]));
  assert.doesNotThrow(() => org.assertOrganizationAllowed({ all: false, allowedIds: new Set([ID_A, ID_B]) }, [ID_A, ID_B]));
  assert.throws(
    () => org.assertOrganizationAllowed({ all: false, allowedIds: new Set([ID_A]) }, [ID_A, ID_B], { action: '绑定' }),
    (error) => error.status === 403 && /超出操作者的组织管理范围/.test(error.message) && /绑定/.test(error.message),
  );
});

test('resolveAllowedOrganizationIds：未设置 orgIds（null）不限制；多个来源取交集（无需 DB 的 all 分支）', async () => {
  assert.deepEqual(await org.resolveAllowedOrganizationIds([]), { all: true, allowedIds: null });
  assert.deepEqual(await org.resolveAllowedOrganizationIds([{ unrestricted: false, orgIds: null }]), { all: true, allowedIds: null });
  assert.deepEqual(await org.resolveAllowedOrganizationIds([{ unrestricted: true }]), { all: true, allowedIds: null });
});
