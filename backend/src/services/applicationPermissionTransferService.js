'use strict';

/**
 * 应用权限清单导入 / 导出（单应用 + 批量）。
 *
 * 文件格式见设计 4.4：
 * 单应用：{ schemaVersion:1, kind:'eadaf.application-permissions', application:{code}, permissions:{businessApis,platformApis,outboundWebhooks}, exportedAt }
 * 批量：  { schemaVersion:1, kind:'eadaf.application-permissions.batch', applications:[{code,permissions}], exportedAt }
 *
 * - 只接受稳定 code（具体叶子）；拒绝域通配符与 UUID；
 * - 导入默认 merge，可显式 replace（replace 会列出并移除未出现在文件中的现有权限）；
 * - 先预览后应用；校验失败不写入；逐应用事务由控制层执行；
 * - EADAF 不参与导入 / 导出；
 * - 文件不含用户权限、组织范围、SSO、密钥、api_data_scope 与启用状态。
 */

const { validate: isUuid } = require('uuid');
const {
  SCOPE_TYPE,
  httpError,
  normalizeExistingItems,
  dedupeScopeItems,
  codesByType,
  isWildcardScopeCode,
  parseImportMode,
  extractImportFile,
  buildApplicationPermissionPlan,
} = require('./applicationPermissionsService');

const SCHEMA_VERSION = 1;
const KIND_SINGLE = 'eadaf.application-permissions';
const KIND_BATCH = 'eadaf.application-permissions.batch';
const SYSTEM_APPLICATION_CODE = 'EADAF';

const PERMISSION_FIELDS = [
  { field: 'businessApis', scopeType: SCOPE_TYPE.BUSINESS_API },
  { field: 'platformApis', scopeType: SCOPE_TYPE.PLATFORM_API },
  { field: 'outboundWebhooks', scopeType: SCOPE_TYPE.OUTBOUND_WEBHOOK },
];

function normaliseExportDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return new Date().toISOString();
}

/** 权限项 → 文件中的三类 code 数组（稳定排序，只含具体 code） */
function buildPermissionsShape(items = []) {
  const normalized = normalizeExistingItems(items);
  return {
    businessApis: codesByType(normalized, SCOPE_TYPE.BUSINESS_API).sort(),
    platformApis: codesByType(normalized, SCOPE_TYPE.PLATFORM_API).sort(),
    outboundWebhooks: codesByType(normalized, SCOPE_TYPE.OUTBOUND_WEBHOOK).sort(),
  };
}

function assertExportableApplication(application) {
  if (String(application?.code || '') === SYSTEM_APPLICATION_CODE) {
    throw httpError('系统内置应用 EADAF 拥有全部权限且不可修改，不参与应用权限导出', 403);
  }
}

function assertImportableApplication(application) {
  if (String(application?.code || '') === SYSTEM_APPLICATION_CODE) {
    throw httpError('系统内置应用 EADAF 拥有全部权限且不可修改，不参与应用权限导入', 403);
  }
}

/** 单应用导出文件对象（设计 4.4） */
function buildSingleExportDocument(application, items, { exportedAt } = {}) {
  assertExportableApplication(application);
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: KIND_SINGLE,
    application: { code: String(application.code || '') },
    permissions: buildPermissionsShape(items),
    exportedAt: normaliseExportDate(exportedAt),
  };
}

