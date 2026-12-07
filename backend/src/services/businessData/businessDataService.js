const { Op } = require('sequelize');
const {
  BizdataEntity,
  BizdataEntityField,
  BizdataEnum,
  BizdataRelation,
  BizdataSetting,
  BizdataScopeDoc,
  BizdataMaterializationEntity,
  sequelize
} = require('../../models');
const { defaultTableNameFromCode, resolveEntityTableName } = require('./entityTableName');
const { cascadeEntityCodeChange } = require('./entityCodeCascadeService');
const {
  renameMaterializedPhysicalTables,
  rollbackMaterializedPhysicalRenames,
} = require('./materializedTableRenameService');

async function assertErTableNameUnique(tableName, excludeEntityId = null, transaction = null) {
  const where = {
    entity_kind: 'er_table',
    table_name: tableName,
  };
  if (excludeEntityId) {
    where.id = { [Op.ne]: excludeEntityId };
  }
  const existing = await BizdataEntity.findOne({ where, transaction });
  if (existing) {
    throw new Error(`表名「${tableName}」已被实体「${existing.label}」（${existing.code}）使用`);
  }
}

async function assertEntityCodeUnique(code, excludeEntityId = null, transaction = null) {
  const trimmed = String(code || '').trim();
  if (!trimmed) {
    throw new Error('code 不能为空');
  }
  if (!trimmed.includes(':')) {
    throw new Error('code 须包含 Scope 层级，如 sales:order:Order');
  }
  const where = { code: trimmed };
  if (excludeEntityId) {
    where.id = { [Op.ne]: excludeEntityId };
  }
  const existing = await BizdataEntity.findOne({ where, transaction });
  if (existing) {
    throw new Error(`code「${trimmed}」已被实体「${existing.label}」使用`);
  }
  return trimmed;
}

function formatField(field) {
  const d = field.toJSON ? field.toJSON() : field;
  return {
    id: d.id,
    entityId: d.entity_id,
    fieldKey: d.field_key,
    columnInfo: d.column_info || {},
    typeormConfig: d.typeorm_config || {},
    sortOrder: d.sort_order,
    createdAt: d.created_at,
    updatedAt: d.updated_at
  };
}

/** 兼容 AI/前端多种字段写法，统一为 DB 列结构 */
function normalizeFieldInput(raw, index = 0) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`fields[${index}] 必须是对象`);
  }

  const fieldKey = String(raw.fieldKey || raw.field_key || raw.name || raw.key || '').trim();
  if (!fieldKey) {
    throw new Error(`fields[${index}] 缺少 fieldKey（也支持 name/key 别名）`);
  }

  const columnInfo = { ...(raw.columnInfo || raw.column_info || {}) };
  if (raw.label && columnInfo.label == null) {
    columnInfo.label = raw.label;
  }

  const rawTypeorm = raw.typeormConfig || raw.typeorm_config || {};
  const typeormConfig = {
    ...rawTypeorm,
    type: rawTypeorm.type || raw.type || 'varchar'
  };
  if (raw.length != null && typeormConfig.length == null) {
    typeormConfig.length = raw.length;
  }
  if (raw.nullable != null && typeormConfig.nullable == null) {
    typeormConfig.nullable = raw.nullable;
  }
  if (raw.unique != null && typeormConfig.unique == null) {
    typeormConfig.unique = raw.unique;
  }
  if (raw.primary != null && typeormConfig.primary == null) {
    typeormConfig.primary = raw.primary;
  }
  if (typeormConfig.nullable === undefined) {
    typeormConfig.nullable = true;
  }

  return {
    field_key: fieldKey,
    column_info: columnInfo,
    typeorm_config: typeormConfig,
    sort_order: raw.sortOrder ?? raw.sort_order ?? index
  };
}

function formatEntitySummary(entity, fieldCount = 0) {
  const d = entity.toJSON ? entity.toJSON() : entity;
  return {
    id: d.id,
    code: d.code,
    label: d.label,
    entityKind: d.entity_kind,
    tableName: d.table_name,
    status: d.status,
    version: d.version,
    fieldCount: Number(fieldCount) || 0,
    modelValidated: d.entity_info?.modelValidated === true,
  };
}

