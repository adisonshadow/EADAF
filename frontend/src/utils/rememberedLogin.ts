/**
 * 「记住登录名」：只把用户名写进 cookie，**绝不存密码或 token**。
 *
 * 用 cookie 而不是 localStorage：过期时间交给浏览器统一管理（Max-Age），
 * 且登录页在渲染前就能同步读到，不需要额外的 effect。
 *
 * 约定：
 * - 值做 encodeURIComponent，避免中文 / 空格 / 分号破坏 cookie；
 * - `Path=/` 让整个站点都能读到，`SameSite=Lax` 防跨站携带；
 * - https 下追加 `Secure`，纯 http 的内网部署则不加（否则读不到）；
 * - 取消勾选时把 Max-Age 置 0 立即失效。
 */

export const REMEMBERED_USERNAME_COOKIE = 'eadaf_login_username';
export const REMEMBERED_USERNAME_DAYS = 30;

/** 读回上次记住的用户名；没有或读不出来时返回空串。 */
export function readRememberedUsername(): string {
  if (typeof document === 'undefined' || !document.cookie) return '';
  const prefix = `${REMEMBERED_USERNAME_COOKIE}=`;
  for (const part of document.cookie.split(';')) {
    const item = part.trim();
    if (!item.startsWith(prefix)) continue;
    try {
      return decodeURIComponent(item.slice(prefix.length));
    } catch {
      return '';
    }
  }
  return '';
}

/** 记住用户名；传空串等同于清除。 */
export function saveRememberedUsername(username: string, days: number = REMEMBERED_USERNAME_DAYS): void {
  const value = String(username ?? '').trim();
  if (!value) {
    clearRememberedUsername();
    return;
  }
  if (typeof document === 'undefined') return;
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
  const maxAge = Math.max(1, Math.round(days * 24 * 60 * 60));
  document.cookie = `${REMEMBERED_USERNAME_COOKIE}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secure}`;
}

/** 清掉记住的用户名（登录成功但没勾选时调用）。 */
export function clearRememberedUsername(): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${REMEMBERED_USERNAME_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
}
