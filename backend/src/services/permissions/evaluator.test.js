'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scopeKey } = require('./scopeCatalog');
const { buildDependencyMap } = require('./dependencies');
const { resolveUserEffective, resolveRoleEffective, resolveSubjectEffective } = require('./evaluator');

const SCOPE_DEFS = [
  ['MENU', 'member_org:manage', true],
  ['MENU', 'custom:menu', false],
  ['BUTTON', 'member:create', true],
  ['BUTTON', 'public:action', false],
  ['BUTTON', 'dept:action', false],
  ['BUTTON', 'dept:exact', false],
  ['BUTTON', 'other:action', false],
  ['BUTTON', 'duty:auditor:only', false],
  ['PLATFORM_API', 'user:account:list', false],
  ['PLATFORM_API', 'user:account:create', false],
  ['PLATFORM_API', 'console:authorization:permission_grant:read', true],
  ['BUSINESS_API', 'svc:a', false],
  ['BUSINESS_API', 'svc:b', false],
];

function makeIndex(defs = SCOPE_DEFS) {
  const index = new Map();
  for (const [scopeType, scopeCode, adminCapability] of defs) {
    index.set(scopeKey(scopeType, scopeCode), {
      scopeType,
      scopeCode,
      adminCapability: Boolean(adminCapability),
      domain: scopeCode.split(':')[0],
      status: 'ACTIVE',
    });
  }
  return index;
}

const DEP_MAP = buildDependencyMap([
  { scopeType: 'MENU', scopeCode: 'member_org:manage', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'user:account:list' },
  { scopeType: 'MENU', scopeCode: 'member_org:manage', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'console:authorization:permission_grant:read' },
  { scopeType: 'BUTTON', scopeCode: 'member:create', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'user:account:create' },
]);

function grant(scopeType, scopeCode, subjectType, subjectId = '', extra = {}) {
  return {
    scopeType,
    scopeCode,
    subjectType,
    subjectId,
    includeDescendants: false,
    managementScope: null,
    ...extra,
  };
}

function userContext(overrides = {}) {
  return {
    userId: 'u1',
    active: true,
    roleIds: ['r1', 'r2'],
    departmentId: 'd2',
    validDepartmentChain: ['d2', 'd1'],
    threeMemberEnabled: true,
    threeMemberRole: 'system_admin',
    isDirectSuperAdmin: false,
    ...overrides,
  };
}

function run(grants, ctxOverrides = {}, extra = {}) {
  return resolveUserEffective({
    grants,
    dependencyMap: DEP_MAP,
    scopeIndex: makeIndex(),
    userContext: userContext(ctxOverrides),
    ...extra,
  });
}

function itemOf(result, scopeType, scopeCode) {
  return result.items.find((item) => item.scopeType === scopeType && item.scopeCode === scopeCode);
}

