const {
  matchApiPermission,
  assertBuiltinApiAccess,
  parseBuiltinApiScope,
} = require('../services/builtinApi/builtinApiPermissionService');
const userPermissionService = require('../services/permissions/userPermissionService');
const { ApplicationPermission } = require('../models');
const { decideApplicationPlatformApiAccess } = require('../services/permissions/appTokenPolicy');

/**
 * 内置 API 访问强制中间件
 *
 * 放在 auth 之后、具体路由处理之前。对每个请求：
 * 1. 按 method + path 匹配内置 API 清单；未命中（非内置 API 路由）→ 直接放行，不影响既有逻辑。
 * 2. 命中则按调用主体鉴权：
 *    - 应用令牌（ctx.state.application）→ v3 以 `application_permissions`(PLATFORM_API) 为准；
 *      该应用在新表暂无 PLATFORM_API 记录时回退旧 `applications.builtin_api_scope`（兼容升级）。
 *      系统内置应用 EADAF 短路为全部权限；`adminCapability` / `appGrantable=false` 的 code
 *      仅当存量记录 `legacy_exempt=true` 时继续放行，否则拒绝（应用 Token 不能调用管理面能力）。
 *    - 用户令牌（ctx.state.user）→ v3 统一走 UserPermissionService：有效权限（直接/组织继承角色、
 *      部门、职责、all_users、依赖闭包）包含该 PLATFORM_API code 才放行；superadmin 直接绑定 bypass。
 *      不再读取旧 builtin_api_configs.access_restriction；consoles 能力（console:*）也经同一引擎判定。
 *    - 集成密钥：无用户/应用身份 → 拒绝（保持原行为）。
 *
 * 可信应用上下文说明：此处仅校验 PLATFORM_API，`app_bound_org` 只作用于 BUSINESS_API，
 * 因此不从 `?app=` / `ctx.state.ssoApplicationId` 取任何应用上下文。
 *
 * 仅应挂载到内置 API 路由组（users/roles/departments/permissions），避开公开端点。
 */
module.exports = async (ctx, next) => {
  // 开发者密钥是面向开发/测试环境的全权凭据：拥有全部内置 API 权限，
  // 不受单条 API 的 accessRestriction（角色/组织）限制。
  if (ctx.state?.developerSecret) {
    return await next();
  }

  const matched = await matchApiPermission(ctx.method, ctx.path);
  if (!matched) {
    // 非内置 API 清单路由：放行，由既有逻辑（auth 等）决定
    return await next();
  }

  // 用户令牌：v3 统一权限引擎（含 superadmin bypass、依赖闭包、角色/组织/职责来源）
  const userId = ctx.state?.user?.user_id || ctx.state?.user?.id || null;
  if (userId) {
    const allowed = await userPermissionService.hasPermission(userId, 'PLATFORM_API', matched.code);
    if (!allowed) {
      throw Object.assign(
        new Error(`无权访问该内置 API：未开通 ${matched.code}`),
        { status: 403, error_code: 'BUILTIN_API_FORBIDDEN' },
      );
    }
    return await next();
  }

  // 应用令牌：application_permissions(PLATFORM_API) 优先，旧 builtin_api_scope 兜底
  const application = ctx.state?.application;
  if (application) {
    const isSystemApp = application.code === 'EADAF';
    let appPermissionRows = [];
    if (!isSystemApp) {
      appPermissionRows = await ApplicationPermission.findAll({
        where: { application_id: application.application_id, scope_type: 'PLATFORM_API' },
        attributes: ['scope_code', 'legacy_exempt'],
        raw: true,
      });
    }
    const decision = decideApplicationPlatformApiAccess({
      platformCode: matched.code,
      applicationCode: application.code,
      appPermissionRows,
      legacyCodes: parseBuiltinApiScope(application.builtin_api_scope),
    });
    if (!decision.allowed) {
      const message = decision.reason === 'not_grantable'
        ? `无权访问该内置 API：${matched.code} 为管理面/不可授予应用的能力`
        : `无权访问该内置 API：应用未开通 ${matched.code}`;
      throw Object.assign(
        new Error(message),
        {
          status: 403,
          error_code: decision.reason === 'not_grantable'
            ? 'APPLICATION_API_NOT_GRANTABLE'
            : 'APPLICATION_API_FORBIDDEN',
        },
      );
    }
    return await next();
  }

  // 集成密钥 / 其他无用户主体：保持原有默认拒绝
  await assertBuiltinApiAccess(ctx, matched);
  await next();
};
