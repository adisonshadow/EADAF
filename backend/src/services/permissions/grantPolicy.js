'use strict';

/**
 * 授权规则纯函数（v3）：来源校验、管理范围规范化/比较、授权上限、目标保护、管理范围子集判定。
 * 不访问数据库，便于单测；DB 读取与事务编排在 `userPermissionService`。
 *
 * 管理范围 `management_scope` 约定（契约 §1 / 设计 5.1）：
 *   {
 *     appIds?: string[],
 *     appPermissionCeiling?: Array<{ scopeType, scopeCode }>,
 *     orgIds?: string[],
 *     permissionCategories?: string[]
 *   }
 * - 缺键 = 该维度未设置（全部）；空数组 = 显式空范围（无）；
 * - 空对象 `{}` / null 规范化为 null（= 全部）；
 * - 仅管理台能力（adminCapability）允许携带 management_scope。
 */

const { isAdminCapability, scopeKey } = require('./scopeCatalog');
const { expandDependencyClosure } = require('./dependencies');

const SUBJECT_TYPES = ['all_users', 'role', 'user', 'department', 'duty', 'app_bound_org'];
const DUTIES = ['system_admin', 'security_admin', 'auditor'];
const CEILING_SCOPE_TYPES = ['MENU', 'BUTTON', 'PLATFORM_API', 'BUSINESS_API', 'OUTBOUND_WEBHOOK'];
const MANAGEMENT_SCOPE_FIELDS = ['appIds', 'appPermissionCeiling', 'orgIds', 'permissionCategories'];
const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';

function httpError(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, expose: true, ...extra });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeStringArray(input, fieldName) {
  if (input === null || input === undefined) return undefined;
  if (!Array.isArray(input)) {
    throw httpError(400, `managementScope.${fieldName} 必须为字符串数组`);
  }
  const list = input
    .filter((value) => value !== null && value !== undefined)
    .map((value) => String(value).trim())
    .filter(Boolean);
  return [...new Set(list)].sort();
}

function canonicalCeilingItem(item) {
  if (typeof item === 'string') {
    const raw = item.trim();
    if (!raw) throw httpError(400, 'managementScope.appPermissionCeiling 含空值');
    const idx = raw.indexOf(':');
    if (idx > 0) {
      const prefix = raw.slice(0, idx).toUpperCase();
      if (CEILING_SCOPE_TYPES.includes(prefix)) {
        return { scopeType: prefix, scopeCode: raw.slice(idx + 1) };
      }
    }
    // 无类型前缀按业务 API code 处理
    return { scopeType: 'BUSINESS_API', scopeCode: raw };
  }
  if (!isPlainObject(item)) {
    throw httpError(400, 'managementScope.appPermissionCeiling 项必须为 {scopeType, scopeCode}');
  }
  const scopeType = String(item.scopeType || item.scope_type || '').trim().toUpperCase();
  const scopeCode = String(item.scopeCode || item.scope_code || '').trim();
  if (!CEILING_SCOPE_TYPES.includes(scopeType) || !scopeCode) {
    throw httpError(400, 'managementScope.appPermissionCeiling 项缺少合法的 scopeType / scopeCode');
  }
  return { scopeType, scopeCode };
}

