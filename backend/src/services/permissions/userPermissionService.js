'use strict';

/**
 * 用户权限 v3 统一引擎（数据库编排 + 授权写入）。
 *
 * 对外接口（契约 §3 / 并行任务对接）：
 * - getEffectiveCodesForUser(userId, { appId? }) → Set<string>
 * - hasPermission(userId, scopeType, scopeCode, opts?) / hasBusinessApi(...) / hasCapability(userId, code, context?)
 * - getEffectiveForUser(userId, opts?) / getEffectiveForRole(roleId)
 * - getCatalog({ types, domain, search, scopeCode, page, pageSize }) / getBusinessApiGroups()
 *   / getMyPermissions(userId) / listGrants(filter) / getAppBoundOrgScopeCodes()
 * - getManagementScope(userId, code) / getAppPermissionCeiling(userId, capabilityCode)
 * - assertCanManageApplication(userId, applicationId, opts?)
 * - applyGrantChanges(actor, items, opts?) / syncRolePermissionsToGrants(roleId, opts?)
 *
 * 可信应用上下文：`appId` / `applicationId` 参数必须由调用方从**验签后的令牌声明**解析，
 * 不得传 `?app=` 或未验签的 ssoApplicationId（可信化由 auth/backend-integration 负责）。
 */

const { Op } = require('sequelize');
const {
  sequelize,
  User,
  Role,
  UserRole,
  Department,
  Permission,
  RolePermission,
  BizdataApiService,
  UserPermissionGrant,
  UserPermissionDependency,
  ApplicationPermission,
  Application,
} = require('../../models');
const { isDepartmentUsableForInheritance } = require('../departmentExpiry');
const { loadInheritedRolesForUser } = require('../roleBindingService');
const { evaluateUserApplicationAccess } = require('../applicationOrgAccessService');
const { isThreeMemberEnabled } = require('../system/threeMember');
const {
  buildDependencyMap,
  listDependencyRows,
} = require('./dependencies');
const {
  buildScopeIndex,
  buildCatalogItems,
  paginateCatalogItems,
  summarizeBusinessApiGroups,
  listPlatformApiScopes,
  getScopeMeta: getPlatformScopeMeta,
  isAdminCapability,
  isAppGrantable,
  scopeKey,
} = require('./scopeCatalog');
const { resolveConsoleCapabilityCodes } = require('./consoleCapabilities');
const {
  resolveUserEffective,
  resolveRoleEffective,
  resolveSubjectEffective,
} = require('./evaluator');
const {
  httpError,
  normalizeSourceInput,
  normalizeGrantRow,
  canonicalGrantKey,
  managementScopeEquals,
  aggregateManagementScopes,
  aggregateToScopeObject,
  isManagementScopeSubset,
  isCategoryAllowed,
  isSubjectWithinOrgScope,
  isOrgWithinAllowed,
  isTargetWithinActor,
  isScopeWithinCodes,
  normalizeCeiling,
  resolveAppBoundOrgHitCodes,
} = require('./grantPolicy');

const PERMISSION_TYPES = ['MENU', 'BUTTON', 'PLATFORM_API', 'BUSINESS_API'];
const CONSOLE_GRANT_READ = 'console:authorization:permission_grant:read';
const CONSOLE_GRANT_UPDATE = 'console:authorization:permission_grant:update';
const CONSOLE_APP_PERMISSION_UPDATE = 'console:application:permission:update';
const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
const DUTY_LABELS = {
  system_admin: '系统管理员',
  security_admin: '安全保密管理员',
  auditor: '审计员',
};

const REFERENCE_TTL_MS = 10 * 1000;
const DEPARTMENTS_TTL_MS = 10 * 1000;
let referenceCache = null;
let referenceCacheAt = 0;
let departmentsCache = null;
let departmentsCacheAt = 0;

function plain(row) {
  return row && typeof row.get === 'function' ? row.get({ plain: true }) : row;
}

/** 授权写入后调用；跨进程最迟由 TTL 生效（≤10s） */
function invalidatePermissionCache() {
  referenceCache = null;
  referenceCacheAt = 0;
  departmentsCache = null;
  departmentsCacheAt = 0;
}

async function loadReferenceData({ fresh = false, transaction = undefined } = {}) {
  if (!fresh && !transaction && referenceCache && Date.now() - referenceCacheAt < REFERENCE_TTL_MS) {
    return referenceCache;
  }
  const [grantRows, depRows, permRows, serviceRows] = await Promise.all([
    UserPermissionGrant.findAll({
      attributes: [
        'id', 'scope_type', 'scope_code', 'subject_type', 'subject_id',
        'include_descendants', 'management_scope', 'created_by', 'created_at', 'updated_at',
      ],
      order: [['created_at', 'ASC']],
      raw: true,
      transaction,
    }),
    UserPermissionDependency.findAll({ raw: true, transaction }),
    Permission.findAll({
      where: { resource_type: { [Op.in]: ['MENU', 'BUTTON'] } },
      attributes: ['permission_id', 'code', 'description', 'resource_type', 'status', 'access_restriction'],
      order: [['created_at', 'ASC'], ['code', 'ASC']],
      raw: true,
      transaction,
    }),
    BizdataApiService.findAll({
      attributes: ['id', 'code', 'name', 'description', 'status', 'scope_code'],
      order: [['code', 'ASC']],
      raw: true,
      transaction,
    }),
  ]);

  // 依赖以 DB 为准；若迁移尚未 seed（表为空）则回退到代码清单，避免升级中间态全部失效
  const dependencyRows = depRows.length
    ? depRows.map((row) => ({
        scopeType: row.scope_type,
        scopeCode: row.scope_code,
        requiredScopeType: row.required_scope_type,
        requiredScopeCode: row.required_scope_code,
      }))
    : listDependencyRows();
  const dependencyMap = buildDependencyMap(dependencyRows);
  const grants = grantRows.map(normalizeGrantRow);
  const permissionRows = permRows.map((row) => ({ ...row }));
  const businessApiRows = serviceRows.map((row) => ({ ...row }));
  const scopeIndex = buildScopeIndex({ permissionRows, businessApiRows });

  const displayByKey = new Map();
  for (const row of permissionRows) {
    displayByKey.set(scopeKey(row.resource_type, row.code), {
      name: row.description || row.code,
      domain: String(row.code).split(':')[0],
    });
  }
  for (const meta of listPlatformApiScopes({ includeConsole: true })) {
    displayByKey.set(scopeKey('PLATFORM_API', meta.scopeCode), {
      name: meta.name,
      domain: meta.domain,
    });
  }
  for (const row of businessApiRows) {
    displayByKey.set(scopeKey('BUSINESS_API', row.code), {
      name: row.name || row.code,
      domain: row.scope_code || 'business_api',
    });
  }

  const data = {
    grants,
    dependencyRows,
    dependencyMap,
    permissionRows,
    businessApiRows,
    scopeIndex,
    displayByKey,
  };
  if (!transaction) {
    referenceCache = data;
    referenceCacheAt = Date.now();
  }
  return data;
}

async function loadDepartments({ fresh = false, transaction = undefined } = {}) {
  if (!fresh && !transaction && departmentsCache && Date.now() - departmentsCacheAt < DEPARTMENTS_TTL_MS) {
    return departmentsCache;
  }
  const rows = await Department.findAll({
    attributes: ['department_id', 'name', 'parent_id', 'status', 'is_temporary', 'expires_at'],
    raw: true,
    transaction,
  });
  const byId = new Map();
  for (const row of rows) byId.set(String(row.department_id), row);
  const ancestors = new Map();
  for (const row of rows) {
    const id = String(row.department_id);
    const chain = [];
    const seen = new Set([id]);
    let parent = row.parent_id ? String(row.parent_id) : null;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      chain.push(parent);
      const parentRow = byId.get(parent);
      parent = parentRow?.parent_id ? String(parentRow.parent_id) : null;
    }
    ancestors.set(id, chain);
  }
  const data = { rows, byId, ancestors };
  if (!transaction) {
    departmentsCache = data;
    departmentsCacheAt = Date.now();
  }
  return data;
}

