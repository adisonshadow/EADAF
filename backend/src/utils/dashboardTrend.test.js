const test = require('node:test');
const assert = require('node:assert/strict');

const { buildTrendBuckets, fillTrend, localDateKey } = require('./dashboardTrend');

test('日期键用本地时区，不因 toISOString 跨天', () => {
  assert.equal(localDateKey(new Date(2026, 11, 6, 0, 30)), '2026-12-06');
  assert.equal(localDateKey(new Date(2026, 11, 6, 23, 30)), '2026-12-06');
  assert.equal(localDateKey('not-a-date'), '');
});

test('近 14 天桶固定 14 项，从早到晚且以“今天”结尾', () => {
  const buckets = buildTrendBuckets(14, new Date(2026, 11, 6, 10, 0));
  assert.equal(buckets.length, 14);
  assert.equal(buckets[0].date, '2026-11-23');
  assert.equal(buckets[13].date, '2026-12-06');
  assert.deepEqual(buckets[0], { date: '2026-11-23', entities: 0, apiServices: 0 });
  assert.deepEqual(buckets[13], { date: '2026-12-06', entities: 0, apiServices: 0 });
});

test('窗口外的行不计数，窗口内按日期累加到对应系列', () => {
  const buckets = buildTrendBuckets(3, new Date(2026, 11, 6, 10, 0));
  const rows = [
    { created_at: new Date(2026, 11, 4, 8, 0) },
    { created_at: new Date(2026, 11, 4, 20, 0) },
    { created_at: new Date(2026, 11, 6, 1, 0) },
    { created_at: new Date(2026, 10, 20, 1, 0) }, // 窗口外
  ];
  fillTrend(buckets, rows, 'entities');
  fillTrend(buckets, [{ created_at: new Date(2026, 11, 5, 12, 0) }], 'apiServices');

  assert.deepEqual(
    buckets.map((bucket) => [bucket.date, bucket.entities, bucket.apiServices]),
    [
      ['2026-12-04', 2, 0],
      ['2026-12-05', 0, 1],
      ['2026-12-06', 1, 0],
    ],
  );
});
