'use strict';

/**
 * 统一权限目录（纯规则 + 数据组装）。
 *
 * 目录是四类权限项的**读视图**，不新建复制定义的大表：
 * - MENU / BUTTON：`eadaf.permissions`
 * - PLATFORM_API：`builtinApi/catalog.js`（既有平台接口）+ `consoleCapabilities.js`（user-only console 能力）
 * - BUSINESS_API：`bizdata.api_services`（动态资源）
 *
 * 本文件不访问数据库；数据库读取与名称解析在 `userPermissionService`。
 */

const { listBuiltinApis, getBuiltinApiByCode } = require('../builtinApi/catalog');
const {
  listConsoleCapabilities,
  getConsoleCapability,
  isConsoleCapabilityCode,
} = require('./consoleCapabilities');
const { buildDependencyMap, dependencyKey } = require('./dependencies');

const SCOPE_TYPES = ['MENU', 'BUTTON', 'PLATFORM_API', 'BUSINESS_API'];
const SCOPE_TYPE_SET = new Set(SCOPE_TYPES);

/** 既有/新增的管理台能力 UI 码（MENU / BUTTON） */
const ADMIN_CAPABILITY_CODES = new Set([
  'member_org:manage',
  'permissions:manage',
  'service_provider:manage',
  'three_member:manage',
  'system:manage',
  'application:create',
  'application:edit',
  'application:delete',
  'application:credential:manage',
  'application:sso:manage',
  'application:role_binding:manage',
  'application:permission:read',
  'application:permission:update',
  'application:permission:import',
  'application:permission:export',
  'application:organization:read',
  'application:organization:manage',
  'application:user_access:manage',
  'permission:grant',
  'system:settings:manage',
]);

const ADMIN_CAPABILITY_BUTTON_PREFIXES = ['member:', 'permission:'];

/** 既有平台接口中不可再授予应用 Token 的域/资源前缀（契约 §2） */
const APP_GRANTABLE_FALSE_PREFIXES = [
  'authorization:',
  'system:',
  'user:account:',
  'organization:department:',
];

/**
 * 是否为管理台能力（L1）：禁 all_users、受管理范围约束、应用 Token 不可调用。
 * @param {'MENU'|'BUTTON'|'PLATFORM_API'|'BUSINESS_API'|string} scopeType
 * @param {string} code
 */
function isAdminCapability(scopeType, code) {
  const type = String(scopeType || '').toUpperCase();
  const value = String(code || '');
  if (type === 'PLATFORM_API') {
    return isConsoleCapabilityCode(value);
  }
  if (type === 'MENU' || type === 'BUTTON') {
    if (ADMIN_CAPABILITY_CODES.has(value)) return true;
    return ADMIN_CAPABILITY_BUTTON_PREFIXES.some((prefix) => value.startsWith(prefix));
  }
  return false;
}

/**
 * 是否允许授予应用 Token（应用权限候选）：
 * - MENU / BUTTON 仅属于用户身份，应用不可授予；
 * - `console:*` 与既有高风险平台接口（authorization/system/user:account/organization:department）不可授予；
 * - 其余平台接口、业务 API、事件推送可授予。
 */
function isAppGrantable(scopeType, code) {
  const type = String(scopeType || '').toUpperCase();
  const value = String(code || '');
  if (type === 'MENU' || type === 'BUTTON') return false;
  if (type === 'BUSINESS_API' || type === 'OUTBOUND_WEBHOOK') return true;
  if (type === 'PLATFORM_API') {
    if (isConsoleCapabilityCode(value)) return false;
    return !APP_GRANTABLE_FALSE_PREFIXES.some((prefix) => value.startsWith(prefix));
  }
  return false;
}

function scopeKey(scopeType, scopeCode) {
  return `${scopeType}:${scopeCode}`;
}

function normalizeScopeTypes(types) {
  if (!types) return null;
  const input = Array.isArray(types) ? types : String(types).split(',');
  const list = input
    .map((item) => String(item || '').trim().toUpperCase())
    .filter((item) => SCOPE_TYPE_SET.has(item));
  return list.length ? [...new Set(list)] : null;
}

/** 平台接口目录（builtin + console），按 code 排序稳定输出 */
function listPlatformApiScopes({ includeConsole = true, appGrantableOnly = false } = {}) {
  const items = [];
  for (const api of listBuiltinApis()) {
    const meta = {
      scopeType: 'PLATFORM_API',
      scopeCode: api.code,
      code: api.code,
      name: api.label,
      label: api.label,
      description: api.description || '',
      domain: api.domain,
      status: 'ACTIVE',
      adminCapability: false,
      appGrantable: isAppGrantable('PLATFORM_API', api.code),
      source: 'builtin',
    };
    if (appGrantableOnly && !meta.appGrantable) continue;
    items.push(meta);
  }
  if (includeConsole) {
    for (const capability of listConsoleCapabilities()) {
      const meta = {
        scopeType: 'PLATFORM_API',
        scopeCode: capability.code,
        code: capability.code,
        name: capability.name,
        label: capability.name,
        description: capability.description || '',
        domain: capability.domain,
        status: 'ACTIVE',
        adminCapability: true,
        appGrantable: false,
        source: 'console',
      };
      if (appGrantableOnly && !meta.appGrantable) continue;
      items.push(meta);
    }
  }
  return items;
}

