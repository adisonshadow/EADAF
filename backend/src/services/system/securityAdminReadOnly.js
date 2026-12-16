/**
 * 三员模式下「安全保密管理员在身份与权限 / 系统运维只读」的判定。
 *
 * 纯函数，供 auth 中间件和单测共用；不查库、不碰 ctx。
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** 身份与权限、系统运维两组模块的写接口前缀 */
const PROTECTED_PREFIXES = [
  /^\/api\/v1\/users(\/|$)/,
  /^\/api\/v1\/departments(\/|$)/,
  /^\/api\/v1\/roles(\/|$)/,
  /^\/api\/v1\/permissions(\/|$)/,
  /^\/api\/v1\/admin\/builtin-apis(\/|$)/,
  /^\/api\/v1\/system(\/|$)/,
  /^\/api\/v1\/admin\/app-deployment(\/|$)/,
];

/** 用 POST 表达、但本质是只读/自服务的接口 */
const READ_LIKE_WRITE_PATHS = new Set([
  '/api/v1/roles/check-permission',
  '/api/v1/users/request-password-reset',
  '/api/v1/users/reset-password-with-token',
]);

/** 本人改密、本人头像仍允许 */
const SELF_SERVICE_PATTERN = /^\/api\/v1\/users\/([^/]+)\/(change-password|avatar)$/;

function isProtectedModulePath(pathname) {
  return PROTECTED_PREFIXES.some((pattern) => pattern.test(pathname));
}

/**
 * @param {object} input
 * @param {string} input.method HTTP 方法
 * @param {string} input.path 请求路径（ctx.path）
 * @param {string} [input.userId] 当前登录用户
 * @param {boolean} input.threeMemberEnabled 三员是否开启
 * @param {string|null} input.threeMemberRole 当前用户三员身份
 * @returns {boolean} true 表示应拒绝
 */
function isSecurityAdminReadOnlyViolation({
  method,
  path,
  userId,
  threeMemberEnabled,
  threeMemberRole,
}) {
  if (SAFE_METHODS.has(String(method || '').toUpperCase())) return false;
  if (!threeMemberEnabled) return false;
  if (threeMemberRole !== 'security_admin') return false;

  const pathname = String(path || '');
  if (!isProtectedModulePath(pathname)) return false;
  if (READ_LIKE_WRITE_PATHS.has(pathname)) return false;

  const selfService = SELF_SERVICE_PATTERN.exec(pathname);
  if (selfService && String(selfService[1]) === String(userId || '')) return false;

  return true;
}

module.exports = {
  isSecurityAdminReadOnlyViolation,
  isProtectedModulePath,
  PROTECTED_PREFIXES,
};
