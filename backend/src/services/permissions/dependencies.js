'use strict';

/**
 * 权限项依赖清单（唯一代码事实源）。
 *
 * 契约 §2 / 设计 3.4：
 * - 只有 MENU / BUTTON 声明依赖；依赖目标是 PLATFORM_API（含 user-only `console:*` 能力）；
 * - 依赖闭包只用于显式开通，不用于自动消化旧数据（迁移规则见设计 6.2.1）；
 * - 依赖清单随代码评审，运行时从 `eadaf.user_permission_dependencies` 读取；
 *   本文件同时被迁移 SQL / 回填脚本用于 seed（测试会校验 SQL 与本清单一致）。
 *
 * 映射原则：
 * - 菜单 → 页面实际需要的**读接口**（不挂写接口，避免“看得见菜单就拿到写权限”）；
 * - 操作按钮 → 对应写接口 + 同域 console 能力；
 * - 自定义业务菜单（ips / pcs / line_issue 等）不在此表，即无依赖；
 * - 旧 `application:create` / `application:edit` 保留基础能力定义，依赖对应 console 能力，
 *   但历史 role_permissions 不自动迁移为授权（见回填脚本 NON_AUTO_GRANT_CODES）。
 */

const PLATFORM_API = 'PLATFORM_API';

/** 菜单读接口映射 */
const MENU_DEPENDENCIES = {
  'member_org:manage': [
    'user:account:list',
    'user:account:get',
    'organization:department:list',
    'organization:department:get',
    'organization:department:tree',
    'organization:department:members',
    'authorization:role:list',
    'authorization:role:get',
  ],
  'business_data:manage': [
    'bizdata:entity:schema',
    'bizdata:entity:list',
    'bizdata:entity:get',
    'bizdata:entity:exists',
    'bizdata:enum:list',
    'bizdata:relation:list',
    'bizdata:scope:list',
    'bizdata:scope:exists',
    'bizdata:scope-doc:list',
    'bizdata:scope-doc:get',
    'bizdata:materialization:status',
    'bizdata:materialization:runs',
    'bizdata:materialization:table_schema',
    'bizdata:materialization:table_rows',
    'bizdata:connection:list',
    'bizdata:metrics:dashboard',
    'bizdata:metrics:list',
    'bizdata:metrics:get',
    'bizdata:metrics:value',
    'bizdata:collection:list',
    'bizdata:collection:get',
    'bizdata:data_standard:list',
    'bizdata:metadata:tables',
  ],
  'api_services:manage': [
    'bizdata:collection:list',
    'bizdata:collection:get',
    'automation:hook:list',
    'automation:hook:get',
    'automation:hook:runs',
    'automation:hook:event-types',
  ],
  'service_provider:manage': [
    'console:application:permission:read',
    'console:application:organization:read',
  ],
  'file_storage:manage': [
    'storage:bucket:list',
    'storage:object:list',
    'storage:object:download',
    'storage:object:preview',
    'storage:object:crop',
    'storage:object:dedup-check',
    'storage:object:tus-result',
  ],
  'ai_management:manage': [
    'ai:provider:list',
    'ai:model:list',
    'ai:skill:list',
    'ai:tool:list',
    'ai:request_log:list',
  ],
  'permissions:manage': [
    'console:authorization:permission_grant:read',
    'authorization:permission:list',
    'authorization:permission:get',
    'authorization:role:list',
    'authorization:role:get',
    'user:account:list',
    'user:account:get',
    'organization:department:list',
    'organization:department:tree',
  ],
  'system:manage': [
    'system:features:get',
    'system:backup:list',
    'system:operation_log:list',
    'system:operation_log:get',
    'system:health:get',
    'system:three_member_approval:list',
  ],
  'app_deployment:manage': [
    'system:app_deployment:status',
    'system:app_deployment:job_list',
    'system:app_deployment:job_get',
    'system:app_deployment:job_log',
    'system:app_deployment:job_stream',
  ],
  'three_member:manage': [
    'system:three_member_approval:list',
    'system:operation_log:list',
    'system:operation_log:get',
    'system:health:get',
  ],
};

