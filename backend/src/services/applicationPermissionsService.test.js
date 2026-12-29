'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('./applicationPermissionsService');

const { CAPABILITY } = svc;

function makeCatalog({
  business = [],
  platform = [],
  webhooks = [],
  allBusiness = null,
} = {}) {
  const businessList = business.map((item) => {
    const status = item.status || 'published';
    return {
      code: item.code,
      name: item.name || item.code,
      status,
      grantable: item.grantable !== undefined ? item.grantable : ['draft', 'published'].includes(status),
    };
  });
  const platformList = platform.map((item) => ({
    code: item.code,
    label: item.label || item.code,
    name: item.label || item.code,
    domain: item.domain || 'test',
    appGrantable: item.appGrantable !== false,
    adminCapability: Boolean(item.adminCapability),
  }));
  const webhookList = webhooks.map((item) => ({
    code: item.code,
    name: item.name || item.code,
    status: item.status || 'published',
    grantable: (item.status || 'published') !== 'deleted',
  }));
  return {
    catalog: {
      businessApis: businessList.filter((item) => item.grantable).map(({ code, name, status }) => ({ code, name, status })),
      platformApis: platformList.map(({ code, label, domain, appGrantable, adminCapability }) => ({ code, label, domain, appGrantable, adminCapability })),
      outboundWebhooks: webhookList.filter((item) => item.grantable).map(({ code, name, status }) => ({ code, name, status })),
    },
    maps: {
      businessApis: new Map(businessList.map((item) => [item.code, item])),
      platformApis: new Map(platformList.map((item) => [item.code, item])),
      outboundWebhooks: new Map(webhookList.map((item) => [item.code, item])),
    },
    allBusinessApis: allBusiness || businessList,
  };
}

const baseCatalog = makeCatalog({
  business: [
    { code: 'crm:customer:list', name: '客户列表', status: 'published' },
    { code: 'crm:customer:create', name: '客户创建', status: 'published' },
    { code: 'crm:draft:api', name: '草稿接口', status: 'draft' },
    { code: 'crm:disabled:api', name: '停用接口', status: 'disabled' },
  ],
  platform: [
    { code: 'user:account:list', label: '用户列表', appGrantable: true },
    { code: 'authorization:role:list', label: '角色列表', appGrantable: false },
    { code: 'system:feature:read', label: '系统特性', appGrantable: false },
    { code: 'console:application:create', label: '创建应用', appGrantable: false, adminCapability: true },
  ],
  webhooks: [
    { code: 'crm.customer.changed', name: '客户变更' },
    { code: 'crm.deleted.hook', name: '已删除', status: 'deleted' },
  ],
});