test('来源并集：all_users / user / role / department / duty 任一命中即生效', () => {
  const grants = [
    grant('BUTTON', 'public:action', 'all_users'),
    grant('MENU', 'custom:menu', 'user', 'u1'),
    grant('BUTTON', 'member:create', 'role', 'r2'),
    grant('BUTTON', 'dept:action', 'department', 'd1', { includeDescendants: true }),
    grant('BUTTON', 'dept:exact', 'department', 'd2'),
    grant('MENU', 'member_org:manage', 'duty', 'system_admin'),
    // 不命中的来源
    grant('MENU', 'custom:menu', 'role', 'r9'),
    grant('BUTTON', 'other:action', 'department', 'd3', { includeDescendants: true }),
    grant('BUTTON', 'duty:auditor:only', 'duty', 'auditor'),
    grant('BUTTON', 'other:action', 'user', 'u9'),
    // adminCapability 上的 all_users 在读取侧也被忽略
    grant('MENU', 'member_org:manage', 'all_users'),
  ];
  const result = run(grants);
  assert.equal(result.superAdmin, false);

  const publicAction = itemOf(result, 'BUTTON', 'public:action');
  assert.ok(publicAction);
  assert.equal(publicAction.direct, true);
  assert.deepEqual(publicAction.sources.map((s) => s.via), ['all_users']);
  assert.equal(publicAction.sources[0].subjectType, 'all_users');

  const customMenu = itemOf(result, 'MENU', 'custom:menu');
  assert.ok(customMenu);
  assert.equal(customMenu.sources.length, 1);
  assert.equal(customMenu.sources[0].via, 'direct');
  assert.equal(customMenu.sources[0].subjectType, 'user');
  assert.equal(customMenu.sources[0].subjectId, 'u1');

  const memberCreate = itemOf(result, 'BUTTON', 'member:create');
  assert.ok(memberCreate);
  assert.equal(memberCreate.sources.length, 1);
  assert.equal(memberCreate.sources[0].via, 'role');
  assert.equal(memberCreate.sources[0].subjectId, 'r2');

  const deptAction = itemOf(result, 'BUTTON', 'dept:action');
  assert.ok(deptAction, '部门祖先 + includeDescendants 命中');
  assert.equal(deptAction.sources[0].via, 'department');
  assert.equal(deptAction.sources[0].subjectId, 'd1');
  assert.equal(deptAction.sources[0].includeDescendants, true);

  const deptExact = itemOf(result, 'BUTTON', 'dept:exact');
  assert.ok(deptExact, '仅直属组织（includeDescendants=false）命中');
  assert.equal(deptExact.sources[0].subjectId, 'd2');

  assert.equal(itemOf(result, 'BUTTON', 'other:action'), undefined);
  assert.equal(itemOf(result, 'BUTTON', 'duty:auditor:only'), undefined);

  const menu = itemOf(result, 'MENU', 'member_org:manage');
  assert.ok(menu);
  assert.equal(menu.sources.length, 1, 'adminCapability 忽略 all_users');
  assert.equal(menu.sources[0].via, 'duty');
  assert.equal(menu.sources[0].subjectId, 'system_admin');
});

test('部门来源：组织失效/不存在于有效链时不命中；非祖先部门不命中', () => {
  const grants = [
    grant('BUTTON', 'dept:action', 'department', 'd1', { includeDescendants: true }),
    grant('BUTTON', 'dept:exact', 'department', 'd2'),
  ];
  const invalid = run(grants, { validDepartmentChain: [], departmentId: 'd2' });
  assert.deepEqual(invalid.items, []);

  const notAncestor = run(grants, { validDepartmentChain: ['d9', 'd8'], departmentId: 'd9' });
  assert.deepEqual(notAncestor.items, []);

  const exactOnly = run([grant('BUTTON', 'dept:action', 'department', 'd1', { includeDescendants: false })]);
  assert.equal(itemOf(exactOnly, 'BUTTON', 'dept:action'), undefined);

  const selfMatch = run([grant('BUTTON', 'dept:exact', 'department', 'd2', { includeDescendants: true })]);
  assert.ok(itemOf(selfMatch, 'BUTTON', 'dept:exact'));
});

test('职责来源：仅三员模式开启且职责匹配时生效', () => {
  const grants = [grant('MENU', 'member_org:manage', 'duty', 'system_admin')];
  const enabled = run(grants, { threeMemberEnabled: true, threeMemberRole: 'system_admin' });
  assert.ok(itemOf(enabled, 'MENU', 'member_org:manage'));
  assert.ok(itemOf(enabled, 'PLATFORM_API', 'user:account:list'), '依赖随职责来源生效');

  const disabled = run(grants, { threeMemberEnabled: false, threeMemberRole: 'system_admin' });
  assert.equal(disabled.items.length, 0);

  const wrongDuty = run(grants, { threeMemberEnabled: true, threeMemberRole: 'auditor' });
  assert.equal(wrongDuty.items.length, 0);
});

