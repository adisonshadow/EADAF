'use strict';

/**
 * 应用权限（v3）服务。
 *
 * 唯一事实源：`eadaf.application_permissions`（BUSINESS_API / PLATFORM_API / OUTBOUND_WEBHOOK）。
 * - 系统内置应用 EADAF 不落表，读视图返回全量只读；
 * - 旧字段 `applications.builtin_api_scope` / `outbound_webhook_scope` 在同一事务内同步，兼容一个版本；
 * - `applications.api_data_scope` 只保留数据范围 / 归属 / 文档数据域语义，不再作为应用 Token 权限来源；
 * - 含 `legacy_exempt` 的应用清理前由 R0（超级管理员/开发者密钥）管理其权限与凭证；
 * - 非超管按 `management_scope.appIds` / `appPermissionCeiling` 约束（来源：UserPermissionService）。
 *
 * 纯函数（解析、diff、上限、导入计划）均与数据库解耦，便于 node:test 单测。
 */

const { Op } = require('sequelize');
const { isDeepStrictEqual } = require('node:util');
const logger = require('../utils/logger');
const { stripUnchangedSecretFields, isMaskedSecret } = require('../utils/secretMask');
const { mergeSsoLoginPage } = require('../utils/ssoLoginPage');

const SYSTEM_APPLICATION_CODE = 'EADAF';

const SCOPE_TYPE = Object.freeze({
  BUSINESS_API: 'BUSINESS_API',
  PLATFORM_API: 'PLATFORM_API',
  OUTBOUND_WEBHOOK: 'OUTBOUND_WEBHOOK',
});
const SCOPE_TYPES = Object.freeze([
  SCOPE_TYPE.BUSINESS_API,
  SCOPE_TYPE.PLATFORM_API,
  SCOPE_TYPE.OUTBOUND_WEBHOOK,
]);
const RUNTIME_SCOPE_TYPES = new Set([SCOPE_TYPE.BUSINESS_API, SCOPE_TYPE.PLATFORM_API]);
const SCOPE_TYPE_ORDER = new Map(SCOPE_TYPES.map((type, index) => [type, index]));

/** 应用管理能力码（契约 §2） */
const CAPABILITY = Object.freeze({
  CREATE: 'console:application:create',
  EDIT: 'console:application:edit',
  DELETE: 'console:application:delete',
  CREDENTIAL: 'console:application:credential',
  SSO: 'console:application:sso',
  ROLE_BINDING: 'console:application:role_binding',
  PERMISSION_READ: 'console:application:permission:read',
  PERMISSION_UPDATE: 'console:application:permission:update',
  PERMISSION_IMPORT: 'console:application:permission:import',
  PERMISSION_EXPORT: 'console:application:permission:export',
  ORGANIZATION_READ: 'console:application:organization:read',
  ORGANIZATION_MANAGE: 'console:application:organization:manage',
  USER_ACCESS: 'console:application:user_access',
});

/** 业务 API 可新授权的状态（disabled / 其它状态不可新授权） */
const GRANTABLE_BUSINESS_STATUSES = new Set(['draft', 'published']);

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function httpError(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

function scopeKey(scopeType, scopeCode) {
  return `${scopeType}:${scopeCode}`;
}

function isSystemApplication(applicationLike) {
  return String(applicationLike?.code || '') === SYSTEM_APPLICATION_CODE;
}

function getApplicationId(applicationLike) {
  return String(applicationLike?.application_id || applicationLike?.applicationId || '');
}

function normalizeScopeType(value) {
  const type = String(value ?? '').trim().toUpperCase();
  if (!SCOPE_TYPES.includes(type)) {
    throw httpError(`不支持的权限范围类型：${value || '(空)'}`, 400);
  }
  return type;
}

function normalizeScopeCode(value) {
  const code = typeof value === 'string' ? value.trim() : '';
  if (!code) throw httpError('权限 scopeCode 不能为空', 400);
  if (code.length > 160) throw httpError(`权限 scopeCode 过长：${code.slice(0, 40)}…`, 400);
  return code;
}

function normalizeScopeItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw httpError('权限项必须为 { scopeType, scopeCode } 对象', 400);
  }
  return {
    scopeType: normalizeScopeType(item.scopeType ?? item.scope_type),
    scopeCode: normalizeScopeCode(item.scopeCode ?? item.scope_code),
  };
}

/** 去重（保持首次出现顺序） */
function dedupeScopeItems(items = []) {
  const seen = new Map();
  for (const raw of items) {
    const item = raw && typeof raw === 'object'
      ? {
        scopeType: String(raw.scopeType ?? raw.scope_type ?? '').trim().toUpperCase(),
        scopeCode: String(raw.scopeCode ?? raw.scope_code ?? '').trim(),
      }
      : null;
    if (!item || !SCOPE_TYPES.includes(item.scopeType) || !item.scopeCode) continue;
    const key = scopeKey(item.scopeType, item.scopeCode);
    if (!seen.has(key)) seen.set(key, item);
  }
  return [...seen.values()];
}

/** 规范化「已存权限 / 计划项」：接受 DB 行（scope_type/scope_code/legacy_exempt）与 camelCase */
function normalizeExistingItems(items = []) {
  if (!Array.isArray(items)) return [];
  const map = new Map();
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const scopeType = String(raw.scopeType ?? raw.scope_type ?? '').trim().toUpperCase();
    const scopeCode = String(raw.scopeCode ?? raw.scope_code ?? '').trim();
    if (!SCOPE_TYPES.includes(scopeType) || !scopeCode) continue;
    const legacyExempt = Boolean(raw.legacyExempt ?? raw.legacy_exempt ?? false);
    const key = scopeKey(scopeType, scopeCode);
    if (map.has(key)) {
      if (legacyExempt) map.get(key).legacyExempt = true;
      continue;
    }
    map.set(key, { scopeType, scopeCode, legacyExempt });
  }
  return [...map.values()];
}

function normalizeBoolean(value, fieldName) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return Boolean(value);
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(text)) return true;
    if (['false', '0', 'no', 'off'].includes(text)) return false;
  }
  throw httpError(`${fieldName} 必须为布尔值`, 400);
}

function sortScopeItems(items = []) {
  return [...items].sort((a, b) => {
    const orderDiff = (SCOPE_TYPE_ORDER.get(a.scopeType) ?? 99) - (SCOPE_TYPE_ORDER.get(b.scopeType) ?? 99);
    if (orderDiff !== 0) return orderDiff;
    return String(a.scopeCode).localeCompare(String(b.scopeCode));
  });
}

function codesByType(items = [], scopeType) {
  return items
    .filter((item) => item.scopeType === scopeType)
    .map((item) => item.scopeCode);
}

/** 域通配符 / UUID 不允许出现在权限清单文件里（导出与保存只落稳定叶子 code） */
function isWildcardScopeCode(code) {
  const value = String(code ?? '').trim();
  return value.includes('*') || value.endsWith(':') || value.startsWith(':');
}

function normalizeJsonValue(value) {
  return JSON.parse(JSON.stringify(value ?? {}));
}

/* ------------------------------------------------------------------ */
/* 字段级能力映射（纯函数，供 PUT / POST /applications 与单测使用）       */
/* ------------------------------------------------------------------ */

/**
 * 新建应用：字段出现即要求对应能力（基础字段除外）。
 * - sso_config / sso_enabled → console:application:sso；sso_config.client_secret 另需 credential；
 * - api_connect_config / api_enabled → console:application:credential；
 * - role_ids → console:application:role_binding；
 * - api_data_scope / builtin_api_scope / outbound_webhook_scope → console:application:permission:update。
 */
function computeApplicationCreateCapabilities({ body = {} } = {}) {
  const payload = body && typeof body === 'object' ? body : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(payload, key);
  const hasSsoFields = has('sso_config') || has('sso_enabled');
  const hasCredentialFields = has('api_connect_config') || has('api_enabled');
  const hasRoleFields = has('role_ids');
  const hasDataScopeFields = has('api_data_scope');
  const hasBuiltinScopeField = has('builtin_api_scope');
  const hasWebhookScopeField = has('outbound_webhook_scope');
  const hasPermissionFields = hasDataScopeFields || hasBuiltinScopeField || hasWebhookScopeField;
  const ssoSecretProvided = Boolean(
    payload.sso_config
    && typeof payload.sso_config === 'object'
    && typeof payload.sso_config.client_secret === 'string'
    && payload.sso_config.client_secret.trim()
    && !isMaskedSecret(payload.sso_config.client_secret),
  );
  const requiredCapabilities = [];
  if (hasSsoFields) requiredCapabilities.push(CAPABILITY.SSO);
  if (hasCredentialFields || ssoSecretProvided) requiredCapabilities.push(CAPABILITY.CREDENTIAL);
  if (hasRoleFields) requiredCapabilities.push(CAPABILITY.ROLE_BINDING);
  if (hasPermissionFields) requiredCapabilities.push(CAPABILITY.PERMISSION_UPDATE);
  return {
    hasSsoFields,
    hasCredentialFields,
    hasRoleFields,
    hasDataScopeFields,
    hasBuiltinScopeField,
    hasWebhookScopeField,
    hasPermissionFields,
    ssoSecretProvided,
    requiredCapabilities: [...new Set(requiredCapabilities)],
  };
}