/**
 * 用户上下文：状态、直接角色、组织继承角色（有效/未过期）、组织有效链、三员职责。
 * 不信任令牌自带的 roleIds/roleCodes/departmentId（与旧内置 API 鉴权一致）。
 */
async function loadUserContext(userId, { transaction = undefined, departments = null } = {}) {
  const base = {
    userId: userId ? String(userId) : '',
    active: false,
    user: null,
    roleIds: [],
    directRoleIds: [],
    directRoleCodes: [],
    departmentId: null,
    validDepartmentChain: [],
    threeMemberRole: null,
    threeMemberEnabled: false,
    isDirectSuperAdmin: false,
  };
  if (!userId) return base;
  const userRow = await User.findByPk(userId, {
    attributes: ['user_id', 'username', 'name', 'status', 'department_id', 'three_member_role'],
    transaction,
  });
  if (!userRow) return base;
  const user = plain(userRow);
  if (user.status !== 'ACTIVE') return { ...base, user };

  const userRoleRows = await UserRole.findAll({
    where: { user_id: userId },
    attributes: ['role_id'],
    raw: true,
    transaction,
  });
  const directRoleIdList = [...new Set(userRoleRows.map((row) => String(row.role_id)).filter(Boolean))];
  let directRoles = [];
  if (directRoleIdList.length) {
    directRoles = await Role.findAll({
      where: { role_id: { [Op.in]: directRoleIdList }, status: 'ACTIVE' },
      attributes: ['role_id', 'role_name', 'code', 'status'],
      raw: true,
      transaction,
    });
  }
  let inheritedRoles = [];
  try {
    inheritedRoles = await loadInheritedRolesForUser({ department_id: user.department_id });
  } catch (error) {
    inheritedRoles = [];
  }
  const activeInherited = inheritedRoles.filter((role) => role && role.status === 'ACTIVE');

  const deptData = departments || await loadDepartments({ transaction });
  const validDepartmentChain = [];
  let cursor = user.department_id ? String(user.department_id) : null;
  const seen = new Set();
  const now = new Date();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const dept = deptData.byId.get(cursor);
    if (!dept || !isDepartmentUsableForInheritance(dept, now)) break;
    validDepartmentChain.push(cursor);
    cursor = dept.parent_id ? String(dept.parent_id) : null;
  }

  const roleIds = [
    ...new Set([
      ...directRoles.map((role) => String(role.role_id)),
      ...activeInherited.map((role) => String(role.role_id)),
    ]),
  ];
  let threeMemberEnabled = false;
  try {
    threeMemberEnabled = await isThreeMemberEnabled();
  } catch (error) {
    threeMemberEnabled = false;
  }

  return {
    userId: String(user.user_id),
    active: true,
    user,
    roleIds,
    directRoleIds: directRoles.map((role) => String(role.role_id)),
    directRoleCodes: directRoles.map((role) => role.code).filter(Boolean),
    departmentId: user.department_id ? String(user.department_id) : null,
    validDepartmentChain,
    threeMemberRole: user.three_member_role || null,
    threeMemberEnabled,
    isDirectSuperAdmin: directRoles.some((role) => role.code === SUPER_ADMIN_ROLE_CODE),
  };
}

function normalizeTrustedAppId(opts = {}) {
  const value = opts.appId || opts.applicationId || opts.trustedAppId || null;
  return value ? String(value) : null;
}

/**
 * app_bound_org 运行时解析（指定可信 appId）：
 * 应用 ACTIVE 且 api_enabled；BUSINESS_API 存在 app_bound_org 来源；应用权限包含该 API；
 * evaluateUserApplicationAccess 放行。
 */
async function resolveAppBoundOrgCodesForApp(userId, appId, { ref = null } = {}) {
  if (!userId || !appId) return [];
  const refData = ref || await loadReferenceData();
  const grantCodes = new Set(
    refData.grants
      .filter((grant) => grant.subjectType === 'app_bound_org' && grant.scopeType === 'BUSINESS_API')
      .map((grant) => grant.scopeCode),
  );
  if (!grantCodes.size) return [];

  const app = await Application.findByPk(appId, {
    attributes: ['application_id', 'code', 'status', 'api_enabled'],
  });
  if (!app || app.status !== 'ACTIVE' || !app.api_enabled) return [];

  const appPermissionRows = await ApplicationPermission.findAll({
    where: { application_id: appId, scope_type: 'BUSINESS_API' },
    attributes: ['scope_code'],
    raw: true,
  });
  if (!appPermissionRows.length) return [];

  const access = await evaluateUserApplicationAccess({ applicationId: appId, userId });
  return resolveAppBoundOrgHitCodes({
    grantCodes: [...grantCodes],
    applicationPermissionCodes: appPermissionRows.map((row) => row.scope_code),
    applicationUsable: true,
    orgAccessAllowed: Boolean(access && access.allowed === true),
  });
}

/**
 * 已开通视图的 app_bound_org 预览（无请求上下文时）：
 * 任一包含该业务 API 的应用，若应用 ACTIVE + api_enabled 且 evaluateUserApplicationAccess 放行，则标记为随应用动态生效。
 */
async function previewAppBoundOrgCodesForUser(userId, { ref = null } = {}) {
  if (!userId) return [];
  const refData = ref || await loadReferenceData();
  const grantCodes = new Set(
    refData.grants
      .filter((grant) => grant.subjectType === 'app_bound_org' && grant.scopeType === 'BUSINESS_API')
      .map((grant) => grant.scopeCode),
  );
  if (!grantCodes.size) return [];

  const permissionRows = await ApplicationPermission.findAll({
    where: { scope_type: 'BUSINESS_API', scope_code: { [Op.in]: [...grantCodes] } },
    attributes: ['application_id', 'scope_code'],
    raw: true,
  });
  if (!permissionRows.length) return [];
  const codesByApp = new Map();
  for (const row of permissionRows) {
    const appId = String(row.application_id);
    if (!codesByApp.has(appId)) codesByApp.set(appId, new Set());
    codesByApp.get(appId).add(row.scope_code);
  }
  const apps = await Application.findAll({
    where: { application_id: { [Op.in]: [...codesByApp.keys()] }, status: 'ACTIVE', api_enabled: true },
    attributes: ['application_id'],
    raw: true,
  });
  const activeAppIds = new Set(apps.map((row) => String(row.application_id)));
  const matched = new Set();
  for (const [appId, codes] of codesByApp.entries()) {
    if (!activeAppIds.has(appId)) continue;
    const access = await evaluateUserApplicationAccess({ applicationId: appId, userId });
    if (access && access.allowed === true) {
      for (const code of codes) matched.add(code);
    }
  }
  return [...matched];
}

/**
 * 内部：计算用户有效权限（含 items/sources；app_bound_org 仅在 appId 或预览时参与）。
 * @returns {{superAdmin:boolean, codes:Set<string>, items:Array, ref:object, userContext:object, user:object|null}}
 */
