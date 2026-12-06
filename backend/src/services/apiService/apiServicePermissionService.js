const { BizdataApiServicePermission } = require('../../models');

/**
 * 访问限制是两个**独立维度**，不是四选一：
 *
 * 1. 内部访问策略（互斥三选一）：none 无限制 / role 限制角色 / department 限制组织
 *    —— 只作用于「用户令牌」；应用令牌在 role/department 下会被拒（它没有用户身份）。
 * 2. 外部应用访问（独立开关）：applicationIds 非空表示「允许这些外部应用持集成密钥调用」。
 *    —— 与内部策略正交：一个服务可以「限制用户角色」同时「开放给外部应用」。
 *    —— 未开放（applicationIds 为空）时，集成密钥一律不能调，即使内部策略是「无限制」。
 *
 * 落库仍复用 BizdataApiServicePermission：role/department/application 三种 grant_type 可共存。
 */

function toIdList(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map((value) => String(value).trim())
    .filter(Boolean);
}

function pickGrantIds(permissions, grantType) {
  return permissions
    .filter((p) => p.grantType === grantType || p.grant_type === grantType)
    .map((p) => p.grantId || p.grant_id)
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map(String);
}

function permissionsToAccessRestriction(permissions = []) {
  const roleIds = pickGrantIds(permissions, 'role');
  const departmentIds = pickGrantIds(permissions, 'department');
  const applicationIds = pickGrantIds(permissions, 'application');

  let mode = 'none';
  if (roleIds.length) mode = 'role';
  else if (departmentIds.length) mode = 'department';

  return {
    mode,
    roleIds: mode === 'role' ? roleIds : [],
    departmentIds: mode === 'department' ? departmentIds : [],
    applicationIds,
    /** 派生：是否对外开放（等价于 applicationIds 非空） */
    externalAccess: applicationIds.length > 0,
  };
}

function normalizeAccessRestriction(input) {
  if (!input || typeof input !== 'object') {
    return { mode: 'none', roleIds: [], departmentIds: [], applicationIds: [] };
  }
  const mode = ['role', 'department'].includes(input.mode) ? input.mode : 'none';
  const roleIds = toIdList(input.roleIds);
  const departmentIds = toIdList(input.departmentIds);
  // 外部应用访问与内部策略正交：无论 mode 是什么都保留
  const applicationIds = toIdList(input.applicationIds);
  if (mode === 'role') {
    return { mode, roleIds, departmentIds: [], applicationIds };
  }
  if (mode === 'department') {
    return { mode, roleIds: [], departmentIds, applicationIds };
  }
  return { mode: 'none', roleIds: [], departmentIds: [], applicationIds };
}

async function syncPermissions(apiServiceId, accessRestriction, transaction) {
  const normalized = normalizeAccessRestriction(accessRestriction);
  await BizdataApiServicePermission.destroy({
    where: { api_service_id: apiServiceId },
    transaction,
  });

  const rows = [];
  if (normalized.mode === 'role') {
    normalized.roleIds.forEach((grantId) => {
      rows.push({
        api_service_id: apiServiceId,
        grant_type: 'role',
        grant_id: grantId,
        actions: ['invoke'],
      });
    });
  } else if (normalized.mode === 'department') {
    normalized.departmentIds.forEach((grantId) => {
      rows.push({
        api_service_id: apiServiceId,
        grant_type: 'department',
        grant_id: grantId,
        actions: ['invoke'],
      });
    });
  }
  // 外部应用访问是独立维度：与内部策略同时写，互不覆盖
  normalized.applicationIds.forEach((grantId) => {
    rows.push({
      api_service_id: apiServiceId,
      grant_type: 'application',
      grant_id: grantId,
      actions: ['invoke'],
    });
  });

  if (rows.length) {
    await BizdataApiServicePermission.bulkCreate(rows, { transaction });
  }
  return normalized;
}

function assertAccessAllowed(service, authContext, { bypass = false } = {}) {
  if (bypass) return;
  const securityConfig = service?.securityConfig || service?.security_config || {};
  if (securityConfig.bypassAccessControlInTest === true && bypass) return;

  const permissions = service?.permissions || [];
  const restriction = permissionsToAccessRestriction(permissions);

  // 集成密钥只看「外部应用访问」这一个独立维度：未开放或应用不在列表 → 拒。
  // 内部策略（无限制/角色/组织）对它没有意义——外部厂商不是平台用户。
  if (authContext?.kind === 'integration_key') {
    const applicationId = String(authContext.applicationId || '');
    if (!restriction.applicationIds.includes(applicationId)) {
      throw Object.assign(new Error('该 API 未开放给外部应用，或该应用不在允许列表'), {
        status: 403,
        error_code: 'APP_NOT_ALLOWED',
      });
    }
    return;
  }

  if (restriction.mode === 'none') return;

  if (!authContext || authContext.kind !== 'user') {
    throw Object.assign(new Error('无权访问该 API 服务'), { status: 403 });
  }

  if (restriction.mode === 'role') {
    const userRoleIds = (authContext.roleIds || []).map(String);
    const allowed = restriction.roleIds.some((id) => userRoleIds.includes(id));
    if (!allowed) {
      throw Object.assign(new Error('无权访问：角色不满足'), { status: 403 });
    }
    return;
  }

  if (restriction.mode === 'department') {
    const deptId = authContext.departmentId ? String(authContext.departmentId) : null;
    if (!deptId || !restriction.departmentIds.includes(deptId)) {
      throw Object.assign(new Error('无权访问：组织不满足'), { status: 403 });
    }
  }
}

module.exports = {
  syncPermissions,
  normalizeAccessRestriction,
  permissionsToAccessRestriction,
  assertAccessAllowed,
};
