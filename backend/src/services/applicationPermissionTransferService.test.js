'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validate: isUuid } = require('uuid');
const transfer = require('./applicationPermissionTransferService');
const perms = require('./applicationPermissionsService');

function makeCatalog() {
  const business = [
    { code: 'crm:customer:list', name: '客户列表', status: 'published', grantable: true },
    { code: 'crm:customer:create', name: '客户创建', status: 'published', grantable: true },
    { code: 'crm:customer:delete', name: '客户删除', status: 'published', grantable: true },
    { code: 'crm:disabled:api', name: '停用', status: 'disabled', grantable: false },
  ];
  const platform = [
    { code: 'user:account:list', label: '用户列表', appGrantable: true, adminCapability: false },
    { code: 'authorization:role:list', label: '角色列表', appGrantable: false, adminCapability: false },
    { code: 'system:feature:read', label: '系统特性', appGrantable: false, adminCapability: false },
  ];
  const webhooks = [
    { code: 'crm.customer.changed', name: '客户变更', status: 'published', grantable: true },
    { code: 'crm.deleted.hook', name: '已删除', status: 'deleted', grantable: false },
  ];
  return {
    catalog: {
      businessApis: business.filter((item) => item.grantable),
      platformApis: platform,
      outboundWebhooks: webhooks.filter((item) => item.grantable),
    },
    maps: {
      businessApis: new Map(business.map((item) => [item.code, item])),
      platformApis: new Map(platform.map((item) => [item.code, item])),
      outboundWebhooks: new Map(webhooks.map((item) => [item.code, item])),
    },
    allBusinessApis: business,
  };
}

const catalog = makeCatalog();

function singleFile({ code = 'crm', permissions = {}, exportedAt = '2026-12-30T00:00:00.000Z' } = {}) {
  return {
    schemaVersion: 1,
    kind: transfer.KIND_SINGLE,
    application: { code },
    permissions: {
      businessApis: [],
      platformApis: [],
      outboundWebhooks: [],
      ...permissions,
    },
    exportedAt,
  };
}

function batchFile(applications = []) {
  return {
    schemaVersion: 1,
    kind: transfer.KIND_BATCH,
    applications,
    exportedAt: '2026-12-30T00:00:00.000Z',
  };
}

