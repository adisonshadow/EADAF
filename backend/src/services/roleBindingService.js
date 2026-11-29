const { Role, Department } = require('../models');
const { isDepartmentUsableForInheritance } = require('./departmentExpiry');

function formatRole(role) {
  const row = role.toJSON ? role.toJSON() : role;
  return {
    role_id: row.role_id,
    role_name: row.role_name,
    code: row.code,
    status: row.status
  };
}

function mergeRolesById(...roleLists) {
  const map = new Map();
  roleLists.flat().forEach((role) => {
    if (role?.role_id) {
      map.set(role.role_id, formatRole(role));
    }
  });
  return Array.from(map.values());
}

const ROLE_ATTRIBUTES = ['role_id', 'role_name', 'code', 'status'];

/**
 * 组织（部门）绑定的角色。
 *
 * 默认只返回「现在仍生效」的：停用 / 归档 / 临时组过期的组织一律返回空数组，
 * 这样调用方（成员详情、登录态、内置 API 鉴权）拿到的就是失效后的结果。
 * 需要展示配置本身（组织详情页）时传 includeInactive: true。
 */
async function loadDepartmentRoles(departmentId, { includeInactive = false } = {}) {
  if (!departmentId) return [];
  const department = await Department.findByPk(departmentId, {
    include: [{
      model: Role,
      attributes: ROLE_ATTRIBUTES,
      through: { attributes: [] },
      required: false,
    }]
  });
  if (!department) return [];
  if (!includeInactive && !isDepartmentUsableForInheritance(department)) return [];
  return (department.Roles || []).map(formatRole);
}

/**
 * 成员从所属组织继承的角色。
 * 组织过期 / 停用 → 返回空数组（过期即撤销，无需定时任务）。
 */
async function loadInheritedRolesForUser(user) {
  const departmentId = user?.department_id || user?.departmentId;
  if (!departmentId) return [];
  return loadDepartmentRoles(departmentId);
}

/** 组织状态缓存：只缓存配置，是否过期仍按当前时间实时算 */
const departmentStateCache = new Map();
const DEPARTMENT_STATE_TTL_MS = 30 * 1000;

async function loadDepartmentState(departmentId) {
  if (!departmentId) return null;
  const key = String(departmentId);
  const cached = departmentStateCache.get(key);
  if (cached && Date.now() - cached.cachedAt < DEPARTMENT_STATE_TTL_MS) return cached;

  const department = await Department.findByPk(key, {
    attributes: ['department_id', 'status', 'is_temporary', 'expires_at'],
  });
  const entry = department
    ? {
      department_id: department.department_id,
      status: department.status,
      is_temporary: department.is_temporary,
      expires_at: department.expires_at,
      cachedAt: Date.now(),
    }
    : null;
  if (entry) departmentStateCache.set(key, entry);
  else departmentStateCache.delete(key);
  return entry;
}

/** 组织当前是否可用于权限判定（内置 API 的「组织」访问限制用） */
async function isDepartmentUsableById(departmentId, now = new Date()) {
  const state = await loadDepartmentState(departmentId);
  if (!state) return false;
  return isDepartmentUsableForInheritance(state, now);
}

/** 组织配置变化后清缓存（过期时间/状态改了要马上生效） */
function invalidateDepartmentStateCache(departmentId) {
  if (departmentId) departmentStateCache.delete(String(departmentId));
  else departmentStateCache.clear();
}

async function assignRolesToEntity(entity, roleIds, { transaction } = {}) {
  const uniqueIds = [...new Set((roleIds || []).filter(Boolean))];
  if (!uniqueIds.length) {
    await entity.setRoles([], { transaction });
    return [];
  }
  const roles = await Role.findAll({ where: { role_id: uniqueIds }, transaction });
  if (roles.length !== uniqueIds.length) {
    const err = new Error('部分角色不存在');
    err.status = 400;
    throw err;
  }
  await entity.setRoles(roles, { transaction });
  return roles.map(formatRole);
}

module.exports = {
  formatRole,
  mergeRolesById,
  loadDepartmentRoles,
  loadInheritedRolesForUser,
  isDepartmentUsableById,
  invalidateDepartmentStateCache,
  assignRolesToEntity
};
