'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { Role, User, UserRole } = require('../../models');
const developerSecretService = require('../system/developerSecretService');
const userPermissionService = require('./userPermissionService');
const guard = require('./iamRootGuard');

/**
 * 权限 v3 IAM 根对象保护 / 目标上限守卫单测。
 * 全部通过 t.mock 注入，不依赖真实数据库。
 */

const ROOT_CTX = { state: { developerSecret: { secret_id: 'dev-root' } } };
const NON_ROOT_CTX = { state: { user: { user_id: 'u-operator' } } };
const SUPER_ROLE = { role_id: 'r-super', role_name: '超级管理员', code: 'SUPER_ADMIN', status: 'ACTIVE' };
const HIGH_ROLE = { role_id: 'r-high', role_name: '高权限角色', code: 'high', status: 'ACTIVE' };
const LOW_ROLE = { role_id: 'r-low', role_name: '低权限角色', code: 'low', status: 'ACTIVE' };

function mockActorEffects(t, { actorKeys = [], targetUserKeys = {}, rootUsers = [], roleKeys = {} } = {}) {
  t.after(() => t.mock.restoreAll());
  t.mock.method(developerSecretService, 'isSuperAdminUser', async (id) => rootUsers.includes(String(id)));
  t.mock.method(userPermissionService, 'getEffectiveForUser', async (id) => {
    if (String(id) === 'u-operator') {
      return { superAdmin: false, items: actorKeys.map((key) => splitKey(key)) };
    }
    const keys = targetUserKeys[String(id)] || [];
    return { superAdmin: keys === null, items: keys === null ? [] : keys.map((key) => splitKey(key)) };
  });
  t.mock.method(userPermissionService, 'getEffectiveForRole', async (id) => {
    const keys = roleKeys[String(id)] || [];
    return { superAdmin: keys === null, items: keys === null ? [] : keys.map((key) => splitKey(key)) };
  });
}

function splitKey(key) {
  const idx = key.indexOf(':');
  return { scopeType: key.slice(0, idx), scopeCode: key.slice(idx + 1) };
}

function mockRoleFindAll(t, roles) {
  t.mock.method(Role, 'findAll', async (options) => {
    const ids = (options?.where?.role_id?.[Op.in] || []).map(String);
    return roles.filter((role) => ids.includes(String(role.role_id)));
  });
}

test('isSuperAdminRole：仅识别 SUPER_ADMIN（忽略大小写/空白）', () => {
  assert.equal(guard.isSuperAdminRole(SUPER_ROLE), true);
  assert.equal(guard.isSuperAdminRole({ code: ' super_admin ' }), true);
  assert.equal(guard.isSuperAdminRole({ code: 'SUPER_ADMIN_2' }), false);
  assert.equal(guard.isSuperAdminRole(null), false);
});

test('角色创建：非超管不能创建 SUPER_ADMIN，普通角色允许', async (t) => {
  mockActorEffects(t);
  await assert.rejects(
    () => guard.assertRoleCreateAllowed(NON_ROOT_CTX, { code: 'SUPER_ADMIN' }),
    (error) => error.status === 403 && error.error_code === 'ROOT_OBJECT_FORBIDDEN',
  );
  await guard.assertRoleCreateAllowed(NON_ROOT_CTX, { code: 'operator' });
  await guard.assertRoleCreateAllowed(ROOT_CTX, { code: 'SUPER_ADMIN' });
});

test('角色修改/删除：非超管不能动 SUPER_ADMIN；超管不能删除或停用 SUPER_ADMIN', async (t) => {
  mockActorEffects(t);
  await assert.rejects(
    () => guard.assertRoleMutationAllowed(NON_ROOT_CTX, SUPER_ROLE, { action: 'update' }),
    (error) => error.status === 403 && error.error_code === 'ROOT_OBJECT_FORBIDDEN',
  );
  await assert.rejects(
    () => guard.assertRoleMutationAllowed(ROOT_CTX, SUPER_ROLE, { action: 'delete' }),
    (error) => error.status === 403 && error.error_code === 'ROOT_ROLE_IMMUTABLE',
  );
  await assert.rejects(
    () => guard.assertRoleMutationAllowed(ROOT_CTX, SUPER_ROLE, { action: 'update', nextStatus: 'DISABLED' }),
    (error) => error.status === 403 && error.error_code === 'ROOT_ROLE_IMMUTABLE',
  );
  await guard.assertRoleMutationAllowed(ROOT_CTX, SUPER_ROLE, { action: 'update', nextStatus: 'ACTIVE' });
});

test('角色目标保护：非超管不能修改有效权限更高的角色，子集允许', async (t) => {
  mockActorEffects(t, {
    actorKeys: ['PLATFORM_API:console:authorization:permission_grant:read'],
    roleKeys: {
      'r-high': ['PLATFORM_API:console:application:permission:update'],
      'r-low': ['PLATFORM_API:console:authorization:permission_grant:read'],
    },
  });
  await assert.rejects(
    () => guard.assertRoleMutationAllowed(NON_ROOT_CTX, HIGH_ROLE, { action: 'update' }),
    (error) => error.status === 403 && error.error_code === 'TARGET_EXCEEDS_ACTOR',
  );
  await guard.assertRoleMutationAllowed(NON_ROOT_CTX, LOW_ROLE, { action: 'update' });
});

