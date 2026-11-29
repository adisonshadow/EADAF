'use strict';

/**
 * 可选的高级写入校验（默认关闭）。
 *
 * 只作用于「网关实体写」（create / updateOne 直写实体表），
 * 不影响自定义 SQL / TypeScript Handler，也不改变现有默认行为。
 *
 * 开关存在 system_features.writeValidationMode：
 *   off    默认，不校验
 *   warn   只记录告警，写入照常
 *   reject 拒绝非法写入，返回 400 + validationErrors
 *
 * 校验内容：必填（create）、类型、varchar 长度、枚举（columnInfo.enumConfig.enumCode）。
 */

const logger = require('../../utils/logger');

const MODES = ['off', 'warn', 'reject'];

function normalizeWriteValidationMode(value, fallback = 'off') {
  const mode = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return MODES.includes(mode) ? mode : fallback;
}

function fieldKeyOf(field) {
  return field?.fieldKey || field?.field_key || null;
}

function typeormOf(field) {
  return field?.typeormConfig || field?.typeorm_config || {};
}

function readEnumCode(field) {
  const columnInfo = field?.columnInfo || field?.column_info || {};
  return columnInfo.enumConfig?.enumCode
    || columnInfo.enum_config?.enum_code
    || columnInfo.enumCode
    || columnInfo.enum_code
    || null;
}

function hasDefault(field, typeorm) {
  const columnInfo = field?.columnInfo || field?.column_info || {};
  return typeorm.primary === true
    || typeorm.autoGenerate === true
    || typeorm.defaultValue !== undefined
    || typeorm.default !== undefined
    || columnInfo.defaultValue !== undefined
    || columnInfo.default !== undefined;
}

function typeOf(typeorm) {
  return String(typeorm.type || 'varchar').toLowerCase();
}

function checkType(type, value) {
  if (type.includes('int') || type === 'bigint' || type === 'smallint') {
    return Number.isInteger(value) ? null : '应为整数';
  }
  if (type.includes('numeric') || type.includes('decimal') || type.includes('float') || type.includes('double') || type === 'real') {
    return typeof value === 'number' && Number.isFinite(value) ? null : '应为数字';
  }
  if (type.includes('bool')) {
    return typeof value === 'boolean' ? null : '应为 true/false';
  }
  if (type.includes('date') || type.includes('time')) {
    return (typeof value === 'string' && value.trim()) || value instanceof Date ? null : '应为日期字符串';
  }
  if (type.includes('json')) {
    return typeof value === 'string' || (typeof value === 'object' && value !== null) ? null : '应为 JSON 对象或字符串';
  }
  // varchar / char / text / uuid / enum 等按字符串处理
  return typeof value === 'string' ? null : '应为字符串';
}

function collectEnumValues(enumRecord) {
  if (!enumRecord) return [];
  const source = { ...(enumRecord.items || {}), ...(enumRecord.values || {}) };
  return Object.keys(source);
}

/**
 * @param {object} opts
 * @param {object|null} opts.entity  实体（含 fields）
 * @param {Map|null} opts.enumMap    枚举 code → { items, values }
 * @param {object} opts.body         写入字段
 * @param {'create'|'updateOne'} opts.operation
 * @param {string} opts.mode         off / warn / reject
 * @returns {{ errors: Array<{field: string, message: string}>, warnings: Array<{field: string, message: string}> }}
 */
function validateEntityWrite({ entity, enumMap, body, operation, mode }) {
  const normalizedMode = normalizeWriteValidationMode(mode);
  if (normalizedMode === 'off' || !entity || !body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: [], warnings: [] };
  }

  const isCreate = operation === 'create' || operation === 'insertOne';
  const fields = Array.isArray(entity.fields) ? entity.fields : [];
  const byKey = new Map(fields.map((f) => [fieldKeyOf(f), f]).filter(([key]) => key));
  const errors = [];
  const warnings = [];
  const report = (field, message) => {
    (normalizedMode === 'reject' ? errors : warnings).push({ field, message });
  };

  for (const [key, value] of Object.entries(body)) {
    const field = byKey.get(key);
    if (!field) continue; // 未建模字段由 normalizeWriteBody 负责
    const typeorm = typeormOf(field);
    const type = typeOf(typeorm);

    if (value === null || value === undefined) {
      if (typeorm.nullable === false) report(key, '不能为空');
      continue;
    }

    const typeError = checkType(type, value);
    if (typeError) {
      report(key, typeError);
      continue;
    }

    if (typeof value === 'string' && typeorm.length && value.length > Number(typeorm.length)) {
      report(key, `长度 ${value.length} 超过上限 ${typeorm.length}`);
    }

    const enumCode = readEnumCode(field);
    const enumRecord = enumCode && enumMap?.get?.(String(enumCode));
    const enumValues = collectEnumValues(enumRecord);
    if (enumValues.length && !enumValues.includes(String(value))) {
      report(key, `不在枚举 ${enumCode} 内（允许：${enumValues.join(' / ')}）`);
    }
  }

  if (isCreate) {
    for (const field of fields) {
      const key = fieldKeyOf(field);
      if (!key || ['id', 'created_at', 'createdAt', 'updated_at', 'updatedAt'].includes(key)) continue;
      const typeorm = typeormOf(field);
      if (typeorm.nullable === false && !hasDefault(field, typeorm) && !(key in body)) {
        report(key, '必填字段缺失');
      }
    }
  }

  return { errors, warnings };
}

function formatErrors(errors) {
  return errors
    .slice(0, 8)
    .map((e) => `${e.field}: ${e.message}`)
    .join('；');
}

/**
 * 校验并按模式处理：reject 抛 400（带 validationErrors）；warn 只记日志。
 */
function assertEntityWrite({ entity, enumMap, body, operation, mode }) {
  const normalizedMode = normalizeWriteValidationMode(mode);
  if (normalizedMode === 'off') return;

  const { errors, warnings } = validateEntityWrite({
    entity,
    enumMap,
    body,
    operation,
    mode: normalizedMode,
  });

  if (warnings.length) {
    logger.warn('[write-validation] 写入校验告警', {
      mode: normalizedMode,
      operation,
      entity: entity?.code,
      warnings,
    });
  }
  if (errors.length) {
    throw Object.assign(
      new Error(`写入校验未通过：${formatErrors(errors)}`),
      {
        status: 400,
        validationErrors: errors,
      },
    );
  }
}

module.exports = {
  MODES,
  normalizeWriteValidationMode,
  validateEntityWrite,
  assertEntityWrite,
};