function formatEntity(entity, includeFields = true) {
  const d = entity.toJSON ? entity.toJSON() : entity;
  const result = {
    id: d.id,
    code: d.code,
    label: d.label,
    entityKind: d.entity_kind,
    tableName: d.table_name,
    status: d.status,
    isLocked: d.is_locked,
    version: d.version,
    entityInfo: d.entity_info || {},
    jsonSchema: d.json_schema,
    layout: d.layout,
    createdAt: d.created_at,
    updatedAt: d.updated_at
  };
  if (includeFields && d.fields) {
    result.fields = d.fields
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      .map(formatField);
  }
  return result;
}

function formatEnum(item) {
  const d = item.toJSON ? item.toJSON() : item;
  return {
    id: d.id,
    code: d.code,
    enumInfo: d.enum_info || {},
    values: d.values || {},
    items: d.items || {},
    createdAt: d.created_at,
    updatedAt: d.updated_at
  };
}

function formatRelation(rel) {
  const d = rel.toJSON ? rel.toJSON() : rel;
  const fromEntity = d.fromEntity
    ? { id: d.fromEntity.id, code: d.fromEntity.code, label: d.fromEntity.label }
    : undefined;
  const toEntity = d.toEntity
    ? { id: d.toEntity.id, code: d.toEntity.code, label: d.toEntity.label }
    : undefined;
  const fromEntityCode = fromEntity?.code;
  const toEntityCode = toEntity?.code;
  const directionSummary =
    fromEntityCode && toEntityCode
      ? `${fromEntityCode} --${d.type}--> ${toEntityCode} (name=${d.name})`
      : undefined;
  return {
    id: d.id,
    type: d.type,
    name: d.name,
    inverseName: d.inverse_name,
    fromEntityId: d.from_entity_id,
    toEntityId: d.to_entity_id,
    fromEntityCode,
    toEntityCode,
    directionSummary,
    config: d.config || {},
    joinTable: d.join_table,
    metadata: d.metadata || {},
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    fromEntity,
    toEntity
  };
}

async function resolveRelationFilterEntityId({ entityId, entityCode } = {}) {
  if (entityId) return entityId;
  if (!entityCode) return null;
  const entity = await BizdataEntity.findOne({ where: { code: String(entityCode).trim() } });
  if (!entity) {
    throw new Error(`找不到实体: ${entityCode}`);
  }
  return entity.id;
}

async function bumpEntityVersion(entityId, transaction) {
  await BizdataEntity.increment('version', { where: { id: entityId }, transaction });
}

async function bumpEntitiesVersion(entityIds, transaction) {
  const unique = [...new Set(entityIds.filter(Boolean))];
  if (!unique.length) return;
  await BizdataEntity.increment('version', { where: { id: unique }, transaction });
}

async function getFullSchema() {
  const [entities, enums, relations] = await Promise.all([
    BizdataEntity.findAll({
      include: [{ model: BizdataEntityField, as: 'fields', required: false }],
      order: [['code', 'ASC']]
    }),
    BizdataEnum.findAll({ order: [['code', 'ASC']] }),
    BizdataRelation.findAll({
      include: [
        { model: BizdataEntity, as: 'fromEntity', attributes: ['id', 'code', 'label'] },
        { model: BizdataEntity, as: 'toEntity', attributes: ['id', 'code', 'label'] }
      ],
      order: [['created_at', 'ASC']]
    })
  ]);

  return {
    entities: entities.map((e) => formatEntity(e)),
    enums: enums.map(formatEnum),
    relations: relations.map(formatRelation)
  };
}

async function listEntities({ codePrefix, entityKind, page = 1, size = 100 } = {}) {
  const where = {};
  if (codePrefix) {
    where.code = { [Op.like]: `${codePrefix}%` };
  }
  if (entityKind) {
    where.entity_kind = entityKind;
  }

  const limit = Math.min(Math.max(size, 1), 200);
  const { count, rows } = await BizdataEntity.findAndCountAll({
    where,
    include: [{ model: BizdataEntityField, as: 'fields', required: false }],
    limit,
    offset: (page - 1) * limit,
    order: [['code', 'ASC']]
  });

  return {
    total: count,
    items: rows.map((r) => formatEntity(r)),
    page,
    size: limit
  };
}

