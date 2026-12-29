const test = require('node:test');
const assert = require('node:assert/strict');
const {
  permissionsToAccessRestriction,
  normalizeAccessRestriction,
  assertAccessAllowed,
  defaultHasApplicationBusinessApiPermission,
} = require('./apiServicePermissionService');
const { buildAuthContext } = require('./apiServiceInvokeService');
const models = require('../../models');
const userPermissionService = require('../permissions/userPermissionService');

/**
 * 权限 v3 语义：
 * - 应用 Token：只看 application_permissions(BUSINESS_API)，EADAF 系统应用恒放行；
 * - 用户 Token：走 UserPermissionService（显式来源 + 可信 app 的 app_bound_org）；
 *   不采信令牌 roleIds / departmentId / ssoApplicationId；
 * - 集成密钥：保留服务侧 integration_key 名单 + 历史 applicationIds 兼容。
 *
 * 单测通过 deps 注入权限判定，避免依赖 DB / UserPermissionService 落地状态；
 * 表格查询与默认真实判定另有单独用例。
 */

const API_CODE = 'orders:list';

function serviceWith({ roles = [], departments = [], applications = [], integrationKeys = [], code = API_CODE } = {}) {
  return {
    id: 'svc-1',
    code,
    permissions: [
      ...roles.map((grantId) => ({ grantType: 'role', grantId })),
      ...departments.map((grantId) => ({ grantType: 'department', grantId })),
      ...applications.map((grantId) => ({ grantType: 'application', grantId })),
      ...integrationKeys.map((grantId) => ({ grantType: 'integration_key', grantId })),
    ],
  };
}

const keyOf = (applicationId, keyId) => ({ kind: 'integration_key', applicationId, keyId });
const appTokenOf = (applicationId, extra = {}) => ({ kind: 'application', applicationId, ...extra });
const userWith = (extra = {}) => ({ kind: 'user', userId: 'u-1', ...extra });