async function resolveEffectiveForUser(userId, opts = {}) {
  const appId = normalizeTrustedAppId(opts);
  const includeConditional = opts.includeConditional === true;
  const rootBypass = opts.rootBypass === true;
  const transaction = opts.transaction || undefined;
  const ref = await loadReferenceData({ fresh: Boolean(transaction), transaction });

  if (rootBypass) {
    const ctx = {
      userId: userId ? String(userId) : '',
      active: true,
      user: null,
      roleIds: [],
      directRoleIds: [],
      directRoleCodes: [],
      departmentId: null,
      validDepartmentChain: [],
      threeMemberRole: null,
      threeMemberEnabled: false,
      isDirectSuperAdmin: true,
    };
    const result = resolveUserEffective({
      grants: ref.grants,
      dependencyMap: ref.dependencyMap,
      scopeIndex: ref.scopeIndex,
      userContext: ctx,
    });
    return { ...result, ref, userContext: ctx, user: null };
  }

  const departments = await loadDepartments({ transaction });
  const userContext = await loadUserContext(userId, { transaction, departments });
  if (!userContext.active) {
    return {
      superAdmin: false,
      codes: new Set(),
      items: [],
      ref,
      userContext,
      user: userContext.user || null,
    };
  }

  let appBoundOrgCodes = [];
  if (!userContext.isDirectSuperAdmin) {
    if (appId) {
      appBoundOrgCodes = await resolveAppBoundOrgCodesForApp(userId, appId, { ref });
    } else if (includeConditional) {
      appBoundOrgCodes = await previewAppBoundOrgCodesForUser(userId, { ref });
    }
  }
  const result = resolveUserEffective({
    grants: ref.grants,
    dependencyMap: ref.dependencyMap,
    scopeIndex: ref.scopeIndex,
    userContext,
    appBoundOrgCodes,
  });
  return { ...result, ref, userContext, user: userContext.user || null };
}

function findEffectiveItem(items, code, scopeType = null) {
  const target = String(code || '');
  const matches = (items || []).filter((item) => item.scopeCode === target);
  if (!matches.length) return null;
  if (scopeType) {
    const exact = matches.find((item) => item.scopeType === String(scopeType).toUpperCase());
    if (exact) return exact;
  }
  return matches.find((item) => item.scopeType === 'PLATFORM_API') || matches[0];
}

function getAggregateForItem(item) {
  if (!item) return aggregateManagementScopes([]);
  return aggregateManagementScopes(
    (item.sources || []).map((source) => (source.managementScope !== undefined ? source.managementScope : null)),
  );
}

function resolveSubjectNameText(subjectType, subjectId, maps) {
  const id = subjectId ? String(subjectId) : '';
  switch (subjectType) {
    case 'all_users':
      return '全部登录用户';
    case 'app_bound_org':
      return '随应用组织范围';
    case 'super_admin':
      return '超级管理员';
    case 'duty':
      return DUTY_LABELS[id] || id;
    case 'role':
      return maps.roles.get(id)?.role_name || id;
    case 'user':
      return maps.users.get(id)?.name || maps.users.get(id)?.username || id;
    case 'department':
      return maps.departments.get(id)?.name || id;
    default:
      return id;
  }
}

async function buildNameMaps(entries) {
  const roleIds = new Set();
  const userIds = new Set();
  const departmentIds = new Set();
  for (const entry of entries) {
    const subjectType = entry.subjectType || entry.subject_type;
    const subjectId = entry.subjectId !== undefined ? entry.subjectId : entry.subject_id;
    if (!subjectId) continue;
    if (subjectType === 'role') roleIds.add(String(subjectId));
    else if (subjectType === 'user' || subjectType === 'super_admin') userIds.add(String(subjectId));
    else if (subjectType === 'department') departmentIds.add(String(subjectId));
  }
  const [roles, users, departments] = await Promise.all([
    roleIds.size
      ? Role.findAll({ where: { role_id: { [Op.in]: [...roleIds] } }, attributes: ['role_id', 'role_name'], raw: true })
      : [],
    userIds.size
      ? User.findAll({ where: { user_id: { [Op.in]: [...userIds] } }, attributes: ['user_id', 'name', 'username'], raw: true })
      : [],
    departmentIds.size
      ? Department.findAll({ where: { department_id: { [Op.in]: [...departmentIds] } }, attributes: ['department_id', 'name'], raw: true })
      : [],
  ]);
  return {
    roles: new Map(roles.map((row) => [String(row.role_id), row])),
    users: new Map(users.map((row) => [String(row.user_id), row])),
    departments: new Map(departments.map((row) => [String(row.department_id), row])),
  };
}

async function decorateGrants(grants) {
  const maps = await buildNameMaps(grants);
  return grants.map((grant) => ({
    ...grant,
    subjectName: resolveSubjectNameText(grant.subjectType, grant.subjectId, maps),
  }));
}

async function decorateEffectiveItems(items, ref) {
  const entries = [];
  for (const item of items) {
    const display = ref?.displayByKey?.get(scopeKey(item.scopeType, item.scopeCode));
    if (display) {
      item.name = display.name;
      if (!item.domain) item.domain = display.domain;
    } else if (!item.name) {
      item.name = item.scopeCode;
    }
    for (const source of item.sources || []) entries.push(source);
  }
  const maps = await buildNameMaps(entries);
  for (const entry of entries) {
    entry.subjectName = resolveSubjectNameText(
      entry.subjectType || entry.subject_type,
      entry.subjectId !== undefined ? entry.subjectId : entry.subject_id,
      maps,
    );
  }
  return items;
}

/**
 * 当前用户权限（旧前端兼容）：只返回静态有效权限（不含 app_bound_org）。
 * superadmin 返回全部静态 codes。
 */
async function getMyPermissions(userId, { rootBypass = false } = {}) {
  const result = await resolveEffectiveForUser(userId, { includeConditional: false, rootBypass });
  const menuCodes = [];
  const actionCodes = [];
  const platformApiCodes = [];
  const businessApiCodes = [];
  const codes = [];
  const seen = new Set();
  for (const item of result.items || []) {
    if (!seen.has(item.scopeCode)) {
      seen.add(item.scopeCode);
      codes.push(item.scopeCode);
    }
    if (item.scopeType === 'MENU') menuCodes.push(item.scopeCode);
    else if (item.scopeType === 'BUTTON') actionCodes.push(item.scopeCode);
    else if (item.scopeType === 'PLATFORM_API') platformApiCodes.push(item.scopeCode);
    else if (item.scopeType === 'BUSINESS_API') businessApiCodes.push(item.scopeCode);
  }
  return {
    superAdmin: result.superAdmin === true,
    codes,
    menuCodes,
    actionCodes,
    platformApiCodes,
    businessApiCodes,
  };
}

/**
 * 运行时有效 codes（含 app_bound_org，仅当传入可信 appId）。
 * @param {string} userId
 * @param {{ appId?: string, applicationId?: string, rootBypass?: boolean }} [opts]
 * @returns {Promise<Set<string>>}
 */
async function getEffectiveCodesForUser(userId, opts = {}) {
  const result = await resolveEffectiveForUser(userId, {
    appId: normalizeTrustedAppId(opts),
    includeConditional: false,
    rootBypass: opts.rootBypass === true,
  });
  return result.codes;
}

/**
 * 通用能力判定：code 可为 console:* / UI action 别名 / 平台接口 / 业务 API code。
 * context 可带 { appId, applicationId, orgId, scopeType, scopeCode } 触发 management_scope 校验。
 * 注意：业务 API 的 app_bound_org 需要可信 appId；不传则不命中该来源。
 */
