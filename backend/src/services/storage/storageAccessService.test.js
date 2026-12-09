const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeRestrictions,
  isIntegrationKeyAllowedForBucket,
  assertUploadAccess,
  assertObjectAccess,
  resolveUploadApplicationId,
  resolveRequestApplicationId,
} = require('./storageAccessService');

const KEY_ID = 'key-1111';
const OTHER_KEY_ID = 'key-2222';
const APP_ID = 'app-1111';

function bucket(restrictions = {}, accessMode = 'authenticated') {
  return { access_mode: accessMode, access_restrictions: restrictions };
}

const keyContext = { kind: 'integration_key', keyId: KEY_ID, applicationId: APP_ID };

test('normalizeRestrictions 保留并归一 integration_key_ids', () => {
  const result = normalizeRestrictions({ integration_key_ids: [KEY_ID, 123, null, ''] });
  assert.deepEqual(result.integration_key_ids, [KEY_ID, '123']);
  assert.deepEqual(result.role_ids, []);
});

test('桶白名单判定：只有明确列出的密钥才能访问', () => {
  assert.equal(isIntegrationKeyAllowedForBucket(bucket({ integration_key_ids: [KEY_ID] }), KEY_ID), true);
  assert.equal(isIntegrationKeyAllowedForBucket(bucket({ integration_key_ids: [KEY_ID] }), OTHER_KEY_ID), false);
  assert.equal(isIntegrationKeyAllowedForBucket(bucket({}), KEY_ID), false);
  assert.equal(isIntegrationKeyAllowedForBucket(bucket({ integration_key_ids: [KEY_ID] }), ''), false);
  assert.equal(isIntegrationKeyAllowedForBucket(null, KEY_ID), false);
});

test('上传校验：用户/应用令牌保持原行为，集成密钥必须命中桶白名单', () => {
  assert.doesNotThrow(() => assertUploadAccess({ bucket: bucket({}), authContext: { kind: 'user', userId: 'u1' } }));
  assert.doesNotThrow(() => assertUploadAccess({ bucket: bucket({}), authContext: { kind: 'application', applicationId: APP_ID } }));
  assert.doesNotThrow(() => assertUploadAccess({ bucket: bucket({ integration_key_ids: [KEY_ID] }), authContext: keyContext }));

  assert.throws(
    () => assertUploadAccess({ bucket: bucket({}), authContext: keyContext }),
    (error) => error.status === 403 && error.error_code === 'BUCKET_NOT_ALLOWED',
  );
});

test('下载校验：公开桶直接放行；集成密钥不在白名单 403；在白名单放行', async () => {
  await assert.doesNotReject(() => assertObjectAccess({
    bucket: bucket({}, 'public'),
    object: { application_id: APP_ID },
    authContext: null,
  }));

  await assert.rejects(
    () => assertObjectAccess({ bucket: bucket({}), object: { application_id: APP_ID }, authContext: keyContext }),
    (error) => error.status === 403 && error.error_code === 'BUCKET_NOT_ALLOWED',
  );

  const result = await assertObjectAccess({
    bucket: bucket({ integration_key_ids: [KEY_ID] }),
    object: { application_id: APP_ID },
    authContext: keyContext,
  });
  assert.equal(result.enabledPolicies[0], 'integration_key');
});

test('未认证访问非公开桶 → 401', async () => {
  await assert.rejects(
    () => assertObjectAccess({ bucket: bucket({}), object: {}, authContext: null }),
    (error) => error.status === 401,
  );
});

test('上传/读取的归属应用解析：集成密钥按其归属应用', async () => {
  assert.equal(resolveUploadApplicationId(keyContext), APP_ID);
  assert.equal(await resolveRequestApplicationId(keyContext), APP_ID);
});