async function listEntitySummaries({ codePrefix, entityKind, page = 1, size = 500 } = {}) {
  const where = {};
  if (codePrefix) {
    where.code = { [Op.like]: `${codePrefix}%` };
  }
  if (entityKind) {
    where.entity_kind = entityKind;
  }

  const limit = Math.min(Math.max(size, 1), 500);
  const { count, rows } = await BizdataEntity.findAndCountAll({
    where,
    attributes: ['id', 'code', 'label', 'entity_kind', 'table_name', 'status', 'version', 'entity_info'],
    limit,
    offset: (page - 1) * limit,
    order: [['code', 'ASC']],
  });

  const entityIds = rows.map((r) => r.id).filter(Boolean);
  const countMap = new Map();
  if (entityIds.length) {
    const fieldCounts = await BizdataEntityField.findAll({
      attributes: [
        'entity_id',
        [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
      ],
      where: { entity_id: entityIds },
      group: ['entity_id'],
      raw: true,
    });
    fieldCounts.forEach((row) => {
      countMap.set(row.entity_id, Number(row.count) || 0);
    });
  }

  return {
    total: count,
    items: rows.map((r) => formatEntitySummary(r, countMap.get(r.id) || 0)),
    page,
    size: limit,
  };
}

async function getEntityById(id) {
  const entity = await BizdataEntity.findByPk(id, {
    include: [{ model: BizdataEntityField, as: 'fields', required: false }]
  });
  if (!entity) return null;
  return formatEntity(entity);
}

function requireExistsCode(code) {
  const trimmed = String(code || '').trim();
  if (!trimmed) {
    throw Object.assign(new Error('code 不能为空'), { status: 400 });
  }
  return trimmed;
}

/** 按精确 code 判断实体是否存在（AI 自动新建前的准备） */
async function existsEntityByCode(code) {
  const trimmed = requireExistsCode(code);
  const entity = await BizdataEntity.findOne({
    where: { code: trimmed },
    attributes: ['id', 'code', 'label', 'entity_kind', 'table_name', 'status', 'version', 'entity_info'],
  });
  if (!entity) return { exists: false, item: null };
  const fieldCount = await BizdataEntityField.count({ where: { entity_id: entity.id } });
  return { exists: true, item: formatEntitySummary(entity, fieldCount) };
}

/** 按精确 code 判断枚举是否存在（AI 自动新建前的准备） */
async function existsEnumByCode(code) {
  const trimmed = requireExistsCode(code);
  const row = await BizdataEnum.findOne({ where: { code: trimmed } });
  if (!row) return { exists: false, item: null };
  return { exists: true, item: formatEnum(row) };
}

/** 按精确 code 判断 Scope 前缀是否已有实体（Scope 由实体 code 推导，无独立表） */
async function existsScopeByCode(code) {
  const trimmed = requireExistsCode(code);
  const entityCount = await BizdataEntity.count({
    where: { code: { [Op.like]: `${trimmed}:%` } },
  });
  const exists = entityCount > 0;
  return {
    exists,
    item: exists ? { code: trimmed, name: trimmed.split(':').pop() } : null,
    entityCount,
  };
}

async function createEntity(payload) {
  const { code, label, entityKind = 'er_table', tableName, status = 'enabled', entityInfo = {}, jsonSchema } = payload;
  if (!code || !label) {
    throw new Error('code 和 label 为必填项');
  }

  const trimmedCode = code.trim();
  await assertEntityCodeUnique(trimmedCode);
  let resolvedTableName = null;
  if (entityKind === 'er_table') {
    resolvedTableName = resolveEntityTableName(trimmedCode, tableName);
    await assertErTableNameUnique(resolvedTableName);
  }

  const entity = await BizdataEntity.create({
    code: trimmedCode,
    label: label.trim(),
    entity_kind: entityKind,
    table_name: resolvedTableName,
    status,
    entity_info: {
      ...entityInfo,
      code: trimmedCode,
      label: label.trim(),
      modelValidated: false,
    },
    json_schema: jsonSchema || null,
    version: 1
  });

  return getEntityById(entity.id);
}

function resolveNextTableName(entity, payload, nextCode, codeChanged) {
  const oldDefaultTable = defaultTableNameFromCode(entity.code);
  const tableWasDerivedFromCode = !entity.table_name || entity.table_name === oldDefaultTable;
  let nextTableName = entity.table_name;

  if (payload.tableName !== undefined) {
    if (entity.entity_kind === 'er_table') {
      nextTableName = resolveEntityTableName(nextCode, payload.tableName);
    } else {
      nextTableName = payload.tableName || null;
    }
  } else if (codeChanged && entity.entity_kind === 'er_table' && tableWasDerivedFromCode) {
    nextTableName = defaultTableNameFromCode(nextCode);
  }
  return nextTableName;
}

/**
 * 人工确认模型 AI 检验通过（离线 / 无法跑 AI 检验时的兜底）。
 *
 * 只改 entity_info.modelValidated，**不 bump version**：检验不是结构变更，
 * 不应该把已物化的实体标成 stale 要求重新物化。
 * 传 entityCode 只改一个实体；传 scopeCode 改该域下所有 er 实体。
 */
async function confirmEntitiesModelValidation({ scopeCode, entityCode, validated = true } = {}) {
  const targetCode = String(entityCode || '').trim();
  const scopePrefix = String(scopeCode || '').trim().replace(/:+$/, '');
  if (!targetCode && !scopePrefix) {
    throw new Error('须传 scopeCode 或 entityCode');
  }

  const where = { entity_kind: 'er_table' };
  if (targetCode) {
    where.code = targetCode;
  } else {
    where.code = { [Op.like]: `${scopePrefix}:%` };
  }

  const rows = await BizdataEntity.findAll({ where });
  const codes = [];
  if (!rows.length) return { updated: 0, codes };

  const nowIso = new Date().toISOString();
  await sequelize.transaction(async (transaction) => {
    for (const row of rows) {
      const info = { ...(row.entity_info || {}) };
      if (validated) {
        info.modelValidated = true;
        info.modelValidatedAt = nowIso;
        info.modelValidatedManually = true;
      } else {
        info.modelValidated = false;
        delete info.modelValidatedAt;
        delete info.modelValidatedManually;
      }
      await row.update({ entity_info: info }, { transaction });
      codes.push(row.code);
    }
  });

  return { updated: codes.length, codes };
}

async function updateEntity(id, payload) {  const previewEntity = await BizdataEntity.findByPk(id);
  if (!previewEntity) return null;

  const previewNextCode = payload.code !== undefined
    ? String(payload.code).trim()
    : previewEntity.code;
  const previewCodeChanged = payload.code !== undefined && previewNextCode !== previewEntity.code;
  const previewNextTableName = resolveNextTableName(
    previewEntity,
    payload,
    previewNextCode,
    previewCodeChanged,
  );
  const tableNameChanged = previewEntity.entity_kind === 'er_table'
    && previewNextTableName
    && previewEntity.table_name
    && previewNextTableName !== previewEntity.table_name;

  let physicalRenameResult = null;
  if (tableNameChanged) {
    physicalRenameResult = await renameMaterializedPhysicalTables({
      entityId: id,
      oldTableName: previewEntity.table_name,
      newTableName: previewNextTableName,
    });
  }

  try {
    return await sequelize.transaction(async (transaction) => {
      const entity = await BizdataEntity.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!entity) return null;
      if (entity.is_locked) {
        const definedKeys = Object.keys(payload).filter((k) => payload[k] !== undefined);
        const onlyLockToggle = definedKeys.length === 1 && definedKeys[0] === 'isLocked';
        if (!onlyLockToggle) {
          throw new Error('实体已锁定，无法修改');
        }
      }

      const updates = {};
      let nextCode = entity.code;
      let trimmedCode = entity.code;

      if (payload.code !== undefined) {
        trimmedCode = await assertEntityCodeUnique(payload.code, id, transaction);
        if (trimmedCode !== entity.code) {
          updates.code = trimmedCode;
          nextCode = trimmedCode;
          const currentInfo = entity.entity_info || {};
          updates.entity_info = {
            ...currentInfo,
            code: trimmedCode,
            modelValidated: false,
          };
        }
      }

      if (payload.label !== undefined) updates.label = payload.label;
      if (payload.entityKind !== undefined) updates.entity_kind = payload.entityKind;

      const codeChanged = updates.code !== undefined;
      let nextTableName = resolveNextTableName(entity, payload, nextCode, codeChanged);

      if (payload.tableName !== undefined) {
        if (entity.entity_kind === 'er_table') {
          await assertErTableNameUnique(nextTableName, id, transaction);
          updates.table_name = nextTableName;
        } else {
          updates.table_name = nextTableName;
        }
      } else if (codeChanged && entity.entity_kind === 'er_table') {
        const oldDefaultTable = defaultTableNameFromCode(entity.code);
        const tableWasDerivedFromCode = !entity.table_name || entity.table_name === oldDefaultTable;
        if (tableWasDerivedFromCode) {
          await assertErTableNameUnique(nextTableName, id, transaction);
          updates.table_name = nextTableName;
        }
      }

      if (payload.status !== undefined) updates.status = payload.status;
      if (payload.isLocked !== undefined) updates.is_locked = payload.isLocked;
      if (payload.entityInfo !== undefined) {
        updates.entity_info = {
          ...(updates.entity_info || entity.entity_info || {}),
          ...payload.entityInfo,
        };
      }
      if (payload.jsonSchema !== undefined) updates.json_schema = payload.jsonSchema;
      if (payload.layout !== undefined) updates.layout = payload.layout;

      const effectiveTableNameChanged = entity.entity_kind === 'er_table'
        && nextTableName
        && entity.table_name
        && nextTableName !== entity.table_name;

      if (codeChanged) {
        await cascadeEntityCodeChange({
          entityId: id,
          oldCode: entity.code,
          newCode: trimmedCode,
          oldTableName: entity.table_name,
          newTableName: nextTableName,
          transaction,
        });
      } else if (effectiveTableNameChanged) {
        await BizdataMaterializationEntity.update(
          { table_name: nextTableName },
          { where: { entity_id: id }, transaction },
        );
      }

      if (Object.keys(updates).length) {
        updates.version = entity.version + 1;
        await entity.update(updates, { transaction });
      }

      return getEntityById(id);
    });
  } catch (err) {
    if (physicalRenameResult?.renamed?.length) {
      await rollbackMaterializedPhysicalRenames(physicalRenameResult);
    }
    throw err;
  }
}

