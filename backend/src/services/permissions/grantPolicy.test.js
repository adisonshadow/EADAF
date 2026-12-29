'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeManagementScope,
  managementScopeKey,
  managementScopeEquals,
  aggregateManagementScopes,
  aggregateToScopeObject,
  isManagementScopeSubset,
  isSubjectWithinOrgScope,
  isCategoryAllowed,
  normalizeSourceInput,
  canonicalGrantKey,
  requiredScopeCodesForGrant,
  isScopeWithinCodes,
  isTargetWithinActor,
  resolveAppBoundOrgHitCodes,
  normalizeGrantRow,
} = require('./grantPolicy');
const { buildDependencyMap, listDependencyRows } = require('./dependencies');

test('normalizeManagementScope：缺键=全部、空对象=null、数组去重排序、非法字段报 400', () => {
  assert.equal(normalizeManagementScope(null), null);
  assert.equal(normalizeManagementScope(undefined), null);
  assert.equal(normalizeManagementScope({}), null);
  assert.deepEqual(normalizeManagementScope({ appIds: ['b', 'a', 'a'] }), { appIds: ['a', 'b'] });
  assert.deepEqual(normalizeManagementScope({ orgIds: [] }), { orgIds: [] });
  assert.deepEqual(
    normalizeManagementScope({
      appPermissionCeiling: [
        { scopeType: 'business_api', scopeCode: 'svc:a' },
        'PLATFORM_API:user:account:list',
        'svc:b',
      ],
    }),
    {
      appPermissionCeiling: [
        { scopeType: 'BUSINESS_API', scopeCode: 'svc:a' },
        { scopeType: 'BUSINESS_API', scopeCode: 'svc:b' },
        { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
      ],
    },
  );
  assert.deepEqual(
    normalizeManagementScope({ permissionCategories: ['MENU', 'bizdata', 'MENU'] }),
    { permissionCategories: ['MENU', 'bizdata'] },
  );
  assert.throws(() => normalizeManagementScope({ appIds: 'a' }), (error) => error.status === 400);
  assert.throws(() => normalizeManagementScope({ unknownKey: [] }), (error) => error.status === 400);
  assert.throws(() => normalizeManagementScope({ appIds: 'not-array' }), (error) => error.status === 400);
  assert.equal(managementScopeKey({ appIds: ['b', 'a'] }), managementScopeKey({ appIds: ['a', 'b'] }));
  assert.equal(managementScopeEquals({ appIds: ['a'] }, { appIds: ['a'] }), true);
  assert.equal(managementScopeEquals({ appIds: ['a'] }, { appIds: ['b'] }), false);
  assert.equal(managementScopeEquals(null, {}), true);
});

test('aggregateManagementScopes：多来源并集；任一来源无范围=全部；无来源=fail closed', () => {
  const none = aggregateManagementScopes([]);
  assert.equal(none.granted, false);
  assert.equal(none.unrestricted, false);
  assert.deepEqual(none.appIds, []);
  assert.deepEqual(none.orgIds, []);

  const unrestricted = aggregateManagementScopes([null, { appIds: ['A'] }]);
  assert.equal(unrestricted.granted, true);
  assert.equal(unrestricted.unrestricted, true);
  assert.equal(unrestricted.appIds, null);
  assert.equal(unrestricted.orgIds, null);
  assert.equal(unrestricted.permissionCategories, null);

  const merged = aggregateManagementScopes([
    { appIds: ['A'], orgIds: ['D1'], permissionCategories: ['MENU'] },
    { appIds: ['B'], orgIds: ['D2'], permissionCategories: ['BUTTON'] },
  ]);
  assert.equal(merged.unrestricted, false);
  assert.deepEqual(merged.appIds, ['A', 'B']);
  assert.deepEqual(merged.orgIds, ['D1', 'D2']);
  assert.deepEqual(merged.permissionCategories, ['BUTTON', 'MENU']);
  assert.equal(merged.appPermissionCeiling, null, '有来源未设置该维度 → 该维度不受限');
  assert.deepEqual(aggregateToScopeObject(merged), {
    appIds: ['A', 'B'],
    orgIds: ['D1', 'D2'],
    permissionCategories: ['BUTTON', 'MENU'],
  });
  assert.equal(aggregateToScopeObject(unrestricted), null);

  // 任一来源缺少某维度 → 该维度不受限（并集语义：不能把其他来源的限制强加给未限制的来源）
  const partial = aggregateManagementScopes([
    { appIds: ['A'] },
    { appIds: ['B'], orgIds: ['D1'] },
    { permissionCategories: ['MENU'] },
  ]);
  assert.equal(partial.appIds, null);
  assert.equal(partial.orgIds, null);
  assert.equal(partial.permissionCategories, null);
});

test('isManagementScopeSubset：子集判定（appIds / ceiling / orgIds 子树 / categories）', () => {
  assert.equal(isManagementScopeSubset(null, null), true);
  assert.equal(isManagementScopeSubset({ appIds: ['A'] }, null), true);
  assert.equal(isManagementScopeSubset(null, { appIds: ['A'] }), false);
  assert.equal(isManagementScopeSubset({ appIds: ['A'] }, { appIds: ['A', 'B'] }), true);
  assert.equal(isManagementScopeSubset({ appIds: ['C'] }, { appIds: ['A', 'B'] }), false);
  assert.equal(isManagementScopeSubset({}, { appIds: ['A'] }), false, '子范围未限制 appIds 而父范围受限 → 不允许');

  assert.equal(
    isManagementScopeSubset(
      { appPermissionCeiling: [{ scopeType: 'BUSINESS_API', scopeCode: 'svc:a' }] },
      { appPermissionCeiling: [{ scopeType: 'BUSINESS_API', scopeCode: 'svc:a' }, { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' }] },
    ),
    true,
  );
  assert.equal(
    isManagementScopeSubset(
      { appPermissionCeiling: ['PLATFORM_API:user:account:list'] },
      { appPermissionCeiling: ['BUSINESS_API:svc:a'] },
    ),
    false,
  );

  const orgAncestors = new Map([['d1', []], ['d2', ['d1']], ['d3', ['d2', 'd1']]]);
  assert.equal(isManagementScopeSubset({ orgIds: ['d2'] }, { orgIds: ['d1'] }, { orgAncestors }), true);
  assert.equal(isManagementScopeSubset({ orgIds: ['d3'] }, { orgIds: ['d2'] }, { orgAncestors }), true);
  assert.equal(isManagementScopeSubset({ orgIds: ['d1'] }, { orgIds: ['d2'] }, { orgAncestors }), false);
  assert.equal(isManagementScopeSubset({ orgIds: ['d2'] }, { orgIds: ['d1'] }), false, '无祖先映射时只做 ID 包含');
  assert.equal(isManagementScopeSubset({ orgIds: [] }, { orgIds: ['d1'] }, { orgAncestors }), true);
  assert.equal(isManagementScopeSubset({ orgIds: ['d1'] }, { orgIds: [] }), false);

  assert.equal(isManagementScopeSubset({ permissionCategories: ['MENU'] }, { permissionCategories: ['MENU', 'BUTTON'] }), true);
  assert.equal(isManagementScopeSubset({ permissionCategories: ['PLATFORM_API'] }, { permissionCategories: ['MENU'] }), false);
});

test('isSubjectWithinOrgScope：未设置 orgIds=全部；受限时角色/职责/全员/随应用一律拒绝', () => {
  const orgAncestors = new Map([['d1', []], ['d2', ['d1']]]);
  assert.equal(isSubjectWithinOrgScope({ subjectType: 'role', subjectId: 'r1', orgIds: null }), true);
  assert.equal(isSubjectWithinOrgScope({ subjectType: 'department', subjectId: 'd2', orgIds: ['d1'], orgAncestors }), true);
  assert.equal(isSubjectWithinOrgScope({ subjectType: 'department', subjectId: 'd9', orgIds: ['d1'], orgAncestors }), false);
  assert.equal(
    isSubjectWithinOrgScope({ subjectType: 'user', subjectId: 'u1', userDepartmentId: 'd2', orgIds: ['d1'], orgAncestors }),
    true,
  );
  assert.equal(
    isSubjectWithinOrgScope({ subjectType: 'user', subjectId: 'u1', userDepartmentId: 'd9', orgIds: ['d1'], orgAncestors }),
    false,
  );
  assert.equal(isSubjectWithinOrgScope({ subjectType: 'role', subjectId: 'r1', orgIds: ['d1'], orgAncestors }), false);
  assert.equal(isSubjectWithinOrgScope({ subjectType: 'duty', subjectId: 'system_admin', orgIds: ['d1'], orgAncestors }), false);
  assert.equal(isSubjectWithinOrgScope({ subjectType: 'all_users', subjectId: '', orgIds: ['d1'], orgAncestors }), false);
  assert.equal(isSubjectWithinOrgScope({ subjectType: 'app_bound_org', subjectId: '', orgIds: ['d1'], orgAncestors }), false);
});

test('isCategoryAllowed：scopeType / 域 / code 前缀；未设置为全部', () => {
  assert.equal(isCategoryAllowed({ scopeType: 'MENU', scopeCode: 'member_org:manage', categories: null }), true);
  assert.equal(isCategoryAllowed({ scopeType: 'MENU', scopeCode: 'member_org:manage', categories: ['MENU'] }), true);
  assert.equal(isCategoryAllowed({ scopeType: 'MENU', scopeCode: 'member_org:manage', categories: ['BUTTON'] }), false);
  assert.equal(isCategoryAllowed({ scopeType: 'PLATFORM_API', scopeCode: 'user:account:list', domain: 'user', categories: ['user'] }), true);
  assert.equal(isCategoryAllowed({ scopeType: 'PLATFORM_API', scopeCode: 'bizdata:entity:list', domain: 'bizdata', categories: ['bizdata'] }), true);
  assert.equal(isCategoryAllowed({ scopeType: 'BUTTON', scopeCode: 'application:permission:update', categories: ['application'] }), true);
  assert.equal(isCategoryAllowed({ scopeType: 'BUSINESS_API', scopeCode: 'svc:orders', domain: 'sales', categories: ['sales'] }), true);
  assert.equal(isCategoryAllowed({ scopeType: 'BUSINESS_API', scopeCode: 'svc:orders', domain: 'sales', categories: ['MENU'] }), false);
  assert.equal(isCategoryAllowed({ scopeType: 'MENU', scopeCode: 'x:y', categories: [] }), false);
});

test('normalizeSourceInput：adminCapability 禁 all_users；app_bound_org 仅业务 API；includeDescendants 仅组织', () => {
  const allUsers = normalizeSourceInput({ subjectType: 'all_users' }, {
    scopeType: 'PLATFORM_API', scopeCode: 'bizdata:entity:list', adminCapability: false,
  });
  assert.deepEqual(allUsers, { subjectType: 'all_users', subjectId: '', includeDescendants: false, managementScope: null });

  assert.throws(
    () => normalizeSourceInput({ subjectType: 'all_users' }, {
      scopeType: 'PLATFORM_API', scopeCode: 'console:application:permission:read', adminCapability: true,
    }),
    (error) => error.status === 403 && error.error_code === 'ALL_USERS_FORBIDDEN_FOR_ADMIN_CAPABILITY',
  );

  assert.throws(
    () => normalizeSourceInput({ subjectType: 'app_bound_org' }, {
      scopeType: 'PLATFORM_API', scopeCode: 'bizdata:entity:list', adminCapability: false,
    }),
    (error) => error.status === 400,
  );
  const appBound = normalizeSourceInput({ subjectType: 'app_bound_org' }, {
    scopeType: 'BUSINESS_API', scopeCode: 'svc:a', adminCapability: false,
  });
  assert.equal(appBound.subjectType, 'app_bound_org');

  assert.throws(
    () => normalizeSourceInput({ subjectType: 'role', subjectId: '' }, {
      scopeType: 'MENU', scopeCode: 'x', adminCapability: false,
    }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => normalizeSourceInput({ subjectType: 'role', subjectId: 'r1', includeDescendants: true }, {
      scopeType: 'MENU', scopeCode: 'x', adminCapability: false,
    }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => normalizeSourceInput({ subjectType: 'duty', subjectId: 'not_a_duty' }, {
      scopeType: 'MENU', scopeCode: 'x', adminCapability: false,
    }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => normalizeSourceInput({ subjectType: 'role', subjectId: 'r1', managementScope: { appIds: ['a'] } }, {
      scopeType: 'MENU', scopeCode: 'x', adminCapability: false,
    }),
    (error) => error.status === 400,
  );
  const scoped = normalizeSourceInput({
    subjectType: 'role',
    subjectId: 'r1',
    managementScope: { appIds: ['a'], permissionCategories: ['MENU'] },
  }, { scopeType: 'BUTTON', scopeCode: 'permission:grant', adminCapability: true });
  assert.deepEqual(scoped.managementScope, { appIds: ['a'], permissionCategories: ['MENU'] });
  const dept = normalizeSourceInput({ subjectType: 'department', subjectId: 'd1', includeDescendants: true }, {
    scopeType: 'MENU', scopeCode: 'x', adminCapability: false,
  });
  assert.equal(dept.includeDescendants, true);
});

test('授权上限：scope 自身 + 依赖闭包（含 console:*）必须全部在操作者有效权限内', () => {
  const depMap = buildDependencyMap(listDependencyRows());
  const required = requiredScopeCodesForGrant('BUTTON', 'permission:grant', depMap);
  assert.ok(required.has('BUTTON:permission:grant'));
  assert.ok(required.has('PLATFORM_API:console:authorization:permission_grant:read'));
  assert.ok(required.has('PLATFORM_API:console:authorization:permission_grant:update'));

  const actorAll = new Set(required);
  assert.equal(isScopeWithinCodes({ scopeType: 'BUTTON', scopeCode: 'permission:grant', actorCodes: actorAll, dependencyMap: depMap }), true);

  const actorMissingDep = new Set([...required].filter((key) => key !== 'PLATFORM_API:console:authorization:permission_grant:update'));
  assert.equal(
    isScopeWithinCodes({ scopeType: 'BUTTON', scopeCode: 'permission:grant', actorCodes: actorMissingDep, dependencyMap: depMap }),
    false,
  );

  const actorMissingSelf = new Set([...required].filter((key) => key !== 'BUTTON:permission:grant'));
  assert.equal(
    isScopeWithinCodes({ scopeType: 'BUTTON', scopeCode: 'permission:grant', actorCodes: actorMissingSelf, dependencyMap: depMap }),
    false,
  );

  // 同 code 不同 scopeType 不能互相顶替
  const typedOnly = new Set(['PLATFORM_API:bizdata:entity:create']);
  assert.equal(
    isScopeWithinCodes({ scopeType: 'BUTTON', scopeCode: 'bizdata:entity:create', actorCodes: typedOnly, dependencyMap: depMap }),
    false,
  );
});

test('目标保护：目标有效权限（含依赖）必须全部落在操作者有效权限内', () => {
  const actor = new Set(['MENU:member_org:manage', 'PLATFORM_API:user:account:list', 'PLATFORM_API:user:account:get']);
  assert.equal(isTargetWithinActor({ targetCodes: ['MENU:member_org:manage', 'PLATFORM_API:user:account:list'], actorCodes: actor }), true);
  assert.equal(isTargetWithinActor({ targetCodes: ['MENU:member_org:manage', 'PLATFORM_API:user:account:create'], actorCodes: actor }), false);
  assert.equal(isTargetWithinActor({ targetCodes: [], actorCodes: actor }), true);
  assert.equal(isTargetWithinActor({ targetCodes: ['MENU:x'], actorCodes: new Set() }), false);
});

test('app_bound_org 命中条件（纯函数）：应用可用 + 应用权限包含 + 组织放行', () => {
  const grantCodes = ['svc:a', 'svc:b', 'svc:c'];
  assert.deepEqual(
    resolveAppBoundOrgHitCodes({
      grantCodes,
      applicationPermissionCodes: ['svc:a', 'svc:c'],
      applicationUsable: true,
      orgAccessAllowed: true,
    }),
    ['svc:a', 'svc:c'],
  );
  assert.deepEqual(
    resolveAppBoundOrgHitCodes({ grantCodes, applicationPermissionCodes: ['svc:a'], applicationUsable: false, orgAccessAllowed: true }),
    [],
  );
  assert.deepEqual(
    resolveAppBoundOrgHitCodes({ grantCodes, applicationPermissionCodes: ['svc:a'], applicationUsable: true, orgAccessAllowed: false }),
    [],
  );
  assert.deepEqual(
    resolveAppBoundOrgHitCodes({ grantCodes, applicationPermissionCodes: [], applicationUsable: true, orgAccessAllowed: true }),
    [],
  );
  assert.deepEqual(
    resolveAppBoundOrgHitCodes({ grantCodes: [], applicationPermissionCodes: ['svc:a'] }),
    [],
  );
});

test('canonicalGrantKey / normalizeGrantRow：管理范围参与唯一键', () => {
  const base = {
    scopeType: 'BUTTON', scopeCode: 'permission:grant', subjectType: 'role', subjectId: 'r1',
    includeDescendants: false, managementScope: null,
  };
  assert.equal(
    canonicalGrantKey(base),
    canonicalGrantKey({ scope_type: 'BUTTON', scope_code: 'permission:grant', subject_type: 'role', subject_id: 'r1' }),
  );
  assert.notEqual(
    canonicalGrantKey(base),
    canonicalGrantKey({ ...base, managementScope: { appIds: ['a'] } }),
  );
  assert.notEqual(
    canonicalGrantKey(base),
    canonicalGrantKey({ ...base, includeDescendants: true }),
  );
  assert.equal(
    canonicalGrantKey({ ...base, managementScope: { appIds: ['b', 'a'] } }),
    canonicalGrantKey({ ...base, managementScope: { appIds: ['a', 'b'] } }),
  );
  const row = normalizeGrantRow({
    id: 'g1', scope_type: 'MENU', scope_code: 'permissions:manage', subject_type: 'duty',
    subject_id: 'system_admin', include_descendants: false, management_scope: null,
  });
  assert.equal(row.scopeType, 'MENU');
  assert.equal(row.subjectType, 'duty');
  assert.equal(row.includeDescendants, false);
  assert.equal(row.managementScope, null);
});
