'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { Permission, Role, RolePermission } = require('../models');
const userPermissionService = require('./permissions/userPermissionService');
const { resolveNewMemberCoverage } = require('./userPermissionCoverage');

/**
 * 权限 v3：新成员覆盖校验需要认可「只通过 user_permission_grants 开通」的角色，
 * 否则新建角色开了权限后仍无法分配给新成员。
 */

function mockRoles(t, roles) {
  t.after(() => t.mock.restoreAll());
  t.mock.method(Role, 'findAll', async (options) => {
    const ids = (options?.where?.role_id?.[Op.in] || []).map(String);
    return roles.filter((role) => ids.includes(String(role.role_id)));
  });
}

const ROLE = { role_id: 'r-new', role_name: '新角色', code: 'new_role', status: 'ACTIVE' };
const SUPER_ROLE = { role_id: 'r-super', role_name: '超级管理员', code: 'SUPER_ADMIN', status: 'ACTIVE' };

test('旧 role_permissions 有权限：覆盖校验通过', async (t) => {
  mockRoles(t, [ROLE]);
  t.mock.method(RolePermission, 'findAll', async () => [{ permission_id: 'p1' }]);
  t.mock.method(Permission, 'count', async () => 1);
  t.mock.method(userPermissionService, 'getEffectiveForRole', async () => ({ superAdmin: false, items: [] }));
  t.mock.method(userPermissionService, 'listGrants', async () => []);

  const result = await resolveNewMemberCoverage({ roleIds: ['r-new'], departmentId: null });
  assert.equal(result.ok, true);
  assert.equal(result.permissionCount, 1);
});

test('仅 v3 grants 开通权限的新角色：覆盖校验通过', async (t) => {
  mockRoles(t, [ROLE]);
  t.mock.method(RolePermission, 'findAll', async () => []);
  t.mock.method(Permission, 'count', async () => 0);
  t.mock.method(userPermissionService, 'getEffectiveForRole', async () => ({
    superAdmin: false,
    items: [{ scopeType: 'MENU', scopeCode: 'member_org:manage' }],
  }));
  t.mock.method(userPermissionService, 'listGrants', async () => []);

  const result = await resolveNewMemberCoverage({ roleIds: ['r-new'], departmentId: null });
  assert.equal(result.ok, true);
  assert.equal(result.permissionCount, 1);
});

test('仅 all_users 来源的 v3 开通：覆盖校验通过', async (t) => {
  mockRoles(t, [ROLE]);
  t.mock.method(RolePermission, 'findAll', async () => []);
  t.mock.method(Permission, 'count', async () => 0);
  t.mock.method(userPermissionService, 'getEffectiveForRole', async () => ({ superAdmin: false, items: [] }));
  t.mock.method(userPermissionService, 'listGrants', async () => [
    { scopeType: 'PLATFORM_API', scopeCode: 'system:features:get', subjectType: 'all_users', subjectId: '' },
  ]);

  const result = await resolveNewMemberCoverage({ roleIds: ['r-new'], departmentId: null });
  assert.equal(result.ok, true);
  assert.equal(result.permissionCount, 1);
});

test('既无旧权限也无 v3 来源：仍返回 NO_PERMISSION', async (t) => {
  mockRoles(t, [ROLE]);
  t.mock.method(RolePermission, 'findAll', async () => []);
  t.mock.method(Permission, 'count', async () => 0);
  t.mock.method(userPermissionService, 'getEffectiveForRole', async () => ({ superAdmin: false, items: [] }));
  t.mock.method(userPermissionService, 'listGrants', async () => []);

  const result = await resolveNewMemberCoverage({ roleIds: ['r-new'], departmentId: null });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'NO_PERMISSION');
});

test('SUPER_ADMIN 角色本身视为有权限（由直接绑定 bypass）', async (t) => {
  mockRoles(t, [SUPER_ROLE]);
  const result = await resolveNewMemberCoverage({ roleIds: ['r-super'], departmentId: null });
  assert.equal(result.ok, true);
  assert.equal(result.superAdmin, true);
});