/** 操作按钮 → 平台接口 / console 能力 */
const BUTTON_DEPENDENCIES = {
  // 成员
  'member:create': ['user:account:create'],
  'member:edit': ['user:account:update'],
  'member:delete': ['user:account:delete'],
  'member:assign_role': ['user:account:assign_roles'],
  // 权限
  'permission:create': ['authorization:permission:create'],
  'permission:edit': ['authorization:permission:update'],
  'permission:delete': ['authorization:permission:delete'],
  'permission:grant': [
    'console:authorization:permission_grant:read',
    'console:authorization:permission_grant:update',
  ],
  // 应用（基础能力 + 新增敏感能力）
  'application:create': ['console:application:create'],
  'application:edit': ['console:application:edit'],
  'application:delete': ['console:application:delete'],
  'application:credential:manage': ['console:application:credential'],
  'application:sso:manage': ['console:application:sso'],
  'application:role_binding:manage': ['console:application:role_binding'],
  'application:permission:read': ['console:application:permission:read'],
  'application:permission:update': ['console:application:permission:update'],
  'application:permission:import': ['console:application:permission:import'],
  'application:permission:export': ['console:application:permission:export'],
  'application:organization:read': ['console:application:organization:read'],
  'application:organization:manage': ['console:application:organization:manage'],
  'application:user_access:manage': ['console:application:user_access'],
  // 文件
  'storage:bucket:manage': [
    'storage:bucket:create',
    'storage:bucket:update',
    'storage:bucket:delete',
  ],
  'storage:browser:read': [
    'storage:object:list',
    'storage:object:download',
    'storage:object:preview',
    'storage:object:crop',
    'storage:object:dedup-check',
    'storage:object:tus-result',
  ],
  // 业务数据
  'bizdata:entity:create': ['bizdata:entity:create'],
  'bizdata:entity:edit': ['bizdata:entity:update', 'bizdata:entity:save_fields'],
  'bizdata:entity:delete': ['bizdata:entity:delete'],
  'bizdata:materialize:execute': [
    'bizdata:materialization:preview',
    'bizdata:materialization:execute',
  ],
  'business_data:metrics:view': [
    'bizdata:metrics:list',
    'bizdata:metrics:get',
    'bizdata:metrics:value',
    'bizdata:metrics:dashboard',
  ],
  'business_data:metrics:manage': [
    'bizdata:metrics:create',
    'bizdata:metrics:update',
    'bizdata:metrics:delete',
  ],
  'business_data:metrics:execute': ['bizdata:metrics:execute'],
  'business_data:data_standards:manage': [
    'bizdata:data_standard:list',
    'bizdata:data_standard:create',
    'bizdata:metadata:tables',
    'bizdata:metadata:upsert_table',
  ],
  'business_data:metadata:manage': [
    'bizdata:metadata:tables',
    'bizdata:metadata:upsert_table',
  ],
  'business_data:collection_pipeline:read': [
    'bizdata:collection:list',
    'bizdata:collection:get',
  ],
  'business_data:collection_pipeline:manage': [
    'bizdata:collection:create',
    'bizdata:collection:update',
    'bizdata:collection:delete',
    'bizdata:collection:publish',
  ],
  // 系统设置（新 console 体系下仍由系统设置页面使用；旧写接口归 L1）
  'system:settings:manage': ['system:features:get', 'system:features:update'],
  // API 服务（管理接口不在 builtin catalog 中，无平台接口依赖）
  'apiservice:create': [],
  'apiservice:edit': [],
  'apiservice:publish': [],
  // AI 管理
  'aibase:provider:manage': [
    'ai:provider:list',
    'ai:provider:get',
    'ai:provider:create',
    'ai:provider:update',
    'ai:provider:delete',
  ],
  'aibase:model:manage': [
    'ai:model:list',
    'ai:model:get',
    'ai:model:create',
    'ai:model:update',
    'ai:model:delete',
  ],
  'aibase:tool:manage': ['ai:tool:list', 'ai:tool:create'],
  'aibase:skill:manage': ['ai:skill:list', 'ai:skill:create'],
};

function dependencyKey(scopeType, scopeCode) {
  return `${scopeType}:${scopeCode}`;
}

