'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isDepartmentExpired,
  isDepartmentUsableForInheritance,
  withExpiryState,
  normalizeTemporaryFields,
} = require('./departmentExpiry');

const NOW = new Date('2026-11-30T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;

test('只有「临时组 + 有过期时间 + 已到点」才算过期', () => {
  assert.equal(isDepartmentExpired({ is_temporary: false, expires_at: null }, NOW), false);
  assert.equal(
    isDepartmentExpired({ is_temporary: true, expires_at: new Date(NOW.getTime() + HOUR) }, NOW),
    false,
  );
  assert.equal(
    isDepartmentExpired({ is_temporary: true, expires_at: new Date(NOW.getTime() - HOUR) }, NOW),
    true,
  );
  // 时间刚好等于当前时刻：视为已过期（不给多一秒的窗口）
  assert.equal(isDepartmentExpired({ is_temporary: true, expires_at: NOW }, NOW), true);
  // 脏数据：临时组但没时间，不判过期，交给约束/接口兜底
  assert.equal(isDepartmentExpired({ is_temporary: true, expires_at: null }, NOW), false);
});

test('停用或过期都不再给成员继承角色', () => {
  const future = new Date(NOW.getTime() + HOUR);
  const past = new Date(NOW.getTime() - HOUR);
  assert.equal(
    isDepartmentUsableForInheritance({ status: 'ACTIVE', is_temporary: false }, NOW),
    true,
  );
  assert.equal(
    isDepartmentUsableForInheritance({ status: 'DISABLED', is_temporary: false }, NOW),
    false,
  );
  assert.equal(
    isDepartmentUsableForInheritance({ status: 'ACTIVE', is_temporary: true, expires_at: future }, NOW),
    true,
  );
  assert.equal(
    isDepartmentUsableForInheritance({ status: 'ACTIVE', is_temporary: true, expires_at: past }, NOW),
    false,
  );
});

test('withExpiryState 统一输出 expired / effective_status / ISO 时间', () => {
  const expired = withExpiryState(
    { department_id: 'd1', status: 'ACTIVE', is_temporary: true, expires_at: new Date(NOW.getTime() - HOUR) },
    NOW,
  );
  assert.equal(expired.expired, true);
  assert.equal(expired.effective_status, 'EXPIRED');
  assert.equal(expired.is_temporary, true);
  assert.match(expired.expires_at, /^\d{4}-\d{2}-\d{2}T/);

  const normal = withExpiryState({ department_id: 'd2', status: 'ACTIVE', is_temporary: false }, NOW);
  assert.equal(normal.expired, false);
  assert.equal(normal.effective_status, 'ACTIVE');
  assert.equal(normal.expires_at, null);

  const inactive = withExpiryState({ status: 'DISABLED', is_temporary: false }, NOW);
  assert.equal(inactive.effective_status, 'DISABLED');
  assert.equal(inactive.expired, false);
});

test('normalizeTemporaryFields：临时组必须有过期时间', () => {
  assert.throws(() => normalizeTemporaryFields({ is_temporary: true }), /临时组必须设置过期时间/);
  assert.throws(
    () => normalizeTemporaryFields({ is_temporary: true, expires_at: 'not-a-date' }),
    /过期时间格式不正确/,
  );

  const ok = normalizeTemporaryFields({ is_temporary: true, expires_at: '2026-12-01T10:00:00.000Z' });
  assert.equal(ok.is_temporary, true);
  assert.equal(ok.expires_at.toISOString(), '2026-12-01T10:00:00.000Z');
});

test('normalizeTemporaryFields：非临时组会清空过期时间', () => {
  const cleared = normalizeTemporaryFields({ is_temporary: false, expires_at: '2026-12-01T10:00:00.000Z' });
  assert.deepEqual(cleared, { is_temporary: false, expires_at: null });

  // 仍是临时组却把过期时间清空：直接拒绝，避免留下"没有到期时间"的临时组
  const current = { is_temporary: true, expires_at: new Date('2026-12-05T00:00:00.000Z') };
  assert.throws(() => normalizeTemporaryFields({ expires_at: null }, current), /临时组必须设置过期时间/);
});

test('normalizeTemporaryFields：只改过期时间也能延长 / 提前', () => {
  const current = { is_temporary: true, expires_at: new Date('2026-12-05T00:00:00.000Z') };
  const extended = normalizeTemporaryFields({ expires_at: '2026-12-20T00:00:00.000Z' }, current);
  assert.equal(extended.is_temporary, true);
  assert.equal(extended.expires_at.toISOString(), '2026-12-20T00:00:00.000Z');

  const earlier = normalizeTemporaryFields({ expires_at: '2026-11-01T00:00:00.000Z' }, current);
  assert.equal(earlier.expires_at.toISOString(), '2026-11-01T00:00:00.000Z');
});

test('normalizeTemporaryFields：把临时组改回常设组会清空时间', () => {
  const current = { is_temporary: true, expires_at: new Date('2026-12-05T00:00:00.000Z') };
  const result = normalizeTemporaryFields({ is_temporary: false }, current);
  assert.deepEqual(result, { is_temporary: false, expires_at: null });
});
