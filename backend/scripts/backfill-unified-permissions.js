#!/usr/bin/env node
'use strict';

/**
 * 权限 v3 旧数据回填（幂等，可重复执行）。
 *
 * 前置：已执行 `migrate-user-permissions-v3.sql`（建表 + 菜单/按钮/依赖/初始来源 seed）。
 * 触发方式：
 *   - `apply-incremental-migrations.js` 在 SQL 之后自动调用 `runBackfill`；
 *   - 独立 CLI：`node scripts/backfill-unified-permissions.js [--force] [--dry-run]`；
 *   - API 启动：`runBackfillIfNeeded()`（已成功回填则直接跳过；lead 在 app.js 接入）。
 *
 * 迁移规则（设计 6.2 / 契约 §5）：
 * 1. builtin_api_configs → PLATFORM_API grants：none→all_users；role→roles（排除 SUPER_ADMIN）；
 *    department→department(includeDescendants=false)；duty→duty；未配置/未知 mode 不写。
 * 2. 应用 builtin_api_scope → application_permissions(PLATFORM_API)：非 appGrantable 的存量 code
 *    写 legacy_exempt=true 并报告；系统内置应用 EADAF 不落表。
 *    outbound_webhook_scope → application_permissions(OUTBOUND_WEBHOOK)（域展开为当前 webhook code）。
 * 3. bizdata.api_service_permissions：application 行 → application_permissions(BUSINESS_API)；
 *    内部 mode=none（无 role/department 行）→ BUSINESS_API app_bound_org；
 *    旧 role/department 行不迁移、不启用，输出待确认报告；integration_key 行保留不动。
 * 4. MENU/BUTTON：按“不扩大旧有效权限”安全回填（设计 6.2.1）：
 *    - 无依赖：mode role→roles、mode department→depts(includeDescendants=false)、
 *      mode none/null→all_users（adminCapability 不自动 all_users，只按 role_permissions 角色候选）；
 *    - 有依赖：仅当所有依赖旧配置为 none 才 all_users；否则 role/dept 候选必须被所有依赖旧配置覆盖；
 *      mode none 可把 role_permissions 角色作为候选并做同样覆盖校验；其余进“待确认 UI 权限”；
 *    - 旧 platform API / 新 console code 若不在旧 builtin_api_configs 中，覆盖检查跳过该项；
 *    - 排除 SUPER_ADMIN；历史 application:create/edit 不自动授予；新菜单/新按钮不自动迁移。
 * 5. 输出 JSON 报告到 `backend/logs/permission-v3-backfill-*.json` + `latest.json` 并打印摘要。
 *
 * 旧表/字段全部保留，不删除、不改写旧字段（应用权限旧字段由 app-backend 写侧过渡期同步）。
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'development';

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const config = require('../src/config');
const { existsBuiltinApiCode } = require('../src/services/builtinApi/catalog');
const { getConsoleCapability } = require('../src/services/permissions/consoleCapabilities');
const { listDependencyRows, buildDependencyMap } = require('../src/services/permissions/dependencies');
const { isAdminCapability, isAppGrantable } = require('../src/services/permissions/scopeCatalog');

const BACKFILL_VERSION = 'v3-1';
const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
const SYSTEM_APPLICATION_CODE = 'EADAF';
const DUTY_VALUES = ['system_admin', 'security_admin', 'auditor'];

/** 由本次迁移新增的 scope（由 SQL 初始 duty 来源 / 超管开通，不参与旧 UI 权限自动回填） */
const NEW_SCOPE_CODES = new Set([
  'permissions:manage',
  'service_provider:manage',
  'three_member:manage',
  'permission:grant',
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
]);

/** 历史应用管理按钮：旧硬门禁下对非超管从未生效，不自动转成 L1 授权 */
const NON_AUTO_GRANT_CODES = new Set(['application:create', 'application:edit']);

/** 迁移 SQL 已写入初始 duty 来源的既有 UI 码（本回填仍会按旧策略尝试，但不会自动 all_users） */
const INITIAL_DUTY_SEEDED_UI_CODES = new Set([
  'member_org:manage',
  'system:manage',
]);

function toIdList(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map((value) => String(value).trim())
    .filter(Boolean);
}

/** 旧 builtin_api_configs.access_restriction 归一化（与旧 builtinApiPermissionService 语义一致） */
function normalizeBuiltinRestriction(input) {
  if (!input || typeof input !== 'object') return null;
  if (input.mode === 'none') {
    return { mode: 'none', roleIds: [], departmentIds: [], duties: [] };
  }
  if (input.mode === 'duty') {
    const duties = toIdList(input.duties).filter((duty) => DUTY_VALUES.includes(duty));
    if (!duties.length) return null;
    return { mode: 'duty', roleIds: [], departmentIds: [], duties: [...new Set(duties)] };
  }
  const mode = input.mode === 'role' || input.mode === 'department' ? input.mode : null;
  if (!mode) return null;
  const roleIds = mode === 'role' ? toIdList(input.roleIds) : [];
  const departmentIds = mode === 'department' ? toIdList(input.departmentIds) : [];
  if (mode === 'role' && !roleIds.length) return null;
  if (mode === 'department' && !departmentIds.length) return null;
  return { mode, roleIds, departmentIds, duties: [] };
}

/** 旧 permissions.access_restriction 归一化（MENU/BUTTON） */
function normalizeUiRestriction(input) {
  if (!input || typeof input !== 'object') {
    return { mode: 'none', roleIds: [], departmentIds: [], duties: [] };
  }
  const mode = input.mode || 'none';
  if (mode === 'none') return { mode: 'none', roleIds: [], departmentIds: [], duties: [] };
  if (mode === 'role') {
    const roleIds = toIdList(input.roleIds);
    if (!roleIds.length) return { mode: 'none', roleIds: [], departmentIds: [], duties: [] };
    return { mode: 'role', roleIds, departmentIds: [], duties: [] };
  }
  if (mode === 'department') {
    const departmentIds = toIdList(input.departmentIds);
    if (!departmentIds.length) return { mode: 'none', roleIds: [], departmentIds: [], duties: [] };
    return { mode: 'department', roleIds: [], departmentIds, duties: [] };
  }
  return { mode: String(mode), roleIds: toIdList(input.roleIds), departmentIds: toIdList(input.departmentIds), duties: toIdList(input.duties) };
}