function planInput(overrides = {}) {
  return {
    mode: 'replace',
    incomingItems: [],
    existingItems: [],
    catalog: baseCatalog,
    ceilingPolicy: null,
    isSuperAdmin: false,
    hasLegacyExempt: false,
    hasUserAccess: true,
    requireUserAccess: true,
    appBoundOrgCodes: [],
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* 入参解析                                                            */
/* ------------------------------------------------------------------ */

test('parsePermissionPayload：items 去重、类型归一化，默认 replace=true', () => {
  const parsed = svc.parsePermissionPayload({
    items: [
      { scopeType: 'business_api', scopeCode: ' crm:customer:list ' },
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
      { scope_type: 'platform_api', scope_code: 'user:account:list' },
    ],
  });
  assert.equal(parsed.replace, true);
  assert.deepEqual(parsed.items, [
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
    { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
  ]);
});

test('parsePermissionPayload：三类数组形态 + replace=false，空数组有效', () => {
  const parsed = svc.parsePermissionPayload({
    businessApis: ['crm:customer:list'],
    platformApis: [],
    outboundWebhooks: ['crm.customer.changed'],
    replace: false,
  });
  assert.equal(parsed.replace, false);
  assert.equal(parsed.shape, 'arrays');
  assert.deepEqual(parsed.items, [
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
    { scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.customer.changed' },
  ]);
});

test('parsePermissionPayload：同时传 items 与三类数组、空 body、非法类型 → 400', () => {
  assert.throws(() => svc.parsePermissionPayload({ items: [], businessApis: [] }), /不能同时传入/);
  assert.throws(() => svc.parsePermissionPayload({}), /请提供 items/);
  assert.throws(() => svc.parsePermissionPayload({ items: [{ scopeType: 'NOPE', scopeCode: 'x' }] }), /不支持的权限范围类型/);
  assert.throws(() => svc.parsePermissionPayload({ businessApis: 'x' }), /必须为字符串数组/);
  assert.throws(() => svc.parsePermissionPayload({ items: [], replace: 'maybe' }), /replace 必须为布尔值/);
});

/* ------------------------------------------------------------------ */
/* appGrantable / legacy_exempt 校验                                   */
/* ------------------------------------------------------------------ */

test('新增 appGrantable=false 的平台接口被拒绝（即使操作者是超管）', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list' }],
    isSuperAdmin: true,
  }));
  assert.equal(plan.canApply, false);
  assert.equal(plan.added.length, 0);
  const item = plan.items.find((entry) => entry.scopeCode === 'authorization:role:list');
  assert.equal(item.action, 'forbidden');
  assert.equal(item.legacyExempt, false);
  assert.ok(plan.errors.some((error) => error.code === 'FORBIDDEN_SCOPE'));
});

test('console / user-only 平台接口不在目录或不可授予时被拒绝', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [
      { scopeType: 'PLATFORM_API', scopeCode: 'console:application:create' },
      { scopeType: 'PLATFORM_API', scopeCode: 'not:exist' },
    ],
  }));
  assert.equal(plan.canApply, false);
  const consoleItem = plan.items.find((entry) => entry.scopeCode === 'console:application:create');
  assert.equal(consoleItem.action, 'forbidden');
  const missing = plan.items.find((entry) => entry.scopeCode === 'not:exist');
  assert.equal(missing.action, 'invalid');
});

test('存量 legacy_exempt 权限可原样保留，且不会被重新标成新增', () => {
  const legacyItem = { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: true };
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: false }],
    existingItems: [legacyItem],
    isSuperAdmin: true,
    hasLegacyExempt: true,
  }));
  assert.equal(plan.canApply, true);
  assert.equal(plan.added.length, 0);
  assert.equal(plan.removed.length, 0);
  const item = plan.items.find((entry) => entry.scopeCode === 'authorization:role:list');
  assert.equal(item.action, 'exists');
  assert.equal(item.legacyExempt, true);
});

test('非超管管理含 legacy_exempt 的应用被拒绝（R0 管理）', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list' }],
    existingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: true }],
    isSuperAdmin: false,
    hasLegacyExempt: true,
  }));
  assert.equal(plan.canApply, false);
  assert.ok(plan.errors.some((error) => error.code === 'LEGACY_EXEMPT_APP'));
  assert.equal(plan.legacyBlocked, true);
});

test('客户端携带 legacyExempt:true 不能绕过 appGrantable 校验（legacy 不可新增）', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'system:feature:read', legacyExempt: true }],
    existingItems: [],
    isSuperAdmin: true,
  }));
  assert.equal(plan.canApply, false);
  const item = plan.items.find((entry) => entry.scopeCode === 'system:feature:read');
  assert.equal(item.action, 'forbidden');
  assert.equal(item.legacyExempt, false);
});

test('已存在但非 legacy_exempt 的不可授权平台接口不能被保留（需先由 R0 清理）', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list' }],
    existingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: false }],
    isSuperAdmin: false,
  }));
  assert.equal(plan.canApply, false);
  const item = plan.items.find((entry) => entry.scopeCode === 'authorization:role:list');
  assert.equal(item.action, 'forbidden');
});

