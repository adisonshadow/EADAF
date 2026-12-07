/**
 * 模型 AI 检验门槛。
 *
 * 产品约定：一个域（Scope）下的实体没有通过 AI 检验时，不允许直接进入下游动作
 * （物化 / API 服务创建等）。AI Agent 必须先停下来让用户确认：
 *   ① 先去模型设计页把检验做通过；
 *   ② 明确要求继续（此时调用方带 allowUnvalidated=true 重试）；
 *   ③ 离线/人工确认：用户在域或实体菜单里「人工确认检验通过」。
 *
 * 这里只放纯函数，方便被 AI 内置工具、HTTP 控制器和单测共用。
 */

const MODEL_NOT_VALIDATED = 'MODEL_NOT_VALIDATED';

/** Sequelize 实例 / 普通对象都能读 */
function toPlain(entity) {
  return entity?.toJSON ? entity.toJSON() : (entity || {});
}

/** entity_info.modelValidated === true 才算通过 */
function isEntityModelValidated(entity) {
  const raw = toPlain(entity);
  const info = raw.entity_info || raw.entityInfo || {};
  return info.modelValidated === true;
}

/** 实体 code 的一级域（FPCU、NLAPP…） */
function scopeOfEntityCode(code) {
  return String(code || '').split(':')[0] || '';
}

/**
 * 挑出「需要检验但没通过」的 er 实体。
 * @param {Array} entities 实体行（可含 json_schema，内部会过滤）
 */
function collectUnvalidatedEntities(entities) {
  return (entities || [])
    .map((entity) => ({ entity, raw: toPlain(entity) }))
    .filter(({ raw }) => (raw.entity_kind || raw.entityKind) === 'er_table')
    .filter(({ entity }) => !isEntityModelValidated(entity))
    .map(({ raw }) => ({
      id: raw.id || null,
      code: String(raw.code || ''),
      label: raw.label || '',
      scope: scopeOfEntityCode(raw.code),
    }));
}

/** 域汇总：[{ scope, count, codes }] */
function summarizeByScope(unvalidated) {
  const map = new Map();
  (unvalidated || []).forEach((item) => {
    const scope = item.scope || scopeOfEntityCode(item.code);
    if (!scope) return;
    if (!map.has(scope)) map.set(scope, { scope, count: 0, codes: [] });
    const entry = map.get(scope);
    entry.count += 1;
    if (item.code && entry.codes.length < 6) entry.codes.push(item.code);
  });
  return [...map.values()];
}

/** 给 AI 看的中文提示：先问用户，再决定继续还是先检验 */
function buildGateMessage(unvalidated) {
  const scopes = summarizeByScope(unvalidated);
  const scopeText = scopes
    .map((s) => `${s.scope}（${s.count} 个实体：${s.codes.join('、')}${s.count > s.codes.length ? ' 等' : ''}）`)
    .join('；');
  return `以下域尚未通过模型 AI 检验，按平台规则不能直接物化 / 创建 API 服务：${scopeText}。`;
}

function buildGateHint() {
  return [
    '先 ask_user 让用户二选一：',
    '（1）先去「数据模型设计」页对该域执行 AI 检验（bizdata_validate_model，或域节点「批量AI检验」），通过后再来；',
    '（2）用户明确表示仍然继续 —— 此时用相同参数 + allowUnvalidated=true 重试本工具。',
    '离线 / 无法跑 AI 检验时，可让用户在左侧树的域或实体 More 菜单点「人工确认检验通过」，然后重试。',
    '禁止在未询问用户的情况下自行加 allowUnvalidated。',
  ].join(' ');
}

/** 工具层用的结构化返回（与 TARGET_NOT_FOUND 同一约定） */
function buildGatePayload(unvalidated) {
  return {
    ok: false,
    kind: 'business_error',
    error: {
      code: MODEL_NOT_VALIDATED,
      message: buildGateMessage(unvalidated),
      hint: buildGateHint(),
    },
    data: {
      unvalidated,
      scopes: summarizeByScope(unvalidated),
    },
    meta: { gate: 'model_validation' },
  };
}

/** 前端 / HTTP 层用的错误（抛出让上层转成 4xx） */
function buildGateError(unvalidated) {
  const err = new Error(`${buildGateMessage(unvalidated)}\n\n${buildGateHint()}`);
  err.code = MODEL_NOT_VALIDATED;
  err.unvalidated = unvalidated || [];
  return err;
}

module.exports = {
  MODEL_NOT_VALIDATED,
  isEntityModelValidated,
  collectUnvalidatedEntities,
  summarizeByScope,
  buildGateMessage,
  buildGateHint,
  buildGatePayload,
  buildGateError,
  scopeOfEntityCode,
};
