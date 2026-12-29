const test = require('node:test');
const assert = require('node:assert/strict');
const SystemController = require('./systemController');
const developerSecretService = require('../services/system/developerSecretService');
const systemService = require('../services/system/systemService');
const threeMember = require('../services/system/threeMember');
const approvalService = require('../services/system/threeMemberApprovalService');

/**
 * system:features:update 的根分支（权限 v3 §5 / D13 / D16）：
 * - 三员基线（开启 / 改指派 / 最终关闭）只有直接超管能改；
 * - 三员系统管理员仍可提交「关闭三员」审批，但审批不会被自动执行；
 * - 开发者密钥开关只允许直接超管（三员系统管理员不再放行）。
 */

function makeCtx({ body, user }) {
  return {
    status: 200,
    body: null,
    state: { user },
    request: { body },
  };
}

test('非超管（三员系统管理员）不能开关开发者密钥：403 且不写设置', async (t) => {
  t.after(() => t.mock.restoreAll());
  let updateCalled = false;
  t.mock.method(developerSecretService, 'isSuperAdminUser', async () => false);
  t.mock.method(systemService, 'updateSystemFeatures', async () => {
    updateCalled = true;
    return { developerSecretEnabled: true };
  });
  const ctx = makeCtx({
    user: { user_id: 'u-sys', three_member_role: 'system_admin' },
    body: { developerSecretEnabled: true },
  });
  await SystemController.updateFeatures(ctx);
  assert.equal(ctx.status, 403);
  assert.match(ctx.body.message, /只有超级管理员/);
  assert.equal(updateCalled, false);
});

test('非超管不能开启三员或修改三员指派：403', async (t) => {
  t.after(() => t.mock.restoreAll());
  let updateCalled = false;
  t.mock.method(developerSecretService, 'isSuperAdminUser', async () => false);
  t.mock.method(threeMember, 'isThreeMemberEnabled', async () => false);
  t.mock.method(threeMember, 'getThreeMemberRole', async () => null);
  t.mock.method(systemService, 'updateSystemFeatures', async () => {
    updateCalled = true;
    return {};
  });

  for (const body of [
    { threeMemberEnabled: true, threeMemberAssignments: { system_admin: 'a', security_admin: 'b', auditor: 'c' } },
    { threeMemberAssignments: { system_admin: 'a', security_admin: 'b', auditor: 'c' } },
  ]) {
    const ctx = makeCtx({ user: { user_id: 'u-sys', three_member_role: 'system_admin' }, body });
    await SystemController.updateFeatures(ctx);
    assert.equal(ctx.status, 403);
    assert.match(ctx.body.message, /只有超级管理员/);
  }
  assert.equal(updateCalled, false);
});

test('三员系统管理员提交关闭三员：仍走审批入队（202），不直接执行', async (t) => {
  t.after(() => t.mock.restoreAll());
  let updateCalled = false;
  let queuedAction = null;
  t.mock.method(developerSecretService, 'isSuperAdminUser', async () => false);
  t.mock.method(threeMember, 'isThreeMemberEnabled', async () => true);
  t.mock.method(threeMember, 'getThreeMemberRole', async () => 'system_admin');
  t.mock.method(approvalService, 'findInFlightThreeMemberDisable', async () => null);
  t.mock.method(approvalService, 'queueSystemAdminAction', async (ctx, action) => {
    queuedAction = action;
    ctx.status = 200;
    ctx.body = { code: 202, message: '已提交审批', data: { approvalId: 'approval-1' } };
    return true;
  });
  t.mock.method(systemService, 'updateSystemFeatures', async () => {
    updateCalled = true;
    return { threeMemberEnabled: false };
  });

  const ctx = makeCtx({
    user: { user_id: 'u-sys', three_member_role: 'system_admin' },
    body: { threeMemberEnabled: false },
  });
  await SystemController.updateFeatures(ctx);

  assert.equal(ctx.body.code, 202);
  assert.equal(queuedAction?.actionType, 'disable_three_member');
  assert.match(queuedAction.summary, /不会自动授予超级管理员/);
  assert.equal(updateCalled, false, '审批提交阶段不得关闭三员或补授超管');
});

