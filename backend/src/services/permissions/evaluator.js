'use strict';

/**
 * 有效权限计算（纯函数，不访问数据库）。
 *
 * 规则（契约 §2 / 设计 3.3）：
 * 1. 用户必须 ACTIVE；直接绑定 SUPER_ADMIN 角色（只认直接绑定）→ 拥有全部静态 scope；
 * 2. 对每个启用的权限项，收集命中的开通来源：all_users / user / role（直接 + 组织继承）/
 *    department（includeDescendants 展开，组织有效）/ duty（三员开启）；
 * 3. 对命中的 UI 权限展开依赖闭包（最多 3 层、防循环），得到其需要的平台接口权限；
 * 4. app_bound_org：仅 BUSINESS_API，由调用方按可信应用上下文预计算 `appBoundOrgCodes`
 *    （无 appId / 未通过应用组织校验则不传，不命中）；
 * 5. adminCapability 忽略 all_users（写入侧已禁止，读取侧再兜底一次）。
 *
 * 返回的 sources 中 `via` 取值：direct | role | department | duty | all_users |
 * app_bound_org | dependency；依赖来源带 `viaScope`（直接依赖它的 UI 权限）与原始
 * `subjectType/subjectId`，并继承原 grant 的 `managementScope`。
 */

const { scopeKey } = require('./scopeCatalog');
const { expandDependencyClosure, buildDependencyMap } = require('./dependencies');

function normalizeIdSet(value) {
  if (value instanceof Set) return new Set([...value].map(String));
  return new Set((value || []).map(String));
}

function viaForSubjectType(subjectType) {
  switch (subjectType) {
    case 'all_users':
      return 'all_users';
    case 'user':
      return 'direct';
    case 'role':
      return 'role';
    case 'department':
      return 'department';
    case 'duty':
      return 'duty';
    case 'app_bound_org':
      return 'app_bound_org';
    default:
      return 'direct';
  }
}

function buildSource(grant, via) {
  const source = {
    subjectType: grant.subjectType,
    subjectId: grant.subjectId || '',
    via,
  };
  if (grant.subjectName) source.subjectName = grant.subjectName;
  if (grant.includeDescendants) source.includeDescendants = true;
  if (grant.managementScope !== undefined && grant.managementScope !== null) {
    source.managementScope = grant.managementScope;
  }
  return source;
}

/**
 * 给定已命中的 grant 与依赖图，组装最终 items。
 */
function assembleEffective({
  matchedSourcesByKey,
  scopeIndex,
  dependencyMap,
  appBoundOrgCodes,
}) {
  const matched = new Map();
  const ensure = (key) => {
    if (!scopeIndex.has(key)) return null;
    if (!matched.has(key)) {
      matched.set(key, { meta: scopeIndex.get(key), sources: [] });
    }
    return matched.get(key);
  };
  const addSource = (key, source) => {
    const entry = ensure(key);
    if (!entry) return;
    const signature = JSON.stringify([
      source.subjectType,
      source.subjectId || '',
      source.via,
      source.viaScope ? `${source.viaScope.scopeType}:${source.viaScope.scopeCode}` : '',
    ]);
    if (!entry.signatures) entry.signatures = new Set();
    if (entry.signatures.has(signature)) return;
    entry.signatures.add(signature);
    entry.sources.push(source);
  };

  for (const [key, sources] of matchedSourcesByKey.entries()) {
    for (const source of sources) addSource(key, source);
  }

  // 依赖闭包：只从“直接命中”的权限项出发；依赖不会反向再触发依赖之外的东西（图本身无环校验）
  const staticKeys = [...matched.keys()];
  for (const startKey of staticKeys) {
    const entry = matched.get(startKey);
    if (!entry) continue;
    const originSources = [...entry.sources];
    if (!originSources.length) continue;
    const expansions = expandDependencyClosure([startKey], dependencyMap, { maxDepth: 3 });
    for (const expansion of expansions) {
      const meta = scopeIndex.get(expansion.key);
      if (!meta) continue; // 依赖目标未启用 → 不生效（fail closed）
      for (const origin of originSources) {
        if (origin.via === 'app_bound_org') continue;
        addSource(expansion.key, {
          ...origin,
          via: 'dependency',
          viaScope: {
            scopeType: expansion.viaScope.scopeType,
            scopeCode: expansion.viaScope.scopeCode,
          },
        });
      }
    }
  }

  // app_bound_org：仅 BUSINESS_API，且必须存在对应的 app_bound_org grant（可单独取消）
  for (const code of appBoundOrgCodes || []) {
    const key = scopeKey('BUSINESS_API', code);
    const meta = scopeIndex.get(key);
    if (!meta) continue;
    addSource(key, {
      subjectType: 'app_bound_org',
      subjectId: '',
      via: 'app_bound_org',
    });
  }

  const items = [];
  for (const [key, entry] of matched.entries()) {
    const { meta, sources } = entry;
    const direct = sources.some((s) => s.via !== 'dependency' && s.via !== 'app_bound_org');
    const conditional = sources.some((s) => s.via === 'app_bound_org');
    items.push({
      scopeType: meta.scopeType,
      scopeCode: meta.scopeCode,
      domain: meta.domain,
      direct,
      conditional,
      sources,
    });
  }
  // 按 scopeIndex 顺序输出（与目录顺序一致、结果稳定）
  const order = new Map([...scopeIndex.keys()].map((key, index) => [key, index]));
  items.sort((a, b) => {
    const ao = order.get(scopeKey(a.scopeType, a.scopeCode)) ?? Number.MAX_SAFE_INTEGER;
    const bo = order.get(scopeKey(b.scopeType, b.scopeCode)) ?? Number.MAX_SAFE_INTEGER;
    return ao - bo;
  });
  const codes = new Set(items.map((item) => item.scopeCode));
  return { codes, items };
}

