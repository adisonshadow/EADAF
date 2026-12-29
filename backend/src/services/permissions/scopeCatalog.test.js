'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isAdminCapability,
  isAppGrantable,
  listPlatformApiScopes,
  getPlatformApiScopeMeta,
  getScopeMeta,
  summarizeGrants,
  buildCatalogItems,
  buildScopeIndex,
  scopeKey,
} = require('./scopeCatalog');
const { listDependencyRows, MENU_DEPENDENCIES } = require('./dependencies');

test('adminCapability 判定：console:*、新增应用/权限操作与既有管理码，普通业务码为 false', () => {
  assert.equal(isAdminCapability('PLATFORM_API', 'console:application:permission:read'), true);
  assert.equal(isAdminCapability('PLATFORM_API', 'console:authorization:permission_grant:update'), true);
  assert.equal(isAdminCapability('PLATFORM_API', 'user:account:list'), false);
  assert.equal(isAdminCapability('PLATFORM_API', 'bizdata:entity:list'), false);
  assert.equal(isAdminCapability('MENU', 'permissions:manage'), true);
  assert.equal(isAdminCapability('MENU', 'service_provider:manage'), true);
  assert.equal(isAdminCapability('MENU', 'three_member:manage'), true);
  assert.equal(isAdminCapability('MENU', 'member_org:manage'), true);
  assert.equal(isAdminCapability('MENU', 'system:manage'), true);
  assert.equal(isAdminCapability('MENU', 'business_data:manage'), false);
  assert.equal(isAdminCapability('MENU', 'pcs:access'), false);
  assert.equal(isAdminCapability('BUTTON', 'member:create'), true);
  assert.equal(isAdminCapability('BUTTON', 'member:delete'), true);
  assert.equal(isAdminCapability('BUTTON', 'permission:create'), true);
  assert.equal(isAdminCapability('BUTTON', 'permission:grant'), true);
  assert.equal(isAdminCapability('BUTTON', 'application:create'), true);
  assert.equal(isAdminCapability('BUTTON', 'application:edit'), true);
  assert.equal(isAdminCapability('BUTTON', 'application:permission:import'), true);
  assert.equal(isAdminCapability('BUTTON', 'application:user_access:manage'), true);
  assert.equal(isAdminCapability('BUTTON', 'system:settings:manage'), true);
  assert.equal(isAdminCapability('BUTTON', 'bizdata:entity:create'), false);
  assert.equal(isAdminCapability('BUTTON', 'storage:browser:read'), false);
  assert.equal(isAdminCapability('BUSINESS_API', 'anything'), false);
});

test('appGrantable 判定：console/高风险平台接口不可授予应用；业务 API 可授予', () => {
  assert.equal(isAppGrantable('PLATFORM_API', 'console:application:permission:read'), false);
  assert.equal(isAppGrantable('PLATFORM_API', 'authorization:role:list'), false);
  assert.equal(isAppGrantable('PLATFORM_API', 'system:features:get'), false);
  assert.equal(isAppGrantable('PLATFORM_API', 'user:account:list'), false);
  assert.equal(isAppGrantable('PLATFORM_API', 'organization:department:list'), false);
  assert.equal(isAppGrantable('PLATFORM_API', 'bizdata:entity:list'), true);
  assert.equal(isAppGrantable('PLATFORM_API', 'bizdata:entity:create'), true);
  assert.equal(isAppGrantable('PLATFORM_API', 'ai:provider:list'), true);
  assert.equal(isAppGrantable('PLATFORM_API', 'storage:object:list'), true);
  assert.equal(isAppGrantable('PLATFORM_API', 'automation:hook:list'), true);
  assert.equal(isAppGrantable('BUSINESS_API', 'svc:a'), true);
  assert.equal(isAppGrantable('OUTBOUND_WEBHOOK', 'hook:a'), true);
  assert.equal(isAppGrantable('MENU', 'member_org:manage'), false);
  assert.equal(isAppGrantable('BUTTON', 'member:create'), false);
});

test('平台接口目录：builtin + console 合并，console 为 adminCapability/appGrantable=false', () => {
  const all = listPlatformApiScopes({ includeConsole: true });
  const consoleRead = all.find((item) => item.scopeCode === 'console:authorization:permission_grant:read');
  assert.ok(consoleRead, '应包含 console 能力');
  assert.equal(consoleRead.scopeType, 'PLATFORM_API');
  assert.equal(consoleRead.adminCapability, true);
  assert.equal(consoleRead.appGrantable, false);
  assert.equal(consoleRead.source, 'console');

  const userList = all.find((item) => item.scopeCode === 'user:account:list');
  assert.ok(userList);
  assert.equal(userList.adminCapability, false);
  assert.equal(userList.appGrantable, false);

  const bizList = all.find((item) => item.scopeCode === 'bizdata:entity:list');
  assert.ok(bizList);
  assert.equal(bizList.appGrantable, true);
  assert.equal(bizList.adminCapability, false);

  const grantableOnly = listPlatformApiScopes({ appGrantableOnly: true });
  assert.ok(grantableOnly.length > 0);
  assert.ok(grantableOnly.every((item) => item.appGrantable === true));
  assert.ok(!grantableOnly.some((item) => item.scopeCode.startsWith('console:')));

  const noConsole = listPlatformApiScopes({ includeConsole: false });
  assert.ok(!noConsole.some((item) => item.scopeCode.startsWith('console:')));
});

