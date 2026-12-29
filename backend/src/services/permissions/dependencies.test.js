'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  MENU_DEPENDENCIES,
  BUTTON_DEPENDENCIES,
  listDependencyRows,
  buildDependencyMap,
  expandDependencyClosure,
} = require('./dependencies');
const { existsBuiltinApiCode } = require('../builtinApi/catalog');
const { getConsoleCapability } = require('./consoleCapabilities');

test('依赖清单：菜单/按钮映射覆盖契约要求的关键项', () => {
  assert.ok(MENU_DEPENDENCIES['permissions:manage'].includes('console:authorization:permission_grant:read'));
  assert.ok(MENU_DEPENDENCIES['permissions:manage'].includes('user:account:list'));
  assert.ok(MENU_DEPENDENCIES['permissions:manage'].includes('authorization:permission:list'));
  assert.ok(MENU_DEPENDENCIES['three_member:manage'].includes('system:three_member_approval:list'));
  assert.ok(MENU_DEPENDENCIES['three_member:manage'].includes('system:operation_log:list'));
  assert.ok(MENU_DEPENDENCIES['service_provider:manage'].includes('console:application:permission:read'));
  assert.ok(MENU_DEPENDENCIES['service_provider:manage'].includes('console:application:organization:read'));
  // 菜单只挂读接口，不挂写接口
  assert.ok(!MENU_DEPENDENCIES['permissions:manage'].includes('authorization:role:assign_permissions'));
  assert.ok(!MENU_DEPENDENCIES['member_org:manage'].includes('user:account:create'));
  assert.ok(!MENU_DEPENDENCIES['three_member:manage'].includes('system:three_member_approval:decide'));

  assert.deepEqual(BUTTON_DEPENDENCIES['application:permission:update'], ['console:application:permission:update']);
  assert.ok(BUTTON_DEPENDENCIES['permission:grant'].includes('console:authorization:permission_grant:read'));
  assert.ok(BUTTON_DEPENDENCIES['permission:grant'].includes('console:authorization:permission_grant:update'));
  assert.deepEqual(BUTTON_DEPENDENCIES['application:create'], ['console:application:create']);
  assert.deepEqual(BUTTON_DEPENDENCIES['application:edit'], ['console:application:edit']);
  assert.deepEqual(BUTTON_DEPENDENCIES['member:create'], ['user:account:create']);
  // 自定义菜单（ips/pcs/line_issue）无依赖：不在此表
  assert.equal(MENU_DEPENDENCIES['pcs:access'], undefined);
  assert.equal(MENU_DEPENDENCIES['ips:access'], undefined);
  assert.equal(MENU_DEPENDENCIES['line_issue:manage'], undefined);
});

test('依赖清单：所有 required code 必须存在于 builtin catalog 或 console 能力定义中', () => {
  const missing = [];
  for (const row of listDependencyRows()) {
    const known = existsBuiltinApiCode(row.requiredScopeCode) || Boolean(getConsoleCapability(row.requiredScopeCode));
    if (!known) missing.push(`${row.scopeType}:${row.scopeCode} -> ${row.requiredScopeCode}`);
  }
  assert.deepEqual(missing, []);
});

test('依赖闭包：最多 3 层、防循环、记录直接依赖方 viaScope', () => {
  const rows = [
    { scopeType: 'MENU', scopeCode: 'a', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'b' },
    { scopeType: 'PLATFORM_API', scopeCode: 'b', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'c' },
    { scopeType: 'PLATFORM_API', scopeCode: 'c', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'd' },
    { scopeType: 'PLATFORM_API', scopeCode: 'd', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'e' },
  ];
  const depMap = buildDependencyMap(rows);
  const expanded = expandDependencyClosure(['MENU:a'], depMap, { maxDepth: 3 });
  assert.deepEqual(expanded.map((item) => item.key), ['PLATFORM_API:b', 'PLATFORM_API:c', 'PLATFORM_API:d']);
  assert.equal(expanded[0].depth, 1);
  assert.equal(expanded[1].depth, 2);
  assert.equal(expanded[2].depth, 3);
  assert.deepEqual(expanded[1].viaScope, { scopeType: 'PLATFORM_API', scopeCode: 'b' });
  assert.ok(!expanded.some((item) => item.key === 'PLATFORM_API:e'), '第 4 层不应展开');

  // 循环：A→B→A、B→C，只返回不重复的节点
  const cycleMap = buildDependencyMap([
    { scopeType: 'MENU', scopeCode: 'a', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'b' },
    { scopeType: 'PLATFORM_API', scopeCode: 'b', requiredScopeType: 'MENU', requiredScopeCode: 'a' },
    { scopeType: 'PLATFORM_API', scopeCode: 'b', requiredScopeType: 'PLATFORM_API', requiredScopeCode: 'c' },
  ]);
  const cycleResult = expandDependencyClosure(['MENU:a'], cycleMap, { maxDepth: 3 });
  assert.deepEqual(cycleResult.map((item) => item.key), ['PLATFORM_API:b', 'PLATFORM_API:c']);
});