function allStaticItems({ scopeIndex, superAdminSource }) {
  const items = [];
  for (const meta of scopeIndex.values()) {
    items.push({
      scopeType: meta.scopeType,
      scopeCode: meta.scopeCode,
      domain: meta.domain,
      direct: true,
      conditional: false,
      sources: [superAdminSource],
    });
  }
  return items;
}

function userGrantMatches(grant, ctx, scopeMeta) {
  switch (grant.subjectType) {
    case 'all_users':
      // 管理台能力禁用 all_users；写入侧已拦截，这里再兜底
      return !scopeMeta.adminCapability;
    case 'user':
      return String(grant.subjectId) === String(ctx.userId);
    case 'role':
      return ctx.roleIdSet.has(String(grant.subjectId));
    case 'department': {
      const departmentId = ctx.departmentId ? String(ctx.departmentId) : '';
      if (!departmentId) return false;
      if (!ctx.validDepartmentChain.has(departmentId)) return false;
      if (String(grant.subjectId) === departmentId) return true;
      return grant.includeDescendants === true && ctx.validDepartmentChain.has(String(grant.subjectId));
    }
    case 'duty':
      return Boolean(ctx.threeMemberEnabled && ctx.threeMemberRole && grant.subjectId === ctx.threeMemberRole);
    default:
      return false;
  }
}

/**
 * 计算用户有效权限。
 *
 * @param {object} input
 * @param {Array} input.grants 规范化 grant 行（subjectType/scopeType/...）
 * @param {Map} input.dependencyMap `TYPE:code` → 依赖列表
 * @param {Map} input.scopeIndex `TYPE:code` → scope meta（仅启用项）
 * @param {object} input.userContext
 * @param {string} input.userContext.userId
 * @param {boolean} input.userContext.active
 * @param {string[]|Set} input.userContext.roleIds 直接角色 + 有效组织继承角色
 * @param {string|null} input.userContext.departmentId
 * @param {string[]} input.userContext.validDepartmentChain 用户部门及其有效祖先（含自身；自身无效则为空）
 * @param {boolean} input.userContext.threeMemberEnabled
 * @param {string|null} input.userContext.threeMemberRole
 * @param {boolean} input.userContext.isDirectSuperAdmin
 * @param {string[]|Set} [input.appBoundOrgCodes] 已按可信应用上下文解析命中 app_bound_org 的业务 API code
 */
