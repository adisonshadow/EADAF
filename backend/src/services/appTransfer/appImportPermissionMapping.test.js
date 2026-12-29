const test = require('node:test');
const assert = require('node:assert/strict');
const { ApplicationPermission } = require('../../models');
const {
  deriveBusinessApiApplicationPermissions,
  ImportContext,
} = require('./appImportService');

/**
 * 权限 v3 整包导入映射（R0）：
 * - 旧 `bizdata.api_service_permissions` 的 application 行 → application_permissions(BUSINESS_API)；
 * - 包内 application.builtin_api_scope → application_permissions(PLATFORM_API)；
 * - 高风险/管理面平台接口按存量标 legacy_exempt，不因导入丢失旧授权，也不允许再新增；
 * - role/department 用户行仍只写旧表（报告里说明）。
 */

const SOURCE_APP = '11111111-1111-4111-8111-111111111111';
const TARGET_APP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SERVICE_1 = '22222222-2222-4222-8222-222222222222';
const SERVICE_2 = '33333333-3333-4333-8333-333333333333';
const CREATED_BY = '44444444-4444-4444-8444-444444444444';

test('旧 API 应用名单 → BUSINESS_API 应用权限：仅映射源应用本身并去重', () => {
  const result = deriveBusinessApiApplicationPermissions({
    permissions: [
      { api_service_id: SERVICE_1, grant_type: 'application', grant_id: SOURCE_APP },
      { api_service_id: SERVICE_1, grant_type: 'application', grant_id: SOURCE_APP }, // 重复
      { api_service_id: SERVICE_2, grant_type: 'application', grant_id: SOURCE_APP },
      { api_service_id: SERVICE_2, grant_type: 'application', grant_id: '99999999-9999-4999-8999-999999999999' }, // 其他应用
      { api_service_id: SERVICE_2, grant_type: 'role', grant_id: 'role-1' },
      { api_service_id: SERVICE_2, grant_type: 'department', grant_id: 'dept-1' },
      { api_service_id: SERVICE_2, grant_type: 'integration_key', grant_id: 'key-1' },
      { api_service_id: 'unknown-service', grant_type: 'application', grant_id: SOURCE_APP },
    ],
    sourceAppId: SOURCE_APP,
    targetAppId: TARGET_APP,
    serviceCodeBySourceId: new Map([[SERVICE_1, 'orders:list'], [SERVICE_2, 'orders:detail']]),
  });

  assert.deepEqual(result.rows, [
    { applicationId: TARGET_APP, scopeType: 'BUSINESS_API', scopeCode: 'orders:list', legacyExempt: false },
    { applicationId: TARGET_APP, scopeType: 'BUSINESS_API', scopeCode: 'orders:detail', legacyExempt: false },
  ]);
  assert.deepEqual(result.missingServiceIds, ['unknown-service']);
});

test('没有目标应用（未导入/跳过）时不产生 BUSINESS_API 映射行', () => {
  const result = deriveBusinessApiApplicationPermissions({
    permissions: [{ api_service_id: SERVICE_1, grant_type: 'application', grant_id: SOURCE_APP }],
    sourceAppId: SOURCE_APP,
    targetAppId: null,
    serviceCodeBySourceId: new Map([[SERVICE_1, 'orders:list']]),
  });
  assert.deepEqual(result.rows, []);
});

test('包内 builtin_api_scope → PLATFORM_API 应用权限：普通/高风险/console 分类正确', async (t) => {
  t.after(() => t.mock.restoreAll());
  const created = [];
  t.mock.method(ApplicationPermission, 'findOne', async () => null);
  t.mock.method(ApplicationPermission, 'create', async (row) => {
    created.push(row);
    return row;
  });

  const ctx = new ImportContext({}, 'overwrite', { createdBy: CREATED_BY });
  const section = { notes: [] };
  const result = await ctx.syncLegacyBuiltinApiPermissions({
    sourceApplication: {
      builtin_api_scope: {
        permissionCodes: [
          'storage:bucket:list', // appGrantable=true
          'system:features:get', // appGrantable=false（存量保留）
          'console:authorization:permission_grant:read', // console 能力，不可授予应用
        ],
      },
    },
    targetAppId: TARGET_APP,
    transaction: { id: 'tx-1' },
    section,
  });

  assert.equal(result.mapped, 3);
  assert.equal(result.legacyExempt, 2);
  const byCode = new Map(created.map((row) => [row.scope_code, row]));
  assert.equal(byCode.get('storage:bucket:list').legacy_exempt, false);
  assert.equal(byCode.get('system:features:get').legacy_exempt, true);
  assert.equal(byCode.get('console:authorization:permission_grant:read').legacy_exempt, true);
  for (const row of created) {
    assert.equal(row.application_id, TARGET_APP);
    assert.equal(row.scope_type, 'PLATFORM_API');
    assert.equal(row.created_by, CREATED_BY);
  }
  assert.match(section.notes[0], /PLATFORM_API/);
  assert.match(section.notes[0], /legacy_exempt/);
});

test('application_permissions 映射幂等；已有 legacy_exempt 只升不降', async (t) => {
  t.after(() => t.mock.restoreAll());
  let existingRow = null;
  let updatePayload = null;
  t.mock.method(ApplicationPermission, 'findOne', async () => existingRow);
  t.mock.method(ApplicationPermission, 'create', async (row) => {
    existingRow = { ...row, legacy_exempt: Boolean(row.legacy_exempt), update: async (patch) => { Object.assign(existingRow, patch); } };
    return existingRow;
  });

  const ctx = new ImportContext({}, 'overwrite', { createdBy: CREATED_BY });
  const tx = { id: 'tx-2' };

  const first = await ctx.upsertApplicationPermission({
    applicationId: TARGET_APP, scopeType: 'PLATFORM_API', scopeCode: 'system:features:get', legacyExempt: true, transaction: tx,
  });
  assert.deepEqual(first, { created: true, updated: false });

  // 再次写入同一项 → 已存在且已是 legacy_exempt，不更新
  existingRow.update = async (patch) => { updatePayload = patch; };
  const second = await ctx.upsertApplicationPermission({
    applicationId: TARGET_APP, scopeType: 'PLATFORM_API', scopeCode: 'system:features:get', legacyExempt: true, transaction: tx,
  });
  assert.deepEqual(second, { created: false, updated: false, existing: true });
  assert.equal(updatePayload, null);

  // 普通业务 API 写入后再次遇到 legacy_exempt=true 的旧行 → 不降级
  existingRow = { legacy_exempt: true, update: async () => { throw new Error('不应降级 legacy_exempt'); } };
  const third = await ctx.upsertApplicationPermission({
    applicationId: TARGET_APP, scopeType: 'BUSINESS_API', scopeCode: 'orders:list', legacyExempt: false, transaction: tx,
  });
  assert.deepEqual(third, { created: false, updated: false, existing: true });
});
