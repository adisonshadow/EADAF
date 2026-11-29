/**
 * 登录失败文案自检（node --import tsx frontend/src/utils/loginError.verify.ts）
 *
 * 锁住用户实际会看到的四类结果：
 *   1. 密码错 → 后端原文（用户名或密码错误），不是"请稍后重试"；
 *   2. 账号禁用 / 限流 → 后端原文；
 *   3. 网关 5xx（后端没返 message）→ "系统错误，请稍后重试"；
 *   4. 断网 → "无法连接服务器…"。
 */
import assert from 'node:assert/strict';

import { resolveLoginErrorMessage } from './loginError';

const response = (status: number, data: unknown, extra: Record<string, unknown> = {}) => ({
  response: { status, data },
  ...extra,
});

// 1. 密码错：后端原文优先
assert.equal(
  resolveLoginErrorMessage(response(401, { code: 401, message: '用户名或密码错误' })),
  '用户名或密码错误',
);

// 2. 账号禁用 / 限流
assert.equal(
  resolveLoginErrorMessage(response(403, { code: 403, message: '用户已被禁用' })),
  '用户已被禁用',
);
assert.equal(
  resolveLoginErrorMessage(response(429, { code: 429, message: '登录失败次数过多，请一小时后重试' })),
  '登录失败次数过多，请一小时后重试',
);

// 3. 没有 message 时按状态兜底
assert.equal(resolveLoginErrorMessage(response(401, null)), '用户名或密码不正确');
assert.equal(resolveLoginErrorMessage(response(500, {})), '系统错误，请稍后重试');
assert.equal(resolveLoginErrorMessage(response(502, 'Bad Gateway')), '系统错误，请稍后重试');
assert.equal(resolveLoginErrorMessage(response(400, {})), '请输入用户名和密码');

// 4. 网络层
assert.equal(
  resolveLoginErrorMessage({ request: {}, message: 'Network Error' }),
  '无法连接服务器，请检查网络或服务是否已启动',
);
assert.equal(resolveLoginErrorMessage({ message: 'timeout of 10000ms exceeded' }), '登录失败，请稍后重试');

// 5. axios 英文兜底文案不会被直接甩给用户
assert.equal(
  resolveLoginErrorMessage(response(500, {}, { message: 'Request failed with status code 500' })),
  '系统错误，请稍后重试',
);

// 6. OAuth 风格的 error_description 也能取出
assert.equal(
  resolveLoginErrorMessage(response(400, { error_description: 'invalid_grant' })),
  'invalid_grant',
);

process.stdout.write('✅ 登录失败文案自检通过\n');
