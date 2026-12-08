/**
 * 请求参数结构（设计期 TS interface）的纯生成逻辑。
 *
 * 与 `buildRequestParameterInterface.ts` 分开的原因：
 * - 这里不 import 任何 API / 浏览器模块，可直接用 `node --import tsx` 跑回归
 *   （前端 verify 的约定：`*Logic.ts` 纯函数 + `*.verify.ts` 断言）；
 * - 页面 Tool 与 verify 共用同一份生成器，避免两套模板漂移。
 */

const SKIP_BODY_KEYS = new Set([
  'id',
  'created_at',
  'updated_at',
  'createdAt',
  'updatedAt',
  'deleted_at',
  'deletedAt',
]);

function fieldTsType(field: API.BusinessDataField): string {
  const columnInfo = (field.columnInfo || {}) as Record<string, unknown>;
  const typeorm = (field.typeormConfig || {}) as Record<string, unknown>;
  const extendType = String(columnInfo.extendType || columnInfo.extend_type || '').toLowerCase();
  const rawType = String(columnInfo.type || typeorm.type || 'varchar').toLowerCase();

  if (extendType === 'adb-media') return 'string'; // storage objectId
  if (extendType.includes('guid') || extendType.includes('uuid') || rawType.includes('uuid')) {
    return 'string';
  }
  if (['int', 'integer', 'bigint', 'smallint', 'numeric', 'decimal', 'float', 'double', 'real', 'number'].some((t) =>
    rawType.includes(t),
  )) {
    return 'number';
  }
  if (rawType.includes('bool')) return 'boolean';
  if (rawType.includes('json')) return 'Record<string, unknown>';
  if (rawType.includes('[]') || rawType === 'array') return 'string[]';
  return 'string';
}

function fieldRequired(field: API.BusinessDataField): boolean {
  const columnInfo = (field.columnInfo || {}) as Record<string, unknown>;
  const typeorm = (field.typeormConfig || {}) as Record<string, unknown>;
  if (columnInfo.nullable === false || typeorm.nullable === false) return true;
  if (columnInfo.nullable === true || typeorm.nullable === true) return false;
  return false;
}

function fieldComment(field: API.BusinessDataField): string | undefined {
  const columnInfo = (field.columnInfo || {}) as Record<string, unknown>;
  const label = columnInfo.label != null ? String(columnInfo.label) : '';
  const extendType = String(columnInfo.extendType || '').toLowerCase();
  const parts: string[] = [];
  if (label) parts.push(label);
  if (extendType === 'adb-media') parts.push('须为 storage objectId（UUID）');
  return parts.length ? parts.join('；') : undefined;
}

function fieldEnumCode(field: API.BusinessDataField): string | undefined {
  const columnInfo = (field.columnInfo || {}) as Record<string, unknown>;
  const extendType = String(columnInfo.extendType || '').toLowerCase();
  if (extendType !== 'adb-enum') return undefined;
  const enumCode = (columnInfo.enumConfig as { enumCode?: string } | undefined)?.enumCode;
  return enumCode ? String(enumCode).trim() : undefined;
}

function toEnumTypeAlias(fieldKey: string, enumCode: string): string {
  const fromCode = String(enumCode).split(':').pop() || '';
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(fromCode)) {
    return /Type$/i.test(fromCode) ? fromCode : `${fromCode}Type`;
  }
  const pascal = String(fieldKey)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return `${pascal || 'Enum'}Type`;
}

/** enumCode → type 别名（同一枚举复用同一别名） */
function collectEnumTypeAliases(fields: API.BusinessDataField[]): Map<string, string> {
  const byCode = new Map<string, string>();
  const usedNames = new Set<string>();
  fields.forEach((field) => {
    const key = String(field.fieldKey || '').trim();
    const enumCode = fieldEnumCode(field);
    if (!key || !enumCode || byCode.has(enumCode)) return;
    let alias = toEnumTypeAlias(key, enumCode);
    if (usedNames.has(alias)) alias = `${alias}_${byCode.size}`;
    usedNames.add(alias);
    byCode.set(enumCode, alias);
  });
  return byCode;
}

function renderEnumTypeAliases(aliasByCode: Map<string, string>): string[] {
  return [...aliasByCode.entries()].map(
    ([code, alias]) => `type ${alias} = getADBEnumByCode<"${code}">;`,
  );
}

function bodyFieldLines(
  fields: API.BusinessDataField[],
  indent = '  ',
  aliasByCode: Map<string, string> = new Map(),
  options: { allOptional?: boolean } = {},
): string[] {
  const lines: string[] = [];
  fields.forEach((field) => {
    const key = String(field.fieldKey || '').trim();
    if (!key || SKIP_BODY_KEYS.has(key)) return;
    const optional = options.allOptional || !fieldRequired(field) ? '?' : '';
    const comment = fieldComment(field);
    if (comment) lines.push(`${indent}/** ${comment} */`);
    const enumCode = fieldEnumCode(field);
    const alias = enumCode ? aliasByCode.get(enumCode) : undefined;
    const mediaTag =
      String(((field.columnInfo || {}) as Record<string, unknown>).extendType || '').toLowerCase() === 'adb-media'
        ? ' // @file storage objectId'
        : '';
    const tsType = alias || fieldTsType(field);
    lines.push(`${indent}${key}${optional}: ${tsType};${alias ? '' : mediaTag}`);
  });
  return lines;
}