test('超管可在 replace 中移除 legacy_exempt 项（显式替换）', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    mode: 'replace',
    incomingItems: [],
    existingItems: [
      { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: true },
      { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list', legacyExempt: false },
    ],
    isSuperAdmin: true,
    hasLegacyExempt: true,
  }));
  assert.equal(plan.canApply, true);
  assert.deepEqual(plan.removed.map((item) => item.scopeCode).sort(), ['authorization:role:list', 'user:account:list']);
  assert.equal(plan.removed.find((item) => item.scopeCode === 'authorization:role:list').legacyExempt, true);
});

test('merge 模式不删除存量 legacy / 普通权限', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    mode: 'merge',
    incomingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }],
    existingItems: [
      { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: true },
      { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list', legacyExempt: false },
    ],
    isSuperAdmin: true,
    hasLegacyExempt: true,
  }));
  assert.equal(plan.canApply, true);
  assert.equal(plan.removed.length, 0);
  assert.deepEqual(plan.added, [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list', legacyExempt: false }]);
});

test('业务 API / 事件推送：停用、删除、不存在均判定无效或不可授权', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:disabled:api' },
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:missing:api' },
      { scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.deleted.hook' },
      { scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.customer.changed' },
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:draft:api' },
    ],
  }));
  const byCode = Object.fromEntries(plan.items.map((item) => [item.scopeCode, item]));
  assert.equal(byCode['crm:disabled:api'].action, 'forbidden');
  assert.equal(byCode['crm:missing:api'].action, 'invalid');
  assert.equal(byCode['crm.deleted.hook'].action, 'forbidden');
  assert.equal(byCode['crm.customer.changed'].action, 'add');
  assert.equal(byCode['crm:draft:api'].action, 'add');
  assert.equal(plan.canApply, false);
});

test('已停用的存量业务 API 允许保留（不阻断整表保存），但不计为新增', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:disabled:api' }],
    existingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:disabled:api', legacyExempt: false }],
  }));
  assert.equal(plan.canApply, true);
  assert.equal(plan.items[0].action, 'exists');
  assert.equal(plan.added.length, 0);
});

/* ------------------------------------------------------------------ */
/* merge / replace diff                                                */
/* ------------------------------------------------------------------ */

test('replace：返回 added / removed / existing 与 remove 项', () => {
  const existing = [
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' },
  ];
  const plan = svc.buildApplicationPermissionPlan(planInput({
    mode: 'replace',
    incomingItems: [
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' },
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:draft:api' },
    ],
    existingItems: existing,
    hasUserAccess: true,
  }));
  assert.equal(plan.canApply, true);
  assert.deepEqual(plan.added.map((item) => item.scopeCode), ['crm:draft:api']);
  assert.deepEqual(plan.removed.map((item) => item.scopeCode), ['crm:customer:list']);
  assert.deepEqual(plan.existing.map((item) => item.scopeCode), ['crm:customer:create']);
  const removeItem = plan.items.find((item) => item.action === 'remove');
  assert.equal(removeItem.scopeCode, 'crm:customer:list');
  assert.equal(plan.summary.added, 1);
  assert.equal(plan.summary.removed, 1);
  assert.equal(plan.summary.existing, 1);
  assert.equal(plan.summary.unchanged, 1);
});

test('merge：只追加，不删除；相同 code 记为 exists', () => {
  const existing = [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }];
  const plan = svc.buildApplicationPermissionPlan(planInput({
    mode: 'merge',
    incomingItems: [
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' },
    ],
    existingItems: existing,
  }));
  assert.equal(plan.canApply, true);
  assert.deepEqual(plan.added.map((item) => item.scopeCode), ['crm:customer:create']);
  assert.equal(plan.removed.length, 0);
  assert.equal(plan.summary.existing, 1);
  assert.equal(plan.summary.added, 1);
  assert.equal(plan.items.some((item) => item.action === 'remove'), false);
});

