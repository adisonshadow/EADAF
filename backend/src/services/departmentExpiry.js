'use strict';

/**
 * 组织（部门）的「临时组」语义。
 *
 * 规则：
 * - `is_temporary=false`：常设组织，永不因时间失效；
 * - `is_temporary=true`：必须有 `expires_at`，到期后组织绑定的角色不再被成员继承；
 * - 过期不是把 `status` 改掉，而是**读时判定**：把系统时间作为唯一依据，
 *   不依赖定时任务，也就不存在"任务没跑/跑晚了"的窗口。
 *
 * 为了让前端与接口口径一致，统一输出：
 *   expired: boolean           —— 是否已过期
 *   effective_status: string   —— EXPIRED | status（ACTIVE / DISABLED / ARCHIVED）
 */

const EXPIRED_STATUS = 'EXPIRED';

/** 把各种输入（Date / ISO 字符串 / 时间戳）转成 Date；非法返回 null */
function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 兼容 true / 'true' / 1 / 'on' 这类输入 */
function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined || value === '') return false;
  if (typeof value === 'number') return value !== 0;
  return ['true', '1', 'on', 'yes'].includes(String(value).trim().toLowerCase());
}

function isTemporary(dept) {
  return toBoolean(dept?.is_temporary);
}

/** 是否已过期：只有「临时组 + 有过期时间 + 时间已到」才算 */
function isDepartmentExpired(dept, now = new Date()) {
  if (!dept) return false;
  if (!isTemporary(dept)) return false;
  const expiresAt = toDate(dept.expires_at);
  if (!expiresAt) return false;
  return expiresAt.getTime() <= now.getTime();
}

/**
 * 组织当前是否还能给成员带来权限。
 * 停用 / 归档 / 临时组过期都算失效；两者可以叠加。
 */
function isDepartmentUsableForInheritance(dept, now = new Date()) {
  if (!dept) return false;
  if (String(dept.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') return false;
  return !isDepartmentExpired(dept, now);
}

/** 给接口返回的组织对象补上 expired / effective_status（不改原对象） */
function withExpiryState(dept, now = new Date()) {
  if (!dept) return dept;
  const json = typeof dept.toJSON === 'function' ? dept.toJSON() : { ...dept };
  const expired = isDepartmentExpired(json, now);
  return {
    ...json,
    is_temporary: isTemporary(json),
    expires_at: toDate(json.expires_at) ? toDate(json.expires_at).toISOString() : null,
    expired,
    effective_status: expired ? EXPIRED_STATUS : String(json.status || 'ACTIVE').toUpperCase(),
  };
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400, expose: true });
}

/**
 * 归一化创建/更新时的临时组字段。
 *
 * - 只更新其中一个字段时，另一个沿用 `current`（例如只想延长过期时间）；
 * - `is_temporary=false` 会清空 `expires_at`；
 * - `is_temporary=true` 必须有合法的过期时间（允许填过去的时间 = 立即失效）。
 *
 * @param {object} body 请求体
 * @param {object} current 当前记录（创建时传空对象）
 * @returns {{ is_temporary: boolean, expires_at: Date|null }}
 */
function normalizeTemporaryFields(body = {}, current = {}) {
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  const temporary = has('is_temporary') ? toBoolean(body.is_temporary) : isTemporary(current);

  let expiresAt = has('expires_at') ? toDate(body.expires_at) : toDate(current.expires_at);
  if (has('expires_at') && body.expires_at !== null && body.expires_at !== '' && !expiresAt) {
    throw badRequest('过期时间格式不正确');
  }

  if (!temporary) {
    return { is_temporary: false, expires_at: null };
  }
  if (!expiresAt) {
    throw badRequest('临时组必须设置过期时间');
  }
  return { is_temporary: true, expires_at: expiresAt };
}

module.exports = {
  EXPIRED_STATUS,
  toDate,
  toBoolean,
  isTemporary,
  isDepartmentExpired,
  isDepartmentUsableForInheritance,
  withExpiryState,
  normalizeTemporaryFields,
};
