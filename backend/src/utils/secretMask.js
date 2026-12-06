/**
 * 密钥回显掩码：只保留头尾，供管理端辨认「存的是哪一把」。
 *
 * 回显的始终是掩码，不会把完整密钥再下发；写回时用 isMaskedSecret 判断，
 * 命中即视为「未修改」，避免把 `sk-d62b3*****eb59` 这类展示值覆盖进数据库。
 */
const MASK = '*****';

function maskSecret(value) {
  if (value === undefined || value === null) return null;
  const text = String(value);
  if (!text) return null;
  if (text.length <= 4) return MASK;
  if (text.length <= 12) return `${text.slice(0, 2)}${MASK}${text.slice(-2)}`;
  return `${text.slice(0, 8)}${MASK}${text.slice(-4)}`;
}

function isMaskedSecret(value) {
  return typeof value === 'string' && value.includes(MASK);
}

/**
 * 丢弃请求里「未修改」的密钥字段：
 * - 掩码值（头 + ***** + 尾）表示前端只是把回显原样带回来；
 * - undefined / null 表示没有提交该字段。
 * 两种情况都删掉，交给调用方与旧配置合并时保留原值。
 */
function stripUnchangedSecretFields(config, keys = []) {
  if (config === undefined || config === null || typeof config !== 'object') return config;
  const out = { ...config };
  for (const key of keys) {
    if (out[key] === undefined || out[key] === null || isMaskedSecret(out[key])) {
      delete out[key];
    }
  }
  return out;
}

module.exports = {
  MASK,
  maskSecret,
  isMaskedSecret,
  stripUnchangedSecretFields,
};
