const { BizdataApiServicePermission, Application, IntegrationKey } = require('../../models');

/**
 * 访问限制是两个**独立维度**，不是四选一：
 *
 * 1. 内部访问策略（互斥三选一）：none 无限制 / role 限制角色 / department 限制组织
 *    —— 只作用于「用户令牌」。
 * 2. 对外访问（独立开关，两个多选）：
 *    - applicationIds：允许的 EADAF 平台应用（service_provider 里基于平台开发的应用，持应用 Token 调用）；
 *    - integrationKeyIds：允许的第三方应用（system/integration-key 里签发集成密钥的外部系统）。
 *    未开放（两个都为空）时，第三方集成密钥一律不能调；平台应用沿用内部策略（none 放行，role/department 拒绝）。
 *
 * 落库仍复用 BizdataApiServicePermission：role/department/application/integration_key 四种 grant_type 可共存。
 * 历史数据里 grant_type='application' 的授权同时被「集成密钥」兼容（授权枢轴是密钥归属应用）。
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
  const integrationKeyIds = pickGrantIds(permissions, 'integration_key');

  let mode = 'none';
  if (roleIds.length) mode = 'role';
  else if (departmentIds.length) mode = 'department';

  return {
    mode,
    roleIds: mode === 'role' ? roleIds : [],
    departmentIds: mode === 'department' ? departmentIds : [],
    applicationIds,
    integrationKeyIds,
    /** 派生：是否对外开放（平台应用或第三方应用任一非空） */
    externalAccess: applicationIds.length > 0 || integrationKeyIds.length > 0,
  };
}

function normalizeAccessRestriction(input) {
  if (!input || typeof input !== 'object') {
    return { mode: 'none', roleIds: [], departmentIds: [], applicationIds: [], integrationKeyIds: [] };
  }
  const mode = ['role', 'department'].includes(input.mode) ? input.mode : 'none';
  const roleIds = toIdList(input.roleIds);
  const departmentIds = toIdList(input.departmentIds);
  // 对外访问与内部策略正交：无论 mode 是什么都保留
  const applicationIds = toIdList(input.applicationIds);
  const integrationKeyIds = toIdList(input.integrationKeyIds);
  if (mode === 'role') {
    return { mode, roleIds, departmentIds: [], applicationIds, integrationKeyIds };
  }
  if (mode === 'department') {
    return { mode, roleIds: [], departmentIds, applicationIds, integrationKeyIds };
  }
  return { mode: 'none', roleIds: [], departmentIds: [], applicationIds, integrationKeyIds };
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
  // 对外访问是独立维度：平台应用 + 第三方应用各写各的 grant_type，互不覆盖
  normalized.applicationIds.forEach((grantId) => {
    rows.push({
      api_service_id: apiServiceId,
      grant_type: 'application',
      grant_id: grantId,
      actions: ['invoke'],
    });
  });
  normalized.integrationKeyIds.forEach((grantId) => {
    rows.push({
      api_service_id: apiServiceId,
      grant_type: 'integration_key',
      grant_id: grantId,
      actions: ['invoke'],
    });
  });

  if (rows.length) {
    await BizdataApiServicePermission.bulkCreate(rows, { transaction });
  }
  return normalized;
}

function deny(message) {
  return Object.assign(new Error(message), { status: 403, error_code: 'APP_NOT_ALLOWED' });
}

function assertAccessAllowed(service, authContext, { bypass = false } = {}) {
  if (bypass) return;
  const securityConfig = service?.securityConfig || service?.security_config || {};
  if (securityConfig.bypassAccessControlInTest === true && bypass) return;

  const permissions = service?.permissions || [];
  const restriction = permissionsToAccessRestriction(permissions);

  // 第三方集成密钥：看「允许的第三方应用」；历史数据（grant_type=application，
  // 授权枢轴是密钥归属应用）继续兼容，避免存量授权失效。
  if (authContext?.kind === 'integration_key') {
    const keyId = String(authContext.keyId || '');
    const applicationId = String(authContext.applicationId || '');
    const allowedByKey = Boolean(keyId) && restriction.integrationKeyIds.includes(keyId);
    const allowedByLegacyApp = Boolean(applicationId) && restriction.applicationIds.includes(applicationId);
    if (!allowedByKey && !allowedByLegacyApp) {
      throw deny('该 API 未开放给该第三方应用，或该应用不在允许列表');
    }
    return;
  }

  // 平台应用令牌：配了「允许的平台应用」就按名单放行；没配则沿用内部策略
  // （none 放行、role/department 拒绝——平台应用没有用户身份）。
  if (authContext?.kind === 'application') {
    const applicationId = String(authContext.applicationId || '');
    if (restriction.applicationIds.length) {
      if (!applicationId || !restriction.applicationIds.includes(applicationId)) {
        throw deny('该 API 未开放给该平台应用，或该应用不在允许列表');
      }
      return;
    }
    if (restriction.mode === 'none') return;
    throw deny('该 API 要求用户身份，平台应用令牌不能调用');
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

/**
 * 访问规则的可选项：平台应用（带 api_data_scope，供「当前域对应应用默认选中」）
 * + 第三方应用（集成密钥，含归属平台应用名）。
 */
async function listAccessRuleOptions() {
  const [apps, keys] = await Promise.all([
    Application.findAll({
      where: { status: 'ACTIVE' },
      attributes: ['application_id', 'code', 'name', 'api_data_scope'],
      raw: true,
    }),
    IntegrationKey.findAll({
      attributes: ['key_id', 'code', 'name', 'application_id', 'status', 'is_default'],
      raw: true,
    }),
  ]);
  const appMap = new Map(apps.map((app) => [String(app.application_id), app]));
  return {
    platformApplications: apps
      .map((app) => {
        const scope = app.api_data_scope || {};
        return {
          id: String(app.application_id),
          code: app.code,
          name: app.name,
          domainCodes: Array.isArray(scope.domainCodes) ? scope.domainCodes.map(String) : [],
          serviceCodes: Array.isArray(scope.serviceCodes) ? scope.serviceCodes.map(String) : [],
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    thirdPartyApplications: keys
      .map((key) => ({
        id: String(key.key_id),
        code: key.code,
        name: key.name,
        status: key.status,
        isDefault: Boolean(key.is_default),
        applicationId: String(key.application_id || ''),
        applicationName: appMap.get(String(key.application_id))?.name || '',
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

module.exports = {
  syncPermissions,
  normalizeAccessRestriction,
  permissionsToAccessRestriction,
  assertAccessAllowed,
  listAccessRuleOptions,
};
