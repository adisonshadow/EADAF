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
  paginateCatalogItems,
  summarizeBusinessApiGroups,
  buildScopeIndex,
  scopeKey,
  CATALOG_DEFAULT_PAGE_SIZE,
  CATALOG_MAX_PAGE_SIZE,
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

test('buildCatalogItems：domain 仅约束 BUSINESS_API，按 scope_code || business_api 精确匹配', () => {
  const permissionRows = [
    {
      permission_id: 'p-menu', code: 'permissions:manage', description: '权限管理',
      resource_type: 'MENU', status: 'ACTIVE',
    },
  ];
  const businessApiRows = [
    { id: 'b1', code: 'naili:quality:inspect', name: '质检查询', description: '质检明细', status: 'published', scope_code: 'NailiPCS:quality' },
    { id: 'b2', code: 'naili:quality:report', name: '质检报表', description: '', status: 'published', scope_code: 'NailiPCS:quality' },
    { id: 'b3', code: 'naili:prod:order', name: '生产订单', description: '', status: 'published', scope_code: 'NailiPCS:production' },
    { id: 'b4', code: 'legacy:ping', name: '默认域接口', description: '', status: 'published' },
    { id: 'b5', code: 'legacy:empty', name: '空域接口', description: '', status: 'published', scope_code: '' },
  ];
  const base = { permissionRows, businessApiRows, dependencyRows: listDependencyRows() };

  const quality = buildCatalogItems({ ...base, types: 'BUSINESS_API', domain: 'NailiPCS:quality' });
  assert.equal(quality.length, 2);
  assert.deepEqual(quality.map((item) => item.scopeCode).sort(), ['naili:quality:inspect', 'naili:quality:report']);
  assert.ok(quality.every((item) => item.scopeType === 'BUSINESS_API' && item.domain === 'NailiPCS:quality'));

  // 精确匹配 domain：只匹配前缀不算命中；查询值两端空白会先 trim
  assert.equal(buildCatalogItems({ ...base, types: 'BUSINESS_API', domain: 'NailiPCS' }).length, 0);
  assert.equal(buildCatalogItems({ ...base, types: 'BUSINESS_API', domain: '  NailiPCS:quality  ' }).length, 2);

  // scope_code 缺失/空串回退默认域 business_api
  const fallback = buildCatalogItems({ ...base, types: 'BUSINESS_API', domain: 'business_api' });
  assert.deepEqual(fallback.map((item) => item.scopeCode).sort(), ['legacy:empty', 'legacy:ping']);
  assert.ok(fallback.every((item) => item.domain === 'business_api'));

  // domain 不约束 MENU / BUTTON / PLATFORM_API
  const menuOnly = buildCatalogItems({ ...base, types: 'MENU', domain: 'NailiPCS:quality' });
  assert.equal(menuOnly.length, 1);
  assert.equal(menuOnly[0].scopeCode, 'permissions:manage');

  const mixed = buildCatalogItems({
    ...base,
    types: ['MENU', 'BUTTON', 'PLATFORM_API', 'BUSINESS_API'],
    domain: 'NailiPCS:quality',
  });
  assert.equal(mixed.filter((item) => item.scopeType === 'MENU').length, 1);
  assert.ok(mixed.some((item) => item.scopeType === 'PLATFORM_API'), '平台接口不受 domain 过滤影响');
  assert.equal(mixed.filter((item) => item.scopeType === 'BUSINESS_API').length, 2);

  // 空白 domain 视为未传
  assert.equal(buildCatalogItems({ ...base, types: 'BUSINESS_API', domain: '   ' }).length, 5);
});

