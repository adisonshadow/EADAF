/**
 * 登录凭据裁剪：粘贴用户名 / 密码时很容易把首尾空白一起带进来（从聊天工具、Excel、
 * 邮件正文里复制最常见），用户看着"没错"的账密却登录失败，报错还说不清原因。
 *
 * 规则：
 * - 只处理字符串；其它类型返回空串，交给必填校验去报错，不要在这里抛异常；
 * - `String.prototype.trim()` 已覆盖普通空格、\t \n \r、\u00A0（网页 / Excel 复制常见）
 *   和 \u3000（中文全角空格）；
 * - 零宽字符（\u200B-\u200D）与 BOM（\uFEFF 在首尾时 trim 能去掉，夹在中间不能）按规范
 *   不算空白，从富文本粘贴时也常混进来，一并去掉；
 * - **密码也裁**：密码里刻意保留首尾空白的情形极罕见，而"复制多一个空格"很常见。
 *   前端裁了后端也裁（见 backend authController.login），两端一致才不会出现
 *   "前端看着能登、直接调 API 登不上"这种差异。
 *
 * 中间的空格（用户名 "zhang san"、密码 "p@ss word"）一律保留，只动首尾。
 */

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;

/** 裁掉首尾空白与零宽字符；非字符串按空串处理。 */
export function trimLoginField(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(ZERO_WIDTH, '').trim();
}

/**
 * 裁掉登录凭据里的 username / password，其它键（application_id、login_app_id、
 * captcha_data、sid 等）原样带过去，不改变入参对象。
 */
export function trimLoginCredentials<
  T extends { username?: unknown; password?: unknown },
>(credentials: T): T & { username: string; password: string } {
  return {
    ...credentials,
    username: trimLoginField(credentials.username),
    password: trimLoginField(credentials.password),
  };
}