function makeUserDeps(handler) {
  const calls = [];
  return {
    calls,
    deps: {
      evaluateUserBusinessApiPermission: async (input) => {
        calls.push(input);
        return handler(input);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 旧表读写兼容（供回滚 / 集成密钥历史数据）；运行时用户策略不再使用 mode
// ---------------------------------------------------------------------------

test('空权限：旧模式派生为 none，且未对外开放', () => {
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
  assert.equal(
    normalizeAccessRestriction({ mode: 'application', applicationIds: ['a1'] }).mode,
    'none',
  );
});

// ---------------------------------------------------------------------------
// 第三方集成密钥：保留旧机制
// ---------------------------------------------------------------------------

test('集成密钥：允许名单里的密钥放行，其他拒绝', async () => {
  const service = serviceWith({ integrationKeys: ['k1'] });
  await assert.doesNotReject(() => assertAccessAllowed(service, keyOf('app-1', 'k1')));
  await assert.rejects(
    () => assertAccessAllowed(service, keyOf('app-1', 'k2')),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('集成密钥历史兼容：服务侧 application 名单仍放行其名下密钥', async () => {
  const service = serviceWith({ applications: ['app-1'] });
  await assert.doesNotReject(() => assertAccessAllowed(service, keyOf('app-1', 'k9')));
  await assert.rejects(
    () => assertAccessAllowed(service, keyOf('app-2', 'k9')),
    (error) => error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('未配置任何对外授权时，集成密钥一律拒绝（即使新表有应用权限也不影响）', async () => {
  const service = serviceWith();
  await assert.rejects(
    () => assertAccessAllowed(service, keyOf('a1', 'k1'), {
      deps: { hasApplicationBusinessApiPermission: async () => true },
    }),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

// ---------------------------------------------------------------------------
// 应用 Token：application_permissions(BUSINESS_API)
// ---------------------------------------------------------------------------

test('应用 Token：应用权限包含该 API 才放行', async () => {
  const service = serviceWith();
  const calls = [];
  const deps = {
    hasApplicationBusinessApiPermission: async (input) => {
      calls.push(input);
      return input.applicationId === 'app-1' && input.apiCode === API_CODE;
    },
  };
  await assert.doesNotReject(() => assertAccessAllowed(service, appTokenOf('app-1'), { deps }));
  await assert.rejects(
    () => assertAccessAllowed(service, appTokenOf('app-2'), { deps }),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
  assert.deepEqual(calls[0].apiCode, API_CODE);
  assert.equal(calls[0].applicationId, 'app-1');
});

test('应用 Token：服务侧旧 applicationIds 名单不再作为授权依据', async () => {
  // 旧数据允许 app-1；新表没有记录 → 拒绝（必须由迁移回填 application_permissions）
  const service = serviceWith({ applications: ['app-1'] });
  const deps = { hasApplicationBusinessApiPermission: async () => false };
  await assert.rejects(
    () => assertAccessAllowed(service, appTokenOf('app-1'), { deps }),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('应用 Token：旧 mode=none 不再隐式放行任何应用', async () => {
  const service = serviceWith(); // 旧 permissions 为空（mode=none）
  await assert.rejects(
    () => assertAccessAllowed(service, appTokenOf('app-1'), {
      deps: { hasApplicationBusinessApiPermission: async () => false },
    }),
    (error) => error.status === 403 && error.error_code === 'APP_NOT_ALLOWED',
  );
});

test('应用 Token：旧 mode=role/department 不再拒绝或放行，只看新应用权限', async () => {
  const service = serviceWith({ roles: ['r1'], departments: ['d1'] });
  await assert.doesNotReject(() => assertAccessAllowed(service, appTokenOf('app-1'), {
    deps: { hasApplicationBusinessApiPermission: async () => true },
  }));
});

test('应用 Token：系统应用 EADAF 恒放行（不落显式授权）', async () => {
  const service = serviceWith();
  const original = models.ApplicationPermission;
  models.ApplicationPermission = {
    findOne: async () => {
      throw new Error('EADAF 不应查询 application_permissions');
    },
  };
  try {
    await assert.doesNotReject(() => assertAccessAllowed(
      service,
      appTokenOf('eadaf-app', { applicationCode: 'EADAF' }),
    ));
  } finally {
    if (original === undefined) delete models.ApplicationPermission;
    else models.ApplicationPermission = original;
  }
});

test('应用 Token：默认判定查询 application_permissions(BUSINESS_API, scope_code)', async () => {
  const original = models.ApplicationPermission;
  const queries = [];
  models.ApplicationPermission = {
    findOne: async (options) => {
      queries.push(options);
      return { id: 'perm-1' };
    },
  };
  try {
    const allowed = await defaultHasApplicationBusinessApiPermission({
      applicationId: 'app-1',
      applicationCode: 'NORMAL_APP',
      apiCode: API_CODE,
    });
    assert.equal(allowed, true);
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0].where, {
      application_id: 'app-1',
      scope_type: 'BUSINESS_API',
      scope_code: API_CODE,
    });
  } finally {
    if (original === undefined) delete models.ApplicationPermission;
    else models.ApplicationPermission = original;
  }
});

test('应用 Token：默认判定在新表无记录时拒绝', async () => {
  const original = models.ApplicationPermission;
  models.ApplicationPermission = { findOne: async () => null };
  try {
    const allowed = await defaultHasApplicationBusinessApiPermission({
      applicationId: 'app-1',
      applicationCode: 'NORMAL_APP',
      apiCode: API_CODE,
    });
    assert.equal(allowed, false);
  } finally {
    if (original === undefined) delete models.ApplicationPermission;
    else models.ApplicationPermission = original;
  }
});

test('应用 Token：缺少 applicationId 直接拒绝', async () => {
  await assert.rejects(
    () => assertAccessAllowed(serviceWith(), { kind: 'application', applicationId: '' }),
    (error) => error.status === 403,
  );
});

// ---------------------------------------------------------------------------
// 用户 Token：UserPermissionService
// ---------------------------------------------------------------------------

test('用户 Token：命中新用户权限放行，未命中拒绝', async () => {
  const { calls, deps } = makeUserDeps(() => true);
  await assert.doesNotReject(() => assertAccessAllowed(serviceWith(), userWith(), { deps }));
  assert.equal(calls[0].userId, 'u-1');
  assert.equal(calls[0].apiCode, API_CODE);
  assert.equal(calls[0].trustedApplicationId, null);

  await assert.rejects(
    () => assertAccessAllowed(serviceWith(), userWith(), {
      deps: { evaluateUserBusinessApiPermission: async () => false },
    }),
    (error) => error.status === 403 && error.error_code === 'PERMISSION_DENIED',
  );
});

test('用户 Token：旧 mode=none 不再让任意登录用户直接放行', async () => {
  const service = serviceWith(); // 旧 mode=none
  await assert.rejects(
    () => assertAccessAllowed(service, userWith(), {
      deps: { evaluateUserBusinessApiPermission: async () => false },
    }),
    (error) => error.status === 403,
  );
});

test('用户 Token：旧 mode=role / department 运行时不再生效，令牌 roleIds/departmentId 不被采信', async () => {
  const { calls, deps } = makeUserDeps(() => false);
  const service = serviceWith({ roles: ['r1'], departments: ['d1'] });
  const authContext = userWith({ roleIds: ['r1'], departmentId: 'd1', roleCodes: ['SUPER_ADMIN'] });
  await assert.rejects(() => assertAccessAllowed(service, authContext, { deps }), (error) => error.status === 403);
  assert.equal(calls.length, 1);
  assert.equal('roleIds' in calls[0], false, '不应把令牌 roleIds 交给判定');
  assert.equal('departmentId' in calls[0], false, '不应把令牌 departmentId 交给判定');
});

test('用户 Token：可信应用声明会传给 UserPermissionService（app_bound_org 用）', async () => {
  const { calls, deps } = makeUserDeps(() => true);
  await assertAccessAllowed(serviceWith(), userWith({ trustedApplicationId: 'app-1' }), { deps });
  assert.equal(calls[0].trustedApplicationId, 'app-1');
});

test('用户 Token 默认判定：对接 UserPermissionService.hasBusinessApi，且只把可信 appId 传入', async (t) => {
  const calls = [];
  t.mock.method(userPermissionService, 'hasBusinessApi', async (userId, code, opts) => {
    calls.push({ userId, code, opts });
    return userId === 'u-1' && code === API_CODE && opts?.appId === 'app-trusted';
  });

  await assert.doesNotReject(() => assertAccessAllowed(
    serviceWith(),
    userWith({ trustedApplicationId: 'app-trusted' }),
  ));
  assert.deepEqual(calls[0], { userId: 'u-1', code: API_CODE, opts: { appId: 'app-trusted' } });

  // 伪造的 ssoApplicationId / applicationId（例如来自 ?app=）不会作为 appId 传给核心服务，
  // 因此 app_bound_org 不会命中。
  await assert.rejects(
    () => assertAccessAllowed(
      serviceWith(),
      userWith({ ssoApplicationId: 'app-trusted', applicationId: 'app-trusted' }),
    ),
    (error) => error.status === 403,
  );
  assert.deepEqual(calls[1], { userId: 'u-1', code: API_CODE, opts: {} });
});

test('用户 Token：未验签的 ssoApplicationId / applicationId 不能建立 app_bound_org 上下文', async () => {
  // 旧实现里 query `?app=` 会被写入 ssoApplicationId；这里即便调用方误传也不能命中。
  const { calls, deps } = makeUserDeps(() => true);
  await assertAccessAllowed(
    serviceWith(),
    userWith({ ssoApplicationId: 'app-forged', applicationId: 'app-forged' }),
    { deps },
  );
  assert.equal(calls[0].trustedApplicationId, null);
});

test('buildAuthContext：不再从 query/ctx.state 伪造值或令牌声明取应用上下文', () => {
  const baseCtx = {
    query: { app: 'app-query-forged' },
    state: {
      user: { user_id: 'u-1', roleIds: ['r1'], department_id: 'd1', application_id: 'app-forged' },
      ssoApplicationId: 'app-forged',
    },
  };
  const withoutTrusted = buildAuthContext(baseCtx);
  assert.equal(withoutTrusted.kind, 'user');
  assert.equal(withoutTrusted.userId, 'u-1');
  assert.equal(withoutTrusted.trustedApplicationId, null);
  assert.equal('roleIds' in withoutTrusted, false);
  assert.equal('departmentId' in withoutTrusted, false);

  const withTrusted = buildAuthContext({
    ...baseCtx,
    state: { ...baseCtx.state, trustedApplicationId: 'app-trusted' },
  });
  assert.equal(withTrusted.trustedApplicationId, 'app-trusted');
});

test('buildAuthContext：应用令牌带 code 供 EADAF 系统应用判定；开发者密钥为根等效主体', () => {
  const appCtx = buildAuthContext({
    state: { application: { application_id: 'app-1', code: 'EADAF' }, isApplicationToken: true },
  });
  assert.equal(appCtx.kind, 'application');
  assert.equal(appCtx.applicationCode, 'EADAF');

  const devCtx = buildAuthContext({
    state: { developerSecret: { secret_id: 's1' }, user: { user_id: 'u-1' } },
  });
  assert.equal(devCtx.kind, 'developer_secret');
});

test('开发者密钥（根等效）访问业务 API 直接放行', async () => {
  await assert.doesNotReject(() => assertAccessAllowed(serviceWith(), { kind: 'developer_secret' }));
  await assert.doesNotReject(() => assertAccessAllowed(serviceWith(), { kind: 'developer_secret' }, { bypass: true }));
});

test('未知 / 空身份拒绝；bypass=true 跳过判定', async () => {
  await assert.rejects(() => assertAccessAllowed(serviceWith(), null), (error) => error.status === 403);
  await assert.rejects(() => assertAccessAllowed(serviceWith(), { kind: 'other' }), (error) => error.status === 403);
  await assert.doesNotReject(() => assertAccessAllowed(serviceWith(), null, { bypass: true }));
  await assert.doesNotReject(() => assertAccessAllowed(serviceWith(), keyOf('a1', 'k1'), { bypass: true }));
});