/** 批量导出文件对象（设计 4.4） */
function buildBatchExportDocument(entries = [], { exportedAt, skipped = [] } = {}) {
  const applications = entries
    .map(({ application, items }) => {
      assertExportableApplication(application);
      return {
        code: String(application.code || ''),
        permissions: buildPermissionsShape(items),
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
  const doc = {
    schemaVersion: SCHEMA_VERSION,
    kind: KIND_BATCH,
    applications,
    exportedAt: normaliseExportDate(exportedAt),
  };
  if (Array.isArray(skipped) && skipped.length) {
    doc.skipped = skipped.map((item) => ({
      code: item.code != null ? String(item.code) : '',
      ...(item.applicationId != null ? { applicationId: String(item.applicationId) } : {}),
      reason: String(item.reason || '未导出'),
    }));
  }
  return doc;
}

function sanitizeFilenameCode(code) {
  return String(code || 'application').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'application';
}

function buildTimestampForFilename(date = new Date()) {
  const pad2 = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

function buildSingleExportFilename(applicationCode, date = new Date()) {
  return `${sanitizeFilenameCode(applicationCode)}-permissions-${buildTimestampForFilename(date)}.json`;
}

function buildBatchExportFilename(date = new Date()) {
  return `eadaf-application-permissions-batch-${buildTimestampForFilename(date)}.json`;
}

/* ------------------------------------------------------------------ */
/* 文件解析（后端负责，前端只传 JSON）                                  */
/* ------------------------------------------------------------------ */

function validateIncomingCode(scopeType, field, rawCode) {
  if (typeof rawCode !== 'string') {
    return { ok: false, scopeCode: String(rawCode ?? ''), message: `${field} 中的权限 code 必须为字符串` };
  }
  const code = rawCode.trim();
  if (!code) return { ok: false, scopeCode: '', message: `${field} 中的权限 code 不能为空` };
  if (isWildcardScopeCode(code)) {
    return { ok: false, scopeCode: code, message: `不接受域通配符或空段 code（${code}），请使用具体叶子 code` };
  }
  if (isUuid(code)) {
    return { ok: false, scopeCode: code, message: `不接受 UUID 作为权限 code（${code}），请使用稳定 code` };
  }
  if (code.length > 160) {
    return { ok: false, scopeCode: code.slice(0, 40) + '…', message: '权限 code 过长（最多 160 字符）' };
  }
  return { ok: true, code };
}

/**
 * 解析 permissions 对象中的三类数组。
 * @returns {{items:Array<{scopeType:string,scopeCode:string}>, errors:Array, invalidItems:Array}}
 */
function parsePermissionsShape(rawPermissions, { scopeLabel = '应用' } = {}) {
  if (!rawPermissions || typeof rawPermissions !== 'object' || Array.isArray(rawPermissions)) {
    throw httpError(`${scopeLabel} 的 permissions 必须为对象`, 400);
  }
  const items = [];
  const errors = [];
  const invalidItems = [];
  for (const { field, scopeType } of PERMISSION_FIELDS) {
    const arr = rawPermissions[field];
    if (arr === undefined) continue;
    if (!Array.isArray(arr)) {
      throw httpError(`${scopeLabel} 的 permissions.${field} 必须为字符串数组`, 400);
    }
    const seen = new Set();
    for (const rawCode of arr) {
      const check = validateIncomingCode(scopeType, `permissions.${field}`, rawCode);
      if (!check.ok) {
        errors.push({ scopeType, scopeCode: check.scopeCode, code: 'INVALID_CODE_FORMAT', message: check.message });
        invalidItems.push({
          scopeType,
          scopeCode: check.scopeCode || String(rawCode ?? ''),
          action: 'invalid',
          legacyExempt: false,
          appGrantable: false,
          message: check.message,
        });
        continue;
      }
      if (seen.has(check.code)) {
        errors.push({
          scopeType,
          scopeCode: check.code,
          code: 'DUPLICATE_CODE',
          message: `${scopeLabel} 的 permissions.${field} 中权限 code 重复：${check.code}`,
        });
        continue;
      }
      seen.add(check.code);
      items.push({ scopeType, scopeCode: check.code });
    }
  }
  return { items, errors, invalidItems };
}

function parseSchemaVersion(file) {
  const version = Number(file?.schemaVersion);
  if (!Number.isFinite(version) || version !== SCHEMA_VERSION) {
    throw httpError(`不支持的权限文件版本（schemaVersion=${file?.schemaVersion ?? '缺失'}），当前仅支持 ${SCHEMA_VERSION}`, 400);
  }
}

/**
 * 解析单应用权限文件。
 * @param {object} file JSON 对象
 * @param {{targetApplicationCode?: string}} [options] 当前应用 code；文件必须匹配，防止 A 应用权限误贴到 B
 */
function parseSingleImportDocument(file, { targetApplicationCode } = {}) {
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw httpError('导入文件格式不正确：顶层必须是 JSON 对象', 400);
  }
  if (file.kind === KIND_BATCH) {
    throw httpError('这是批量应用权限文件，请使用批量导入接口', 400);
  }
  if (file.kind !== KIND_SINGLE) {
    throw httpError(`导入文件格式不正确：kind 应为 ${KIND_SINGLE}`, 400);
  }
  parseSchemaVersion(file);

  const applicationCode = typeof file.application?.code === 'string' ? file.application.code.trim() : '';
  if (!applicationCode) {
    throw httpError('导入文件缺少 application.code', 400);
  }
  if (targetApplicationCode !== undefined && targetApplicationCode !== null && applicationCode !== String(targetApplicationCode)) {
    throw httpError(`导入文件的 application.code（${applicationCode}）与当前应用（${targetApplicationCode}）不一致，不能把其他应用的权限导入到本应用`, 400);
  }
  const parsed = parsePermissionsShape(file.permissions, { scopeLabel: `应用 ${applicationCode}` });
  return {
    kind: file.kind,
    schemaVersion: Number(file.schemaVersion),
    applicationCode,
    items: dedupeScopeItems(parsed.items),
    errors: parsed.errors,
    invalidItems: parsed.invalidItems,
  };
}

/**
 * 解析批量应用权限文件。
 * @returns {{applications:Array<{applicationCode:string, items:Array, errors:Array, invalidItems:Array, duplicate:boolean}>, errors:Array}}
 */
function parseBatchImportDocument(file) {
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw httpError('导入文件格式不正确：顶层必须是 JSON 对象', 400);
  }
  if (file.kind === KIND_SINGLE) {
    throw httpError('这是单应用权限文件，请使用单应用导入接口', 400);
  }
  if (file.kind !== KIND_BATCH) {
    throw httpError(`导入文件格式不正确：kind 应为 ${KIND_BATCH}`, 400);
  }
  parseSchemaVersion(file);
  if (!Array.isArray(file.applications) || !file.applications.length) {
    throw httpError('批量权限文件不包含任何应用（applications 为空）', 400);
  }

  const errors = [];
  const entries = [];
  const seenCodes = new Map();
  file.applications.forEach((rawEntry, index) => {
    const entry = rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry) ? rawEntry : {};
    const code = typeof entry.code === 'string' ? entry.code.trim() : '';
    if (!code) {
      const message = `批量文件第 ${index + 1} 项缺少应用 code`;
      errors.push({ applicationCode: '', code: 'INVALID_APPLICATION_CODE', message });
      entries.push({
        applicationCode: '',
        items: [],
        errors: [{ code: 'INVALID_APPLICATION_CODE', message }],
        invalidItems: [],
        duplicate: false,
        entryError: message,
      });
      return;
    }
    const duplicate = seenCodes.has(code);
    if (duplicate) {
      const message = `批量文件中应用 code 重复：${code}`;
      errors.push({ applicationCode: code, code: 'DUPLICATE_APPLICATION', message });
    } else {
      seenCodes.set(code, index);
    }
    try {
      const parsed = parsePermissionsShape(entry.permissions, { scopeLabel: `应用 ${code}` });
      const entryErrors = [...parsed.errors];
      if (duplicate) entryErrors.push({ code: 'DUPLICATE_APPLICATION', message: `批量文件中应用 code 重复：${code}` });
      entries.push({
        applicationCode: code,
        items: dedupeScopeItems(parsed.items),
        errors: entryErrors,
        invalidItems: parsed.invalidItems,
        duplicate,
        entryError: duplicate ? `批量文件中应用 code 重复：${code}` : null,
      });
    } catch (error) {
      if (error.status !== 400) throw error;
      errors.push({ applicationCode: code, code: 'INVALID_PERMISSIONS', message: error.message });
      entries.push({
        applicationCode: code,
        items: [],
        errors: [{ code: 'INVALID_PERMISSIONS', message: error.message }],
        invalidItems: [],
        duplicate,
        entryError: error.message,
      });
    }
  });
  return { applications: entries, errors };
}

/** 解析导入请求体 `{ file, mode }`（兼容 file 为 JSON 字符串） */
function parseImportRequest(body) {
  const { file, mode } = extractImportFile(body);
  return { file, mode: parseImportMode(mode) };
}

/* ------------------------------------------------------------------ */
/* 单应用预览计划                                                      */
/* ------------------------------------------------------------------ */

/**
 * 基于已解析的文件项构建导入预览（纯函数）。
 * 批量和单应用共用：parsed 需含 `{ items, errors, invalidItems }`。
 * @returns {{mode:string, summary:object, items:Array, errors:Array, userAccessImpact:object, canApply:boolean, plan:object}}
 */
function buildParsedImportPreview({
  parsed = {},
  existingItems = [],
  catalog,
  mode = 'merge',
  ceilingPolicy = null,
  isSuperAdmin = false,
  hasUserAccess = true,
  hasLegacyExempt = false,
  appBoundOrgCodes = null,
} = {}) {
  const plan = buildApplicationPermissionPlan({
    mode,
    incomingItems: parsed.items || [],
    existingItems,
    catalog,
    ceilingPolicy,
    isSuperAdmin,
    hasLegacyExempt,
    hasUserAccess,
    requireUserAccess: true,
    appBoundOrgCodes,
  });

  const parsedErrors = parsed.errors || [];
  const parsedInvalidItems = parsed.invalidItems || [];
  const errors = [...parsedErrors, ...plan.errors];
  const items = [...parsedInvalidItems, ...plan.items];
  const invalidFormatCount = parsedInvalidItems.length;
  const summary = {
    ...plan.summary,
    totalIncoming: plan.summary.totalIncoming + invalidFormatCount,
    invalid: plan.summary.invalid + invalidFormatCount,
    canApply: errors.length === 0,
  };

  return {
    mode: plan.mode,
    summary,
    items,
    errors,
    userAccessImpact: plan.userAccessImpact,
    canApply: errors.length === 0,
    plan,
  };
}

/**
 * 单应用导入预览（纯函数）：解析文件 + 生成 diff 计划。
 * @returns {{mode:string, file:object, summary:object, items:Array, errors:Array, userAccessImpact:object, canApply:boolean, plan:object}}
 */
function buildSingleImportPreview({
  application,
  existingItems = [],
  catalog,
  file,
  mode = 'merge',
  ceilingPolicy = null,
  isSuperAdmin = false,
  hasUserAccess = true,
  hasLegacyExempt = false,
  appBoundOrgCodes = null,
  targetApplicationCode = application?.code,
} = {}) {
  assertImportableApplication(application);
  const parsed = parseSingleImportDocument(file, { targetApplicationCode });
  const preview = buildParsedImportPreview({
    parsed,
    existingItems,
    catalog,
    mode,
    ceilingPolicy,
    isSuperAdmin,
    hasUserAccess,
    hasLegacyExempt,
    appBoundOrgCodes,
  });
  return {
    ...preview,
    file: {
      kind: parsed.kind,
      schemaVersion: parsed.schemaVersion,
      applicationCode: parsed.applicationCode,
    },
  };
}

/** 单应用导出（纯函数） */
function buildSingleExport({ application, existingItems = [], exportedAt } = {}) {
  return buildSingleExportDocument(application, existingItems, { exportedAt });
}

function finalizeSingleImportPreview(preview) {
  const errors = preview.errors || [];
  const status = errors.some((error) => Number(error.status) === 403) ? 403 : (errors.length ? 400 : 200);
  return { ...preview, httpStatus: status };
}

/** 供控制层判断错误响应的 HTTP 状态（403 权限 / 范围问题，其余 400） */
function resolveImportFailureStatus(errors = []) {
  if (!Array.isArray(errors) || !errors.length) return 400;
  if (errors.some((error) => Number(error.status) === 403 || [
    'LEGACY_EXEMPT_APP',
    'CEILING_CURRENT',
    'USER_ACCESS_REQUIRED',
  ].includes(error.code))) {
    return 403;
  }
  return 400;
}

/** 批量预览结果汇总 */
function summarizeBatchResults(results = [], { mode = 'merge' } = {}) {
  const summary = {
    mode,
    total: results.length,
    ok: 0,
    invalid: 0,
    forbidden: 0,
    not_found: 0,
    system: 0,
    applied: 0,
    failed: 0,
    skipped: 0,
    canApply: false,
  };
  for (const result of results) {
    const status = result.status;
    if (status === 'ok') summary.ok += 1;
    else if (status === 'applied') summary.applied += 1;
    else if (status === 'invalid') summary.invalid += 1;
    else if (status === 'forbidden') summary.forbidden += 1;
    else if (status === 'not_found') summary.not_found += 1;
    else if (status === 'system') summary.system += 1;
    else if (status === 'failed') summary.failed += 1;
    else if (status === 'skipped') summary.skipped += 1;
  }
  summary.canApply = summary.ok > 0;
  return summary;
}

module.exports = {
  SCHEMA_VERSION,
  KIND_SINGLE,
  KIND_BATCH,
  PERMISSION_FIELDS,
  buildPermissionsShape,
  buildSingleExportDocument,
  buildBatchExportDocument,
  buildSingleExport,
  buildSingleExportFilename,
  buildBatchExportFilename,
  parsePermissionsShape,
  parseSingleImportDocument,
  parseBatchImportDocument,
  parseImportRequest,
  buildParsedImportPreview,
  buildSingleImportPreview,
  finalizeSingleImportPreview,
  resolveImportFailureStatus,
  summarizeBatchResults,
  assertExportableApplication,
  assertImportableApplication,
};
