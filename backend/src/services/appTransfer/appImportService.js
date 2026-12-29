/**
 * 应用导入服务(review 方案 §3/§5.3)。
 *
 * 依赖链:eadaf 最小结构 → eadaf 用户数据(可选)→ application → entities(结构)
 * → databaseConnections → 物化 → entityData → apiServices → collectionPipelines
 * → outboundWebhooks → metrics → hooks → skills → storageBuckets → storageObjects。
 * 硬终止节:eadaf / application / entities(后续外键依赖结构)。
 * 软失败节:eadafUsers / databaseConnections / materialization / entityData / ai — 只标红本节约,继续后续元数据。
 *
 * 关键规则:
 * - idMap 只覆盖元数据表;物化表行数据保留源主键;
 * - database_connections 先匹配(is_default+db_type → (db_type,target_schema) → name);
 *   未命中则用目标同类型连接凭证创建本地连接(绝不写入源 host/密码);
 * - 第二唯一键(route_path / function_name)撞到另一条目标记录 → 该条 failed,不静默改;
 * - overwrite 行数据 = 目标表 DELETE 后按实际列集批量插入(连接内同事务);
 *   json/jsonb 列的对象/数组先 JSON.stringify 再绑定,避免裸驱动整表回滚;
 * - 物化按 entity_fields 建 NOT NULL,源物理表可能更松(历史空值);
 *   写数前对「文件行含 null」的列 DROP NOT NULL,避免整表事务回滚;
 * - data_only 模式:不落结构,目标无同 code 实体或版本不符 → 跳过写数。
 * - 应用主键沿用源 application_id(手工指定的 ID 不能在目标换成新 UUID);
 *   仅 overwrite 才对「同 code 不同 ID」做主键对齐,skip 沿用目标 ID。
 *   同 code 软删行若主键与源 ID 相同则直接恢复,避免 storage_objects 等外键挡住物理删除;
 *   主键不同时先摘掉外键再物理清除,新应用落库后把文件引用改挂回去。
 * - 安全模式:与导出是同一设置,写入包内 options.safeMode。
 *   导入请求显式传入时以请求为准;未传时沿用包内值(缺省为关闭,保持源端发布状态)。
 *   开启且策略为 overwrite 时,把已发布 API/管道/Webhook 退回 draft。
 * - includeEntityData:与导出是同一设置。请求显式传入时以请求为准;未传时沿用包内值。
 *   旧包没有该字段时视为 true。关闭时跳过行数据节,不 DELETE / INSERT,目标业务表保持不变。
 *   打开且策略为 overwrite 时清空目标表后重写;包内行已省略时只记说明并跳过。
 * - 包内物理表 schema 与本地连接不一致时,请求可带 forceTargetSchema(用户从本地 schema 确认)。
 *   物化与行数据都改写到该 schema;API / 采集管道里指向这些表的 schema 限定名一并改写。
 *   未传时仍按包内 schema 写数,SQL 保持原样。
 */
const { Op } = require('sequelize');
const models = require('../../models');
const transferCompat = require('./transferCompat');
const config = require('../../config');
const { encryptApiKey } = require('../../utils/encryption');
const logger = require('../../utils/logger');
const { Client: PgClient } = require('pg');
const mysql = require('mysql2/promise');
const { buildRuntimeConfig } = require('../businessData/databaseConnectionService');
const { executeMaterialization } = require('../businessData/materializationService');
const connectionRunner = require('../businessData/materialization/connectionRunner');
const {
  loadAndValidateFile,
  matchTargetConnection,
  findCredentialTemplate,
  getFileConnectionHints,
} = require('./appPreviewService');
const { pickModelFields, readTableColumns } = require('./appExportService');
const {
  importStorageBucketsSection,
  importStorageObjectsSection,
} = require('./transferStorage');
const {
  assertForceTargetSchema,
  collectPackageSchemas,
  collectPackageTableNames,
  relocateImportedRecord,
} = require('./schemaRelocation');
const { isAdminCapability, isAppGrantable } = require('../permissions/scopeCatalog');

const STRATEGIES = ['overwrite', 'skip', 'abort'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** materialization_runs.created_by 是 UUID,非 UUID 占位串会整节失败 */
function normalizeCreatedBy(value) {
  const s = String(value || '').trim();
  return UUID_RE.test(s) ? s : null;
}

function quotePgIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function quoteMysqlIdentifier(name) {
  return `\`${String(name).replace(/`/g, '``')}\``;
}

function normalizeValue(v) {
  return v === undefined ? null : v;
}

function isJsonColumnType(dataType) {
  const t = String(dataType || '').toLowerCase();
  return t === 'json' || t === 'jsonb' || t.includes('json');
}

/**
 * 裸 pg/mysql 驱动不会把 JS 对象编成 jsonb;对象/数组须先 stringify,否则整批 INSERT 回滚。
 */
function normalizeCellValue(value, dataType) {
  const v = normalizeValue(value);
  if (v == null) return null;
  if (isJsonColumnType(dataType) && typeof v === 'object') {
    return JSON.stringify(v);
  }
  return v;
}

function normalizeUuid(value) {
  const s = String(value || '').trim();
  return UUID_RE.test(s) ? s : null;
}

function tempApplicationCode(sourceId) {
  return `~${String(sourceId).replace(/-/g, '').slice(0, 48)}`;
}

/**
 * 指向 eadaf.applications(application_id) 的单列外键。
 * 物理删除应用前必须先摘掉,否则 storage_objects 等会直接把导入事务打回。
 */
async function listIncomingApplicationFks(transaction) {
  const [rows] = await models.sequelize.query(`
    SELECT
      n.nspname AS table_schema,
      c.relname AS table_name,
      a.attname AS column_name,
      a.attnotnull AS is_required,
      pk.attname AS pk_column
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = con.conkey[1] AND a.attnum > 0
    JOIN pg_class pc ON pc.oid = con.confrelid
    JOIN pg_namespace pn ON pn.oid = pc.relnamespace
    LEFT JOIN LATERAL (
      SELECT ia.attname
      FROM pg_index i
      JOIN pg_attribute ia ON ia.attrelid = c.oid AND ia.attnum = i.indkey[0] AND ia.attnum > 0
      WHERE i.indrelid = c.oid AND i.indisprimary AND i.indnkeyatts = 1
      LIMIT 1
    ) pk ON true
    WHERE con.contype = 'f'
      AND pn.nspname = :schema
      AND pc.relname = 'applications'
      AND array_length(con.conkey, 1) = 1
  `, { replacements: { schema: config.postgresql.schema }, transaction });
  return rows;
}

/** 把仍指向该应用的外键暂存为 NULL,返回可改挂回去的主键列表。 */
async function detachApplicationFks(applicationId, transaction) {
  const fks = await listIncomingApplicationFks(transaction);
  const parked = [];
  for (const fk of fks) {
    if (!IDENT_RE.test(fk.table_schema) || !IDENT_RE.test(fk.table_name) || !IDENT_RE.test(fk.column_name)) {
      continue;
    }
    if (fk.is_required) {
      throw new Error(
        `无法清除应用 ${applicationId}:${fk.table_schema}.${fk.table_name}.${fk.column_name} 外键非空`,
      );
    }
    if (!fk.pk_column || !IDENT_RE.test(fk.pk_column)) {
      throw new Error(`无法暂存应用引用:${fk.table_schema}.${fk.table_name} 没有单列主键`);
    }
    const [hits] = await models.sequelize.query(
      `SELECT ${quotePgIdentifier(fk.pk_column)} AS id
       FROM ${quotePgIdentifier(fk.table_schema)}.${quotePgIdentifier(fk.table_name)}
       WHERE ${quotePgIdentifier(fk.column_name)} = :applicationId`,
      { replacements: { applicationId }, transaction },
    );
    if (!hits.length) continue;
    await models.sequelize.query(
      `UPDATE ${quotePgIdentifier(fk.table_schema)}.${quotePgIdentifier(fk.table_name)}
       SET ${quotePgIdentifier(fk.column_name)} = NULL
       WHERE ${quotePgIdentifier(fk.column_name)} = :applicationId`,
      { replacements: { applicationId }, transaction },
    );
    parked.push({
      table_schema: fk.table_schema,
      table_name: fk.table_name,
      column_name: fk.column_name,
      pk_column: fk.pk_column,
      ids: hits.map((hit) => hit.id),
    });
  }
  return parked;
}

/** 把 detachApplicationFks 摘掉的行改挂到新应用。应用行必须已经存在。 */
async function reattachApplicationFks(parked, applicationId, transaction) {
  if (!parked?.length || !applicationId) return 0;
  let count = 0;
  for (const item of parked) {
    const ids = item.ids || [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      if (!chunk.length) continue;
      await models.sequelize.query(
        `UPDATE ${quotePgIdentifier(item.table_schema)}.${quotePgIdentifier(item.table_name)}
         SET ${quotePgIdentifier(item.column_name)} = :applicationId
         WHERE ${quotePgIdentifier(item.pk_column)} IN (:ids)`,
        { replacements: { applicationId, ids: chunk }, transaction },
      );
      count += chunk.length;
    }
  }
  return count;
}

async function assertApplicationIdFree(applicationId, transaction) {
  const owner = await models.Application.findByPk(applicationId, { transaction, paranoid: false });
  if (!owner) return [];
  // 软删占用视为可回收：先摘掉仍指向它的外键,物理清掉后允许导入沿用原 ID
  if (owner.deleted_at) {
    const parked = await detachApplicationFks(applicationId, transaction);
    await owner.destroy({ force: true, transaction });
    return parked;
  }
  throw new Error(`无法保持原应用 ID ${applicationId}:已被应用「${owner.code}」占用,请先处理该记录后再导入`);
}

/** 把仍指向旧应用主键的列改到源 ID。applications 自身除外。 */
async function repointApplicationReferences(oldId, newId, transaction) {
  const [cols] = await models.sequelize.query(`
    SELECT c.table_schema, c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.column_name IN ('application_id', 'source_application_id')
      AND t.table_type = 'BASE TABLE'
      AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
      AND NOT (c.table_schema = :schema AND c.table_name = 'applications')
  `, { replacements: { schema: config.postgresql.schema }, transaction });
  for (const col of cols) {
    if (!IDENT_RE.test(col.table_schema) || !IDENT_RE.test(col.table_name) || !IDENT_RE.test(col.column_name)) {
      continue;
    }
    const sql = `UPDATE ${quotePgIdentifier(col.table_schema)}.${quotePgIdentifier(col.table_name)}
      SET ${quotePgIdentifier(col.column_name)} = :newId
      WHERE ${quotePgIdentifier(col.column_name)} = :oldId`;
    await models.sequelize.query(sql, { replacements: { newId, oldId }, transaction });
  }
  const [grantCols] = await models.sequelize.query(`
    SELECT 1 AS ok
    FROM information_schema.columns
    WHERE table_schema = 'bizdata'
      AND table_name = 'api_service_permissions'
      AND column_name = 'grant_id'
    LIMIT 1
  `, { transaction });
  if (grantCols.length) {
    await models.sequelize.query(`
      UPDATE bizdata.api_service_permissions
      SET grant_id = :newId
      WHERE grant_type = 'application' AND grant_id = :oldId
    `, { replacements: { newId, oldId }, transaction });
  }
}

/**
 * 目标已有同 code、但主键不是源 ID:先腾出 code,插入源 ID 行,外键改指向,再删旧行。
 * 手工创建的 application_id 必须跨环境保持不变。
 */
async function adoptSourceApplicationId(existing, sourceId, transaction) {
  const oldId = existing.application_id;
  const originalCode = existing.code;
  const parked = await assertApplicationIdFree(sourceId, transaction);
  await existing.update({ code: tempApplicationCode(sourceId) }, { transaction });
  const payload = pickModelFields(models.Application, existing.get({ plain: true }));
  payload.application_id = sourceId;
  payload.code = originalCode;
  await models.Application.create(payload, { transaction });
  if (parked.length) {
    await reattachApplicationFks(parked, sourceId, transaction);
  }
  await repointApplicationReferences(oldId, sourceId, transaction);
  await models.Application.destroy({
    where: { application_id: oldId },
    force: true,
    transaction,
  });
  return sourceId;
}

