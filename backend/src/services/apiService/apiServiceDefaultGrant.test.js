const test = require('node:test');
const assert = require('node:assert/strict');
const { UserPermissionGrant } = require('../../models');
const { ensureDefaultAppBoundOrgGrant } = require('./apiServiceService');

/**
 * 权限 v3 设计 3.7 / 6.2.4：新建业务 API 默认写入 BUSINESS_API 的 app_bound_org 来源。
 * 该来源只有应用权限也包含此 API 时才可能命中，不会扩大旧行为。
 */

test('新建业务 API：默认写入 BUSINESS_API:app_bound_org（事务内）', async (t) => {
  t.after(() => t.mock.restoreAll());
  let createArgs = null;
  t.mock.method(UserPermissionGrant, 'findOne', async () => null);
  t.mock.method(UserPermissionGrant, 'create', async (row, options) => {
    createArgs = { row, options };
    return row;
  });

  const transaction = { id: 'tx-1' };
  const result = await ensureDefaultAppBoundOrgGrant({
    code: 'orders:list',
    createdBy: 'u-creator',
    transaction,
  });

  assert.deepEqual(result, { created: true });
  assert.ok(createArgs, '应写入默认授权');
  assert.deepEqual(createArgs.row, {
    scope_type: 'BUSINESS_API',
    scope_code: 'orders:list',
    subject_type: 'app_bound_org',
    subject_id: '',
    include_descendants: false,
    management_scope: null,
    created_by: 'u-creator',
  });
  assert.equal(createArgs.options.transaction, transaction);
});

test('默认来源已存在时不重复写入（幂等）', async (t) => {
  t.after(() => t.mock.restoreAll());
  let created = false;
  t.mock.method(UserPermissionGrant, 'findOne', async () => ({ id: 'grant-1' }));
  t.mock.method(UserPermissionGrant, 'create', async () => {
    created = true;
    return {};
  });

  const result = await ensureDefaultAppBoundOrgGrant({ code: 'orders:list', createdBy: 'u-1' });
  assert.deepEqual(result, { created: false, existing: true });
  assert.equal(created, false);
});

test('缺少业务 API code 时不写入', async (t) => {
  t.after(() => t.mock.restoreAll());
  let touched = false;
  t.mock.method(UserPermissionGrant, 'findOne', async () => {
    touched = true;
    return null;
  });
  const result = await ensureDefaultAppBoundOrgGrant({ code: '   ' });
  assert.deepEqual(result, { created: false, skipped: true });
  assert.equal(touched, false);
});