function scopeKey(scopeType, scopeCode) {
  return `${scopeType}:${scopeCode}`;
}

function emptyReport() {
  return {
    meta: {
      version: BACKFILL_VERSION,
      generatedAt: new Date().toISOString(),
      dryRun: false,
    },
    summary: {},
    builtinApiConfigs: {
      total: 0,
      allUsersCodes: [],
      roleGrantCount: 0,
      departmentGrantCount: 0,
      dutyGrantCount: 0,
      superAdminRoleSkipped: [],
      superAdminOnlyCodes: [],
      unknownRoleIds: [],
      unknownDepartmentIds: [],
      unknownCodes: [],
      unconfiguredOrUnknownMode: [],
    },
    applicationPermissions: {
      systemApplicationSkipped: [],
      platformApi: { planned: 0, inserted: 0, existing: 0, legacyExempt: [], unknownCodes: [] },
      outboundWebhook: { planned: 0, inserted: 0, existing: 0, expandedDomains: [], missingWebhookCodes: [] },
      businessApi: { planned: 0, inserted: 0, existing: 0, orphanGrants: [], missingApplications: [], systemApplicationSkipped: [] },
    },
    businessApiUserPermissions: {
      services: 0,
      appBoundOrg: [],
      noneWithoutApplicationGrants: [],
      pendingRoleDepartment: [],
      integrationKeyRowsKept: 0,
      roleDepartmentRowsNotMigrated: 0,
      unknownGrantTypes: [],
    },
    uiPermissions: {
      total: 0,
      allUsersCount: 0,
      initialDutySeededCodes: [...INITIAL_DUTY_SEEDED_UI_CODES],
      migrated: [],
      pending: [],
      excluded: [],
      ignoredRolePermissions: [],
    },
    reports: {
      pendingUiPermissions: [],
      pendingBusinessApiUserGrants: [],
      legacyExemptApplicationPermissions: [],
      allUsersGrants: [],
      organizationInheritedSuperAdmins: [],
      applicationRolesHighPrivilege: [],
      apiDataScopeRuntimeDiff: [],
      ignoredRolePermissions: [],
      uiPermissionsExcluded: [],
      unknownBuiltinApiCodes: [],
      businessApiNoneWithoutApplicationGrants: [],
    },
    grants: {
      inserted: 0,
      existing: 0,
      byScopeType: {},
    },
  };
}

async function q(client, text, params = []) {
  const result = await client.query(text, params);
  return result.rows;
}

function grantIdentityKey(spec) {
  const management = spec.managementScope === null || spec.managementScope === undefined
    ? ''
    : (typeof spec.managementScope === 'string' ? spec.managementScope : JSON.stringify(spec.managementScope));
  return [
    spec.scopeType,
    spec.scopeCode,
    spec.subjectType,
    spec.subjectId || '',
    spec.includeDescendants ? '1' : '0',
    management,
  ].join('|');
}

function appPermissionIdentityKey(applicationId, scopeType, scopeCode) {
  return `${applicationId}|${scopeType}|${scopeCode}`;
}

/**
 * 执行回填。
 * @param {object} [options]
 * @param {import('pg').Client} [options.client] 复用已有连接（不负责 connect/end）
 * @param {boolean} [options.force] 忽略已回填标记重跑（仍幂等）
 * @param {boolean} [options.skipIfDone] 已标记回填则跳过（启动时用）
 * @param {boolean} [options.dryRun] 演练：事务回滚，不写 marker / 报告文件
 * @param {string} [options.reportDir] 默认 backend/logs
 * @param {boolean} [options.writeReport] 默认 true（dryRun 时不写文件）
 * @param {object} [options.logger] 默认 console
 */