/** hooks 的 action_config.auth.secret(明文)→ secretEnc(目标实例密钥重加密) */
function importHookSecret(hook) {
  const cfg = hook.action_config;
  if (
    hook.action_type === 'http_request' &&
    cfg && typeof cfg === 'object' && cfg.auth && typeof cfg.auth === 'object' &&
    typeof cfg.auth.secret === 'string' && cfg.auth.secret.length
  ) {
    const nextAuth = { ...cfg.auth };
    delete nextAuth.secret;
    nextAuth.secretEnc = encryptApiKey(cfg.auth.secret);
    return { ...hook, action_config: { ...cfg, auth: nextAuth } };
  }
  if (
    hook.action_type === 'http_request' &&
    cfg && typeof cfg === 'object' && cfg.auth && typeof cfg.auth === 'object'
  ) {
    const nextAuth = { ...cfg.auth };
    delete nextAuth.secret;
    return { ...hook, action_config: { ...cfg, auth: nextAuth } };
  }
  return hook;
}

/**
 * 钩子 JSON 里嵌着源 API UUID;API 按 code 新建后主键已变,须用 idMap 改写。
 * 有未映射 ID 时保留原过滤值,避免空数组被运行时当成「不过滤」。
 * @returns {{ hook: object, notes: string[] }}
 */
function remapHookApiServiceIds(hook, apiServiceIdMap) {
  const notes = [];
  const next = { ...hook };
  const cfg = next.action_config && typeof next.action_config === 'object'
    ? { ...next.action_config }
    : null;
  if (cfg && cfg.apiServiceId) {
    const sourceId = String(cfg.apiServiceId);
    const mapped = apiServiceIdMap.get(sourceId);
    if (mapped) {
      cfg.apiServiceId = mapped;
      next.action_config = cfg;
    } else {
      notes.push(`钩子「${hook.name}」action_config.apiServiceId ${sourceId} 未在本次导入中落库,已保留源 ID`);
    }
  }
  const filter = next.event_filter && typeof next.event_filter === 'object'
    ? { ...next.event_filter }
    : null;
  if (filter && Array.isArray(filter.apiServiceIds) && filter.apiServiceIds.length) {
    const remapped = [];
    const missing = [];
    for (const id of filter.apiServiceIds) {
      const sourceId = String(id);
      const mapped = apiServiceIdMap.get(sourceId);
      if (mapped) remapped.push(mapped);
      else missing.push(sourceId);
    }
    if (missing.length) {
      notes.push(
        `钩子「${hook.name}」event_filter.apiServiceIds 未映射: ${missing.join(', ')},已保留源过滤以免放宽为全部 API`,
      );
    } else {
      filter.apiServiceIds = remapped;
      next.event_filter = filter;
    }
  }
  return { hook: next, notes };
}

/**
 * 导入安全模式与导出包是同一设置。
 * 请求显式传入 safeMode 时以请求为准;未传时沿用包内 options.safeMode。
 */
function resolveImportSafeMode(file, options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'safeMode')) {
    return options.safeMode === true;
  }
  return file?.options?.safeMode === true;
}

/**
 * 业务行数据与导出包是同一设置。
 * 请求显式传入 includeEntityData 时以请求为准;未传时沿用包内值。
 * 旧包没有该字段时视为 true,保持「覆盖更新会重写行」的原行为。
 */
function resolveIncludeEntityData(file, options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'includeEntityData')) {
    return options.includeEntityData === true;
  }
  if (file?.options && Object.prototype.hasOwnProperty.call(file.options, 'includeEntityData')) {
    return file.options.includeEntityData === true;
  }
  return true;
}

/**
 * 权限 v3（纯函数）：从旧 `bizdata.api_service_permissions` 中筛出
 * `grant_type=application`、授权对象为源应用的记录，映射成目标应用的
 * `application_permissions(BUSINESS_API, scope_code=API 服务 code)`。
 *
 * - 只映射本次导出的源应用本身；指向其他应用的行沿用旧逻辑跳过；
 * - 同一 API code 去重；找不到 API 服务 code 的记录返回 missingServiceIds 供报告；
 * - 不改 role / department 用户授权（运行时不再使用，沿用旧表并在报告说明）。
 */