test('buildCatalogItems：search 大小写不敏感匹配名称/编码/描述/域（覆盖四类）', () => {
  const permissionRows = [
    { permission_id: 'p-menu', code: 'permissions:manage', description: '权限管理', resource_type: 'MENU', status: 'ACTIVE' },
    { permission_id: 'p-pcs', code: 'pcs:access', description: 'PCS 访问', resource_type: 'MENU', status: 'ACTIVE' },
    { permission_id: 'p-btn', code: 'application:permission:update', description: '配置应用权限', resource_type: 'BUTTON', status: 'ACTIVE' },
  ];
  const businessApiRows = [
    { id: 'b1', code: 'svc:order:query', name: 'Order Query', description: '查询订单明细', status: 'published', scope_code: 'Sales:Order' },
    { id: 'b2', code: 'svc:stock:check', name: '库存校验', description: 'Stock check', status: 'published', scope_code: 'Sales:Stock' },
    { id: 'b3', code: 'svc:finance:bill', name: '账单', description: '', status: 'published', scope_code: 'Finance' },
  ];
  const base = {
    permissionRows,
    businessApiRows,
    dependencyRows: listDependencyRows(),
    types: ['MENU', 'BUTTON', 'BUSINESS_API'],
  };
  const codesOf = (items) => items.map((item) => item.scopeCode).sort();

  // 名称（大小写不敏感）
  assert.deepEqual(codesOf(buildCatalogItems({ ...base, search: 'ORDER QUERY' })), ['svc:order:query']);
  // 编码
  assert.deepEqual(codesOf(buildCatalogItems({ ...base, search: 'svc:stock' })), ['svc:stock:check']);
  // 描述（仅描述包含该中文子串）
  assert.deepEqual(codesOf(buildCatalogItems({ ...base, search: '查询订单' })), ['svc:order:query']);
  // 域（小写子串命中 Sales:Stock）
  assert.deepEqual(codesOf(buildCatalogItems({ ...base, search: 'sales:stock' })), ['svc:stock:check']);
  // 中文名称 / 描述
  assert.deepEqual(codesOf(buildCatalogItems({ ...base, search: '权限' })), ['application:permission:update', 'permissions:manage']);
  assert.deepEqual(codesOf(buildCatalogItems({ ...base, search: 'pcs 访问' })), ['pcs:access']);
  // 空 / 空白视为未传，无命中返回空数组
  assert.equal(buildCatalogItems({ ...base, search: '   ' }).length, buildCatalogItems(base).length);
  assert.equal(buildCatalogItems({ ...base, search: 'zzz-not-exist' }).length, 0);

  // PLATFORM_API：名称 / 编码 / 描述 / 域
  const platformBase = { dependencyRows: listDependencyRows(), types: 'PLATFORM_API' };
  const platformFields = (item) => [item.name, item.scopeCode, item.description, item.domain].map((field) => String(field || '').toLowerCase());
  const byName = buildCatalogItems({ ...platformBase, search: '管理应用凭证' });
  assert.ok(byName.some((item) => item.scopeCode === 'console:application:credential'));
  assert.ok(byName.every((item) => platformFields(item).some((field) => field.includes('管理应用凭证'))));
  const byCode = buildCatalogItems({ ...platformBase, search: 'permission_grant' });
  assert.ok(byCode.some((item) => item.scopeCode === 'console:authorization:permission_grant:read'));
  assert.ok(byCode.every((item) => platformFields(item).some((field) => field.includes('permission_grant'))));
  const byDomain = buildCatalogItems({ ...platformBase, search: 'CONSOLE:AUTHORIZATION' });
  assert.ok(byDomain.length > 0);
  assert.ok(byDomain.every((item) => item.scopeType === 'PLATFORM_API'));

  // domain 过滤下 search 仍可命中非业务类型
  const mixed = buildCatalogItems({ ...base, domain: 'Sales:Order', search: 'pcs' });
  assert.deepEqual(codesOf(mixed), ['pcs:access']);

  // domain + search 组合过滤
  const combined = buildCatalogItems({ ...base, domain: 'Sales:Order', search: 'order' });
  assert.deepEqual(codesOf(combined), ['svc:order:query']);
});

