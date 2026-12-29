const { Application, Role, sequelize } = require('../models');
const { Op } = require('sequelize');
const { validate: isUuid } = require('uuid');
const logger = require('../utils/logger');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { hasSsoSigningSecret, resolveSsoSigningSecret } = require('../utils/ssoSecret');
const { mergeSsoLoginPage, normalizeSsoLoginPage } = require('../utils/ssoLoginPage');
const { resolveLoginVerifyEnabled } = require('../utils/ssoLoginVerify');
const {
  validateSsoRedirectUriConfig,
  resolveSsoRedirectUri,
  requestHostInfo,
  isPlatformDevMode,
} = require('../utils/ssoRedirectUri');
const { getPublicApiCatalog } = require('../services/applicationApiCatalogService');
const { getPublicApiOpenApi } = require('../services/applicationApiOpenApiService');
const { existsBuiltinApiCode } = require('../services/builtinApi/catalog');
const { redactFields } = require('../utils/redactFields');
const { maskSecret, stripUnchangedSecretFields } = require('../utils/secretMask');
const appPermissions = require('../services/applicationPermissionsService');

const SYSTEM_APPLICATION_CODE = 'EADAF';
const CAP = appPermissions.CAPABILITY;
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
// 角色/组织等既有种子数据存在非 RFC 版本的 UUID 字符串（Postgres uuid 可接受），
// 校验角色 ID 时用宽松格式，避免 SUPER_ADMIN 等种子角色在「根角色」校验前被误判为非法 UUID。
const UUID_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuidLike = (value) => typeof value === 'string' && UUID_LIKE_RE.test(value);
const APP_SECRET_REDACT_PATHS = [
  'sso_config.client_secret',
  'sso_config.salt',
  'sso_config.secret',
  'api_connect_config.app_secret',
  'api_connect_config.salt',
];

function redactApplicationSnapshot(appLike) {
  if (!appLike) return appLike;
  const raw = typeof appLike.toJSON === 'function' ? appLike.toJSON() : { ...appLike };
  const out = redactFields(raw, ['app_secret', 'client_secret'], APP_SECRET_REDACT_PATHS);
  // 完整密钥不回显（对外响应只给掩码），但要告诉管理端「是否已配置」
  out.secret_configured = Boolean(
    raw.api_connect_config?.app_secret
    || raw.sso_config?.client_secret
    || raw.sso_config?.salt,
  );
  return out;
}
/**
 * 对外响应用的应用序列化：在审计快照脱敏的基础上，把密钥字段改成「头 + ***** + 尾」的掩码。
 *
 * 完整密钥只在生成接口返回一次；管理端再次打开时只能靠掩码辨认存的是哪一把。
 * 写回接口会识别 `*****` 掩码并忽略，避免把展示值当成新密钥覆盖。
 */
function toPublicApplication(appLike) {
  const raw = typeof appLike?.toJSON === 'function' ? appLike.toJSON() : (appLike || {});
  const out = redactApplicationSnapshot(raw);
  if (out?.sso_config && typeof out.sso_config === 'object') {
    delete out.sso_config.client_secret;
    delete out.sso_config.salt;
    delete out.sso_config.secret;
    const maskedClientSecret = maskSecret(raw.sso_config?.client_secret);
    if (maskedClientSecret) out.sso_config.client_secret = maskedClientSecret;
  }
  if (out?.api_connect_config && typeof out.api_connect_config === 'object') {
    delete out.api_connect_config.app_secret;
    delete out.api_connect_config.salt;
    const maskedAppSecret = maskSecret(raw.api_connect_config?.app_secret);
    if (maskedAppSecret) out.api_connect_config.app_secret = maskedAppSecret;
  }
  return out;
}

function formatApplicationRole(role) {
  const row = role?.toJSON ? role.toJSON() : (role || {});
  if (!row.role_id) return null;
  return {
    role_id: String(row.role_id),
    role_name: row.role_name,
    code: row.code,
    status: row.status,
  };
}

/** 应用可绑定角色：必须是真实存在的角色；空数组表示解绑全部 */
async function resolveApplicationRoles(roleIds, { transaction } = {}) {
  if (roleIds === null || roleIds === undefined) return [];
  if (!Array.isArray(roleIds)) {
    throw Object.assign(new Error('role_ids 必须为数组'), { status: 400 });
  }
  const ids = [...new Set(roleIds.map((id) => String(id || '').trim()).filter(Boolean))];
  for (const id of ids) {
    if (!isUuidLike(id)) {
      throw Object.assign(new Error('role_ids 包含非法 UUID'), { status: 400 });
    }
  }
  if (!ids.length) return [];
  const roles = await Role.findAll({
    where: { role_id: ids },
    attributes: ['role_id', 'role_name', 'code', 'status'],
    transaction,
  });
  if (roles.length !== ids.length) {
    throw Object.assign(new Error('部分角色不存在'), { status: 400 });
  }
  return roles;
}

function attachApplicationRoles(data, roles) {
  const formatted = (roles || []).map(formatApplicationRole).filter(Boolean);
  return {
    ...data,
    roles: formatted,
    role_ids: formatted.map((role) => role.role_id),
  };
}

/**
 * 应用列表项：附带已保存的业务数据 API 权限数量，供「应用权限」按钮的未配置角标使用。
 * 系统内置应用 EADAF 拥有全部权限，不返回该字段；统计失败时也不返回，不影响列表加载。
 */
async function serializeApplicationListItems(rows) {
  const items = (rows || []).map(toPublicApplication);
  const targetIds = items
    .filter((item) => item.code !== SYSTEM_APPLICATION_CODE && item.application_id)
    .map((item) => String(item.application_id));
  if (!targetIds.length) return items;
  const counts = await appPermissions.countBusinessApiPermissionsByApplication(targetIds);
  if (!counts) return items;
  return items.map((item) => (
    item.code === SYSTEM_APPLICATION_CODE
      ? item
      : { ...item, business_api_permission_count: counts.get(String(item.application_id)) ?? 0 }
  ));
}

function normalizeBizdataScopeCodes(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    const err = new Error('bizdata_scope_codes 必须为字符串数组');
    err.status = 400;
    throw err;
  }
  return value.map((item) => String(item).trim()).filter(Boolean);
}

/** 规范化应用可访问内置 API 授权：{ permissionCodes: [存在于清单的 code...] } */
function normalizeBuiltinApiScope(value) {
  if (value === undefined || value === null) return { permissionCodes: [] };
  const input = typeof value === 'object' ? value : {};
  const rawCodes = Array.isArray(input.permissionCodes) ? input.permissionCodes : [];
  const permissionCodes = [];
  const invalid = [];
  rawCodes.forEach((c) => {
    const code = String(c || '').trim();
    if (!code) return;
    if (existsBuiltinApiCode(code)) {
      permissionCodes.push(code);
    } else {
      invalid.push(code);
    }
  });
  if (invalid.length) {
    const err = new Error(`内置 API code 不存在: ${invalid.join(', ')}`);
    err.status = 400;
    throw err;
  }
  return { permissionCodes };
}