test('getPlatformApiScopeMeta / getScopeMeta 查询', () => {
  const consoleMeta = getPlatformApiScopeMeta('console:application:credential');
  assert.equal(consoleMeta.name, '管理应用凭证');
  assert.equal(consoleMeta.adminCapability, true);
  assert.equal(consoleMeta.appGrantable, false);
  assert.equal(getPlatformApiScopeMeta('console:not:exists'), null);
  assert.equal(getPlatformApiScopeMeta('user:account:list').appGrantable, false);
  assert.equal(getPlatformApiScopeMeta('no:such:code'), null);
  assert.equal(getScopeMeta('PLATFORM_API', 'bizdata:entity:list').appGrantable, true);
  assert.equal(getScopeMeta('BUSINESS_API', 'svc:a'), null);
});

test('summarizeGrants：并集来源摘要文本与计数', () => {
  const empty = summarizeGrants([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.text, '未开通');

  const allUsers = summarizeGrants([{ subjectType: 'all_users', subjectId: '' }]);
  assert.equal(allUsers.text, '全部登录用户');
  assert.equal(allUsers.allUsers, true);

  const mixed = summarizeGrants([
    { subjectType: 'role', subjectId: 'r1' },
    { subjectType: 'role', subjectId: 'r2' },
    { subjectType: 'department', subjectId: 'd1', includeDescendants: true },
    { subjectType: 'user', subjectId: 'u1' },
    { subjectType: 'duty', subjectId: 'auditor' },
    { subjectType: 'app_bound_org', subjectId: '' },
  ]);
  assert.equal(mixed.roleCount, 2);
  assert.equal(mixed.departmentCount, 1);
  assert.equal(mixed.userCount, 1);
  assert.equal(mixed.dutyCount, 1);
  assert.equal(mixed.appBoundOrg, true);
  assert.equal(mixed.total, 6);
  assert.equal(mixed.text, '2 个角色 · 1 个用户 · 1 个组织 · 1 个职责 · 随应用组织范围');
});

test('buildCatalogItems：四类元数据、依赖、grants、grantSummary、types 过滤', () => {
  const permissionRows = [
    {
      permission_id: 'p-menu', code: 'permissions:manage', description: '权限管理',
      resource_type: 'MENU', status: 'ACTIVE',
    },
    {
      permission_id: 'p-btn', code: 'application:permission:update', description: '配置应用权限',
      resource_type: 'BUTTON', status: 'ACTIVE',
    },
    {
      permission_id: 'p-custom', code: 'pcs:access', description: 'PCS 访问',
      resource_type: 'MENU', status: 'ACTIVE',
    },
    {
      permission_id: 'p-disabled', code: 'old:disabled', description: '停用菜单',
      resource_type: 'MENU', status: 'DISABLED',
    },
  ];
  const businessApiRows = [
    { id: 's1', code: 'svc:orders', name: '订单查询', description: '订单', status: 'published', scope_code: 'sales' },
    { id: 's2', code: 'svc:draft', name: '草稿服务', description: '', status: 'draft', scope_code: 'sales' },
    { id: 's3', code: 'svc:off', name: '停用服务', description: '', status: 'disabled', scope_code: 'sales' },
  ];
  const grants = [
    { scopeType: 'MENU', scopeCode: 'permissions:manage', subjectType: 'role', subjectId: 'r1', subjectName: '权限管理员' },
    { scopeType: 'MENU', scopeCode: 'permissions:manage', subjectType: 'duty', subjectId: 'system_admin', subjectName: '系统管理员' },
    { scopeType: 'BUTTON', scopeCode: 'application:permission:update', subjectType: 'all_users', subjectId: '' },
    { scopeType: 'BUSINESS_API', scopeCode: 'svc:orders', subjectType: 'app_bound_org', subjectId: '' },
    { scopeType: 'BUSINESS_API', scopeCode: 'svc:orders', subjectType: 'department', subjectId: 'd1', subjectName: '总部', includeDescendants: true },
  ];
  const items = buildCatalogItems({
    permissionRows,
    businessApiRows,
    dependencyRows: listDependencyRows(),
    grants,
  });
  const menu = items.find((item) => item.scopeType === 'MENU' && item.scopeCode === 'permissions:manage');
  assert.equal(menu.name, '权限管理');
  assert.equal(menu.permissionId, 'p-menu');
  assert.equal(menu.adminCapability, true);
  assert.equal(menu.appGrantable, false);
  assert.ok(menu.dependencies.some((dep) => dep.scopeCode === 'console:authorization:permission_grant:read'));
  assert.ok(menu.dependencies.every((dep) => dep.scopeType === 'PLATFORM_API'));
  assert.equal(menu.grants.length, 2);
  assert.equal(menu.grants[0].subjectName, '权限管理员');
  assert.equal(menu.grantSummary.roleCount, 1);
  assert.equal(menu.grantSummary.dutyCount, 1);
  assert.equal(menu.grantSummary.text, '1 个角色 · 1 个职责');

  const btn = items.find((item) => item.scopeType === 'BUTTON' && item.scopeCode === 'application:permission:update');
  assert.equal(btn.adminCapability, true);
  assert.deepEqual(btn.dependencies, [{ scopeType: 'PLATFORM_API', scopeCode: 'console:application:permission:update' }]);
  assert.equal(btn.grantSummary.allUsers, true);

  const custom = items.find((item) => item.scopeType === 'MENU' && item.scopeCode === 'pcs:access');
  assert.equal(custom.adminCapability, false);
  assert.deepEqual(custom.dependencies, []);
  assert.equal(custom.grantSummary.text, '未开通');

  const disabledMenu = items.find((item) => item.scopeCode === 'old:disabled');
  assert.equal(disabledMenu.status, 'DISABLED');

  const consoleItem = items.find((item) => item.scopeType === 'PLATFORM_API' && item.scopeCode === 'console:application:permission:read');
  assert.ok(consoleItem);
  assert.equal(consoleItem.adminCapability, true);
  assert.equal(consoleItem.appGrantable, false);

  const userList = items.find((item) => item.scopeType === 'PLATFORM_API' && item.scopeCode === 'user:account:list');
  assert.equal(userList.appGrantable, false);
  assert.equal(userList.adminCapability, false);

  const biz = items.find((item) => item.scopeType === 'BUSINESS_API' && item.scopeCode === 'svc:orders');
  assert.equal(biz.status, 'ACTIVE');
  assert.equal(biz.domain, 'sales');
  assert.equal(biz.name, '订单查询');
  assert.equal(biz.adminCapability, false);
  assert.equal(biz.appGrantable, true);
  assert.equal(biz.grantSummary.appBoundOrg, true);
  assert.equal(biz.grantSummary.departmentCount, 1);
  assert.equal(biz.grantSummary.text, '1 个组织 · 随应用组织范围');
  assert.equal(biz.grants.find((g) => g.subjectType === 'department').includeDescendants, true);

  const draft = items.find((item) => item.scopeCode === 'svc:draft');
  assert.equal(draft.status, 'ACTIVE');
  const disabled = items.find((item) => item.scopeCode === 'svc:off');
  assert.equal(disabled.status, 'DISABLED');

  const onlyMenu = buildCatalogItems({
    permissionRows,
    businessApiRows,
    dependencyRows: listDependencyRows(),
    grants,
    types: 'MENU',
  });
  assert.ok(onlyMenu.length > 0);
  assert.ok(onlyMenu.every((item) => item.scopeType === 'MENU'));

  const twoTypes = buildCatalogItems({
    permissionRows,
    businessApiRows,
    types: ['BUTTON', 'BUSINESS_API'],
  });
  assert.deepEqual([...new Set(twoTypes.map((item) => item.scopeType))].sort(), ['BUSINESS_API', 'BUTTON']);
});

test('buildScopeIndex：仅启用项参与判定；与目录元数据一致', () => {
  const index = buildScopeIndex({
    permissionRows: [
      { code: 'permissions:manage', resource_type: 'MENU', status: 'ACTIVE' },
      { code: 'member:create', resource_type: 'BUTTON', status: 'DISABLED' },
    ],
    businessApiRows: [
      { code: 'svc:published', status: 'published', scope_code: 'sales' },
      { code: 'svc:draft', status: 'draft', scope_code: 'sales' },
      { code: 'svc:off', status: 'disabled', scope_code: 'sales' },
    ],
  });
  assert.equal(index.has(scopeKey('MENU', 'permissions:manage')), true);
  assert.equal(index.get(scopeKey('MENU', 'permissions:manage')).adminCapability, true);
  assert.equal(index.has(scopeKey('BUTTON', 'member:create')), false, 'DISABLED 按钮不参与判定');
  assert.equal(index.has(scopeKey('BUSINESS_API', 'svc:published')), true);
  assert.equal(index.has(scopeKey('BUSINESS_API', 'svc:draft')), true);
  assert.equal(index.has(scopeKey('BUSINESS_API', 'svc:off')), false);
  assert.equal(index.has(scopeKey('PLATFORM_API', 'console:application:permission:update')), true);
  assert.equal(index.get(scopeKey('PLATFORM_API', 'user:account:list')).appGrantable, undefined); // index 只保留判定所需字段
  assert.ok(MENU_DEPENDENCIES['permissions:manage'].length > 0);
});
