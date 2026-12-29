const { BizdataApiServicePermission, Application, IntegrationKey } = require('../../models');

const SYSTEM_APPLICATION_CODE = 'EADAF';

/**
 * 业务 API 访问判定（权限 v3，2026-12）。
 *
 * 1. 应用 Token：唯一依据是 `application_permissions` 里该应用的 `BUSINESS_API`
 *    是否包含本 API 的 code；系统内置应用 `EADAF` 恒放行。不再读取服务侧
 *    `api_service_permissions.grant_type=application` 作为平台应用授权。
 * 2. 用户 Token：交给 `UserPermissionService.hasBusinessApi(userId, service.code, { appId })`，
 *    来源包括 all_users / 角色 / 用户 / 组织 / 职责 / app_bound_org。`appId` 必须是
 *    `authContext.trustedApplicationId`（来自验签令牌的应用声明），不能是 `?app=`
 *    或未验签的 `ssoApplicationId`；令牌自带的 roleIds / departmentId 一律不采信。
 *    旧服务侧 `mode=role/department` 运行时不再生效；旧 `mode=none` 由 core 回填为
 *    `app_bound_org`。
 * 3. 第三方集成密钥：保留服务侧 `integration_key` 名单机制；历史
 *    `grant_type=application` 名单继续按密钥归属应用兼容，避免存量授权失效。
 *    该机制独立于新应用权限，不受其影响。
 *
 * 落库仍复用 BizdataApiServicePermission：role/department/application/integration_key
 * 四种 grant_type 可共存（旧表保留一个版本用于回滚 / 集成密钥兼容）。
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

function denyUser(message = '无权访问该 API 服务：未开通该业务 API 的用户权限') {
  return Object.assign(new Error(message), { status: 403, error_code: 'PERMISSION_DENIED' });
}

async function applicationIsSystemApp({ applicationId, applicationCode }) {
  if (applicationCode !== null && applicationCode !== undefined && String(applicationCode).trim()) {
    return String(applicationCode).trim() === SYSTEM_APPLICATION_CODE;
  }
  if (!applicationId) return false;
  const application = await Application.findByPk(applicationId, { attributes: ['code'] });
  return String(application?.code || '').trim() === SYSTEM_APPLICATION_CODE;
}

/**
 * 应用 Token 是否被授予该业务 API：只看 application_permissions(BUSINESS_API)。
 * 系统内置应用 EADAF 拥有全部业务 API（不落显式授权）。
 *
 * @param {{ applicationId: string, applicationCode?: string|null, apiCode: string }} input
 * @returns {Promise<boolean>}
 */
async function defaultHasApplicationBusinessApiPermission({ applicationId, applicationCode, apiCode }) {
  if (!applicationId || !apiCode) return false;
  if (await applicationIsSystemApp({ applicationId, applicationCode })) return true;

  // 延迟 require：新模型由 core 并行创建；测试可注入 deps 而不依赖 DB。
  const ApplicationPermission = require('../../models').ApplicationPermission;
  if (!ApplicationPermission) return false;
  const row = await ApplicationPermission.findOne({
    where: {
      application_id: applicationId,
      scope_type: 'BUSINESS_API',
      scope_code: apiCode,
    },
    attributes: ['id'],
  });
  return Boolean(row);
}

/**
 * 用户 Token 是否拥有该业务 API：统一由 UserPermissionService 判定。
 * 仅传入可信应用 ID（`trustedApplicationId`）；没有可信声明时由 service 只按
 * 显式来源判定，不触发 app_bound_org。
 *
 * @param {{ userId: string, apiCode: string, trustedApplicationId?: string|null }} input
 * @returns {Promise<boolean>}
 */
async function defaultEvaluateUserBusinessApiPermission({ userId, apiCode, trustedApplicationId }) {
  if (!userId || !apiCode) return false;
  const userPermissionService = require('../permissions/userPermissionService');
  if (typeof userPermissionService.hasBusinessApi !== 'function') {
    throw new Error('UserPermissionService.hasBusinessApi 不可用');
  }
  const context = trustedApplicationId ? { appId: String(trustedApplicationId) } : {};
  return Boolean(await userPermissionService.hasBusinessApi(userId, apiCode, context));
}

/**
 * 业务 API 访问判定（异步：用户 token 需查库计算有效权限）。
 *
 * @param {object} service API 服务（含 code / permissions）
 * @param {object|null} authContext
 * @param {{
 *   bypass?: boolean,
 *   deps?: {
 *     hasApplicationBusinessApiPermission?: Function,
 *     evaluateUserBusinessApiPermission?: Function,
 *   }
 * }} [options]
 */
async function assertAccessAllowed(service, authContext, { bypass = false, deps = {} } = {}) {
  if (bypass) return;

  const permissions = service?.permissions || [];
  const restriction = permissionsToAccessRestriction(permissions);
  const apiCode = String(service?.code || '').trim();

  // 开发者密钥是根等效凭据（开发 / 测试全权主体）。
  if (authContext?.kind === 'developer_secret') return;

  // 第三方集成密钥：看「允许的第三方应用」；历史数据（grant_type=application，
  // 授权枢轴是密钥归属应用）继续兼容，避免存量授权失效。与新的应用权限完全独立。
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

  // 平台应用令牌：只认 application_permissions(BUSINESS_API)（EADAF 系统应用例外）。
  if (authContext?.kind === 'application') {
    const applicationId = String(authContext.applicationId || '').trim();
    if (!applicationId || !apiCode) throw deny('该 API 未在应用权限中授权给该应用');
    const hasPermission = deps.hasApplicationBusinessApiPermission
      || defaultHasApplicationBusinessApiPermission;
    const allowed = await hasPermission({
      applicationId,
      applicationCode: authContext.applicationCode ?? null,
      apiCode,
      service,
    });
    if (!allowed) throw deny('该 API 未在应用权限中授权给该应用');
    return;
  }

  if (!authContext || authContext.kind !== 'user') {
    throw denyUser('无权访问该 API 服务');
  }

  // 用户令牌：只信验签上下文的 trustedApplicationId；roleIds / departmentId /
  // ssoApplicationId / query app 均不参与判定（由 UserPermissionService 查库与继承）。
  const userId = String(authContext.userId || authContext.user_id || '').trim();
  if (!userId || !apiCode) throw denyUser();
  const trustedApplicationId = authContext.trustedApplicationId
    ? String(authContext.trustedApplicationId).trim()
    : null;
  const evaluate = deps.evaluateUserBusinessApiPermission || defaultEvaluateUserBusinessApiPermission;
  const allowed = await evaluate({
    userId,
    apiCode,
    serviceCode: apiCode,
    trustedApplicationId: trustedApplicationId || null,
    service,
  });
  if (!allowed) throw denyUser();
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
  defaultHasApplicationBusinessApiPermission,
  defaultEvaluateUserBusinessApiPermission,
  SYSTEM_APPLICATION_CODE,
  listAccessRuleOptions,
};