/** 规范化关联提交外部 API：{ domainCodes, webhookCodes }，webhookCodes 须为已发布配置 */
async function normalizeOutboundWebhookScope(value) {
  if (value === undefined || value === null) {
    return { domainCodes: [], webhookCodes: [] };
  }
  if (typeof value !== 'object') {
    const err = new Error('outbound_webhook_scope 必须为对象');
    err.status = 400;
    throw err;
  }
  const domainCodes = Array.isArray(value.domainCodes)
    ? value.domainCodes.map((c) => String(c || '').trim()).filter(Boolean)
    : [];
  const webhookCodes = Array.isArray(value.webhookCodes)
    ? value.webhookCodes.map((c) => String(c || '').trim()).filter(Boolean)
    : [];

  if (webhookCodes.length) {
    const { OutboundWebhook } = require('../models');
    const rows = await OutboundWebhook.findAll({
      where: { code: webhookCodes, status: { [Op.ne]: 'deleted' } },
      attributes: ['code'],
    });
    const found = new Set(rows.map((r) => r.code));
    const invalid = webhookCodes.filter((c) => !found.has(c));
    if (invalid.length) {
      const err = new Error(`提交外部 API code 不存在: ${invalid.join(', ')}`);
      err.status = 400;
      throw err;
    }
  }

  return { domainCodes, webhookCodes };
}

/* ------------------------------------------------------------------ */
/* 应用管理 v3：字段级能力 / 旧权限字段兼容                             */
/* ------------------------------------------------------------------ */

/** 校验操作者是否具备一组能力（任一缺失即 403；root 直接放行） */
async function requireOperatorCapabilities(operator, codes = []) {
  const required = [...new Set((codes || []).filter(Boolean))];
  const missing = [];
  for (const code of required) {
    if (!(await appPermissions.operatorHasCapability(operator, code))) missing.push(code);
  }
  if (missing.length) {
    throw appPermissions.httpError(`当前操作者无权执行该操作：缺少能力 ${missing.join('、')}`, 403);
  }
}

/**
 * 旧 `outbound_webhook_scope` → 新模型叶子 code 集合：
 * - webhookCodes 精确保留；
 * - domainCodes 展开为当前未删除 webhook 中匹配 `domain` 或 `domain:` 前缀的 code（与旧 matchesOutboundWebhookScope 同口径）。
 */
async function expandLegacyWebhookScopeCodes(scope) {
  if (!scope || typeof scope !== 'object') return [];
  const domainCodes = Array.isArray(scope.domainCodes)
    ? scope.domainCodes.map((code) => String(code || '').trim()).filter(Boolean)
    : [];
  const webhookCodes = Array.isArray(scope.webhookCodes)
    ? scope.webhookCodes.map((code) => String(code || '').trim()).filter(Boolean)
    : [];
  if (!domainCodes.length && !webhookCodes.length) return [];
  const { OutboundWebhook } = require('../models');
  const rows = await OutboundWebhook.findAll({
    where: { status: { [Op.ne]: 'deleted' } },
    attributes: ['code'],
    raw: true,
  });
  const result = new Set(webhookCodes);
  rows.forEach((row) => {
    const code = String(row.code || '');
    if (!code) return;
    if (domainCodes.some((domain) => code === domain || code.startsWith(`${domain}:`))) {
      result.add(code);
    }
  });
  return [...result].sort();
}

/**
 * 兼容旧 PUT 字段（builtin_api_scope / outbound_webhook_scope）时，若 application_permissions 尚无行，
 * 以旧运行时事实合成当前权限集合：
 * - PLATFORM_API ← applications.builtin_api_scope.permissionCodes；
 * - OUTBOUND_WEBHOOK ← applications.outbound_webhook_scope 展开；
 * - BUSINESS_API ← bizdata.api_service_permissions(grant_type=application) 对应服务 code（迁移口径）。
 * 仅在向新表写入前用于 diff / ceiling 校验，不会把旧数据当新表读视图。
 */
async function synthesizeLegacyPermissionItems(application) {
  const items = [];
  const platformCodes = Array.isArray(application.builtin_api_scope?.permissionCodes)
    ? application.builtin_api_scope.permissionCodes.map(String).filter(Boolean)
    : [];
  platformCodes.forEach((code) => {
    items.push({ scopeType: 'PLATFORM_API', scopeCode: code, legacyExempt: false });
  });
  try {
    const webhookCodes = await expandLegacyWebhookScopeCodes(application.outbound_webhook_scope);
    webhookCodes.forEach((code) => {
      items.push({ scopeType: 'OUTBOUND_WEBHOOK', scopeCode: code, legacyExempt: false });
    });
  } catch (error) {
    logger.warn('展开旧 outbound_webhook_scope 失败', { applicationId: application.application_id, error: error.message });
  }
  try {
    const { BizdataApiServicePermission, BizdataApiService } = require('../models');
    const grants = await BizdataApiServicePermission.findAll({
      where: { grant_type: 'application', grant_id: String(application.application_id) },
      attributes: ['api_service_id'],
      raw: true,
    });
    const serviceIds = [...new Set(grants.map((row) => row.api_service_id).filter(Boolean))];
    if (serviceIds.length) {
      const services = await BizdataApiService.findAll({
        where: { id: serviceIds },
        attributes: ['code'],
        raw: true,
      });
      [...new Set(services.map((row) => row.code).filter(Boolean))].forEach((code) => {
        items.push({ scopeType: 'BUSINESS_API', scopeCode: code, legacyExempt: false });
      });
    }
  } catch (error) {
    logger.warn('读取旧业务 API 应用授权失败，按空集合处理', { applicationId: application.application_id, error: error.message });
  }
  return appPermissions.normalizeExistingItems(items);
}

/**
 * 构造旧权限字段（builtin_api_scope / outbound_webhook_scope）变化后的目标权限全集。
 * 仅替换被提交的类别，其余类别保持现有权限（含业务 API 与 legacy_exempt 标记由 plan 保留）。
 */
async function buildLegacyPermissionTargetItems({ existingItems, builtinApiScope, outboundWebhookScope, hasBuiltin, hasWebhook }) {
  const target = new Map(existingItems.map((item) => [
    appPermissions.scopeKey(item.scopeType, item.scopeCode),
    { scopeType: item.scopeType, scopeCode: item.scopeCode },
  ]));

  if (hasBuiltin) {
    for (const key of [...target.keys()]) {
      if (target.get(key).scopeType === 'PLATFORM_API') target.delete(key);
    }
    const normalized = normalizeBuiltinApiScope(builtinApiScope);
    normalized.permissionCodes.forEach((code) => {
      target.set(appPermissions.scopeKey('PLATFORM_API', code), { scopeType: 'PLATFORM_API', scopeCode: code });
    });
  }

  if (hasWebhook) {
    for (const key of [...target.keys()]) {
      if (target.get(key).scopeType === 'OUTBOUND_WEBHOOK') target.delete(key);
    }
    await normalizeOutboundWebhookScope(outboundWebhookScope); // 校验 webhook code 合法
    const codes = await expandLegacyWebhookScopeCodes(outboundWebhookScope);
    codes.forEach((code) => {
      target.set(appPermissions.scopeKey('OUTBOUND_WEBHOOK', code), { scopeType: 'OUTBOUND_WEBHOOK', scopeCode: code });
    });
  }

  return [...target.values()];
}

