const test = require('node:test');
const assert = require('node:assert/strict');
const { User, UserRole, Role } = require('../../models');
const systemService = require('./systemService');
const {
  planApprovalDecision,
  isRootConfirmAction,
  isProtectedRootTarget,
  pickApprovalFeatureUpdates,
  execute,
  rootConfirm,
  AWAITING_SUPER_ADMIN,
  THREE_MEMBER_DISABLE_ACTION,
  RESTORE_BACKUP_ACTION,
} = require('./threeMemberApprovalService');

/**
 * 权限 v3 D16：审批不是根权限执行授权。
 * - 关闭三员审批通过 → 仅进入待超管确认，绝不自动补授 SUPER_ADMIN；
 * - 恢复备份审批通过 → 仅进入待超管确认，绝不自动 restore；
 * - 普通审批修改目标账号时，直接 SUPER_ADMIN 目标受根对象保护；
 * - 只有直接超管可以确认 R0 审批结果。
 */

test('R0 审批动作识别：关闭三员与恢复备份', () => {
  assert.equal(isRootConfirmAction(THREE_MEMBER_DISABLE_ACTION), true);
  assert.equal(isRootConfirmAction(RESTORE_BACKUP_ACTION), true);
  assert.equal(isRootConfirmAction('user_status'), false);
  assert.equal(isRootConfirmAction('log_rotation'), false);
});

test('关闭三员审批通过：只标记待超管确认，不执行（不会自动补授 SUPER_ADMIN）', () => {
  const plan = planApprovalDecision({
    actionType: THREE_MEMBER_DISABLE_ACTION,
    decision: 'approved',
  });
  assert.deepEqual(plan, {
    status: AWAITING_SUPER_ADMIN,
    execute: false,
    awaitingRootConfirmation: true,
  });
  assert.notEqual(plan.status, 'approved');
});

test('恢复备份审批通过：只标记待超管确认，不执行 restore', () => {
  const plan = planApprovalDecision({
    actionType: RESTORE_BACKUP_ACTION,
    decision: 'approved',
  });
  assert.deepEqual(plan, {
    status: AWAITING_SUPER_ADMIN,
    execute: false,
    awaitingRootConfirmation: true,
  });
});

test('普通审批通过仍按原流程执行；任何驳回都不执行', () => {
  assert.deepEqual(
    planApprovalDecision({ actionType: 'user_status', decision: 'approved' }),
    { status: 'approved', execute: true, awaitingRootConfirmation: false },
  );
  for (const actionType of [THREE_MEMBER_DISABLE_ACTION, RESTORE_BACKUP_ACTION, 'user_status']) {
    assert.deepEqual(
      planApprovalDecision({ actionType, decision: 'rejected' }),
      { status: 'rejected', execute: false, awaitingRootConfirmation: false },
    );
  }
});

test('execute() 硬拒绝根权限动作：任何调用路径都不能自动关闭三员 / 恢复备份', async () => {
  await assert.rejects(
    () => execute({ action_type: THREE_MEMBER_DISABLE_ACTION, payload: {} }),
    (error) => error.status === 403 && error.error_code === 'ROOT_CONFIRMATION_REQUIRED',
  );
  await assert.rejects(
    () => execute({ action_type: RESTORE_BACKUP_ACTION, payload: { filepath: '/tmp/x.dump' } }),
    (error) => error.status === 403 && error.error_code === 'ROOT_CONFIRMATION_REQUIRED',
  );
});

test('根对象保护：直接 SUPER_ADMIN 目标不能被审批停用 / 删除 / 重置密码', () => {
  for (const actionType of ['user_status', 'user_delete', 'reset_password']) {
    assert.equal(isProtectedRootTarget({ actionType, targetIsSuperAdmin: true }), true);
  }
  assert.equal(isProtectedRootTarget({ actionType: 'user_status', targetIsSuperAdmin: false }), false);
  assert.equal(isProtectedRootTarget({ actionType: 'log_rotation', targetIsSuperAdmin: true }), false);
});

test('execute(user_status)：目标是超管时拒绝停用且不写库', async (t) => {
  let updated = false;
  const fakeUser = {
    user_id: 'root-1',
    username: 'root',
    status: 'ACTIVE',
    update: async () => { updated = true; },
  };
  t.after(() => t.mock.restoreAll());
  t.mock.method(User, 'findByPk', async () => fakeUser);
  t.mock.method(UserRole, 'findAll', async () => [{ role_id: 'role-super' }]);
  t.mock.method(Role, 'findOne', async () => ({ role_id: 'role-super', code: 'SUPER_ADMIN' }));

  await assert.rejects(
    () => execute({ action_type: 'user_status', payload: { userId: 'root-1', status: 'DISABLED' } }),
    (error) => error.status === 403 && error.error_code === 'ROOT_TARGET_PROTECTED',
  );
  assert.equal(updated, false, '根对象保护触发时不得更新目标用户');
});