function getPlatformApiScopeMeta(code) {
  const value = String(code || '');
  const builtin = getBuiltinApiByCode(value);
  if (builtin) {
    return {
      scopeType: 'PLATFORM_API',
      scopeCode: builtin.code,
      code: builtin.code,
      name: builtin.label,
      label: builtin.label,
      description: builtin.description || '',
      domain: builtin.domain,
      status: 'ACTIVE',
      adminCapability: false,
      appGrantable: isAppGrantable('PLATFORM_API', builtin.code),
      source: 'builtin',
    };
  }
  const capability = getConsoleCapability(value);
  if (capability) {
    return {
      scopeType: 'PLATFORM_API',
      scopeCode: capability.code,
      code: capability.code,
      name: capability.name,
      label: capability.name,
      description: capability.description || '',
      domain: capability.domain,
      status: 'ACTIVE',
      adminCapability: true,
      appGrantable: false,
      source: 'console',
    };
  }
  return null;
}

/** 单 scope 元数据（当前只对 PLATFORM_API 提供内置目录查询；其余类型由 DB 目录提供） */
function getScopeMeta(scopeType, code) {
  if (String(scopeType || '').toUpperCase() !== 'PLATFORM_API') return null;
  return getPlatformApiScopeMeta(code);
}

function normalizeGrantSubjectType(entry) {
  return String(entry.subjectType || entry.subject_type || '');
}

/**
 * 已开通情况摘要（契约 ScopeCatalogItem.grantSummary）。
 */
function summarizeGrants(grants = []) {
  let allUsers = false;
  let roleCount = 0;
  let userCount = 0;
  let departmentCount = 0;
  let dutyCount = 0;
  let appBoundOrg = false;
  for (const entry of grants) {
    const subjectType = normalizeGrantSubjectType(entry);
    if (subjectType === 'all_users') allUsers = true;
    else if (subjectType === 'role') roleCount += 1;
    else if (subjectType === 'user') userCount += 1;
    else if (subjectType === 'department') departmentCount += 1;
    else if (subjectType === 'duty') dutyCount += 1;
    else if (subjectType === 'app_bound_org') appBoundOrg = true;
  }
  const parts = [];
  if (allUsers) parts.push('全部登录用户');
  if (roleCount) parts.push(`${roleCount} 个角色`);
  if (userCount) parts.push(`${userCount} 个用户`);
  if (departmentCount) parts.push(`${departmentCount} 个组织`);
  if (dutyCount) parts.push(`${dutyCount} 个职责`);
  if (appBoundOrg) parts.push('随应用组织范围');
  const total = roleCount + userCount + departmentCount + dutyCount + (allUsers ? 1 : 0) + (appBoundOrg ? 1 : 0);
  return {
    allUsers,
    roleCount,
    userCount,
    departmentCount,
    dutyCount,
    appBoundOrg,
    total,
    text: parts.length ? parts.join(' · ') : '未开通',
  };
}

function normalizeGrantEntry(entry) {
  return {
    subjectType: entry.subjectType || entry.subject_type,
    subjectId: entry.subjectId !== undefined ? entry.subjectId : (entry.subject_id || ''),
    subjectName: entry.subjectName,
    includeDescendants: Boolean(
      entry.includeDescendants !== undefined ? entry.includeDescendants : entry.include_descendants,
    ),
    managementScope: entry.managementScope !== undefined
      ? entry.managementScope
      : (entry.management_scope ?? null),
  };
}

/**
 * 组装权限目录（纯函数）。
 *
 * @param {object} input
 * @param {Array} [input.permissionRows] permissions 表 MENU/BUTTON 行
 * @param {Array} [input.businessApiRows] bizdata.api_services 行
 * @param {Array} [input.dependencyRows] user_permission_dependencies 行（缺省用代码清单）
 * @param {Array} [input.grants] user_permission_grants 行（已解析名称）
 * @param {string[]|string} [input.types] MENU,BUTTON,PLATFORM_API,BUSINESS_API
 * @returns {Array} ScopeCatalogItem[]
 */
