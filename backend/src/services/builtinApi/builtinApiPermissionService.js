const { match } = require('path-to-regexp');
const { BuiltinApiConfig, User, Role, UserRole } = require('../../models');
const { listBuiltinApis, getBuiltinApiByCode } = require('./catalog');
const { loadInheritedRolesForUser, isDepartmentUsableById } = require('../roleBindingService');

/** 系统内置应用 code：该应用为 EADAF 本系统，拥有全部内置 API 访问权，不受授权范围限制 */
const SYSTEM_APPLICATION_CODE = 'EADAF';
const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
const DUTY_VALUES = new Set(['system_admin', 'security_admin', 'auditor']);

let matchersCache = null;
let restrictionCache = null;
let restrictionCacheAt = 0;
const RESTRICTION_TTL_MS = 30 * 1000;

/** user_id → { roleIds, roleCodes, departmentId, threeMemberRole, cachedAt } */
const userAuthCache = new Map();
const USER_AUTH_CACHE_TTL_MS = 60 * 1000;

function normalizeAccessRestriction(input) {
  if (!input || typeof input !== 'object') {
    return null;
  }
  if (input.mode === 'none') {
    return { mode: 'none', roleIds: [], departmentIds: [], duties: [] };
  }
  if (input.mode === 'duty') {
    const duties = Array.isArray(input.duties)
      ? [...new Set(input.duties.map(String).filter((d) => DUTY_VALUES.has(d)))]
      : [];
    if (!duties.length) return null;
    return { mode: 'duty', roleIds: [], departmentIds: [], duties };
  }
  const mode = input.mode === 'role' || input.mode === 'department' ? input.mode : null;
  if (!mode) return null;
  const roleIds = Array.isArray(input.roleIds) ? input.roleIds.map(String).filter(Boolean) : [];
  const departmentIds = Array.isArray(input.departmentIds)
    ? input.departmentIds.map(String).filter(Boolean)
    : [];
  if (mode === 'role' && !roleIds.length) return null;
  if (mode === 'department' && !departmentIds.length) return null;
  return { mode, roleIds, departmentIds, duties: [] };
}

function buildMatchers() {
  if (matchersCache) return matchersCache;
  matchersCache = listBuiltinApis().map((item) => {
    const matchFn = match(item.routePath, { decode: decodeURIComponent });
    return {
      code: item.code,
      routePath: item.routePath,
      methodsSet: new Set((item.httpMethods || []).map((m) => String(m).toUpperCase())),
      matchFn,
    };
  });
  matchersCache.sort((a, b) => {
    const segDiff = segmentCount(b.routePath) - segmentCount(a.routePath);
    if (segDiff !== 0) return segDiff;
    const aParam = a.routePath.includes(':') ? 1 : 0;
    const bParam = b.routePath.includes(':') ? 1 : 0;
    return aParam - bParam;
  });
  return matchersCache;
}

function segmentCount(path) {
  return String(path || '').split('/').filter(Boolean).length;
}

async function loadRestrictions(force = false) {
  const now = Date.now();
  if (!force && restrictionCache && now - restrictionCacheAt < RESTRICTION_TTL_MS) {
    return restrictionCache;
  }
  const rows = await BuiltinApiConfig.findAll({ attributes: ['code', 'access_restriction'] });
  const map = {};
  rows.forEach((row) => {
    const code = row.code;
    const normalized = normalizeAccessRestriction(row.access_restriction);
    if (normalized) map[code] = normalized;
  });
  restrictionCache = map;
  restrictionCacheAt = now;
  return map;
}

async function matchApiPermission(method, path) {
  const matchers = buildMatchers();
  const methodUpper = String(method || '').toUpperCase();
  const cleanPath = String(path || '').split('?')[0];
  const restrictions = await loadRestrictions();
  for (const m of matchers) {
    if (!m.methodsSet.has(methodUpper)) continue;
    if (m.matchFn(cleanPath)) {
      return {
        code: m.code,
        routePath: m.routePath,
        httpMethods: Array.from(m.methodsSet),
        accessRestriction: restrictions[m.code] || null,
      };
    }
  }
  return null;
}

function extractUserAuthContext(ctx) {
  const user = ctx.state?.user;
  if (!user) return null;
  return {
    kind: 'user',
    userId: user.user_id || user.id,
    roleIds: user.roleIds || user.role_ids || [],
    roleCodes: user.roleCodes || user.role_codes || [],
    departmentId: user.department_id || user.departmentId,
  };
}

async function resolveUserAuthFromDb(userId) {
  const key = String(userId);
  const cached = userAuthCache.get(key);
  const now = Date.now();
  if (cached && now - cached.cachedAt < USER_AUTH_CACHE_TTL_MS) {
    return cached;
  }

  const user = await User.findByPk(userId, {
    attributes: ['user_id', 'department_id', 'three_member_role'],
  });
  if (!user) {
    const empty = {
      roleIds: [],
      roleCodes: [],
      departmentId: null,
      threeMemberRole: null,
      cachedAt: now,
    };
    userAuthCache.set(key, empty);
    return empty;
  }

  const userRoles = await UserRole.findAll({
    where: { user_id: userId },
    attributes: ['role_id'],
  });
  const roleIds = userRoles.map((ur) => String(ur.role_id)).filter(Boolean);
  let roleCodes = [];
  if (roleIds.length) {
    const roles = await Role.findAll({
      where: { role_id: roleIds },
      attributes: ['role_id', 'code'],
    });
    roleCodes = roles.map((r) => r.code).filter(Boolean);
  }

  const resolved = {
    roleIds,
    roleCodes,
    departmentId: user.department_id ? String(user.department_id) : null,
    threeMemberRole: user.three_member_role || null,
    cachedAt: now,
  };
  userAuthCache.set(key, resolved);
  return resolved;
}