test('replace 结果与存量完全一致：无 added / removed 且可直接应用', () => {
  const items = [
    { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
  ];
  const plan = svc.buildApplicationPermissionPlan(planInput({ incomingItems: items, existingItems: items }));
  assert.equal(plan.canApply, true);
  assert.equal(plan.added.length, 0);
  assert.equal(plan.removed.length, 0);
  assert.equal(plan.unchanged.length, 2);
});

/* ------------------------------------------------------------------ */
/* appPermissionCeiling                                                */
/* ------------------------------------------------------------------ */

test('ceiling：目标新增项超出上限 → forbidden + CEILING_EXCEEDED', () => {
  const main = svc.normalizeCeiling([{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }]);
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' }],
    ceilingPolicy: { main, userAccess: null },
  }));
  assert.equal(plan.canApply, false);
  const item = plan.items.find((entry) => entry.scopeCode === 'crm:customer:create');
  assert.equal(item.action, 'forbidden');
  assert.ok(plan.errors.some((error) => error.code === 'CEILING_EXCEEDED'));
});

test('ceiling：当前运行时权限已超限 → 非超管无法管理（即使打算移除）', () => {
  const main = svc.normalizeCeiling([{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }]);
  const plan = svc.buildApplicationPermissionPlan(planInput({
    mode: 'replace',
    incomingItems: [],
    existingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' }],
    ceilingPolicy: { main, userAccess: null },
  }));
  assert.equal(plan.canApply, false);
  assert.ok(plan.errors.some((error) => error.code === 'CEILING_CURRENT'));
  assert.equal(plan.ceilingBlocked, true);
});

test('ceiling：未设置（null）或空 keys 的 inactive 视为不限；[] 为显式空范围', () => {
  const unrestricted = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' }],
    ceilingPolicy: { main: svc.normalizeCeiling(null), userAccess: null },
  }));
  assert.equal(unrestricted.canApply, true);

  const emptyCeiling = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' }],
    ceilingPolicy: { main: svc.normalizeCeiling([]), userAccess: null },
  }));
  assert.equal(emptyCeiling.canApply, false);
  assert.equal(emptyCeiling.items[0].action, 'forbidden');

  const emptyAll = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [],
    ceilingPolicy: { main: svc.normalizeCeiling([]), userAccess: null },
  }));
  assert.equal(emptyAll.canApply, true);
});

test('ceiling：user_access 授予的上限只约束业务 API，不额外约束平台接口', () => {
  const main = svc.normalizeCeiling([
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' },
    { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
  ]);
  const userAccess = svc.normalizeCeiling([{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }]);
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' },
      { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
    ],
    ceilingPolicy: { main, userAccess },
  }));
  const byCode = Object.fromEntries(plan.items.map((item) => [item.scopeCode, item]));
  assert.equal(byCode['crm:customer:create'].action, 'forbidden');
  assert.equal(byCode['user:account:list'].action, 'add');
  assert.equal(plan.canApply, false);
});

test('ceiling：事件推送仅在显式含 webhook 上限时受限；对象形态的上限会展开', () => {
  const objectMain = svc.normalizeCeiling({
    businessApis: ['crm:customer:list'],
    platformApis: [],
    outboundWebhooks: ['crm.customer.changed'],
  });
  assert.equal(objectMain.active, true);
  assert.equal(objectMain.restrictWebhooks, true);
  const blocked = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.customer.changed' }],
    existingItems: [{ scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.deleted.hook', legacyExempt: true }],
    ceilingPolicy: { main: objectMain, userAccess: null },
    isSuperAdmin: true,
    hasLegacyExempt: true,
  }));
  // del... 是存量（已删除）且超出显式 webhook 上限 → current violation
  assert.equal(blocked.canApply, false);
  assert.ok(blocked.errors.some((error) => error.code === 'CEILING_CURRENT'));

  const noWebhookKey = svc.normalizeCeiling([{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }]);
  assert.equal(noWebhookKey.restrictWebhooks, false);
  const allowedWebhook = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [{ scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.customer.changed' }],
    ceilingPolicy: { main: noWebhookKey, userAccess: null },
  }));
  // 存量空 + 无 webhook 上限 → 不受限
  assert.equal(allowedWebhook.items[0].action, 'add');
});

