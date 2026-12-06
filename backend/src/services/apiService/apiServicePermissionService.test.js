const test = require('node:test');
const assert = require('node:assert/strict');
const {
  permissionsToAccessRestriction,
  normalizeAccessRestriction,
  assertAccessAllowed,
} = require('./apiServicePermissionService');

function applicationService(applicationIds) {
  return {
    id: 'svc-1',
    permissions: applicationIds.map((applicationId) => ({
      grantType: 'application',
      grantId: applicationId,
    })),
  };
}

function roleService(roleIds) {
  return {
    id: 'svc-1',
    permissions: roleIds.map((roleId) => ({ grantType: 'role', grantId: roleId })),
  };
}

function departmentService(departmentIds) {
  return {
    id: 'svc-1',
    permissions: departmentIds.map((departmentId) => ({ grantType: 'department', grantId: departmentId })),
  };
}

test('访问限制四档解析：空权限即无限制', () => {
  assert.equal(permissionsToAccessRestriction([]).mode, 'none');
  assert.equal(permissionsToAccessRestriction(undefined).mode, 'none');
  assert.equal(permissionsToAccessRestriction([{ grant_type: 'role', grant_id: 'r1' }]).mode, 'role');
  assert.equal(
    permissionsToAccessRestriction([{ grant_type: 'department', grant_id: 'd1' }]).mode,
    'department',
  );
  const app = permissionsToAccessRestriction([{ grant_type: 'application', grant_id: 'a1' }]);
  assert.equal(app.mode, 'application');
  assert.deepEqual(app.applicationIds, ['a1']);
});

test('application 模式优先于 role/department（授权按应用表达）', () => {
  const restriction = permissionsToAccessRestriction([
    { grant_type: 'role', grant_id: 'r1' },
    { grant_type: 'application', grant_id: 'a1' },
  ]);
  assert.equal(restriction.mode, 'application');
  assert.deepEqual(restriction.applicationIds, ['a1']);
  assert.deepEqual(restriction.roleIds, []);
});

test('normalizeAccessRestriction：四档互斥，非法模式回落 none', () => {
  const app = normalizeAccessRestriction({ mode: 'application', applicationIds: ['a1', '', null] });
  assert.deepEqual(app, { mode: 'application', applicationIds: ['a1'], roleIds: [], departmentIds: [] });

  const role = normalizeAccessRestriction({ mode: 'role', roleIds: ['r1'], applicationIds: ['a1'] });
  assert.deepEqual(role, { mode: 'role', roleIds: ['r1'], departmentIds: [], applicationIds: [] });

  assert.equal(normalizeAccessRestriction({ mode: 'wat' }).mode, 'none');
  assert.equal(normalizeAccessRestriction(null).mode, 'none');
});

test('none 模式：应用 Token / 用户 / 任何凭据都放行', () => {
  const service = { id: 'svc-1', permissions: [] };
  assert.doesNotThrow(() => assertAccessAllowed(service, null));
  assert.doesNotThrow(() => assertAccessAllowed(service, { kind: 'user', userId: 'u1' }));
  assert.doesNotThrow(() => assertAccessAllowed(service, { kind: 'integration_key', applicationId: 'a1' }));
});

test('application 模式：允许列表内的密钥通过', () => {
  assert.doesNotThrow(() => assertAccessAllowed(
    applicationService(['a1', 'a2']),
    { kind: 'integration_key', applicationId: 'a1' },
  ));
});

test('application 模式：不在允许列表的应用被拒（APP_NOT_ALLOWED）', () => {
  assert.throws(
    () => assertAccessAllowed(applicationService(['a1']), { kind: 'integration_key', applicationId: 'a2' }),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('application 模式：应用 Token / 用户令牌都拒（API_KEY_REQUIRED）', () => {
  for (const authContext of [null, { kind: 'user', userId: 'u1' }]) {
    assert.throws(
      () => assertAccessAllowed(applicationService(['a1']), authContext),
      (error) => error.status === 403 && error.error_code === 'API_KEY_REQUIRED',
    );
  }
});

test('role 模式：用户命中角色通过，应用 Token 仍被拒', () => {
  assert.doesNotThrow(() => assertAccessAllowed(roleService(['r1']), {
    kind: 'user',
    userId: 'u1',
    roleIds: ['r1', 'r2'],
  }));
  assert.throws(
    () => assertAccessAllowed(roleService(['r1']), null),
    (error) => error.status === 403,
  );
});

test('department 模式：组织命中通过，不命中拒绝', () => {
  assert.doesNotThrow(() => assertAccessAllowed(departmentService(['d1']), {
    kind: 'user',
    userId: 'u1',
    departmentId: 'd1',
  }));
  assert.throws(
    () => assertAccessAllowed(departmentService(['d1']), { kind: 'user', userId: 'u1', departmentId: 'd2' }),
    (error) => error.status === 403,
  );
});

test('bypass=true 时跳过判定（管理台测试路径）', () => {
  assert.doesNotThrow(() => assertAccessAllowed(applicationService(['a1']), null, { bypass: true }));
});