function ensurePlainObjectIfPresent(value, fieldName) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw appPermissions.httpError(`${fieldName} 必须为对象`, 400);
  }
}

class ApplicationController {
  // 创建应用端
  static async create(ctx) {
    try {
      const body = ctx.request.body || {};
      const {
        name,
        code,
        logo_url,
        status = 'ACTIVE',
        sso_enabled = false,
        sso_config,
        api_enabled,
        api_connect_config,
        api_data_scope,
        builtin_api_scope,
        outbound_webhook_scope,
        bizdata_scope_codes,
        description,
        role_ids: roleIdsInput,
        application_id: requestedApplicationIdRaw,
      } = body;

      const requestedApplicationId = requestedApplicationIdRaw
        ? String(requestedApplicationIdRaw).trim()
        : '';

      if (requestedApplicationId && !isUuid(requestedApplicationId)) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '应用ID格式无效，须为标准 UUID',
          data: null
        };
        return;
      }

      if (requestedApplicationId) {
        const existingApplication = await Application.findByPk(requestedApplicationId);
        if (existingApplication) {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: '应用ID已存在',
            data: null
          };
          return;
        }
      }

      // 验证必填字段
      if (!name || !code) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '应用端名称和编码不能为空',
          data: null
        };
        return;
      }

      // 验证字段长度
      if (name.length > 100) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '应用端名称不能超过100个字符',
          data: null
        };
        return;
      }

      if (code.length > 50) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '应用端编码不能超过50个字符',
          data: null
        };
        return;
      }

      // 验证状态值
      if (status && !['ACTIVE', 'DISABLED', 'ARCHIVED'].includes(status)) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '无效的状态值',
          data: null
        };
        return;
      }

      // 权限 v3：创建应用需要 console:application:create（或 UI action 别名）；
      // 基础字段（name/code/logo_url/status/description/application_id）之外的敏感字段按字段级能力校验。
      const operator = await appPermissions.resolveOperatorFromCtx(ctx);
      await appPermissions.assertCanCreateApplication(ctx);

      const createFieldPolicy = appPermissions.computeApplicationCreateCapabilities({ body });
      const {
        hasSsoFields,
        hasCredentialFields,
        hasRoleFields,
        hasDataScopeFields,
        hasBuiltinScopeField,
        hasWebhookScopeField,
      } = createFieldPolicy;
      const hasBizdataScopeField = hasOwn(body, 'bizdata_scope_codes');
      ensurePlainObjectIfPresent(sso_config, 'sso_config');
      ensurePlainObjectIfPresent(api_connect_config, 'api_connect_config');
      ensurePlainObjectIfPresent(api_data_scope, 'api_data_scope');
      ensurePlainObjectIfPresent(builtin_api_scope, 'builtin_api_scope');
      ensurePlainObjectIfPresent(outbound_webhook_scope, 'outbound_webhook_scope');

      await requireOperatorCapabilities(operator, createFieldPolicy.requiredCapabilities);
      // 新建应用时，SSO / 凭证 / 可绑定角色由「选定应用」范围的能力持有者配置会给新应用越出范围，
      // 因此这些字段要求对应能力不限定 appIds（权限字段则在新应用创建后按 appId 校验，见事务内）。
      if (!operator.isRoot) {
        const scopedCreateCapabilities = [];
        if (hasSsoFields) scopedCreateCapabilities.push(CAP.SSO);
        if (hasCredentialFields || createFieldPolicy.ssoSecretProvided) scopedCreateCapabilities.push(CAP.CREDENTIAL);
        if (hasRoleFields) scopedCreateCapabilities.push(CAP.ROLE_BINDING);
        for (const code of [...new Set(scopedCreateCapabilities)]) {
          const scope = await appPermissions.getOperatorCapabilityScope(operator, code);
          if (!scope || Array.isArray(scope.appIds)) {
            throw appPermissions.httpError(`创建应用时配置该敏感字段需要不限应用范围的能力：${code}`, 403);
          }
        }
      }

      let boundRoles = [];
      if (hasRoleFields) {
        boundRoles = await resolveApplicationRoles(roleIdsInput);
        await appPermissions.assertApplicationRolesBindable(operator, boundRoles);
      }

      // 旧权限字段（兼容一个版本）：展开为 application_permissions 目标项，创建后写入新表
      const targetPermissionItems = [];
      if (hasBuiltinScopeField) {
        const normalizedBuiltin = normalizeBuiltinApiScope(builtin_api_scope);
        normalizedBuiltin.permissionCodes.forEach((scopeCode) => {
          targetPermissionItems.push({ scopeType: 'PLATFORM_API', scopeCode });
        });
      }
      if (hasWebhookScopeField) {
        await normalizeOutboundWebhookScope(outbound_webhook_scope);
        const codes = await expandLegacyWebhookScopeCodes(outbound_webhook_scope);
        codes.forEach((scopeCode) => {
          targetPermissionItems.push({ scopeType: 'OUTBOUND_WEBHOOK', scopeCode });
        });
      }
      let permissionCatalog = null;
      if (hasBuiltinScopeField || hasWebhookScopeField) {
        permissionCatalog = await appPermissions.loadPermissionCatalog();
      }

      let normalizedBizdataScope;
      if (hasBizdataScopeField) {
        try {
          normalizedBizdataScope = normalizeBizdataScopeCodes(bizdata_scope_codes);
        } catch (scopeErr) {
          ctx.status = scopeErr.status || 400;
          ctx.body = { code: ctx.status, message: scopeErr.message, data: null };
          return;
        }
      }

      // 验证SSO配置
      if (sso_enabled && sso_config) {
        // 验证协议
        if (!sso_config.protocol || sso_config.protocol !== 'OIDC') {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: 'SSO协议必须为OIDC',
            data: null
          };
          return;
        }

        // 验证回调地址
        const redirectCheck = validateSsoRedirectUriConfig(sso_config);
        if (!redirectCheck.ok) {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: redirectCheck.message,
            data: null
          };
          return;
        }

        // SSO 使用应用统一密钥（client_secret / app_secret），不再强制 salt
        if (sso_config.redirect_mode !== undefined && !['POST_REDIRECT', 'HEADER_REDIRECT'].includes(sso_config.redirect_mode)) {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: 'SSO跳转模式必须为POST_REDIRECT（POST跳转）或HEADER_REDIRECT（302重定向）',
            data: null
          };
          return;
        }

        // 验证base_url格式（如果提供）
        if (sso_config.base_url) {
          try {
            new URL(sso_config.base_url);
          } catch {
            ctx.status = 400;
            ctx.body = {
              code: 400,
              message: 'SSO系统URL格式不正确',
              data: null
            };
            return;
          }
        }

        // 验证issuer格式（如果提供）
        if (sso_config.issuer) {
          try {
            new URL(sso_config.issuer);
          } catch {
            ctx.status = 400;
            ctx.body = {
              code: 400,
              message: 'OIDC发行者URL格式不正确',
              data: null
            };
            return;
          }
        }

        // 验证frontend_url格式（如果提供）
        if (sso_config.frontend_url) {
          try {
            new URL(sso_config.frontend_url);
          } catch {
            ctx.status = 400;
            ctx.body = {
              code: 400,
              message: '前端应用URL格式不正确',
              data: null
            };
            return;
          }
        }

        // 验证 backchannel_logout_uri 格式（如果提供）
        if (sso_config.backchannel_logout_uri) {
          try {
            new URL(sso_config.backchannel_logout_uri);
          } catch {
            ctx.status = 400;
            ctx.body = {
              code: 400,
              message: 'Back-Channel Logout 接收地址格式不正确',
              data: null
            };
            return;
          }
        }
      }

      const loginPage = sso_config
        ? mergeSsoLoginPage(undefined, sso_config.login_page)
        : undefined;
      const normalizedSsoConfig = sso_config
        ? {
            ...sso_config,
            ...(loginPage ? { login_page: loginPage } : {}),
          }
        : sso_config;

      const createPayload = {
        name,
        code,
        logo_url: logo_url || null,
        status,
        sso_enabled: hasSsoFields ? Boolean(sso_enabled) : false,
        ...(hasSsoFields ? { sso_config: normalizedSsoConfig } : {}),
        ...(hasCredentialFields
          ? {
              api_enabled: api_enabled !== undefined ? Boolean(api_enabled) : undefined,
              ...(api_connect_config !== undefined ? { api_connect_config } : {}),
            }
          : {}),
        ...(hasDataScopeFields ? { api_data_scope } : {}),
        ...(hasBizdataScopeField ? { bizdata_scope_codes: normalizedBizdataScope } : {}),
        description
      };
      if (requestedApplicationId) {
        createPayload.application_id = requestedApplicationId;
      }

      let application;
      await sequelize.transaction(async (transaction) => {
        application = await Application.create(createPayload, { transaction });
        if (hasRoleFields) {
          await application.setRoles(boundRoles, { transaction });
        }
        if (hasBuiltinScopeField || hasWebhookScopeField) {
          const access = await appPermissions.resolveApplicationWriteContext(ctx, {
            application,
            capabilityCode: CAP.PERMISSION_UPDATE,
            requireUserAccess: false,
            existingItems: [],
            operator,
          });
          const plan = appPermissions.buildApplicationPermissionPlan({
            mode: 'replace',
            incomingItems: targetPermissionItems,
            existingItems: [],
            catalog: permissionCatalog,
            ceilingPolicy: access.ceilingPolicy,
            isSuperAdmin: access.isRoot,
            hasLegacyExempt: false,
            hasUserAccess: true,
            requireUserAccess: false,
            appBoundOrgCodes: null,
          });
          if (!plan.canApply) {
            const status = plan.errors.some((item) => Number(item.status) === 403) ? 403 : 400;
            throw appPermissions.httpError(
              plan.errors[0]?.message || '应用权限校验未通过',
              status,
              { data: { errors: plan.errors } },
            );
          }
          await appPermissions.saveApplicationPermissionPlan({
            application,
            plan,
            operatorId: operator.userId,
            transaction,
          });
        }
      });

      if (!application) throw new Error('应用创建失败');

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        new_data: {
          ...redactApplicationSnapshot(application),
          ...(hasRoleFields ? { role_ids: boundRoles.map((role) => String(role.role_id)) } : {}),
        },
      };

      ctx.status = 201;
      ctx.body = {
        code: 201,
        message: '应用端创建成功',
        data: attachApplicationRoles(toPublicApplication(application), boundRoles)
      };
    } catch (error) {
      if (error.status === 400 || error.status === 403 || error.status === 409) {
        ctx.status = error.status;
        ctx.body = { code: error.status, message: error.message, data: error.data ?? null };
        return;
      }
      if (error.name === 'SequelizeUniqueConstraintError') {
        const duplicateApplicationId = ctx.request.body?.application_id;
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: duplicateApplicationId && error.fields?.application_id
            ? '应用ID已存在'
            : '应用端编码已存在',
          data: null
        };
      } else {
        logger.error('创建应用端失败', { 
          error: error.message,
          body: ctx.request.body 
        });
        ctx.status = 500;
        ctx.body = {
          code: 500,
          message: '创建应用端失败',
          error: error.message
        };
      }
    }
  }

  // 获取应用端列表
  static async list(ctx) {
    try {
      const { page = 1, size = 10, status, search } = ctx.query;
      const pageNum = Math.max(parseInt(page, 10) || 1, 1);
      const sizeNum = parseInt(size, 10) || 10;
      const where = {};
      
      if (status) {
        where.status = status;
      }
      
      if (search) {
        where[Op.or] = [
          { name: { [Op.iLike]: `%${search}%` } },
          { code: { [Op.iLike]: `%${search}%` } },
        ];
      }

      const queryOptions = {
        where,
        order: [['created_at', 'DESC']],
      };

      if (sizeNum === -1) {
        const rows = await Application.findAll(queryOptions);
        ctx.body = {
          code: 200,
          message: 'success',
          data: {
            total: rows.length,
            items: await serializeApplicationListItems(rows),
            current: 1,
            size: rows.length,
          },
        };
        return;
      }

      const { count, rows } = await Application.findAndCountAll({
        ...queryOptions,
        limit: sizeNum,
        offset: (pageNum - 1) * sizeNum,
      });

      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          total: count,
          items: await serializeApplicationListItems(rows),
          current: pageNum,
          size: sizeNum,
        },
      };
    } catch (error) {
      logger.error('获取应用端列表失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取应用端列表失败',
        error: error.message
      };
    }
  }

  // 获取应用端详情
  static async getById(ctx) {
    try {
      const { id } = ctx.params;

      // UUID 校验
      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null
        };
        return;
      }

      const application = await Application.findByPk(id, {
        include: [{
          model: Role,
          as: 'roles',
          attributes: ['role_id', 'role_name', 'code', 'status'],
          through: { attributes: [] },
          required: false,
        }],
      });
      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null
        };
        return;
      }

      ctx.body = {
        code: 200,
        message: 'success',
        data: attachApplicationRoles(
          toPublicApplication(application),
          application.roles || [],
        )
      };
    } catch (error) {
      logger.error('获取应用端详情失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取应用端详情失败',
        error: error.message
      };
    }
  }

  // 更新应用端
  static async update(ctx) {
    try {
      const { id } = ctx.params;
      const body = ctx.request.body || {};
      const {
        name,
        code,
        logo_url,
        status,
        sso_enabled,
        sso_config,
        api_enabled,
        api_connect_config,
        api_data_scope,
        builtin_api_scope,
        outbound_webhook_scope,
        bizdata_scope_codes,
        description,
        role_ids: roleIdsInput,
      } = body;

      // UUID 校验
      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null
        };
        return;
      }

      // 验证字段长度
      if (name && name.length > 100) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '应用端名称不能超过100个字符',
          data: null
        };
        return;
      }

      if (code && code.length > 50) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '应用端编码不能超过50个字符',
          data: null
        };
        return;
      }

      // 验证状态值
      if (status && !['ACTIVE', 'DISABLED', 'ARCHIVED'].includes(status)) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '无效的状态值',
          data: null
        };
        return;
      }

      const application = await Application.findByPk(id);
      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null
        };
        return;
      }

      const oldSnapshot = redactApplicationSnapshot(application);

      const operator = await appPermissions.resolveOperatorFromCtx(ctx);
      // 系统内置应用 EADAF 的特殊能力由 R0 维护：非超管不可写入
      appPermissions.assertSystemApplicationMutable(application, operator);

      if (application.code === SYSTEM_APPLICATION_CODE && code && code !== SYSTEM_APPLICATION_CODE) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '系统内置应用的缩写简称不可修改',
          data: null
        };
        return;
      }

      ensurePlainObjectIfPresent(sso_config, 'sso_config');
      ensurePlainObjectIfPresent(api_connect_config, 'api_connect_config');
      ensurePlainObjectIfPresent(api_data_scope, 'api_data_scope');
      ensurePlainObjectIfPresent(builtin_api_scope, 'builtin_api_scope');
      ensurePlainObjectIfPresent(outbound_webhook_scope, 'outbound_webhook_scope');

      const ssoConfigIncomingObject = sso_config && typeof sso_config === 'object' ? sso_config : null;
      const incomingSsoConfig = stripUnchangedSecretFields(ssoConfigIncomingObject, ['client_secret']);
      let mergedSsoConfig = application.sso_config;
      if (ssoConfigIncomingObject) {
        const loginPage = mergeSsoLoginPage(application.sso_config?.login_page, ssoConfigIncomingObject.login_page);
        const next = { ...(application.sso_config || {}), ...incomingSsoConfig };
        if (loginPage !== undefined) next.login_page = loginPage;
        else delete next.login_page;
        mergedSsoConfig = next;
      }
      const nextSsoEnabled = sso_enabled !== undefined ? Boolean(sso_enabled) : Boolean(application.sso_enabled);

      const apiConfigIncomingObject = api_connect_config && typeof api_connect_config === 'object'
        ? api_connect_config
        : null;
      const incomingApiConnectConfig = stripUnchangedSecretFields(apiConfigIncomingObject, ['app_secret']);
      const mergedApiConnectConfig = apiConfigIncomingObject
        ? { ...(application.api_connect_config || {}), ...incomingApiConnectConfig }
        : application.api_connect_config;
      const nextApiEnabled = api_enabled !== undefined ? Boolean(api_enabled) : Boolean(application.api_enabled);

      // 密钥管理生成的是「应用统一密钥」：改 app_secret 时同步 SSO client_secret，
      // 避免两个字段各存一把导致换 Token 能过、OAuth 又 401。
      const nextAppSecret = incomingApiConnectConfig && typeof incomingApiConnectConfig === 'object'
        ? incomingApiConnectConfig.app_secret
        : undefined;
      if (typeof nextAppSecret === 'string' && nextAppSecret) {
        mergedSsoConfig = {
          ...(mergedSsoConfig || {}),
          client_secret: nextAppSecret,
        };
      }

      // ---- 权限 v3：按「实际变更字段」做字段级能力校验（无能力 403，不能借聚合 PUT 越权） ----
      const currentRoles = await application.getRoles({ attributes: ['role_id', 'role_name', 'code', 'status'] });
      const currentRoleIds = currentRoles.map((role) => String(role.role_id)).sort();
      const fieldPolicy = appPermissions.computeApplicationUpdateCapabilities({
        application: typeof application.toJSON === 'function' ? application.toJSON() : application,
        body,
        currentRoleIds,
      });
      const {
        basicChanged,
        bizdataScopeChanged,
        codeChanged,
        ssoChanged,
        ssoSecretChanged,
        credentialChanged,
        roleChanged,
        hasRoleField,
        hasDataScopeFields,
        hasBuiltinScopeField,
        hasWebhookScopeField,
      } = fieldPolicy;
      if (hasRoleField) {
        if (roleIdsInput !== null && roleIdsInput !== undefined && !Array.isArray(roleIdsInput)) {
          ctx.status = 400;
          ctx.body = { code: 400, message: 'role_ids 必须为数组', data: null };
          return;
        }
        const requestedIds = fieldPolicy.requestedRoleIds || [];
        if (requestedIds.some((roleId) => !isUuidLike(roleId))) {
          ctx.status = 400;
          ctx.body = { code: 400, message: 'role_ids 包含非法 UUID', data: null };
          return;
        }
      }

      // 仅在涉及运行时权限 / 凭证 / 旧权限字段时读取 application_permissions，
      // 避免未迁移环境的基础信息编辑因新表缺失而失败。
      let existingRows = [];
      let effectiveExistingItems = [];
      const needsPermissionBaseline = credentialChanged || ssoSecretChanged
        || hasBuiltinScopeField || hasWebhookScopeField;
      if (needsPermissionBaseline) {
        existingRows = await appPermissions.loadExistingPermissionRows(application.application_id);
        effectiveExistingItems = appPermissions.normalizeExistingItems(existingRows);
        if (!existingRows.length) {
          effectiveExistingItems = await synthesizeLegacyPermissionItems(application);
        }
      }

      let nextBoundRoles = null;
      if (basicChanged || bizdataScopeChanged) {
        await appPermissions.resolveAppCapabilityAccess(ctx, application.application_id, CAP.EDIT, { operator });
      }
      if (codeChanged && !operator.isRoot) {
        throw appPermissions.httpError('修改应用 code 属于高信任操作，需要超级管理员（根权限）', 403);
      }
      if (ssoChanged) {
        await appPermissions.resolveAppCapabilityAccess(ctx, application.application_id, CAP.SSO, { operator });
      }
      if (credentialChanged || ssoSecretChanged) {
        await appPermissions.assertCanManageApplication(ctx, {
          application,
          capabilityCode: CAP.CREDENTIAL,
          existingItems: effectiveExistingItems,
          operator,
        });
      }
      if (roleChanged) {
        await appPermissions.resolveAppCapabilityAccess(ctx, application.application_id, CAP.ROLE_BINDING, { operator });
        nextBoundRoles = await resolveApplicationRoles(roleIdsInput);
        await appPermissions.assertApplicationRolesBindable(operator, nextBoundRoles);
      }
      if (hasDataScopeFields || hasBuiltinScopeField || hasWebhookScopeField) {
        // 权限字段需走新权限接口能力；旧字段仅在兼容期接受，并写入 application_permissions
        await appPermissions.resolveAppCapabilityAccess(ctx, application.application_id, CAP.PERMISSION_UPDATE, { operator });
      }

      if (nextSsoEnabled && mergedSsoConfig) {
        if (!mergedSsoConfig.protocol || mergedSsoConfig.protocol !== 'OIDC') {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: 'SSO协议必须为OIDC',
            data: null
          };
          return;
        }

        if (!mergedSsoConfig.redirect_uri) {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: 'SSO回调地址不能为空',
            data: null
          };
          return;
        }

        const redirectCheck = validateSsoRedirectUriConfig(mergedSsoConfig);
        if (!redirectCheck.ok) {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: redirectCheck.message,
            data: null
          };
          return;
        }

        if (mergedSsoConfig.redirect_mode !== undefined
          && !['POST_REDIRECT', 'HEADER_REDIRECT'].includes(mergedSsoConfig.redirect_mode)) {
          ctx.status = 400;
          ctx.body = {
            code: 400,
            message: 'SSO跳转模式必须为POST_REDIRECT（POST跳转）或HEADER_REDIRECT（302重定向）',
            data: null
          };
          return;
        }

        for (const [field, message] of [
          ['base_url', 'SSO系统URL格式不正确'],
          ['issuer', 'OIDC发行者URL格式不正确'],
          ['frontend_url', '前端应用URL格式不正确'],
          // Phase 3：Back-Channel Logout 的接收地址（应用 BFF）
          ['backchannel_logout_uri', 'Back-Channel Logout 接收地址格式不正确']
        ]) {
          if (mergedSsoConfig[field]) {
            try {
              new URL(mergedSsoConfig[field]);
            } catch {
              ctx.status = 400;
              ctx.body = { code: 400, message, data: null };
              return;
            }
          }
        }
      }

      let scopeCodesUpdate = application.bizdata_scope_codes;
      if (bizdata_scope_codes !== undefined) {
        try {
          scopeCodesUpdate = normalizeBizdataScopeCodes(bizdata_scope_codes);
        } catch (scopeErr) {
          ctx.status = scopeErr.status || 400;
          ctx.body = { code: ctx.status, message: scopeErr.message, data: null };
          return;
        }
      }

      if (builtin_api_scope !== undefined) {
        try {
          normalizeBuiltinApiScope(builtin_api_scope);
        } catch (scopeErr) {
          ctx.status = scopeErr.status || 400;
          ctx.body = { code: ctx.status, message: scopeErr.message, data: null };
          return;
        }
      }

      if (outbound_webhook_scope !== undefined) {
        try {
          await normalizeOutboundWebhookScope(outbound_webhook_scope);
        } catch (scopeErr) {
          ctx.status = scopeErr.status || 400;
          ctx.body = { code: ctx.status, message: scopeErr.message, data: null };
          return;
        }
      }

      // 旧权限字段（builtin_api_scope / outbound_webhook_scope）兼容：写入新权限表并同步旧字段
      let legacyPermissionPlan = null;
      if (hasBuiltinScopeField || hasWebhookScopeField) {
        const permissionAccess = await appPermissions.resolveApplicationWriteContext(ctx, {
          application,
          capabilityCode: CAP.PERMISSION_UPDATE,
          requireUserAccess: false,
          existingItems: effectiveExistingItems,
          operator,
        });
        const targetItems = await buildLegacyPermissionTargetItems({
          existingItems: effectiveExistingItems,
          builtinApiScope: builtin_api_scope,
          outboundWebhookScope: outbound_webhook_scope,
          hasBuiltin: hasBuiltinScopeField,
          hasWebhook: hasWebhookScopeField,
        });
        const catalog = await appPermissions.loadPermissionCatalog();
        const plan = appPermissions.buildApplicationPermissionPlan({
          mode: 'replace',
          incomingItems: targetItems,
          existingItems: appPermissions.normalizeExistingItems(existingRows),
          catalog,
          ceilingPolicy: permissionAccess.ceilingPolicy,
          isSuperAdmin: permissionAccess.isRoot,
          hasLegacyExempt: effectiveExistingItems.some((item) => item.legacyExempt),
          hasUserAccess: true,
          requireUserAccess: false,
          appBoundOrgCodes: null,
        });
        if (!plan.canApply) {
          const status = plan.errors.some((item) => Number(item.status) === 403) ? 403 : 400;
          throw appPermissions.httpError(
            plan.errors[0]?.message || '应用权限校验未通过',
            status,
            { data: { errors: plan.errors, summary: plan.summary } },
          );
        }
        legacyPermissionPlan = plan;
      }

      let boundRoles = null;
      await sequelize.transaction(async (transaction) => {
        await application.update({
          name: name !== undefined ? name : application.name,
          code: application.code === SYSTEM_APPLICATION_CODE
            ? application.code
            : (code !== undefined ? code : application.code),
          logo_url: logo_url !== undefined ? (logo_url || null) : application.logo_url,
          status: status !== undefined ? status : application.status,
          sso_enabled: nextSsoEnabled,
          sso_config: mergedSsoConfig,
          api_enabled: nextApiEnabled,
          api_connect_config: mergedApiConnectConfig,
          api_data_scope: hasDataScopeFields ? api_data_scope : application.api_data_scope,
          bizdata_scope_codes: scopeCodesUpdate,
          description: description !== undefined ? description : application.description,
        }, { transaction });

        if (roleChanged) {
          await application.setRoles(nextBoundRoles || [], { transaction });
        }
        if (legacyPermissionPlan) {
          await appPermissions.saveApplicationPermissionPlan({
            application,
            plan: legacyPermissionPlan,
            operatorId: operator.userId,
            transaction,
          });
        }
      });

      if (roleChanged) {
        boundRoles = nextBoundRoles || [];
      } else {
        boundRoles = await application.getRoles({
          attributes: ['role_id', 'role_name', 'code', 'status'],
        });
      }

      ctx.state.auditContext = {
        resource_id: id,
        resource_name: application.name,
        old_data: oldSnapshot,
        new_data: {
          ...redactApplicationSnapshot(application),
          role_ids: (boundRoles || []).map((role) => role.role_id),
          ...(legacyPermissionPlan
            ? {
                permissionDiff: {
                  added: legacyPermissionPlan.added,
                  removed: legacyPermissionPlan.removed,
                },
              }
            : {}),
        },
      };

      ctx.body = {
        code: 200,
        message: 'success',
        data: attachApplicationRoles(toPublicApplication(application), boundRoles)
      };
    } catch (error) {
      if (error.status === 400 || error.status === 403 || error.status === 409) {
        ctx.status = error.status;
        ctx.body = { code: error.status, message: error.message, data: error.data ?? null };
        return;
      }
      if (error.name === 'SequelizeUniqueConstraintError') {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '应用端编码已存在',
          data: null
        };
      } else {
        logger.error('更新应用端失败', { error: error.message });
        ctx.status = 500;
        ctx.body = {
          code: 500,
          message: '更新应用端失败',
          error: error.message
        };
      }
    }
  }

  // 删除应用端预览：应用信息 + scope 业务数据计数 + 归属 Bucket 清单
  static async deletePreview(ctx) {
    try {
      const { id } = ctx.params;
      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = { code: 404, message: '应用端不存在', data: null };
        return;
      }
      const application = await Application.findByPk(id);
      if (!application) {
        ctx.status = 404;
        ctx.body = { code: 404, message: '应用端不存在', data: null };
        return;
      }
      if (application.code === SYSTEM_APPLICATION_CODE) {
        ctx.status = 403;
        ctx.body = { code: 403, message: '系统内置应用不可删除', data: null };
        return;
      }
      const operator = await appPermissions.resolveOperatorFromCtx(ctx);
      const existingPermissionRows = await appPermissions.loadExistingPermissionRows(id);
      await appPermissions.assertCanManageApplication(ctx, {
        application,
        capabilityCode: CAP.DELETE,
        existingItems: appPermissions.normalizeExistingItems(existingPermissionRows),
        operator,
      });
      const storageService = require('../services/storage/storageService');
      const cascadeService = require('../services/applicationCascadeDeleteService');
      const buckets = await storageService.listBucketsByApplicationId(id);
      const cascade = await cascadeService.previewCascade(application);
      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          application: toPublicApplication(application),
          buckets,
          bucketCount: buckets.length,
          objectCount: buckets.reduce((sum, b) => sum + (b.objectCount || 0), 0),
          cascade,
        },
      };
    } catch (error) {
      logger.error('获取应用删除预览失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取应用删除预览失败',
        error: error.message,
      };
    }
  }

  // 删除应用端
  static async delete(ctx) {
    try {
      const { id } = ctx.params;
      const body = ctx.request.body || {};
      const deleteBuckets = Boolean(body.deleteBuckets);
      // 默认级联删除 scope 业务数据（与导出命中规则一致）；显式传 false 可仅删应用行
      const deleteBizdata = body.deleteBizdata !== false && body.deleteBizdata !== 'false';
      const dropPhysicalTables = Boolean(body.dropPhysicalTables);

      // UUID 校验
      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null
        };
        return;
      }

      const application = await Application.findByPk(id);
      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null
        };
        return;
      }

      if (application.code === SYSTEM_APPLICATION_CODE) {
        ctx.status = 403;
        ctx.body = {
          code: 403,
          message: '系统内置应用不可删除',
          data: null
        };
        return;
      }

      const operator = await appPermissions.resolveOperatorFromCtx(ctx);
      const existingPermissionRows = await appPermissions.loadExistingPermissionRows(id);
      await appPermissions.assertCanManageApplication(ctx, {
        application,
        capabilityCode: CAP.DELETE,
        existingItems: appPermissions.normalizeExistingItems(existingPermissionRows),
        operator,
      });

      ctx.state.auditContext = {
        resource_id: id,
        resource_name: application.name,
        old_data: {
          ...redactApplicationSnapshot(application),
          deleteBuckets,
          deleteBizdata,
          dropPhysicalTables,
        },
      };

      const cascadeService = require('../services/applicationCascadeDeleteService');
      let cascadeResult = null;
      if (deleteBizdata) {
        cascadeResult = await cascadeService.executeCascade(application, {
          dropPhysicalTables,
        });
      }

      let storageResult = null;
      if (deleteBuckets) {
        const storageService = require('../services/storage/storageService');
        storageResult = await storageService.deleteBucketsForApplication(id);
      }

      const releasedReferences = await cascadeService.releaseApplicationReferences(id);

      // 物理删除：paranoid 软删会留下同 code tombstone，阻断后续同 code 导入
      await application.destroy({ force: true });
      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          cascade: cascadeResult,
          deletedBuckets: storageResult ? storageResult.bucketsDeleted : undefined,
          deletedObjects: storageResult ? storageResult.objectsDeleted : undefined,
          skippedSystemBuckets: storageResult ? storageResult.skippedSystem : undefined,
          releasedReferences,
        },
      };
    } catch (error) {
      logger.error('删除应用端失败', { error: error.message });
      ctx.status = error.status || 500;
      ctx.body = {
        code: error.status || 500,
        message: error.message || '删除应用端失败',
        error: error.message
      };
    }
  }

  // 生成应用密钥
  static async generateSecret(ctx) {
    try {
      const { id } = ctx.params;

      // UUID 校验
      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用不存在',
          data: null
        };
        return;
      }

      const application = await Application.findByPk(id);
      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用不存在',
          data: null
        };
        return;
      }

      const operator = await appPermissions.resolveOperatorFromCtx(ctx);
      appPermissions.assertSystemApplicationMutable(application, operator);
      const existingPermissionRows = await appPermissions.loadExistingPermissionRows(id);
      await appPermissions.assertCanManageApplication(ctx, {
        application,
        capabilityCode: CAP.CREDENTIAL,
        existingItems: appPermissions.normalizeExistingItems(existingPermissionRows),
        operator,
      });

      // 生成应用统一密钥（不再依赖 salt）
      const app_secret = crypto.randomBytes(32).toString('hex');
      const oldSnapshot = redactApplicationSnapshot(application);

      await application.update({
        api_connect_config: {
          ...(application.api_connect_config || {}),
          app_secret
        },
        sso_config: {
          ...(application.sso_config || {}),
          client_secret: app_secret
        }
      });

      ctx.state.auditContext = {
        resource_id: id,
        resource_name: application.name,
        old_data: oldSnapshot,
        new_data: redactApplicationSnapshot(application),
      };

      ctx.body = {
        code: 200,
        message: '生成成功',
        data: {
          app_secret
        }
      };
    } catch (error) {
      logger.error('生成应用密钥失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '生成应用密钥失败',
        error: error.message
      };
    }
  }

  // 获取应用Token
  static async getToken(ctx) {
    try {
      const { application_id, app_secret } = ctx.request.body;

      // 验证参数
      if (!application_id || !app_secret) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: 'application_id和app_secret不能为空',
          data: null
        };
        return;
      }

      // UUID 校验
      if (!isUuid(application_id)) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '无效的application_id',
          data: null
        };
        return;
      }

      const application = await Application.findByPk(application_id);
      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用不存在',
          data: null
        };
        return;
      }

      // 验证app_secret
      const stored_config = application.api_connect_config;
      if (!stored_config || stored_config.app_secret !== app_secret) {
        ctx.status = 401;
        ctx.body = {
          code: 401,
          message: '无效的app_secret',
          data: null
        };
        return;
      }

      // 生成JWT token
      const token = jwt.sign(
        {
          application_id,
          type: 'application'
        },
        config.api.security.jwtSecret,
        {
          expiresIn: config.api.security.jwtExpiresIn
        }
      );

      ctx.body = {
        code: 200,
        message: '获取成功',
        data: {
          token
        }
      };
    } catch (error) {
      logger.error('获取应用Token失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取应用Token失败',
        error: error.message
      };
    }
  }

  // 获取SSO应用信息
  static async getSsoInfo(ctx) {
    try {
      const { id } = ctx.params;

      // UUID 校验
      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: "应用端不存在",
          data: null
        };
        return;
      }

      const application = await Application.findByPk(id);
      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: "应用端不存在",
          data: null
        };
        return;
      }

      // 检查SSO是否启用
      if (!application.sso_enabled) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: "该应用未启用SSO",
          data: null
        };
        return;
      }

      // 检查SSO配置是否存在（统一密钥 client_secret / app_secret，兼容旧版 salt）
      if (!hasSsoSigningSecret(application)) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: 'SSO配置不完整，请先生成应用统一密钥',
          data: null
        };
        return;
      }

      const signingSecret = resolveSsoSigningSecret(application);

      // 生成当前时间戳
      const currentTimestamp = Date.now().toString();
      
      // 使用bcrypt加密时间戳
      const bcrypt = require("bcryptjs");

      // 使用应用统一密钥和当前时间戳生成 SSO 回调校验 secret
      const secret = await bcrypt.hash(currentTimestamp + signingSecret, 10);

        // 获取跳转模式，默认为POST_REDIRECT（POST跳转）
        const redirectMode = application.sso_config.redirect_mode !== undefined
          ? application.sso_config.redirect_mode
          : config.api.sso.redirectMode.default;

      // 构建SSO配置信息（不含密钥；login_page 供登录页换肤）
      const loginPage = normalizeSsoLoginPage(application.sso_config?.login_page);
      const ssoConfig = {
        currentTimestamp,
        secret,
        protocol: application.sso_config.protocol || "OIDC",
        // 登录页据此跳转：开发模式且应用启用 DEV 重定向时，返回 DEV 地址
        redirect_uri: resolveSsoRedirectUri(application.sso_config, requestHostInfo(ctx), {
          isDevMode: isPlatformDevMode(),
        }),
        redirect_uri_use_system_host: !!application.sso_config.redirect_uri_use_system_host,
        redirect_mode: redirectMode,
        // 该应用的登录页是否要求人类验证（滑块）；未配置时跟随平台全局开关
        login_verify_enabled: resolveLoginVerifyEnabled({
          appFlag: application.sso_config?.login_verify_enabled,
          globalFlag: config.api?.loginVerify?.enabled !== false,
        }),
        ...(loginPage ? { login_page: loginPage } : {}),
      };

      // 构建返回数据
      const ssoInfo = {
        application_id: application.application_id,
        name: application.name,
        code: application.code,
        logo_url: application.logo_url,
        status: application.status,
        sso_enabled: application.sso_enabled,
        sso_config: ssoConfig,
        description: application.description,
        created_at: application.created_at,
        updated_at: application.updated_at
      };

      ctx.body = {
        code: 200,
        message: "success",
        data: ssoInfo
      };
    } catch (error) {
      logger.error("获取SSO应用信息失败", { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: "获取SSO应用信息失败",
        error: error.message
      };
    }
  }

  /** 获取系统内置应用（EADAF）公开品牌信息，无需登录 */
  static async getSystemBranding(ctx) {
    try {
      const application = await Application.findOne({
        where: {
          [Op.or]: [
            { application_id: config.systemApplication.applicationId },
            { code: SYSTEM_APPLICATION_CODE },
          ],
        },
      });

      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '系统应用不存在',
          data: null,
        };
        return;
      }

      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          application_id: application.application_id,
          name: application.name,
          code: application.code,
          logo_url: application.logo_url,
          description: application.description,
        },
      };
    } catch (error) {
      logger.error('获取系统应用品牌信息失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取系统应用品牌信息失败',
        error: error.message,
      };
    }
  }

  /** 获取应用顶层 Skill 说明 */
  static async getTopLevelSkill(ctx) {
    try {
      const { id } = ctx.params;

      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null,
        };
        return;
      }

      const application = await Application.findByPk(id, {
        attributes: ['application_id', 'name', 'top_level_skill_markdown', 'updated_at'],
      });

      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null,
        };
        return;
      }

      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          applicationId: application.application_id,
          applicationName: application.name,
          contentMarkdown: application.top_level_skill_markdown || '',
          updatedAt: application.updated_at,
        },
      };
    } catch (error) {
      logger.error('获取应用顶层 Skill 失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取应用顶层 Skill 失败',
        data: null,
      };
    }
  }

  /** 更新应用顶层 Skill 说明 */
  static async updateTopLevelSkill(ctx) {
    try {
      const { id } = ctx.params;
      const { contentMarkdown } = ctx.request.body || {};

      if (!isUuid(id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null,
        };
        return;
      }

      if (contentMarkdown !== undefined && typeof contentMarkdown !== 'string') {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: 'contentMarkdown 必须为字符串',
          data: null,
        };
        return;
      }

      const application = await Application.findByPk(id);
      if (!application) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '应用端不存在',
          data: null,
        };
        return;
      }

      const operator = await appPermissions.resolveOperatorFromCtx(ctx);
      appPermissions.assertSystemApplicationMutable(application, operator);
      await appPermissions.resolveAppCapabilityAccess(ctx, application.application_id, CAP.EDIT, { operator });

      const oldMarkdown = application.top_level_skill_markdown || '';

      await application.update({
        top_level_skill_markdown: contentMarkdown ?? '',
      });

      ctx.state.auditContext = {
        resource_id: id,
        resource_name: application.name,
        old_data: { top_level_skill_markdown: oldMarkdown },
        new_data: { top_level_skill_markdown: application.top_level_skill_markdown || '' },
      };

      ctx.body = {
        code: 200,
        message: '保存成功',
        data: {
          applicationId: application.application_id,
          applicationName: application.name,
          contentMarkdown: application.top_level_skill_markdown || '',
          updatedAt: application.updated_at,
        },
      };
    } catch (error) {
      logger.error('更新应用顶层 Skill 失败', { error: error.message });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '更新应用顶层 Skill 失败',
        data: null,
      };
    }
  }

  /** 公开 API 目录：供第三方开发人员查看应用可访问的 API，无需登录 */
  static async getPublicApiCatalog(ctx) {
    try {
      const data = await getPublicApiCatalog(ctx.params.key);
      ctx.body = {
        code: 200,
        message: 'success',
        data,
      };
    } catch (error) {
      const status = error.status || 500;
      ctx.status = status;
      ctx.body = {
        code: status,
        message: error.message || '获取 API 目录失败',
        data: null,
      };
    }
  }

  /**
   * 返回 OpenAPI 3.0 JSON（纯 JSON，供 AI / 工具直接读取）。
   * 不套 { code, message, data } 外壳，直接输出 OpenAPI 规范对象。
   */
  static async getPublicApiOpenApi(ctx) {
    try {
      const openapi = await getPublicApiOpenApi(ctx.params.key);
      ctx.set('Content-Type', 'application/json; charset=utf-8');
      ctx.body = openapi;
    } catch (error) {
      const status = error.status || 500;
      ctx.status = status;
      ctx.set('Content-Type', 'application/json; charset=utf-8');
      ctx.body = {
        openapi: '3.0.3',
        error: error.message || '生成 OpenAPI 失败',
        status,
      };
    }
  }

  /**
   * 返回 EADAF API 调用 Skill（纯 Markdown，供 AI / 工具直接读取）。
   * 不套 { code, message, data } 外壳。
   */
  static async getPublicApiSkill(ctx) {
    try {
      const { getPublicApiSkillMarkdown } = require('../services/eadafApiSkillService');
      const { markdown, version, contentType } = await getPublicApiSkillMarkdown(ctx.params.key);
      ctx.set('Content-Type', contentType);
      if (version) {
        ctx.set('X-EADAF-Api-Skill-Version', version);
      }
      ctx.body = markdown;
    } catch (error) {
      const status = error.status || 500;
      ctx.status = status;
      ctx.set('Content-Type', 'text/plain; charset=utf-8');
      ctx.body = error.message || '获取 API Skill 失败';
    }
  }
}

module.exports = ApplicationController;