/**
 * 更新应用：按「实际变更字段」映射所需能力（设计 3.9.7：聚合 PUT 必须按变更字段分别校验）。
 * - 基础信息（name/description/logo_url/status/code）变更 → console:application:edit；
 *   code 变更另需 root（由控制器判定），这里只标记 codeChanged；
 * - sso_enabled / sso_config 变更 → console:application:sso；client_secret 实际变更另需 credential；
 * - api_enabled / api_connect_config 变更 → console:application:credential；
 * - role_ids 集合变更 → console:application:role_binding；
 * - api_data_scope / builtin_api_scope / outbound_webhook_scope 只要出现即需 console:application:permission:update。
 */
function computeApplicationUpdateCapabilities({ application = {}, body = {}, currentRoleIds = [] } = {}) {
  const payload = body && typeof body === 'object' ? body : {};
  const current = application && typeof application === 'object' ? application : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(payload, key);
  const hasValue = (key) => has(key) && payload[key] !== undefined;

  const basicChanged = (hasValue('name') && payload.name !== current.name)
    || (hasValue('description') && (payload.description ?? null) !== (current.description ?? null))
    || (hasValue('logo_url') && (payload.logo_url || null) !== (current.logo_url || null))
    || (hasValue('status') && payload.status !== current.status)
    || (hasValue('code') && payload.code !== current.code);
  const codeChanged = hasValue('code') && payload.code !== current.code;

  // SSO 配置变更（掩码 / 空密钥视为未修改）
  const ssoInput = payload.sso_config && typeof payload.sso_config === 'object' ? payload.sso_config : null;
  const incomingSso = stripUnchangedSecretFields(ssoInput, ['client_secret']);
  let ssoConfigChanged = false;
  let ssoSecretChanged = false;
  if (ssoInput) {
    const loginPage = mergeSsoLoginPage(current.sso_config?.login_page, ssoInput.login_page);
    const next = { ...(current.sso_config || {}), ...incomingSso };
    if (loginPage !== undefined) next.login_page = loginPage;
    else delete next.login_page;
    ssoConfigChanged = !isDeepStrictEqual(
      normalizeJsonValue(next),
      normalizeJsonValue(current.sso_config || {}),
    );
    ssoSecretChanged = Boolean(
      typeof incomingSso?.client_secret === 'string'
      && incomingSso.client_secret
      && incomingSso.client_secret !== (current.sso_config?.client_secret || ''),
    );
  }
  const ssoEnabledChanged = hasValue('sso_enabled')
    && Boolean(payload.sso_enabled) !== Boolean(current.sso_enabled);

  // API 接入配置变更
  const apiInput = payload.api_connect_config && typeof payload.api_connect_config === 'object'
    ? payload.api_connect_config
    : null;
  const incomingApi = stripUnchangedSecretFields(apiInput, ['app_secret']);
  const mergedApi = apiInput
    ? { ...(current.api_connect_config || {}), ...incomingApi }
    : current.api_connect_config;
  const apiConfigChanged = Boolean(apiInput)
    && !isDeepStrictEqual(
      normalizeJsonValue(mergedApi || {}),
      normalizeJsonValue(current.api_connect_config || {}),
    );
  const apiEnabledChanged = hasValue('api_enabled')
    && Boolean(payload.api_enabled) !== Boolean(current.api_enabled);

  // 可绑定角色集合变更
  let requestedRoleIds = null;
  if (has('role_ids')) {
    if (payload.role_ids === null || payload.role_ids === undefined) {
      requestedRoleIds = [];
    } else if (Array.isArray(payload.role_ids)) {
      requestedRoleIds = [...new Set(payload.role_ids.map((id) => String(id ?? '').trim()).filter(Boolean))];
    } else {
      requestedRoleIds = []; // 类型错误由控制器返回 400；这里按空集合处理
    }
  }
  const roleChanged = requestedRoleIds !== null
    && !isDeepStrictEqual(
      [...requestedRoleIds].sort(),
      [...new Set((currentRoleIds || []).map(String))].sort(),
    );

  const hasDataScopeFields = has('api_data_scope');
  const hasBuiltinScopeField = has('builtin_api_scope');
  const hasWebhookScopeField = has('outbound_webhook_scope');
  const hasBizdataScopeField = has('bizdata_scope_codes');
  const currentBizdataScope = Array.isArray(current.bizdata_scope_codes)
    ? [...new Set(current.bizdata_scope_codes.map(String))].sort()
    : [];
  const nextBizdataScope = hasBizdataScopeField && Array.isArray(payload.bizdata_scope_codes)
    ? [...new Set(payload.bizdata_scope_codes.map(String))].sort()
    : currentBizdataScope;
  const bizdataScopeChanged = hasBizdataScopeField
    && !isDeepStrictEqual(nextBizdataScope, currentBizdataScope);
  const credentialChanged = apiEnabledChanged || apiConfigChanged;
  const ssoChanged = ssoEnabledChanged || ssoConfigChanged;

  const requiredCapabilities = [];
  if (basicChanged || bizdataScopeChanged) requiredCapabilities.push(CAPABILITY.EDIT);
  if (ssoChanged) requiredCapabilities.push(CAPABILITY.SSO);
  if (credentialChanged || ssoSecretChanged) requiredCapabilities.push(CAPABILITY.CREDENTIAL);
  if (roleChanged) requiredCapabilities.push(CAPABILITY.ROLE_BINDING);
  if (hasDataScopeFields || hasBuiltinScopeField || hasWebhookScopeField) {
    requiredCapabilities.push(CAPABILITY.PERMISSION_UPDATE);
  }

  return {
    basicChanged,
    codeChanged,
    ssoEnabledChanged,
    ssoConfigChanged,
    ssoSecretChanged,
    ssoChanged,
    credentialChanged,
    apiEnabledChanged,
    apiConfigChanged,
    roleChanged,
    requestedRoleIds,
    hasRoleField: has('role_ids'),
    hasDataScopeFields,
    hasBuiltinScopeField,
    hasWebhookScopeField,
    hasBizdataScopeField,
    bizdataScopeChanged,
    requiredCapabilities: [...new Set(requiredCapabilities)],
  };
}

/* ------------------------------------------------------------------ */
/* 入参解析                                                            */
/* ------------------------------------------------------------------ */

const ARRAY_FIELDS = [
  { field: 'businessApis', scopeType: SCOPE_TYPE.BUSINESS_API },
  { field: 'platformApis', scopeType: SCOPE_TYPE.PLATFORM_API },
  { field: 'outboundWebhooks', scopeType: SCOPE_TYPE.OUTBOUND_WEBHOOK },
];

/**
 * 解析 PUT /applications/:id/permissions 的 body：
 * - `{ items: [{ scopeType, scopeCode }], replace?: boolean }`
 * - `{ businessApis: string[], platformApis: string[], outboundWebhooks: string[], replace?: boolean }`
 * 三类数组视为「全量目标」（省略的类别按空处理；replace=false 时为增量）。
 */
function parsePermissionPayload(body) {
  const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const presentArrays = ARRAY_FIELDS.filter(({ field }) => payload[field] !== undefined);
  const hasItems = payload.items !== undefined;
  if (hasItems && presentArrays.length) {
    throw httpError('items 与 businessApis/platformApis/outboundWebhooks 不能同时传入', 400);
  }

  let items;
  if (hasItems) {
    if (!Array.isArray(payload.items)) throw httpError('items 必须为数组', 400);
    items = payload.items.map(normalizeScopeItem);
  } else if (presentArrays.length) {
    items = [];
    for (const { field, scopeType } of ARRAY_FIELDS) {
      const arr = payload[field];
      if (arr === undefined) continue;
      if (!Array.isArray(arr)) throw httpError(`${field} 必须为字符串数组`, 400);
      for (const raw of arr) {
        if (typeof raw !== 'string') throw httpError(`${field} 必须为字符串数组`, 400);
        const code = raw.trim();
        if (!code) continue;
        items.push({ scopeType, scopeCode: normalizeScopeCode(code) });
      }
    }
  } else {
    throw httpError('请提供 items 或 businessApis/platformApis/outboundWebhooks', 400);
  }

  items = dedupeScopeItems(items);
  const replace = payload.replace === undefined ? true : normalizeBoolean(payload.replace, 'replace');
  return { items, replace, shape: hasItems ? 'items' : 'arrays' };
}

function parseImportMode(value, fallback = 'merge') {
  if (value === undefined || value === null || value === '') return fallback;
  const mode = String(value).trim().toLowerCase();
  if (mode !== 'merge' && mode !== 'replace') {
    throw httpError("mode 只能为 'merge'（默认）或 'replace'", 400);
  }
  return mode;
}