/* ------------------------------------------------------------------ */
/* user_access 与用户访问影响                                          */
/* ------------------------------------------------------------------ */

test('业务 API 变更（新增）缺少 user_access → USER_ACCESS_REQUIRED', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    mode: 'merge',
    incomingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }],
    hasUserAccess: false,
  }));
  assert.equal(plan.canApply, false);
  assert.equal(plan.requiresUserAccess, true);
  assert.ok(plan.errors.some((error) => error.code === 'USER_ACCESS_REQUIRED'));
});

test('业务 API 变更（replace 移除）缺少 user_access → USER_ACCESS_REQUIRED；持有则通过', () => {
  const base = {
    mode: 'replace',
    incomingItems: [],
    existingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }],
  };
  const denied = svc.buildApplicationPermissionPlan(planInput({ ...base, hasUserAccess: false }));
  assert.equal(denied.canApply, false);
  assert.ok(denied.errors.some((error) => error.code === 'USER_ACCESS_REQUIRED'));
  const allowed = svc.buildApplicationPermissionPlan(planInput({ ...base, hasUserAccess: true }));
  assert.equal(allowed.canApply, true);
  assert.deepEqual(allowed.removed.map((item) => item.scopeCode), ['crm:customer:list']);
});

test('仅平台接口 / 事件推送变更不要求 user_access', () => {
  const plan = svc.buildApplicationPermissionPlan(planInput({
    incomingItems: [
      { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
      { scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.customer.changed' },
    ],
    hasUserAccess: false,
  }));
  assert.equal(plan.canApply, true);
  assert.equal(plan.requiresUserAccess, false);
});

test('buildUserAccessImpact：标出带「随应用组织范围」来源的增减业务 API', () => {
  const impact = svc.buildUserAccessImpact({
    addedBusinessApis: ['crm:customer:list', 'crm:customer:create'],
    removedBusinessApis: ['crm:customer:delete'],
    appBoundOrgCodes: ['crm:customer:list', 'crm:customer:delete'],
  });
  assert.equal(impact.available, true);
  assert.deepEqual(impact.appBoundOrgAdded, ['crm:customer:list']);
  assert.deepEqual(impact.appBoundOrgRemoved, ['crm:customer:delete']);
  assert.ok(impact.notes.some((note) => note.includes('crm:customer:list') && note.includes('随应用组织范围')));
  assert.ok(impact.notes.some((note) => note.includes('crm:customer:delete')));
  assert.ok(impact.notes.some((note) => note.includes('crm:customer:create') && note.includes('仅影响应用令牌')));
});

test('buildUserAccessImpact：无法读取来源时 available=false 并提示复核', () => {
  const impact = svc.buildUserAccessImpact({
    addedBusinessApis: ['crm:customer:list'],
    removedBusinessApis: [],
    appBoundOrgCodes: null,
  });
  assert.equal(impact.available, false);
  assert.ok(impact.notes.some((note) => note.includes('未能读取')));
});

/* ------------------------------------------------------------------ */
/* 字段级能力映射                                                      */
/* ------------------------------------------------------------------ */

const baseApp = {
  name: 'CRM',
  code: 'crm',
  logo_url: null,
  status: 'ACTIVE',
  description: '客户系统',
  sso_enabled: false,
  sso_config: { protocol: 'OIDC', redirect_uri: 'https://crm.example.com/cb', client_secret: 'secret-1' },
  api_enabled: false,
  api_connect_config: { app_secret: 'app-secret-1' },
  api_data_scope: { domainCodes: ['crm'], serviceCodes: [] },
  bizdata_scope_codes: ['crm'],
};

test('字段级：基础信息变更仅需 edit；未变更字段不要求能力', () => {
  const noop = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { name: 'CRM', description: '客户系统', role_ids: ['r1'] },
    currentRoleIds: ['r1'],
  });
  assert.deepEqual(noop.requiredCapabilities, []);
  const renamed = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { name: 'CRM 2', role_ids: ['r1'] },
    currentRoleIds: ['r1'],
  });
  assert.equal(renamed.basicChanged, true);
  assert.deepEqual(renamed.requiredCapabilities, [CAPABILITY.EDIT]);
});

