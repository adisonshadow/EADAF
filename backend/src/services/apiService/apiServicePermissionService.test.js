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
 * 2. 外部应用访问（applicationIds 非空）——只作用于集成密钥，与内部策略正交。
 */

function serviceWith({ roles = [], departments = [], applications = [] } = {}) {
  return {
    id: 'svc-1',
    permissions: [
      ...roles.map((grantId) => ({ grantType: 'role', grantId })),
      ...departments.map((grantId) => ({ grantType: 'department', grantId })),
      ...applications.map((grantId) => ({ grantType: 'application', grantId })),
    ],
  };
}

const keyOf = (applicationId) => ({ kind: 'integration_key', applicationId });
const userWith = (extra = {}) => ({ kind: 'user', userId: 'u-1', ...extra });

test('空权限：内部无限制，且未对外开放', () => {
  const restriction = permissionsToAccessRestriction([]);
  assert.equal(restriction.mode, 'none');
  assert.deepEqual(restriction.applicationIds, []);
  assert.equal(restriction.externalAccess, false);
});

test('角色与外部应用可以共存（不是四选一）', () => {
  const restriction = permissionsToAccessRestriction([
    { grant_type: 'role', grant_id: 'r1' },
    { grant_type: 'application', grant_id: 'a1' },
  ]);
  assert.equal(restriction.mode, 'role');
  assert.deepEqual(restriction.roleIds, ['r1']);
  assert.deepEqual(restriction.applicationIds, ['a1']);
  assert.equal(restriction.externalAccess, true);
});

test('组织与外部应用可以共存', () => {
  const restriction = permissionsToAccessRestriction([
    { grant_type: 'department', grant_id: 'd1' },
    { grant_type: 'application', grant_id: 'a1' },
  ]);
  assert.equal(restriction.mode, 'department');
  assert.deepEqual(restriction.departmentIds, ['d1']);
  assert.deepEqual(restriction.applicationIds, ['a1']);
});

test('normalize：applicationIds 独立保留，旧 mode=application 回落 none', () => {
  assert.deepEqual(
    normalizeAccessRestriction({ mode: 'role', roleIds: ['r1'], applicationIds: ['a1', '', null] }),
    { mode: 'role', roleIds: ['r1'], departmentIds: [], applicationIds: ['a1'] },
  );
  assert.deepEqual(
    normalizeAccessRestriction({ mode: 'none', applicationIds: ['a1'] }),
    { mode: 'none', roleIds: [], departmentIds: [], applicationIds: ['a1'] },
  );
  // 兼容历史脏值：mode=application 不再是一档，回落 none，但应用授权不丢
  assert.equal(
    normalizeAccessRestriction({ mode: 'application', applicationIds: ['a1'] }).mode,
    'none',
  );
});

test('未对外开放时，集成密钥一律拒绝（即使内部是无限制）', () => {
  assert.throws(
    () => assertAccessAllowed(serviceWith(), keyOf('a1')),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('对外开放后，只有允许的应用的密钥能通过', () => {
  const service = serviceWith({ applications: ['a1'] });
  assert.doesNotThrow(() => assertAccessAllowed(service, keyOf('a1')));
  assert.throws(
    () => assertAccessAllowed(service, keyOf('a2')),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('内部无限制：应用 Token 与用户令牌照旧放行（外部开放与否不影响内部）', () => {
  for (const service of [serviceWith(), serviceWith({ applications: ['a1'] })]) {
    assert.doesNotThrow(() => assertAccessAllowed(service, null));
    assert.doesNotThrow(() => assertAccessAllowed(service, userWith()));
  }
});

test('限制角色时：用户按角色判定，集成密钥按应用判定，互不影响', () => {
  const service = serviceWith({ roles: ['r1'], applications: ['a1'] });

  assert.doesNotThrow(() => assertAccessAllowed(service, userWith({ roleIds: ['r1'] })));
  assert.throws(
    () => assertAccessAllowed(service, userWith({ roleIds: ['r2'] })),
    (error) => error.status === 403,
  );

  // 集成密钥不走角色：即使角色不匹配，只要应用在列表内就放行
  assert.doesNotThrow(() => assertAccessAllowed(service, keyOf('a1')));
  assert.throws(
    () => assertAccessAllowed(service, keyOf('a2')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('限制角色但未开放外部：集成密钥仍被拒', () => {
  const service = serviceWith({ roles: ['r1'] });
  assert.throws(
    () => assertAccessAllowed(service, keyOf('a1')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
  assert.doesNotThrow(() => assertAccessAllowed(service, userWith({ roleIds: ['r1'] })));
});

test('限制角色时应用 Token 仍被拒（它没有用户身份）', () => {
  assert.throws(
    () => assertAccessAllowed(serviceWith({ roles: ['r1'] }), null),
    (error) => error.status === 403,
  );
});

test('限制组织：命中放行、不命中拒绝；未开放外部时密钥也拒', () => {
  const service = serviceWith({ departments: ['d1'] });
  assert.doesNotThrow(() => assertAccessAllowed(service, userWith({ departmentId: 'd1' })));
  assert.throws(
    () => assertAccessAllowed(service, userWith({ departmentId: 'd2' })),
    (error) => error.status === 403,
  );
  assert.throws(
    () => assertAccessAllowed(service, keyOf('a1')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('bypass=true 时跳过判定（管理台测试路径）', () => {
  assert.doesNotThrow(() => assertAccessAllowed(serviceWith(), null, { bypass: true }));
  assert.doesNotThrow(() => assertAccessAllowed(serviceWith(), keyOf('a1'), { bypass: true }));
});