async function runBackfill(options = {}) {
  const {
    client: injectedClient = null,
    force = false,
    skipIfDone = false,
    dryRun = false,
    writeReport = !dryRun,
  } = options;
  const logger = options.logger || console;
  const startedAt = Date.now();
  const report = emptyReport();
  report.meta.dryRun = dryRun;
  let ownClient = false;
  let client = injectedClient;
  if (!client) {
    const { host, port, database, user, password } = config.postgresql;
    client = new Client({ host, port, database, user, password });
    await client.connect();
    ownClient = true;
  }

  try {
    const tableCheck = await q(client, "SELECT to_regclass('eadaf.user_permission_grants') AS grants, to_regclass('eadaf.permission_v3_backfill_runs') AS runs");
    if (!tableCheck[0]?.grants || !tableCheck[0]?.runs) {
      throw new Error('权限 v3 表不存在：请先执行 migrate-user-permissions-v3.sql（pnpm db:migrate）');
    }

    if (!force && (skipIfDone || options.skipIfAlreadyDone === true)) {
      const latestRows = await q(
        client,
        'SELECT version, run_at FROM eadaf.permission_v3_backfill_runs ORDER BY id DESC LIMIT 1',
      );
      if (latestRows[0] && latestRows[0].version === BACKFILL_VERSION) {
        return {
          skipped: true,
          version: BACKFILL_VERSION,
          reason: 'already_backfilled',
          lastRunAt: latestRows[0].run_at,
        };
      }
    }

    await client.query('BEGIN');
    try {
      const result = await executeBackfill(client, report, { dryRun, logger });
      if (!dryRun) {
        await client.query(
          'INSERT INTO eadaf.permission_v3_backfill_runs (version, summary) VALUES ($1, $2::jsonb)',
          [BACKFILL_VERSION, JSON.stringify(result.markerSummary)],
        );
        await client.query('COMMIT');
      } else {
        await client.query('ROLLBACK');
      }
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
      throw error;
    }

    report.meta.durationMs = Date.now() - startedAt;
    if (writeReport && !dryRun) {
      const reportDir = options.reportDir || path.join(__dirname, '..', 'logs');
      fs.mkdirSync(reportDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const reportPath = path.join(reportDir, `permission-v3-backfill-${stamp}.json`);
      const latestPath = path.join(reportDir, 'permission-v3-backfill-latest.json');
      const payload = JSON.stringify(report, null, 2);
      fs.writeFileSync(reportPath, payload, 'utf8');
      fs.writeFileSync(latestPath, payload, 'utf8');
      report.meta.reportPath = reportPath;
    }
    printSummary(logger, report);
    return { skipped: false, report };
  } finally {
    if (ownClient) {
      try { await client.end(); } catch (_) { /* ignore */ }
    }
  }
}

/** 启动时调用：已回填则跳过；任何异常只记录不抛出（不阻塞/不弄挂 API 启动） */
async function runBackfillIfNeeded(options = {}) {
  const logger = options.logger || console;
  try {
    return await runBackfill({ ...options, skipIfDone: true });
  } catch (error) {
    logger.warn?.(`[permissions-v3] 回填跳过/失败：${error.message}`);
    return { skipped: true, reason: 'error', error: error.message };
  }
}

function printSummary(logger, report) {
  const log = logger.log ? logger.log.bind(logger) : console.log;
  const s = report.summary;
  log('[permissions-v3] 回填完成：' + JSON.stringify(s));
  if (report.meta.reportPath) log(`[permissions-v3] 报告：${report.meta.reportPath}`);
}

async function executeBackfill(client, report, { dryRun }) {
  // --------------------------------------------------------------------------
  // 0. 基础数据 & 已有 grants / application_permissions 索引（用于幂等计数）
  // --------------------------------------------------------------------------
  const roles = await q(client, 'SELECT role_id, role_name, code, status FROM eadaf.roles WHERE deleted_at IS NULL');
  const roleById = new Map(roles.map((row) => [String(row.role_id), row]));
  const superAdminRoleIds = new Set(
    roles.filter((row) => row.code === SUPER_ADMIN_ROLE_CODE).map((row) => String(row.role_id)),
  );
  const departments = await q(
    client,
    'SELECT department_id, name, parent_id, status, is_temporary, expires_at FROM eadaf.departments WHERE deleted_at IS NULL',
  );
  const deptById = new Map(departments.map((row) => [String(row.department_id), row]));

  const existingGrantRows = await q(
    client,
    'SELECT scope_type, scope_code, subject_type, subject_id, include_descendants, management_scope FROM eadaf.user_permission_grants',
  );
  const existingGrantKeys = new Set(
    existingGrantRows.map((row) => grantIdentityKey({
      scopeType: row.scope_type,
      scopeCode: row.scope_code,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      includeDescendants: Boolean(row.include_descendants),
      managementScope: row.management_scope,
    })),
  );
  const plannedGrantKeys = new Set();
  const allUsersGrantOrigin = new Map();
  const grantOrigins = new Map();
  let insertedGrants = 0;
  let existingGrants = 0;
  const insertedByScopeType = {};

  async function addGrant(spec, origin) {
    const key = grantIdentityKey(spec);
    if (plannedGrantKeys.has(key)) return 'duplicate';
    plannedGrantKeys.add(key);
    grantOrigins.set(key, origin);
    if (spec.subjectType === 'all_users') allUsersGrantOrigin.set(`${spec.scopeType}:${spec.scopeCode}`, origin);
    if (existingGrantKeys.has(key)) {
      existingGrants += 1;
      return 'existing';
    }
    const res = await client.query(
      `INSERT INTO eadaf.user_permission_grants
         (scope_type, scope_code, subject_type, subject_id, include_descendants, management_scope)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        spec.scopeType,
        spec.scopeCode,
        spec.subjectType,
        spec.subjectId || '',
        Boolean(spec.includeDescendants),
        spec.managementScope === undefined || spec.managementScope === null
          ? null
          : JSON.stringify(spec.managementScope),
      ],
    );
    existingGrantKeys.add(key);
    if (res.rowCount) {
      insertedGrants += 1;
      insertedByScopeType[spec.scopeType] = (insertedByScopeType[spec.scopeType] || 0) + 1;
      return 'inserted';
    }
    existingGrants += 1;
    return 'existing';
  }

  const existingAppPermissionRows = await q(
    client,
    'SELECT application_id, scope_type, scope_code, legacy_exempt FROM eadaf.application_permissions',
  );
  const appPermissionState = new Map(
    existingAppPermissionRows.map((row) => [
      appPermissionIdentityKey(row.application_id, row.scope_type, row.scope_code),
      Boolean(row.legacy_exempt),
    ]),
  );
  let insertedAppPermissions = 0;
  let existingAppPermissions = 0;

  async function addApplicationPermission({ applicationId, scopeType, scopeCode, legacyExempt = false }) {
    const key = appPermissionIdentityKey(applicationId, scopeType, scopeCode);
    if (!appPermissionState.has(key)) {
      const res = await client.query(
        `INSERT INTO eadaf.application_permissions (application_id, scope_type, scope_code, legacy_exempt)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (application_id, scope_type, scope_code) DO NOTHING
         RETURNING id`,
        [applicationId, scopeType, scopeCode, Boolean(legacyExempt)],
      );
      appPermissionState.set(key, Boolean(legacyExempt));
      if (res.rowCount) insertedAppPermissions += 1;
      else existingAppPermissions += 1;
      return res.rowCount ? 'inserted' : 'existing';
    }
    const existingLegacy = appPermissionState.get(key);
    if (legacyExempt && !existingLegacy) {
      await client.query(
        `UPDATE eadaf.application_permissions
            SET legacy_exempt = true, updated_at = now()
          WHERE application_id = $1 AND scope_type = $2 AND scope_code = $3`,
        [applicationId, scopeType, scopeCode],
      );
      appPermissionState.set(key, true);
      return 'upgraded';
    }
    existingAppPermissions += 1;
    return 'existing';
  }

  const builtinConfigRows = await q(client, 'SELECT code, access_restriction FROM eadaf.builtin_api_configs');
  const builtinConfigMap = new Map(builtinConfigRows.map((row) => [row.code, row.access_restriction]));

  // --------------------------------------------------------------------------
  // 1. builtin_api_configs → PLATFORM_API grants
  // --------------------------------------------------------------------------
  report.builtinApiConfigs.total = builtinConfigRows.length;
  for (const row of builtinConfigRows) {
    const code = row.code;
    const normalized = normalizeBuiltinRestriction(row.access_restriction);
    const known = existsBuiltinApiCode(code) || Boolean(getConsoleCapability(code));
    if (!known) {
      report.builtinApiConfigs.unknownCodes.push(code);
      continue;
    }
    if (!normalized) {
      report.builtinApiConfigs.unconfiguredOrUnknownMode.push({ code, accessRestriction: row.access_restriction });
      continue;
    }
    if (normalized.mode === 'none') {
      await addGrant({
        scopeType: 'PLATFORM_API',
        scopeCode: code,
        subjectType: 'all_users',
      }, 'builtin_api_configs:none');
      report.builtinApiConfigs.allUsersCodes.push(code);
      continue;
    }
    if (normalized.mode === 'duty') {
      for (const duty of normalized.duties) {
        await addGrant({
          scopeType: 'PLATFORM_API',
          scopeCode: code,
          subjectType: 'duty',
          subjectId: duty,
        }, 'builtin_api_configs:duty');
        report.builtinApiConfigs.dutyGrantCount += 1;
      }
      continue;
    }
    if (normalized.mode === 'role') {
      let written = 0;
      for (const roleId of normalized.roleIds) {
        if (superAdminRoleIds.has(roleId)) {
          report.builtinApiConfigs.superAdminRoleSkipped.push({ code, roleId });
          continue;
        }
        if (!roleById.has(roleId)) {
          report.builtinApiConfigs.unknownRoleIds.push({ code, roleId });
          continue;
        }
        await addGrant({
          scopeType: 'PLATFORM_API',
          scopeCode: code,
          subjectType: 'role',
          subjectId: roleId,
        }, 'builtin_api_configs:role');
        report.builtinApiConfigs.roleGrantCount += 1;
        written += 1;
      }
      if (!written && normalized.roleIds.length) report.builtinApiConfigs.superAdminOnlyCodes.push(code);
      continue;
    }
    if (normalized.mode === 'department') {
      for (const departmentId of normalized.departmentIds) {
        if (!deptById.has(departmentId)) {
          report.builtinApiConfigs.unknownDepartmentIds.push({ code, departmentId });
          continue;
        }
        await addGrant({
          scopeType: 'PLATFORM_API',
          scopeCode: code,
          subjectType: 'department',
          subjectId: departmentId,
          includeDescendants: false,
        }, 'builtin_api_configs:department');
        report.builtinApiConfigs.departmentGrantCount += 1;
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. 应用权限：builtin_api_scope / outbound_webhook_scope → application_permissions
  // --------------------------------------------------------------------------
  const applications = await q(
    client,
    `SELECT application_id, name, code, status, api_enabled, builtin_api_scope, outbound_webhook_scope, api_data_scope
       FROM eadaf.applications WHERE deleted_at IS NULL`,
  );
  const appById = new Map(applications.map((row) => [String(row.application_id), row]));
  let webhooks = [];
  try {
    webhooks = await q(client, "SELECT id, code, name, status FROM bizdata.outbound_webhooks WHERE status <> 'deleted'");
  } catch (error) {
    webhooks = [];
  }
  const webhookByCode = new Map(webhooks.map((row) => [row.code, row]));

  for (const app of applications) {
    const applicationId = String(app.application_id);
    if (app.code === SYSTEM_APPLICATION_CODE) {
      report.applicationPermissions.systemApplicationSkipped.push({
        applicationId,
        applicationCode: app.code,
        reason: '系统内置应用不落 application_permissions（运行时短路为全部权限）',
      });
      continue;
    }
    const builtinScope = app.builtin_api_scope && typeof app.builtin_api_scope === 'object'
      ? app.builtin_api_scope
      : {};
    const platformCodes = [...new Set(toIdList(builtinScope.permissionCodes))];
    for (const code of platformCodes) {
      const known = existsBuiltinApiCode(code) || Boolean(getConsoleCapability(code));
      if (!known) {
        report.applicationPermissions.platformApi.unknownCodes.push({
          applicationId,
          applicationCode: app.code,
          scopeCode: code,
        });
      }
      const appGrantable = isAppGrantable('PLATFORM_API', code);
      const legacyExempt = !appGrantable;
      await addApplicationPermission({
        applicationId,
        scopeType: 'PLATFORM_API',
        scopeCode: code,
        legacyExempt,
      });
      report.applicationPermissions.platformApi.planned += 1;
      if (legacyExempt) {
        report.applicationPermissions.platformApi.legacyExempt.push({
          applicationId,
          applicationCode: app.code,
          scopeCode: code,
          reason: 'appGrantable=false：保留运行、不可新增/导入，建议迁移到用户令牌或独立服务账号',
        });
      }
    }

    const webhookScope = app.outbound_webhook_scope && typeof app.outbound_webhook_scope === 'object'
      ? app.outbound_webhook_scope
      : {};
    const explicitWebhookCodes = toIdList(webhookScope.webhookCodes);
    const domainCodes = toIdList(webhookScope.domainCodes);
    const webhookCodesToGrant = new Set();
    for (const code of explicitWebhookCodes) {
      if (webhookByCode.has(code)) webhookCodesToGrant.add(code);
      else {
        report.applicationPermissions.outboundWebhook.missingWebhookCodes.push({
          applicationId,
          applicationCode: app.code,
          scopeCode: code,
          source: 'webhookCodes',
        });
      }
    }
    for (const domain of domainCodes) {
      const matched = webhooks
        .filter((webhook) => webhook.code === domain || webhook.code.startsWith(`${domain}:`))
        .map((webhook) => webhook.code);
      if (matched.length) {
        matched.forEach((code) => webhookCodesToGrant.add(code));
        report.applicationPermissions.outboundWebhook.expandedDomains.push({
          applicationId,
          applicationCode: app.code,
          domain,
          webhookCodes: matched,
        });
      }
    }
    for (const code of webhookCodesToGrant) {
      await addApplicationPermission({
        applicationId,
        scopeType: 'OUTBOUND_WEBHOOK',
        scopeCode: code,
        legacyExempt: false,
      });
      report.applicationPermissions.outboundWebhook.planned += 1;
    }
  }

  // --------------------------------------------------------------------------
  // 3. 业务 API：应用名单 → application_permissions(BUSINESS_API)；
  //    内部 mode=none → app_bound_org；旧 role/department 行不迁移（报告）。
  // --------------------------------------------------------------------------
  const services = await q(
    client,
    'SELECT id, code, name, description, status, scope_code FROM bizdata.api_services ORDER BY code ASC',
  );
  const serviceById = new Map(services.map((row) => [String(row.id), row]));
  let bizPermissionRows = [];
  try {
    bizPermissionRows = await q(
      client,
      'SELECT api_service_id, grant_type, grant_id, actions FROM bizdata.api_service_permissions',
    );
  } catch (error) {
    bizPermissionRows = [];
  }
  const bizPermsByService = new Map();
  for (const row of bizPermissionRows) {
    const serviceId = String(row.api_service_id);
    if (!bizPermsByService.has(serviceId)) bizPermsByService.set(serviceId, []);
    bizPermsByService.get(serviceId).push(row);
  }
  const runtimeBusinessByApp = new Map();

  for (const row of bizPermissionRows) {
    if (!serviceById.has(String(row.api_service_id)) && row.grant_type === 'application') {
      report.applicationPermissions.businessApi.orphanGrants.push({
        apiServiceId: String(row.api_service_id),
        grantId: String(row.grant_id),
        reason: '服务不存在',
      });
    }
  }

  for (const service of services) {
    const serviceId = String(service.id);
    const rows = bizPermsByService.get(serviceId) || [];
    const applicationRows = rows.filter((row) => row.grant_type === 'application');
    const roleRows = rows.filter((row) => row.grant_type === 'role');
    const departmentRows = rows.filter((row) => row.grant_type === 'department');
    const integrationKeyRows = rows.filter((row) => row.grant_type === 'integration_key');
    const unknownRows = rows.filter((row) => !['application', 'role', 'department', 'integration_key'].includes(row.grant_type));
    for (const row of unknownRows) {
      report.businessApiUserPermissions.unknownGrantTypes.push({
        serviceCode: service.code,
        grantType: row.grant_type,
        grantId: String(row.grant_id),
      });
    }
    report.businessApiUserPermissions.integrationKeyRowsKept += integrationKeyRows.length;
    report.businessApiUserPermissions.roleDepartmentRowsNotMigrated += roleRows.length + departmentRows.length;

    for (const row of applicationRows) {
      const applicationId = String(row.grant_id);
      const app = appById.get(applicationId);
      if (!app) {
        report.applicationPermissions.businessApi.missingApplications.push({
          serviceCode: service.code,
          applicationId,
        });
        continue;
      }
      if (app.code === SYSTEM_APPLICATION_CODE) {
        report.applicationPermissions.businessApi.systemApplicationSkipped.push({
          serviceCode: service.code,
          applicationId,
          applicationCode: app.code,
        });
        continue;
      }
      await addApplicationPermission({
        applicationId,
        scopeType: 'BUSINESS_API',
        scopeCode: service.code,
        legacyExempt: false,
      });
      report.applicationPermissions.businessApi.planned += 1;
      if (!runtimeBusinessByApp.has(applicationId)) runtimeBusinessByApp.set(applicationId, new Set());
      runtimeBusinessByApp.get(applicationId).add(service.code);
    }

    if (roleRows.length || departmentRows.length) {
      report.businessApiUserPermissions.pendingRoleDepartment.push({
        apiServiceId: serviceId,
        serviceCode: service.code,
        serviceName: service.name,
        roleGrantIds: [...new Set(roleRows.map((row) => String(row.grant_id)))],
        departmentGrantIds: [...new Set(departmentRows.map((row) => String(row.grant_id)))],
        reason: '旧 role/department 行在真实用户令牌下从未生效；不自动迁移，需管理员确认后再开通',
      });
    }

    // 内部策略：role > department > none（与旧 permissionsToAccessRestriction 一致）
    const internalMode = roleRows.length ? 'role' : (departmentRows.length ? 'department' : 'none');
    if (internalMode === 'none') {
      await addGrant({
        scopeType: 'BUSINESS_API',
        scopeCode: service.code,
        subjectType: 'app_bound_org',
      }, 'business_api_mode_none');
      report.businessApiUserPermissions.appBoundOrg.push({
        apiServiceId: serviceId,
        serviceCode: service.code,
        serviceName: service.name,
        status: service.status,
        hasApplicationGrants: applicationRows.length > 0,
      });
      if (!applicationRows.length) {
        report.businessApiUserPermissions.noneWithoutApplicationGrants.push({
          apiServiceId: serviceId,
          serviceCode: service.code,
          serviceName: service.name,
          status: service.status,
          reason: '旧 mode=none 且平台应用名单为空；新模型需管理员在应用权限中显式开通，不再对任意应用放行',
        });
      }
    }
  }
  report.businessApiUserPermissions.services = services.length;

  // api_data_scope 与运行时应用名单差异（仅报告，不迁移数据范围）
  for (const app of applications) {
    if (app.code === SYSTEM_APPLICATION_CODE) continue;
    const applicationId = String(app.application_id);
    const dataScope = app.api_data_scope && typeof app.api_data_scope === 'object' ? app.api_data_scope : {};
    let domainCodes = [];
    let serviceCodes = [];
    if (Array.isArray(dataScope.domainCodes) || Array.isArray(dataScope.serviceCodes)) {
      domainCodes = toIdList(dataScope.domainCodes);
      serviceCodes = toIdList(dataScope.serviceCodes);
    } else {
      domainCodes = Object.keys(dataScope).filter((key) => Boolean(dataScope[key]));
    }
    if (!domainCodes.length && !serviceCodes.length) continue;
    const dataScopeCodes = new Set();
    for (const service of services) {
      const code = service.code;
      if (serviceCodes.includes(code)) dataScopeCodes.add(code);
      else if (domainCodes.some((domain) => code === domain || code.startsWith(`${domain}:`))) dataScopeCodes.add(code);
    }
    const runtimeCodes = runtimeBusinessByApp.get(applicationId) || new Set();
    const onlyInDataScope = [...dataScopeCodes].filter((code) => !runtimeCodes.has(code));
    const onlyInRuntime = [...runtimeCodes].filter((code) => !dataScopeCodes.has(code));
    if (onlyInDataScope.length || onlyInRuntime.length) {
      report.reports.apiDataScopeRuntimeDiff.push({
        applicationId,
        applicationCode: app.code,
        onlyInDataScope,
        onlyInRuntime,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 4. 旧 MENU / BUTTON 安全回填（设计 6.2.1）
  // --------------------------------------------------------------------------
  const permissionRows = await q(
    client,
    `SELECT permission_id, code, description, resource_type, status, access_restriction
       FROM eadaf.permissions WHERE deleted_at IS NULL AND resource_type IN ('MENU', 'BUTTON')
       ORDER BY created_at ASC, code ASC`,
  );
  let depRows = [];
  try {
    depRows = await q(
      client,
      'SELECT scope_type, scope_code, required_scope_type, required_scope_code FROM eadaf.user_permission_dependencies',
    ).then((rows) => rows.map((row) => ({
      scopeType: row.scope_type,
      scopeCode: row.scope_code,
      requiredScopeType: row.required_scope_type,
      requiredScopeCode: row.required_scope_code,
    })));
  } catch (error) {
    depRows = [];
  }
  if (!depRows.length) depRows = listDependencyRows();
  const depMap = buildDependencyMap(depRows);
  const rolePermissionRows = await q(client, 'SELECT role_id, permission_id FROM eadaf.role_permissions');
  const rolePermissionsByPermission = new Map();
  for (const row of rolePermissionRows) {
    const permissionId = String(row.permission_id);
    if (!rolePermissionsByPermission.has(permissionId)) rolePermissionsByPermission.set(permissionId, new Set());
    rolePermissionsByPermission.get(permissionId).add(String(row.role_id));
  }

  function dependencyConfig(requiredScopeCode) {
    // 旧 platform API / 新 console code 不在旧 builtin 配置中 → 覆盖检查跳过该项（视为不构成限制）
    if (!builtinConfigMap.has(requiredScopeCode)) return null;
    return normalizeBuiltinRestriction(builtinConfigMap.get(requiredScopeCode));
  }
  function coverageForRole(requiredScopeCode, roleId) {
    if (!builtinConfigMap.has(requiredScopeCode)) {
      return { scopeCode: requiredScopeCode, oldMode: null, skipped: true, covered: true };
    }
    const cfg = dependencyConfig(requiredScopeCode);
    if (!cfg) {
      return { scopeCode: requiredScopeCode, oldMode: null, skipped: true, covered: true };
    }
    if (cfg.mode === 'none') return { scopeCode: requiredScopeCode, oldMode: 'none', covered: true };
    if (cfg.mode === 'role' && cfg.roleIds.includes(String(roleId))) {
      return { scopeCode: requiredScopeCode, oldMode: 'role', covered: true };
    }
    return { scopeCode: requiredScopeCode, oldMode: cfg.mode, covered: false };
  }
  function coverageForDepartment(requiredScopeCode, departmentId) {
    if (!builtinConfigMap.has(requiredScopeCode)) {
      return { scopeCode: requiredScopeCode, oldMode: null, skipped: true, covered: true };
    }
    const cfg = dependencyConfig(requiredScopeCode);
    if (!cfg) {
      return { scopeCode: requiredScopeCode, oldMode: null, skipped: true, covered: true };
    }
    if (cfg.mode === 'none') return { scopeCode: requiredScopeCode, oldMode: 'none', covered: true };
    if (cfg.mode === 'department' && cfg.departmentIds.includes(String(departmentId))) {
      return { scopeCode: requiredScopeCode, oldMode: 'department', covered: true };
    }
    return { scopeCode: requiredScopeCode, oldMode: cfg.mode, covered: false };
  }
  function coverageForAllUsers(requiredScopeCode) {
    if (!builtinConfigMap.has(requiredScopeCode)) {
      return { scopeCode: requiredScopeCode, oldMode: null, skipped: true, covered: true };
    }
    const cfg = dependencyConfig(requiredScopeCode);
    if (!cfg) {
      return { scopeCode: requiredScopeCode, oldMode: null, skipped: true, covered: true };
    }
    if (cfg.mode === 'none') return { scopeCode: requiredScopeCode, oldMode: 'none', covered: true };
    return { scopeCode: requiredScopeCode, oldMode: cfg.mode, covered: false };
  }

  report.uiPermissions.total = permissionRows.length;
  for (const permission of permissionRows) {
    const code = permission.code;
    const scopeType = permission.resource_type;
    const adminCapability = isAdminCapability(scopeType, code);
    const old = normalizeUiRestriction(permission.access_restriction);
    const oldMode = old.mode;
    const deps = depMap.get(scopeKey(scopeType, code)) || [];
    const depCodes = deps.map((dep) => dep.scopeCode);
    const rolePermissionRoleIds = [...(rolePermissionsByPermission.get(String(permission.permission_id)) || [])]
      .filter((roleId) => !superAdminRoleIds.has(roleId));

    if (NEW_SCOPE_CODES.has(code) || NON_AUTO_GRANT_CODES.has(code)) {
      report.uiPermissions.excluded.push({
        scopeType,
        scopeCode: code,
        adminCapability,
        reason: NEW_SCOPE_CODES.has(code)
          ? 'new_scope_seeded_by_migration_or_superadmin_only'
          : 'historical_application_admin_button_never_effective_for_non_superadmin',
        ignoredRolePermissionRoleIds: rolePermissionRoleIds,
      });
      if (rolePermissionRoleIds.length) {
        report.uiPermissions.ignoredRolePermissions.push({
          scopeType,
          scopeCode: code,
          roleIds: rolePermissionRoleIds,
          reason: 'scope_excluded_from_auto_migration',
        });
      }
      continue;
    }

    if (!['none', 'role', 'department'].includes(oldMode)) {
      report.uiPermissions.pending.push({
        scopeType,
        scopeCode: code,
        adminCapability,
        oldMode,
        reason: 'unsupported_old_mode',
        dependencies: depCodes,
        oldRolePermissionRoleIds: rolePermissionRoleIds,
      });
      if (rolePermissionRoleIds.length) {
        report.uiPermissions.ignoredRolePermissions.push({
          scopeType,
          scopeCode: code,
          roleIds: rolePermissionRoleIds,
          reason: 'unsupported_old_mode',
        });
      }
      continue;
    }

    const writes = [];
    const pendingCandidates = [];
    let allUsers = false;

    if (oldMode === 'role') {
      for (const roleId of old.roleIds) {
        if (superAdminRoleIds.has(roleId)) continue;
        if (!roleById.has(roleId)) {
          pendingCandidates.push({ subjectType: 'role', subjectId: roleId, reason: 'role_not_found' });
          continue;
        }
        const coverage = depCodes.map((requiredScopeCode) => coverageForRole(requiredScopeCode, roleId));
        if (coverage.every((item) => item.covered)) {
          writes.push({ subjectType: 'role', subjectId: roleId });
        } else {
          pendingCandidates.push({
            subjectType: 'role',
            subjectId: roleId,
            reason: 'dependency_not_covered',
            coverage,
          });
        }
      }
    } else if (oldMode === 'department') {
      for (const departmentId of old.departmentIds) {
        if (!deptById.has(departmentId)) {
          pendingCandidates.push({ subjectType: 'department', subjectId: departmentId, reason: 'department_not_found' });
          continue;
        }
        const coverage = depCodes.map((requiredScopeCode) => coverageForDepartment(requiredScopeCode, departmentId));
        if (coverage.every((item) => item.covered)) {
          writes.push({ subjectType: 'department', subjectId: departmentId, includeDescendants: false });
        } else {
          pendingCandidates.push({
            subjectType: 'department',
            subjectId: departmentId,
            reason: 'dependency_not_covered',
            coverage,
          });
        }
      }
    } else {
      // mode none / null
      const allUsersCoverage = depCodes.map((requiredScopeCode) => coverageForAllUsers(requiredScopeCode));
      const canAllUsers = !adminCapability && allUsersCoverage.every((item) => item.covered);
      if (canAllUsers) {
        writes.push({ subjectType: 'all_users', subjectId: '' });
        allUsers = true;
      } else {
        for (const roleId of rolePermissionRoleIds) {
          if (!roleById.has(roleId)) {
            pendingCandidates.push({ subjectType: 'role', subjectId: roleId, reason: 'role_not_found' });
            continue;
          }
          const coverage = depCodes.map((requiredScopeCode) => coverageForRole(requiredScopeCode, roleId));
          if (coverage.every((item) => item.covered)) {
            writes.push({ subjectType: 'role', subjectId: roleId });
          } else {
            pendingCandidates.push({
              subjectType: 'role',
              subjectId: roleId,
              reason: 'dependency_not_covered',
              coverage,
            });
          }
        }
        if (!writes.length && !pendingCandidates.length) {
          pendingCandidates.push({
            subjectType: '*',
            reason: adminCapability
              ? 'admin_capability_cannot_all_users'
              : 'dependencies_not_all_none_and_no_covered_candidates',
          });
        }
      }
    }

    for (const write of writes) {
      await addGrant({
        scopeType,
        scopeCode: code,
        subjectType: write.subjectType,
        subjectId: write.subjectId,
        includeDescendants: Boolean(write.includeDescendants),
      }, 'ui_permissions');
    }
    if (allUsers) report.uiPermissions.allUsersCount += 1;

    const writtenRoleIds = new Set(writes.filter((w) => w.subjectType === 'role').map((w) => w.subjectId));
    const ignoredRoleIds = rolePermissionRoleIds.filter((roleId) => !writtenRoleIds.has(roleId));
    if (ignoredRoleIds.length) {
      report.uiPermissions.ignoredRolePermissions.push({
        scopeType,
        scopeCode: code,
        roleIds: ignoredRoleIds,
        reason: allUsers ? 'covered_by_all_users' : 'not_in_old_effective_role_or_not_covered',
      });
    }

    if (writes.length) {
      report.uiPermissions.migrated.push({
        scopeType,
        scopeCode: code,
        adminCapability,
        oldMode,
        allUsers,
        writes: writes.map((write) => ({
          subjectType: write.subjectType,
          subjectId: write.subjectId,
          includeDescendants: Boolean(write.includeDescendants),
        })),
      });
    }
    if (pendingCandidates.length) {
      report.uiPermissions.pending.push({
        scopeType,
        scopeCode: code,
        adminCapability,
        oldMode,
        reason: 'not_safely_migratable',
        ...(INITIAL_DUTY_SEEDED_UI_CODES.has(code)
          ? { note: '该权限项在 migrate-user-permissions-v3.sql 中已有初始 duty 来源（system_admin / security_admin 等）；此 pending 仅表示未按旧 UI 策略自动迁移' }
          : {}),
        candidates: pendingCandidates,
        dependencies: depCodes.map((requiredScopeCode) => {
          const cfg = builtinConfigMap.has(requiredScopeCode) ? dependencyConfig(requiredScopeCode) : null;
          return {
            scopeCode: requiredScopeCode,
            oldMode: builtinConfigMap.has(requiredScopeCode) ? (cfg ? cfg.mode : null) : null,
            skipped: !builtinConfigMap.has(requiredScopeCode),
          };
        }),
        oldRolePermissionRoleIds: rolePermissionRoleIds,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 5. 专项报告：组织继承超管、应用可绑定角色风险、all_users 清单
  // --------------------------------------------------------------------------
  if (superAdminRoleIds.size) {
    const placeholders = [...superAdminRoleIds].map((_, index) => `$${index + 1}::uuid`).join(', ');
    const rows = await q(
      client,
      `SELECT d.department_id, d.name AS department_name, u.user_id, u.username
         FROM eadaf.department_roles dr
         JOIN eadaf.departments d ON d.department_id = dr.department_id AND d.deleted_at IS NULL
         JOIN eadaf.users u ON u.department_id = d.department_id AND u.deleted_at IS NULL
        WHERE dr.role_id IN (${placeholders})`,
      [...superAdminRoleIds],
    );
    report.reports.organizationInheritedSuperAdmins = rows.map((row) => ({
      departmentId: String(row.department_id),
      departmentName: row.department_name,
      userId: String(row.user_id),
      username: row.username,
      reason: '组织绑定了 SUPER_ADMIN 角色；v3 只认直接绑定超管，需迁移前处理（移除绑定 / 改专用角色 / 接受回收）',
    }));
  }

  let applicationRoleRows = [];
  try {
    applicationRoleRows = await q(
      client,
      `SELECT ar.application_id, a.name AS application_name, a.code AS application_code,
              ar.role_id, r.role_name, r.code AS role_code
         FROM eadaf.application_roles ar
         JOIN eadaf.applications a ON a.application_id = ar.application_id AND a.deleted_at IS NULL
         JOIN eadaf.roles r ON r.role_id = ar.role_id AND r.deleted_at IS NULL`,
    );
  } catch (error) {
    applicationRoleRows = [];
  }
  const grantsByRole = new Map();
  for (const key of plannedGrantKeys) {
    const parts = key.split('|');
    const [scopeType, scopeCode, subjectType, subjectId] = parts;
    if (subjectType !== 'role') continue;
    if (!grantsByRole.has(subjectId)) grantsByRole.set(subjectId, []);
    grantsByRole.get(subjectId).push({ scopeType, scopeCode });
  }
  for (const row of applicationRoleRows) {
    const roleId = String(row.role_id);
    const roleGrants = grantsByRole.get(roleId) || [];
    const adminGrants = roleGrants.filter((grant) => isAdminCapability(grant.scopeType, grant.scopeCode));
    if (row.role_code === SUPER_ADMIN_ROLE_CODE || adminGrants.length) {
      report.reports.applicationRolesHighPrivilege.push({
        applicationId: String(row.application_id),
        applicationCode: row.application_code,
        applicationName: row.application_name,
        roleId,
        roleCode: row.role_code,
        roleName: row.role_name,
        reason: row.role_code === SUPER_ADMIN_ROLE_CODE ? 'SUPER_ADMIN_role_bound' : 'admin_capability_granted_to_role',
        adminScopes: adminGrants.map((grant) => `${grant.scopeType}:${grant.scopeCode}`),
      });
    }
  }

  const allUsersRows = await q(
    client,
    "SELECT scope_type, scope_code FROM eadaf.user_permission_grants WHERE subject_type = 'all_users' ORDER BY scope_type, scope_code",
  );
  report.reports.allUsersGrants = allUsersRows.map((row) => ({
    scopeType: row.scope_type,
    scopeCode: row.scope_code,
    origin: allUsersGrantOrigin.get(`${row.scope_type}:${row.scope_code}`) || 'existing',
  }));

  // --------------------------------------------------------------------------
  // 6. 汇总 / 报告别名
  // --------------------------------------------------------------------------
  const originCounts = {};
  for (const origin of grantOrigins.values()) {
    const group = String(origin).split(':')[0];
    originCounts[group] = (originCounts[group] || 0) + 1;
  }
  report.grants = {
    inserted: insertedGrants,
    existing: existingGrants,
    planned: plannedGrantKeys.size,
    byScopeType: insertedByScopeType,
    byOrigin: originCounts,
  };
  report.applicationPermissions.platformApi.inserted = insertedAppPermissions;
  report.applicationPermissions.platformApi.existing = existingAppPermissions;
  report.applicationPermissions.outboundWebhook.inserted = 0;
  report.applicationPermissions.businessApi.inserted = 0;

  report.reports.pendingUiPermissions = report.uiPermissions.pending;
  report.reports.pendingBusinessApiUserGrants = report.businessApiUserPermissions.pendingRoleDepartment;
  report.reports.legacyExemptApplicationPermissions = report.applicationPermissions.platformApi.legacyExempt;
  report.reports.ignoredRolePermissions = report.uiPermissions.ignoredRolePermissions;
  report.reports.uiPermissionsExcluded = report.uiPermissions.excluded;
  report.reports.unknownBuiltinApiCodes = report.builtinApiConfigs.unknownCodes;
  report.reports.businessApiNoneWithoutApplicationGrants = report.businessApiUserPermissions.noneWithoutApplicationGrants;

  report.summary = {
    grantsInserted: insertedGrants,
    grantsExisting: existingGrants,
    grantsPlanned: plannedGrantKeys.size,
    applicationPermissionsInserted: insertedAppPermissions,
    applicationPermissionsExisting: existingAppPermissions,
    uiPermissionsMigrated: report.uiPermissions.migrated.length,
    uiPermissionsPending: report.uiPermissions.pending.length,
    uiPermissionsExcluded: report.uiPermissions.excluded.length,
    allUsersGrants: report.reports.allUsersGrants.length,
    legacyExemptApplicationPermissions: report.applicationPermissions.platformApi.legacyExempt.length,
    pendingBusinessApiUserGrants: report.businessApiUserPermissions.pendingRoleDepartment.length,
    businessApiAppBoundOrg: report.businessApiUserPermissions.appBoundOrg.length,
    organizationInheritedSuperAdmins: report.reports.organizationInheritedSuperAdmins.length,
    applicationRolesHighPrivilege: report.reports.applicationRolesHighPrivilege.length,
    apiDataScopeRuntimeDiff: report.reports.apiDataScopeRuntimeDiff.length,
    ignoredRolePermissionEntries: report.uiPermissions.ignoredRolePermissions.length,
    dryRun,
  };

  return {
    report,
    markerSummary: {
      summary: report.summary,
      reportGeneratedAt: report.meta.generatedAt,
      reportPath: report.meta.reportPath || null,
    },
  };
}

function parseArgs(argv) {
  const options = {};
  for (const arg of argv) {
    if (arg === '--force') options.force = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--skip-if-done') options.skipIfDone = true;
    else if (arg.startsWith('--report-dir=')) options.reportDir = arg.slice('--report-dir='.length);
  }
  return options;
}

if (require.main === module) {
  runBackfill(parseArgs(process.argv.slice(2)))
    .then((result) => {
      if (result.skipped) {
        console.log(`[permissions-v3] 已回填（${result.version}），跳过；使用 --force 可强制重跑（仍幂等）`);
      }
    })
    .catch((error) => {
      console.error(`[permissions-v3] 回填失败：${error.message}`);
      if (process.env.NODE_ENV === 'development' && error.stack) console.error(error.stack);
      process.exitCode = 1;
    });
}

module.exports = {
  BACKFILL_VERSION,
  NEW_SCOPE_CODES,
  NON_AUTO_GRANT_CODES,
  runBackfill,
  runBackfillIfNeeded,
  normalizeBuiltinRestriction,
  normalizeUiRestriction,
};
