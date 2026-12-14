/**
 * EADAF 个人中心（`/account/center`）的入口参数工具。
 *
 * 个人中心有两类使用方式：
 * 1. **管理台内部流程**（登录 / OAuth 授权）：遇到 must_change_password 时跳转过来，
 *    通过 `redirect` 记住原路，改密成功后自动回到原流程；
 * 2. **业务应用 iframe 嵌入**（PCS / 运营平台等）：`embed=1&hideHeader=1&app=&access_token=`
 *    由业务 BFF 拼 URL，改密成功后通过 `parent_origin` 指定的父窗口 postMessage 通知。
 *
 * 本文件只负责任务 1 的路径拼装与 redirect 校验；嵌入 URL 的参数契约见
 * `docs/sso-integration-guide.md` 的「个人中心嵌入」一节。
 */

export type AccountCenterTab = 'profile' | 'password';

/**
 * 只接受站内相对路径。
 * 以 `//` 开头的是协议相对地址（会被浏览器当成外链），必须拒绝，防开放重定向。
 */
export function sanitizeAccountRedirect(raw: string | null | undefined): string {
  const value = String(raw || '').trim();
  if (!value.startsWith('/') || value.startsWith('//')) return '';
  // 浏览器会把 `\` 当 `/` 解析（`/\evil.com` 实际指向 https://evil.com），
  // 控制字符也可能被解析器吞掉，一律拒绝；最后再用 URL 解析兜一层，只放行本站同源路径。
  if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return '';
  if (typeof window === 'undefined') return '';
  try {
    const parsed = new URL(value, window.location.origin);
    if (parsed.origin !== window.location.origin) return '';
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '';
  }
}

/** 拼个人中心路径；`redirect` 为改密成功后要回到的站内地址。 */
export function buildAccountCenterUrl(
  options: { redirect?: string | null; tab?: AccountCenterTab } = {},
): string {
  const params = new URLSearchParams();
  const redirect = sanitizeAccountRedirect(options.redirect);
  if (redirect) params.set('redirect', redirect);
  if (options.tab) params.set('tab', options.tab);
  const query = params.toString();
  return `/account/center${query ? `?${query}` : ''}`;
}

/**
 * 独立的首登改密页（不套管理台外壳、不含个人中心 tab）。
 * - 管理台 / OAuth 授权流程：`redirect` 为改完要回到的站内地址；
 * - 业务应用嵌入：由业务 BFF 直接拼带 `app` / `access_token` / `parent_origin` 的 URL，
 *   本函数只负责「站内流程」的跳转地址。
 */
export function buildFirstLoginUrl(options: { redirect?: string | null } = {}): string {
  const params = new URLSearchParams();
  const redirect = sanitizeAccountRedirect(options.redirect);
  if (redirect) params.set('redirect', redirect);
  const query = params.toString();
  return `/auth/first-login${query ? `?${query}` : ''}`;
}

/** 读取当前登录页 / 授权页 URL 上带的 `redirect`（未登录跳登录时塞进来的原路）。 */
export function readAccountRedirectFromLocation(): string {
  if (typeof window === 'undefined') return '';
  return sanitizeAccountRedirect(new URLSearchParams(window.location.search).get('redirect'));
}