async function deleteEntity(id) {
  const entity = await BizdataEntity.findByPk(id);
  if (!entity) return false;
  if (entity.is_locked) {
    throw new Error('实体已锁定，无法删除');
  }
  await entity.destroy();
  return true;
}

async function upsertEntityFields(entityId, fields = []) {
  const entity = await BizdataEntity.findByPk(entityId);
  if (!entity) return null;
  if (entity.is_locked) {
    throw new Error('实体已锁定，无法修改字段');
  }

  const transaction = await sequelize.transaction();
  try {
    const normalized = fields.map((f, index) => normalizeFieldInput(f, index));
    const fieldKeys = normalized.map((f) => f.field_key);
    const duplicated = fieldKeys.find((key, index) => fieldKeys.indexOf(key) !== index);
    if (duplicated) {
      throw new Error(`字段 key 重复: ${duplicated}`);
    }

    await BizdataEntityField.destroy({ where: { entity_id: entityId }, transaction });

    if (normalized.length) {
      await BizdataEntityField.bulkCreate(
        normalized.map((f) => ({
          entity_id: entityId,
          field_key: f.field_key,
          column_info: f.column_info,
          typeorm_config: f.typeorm_config,
          sort_order: f.sort_order
        })),
        { transaction }
      );
    }

    await entity.update({ version: entity.version + 1 }, { transaction });
    await transaction.commit();
  } catch (err) {
    await transaction.rollback();
    throw err;
  }

  return getEntityById(entityId);
}

