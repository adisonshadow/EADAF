const { User, UserRole, Role } = require('../models');
const { isThreeMemberEnabled } = require('../services/system/threeMember');

const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
const VALID_DUTIES = new Set(['system_admin', 'security_admin', 'auditor']);

/**
 * 高危管理接口：仅「超级管理员」或「三员中指定职责」可访问。
 *
 * 用法：`requireDutyOrSuperAdmin(['system_admin', 'security_admin'])`
 * - 开发者密钥视为全权；
 * - 应用令牌拒绝；
 * - 三员未启用时只有超管可通过（职责不存在）；
 * - 只认用户直接绑定的 SUPER_ADMIN 角色，不认组织继承。
 */
module.exports = function requireDutyOrSuperAdmin(duties = []) {
  const allowedDuties = duties.filter((duty) => VALID_DUTIES.has(duty));

  return async (ctx, next) => {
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
    if (isSuperAdmin) {
      return next();
    }

    if (!allowedDuties.length) {
      ctx.status = 403;
      ctx.body = { code: 403, message: '仅超级管理员可执行该操作', data: null };
      return;
    }
    if (!(await isThreeMemberEnabled())) {
      ctx.status = 403;
      ctx.body = { code: 403, message: '仅超级管理员可执行该操作（三员模式未启用）', data: null };
      return;
    }

    const user = await User.findByPk(userId, { attributes: ['three_member_role'] });
    const duty = user?.three_member_role || null;
    if (!duty || !allowedDuties.includes(duty)) {
      ctx.status = 403;
      ctx.body = { code: 403, message: '当前三员职责无权执行该操作', data: null };
      return;
    }

    await next();
  };
};
