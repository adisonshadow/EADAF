const config = require('../../config');
const Application = require('../../models/application');
const User = require('../../models/user');
const Role = require('../../models/role');

function normalizeRestrictions(raw = {}) {
  const idList = (value) => (Array.isArray(value)
    ? value
      .filter((item) => item !== null && item !== undefined && String(item).trim() !== '')
      .map((item) => String(item).trim())
    : []);
  return {
    same_application: !!raw.same_application,
    role_ids: idList(raw.role_ids),
    scope_codes: idList(raw.scope_codes),
    // 第三方应用（集成密钥）白名单：只有列出的密钥才能上传/读取该桶。
    // 为空表示不对任何第三方应用开放（默认收紧）。
    integration_key_ids: idList(raw.integration_key_ids),
  };
}

/** 集成密钥是否被该桶显式授权（第三方应用访问桶的唯一入口） */
function isIntegrationKeyAllowedForBucket(bucket, keyId) {
  if (!keyId) return false;
  const restrictions = normalizeRestrictions(bucket?.access_restrictions);
  return restrictions.integration_key_ids.includes(String(keyId));
}

/**
 * 上传前校验：集成密钥只能上传到「桶的第三方应用白名单」内的桶。
 * 用户令牌 / 应用令牌保持原有行为（不额外限制上传目标桶）。
 */
function assertUploadAccess({ bucket, authContext }) {
  if (authContext?.kind !== 'integration_key') return;
  if (!isIntegrationKeyAllowedForBucket(bucket, authContext.keyId)) {
    const err = new Error('无权上传：该桶未开放给此第三方应用');
    err.status = 403;
    err.error_code = 'BUCKET_NOT_ALLOWED';
    throw err;
  }
}

function hasScopeOverlap(appScopes = [], requiredScopes = []) {
  if (!requiredScopes.length) return true;
  const appSet = new Set(appScopes);
  return requiredScopes.some((code) => appSet.has(code));
}

async function resolveRequestApplicationId(authContext) {
  if (!authContext) return null;
  if (authContext.kind === 'application') return authContext.applicationId;
  // 第三方应用（集成密钥）归属某个平台应用：same_application 等策略按归属应用比较
  if (authContext.kind === 'integration_key') return authContext.applicationId || null;
  return config.systemApplication.applicationId || null;
}

async function loadApplicationScopes(applicationId) {
  if (!applicationId) return [];
  const app = await Application.findByPk(applicationId, {
    attributes: ['application_id', 'bizdata_scope_codes'],
  });
  if (!app) return [];
  const codes = app.bizdata_scope_codes;
  return Array.isArray(codes) ? codes : [];
}

async function loadUserRoleIds(userId) {
  if (!userId) return [];
  const user = await User.findByPk(userId, {
    include: [{ model: Role, attributes: ['role_id'], through: { attributes: [] } }],
  });
  if (!user?.Roles) return [];
  return user.Roles.map((r) => String(r.role_id));
}

async function assertObjectAccess({ bucket, object, authContext }) {
  if (bucket.access_mode === 'public') return;

  if (!authContext) {
    const err = new Error('需要授权访问');
    err.status = 401;
    throw err;
  }

  // 第三方应用：只看桶的「第三方应用白名单」；配额/角色/scope 对它们没有意义
  if (authContext.kind === 'integration_key') {
    if (!isIntegrationKeyAllowedForBucket(bucket, authContext.keyId)) {
      const err = new Error('无权访问：该桶未开放给此第三方应用');
      err.status = 403;
      err.error_code = 'BUCKET_NOT_ALLOWED';
      throw err;
    }
    return {
      requestApplicationId: authContext.applicationId || null,
      enabledPolicies: ['integration_key'],
    };
  }

  const restrictions = normalizeRestrictions(bucket.access_restrictions);
  const requestApplicationId = await resolveRequestApplicationId(authContext);
  const enabledPolicies = [];

  if (restrictions.same_application) {
    enabledPolicies.push('same_application');
    if (!object.application_id || !requestApplicationId || String(object.application_id) !== String(requestApplicationId)) {
      const err = new Error('无权访问：必须与上传相同应用');
      err.status = 403;
      throw err;
    }
  }

  if (restrictions.role_ids.length) {
    enabledPolicies.push('role_ids');
    if (authContext.kind !== 'user') {
      const err = new Error('无权访问：需要用户角色授权');
      err.status = 403;
      throw err;
    }
    const userRoleIds = await loadUserRoleIds(authContext.userId);
    const allowed = restrictions.role_ids.some((id) => userRoleIds.includes(String(id)));
    if (!allowed) {
      const err = new Error('无权访问：角色不满足');
      err.status = 403;
      throw err;
    }
  }

  if (restrictions.scope_codes.length) {
    enabledPolicies.push('scope_codes');
    const appScopes = await loadApplicationScopes(requestApplicationId);
    if (!hasScopeOverlap(appScopes, restrictions.scope_codes)) {
      const err = new Error('无权访问：应用 Scope 无重叠');
      err.status = 403;
      throw err;
    }
  }

  // authenticated 且无额外策略时，仅要求已登录
  return { requestApplicationId, enabledPolicies };
}

function resolveUploadApplicationId(authContext, explicitApplicationId) {
  if (explicitApplicationId) return explicitApplicationId;
  if (authContext?.kind === 'application') return authContext.applicationId;
  if (authContext?.kind === 'integration_key') return authContext.applicationId || null;
  return config.systemApplication.applicationId || null;
}

function resolveUploadUserId(authContext) {
  if (authContext?.kind === 'user') return authContext.userId;
  return null;
}

module.exports = {
  normalizeRestrictions,
  isIntegrationKeyAllowedForBucket,
  assertUploadAccess,
  assertObjectAccess,
  resolveRequestApplicationId,
  resolveUploadApplicationId,
  resolveUploadUserId,
  hasScopeOverlap,
};
