/**
 * 登录失败文案：把 axios / 业务异常翻译成用户看得懂的一句话。
 *
 * 背景：登录接口的 401 在「登录页」被全局错误处理器刻意静默（避免刷新令牌时闪提示），
 * 于是页面里只剩一句笼统的"登录失败，请稍后重试"——密码错、账号禁用、限流、服务异常
 * 全都长一样。这里按后端 message → HTTP 状态 → 网络层的顺序逐级兜底。
 */

interface LoginErrorLike {
  response?: {
    status?: number;
    data?: { message?: unknown; error_description?: unknown } | string | null;
  };
  info?: { message?: unknown };
  request?: unknown;
  message?: unknown;
}

function backendMessageOf(error: LoginErrorLike): string {
  const data = error?.response?.data;
  // 只认 JSON 信封里的 message；网关/代理返回的纯文本（"Bad Gateway"）不适合直接给用户看
  if (data && typeof data === 'object') {
    const description = data.error_description;
    if (typeof description === 'string' && description.trim()) return description.trim();
    const message = data.message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }

  const infoMessage = error?.info?.message;
  if (typeof infoMessage === 'string' && infoMessage.trim()) return infoMessage.trim();

  const message = error?.message;
  if (
    typeof message === 'string'
    && message.trim()
    && !/^Request failed with status code/i.test(message)
    && message !== 'Network Error'
  ) {
    return message.trim();
  }
  return '';
}

export function resolveLoginErrorMessage(error: unknown): string {
  const err = (error || {}) as LoginErrorLike;
  const status = err.response?.status;

  // 请求已发出但没有任何响应：断网 / 服务没起 / 超时
  if (!status) {
    return err.request ? '无法连接服务器，请检查网络或服务是否已启动' : '登录失败，请稍后重试';
  }

  const detail = backendMessageOf(err);

  if (status === 400) return detail || '请输入用户名和密码';
  if (status === 401) return detail || '用户名或密码不正确';
  if (status === 403) return detail || '账号已被禁用，请联系管理员';
  if (status === 429) return detail || '登录失败次数过多，请稍后重试';
  if (status >= 500) return detail || '系统错误，请稍后重试';
  return detail || '登录失败，请稍后重试';
}
