function mapSqlType(typeormConfig = {}, columnInfo = {}) {
  const extendType = (columnInfo.extendType || '').toLowerCase();
  if (extendType === 'adb-guid-id') return 'UUID';
  if (extendType === 'adb-snowflake-id' || extendType === 'adb-auto-increment-id') return 'BIGINT';
  if (extendType === 'adb-enum') return 'VARCHAR(64)';
  if (extendType === 'adb-media') return 'VARCHAR(512)';

  const type = (typeormConfig.type || 'varchar').toLowerCase();
  const length = typeormConfig.length;
  const precision = typeormConfig.precision;
  const scale = typeormConfig.scale;

  switch (type) {
    case 'int':
    case 'integer':
      return 'INTEGER';
    case 'bigint':
      return 'BIGINT';
    case 'boolean':
    case 'bool':
      return 'BOOLEAN';
    case 'text':
      return 'TEXT';
    case 'json':
    case 'jsonb':
      return 'JSONB';
    case 'decimal':
    case 'numeric':
      return precision ? `NUMERIC(${precision}${scale != null ? `,${scale}` : ''})` : 'NUMERIC';
    case 'timestamp':
    case 'timestamptz':
      return 'TIMESTAMPTZ';
    case 'uuid':
      return 'UUID';
    case 'varchar':
    case 'string':
    default:
      return length ? `VARCHAR(${length})` : 'VARCHAR(255)';
  }
}

function generateColumnDef(field) {
  const cfg = field.typeormConfig || field.typeorm_config || {};
  const colInfo = field.columnInfo || field.column_info || {};
  const parts = [`"${field.fieldKey || field.field_key}"`, mapSqlType(cfg, colInfo)];

  if (cfg.primary || colInfo.extendType?.includes('id')) {
    parts.push('PRIMARY KEY');
  }
  if (cfg.unique) parts.push('UNIQUE');
  if (cfg.nullable === false) parts.push('NOT NULL');
  if (cfg.default !== undefined && cfg.default !== null) {
    const def = typeof cfg.default === 'string' ? `'${cfg.default.replace(/'/g, "''")}'` : cfg.default;
    parts.push(`DEFAULT ${def}`);
  }
  return parts.join(' ');
}

function getFieldKey(field) {
  return field.fieldKey || field.field_key;
}

function hasField(fields, key) {
  return fields.some((f) => getFieldKey(f) === key);
}

const { resolveEntityTableName } = require('../../entityTableName');

/** PostgreSQL 标识符上限 */
const MAX_IDENT_LEN = 63;
const SUPPORTED_INDEX_TYPES = new Set(['btree', 'hash', 'gin', 'gist']);

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function clampIndexName(name) {
  const value = String(name || '').trim();
  return value.length > MAX_IDENT_LEN ? value.slice(0, MAX_IDENT_LEN) : value;
}

/**
 * 由实体 layout.indexes 生成索引 DDL。
 *
 * 物化只发 CREATE TABLE / ADD COLUMN 的话，模型里声明的索引（主键/外键/唯一/常用查询）
 * 永远落不到物理库，图谱、校验器与真实表就对不上。这里把索引也纳入 DDL，
 * 用 IF NOT EXISTS 保证重复物化幂等，并跳过字段已不存在的索引。
 */
function generateIndexDDL(entity, targetSchema) {
  const tableName = resolveEntityTableName(entity.code, entity.tableName || entity.table_name);
  const fieldKeys = new Set((entity.fields || []).map(getFieldKey));
  const indexes = Array.isArray(entity.layout?.indexes) ? entity.layout.indexes : [];
  const seen = new Set();
  const statements = [];

  indexes.forEach((index) => {
    const name = clampIndexName(index?.name);
    if (!name || seen.has(name)) return;
    const columns = (Array.isArray(index?.fields) ? index.fields : [])
      .map((key) => String(key))
      .filter((key) => fieldKeys.has(key));
    if (!columns.length) return;

    seen.add(name);
    const rawType = String(index?.type || 'btree').toLowerCase();
    const using = SUPPORTED_INDEX_TYPES.has(rawType) ? rawType : 'btree';
    const unique = index?.unique === true ? 'UNIQUE ' : '';
    statements.push(
      `CREATE ${unique}INDEX IF NOT EXISTS ${quoteIdent(name)} `
      + `ON ${quoteIdent(targetSchema)}.${quoteIdent(tableName)} `
      + `USING ${using} (${columns.map(quoteIdent).join(', ')});`
    );
  });

  return statements;
}

function generateEntityDDL(entity, targetSchema) {
  const tableName = resolveEntityTableName(entity.code, entity.tableName || entity.table_name);
  const fields = entity.fields || [];
  const lines = fields.length
    ? fields.map((f) => `  ${generateColumnDef(f)}`)
    : ['  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid()'];

  const hasPk = fields.some((f) => {
    const cfg = f.typeormConfig || f.typeorm_config || {};
    return cfg.primary;
  });
  if (!hasPk && !hasField(fields, 'id')) {
    lines.unshift('  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid()');
  }

  if (!hasField(fields, 'created_at')) {
    lines.push('  "created_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP');
  }
  if (!hasField(fields, 'updated_at')) {
    lines.push('  "updated_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP');
  }

  return `CREATE TABLE IF NOT EXISTS "${targetSchema}"."${tableName}" (\n${lines.join(',\n')}\n);`;
}

function generateAddMissingColumnsSql(entity, targetSchema) {
  const tableName = resolveEntityTableName(entity.code, entity.tableName || entity.table_name);
  const fields = entity.fields || [];
  return fields
    .map((f) => {
      const cfg = f.typeormConfig || f.typeorm_config || {};
      const colInfo = f.columnInfo || f.column_info || {};
      const type = mapSqlType(cfg, colInfo);
      return `ALTER TABLE "${targetSchema}"."${tableName}" ADD COLUMN IF NOT EXISTS "${getFieldKey(f)}" ${type};`;
    })
    .join('\n');
}

function buildPreviewSql(entities, targetSchema) {
  const sqlParts = [`CREATE SCHEMA IF NOT EXISTS "${targetSchema}";`];
  entities.forEach((entity) => {
    sqlParts.push(generateEntityDDL(entity, targetSchema));
    const alters = generateAddMissingColumnsSql(entity, targetSchema);
    if (alters) sqlParts.push(alters);
    const indexes = generateIndexDDL(entity, targetSchema);
    if (indexes.length) sqlParts.push(indexes.join('\n'));
  });
  return sqlParts.join('\n\n');
}

function splitStatements(sql) {
  return sql.split(';').map((s) => s.trim()).filter(Boolean);
}

function shouldSkipStatement(stmt) {
  return stmt.startsWith('CREATE SCHEMA');
}

module.exports = {
  dbType: 'postgresql',
  mapSqlType,
  generateEntityDDL,
  generateAddMissingColumnsSql,
  generateIndexDDL,
  buildPreviewSql,
  splitStatements,
  shouldSkipStatement
};