async function hasCapability(userId, code, context = {}) {
  if (!code) return false;
  if (context?.rootBypass === true) return true;
  const originalCode = String(code);
  const resolvedCode = resolveConsoleCapabilityCodes([originalCode])[0] || originalCode;
  const appId = context?.appId || context?.applicationId || null;
  const result = await resolveEffectiveForUser(userId, {
    appId,
    includeConditional: false,
  });
  if (result.superAdmin) return true;
  // 直接按原 code 匹配（业务/平台），再按 console 别名结果匹配
  let item = findEffectiveItem(result.items, originalCode, context?.scopeType || null);
  if (!item && resolvedCode !== originalCode) {
    item = findEffectiveItem(result.items, resolvedCode, context?.scopeType || null);
  }
  if (!item) return false;
  return checkManagementScopeForContext(item, context, result.ref);
}

/**
 * 授权判定（带来源，供业务方/effective API 解释“为什么能访问”）：
 * 返回 { allowed, superAdmin, code, resolvedCode, scopeType?, scopeCode?, direct, conditional, sources }。
 * 支持 UI action 别名（permission:grant → console:...:update）与可信 appId（业务 API 的 app_bound_org）。
 */
async function authorize(userId, code, context = {}) {
  const originalCode = String(code || '');
  const resolvedCode = resolveConsoleCapabilityCodes([originalCode])[0] || originalCode;
  const appId = normalizeTrustedAppId(context);
  const result = await resolveEffectiveForUser(userId, {
    appId,
    includeConditional: context?.includeConditional === true,
  });
  if (result.superAdmin) {
    return {
      allowed: true,
      superAdmin: true,
      code: originalCode,
      resolvedCode,
      direct: true,
      conditional: false,
      sources: [{ subjectType: 'super_admin', subjectId: String(userId || ''), via: 'direct' }],
    };
  }
  let item = findEffectiveItem(result.items, originalCode, context?.scopeType || null);
  if (!item && resolvedCode !== originalCode) {
    item = findEffectiveItem(result.items, resolvedCode, context?.scopeType || null);
  }
  if (!item) {
    return {
      allowed: false,
      superAdmin: false,
      code: originalCode,
      resolvedCode,
      direct: false,
      conditional: false,
      sources: [],
    };
  }
  const allowed = await checkManagementScopeForContext(item, context, result.ref);
  return {
    allowed,
    superAdmin: false,
    code: originalCode,
    resolvedCode,
    scopeType: item.scopeType,
    scopeCode: item.scopeCode,
    direct: item.direct,
    conditional: item.conditional,
    sources: item.sources,
  };
}

async function checkManagementScopeForContext(item, context, ref) {
  const aggregate = getAggregateForItem(item);
  if (aggregate.unrestricted) return true;
  if (aggregate.granted === false) return true; // 不应发生（item 存在必有 sources）

  // 应用范围
  const appIds = context?.appIds
    ? context.appIds.map(String)
    : (context?.appId || context?.applicationId ? [String(context.appId || context.applicationId)] : null);
  if (appIds && aggregate.appIds !== null) {
    const allowed = new Set(aggregate.appIds.map(String));
    if (!appIds.every((id) => allowed.has(id))) return false;
  }
  // 组织范围
  const orgIds = context?.orgIds
    ? context.orgIds.map(String)
    : (context?.orgId ? [String(context.orgId)] : null);
  if (orgIds && aggregate.orgIds !== null) {
    let ancestors = null;
    if (orgIds.some((id) => !aggregate.orgIds.includes(id))) {
      const departments = await loadDepartments();
      ancestors = departments.ancestors;
    }
    if (!orgIds.every((id) => isOrgWithinAllowed(id, aggregate.orgIds, ancestors))) return false;
  }
  // 权限类别
  if ((context?.scopeType || context?.scopeCode) && aggregate.permissionCategories !== null) {
    const ok = isCategoryAllowed({
      scopeType: context.scopeType || item.scopeType,
      scopeCode: context.scopeCode || item.scopeCode,
      domain: context.domain || item.domain,
      categories: aggregate.permissionCategories,
    });
    if (!ok) return false;
  }
  return true;
}

/**
 * 按 scope 类型精确判定（requireBuiltinApiPermission 用）。
 * 业务 API 传入可信 appId 时才会命中 app_bound_org。
 */
async function hasPermission(userId, scopeType, scopeCode, opts = {}) {
  if (!userId || !scopeCode) return false;
  if (opts.rootBypass === true) return true;
  const type = String(scopeType || '').toUpperCase();
  if (!PERMISSION_TYPES.includes(type)) return false;
  const appId = type === 'BUSINESS_API' ? normalizeTrustedAppId(opts) : null;
  const result = await resolveEffectiveForUser(userId, {
    appId,
    includeConditional: false,
  });
  if (result.superAdmin) return true;
  return result.items.some((item) => item.scopeType === type && item.scopeCode === String(scopeCode));
}

async function hasBusinessApi(userId, scopeCode, opts = {}) {
  return hasPermission(userId, 'BUSINESS_API', scopeCode, opts);
}

/**
 * 聚合用户对某能力的管理范围（直接/角色/组织/职责/依赖来源取并集）。
 * 返回 { granted, unrestricted, appIds, appPermissionCeiling, orgIds, permissionCategories, scopes }。
 * 字段为 null 表示该维度未限制；[] 表示显式空范围；未持有能力时 granted=false 且各字段 []。
 */
async function getManagementScope(userId, code) {
  const originalCode = String(code || '');
  const resolvedCode = resolveConsoleCapabilityCodes([originalCode])[0] || originalCode;
  const result = await resolveEffectiveForUser(userId, { includeConditional: false });
  if (result.superAdmin) {
    return {
      code: resolvedCode,
      granted: true,
      unrestricted: true,
      appIds: null,
      appPermissionCeiling: null,
      orgIds: null,
      permissionCategories: null,
      scopes: [],
    };
  }
  let item = findEffectiveItem(result.items, originalCode, 'PLATFORM_API');
  if (!item && resolvedCode !== originalCode) item = findEffectiveItem(result.items, resolvedCode, 'PLATFORM_API');
  if (!item) return { code: resolvedCode, ...aggregateManagementScopes([]) };
  const scopes = (item.sources || []).map((source) =>
    (source.managementScope !== undefined ? source.managementScope : null),
  );
  return { code: resolvedCode, ...aggregateManagementScopes(scopes) };
}

/** 能力可配置给应用的 scope 上限；null = 全部（未受限），[] = 无 */
async function getAppPermissionCeiling(userId, capabilityCode = CONSOLE_APP_PERMISSION_UPDATE) {
  const aggregate = await getManagementScope(userId, capabilityCode);
  if (!aggregate.granted) return [];
  if (aggregate.unrestricted) return null;
  return aggregate.appPermissionCeiling;
}

/**
 * 应用管理资源级校验（供 app-backend 使用；也可由其自行组合 hasCapability/getManagementScope）：
 * - 能力 + management_scope.appIds；
 * - 含 legacy_exempt 权限的应用仅直接超管可管理；
 * - 当前应用权限与 opts.targetScopes 均须落在 appPermissionCeiling 内；
 * - opts.requireUserAccess=true 时另需 console:application:user_access。
 */
