const auth = require('./auth');

/**
 * 开发者密钥管理接口的鉴权：先认证，再要求「超管 / 三员中的系统管理员 / 开发者密钥本身」。
 *
 * 不能只依赖前端隐藏菜单：开发者密钥拥有全部内置 API 权限，普通用户若能创建
 * 就等于一步提权，因此后端必须自己把关。应用令牌同样不允许管理密钥。
 */
module.exports = async (ctx, next) => {
  await auth(ctx, async () => {
    if (ctx.state.application) {
      ctx.status = 403;
      ctx.body = { code: 403, message: '应用令牌无权管理开发者密钥', data: null };
      return;
    }

    const {
      isDeveloperSecretAdmin,
      isDeveloperSecretViewer,
    } = require('../services/system/developerSecretService');
    const isRead = ctx.method === 'GET' || ctx.method === 'HEAD';
    const allowed = isRead
      ? await isDeveloperSecretViewer(ctx)
      : await isDeveloperSecretAdmin(ctx);
    if (!allowed) {
      ctx.status = 403;
      ctx.body = {
        code: 403,
        message: isRead
          ? '只有超级管理员或三员管理员可以查看开发者密钥'
          : '只有超级管理员（或三员中的系统管理员）可以管理开发者密钥',
        data: null,
      };
      return;
    }
    await next();
  });
};