function withAliases(aliasByCode: Map<string, string>, interfaceBlock: string): string {
  const aliasLines = renderEnumTypeAliases(aliasByCode);
  if (!aliasLines.length) return interfaceBlock;
  return `${aliasLines.join('\n')}\n\n${interfaceBlock}`;
}

/** 按主 operation + 实体字段生成设计期 RequestParams interface */
export function buildRequestParameterInterface(
  operation: string,
  fields: API.BusinessDataField[] = [],
): string {
  const op = String(operation || 'find').trim();
  const aliasByCode = collectEnumTypeAliases(fields);
  const bodyLines = bodyFieldLines(fields, '    ', aliasByCode);

  if (op === 'create' || op === 'insertOne') {
    const inner = bodyLines.length ? bodyLines.join('\n') : '    [key: string]: unknown;';
    return withAliases(
      aliasByCode,
      [
        'interface RequestParams {',
        '  /** 新建记录的请求体（实体字段） */',
        '  body: {',
        inner,
        '  };',
        '}',
      ].join('\n'),
    );
  }

  if (op === 'updateOne' || op === 'findOneAndUpdate') {
    const inner = bodyLines.length
      ? bodyFieldLines(fields, '    ', aliasByCode, { allOptional: true }).join('\n')
      : '    [key: string]: unknown;';
    return withAliases(
      aliasByCode,
      [
        'interface RequestParams {',
        '  /** 资源 ID */',
        '  id: string;',
        '  /** 部分更新字段（仅传需修改的字段） */',
        '  body?: {',
        inner,
        '  };',
        '}',
      ].join('\n'),
    );
  }

  if (op === 'findById' || op === 'deleteOne' || op === 'save' || op === 'replaceOne') {
    const lines = [
      'interface RequestParams {',
      '  /** 资源 ID */',
      '  id: string;',
    ];
    if (op === 'save' || op === 'replaceOne') {
      const inner = bodyLines.length ? bodyLines.join('\n') : '    [key: string]: unknown;';
      lines.push('  /** 全量替换的请求体 */', '  body?: {', inner, '  };');
    }
    lines.push('}');
    return withAliases(aliasByCode, lines.join('\n'));
  }

  if (op === 'find') {
    const filterLines: string[] = [];
    fields.forEach((field) => {
      const key = String(field.fieldKey || '').trim();
      if (!key || SKIP_BODY_KEYS.has(key)) return;
      const enumCode = fieldEnumCode(field);
      const alias = enumCode ? aliasByCode.get(enumCode) : undefined;
      if (!alias && !enumCode) return; // find 顶层只展开枚举过滤字段，其余走 filter
      const comment = fieldComment(field);
      if (comment) filterLines.push(`  /** ${comment} */`);
      filterLines.push(`  ${key}?: ${alias || 'string'};`);
    });
    return withAliases(
      aliasByCode,
      [
        'interface RequestParams {',
        '  /** 每页条数 */',
        '  limit?: number;',
        '  /** 分页偏移 */',
        '  skip?: number;',
        ...filterLines,
        '  /** 查询过滤（字段等值） */',
        '  filter?: Record<string, unknown>;',
        '}',
      ].join('\n'),
    );
  }

  if (op === 'count' || op === 'countDocuments' || op === 'findOne' || op === 'exists') {
    return withAliases(
      aliasByCode,
      [
        'interface RequestParams {',
        '  /** 查询过滤（字段等值） */',
        '  filter?: Record<string, unknown>;',
        '}',
      ].join('\n'),
    );
  }

  if (op === 'deleteMany' || op === 'updateMany') {
    const lines = [
      'interface RequestParams {',
      '  /** 批量条件过滤 */',
      '  filter?: Record<string, unknown>;',
    ];
    if (op === 'updateMany') {
      const inner = bodyLines.length ? bodyLines.join('\n') : '    [key: string]: unknown;';
      lines.push('  /** 更新字段 */', '  body?: {', inner, '  };');
    }
    lines.push('}');
    return withAliases(aliasByCode, lines.join('\n'));
  }

  return [
    'interface RequestParams {',
    '  [key: string]: unknown;',
    '}',
  ].join('\n');
}

/** refresh 场景的判定结果：能刷新则给出新 interface，否则给出跳过原因 */
export type RefreshRequestInterfacePlan =
  | { requestParameterInterface: string; operation: string }
  | { skipReason: string };

/**
 * 判断某服务能否按「当前实体模型」刷新请求参数结构，并生成新文本。
 *
 * 设计取舍：
 * - 只处理 `sql` 模式（实体派生）；`typescript` 的自定义接口属于手写契约，不能自动覆盖；
 * - 没有主 operation / 解析不到实体字段时跳过，保留原文档并回传原因；
 * - 纯函数：实体字段由调用方先解析好传入，便于单测。
 */
export function planRefreshRequestInterface(options: {
  scriptMode?: string;
  operation?: string;
  fields?: API.BusinessDataField[];
}): RefreshRequestInterfacePlan {
  const scriptMode = String(options.scriptMode || 'sql').trim();
  if (scriptMode !== 'sql') {
    return { skipReason: 'typescript 模式使用自定义请求接口，不自动覆盖' };
  }
  const operation = String(options.operation || '').trim();
  if (!operation) {
    return { skipReason: '服务没有主 operation，无法按实体生成参数结构' };
  }
  const fields = Array.isArray(options.fields) ? options.fields : [];
  if (!fields.length) {
    return { skipReason: '未解析到实体字段（可能不是实体派生服务），保持原文档' };
  }
  return { requestParameterInterface: buildRequestParameterInterface(operation, fields), operation };
}
