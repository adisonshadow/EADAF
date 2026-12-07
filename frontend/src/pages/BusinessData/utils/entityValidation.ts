import { getBusinessDataSchema } from '@/services/EADAF/api/businessData';
import { request } from '@/utils/request';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';

/** entityInfo.modelValidated：模型校验是否通过，默认 false */
export function isEntityModelValidated(entity?: API.BusinessDataEntity | null): boolean {
  return entity?.entityInfo?.modelValidated === true;
}

/** 实体 code 的一级域（FPCU、NLAPP…） */
export function scopeOfEntityCode(code?: string): string {
  return String(code || '').split(':')[0] || '';
}

/**
 * 挑出「需要检验但没通过」的 ER 实体。
 * 传 entityIds / entityCodes 时只看这些实体；都不传时看全体。
 */
export function collectUnvalidatedEntities(
  entities: API.BusinessDataEntity[] | undefined,
  filter?: { entityIds?: string[]; entityCodes?: string[] },
): API.BusinessDataEntity[] {
  const ids = new Set((filter?.entityIds || []).filter(Boolean).map(String));
  const codes = new Set((filter?.entityCodes || []).filter(Boolean).map(String));
  return (entities || [])
    .filter((entity) => entity.entityKind === 'er_table')
    .filter((entity) => {
      if (!ids.size && !codes.size) return true;
      return (entity.id && ids.has(String(entity.id))) || (entity.code && codes.has(String(entity.code)));
    })
    .filter((entity) => !isEntityModelValidated(entity));
}

/** 给 confirm / 报错用的中文摘要：按域聚合 + 列几个实体 */
export function buildUnvalidatedSummary(entities: API.BusinessDataEntity[]): string {
  const byScope = new Map<string, string[]>();
  entities.forEach((entity) => {
    const scope = scopeOfEntityCode(entity.code) || '未知域';
    if (!byScope.has(scope)) byScope.set(scope, []);
    const list = byScope.get(scope)!;
    if (entity.code && list.length < 4) list.push(String(entity.code));
  });
  return [...byScope.entries()]
    .map(([scope, codes]) => `${scope}（${codes.join('、')}${codes.length >= 4 ? ' 等' : ''}）`)
    .join('；');
}

/** 从 schema 拉一次实体，返回本次涉及的未通过实体 */
export async function loadUnvalidatedEntities(filter?: {
  entityIds?: string[];
  entityCodes?: string[];
}): Promise<API.BusinessDataEntity[]> {
  const res = await getBusinessDataSchema();
  const data = getApiData<API.BusinessDataSchema>(res);
  if (!isApiSuccess(res) || !data) return [];
  return collectUnvalidatedEntities(data.entities || [], filter);
}

/**
 * 模型 AI 检验门槛（AI 工具侧）：目标域未通过检验时抛错，让 Agent 停下来 ask_user。
 * 用户明确要求继续时，调用方传 allowUnvalidated=true 放行。
 */
export async function assertEntitiesModelValidated(input: {
  entityIds?: string[];
  entityCodes?: string[];
  allowUnvalidated?: boolean;
}): Promise<void> {
  if (input.allowUnvalidated) return;
  const entityIds = (input.entityIds || []).filter(Boolean).map(String);
  const entityCodes = (input.entityCodes || []).filter(Boolean).map(String);
  // 没有实体上下文（如不绑定实体的 API 服务）不套门槛
  if (!entityIds.length && !entityCodes.length) return;
  const unvalidated = await loadUnvalidatedEntities({ entityIds, entityCodes });
  if (!unvalidated.length) return;
  const err = new Error(
    `以下域尚未通过模型 AI 检验，按平台规则不能直接物化 / 创建 API 服务：${buildUnvalidatedSummary(unvalidated)}`
    + '\n先 ask_user 让用户二选一：①先去「数据模型设计」页执行 AI 检验（bizdata_validate_model 或域节点「批量AI检验」）；'
    + '②用户明确表示仍然继续 —— 用相同参数 + allowUnvalidated=true 重试本工具。'
    + '离线时，可让用户在左侧树的域/实体 More 菜单点「人工确认检验通过」后重试。'
    + '禁止在未询问用户的情况下自行加 allowUnvalidated。',
  );
  (err as Error & { code?: string; unvalidated?: API.BusinessDataEntity[] }).code = 'MODEL_NOT_VALIDATED';
  (err as Error & { code?: string; unvalidated?: API.BusinessDataEntity[] }).unvalidated = unvalidated;
  throw err;
}

/** 人工确认检验通过（离线兜底）：传 scopeCode 整域，或 entityCode 单个实体 */
export async function confirmEntitiesModelValidation(input: {
  scopeCode?: string;
  entityCode?: string;
  validated?: boolean;
}) {
  return request<{
    code: number;
    message: string;
    data: { updated: number; codes: string[] };
  }>('/api/v1/business-data/entities/validation', {
    method: 'POST',
    data: {
      scopeCode: input.scopeCode,
      entityCode: input.entityCode,
      validated: input.validated !== false,
    },
  });
}

export function buildEntityValidatePrompt(entity: API.BusinessDataEntity): string {
  return `请对实体「${entity.label}」(${entity.code}) 执行完整的模型校验。

1. 调用 bizdata_validate_model，参数 entityCode: "${entity.code}"（markValidated 默认为 true）
2. 若 isValid 为 false，根据 errors 修复（枚举、索引、关系等）后重新校验，直至通过
3. 校验通过后实体将自动标记为「验证通过」`;
}

export function buildBatchValidatePrompt(scopePrefix?: string): string {
  const scopeHint = scopePrefix
    ? `请对 Scope「${scopePrefix}」下`
    : '请对当前业务数据模型中';
  return `${scopeHint}所有实体逐个执行 bizdata_validate_model（传 entityCode，markValidated 默认 true）。

批量创建或完善实体后必须执行本步骤；每个实体 isValid 为 true 时自动标记验证通过。全部完成后简要汇总结果。
**域检验是下游门槛**：域内只要还有实体未通过检验，物化 / 创建 API 服务都会被拦住，所以通过后再继续下游动作。`;
}

/** FMMS 等 Scope 层级调整：必须用 rename，禁止 delete + create */
export function buildScopeRestructurePrompt(scopePrefix: string, targetScopeMap?: string): string {
  const mapHint = targetScopeMap
    ? `\n\n目标 Scope 映射（示例）：\n${targetScopeMap}`
    : '';
  return `请将 Scope「${scopePrefix}」下实体的 code 调整为新的二级子 Scope 结构。

**必遵流程**：
1. \`bizdata_list_entity_summaries\`（codePrefix="${scopePrefix}"）列出全部实体及当前 code
2. 对每个需调整的实体调用 **\`bizdata_rename_entity_code\`**，**仅传** \`entityCode\`（旧 code）+ \`code\`（新 code），**不要**传 fields/indexes/relations
3. 全部改完后再次 \`bizdata_list_entity_summaries\` 验证新 code 已生效
4. 对每个实体 \`bizdata_validate_model\`（传**新** entityCode）

**禁止**：\`bizdata_delete_entity\` + \`bizdata_create_entity\` 删除重建（会丢失物化/MOCK/关系且常导致虚假成功）。${mapHint}`;
}