async function listEnums({ page = 1, size = 100 } = {}) {
  const limit = Math.min(Math.max(size, 1), 200);
  const { count, rows } = await BizdataEnum.findAndCountAll({
    limit,
    offset: (page - 1) * limit,
    order: [['code', 'ASC']]
  });
  return { total: count, items: rows.map(formatEnum), page, size: limit };
}

/** values ↔ items 互相同步：一侧为空时从另一侧补齐，保证 UI（读 items）与 AI（常写 values）一致 */
function normalizeEnumValuesAndItems(values = {}, items = {}) {
  const safeValues = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  const safeItems = items && typeof items === 'object' && !Array.isArray(items) ? items : {};
  const valueKeys = Object.keys(safeValues);
  const itemKeys = Object.keys(safeItems);

  if (valueKeys.length && !itemKeys.length) {
    const nextItems = {};
    valueKeys.forEach((key, index) => {
      const raw = safeValues[key];
      nextItems[key] = {
        label: typeof raw === 'string' && raw ? raw : key,
        sort: index + 1,
      };
    });
    return { values: { ...safeValues }, items: nextItems };
  }

  if (itemKeys.length && !valueKeys.length) {
    const nextValues = {};
    itemKeys.forEach((key) => {
      nextValues[key] = key;
    });
    return { values: nextValues, items: { ...safeItems } };
  }

  return { values: { ...safeValues }, items: { ...safeItems } };
}

