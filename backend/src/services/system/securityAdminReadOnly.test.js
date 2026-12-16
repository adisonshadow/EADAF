const test = require('node:test');
const assert = require('node:assert/strict');

const { isSecurityAdminReadOnlyViolation } = require('./securityAdminReadOnly');

const base = {
  method: 'POST',
  path: '/api/v1/users',
  userId: 'user-1',
  threeMemberEnabled: true,
  threeMemberRole: 'security_admin',
};

test('三员开启时安全保密管理员不能写身份与权限 / 系统运维', () => {
  assert.equal(isSecurityAdminReadOnlyViolation(base), true);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    method: 'PUT',
    path: '/api/v1/system/features',
  }), true);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    method: 'DELETE',
    path: '/api/v1/roles/role-1',
  }), true);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    method: 'PUT',
    path: '/api/v1/admin/builtin-apis/user:account:list/access-restriction',
  }), true);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    method: 'POST',
    path: '/api/v1/admin/app-deployment/platform/pack',
  }), true);
});

test('只读规则不拦读请求、其他身份、三员关闭和审批入口', () => {
  assert.equal(isSecurityAdminReadOnlyViolation({ ...base, method: 'GET' }), false);
  assert.equal(isSecurityAdminReadOnlyViolation({ ...base, threeMemberEnabled: false }), false);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    threeMemberRole: 'system_admin',
  }), false);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    path: '/api/v1/admin/three-member-approvals/approval-1/approve',
  }), false);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    path: '/api/v1/users/user-1/change-password',
  }), false);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    path: '/api/v1/users/user-2/change-password',
  }), true);
});

test('只读规则放行用 POST 表达的只读接口', () => {
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    path: '/api/v1/roles/check-permission',
  }), false);
  assert.equal(isSecurityAdminReadOnlyViolation({
    ...base,
    path: '/api/v1/users/request-password-reset',
  }), false);
});
