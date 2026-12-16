/**
 * HTTP Range（RFC 7233）下载范围解析。
 *
 * 只支持 bytes 单位的单段范围；多段范围（multipart/byteranges）与语法非法的
 * Range 按规范忽略，由调用方返回 200 全量。合法但不可满足的范围返回
 * unsatisfiable，由调用方返回 416。
 */

/**
 * 解析单段 Range 请求头。
 *
 * @param {string} header Range 请求头的值
 * @param {number} size 对象总字节数
 * @returns {null | { unsatisfiable: true } | { start: number, end: number }}
 *   null：没有 Range 或应忽略；{ unsatisfiable: true }：应回 416；{ start, end }：闭区间，应回 206。
 */
function parseRangeHeader(header, size) {
  if (typeof header !== 'string') return null;
  const text = header.trim();
  if (!text) return null;
  if (!Number.isSafeInteger(size) || size < 0) return null;

  const eq = text.indexOf('=');
  if (eq <= 0) return null;
  if (text.slice(0, eq).trim().toLowerCase() !== 'bytes') return null;

  const spec = text.slice(eq + 1).trim();
  // 不生成 multipart/byteranges，多段 Range 按规范忽略
  if (!spec || spec.includes(',')) return null;

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return null;
  const [, firstRaw, lastRaw] = match;
  if (!firstRaw && !lastRaw) return null;

  if (!firstRaw) {
    const suffixLength = Number(lastRaw);
    if (suffixLength <= 0) return { unsatisfiable: true };
    if (size === 0) return { unsatisfiable: true };
    return { start: suffixLength >= size ? 0 : size - suffixLength, end: size - 1 };
  }

  const start = Number(firstRaw);
  if (start >= size) return { unsatisfiable: true };
  if (!lastRaw) return { start, end: size - 1 };

  const end = Math.min(Number(lastRaw), size - 1);
  if (end < start) return null;
  return { start, end };
}

/**
 * 规范化 ETag 为强实体标签（带双引号）。弱标签返回 null，不能用于 If-Range 强比较。
 */
function normalizeEntityTag(value) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^W\//i.test(raw)) return null;
  if (raw.startsWith('"') && raw.endsWith('"')) return raw;
  return `"${raw}"`;
}

/**
 * If-Range 是否允许继续按 Range 读取：缺省允许；传了 ETag 时必须与当前 ETag 强匹配。
 * 不支持 HTTP-date 形式（按不匹配处理，退回 200 全量）。
 */
function ifRangeAllowsRange(ifRange, etag) {
  if (ifRange === undefined || ifRange === null) return true;
  const raw = String(ifRange).trim();
  if (!raw) return true;
  const candidate = normalizeEntityTag(raw);
  const current = normalizeEntityTag(etag);
  return Boolean(candidate && current && candidate === current);
}

/**
 * 结合 If-Range 计算最终生效的范围。
 */
function resolveRangeRequest({ rangeHeader, ifRange, etag, size }) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.trim()) return null;
  if (!ifRangeAllowsRange(ifRange, etag)) return null;
  return parseRangeHeader(rangeHeader, size);
}

module.exports = {
  parseRangeHeader,
  normalizeEntityTag,
  ifRangeAllowsRange,
  resolveRangeRequest,
};