test('用户目标保护：非超管不能修改超管或权限更高的用户', async (t) => {
  mockActorEffects(t, {
    actorKeys: ['PLATFORM_API:console:application:permission:read'],
    targetUserKeys: {
      'u-root': null,
      'u-super-power': ['PLATFORM_API:console:application:permission:update'],
      'u-lower': ['PLATFORM_API:console:application:permission:read'],
    },
    rootUsers: ['u-root'],
  });
  const rootUser = { user_id: 'u-root', status: 'ACTIVE' };
  const highUser = { user_id: 'u-super-power', status: 'ACTIVE' };
  const lowerUser = { user_id: 'u-lower', status: 'ACTIVE' };
  await assert.rejects(
    () => guard.assertUserMutationAllowed(NON_ROOT_CTX, rootUser, { action: 'update' }),
    (error) => error.status === 403 && error.error_code === 'ROOT_OBJECT_FORBIDDEN',
  );
  await assert.rejects(
    () => guard.assertUserMutationAllowed(NON_ROOT_CTX, highUser, { action: 'status', nextStatus: 'DISABLED' }),
    (error) => error.status === 403 && error.error_code === 'TARGET_EXCEEDS_ACTOR',
  );
  await guard.assertUserMutationAllowed(NON_ROOT_CTX, lowerUser, { action: 'update' });
});

test('最后一个有效超管保护：即使直接超管也不能停用/删除最后超管', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(developerSecretService, 'isSuperAdminUser', async (id) => ['u-root', 'u-root-2'].includes(String(id)));
  let otherActiveCount = 0;
  t.mock.method(Role, 'findOne', async () => ({ role_id: 'r-super' }));
  t.mock.method(UserRole, 'findAll', async () => [{ user_id: 'u-root' }, { user_id: 'u-root-2' }]);
  t.mock.method(User, 'count', async () => otherActiveCount);

  const rootUser = { user_id: 'u-root', status: 'ACTIVE' };
  await assert.rejects(
    () => guard.assertUserMutationAllowed(ROOT_CTX, rootUser, { action: 'status', nextStatus: 'DISABLED' }),
    (error) => error.status === 403 && error.error_code === 'LAST_SUPER_ADMIN',
  );
  otherActiveCount = 1;
  await guard.assertUserMutationAllowed(ROOT_CTX, rootUser, { action: 'delete', nextStatus: 'ARCHIVED' });
  await guard.assertUserMutationAllowed(ROOT_CTX, rootUser, { action: 'reset_password' });
});

test('角色分配：非超管不能授予 SUPER_ADMIN；可分配权限子集角色', async (t) => {
  mockActorEffects(t, {
    actorKeys: ['PLATFORM_API:console:application:permission:read'],
    rootUsers: ['u-root'],
    roleKeys: {
      'r-super': null,
      'r-high': ['PLATFORM_API:console:application:permission:update'],
      'r-low': ['PLATFORM_API:console:application:permission:read'],
    },
  });
  mockRoleFindAll(t, [SUPER_ROLE, HIGH_ROLE, LOW_ROLE]);

  await assert.rejects(
    () => guard.assertUserRoleAssignmentAllowed(NON_ROOT_CTX, { roleIds: ['r-super'] }),
    (error) => error.status === 403 && error.error_code === 'ROOT_ROLE_ASSIGNMENT_FORBIDDEN',
  );
  await assert.rejects(
    () => guard.assertUserRoleAssignmentAllowed(NON_ROOT_CTX, { roleIds: ['r-high'] }),
    (error) => error.status === 403 && error.error_code === 'TARGET_EXCEEDS_ACTOR',
  );
  await guard.assertUserRoleAssignmentAllowed(NON_ROOT_CTX, { roleIds: ['r-low'] });
});

test('角色分配：超管移除最后一个超管的 SUPER_ADMIN 被拒绝，存在其他有效超管时允许', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(developerSecretService, 'isSuperAdminUser', async (id) => ['u-root', 'u-root-2'].includes(String(id)));
  mockRoleFindAll(t, [SUPER_ROLE, LOW_ROLE]);
  t.mock.method(Role, 'findOne', async () => ({ role_id: 'r-super' }));
  t.mock.method(UserRole, 'findAll', async () => [{ user_id: 'u-root' }, { user_id: 'u-root-2' }]);
  let otherActiveCount = 0;
  t.mock.method(User, 'count', async () => otherActiveCount);

  const target = { user_id: 'u-root', status: 'ACTIVE' };
  await assert.rejects(
    () => guard.assertUserRoleAssignmentAllowed(ROOT_CTX, { targetUser: target, roleIds: ['r-low'] }),
    (error) => error.status === 403 && error.error_code === 'LAST_SUPER_ADMIN',
  );
  otherActiveCount = 1;
  await guard.assertUserRoleAssignmentAllowed(ROOT_CTX, { targetUser: target, roleIds: ['r-low'] });
  // 直接授予 SUPER_ADMIN（含新建超管）允许
  await guard.assertUserRoleAssignmentAllowed(ROOT_CTX, { targetUser: target, roleIds: ['r-super'] });
});