async function assertCanManageApplication(userId, applicationId, opts = {}) {
  if (!applicationId) throw httpError(400, '缺少 applicationId');
  const app = await Application.findByPk(applicationId, {
    attributes: ['application_id', 'code', 'name', 'status'],
  });
  if (!app) throw httpError(404, '应用不存在');
  const rootBypass = opts.rootBypass === true;
  if (rootBypass) {
    return { applicationId: String(applicationId), legacyExempt: false, ceiling: null, superAdmin: true };
  }
  const userContext = await loadUserContext(userId);
  if (userContext.isDirectSuperAdmin) {
    return { applicationId: String(applicationId), legacyExempt: false, ceiling: null, superAdmin: true };
  }
  const capabilityCode = opts.capabilityCode || 'console:application:permission:update';
  const allowed = await hasCapability(userId, capabilityCode, { appId: String(applicationId) });
  if (!allowed) {
    throw httpError(403, '无管理该应用的能力，或该应用不在管理范围内', {
      error_code: 'APP_MANAGEMENT_FORBIDDEN',
    });
  }
  if (opts.requireUserAccess === true) {
    const userAccess = await hasCapability(userId, 'console:application:user_access', {
      appId: String(applicationId),
    });
    if (!userAccess) {
      throw httpError(403, '变更业务 API 权限 / 组织范围还需要 application:user_access:manage 能力', {
        error_code: 'APP_USER_ACCESS_FORBIDDEN',
      });
    }
  }
  const permissionRows = await ApplicationPermission.findAll({
    where: { application_id: applicationId },
    attributes: ['scope_type', 'scope_code', 'legacy_exempt'],
    raw: true,
  });
  const legacyExempt = permissionRows.some((row) => row.legacy_exempt === true);
  if (legacyExempt) {
    throw httpError(403, '该应用含历史豁免权限（legacy_exempt），清理前仅超级管理员可管理', {
      error_code: 'APP_LEGACY_EXEMPT_R0_ONLY',
    });
  }
  const aggregate = await getManagementScope(userId, capabilityCode);
  const ceiling = aggregate.unrestricted ? null : (aggregate.appPermissionCeiling || []);
  if (ceiling !== null) {
    const ceilingSet = new Set((ceiling || []).map((item) => scopeKey(item.scopeType, item.scopeCode)));
    const currentKeys = permissionRows.map((row) => scopeKey(row.scope_type, row.scope_code));
    let targetKeys = [];
    if (Array.isArray(opts.targetScopes) && opts.targetScopes.length) {
      const normalized = normalizeCeiling(opts.targetScopes) || [];
      targetKeys = normalized.map((item) => scopeKey(item.scopeType, item.scopeCode));
    }
    const offending = [...new Set([...currentKeys, ...targetKeys])].filter((key) => !ceilingSet.has(key));
    if (offending.length) {
      throw httpError(
        403,
        `应用当前或目标权限超出可配置上限（appPermissionCeiling）：${offending.slice(0, 5).join('、')}`,
        { error_code: 'APP_PERMISSION_CEILING_EXCEEDED' },
      );
    }
  }
  return { applicationId: String(applicationId), legacyExempt, ceiling, superAdmin: false };
}

/** 目录 query 值是否“已传”（空串/空白视为未传；非法非空值交由分页函数回退默认值） */
function hasCatalogQueryValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

/**
 * 权限目录（含 grants 与名称解析）。
 *
 * - domain 仅约束 BUSINESS_API（精确匹配 scope_code || 'business_api'）；
 * - search / scopeCode 对全部类型生效；
 * - 仅当传入 page / pageSize 时启用分页（page 从 1 开始，pageSize 默认 20、上限 200）；
 *   未传分页参数时仍返回全部匹配 items，并附带 total（旧前端只读 items，多余字段兼容）。
 */
async function getCatalog({
  types = null,
  domain = null,
  search = null,
  scopeCode = null,
  page = null,
  pageSize = null,
} = {}) {
  const ref = await loadReferenceData({ fresh: true });
  const grants = await decorateGrants(ref.grants);
  const items = buildCatalogItems({
    permissionRows: ref.permissionRows,
    businessApiRows: ref.businessApiRows,
    dependencyRows: ref.dependencyRows,
    grants,
    types,
    domain,
    search,
    scopeCode,
  });
  // 非空即视为“传了分页参数”；page=abc / 0 等非法值由 paginateCatalogItems 回退默认值
  if (!hasCatalogQueryValue(page) && !hasCatalogQueryValue(pageSize)) {
    return { items, total: items.length };
  }
  return paginateCatalogItems(items, { page, pageSize });
}

/**
 * 业务 API 分组汇总（多级 + 展开懒加载的第一、二层）：
 * 只从 businessApiRows + grants 聚合，不解析 grant 主体名称（不调用 decorateGrants）。
 */
async function getBusinessApiGroups() {
  const ref = await loadReferenceData({ fresh: true });
  return summarizeBusinessApiGroups({
    businessApiRows: ref.businessApiRows,
    grants: ref.grants,
  });
}

/**
 * 按角色查看：直接开通 + 依赖生效。
 */
async function getEffectiveForRole(roleId) {
  if (!roleId) throw httpError(400, '缺少 roleId');
  const role = await Role.findByPk(roleId, {
    attributes: ['role_id', 'role_name', 'code', 'status'],
  });
  if (!role) throw httpError(404, '角色不存在');
  const ref = await loadReferenceData({ fresh: true });
  let result;
  if (role.status !== 'ACTIVE') {
    result = { superAdmin: false, codes: new Set(), items: [] };
  } else {
    result = resolveRoleEffective({
      roleId: String(role.role_id),
      roleCode: role.code,
      grants: ref.grants,
      dependencyMap: ref.dependencyMap,
      scopeIndex: ref.scopeIndex,
    });
  }
  await decorateEffectiveItems(result.items, ref);
  return {
    subjectType: 'role',
    subjectId: String(role.role_id),
    subjectName: role.role_name || role.code || String(role.role_id),
    superAdmin: result.superAdmin === true,
    items: result.items,
  };
}

/**
 * 按用户查看有效权限与来源（含 app_bound_org 的条件项预览，除非 includeConditional=false）。
 */
async function getEffectiveForUser(userId, opts = {}) {
  if (!userId) throw httpError(400, '缺少 userId');
  const userRow = await User.findByPk(userId, {
    attributes: ['user_id', 'username', 'name', 'status'],
  });
  if (!userRow) throw httpError(404, '用户不存在');
  const result = await resolveEffectiveForUser(userId, {
    appId: normalizeTrustedAppId(opts),
    includeConditional: opts.includeConditional !== false,
  });
  await decorateEffectiveItems(result.items, result.ref);
  return {
    subjectType: 'user',
    subjectId: String(userId),
    subjectName: userRow.name || userRow.username || String(userId),
    superAdmin: result.superAdmin === true,
    items: result.items,
  };
}

async function listGrants(filter = {}, { withNames = false } = {}) {
  const ref = await loadReferenceData({ fresh: true });
  let rows = ref.grants;
  if (filter.scopeType) rows = rows.filter((row) => row.scopeType === String(filter.scopeType).toUpperCase());
  if (filter.scopeCode) rows = rows.filter((row) => row.scopeCode === String(filter.scopeCode));
  if (filter.subjectType) rows = rows.filter((row) => row.subjectType === String(filter.subjectType));
  if (filter.subjectId) rows = rows.filter((row) => String(row.subjectId) === String(filter.subjectId));
  const copied = rows.map((row) => ({ ...row }));
  return withNames ? decorateGrants(copied) : copied;
}

/** BUSINESS_API 中带 app_bound_org 来源的 code（用于提示“会改变 SSO 用户访问”） */
async function getAppBoundOrgScopeCodes() {
  const ref = await loadReferenceData();
  return [
    ...new Set(
      ref.grants
        .filter((grant) => grant.subjectType === 'app_bound_org' && grant.scopeType === 'BUSINESS_API')
        .map((grant) => grant.scopeCode),
    ),
  ];
}

