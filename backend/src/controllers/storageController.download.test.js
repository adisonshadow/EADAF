const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const Koa = require('koa');
const Router = require('koa-router');

const data = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');

let calls;
function resetCalls() {
  calls = { full: 0, partial: [] };
}

let objectRow;
const savedCache = new Map();
function stub(request, exports) {
  const resolved = require.resolve(request);
  savedCache.set(resolved, require.cache[resolved]);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

stub('../models/storage_object', { findByPk: async () => objectRow });
stub('../models/storage_bucket', {});
stub('../services/storage/storageService', {});
stub('../services/storage/storageAccessService', { assertObjectAccess: async () => ({}) });
stub('../services/storage/imgCropService', {});
stub('../services/storage/tusProgressStore', { getSession: () => null, isOwner: () => false });
stub('../utils/dependencyDiagnostics', { reportDependencyError: () => {} });
stub('../services/storage/objectStore', {
  stat: async () => ({ size: data.length, etag: 'deadbeef' }),
  getStream: async () => {
    calls.full += 1;
    return Readable.from([data]);
  },
  getPartialStream: async (key, { offset, length }) => {
    calls.partial.push({ key, offset, length });
    return Readable.from([data.subarray(offset, offset + length)]);
  },
});

const StorageController = require('./storageController');

objectRow = {
  object_id: 'test-object',
  name: 'test.bin',
  mime_type: 'application/octet-stream',
  relative_path: 'bucket/test.bin',
  StorageBucket: { access_mode: 'public' },
};

const app = new Koa();
const router = new Router();
router.get('/objects/:id/download', (ctx) => {
  ctx.state.authContext = null;
  return StorageController.downloadObject(ctx);
});
app.use(router.routes());
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise((resolve) => {
  if (server.listening) resolve(`http://127.0.0.1:${server.address().port}`);
  else server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const [resolved, previous] of savedCache) {
    if (previous) require.cache[resolved] = previous;
    else delete require.cache[resolved];
  }
});

async function request({ method = 'GET', headers = {} } = {}) {
  const response = await fetch(`${await baseUrl}/objects/test-object/download`, {
    method,
    headers,
  });
  const body = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, body };
}

test('无 Range 返回 200 全量并带长度与 ETag', async () => {
  resetCalls();
  const res = await request();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), String(data.length));
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('etag'), '"deadbeef"');
  assert.deepEqual(res.body, data);
  assert.equal(calls.full, 1);
  assert.equal(calls.partial.length, 0);
});

test('单段 Range 返回 206、Content-Range，并按 offset/length 读取', async () => {
  resetCalls();
  const res = await request({ headers: { Range: 'bytes=5-9' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), `bytes 5-9/${data.length}`);
  assert.equal(res.headers.get('content-length'), '5');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('etag'), '"deadbeef"');
  assert.deepEqual(res.body, data.subarray(5, 10));
  assert.equal(calls.full, 0);
  assert.deepEqual(calls.partial, [{
    key: 'bucket/test.bin',
    offset: 5,
    length: 5,
  }]);
});

test('后缀 Range 从文件末尾读取', async () => {
  resetCalls();
  const res = await request({ headers: { Range: 'bytes=-4' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), `bytes ${data.length - 4}-${data.length - 1}/${data.length}`);
  assert.deepEqual(res.body, data.subarray(data.length - 4));
  assert.deepEqual(calls.partial, [{
    key: 'bucket/test.bin',
    offset: data.length - 4,
    length: 4,
  }]);
});

test('If-Range 匹配继续 206，不匹配退回 200 全量', async () => {
  resetCalls();
  const matched = await request({
    headers: { Range: 'bytes=0-3', 'If-Range': '"deadbeef"' },
  });
  assert.equal(matched.status, 206);
  assert.deepEqual(matched.body, data.subarray(0, 4));

  resetCalls();
  const mismatched = await request({
    headers: { Range: 'bytes=0-3', 'If-Range': '"other-etag"' },
  });
  assert.equal(mismatched.status, 200);
  assert.equal(mismatched.headers.get('content-length'), String(data.length));
  assert.deepEqual(mismatched.body, data);
  assert.equal(calls.full, 1);
  assert.equal(calls.partial.length, 0);
});

test('越界 Range 返回 416，非法 / 多段 Range 忽略并返回 200', async () => {
  resetCalls();
  const bad = await request({ headers: { Range: `bytes=${data.length}-` } });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get('content-range'), `bytes */${data.length}`);
  assert.equal(JSON.parse(bad.body.toString()).code, 416);
  assert.equal(calls.full, 0);
  assert.equal(calls.partial.length, 0);

  resetCalls();
  const multi = await request({ headers: { Range: 'bytes=0-1,4-5' } });
  assert.equal(multi.status, 200);
  assert.deepEqual(multi.body, data);
  assert.equal(calls.full, 1);

  resetCalls();
  const invalid = await request({ headers: { Range: 'bytes=abc' } });
  assert.equal(invalid.status, 200);
  assert.deepEqual(invalid.body, data);
  assert.equal(calls.full, 1);
});

test('HEAD 返回元数据且不打开对象流', async () => {
  resetCalls();
  const res = await request({ method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), String(data.length));
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('etag'), '"deadbeef"');
  assert.equal(res.body.length, 0);
  assert.equal(calls.full, 0);
  assert.equal(calls.partial.length, 0);

  const ranged = await request({ method: 'HEAD', headers: { Range: 'bytes=0-3' } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), `bytes 0-3/${data.length}`);
  assert.equal(ranged.headers.get('content-length'), '4');
  assert.equal(ranged.body.length, 0);
  assert.equal(calls.full, 0);
  assert.equal(calls.partial.length, 0);
});