test('execute(user_status)：普通用户仍可经审批停用', async (t) => {
  let updatedStatus = null;
  const fakeUser = {
    user_id: 'u-2',
    username: 'bob',
    status: 'ACTIVE',
    update: async (patch) => { updatedStatus = patch.status; },
  };
  t.after(() => t.mock.restoreAll());
  t.mock.method(User, 'findByPk', async () => fakeUser);
  t.mock.method(UserRole, 'findAll', async () => [{ role_id: 'role-normal' }]);
  t.mock.method(Role, 'findOne', async () => null);

  await execute({ action_type: 'user_status', payload: { userId: 'u-2', status: 'DISABLED' } });
  assert.equal(updatedStatus, 'DISABLED');
});

test('execute(user_delete)：目标是超管时拒绝删除', async (t) => {
  let deleted = false;
  const fakeUser = {
    user_id: 'root-1',
    username: 'root',
    status: 'ACTIVE',
    softDelete: async () => { deleted = true; },
    destroy: async () => { deleted = true; },
  };
  t.after(() => t.mock.restoreAll());
  t.mock.method(User, 'findByPk', async () => fakeUser);
  t.mock.method(UserRole, 'findAll', async () => [{ role_id: 'role-super' }]);
  t.mock.method(Role, 'findOne', async () => ({ role_id: 'role-super', code: 'SUPER_ADMIN' }));

  await assert.rejects(
    () => execute({ action_type: 'user_delete', payload: { userId: 'root-1' } }),
    (error) => error.status === 403 && error.error_code === 'ROOT_TARGET_PROTECTED',
  );
  assert.equal(deleted, false);
});

test('rootConfirm：没有根主体身份时直接拒绝', async () => {
  await assert.rejects(
    () => rootConfirm({ state: {} }, 'approval-1', 'approved'),
    (error) => error.status === 403 && error.error_code === 'ROOT_CONFIRMATION_REQUIRED',
  );
});

test('rootConfirm：三员系统管理员等非直接超管不能确认', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(UserRole, 'findAll', async () => [{ role_id: 'role-normal' }]);
  t.mock.method(Role, 'findOne', async () => null);

  await assert.rejects(
    () => rootConfirm({ state: { user: { user_id: 'u-admin' } } }, 'approval-1', 'approved'),
    (error) => error.status === 403 && error.error_code === 'ROOT_CONFIRMATION_REQUIRED',
  );
});

test('普通审批只允许写非根功能开关：payload 里的三员/开发者密钥根开关被丢弃', () => {
  assert.deepEqual(
    pickApprovalFeatureUpdates('log_rotation', {
      logMaxSize: '20m',
      threeMemberEnabled: false,
      threeMemberAssignments: { system_admin: 'x' },
      developerSecretEnabled: true,
    }),
    { logMaxSize: '20m' },
  );
  assert.deepEqual(
    pickApprovalFeatureUpdates('auth_token_ttl', {
      jwtExpiresIn: '24h',
      threeMemberEnabled: false,
    }),
    { jwtExpiresIn: '24h' },
  );
  assert.deepEqual(
    pickApprovalFeatureUpdates('allow_browser_api_key', {
      allowBrowserApiKey: true,
      developerSecretEnabled: true,
    }),
    { allowBrowserApiKey: true },
  );
  assert.deepEqual(pickApprovalFeatureUpdates('file_storage', { threeMemberEnabled: false }), {});
});

test('execute(log_rotation)：即使审批 payload 被塞入根开关，也不会写入三员/开发者密钥', async (t) => {
  t.after(() => t.mock.restoreAll());
  let captured = null;
  t.mock.method(systemService, 'updateSystemFeatures', async (payload) => {
    captured = payload;
    return {};
  });
  await execute({
    action_type: 'log_rotation',
    payload: {
      features: {
        logMaxSize: '50m',
        threeMemberEnabled: false,
        threeMemberAssignments: { system_admin: 'attacker' },
        developerSecretEnabled: true,
      },
    },
  });
  assert.deepEqual(captured, { logMaxSize: '50m' });
});
