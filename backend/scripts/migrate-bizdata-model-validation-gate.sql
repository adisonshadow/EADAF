-- 模型 AI 检验门槛：域未通过 AI 检验时，AI 不能直接物化 / 创建 API 服务。
--
-- 行为约定（代码侧已实现，这里只补「模型可见的说明与参数」）：
--   1. bizdata_execute_materialization / apiservice_create_service(s) 在目标实体未通过检验时
--      会返回 business_error（MODEL_NOT_VALIDATED），并提示 Agent 先 ask_user；
--   2. 用户明确要求「仍然继续」后，Agent 带 allowUnvalidated=true 重试；
--   3. 离线场景由用户在左侧树「域/实体 → 人工确认检验通过」写回 modelValidated。
--
-- 幂等：只更新已存在的 Tool 行，不插入；重复执行无副作用。

UPDATE aibase.tools
SET description = '执行 DDL 物化并记录 entity_version。**模型检验门槛**：目标域未通过模型 AI 检验时会被拦下并返回 MODEL_NOT_VALIDATED——先 ask_user 让用户选择「先去检验」或「仍然继续」；用户确认继续后用 allowUnvalidated=true 重试。离线可让用户在域/实体 More 菜单「人工确认检验通过」',
    parameters_schema = jsonb_set(
      coalesce(parameters_schema, '{}'::jsonb),
      '{properties,allowUnvalidated}',
      '{"type":"boolean","description":"仅当用户明确确认「未通过检验也要继续」时传 true；否则保持省略"}'::jsonb,
      true
    ),
    updated_at = now()
WHERE function_name = 'bizdata_execute_materialization';

UPDATE aibase.tools
SET description = '创建单个 API 服务（draft，一次一个主 operation）。须传 entityId 或 entityCodes；勿臆造 requestParameterInterface / definitionScript。**模型检验门槛**：主实体所在域未通过 AI 检验时会被拦下——先 ask_user，用户确认继续后带 allowUnvalidated=true 重试',
    parameters_schema = jsonb_set(
      coalesce(parameters_schema, '{}'::jsonb),
      '{properties,allowUnvalidated}',
      '{"type":"boolean","description":"仅当用户明确确认「未通过检验也要继续」时传 true"}'::jsonb,
      true
    ),
    updated_at = now()
WHERE function_name = 'apiservice_create_service';

UPDATE aibase.tools
SET description = '批量创建 API 服务（每个服务一个 operation；可传 entityCode 自动生成 CRUD）。**模型检验门槛**：涉及实体所在域未通过 AI 检验时会被拦下——先 ask_user，用户确认继续后带 allowUnvalidated=true 重试',
    parameters_schema = jsonb_set(
      coalesce(parameters_schema, '{}'::jsonb),
      '{properties,allowUnvalidated}',
      '{"type":"boolean","description":"仅当用户明确确认「未通过检验也要继续」时传 true"}'::jsonb,
      true
    ),
    updated_at = now()
WHERE function_name = 'apiservice_create_services_batch';