async function createEnum(payload) {
  const { code, enumInfo = {} } = payload;
  if (!code) throw new Error('code 为必填项');
  const { values, items } = normalizeEnumValuesAndItems(payload.values || {}, payload.items || {});
  const item = await BizdataEnum.create({
    code: code.trim(),
    enum_info: enumInfo,
    values,
    items
  });
  return formatEnum(item);
}

async function updateEnum(id, payload) {
  const item = await BizdataEnum.findByPk(id);
  if (!item) return null;
  const current = item.toJSON ? item.toJSON() : item;
  const updates = {};
  if (payload.enumInfo !== undefined) updates.enum_info = payload.enumInfo;
  if (payload.values !== undefined || payload.items !== undefined) {
    const nextValues = payload.values !== undefined ? payload.values : (current.values || {});
    const nextItems = payload.items !== undefined ? payload.items : (current.items || {});
    const normalized = normalizeEnumValuesAndItems(nextValues || {}, nextItems || {});
    updates.values = normalized.values;
    updates.items = normalized.items;
  }
  await item.update(updates);
  return formatEnum(item);
}

async function deleteEnum(id) {
  const item = await BizdataEnum.findByPk(id);
  if (!item) return false;
  await item.destroy();
  return true;
}

async function listRelations({ entityId, entityCode } = {}) {
  const filterEntityId = await resolveRelationFilterEntityId({ entityId, entityCode });
  const where = filterEntityId
    ? {
        [Op.or]: [
          { from_entity_id: filterEntityId },
          { to_entity_id: filterEntityId },
        ],
      }
    : undefined;
  const rows = await BizdataRelation.findAll({
    where,
    include: [
      { model: BizdataEntity, as: 'fromEntity', attributes: ['id', 'code', 'label'] },
      { model: BizdataEntity, as: 'toEntity', attributes: ['id', 'code', 'label'] }
    ],
    order: [['created_at', 'ASC']]
  });
  return rows.map(formatRelation);
}

