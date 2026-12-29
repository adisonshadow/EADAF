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

/** 目录分页默认页大小与上限（GET /user-permissions/catalog） */
const CATALOG_DEFAULT_PAGE_SIZE = 20;
const CATALOG_MAX_PAGE_SIZE = 200;

/**
 * 归一化目录过滤条件：去空白，空串视为未传。
 * search 统一转小写做大小写不敏感子串匹配。
 */
function normalizeCatalogFilters({ domain = null, search = null, scopeCode = null } = {}) {
  const toText = (value) => (value === undefined || value === null ? '' : String(value).trim());
  const searchText = toText(search).toLowerCase();
  return {
    domain: toText(domain) || null,
    search: searchText || null,
    scopeCode: toText(scopeCode) || null,
  };
}

/** 任一字段（名称/编码/描述/域）包含搜索词即命中；searchLower 为空表示不过滤 */
function matchesCatalogSearch(fields, searchLower) {
  if (!searchLower) return true;
  for (const field of fields) {
    if (String(field === undefined || field === null ? '' : field).toLowerCase().includes(searchLower)) {
      return true;
    }
  }
  return false;
}

/** 业务 API 域名：行上的 scope_code，缺省回退 business_api */
function businessApiDomain(row) {
  return (row && row.scope_code) || 'business_api';
}

