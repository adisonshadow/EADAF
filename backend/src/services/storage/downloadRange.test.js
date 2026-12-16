const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseRangeHeader,
  normalizeEntityTag,
  ifRangeAllowsRange,
  resolveRangeRequest,
} = require('./downloadRange');

test('没有 Range 或非 bytes / 语法非法 / 多段范围时忽略', () => {
  assert.equal(parseRangeHeader(undefined, 100), null);
  assert.equal(parseRangeHeader('', 100), null);
  assert.equal(parseRangeHeader('bytes=abc', 100), null);
  assert.equal(parseRangeHeader('bytes=-', 100), null);
  assert.equal(parseRangeHeader('bytes=1-2-3', 100), null);
  assert.equal(parseRangeHeader('items=0-1', 100), null);
  assert.equal(parseRangeHeader('bytes=0-1,4-5', 100), null);
  assert.equal(parseRangeHeader('bytes=5-2', 100), null);
  assert.equal(parseRangeHeader('bytes=0-1', -1), null);
  assert.equal(parseRangeHeader('bytes=0-1', 1.5), null);
});

test('闭区间范围按请求生效，结束位置超出文件时截到末尾', () => {
  assert.deepEqual(parseRangeHeader('bytes=2-4', 10), { start: 2, end: 4 });
  assert.deepEqual(parseRangeHeader('bytes=0-0', 1), { start: 0, end: 0 });
  assert.deepEqual(parseRangeHeader('bytes=9-9', 10), { start: 9, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=2-100', 10), { start: 2, end: 9 });
  assert.deepEqual(parseRangeHeader('BYTES=0-1', 10), { start: 0, end: 1 });
  assert.deepEqual(parseRangeHeader(' bytes = 0-1 ', 10), { start: 0, end: 1 });
});

test('开放区间从起始位置读到末尾', () => {
  assert.deepEqual(parseRangeHeader('bytes=4-', 10), { start: 4, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=0-', 1), { start: 0, end: 0 });
  assert.deepEqual(parseRangeHeader('bytes=10-', 10), { unsatisfiable: true });
  assert.deepEqual(parseRangeHeader('bytes=0-', 0), { unsatisfiable: true });
  assert.deepEqual(parseRangeHeader('bytes=999999999999999999999-', 10), { unsatisfiable: true });
});

test('后缀范围取文件末尾指定字节数', () => {
  assert.deepEqual(parseRangeHeader('bytes=-3', 10), { start: 7, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=-10', 10), { start: 0, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=-20', 10), { start: 0, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=-999999999999999999999', 10), { start: 0, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=-0', 10), { unsatisfiable: true });
  assert.deepEqual(parseRangeHeader('bytes=-1', 0), { unsatisfiable: true });
});

test('空文件与起始位置越界返回不可满足', () => {
  assert.deepEqual(parseRangeHeader('bytes=0-0', 0), { unsatisfiable: true });
  assert.deepEqual(parseRangeHeader('bytes=10-10', 10), { unsatisfiable: true });
  assert.deepEqual(parseRangeHeader('bytes=10-', 10), { unsatisfiable: true });
});

test('ETag 规范化为带引号的强标签，弱标签不接受', () => {
  assert.equal(normalizeEntityTag('abc'), '"abc"');
  assert.equal(normalizeEntityTag('"abc"'), '"abc"');
  assert.equal(normalizeEntityTag('W/"abc"'), null);
  assert.equal(normalizeEntityTag(''), null);
  assert.equal(normalizeEntityTag(null), null);
});

test('If-Range 仅在 ETag 强匹配时允许 Range', () => {
  assert.equal(ifRangeAllowsRange(undefined, 'abc'), true);
  assert.equal(ifRangeAllowsRange('', 'abc'), true);
  assert.equal(ifRangeAllowsRange('"abc"', 'abc'), true);
  assert.equal(ifRangeAllowsRange('abc', '"abc"'), true);
  assert.equal(ifRangeAllowsRange('W/"abc"', 'abc'), false);
  assert.equal(ifRangeAllowsRange('"def"', 'abc'), false);
  assert.equal(ifRangeAllowsRange('Wed, 21 Oct 2015 07:28:00 GMT', 'abc'), false);
  assert.equal(ifRangeAllowsRange('"abc"', undefined), false);
});

test('If-Range 不匹配时忽略 Range，退回 200 全量', () => {
  assert.equal(resolveRangeRequest({
    rangeHeader: 'bytes=2-4',
    ifRange: '"old"',
    etag: 'new',
    size: 10,
  }), null);
  assert.deepEqual(resolveRangeRequest({
    rangeHeader: 'bytes=2-4',
    ifRange: '"new"',
    etag: 'new',
    size: 10,
  }), { start: 2, end: 4 });
  assert.equal(resolveRangeRequest({
    rangeHeader: undefined,
    ifRange: '"new"',
    etag: 'new',
    size: 10,
  }), null);
});
