const test = require('node:test');
const assert = require('node:assert/strict');
const {
  permissionsToAccessRestriction,
  normalizeAccessRestriction,
  assertAccessAllowed,
} = require('./apiServicePermissionService');

/**
 * 访问限制是两个独立维度：
 * 1. 内部策略（none/role/department，互斥）——只作用于用户令牌；
 * 2. 对外访问（两个多选，与内部策略正交）：
 *    - applicationIds：允许的 EADAF 平台应用（应用 Token）；
 *    - integrationKeyIds：允许的第三方应用（集成密钥）。
 */

function serviceWith({ roles = [], departments = [], applications = [], integrationKeys = [] } = {}) {
  return {
    id: 'svc-1',
    permissions: [
      ...roles.map((grantId) => ({ grantType: 'role', grantId })),
      ...departments.map((grantId) => ({ grantType: 'department', grantId })),
      ...applications.map((grantId) => ({ grantType: 'application', grantId })),
      ...integrationKeys.map((grantId) => ({ grantType: 'integration_key', grantId })),
    ],
  };
}

const keyOf = (applicationId, keyId) => ({ kind: 'integration_key', applicationId, keyId });
const appTokenOf = (applicationId) => ({ kind: 'application', applicationId });
const userWith = (extra = {}) => ({ kind: 'user', userId: 'u-1', ...extra });

test('空权限：内部无限制，且未对外开放', () => {
  const restriction = permissionsToAccessRestriction([]);
  assert.equal(restriction.mode, 'none');
  assert.deepEqual(restriction.applicationIds, []);
  assert.deepEqual(restriction.integrationKeyIds, []);
  assert.equal(restriction.externalAccess, false);
});

test('角色与对外授权可以共存（不是四选一）', () => {
  const restriction = permissionsToAccessRestriction([
    { grant_type: 'role', grant_id: 'r1' },
    { grant_type: 'application', grant_id: 'a1' },
    { grant_type: 'integration_key', grant_id: 'k1' },
  ]);
  assert.equal(restriction.mode, 'role');
  assert.deepEqual(restriction.roleIds, ['r1']);
  assert.deepEqual(restriction.applicationIds, ['a1']);
  assert.deepEqual(restriction.integrationKeyIds, ['k1']);
  assert.equal(restriction.externalAccess, true);
});

test('组织与对外授权可以共存', () => {
  const restriction = permissionsToAccessRestriction([
    { grant_type: 'department', grant_id: 'd1' },
    { grant_type: 'application', grant_id: 'a1' },
  ]);
  assert.equal(restriction.mode, 'department');
  assert.deepEqual(restriction.departmentIds, ['d1']);
  assert.deepEqual(restriction.applicationIds, ['a1']);
  assert.equal(restriction.externalAccess, true);
});

test('只有第三方应用授权也算对外开放', () => {
  const restriction = permissionsToAccessRestriction([
    { grant_type: 'integration_key', grant_id: 'k1' },
  ]);
  assert.equal(restriction.externalAccess, true);
  assert.deepEqual(restriction.integrationKeyIds, ['k1']);
});

test('normalize：两个对外列表独立保留，旧 mode=application 回落 none', () => {
  assert.deepEqual(
    normalizeAccessRestriction({
      mode: 'role',
      roleIds: ['r1'],
      applicationIds: ['a1', '', null],
      integrationKeyIds: ['k1', ''],
    }),
    {
      mode: 'role',
      roleIds: ['r1'],
      departmentIds: [],
      applicationIds: ['a1'],
      integrationKeyIds: ['k1'],
    },
  );
  assert.deepEqual(
    normalizeAccessRestriction({ mode: 'none', applicationIds: ['a1'] }),
    { mode: 'none', roleIds: [], departmentIds: [], applicationIds: ['a1'], integrationKeyIds: [] },
  );
  // 兼容历史脏值：mode=application 不再是一档，回落 none，但应用授权不丢
  assert.equal(
    normalizeAccessRestriction({ mode: 'application', applicationIds: ['a1'] }).mode,
    'none',
  );
});

