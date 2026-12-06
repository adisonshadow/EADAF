/**
 * 密钥掩码：与后端 `backend/src/utils/secretMask.js` 保持一致。
 *
 * 用于把「已保存的密钥」显示成头 + ***** + 尾（例如 sk-d62b3*****eb59），
 * 只用于辨认，不用于还原。提交时用 isMaskedSecret 判断是否被修改。
 */
const MASK = '*****';

export function isMaskedSecret(value?: string | null): boolean {
  return typeof value === 'string' && value.includes(MASK);
}

export function maskSecret(value?: string | null): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value);
  if (!text) return undefined;
  if (text.length <= 4) return MASK;
  if (text.length <= 12) return `${text.slice(0, 2)}${MASK}${text.slice(-2)}`;
  return `${text.slice(0, 8)}${MASK}${text.slice(-4)}`;
}