/** 展开为 `user_permission_dependencies` 行（迁移 SQL / 回填 seed 用） */
function listDependencyRows() {
  const rows = [];
  for (const [scopeCode, requiredCodes] of Object.entries(MENU_DEPENDENCIES)) {
    for (const code of requiredCodes) {
      rows.push({
        scopeType: 'MENU',
        scopeCode,
        requiredScopeType: PLATFORM_API,
        requiredScopeCode: code,
      });
    }
  }
  for (const [scopeCode, requiredCodes] of Object.entries(BUTTON_DEPENDENCIES)) {
    for (const code of requiredCodes) {
      rows.push({
        scopeType: 'BUTTON',
        scopeCode,
        requiredScopeType: PLATFORM_API,
        requiredScopeCode: code,
      });
    }
  }
  return rows;
}

/**
 * 由 DB 行（或 listDependencyRows）构建依赖图：
 * Map<`${scopeType}:${scopeCode}`, Array<{scopeType, scopeCode}>>。
 */
function buildDependencyMap(rows = []) {
  const map = new Map();
  for (const row of rows) {
    const scopeType = row.scopeType || row.scope_type;
    const scopeCode = row.scopeCode || row.scope_code;
    const requiredScopeType = row.requiredScopeType || row.required_scope_type;
    const requiredScopeCode = row.requiredScopeCode || row.required_scope_code;
    if (!scopeType || !scopeCode || !requiredScopeType || !requiredScopeCode) continue;
    const key = dependencyKey(scopeType, scopeCode);
    if (!map.has(key)) map.set(key, []);
    const list = map.get(key);
    if (!list.some((d) => d.scopeType === requiredScopeType && d.scopeCode === requiredScopeCode)) {
      list.push({ scopeType: requiredScopeType, scopeCode: requiredScopeCode });
    }
  }
  return map;
}

function parseScopeKey(key) {
  const idx = String(key || '').indexOf(':');
  if (idx <= 0) return null;
  return { scopeType: key.slice(0, idx), scopeCode: key.slice(idx + 1) };
}

/**
 * 依赖闭包展开（纯函数）。
 *
 * @param {string[]} startKeys 已命中的权限项 key（`TYPE:code`）
 * @param {Map<string, Array<{scopeType:string, scopeCode:string}>>} depMap
 * @param {{ maxDepth?: number }} [options] 最大依赖层数，默认 3
 * @returns {Array<{key:string, scopeType:string, scopeCode:string, viaScope:{scopeType:string, scopeCode:string}, depth:number}>}
 */
function expandDependencyClosure(startKeys, depMap, { maxDepth = 3 } = {}) {
  const results = [];
  if (!depMap || typeof depMap.get !== 'function') return results;
  const limit = Math.max(1, Number(maxDepth) || 3);

  for (const startKey of startKeys || []) {
    const start = parseScopeKey(startKey);
    if (!start) continue;
    const visited = new Set([startKey]);
    const queue = [{ scopeType: start.scopeType, scopeCode: start.scopeCode, depth: 0 }];
    while (queue.length) {
      const parent = queue.shift();
      const parentKey = dependencyKey(parent.scopeType, parent.scopeCode);
      const deps = depMap.get(parentKey) || [];
      for (const dep of deps) {
        const childKey = dependencyKey(dep.scopeType, dep.scopeCode);
        if (visited.has(childKey)) continue; // 防循环 / 去重
        visited.add(childKey);
        const depth = parent.depth + 1;
        results.push({
          key: childKey,
          scopeType: dep.scopeType,
          scopeCode: dep.scopeCode,
          viaScope: { scopeType: parent.scopeType, scopeCode: parent.scopeCode },
          depth,
        });
        if (depth < limit && (depMap.get(childKey) || []).length) {
          queue.push({ scopeType: dep.scopeType, scopeCode: dep.scopeCode, depth });
        }
      }
    }
  }
  return results;
}

module.exports = {
  PLATFORM_API,
  MENU_DEPENDENCIES,
  BUTTON_DEPENDENCIES,
  dependencyKey,
  listDependencyRows,
  buildDependencyMap,
  expandDependencyClosure,
};