/** 单 scope 元数据（DB 感知）：PLATFORM_API 用内置目录，其余查表 */
async function getScopeMetadata(scopeType, code) {
  const type = String(scopeType || '').toUpperCase();
  const value = String(code || '').trim();
  if (!value) return null;
  if (type === 'PLATFORM_API') return getPlatformScopeMeta(value);
  if (type === 'MENU' || type === 'BUTTON') {
    const row = await Permission.findOne({
      where: { code: value, resource_type: type },
      attributes: ['permission_id', 'code', 'description', 'resource_type', 'status'],
      raw: true,
    });
    if (!row) return null;
    return {
      scopeType: type,
      scopeCode: row.code,
      name: row.description || row.code,
      description: row.description || '',
      domain: String(row.code).split(':')[0],
      status: row.status || 'ACTIVE',
      permissionId: row.permission_id,
      adminCapability: isAdminCapability(type, row.code),
      appGrantable: false,
      source: 'permissions',
    };
  }
  if (type === 'BUSINESS_API') {
    const row = await BizdataApiService.findOne({
      where: { code: value },
      attributes: ['id', 'code', 'name', 'description', 'status', 'scope_code'],
      raw: true,
    });
    if (!row) return null;
    return {
      scopeType: 'BUSINESS_API',
      scopeCode: row.code,
      name: row.name || row.code,
      description: row.description || '',
      domain: row.scope_code || 'business_api',
      status: row.status === 'disabled' ? 'DISABLED' : 'ACTIVE',
      adminCapability: false,
      appGrantable: true,
      source: 'bizdata',
    };
  }
  return null;
}

// ============================================================================
// 授权写入
// ============================================================================

async function loadActor(actor) {
  const actorUserId = typeof actor === 'string'
    ? actor
    : (actor?.userId || actor?.user_id || null);
  const rootBypass = Boolean(
    actor && typeof actor === 'object' && (actor.rootBypass === true || actor.developerSecret === true),
  );
  if (rootBypass) {
    return {
      actorUserId: actorUserId ? String(actorUserId) : null,
      rootBypass: true,
      isSuperAdmin: true,
      effective: null,
      actorKeySet: new Set(),
      actorAuthScope: null,
      hasGrantCapability: true,
    };
  }
  if (!actorUserId) {
    return {
      actorUserId: null,
      rootBypass: false,
      isSuperAdmin: false,
      effective: null,
      actorKeySet: new Set(),
      actorAuthScope: null,
      hasGrantCapability: false,
    };
  }
  const effective = await resolveEffectiveForUser(actorUserId, { includeConditional: false });
  const isSuperAdmin = effective.superAdmin === true;
  const actorKeySet = new Set(
    (effective.items || []).map((item) => scopeKey(item.scopeType, item.scopeCode)),
  );
  const actorAuthItem = (effective.items || []).find(
    (item) => item.scopeType === 'PLATFORM_API' && item.scopeCode === CONSOLE_GRANT_UPDATE,
  ) || null;
  const actorAuthScope = actorAuthItem ? getAggregateForItem(actorAuthItem) : null;
  return {
    actorUserId: String(actorUserId),
    rootBypass: false,
    isSuperAdmin,
    effective,
    actorKeySet,
    actorAuthScope,
    hasGrantCapability: Boolean(actorAuthItem),
  };
}

/**
 * 批量增量开通 / 收回权限（事务）。
 *
 * @param {{userId?:string, rootBypass?:boolean}|string} actor
 * @param {Array<{scopeType:string, scopeCode:string, add?:Array, remove?:Array}>} items
 * @param {{ transaction?:object, enforceCapability?:boolean }} [opts]
 *   - enforceCapability=false 仅供旧角色接口同步 grants 使用（旧路由已由平台接口授权）；
 *     仍执行授权上限 / 目标保护 / 管理范围校验。
 * @returns {Promise<{applied:number, items:Array<{scopeType,scopeCode,added,removed,skipped}>}>}
 */
