'use strict';

/**
 * 应用 ↔ 组织（部门）访问范围。
 *
 * 产品约定（2026-12）：
 * - 一个平台应用可以绑定多个组织；
 * - 应用一旦绑定组织，只有绑定组织**及其所有下级部门**的成员能通过 SSO 进入该应用；
 * - 超级管理员（直接绑定 SUPER_ADMIN 角色）不受限制；
 * - 应用令牌（`type: application`，由 app_secret 换取）代表应用自身，不受组织限制影响，
 *   这样业务应用 BFF 用应用令牌访问平台 API 的链路保持不变。
 *
 * 组织匹配只认 `department_id`，不认名称；部门改名不影响绑定关系。
 */

const { QueryTypes } = require('sequelize');
const {
  sequelize,
  DepartmentApplication,
  Department,
  User,
  UserRole,
  Role,
} = require('../models');
const SCHEMA = require('../models/schemaName');
const { isDepartmentUsableById } = require('./roleBindingService');

const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
const MAX_BOUND_DEPARTMENTS_IN_MESSAGE = 5;

/** 只认用户直接绑定的 SUPER_ADMIN 角色，不认组织继承（与 requireSuperAdmin / 内置 API 鉴权一致） */
async function isSuperAdminUser(userId) {
  if (!userId) return false;
  const userRoles = await UserRole.findAll({
    where: { user_id: userId },
    attributes: ['role_id'],
  });
  const roleIds = userRoles.map((row) => String(row.role_id)).filter(Boolean);
  if (!roleIds.length) return false;
  const roles = await Role.findAll({
    where: { role_id: roleIds },
    attributes: ['code'],
  });
  return roles.some((role) => role.code === SUPER_ADMIN_ROLE_CODE);
}

/** 应用绑定的组织 ID（直接绑定，不含下级） */
async function listBoundDepartmentIds(applicationId) {
  if (!applicationId) return [];
  const rows = await DepartmentApplication.findAll({
    where: { application_id: applicationId },
    attributes: ['department_id'],
  });
  return [...new Set(rows.map((row) => String(row.department_id)).filter(Boolean))];
}

/**
 * 把组织 ID 展开成「自身 + 所有下级部门」。
 *
 * 用递归 CTE 实时算，不依赖 department_closure（历史数据里闭包表可能不全）。
 * 只排除软删除部门；部门停用/过期在最后按用户实际部门判定。
 */
async function expandDepartmentSubtree(departmentIds) {
  const ids = [...new Set((departmentIds || []).map(String).filter(Boolean))];
  if (!ids.length) return [];
  const rows = await sequelize.query(
    `WITH RECURSIVE subtree AS (
       SELECT department_id
       FROM "${SCHEMA}"."departments"
       WHERE department_id IN (:ids) AND deleted_at IS NULL
       UNION
       SELECT d.department_id
       FROM "${SCHEMA}"."departments" d
       INNER JOIN subtree s ON d.parent_id = s.department_id
       WHERE d.deleted_at IS NULL
     )
     SELECT department_id FROM subtree`,
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => String(row.department_id));
}

/** 绑定组织的展示信息（用于拒绝时的说明文案） */
async function listBoundDepartments(departmentIds) {
  const ids = [...new Set((departmentIds || []).map(String).filter(Boolean))];
  if (!ids.length) return [];
  const rows = await Department.findAll({
    where: { department_id: ids },
    attributes: ['department_id', 'name'],
    order: [['created_at', 'ASC']],
  });
  return rows.map((row) => ({
    department_id: String(row.department_id),
    name: row.name,
  }));
}

/**
 * 评估用户能否通过 SSO 进入应用。
 *
 * @param {{ applicationId: string, userId?: string|null }} params
 * @returns {Promise<{
 *   allowed: boolean,
 *   reason: 'no_binding'|'super_admin'|'department_matched'|'not_authenticated'|'user_inactive'|'department_missing'|'department_not_bound'|'department_inactive',
 *   boundDepartmentIds: string[],
 *   boundDepartments: Array<{department_id: string, name: string}>,
 *   departmentId: string|null,
 * }>}
 */
