const { Op } = require('sequelize');
const { Permission, Role, RolePermission } = require('../models');
const { loadDepartmentRoles } = require('./roleBindingService');
const userPermissionService = require('./permissions/userPermissionService');

const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';

function toIdList(values) {
  return [...new Set((values || []).map((value) => String(value || '')).filter(Boolean))];
}

/**
 * 一组角色最终能拿到多少条「启用」权限。
 *
 * 先取 role_permissions 的权限 ID，再按 permissions.status 过滤：
 * 角色绑了权限但权限被停用，不算可用权限。
 */
async function countActivePermissions(roleIds) {
  const ids = toIdList(roleIds);
  if (!ids.length) return 0;

  const links = await RolePermission.findAll({
    where: { role_id: { [Op.in]: ids } },
    attributes: ['permission_id'],
    raw: true,
  });
  const permissionIds = toIdList(links.map((link) => link.permission_id));
  if (!permissionIds.length) return 0;

  return Permission.count({
    where: { permission_id: { [Op.in]: permissionIds }, status: 'ACTIVE' },
  });
}

/**
 * 权限 v3：按统一引擎统计角色 / 部门 / 全员来源实际会生效的权限。
 *
 * 新角色在「开通权限」里只写 user_permission_grants（不再写 role_permissions），
 * 旧覆盖校验会把这类角色误判为「未分配任何权限」，导致无法用该角色创建成员。
 * 这里补充 grants 维度的覆盖判断；旧 role_permissions 仍保留兼容。
 */
async function countV3Access({ effectiveRoleIds = [], departmentId = null } = {}) {
  const scopes = new Set();
  for (const roleId of effectiveRoleIds) {
    try {
      const effective = await userPermissionService.getEffectiveForRole(String(roleId));
      if (effective?.superAdmin === true) return { superAdmin: true, count: 1 };
      for (const item of effective?.items || []) {
        if (item?.scopeType && item?.scopeCode) scopes.add(`${item.scopeType}:${item.scopeCode}`);
      }
    } catch {
      // 单个角色读取失败不阻断其他角色判断
    }
  }
  try {
    const grants = await userPermissionService.listGrants({});
    for (const grant of grants || []) {
      if (!grant?.scopeType || !grant?.scopeCode) continue;
      if (grant.subjectType === 'all_users') {
        scopes.add(`${grant.scopeType}:${grant.scopeCode}`);
      } else if (
        grant.subjectType === 'department'
        && departmentId
        && String(grant.subjectId) === String(departmentId)
      ) {
        scopes.add(`${grant.scopeType}:${grant.scopeCode}`);
      }
    }
  } catch {
    // grants 读取失败时只按角色判断
  }
  return { superAdmin: false, count: scopes.size };
}

/**
 * 核算一个新成员「直接角色 ∪ 所属组织绑定角色」最终会不会是空权限。
 *
 * 为什么创建时就要拦：默认拒绝策略下，没有任何权限的账号能登录、能改密码，
 * 但几乎每个接口都会 403，用户和运维都会以为是系统坏了。
 * 这里只做「有没有」的判定，不放宽任何访问限制。
 *
 * @returns {Promise<{ok: boolean, reason?: string, message?: string, permissionCount?: number,
 *   requestedRoleIds?: string[], inheritedRoleIds?: string[], effectiveRoleIds?: string[]}>}
 */
async function resolveNewMemberCoverage({ roleIds = [], departmentId = null } = {}) {
  const requestedRoleIds = toIdList(roleIds);
  const requestedRoles = requestedRoleIds.length
    ? await Role.findAll({
      where: { role_id: { [Op.in]: requestedRoleIds } },
      attributes: ['role_id', 'role_name', 'code', 'status'],
    })
    : [];

  if (requestedRoles.length !== requestedRoleIds.length) {
    return {
      ok: false,
      reason: 'ROLE_NOT_FOUND',
      message: '部分角色不存在，请刷新角色列表后重试',
      requestedRoleIds,
      inheritedRoleIds: [],
      effectiveRoleIds: requestedRoleIds,
      permissionCount: 0,
    };
  }

  const disabledRoles = requestedRoles.filter((role) => role.status !== 'ACTIVE');
  if (disabledRoles.length) {
    return {
      ok: false,
      reason: 'ROLE_DISABLED',
      message: `所选角色已停用：${disabledRoles.map((role) => role.role_name).join('、')}。请换用启用状态的角色`,
      requestedRoleIds,
      inheritedRoleIds: [],
      effectiveRoleIds: requestedRoleIds,
      permissionCount: 0,
    };
  }

  // 组织继承角色：过期 / 停用的组织在 loadDepartmentRoles 里已经返回空数组
  const inheritedRoles = departmentId ? await loadDepartmentRoles(departmentId) : [];
  const activeInheritedRoles = inheritedRoles.filter((role) => role.status === 'ACTIVE');
  const inheritedRoleIds = activeInheritedRoles.map((role) => String(role.role_id));
  const effectiveRoleIds = toIdList([...requestedRoleIds, ...inheritedRoleIds]);

  if (!effectiveRoleIds.length) {
    return {
      ok: false,
      reason: 'NO_ROLE',
      message: '该用户没有任何可用权限：既没有选择直接角色，所属组织也没有绑定角色。请选择角色，或先给该组织绑定角色',
      requestedRoleIds,
      inheritedRoleIds,
      effectiveRoleIds,
      permissionCount: 0,
    };
  }

  const coverage = {
    ok: true,
    requestedRoleIds,
    inheritedRoleIds,
    effectiveRoleIds,
    permissionCount: 0,
  };

  // 超级管理员按约定拥有全部权限，不要求 role_permissions 逐条配齐
  const isSuperAdmin = [...requestedRoles, ...activeInheritedRoles]
    .some((role) => role.code === SUPER_ADMIN_ROLE_CODE);
  if (isSuperAdmin) {
    return { ...coverage, superAdmin: true };
  }

  const legacyCount = await countActivePermissions(effectiveRoleIds);
  let v3Result = { superAdmin: false, count: 0 };
  if (!legacyCount) {
    v3Result = await countV3Access({ effectiveRoleIds, departmentId });
    if (v3Result.superAdmin) {
      return { ...coverage, superAdmin: true };
    }
  }
  const permissionCount = legacyCount + v3Result.count;
  if (!permissionCount) {
    return {
      ...coverage,
      ok: false,
      reason: 'NO_PERMISSION',
      message: '所选角色（含组织继承角色）还没有分配任何权限，该用户创建后无法使用系统。请先给角色分配权限，或换用有权限的角色',
      permissionCount: 0,
    };
  }

  return { ...coverage, permissionCount };
}

module.exports = {
  resolveNewMemberCoverage,
  countActivePermissions,
  countV3Access,
};