test('依赖闭包：单节点无依赖返回空；不同起点各自独立', () => {
  const depMap = buildDependencyMap(listDependencyRows());
  assert.deepEqual(expandDependencyClosure(['BUTTON:custom:none'], depMap), []);
  const a = expandDependencyClosure(['MENU:permissions:manage'], depMap);
  const b = expandDependencyClosure(['BUTTON:permission:grant'], depMap);
  assert.ok(a.some((item) => item.key === 'PLATFORM_API:console:authorization:permission_grant:read'));
  assert.ok(b.some((item) => item.key === 'PLATFORM_API:console:authorization:permission_grant:update'));
});

test('迁移 SQL 与依赖清单一致，且为纯 UTF-8/LF 无 NUL', () => {
  const scriptsDir = path.resolve(__dirname, '../../../scripts');
  const sqlPath = path.join(scriptsDir, 'migrate-user-permissions-v3.sql');
  const bytes = fs.readFileSync(sqlPath);
  assert.equal((bytes.toString('utf8').match(/\u0000/g) || []).length, 0, 'SQL 不应含 NUL');
  assert.equal(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, false, 'SQL 不应含 BOM');
  const sql = bytes.toString('utf8');
  assert.equal((sql.match(/\r/g) || []).length, 0, 'SQL 应为 LF 换行');
  assert.ok(!sql.includes('__DEPENDENCY_ROWS__'), '依赖占位符应已替换');

  for (const row of listDependencyRows()) {
    const literal = `('${row.scopeType}', '${row.scopeCode}', '${row.requiredScopeType}', '${row.requiredScopeCode}')`;
    assert.ok(sql.includes(literal), `迁移 SQL 缺少依赖 seed：${literal}`);
  }

  // 菜单补齐 + 新增按钮
  for (const code of ['permissions:manage', 'service_provider:manage', 'three_member:manage']) {
    assert.ok(sql.includes(`'${code}'`), `迁移 SQL 缺少菜单 ${code}`);
  }
  for (const code of [
    'application:delete',
    'application:credential:manage',
    'application:sso:manage',
    'application:role_binding:manage',
    'application:permission:read',
    'application:permission:update',
    'application:permission:import',
    'application:permission:export',
    'application:organization:read',
    'application:organization:manage',
    'application:user_access:manage',
    'permission:grant',
  ]) {
    assert.ok(sql.includes(`'${code}'`), `迁移 SQL 缺少按钮 ${code}`);
  }

  // 初始 duty 来源
  assert.ok(sql.includes(`('MENU', 'permissions:manage', 'duty', 'system_admin'`));
  assert.ok(sql.includes(`('MENU', 'permissions:manage', 'duty', 'security_admin'`));
  assert.ok(sql.includes(`('MENU', 'three_member:manage', 'duty', 'security_admin'`));
  assert.ok(sql.includes(`('MENU', 'three_member:manage', 'duty', 'auditor'`));
  assert.ok(sql.includes(`('PLATFORM_API', 'console:authorization:permission_grant:read', 'duty', 'system_admin'`));
  assert.ok(sql.includes(`('PLATFORM_API', 'console:authorization:permission_grant:read', 'duty', 'security_admin'`));
  assert.ok(sql.includes(`('PLATFORM_API', 'console:authorization:permission_grant:update', 'duty', 'system_admin'`));
  // service_provider:manage 不写显式来源
  assert.ok(!sql.includes(`('MENU', 'service_provider:manage', 'duty'`));

  const migrationList = fs.readFileSync(path.join(scriptsDir, 'incremental-migrations.txt'), 'utf8');
  assert.ok(migrationList.split(/\r?\n/).map((line) => line.trim()).includes('migrate-user-permissions-v3.sql'));

  // 回填模块导出（启动钩子 / apply 迁移脚本依赖）
  // eslint-disable-next-line global-require
  const backfill = require('../../../scripts/backfill-unified-permissions');
  assert.equal(typeof backfill.runBackfill, 'function');
  assert.equal(typeof backfill.runBackfillIfNeeded, 'function');
  assert.equal(typeof backfill.BACKFILL_VERSION, 'string');
});