async function evaluateUserApplicationAccess({ applicationId, userId }) {
  const boundDepartmentIds = await listBoundDepartmentIds(applicationId);
  if (!boundDepartmentIds.length) {
    return {
      allowed: true,
      reason: 'no_binding',
      boundDepartmentIds: [],
      boundDepartments: [],
      departmentId: null,
    };
  }

  const boundDepartments = await listBoundDepartments(boundDepartmentIds);

  if (!userId) {
    return {
      allowed: false,
      reason: 'not_authenticated',
      boundDepartmentIds,
      boundDepartments,
      departmentId: null,
    };
  }

  if (await isSuperAdminUser(userId)) {
    return {
      allowed: true,
      reason: 'super_admin',
      boundDepartmentIds,
      boundDepartments,
      departmentId: null,
    };
  }

  const user = await User.findByPk(userId, {
    attributes: ['user_id', 'department_id', 'status'],
  });
  if (!user || user.status !== 'ACTIVE') {
    return {
      allowed: false,
      reason: 'user_inactive',
      boundDepartmentIds,
      boundDepartments,
      departmentId: null,
    };
  }

  const departmentId = user.department_id ? String(user.department_id) : null;
  if (!departmentId) {
    return {
      allowed: false,
      reason: 'department_missing',
      boundDepartmentIds,
      boundDepartments,
      departmentId: null,
    };
  }

  const allowedDepartmentIds = await expandDepartmentSubtree(boundDepartmentIds);
  if (!allowedDepartmentIds.includes(departmentId)) {
    return {
      allowed: false,
      reason: 'department_not_bound',
      boundDepartmentIds,
      boundDepartments,
      departmentId,
    };
  }

  // 用户实际部门停用 / 临时组过期后，组织绑定不再能换来访问
  if (!(await isDepartmentUsableById(departmentId))) {
    return {
      allowed: false,
      reason: 'department_inactive',
      boundDepartmentIds,
      boundDepartments,
      departmentId,
    };
  }

  return {
    allowed: true,
    reason: 'department_matched',
    boundDepartmentIds,
    boundDepartments,
    departmentId,
  };
}

/** 统一的中文拒绝原因，供 OAuth / SSO / 登录页直接展示 */
function buildAppOrgDeniedMessage(access) {
  const departments = (access?.boundDepartments || [])
    .slice(0, MAX_BOUND_DEPARTMENTS_IN_MESSAGE)
    .map((item) => `${item.name}（${item.department_id}）`)
    .join('、');
  const more = (access?.boundDepartments || []).length > MAX_BOUND_DEPARTMENTS_IN_MESSAGE
    ? ' 等'
    : '';
  const scope = departments
    ? `该应用仅限绑定组织及其下级部门的成员访问：${departments}${more}。`
    : '该应用未绑定任何组织。';

  if (access?.reason === 'department_missing' || access?.reason === 'user_inactive') {
    return `当前账号未归属任何有效组织，无法访问该应用。${scope}超级管理员不受限制。`;
  }
  if (access?.reason === 'department_inactive') {
    return `当前账号所属组织已停用或已过期，无法访问该应用。${scope}超级管理员不受限制。`;
  }
  if (access?.reason === 'not_authenticated') {
    return `请先登录后再访问该应用。${scope}超级管理员不受限制。`;
  }
  const current = access?.departmentId ? `（当前部门 ID：${access.departmentId}）` : '';
  return `当前账号所属组织不在该应用的可访问范围内${current}。${scope}超级管理员不受限制。`;
}

module.exports = {
  isSuperAdminUser,
  listBoundDepartmentIds,
  expandDepartmentSubtree,
  evaluateUserApplicationAccess,
  buildAppOrgDeniedMessage,
  SUPER_ADMIN_ROLE_CODE,
};
