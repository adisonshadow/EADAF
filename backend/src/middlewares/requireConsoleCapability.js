'use strict';

/**
 * 管理台能力门禁（v3）：用户令牌必须具备指定 `console:*` 能力之一（或对应 UI action 别名）。
 *
 * 行为（契约 §2 / §3）：
 * - 开发者密钥（root 全权）→ bypass；
 * - 应用令牌 / 集成密钥 → 一律 403（不能调用管理台接口）；
 * - 用户令牌 → 由 UserPermissionService 判定（superadmin 直接绑定 bypass）；
 * - 无用户身份 → 401（应挂在 auth 之后使用；本中间件不自行跑 auth）。
 *
 * 注意：只做“能力是否存在”校验，不做资源级 management_scope（appIds / orgIds 等）；
 * 资源级约束由调用方使用 `userPermissionService.hasCapability(userId, code, { appId, ... })`
 * 或 `getManagementScope` / `assertCanManageApplication` 校验。
 *
 * 用法：
 *   router.get('/x', auth, requireConsoleCapability('console:application:permission:read'), handler)
 *   requireConsoleCapability(['console:a', 'console:b'])  // 任一满足
 *   requireConsoleCapability('application:permission:update') // UI action 别名
 */

const userPermissionService = require('../services/permissions/userPermissionService');
const { resolveConsoleCapabilityCodes } = require('../services/permissions/consoleCapabilities');

function requireConsoleCapability(...input) {
  const flattened = input.flat(Infinity);
  const codes = resolveConsoleCapabilityCodes(flattened);
  if (!codes.length) {
    throw new Error('requireConsoleCapability 需要至少一个能力码');
  }

  return async function consoleCapabilityGuard(ctx, next) {
    const state = ctx.state || {};

    // 开发者密钥是开发/测试环境的全权根凭据
    if (state.developerSecret || state.isDeveloperSecret === true) {
      return await next();
    }

    // 应用令牌 / 集成密钥不能管理控制台
    if (
      state.application
      || state.isApplicationToken
      || state.integrationKey
      || state.isIntegrationKey
    ) {
      ctx.status = 403;
      ctx.body = {
        code: 403,
        message: '应用令牌 / 集成密钥不能调用管理台接口',
        error_code: 'CONSOLE_CAPABILITY_FORBIDDEN',
        data: null,
      };
      return;
    }

    const user = state.user;
    const userId = user?.user_id || user?.id || null;
    if (!userId) {
      ctx.status = 401;
      ctx.body = {
        code: 401,
        message: '未登录',
        error_code: 'AUTH_REQUIRED',
        data: null,
      };
      return;
    }

    let allowed = false;
    for (const code of codes) {
      if (await userPermissionService.hasCapability(userId, code)) {
        allowed = true;
        break;
      }
    }
    if (!allowed) {
      ctx.status = 403;
      ctx.body = {
        code: 403,
        message: `无权执行该管理台操作（需要 ${codes.join(' 或 ')}）`,
        error_code: 'CONSOLE_CAPABILITY_FORBIDDEN',
        data: null,
      };
      return;
    }
    await next();
  };
}

module.exports = requireConsoleCapability;
module.exports.requireConsoleCapability = requireConsoleCapability;