test('字段级：code 变更标记 codeChanged 且需 edit（实际 root 校验由控制器执行）', () => {
  const policy = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { code: 'crm2' },
    currentRoleIds: [],
  });
  assert.equal(policy.codeChanged, true);
  assert.deepEqual(policy.requiredCapabilities, [CAPABILITY.EDIT]);
});

test('字段级：api_connect_config / api_enabled 变更需 credential；掩码密钥视为未修改', () => {
  const masked = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { api_connect_config: { app_secret: 'app-sec*****et-1' } },
    currentRoleIds: [],
  });
  assert.equal(masked.apiConfigChanged, false);
  assert.deepEqual(masked.requiredCapabilities, []);

  const realSecret = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { api_connect_config: { app_secret: 'new-secret' } },
    currentRoleIds: [],
  });
  assert.equal(realSecret.credentialChanged, true);
  assert.deepEqual(realSecret.requiredCapabilities, [CAPABILITY.CREDENTIAL]);

  const toggle = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { api_enabled: true },
    currentRoleIds: [],
  });
  assert.equal(toggle.credentialChanged, true);
  assert.deepEqual(toggle.requiredCapabilities, [CAPABILITY.CREDENTIAL]);
});

test('字段级：sso_enabled / sso_config 变更需 sso；改 client_secret 另需 credential', () => {
  const enable = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { sso_enabled: true },
    currentRoleIds: [],
  });
  assert.equal(enable.ssoChanged, true);
  assert.deepEqual(enable.requiredCapabilities, [CAPABILITY.SSO]);

  const masked = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { sso_config: { ...baseApp.sso_config, client_secret: 'secr*****et-1' } },
    currentRoleIds: [],
  });
  assert.equal(masked.ssoConfigChanged, false);
  assert.equal(masked.ssoSecretChanged, false);
  assert.deepEqual(masked.requiredCapabilities, []);

  const newSecret = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { sso_config: { ...baseApp.sso_config, client_secret: 'secret-2' } },
    currentRoleIds: [],
  });
  assert.equal(newSecret.ssoChanged, true);
  assert.equal(newSecret.ssoSecretChanged, true);
  assert.deepEqual(newSecret.requiredCapabilities.sort(), [CAPABILITY.CREDENTIAL, CAPABILITY.SSO].sort());

  const redirect = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { sso_config: { ...baseApp.sso_config, redirect_uri: 'https://crm.example.com/cb2' } },
    currentRoleIds: [],
  });
  assert.equal(redirect.ssoChanged, true);
  assert.deepEqual(redirect.requiredCapabilities, [CAPABILITY.SSO]);
});

test('字段级：role_ids 集合变更需 role_binding；清空 / 未变不误报', () => {
  const unchanged = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { role_ids: ['r1', 'r2'] },
    currentRoleIds: ['r2', 'r1'],
  });
  assert.equal(unchanged.roleChanged, false);
  assert.deepEqual(unchanged.requiredCapabilities, []);

  const changed = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { role_ids: ['r1', 'r3'] },
    currentRoleIds: ['r1', 'r2'],
  });
  assert.equal(changed.roleChanged, true);
  assert.deepEqual(changed.requiredCapabilities, [CAPABILITY.ROLE_BINDING]);

  const cleared = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { role_ids: [] },
    currentRoleIds: ['r1'],
  });
  assert.equal(cleared.roleChanged, true);
  assert.deepEqual(cleared.requiredCapabilities, [CAPABILITY.ROLE_BINDING]);
});