async function applyGrantChanges(actor, items, opts = {}) {
  if (!Array.isArray(items)) throw httpError(400, 'items 必须为数组');
  const enforceCapability = opts.enforceCapability !== false;
  const externalTransaction = opts.transaction || null;

  const actorInfo = await loadActor(actor);
  if (!actorInfo.actorUserId && !actorInfo.rootBypass) {
    throw httpError(401, '缺少操作者身份');
  }
  const ref = await loadReferenceData({ fresh: true, transaction: externalTransaction || undefined });
  const departments = await loadDepartments({ fresh: true, transaction: externalTransaction || undefined });
  const orgAncestors = departments.ancestors;
  const { isSuperAdmin, actorKeySet, actorAuthScope, actorUserId, effective: actorEffective } = actorInfo;
  const actorAuthOrgIds = actorAuthScope && actorAuthScope.granted ? actorAuthScope.orgIds : null;
  const actorAuthCategories = actorAuthScope && actorAuthScope.granted
    ? actorAuthScope.permissionCategories
    : null;

  const targetCache = {
    user: new Map(),
    role: new Map(),
    department: new Map(),
  };

  async function loadTargetUserEffective(subjectId) {
    if (targetCache.user.has(String(subjectId))) return targetCache.user.get(String(subjectId));
    const target = await resolveEffectiveForUser(subjectId, { includeConditional: false });
    targetCache.user.set(String(subjectId), target);
    return target;
  }

  async function loadTargetRoleEffective(subjectId, role) {
    if (targetCache.role.has(String(subjectId))) return targetCache.role.get(String(subjectId));
    let target = { superAdmin: false, items: [] };
    if (role && role.status === 'ACTIVE') {
      target = resolveRoleEffective({
        roleId: String(subjectId),
        roleCode: role.code,
        grants: ref.grants,
        dependencyMap: ref.dependencyMap,
        scopeIndex: ref.scopeIndex,
      });
    }
    targetCache.role.set(String(subjectId), target);
    return target;
  }

  async function loadTargetDepartmentEffective(subjectId, dept) {
    if (targetCache.department.has(String(subjectId))) return targetCache.department.get(String(subjectId));
    let target = { items: [] };
    if (dept && isDepartmentUsableForInheritance(dept, new Date())) {
      target = resolveSubjectEffective({
        subjectType: 'department',
        subjectId: String(subjectId),
        grants: ref.grants,
        dependencyMap: ref.dependencyMap,
        scopeIndex: ref.scopeIndex,
      });
    }
    targetCache.department.set(String(subjectId), target);
    return target;
  }

  function assertOrgScopeForSubject({ subjectType, subjectId, userDepartmentId }) {
    if (isSuperAdmin) return;
    const allowed = isSubjectWithinOrgScope({
      subjectType,
      subjectId,
      userDepartmentId,
      orgIds: actorAuthOrgIds,
      orgAncestors,
    });
    if (!allowed) {
      throw httpError(403, '目标主体不在操作者的组织管理范围内', {
        error_code: 'GRANT_SUBJECT_OUT_OF_ORG_SCOPE',
      });
    }
  }

  async function validateSubjectForSource(source, mode) {
    const { subjectType, subjectId } = source;
    if (subjectType === 'all_users' || subjectType === 'app_bound_org' || subjectType === 'duty') {
      assertOrgScopeForSubject({ subjectType, subjectId });
      return;
    }
    if (subjectType === 'role') {
      const role = await Role.findByPk(subjectId, {
        attributes: ['role_id', 'role_name', 'code', 'status'],
      });
      if (!role) {
        if (mode === 'add') throw httpError(400, '角色不存在');
        return;
      }
      if (mode === 'add' && role.status !== 'ACTIVE') {
        throw httpError(400, '角色不存在或未启用');
      }
      if (isSuperAdmin) return;
      if (role.code === SUPER_ADMIN_ROLE_CODE) {
        throw httpError(403, '不能通过开通权限修改 SUPER_ADMIN 角色', {
          error_code: 'ROOT_OBJECT_FORBIDDEN',
        });
      }
      assertOrgScopeForSubject({ subjectType: 'role', subjectId });
      const target = await loadTargetRoleEffective(subjectId, role);
      const targetKeys = new Set((target.items || []).map((item) => scopeKey(item.scopeType, item.scopeCode)));
      if (!isTargetWithinActor({ targetCodes: targetKeys, actorCodes: actorKeySet })) {
        throw httpError(403, '目标角色当前有效权限超出操作者上限，不能修改', {
          error_code: 'TARGET_EXCEEDS_ACTOR',
        });
      }
      return;
    }
    if (subjectType === 'user') {
      const userRow = await User.findByPk(subjectId, {
        attributes: ['user_id', 'status', 'department_id'],
      });
      if (!userRow) {
        if (mode === 'add') throw httpError(400, '用户不存在');
        return;
      }
      if (mode === 'add' && userRow.status !== 'ACTIVE') {
        throw httpError(400, '用户不存在或未启用');
      }
      if (isSuperAdmin) return;
      const target = await loadTargetUserEffective(subjectId);
      if (target.superAdmin === true) {
        throw httpError(403, '不能通过开通权限修改超级管理员账号', {
          error_code: 'ROOT_OBJECT_FORBIDDEN',
        });
      }
      assertOrgScopeForSubject({
        subjectType: 'user',
        subjectId,
        userDepartmentId: userRow.department_id,
      });
      const targetKeys = new Set((target.items || []).map((item) => scopeKey(item.scopeType, item.scopeCode)));
      if (!isTargetWithinActor({ targetCodes: targetKeys, actorCodes: actorKeySet })) {
        throw httpError(403, '目标用户当前有效权限超出操作者上限，不能修改', {
          error_code: 'TARGET_EXCEEDS_ACTOR',
        });
      }
      return;
    }
    if (subjectType === 'department') {
      const dept = departments.byId.get(String(subjectId));
      if (!dept) {
        if (mode === 'add') throw httpError(400, '组织不存在');
        return;
      }
      if (isSuperAdmin) {
        if (mode === 'add' && !isDepartmentUsableForInheritance(dept, new Date())) {
          throw httpError(400, '组织已停用或已过期');
        }
        return;
      }
      if (mode === 'add' && !isDepartmentUsableForInheritance(dept, new Date())) {
        throw httpError(400, '组织已停用或已过期');
      }
      assertOrgScopeForSubject({ subjectType: 'department', subjectId });
      const target = await loadTargetDepartmentEffective(subjectId, dept);
      const targetKeys = new Set((target.items || []).map((item) => scopeKey(item.scopeType, item.scopeCode)));
      if (!isTargetWithinActor({ targetCodes: targetKeys, actorCodes: actorKeySet })) {
        throw httpError(403, '目标组织当前有效权限超出操作者上限，不能修改', {
          error_code: 'TARGET_EXCEEDS_ACTOR',
        });
      }
    }
  }

  const plans = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') throw httpError(400, 'items 项必须为对象');
    const scopeType = String(rawItem.scopeType || rawItem.scope_type || '').trim().toUpperCase();
    const scopeCode = String(rawItem.scopeCode || rawItem.scope_code || '').trim();
    if (!scopeType || !scopeCode) throw httpError(400, 'scopeType 与 scopeCode 必填');
    if (!PERMISSION_TYPES.includes(scopeType)) throw httpError(400, `不支持的 scopeType：${scopeType}`);
    const addRaw = rawItem.add === undefined || rawItem.add === null ? [] : rawItem.add;
    const removeRaw = rawItem.remove === undefined || rawItem.remove === null ? [] : rawItem.remove;
    if (!Array.isArray(addRaw) || !Array.isArray(removeRaw)) {
      throw httpError(400, 'add / remove 必须为数组');
    }
    const meta = ref.scopeIndex.get(scopeKey(scopeType, scopeCode));
    if (!meta) throw httpError(400, `权限项不存在或未启用：${scopeType}:${scopeCode}`);
    const adminCapability = Boolean(meta.adminCapability);

    const addSourcesInput = addRaw.map((input) =>
      normalizeSourceInput(input, { scopeType, scopeCode, adminCapability }));
    const removeSourcesInput = removeRaw.map((input) =>
      normalizeSourceInput(input, { scopeType, scopeCode, adminCapability }));
    const dedupeSources = (list) => {
      const map = new Map();
      for (const source of list) {
        map.set(canonicalGrantKey({ scopeType, scopeCode, ...source }), source);
      }
      return [...map.values()];
    };
    const addSources = dedupeSources(addSourcesInput);
    const removeSources = dedupeSources(removeSourcesInput);
    const addKeySet = new Set(
      addSources.map((source) => canonicalGrantKey({ scopeType, scopeCode, ...source })),
    );
    for (const source of removeSources) {
      if (addKeySet.has(canonicalGrantKey({ scopeType, scopeCode, ...source }))) {
        throw httpError(400, '同一权限项的同一来源不能同时开通和收回');
      }
    }

    if (addSources.length || removeSources.length) {
      if (!isSuperAdmin) {
        if (enforceCapability && !actorInfo.hasGrantCapability) {
          throw httpError(403, '缺少用户权限开通能力（console:authorization:permission_grant:update）', {
            error_code: 'GRANT_CAPABILITY_REQUIRED',
          });
        }
        if (!isScopeWithinCodes({
          scopeType,
          scopeCode,
          actorCodes: actorKeySet,
          dependencyMap: ref.dependencyMap,
        })) {
          throw httpError(403, `不能开通或收回自己未持有的权限：${scopeType}:${scopeCode}`, {
            error_code: 'GRANT_EXCEEDS_ACTOR_PERMISSIONS',
          });
        }
        if (!isCategoryAllowed({
          scopeType,
          scopeCode,
          domain: meta.domain,
          categories: actorAuthCategories,
        })) {
          throw httpError(403, `权限类别不在管理范围内：${scopeType}:${scopeCode}`, {
            error_code: 'GRANT_CATEGORY_OUT_OF_SCOPE',
          });
        }
        if (adminCapability && addSources.length) {
          const actorTargetItem = (actorEffective?.items || []).find(
            (item) => item.scopeType === scopeType && item.scopeCode === scopeCode,
          );
          if (!actorTargetItem) {
            throw httpError(403, '不能授予自己未持有的管理台能力', {
              error_code: 'GRANT_EXCEEDS_ACTOR_PERMISSIONS',
            });
          }
          const actorCapabilityAggregate = getAggregateForItem(actorTargetItem);
          const actorCapabilityScope = aggregateToScopeObject(actorCapabilityAggregate);
          for (const source of addSources) {
            if (!isManagementScopeSubset(source.managementScope, actorCapabilityScope, { orgAncestors })) {
              throw httpError(403, '授予的管理范围超出操作者上限', {
                error_code: 'GRANT_MANAGEMENT_SCOPE_EXCEEDS_ACTOR',
              });
            }
          }
        }
        for (const source of addSources) await validateSubjectForSource(source, 'add');
        for (const source of removeSources) await validateSubjectForSource(source, 'remove');
      } else {
        for (const source of addSources) await validateSubjectForSource(source, 'add');
      }
    }

    plans.push({ scopeType, scopeCode, adminCapability, addSources, removeSources });
  }

  const execute = async (transaction) => {
    const results = [];
    let applied = 0;
    for (const plan of plans) {
      const { scopeType, scopeCode, addSources, removeSources } = plan;
      let removed = 0;
      let added = 0;
      const skipped = [];

      if (removeSources.length) {
        const rows = await UserPermissionGrant.findAll({
          where: { scope_type: scopeType, scope_code: scopeCode },
          transaction,
        });
        const idsToDelete = new Set();
        for (const source of removeSources) {
          const matches = rows.filter((row) => {
            if (row.subject_type !== source.subjectType) return false;
            if (String(row.subject_id || '') !== String(source.subjectId || '')) return false;
            if (Boolean(row.include_descendants) !== Boolean(source.includeDescendants)) return false;
            if (source.managementScope === null) return true; // 省略/空 → 删除该主体全部管理范围行
            return managementScopeEquals(row.management_scope, source.managementScope);
          });
          if (!matches.length) {
            skipped.push({ ...source, action: 'remove', reason: 'not_found' });
            continue;
          }
          for (const row of matches) idsToDelete.add(row.id);
        }
        if (idsToDelete.size) {
          removed = await UserPermissionGrant.destroy({
            where: { id: { [Op.in]: [...idsToDelete] } },
            transaction,
          });
        }
      }

      if (addSources.length) {
        const rows = await UserPermissionGrant.findAll({
          where: { scope_type: scopeType, scope_code: scopeCode },
          transaction,
        });
        const existingKeys = new Set(rows.map((row) => canonicalGrantKey(row)));
        for (const source of addSources) {
          const key = canonicalGrantKey({ scopeType, scopeCode, ...source });
          if (existingKeys.has(key)) {
            skipped.push({ ...source, action: 'add', reason: 'already_exists' });
            continue;
          }
          await UserPermissionGrant.create({
            scope_type: scopeType,
            scope_code: scopeCode,
            subject_type: source.subjectType,
            subject_id: source.subjectId || '',
            include_descendants: Boolean(source.includeDescendants),
            management_scope: source.managementScope || null,
            created_by: actorUserId || null,
          }, { transaction });
          existingKeys.add(key);
          added += 1;
        }
      }

      applied += added + removed;
      results.push({
        scopeType,
        scopeCode,
        added,
        removed,
        skipped,
      });
    }
    return { applied, items: results };
  };

  const result = externalTransaction
    ? await execute(externalTransaction)
    : await sequelize.transaction(async (transaction) => execute(transaction));
  invalidatePermissionCache();
  return result;
}

