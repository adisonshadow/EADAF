'use strict';

/**
 * 用户权限 v3 控制器：
 * - GET  /api/v1/auth/me/permissions（本人静态有效权限，旧前端兼容）
 * - GET  /api/v1/user-permissions/catalog
 * - GET  /api/v1/user-permissions/effective?userId=... | ?roleId=...
 * - POST /api/v1/user-permissions/grants/batch
 */

const userPermissionService = require('../services/permissions/userPermissionService');

function sendOk(ctx, data, message = 'success') {
  ctx.status = 200;
  ctx.body = { code: 200, message, data };
}

function sendError(ctx, error, fallbackMessage) {
  const status = Number(error?.status) || 500;
  if (status >= 500) {
    console.error('[userPermissionController]', error);
  }
  ctx.status = status;
  ctx.body = {
    code: status,
    message: status >= 500 ? fallbackMessage : (error?.message || fallbackMessage),
    ...(error?.error_code ? { error_code: error.error_code } : {}),
    data: null,
  };
}

function isNonUserCredential(ctx) {
  const state = ctx.state || {};
  return Boolean(
    state.application
    || state.isApplicationToken
    || state.integrationKey
    || state.isIntegrationKey,
  );
}

class UserPermissionController {
  static async getMyPermissions(ctx) {
    try {
      if (isNonUserCredential(ctx)) {
        ctx.status = 403;
        ctx.body = {
          code: 403,
          message: '应用令牌 / 集成密钥不能读取用户权限清单',
          error_code: 'CONSOLE_CAPABILITY_FORBIDDEN',
          data: null,
        };
        return;
      }
      const userId = ctx.state.user?.user_id || ctx.state.user?.id;
      if (!userId) {
        ctx.status = 401;
        ctx.body = { code: 401, message: '未登录', error_code: 'AUTH_REQUIRED', data: null };
        return;
      }
      const data = await userPermissionService.getMyPermissions(userId, {
        rootBypass: ctx.state.isDeveloperSecret === true || Boolean(ctx.state.developerSecret),
      });
      sendOk(ctx, data);
    } catch (error) {
      sendError(ctx, error, '获取当前用户权限失败');
    }
  }

  static async getCatalog(ctx) {
    try {
      const rawTypes = ctx.query.types || ctx.query.type || null;
      const data = await userPermissionService.getCatalog({ types: rawTypes });
      sendOk(ctx, data);
    } catch (error) {
      sendError(ctx, error, '获取权限目录失败');
    }
  }

  static async getEffective(ctx) {
    try {
      const userId = ctx.query.userId || ctx.query.user_id || null;
      const roleId = ctx.query.roleId || ctx.query.role_id || null;
      if (userId && roleId) {
        ctx.status = 400;
        ctx.body = { code: 400, message: 'userId 与 roleId 只能传一个', data: null };
        return;
      }
      if (!userId && !roleId) {
        ctx.status = 400;
        ctx.body = { code: 400, message: '请提供 userId 或 roleId', data: null };
        return;
      }
      const data = userId
        ? await userPermissionService.getEffectiveForUser(userId)
        : await userPermissionService.getEffectiveForRole(roleId);
      sendOk(ctx, data);
    } catch (error) {
      sendError(ctx, error, '获取有效权限失败');
    }
  }

  static async applyGrantChanges(ctx) {
    try {
      const body = ctx.request.body || {};
      const items = body.items;
      if (!Array.isArray(items)) {
        ctx.status = 400;
        ctx.body = { code: 400, message: 'items 必须为数组', data: null };
        return;
      }
      const actor = {
        userId: ctx.state.user?.user_id || ctx.state.user?.id || null,
        rootBypass: ctx.state.isDeveloperSecret === true || Boolean(ctx.state.developerSecret),
      };
      const data = await userPermissionService.applyGrantChanges(actor, items);
      sendOk(ctx, data, '权限已更新');
    } catch (error) {
      sendError(ctx, error, '更新权限失败');
    }
  }
}

module.exports = UserPermissionController;
