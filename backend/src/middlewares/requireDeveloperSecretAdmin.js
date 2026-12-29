const auth = require('./auth');
const { isSuperAdminUser } = require('../services/system/developerSecretService');

/**
 * 开发者密钥管理接口的鉴权（R0 根权限，见权限 v3 D13 / 设计 3.9.2）：
 * 先认证，再要求「直接超级管理员」或「开发者密钥本身」。
 *
 * 权限 v3 起收口：不再允许三员中的系统管理员（或安全保密管理员）管理 / 查看
 * 开发者密钥。开发者密钥拥有全部内置 API 权限，明文一旦被非根主体拿到就等于
 * 一步根提权，因此后端必须自己把关；应用令牌与集成密钥同样不允许管理密钥。
 *
 * @param {Function} authFn 形如 (ctx, next) => Promise
 * @param {(userId: string) => Promise<boolean>} [isSuperAdminFn]
 */
function createGuard(authFn, isSuperAdminFn = isSuperAdminUser) {
  return async (ctx, next) => {
    await authFn(ctx, async () => {
      if (ctx.state?.application || ctx.state?.isApplicationToken || ctx.state?.isIntegrationKey) {
        ctx.status = 403;
        ctx.body = { code: 403, message: '应用令牌或集成密钥无权管理开发者密钥', data: null };
        return;
      }

      // 开发者密钥本身是根等效凭据，保留其管理能力（与原行为一致）。
      if (!ctx.state?.developerSecret) {
        const userId = ctx.state?.user?.user_id || ctx.state?.user?.id || null;
        const allowed = Boolean(userId) && await isSuperAdminFn(userId);
        if (!allowed) {
          ctx.status = 403;
          ctx.body = {
            code: 403,
            message: '只有超级管理员（或开发者密钥本身）可以管理或查看开发者密钥',
            data: null,
          };
          return;
        }
      }

      await next();
    });
  };
}

module.exports = createGuard(auth);
module.exports.createGuard = createGuard;