test('第三方应用按密钥判定：允许列表里的密钥放行，其他拒绝', () => {
  const service = serviceWith({ integrationKeys: ['k1'] });
  assert.doesNotThrow(() => assertAccessAllowed(service, keyOf('app-1', 'k1')));
  assert.throws(
    () => assertAccessAllowed(service, keyOf('app-1', 'k2')),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('历史数据兼容：平台应用授权仍放行其名下集成密钥', () => {
  const service = serviceWith({ applications: ['app-1'] });
  assert.doesNotThrow(() => assertAccessAllowed(service, keyOf('app-1', 'k9')));
  assert.throws(
    () => assertAccessAllowed(service, keyOf('app-2', 'k9')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('未配置任何对外授权时，集成密钥一律拒绝（即使内部是无限制）', () => {
  assert.throws(
    () => assertAccessAllowed(serviceWith(), keyOf('a1', 'k1')),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('平台应用令牌：配了允许列表就按名单放行/拒绝', () => {
  const service = serviceWith({ applications: ['app-1'] });
  assert.doesNotThrow(() => assertAccessAllowed(service, appTokenOf('app-1')));
  assert.throws(
    () => assertAccessAllowed(service, appTokenOf('app-2')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('平台应用令牌：没配允许列表时沿用内部策略（none 放行、role 拒绝）', () => {
  assert.doesNotThrow(() => assertAccessAllowed(serviceWith(), appTokenOf('app-1')));
  assert.throws(
    () => assertAccessAllowed(serviceWith({ roles: ['r1'] }), appTokenOf('app-1')),
    (error) => error.status === 403,
  );
});

test('内部无限制：用户令牌照旧放行', () => {
  assert.doesNotThrow(() => assertAccessAllowed(serviceWith(), userWith()));
  assert.doesNotThrow(() => assertAccessAllowed(serviceWith({ applications: ['a1'] }), userWith()));
});

test('限制角色时：用户按角色判定，第三方应用按密钥判定，互不影响', () => {
  const service = serviceWith({ roles: ['r1'], integrationKeys: ['k1'] });

  assert.doesNotThrow(() => assertAccessAllowed(service, userWith({ roleIds: ['r1'] })));
  assert.throws(
    () => assertAccessAllowed(service, userWith({ roleIds: ['r2'] })),
    (error) => error.status === 403,
  );

  // 集成密钥不走角色：只要密钥在允许列表就放行
  assert.doesNotThrow(() => assertAccessAllowed(service, keyOf('app-1', 'k1')));
  assert.throws(
    () => assertAccessAllowed(service, keyOf('app-1', 'k2')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('限制角色但未开放对外：集成密钥仍被拒', () => {
  const service = serviceWith({ roles: ['r1'] });
  assert.throws(
    () => assertAccessAllowed(service, keyOf('a1', 'k1')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
  assert.doesNotThrow(() => assertAccessAllowed(service, userWith({ roleIds: ['r1'] })));
});

test('限制组织：命中放行、不命中拒绝；未开放对外时密钥也拒', () => {
  const service = serviceWith({ departments: ['d1'] });
  assert.doesNotThrow(() => assertAccessAllowed(service, userWith({ departmentId: 'd1' })));
  assert.throws(
    () => assertAccessAllowed(service, userWith({ departmentId: 'd2' })),
    (error) => error.status === 403,
  );
  assert.throws(
    () => assertAccessAllowed(service, keyOf('a1', 'k1')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('bypass=true 时跳过判定（管理台测试路径）', () => {
  assert.doesNotThrow(() => assertAccessAllowed(serviceWith(), null, { bypass: true }));
  assert.doesNotThrow(() => assertAccessAllowed(serviceWith(), keyOf('a1', 'k1'), { bypass: true }));
});