/** 从导入请求体 `{ file, mode }` 中取出文件对象（字符串会尝试 JSON.parse） */
function extractImportFile(body) {
  const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  let file = payload.file !== undefined ? payload.file : payload;
  if (typeof file === 'string') {
    try {
      file = JSON.parse(file);
    } catch {
      throw httpError('导入文件不是合法的 JSON', 400);
    }
  }
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw httpError('导入文件格式不正确：顶层必须是 JSON 对象', 400);
  }
  return { file, mode: parseImportMode(payload.mode) };
}

/* ------------------------------------------------------------------ */
/* 上限（appPermissionCeiling）                                        */
/* ------------------------------------------------------------------ */

/**
 * 规范化 ceiling：
 * - null / undefined → 未限制（active=false）
 * - `[]` → 显式空范围（active=true, keys 为空 → 所有运行时权限都被拒）
 * - `[{ scopeType, scopeCode }]` 或 `['TYPE:code']`（UserPermissionService 输出）
 * - `{ businessApis, platformApis, outboundWebhooks }` 或 `{ scopes: [...] }`
 * 返回 `{ active, keys:Set<'TYPE:code'>, restrictWebhooks }`。
 */
function normalizeCeiling(raw) {
  const empty = { active: false, keys: new Set(), restrictWebhooks: false };
  if (raw === null || raw === undefined) return empty;

  const addEntry = (entry, keys) => {
    let type;
    let code;
    if (typeof entry === 'string') {
      const text = entry.trim();
      const idx = text.indexOf(':');
      if (idx <= 0) return false;
      type = text.slice(0, idx).toUpperCase();
      code = text.slice(idx + 1).trim();
    } else if (entry && typeof entry === 'object') {
      type = String(entry.scopeType ?? entry.scope_type ?? '').trim().toUpperCase();
      code = String(entry.scopeCode ?? entry.scope_code ?? entry.code ?? '').trim();
    }
    if (!SCOPE_TYPES.includes(type) || !code) return false;
    keys.add(scopeKey(type, code));
    return type === SCOPE_TYPE.OUTBOUND_WEBHOOK;
  };

  if (Array.isArray(raw)) {
    const keys = new Set();
    let restrictWebhooks = false;
    for (const entry of raw) {
      if (addEntry(entry, keys)) restrictWebhooks = true;
    }
    return { active: true, keys, restrictWebhooks };
  }

  if (typeof raw === 'object') {
    if (Array.isArray(raw.scopes)) return normalizeCeiling(raw.scopes);
    const keys = new Set();
    let restrictWebhooks = false;
    let recognized = false;
    const fields = [
      ['businessApis', SCOPE_TYPE.BUSINESS_API],
      ['business_apis', SCOPE_TYPE.BUSINESS_API],
      ['platformApis', SCOPE_TYPE.PLATFORM_API],
      ['platform_apis', SCOPE_TYPE.PLATFORM_API],
      ['outboundWebhooks', SCOPE_TYPE.OUTBOUND_WEBHOOK],
      ['outbound_webhooks', SCOPE_TYPE.OUTBOUND_WEBHOOK],
    ];
    for (const [field, type] of fields) {
      if (!Object.prototype.hasOwnProperty.call(raw, field)) continue;
      recognized = true;
      const arr = raw[field];
      if (!Array.isArray(arr)) continue;
      for (const code of arr) {
        const value = String(code ?? '').trim();
        if (value) keys.add(scopeKey(type, value));
      }
      if (type === SCOPE_TYPE.OUTBOUND_WEBHOOK) restrictWebhooks = true;
    }
    if (!recognized) return empty;
    return { active: true, keys, restrictWebhooks };
  }

  return empty;
}

function ceilingPolicyOf(policyOrCeiling) {
  if (!policyOrCeiling) return { main: null, userAccess: null };
  if (policyOrCeiling.main !== undefined || policyOrCeiling.userAccess !== undefined) {
    return {
      main: policyOrCeiling.main || null,
      userAccess: policyOrCeiling.userAccess || null,
    };
  }
  if (policyOrCeiling.keys instanceof Set) {
    return { main: policyOrCeiling, userAccess: null };
  }
  return { main: normalizeCeiling(policyOrCeiling), userAccess: null };
}

function isScopeAllowedByCeilingPolicy(policy, item) {
  if (!policy) return true;
  const { main, userAccess } = policy;
  const type = item.scopeType;
  const key = scopeKey(type, item.scopeCode);
  if (main?.active) {
    const checkMain = RUNTIME_SCOPE_TYPES.has(type) || (type === SCOPE_TYPE.OUTBOUND_WEBHOOK && main.restrictWebhooks);
    if (checkMain && !main.keys.has(key)) return false;
  }
  // 业务 API 变更同时受 user_access 授予的 ceiling 约束（其它类型只看主能力上限）
  if (type === SCOPE_TYPE.BUSINESS_API && userAccess?.active && !userAccess.keys.has(key)) {
    return false;
  }
  return true;
}

/**
 * 校验「当前权限 + 目标权限」是否都在 ceiling 内。
 * @returns {{ok:boolean, violations:Array<{scopeType:string,scopeCode:string,source:'current'|'target'}>}}
 */