function app(overrides = {}) {
  return {
    application_id: 'app-1',
    code: 'crm',
    name: 'CRM',
    status: 'ACTIVE',
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* 导出文件                                                            */
/* ------------------------------------------------------------------ */

test('单应用导出：按设计 4.4 输出稳定 code（排序）与 exportedAt', () => {
  const doc = transfer.buildSingleExportDocument(
    app(),
    [
      { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
      { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' },
      { scopeType: 'OUTBOUND_WEBHOOK', scopeCode: 'crm.customer.changed' },
      { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: true },
    ],
    { exportedAt: '2026-12-30T00:00:00.000Z' },
  );
  assert.equal(doc.schemaVersion, 1);
  assert.equal(doc.kind, 'eadaf.application-permissions');
  assert.deepEqual(doc.application, { code: 'crm' });
  assert.deepEqual(doc.permissions.businessApis, ['crm:customer:create', 'crm:customer:list']);
  assert.deepEqual(doc.permissions.platformApis, ['authorization:role:list', 'user:account:list']);
  assert.deepEqual(doc.permissions.outboundWebhooks, ['crm.customer.changed']);
  assert.equal(doc.exportedAt, '2026-12-30T00:00:00.000Z');
});

test('系统应用 EADAF 不参与单应用 / 批量导出', () => {
  assert.throws(
    () => transfer.buildSingleExportDocument(app({ code: 'EADAF' }), []),
    (error) => error.status === 403 && /EADAF/.test(error.message),
  );
  assert.throws(
    () => transfer.buildBatchExportDocument([{ application: app({ code: 'EADAF' }), items: [] }]),
    (error) => error.status === 403,
  );
});

test('批量导出：按 application code 排序，skipped 一并输出', () => {
  const doc = transfer.buildBatchExportDocument(
    [
      { application: app({ code: 'zapp', application_id: 'z' }), items: [] },
      {
        application: app({ code: 'crm', application_id: 'a' }),
        items: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }],
      },
    ],
    { exportedAt: '2026-12-30T00:00:00.000Z', skipped: [{ code: 'EADAF', reason: '系统应用' }] },
  );
  assert.equal(doc.kind, 'eadaf.application-permissions.batch');
  assert.deepEqual(doc.applications.map((item) => item.code), ['crm', 'zapp']);
  assert.deepEqual(doc.applications[0].permissions.businessApis, ['crm:customer:list']);
  assert.deepEqual(doc.skipped, [{ code: 'EADAF', reason: '系统应用' }]);
});

/* ------------------------------------------------------------------ */
/* 文件解析                                                            */
/* ------------------------------------------------------------------ */

test('parseSingleImportDocument：正常解析并去重；application.code 必须匹配目标应用', () => {
  const parsed = transfer.parseSingleImportDocument(
    singleFile({
      permissions: {
        businessApis: ['crm:customer:list', 'crm:customer:list'],
        platformApis: ['user:account:list'],
        outboundWebhooks: [],
      },
    }),
    { targetApplicationCode: 'crm' },
  );
  // 重复 code 报错但保留首个
  assert.ok(parsed.errors.some((error) => error.code === 'DUPLICATE_CODE'));
  assert.deepEqual(parsed.items, [
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
    { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
  ]);
  assert.throws(
    () => transfer.parseSingleImportDocument(singleFile(), { targetApplicationCode: 'hr' }),
    /不一致/,
  );
});

test('parseSingleImportDocument：kind / schemaVersion / 结构错误 → 400', () => {
  assert.throws(() => transfer.parseSingleImportDocument(batchFile([{ code: 'crm', permissions: {} }])), /批量应用权限文件/);
  assert.throws(() => transfer.parseSingleImportDocument({ ...singleFile(), kind: 'other' }), /kind 应为/);
  assert.throws(() => transfer.parseSingleImportDocument({ ...singleFile(), schemaVersion: 2 }), /schemaVersion=2/);
  assert.throws(() => transfer.parseSingleImportDocument({ ...singleFile(), permissions: [] }), /permissions 必须为对象/);
  assert.throws(
    () => transfer.parseSingleImportDocument(singleFile({ permissions: { businessApis: 'crm:x' } })),
    /必须为字符串数组/,
  );
  assert.throws(
    () => transfer.parseSingleImportDocument({ ...singleFile(), application: {} }),
    /缺少 application.code/,
  );
});

test('parseSingleImportDocument：拒绝域通配符、UUID 与重复 code，并产出 invalidItems', () => {
  const uuid = '550e8400-e29b-41d4-a716-446655440000';
  assert.equal(isUuid(uuid), true);
  const parsed = transfer.parseSingleImportDocument(singleFile({
    permissions: {
      businessApis: ['crm:*', uuid, 'crm:customer:list', 'crm:customer:list'],
      platformApis: ['user:account:list:'],
      outboundWebhooks: [],
    },
  }));
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].scopeCode, 'crm:customer:list');
  assert.equal(parsed.invalidItems.length, 3);
  assert.ok(parsed.invalidItems.every((item) => item.action === 'invalid'));
  assert.ok(parsed.errors.some((error) => /域通配符/.test(error.message)));
  assert.ok(parsed.errors.some((error) => /UUID/.test(error.message)));
  assert.ok(parsed.errors.some((error) => error.code === 'DUPLICATE_CODE'));
});

test('parseBatchImportDocument：按 code 映射，报告重复应用 / 缺失 code / 重复权限', () => {
  const parsed = transfer.parseBatchImportDocument(batchFile([
    { code: 'crm', permissions: { businessApis: ['crm:customer:list'] } },
    { code: 'crm', permissions: { businessApis: ['crm:customer:create'] } },
    { code: 'hr', permissions: { businessApis: ['hr:employee:list', 'hr:employee:list'] } },
    { permissions: {} },
  ]));
  assert.equal(parsed.applications.length, 4);
  assert.equal(parsed.applications[0].applicationCode, 'crm');
  assert.equal(parsed.applications[1].duplicate, true);
  assert.ok(parsed.applications[1].errors.some((error) => error.code === 'DUPLICATE_APPLICATION'));
  assert.equal(parsed.applications[2].applicationCode, 'hr');
  assert.ok(parsed.applications[2].errors.some((error) => error.code === 'DUPLICATE_CODE'));
  assert.equal(parsed.applications[3].applicationCode, '');
  assert.ok(parsed.errors.some((error) => error.code === 'DUPLICATE_APPLICATION'));
  assert.ok(parsed.errors.some((error) => error.code === 'INVALID_APPLICATION_CODE'));
});

test('parseBatchImportDocument：不接受单应用文件 / 空 applications / 错误版本', () => {
  assert.throws(() => transfer.parseBatchImportDocument(singleFile()), /单应用权限文件/);
  assert.throws(() => transfer.parseBatchImportDocument(batchFile([])), /不包含任何应用/);
  assert.throws(
    () => transfer.parseBatchImportDocument({ ...batchFile([{ code: 'crm', permissions: {} }]), schemaVersion: 9 }),
    /schemaVersion=9/,
  );
});

test('parseImportRequest：兼容 file 为 JSON 字符串；mode 默认 merge', () => {
  const { file, mode } = transfer.parseImportRequest({ file: JSON.stringify(singleFile()) });
  assert.equal(mode, 'merge');
  assert.equal(file.application.code, 'crm');
  assert.throws(() => transfer.parseImportRequest({ file: '{bad' }), /不是合法的 JSON/);
  assert.throws(() => transfer.parseImportRequest({ file: singleFile(), mode: 'overwrite' }), /mode 只能为/);
});

/* ------------------------------------------------------------------ */
/* 单应用预览                                                          */
/* ------------------------------------------------------------------ */

function preview(overrides = {}) {
  return transfer.buildParsedImportPreview({
    parsed: { items: [], errors: [], invalidItems: [] },
    existingItems: [],
    catalog,
    mode: 'merge',
    ceilingPolicy: null,
    isSuperAdmin: false,
    hasUserAccess: true,
    hasLegacyExempt: false,
    appBoundOrgCodes: [],
    ...overrides,
  });
}

test('merge 预览：只追加、已存在记 exists；actions 符合前端约定', () => {
  const result = preview({
    parsed: {
      items: [
        { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
        { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' },
      ],
      errors: [],
      invalidItems: [],
    },
    existingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list', legacyExempt: false }],
    mode: 'merge',
  });
  assert.equal(result.canApply, true);
  assert.equal(result.summary.added, 1);
  assert.equal(result.summary.existing, 1);
  assert.equal(result.summary.removed, 0);
  assert.deepEqual(result.items.map((item) => item.action), ['exists', 'add']);
  assert.equal(result.plan.added[0].scopeCode, 'crm:customer:create');
  assert.equal(result.requiresUserAccess, undefined);
  assert.equal(result.summary.requiresUserAccess, true);
  assert.equal(result.userAccessImpact.available, true);
});

test('replace 预览：列出将移除项；legacy_exempt 若仍出现在文件中则保留', () => {
  const existing = [
    { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list', legacyExempt: true },
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list', legacyExempt: false },
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create', legacyExempt: false },
  ];
  const result = preview({
    parsed: {
      items: [
        { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list' },
        { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
      ],
      errors: [],
      invalidItems: [],
    },
    existingItems: existing,
    mode: 'replace',
    isSuperAdmin: true,
    hasLegacyExempt: true,
  });
  assert.equal(result.canApply, true);
  assert.deepEqual(result.plan.removed.map((item) => item.scopeCode), ['crm:customer:create']);
  const removed = result.items.find((item) => item.action === 'remove');
  assert.equal(removed.scopeCode, 'crm:customer:create');
  const kept = result.items.find((item) => item.scopeCode === 'authorization:role:list');
  assert.equal(kept.action, 'exists');
  assert.equal(kept.legacyExempt, true);
  assert.equal(result.summary.removed, 1);
});

test('含 legacy_exempt 的应用：非超管预览可见但 canApply=false（LEGACY_EXEMPT_APP）', () => {
  const result = preview({
    parsed: { items: [{ scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' }], errors: [], invalidItems: [] },
    existingItems: [{ scopeType: 'PLATFORM_API', scopeCode: 'system:feature:read', legacyExempt: true }],
    mode: 'merge',
    isSuperAdmin: false,
    hasLegacyExempt: true,
  });
  assert.equal(result.canApply, false);
  assert.ok(result.errors.some((error) => error.code === 'LEGACY_EXEMPT_APP'));
  assert.equal(transfer.resolveImportFailureStatus(result.errors), 403);
});

test('业务 API 变更缺少 user_access：预览 canApply=false + USER_ACCESS_REQUIRED；仅平台接口则通过', () => {
  const denied = preview({
    parsed: { items: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }], errors: [], invalidItems: [] },
    existingItems: [],
    hasUserAccess: false,
  });
  assert.equal(denied.canApply, false);
  assert.ok(denied.errors.some((error) => error.code === 'USER_ACCESS_REQUIRED'));
  assert.equal(denied.summary.requiresUserAccess, true);

  const platformOnly = preview({
    parsed: { items: [{ scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' }], errors: [], invalidItems: [] },
    hasUserAccess: false,
  });
  assert.equal(platformOnly.canApply, true);
  assert.equal(platformOnly.summary.requiresUserAccess, false);
});

test('文件含不存在 / 不可授权 code：预览给出 invalid / forbidden，canApply=false', () => {
  const result = preview({
    parsed: {
      items: [
        { scopeType: 'BUSINESS_API', scopeCode: 'crm:not:exist' },
        { scopeType: 'PLATFORM_API', scopeCode: 'authorization:role:list' },
        { scopeType: 'BUSINESS_API', scopeCode: 'crm:disabled:api' },
      ],
      errors: [],
      invalidItems: [],
    },
  });
  const byCode = Object.fromEntries(result.items.map((item) => [item.scopeCode, item.action]));
  assert.equal(byCode['crm:not:exist'], 'invalid');
  assert.equal(byCode['authorization:role:list'], 'forbidden');
  assert.equal(byCode['crm:disabled:api'], 'forbidden');
  assert.equal(result.canApply, false);
  assert.equal(result.summary.invalid, 1);
  assert.equal(result.summary.forbidden, 2);
  assert.equal(transfer.resolveImportFailureStatus(result.errors), 403);
});

test('文件格式错误项（域通配符等）并入预览 errors / items / summary.invalid', () => {
  const parsed = transfer.parseSingleImportDocument(singleFile({
    permissions: { businessApis: ['crm:*', 'crm:customer:list'] },
  }));
  const result = preview({ parsed, existingItems: [], mode: 'merge' });
  assert.equal(result.canApply, false);
  assert.equal(result.summary.totalIncoming, 2);
  assert.equal(result.summary.invalid, 1);
  assert.ok(result.items.some((item) => item.action === 'invalid'));
  assert.ok(result.errors.some((error) => error.code === 'INVALID_CODE_FORMAT'));
});

test('ceiling 限制：目标业务 API 超出上限 → forbidden；当前权限超限 → CEILING_CURRENT', () => {
  const main = perms.normalizeCeiling([
    { scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' },
    { scopeType: 'PLATFORM_API', scopeCode: 'user:account:list' },
  ]);
  const overTarget = preview({
    parsed: { items: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' }], errors: [], invalidItems: [] },
    ceilingPolicy: { main, userAccess: null },
  });
  assert.equal(overTarget.canApply, false);
  assert.equal(overTarget.items[0].action, 'forbidden');

  const overCurrent = preview({
    parsed: { items: [], errors: [], invalidItems: [] },
    existingItems: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:create' }],
    mode: 'merge',
    ceilingPolicy: { main, userAccess: null },
  });
  assert.equal(overCurrent.canApply, false);
  assert.ok(overCurrent.errors.some((error) => error.code === 'CEILING_CURRENT'));
  assert.equal(transfer.resolveImportFailureStatus(overCurrent.errors), 403);
});

test('预览提示「随应用组织范围」用户访问影响', () => {
  const result = preview({
    parsed: { items: [{ scopeType: 'BUSINESS_API', scopeCode: 'crm:customer:list' }], errors: [], invalidItems: [] },
    appBoundOrgCodes: ['crm:customer:list'],
  });
  assert.equal(result.canApply, true);
  assert.deepEqual(result.userAccessImpact.appBoundOrgAdded, ['crm:customer:list']);
  assert.ok(result.userAccessImpact.notes.some((note) => note.includes('随应用组织范围')));
});

/* ------------------------------------------------------------------ */
/* 批量结果与状态映射                                                  */
/* ------------------------------------------------------------------ */

test('summarizeBatchResults：统计各状态并给出 canApply', () => {
  const summary = transfer.summarizeBatchResults([
    { status: 'ok' },
    { status: 'ok' },
    { status: 'invalid' },
    { status: 'forbidden' },
    { status: 'not_found' },
    { status: 'system' },
  ], { mode: 'merge' });
  assert.equal(summary.total, 6);
  assert.equal(summary.ok, 2);
  assert.equal(summary.invalid, 1);
  assert.equal(summary.forbidden, 1);
  assert.equal(summary.not_found, 1);
  assert.equal(summary.system, 1);
  assert.equal(summary.canApply, true);
  assert.equal(transfer.summarizeBatchResults([{ status: 'not_found' }]).canApply, false);
});

test('resolveImportFailureStatus：403 类错误返回 403，其余 400', () => {
  assert.equal(transfer.resolveImportFailureStatus([{ status: 403 }]), 403);
  assert.equal(transfer.resolveImportFailureStatus([{ code: 'LEGACY_EXEMPT_APP' }]), 403);
  assert.equal(transfer.resolveImportFailureStatus([{ code: 'INVALID_SCOPE', status: 400 }]), 400);
  assert.equal(transfer.resolveImportFailureStatus([]), 400);
});

test('导出文件名安全化并带时间戳', () => {
  const single = transfer.buildSingleExportFilename('crm/app name', new Date('2026-12-30T01:02:03Z'));
  assert.match(single, /^crm-app-name-permissions-\d{8}-\d{6}\.json$/);
  assert.match(transfer.buildBatchExportFilename(new Date('2026-12-30T01:02:03Z')), /^eadaf-application-permissions-batch-\d{8}-\d{6}\.json$/);
});
