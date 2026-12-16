const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');

const objectStorePath = require.resolve('./objectStore');
const configPath = require.resolve('../../config');
const minioPath = require.resolve('minio');

let calls = [];
let partialError = null;

class FakeClient {
  async bucketExists() {
    return true;
  }

  async getPartialObject(bucket, key, offset, length) {
    calls.push({ bucket, key, offset, length });
    if (partialError) throw partialError;
    return Readable.from([Buffer.from('partial')]);
  }
}

const previousConfig = require.cache[configPath];
const previousMinio = require.cache[minioPath];
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: {
    storage: {
      minio: {
        endpoint: 'http://127.0.0.1:9000',
        accessKey: 'test-access',
        secretKey: 'test-secret',
        bucket: 'test-bucket',
        region: 'us-east-1',
      },
    },
  },
};
require.cache[minioPath] = {
  id: minioPath,
  filename: minioPath,
  loaded: true,
  exports: { Client: FakeClient },
};
delete require.cache[objectStorePath];
const objectStore = require('./objectStore');

test.after(() => {
  delete require.cache[objectStorePath];
  if (previousConfig) require.cache[configPath] = previousConfig;
  else delete require.cache[configPath];
  if (previousMinio) require.cache[minioPath] = previousMinio;
  else delete require.cache[minioPath];
});

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

test('getPartialStream 按 offset/length 读取对象范围', async () => {
  calls = [];
  const stream = await objectStore.getPartialStream('bucket/dir/file.bin', { offset: 100, length: 50 });
  assert.equal(await readAll(stream), 'partial');
  assert.deepEqual(calls, [{
    bucket: 'test-bucket',
    key: 'bucket/dir/file.bin',
    offset: 100,
    length: 50,
  }]);
});

test('getPartialStream 对象不存在映射为 404', async () => {
  partialError = Object.assign(new Error('not found'), { code: 'NotFound' });
  await assert.rejects(
    () => objectStore.getPartialStream('bucket/missing.bin', { offset: 0, length: 10 }),
    (error) => error.status === 404 && /对象不存在/.test(error.message),
  );
  partialError = null;
});

test('getPartialStream 拒绝非法对象键', async () => {
  calls = [];
  await assert.rejects(
    () => objectStore.getPartialStream('../secret', { offset: 0, length: 10 }),
    (error) => error.status === 400,
  );
  assert.equal(calls.length, 0);
});