test('组织绑定角色：任何主体都不能绑定 SUPER_ADMIN；非超管受角色上限约束', async (t) => {
  mockActorEffects(t, {
    actorKeys: ['PLATFORM_API:console:application:permission:read'],
    roleKeys: {
      'r-super': null,
      'r-high': ['PLATFORM_API:console:application:permission:update'],
      'r-low': ['PLATFORM_API:console:application:permission:read'],
    },
  });
  mockRoleFindAll(t, [SUPER_ROLE, HIGH_ROLE, LOW_ROLE]);

  for (const ctx of [ROOT_CTX, NON_ROOT_CTX]) {
    await assert.rejects(
      () => guard.assertDepartmentRoleAssignmentAllowed(ctx, { roleIds: ['r-super'] }),
      (error) => error.status === 400 && error.error_code === 'ROOT_ROLE_ORG_BINDING_FORBIDDEN',
    );
  }
  await assert.rejects(
    () => guard.assertDepartmentRoleAssignmentAllowed(NON_ROOT_CTX, { roleIds: ['r-high'] }),
    (error) => error.status === 403 && error.error_code === 'TARGET_EXCEEDS_ACTOR',
  );
  await guard.assertDepartmentRoleAssignmentAllowed(NON_ROOT_CTX, { roleIds: ['r-low'] });
  await guard.assertDepartmentRoleAssignmentAllowed(ROOT_CTX, { roleIds: ['r-high'] });
});

test('三员身份字段：非超管变更被拒绝；未变化/未提交不拦截；超管允许', async (t) => {
  t.after(() => t.mock.restoreAll());
  t.mock.method(developerSecretService, 'isSuperAdminUser', async (id) => ['u-root'].includes(String(id)));

  await assert.rejects(
    () => guard.assertThreeMemberFieldAllowed(NON_ROOT_CTX, {
      hasField: true,
      nextRole: 'auditor',
      currentRole: null,
    }),
    (error) => error.status === 403 && error.error_code === 'ROOT_OBJECT_FORBIDDEN',
  );
  await guard.assertThreeMemberFieldAllowed(NON_ROOT_CTX, {
    hasField: true,
    nextRole: 'auditor',
    currentRole: 'auditor',
  });
  await guard.assertThreeMemberFieldAllowed(NON_ROOT_CTX, { hasField: false });
  await guard.assertThreeMemberFieldAllowed(ROOT_CTX, {
    hasField: true,
    nextRole: 'auditor',
    currentRole: null,
  });
  await guard.assertThreeMemberFieldAllowed(ROOT_CTX, {
    hasField: true,
    nextRole: 'system_admin',
    currentRole: 'auditor',
  });
});

test('enforce：把守卫的 400/403 转为统一响应并返回 false', async () => {
  const ctx = {};
  const ok = await guard.enforce(ctx, async () => {
    throw Object.assign(new Error('拒绝'), { status: 403, error_code: 'TEST_DENY' });
  });
  assert.equal(ok, false);
  assert.equal(ctx.status, 403);
  assert.equal(ctx.body.code, 403);
  assert.equal(ctx.body.error_code, 'TEST_DENY');
  assert.equal(ctx.body.message, '拒绝');
  assert.equal(ctx.body.data, null);

  const ctx400 = {};
  const ok400 = await guard.enforce(ctx400, async () => {
    throw Object.assign(new Error('参数错误'), { status: 400 });
  });
  assert.equal(ok400, false);
  assert.equal(ctx400.status, 400);
  assert.equal(ctx400.body.error_code, undefined);
});

test('非 ACTIVE 用户目标保护：按直接角色回退估算潜在权限', async (t) => {
  mockActorEffects(t, {
    actorKeys: ['PLATFORM_API:console:application:permission:read'],
    roleKeys: {
      'r-high': ['PLATFORM_API:console:application:permission:update'],
      'r-low': ['PLATFORM_API:console:application:permission:read'],
    },
    rootUsers: [],
  });
  t.mock.method(UserRole, 'findAll', async (options) => {
    if (options?.where?.user_id === 'u-disabled-high') return [{ role_id: 'r-high' }];
    if (options?.where?.user_id === 'u-disabled-low') return [{ role_id: 'r-low' }];
    return [];
  });
  mockRoleFindAll(t, [HIGH_ROLE, LOW_ROLE]);
  await assert.rejects(
    () => guard.assertUserMutationAllowed(NON_ROOT_CTX, { user_id: 'u-disabled-high', status: 'DISABLED' }, { action: 'status', nextStatus: 'ACTIVE' }),
    (error) => error.status === 403 && error.error_code === 'TARGET_EXCEEDS_ACTOR',
  );
  await guard.assertUserMutationAllowed(NON_ROOT_CTX, { user_id: 'u-disabled-low', status: 'DISABLED' }, { action: 'status', nextStatus: 'ACTIVE' });
});
