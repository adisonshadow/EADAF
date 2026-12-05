const { User, UserRole, Role } = require('../models');

const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';

/**
 * 仅超级管理员（直接绑定 SUPER_ADMIN 角色）可访问。
 *
 * 用于应用管理、内置 API 配置等高危管理面；三员职责不在此放行，
 * 职责型权限请使用内置 API 的 mode:duty 限制。
 *
 * - 开发者密钥视为全权主体（与 auth 中间件一致）；
 * - 应用令牌一律拒绝；
 * - 只认用户直接角色，不认组织继承角色，避免「部门绑超管」绕过。
 */
module.exports = async (ctx, next) => {
  if (ctx.state?.developerSecret) {
    return next();
  }
  if (ctx.state?.application || ctx.state?.isApplicationToken) {
    ctx.status = 403;
    ctx.body = { code: 403, message: '应用令牌无权访问该管理接口', data: null };
    return;
  }

  const userId = ctx.state?.user?.user_id || ctx.state?.user?.id;
  if (!userId) {
    ctx.status = 401;
    ctx.body = { code: 401, message: '未认证', data: null };
    return;
  }

  const userRoles = await UserRole.findAll({
    where: { user_id: userId },
    attributes: ['role_id'],
  });
  const roleIds = userRoles.map((row) => String(row.role_id)).filter(Boolean);
  let isSuperAdmin = false;
  if (roleIds.length) {
    const roles = await Role.findAll({
      where: { role_id: roleIds },
      attributes: ['code'],
    });
    isSuperAdmin = roles.some((role) => role.code === SUPER_ADMIN_ROLE_CODE);
  }

  if (!isSuperAdmin) {
    ctx.status = 403;
    ctx.body = { code: 403, message: '仅超级管理员可执行该操作', data: null };
    return;
  }

  await next();
};