/**
 * 旧角色权限写接口（roleController.assignPermissions/updatePermissions）同步 grants：
 * - 旧表 role_permissions 仍写（兼容一个版本）；
 * - 本函数把旧表里的 MENU / BUTTON 权限映射为 subject_type='role' 的 grants：
 *   - 不传 changedPermissionIds：按 role_permissions 全量替换该角色的 UI grants（assignPermissions）；
 *   - 传 changedPermissionIds：仅同步这些权限的增删（updatePermissions）。
 * - 不触碰该角色的平台接口 / 业务 API grants。
 */
async function syncRolePermissionsToGrants(roleId, opts = {}) {
  if (!roleId) throw httpError(400, '缺少 roleId');
  const { actor = null, transaction = null, changedPermissionIds = null } = opts;
  const role = await Role.findByPk(roleId, {
    attributes: ['role_id', 'role_name', 'code', 'status'],
    transaction: transaction || undefined,
  });
  if (!role) throw httpError(404, '角色不存在');

  const rolePermRows = await RolePermission.findAll({
    where: { role_id: roleId },
    attributes: ['permission_id'],
    raw: true,
    transaction: transaction || undefined,
  });
  const currentPermIds = new Set(rolePermRows.map((row) => String(row.permission_id)));
  const incremental = Array.isArray(changedPermissionIds) && changedPermissionIds.length > 0;
  let permissionRows = [];
  if (incremental) {
    const ids = [...new Set(changedPermissionIds.map(String).filter(Boolean))];
    if (ids.length) {
      permissionRows = await Permission.findAll({
        where: { permission_id: { [Op.in]: ids }, resource_type: { [Op.in]: ['MENU', 'BUTTON'] } },
        attributes: ['permission_id', 'code', 'resource_type', 'status'],
        raw: true,
        transaction: transaction || undefined,
      });
    }
  } else if (currentPermIds.size) {
    permissionRows = await Permission.findAll({
      where: { permission_id: { [Op.in]: [...currentPermIds] }, resource_type: { [Op.in]: ['MENU', 'BUTTON'] } },
      attributes: ['permission_id', 'code', 'resource_type', 'status'],
      raw: true,
      transaction: transaction || undefined,
    });
  }

  const ref = await loadReferenceData({ fresh: true, transaction: transaction || undefined });
  const existingRoleGrants = ref.grants.filter(
    (grant) =>
      grant.subjectType === 'role'
      && String(grant.subjectId) === String(roleId)
      && (grant.scopeType === 'MENU' || grant.scopeType === 'BUTTON'),
  );
  const existingKeys = new Map(
    existingRoleGrants.map((grant) => [scopeKey(grant.scopeType, grant.scopeCode), grant]),
  );
  const itemsByKey = new Map();
  const ensureItem = (scopeType, scopeCode) => {
    const key = scopeKey(scopeType, scopeCode);
    if (!itemsByKey.has(key)) itemsByKey.set(key, { scopeType, scopeCode, add: [], remove: [] });
    return itemsByKey.get(key);
  };
  const roleSource = {
    subjectType: 'role',
    subjectId: String(roleId),
    includeDescendants: false,
    managementScope: null,
  };

  if (incremental) {
    for (const permission of permissionRows) {
      const key = scopeKey(permission.resource_type, permission.code);
      if (!ref.scopeIndex.has(key)) continue; // 已删除/停用的权限项不阻塞旧接口
      const inRole = currentPermIds.has(String(permission.permission_id));
      const exists = existingKeys.has(key);
      if (inRole && !exists) ensureItem(permission.resource_type, permission.code).add.push(roleSource);
      else if (!inRole && exists) ensureItem(permission.resource_type, permission.code).remove.push(roleSource);
    }
  } else {
    const targetKeys = new Set(
      permissionRows
        .filter((permission) => ref.scopeIndex.has(scopeKey(permission.resource_type, permission.code)))
        .map((permission) => scopeKey(permission.resource_type, permission.code)),
    );
    for (const permission of permissionRows) {
      const key = scopeKey(permission.resource_type, permission.code);
      if (!targetKeys.has(key)) continue;
      if (!existingKeys.has(key)) ensureItem(permission.resource_type, permission.code).add.push(roleSource);
    }
    for (const [key, grant] of existingKeys.entries()) {
      if (!targetKeys.has(key) && ref.scopeIndex.has(key)) {
        ensureItem(grant.scopeType, grant.scopeCode).remove.push(roleSource);
      }
    }
  }

  const items = [...itemsByKey.values()].filter((item) => item.add.length || item.remove.length);
  if (!items.length) return { applied: 0, items: [] };
  return applyGrantChanges(actor || { rootBypass: true }, items, {
    transaction: transaction || undefined,
    enforceCapability: false,
  });
}

module.exports = {
  // 常量
  CONSOLE_GRANT_READ,
  CONSOLE_GRANT_UPDATE,
  // 读取 / 判定
  getEffectiveCodesForUser,
  authorize,
  hasPermission,
  hasBusinessApi,
  hasCapability,
  getEffectiveForUser,
  getEffectiveForRole,
  getMyPermissions,
  getCatalog,
  getBusinessApiGroups,
  getScopeMetadata,
  listGrants,
  getAppBoundOrgScopeCodes,
  getManagementScope,
  getAppPermissionCeiling,
  resolveAppBoundOrgCodesForApp,
  previewAppBoundOrgCodesForUser,
  // 应用资源级校验
  assertCanManageApplication,
  // 写入
  applyGrantChanges,
  syncRolePermissionsToGrants,
  // 工具
  invalidatePermissionCache,
  // 纯规则透传（方便调用方/回填/测试）
  isAdminCapability,
  isAppGrantable,
};