test('buildCatalogItems：scopeCode 精确匹配（跨类型、去空白、不匹配前缀）', () => {
  const permissionRows = [
    { permission_id: 'p-menu', code: 'permissions:manage', description: '权限管理', resource_type: 'MENU', status: 'ACTIVE' },
    { permission_id: 'p-shared', code: 'shared:code', description: '共享编码菜单', resource_type: 'MENU', status: 'ACTIVE' },
  ];
  const businessApiRows = [
    { id: 'b1', code: 'shared:code', name: '共享编码业务 API', description: '', status: 'published', scope_code: 'Sales' },
    { id: 'b2', code: 'svc:order:query', name: '订单查询', description: '', status: 'published', scope_code: 'Sales' },
  ];
  const base = { permissionRows, businessApiRows, dependencyRows: listDependencyRows() };

  // 精确匹配：不做前缀 / 子串匹配
  const exact = buildCatalogItems({ ...base, scopeCode: 'svc:order:query' });
  assert.equal(exact.length, 1);
  assert.equal(exact[0].scopeType, 'BUSINESS_API');
  assert.equal(exact[0].scopeCode, 'svc:order:query');
  assert.equal(buildCatalogItems({ ...base, scopeCode: 'svc:order' }).length, 0);

  // 同 code 跨类型：不传 types 时全部返回，传 types 时只返回该类型
  const sharedAll = buildCatalogItems({ ...base, scopeCode: 'shared:code' });
  assert.deepEqual(sharedAll.map((item) => item.scopeType).sort(), ['BUSINESS_API', 'MENU']);
  const sharedBusiness = buildCatalogItems({ ...base, types: 'BUSINESS_API', scopeCode: 'shared:code' });
  assert.deepEqual(sharedBusiness.map((item) => item.scopeType), ['BUSINESS_API']);

  // 菜单 / 平台接口
  assert.deepEqual(
    buildCatalogItems({ ...base, types: 'MENU', scopeCode: 'permissions:manage' }).map((item) => item.scopeCode),
    ['permissions:manage'],
  );
  const platform = buildCatalogItems({
    ...base,
    types: 'PLATFORM_API',
    scopeCode: 'console:authorization:permission_grant:read',
  });
  assert.equal(platform.length, 1);
  assert.equal(platform[0].scopeType, 'PLATFORM_API');

  // 去空白；空串视为未传
  assert.equal(buildCatalogItems({ ...base, scopeCode: '  svc:order:query  ' }).length, 1);
  assert.equal(
    buildCatalogItems({ ...base, types: 'BUSINESS_API', scopeCode: '   ' }).length,
    buildCatalogItems({ ...base, types: 'BUSINESS_API' }).length,
  );

  // 与 search 组合：scopeCode 命中但 search 不命中 → 空
  assert.equal(buildCatalogItems({ ...base, scopeCode: 'svc:order:query', search: '库存' }).length, 0);
});

test('paginateCatalogItems：默认值、上限 200、越界页与非法值回退', () => {
  assert.equal(CATALOG_DEFAULT_PAGE_SIZE, 20);
  assert.equal(CATALOG_MAX_PAGE_SIZE, 200);

  const items = Array.from({ length: 25 }, (_, index) => index + 1);

  assert.deepEqual(paginateCatalogItems(items), {
    items: items.slice(0, 20), total: 25, page: 1, pageSize: 20,
  });
  assert.deepEqual(paginateCatalogItems(items, { page: 2 }), {
    items: [21, 22, 23, 24, 25], total: 25, page: 2, pageSize: 20,
  });
  // 越界页：items 为空，但 total 仍是完整数量
  assert.deepEqual(paginateCatalogItems(items, { page: 3 }), {
    items: [], total: 25, page: 3, pageSize: 20,
  });
  // 字符串数字（query 原始形态）可正常解析
  assert.deepEqual(paginateCatalogItems(items, { page: '2', pageSize: '10' }), {
    items: items.slice(10, 20), total: 25, page: 2, pageSize: 10,
  });

  // 非法值回退：page → 1，pageSize → 20
  for (const invalid of [
    { page: 'abc', pageSize: 'xyz' },
    { page: '0', pageSize: '0' },
    { page: 0, pageSize: 0 },
    { page: -3, pageSize: -5 },
  ]) {
    assert.deepEqual(paginateCatalogItems(items, invalid), {
      items: items.slice(0, 20), total: 25, page: 1, pageSize: 20,
    }, `非法分页参数应回退默认值: ${JSON.stringify(invalid)}`);
  }

  // pageSize 上限 200
  const many = Array.from({ length: 250 }, (_, index) => index + 1);
  const capped = paginateCatalogItems(many, { pageSize: 500 });
  assert.equal(capped.pageSize, 200);
  assert.equal(capped.total, 250);
  assert.equal(capped.items.length, 200);
  assert.equal(capped.items[0], 1);
  assert.equal(capped.items[199], 200);
  const cappedPage2 = paginateCatalogItems(many, { page: 2, pageSize: 500 });
  assert.equal(cappedPage2.pageSize, 200);
  assert.deepEqual(cappedPage2.items, many.slice(200, 250));

  // 空数组
  assert.deepEqual(paginateCatalogItems([], { page: 1, pageSize: 10 }), {
    items: [], total: 0, page: 1, pageSize: 10,
  });
});

