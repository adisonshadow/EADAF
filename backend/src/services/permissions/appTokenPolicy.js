'use strict';

/**
 * 应用令牌访问平台接口（PLATFORM_API）的判定规则（纯函数）：
 * - 新表 `application_permissions`(PLATFORM_API) 优先；
 * - 该应用在新表暂无 PLATFORM_API 记录时回退旧 `applications.builtin_api_scope.permissionCodes`（兼容升级）；
 * - 系统内置应用 EADAF 短路为全部平台接口；
 * - `adminCapability` / `appGrantable=false` 的 code 默认不对应用令牌放行；
 *   仅当存量 application_permissions 行带 `legacy_exempt=true` 时继续运行（不可新增/导入）。
 */

const { isAdminCapability, isAppGrantable } = require('./scopeCatalog');

function decideApplicationPlatformApiAccess({
  platformCode,
  applicationCode = '',
  appPermissionRows = [],
  legacyCodes = [],
} = {}) {
  if (applicationCode === 'EADAF') {
    return { allowed: true, source: 'system_app', legacyExempt: false };
  }
  const code = String(platformCode || '');
  const restricted = isAdminCapability('PLATFORM_API', code) || !isAppGrantable('PLATFORM_API', code);

  if (Array.isArray(appPermissionRows) && appPermissionRows.length) {
    const row = appPermissionRows.find((item) => (item.scope_code || item.scopeCode) === code);
    if (!row) return { allowed: false, source: 'application_permissions', reason: 'not_granted' };
    const legacyExempt = Boolean(
      row.legacy_exempt !== undefined ? row.legacy_exempt : row.legacyExempt,
    );
    if (restricted && !legacyExempt) {
      return { allowed: false, source: 'application_permissions', reason: 'not_grantable' };
    }
    return { allowed: true, source: 'application_permissions', legacyExempt };
  }

  // 新表无 PLATFORM_API 记录 → 回退旧字段；但高风险/管理面接口不在回退中放行
  if (restricted) {
    return { allowed: false, source: 'legacy_builtin_scope', reason: 'not_grantable' };
  }
  const codes = (legacyCodes || []).map(String);
  if (!codes.includes(code)) {
    return { allowed: false, source: 'legacy_builtin_scope', reason: 'not_granted' };
  }
  return { allowed: true, source: 'legacy_builtin_scope', legacyExempt: false };
}

module.exports = { decideApplicationPlatformApiAccess };