test('依赖闭包：UI 命中后自动带入平台接口；直接开通与依赖来源并存；来源继承 subject 与管理范围', () => {
  const grants = [
    grant('MENU', 'member_org:manage', 'duty', 'system_admin'),
    // 平台接口另行直接开通给角色
    grant('PLATFORM_API', 'user:account:list', 'role', 'r2'),
    // 带管理范围的 UI 授权：依赖来源继承 managementScope
    grant('BUTTON', 'member:create', 'role', 'r1', { managementScope: { permissionCategories: ['MENU'] } }),
  ];
  const result = run(grants);

  const listItem = itemOf(result, 'PLATFORM_API', 'user:account:list');
  assert.ok(listItem);
  assert.equal(listItem.direct, true);
  assert.equal(listItem.conditional, false);
  const vias = listItem.sources.map((s) => s.via).sort();
  assert.deepEqual(vias, ['dependency', 'role']);
  const depSource = listItem.sources.find((s) => s.via === 'dependency');
  assert.deepEqual(depSource.viaScope, { scopeType: 'MENU', scopeCode: 'member_org:manage' });
  assert.equal(depSource.subjectType, 'duty');
  assert.equal(depSource.subjectId, 'system_admin');
  assert.equal(depSource.managementScope, undefined, '来源无管理范围时不伪造');

  const createItem = itemOf(result, 'PLATFORM_API', 'user:account:create');
  assert.ok(createItem);
  assert.equal(createItem.direct, false, '仅依赖生效');
  assert.equal(createItem.sources.length, 1);
  const createSource = createItem.sources[0];
  assert.equal(createSource.via, 'dependency');
  assert.deepEqual(createSource.viaScope, { scopeType: 'BUTTON', scopeCode: 'member:create' });
  assert.equal(createSource.subjectType, 'role');
  assert.equal(createSource.subjectId, 'r1');
  assert.deepEqual(createSource.managementScope, { permissionCategories: ['MENU'] });

  const consoleItem = itemOf(result, 'PLATFORM_API', 'console:authorization:permission_grant:read');
  assert.ok(consoleItem);
  assert.equal(consoleItem.direct, false);
  assert.equal(consoleItem.sources[0].via, 'dependency');

  assert.ok(result.codes.has('user:account:list'));
  assert.ok(result.codes.has('console:authorization:permission_grant:read'));
});

test('app_bound_org：仅 BUSINESS_API、按预计算集合命中、标记 conditional；无 appId 不命中', () => {
  const none = run([]);
  assert.equal(itemOf(none, 'BUSINESS_API', 'svc:a'), undefined);

  const withApp = run([], {}, { appBoundOrgCodes: ['svc:a', 'not:exists'] });
  const svcA = itemOf(withApp, 'BUSINESS_API', 'svc:a');
  assert.ok(svcA);
  assert.equal(svcA.direct, false);
  assert.equal(svcA.conditional, true);
  assert.equal(svcA.sources.length, 1);
  assert.equal(svcA.sources[0].via, 'app_bound_org');
  assert.equal(svcA.sources[0].subjectType, 'app_bound_org');
  assert.equal(svcA.sources[0].subjectId, '');
  assert.equal(itemOf(withApp, 'BUSINESS_API', 'svc:b'), undefined);
  assert.ok(withApp.codes.has('svc:a'));

  // 即使传入名字与平台/菜单 scope 相同，也不会把 app_bound_org 加到非 BUSINESS_API 上
  const weird = run([], {}, { appBoundOrgCodes: ['user:account:list', 'custom:menu'] });
  assert.equal(itemOf(weird, 'PLATFORM_API', 'user:account:list'), undefined);
  assert.equal(itemOf(weird, 'MENU', 'custom:menu'), undefined);
});