async function createRelation(payload) {
  const { type, name, inverseName, fromEntityId, toEntityId, config = {}, joinTable, metadata = {} } = payload;
  if (!type || !name || !fromEntityId || !toEntityId) {
    throw new Error('type, name, fromEntityId, toEntityId 为必填项');
  }

  const existingByName = await BizdataRelation.findOne({
    where: { from_entity_id: fromEntityId, name: String(name) },
    include: [
      { model: BizdataEntity, as: 'fromEntity', attributes: ['id', 'code', 'label'] },
      { model: BizdataEntity, as: 'toEntity', attributes: ['id', 'code', 'label'] }
    ]
  });
  if (existingByName) {
    const fromCode = existingByName.fromEntity?.code || fromEntityId;
    const toCode = existingByName.toEntity?.code || existingByName.to_entity_id;
    throw new Error(
      `关系名 '${name}' 已存在于实体 ${fromCode}（→ ${toCode}，type=${existingByName.type}）。` +
        `同一 from 实体内 name 须唯一；若要加的是另一条边请换 name，若边已存在请勿重复添加`
    );
  }

  const existingEdge = await BizdataRelation.findOne({
    where: {
      from_entity_id: fromEntityId,
      to_entity_id: toEntityId,
      type: String(type),
    },
    include: [
      { model: BizdataEntity, as: 'fromEntity', attributes: ['id', 'code', 'label'] },
      { model: BizdataEntity, as: 'toEntity', attributes: ['id', 'code', 'label'] }
    ]
  });
  if (existingEdge) {
    const fromCode = existingEdge.fromEntity?.code || fromEntityId;
    const toCode = existingEdge.toEntity?.code || toEntityId;
    throw new Error(
      `关系已存在：${fromCode} --${existingEdge.type}--> ${toCode}（name=${existingEdge.name}）。` +
        `请勿用不同 name 重复添加同一条边`
    );
  }

  const transaction = await sequelize.transaction();
  try {
    const rel = await BizdataRelation.create({
      type,
      name,
      inverse_name: inverseName,
      from_entity_id: fromEntityId,
      to_entity_id: toEntityId,
      config,
      join_table: joinTable,
      metadata
    }, { transaction });

    await bumpEntitiesVersion([fromEntityId, toEntityId], transaction);
    await transaction.commit();
    const full = await BizdataRelation.findByPk(rel.id, {
      include: [
        { model: BizdataEntity, as: 'fromEntity', attributes: ['id', 'code', 'label'] },
        { model: BizdataEntity, as: 'toEntity', attributes: ['id', 'code', 'label'] }
      ]
    });
    return formatRelation(full);
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
}

async function updateRelation(id, payload) {
  const rel = await BizdataRelation.findByPk(id);
  if (!rel) return null;

  const transaction = await sequelize.transaction();
  try {
    const updates = {};
    if (payload.type !== undefined) updates.type = payload.type;
    if (payload.name !== undefined) updates.name = payload.name;
    if (payload.inverseName !== undefined) updates.inverse_name = payload.inverseName;
    if (payload.config !== undefined) updates.config = payload.config;
    if (payload.joinTable !== undefined) updates.join_table = payload.joinTable;
    if (payload.metadata !== undefined) updates.metadata = payload.metadata;

    const entityIds = [rel.from_entity_id, rel.to_entity_id];
    if (payload.fromEntityId !== undefined) {
      updates.from_entity_id = payload.fromEntityId;
      entityIds.push(payload.fromEntityId);
    }
    if (payload.toEntityId !== undefined) {
      updates.to_entity_id = payload.toEntityId;
      entityIds.push(payload.toEntityId);
    }

    await rel.update(updates, { transaction });
    await bumpEntitiesVersion(entityIds, transaction);
    await transaction.commit();

    const full = await BizdataRelation.findByPk(id, {
      include: [
        { model: BizdataEntity, as: 'fromEntity', attributes: ['id', 'code', 'label'] },
        { model: BizdataEntity, as: 'toEntity', attributes: ['id', 'code', 'label'] }
      ]
    });
    return formatRelation(full);
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
}

async function deleteRelation(id) {
  const rel = await BizdataRelation.findByPk(id);
  if (!rel) return false;

  const transaction = await sequelize.transaction();
  try {
    const entityIds = [rel.from_entity_id, rel.to_entity_id];
    await rel.destroy({ transaction });
    await bumpEntitiesVersion(entityIds, transaction);
    await transaction.commit();
    return true;
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
}

async function getDefaultMaterializationSchema() {
  const setting = await BizdataSetting.findOne({ where: { key: 'default_materialization_schema' } });
  if (!setting) return 'bizdata_mat';
  const val = setting.value;
  return typeof val === 'string' ? val : (val?.schema || 'bizdata_mat');
}

async function listScopes() {
  const { buildScopeTreeFromEntityCodes, flattenScopeTree } = require('./bizdataScopeUtils');
  const entities = await BizdataEntity.findAll({
    attributes: ['code', 'label'],
    order: [['code', 'ASC']],
  });
  const tree = buildScopeTreeFromEntityCodes(entities.map((e) => e.toJSON()));
  return {
    tree,
    items: flattenScopeTree(tree),
  };
}

function formatScopeDoc(row) {
  if (!row) {
    return null;
  }
  const plain = typeof row.toJSON === 'function' ? row.toJSON() : row;
  const contentMarkdown = plain.contentMarkdown ?? plain.content_markdown ?? '';
  return {
    code: plain.code,
    contentMarkdown,
    hasContent: String(contentMarkdown).trim().length > 0,
    createdAt: plain.createdAt ?? plain.created_at,
    updatedAt: plain.updatedAt ?? plain.updated_at,
  };
}

/** 返回 scopeCode 自身及祖先路径（含自身），如 IPS:bom → ['IPS', 'IPS:bom'] */
function buildScopeAncestorCodes(scopeCode) {
  const trimmed = String(scopeCode || '').trim();
  if (!trimmed) return [];
  const parts = trimmed.split(':').filter(Boolean);
  const codes = [];
  for (let i = 0; i < parts.length; i += 1) {
    codes.push(parts.slice(0, i + 1).join(':'));
  }
  return codes;
}

async function listScopeDocs({ codes } = {}) {
  const where = {};
  if (Array.isArray(codes) && codes.length) {
    where.code = { [Op.in]: codes.map((c) => String(c).trim()).filter(Boolean) };
  }
  const rows = await BizdataScopeDoc.findAll({
    where,
    order: [['code', 'ASC']],
  });
  return rows
    .map(formatScopeDoc)
    .filter((item) => item && item.hasContent)
    .map(({ code, updatedAt, hasContent }) => ({ code, updatedAt, hasContent }));
}

async function getScopeDoc(code) {
  const scopeCode = String(code || '').trim();
  if (!scopeCode) {
    throw new Error('code 不能为空');
  }
  const row = await BizdataScopeDoc.findByPk(scopeCode);
  if (!row) {
    return {
      code: scopeCode,
      contentMarkdown: '',
      hasContent: false,
      createdAt: null,
      updatedAt: null,
    };
  }
  return formatScopeDoc(row);
}

async function getScopeDocWithAncestors(code) {
  const scopeCode = String(code || '').trim();
  if (!scopeCode) {
    throw new Error('code 不能为空');
  }
  const ancestorCodes = buildScopeAncestorCodes(scopeCode);
  const rows = await BizdataScopeDoc.findAll({
    where: { code: { [Op.in]: ancestorCodes } },
  });
  const byCode = new Map(rows.map((r) => [r.code, formatScopeDoc(r)]));
  const self = byCode.get(scopeCode) || {
    code: scopeCode,
    contentMarkdown: '',
    hasContent: false,
    createdAt: null,
    updatedAt: null,
  };
  const ancestors = ancestorCodes
    .filter((c) => c !== scopeCode)
    .map((c) => byCode.get(c))
    .filter((doc) => doc && doc.hasContent);
  return {
    code: scopeCode,
    contentMarkdown: self.contentMarkdown || '',
    hasContent: Boolean(self.hasContent),
    updatedAt: self.updatedAt || null,
    ancestors,
  };
}

async function upsertScopeDoc(code, contentMarkdown) {
  const scopeCode = String(code || '').trim();
  if (!scopeCode) {
    throw new Error('code 不能为空');
  }
  const markdown = contentMarkdown == null ? '' : String(contentMarkdown);
  const trimmed = markdown.trim();

  if (!trimmed) {
    await BizdataScopeDoc.destroy({ where: { code: scopeCode } });
    return {
      code: scopeCode,
      contentMarkdown: '',
      hasContent: false,
      createdAt: null,
      updatedAt: null,
      deleted: true,
    };
  }

  const [row] = await BizdataScopeDoc.upsert({
    code: scopeCode,
    contentMarkdown: markdown,
  });
  const formatted = formatScopeDoc(row) || (await getScopeDoc(scopeCode));
  return { ...formatted, deleted: false };
}

module.exports = {
  formatEntity,
  formatField,
  formatEnum,
  formatRelation,
  getFullSchema,
  listEntities,
  listEntitySummaries,
  getEntityById,
  existsEntityByCode,
  existsEnumByCode,
  existsScopeByCode,
  createEntity,
  updateEntity,
  confirmEntitiesModelValidation,
  deleteEntity,
  upsertEntityFields,
  listEnums,
  createEnum,
  updateEnum,
  deleteEnum,
  listRelations,
  createRelation,
  updateRelation,
  deleteRelation,
  getDefaultMaterializationSchema,
  listScopes,
  listScopeDocs,
  getScopeDoc,
  getScopeDocWithAncestors,
  upsertScopeDoc,
};