function buildCatalogItems({
  permissionRows = [],
  businessApiRows = [],
  dependencyRows = null,
  grants = [],
  types = null,
} = {}) {
  const typeFilter = normalizeScopeTypes(types);
  const depMap = buildDependencyMap(
    dependencyRows || require('./dependencies').listDependencyRows(),
  );
  const grantsByKey = new Map();
  for (const grant of grants) {
    const key = scopeKey(grant.scopeType || grant.scope_type, grant.scopeCode || grant.scope_code);
    if (!grantsByKey.has(key)) grantsByKey.set(key, []);
    grantsByKey.get(key).push(normalizeGrantEntry(grant));
  }

  const items = [];

  if (!typeFilter || typeFilter.includes('MENU') || typeFilter.includes('BUTTON')) {
    for (const row of permissionRows) {
      const scopeType = row.resource_type || row.resourceType;
      if (scopeType !== 'MENU' && scopeType !== 'BUTTON') continue;
      if (typeFilter && !typeFilter.includes(scopeType)) continue;
      const code = row.code;
      const key = scopeKey(scopeType, code);
      const scopeGrants = grantsByKey.get(key) || [];
      items.push({
        scopeType,
        scopeCode: code,
        name: row.description || code,
        label: row.description || code,
        description: row.description || '',
        domain: String(code).split(':')[0] || scopeType.toLowerCase(),
        status: row.status || 'ACTIVE',
        permissionId: row.permission_id,
        adminCapability: isAdminCapability(scopeType, code),
        appGrantable: false,
        dependencies: (depMap.get(key) || []).map((d) => ({
          scopeType: d.scopeType,
          scopeCode: d.scopeCode,
        })),
        grants: scopeGrants,
        grantSummary: summarizeGrants(scopeGrants),
      });
    }
  }

  if (!typeFilter || typeFilter.includes('PLATFORM_API')) {
    for (const meta of listPlatformApiScopes({ includeConsole: true })) {
      const key = scopeKey('PLATFORM_API', meta.scopeCode);
      const scopeGrants = grantsByKey.get(key) || [];
      items.push({
        scopeType: 'PLATFORM_API',
        scopeCode: meta.scopeCode,
        name: meta.name,
        label: meta.label,
        description: meta.description,
        domain: meta.domain,
        status: meta.status,
        adminCapability: meta.adminCapability,
        appGrantable: meta.appGrantable,
        dependencies: (depMap.get(key) || []).map((d) => ({
          scopeType: d.scopeType,
          scopeCode: d.scopeCode,
        })),
        grants: scopeGrants,
        grantSummary: summarizeGrants(scopeGrants),
      });
    }
  }

  if (!typeFilter || typeFilter.includes('BUSINESS_API')) {
    for (const row of businessApiRows) {
      const code = row.code;
      const key = scopeKey('BUSINESS_API', code);
      const scopeGrants = grantsByKey.get(key) || [];
      const status = row.status === 'disabled' ? 'DISABLED' : 'ACTIVE';
      items.push({
        scopeType: 'BUSINESS_API',
        scopeCode: code,
        name: row.name || code,
        label: row.name || code,
        description: row.description || '',
        domain: row.scope_code || 'business_api',
        status,
        adminCapability: false,
        appGrantable: true,
        dependencies: (depMap.get(key) || []).map((d) => ({
          scopeType: d.scopeType,
          scopeCode: d.scopeCode,
        })),
        grants: scopeGrants,
        grantSummary: summarizeGrants(scopeGrants),
      });
    }
  }

  return items;
}

/**
 * 评估用索引：只包含可生效的 scope（MENU/BUTTON ACTIVE；业务 API 非 disabled）。
 * Map<`TYPE:code`, { scopeType, scopeCode, adminCapability, domain, status }>。
 */
function buildScopeIndex({ permissionRows = [], businessApiRows = [] } = {}) {
  const index = new Map();
  for (const row of permissionRows) {
    const scopeType = row.resource_type || row.resourceType;
    if (scopeType !== 'MENU' && scopeType !== 'BUTTON') continue;
    if (row.status && row.status !== 'ACTIVE') continue;
    index.set(scopeKey(scopeType, row.code), {
      scopeType,
      scopeCode: row.code,
      adminCapability: isAdminCapability(scopeType, row.code),
      domain: String(row.code).split(':')[0] || scopeType.toLowerCase(),
      status: 'ACTIVE',
    });
  }
  for (const meta of listPlatformApiScopes({ includeConsole: true })) {
    index.set(scopeKey('PLATFORM_API', meta.scopeCode), {
      scopeType: 'PLATFORM_API',
      scopeCode: meta.scopeCode,
      adminCapability: meta.adminCapability,
      domain: meta.domain,
      status: 'ACTIVE',
    });
  }
  for (const row of businessApiRows) {
    if (row.status === 'disabled') continue;
    index.set(scopeKey('BUSINESS_API', row.code), {
      scopeType: 'BUSINESS_API',
      scopeCode: row.code,
      adminCapability: false,
      domain: row.scope_code || 'business_api',
      status: 'ACTIVE',
    });
  }
  return index;
}

module.exports = {
  SCOPE_TYPES,
  ADMIN_CAPABILITY_CODES,
  isAdminCapability,
  isAppGrantable,
  scopeKey,
  normalizeScopeTypes,
  listPlatformApiScopes,
  getPlatformApiScopeMeta,
  getScopeMeta,
  summarizeGrants,
  normalizeGrantEntry,
  buildCatalogItems,
  buildScopeIndex,
  dependencyKey,
};