function evaluateCeilingPolicy(policyOrCeiling, { existingItems = [], targetItems = [] } = {}) {
  const policy = ceilingPolicyOf(policyOrCeiling);
  const active = Boolean(policy.main?.active || policy.userAccess?.active);
  if (!active) return { ok: true, violations: [] };

  const existing = normalizeExistingItems(existingItems);
  const target = normalizeExistingItems(targetItems);
  const violations = [];
  const seen = new Set();
  const check = (items, source) => {
    for (const item of items) {
      if (isScopeAllowedByCeilingPolicy(policy, item)) continue;
      const dedupeKey = `${source}:${scopeKey(item.scopeType, item.scopeCode)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      violations.push({ scopeType: item.scopeType, scopeCode: item.scopeCode, source });
    }
  };
  check(existing, 'current');
  check(target, 'target');
  return { ok: violations.length === 0, violations };
}

/* ------------------------------------------------------------------ */
/* 目录元数据与目标范围校验                                            */
/* ------------------------------------------------------------------ */

/**
 * 取单条权限在当前目录中的状态。
 * catalog = { maps: { businessApis: Map, platformApis: Map, outboundWebhooks: Map } }
 */
function resolveScopeCatalogMeta(item, catalog) {
  const maps = catalog?.maps || {};
  const code = item.scopeCode;
  if (item.scopeType === SCOPE_TYPE.BUSINESS_API) {
    const meta = maps.businessApis?.get(code);
    if (!meta) return { exists: false, label: code, appGrantable: false, reason: '业务 API 不存在' };
    const status = String(meta.status || '').toLowerCase();
    const grantable = meta.grantable !== undefined
      ? Boolean(meta.grantable)
      : GRANTABLE_BUSINESS_STATUSES.has(status);
    return {
      exists: true,
      label: meta.name || code,
      appGrantable: grantable,
      reason: grantable ? null : '业务 API 未发布或已停用，不可新授权',
    };
  }
  if (item.scopeType === SCOPE_TYPE.PLATFORM_API) {
    const meta = maps.platformApis?.get(code);
    if (!meta) return { exists: false, label: code, appGrantable: false, reason: '平台接口不存在' };
    const grantable = meta.appGrantable !== false && !meta.adminCapability && !String(code).startsWith('console:');
    return {
      exists: true,
      label: meta.label || meta.name || code,
      appGrantable: grantable,
      adminCapability: Boolean(meta.adminCapability),
      reason: grantable ? null : '平台接口不允许授予应用（user-only 管理能力或高风险接口）',
    };
  }
  if (item.scopeType === SCOPE_TYPE.OUTBOUND_WEBHOOK) {
    const meta = maps.outboundWebhooks?.get(code);
    const status = String(meta?.status || '');
    const grantable = Boolean(meta) && status !== 'deleted';
    return {
      exists: Boolean(meta),
      label: meta?.name || code,
      appGrantable: grantable,
      reason: !meta ? '事件推送不存在' : (grantable ? null : '事件推送已删除，不可新授权'),
    };
  }
  return { exists: false, label: code, appGrantable: false, reason: '不支持的权限范围类型' };
}

/**
 * 规范化「新增 / 现存」目标项校验结果（纯函数）。
 * 规则：
 * - 新增项必须存在、启用且 appGrantable=true；
 * - 已存在项可保留（含历史豁免：legacy_exempt 原样保留，不因 appGrantable=false 被拒）；
 * - 但已存在的 appGrantable=false 且非 legacy_exempt 的平台接口会被拒绝（不得借保存保留不可授权项）；
 * - 不存在 / 已停用的已存项允许保留（避免历史孤儿权限阻断整表保存），仅作提示。
 */
function classifyTargetItem(item, existingMap, catalog) {
  const key = scopeKey(item.scopeType, item.scopeCode);
  const existing = existingMap.get(key);
  const meta = resolveScopeCatalogMeta(item, catalog);
  const legacyExempt = Boolean(existing?.legacyExempt);
  const base = {
    scopeType: item.scopeType,
    scopeCode: item.scopeCode,
    label: meta.label || item.scopeCode,
    appGrantable: Boolean(meta.appGrantable),
    legacyExempt,
  };

  if (existing) {
    if (
      item.scopeType === SCOPE_TYPE.PLATFORM_API
      && meta.exists
      && meta.appGrantable === false
      && !legacyExempt
    ) {
      return {
        ...base,
        action: 'forbidden',
        status: 403,
        code: 'FORBIDDEN_SCOPE',
        message: `平台接口 ${item.scopeCode} 不允许授予应用；仅存量 legacy_exempt 权限可保留`,
      };
    }
    const warning = legacyExempt
      ? '存量历史豁免权限，保留生效、不可新增'
      : (!meta.exists
        ? `存量权限当前已不存在（${meta.reason || '不在目录中'}），如不主动移除将保留`
        : (!meta.appGrantable ? `存量权限当前不可新授权（${meta.reason || '已停用'}），已保留` : null));
    return {
      ...base,
      action: 'exists',
      legacyExempt,
      message: warning || undefined,
    };
  }

  if (!meta.exists) {
    return { ...base, action: 'invalid', status: 400, code: 'INVALID_SCOPE', message: meta.reason || '权限项不存在' };
  }
  if (!meta.appGrantable) {
    return { ...base, action: 'forbidden', status: 403, code: 'FORBIDDEN_SCOPE', message: meta.reason || '该权限项不可授予应用' };
  }
  return { ...base, action: 'add', legacyExempt: false };
}

/**
 * 计算业务 API 增减（用于判断是否需要 user_access 与用户访问影响提示）。
 */
function computeBusinessApiChanges({ mode = 'replace', incomingItems = [], existingItems = [] } = {}) {
  const normalizedMode = mode === 'merge' ? 'merge' : 'replace';
  const incoming = dedupeScopeItems(incomingItems);
  const existing = normalizeExistingItems(existingItems);
  const existingBusiness = new Set(codesByType(existing, SCOPE_TYPE.BUSINESS_API));
  const incomingBusiness = new Set(codesByType(incoming, SCOPE_TYPE.BUSINESS_API));
  const addedBusinessApis = [...incomingBusiness].filter((code) => !existingBusiness.has(code)).sort();
  const removedBusinessApis = normalizedMode === 'replace'
    ? [...existingBusiness].filter((code) => !incomingBusiness.has(code)).sort()
    : [];
  return {
    addedBusinessApis,
    removedBusinessApis,
    businessChanged: addedBusinessApis.length > 0 || removedBusinessApis.length > 0,
  };
}

/** 业务 API 应用权限变更对 SSO 用户访问的影响说明（供保存 / 导入预览） */
function buildUserAccessImpact({
  addedBusinessApis = [],
  removedBusinessApis = [],
  appBoundOrgCodes = null,
} = {}) {
  const available = appBoundOrgCodes !== null && appBoundOrgCodes !== undefined;
  const boundSet = new Set((appBoundOrgCodes || []).map(String));
  const added = [...new Set(addedBusinessApis.map(String))].sort();
  const removed = [...new Set(removedBusinessApis.map(String))].sort();
  const notes = [];

  if (added.length || removed.length) {
    notes.push('业务 API 应用权限变更仅影响应用令牌及带「随应用组织范围」来源的 SSO 用户访问，不改变显式角色 / 用户 / 组织用户授权。');
    if (available) {
      const addedAffected = added.filter((code) => boundSet.has(code));
      const removedAffected = removed.filter((code) => boundSet.has(code));
      addedAffected.forEach((code) => {
        notes.push(`业务 API ${code} 带「随应用组织范围」来源：保存 / 导入后，绑定到本应用的组织的 SSO 用户将新增可调用该 API（组织范围不随权限文件导入，请在目标环境复核）。`);
      });
      removedAffected.forEach((code) => {
        notes.push(`业务 API ${code} 带「随应用组织范围」来源：保存 / 导入后，该应用 SSO 用户将不再可通过组织范围调用该 API。`);
      });
      if (!addedAffected.length && !removedAffected.length) {
        notes.push('本次变更的业务 API 当前没有「随应用组织范围」来源，不改变 SSO 用户访问，仅影响应用令牌调用。');
      } else {
        const otherAdded = added.filter((code) => !boundSet.has(code));
        const otherRemoved = removed.filter((code) => !boundSet.has(code));
        if (otherAdded.length || otherRemoved.length) {
          const parts = [
            ...otherAdded.map((code) => `新增 ${code}`),
            ...otherRemoved.map((code) => `移除 ${code}`),
          ];
          notes.push(`其余业务 API 不带「随应用组织范围」来源（${parts.join('；')}），仅影响应用令牌调用。`);
        }
      }
    } else {
      notes.push('未能读取业务 API 用户权限来源，无法判断「随应用组织范围」影响；请在保存前复核对应业务 API 的「用户权限」页签。');
    }
  }

  return {
    available,
    addedBusinessApis: added,
    removedBusinessApis: removed,
    appBoundOrgAdded: available ? added.filter((code) => boundSet.has(code)) : [],
    appBoundOrgRemoved: available ? removed.filter((code) => boundSet.has(code)) : [],
    notes,
  };
}

/**
 * 构建权限写入 / 导入计划（纯函数）。
 *
 * @param {object} input
 * @param {'merge'|'replace'} [input.mode]
 * @param {Array} [input.incomingItems] 本次提交 / 文件中的目标项（merge 时是增量）
 * @param {Array} [input.existingItems] 当前已存权限
 * @param {object} input.catalog loadPermissionCatalog() 的返回值
 * @param {object|null} [input.ceilingPolicy] `{ main, userAccess }` 或单个 ceiling
 * @param {boolean} [input.isSuperAdmin]
 * @param {boolean} [input.hasLegacyExempt] 当前应用是否含 legacy_exempt 行
 * @param {boolean} [input.hasUserAccess] 操作者是否持有并覆盖该应用的 user_access 能力
 * @param {boolean} [input.requireUserAccess] 业务 API 变更时是否要求 user_access（默认 true）
 * @param {Array<string>|null} [input.appBoundOrgCodes] 带「随应用组织范围」来源的业务 API code；null 表示无法读取
 *
 * @returns {{
 *   mode:'merge'|'replace', canApply:boolean, items:Array, errors:Array,
 *   added:Array, removed:Array, existing:Array, unchanged:Array,
 *   businessChanged:boolean, requiresUserAccess:boolean, userAccessImpact:object,
 *   ceilingBlocked:boolean, legacyBlocked:boolean, summary:object
 * }}
 */
function buildApplicationPermissionPlan({
  mode = 'replace',
  incomingItems = [],
  existingItems = [],
  catalog = { maps: {} },
  ceilingPolicy = null,
  isSuperAdmin = false,
  hasLegacyExempt = false,
  hasUserAccess = true,
  requireUserAccess = true,
  appBoundOrgCodes = null,
} = {}) {
  const normalizedMode = mode === 'merge' ? 'merge' : 'replace';
  const existing = normalizeExistingItems(existingItems);
  const existingMap = new Map(existing.map((item) => [scopeKey(item.scopeType, item.scopeCode), item]));
  const incoming = dedupeScopeItems(incomingItems);
  const incomingMap = new Map(incoming.map((item) => [scopeKey(item.scopeType, item.scopeCode), item]));
  const policy = ceilingPolicyOf(ceilingPolicy);

  const errors = [];
  const targetResults = [];
  for (const item of incoming) {
    const result = classifyTargetItem(item, existingMap, catalog);
    targetResults.push(result);
  }

  // 当前权限与目标权限的 ceiling 校验
  const resultingTarget = normalizedMode === 'replace'
    ? incoming
    : normalizeExistingItems([...existing, ...incoming]);
  const ceilingResult = evaluateCeilingPolicy(policy, {
    existingItems: existing,
    targetItems: resultingTarget,
  });
  const currentCeilingKeys = new Set(
    ceilingResult.violations.filter((v) => v.source === 'current').map((v) => scopeKey(v.scopeType, v.scopeCode)),
  );
  const targetCeilingKeys = new Set(
    ceilingResult.violations.filter((v) => v.source === 'target').map((v) => scopeKey(v.scopeType, v.scopeCode)),
  );

  // 应用级：含历史豁免权限的应用仅 R0 可管理
  const legacyBlocked = Boolean(hasLegacyExempt) && !isSuperAdmin;
  if (legacyBlocked) {
    errors.push({
      code: 'LEGACY_EXEMPT_APP',
      status: 403,
      message: '应用含历史豁免（legacy_exempt）权限，清理前仅超级管理员可管理其权限与凭证',
    });
  }

  // 目标项汇总（含 ceiling 拦截）
  const items = [];
  const added = [];
  const existingIncoming = [];
  let invalidCount = 0;
  let forbiddenCount = 0;
  for (const result of targetResults) {
    const key = scopeKey(result.scopeType, result.scopeCode);
    let { action } = result;
    let { message } = result;
    let status = result.status;
    let code = result.code;

    if (action !== 'invalid' && action !== 'forbidden') {
      if (currentCeilingKeys.has(key) || targetCeilingKeys.has(key)) {
        action = 'forbidden';
        status = 403;
        code = 'CEILING_EXCEEDED';
        message = '该权限超出操作者应用权限上限（appPermissionCeiling）';
      }
    }

    const item = {
      scopeType: result.scopeType,
      scopeCode: result.scopeCode,
      label: result.label,
      action,
      legacyExempt: Boolean(result.legacyExempt),
      appGrantable: Boolean(result.appGrantable),
      ...(message ? { message, reason: message } : {}),
    };
    items.push(item);

    if (action === 'invalid') {
      invalidCount += 1;
      errors.push({
        scopeType: result.scopeType,
        scopeCode: result.scopeCode,
        code: code || 'INVALID_SCOPE',
        status: status || 400,
        message: message || '权限项无效',
      });
    } else if (action === 'forbidden') {
      forbiddenCount += 1;
      errors.push({
        scopeType: result.scopeType,
        scopeCode: result.scopeCode,
        code: code || 'FORBIDDEN_SCOPE',
        status: status || 403,
        message: message || '该权限项不可授予应用',
      });
    } else if (action === 'exists') {
      existingIncoming.push({ scopeType: result.scopeType, scopeCode: result.scopeCode, legacyExempt: Boolean(result.legacyExempt) });
    } else if (action === 'add') {
      added.push({ scopeType: result.scopeType, scopeCode: result.scopeCode, legacyExempt: false });
    }
  }

  // 当前运行时权限本身就超出 ceiling：非 R0 无法管理该应用（即使打算移除超限项）
  const currentViolations = ceilingResult.violations.filter((v) => v.source === 'current');
  if (currentViolations.length) {
    const codes = currentViolations.slice(0, 5).map((v) => `${v.scopeType}:${v.scopeCode}`).join('、');
    errors.push({
      code: 'CEILING_CURRENT',
      status: 403,
      message: `应用当前运行时权限超出操作者应用权限上限（appPermissionCeiling）：${codes}${currentViolations.length > 5 ? ' 等' : ''}`,
    });
  }
  const ceilingBlocked = currentViolations.length > 0;

  // 替换模式下将被移除的现有项
  const removed = [];
  if (normalizedMode === 'replace') {
    for (const item of existing) {
      if (incomingMap.has(scopeKey(item.scopeType, item.scopeCode))) continue;
      const key = scopeKey(item.scopeType, item.scopeCode);
      const meta = resolveScopeCatalogMeta(item, catalog);
      removed.push({
        scopeType: item.scopeType,
        scopeCode: item.scopeCode,
        legacyExempt: Boolean(item.legacyExempt),
      });
      items.push({
        scopeType: item.scopeType,
        scopeCode: item.scopeCode,
        label: meta.label || item.scopeCode,
        action: 'remove',
        legacyExempt: Boolean(item.legacyExempt),
        appGrantable: Boolean(meta.appGrantable),
        ...(currentCeilingKeys.has(key) ? { message: '当前权限已超出操作者应用权限上限（appPermissionCeiling）' } : {}),
      });
    }
  }

  // 业务 API 变更、user_access 与用户访问影响
  const businessChanges = computeBusinessApiChanges({
    mode: normalizedMode,
    incomingItems: incoming,
    existingItems: existing,
  });
  const businessChanged = businessChanges.businessChanged;
  const requiresUserAccess = businessChanged;
  if (requiresUserAccess && requireUserAccess && !hasUserAccess) {
    errors.push({
      code: 'USER_ACCESS_REQUIRED',
      status: 403,
      message: '变更业务 API 的应用权限需要「应用用户访问」能力（console:application:user_access）',
    });
  }

  const userAccessImpact = buildUserAccessImpact({
    addedBusinessApis: businessChanges.addedBusinessApis,
    removedBusinessApis: businessChanges.removedBusinessApis,
    appBoundOrgCodes,
  });

  const unchanged = normalizedMode === 'replace'
    ? existingIncoming
    : normalizeExistingItems(existing); // merge 时未在文件中出现的存量权限保持不变

  const summary = {
    mode: normalizedMode,
    totalIncoming: incoming.length,
    added: added.length,
    existing: existingIncoming.length,
    existed: existingIncoming.length,
    removed: removed.length,
    invalid: invalidCount,
    forbidden: forbiddenCount,
    unchanged: unchanged.length,
    requiresUserAccess,
    userAccessImpact,
    canApply: errors.length === 0,
    legacyBlocked,
    ceilingBlocked,
  };

  return {
    mode: normalizedMode,
    canApply: errors.length === 0,
    items,
    errors,
    added,
    removed,
    existing: existingIncoming,
    unchanged,
    businessChanged,
    requiresUserAccess,
    userAccessImpact,
    ceilingBlocked,
    legacyBlocked,
    summary,
  };
}

/* ------------------------------------------------------------------ */
/* 目录与数据库读取                                                    */
/* ------------------------------------------------------------------ */

function getApplicationPermissionModel() {
  const models = require('../models');
  const Model = models.ApplicationPermission;
  if (!Model) {
    throw httpError('应用权限模型尚未就绪（ApplicationPermission）', 500);
  }
  return Model;
}

function loadScopeCatalogModule() {
  try {
    return require('./permissions/scopeCatalog');
  } catch (error) {
    logger.warn('加载 scopeCatalog 失败', { error: error.message });
    return null;
  }
}

function getUserPermissionService() {
  try {
    return require('./permissions/userPermissionService');
  } catch {
    return null;
  }
}

/** 平台接口目录（非 console；含 appGrantable 标记） */
function listPlatformCatalogEntries() {
  const scopeCatalog = loadScopeCatalogModule();
  if (scopeCatalog?.listPlatformApiScopes) {
    return scopeCatalog
      .listPlatformApiScopes({ includeConsole: false, appGrantableOnly: false })
      .filter((item) => !String(item.scopeCode || '').startsWith('console:'))
      .map((item) => ({
        code: item.scopeCode,
        label: item.label || item.name || item.scopeCode,
        name: item.name || item.label || item.scopeCode,
        domain: item.domain || '',
        description: item.description || '',
        appGrantable: item.appGrantable !== false,
        adminCapability: Boolean(item.adminCapability),
      }));
  }
  // 兜底：core scopeCatalog 尚未就绪时按契约前缀判定（正常不会走到）
  const { listBuiltinApis } = require('./builtinApi/catalog');
  const prefixes = ['authorization:', 'system:', 'user:account:', 'organization:department:'];
  return listBuiltinApis().map((api) => ({
    code: api.code,
    label: api.label,
    name: api.label,
    domain: api.domain || '',
    description: api.description || '',
    appGrantable: !prefixes.some((prefix) => String(api.code).startsWith(prefix)),
    adminCapability: false,
  }));
}

/**
 * 读取可授权目录（业务 API / 平台接口 / 事件推送）。
 * @returns {{catalog:{businessApis:Array,platformApis:Array,outboundWebhooks:Array}, maps:{businessApis:Map,platformApis:Map,outboundWebhooks:Map}, allBusinessApis:Array}}
 */
async function loadPermissionCatalog() {
  const { BizdataApiService, OutboundWebhook } = require('../models');
  const [businessRows, webhookRows] = await Promise.all([
    BizdataApiService.findAll({
      attributes: ['code', 'name', 'status', 'scope_code'],
      order: [['code', 'ASC']],
    }),
    OutboundWebhook.findAll({
      attributes: ['code', 'name', 'status'],
      order: [['code', 'ASC']],
    }),
  ]);

  const allBusinessApis = businessRows.map((row) => {
    const data = typeof row.toJSON === 'function' ? row.toJSON() : row;
    const status = String(data.status || '').toLowerCase();
    return {
      code: String(data.code),
      name: data.name || String(data.code),
      status,
      grantable: GRANTABLE_BUSINESS_STATUSES.has(status),
    };
  });
  const businessMaps = new Map(allBusinessApis.map((item) => [item.code, item]));
  const grantableBusinessApis = allBusinessApis
    .filter((item) => item.grantable)
    .map(({ code, name, status }) => ({ code, name, status }));

  const allWebhooks = webhookRows.map((row) => {
    const data = typeof row.toJSON === 'function' ? row.toJSON() : row;
    const status = String(data.status || '');
    return {
      code: String(data.code),
      name: data.name || String(data.code),
      status,
      grantable: status !== 'deleted',
    };
  });
  const webhookMaps = new Map(allWebhooks.map((item) => [item.code, item]));
  const selectableWebhooks = allWebhooks
    .filter((item) => item.grantable)
    .map(({ code, name, status }) => ({ code, name, status }));

  const platformList = listPlatformCatalogEntries();
  const platformMaps = new Map(platformList.map((item) => [item.code, item]));

  return {
    catalog: {
      businessApis: grantableBusinessApis,
      platformApis: platformList.map((item) => ({
        code: item.code,
        label: item.label,
        name: item.name,
        domain: item.domain,
        appGrantable: item.appGrantable,
        adminCapability: item.adminCapability,
      })),
      outboundWebhooks: selectableWebhooks,
    },
    maps: {
      businessApis: businessMaps,
      platformApis: platformMaps,
      outboundWebhooks: webhookMaps,
    },
    allBusinessApis,
  };
}

/** 读取应用的 application_permissions 行（按契约字段归一化） */
async function loadExistingPermissionRows(applicationId, { transaction } = {}) {
  const Model = getApplicationPermissionModel();
  const rows = await Model.findAll({
    where: { application_id: applicationId },
    order: [['scope_type', 'ASC'], ['scope_code', 'ASC']],
    transaction,
  });
  return rows.map((row) => {
    const data = typeof row.toJSON === 'function' ? row.toJSON() : row;
    return {
      id: data.id,
      applicationId: String(data.application_id),
      scopeType: String(data.scope_type || '').toUpperCase(),
      scopeCode: String(data.scope_code || ''),
      legacyExempt: Boolean(data.legacy_exempt),
      createdBy: data.created_by || null,
    };
  });
}

/** 读取带「随应用组织范围」来源的业务 API code（用于用户访问影响提示） */
async function loadAppBoundOrgScopeCodes() {
  const service = getUserPermissionService();
  if (!service?.getAppBoundOrgScopeCodes) return { available: false, codes: [] };
  try {
    const codes = await service.getAppBoundOrgScopeCodes();
    return {
      available: true,
      codes: [...new Set((codes || []).map(String).filter(Boolean))].sort(),
    };
  } catch (error) {
    logger.warn('读取「随应用组织范围」业务 API 来源失败', { error: error.message });
    return { available: false, codes: [] };
  }
}

/**
 * 在内存中组装应用权限读视图。
 * @param {object} application Application 实例或普通对象
 * @param {object} [options]
 * @param {object} [options.catalogData] 已加载的 loadPermissionCatalog() 结果（避免重复查询）
 * @param {Array} [options.existingRows] 已加载的 application_permissions 行
 */
async function buildApplicationPermissionSummary(application, { catalogData = null, existingRows = null } = {}) {
  const catalogLoaded = catalogData || await loadPermissionCatalog();
  const appId = getApplicationId(application);
  const isSystem = isSystemApplication(application);

  if (isSystem) {
    const items = sortScopeItems([
      ...catalogLoaded.allBusinessApis.map((item) => ({
        scopeType: SCOPE_TYPE.BUSINESS_API,
        scopeCode: item.code,
        legacyExempt: false,
        appGrantable: item.grantable,
        label: item.name,
      })),
      ...catalogLoaded.catalog.platformApis.map((item) => ({
        scopeType: SCOPE_TYPE.PLATFORM_API,
        scopeCode: item.code,
        legacyExempt: false,
        appGrantable: item.appGrantable,
        adminCapability: item.adminCapability,
        label: item.label,
      })),
      ...catalogLoaded.catalog.outboundWebhooks.map((item) => ({
        scopeType: SCOPE_TYPE.OUTBOUND_WEBHOOK,
        scopeCode: item.code,
        legacyExempt: false,
        appGrantable: true,
        label: item.name,
      })),
    ]);
    return {
      application: {
        applicationId: appId,
        code: application.code,
        name: application.name,
        status: application.status,
        api_enabled: Boolean(application.api_enabled),
      },
      items,
      businessApis: codesByType(items, SCOPE_TYPE.BUSINESS_API),
      platformApis: codesByType(items, SCOPE_TYPE.PLATFORM_API),
      outboundWebhooks: codesByType(items, SCOPE_TYPE.OUTBOUND_WEBHOOK),
      legacyExempt: [],
      readOnly: true,
      isSystemApplication: true,
      catalog: catalogLoaded.catalog,
    };
  }

  const rows = existingRows || await loadExistingPermissionRows(appId);
  const existing = normalizeExistingItems(rows);
  const items = sortScopeItems(existing.map((item) => {
    const meta = resolveScopeCatalogMeta(item, catalogLoaded);
    return {
      scopeType: item.scopeType,
      scopeCode: item.scopeCode,
      legacyExempt: item.legacyExempt,
      appGrantable: Boolean(meta.appGrantable),
      ...(meta.adminCapability ? { adminCapability: true } : {}),
      label: meta.label || item.scopeCode,
    };
  }));
  return {
    application: {
      applicationId: appId,
      code: application.code,
      name: application.name,
      status: application.status,
      api_enabled: Boolean(application.api_enabled),
    },
    items,
    businessApis: codesByType(items, SCOPE_TYPE.BUSINESS_API),
    platformApis: codesByType(items, SCOPE_TYPE.PLATFORM_API),
    outboundWebhooks: codesByType(items, SCOPE_TYPE.OUTBOUND_WEBHOOK),
    legacyExempt: items
      .filter((item) => item.legacyExempt)
      .map((item) => ({ scopeType: item.scopeType, scopeCode: item.scopeCode })),
    readOnly: false,
    isSystemApplication: false,
    catalog: catalogLoaded.catalog,
  };
}

/**
 * 只读解析应用权限集合（供运行时 / 公开文档 / 其他服务调用）。
 * @returns {Promise<{hasRows:boolean, source:'application_permissions'|'legacy'|'system', businessApis:string[], platformApis:string[], outboundWebhooks:string[], legacyExempt:Array}>}
 */
async function resolveApplicationPermissionSets(application) {
  const appId = getApplicationId(application);
  if (String(application?.code || '') === SYSTEM_APPLICATION_CODE) {
    return {
      hasRows: false,
      source: 'system',
      businessApis: null, // null = 全部
      platformApis: null,
      outboundWebhooks: null,
      legacyExempt: [],
    };
  }
  let rows = [];
  try {
    rows = appId ? await loadExistingPermissionRows(appId) : [];
  } catch (error) {
    // 新表尚未迁移 / 模型不可用：由调用方回退旧字段
    logger.warn('读取应用权限表失败，回退旧字段', { applicationId: appId, error: error.message });
    rows = [];
  }
  if (!appId || !rows.length) {
    return { hasRows: false, source: 'legacy', businessApis: [], platformApis: [], outboundWebhooks: [], legacyExempt: [] };
  }
  const items = normalizeExistingItems(rows);
  return {
    hasRows: true,
    source: 'application_permissions',
    businessApis: codesByType(items, SCOPE_TYPE.BUSINESS_API).sort(),
    platformApis: codesByType(items, SCOPE_TYPE.PLATFORM_API).sort(),
    outboundWebhooks: codesByType(items, SCOPE_TYPE.OUTBOUND_WEBHOOK).sort(),
    legacyExempt: items.filter((item) => item.legacyExempt),
  };
}

async function listApplicationPermissionCodes(applicationId, scopeType) {
  const type = normalizeScopeType(scopeType);
  let rows = [];
  try {
    rows = await loadExistingPermissionRows(applicationId);
  } catch (error) {
    logger.warn('读取应用权限失败', { applicationId, error: error.message });
    return [];
  }
  return codesByType(normalizeExistingItems(rows), type).sort();
}

async function getApplicationBusinessApiCodes(applicationOrId) {
  const appId = typeof applicationOrId === 'string' ? applicationOrId : getApplicationId(applicationOrId);
  if (!appId) return [];
  return listApplicationPermissionCodes(appId, SCOPE_TYPE.BUSINESS_API);
}

/**
 * 运行时判定：应用是否被显式授予某业务 API（EADAF 恒 true）。
 * 仅供过渡期兼容：没有任何 application_permissions 行时返回 false，由调用方决定是否回退旧表。
 */
async function hasBusinessApiPermission(applicationOrId, apiCode) {
  const code = String(apiCode || '').trim();
  if (!code) return false;
  if (typeof applicationOrId === 'object' && String(applicationOrId?.code || '') === SYSTEM_APPLICATION_CODE) {
    return true;
  }
  const codes = await getApplicationBusinessApiCodes(applicationOrId);
  return codes.includes(code);
}

/**
 * 列表角标用纯函数：按应用统计已保存的 BUSINESS_API 权限数量。
 * - 传入的应用即使没有权限行也初始化为 0，便于区分「0 条」与「未统计」；
 * - 只统计传入应用、只统计 BUSINESS_API，其他范围与未知应用忽略。
 * @param {string[]} applicationIds
 * @param {Array<{application_id?:string, applicationId?:string, scope_type?:string, scopeType?:string}>} permissionRows
 * @returns {Map<string, number>}
 */
function buildBusinessApiPermissionCounts(applicationIds = [], permissionRows = []) {
  const counts = new Map();
  for (const rawId of applicationIds || []) {
    const id = String(rawId || '').trim();
    if (id) counts.set(id, 0);
  }
  for (const row of permissionRows || []) {
    const id = String(row?.applicationId ?? row?.application_id ?? '').trim();
    if (!counts.has(id)) continue;
    const scopeType = String(row?.scopeType ?? row?.scope_type ?? '').trim().toUpperCase();
    if (scopeType !== SCOPE_TYPE.BUSINESS_API) continue;
    counts.set(id, counts.get(id) + 1);
  }
  return counts;
}

/**
 * 批量统计应用已保存的业务数据 API 权限数量（应用列表「应用权限」按钮角标用）。
 * 查询失败时返回 null，由调用方省略字段而不影响列表加载。
 * @param {string[]} applicationIds
 * @returns {Promise<Map<string, number>|null>}
 */
async function countBusinessApiPermissionsByApplication(applicationIds = []) {
  const ids = [...new Set((applicationIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return new Map();
  try {
    const Model = getApplicationPermissionModel();
    const rows = await Model.findAll({
      attributes: ['application_id', 'scope_type'],
      where: {
        application_id: { [Op.in]: ids },
        scope_type: SCOPE_TYPE.BUSINESS_API,
      },
      raw: true,
    });
    return buildBusinessApiPermissionCounts(ids, rows);
  } catch (error) {
    logger.warn('统计应用业务 API 权限数量失败，应用列表不展示角标', { error: error.message });
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 保存（事务）                                                        */
/* ------------------------------------------------------------------ */

/**
 * 同步旧字段（兼容一个版本）：
 * - builtin_api_scope.permissionCodes ← PLATFORM_API codes；
 * - outbound_webhook_scope.webhookCodes ← OUTBOUND_WEBHOOK codes；domainCodes 清空（新模型只落具体 code）。
 * `api_data_scope` 不在此处改动。
 */
async function syncLegacyScopeFields(application, rows, { transaction } = {}) {
  if (!application || typeof application.update !== 'function') return;
  if (isSystemApplication(application)) return;
  const items = normalizeExistingItems(rows);
  const platformCodes = [...new Set(codesByType(items, SCOPE_TYPE.PLATFORM_API))].sort();
  const webhookCodes = [...new Set(codesByType(items, SCOPE_TYPE.OUTBOUND_WEBHOOK))].sort();
  await application.update({
    builtin_api_scope: { permissionCodes: platformCodes },
    outbound_webhook_scope: { domainCodes: [], webhookCodes },
  }, { transaction });
}

/**
 * 事务保存权限计划（只增删差异行，保留未变行及其 legacy_exempt 标记），并同步旧字段。
 * @returns {Promise<{rows:Array, items:Array}>}
 */
async function saveApplicationPermissionPlan({ application, plan, operatorId = null, transaction } = {}) {
  if (!plan || plan.canApply === false) {
    throw httpError((plan?.errors?.[0]?.message) || '权限变更校验未通过', 400);
  }
  const Model = getApplicationPermissionModel();
  const applicationId = getApplicationId(application);
  if (!applicationId) throw httpError('缺少应用 ID', 400);

  try {
    if (plan.removed?.length) {
      await Model.destroy({
        where: {
          application_id: applicationId,
          [Op.or]: plan.removed.map((item) => ({
            scope_type: item.scopeType,
            scope_code: item.scopeCode,
          })),
        },
        transaction,
      });
    }
    if (plan.added?.length) {
      const rows = plan.added.map((item) => ({
        application_id: applicationId,
        scope_type: item.scopeType,
        scope_code: item.scopeCode,
        legacy_exempt: false,
        created_by: operatorId || null,
      }));
      await Model.bulkCreate(rows, { transaction });
    }
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') {
      throw httpError('应用权限已被并发修改，请刷新后重试', 409);
    }
    throw error;
  }

  const rows = await loadExistingPermissionRows(applicationId, { transaction });
  await syncLegacyScopeFields(application, rows, { transaction });
  return { rows, items: normalizeExistingItems(rows) };
}

/* ------------------------------------------------------------------ */
/* 操作者 / 管理范围                                                   */
/* ------------------------------------------------------------------ */

function isRootUser(operator) {
  return Boolean(operator?.isRoot);
}

/**
 * 从 Koa ctx 解析操作者：开发者密钥 / 直绑 SUPER_ADMIN 均视为 R0。
 * 应用令牌、集成密钥没有用户身份 → isRoot=false。
 */
async function resolveOperatorFromCtx(ctx) {
  const user = ctx.state?.user || null;
  const userId = user?.user_id || user?.id || null;
  const developerBypass = Boolean(ctx.state?.developerSecret || ctx.state?.isDeveloperSecret || user?.is_developer_secret);
  let superAdmin = developerBypass;
  if (!superAdmin && userId) {
    try {
      const { isSuperAdminUser } = require('./applicationOrgAccessService');
      superAdmin = await isSuperAdminUser(userId);
    } catch (error) {
      logger.warn('判定超级管理员失败', { userId, error: error.message });
      superAdmin = false;
    }
  }
  return {
    userId: userId ? String(userId) : null,
    username: user?.username || user?.name || null,
    isDeveloperSecret: developerBypass,
    isSuperAdmin: superAdmin,
    isRoot: superAdmin,
  };
}

async function operatorHasCapability(operator, code, context = {}) {
  if (isRootUser(operator)) return true;
  if (!operator?.userId) return false;
  const service = getUserPermissionService();
  if (!service?.hasCapability) return false;
  try {
    return Boolean(await service.hasCapability(operator.userId, code, context));
  } catch (error) {
    logger.warn('检查管理台能力失败', { code, userId: operator.userId, error: error.message });
    return false;
  }
}

function emptyScope() {
  return { unrestricted: true, appIds: null, appPermissionCeiling: null, orgIds: null };
}

/** 规范化 UserPermissionService.getManagementScope 的返回；识别不到返回 null */
function normalizeManagementScope(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // UserPermissionService 未持有能力时返回 granted:false（各范围字段为空数组）
  if (raw.granted === false) return null;
  if (raw.unrestricted === true) return emptyScope();
  return {
    unrestricted: false,
    granted: true,
    appIds: Array.isArray(raw.appIds) ? raw.appIds.map(String) : null,
    appPermissionCeiling: raw.appPermissionCeiling === undefined ? null : raw.appPermissionCeiling,
    orgIds: Array.isArray(raw.orgIds) ? raw.orgIds.map(String) : null,
    permissionCategories: Array.isArray(raw.permissionCategories) ? raw.permissionCategories : null,
    scopes: Array.isArray(raw.scopes) ? raw.scopes : null,
  };
}

/** 读取操作者对某能力的管理范围（聚合来源并集由 UserPermissionService 负责） */
async function getOperatorCapabilityScope(operator, code) {
  if (isRootUser(operator)) return emptyScope();
  if (!operator?.userId) return null;
  const service = getUserPermissionService();
  if (!service?.getManagementScope) return null;
  try {
    const raw = await service.getManagementScope(operator.userId, code);
    return normalizeManagementScope(raw);
  } catch (error) {
    logger.warn('读取管理范围失败', { code, userId: operator.userId, error: error.message });
    return null;
  }
}

function appScopeAllows(scope, applicationId) {
  if (!scope) return false;
  if (scope.unrestricted === true) return true;
  if (scope.appIds === null || scope.appIds === undefined) return true;
  if (!Array.isArray(scope.appIds)) return false;
  return scope.appIds.map(String).includes(String(applicationId));
}

/**
 * 校验操作者对某能力 + 应用的管理范围（appIds），不要求 ceiling / legacy。
 * 用于读取、基础信息、SSO、可绑定角色等「不涉及运行时权限集合」的操作。
 * @returns {Promise<{operator:object, scope:object}>}
 */
async function resolveAppCapabilityAccess(ctx, applicationId, capabilityCode, { operator = null } = {}) {
  const resolvedOperator = operator || await resolveOperatorFromCtx(ctx);
  const appId = String(applicationId || '');
  if (isRootUser(resolvedOperator)) {
    return { operator: resolvedOperator, scope: emptyScope() };
  }
  if (!resolvedOperator.userId) {
    throw httpError('应用令牌 / 匿名主体无权访问应用管理接口', 403);
  }
  const allowed = await operatorHasCapability(resolvedOperator, capabilityCode, { appId });
  if (!allowed) {
    throw httpError(`当前操作者无权执行该操作：缺少能力 ${capabilityCode}，或应用不在其管理范围内`, 403);
  }
  const scope = await getOperatorCapabilityScope(resolvedOperator, capabilityCode);
  if (!scope) {
    throw httpError(`无法确认操作者的管理范围（${capabilityCode}），已拒绝操作`, 403);
  }
  if (!appScopeAllows(scope, appId)) {
    throw httpError('当前操作者无权管理该应用（超出应用管理范围）', 403);
  }
  return { operator: resolvedOperator, scope };
}

/**
 * 解析「会改动应用运行时权限 / 凭证 / 删除 / 组织范围」的写入上下文：
 * - 主能力（capabilityCode）必须命中且应用在 appIds 内；
 * - requireUserAccess 时同时解析 user_access 能力与范围（缺失不抛错，由调用方决定 403 / 预览提示）；
 * - 返回 ceilingPolicy（main=主能力上限；userAccess=user_access 上限，仅约束 BUSINESS_API）。
 */
async function resolveApplicationWriteContext(ctx, {
  application,
  capabilityCode,
  requireUserAccess = false,
  existingItems = [],
  operator = null,
} = {}) {
  const resolvedOperator = operator || await resolveOperatorFromCtx(ctx);
  const appId = getApplicationId(application);
  const existing = normalizeExistingItems(existingItems);
  if (isRootUser(resolvedOperator)) {
    return {
      operator: resolvedOperator,
      isRoot: true,
      hasUserAccess: true,
      legacyBlocked: false,
      ceilingPolicy: null,
      mainScope: emptyScope(),
      userAccessScope: emptyScope(),
    };
  }
  const { scope: mainScope } = await resolveAppCapabilityAccess(ctx, appId, capabilityCode, { operator: resolvedOperator });

  let hasUserAccess = true;
  let userAccessScope = null;
  if (requireUserAccess) {
    hasUserAccess = await operatorHasCapability(resolvedOperator, CAPABILITY.USER_ACCESS, { appId });
    if (hasUserAccess) {
      userAccessScope = await getOperatorCapabilityScope(resolvedOperator, CAPABILITY.USER_ACCESS);
      if (userAccessScope && !appScopeAllows(userAccessScope, appId)) hasUserAccess = false;
    }
  }

  return {
    operator: resolvedOperator,
    isRoot: false,
    hasUserAccess,
    legacyBlocked: existing.some((item) => item.legacyExempt),
    ceilingPolicy: {
      main: normalizeCeiling(mainScope.appPermissionCeiling),
      userAccess: hasUserAccess && userAccessScope
        ? normalizeCeiling(userAccessScope.appPermissionCeiling)
        : null,
    },
    mainScope,
    userAccessScope,
  };
}

/** 应用含 legacy_exempt 且操作者非 R0 → 403（R0 可保留 / 移除） */
function assertLegacyExemptAllowed(access) {
  if (access?.isRoot) return;
  if (access?.legacyBlocked) {
    throw httpError('应用含历史豁免（legacy_exempt）权限，清理前仅超级管理员可管理其权限与凭证', 403);
  }
}

/** 当前运行时权限（及 targetItems）必须落在 ceiling 内，否则 403 */
function assertCeilingAllowed(access, { existingItems = [], targetItems = [] } = {}) {
  if (access?.isRoot) return;
  const policy = access?.ceilingPolicy;
  if (!policy) return;
  const result = evaluateCeilingPolicy(policy, { existingItems, targetItems });
  if (result.ok) return;
  const current = result.violations.filter((v) => v.source === 'current');
  const target = result.violations.filter((v) => v.source === 'target');
  const describe = (list) => list.slice(0, 5).map((v) => `${v.scopeType}:${v.scopeCode}`).join('、');
  if (current.length) {
    throw httpError(`应用当前运行时权限超出操作者应用权限上限（appPermissionCeiling）：${describe(current)}${current.length > 5 ? ' 等' : ''}`, 403);
  }
  throw httpError(`目标权限超出操作者应用权限上限（appPermissionCeiling）：${describe(target)}${target.length > 5 ? ' 等' : ''}`, 403);
}

/**
 * 写入型应用操作（凭证 / 删除 / 组织范围）的统一校验：
 * 主能力 + appIds +（可选 user_access）+ legacy_exempt 仅 R0 +（可选）ceiling 覆盖当前/目标运行时权限。
 * @returns {Promise<object>} resolveApplicationWriteContext 的结果
 */
async function assertCanManageApplication(ctx, {
  application,
  capabilityCode,
  existingItems = [],
  targetItems = [],
  requireUserAccess = false,
  requireCeiling = true,
  operator = null,
} = {}) {
  const access = await resolveApplicationWriteContext(ctx, {
    application,
    capabilityCode,
    requireUserAccess,
    existingItems,
    operator,
  });
  if (access.isRoot) return access;
  assertLegacyExemptAllowed(access);
  if (requireUserAccess && !access.hasUserAccess) {
    throw httpError('该操作会改变应用用户访问，需要能力：console:application:user_access', 403);
  }
  if (requireCeiling) assertCeilingAllowed(access, { existingItems, targetItems });
  return access;
}

/** 系统内置应用 EADAF：非 R0 不可写入；权限 / 组织范围等由调用方单独处理 */
function assertSystemApplicationMutable(application, operator) {
  if (isSystemApplication(application) && !isRootUser(operator)) {
    throw httpError('系统内置应用仅超级管理员可管理', 403);
  }
}

/** 新建应用：带有 appIds 限制的 create 授权不能创建新应用（新建应用默认纳入其管理范围） */
async function assertCanCreateApplication(ctx) {
  const operator = await resolveOperatorFromCtx(ctx);
  if (isRootUser(operator)) return { operator, scope: emptyScope() };
  if (!operator.userId) throw httpError('应用令牌 / 匿名主体无权创建应用', 403);
  // 端点能力已由 requireConsoleCapability('console:application:create') 校验，这里只校验应用范围：
  // 范围限定为选定应用的管理员不能创建新应用（新建应用默认纳入其管理范围）。
  const scope = await getOperatorCapabilityScope(operator, CAPABILITY.CREATE);
  if (!scope) {
    throw httpError('无法确认操作者的应用创建管理范围，已拒绝操作', 403);
  }
  if (scope.unrestricted !== true && Array.isArray(scope.appIds)) {
    throw httpError('当前操作者的应用管理范围限定为选定应用，不能创建新应用', 403);
  }
  return { operator, scope };
}

/**
 * 应用可绑定角色（application_roles）校验：
 * - 任何操作者都不能把 SUPER_ADMIN（根角色）绑定到应用；
 * - 非超管只能绑定「有效权限不超过自己当前有效权限」的角色（操作者上限外角色拒绝）。
 */
async function assertApplicationRolesBindable(operator, roles = []) {
  const list = Array.isArray(roles) ? roles : [];
  const normalized = list.map((role) => (typeof role?.toJSON === 'function' ? role.toJSON() : (role || {})));
  for (const role of normalized) {
    if (String(role.code || '') === 'SUPER_ADMIN') {
      throw httpError('应用可绑定角色不能包含 SUPER_ADMIN（根角色）', 400);
    }
  }
  if (isRootUser(operator)) return;
  const service = getUserPermissionService();
  if (!service?.getEffectiveCodesForUser || !service?.getEffectiveForRole) {
    logger.warn('缺少角色权限上限查询能力，仅执行 SUPER_ADMIN 校验');
    return;
  }
  const operatorCodes = await service.getEffectiveCodesForUser(operator.userId);
  for (const role of normalized) {
    if (!role.role_id) continue;
    let effective;
    try {
      effective = await service.getEffectiveForRole(role.role_id);
    } catch {
      throw httpError(`无法校验角色「${role.role_name || role.role_id}」的权限上限，已拒绝绑定`, 403);
    }
    const rawItems = effective?.items || (Array.isArray(effective) ? effective : []);
    const roleCodes = rawItems
      .map((item) => (typeof item === 'string' ? item : (item.scopeCode || item.code)))
      .filter(Boolean);
    const overLimit = roleCodes.filter((code) => !operatorCodes.has(code));
    if (overLimit.length) {
      throw httpError(
        `角色「${role.role_name || role.role_id}」权限超出操作者上限（${overLimit.slice(0, 3).join('、')}${overLimit.length > 3 ? ' 等' : ''}），不能绑定到应用`,
        403,
      );
    }
  }
}

module.exports = {
  SYSTEM_APPLICATION_CODE,
  SCOPE_TYPE,
  SCOPE_TYPES,
  RUNTIME_SCOPE_TYPES,
  CAPABILITY,
  GRANTABLE_BUSINESS_STATUSES,
  httpError,
  scopeKey,
  isSystemApplication,
  getApplicationId,
  normalizeScopeType,
  normalizeScopeCode,
  normalizeScopeItem,
  dedupeScopeItems,
  normalizeExistingItems,
  normalizeBoolean,
  sortScopeItems,
  codesByType,
  isWildcardScopeCode,
  parsePermissionPayload,
  parseImportMode,
  extractImportFile,
  computeApplicationCreateCapabilities,
  computeApplicationUpdateCapabilities,
  normalizeCeiling,
  ceilingPolicyOf,
  isScopeAllowedByCeilingPolicy,
  evaluateCeilingPolicy,
  resolveScopeCatalogMeta,
  classifyTargetItem,
  computeBusinessApiChanges,
  buildUserAccessImpact,
  buildApplicationPermissionPlan,
  loadPermissionCatalog,
  loadExistingPermissionRows,
  loadAppBoundOrgScopeCodes,
  buildApplicationPermissionSummary,
  resolveApplicationPermissionSets,
  listApplicationPermissionCodes,
  getApplicationBusinessApiCodes,
  hasBusinessApiPermission,
  buildBusinessApiPermissionCounts,
  countBusinessApiPermissionsByApplication,
  syncLegacyScopeFields,
  saveApplicationPermissionPlan,
  resolveOperatorFromCtx,
  operatorHasCapability,
  normalizeManagementScope,
  getOperatorCapabilityScope,
  appScopeAllows,
  resolveAppCapabilityAccess,
  resolveApplicationWriteContext,
  assertLegacyExemptAllowed,
  assertCeilingAllowed,
  assertCanManageApplication,
  assertSystemApplicationMutable,
  assertCanCreateApplication,
  assertApplicationRolesBindable,
  isRootUser,
};