test('字段级：权限字段出现即需 permission:update（即使值未变化）', () => {
  const unchangedButPresent = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { builtin_api_scope: { permissionCodes: [] }, api_data_scope: baseApp.api_data_scope },
    currentRoleIds: [],
  });
  assert.deepEqual(unchangedButPresent.requiredCapabilities, [CAPABILITY.PERMISSION_UPDATE]);
});

test('字段级：bizdata_scope_codes 变更需 edit；未变更不要求', () => {
  const unchanged = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { bizdata_scope_codes: ['crm'] },
    currentRoleIds: [],
  });
  assert.equal(unchanged.bizdataScopeChanged, false);
  assert.deepEqual(unchanged.requiredCapabilities, []);
  const changed = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: { bizdata_scope_codes: ['crm', 'crm2'] },
    currentRoleIds: [],
  });
  assert.equal(changed.bizdataScopeChanged, true);
  assert.deepEqual(changed.requiredCapabilities, [CAPABILITY.EDIT]);
});

test('字段级：组合变更需要全部对应能力', () => {
  const policy = svc.computeApplicationUpdateCapabilities({
    application: baseApp,
    body: {
      name: 'CRM 2',
      sso_enabled: true,
      api_enabled: true,
      role_ids: ['r9'],
      outbound_webhook_scope: { domainCodes: ['crm'], webhookCodes: [] },
    },
    currentRoleIds: [],
  });
  assert.deepEqual(
    [...policy.requiredCapabilities].sort(),
    [CAPABILITY.EDIT, CAPABILITY.SSO, CAPABILITY.CREDENTIAL, CAPABILITY.ROLE_BINDING, CAPABILITY.PERMISSION_UPDATE].sort(),
  );
});

test('创建字段级：基础字段不要求额外能力；敏感字段需对应能力', () => {
  assert.deepEqual(
    svc.computeApplicationCreateCapabilities({ body: { name: 'x', code: 'x', logo_url: 'l', status: 'ACTIVE', description: 'd' } }).requiredCapabilities,
    [],
  );
  assert.deepEqual(
    svc.computeApplicationCreateCapabilities({ body: { name: 'x', code: 'x', sso_enabled: true } }).requiredCapabilities,
    [CAPABILITY.SSO],
  );
  assert.deepEqual(
    svc.computeApplicationCreateCapabilities({
      body: { name: 'x', code: 'x', sso_config: { client_secret: 'raw-secret' } },
    }).requiredCapabilities.sort(),
    [CAPABILITY.SSO, CAPABILITY.CREDENTIAL].sort(),
  );
  assert.deepEqual(
    svc.computeApplicationCreateCapabilities({ body: { name: 'x', code: 'x', api_connect_config: { app_secret: 's' } } }).requiredCapabilities,
    [CAPABILITY.CREDENTIAL],
  );
  assert.deepEqual(
    svc.computeApplicationCreateCapabilities({ body: { name: 'x', code: 'x', role_ids: [] } }).requiredCapabilities,
    [CAPABILITY.ROLE_BINDING],
  );
  assert.deepEqual(
    svc.computeApplicationCreateCapabilities({
      body: { name: 'x', code: 'x', builtin_api_scope: { permissionCodes: [] }, api_data_scope: {} },
    }).requiredCapabilities,
    [CAPABILITY.PERMISSION_UPDATE],
  );
});

/* ------------------------------------------------------------------ */
/* 读视图组装（注入目录，不访问 DB）                                    */
/* ------------------------------------------------------------------ */