test('superadmin：直接绑定角色 → 全部静态 scope；用户必须 ACTIVE', () => {
  const result = run([], { isDirectSuperAdmin: true });
  assert.equal(result.superAdmin, true);
  assert.equal(result.items.length, SCOPE_DEFS.length);
  for (const item of result.items) {
    assert.equal(item.direct, true);
    assert.equal(item.conditional, false);
    assert.equal(item.sources[0].subjectType, 'super_admin');
    assert.equal(item.sources[0].via, 'direct');
  }
  assert.ok(result.codes.has('svc:a'));
  assert.ok(result.codes.has('console:authorization:permission_grant:read'));

  const inactive = run([], { isDirectSuperAdmin: true, active: false });
  assert.equal(inactive.superAdmin, false);
  assert.equal(inactive.items.length, 0);
  assert.equal(inactive.codes.size, 0);
});

test('未命中/未知 scope 不生效（fail closed）；不存在的 scopeIndex 里的 grant 被忽略', () => {
  const result = run([
    grant('PLATFORM_API', 'not:in:index', 'all_users'),
    grant('MENU', 'custom:menu', 'all_users'),
  ]);
  assert.deepEqual(result.items.map((item) => `${item.scopeType}:${item.scopeCode}`), ['MENU:custom:menu']);

  const inactive = run([grant('MENU', 'custom:menu', 'all_users')], { active: false });
  assert.equal(inactive.items.length, 0);
});

test('getEffectiveForRole 语义（resolveRoleEffective）：只认 role 来源 + 依赖；SUPER_ADMIN 全量', () => {
  const grants = [
    grant('MENU', 'member_org:manage', 'role', 'r1'),
    grant('BUTTON', 'custom:menu' in {} ? 'x' : 'public:action', 'role', 'r1'),
    grant('BUTTON', 'dept:action', 'all_users'),
    grant('BUTTON', 'dept:exact', 'user', 'u1'),
    grant('MENU', 'custom:menu', 'role', 'r2'),
  ];
  const result = resolveRoleEffective({
    roleId: 'r1',
    roleCode: 'PERM_ADMIN',
    grants,
    dependencyMap: DEP_MAP,
    scopeIndex: makeIndex(),
  });
  assert.equal(result.superAdmin, false);
  assert.ok(itemOf(result, 'MENU', 'member_org:manage'));
  assert.ok(itemOf(result, 'BUTTON', 'public:action'));
  assert.ok(itemOf(result, 'PLATFORM_API', 'user:account:list'), '依赖生效');
  assert.ok(itemOf(result, 'PLATFORM_API', 'console:authorization:permission_grant:read'));
  assert.equal(itemOf(result, 'MENU', 'custom:menu'), undefined, '其他角色的授权不出现');
  assert.equal(itemOf(result, 'BUTTON', 'dept:action'), undefined, 'all_users 不进入角色视图');
  assert.equal(itemOf(result, 'BUTTON', 'dept:exact'), undefined, '用户直授不进入角色视图');
  const depSource = itemOf(result, 'PLATFORM_API', 'user:account:list').sources[0];
  assert.equal(depSource.via, 'dependency');
  assert.equal(depSource.subjectType, 'role');
  assert.equal(depSource.subjectId, 'r1');

  const rootRole = resolveRoleEffective({
    roleId: 'root-role', roleCode: 'SUPER_ADMIN', grants: [], dependencyMap: DEP_MAP, scopeIndex: makeIndex(),
  });
  assert.equal(rootRole.superAdmin, true);
  assert.equal(rootRole.items.length, SCOPE_DEFS.length);

  // 目标保护用：部门直接授权有效集合（只认 department 来源）
  const deptResult = resolveSubjectEffective({
    subjectType: 'department',
    subjectId: 'd1',
    grants: [
      grant('BUTTON', 'dept:action', 'department', 'd1', { includeDescendants: true }),
      grant('BUTTON', 'dept:exact', 'department', 'd2'),
      grant('BUTTON', 'public:action', 'all_users'),
    ],
    dependencyMap: DEP_MAP,
    scopeIndex: makeIndex(),
  });
  assert.deepEqual(deptResult.items.map((item) => item.scopeCode), ['dept:action']);
});
