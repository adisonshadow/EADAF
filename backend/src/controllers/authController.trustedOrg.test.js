const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * auth/check 的组织绑定校验只使用可信应用上下文（权限 v3 3.8 / 6.3.7）：
 * - ctx.state.ssoApplicationId（旧 `?app=` 兜底值）不再触发组织校验；
 * - 只有 ctx.state.trustedApplicationId（验签令牌声明解析）才参与；
 * - 拒绝时仍返回 403 APP_ORG_FORBIDDEN。
 */

const orgAccess = require('../services/applicationOrgAccessService');
const roleBinding = require('../services/roleBindingService');
const departmentTypeService = require('../services/departmentTypeService');

const orgCheckCalls = [];
let orgAllowed = true;
orgAccess.evaluateUserApplicationAccess = async (input) => {
  orgCheckCalls.push(input);
  if (orgAllowed) {
    return {
      allowed: true,
      reason: 'no_binding',
      boundDepartmentIds: [],
      boundDepartments: [],
      departmentId: null,
    };
  }
  return {
    allowed: false,
    reason: 'department_not_bound',
    boundDepartmentIds: ['d-bound'],
    boundDepartments: [{ department_id: 'd-bound', name: '绑定组织' }],
    departmentId: 'd-other',
  };
};
orgAccess.buildAppOrgDeniedMessage = () => '当前账号所属组织不在该应用的可访问范围内。';
roleBinding.loadInheritedRolesForUser = async () => [];
roleBinding.mergeRolesById = (direct = [], inherited = []) => [...direct, ...inherited];
departmentTypeService.getEffectiveDepartmentType = async () => null;

const { User } = require('../models');
const AuthController = require('./authController');

function makeCtx(state) {
  return {
    state: { user: { user_id: 'u-1' }, ...state },
    status: 200,
    body: null,
  };
}

function mockUser(t) {
  t.mock.method(User, 'findOne', async () => ({
    user_id: 'u-1',
    username: 'alice',
    name: 'Alice',
    department_id: null,
    Roles: [],
    toJSON() {
      return { user_id: 'u-1', username: 'alice', name: 'Alice', department_id: null };
    },
  }));
}

test('auth/check：仅旧 ssoApplicationId（?app= 兜底）不触发组织绑定校验', async (t) => {
  mockUser(t);
  orgCheckCalls.length = 0;
  orgAllowed = false;
  const ctx = makeCtx({ ssoApplicationId: 'app-forged' });
  await AuthController.checkAuth(ctx);
  assert.equal(ctx.status, 200);
  assert.equal(orgCheckCalls.length, 0, '未验签的 ssoApplicationId 不得触发组织校验');
});

test('auth/check：使用 trustedApplicationId 校验，忽略伪造的 ssoApplicationId', async (t) => {
  mockUser(t);
  orgCheckCalls.length = 0;
  orgAllowed = true;
  const ctx = makeCtx({
    trustedApplicationId: 'app-trusted',
    ssoApplicationId: 'app-forged',
  });
  await AuthController.checkAuth(ctx);
  assert.equal(ctx.status, 200);
  assert.deepEqual(orgCheckCalls, [{ applicationId: 'app-trusted', userId: 'u-1' }]);
});

test('auth/check：可信应用组织校验不通过 → 403 APP_ORG_FORBIDDEN', async (t) => {
  mockUser(t);
  orgCheckCalls.length = 0;
  orgAllowed = false;
  const ctx = makeCtx({ trustedApplicationId: 'app-trusted' });
  await AuthController.checkAuth(ctx);
  assert.equal(ctx.status, 403);
  assert.equal(ctx.body.error_code, 'APP_ORG_FORBIDDEN');
  assert.deepEqual(orgCheckCalls, [{ applicationId: 'app-trusted', userId: 'u-1' }]);
});
