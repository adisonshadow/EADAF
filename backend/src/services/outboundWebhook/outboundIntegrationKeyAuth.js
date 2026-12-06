/**
 * 出站推送携带「我方集成密钥」的纯逻辑。
 *
 * 与 `buildAuthOptions`（对方要求的鉴权）是两件事：
 * - `auth_type/auth_secret_enc`：对方要我们怎么证明身份 / 给对方的凭据；
 * - `bound_application_ids` + `key_header_name`：把**我方签发的集成密钥**放进请求头，
 *   让外部系统反过来验证「这次调用确实来自 EADAF」。
 *
 * 抽成纯函数便于单测：不依赖 DB、不依赖 HTTP。
 */

const KEY_AUTH_MODES = new Set(['header', 'bearer']);
const DEFAULT_KEY_HEADER = 'X-API-Key';
const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

function normalizeKeyAuthMode(mode) {
  const value = String(mode || 'header').toLowerCase();
  return KEY_AUTH_MODES.has(value) ? value : 'header';
}

function normalizeKeyHeaderName(name) {
  const value = String(name || '').trim();
  if (!value) return DEFAULT_KEY_HEADER;
  if (!HEADER_NAME_PATTERN.test(value)) {
    throw Object.assign(new Error('密钥请求头名称不合法'), { status: 400 });
  }
  return value;
}

function normalizeBoundApplicationIds(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const out = [];
  for (const value of input) {
    const id = String(value || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 非 HTTPS 只警告不拦截：这里只做判定，用于前端提示与运行记录标记 */
function isInsecureUrl(url) {
  return /^http:\/\//i.test(String(url || '').trim());
}

/**
 * 绑定多应用时 header 只能带一个值，必须先定序：
 * 触发来源应用优先，其次是绑定列表里的其余应用（保持用户选择顺序）。
 */
function orderBoundApplications(boundApplicationIds, triggerApplicationIds = []) {
  const bound = normalizeBoundApplicationIds(boundApplicationIds);
  const triggerHit = (Array.isArray(triggerApplicationIds) ? triggerApplicationIds : [])
    .map(String)
    .filter((id) => bound.includes(id));
  const rest = bound.filter((id) => !triggerHit.includes(id));
  return [...triggerHit, ...rest];
}

/**
 * 把密钥写进请求头。
 * - mode=header：写自定义头（默认 X-API-Key）；若同名头已被「对方鉴权」占用则不覆盖，避免互相踩踏；
 * - mode=bearer：写 Authorization: Bearer <key>。
 * @returns {{headers: object, applied: boolean, skippedReason?: string}}
 */
function applyIntegrationKeyAuth({ mode, headerName, secret, headers = {} } = {}) {
  const next = { ...headers };
  if (!secret) return { headers: next, applied: false, skippedReason: 'no_secret' };

  const authMode = normalizeKeyAuthMode(mode);
  if (authMode === 'bearer') {
    if (next.Authorization || next.authorization) {
      return { headers: next, applied: false, skippedReason: 'authorization_taken' };
    }
    next.Authorization = `Bearer ${secret}`;
    return { headers: next, applied: true };
  }

  const name = normalizeKeyHeaderName(headerName);
  if (next[name] !== undefined) {
    return { headers: next, applied: false, skippedReason: 'header_taken' };
  }
  next[name] = secret;
  return { headers: next, applied: true };
}

module.exports = {
  DEFAULT_KEY_HEADER,
  KEY_AUTH_MODES,
  normalizeKeyAuthMode,
  normalizeKeyHeaderName,
  normalizeBoundApplicationIds,
  isInsecureUrl,
  orderBoundApplications,
  applyIntegrationKeyAuth,
};