function resolveUserEffective({
  grants = [],
  dependencyMap = buildDependencyMap([]),
  scopeIndex = new Map(),
  userContext,
  appBoundOrgCodes = [],
}) {
  if (!userContext || userContext.active !== true) {
    return { superAdmin: false, codes: new Set(), items: [] };
  }
  const ctx = {
    userId: userContext.userId ? String(userContext.userId) : '',
    roleIdSet: normalizeIdSet(userContext.roleIds),
    departmentId: userContext.departmentId ? String(userContext.departmentId) : null,
    validDepartmentChain: normalizeIdSet(userContext.validDepartmentChain),
    threeMemberEnabled: Boolean(userContext.threeMemberEnabled),
    threeMemberRole: userContext.threeMemberRole || null,
  };

  if (userContext.isDirectSuperAdmin === true) {
    const items = allStaticItems({
      scopeIndex,
      superAdminSource: { subjectType: 'super_admin', subjectId: ctx.userId, via: 'direct' },
    });
    return {
      superAdmin: true,
      codes: new Set(items.map((item) => item.scopeCode)),
      items,
    };
  }

  const matchedSourcesByKey = new Map();
  for (const grant of grants) {
    if (!grant || grant.subjectType === 'app_bound_org') continue;
    const key = scopeKey(grant.scopeType, grant.scopeCode);
    const meta = scopeIndex.get(key);
    if (!meta) continue; // 权限项不存在/未启用 → 不生效
    if (!userGrantMatches(grant, ctx, meta)) continue;
    if (!matchedSourcesByKey.has(key)) matchedSourcesByKey.set(key, []);
    matchedSourcesByKey.get(key).push(buildSource(grant, viaForSubjectType(grant.subjectType)));
  }

  const result = assembleEffective({
    matchedSourcesByKey,
    scopeIndex,
    dependencyMap,
    appBoundOrgCodes,
  });
  return { superAdmin: false, codes: result.codes, items: result.items };
}

/**
 * 计算角色有效权限（直接开通给该角色的 scope + 依赖生效；不包含 all_users / duty 等来源）。
 * `SUPER_ADMIN` 角色返回全部静态 scope 并标记 superAdmin。
 */
function resolveRoleEffective({
  roleId,
  roleCode,
  grants = [],
  dependencyMap = buildDependencyMap([]),
  scopeIndex = new Map(),
}) {
  const id = roleId ? String(roleId) : '';
  if (roleCode === 'SUPER_ADMIN') {
    const items = allStaticItems({
      scopeIndex,
      superAdminSource: { subjectType: 'super_admin', subjectId: id, via: 'direct' },
    });
    return { superAdmin: true, codes: new Set(items.map((item) => item.scopeCode)), items };
  }
  const result = resolveSubjectEffective({
    subjectType: 'role',
    subjectId: id,
    grants,
    dependencyMap,
    scopeIndex,
  });
  return { superAdmin: false, codes: result.codes, items: result.items };
}

/**
 * 计算“直接授予某个非用户主体”的有效权限（role / department），用于目标保护与角色视图：
 * 只匹配 subject_type/subject_id 命中的 grant，再展开依赖；不包含 all_users/duty 等旁路来源。
 */
function resolveSubjectEffective({
  subjectType,
  subjectId,
  grants = [],
  dependencyMap = buildDependencyMap([]),
  scopeIndex = new Map(),
}) {
  const id = subjectId ? String(subjectId) : '';
  const matchedSourcesByKey = new Map();
  for (const grant of grants) {
    if (!grant || grant.subjectType !== subjectType || String(grant.subjectId) !== id) continue;
    const key = scopeKey(grant.scopeType, grant.scopeCode);
    const meta = scopeIndex.get(key);
    if (!meta) continue;
    if (!matchedSourcesByKey.has(key)) matchedSourcesByKey.set(key, []);
    matchedSourcesByKey.get(key).push(buildSource(grant, viaForSubjectType(grant.subjectType)));
  }
  const result = assembleEffective({
    matchedSourcesByKey,
    scopeIndex,
    dependencyMap,
    appBoundOrgCodes: [],
  });
  return { codes: result.codes, items: result.items };
}

/**
 * 仅从 grant 行计算某主体在某个 scope 上的管理范围（不展开依赖）。
 * 供服务层在评估 source 管理范围时使用（依赖来源的管理范围继承自原始 grant）。
 */
function collectManagementScopesFromSources(sources, code) {
  const result = [];
  for (const source of sources || []) {
    if (source.scopeCode === code || source.targetCode === code) {
      result.push(source.managementScope !== undefined ? source.managementScope : null);
    }
  }
  return result;
}

module.exports = {
  viaForSubjectType,
  resolveUserEffective,
  resolveRoleEffective,
  resolveSubjectEffective,
  collectManagementScopesFromSources,
  userGrantMatches,
};