function normalizeCeiling(input) {
  if (input === null || input === undefined) return undefined;
  if (!Array.isArray(input)) {
    throw httpError(400, 'managementScope.appPermissionCeiling 必须为数组');
  }
  const map = new Map();
  for (const item of input) {
    const normalized = canonicalCeilingItem(item);
    map.set(scopeKey(normalized.scopeType, normalized.scopeCode), normalized);
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
}

/**
 * 规范化 management_scope；非法抛 400。null / undefined / {} → null（全部）。
 */
function normalizeManagementScope(input) {
  if (input === null || input === undefined) return null;
  if (!isPlainObject(input)) {
    throw httpError(400, 'managementScope 必须为对象');
  }
  for (const key of Object.keys(input)) {
    if (!MANAGEMENT_SCOPE_FIELDS.includes(key)) {
      throw httpError(400, `managementScope 含不支持的字段：${key}`);
    }
  }
  const out = {};
  if (input.appIds !== undefined && input.appIds !== null) {
    out.appIds = normalizeStringArray(input.appIds, 'appIds');
  }
  if (input.appPermissionCeiling !== undefined && input.appPermissionCeiling !== null) {
    out.appPermissionCeiling = normalizeCeiling(input.appPermissionCeiling);
  }
  if (input.orgIds !== undefined && input.orgIds !== null) {
    out.orgIds = normalizeStringArray(input.orgIds, 'orgIds');
  }
  if (input.permissionCategories !== undefined && input.permissionCategories !== null) {
    out.permissionCategories = normalizeStringArray(input.permissionCategories, 'permissionCategories');
  }
  return Object.keys(out).length ? out : null;
}

/** 规范化后的 management_scope 相等性 key（用于去重/精确删除） */
function managementScopeKey(input) {
  const normalized = normalizeManagementScope(input);
  return normalized ? JSON.stringify(normalized) : '';
}

function managementScopeEquals(a, b) {
  return managementScopeKey(a) === managementScopeKey(b);
}

function isOrgWithinAllowed(orgId, allowedOrgIds, orgAncestors) {
  if (allowedOrgIds === null || allowedOrgIds === undefined) return true;
  if (!orgId) return false;
  const allowed = allowedOrgIds instanceof Set
    ? allowedOrgIds
    : new Set((allowedOrgIds || []).map(String));
  const id = String(orgId);
  if (allowed.has(id)) return true;
  let ancestors = [];
  if (orgAncestors instanceof Map) ancestors = orgAncestors.get(id) || [];
  else if (isPlainObject(orgAncestors)) ancestors = orgAncestors[id] || [];
  return (ancestors || []).some((ancestor) => allowed.has(String(ancestor)));
}

/**
 * 主体是否落在操作者的组织管理范围内（orgIds 未设置 = 全部）。
 * 角色 / 职责 / all_users / app_bound_org 是全局对象：一旦操作者组织范围受限，一律拒绝（fail closed）。
 */
function isSubjectWithinOrgScope({
  subjectType,
  subjectId,
  userDepartmentId,
  orgIds,
  orgAncestors,
}) {
  if (orgIds === null || orgIds === undefined) return true;
  if (subjectType === 'department') return isOrgWithinAllowed(subjectId, orgIds, orgAncestors);
  if (subjectType === 'user') return isOrgWithinAllowed(userDepartmentId, orgIds, orgAncestors);
  return false;
}

/** 权限类别/业务域是否落在操作者 permissionCategories 内（未设置/空 = 全部） */
function isCategoryAllowed({ scopeType, scopeCode, domain, categories }) {
  if (categories === null || categories === undefined) return true;
  const set = new Set((categories || []).map((value) => String(value).toLowerCase()));
  if (set.has(String(scopeType || '').toLowerCase())) return true;
  if (domain && set.has(String(domain).toLowerCase())) return true;
  const prefix = String(scopeCode || '').split(':')[0];
  if (prefix && set.has(prefix.toLowerCase())) return true;
  return false;
}

/**
 * newScope 是否落在 parentScope 内（parent 未设置 = 全部；child 未设置而 parent 受限 = false）。
 * @param {object|null|undefined} childInput
 * @param {object|null|undefined} parentInput
 * @param {{ orgAncestors?: Map|object }} [options]
 */
function isManagementScopeSubset(childInput, parentInput, { orgAncestors } = {}) {
  const parent = normalizeManagementScope(parentInput);
  if (parent === null) return true;
  const child = normalizeManagementScope(childInput);
  if (child === null) return false;

  // appIds
  if (parent.appIds !== undefined) {
    if (child.appIds === undefined) return false;
    const parentSet = new Set(parent.appIds);
    if (!child.appIds.every((id) => parentSet.has(id))) return false;
  }
  // appPermissionCeiling
  if (parent.appPermissionCeiling !== undefined) {
    if (child.appPermissionCeiling === undefined) return false;
    const parentSet = new Set(parent.appPermissionCeiling.map((item) => scopeKey(item.scopeType, item.scopeCode)));
    if (!child.appPermissionCeiling.every((item) => parentSet.has(scopeKey(item.scopeType, item.scopeCode)))) {
      return false;
    }
  }
  // orgIds（子树：child 的每个组织必须位于 parent 允许的组织子树内）
  if (parent.orgIds !== undefined) {
    if (child.orgIds === undefined) return false;
    if (!child.orgIds.every((orgId) => isOrgWithinAllowed(orgId, parent.orgIds, orgAncestors))) return false;
  }
  // permissionCategories
  if (parent.permissionCategories !== undefined) {
    if (child.permissionCategories === undefined) return false;
    const parentSet = new Set(parent.permissionCategories.map((value) => value.toLowerCase()));
    if (!child.permissionCategories.every((value) => parentSet.has(value.toLowerCase()))) return false;
  }
  return true;
}

/**
 * 聚合多个命中来源的 management_scope（并集语义）：
 * - 任一来源没有任何管理范围（null/undefined）= 该能力未受限 → unrestricted=true，各字段 null；
 * - 否则逐字段：任一来源未设置该字段 → 该字段 null（全部）；否则取并集；
 * - 没有任何来源时 granted=false、各字段为空数组（fail closed）。
 */
function aggregateManagementScopes(scopesInput) {
  const list = Array.isArray(scopesInput) ? scopesInput : [];
  if (!list.length) {
    return {
      granted: false,
      unrestricted: false,
      appIds: [],
      appPermissionCeiling: [],
      orgIds: [],
      permissionCategories: [],
      scopes: [],
    };
  }
  const normalizedList = list.map((scope) => normalizeManagementScope(scope));
  if (normalizedList.some((scope) => scope === null)) {
    return {
      granted: true,
      unrestricted: true,
      appIds: null,
      appPermissionCeiling: null,
      orgIds: null,
      permissionCategories: null,
      scopes: list,
    };
  }
  const out = {
    granted: true,
    unrestricted: false,
    scopes: list,
  };
  for (const field of MANAGEMENT_SCOPE_FIELDS) {
    if (normalizedList.some((scope) => scope[field] === undefined)) {
      out[field] = null;
      continue;
    }
    if (field === 'appPermissionCeiling') {
      const map = new Map();
      for (const scope of normalizedList) {
        for (const item of scope[field]) {
          map.set(scopeKey(item.scopeType, item.scopeCode), item);
        }
      }
      out[field] = [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
    } else if (field === 'permissionCategories') {
      const set = new Set();
      for (const scope of normalizedList) scope[field].forEach((value) => set.add(value));
      out[field] = [...set].sort();
    } else {
      const set = new Set();
      for (const scope of normalizedList) scope[field].forEach((value) => set.add(value));
      out[field] = [...set].sort();
    }
  }
  return out;
}

/** 把聚合结果转成 isManagementScopeSubset 可用的“父范围”对象（null 字段=该维度不限） */
function aggregateToScopeObject(aggregate) {
  if (!aggregate || aggregate.unrestricted) return null;
  const out = {};
  for (const field of MANAGEMENT_SCOPE_FIELDS) {
    if (aggregate[field] !== null && aggregate[field] !== undefined) {
      out[field] = aggregate[field];
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 校验单个来源输入（契约 SourceInput），返回规范化后的来源。
 * 抛 400 / 403（all_users 用于管理台能力）。
 */
function normalizeSourceInput(input, { scopeType, scopeCode, adminCapability } = {}) {
  if (!isPlainObject(input)) {
    throw httpError(400, '开通来源必须为对象');
  }
  const subjectType = String(input.subjectType || input.subject_type || '').trim();
  if (!SUBJECT_TYPES.includes(subjectType)) {
    throw httpError(400, `不支持的开通来源类型：${subjectType || '(空)'}`);
  }
  const rawSubjectId = input.subjectId !== undefined ? input.subjectId : input.subject_id;
  const subjectId = rawSubjectId === undefined || rawSubjectId === null ? '' : String(rawSubjectId).trim();
  const rawInclude = input.includeDescendants !== undefined
    ? input.includeDescendants
    : input.include_descendants;
  const includeDescendants = rawInclude === true || rawInclude === 'true' || rawInclude === 1;
  let managementScope;
  try {
    managementScope = normalizeManagementScope(
      input.managementScope !== undefined ? input.managementScope : input.management_scope,
    );
  } catch (error) {
    throw error;
  }

  if (subjectType === 'all_users') {
    if (adminCapability) {
      throw httpError(403, '管理台能力不能使用「全部登录用户」来源', {
        error_code: 'ALL_USERS_FORBIDDEN_FOR_ADMIN_CAPABILITY',
      });
    }
    if (subjectId) throw httpError(400, 'all_users 来源不能指定 subjectId');
    if (includeDescendants) throw httpError(400, 'all_users 来源不支持 includeDescendants');
    if (managementScope) throw httpError(400, '仅管理台能力可设置管理范围');
  } else if (subjectType === 'app_bound_org') {
    if (scopeType !== 'BUSINESS_API') {
      throw httpError(400, '「随应用组织范围」来源仅适用于业务 API');
    }
    if (subjectId) throw httpError(400, 'app_bound_org 来源不能指定 subjectId');
    if (includeDescendants) throw httpError(400, 'app_bound_org 来源不支持 includeDescendants');
    if (managementScope) throw httpError(400, '仅管理台能力可设置管理范围');
  } else if (subjectType === 'duty') {
    if (!DUTIES.includes(subjectId)) {
      throw httpError(400, `三员职责取值不合法：${subjectId || '(空)'}`);
    }
    if (includeDescendants) throw httpError(400, '职责来源不支持 includeDescendants');
    if (managementScope && !adminCapability) {
      throw httpError(400, '仅管理台能力可设置管理范围');
    }
  } else {
    // role / user / department
    if (!subjectId) throw httpError(400, `${subjectType} 来源必须指定 subjectId`);
    if (includeDescendants && subjectType !== 'department') {
      throw httpError(400, '仅组织来源支持 includeDescendants');
    }
    if (managementScope && !adminCapability) {
      throw httpError(400, '仅管理台能力可设置管理范围');
    }
  }
  return { subjectType, subjectId, includeDescendants, managementScope };
}

function normalizeGrantRow(row) {
  const raw = row && typeof row.toJSON === 'function' ? row.toJSON() : row;
  if (!raw) return null;
  return {
    id: raw.id,
    scopeType: raw.scope_type || raw.scopeType,
    scopeCode: raw.scope_code || raw.scopeCode,
    subjectType: raw.subject_type || raw.subjectType,
    subjectId: raw.subject_id !== undefined ? raw.subject_id : (raw.subjectId || ''),
    includeDescendants: Boolean(
      raw.include_descendants !== undefined ? raw.include_descendants : raw.includeDescendants,
    ),
    managementScope: raw.management_scope !== undefined ? raw.management_scope : (raw.managementScope ?? null),
    createdBy: raw.created_by || raw.createdBy || null,
    createdAt: raw.created_at || raw.createdAt || null,
    updatedAt: raw.updated_at || raw.updatedAt || null,
  };
}

/** grant 行的规范身份 key（与 SQL 表达式唯一索引语义一致） */
function canonicalGrantKey(input) {
  const scopeType = input.scopeType || input.scope_type;
  const scopeCode = input.scopeCode || input.scope_code;
  const subjectType = input.subjectType || input.subject_type;
  const subjectId = input.subjectId !== undefined ? input.subjectId : (input.subject_id || '');
  const includeDescendants = Boolean(
    input.includeDescendants !== undefined ? input.includeDescendants : input.include_descendants,
  );
  let scopeKeyText = '';
  try {
    scopeKeyText = managementScopeKey(
      input.managementScope !== undefined ? input.managementScope : input.management_scope,
    );
  } catch (error) {
    scopeKeyText = JSON.stringify(input.managementScope ?? input.management_scope ?? null);
  }
  return [
    scopeType,
    scopeCode,
    subjectType,
    subjectId || '',
    includeDescendants ? '1' : '0',
    scopeKeyText,
  ].join('|');
}

/**
 * 授予某 scope 所需的全部 code（scope 自身 + 依赖闭包）。
 * 返回 Set<`TYPE:code`>。用于“非超管只能授予自己当前持有的权限（含依赖）”。
 */
function requiredScopeCodesForGrant(scopeType, scopeCode, dependencyMap, { maxDepth = 3 } = {}) {
  const key = scopeKey(scopeType, scopeCode);
  const codes = new Set([key]);
  const deps = expandDependencyClosure([key], dependencyMap, { maxDepth });
  for (const dep of deps) codes.add(dep.key);
  return codes;
}

/** 非超管授予某 scope 时，scope + 依赖闭包是否全部在 actor 有效权限内 */
function isScopeWithinCodes({ scopeType, scopeCode, actorCodes, dependencyMap }) {
  const required = requiredScopeCodesForGrant(scopeType, scopeCode, dependencyMap);
  for (const code of required) {
    if (!actorCodes || !actorCodes.has(code)) return false;
  }
  return true;
}

/** 目标保护：目标当前有效权限必须全部落在操作者有效权限内 */
function isTargetWithinActor({ targetCodes, actorCodes }) {
  for (const code of targetCodes || []) {
    if (!actorCodes || !actorCodes.has(code)) return false;
  }
  return true;
}

function isRootRoleCode(code) {
  return String(code || '') === SUPER_ADMIN_ROLE_CODE;
}

/**
 * app_bound_org 命中判定（纯函数）：
 * 业务 API 必须同时满足：应用存在且可用（ACTIVE + api_enabled）、应用权限包含该 API、
 * 应用存在 app_bound_org 来源的 grant、用户通过应用组织范围校验。
 * 返回命中的 BUSINESS_API code 列表。
 */
function resolveAppBoundOrgHitCodes({
  grantCodes = [],
  applicationPermissionCodes = [],
  applicationUsable = true,
  orgAccessAllowed = true,
} = {}) {
  if (!applicationUsable || !orgAccessAllowed) return [];
  const allowed = new Set((applicationPermissionCodes || []).map(String));
  return [...new Set((grantCodes || []).map(String))].filter((code) => allowed.has(code));
}

module.exports = {
  SUBJECT_TYPES,
  DUTIES,
  MANAGEMENT_SCOPE_FIELDS,
  CEILING_SCOPE_TYPES,
  SUPER_ADMIN_ROLE_CODE,
  httpError,
  canonicalCeilingItem,
  normalizeCeiling,
  normalizeManagementScope,
  managementScopeKey,
  managementScopeEquals,
  isOrgWithinAllowed,
  isSubjectWithinOrgScope,
  isCategoryAllowed,
  isManagementScopeSubset,
  aggregateManagementScopes,
  aggregateToScopeObject,
  normalizeSourceInput,
  normalizeGrantRow,
  canonicalGrantKey,
  requiredScopeCodesForGrant,
  isScopeWithinCodes,
  isTargetWithinActor,
  isRootRoleCode,
  isAdminCapability,
  resolveAppBoundOrgHitCodes,
};
