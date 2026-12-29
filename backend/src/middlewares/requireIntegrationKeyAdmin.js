const auth = require('./auth');
const requireDutyOrSuperAdmin = require('./requireDutyOrSuperAdmin');

/**
 * 第三方集成密钥管理接口的守卫。
 *
 * ⚠️ 必须**自己先跑 auth**：`systemRoutes` 是逐路由挂认证的（没有全局 router.use(auth)，
 * 因为 `/runtime-config` 是公开端点）。若只挂 `requireDutyOrSuperAdmin`，它读不到
 * ctx.state.user，会直接回 401「未认证」——前端把 401 当会话失效，会立刻登出。
 * 这与 `requireDeveloperSecretAdmin` 的处理方式一致。
 *
 * 权限 v3（D13）：创建 / 轮换 / 重新生成 / 明文 / 删除属于 R0，路由在守卫之后
 * 额外叠加 requireSuperAdmin（见 systemRoutes）。本守卫保留元数据 / 启停 / 更新
 * 的现有职责判断，后续可降级为 L1 管理台能力（`requireConsoleCapability`）。
 *
 * @param {{ reveal?: boolean, readOnly?: boolean }} [options]
 *   reveal=true 时只允许超级管理员（查看密钥明文 / 重新生成 / 删除）；
 *   readOnly=true 时允许安全保密管理员只读查看（列表/详情）；
 *   否则允许超管或三员中的系统管理员（创建 / 轮换路由会再要求直接超管）。
 */

/**
 * 便于单测：把 auth 与 duty 守卫作为依赖注入，避免测一个中间件还要连库。
 * @param {Function} authFn 形如 (ctx, next) => Promise
 * @param {Function} dutyGuard 形如 (ctx, next) => Promise
 * @param {{ reveal?: boolean }} options
 */
function createGuard(authFn, dutyGuard, options = {}) {
  const reveal = options.reveal === true;

  return async (ctx, next) => {
    await authFn(ctx, async () => {
      // 应用令牌与集成密钥本身都不能管理密钥：前者只是业务凭据，后者是被管理的对象
      if (ctx.state.application || ctx.state.isApplicationToken || ctx.state.isIntegrationKey) {
        ctx.status = 403;
        ctx.body = { code: 403, message: '应用令牌或集成密钥无权管理外部应用', data: null };
        return;
      }

      if (reveal && !ctx.state.user) {
        ctx.status = 401;
        ctx.body = { code: 401, message: '未认证', data: null };
        return;
      }

      await dutyGuard(ctx, next);
    });
  };
}

module.exports = function requireIntegrationKeyAdmin(options = {}) {
  const duties = options.reveal === true
    ? []
    : options.readOnly === true
      ? ['system_admin', 'security_admin']
      : ['system_admin'];
  const guard = requireDutyOrSuperAdmin(duties);
  return createGuard(auth, guard, options);
};

module.exports.createGuard = createGuard;