function deriveBusinessApiApplicationPermissions({
  permissions = [],
  sourceAppId = null,
  targetAppId = null,
  serviceCodeBySourceId = new Map(),
} = {}) {
  const rows = [];
  const missingServiceIds = [];
  const seen = new Set();
  for (const perm of Array.isArray(permissions) ? permissions : []) {
    if (!perm || perm.grant_type !== 'application') continue;
    if (String(perm.grant_id ?? '') !== String(sourceAppId ?? '')) continue;
    if (!targetAppId) continue;
    const sourceServiceId = String(perm.api_service_id ?? '');
    const scopeCode = serviceCodeBySourceId instanceof Map
      ? serviceCodeBySourceId.get(sourceServiceId)
      : serviceCodeBySourceId?.[sourceServiceId];
    if (!scopeCode) {
      if (sourceServiceId) missingServiceIds.push(sourceServiceId);
      continue;
    }
    const dedupeKey = `${String(targetAppId)}:${scopeCode}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    rows.push({
      applicationId: String(targetAppId),
      scopeType: 'BUSINESS_API',
      scopeCode: String(scopeCode),
      legacyExempt: false,
    });
  }
  return { rows, missingServiceIds: [...new Set(missingServiceIds)] };
}

class ImportContext {
  constructor(file, strategy, options = {}) {
    this.file = file;
    this.strategy = strategy;
    this.createdBy = normalizeCreatedBy(options.createdBy);
    this.dataMode = file.options?.dataMode === 'data_only' ? 'data_only' : 'structure_and_data';
    this.includeEadaf = transferCompat.readIncludeEadaf(file.options);
    this.includeFiles = file.options?.includeFiles === true;
    this.includeEntityData = resolveIncludeEntityData(file, options);
    this.safeMode = resolveImportSafeMode(file, options);
    this.forceTargetSchema = assertForceTargetSchema(options.forceTargetSchema);
    this.packageSchemas = collectPackageSchemas(file);
    this.packageTableNames = collectPackageTableNames(file);
    this.schemaSqlRewrites = 0;
    this.apiSchemaRewrites = 0;
    this.sourceAppId = file.options?.sourceApplicationId || file.application?.application_id || null;
    this.targetAppId = null;
    this.currentSection = null;
    this.idMap = {
      applications: new Map(),
      entities: new Map(),
      enums: new Map(),
      relations: new Map(),
      apiServices: new Map(),
      pipelines: new Map(),
      webhooks: new Map(),
      metrics: new Map(),
      metricCards: new Map(),
      skills: new Map(),
      tools: new Map(),
      scopes: new Map(),
      providers: new Map(),
      aiModels: new Map(),
      roles: new Map(),
      permissions: new Map(),
      users: new Map(),
      departments: new Map(),
      buckets: new Map(),
      metadataTables: new Map(),
    };
    this.targetConnections = null;
    this.connectionMatchCache = new Map();
  }

  /** forceTargetSchema 确认后,把这条记录里写死的源 schema 改到目标 schema。 */
  relocateRecord(row) {
    if (!this.forceTargetSchema) return {};
    const overrides = relocateImportedRecord(row, {
      toSchema: this.forceTargetSchema,
      fromSchemas: this.packageSchemas,
      tableNames: this.packageTableNames,
    });
    return overrides;
  }

  noteRelocation(overrides, applied) {
    if (!applied || !overrides || !Object.keys(overrides).length) return;
    this.schemaSqlRewrites += 1;
    if (this.currentSection === 'apiServices') this.apiSchemaRewrites += 1;
  }

  // ---------- 节结果与链控制 ----------

  beginSection(name) {
    this.currentSection = name;
    const section = {
      status: 'ok',
      counts: { created: 0, updated: 0, skipped: 0, failed: 0 },
      errors: [],
      notes: [],
    };
    this.result.sections[name] = section;
    return section;
  }

  /** 预期跳过:写入 notes,不进 errors,避免前端当成失败 */
  skipSection(section, message) {
    section.status = 'skipped';
    section.notes.push(message);
    return section;
  }

  markFailed(section, message) {
    section.status = 'failed';
    section.errors.push(message);
    logger.warn(`[appTransfer] 导入节「${this.currentSection}」失败: ${message}`);
  }

  /** 通用条目错误记录 */
  itemFailed(section, label, error) {
    section.counts.failed += 1;
    const message = `${label}: ${error instanceof Error ? error.message : String(error)}`;
    section.errors.push(message);
    return message;
  }

  // ---------- 连接匹配 / 按目标凭证创建 ----------

  async getTargetConnections({ force = false } = {}) {
    if (force || !this.targetConnections) {
      this.targetConnections = await models.BizdataDatabaseConnection.findAll({ raw: true });
    }
    return this.targetConnections;
  }

  getConnectionHint(sourceConnId) {
    return getFileConnectionHints(this.file).find((h) => h.sourceId === sourceConnId) || null;
  }

  /**
   * 用目标同类型连接作凭证模板,创建指向目标物化库的本地连接(不用源 host/密码)。
   * @returns {Promise<object|null>} 新建连接的 raw 行
   */
  async createLocalConnectionFromTemplate(hint, section) {
    const targets = await this.getTargetConnections();
    const template = findCredentialTemplate(hint, targets);
    if (!template) {
      if (section) {
        this.itemFailed(
          section,
          hint.name || hint.sourceId,
          new Error(`目标无 ${hint.dbType || '未知'} 类型连接作凭证模板,请先在「数据库连接」页建好本地连接`),
        );
      }
      return null;
    }
    const hasDefaultOfType = targets.some((c) => c.is_default && c.db_type === hint.dbType);
    const created = await models.BizdataDatabaseConnection.create({
      name: hint.name || `${hint.dbType}-${hint.targetSchema || 'mat'}`,
      db_type: hint.dbType || template.db_type,
      host: template.host,
      port: template.port,
      username: template.username,
      password_enc: template.password_enc,
      database_name: template.database_name,
      target_schema: hint.targetSchema || template.target_schema || 'bizdata_mat',
      is_default: !hasDefaultOfType,
    });
    const row = created.toJSON ? created.toJSON() : created.get({ plain: true });
    this.targetConnections = null; // 下次强制刷新
    if (section) {
      section.counts.created += 1;
      section.notes.push(
        `已用目标连接「${template.name}」的凭证创建「${row.name}」(schema=${row.target_schema}),未使用源库 host/密码`,
      );
    }
    return row;
  }

  async resolveConnection(sourceConnId, { section = null, allowCreate = true } = {}) {
    if (!sourceConnId) return null;
    if (this.connectionMatchCache.has(sourceConnId)) {
      return this.connectionMatchCache.get(sourceConnId);
    }
    const hint = this.getConnectionHint(sourceConnId);
    let connection = null;
    if (hint) {
      const targets = await this.getTargetConnections();
      connection = matchTargetConnection(hint, targets).connection;
      if (!connection && allowCreate) {
        connection = await this.createLocalConnectionFromTemplate(hint, section);
      } else if (!connection && section) {
        this.itemFailed(section, hint.name || sourceConnId, new Error('目标未匹配到连接且未允许创建'));
      } else if (connection && section) {
        section.counts.matched = (section.counts.matched || 0) + 1;
      }
    } else if (section) {
      this.itemFailed(section, sourceConnId, new Error('导出文件中无对应连接提示'));
    }
    this.connectionMatchCache.set(sourceConnId, connection);
    return connection;
  }

  /** 预解析/创建文件中全部连接提示,写入 databaseConnections 节结果 */
  async ensureDatabaseConnections() {
    const section = this.beginSection('databaseConnections');
    // counts 扩展 matched(匹配到已有),created/failed 沿用通用字段
    section.counts.matched = 0;
    const hints = getFileConnectionHints(this.file);
    if (!hints.length) {
      return this.skipSection(section, '文件无 databaseConnections / connectionsHint');
    }
    for (const hint of hints) {
      if (!hint.sourceId) {
        this.itemFailed(section, hint.name || '(无 sourceId)', new Error('缺少 sourceId'));
        continue;
      }
      if (this.connectionMatchCache.has(hint.sourceId)) continue;
      const targets = await this.getTargetConnections();
      const matched = matchTargetConnection(hint, targets).connection;
      if (matched) {
        this.connectionMatchCache.set(hint.sourceId, matched);
        section.counts.matched += 1;
        continue;
      }
      const created = await this.createLocalConnectionFromTemplate(hint, section);
      this.connectionMatchCache.set(hint.sourceId, created);
    }
    if (section.counts.failed > 0 && section.counts.matched === 0 && section.counts.created === 0) {
      section.status = 'failed';
    } else if (section.counts.failed > 0) {
      section.status = 'failed';
    }
    return section;
  }

  // ---------- 通用 upsert ----------

  /**
   * 按业务键 upsert;返回 { row, created }。找不到/软删冲突返回 null 并由调用方记录。
   * @param {Model} model
   * @param {object} sourceRow 导出文件里的原始行
   * @param {string} uniqueKey 业务唯一键字段
   * @param {Map<string,string>} map idMap
   * @param {object} overrides 覆盖字段(如重映射后的外键)
   * @param {object} section 节结果
   * @param {object} options { transaction, secondKey: {field, model}, label }
   */
  async upsertMeta(model, sourceRow, uniqueKey, map, overrides, section, opts = {}) {
    const { transaction, secondKey = null, label = sourceRow[uniqueKey] } = opts;
    const payload = { ...pickModelFields(model, sourceRow), ...(overrides || {}) };
    const pk = model.primaryKeyAttribute;
    delete payload[pk];

    const existing = await model.findOne({ where: { [uniqueKey]: sourceRow[uniqueKey] }, transaction, paranoid: false });
    if (existing) {
      if (existing.deleted_at) {
        await existing.destroy({ force: true, transaction });
        section.notes.push(`${label}: 目标同键软删记录已物理清除后重建`);
      } else {
        if (this.strategy === 'overwrite') {
          // 第二唯一键守卫:撞到另一条目标记录 → failed,不静默改别人的键
          if (secondKey && sourceRow[secondKey.field]) {
            const conflict = await secondKey.model.findOne({
              where: { [secondKey.field]: sourceRow[secondKey.field], [uniqueKey]: { [Op.ne]: sourceRow[uniqueKey] } },
              transaction,
            });
            if (conflict) {
              this.itemFailed(section, `${label}`, new Error(`第二唯一键 ${secondKey.field}「${sourceRow[secondKey.field]}」已被 ${conflict[uniqueKey]} 占用`));
              return null;
            }
          }
          await existing.update(payload, { transaction });
          section.counts.updated += 1;
        } else {
          section.counts.skipped += 1;
        }
        map.set(sourceRow[pk], existing.get(pk));
        return { row: existing, created: false };
      }
    }

    // 新建:第二唯一键同样需要守卫
    if (secondKey && sourceRow[secondKey.field]) {
      const conflict = await secondKey.model.findOne({
        where: { [secondKey.field]: sourceRow[secondKey.field] },
        transaction,
      });
      if (conflict) {
        this.itemFailed(section, `${label}`, new Error(`第二唯一键 ${secondKey.field}「${sourceRow[secondKey.field]}」已被 ${conflict[uniqueKey]} 占用`));
        return null;
      }
    }
    const created = await model.create(payload, { transaction });
    section.counts.created += 1;
    map.set(sourceRow[pk], created.get(pk));
    return { row: created, created: true };
  }

  /** 关联表(复合键)upsert;payload 中不覆盖 where 复合键 */
  async upsertJoin(model, whereClause, payload, section, { transaction, updateOnOverwrite = true } = {}) {
    const existing = await model.findOne({ where: whereClause, transaction });
    const extraPayload = { ...payload };
    for (const key of Object.keys(whereClause)) delete extraPayload[key];
    if (existing) {
      if (this.strategy === 'overwrite' && updateOnOverwrite && Object.keys(extraPayload).length) {
        await existing.update(extraPayload, { transaction });
        section.counts.updated += 1;
      } else {
        section.counts.skipped += 1;
      }
      return existing;
    }
    const created = await model.create({ ...whereClause, ...extraPayload }, { transaction });
    section.counts.created += 1;
    return created;
  }

  /** 在 Sequelize 事务中执行节内写入 */
  async withSectionTransaction(fn) {
    const transaction = await models.sequelize.transaction();
    try {
      const out = await fn(transaction);
      await transaction.commit();
      return out;
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
  }

  /**
   * 权限 v3：把旧应用授权映射到 application_permissions（R0 整包导入）。
   * 只增不删；legacy_exempt 只升不降，避免重复导入 / 已有豁免被降级。
   */
  async upsertApplicationPermission({
    applicationId,
    scopeType,
    scopeCode,
    legacyExempt = false,
    transaction,
  }) {
    const Model = models.ApplicationPermission;
    if (!Model || !applicationId || !scopeType || !scopeCode) {
      return { created: false, updated: false, skipped: true };
    }
    const existing = await Model.findOne({
      where: {
        application_id: applicationId,
        scope_type: scopeType,
        scope_code: scopeCode,
      },
      transaction,
    });
    if (existing) {
      if (legacyExempt && existing.legacy_exempt !== true) {
        await existing.update({ legacy_exempt: true }, { transaction });
        return { created: false, updated: true, existing: true };
      }
      return { created: false, updated: false, existing: true };
    }
    await Model.create({
      application_id: applicationId,
      scope_type: scopeType,
      scope_code: scopeCode,
      legacy_exempt: Boolean(legacyExempt),
      created_by: this.createdBy || null,
    }, { transaction });
    return { created: true, updated: false };
  }

  /**
   * 包内 `application.builtin_api_scope.permissionCodes` → application_permissions(PLATFORM_API)。
   * 新策略判为 appGrantable=false / adminCapability 的存量 code 标 legacy_exempt=true，
   * 与迁移口径一致：继续运行但不允许再新增；普通 code 为 legacy_exempt=false。
   */
  async syncLegacyBuiltinApiPermissions({ sourceApplication, targetAppId, transaction, section }) {
    if (!targetAppId || !models.ApplicationPermission) return { mapped: 0, legacyExempt: 0 };
    const rawScope = sourceApplication?.builtin_api_scope;
    const rawCodes = Array.isArray(rawScope?.permissionCodes) ? rawScope.permissionCodes : [];
    const codes = [...new Set(rawCodes.map((value) => String(value || '').trim()).filter(Boolean))];
    let mapped = 0;
    let legacyExemptCount = 0;
    for (const code of codes) {
      const legacyExempt = isAdminCapability('PLATFORM_API', code)
        || !isAppGrantable('PLATFORM_API', code);
      const result = await this.upsertApplicationPermission({
        applicationId: targetAppId,
        scopeType: 'PLATFORM_API',
        scopeCode: code,
        legacyExempt,
        transaction,
      });
      if (result.created || result.updated) mapped += 1;
      if (legacyExempt) legacyExemptCount += 1;
    }
    if (mapped && section) {
      section.notes.push(
        `已将包内 builtin_api_scope 映射到 application_permissions(PLATFORM_API) ${mapped} 项`
        + (legacyExemptCount
          ? `（其中 ${legacyExemptCount} 项为不可新授权的高风险/管理面接口，按存量标记 legacy_exempt）`
          : ''),
      );
    }
    return { mapped, legacyExempt: legacyExemptCount };
  }

  // ---------- 各节实现 ----------

  /** eadaf 最小结构:roles / permissions / rolePermissions */
  async importEadafCore() {
    const section = this.beginSection('eadaf');
    const eadaf = transferCompat.readSection(this.file, 'eadaf') || {};
    const roles = Array.isArray(eadaf.roles) ? eadaf.roles : [];
    const permissions = Array.isArray(eadaf.permissions) ? eadaf.permissions : [];
    const rolePermissions = Array.isArray(eadaf.rolePermissions) ? eadaf.rolePermissions : [];
    if (!roles.length && !permissions.length) {
      section.status = 'ok';
      return section;
    }
    await this.withSectionTransaction(async (transaction) => {
      for (const role of roles) {
         
        await this.upsertMeta(models.Role, role, 'code', this.idMap.roles, {}, section, { transaction });
      }
      for (const perm of permissions) {
         
        await this.upsertMeta(models.Permission, perm, 'code', this.idMap.permissions, {}, section, { transaction });
      }
      for (const rp of rolePermissions) {
        const roleId = this.idMap.roles.get(rp.role_id);
        const permId = this.idMap.permissions.get(rp.permission_id);
        if (!roleId || !permId) {
          section.counts.skipped += 1;
          continue;
        }
         
        await this.upsertJoin(models.RolePermission, { role_id: roleId, permission_id: permId }, {}, section, { transaction });
      }
    });
    return section;
  }

  /** eadaf 用户数据(可选节):departments + closure / users / userRoles / dataPermissionRules */
  async importEadafUsers() {
    const section = this.beginSection('eadafUsers');
    if (!this.includeEadaf) {
      return this.skipSection(section, '未勾选 includeEadaf,跳过用户/部门数据');
    }
    const eadaf = transferCompat.readSection(this.file, 'eadaf') || {};
    const departments = Array.isArray(eadaf.departments) ? eadaf.departments : [];
    const users = Array.isArray(eadaf.users) ? eadaf.users : [];
    const userRoles = Array.isArray(eadaf.userRoles) ? eadaf.userRoles : [];
    const rules = Array.isArray(eadaf.dataPermissionRules) ? eadaf.dataPermissionRules : [];

    try {
      await this.withSectionTransaction(async (transaction) => {
        // 部门按「name + 父链」匹配:父先于子处理
        const resolved = new Map(); // sourceId -> targetId
        const pending = [...departments];
        let guard = 0;
        while (pending.length && guard <= departments.length + 1) {
          guard += 1;
          for (let i = pending.length - 1; i >= 0; i -= 1) {
            const dept = pending[i];
            const parentSourceId = dept.parent_id || null;
            const parentReady = !parentSourceId || resolved.has(parentSourceId);
            if (!parentReady) continue;
            const parentTargetId = parentSourceId ? resolved.get(parentSourceId) : null;
             
            const existing = await models.Department.findOne({
              where: { name: dept.name, parent_id: parentTargetId || null },
              transaction,
              paranoid: false,
            });
            if (existing) {
              if (existing.deleted_at) {
                await existing.destroy({ force: true, transaction });
                section.notes.push(`部门「${dept.name}」: 同名软删记录已物理清除后重建`);
                const created = await models.Department.create({
                  name: dept.name,
                  parent_id: parentTargetId || null,
                  status: dept.status ?? 'ACTIVE',
                  description: dept.description ?? null,
                  department_type: dept.department_type ?? 'BUSINESS',
                }, { transaction });
                resolved.set(dept.department_id, created.department_id);
                section.counts.created += 1;
              } else {
                if (this.strategy === 'overwrite') {
                  await existing.update({
                    name: dept.name,
                    status: dept.status ?? existing.status,
                    description: dept.description ?? existing.description,
                    department_type: dept.department_type ?? existing.department_type ?? 'BUSINESS',
                  }, { transaction });
                  section.counts.updated += 1;
                } else {
                  section.counts.skipped += 1;
                }
                resolved.set(dept.department_id, existing.department_id);
              }
            } else {
              const created = await models.Department.create({
                name: dept.name,
                parent_id: parentTargetId || null,
                status: dept.status ?? 'ACTIVE',
                description: dept.description ?? null,
                department_type: dept.department_type ?? 'BUSINESS',
                // 临时组配置随包走，否则导入后临时组会变成永久组织
                is_temporary: dept.is_temporary ?? false,
                expires_at: dept.expires_at ?? null,
              }, { transaction });
              section.counts.created += 1;
              resolved.set(dept.department_id, created.department_id);
            }
            pending.splice(i, 1);
          }
        }
        // 无法定位父链的部门(悬空引用)
        for (const dept of pending) {
          this.itemFailed(section, `部门「${dept.name}」`, new Error('父部门无法定位(父链缺失)'));
        }
        for (const [sourceId, targetId] of resolved) {
          this.idMap.departments.set(sourceId, targetId);
        }

        // 重建导入部门的 department_closure
        const importedDeptIds = [...resolved.values()];
        if (importedDeptIds.length) {
          await models.DepartmentClosure.destroy({
            where: { descendant_id: { [Op.in]: importedDeptIds } },
            transaction,
          });
          const deptRows = await models.Department.findAll({
            where: { department_id: { [Op.in]: importedDeptIds } },
            raw: true,
            transaction,
          });
          const parentCache = new Map();
          const closureRows = [];
          for (const dept of deptRows) {
            let ancestorId = dept.parent_id || null;
            let depth = 1;
            while (ancestorId) {
              closureRows.push({ ancestor_id: ancestorId, descendant_id: dept.department_id, depth });
              if (!parentCache.has(ancestorId)) {
                 
                const parent = await models.Department.findByPk(ancestorId, { raw: true, transaction });
                parentCache.set(ancestorId, parent ? parent.parent_id : null);
              }
              ancestorId = parentCache.get(ancestorId);
              depth += 1;
              if (depth > 50) break; // 防环
            }
          }
          if (closureRows.length) {
            await models.DepartmentClosure.bulkCreate(closureRows, { transaction });
          }
        }

        // 用户:按 username upsert(password_hash 为 bcrypt 哈希,与实例密钥无关,可原样)
        for (const user of users) {
           
          await this.upsertMeta(models.User, user, 'username', this.idMap.users, {
            department_id: this.idMap.departments.get(user.department_id) || null,
          }, section, { transaction });
        }
        for (const ur of userRoles) {
          const userId = this.idMap.users.get(ur.user_id);
          const roleId = this.idMap.roles.get(ur.role_id);
          if (!userId || !roleId) {
            section.counts.skipped += 1;
            continue;
          }
           
          await this.upsertJoin(models.UserRole, { user_id: userId, role_id: roleId }, {}, section, { transaction });
        }
        for (const rule of rules) {
          const roleId = rule.role_id ? this.idMap.roles.get(rule.role_id) : null;
          if (rule.role_id && !roleId) {
            section.counts.skipped += 1;
            continue;
          }
           
          const existingRule = await models.DataPermissionRule.findOne({
            where: {
              role_id: roleId || null,
              resource_type: rule.resource_type,
            },
            transaction,
          });
          if (existingRule) {
            section.counts.skipped += 1;
            continue;
          }
          const payload = pickModelFields(models.DataPermissionRule, rule);
          delete payload.rule_id;
          payload.role_id = roleId || null;
           
          await models.DataPermissionRule.create(payload, { transaction });
          section.counts.created += 1;
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /**
   * 组织-应用绑定（可选节，依赖 eadafUsers 的部门映射 + application 的应用映射）。
   *
   * 只处理本应用包内的绑定：导出的 eadaf.departmentApplications 只含 source 应用；
   * 部门按导入时「名称 + 父链」匹配后的新 department_id 落库，避免跨环境 UUID 不一致。
   * 只增不减：覆盖导入不会删除目标上已有的其它应用绑定。
   */
  async importEadafDepartmentApplications() {
    const section = this.beginSection('eadafDepartmentApplications');
    if (!this.includeEadaf) {
      return this.skipSection(section, '未勾选 includeEadaf,跳过组织-应用绑定');
    }
    const eadaf = transferCompat.readSection(this.file, 'eadaf') || {};
    const bindings = Array.isArray(eadaf.departmentApplications) ? eadaf.departmentApplications : [];
    if (!bindings.length) {
      return this.skipSection(section, '文件无组织-应用绑定数据');
    }

    const targetAppId = this.idMap.applications.get(this.sourceAppId) || this.targetAppId;
    if (!targetAppId) {
      return this.skipSection(section, '未导入应用,跳过组织-应用绑定');
    }

    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const binding of bindings) {
          // 只接受本应用包内的绑定；手改包/旧包若混入其它应用，一律跳过，避免把别的应用挂到本组织上
          if (
            binding.application_id
            && this.sourceAppId
            && String(binding.application_id) !== String(this.sourceAppId)
          ) {
            section.counts.skipped += 1;
            section.notes.push(`跳过非本应用的组织绑定: ${binding.application_id}`);
            continue;
          }
          const departmentId = this.idMap.departments.get(binding.department_id);
          if (!departmentId) {
            this.itemFailed(
              section,
              `部门 ${binding.department_id || '(空)'}`,
              new Error('目标部门未导入,绑定跳过'),
            );
            continue;
          }
          const applicationId = (binding.application_id
            && this.idMap.applications.get(binding.application_id))
            || targetAppId;
          await this.upsertJoin(
            models.DepartmentApplication,
            { department_id: departmentId, application_id: applicationId },
            {},
            section,
            { transaction },
          );
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /**
   * 应用可绑定角色（可选节，依赖 eadaf 角色映射 + application 映射）。
   * 只恢复本应用包内的角色绑定；角色按 code 匹配后的新 role_id 落库。
   */
  async importEadafApplicationRoles() {
    const section = this.beginSection('eadafApplicationRoles');
    if (!this.includeEadaf) {
      return this.skipSection(section, '未勾选 includeEadaf,跳过应用可绑定角色');
    }
    const eadaf = transferCompat.readSection(this.file, 'eadaf') || {};
    const links = Array.isArray(eadaf.applicationRoles) ? eadaf.applicationRoles : [];
    if (!links.length) {
      return this.skipSection(section, '文件无应用可绑定角色数据');
    }

    const targetAppId = this.idMap.applications.get(this.sourceAppId) || this.targetAppId;
    if (!targetAppId) {
      return this.skipSection(section, '未导入应用,跳过应用可绑定角色');
    }

    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const link of links) {
          const roleId = this.idMap.roles.get(link.role_id);
          if (!roleId) {
            this.itemFailed(
              section,
              `角色 ${link.role_id || '(空)'}`,
              new Error('目标角色未导入,绑定跳过'),
            );
            continue;
          }
          await this.upsertJoin(
            models.ApplicationRole,
            { application_id: targetAppId, role_id: roleId },
            {},
            section,
            { transaction },
          );
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /**
   * 安全模式才把覆盖后仍为 published 的记录退回 draft。
   * 默认保持源发布状态,避免离线导入后 API 全部变成未发布。
   */
  async demotePublishedIfSafe(result, section, transaction) {
    if (!this.safeMode || this.strategy !== 'overwrite' || !result?.row) return;
    if (result.row.status !== 'published') return;
    await result.row.update({ status: 'draft', published_at: null }, { transaction });
    section.safeDemoted = (section.safeDemoted || 0) + 1;
  }

  noteSafeDemotion(section, label) {
    if (!section.safeDemoted) return;
    section.notes.push(`安全模式:已将 ${section.safeDemoted} 个已发布的${label}退回未发布,需在目标环境重新发布后才会对外提供`);
  }

  /** 应用本体:按 code upsert;overwrite 时主键对齐源 application_id,skip 沿用目标 ID */
  async importApplication() {
    const section = this.beginSection('application');
    const appRow = this.file.application;
    try {
      await this.withSectionTransaction(async (transaction) => {
        const sourceId = normalizeUuid(appRow.application_id);
        const sourceIdNorm = sourceId ? sourceId.toLowerCase() : null;
        let existing = await models.Application.findOne({
          where: { code: appRow.code }, transaction, paranoid: false,
        });
        // 旧 builtin_api_scope 在 overwrite 时不会写回目标（保持既有策略）；
        // 若本次把源 builtin_api_scope 映射进新表，同时带上目标旧字段的 code，
        // 避免新表一旦非空后「旧字段兜底」失效而丢失目标原有权限。
        const existingBuiltinApiCodes = Array.isArray(existing?.builtin_api_scope?.permissionCodes)
          ? existing.builtin_api_scope.permissionCodes.map((value) => String(value || '').trim()).filter(Boolean)
          : [];
        let parkedRefs = [];
        let revivedTombstone = false;
        let appliedSourcePermissions = false;
        // 同 code 软删行视为不存在。主键与源 ID 相同时直接恢复,保留 storage_objects 等外键;
        // 主键不同则先摘掉外键再物理清除,新行落库后再改挂。
        if (existing?.deleted_at) {
          const tombstoneId = existing.application_id;
          const tombstoneNorm = String(tombstoneId || '').toLowerCase();
          if (sourceIdNorm && tombstoneNorm === sourceIdNorm) {
            await existing.restore({ transaction });
            revivedTombstone = true;
            section.notes.push(
              `目标存在同 code 软删应用(${tombstoneId}),已恢复后继续导入,文件引用保持不变`,
            );
          } else {
            parkedRefs = await detachApplicationFks(tombstoneId, transaction);
            await existing.destroy({ force: true, transaction });
            section.notes.push(
              `目标存在同 code 软删应用(${tombstoneId}),已解除文件引用并物理清除后继续导入`,
            );
            existing = null;
          }
        }
        if (revivedTombstone) {
          this.targetAppId = existing.application_id;
          const payload = pickModelFields(models.Application, appRow);
          delete payload.application_id;
          await existing.update(payload, { transaction });
          section.counts.created += 1;
          section.notes.push(`已按源应用 ID 恢复: ${sourceId}`);
          appliedSourcePermissions = true;
        } else if (existing) {
          const existingIdNorm = String(existing.application_id || '').toLowerCase();
          const idMismatch = Boolean(sourceIdNorm && existingIdNorm !== sourceIdNorm);
          if (this.strategy === 'overwrite') {
            if (idMismatch) {
              const oldId = existing.application_id;
              this.targetAppId = await adoptSourceApplicationId(existing, sourceId, transaction);
              section.notes.push(`目标同 code 应用 ID 与源不一致,已从 ${oldId} 对齐为源 ID ${sourceId}`);
            } else {
              this.targetAppId = existing.application_id;
              if (!sourceId) {
                section.notes.push('导出文件未携带合法应用 ID,沿用目标已有 ID');
              }
            }
            const payload = pickModelFields(models.Application, appRow);
            delete payload.application_id;
            delete payload.builtin_api_scope; // builtin API 授权属目标实例策略,不随导入覆盖
            const row = await models.Application.findByPk(this.targetAppId, { transaction });
            await row.update(payload, { transaction });
            section.counts.updated += 1;
            appliedSourcePermissions = true;
          } else {
            this.targetAppId = existing.application_id;
            if (idMismatch) {
              section.notes.push(
                `skip 策略未对齐应用 ID(目标 ${existing.application_id},源 ${sourceId}),已沿用目标 ID`,
              );
            } else if (!sourceId) {
              section.notes.push('导出文件未携带合法应用 ID,沿用目标已有 ID');
            }
            section.counts.skipped += 1;
          }
        } else {
          const payload = pickModelFields(models.Application, appRow);
          if (sourceId) {
            const parkedId = await assertApplicationIdFree(sourceId, transaction);
            parkedRefs = parkedRefs.concat(parkedId);
            payload.application_id = sourceId;
          } else {
            delete payload.application_id;
            section.notes.push('导出文件未携带合法应用 ID,已由目标实例分配新 ID');
          }
          const created = await models.Application.create(payload, { transaction });
          this.targetAppId = created.application_id;
          section.counts.created += 1;
          appliedSourcePermissions = true;
          if (sourceId && created.application_id === sourceId) {
            section.notes.push(`已按源应用 ID 创建: ${sourceId}`);
          }
        }
        if (parkedRefs.length && this.targetAppId) {
          const moved = await reattachApplicationFks(parkedRefs, this.targetAppId, transaction);
          if (moved) {
            section.notes.push(`已将 ${moved} 条文件/存储引用改挂到应用 ${this.targetAppId}`);
          }
        }
        if (this.sourceAppId) {
          this.idMap.applications.set(this.sourceAppId, this.targetAppId);
        }
        // 权限 v3：R0 整包导入时把包内 application.builtin_api_scope 映射到新表
        // application_permissions(PLATFORM_API)；skip 策略不动目标已有权限。
        if (appliedSourcePermissions) {
          const sourceBuiltinCodes = Array.isArray(appRow?.builtin_api_scope?.permissionCodes)
            ? appRow.builtin_api_scope.permissionCodes.map((value) => String(value || '').trim()).filter(Boolean)
            : [];
          if (sourceBuiltinCodes.length) {
            const mergedBuiltinCodes = [...new Set([...sourceBuiltinCodes, ...existingBuiltinApiCodes])];
            if (existingBuiltinApiCodes.some((code) => !sourceBuiltinCodes.includes(code))) {
              section.notes.push(
                '导入包内 builtin_api_scope 映射到新表时，已保留目标旧字段中额外的平台接口 code（避免新表生效后旧字段兜底失效而丢权限）',
              );
            }
            await this.syncLegacyBuiltinApiPermissions({
              sourceApplication: {
                ...appRow,
                builtin_api_scope: {
                  ...(appRow?.builtin_api_scope && typeof appRow.builtin_api_scope === 'object'
                    ? appRow.builtin_api_scope
                    : {}),
                  permissionCodes: mergedBuiltinCodes,
                },
              },
              targetAppId: this.targetAppId,
              transaction,
              section,
            });
          }
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** 实体结构节:items / fields / enums / relations / scopeDocs(data_only 跳过) */
  async importEntities() {
    const section = this.beginSection('entities');
    if (this.dataMode === 'data_only') {
      return this.skipSection(section, 'data_only 模式不落结构,实体仅作版本指纹校验');
    }
    const entities = this.file.entities || {};
    const items = Array.isArray(entities.items) ? entities.items : [];
    const fields = Array.isArray(entities.fields) ? entities.fields : [];
    const enums = Array.isArray(entities.enums) ? entities.enums : [];
    const relations = Array.isArray(entities.relations) ? entities.relations : [];
    const scopeDocs = Array.isArray(entities.scopeDocs) ? entities.scopeDocs : [];

    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const item of items) {
           
          await this.upsertMeta(models.BizdataEntity, item, 'code', this.idMap.entities, {}, section, { transaction });
        }
        for (const field of fields) {
          const entityId = this.idMap.entities.get(field.entity_id);
          if (!entityId) {
            section.counts.skipped += 1;
            continue;
          }
           
          const existing = await models.BizdataEntityField.findOne({
            where: { entity_id: entityId, field_key: field.field_key },
            transaction,
          });
          if (existing) {
            if (this.strategy === 'overwrite') {
              const payload = pickModelFields(models.BizdataEntityField, field);
              delete payload.id;
              payload.entity_id = entityId;
              await existing.update(payload, { transaction });
              section.counts.updated += 1;
            } else {
              section.counts.skipped += 1;
            }
          } else {
            const payload = pickModelFields(models.BizdataEntityField, field);
            delete payload.id;
            payload.entity_id = entityId;
            await models.BizdataEntityField.create(payload, { transaction });
            section.counts.created += 1;
          }
        }
        for (const en of enums) {
           
          await this.upsertMeta(models.BizdataEnum, en, 'code', this.idMap.enums, {}, section, { transaction });
        }
        for (const rel of relations) {
          const fromId = this.idMap.entities.get(rel.from_entity_id);
          const toId = this.idMap.entities.get(rel.to_entity_id);
          if (!fromId || !toId) {
            section.counts.skipped += 1;
            section.errors.push(`实体关系「${rel.name || rel.id}」端点实体缺失,已跳过`);
            continue;
          }
           
          const existing = await models.BizdataRelation.findOne({
            where: { type: rel.type, name: rel.name, from_entity_id: fromId, to_entity_id: toId },
            transaction,
          });
          if (existing) {
            if (this.strategy === 'overwrite') {
              const payload = pickModelFields(models.BizdataRelation, rel);
              delete payload.id;
              payload.from_entity_id = fromId;
              payload.to_entity_id = toId;
              await existing.update(payload, { transaction });
              section.counts.updated += 1;
            } else {
              section.counts.skipped += 1;
            }
            this.idMap.relations.set(rel.id, existing.id);
          } else {
            const payload = pickModelFields(models.BizdataRelation, rel);
            delete payload.id;
            payload.from_entity_id = fromId;
            payload.to_entity_id = toId;
            const created = await models.BizdataRelation.create(payload, { transaction });
            section.counts.created += 1;
            this.idMap.relations.set(rel.id, created.id);
          }
        }
        for (const doc of scopeDocs) {
          // scope_docs 以 code 为主键
           
          const existing = await models.BizdataScopeDoc.findByPk(doc.code, { transaction });
          if (existing) {
            if (this.strategy === 'overwrite') {
              await existing.update({ content_markdown: doc.content_markdown ?? null }, { transaction });
              section.counts.updated += 1;
            } else {
              section.counts.skipped += 1;
            }
          } else {
            await models.BizdataScopeDoc.create({
              code: doc.code,
              content_markdown: doc.content_markdown ?? null,
            }, { transaction });
            section.counts.created += 1;
          }
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** 物化:结构导入后按匹配连接分组执行 executeMaterialization(覆盖本次全部源自源物化实体的实体) */
  async materializeEntities() {
    const section = this.beginSection('materialization');
    if (this.dataMode === 'data_only') {
      return this.skipSection(section, 'data_only 模式在写数阶段按目标现结构物化');
    }
    if (this.forceTargetSchema) {
      section.notes.push(`已按确认把本次物化表建在 schema「${this.forceTargetSchema}」`);
    }
    const entityData = Array.isArray(this.file.entityData) ? this.file.entityData : [];
    // 所有带连接信息的实体(无论是否带行数据)都参与物化,保证目标端物理表就绪
    const byConnection = new Map(); // targetConnId -> [{entityId, version, entityCode}]
    const skippedEntities = [];
    const missingEntityCodes = [];
    for (const item of entityData) {
      if (!item.connectionSourceId) {
        skippedEntities.push(item.entityCode);
        continue;
      }
       
      const conn = await this.resolveConnection(item.connectionSourceId);
      if (!conn) {
        skippedEntities.push(item.entityCode);
        continue;
      }
      const entityId = this.idMap.entities.get(
        (this.file.entities?.items || []).find((e) => e.code === item.entityCode)?.id,
      );
      // 结构节没落到目标(节失败回滚/实体缺口)时这里会全部命中:以前静默 continue,
      // 报告里既没物化也没报错,看起来像「导入成功但目标没有表」。
      if (!entityId) {
        missingEntityCodes.push(item.entityCode);
        continue;
      }
      if (!byConnection.has(conn.id)) byConnection.set(conn.id, []);
      byConnection.get(conn.id).push({ entityId, version: item.entityVersion, entityCode: item.entityCode });
    }
    if (skippedEntities.length) {
      section.errors.push(`以下实体因连接未匹配/无法创建未安排物化(其行数据也将失败): ${skippedEntities.join(', ')}`);
    }
    if (missingEntityCodes.length) {
      section.errors.push(`以下实体在目标库未找到(结构节可能未成功): ${missingEntityCodes.join(', ')},未安排物化`);
    }
    try {
      for (const [connId, entries] of byConnection) {
        const expectedVersions = {};
        for (const entry of entries) expectedVersions[entry.entityId] = entry.version;
         
        await executeMaterialization({
          entityIds: entries.map((e) => e.entityId),
          connectionId: connId,
          ...(this.forceTargetSchema ? { targetSchema: this.forceTargetSchema } : {}),
          expectedVersions,
          createTargetIfMissing: true,
          createdBy: this.createdBy,
        });
        section.counts.created += entries.length;
      }
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /**
   * 行数据(外部连接,失败不回滚主库,已写入的行数据保留并在结果中说明)。
   * 保留源主键;overwrite = DELETE 后按实际列集批量插入,同连接事务。
   */
  async importEntityData() {
    const section = this.beginSection('entityData');
    if (!this.includeEntityData) {
      return this.skipSection(section, '未携带业务行数据,目标表保持不变');
    }
    const entityData = Array.isArray(this.file.entityData) ? this.file.entityData : [];
    if (!entityData.length) {
      return this.skipSection(section, '文件不含行数据');
    }
    if (entityData.every((item) => item.rowsOmitted)) {
      return this.skipSection(section, '导出包未携带业务行数据,目标表保持不变');
    }
    if (this.forceTargetSchema) {
      section.notes.push(`行数据写入 schema「${this.forceTargetSchema}」（已确认强制建表）`);
    }
    for (const item of entityData) {
      const label = `实体「${item.entityCode}」`;
      try {
        if (item.rowsOmitted) {
          section.counts.skipped += 1;
          section.errors.push(`${label}: ${item.omitReason || '导出时已跳过行数据'}`);
          continue;
        }
        const rows = Array.isArray(item.rows) ? item.rows : [];
        // 目标实体定位与版本校验
        let targetEntity = null;
        if (this.dataMode === 'data_only') {
           
          targetEntity = await models.BizdataEntity.findOne({ where: { code: item.entityCode }, raw: true });
          if (!targetEntity) {
            section.counts.skipped += 1;
            section.errors.push(`${label}: 目标无同 code 实体,data_only 模式跳过写数`);
            continue;
          }
        } else {
          const sourceEntity = (this.file.entities?.items || []).find((e) => e.code === item.entityCode);
          const targetId = sourceEntity ? this.idMap.entities.get(sourceEntity.id) : null;
          if (!targetId) {
            section.counts.skipped += 1;
            section.errors.push(`${label}: 结构导入后未找到目标实体`);
            continue;
          }
           
          targetEntity = await models.BizdataEntity.findByPk(targetId, { raw: true });
        }
        if (!targetEntity) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 目标实体不存在`);
          continue;
        }
        if (Number(targetEntity.version) !== Number(item.entityVersion)) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 版本不一致(目标 v${targetEntity.version},文件 v${item.entityVersion}),不写数`);
          continue;
        }

        // 连接匹配
        const conn = await this.resolveConnection(item.connectionSourceId);
        if (!conn) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 源连接在目标实例未匹配到,禁止兜底写入`);
          continue;
        }
        const runtime = buildRuntimeConfig(conn);
        if (!['postgresql', 'mysql'].includes(runtime.dbType)) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 行数据暂仅支持 postgresql/mysql,目标连接为 ${runtime.dbType}`);
          continue;
        }

        if (this.dataMode === 'data_only') {
          // data_only:按目标实体自身现结构做幂等物化(CREATE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS),
          // 保证物理表存在;不使用文件结构落库
          try {
             
            await executeMaterialization({
              entityIds: [targetEntity.id],
              connectionId: conn.id,
              ...(this.forceTargetSchema ? { targetSchema: this.forceTargetSchema } : {}),
              createTargetIfMissing: true,
              createdBy: this.createdBy,
            });
          } catch (e) {
            section.counts.failed += 1;
            section.errors.push(`${label}: 物化失败(按目标现结构): ${e.message}`);
            continue;
          }
        }

        // 列集校验:文件物理列可能比 entity_fields 多,先按导出列补 DDL 再校验
         
        const writeSchema = this.forceTargetSchema || item.targetSchema;
        let actualColumns = await readTableColumns(runtime, writeSchema, item.tableName);
        const declaredCols = (item.columns || []).map((c) => c.name).filter(Boolean);
        // 文件没带列清单时按行数据的键兜底,否则所有目标必填列都会被判成「文件未提供」
        const fileCols = declaredCols.length ? declaredCols : columnsFromRows(rows);
        if (!fileCols.length) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 文件既无列清单也无行数据,无法确定可写列`);
          continue;
        }
        if (!declaredCols.length) {
          section.notes.push(`${label}: 文件未带列清单,已按行数据推断 ${fileCols.length} 列`);
        }
        await ensureFileColumnsOnTarget(runtime, writeSchema, item.tableName, item.columns || [], actualColumns);
        actualColumns = await readTableColumns(runtime, writeSchema, item.tableName);
        const actualNames = new Set(actualColumns.map((c) => c.name));
        const missingInTarget = fileCols.filter((c) => !actualNames.has(c));
        if (missingInTarget.length) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 目标表缺少列 [${missingInTarget.join(', ')}](补列后仍缺失)`);
          continue;
        }
        const requiredMissing = actualColumns
          .filter((c) => c.required && !fileCols.includes(c.name))
          .map((c) => c.name);
        if (requiredMissing.length) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 目标必填列 [${requiredMissing.join(', ')}] 文件未提供(DDL 差异)`);
          continue;
        }
        const cols = fileCols.filter((c) => actualNames.has(c));
        if (!cols.length) {
          section.counts.failed += 1;
          section.errors.push(`${label}: 无可写入列`);
          continue;
        }

        // 源表可空 + 实体字段 nullable:false 时,物化会建成 NOT NULL;
        // 文件里哪怕只有一行空值,批量 INSERT 也会整表回滚(设备/型号页只见型号不见实例)。
        const nullCols = columnsWithNulls(cols, rows);
        if (nullCols.length) {
          await relaxNotNullOnTarget(runtime, writeSchema, item.tableName, nullCols);
          section.notes.push(`${label}: 源数据含空值,已放开目标列 NOT NULL: ${nullCols.join(', ')}`);
        }

        const colTypeByName = new Map();
        for (const c of actualColumns) {
          if (c?.name) colTypeByName.set(c.name, c.dataType);
        }
        for (const c of item.columns || []) {
          if (c?.name && c.dataType && !colTypeByName.has(c.name)) {
            colTypeByName.set(c.name, c.dataType);
          }
        }

        const writeResult = await writeEntityRows(
          runtime, writeSchema, item.tableName, cols, rows, this.strategy, colTypeByName,
        );
        section.counts[writeResult] = (section.counts[writeResult] || 0) + 1;
      } catch (e) {
        this.itemFailed(section, label, e);
      }
    }
    return section;
  }

  /** API 服务:items + operations + permissions */
  async importApiServices() {
    const section = this.beginSection('apiServices');
    const api = this.file.apiServices || {};
    const items = Array.isArray(api.items) ? api.items : [];
    const operations = Array.isArray(api.operations) ? api.operations : [];
    const permissions = Array.isArray(api.permissions) ? api.permissions : [];
    const serviceCodeBySourceId = new Map(
      items
        .map((svc) => [String(svc.id), String(svc.code || '').trim()])
        .filter(([, code]) => Boolean(code)),
    );
    let mappedBusinessPermissions = 0;
    let legacyUserPermissionRows = 0;
    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const svc of items) {
          const conn = await this.resolveConnection(svc.connection_id);
          if (!conn) {
            this.itemFailed(section, `API 服务「${svc.code}」`, new Error('源连接在目标实例未匹配到,服务未导入'));
            continue;
          }
          const relocation = this.relocateRecord(svc);
          const overrides = {
            connection_id: conn.id,
            entity_id: svc.entity_id ? (this.idMap.entities.get(svc.entity_id) || null) : null,
            version: svc.version ?? 0,
            ...relocation,
          };
           
          const result = await this.upsertMeta(models.BizdataApiService, svc, 'code', this.idMap.apiServices, overrides, section, {
            transaction,
            secondKey: { field: 'route_path', model: models.BizdataApiService },
          });
          if (!result) continue;
          this.noteRelocation(relocation, result.created || this.strategy === 'overwrite');
          await this.demotePublishedIfSafe(result, section, transaction);
        }
        this.noteSafeDemotion(section, 'API');
        if (this.apiSchemaRewrites) {
          section.notes.push(`已把 ${this.apiSchemaRewrites} 个 API 的 schema 限定名改写到「${this.forceTargetSchema}」`);
        }
        for (const op of operations) {
          const serviceId = this.idMap.apiServices.get(op.api_service_id);
          if (!serviceId) {
            section.counts.skipped += 1;
            continue;
          }
           
          await this.upsertJoin(
            models.BizdataApiServiceOperation,
            { api_service_id: serviceId, operation: op.operation },
            pickModelFields(models.BizdataApiServiceOperation, op),
            section,
            { transaction },
          );
        }
        for (const perm of permissions) {
          const serviceId = this.idMap.apiServices.get(perm.api_service_id);
          if (!serviceId) {
            section.counts.skipped += 1;
            continue;
          }
          let grantId = null;
          if (perm.grant_type === 'application') {
            if (perm.grant_id !== this.sourceAppId) {
              section.counts.skipped += 1;
              section.errors.push(
                'API 授权(application)指向未导出的其他平台应用,已跳过（导入后请在 API 服务里重新勾选「允许的 EADAF 平台应用」）',
              );
              continue;
            }
            grantId = this.targetAppId;
          } else if (perm.grant_type === 'integration_key') {
            // 外部应用（集成密钥）随「平台数据导出/导入」迁移，并保留 key_id。
            // 这里先保留授权：目标实例若还没导入对应密钥，授权暂不生效；
            // 之后导入平台数据（同名 key_id）即自动生效，不依赖导入顺序。
            grantId = String(perm.grant_id);
            const key = await models.IntegrationKey.findOne({
              where: { key_id: grantId },
              attributes: ['key_id'],
              transaction,
            });
            if (!key) {
              section.notes.push(
                `API 授权(integration_key)指向的外部应用 ${grantId} 尚未导入；授权已保留，导入平台数据后自动生效`,
              );
            }
          } else if (perm.grant_type === 'role') {
            grantId = this.idMap.roles.get(perm.grant_id) || null;
            if (!grantId) {
              section.counts.skipped += 1;
              section.errors.push(`API 授权(role)指向未导入的角色,已跳过`);
              continue;
            }
          } else if (perm.grant_type === 'department') {
            grantId = this.idMap.departments.get(perm.grant_id) || null;
            if (!grantId) {
              section.counts.skipped += 1;
              section.errors.push(`API 授权(department)指向未导入的部门,已跳过`);
              continue;
            }
          } else {
            section.counts.skipped += 1;
            continue;
          }
          if (perm.grant_type === 'role' || perm.grant_type === 'department') {
            legacyUserPermissionRows += 1;
          }
           
          await this.upsertJoin(
            models.BizdataApiServicePermission,
            { api_service_id: serviceId, grant_type: perm.grant_type, grant_id: grantId },
            { actions: perm.actions ?? [] },
            section,
            { transaction },
          );
        }
        // 权限 v3：旧「平台应用名单」运行时不再生效；导入时同步映射到
        // application_permissions(BUSINESS_API)，保证整包导入后应用 Token 权限可恢复。
        const derivedBusinessPermissions = deriveBusinessApiApplicationPermissions({
          permissions,
          sourceAppId: this.sourceAppId,
          targetAppId: this.targetAppId,
          serviceCodeBySourceId,
        });
        for (const row of derivedBusinessPermissions.rows) {
          const mapped = await this.upsertApplicationPermission({
            ...row,
            transaction,
          });
          if (mapped.created || mapped.updated) mappedBusinessPermissions += 1;
        }
        for (const missingId of derivedBusinessPermissions.missingServiceIds) {
          section.errors.push(
            `API 授权(application)对应的 API 服务 ${missingId} 未在包内找到 code，未能映射 application_permissions(BUSINESS_API)`,
          );
        }
      });
      if (mappedBusinessPermissions) {
        section.notes.push(
          `已将旧 API 应用名单映射到 application_permissions(BUSINESS_API) ${mappedBusinessPermissions} 项（应用 Token 的新事实源；旧表仍保留兼容）`,
        );
      }
      if (legacyUserPermissionRows) {
        section.notes.push(
          `旧 API 用户授权(role/department) ${legacyUserPermissionRows} 行保持写入旧表；权限 v3 运行时不再使用旧 role/department 表达，请在「用户权限」中确认后再启用`,
        );
      }
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** 采集管道:items + applications(仅本应用行) */
  async importCollectionPipelines() {
    const section = this.beginSection('collectionPipelines');
    const cp = this.file.collectionPipelines || {};
    const items = Array.isArray(cp.items) ? cp.items : [];
    const applications = Array.isArray(cp.applications) ? cp.applications : [];
    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const pipeline of items) {
          const conn = await this.resolveConnection(pipeline.connection_id);
          if (!conn) {
            this.itemFailed(section, `采集管道「${pipeline.code}」`, new Error('源连接在目标实例未匹配到,管道未导入'));
            continue;
          }
          const relocation = this.relocateRecord(pipeline);
          const overrides = {
            connection_id: conn.id,
            entity_id: pipeline.entity_id ? (this.idMap.entities.get(pipeline.entity_id) || null) : null,
            ...relocation,
          };
           
          const result = await this.upsertMeta(models.BizdataCollectionPipeline, pipeline, 'code', this.idMap.pipelines, overrides, section, {
            transaction,
            secondKey: { field: 'route_path', model: models.BizdataCollectionPipeline },
          });
          if (!result) continue;
          this.noteRelocation(relocation, result.created || this.strategy === 'overwrite');
          await this.demotePublishedIfSafe(result, section, transaction);
        }
        this.noteSafeDemotion(section, '采集管道');
        const pipelineRewrites = this.schemaSqlRewrites - this.apiSchemaRewrites;
        if (pipelineRewrites > 0) {
          section.notes.push(`已把 ${pipelineRewrites} 个采集管道的 schema 限定名改写到「${this.forceTargetSchema}」`);
        }
        for (const link of applications) {
          const pipelineId = this.idMap.pipelines.get(link.pipeline_id);
          if (!pipelineId || link.application_id !== this.sourceAppId) {
            section.counts.skipped += 1;
            continue;
          }
           
          await this.upsertJoin(
            models.BizdataCollectionPipelineApplication,
            { pipeline_id: pipelineId, application_id: this.targetAppId },
            {},
            section,
            { transaction, updateOnOverwrite: false },
          );
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** Outbound Webhooks(auth_secret 明文 → 目标实例重加密) */
  async importOutboundWebhooks() {
    const section = this.beginSection('outboundWebhooks');
    const webhooks = Array.isArray(this.file.outboundWebhooks) ? this.file.outboundWebhooks : [];
    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const webhook of webhooks) {
          const payload = pickModelFields(models.OutboundWebhook, webhook);
          delete payload.auth_secret_enc;
          payload.auth_secret_enc = webhook.auth_secret ? encryptApiKey(webhook.auth_secret) : null;
          payload.trigger_api_service_id = webhook.trigger_api_service_id
            ? (this.idMap.apiServices.get(webhook.trigger_api_service_id) || null)
            : null;
          // 绑定外部应用 = 本实例签发的集成密钥：旧字段（平台应用）不迁移；
          // 新字段按 key_id 保留，目标实例有同名 key_id 时直接沿用（随平台包导入）。
          delete payload.bound_application_ids;
          const sourceBoundKeyIds = Array.isArray(webhook.bound_integration_key_ids)
            ? webhook.bound_integration_key_ids.map(String).filter(Boolean)
            : [];
          const boundKeys = sourceBoundKeyIds.length
            ? await models.IntegrationKey.findAll({
              where: { key_id: { [Op.in]: sourceBoundKeyIds } },
              attributes: ['key_id'],
              transaction,
            })
            : [];
          payload.bound_integration_key_ids = boundKeys.map((key) => String(key.key_id));
          if (payload.bound_integration_key_ids.length !== sourceBoundKeyIds.length) {
            section.notes.push(
              `出站 Webhook「${webhook.code || webhook.name || ''}」有 ${sourceBoundKeyIds.length - payload.bound_integration_key_ids.length} 个绑定外部应用在目标实例不存在，已跳过；导入平台数据后重新导入或改用同步脚本`,
            );
          }
          delete payload.auth_secret;
           
          const result = await this.upsertMetaRaw(
            models.OutboundWebhook, webhook, 'code', this.idMap.webhooks, payload, section, { transaction },
          );
          if (!result) continue;
          await this.demotePublishedIfSafe(result, section, transaction);
        }
        this.noteSafeDemotion(section, '出站 Webhook');
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** 与 upsertMeta 相同,但 payload 由调用方给足(用于密文重加密后的整体覆盖) */
  async upsertMetaRaw(model, sourceRow, uniqueKey, map, payload, section, opts = {}) {
    const { transaction } = opts;
    const pk = model.primaryKeyAttribute;
    const cleanPayload = { ...payload };
    delete cleanPayload[pk];
    const existing = await model.findOne({ where: { [uniqueKey]: sourceRow[uniqueKey] }, transaction, paranoid: false });
    if (existing) {
      if (existing.deleted_at) {
        await existing.destroy({ force: true, transaction });
        section.notes.push(`${sourceRow[uniqueKey]}: 目标同键软删记录已物理清除后重建`);
      } else {
        if (this.strategy === 'overwrite') {
          await existing.update(cleanPayload, { transaction });
          section.counts.updated += 1;
        } else {
          section.counts.skipped += 1;
        }
        map.set(sourceRow[pk], existing.get(pk));
        return { row: existing, created: false };
      }
    }
    const created = await model.create(cleanPayload, { transaction });
    section.counts.created += 1;
    map.set(sourceRow[pk], created.get(pk));
    return { row: created, created: true };
  }

  /** 指标:items + cards */
  async importMetrics() {
    const section = this.beginSection('metrics');
    const metrics = this.file.metrics || {};
    const items = Array.isArray(metrics.items) ? metrics.items : [];
    const cards = Array.isArray(metrics.cards) ? metrics.cards : [];
    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const metric of items) {
          const conn = metric.connection_id ? await this.resolveConnection(metric.connection_id) : null;
          if (metric.connection_id && !conn) {
            section.errors.push(`指标「${metric.code}」的源连接未匹配到,connection_id 置空`);
          }
           
          await this.upsertMeta(models.BizdataMetric, metric, 'code', this.idMap.metrics, {
            connection_id: conn ? conn.id : null,
            last_computed_at: null,
            last_value: null,
          }, section, { transaction });
        }
        for (const card of cards) {
          const metricId = this.idMap.metrics.get(card.metric_id);
          if (!metricId) {
            section.counts.skipped += 1;
            section.errors.push(`指标卡片「${card.code}」引用的指标未导入,已跳过`);
            continue;
          }
           
          await this.upsertMeta(models.BizdataMetricCard, card, 'code', this.idMap.metricCards, {
            metric_id: metricId,
          }, section, { transaction });
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** 钩子:按 (name, event_type) 匹配;多条命中 → failed 要求人工改名 */
  async importHooks() {
    const section = this.beginSection('hooks');
    const hooks = Array.isArray(this.file.hooks) ? this.file.hooks : [];
    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const raw of hooks) {
          const withSecret = importHookSecret(raw);
          const { hook, notes: remapNotes } = remapHookApiServiceIds(withSecret, this.idMap.apiServices);
          for (const note of remapNotes) section.notes.push(note);
           
          const matches = await models.AutomationHook.findAll({
            where: { name: hook.name, event_type: hook.event_type },
            transaction,
          });
          if (matches.length > 1) {
            this.itemFailed(section, `钩子「${hook.name}」`, new Error(`目标存在 ${matches.length} 条同名同事件钩子,请人工改名后再导入`));
            continue;
          }
          const payload = pickModelFields(models.AutomationHook, hook);
          delete payload.id;
          delete payload.deleted_at;
          payload.consecutive_failures = 0;
          if (matches.length === 1) {
            if (this.strategy === 'overwrite') {
              await matches[0].update(payload, { transaction });
              section.counts.updated += 1;
            } else {
              section.counts.skipped += 1;
            }
          } else {
            await models.AutomationHook.create(payload, { transaction });
            section.counts.created += 1;
          }
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** Skills:scopes → tools → skills → skillTools → skillApplications */
  async importSkills() {
    const section = this.beginSection('skills');
    const skills = this.file.skills || {};
    const scopes = Array.isArray(skills.scopes) ? skills.scopes : [];
    const tools = Array.isArray(skills.tools) ? skills.tools : [];
    const items = Array.isArray(skills.items) ? skills.items : [];
    const skillTools = Array.isArray(skills.skillTools) ? skills.skillTools : [];
    const appLinks = Array.isArray(skills.applications) ? skills.applications : [];
    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const scope of scopes) {
           
          await this.upsertMeta(models.Scope, scope, 'slug', this.idMap.scopes, {}, section, { transaction });
        }
        for (const tool of tools) {
          const overrides = {
            scope_id: tool.scope_id ? (this.idMap.scopes.get(tool.scope_id) || null) : null,
          };
           
          await this.upsertMeta(models.Tool, tool, 'slug', this.idMap.tools, overrides, section, {
            transaction,
            secondKey: { field: 'function_name', model: models.Tool },
          });
        }
        for (const skill of items) {
          const overrides = {
            scope_id: skill.scope_id ? (this.idMap.scopes.get(skill.scope_id) || null) : null,
          };
           
          await this.upsertMeta(models.Skill, skill, 'slug', this.idMap.skills, overrides, section, { transaction });
        }
        for (const st of skillTools) {
          const skillId = this.idMap.skills.get(st.skill_id);
          const toolId = this.idMap.tools.get(st.tool_id);
          if (!skillId || !toolId) {
            section.counts.skipped += 1;
            continue;
          }
           
          await this.upsertJoin(models.SkillTool, { skill_id: skillId, tool_id: toolId }, {
            sort_order: st.sort_order ?? 0,
          }, section, { transaction });
        }
        for (const link of appLinks) {
          const skillId = this.idMap.skills.get(link.skill_id);
          if (!skillId || link.application_id !== this.sourceAppId) {
            section.counts.skipped += 1;
            continue;
          }
          // 应用绑定关系无论策略都补齐(否则目标端 capabilities 看不到该专用 Skill)
           
          const existing = await models.SkillApplication.findOne({
            where: { skill_id: skillId, application_id: this.targetAppId },
            transaction,
          });
          if (!existing) {
            await models.SkillApplication.create({ skill_id: skillId, application_id: this.targetAppId }, { transaction });
            section.counts.created += 1;
          } else {
            section.counts.skipped += 1;
          }
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  remapMetadataTargetId(table) {
    if (table.target_type === 'entity') return this.idMap.entities.get(table.target_id) || null;
    if (table.target_type === 'metric') return this.idMap.metrics.get(table.target_id) || null;
    if (table.target_type === 'enum') return this.idMap.enums.get(table.target_id) || null;
    return null;
  }

  async resolveStandardId(row, section, transaction) {
    if (row.standard_code && row.standard_version) {
      const std = await models.BizdataDataStandard.findOne({
        where: { code: row.standard_code, version: row.standard_version },
        transaction,
      });
      if (std) return std.id;
      section.notes.push(`数据标准 ${row.standard_code} v${row.standard_version} 在目标不存在,已置空(请先导入 EADAF 平台包)`);
      return null;
    }
    return null;
  }

  /** 实体绑定的逻辑元数据;standard_id 按目标库 code+version 重映射 */
  async importMetadata() {
    const section = this.beginSection('metadata');
    const meta = this.file.metadata || {};
    const tables = Array.isArray(meta.tables) ? meta.tables : [];
    const fields = Array.isArray(meta.fields) ? meta.fields : [];
    if (!tables.length && !fields.length) {
      return this.skipSection(section, '文件无逻辑元数据节');
    }
    try {
      await this.withSectionTransaction(async (transaction) => {
        for (const table of tables) {
          const targetId = this.remapMetadataTargetId(table);
          if (!targetId) {
            section.notes.push(`元数据表「${table.code || table.id}」的目标 ${table.target_type} 未在本次导入中落库,已跳过`);
            section.counts.skipped += 1;
            continue;
          }
          const payload = pickModelFields(models.BizdataMetadataTable, table);
          delete payload.id;
          payload.target_id = targetId;
          payload.standard_id = await this.resolveStandardId(table, section, transaction);

          if (table.metadata_code) {
            const conflict = await models.BizdataMetadataTable.findOne({
              where: { metadata_code: table.metadata_code },
              transaction,
            });
            if (conflict && (conflict.target_type !== table.target_type || conflict.target_id !== targetId)) {
              this.itemFailed(section, `元数据表「${table.code}」`, new Error(`metadata_code「${table.metadata_code}」已被占用`));
              continue;
            }
          }

          const existing = await models.BizdataMetadataTable.findOne({
            where: { target_type: table.target_type, target_id: targetId },
            transaction,
          });
          if (existing) {
            if (this.strategy === 'overwrite') {
              await existing.update(payload, { transaction });
              section.counts.updated += 1;
            } else {
              section.counts.skipped += 1;
            }
            this.idMap.metadataTables.set(table.id, existing.id);
          } else {
            const created = await models.BizdataMetadataTable.create(payload, { transaction });
            section.counts.created += 1;
            this.idMap.metadataTables.set(table.id, created.id);
          }
        }

        for (const field of fields) {
          const tableId = this.idMap.metadataTables.get(field.metadata_table_id);
          if (!tableId) {
            section.counts.skipped += 1;
            continue;
          }
          const payload = pickModelFields(models.BizdataMetadataField, field);
          delete payload.id;
          payload.metadata_table_id = tableId;
          payload.standard_id = await this.resolveStandardId(field, section, transaction);

          if (field.metadata_code) {
            const conflict = await models.BizdataMetadataField.findOne({
              where: { metadata_code: field.metadata_code },
              transaction,
            });
            if (conflict && (conflict.metadata_table_id !== tableId || conflict.field_key !== field.field_key)) {
              this.itemFailed(section, `元数据字段「${field.field_key}」`, new Error(`metadata_code「${field.metadata_code}」已被占用`));
              continue;
            }
          }

          const existing = await models.BizdataMetadataField.findOne({
            where: { metadata_table_id: tableId, field_key: field.field_key },
            transaction,
          });
          if (existing) {
            if (this.strategy === 'overwrite') {
              await existing.update(payload, { transaction });
              section.counts.updated += 1;
            } else {
              section.counts.skipped += 1;
            }
          } else {
            await models.BizdataMetadataField.create(payload, { transaction });
            section.counts.created += 1;
          }
        }
      });
    } catch (e) {
      this.markFailed(section, e.message);
    }
    return section;
  }

  /** 存储桶(系统桶按 code 匹配不重建) */
  async importStorageBuckets() {
    return importStorageBucketsSection(this, { defaultApplicationId: this.targetAppId });
  }

  /** 存储对象文件(保留 object_id) */
  async importStorageObjects() {
    return importStorageObjectsSection(this, { defaultApplicationId: this.targetAppId });
  }
}

function mapPgImportColumnType(dataType) {
  const t = String(dataType || '').toLowerCase();
  if (t === 'uuid') return 'UUID';
  if (t === 'text') return 'TEXT';
  if (t.includes('character') || t === 'varchar') return 'TEXT';
  if (t === 'integer' || t === 'int' || t === 'int4') return 'INTEGER';
  if (t === 'bigint' || t === 'int8') return 'BIGINT';
  if (t === 'smallint') return 'SMALLINT';
  if (t === 'boolean') return 'BOOLEAN';
  if (t === 'jsonb') return 'JSONB';
  if (t === 'json') return 'JSON';
  if (t === 'date') return 'DATE';
  if (t.includes('timestamp with time zone') || t === 'timestamptz') return 'TIMESTAMPTZ';
  if (t.includes('timestamp')) return 'TIMESTAMP';
  if (t === 'numeric' || t === 'decimal') return 'NUMERIC';
  if (t === 'double precision' || t === 'float8') return 'DOUBLE PRECISION';
  if (t === 'real' || t === 'float4') return 'REAL';
  if (t.includes('time')) return 'TIMESTAMPTZ';
  return 'TEXT';
}

function mapMysqlImportColumnType(dataType) {
  const t = String(dataType || '').toLowerCase();
  if (t === 'varchar' || t === 'char' || t === 'text' || t.includes('text')) return 'TEXT';
  if (t === 'int' || t === 'integer') return 'INT';
  if (t === 'bigint') return 'BIGINT';
  if (t === 'tinyint') return 'TINYINT';
  if (t === 'datetime' || t === 'timestamp') return 'DATETIME';
  if (t === 'date') return 'DATE';
  if (t === 'json') return 'JSON';
  if (t === 'decimal' || t === 'numeric') return 'DECIMAL(20,6)';
  if (t === 'double' || t === 'float') return 'DOUBLE';
  if (t === 'boolean' || t === 'bool') return 'TINYINT(1)';
  return 'TEXT';
}

/** 插入列中,至少有一行值为 null/undefined 的列名(显式 INSERT NULL 不会走列默认值) */
function columnsWithNulls(cols, rows) {
  return (cols || []).filter((name) =>
    (rows || []).some((row) => !row || row[name] == null),
  );
}

/**
 * 文件没带列清单时的兜底:用行数据的键集合反推列名(保留首次出现的顺序)。
 * 旧包、以及 MySQL 源表结构读不到的包都会缺 columns,但数据本身就在文件里,
 * 不该因此判成「目标必填列 文件未提供(DDL 差异)」。
 */
function columnsFromRows(rows) {
  const names = new Set();
  for (const row of rows || []) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    for (const key of Object.keys(row)) names.add(key);
  }
  return [...names];
}

/**
 * 源物理表可空、目标物化按 entity_fields 建成 NOT NULL 时,写数前放开约束。
 * 已可空的列再执行 DROP NOT NULL 是幂等的。
 */
async function relaxNotNullOnTarget(runtime, schemaName, tableName, columnNames) {
  const names = (columnNames || []).filter(Boolean);
  if (!names.length) return;
  if (runtime.dbType === 'postgresql') {
    await connectionRunner.withPgClient(runtime, async (client) => {
      for (const name of names) {
        await client.query(
          `ALTER TABLE ${quotePgIdentifier(schemaName)}.${quotePgIdentifier(tableName)} ALTER COLUMN ${quotePgIdentifier(name)} DROP NOT NULL`,
        );
      }
    });
    return;
  }
  if (runtime.dbType === 'mysql') {
    await connectionRunner.withMysqlClient(runtime, async (conn) => {
      const db = schemaName || runtime.databaseName;
      for (const name of names) {
        const [rows] = await conn.query(
          `SELECT COLUMN_TYPE AS columnType FROM information_schema.columns
           WHERE table_schema = ? AND table_name = ? AND column_name = ?`,
          [db, tableName, name],
        );
        const columnType = rows[0]?.columnType || rows[0]?.COLUMN_TYPE;
        if (!columnType) continue;
        await conn.query(
          `ALTER TABLE ${quoteMysqlIdentifier(db)}.${quoteMysqlIdentifier(tableName)} MODIFY COLUMN ${quoteMysqlIdentifier(name)} ${columnType} NULL`,
        );
      }
    }, { database: schemaName || runtime.databaseName });
  }
}

/** 物化只按 entity_fields 建表;导出列来自源物理表,缺列时按文件类型补上以便写数 */
async function ensureFileColumnsOnTarget(runtime, schemaName, tableName, fileColumns, actualColumns) {
  const actualNames = new Set((actualColumns || []).map((c) => c.name));
  const missing = (fileColumns || []).filter((c) => c && c.name && !actualNames.has(c.name));
  if (!missing.length) return;
  if (runtime.dbType === 'postgresql') {
    await connectionRunner.withPgClient(runtime, async (client) => {
      for (const col of missing) {
        const typeSql = mapPgImportColumnType(col.dataType);
        await client.query(
          `ALTER TABLE ${quotePgIdentifier(schemaName)}.${quotePgIdentifier(tableName)} ADD COLUMN IF NOT EXISTS ${quotePgIdentifier(col.name)} ${typeSql}`,
        );
      }
    });
    return;
  }
  if (runtime.dbType === 'mysql') {
    await connectionRunner.withMysqlClient(runtime, async (conn) => {
      for (const col of missing) {
        const typeSql = mapMysqlImportColumnType(col.dataType);
        try {
          await conn.query(
            `ALTER TABLE ${quoteMysqlIdentifier(schemaName || runtime.databaseName)}.${quoteMysqlIdentifier(tableName)} ADD COLUMN ${quoteMysqlIdentifier(col.name)} ${typeSql} NULL`,
          );
        } catch (e) {
          const msg = String(e.message || e);
          if (!/duplicate column/i.test(msg)) throw e;
        }
      }
    }, { database: schemaName || runtime.databaseName });
  }
}

function buildPgValuesPlaceholders(rowCount, colCount) {
  const parts = [];
  let n = 1;
  for (let r = 0; r < rowCount; r += 1) {
    const cells = [];
    for (let c = 0; c < colCount; c += 1) {
      cells.push(`$${n}`);
      n += 1;
    }
    parts.push(`(${cells.join(', ')})`);
  }
  return parts.join(', ');
}

/** 行数据写入:overwrite = DELETE + 批量 INSERT(连接内同事务);skip = 非空即跳过 */
async function writeEntityRows(runtime, schemaName, tableName, cols, rows, strategy, colTypeByName = null) {
  if (!rows.length) return 'skipped';
  const typeMap = colTypeByName instanceof Map ? colTypeByName : new Map();
  const cell = (row, col) => normalizeCellValue(row?.[col], typeMap.get(col));
  if (runtime.dbType === 'postgresql') {
    const client = new PgClient({
      host: runtime.host, port: runtime.port, user: runtime.username,
      password: runtime.password, database: runtime.databaseName,
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      try {
        if (strategy === 'overwrite') {
          await client.query(`DELETE FROM ${quotePgIdentifier(schemaName)}.${quotePgIdentifier(tableName)}`);
        } else {
          const cnt = await client.query(`SELECT COUNT(*)::int AS count FROM ${quotePgIdentifier(schemaName)}.${quotePgIdentifier(tableName)}`);
          if (Number(cnt.rows[0]?.count || 0) > 0) {
            await client.query('ROLLBACK');
            return 'skipped';
          }
        }
        const colList = cols.map(quotePgIdentifier).join(', ');
        const chunkSize = Math.max(1, Math.floor(60000 / cols.length));
        for (let i = 0; i < rows.length; i += chunkSize) {
          const chunk = rows.slice(i, i + chunkSize);
          const valuesSql = buildPgValuesPlaceholders(chunk.length, cols.length);
          const params = chunk.flatMap((row) => cols.map((c) => cell(row, c)));
           
          await client.query(`INSERT INTO ${quotePgIdentifier(schemaName)}.${quotePgIdentifier(tableName)} (${colList}) VALUES ${valuesSql}`, params);
        }
        await client.query('COMMIT');
        return 'created';
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    } finally {
      await client.end().catch(() => {});
    }
  }
  if (runtime.dbType === 'mysql') {
    const conn = await mysql.createConnection({
      host: runtime.host, port: runtime.port || 3306, user: runtime.username,
      password: runtime.password || undefined, database: runtime.databaseName,
      multipleStatements: false,
    });
    try {
      await conn.beginTransaction();
      const fullName = `${quoteMysqlIdentifier(schemaName || runtime.databaseName)}.${quoteMysqlIdentifier(tableName)}`;
      if (strategy === 'overwrite') {
        await conn.query(`DELETE FROM ${fullName}`);
      } else {
        const [cntRows] = await conn.query(`SELECT COUNT(*) AS count FROM ${fullName}`);
        if (Number(cntRows[0]?.count || 0) > 0) {
          await conn.rollback();
          return 'skipped';
        }
      }
      const colList = cols.map(quoteMysqlIdentifier).join(', ');
      const chunkSize = Math.max(1, Math.min(500, Math.floor(60000 / cols.length)));
      for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        const valuesSql = chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ');
        const params = chunk.flatMap((row) => cols.map((c) => cell(row, c)));
         
        await conn.query(`INSERT INTO ${fullName} (${colList}) VALUES ${valuesSql}`, params);
      }
      await conn.commit();
      return 'created';
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      await conn.end().catch(() => {});
    }
  }
  throw new Error(`不支持的行数据库类型: ${runtime.dbType}`);
}

/**
 * 导入主入口。
 * @param {string} filePath 上传临时文件
 * @param {string} strategy overwrite | skip | abort
 * @param {{ createdBy?: string, safeMode?: boolean, includeEntityData?: boolean }} [options]
 *   createdBy 须为操作者 UUID,否则物化 run 记空;
 *   safeMode 显式传入时覆盖包内设置;未传时沿用包内 options.safeMode;
 *   includeEntityData 显式传入时覆盖包内设置;未传时沿用包内值,旧包缺省为 true。
 *   为 false 时跳过行数据节,不改目标业务表;
 *   forceTargetSchema 为用户确认后的本地 schema,物化与行数据都写入该 schema
 */
async function importAppFile(filePath, strategy = 'overwrite', options = {}) {
  const effectiveStrategy = STRATEGIES.includes(strategy) ? strategy : 'overwrite';
  const file = await loadAndValidateFile(filePath);
  const ctx = new ImportContext(file, effectiveStrategy, options);
  const result = { strategy: effectiveStrategy, sections: {}, warnings: [], durationMs: 0 };
  ctx.result = result;
  const startedAt = Date.now();

  // abort:先全量预检,有冲突则不写任何数据
  if (effectiveStrategy === 'abort') {
    const { previewImportFile } = require('./appPreviewService');
    const preview = await previewImportFile(filePath);
    if (preview.conflicts.length || preview.hookMultiMatch.length) {
      result.aborted = true;
      result.sections = { aborted: { status: 'skipped', counts: {}, errors: ['abort 策略:存在冲突,未写入任何数据'], notes: [] } };
      result.conflicts = preview.conflicts;
      result.hookMultiMatch = preview.hookMultiMatch;
      result.durationMs = Date.now() - startedAt;
      return result;
    }
  }

  const chainSteps = [
    ['eadaf', () => ctx.importEadafCore()],
    ['eadafUsers', () => ctx.importEadafUsers()],
    ['application', () => ctx.importApplication()],
    ['eadafApplicationRoles', () => ctx.importEadafApplicationRoles()],
    ['eadafDepartmentApplications', () => ctx.importEadafDepartmentApplications()],
    ['entities', () => ctx.importEntities()],
    ['databaseConnections', () => ctx.ensureDatabaseConnections()],
    ['materialization', () => ctx.materializeEntities()],
    ['entityData', () => ctx.importEntityData()],
    ['apiServices', () => ctx.importApiServices()],
    ['collectionPipelines', () => ctx.importCollectionPipelines()],
    ['outboundWebhooks', () => ctx.importOutboundWebhooks()],
    ['metrics', () => ctx.importMetrics()],
    ['metadata', () => ctx.importMetadata()],
    ['hooks', () => ctx.importHooks()],
    ['skills', () => ctx.importSkills()],
    ['storageBuckets', () => ctx.importStorageBuckets()],
    ['storageObjects', () => ctx.importStorageObjects()],
  ];
  // 物化/行数据/连接创建失败不挡住 API 等元数据;eadafUsers / metadata 本就可选
  const softFailSections = new Set(['eadafUsers', 'eadafApplicationRoles', 'eadafDepartmentApplications', 'databaseConnections', 'materialization', 'entityData', 'metadata', 'storageObjects']);

  for (const [name, step] of chainSteps) {
     
    const section = await step();
    if (section.status !== 'failed') continue;
    if (softFailSections.has(name)) {
      result.warnings.push(`「${name}」节失败,已继续导入后续元数据`);
      continue;
    }
    result.chainStoppedAt = name;
    result.chainError = section.errors[section.errors.length - 1] || `${name} 失败`;
    result.warnings.push('依赖链已终止;此前已提交的主库节与外部库行数据不会自动回滚');
    break;
  }

  if (file.options?.includeAi || (file.ai && Array.isArray(file.ai.providers) && file.ai.providers.length)) {
    result.warnings.push('文件含实例级 AI 目录,应用导入已忽略;请到「EADAF数据导出/导入」页迁移平台能力');
  }

  result.includeEadaf = ctx.includeEadaf;
  result.includeFiles = ctx.includeFiles;
  result.includeEntityData = ctx.includeEntityData;
  result.safeMode = ctx.safeMode;
  result.forceTargetSchema = ctx.forceTargetSchema;
  result.dataMode = ctx.dataMode;
  if (ctx.forceTargetSchema) {
    result.warnings.push(`已按确认把物理表建在 schema「${ctx.forceTargetSchema}」，行数据写入该 schema，API 与采集管道中的表限定名也改到该 schema`);
  }
  if (ctx.includeEntityData) {
    result.warnings.push('已携带业务行数据:冲突策略为覆盖更新时会清空目标表后重写');
  } else {
    result.warnings.push('未携带业务行数据:目标业务表保持不变');
  }
  if (ctx.safeMode) {
    result.warnings.push('安全模式已开启:覆盖导入时，把已发布的 API、采集管道、出站 Webhook 退回未发布');
  } else {
    result.warnings.push('安全模式已关闭:覆盖导入时保持源端发布状态');
  }
  if (!result.chainStoppedAt) {
    const failedSections = Object.entries(result.sections)
      .filter(([name, s]) => s.status === 'failed' && name !== 'eadafUsers' && name !== 'metadata')
      .map(([name]) => name);
    if (failedSections.length) {
      result.warnings.push(`以下节存在失败条目,请查看各节 errors: ${failedSections.join(', ')}`);
    }
  }
  result.durationMs = Date.now() - startedAt;
  return result;
}

module.exports = {
  importAppFile,
  STRATEGIES,
  columnsWithNulls,
  columnsFromRows,
  resolveImportSafeMode,
  resolveIncludeEntityData,
  remapHookApiServiceIds,
  deriveBusinessApiApplicationPermissions,
  ImportContext,
};
