/**
 * 工作台趋势分桶（纯函数，不依赖数据库模型）。
 *
 * 单独拆出来是为了两件事：
 * 1. 用 `node --test` 直接验算日期分桶，不需要起库；
 * 2. 分桶规则与前端展示的“自然日”保持一致——补零的日期桶由服务端一次给全，
 *    前端不再自己对齐数组下标。
 */

/** 本地时区当天 00:00 */
function startOfLocalDay(value = new Date()) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

/** yyyy-MM-dd（本地时区，不能用 toISOString：那会按 UTC 跨天） */
function localDateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * 近 N 天固定长度的日期桶（从早到晚）。
 * @param {number} days
 * @param {Date} [now] 便于测试注入“今天”
 */
function buildTrendBuckets(days = 14, now = new Date()) {
  const today = startOfLocalDay(now);
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (days - 1 - index));
    return { date: localDateKey(date), entities: 0, apiServices: 0 };
  });
}

/**
 * 把带 created_at 的行累加进对应日期桶。
 * @param {Array<{date: string, entities: number, apiServices: number}>} buckets
 * @param {Array<{created_at: string|Date}>} rows
 * @param {'entities'|'apiServices'} field
 */
function fillTrend(buckets, rows, field) {
  const indexByDate = new Map(buckets.map((bucket, index) => [bucket.date, index]));
  for (const row of rows || []) {
    const index = indexByDate.get(localDateKey(row.created_at));
    if (index === undefined) continue;
    buckets[index][field] += 1;
  }
  return buckets;
}

module.exports = {
  startOfLocalDay,
  localDateKey,
  buildTrendBuckets,
  fillTrend,
};