test('读视图：items 带 legacyExempt / appGrantable，三类数组与 legacyExempt 列表一致', async () => {
  const catalogData = makeCatalog({
    business: [{ code: 'crm:customer:list', name: '客户列表' }],
    platform: [
      { code: 'user:account:list', label: '用户列表' },
      { code: 'authorization:role:list', label: '角色列表', appGrantable: false },
    ],
    webhooks: [{ code: 'crm.customer.changed', name: '客户变更' }],
  });
  const summary = await svc.buildApplicationPermissionSummary(
    { application_id: 'app-1', code: 'crm', name: 'CRM', status: 'ACTIVE', api_enabled: true },
    {
      catalogData,
      existingRows: [
        { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: true },
        { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list', legacyExempt: false },
        { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list', legacyExempt: false },
      ],
    },
  );
  assert.equal(summary.readOnly, false);
  assert.equal(summary.isSystemApplication, false);
  assert.deepEqual(summary.businessApis, ['crm:customer:list']);
  assert.deepEqual(summary.platformApis, ['authorization:role:list', 'user:account:list']);
  assert.deepEqual(summary.outboundWebhooks, []);
  assert.deepEqual(summary.legacyExempt, [{ scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list' }]);
  const legacyItem = summary.items.find((item) => item.scopeCode === 'authorization:role:list');
  assert.equal(legacyItem.legacyExempt, true);
  assert.equal(legacyItem.appGrantable, false);
  assert.equal(legacyItem.label, '角色列表');
  assert.ok(Array.isArray(summary.catalog.businessApis));
  assert.ok(Array.isArray(summary.catalog.platformApis));
  assert.ok(Array.isArray(summary.catalog.outboundWebhooks));
});

test('读视图：系统应用 EADAF 返回全量只读', async () => {
  const catalogData = makeCatalog({
    business: [{ code: 'crm:customer:list', name: '客户列表' }],
    platform: [
      { code: 'user:account:list', label: '用户列表' },
      { code: 'authorization:role:list', label: '角色列表', appGrantable: false },
    ],
    webhooks: [{ code: 'crm.customer.changed', name: '客户变更' }],
  });
  const summary = await svc.buildApplicationPermissionSummary(
    { application_id: 'sys', code: 'EADAF', name: 'EADAF', status: 'ACTIVE', api_enabled: true },
    { catalogData },
  );
  assert.equal(summary.readOnly, true);
  assert.equal(summary.isSystemApplication, true);
  assert.deepEqual(summary.platformApis, ['authorization:role:list', 'user:account:list']);
  assert.deepEqual(summary.businessApis, ['crm:customer:list']);
  assert.deepEqual(summary.outboundWebhooks, ['crm.customer.changed']);
  assert.deepEqual(summary.legacyExempt, []);
});

test('列表角标计数：按应用统计 BUSINESS_API 行，忽略其他类型与未请求应用', () => {
  const counts = svc.buildBusinessApiPermissionCounts(
    ['app-1', 'app-2', 'app-3', ' app-1 ', ''],
    [
      { application_id: 'app-1', scope_type: 'BUSINESS_API' },
      { applicationId: 'app-1', scopeType: 'business_api' },
      { application_id: 'app-1', scope_type: 'PLATFORM_API' },
      { application_id: 'app-2', scope_type: 'BUSINESS_API' },
      { application_id: 'app-3', scopeType: 'PLATFORM_API' },
      { application_id: 'ghost', scope_type: 'BUSINESS_API' },
    ],
  );

  // 传入的应用全部初始化；无 BUSINESS_API 行的 app-3 计为 0，未请求的 ghost 不出现
  assert.deepEqual(
    [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    [['app-1', 2], ['app-2', 1], ['app-3', 0]],
  );
  assert.equal(svc.buildBusinessApiPermissionCounts([], []).size, 0);
  assert.equal(svc.buildBusinessApiPermissionCounts(undefined, undefined).size, 0);
});