/** 域名第一段；无冒号时整段作为前缀 */
function businessApiDomainPrefix(domain) {
  const text = String(domain === undefined || domain === null ? '' : domain);
  const idx = text.indexOf(':');
  return idx === -1 ? text : text.slice(0, idx);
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
 * @param {string} [input.domain] 仅 BUSINESS_API：精确匹配业务 API 的 domain（scope_code || 'business_api'）
 * @param {string} [input.search] 全部类型：名称/编码/描述/域 大小写不敏感子串
 * @param {string} [input.scopeCode] 全部类型：精确匹配 scopeCode
 * @returns {Array} ScopeCatalogItem[]
 */
function buildCatalogItems({
  permissionRows = [],
  businessApiRows = [],
  dependencyRows = null,
  grants = [],
  types = null,
  domain = null,
  search = null,
  scopeCode = null,
} = {}) {
  const typeFilter = normalizeScopeTypes(types);
  const filters = normalizeCatalogFilters({ domain, search, scopeCode });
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
      // 过滤放在构造 item 之前：不匹配的行不产生目录对象与依赖/摘要计算
      if (filters.scopeCode && String(code) !== filters.scopeCode) continue;
      if (!matchesCatalogSearch(
        [row.description || code, code, row.description, String(code).split(':')[0] || scopeType.toLowerCase()],
        filters.search,
      )) continue;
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
      if (filters.scopeCode && meta.scopeCode !== filters.scopeCode) continue;
      if (!matchesCatalogSearch(
        [meta.name, meta.label, meta.scopeCode, meta.description, meta.domain],
        filters.search,
      )) continue;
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
      const domainText = businessApiDomain(row);
      // domain 仅约束 BUSINESS_API；search/scopeCode 对三类数据统一生效
      if (filters.domain && domainText !== filters.domain) continue;
      if (filters.scopeCode && String(code) !== filters.scopeCode) continue;
      if (!matchesCatalogSearch(
        [row.name || code, code, row.description, domainText],
        filters.search,
      )) continue;
      const key = scopeKey('BUSINESS_API', code);
      const scopeGrants = grantsByKey.get(key) || [];
      const status = row.status === 'disabled' ? 'DISABLED' : 'ACTIVE';
      items.push({
        scopeType: 'BUSINESS_API',
        scopeCode: code,
        name: row.name || code,
        label: row.name || code,
        description: row.description || '',
        domain: domainText,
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

function normalizeCatalogPositiveInt(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const int = Math.floor(parsed);
  return int >= 1 ? int : fallback;
}

/**
 * 目录分页（纯函数）：page 从 1 开始，非法值回退 1；pageSize 默认 20、上限 200。
 * 越界页返回空 items，但 total 仍为过滤后的完整数量。
 */
function paginateCatalogItems(items, { page, pageSize } = {}) {
  const list = Array.isArray(items) ? items : [];
  const safePage = normalizeCatalogPositiveInt(page, 1);
  const requestedPageSize = normalizeCatalogPositiveInt(pageSize, CATALOG_DEFAULT_PAGE_SIZE);
  const safePageSize = Math.min(requestedPageSize, CATALOG_MAX_PAGE_SIZE);
  const start = (safePage - 1) * safePageSize;
  return {
    items: list.slice(start, start + safePageSize),
    total: list.length,
    page: safePage,
    pageSize: safePageSize,
  };
}

/**
 * 业务 API 分组汇总（纯函数，不解析 grant 主体名称）。
 *
 * - domain = row.scope_code || 'business_api'；prefix = domain 第一个冒号前的部分（无冒号则为整个 domain）；
 * - grantedApiCount：该域下“至少存在一条 BUSINESS_API grant”的 API 数（任何来源类型都算）；
 * - grantedDomainCount：grantedApiCount > 0 的域数；
 * - groups 按 prefix、domains 按 domain 做 localeCompare 排序。
 *
 * @param {{ businessApiRows?: Array, grants?: Array }} [input]
 * @returns {{ groups: Array, totalApis: number, totalDomains: number }}
 */
function summarizeBusinessApiGroups({ businessApiRows = [], grants = [] } = {}) {
  // 只有 BUSINESS_API 类型的 grant 才算“已开通”；其他类型即便 code 相同也不计入
  const grantedBusinessApiCodes = new Set();
  for (const grant of grants || []) {
    if (!grant) continue;
    const scopeType = String(grant.scopeType || grant.scope_type || '').toUpperCase();
    if (scopeType !== 'BUSINESS_API') continue;
    const scopeCode = grant.scopeCode !== undefined ? grant.scopeCode : grant.scope_code;
    if (scopeCode === undefined || scopeCode === null || scopeCode === '') continue;
    grantedBusinessApiCodes.add(String(scopeCode));
  }

  const domainsByPrefix = new Map();
  let totalApis = 0;
  let totalDomains = 0;
  for (const row of businessApiRows || []) {
    if (!row) continue;
    const domain = businessApiDomain(row);
    const prefix = businessApiDomainPrefix(domain);
    let domains = domainsByPrefix.get(prefix);
    if (!domains) {
      domains = new Map();
      domainsByPrefix.set(prefix, domains);
    }
    let summary = domains.get(domain);
    if (!summary) {
      summary = { domain, apiCount: 0, grantedApiCount: 0 };
      domains.set(domain, summary);
      totalDomains += 1;
    }
    summary.apiCount += 1;
    totalApis += 1;
    if (grantedBusinessApiCodes.has(String(row.code))) summary.grantedApiCount += 1;
  }

  const groups = [...domainsByPrefix.entries()].map(([prefix, domainMap]) => {
    const domains = [...domainMap.values()].sort((a, b) => a.domain.localeCompare(b.domain));
    let apiCount = 0;
    let grantedApiCount = 0;
    let grantedDomainCount = 0;
    for (const entry of domains) {
      apiCount += entry.apiCount;
      grantedApiCount += entry.grantedApiCount;
      if (entry.grantedApiCount > 0) grantedDomainCount += 1;
    }
    return {
      prefix,
      apiCount,
      domainCount: domains.length,
      grantedApiCount,
      grantedDomainCount,
      domains,
    };
  });
  groups.sort((a, b) => a.prefix.localeCompare(b.prefix));

  return { groups, totalApis, totalDomains };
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
  CATALOG_DEFAULT_PAGE_SIZE,
  CATALOG_MAX_PAGE_SIZE,
  listPlatformApiScopes,
  getPlatformApiScopeMeta,
  getScopeMeta,
  summarizeGrants,
  normalizeGrantEntry,
  buildCatalogItems,
  paginateCatalogItems,
  summarizeBusinessApiGroups,
  buildScopeIndex,
  dependencyKey,
};