/**
 * 角色/组织/职责一律以数据库为准，不信任令牌自带的 roleIds/roleCodes/departmentId
 * —— 否则任何能签出用户 JWT 的路径（历史 SSO 应用密钥、固定 JWT_SECRET）都能自带 SUPER_ADMIN。
 */
async function enrichUserAuthContext(authContext) {
  if (!authContext?.userId) return authContext;
  const fromDb = await resolveUserAuthFromDb(authContext.userId);
  return {
    ...authContext,
    roleIds: fromDb.roleIds || [],
    roleCodes: fromDb.roleCodes || [],
    departmentId: fromDb.departmentId || null,
    threeMemberRole: fromDb.threeMemberRole || null,
  };
}

/**
 * 把「组织绑定的角色」并入调用者角色。
 *
 * 每次都实时解析，不吃 userAuthCache：临时组过期要让权限立刻失效，
 * 不能等缓存过期。组织停用/过期时 loadInheritedRolesForUser 返回空数组。
 *
 * 注意：继承角色只用于 role/department 限制匹配，**不能**用来获得 SUPER_ADMIN
 * 短路（超管判定只认用户直接绑定的角色，见 assertBuiltinApiAccess）。
 */
async function withInheritedDepartmentRoles(authContext) {
  if (!authContext?.departmentId) return authContext;
  const inherited = await loadInheritedRolesForUser({ department_id: authContext.departmentId });
  if (!inherited.length) return authContext;

  const roleIds = new Set((authContext.roleIds || []).map(String));
  const roleCodes = new Set(authContext.roleCodes || []);
  for (const role of inherited) {
    if (role.role_id) roleIds.add(String(role.role_id));
    if (role.code) roleCodes.add(role.code);
  }
  return { ...authContext, roleIds: [...roleIds], roleCodes: [...roleCodes] };
}

/**
 * 鉴权：根据调用主体（应用令牌 / 用户令牌）与命中的内置 API 条目判断是否放行。
 *
 * 用户令牌的规则（2026-12 起）：
 * - 未配置 accessRestriction → **拒绝**（默认拒绝，避免新接口漏配即公开）；
 * - `mode:none` → 显式放行；
 * - `mode:role` / `mode:department` → 按用户直接角色 + 组织继承角色匹配；
 * - `mode:duty` → 仅三员启用时按职责（system_admin/security_admin/auditor）放行；
 * - SUPER_ADMIN 短路只认「直接绑定」的角色，不认组织继承，防止部门绑超管绕过。
 */
async function assertBuiltinApiAccess(ctx, matched) {
  if (!matched) return;

  const application = ctx.state?.application;
  if (application) {
    if (application.code === SYSTEM_APPLICATION_CODE) {
      return;
    }
    const scope = parseBuiltinApiScope(application.builtin_api_scope);
    if (!scope.includes(matched.code)) {
      throw Object.assign(new Error('无权访问该内置 API：未授权'), { status: 403 });
    }
    return;
  }

  const restriction = matched.accessRestriction;
  let authContext = extractUserAuthContext(ctx);
  if (!authContext || authContext.kind !== 'user') {
    throw Object.assign(new Error('无权访问该内置 API'), { status: 403 });
  }

  // 角色/组织/职责以数据库为准；令牌里自带的声明一律不采信
  authContext = await enrichUserAuthContext(authContext);

  if ((authContext.roleCodes || []).includes(SUPER_ADMIN_ROLE_CODE)) {
    return;
  }

  if (!restriction) {
    throw Object.assign(new Error('无权访问该内置 API：未配置访问限制（默认拒绝）'), { status: 403 });
  }
  if (restriction.mode === 'none') {
    return;
  }

  if (restriction.mode === 'duty') {
    const { isThreeMemberEnabled } = require('../system/threeMember');
    if (!(await isThreeMemberEnabled())) {
      throw Object.assign(new Error('无权访问该内置 API：三员模式未启用'), { status: 403 });
    }
    const duty = authContext.threeMemberRole || null;
    if (!duty || !restriction.duties.includes(duty)) {
      throw Object.assign(new Error('无权访问该内置 API：三员职责不满足'), { status: 403 });
    }
    return;
  }

  authContext = await withInheritedDepartmentRoles(authContext);

  if (restriction.mode === 'role') {
    const userRoleIds = (authContext.roleIds || []).map(String);
    const allowed = restriction.roleIds.some((id) => userRoleIds.includes(id));
    if (!allowed) {
      throw Object.assign(new Error('无权访问该内置 API：角色不满足'), { status: 403 });
    }
    return;
  }

  if (restriction.mode === 'department') {
    const deptId = authContext.departmentId ? String(authContext.departmentId) : null;
    if (!deptId || !restriction.departmentIds.includes(deptId)) {
      throw Object.assign(new Error('无权访问该内置 API：组织不满足'), { status: 403 });
    }
    // 临时组过期或组织停用后，这个「组织」不再能换来权限
    if (!(await isDepartmentUsableById(deptId))) {
      throw Object.assign(new Error('无权访问该内置 API：所属组织已失效'), { status: 403 });
    }
  }
}

function parseBuiltinApiScope(scope) {
  if (!scope || typeof scope !== 'object') return [];
  const codes = Array.isArray(scope.permissionCodes) ? scope.permissionCodes : [];
  return codes.map(String).filter(Boolean);
}

function invalidateCache() {
  restrictionCache = null;
  restrictionCacheAt = 0;
  userAuthCache.clear();
}

module.exports = {
  matchApiPermission,
  assertBuiltinApiAccess,
  normalizeAccessRestriction,
  parseBuiltinApiScope,
  invalidateCache,
  getBuiltinApiByCode,
};