test('过滤后分页：total 为过滤后的数量，页内元素均满足过滤条件', () => {
  const businessApiRows = [
    ...Array.from({ length: 25 }, (_, index) => ({
      id: `q${index}`,
      code: `naili:quality:${index}`,
      name: `质检接口 ${index}`,
      description: index % 2 === 0 ? '质检明细' : '其他',
      status: 'published',
      scope_code: 'NailiPCS:quality',
    })),
    ...Array.from({ length: 3 }, (_, index) => ({
      id: `p${index}`,
      code: `naili:prod:${index}`,
      name: `生产接口 ${index}`,
      description: '',
      status: 'published',
      scope_code: 'NailiPCS:production',
    })),
  ];

  const filtered = buildCatalogItems({
    businessApiRows,
    dependencyRows: listDependencyRows(),
    types: 'BUSINESS_API',
    domain: 'NailiPCS:quality',
  });
  assert.equal(filtered.length, 25);

  const secondPage = paginateCatalogItems(filtered, { page: 2, pageSize: 10 });
  assert.equal(secondPage.total, 25, 'total 应为 domain 过滤后的数量，而非全部业务 API 数');
  assert.equal(secondPage.page, 2);
  assert.equal(secondPage.pageSize, 10);
  assert.equal(secondPage.items.length, 10);
  assert.ok(secondPage.items.every((item) => item.domain === 'NailiPCS:quality'));
  assert.equal(secondPage.items[0].scopeCode, 'naili:quality:10');
  assert.equal(secondPage.items[9].scopeCode, 'naili:quality:19');

  // search + 分页：total 为搜索命中数
  const searched = buildCatalogItems({
    businessApiRows,
    dependencyRows: listDependencyRows(),
    types: 'BUSINESS_API',
    search: '质检明细',
  });
  assert.equal(searched.length, 13);
  const searchedPage2 = paginateCatalogItems(searched, { page: 2, pageSize: 10 });
  assert.equal(searchedPage2.total, 13);
  assert.equal(searchedPage2.items.length, 3);
  assert.deepEqual(
    searchedPage2.items.map((item) => item.scopeCode),
    ['naili:quality:20', 'naili:quality:22', 'naili:quality:24'],
  );
});

