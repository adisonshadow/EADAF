'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { decideApplicationPlatformApiAccess } = require('./appTokenPolicy');

test('应用令牌平台接口：新表 application_permissions 优先', () => {
  const rows = [
    { scope_code: 'bizdata:entity:list', legacy_exempt: false },
    { scope_code: 'user:account:list', legacy_exempt: true },
  ];
  assert.deepEqual(
    decideApplicationPlatformApiAccess({
      platformCode: 'bizdata:entity:list',
      applicationCode: 'APP_A',
      appPermissionRows: rows,
      legacyCodes: ['system:features:get'],
    }),
    { allowed: true, source: 'application_permissions', legacyExempt: false },
  );
  // 新表有记录时不再看旧字段：旧字段里的 code 但新表没有 → 拒绝
  const legacyOnly = decideApplicationPlatformApiAccess({
    platformCode: 'system:features:get',
    applicationCode: 'APP_A',
    appPermissionRows: rows,
    legacyCodes: ['system:features:get'],
  });
  assert.equal(legacyOnly.allowed, false);
  assert.equal(legacyOnly.reason, 'not_granted');
});

test('应用令牌平台接口：appGrantable=false 仅 legacy_exempt 存量放行', () => {
  const legacyExemptRow = decideApplicationPlatformApiAccess({
    platformCode: 'user:account:list',
    applicationCode: 'NAILIPCS',
    appPermissionRows: [{ scope_code: 'user:account:list', legacy_exempt: true }],
  });
  assert.equal(legacyExemptRow.allowed, true);
  assert.equal(legacyExemptRow.legacyExempt, true);

  const notExempt = decideApplicationPlatformApiAccess({
    platformCode: 'user:account:list',
    applicationCode: 'APP_A',
    appPermissionRows: [{ scope_code: 'user:account:list', legacy_exempt: false }],
  });
  assert.equal(notExempt.allowed, false);
  assert.equal(notExempt.reason, 'not_grantable');

  const consoleCode = decideApplicationPlatformApiAccess({
    platformCode: 'console:application:permission:read',
    applicationCode: 'APP_A',
    appPermissionRows: [{ scope_code: 'console:application:permission:read', legacy_exempt: false }],
  });
  assert.equal(consoleCode.allowed, false);
  assert.equal(consoleCode.reason, 'not_grantable');

  const systemCode = decideApplicationPlatformApiAccess({
    platformCode: 'system:backup:run',
    applicationCode: 'APP_A',
    appPermissionRows: [{ scope_code: 'system:backup:run', legacy_exempt: false }],
  });
  assert.equal(systemCode.allowed, false);
});

test('应用令牌平台接口：新表无记录回退旧 builtin_api_scope，但高风险接口仍拒绝', () => {
  const allowed = decideApplicationPlatformApiAccess({
    platformCode: 'bizdata:entity:list',
    applicationCode: 'APP_A',
    appPermissionRows: [],
    legacyCodes: ['bizdata:entity:list', 'storage:object:list'],
  });
  assert.deepEqual(allowed, { allowed: true, source: 'legacy_builtin_scope', legacyExempt: false });

  const notGranted = decideApplicationPlatformApiAccess({
    platformCode: 'bizdata:entity:delete',
    applicationCode: 'APP_A',
    appPermissionRows: [],
    legacyCodes: ['bizdata:entity:list'],
  });
  assert.equal(notGranted.allowed, false);
  assert.equal(notGranted.reason, 'not_granted');

  const highRiskLegacy = decideApplicationPlatformApiAccess({
    platformCode: 'user:account:list',
    applicationCode: 'APP_A',
    appPermissionRows: [],
    legacyCodes: ['user:account:list'],
  });
  assert.equal(highRiskLegacy.allowed, false);
  assert.equal(highRiskLegacy.reason, 'not_grantable');
});

test('系统内置应用 EADAF 短路为全部平台接口；console/高风险 code 也不受限', () => {
  assert.equal(
    decideApplicationPlatformApiAccess({ platformCode: 'system:backup:restore', applicationCode: 'EADAF' }).allowed,
    true,
  );
  assert.equal(
    decideApplicationPlatformApiAccess({
      platformCode: 'console:application:permission:update',
      applicationCode: 'EADAF',
      appPermissionRows: [],
    }).allowed,
    true,
  );
});
