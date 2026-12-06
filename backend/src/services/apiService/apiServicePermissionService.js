const { BizdataApiServicePermission } = require('../../models');

/**
 * 访问限制四档：
 * - none        无限制（默认）：应用 Token / 用户令牌 / 集成密钥均可调用；
 * - role        限制角色：仅命中角色的用户令牌；
 * - department  限制组织：仅命中组织的用户令牌；
 * - application 外部应用访问：**只认集成密钥**，且密钥所属应用须在允许列表内。
 *               应用 Token 在该模式下会被拒（第三方必须持 API Key），
 *               内部 BFF 若也要用同一能力，应另建 `*ForVendor` 对外专用服务。
 */
function permissionsToAccessRestriction(permissions = []) {
  if (!permissions.length) {
    return { mode: 'none', roleIds: [], departmentIds: [], applicationIds: [] };
  }
  const applicationIds = permissions
    .filter((p) => p.grantType === 'application' || p.grant_type === 'application')
    .map((p) => p.grantId || p.grant_id)
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map(String);
  const roleIds = permissions
    .filter((p) => p.grantType === 'role' || p.grant_type === 'role')
    .map((p) => p.grantId || p.grant_id)
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map(String);
  const departmentIds = permissions
    .filter((p) => p.grantType === 'department' || p.grant_type === 'department')
    .map((p) => p.grantId || p.grant_id)
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map(String);
  if (applicationIds.length) {
    return { mode: 'application', applicationIds, roleIds: [], departmentIds: [] };
  }
  if (roleIds.length) {
    return { mode: 'role', roleIds, departmentIds: [], applicationIds: [] };
  }
  if (departmentIds.length) {
    return { mode: 'department', roleIds: [], departmentIds, applicationIds: [] };
  }
  return { mode: 'none', roleIds: [], departmentIds: [], applicationIds: [] };
}

/** 归一化 ID 列表：丢掉 null/undefined/空串，避免 String(null) === 'null' 混进白名单 */
function toIdList(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map((value) => String(value).trim())
    .filter(Boolean);
}

function normalizeAccessRestriction(input) {
  if (!input || typeof input !== 'object') {
    return { mode: 'none', roleIds: [], departmentIds: [], applicationIds: [] };
  }
  const mode = ['role', 'department', 'application'].includes(input.mode) ? input.mode : 'none';
  const roleIds = toIdList(input.roleIds);
  const departmentIds = toIdList(input.departmentIds);
  const applicationIds = toIdList(input.applicationIds);
  if (mode === 'application') {
    return { mode, applicationIds, roleIds: [], departmentIds: [] };
  }
  if (mode === 'role') return { mode, roleIds, departmentIds: [], applicationIds: [] };
  if (mode === 'department') return { mode, roleIds: [], departmentIds, applicationIds: [] };
  return { mode: 'none', roleIds: [], departmentIds: [], applicationIds: [] };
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
  } else if (normalized.mode === 'application') {
    normalized.applicationIds.forEach((grantId) => {
      rows.push({
        api_service_id: apiServiceId,
        grant_type: 'application',
        grant_id: grantId,
        actions: ['invoke'],
      });
    });
  }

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

  // 外部应用访问：只认集成密钥，且密钥所属应用必须在允许列表内。
  // 应用 Token 在这里被显式拒绝——外部厂商必须持我方签发的 API Key。
  if (restriction.mode === 'application') {
    if (authContext?.kind !== 'integration_key') {
      throw Object.assign(new Error('该 API 仅允许外部应用持 API Key 调用'), {
        status: 403,
        error_code: 'API_KEY_REQUIRED',
      });
    }
    const applicationId = String(authContext.applicationId || '');
    if (!restriction.applicationIds.includes(applicationId)) {
      throw Object.assign(new Error('该应用未被允许访问此 API'), {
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
