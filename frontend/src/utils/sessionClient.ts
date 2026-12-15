import { postAuthRefresh } from '@/services/EADAF/api/auth';
import { getAuth, saveAuth, saveSsoSid } from './auth';

/**
 * 管理台的会话客户端：访问令牌静默刷新。
 *
 * 为什么需要：Phase 1 起访问令牌会收紧到 15 分钟（`SSO_ACCESS_TOKEN_TTL`），
 * 没有静默刷新就会每 15 分钟把人踢回登录页。
 *
 * 约定：
 * - **单飞**：并发请求同时 401 只触发一次刷新（Promise 复用）；
 * - **跨标签页**：Web Locks 串行化刷新；等锁期间若其它标签页已轮换令牌，
 *   直接复用 localStorage 里的新令牌，不再拿旧 refresh_token 重复刷新
 *   （旧令牌在 60s 宽限内复用会返回 401 TOKEN_INVALID，误触发登出）；
 * - 只对"令牌过期"这类可恢复的 401 刷新；`SESSION_REVOKED` / `TOKEN_INVALID`
 *   表示会话真的没了，刷新也救不回来，交给调用方清会话回登录页；
 * - 网络错误 / EADAF 5xx 属于"暂不可判定"（transient），不清会话；
 *   只有刷新明确被拒（401/403/400 等）才算 expired。
 * - 刷新失败不抛错，返回结果（由上层决定后续处置）。
 *
 * 刷新令牌是**不透明随机串**（`rt_…`），这里只回传、不解码。
 */

export type RefreshOutcome = 'ok' | 'expired' | 'transient';

let refreshing: Promise<RefreshOutcome> | null = null;

async function doRefresh(): Promise<RefreshOutcome> {
  const initial = getAuth();
  if (!initial.refreshToken) return 'expired';

  const run = async (): Promise<RefreshOutcome> => {
    // 等跨标签页锁期间，其它标签页可能已经完成刷新并写回新令牌：
    // 此时直接复用，避免拿已轮换的旧 refresh_token 再刷（会被判无效）。
    const current = getAuth();
    if (!current.refreshToken) return 'expired';
    if (current.refreshToken !== initial.refreshToken || current.token !== initial.token) {
      return 'ok';
    }

    try {
      const res = await postAuthRefresh(
        { refresh_token: current.refreshToken },
        { skipErrorHandler: true },
      );
      const data = (res as { data?: { token?: string; refresh_token?: string; sid?: string } } | undefined)?.data;
      if (!data?.token) return 'expired';

      saveAuth(data.token, data.refresh_token || current.refreshToken);
      if (data.sid) saveSsoSid(data.sid);
      return 'ok';
    } catch (error: any) {
      const status = error?.response?.status;
      // 网络异常 / 超时 / 429 / 5xx：EADAF 暂不可用，保留登录态等下次重试
      if (!error?.response || status === 429 || (typeof status === 'number' && status >= 500)) {
        console.warn('静默刷新访问令牌暂时失败（网络/EADAF 不可用），保留登录态:', error);
        return 'transient';
      }
      console.warn('静默刷新访问令牌失败:', error);
      return 'expired';
    }
  };

  // 跨标签页串行化：同一 origin 下只让一个标签页真正执行刷新
  if (
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    try {
      return await navigator.locks.request('eadaf-auth-refresh', run);
    } catch (error) {
      console.warn('跨标签页刷新锁获取失败，回退为单页刷新:', error);
      return run();
    }
  }
  return run();
}

/** 单飞刷新：同一标签页并发的 401 共用同一次刷新请求（跨标签页另由 Web Locks 串行化） */
export function refreshSessionOnce(): Promise<RefreshOutcome> {
  if (!refreshing) {
    refreshing = doRefresh().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

/**
 * 这个 401 值不值得先刷新一次？
 * - 必须是 401；
 * - 带 `error_code` 时只认 `TOKEN_EXPIRED`；
 * - 老后端不带 `error_code`：试一次（刷新失败无副作用）。
 */
export function shouldTryRefresh(status?: number, errorCode?: string): boolean {
  if (status !== 401) return false;
  if (!errorCode) return true;
  return errorCode === 'TOKEN_EXPIRED';
}