test('有已批准待超管确认的关闭三员申请时，系统管理员重复提交返回 202 并提示待超管确认', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(developerSecretService, 'isSuperAdminUser', async () => false);
  t.mock.method(threeMember, 'isThreeMemberEnabled', async () => true);
  t.mock.method(threeMember, 'getThreeMemberRole', async () => 'system_admin');
  t.mock.method(approvalService, 'findInFlightThreeMemberDisable', async () => ({
    id: 'approval-2',
    status: 'awaiting_super_admin',
    summary: '关闭三员管理',
  }));

  const ctx = makeCtx({
    user: { user_id: 'u-sys', three_member_role: 'system_admin' },
    body: { threeMemberEnabled: false },
  });
  await SystemController.updateFeatures(ctx);
  assert.equal(ctx.body.code, 202);
  assert.match(ctx.body.message, /待超级管理员确认执行/);
});

test('直接超管关闭三员：直接执行，并收口待确认审批单（补授仅随根操作发生）', async (t) => {
  t.after(() => t.mock.restoreAll());
  let updatePayload = null;
  let closeInput = null;
  const grant = { grantedUserIds: ['u-sys', 'u-sec'], grantedUserNames: ['系统管理员', '安全保密管理员'] };
  t.mock.method(developerSecretService, 'isSuperAdminUser', async () => true);
  t.mock.method(systemService, 'updateSystemFeatures', async (payload, options) => {
    updatePayload = payload;
    options?.onThreeMemberDisabled?.(grant);
    return { threeMemberEnabled: false };
  });
  t.mock.method(approvalService, 'closeThreeMemberDisableApprovalsByRoot', async (input) => {
    closeInput = input;
    return { closedIds: [] };
  });

  const ctx = makeCtx({
    user: { user_id: 'u-root' },
    body: { threeMemberEnabled: false },
  });
  await SystemController.updateFeatures(ctx);

  assert.equal(ctx.body.code, 200);
  assert.deepEqual(updatePayload, { threeMemberEnabled: false });
  assert.deepEqual(closeInput.grant, grant, '根确认结果应写入审批收口记录');
  assert.equal(ctx.state.auditContext.new_data.threeMemberEnabled, false);
  assert.deepEqual(ctx.state.auditContext.new_data.superAdminGrant, grant);
});

test('直接超管开关开发者密钥：允许执行', async (t) => {
  t.after(() => t.mock.restoreAll());
  let updatePayload = null;
  t.mock.method(developerSecretService, 'isSuperAdminUser', async () => true);
  t.mock.method(systemService, 'updateSystemFeatures', async (payload) => {
    updatePayload = payload;
    return { developerSecretEnabled: true };
  });

  const ctx = makeCtx({
    user: { user_id: 'u-root' },
    body: { developerSecretEnabled: true },
  });
  await SystemController.updateFeatures(ctx);
  assert.equal(ctx.body.code, 200);
  assert.deepEqual(updatePayload, { developerSecretEnabled: true });
});

test('非直接超管调用关闭三员审批时，不会因 getDirectSuperAdmin 缓存误放行', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(developerSecretService, 'isSuperAdminUser', async () => false);
  t.mock.method(threeMember, 'isThreeMemberEnabled', async () => true);
  t.mock.method(threeMember, 'getThreeMemberRole', async () => 'security_admin');
  const ctx = makeCtx({
    user: { user_id: 'u-sec', three_member_role: 'security_admin' },
    body: { threeMemberEnabled: false },
  });
  await SystemController.updateFeatures(ctx);
  assert.equal(ctx.status, 403);
});