test('summarizeBusinessApiGroups：多前缀、无冒号域、默认域与跨类型 grant', () => {
  const businessApiRows = [
    { code: 'q:inspect', name: '质检', status: 'published', scope_code: 'NailiPCS:quality' },
    { code: 'q:report', name: '质检报表', status: 'published', scope_code: 'NailiPCS:quality' },
    { code: 'p:order', name: '生产订单', status: 'published', scope_code: 'NailiPCS:production' },
    { code: 'n:root', name: '无冒号域接口', status: 'published', scope_code: 'NailiPCS' },
    { code: 'f:bill', name: '财务账单', status: 'published', scope_code: 'Finance' },
    { code: 'd:ping', name: '默认域接口', status: 'published' },
    { code: 'd:empty', name: '空域接口', status: 'published', scope_code: '' },
    { code: 'd:off', name: '停用接口', status: 'disabled' },
  ];
  const grants = [
    // 同一 API 多条 grant 只算一次已开通
    { scopeType: 'BUSINESS_API', scopeCode: 'q:inspect', subjectType: 'role', subjectId: 'r1' },
    { scopeType: 'BUSINESS_API', scopeCode: 'q:inspect', subjectType: 'department', subjectId: 'd1' },
    { scopeType: 'BUSINESS_API', scopeCode: 'q:report', subjectType: 'all_users', subjectId: '' },
    { scopeType: 'BUSINESS_API', scopeCode: 'n:root', subjectType: 'app_bound_org', subjectId: '' },
    // 跨类型 grant：code 相同也不计入业务 API 已开通
    { scopeType: 'PLATFORM_API', scopeCode: 'p:order', subjectType: 'role', subjectId: 'r1' },
    { scopeType: 'MENU', scopeCode: 'd:ping', subjectType: 'role', subjectId: 'r1' },
    // 兼容 snake_case 行形态（任意来源类型都算）
    { scope_type: 'BUSINESS_API', scope_code: 'd:empty', subject_type: 'user', subject_id: 'u1' },
    // 不存在的业务 API 忽略
    { scopeType: 'BUSINESS_API', scopeCode: 'ghost:api', subjectType: 'user', subjectId: 'u1' },
  ];
  const result = summarizeBusinessApiGroups({ businessApiRows, grants });

  assert.equal(result.totalApis, 8);
  assert.equal(result.totalDomains, 5);
  const byPrefix = new Map(result.groups.map((group) => [group.prefix, group]));
  assert.deepEqual([...byPrefix.keys()].sort(), ['Finance', 'NailiPCS', 'business_api']);

  // 多前缀：NailiPCS 下含带冒号的两个域 + 无冒号的 NailiPCS 域本身
  const naili = byPrefix.get('NailiPCS');
  assert.equal(naili.apiCount, 4);
  assert.equal(naili.domainCount, 3);
  assert.equal(naili.grantedApiCount, 3);
  assert.equal(naili.grantedDomainCount, 2);
  // domains 按 domain localeCompare 排序
  assert.deepEqual(
    naili.domains.map((entry) => entry.domain),
    ['NailiPCS', 'NailiPCS:production', 'NailiPCS:quality'].sort((a, b) => a.localeCompare(b)),
  );
  const domains = new Map(naili.domains.map((entry) => [entry.domain, entry]));
  assert.deepEqual(domains.get('NailiPCS:quality'), { domain: 'NailiPCS:quality', apiCount: 2, grantedApiCount: 2 });
  assert.deepEqual(domains.get('NailiPCS:production'), { domain: 'NailiPCS:production', apiCount: 1, grantedApiCount: 0 });
  // 无冒号域独立成域，prefix 即自身
  assert.deepEqual(domains.get('NailiPCS'), { domain: 'NailiPCS', apiCount: 1, grantedApiCount: 1 });

  // 跨类型 grant 不计入；Finance 域未被开通
  assert.deepEqual(byPrefix.get('Finance'), {
    prefix: 'Finance',
    apiCount: 1,
    domainCount: 1,
    grantedApiCount: 0,
    grantedDomainCount: 0,
    domains: [{ domain: 'Finance', apiCount: 1, grantedApiCount: 0 }],
  });

  // 默认域：无 scope_code / 空串归入 business_api；停用行仍计入目录；snake_case grant 生效、MENU grant 不计
  const fallbackGroup = byPrefix.get('business_api');
  assert.equal(fallbackGroup.apiCount, 3);
  assert.equal(fallbackGroup.domainCount, 1);
  assert.equal(fallbackGroup.grantedApiCount, 1);
  assert.equal(fallbackGroup.grantedDomainCount, 1);
  assert.deepEqual(fallbackGroup.domains, [{ domain: 'business_api', apiCount: 3, grantedApiCount: 1 }]);

  // groups 按 prefix localeCompare 排序
  assert.deepEqual(
    result.groups.map((group) => group.prefix),
    ['Finance', 'NailiPCS', 'business_api'].sort((a, b) => a.localeCompare(b)),
  );

  // 空输入 / grants 缺省
  assert.deepEqual(summarizeBusinessApiGroups(), { groups: [], totalApis: 0, totalDomains: 0 });
  assert.deepEqual(
    summarizeBusinessApiGroups({ businessApiRows: [], grants: [] }),
    { groups: [], totalApis: 0, totalDomains: 0 },
  );
  const noGrants = summarizeBusinessApiGroups({ businessApiRows: [{ code: 'x:y', scope_code: 'x' }] });
  assert.equal(noGrants.totalApis, 1);
  assert.equal(noGrants.groups[0].grantedApiCount, 0);
  assert.equal(noGrants.groups[0].grantedDomainCount, 0);
});
