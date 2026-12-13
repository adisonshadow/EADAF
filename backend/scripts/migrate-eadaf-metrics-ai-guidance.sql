-- 让 AI 在建模/物化/指标任务中默认使用 EADAF 内置 metrics，而不是自建 MetricDef/MetricSnapshot 实体。
-- 可重复执行（已追加过则跳过）。
BEGIN;

UPDATE aibase.skills
SET content_markdown = content_markdown || $metrics_append$


## 何时用内置 metrics（先判断，再动手）

### 应该用内置指标
- 需要**可复用统计口径**（交付率、FPY、报废率、OEE、缺料停线、异常闭环率等），并在报表/看板/详情多处复用；
- 需要**历史值与趋势**、定时/按需计算、指标卡片与 dashboard；
- 需要 formula 指标（ratio/sum/diff）引用基础指标，避免各处重复写 SQL。

### 不应该用内置指标
- 只是查明细、单条记录、一次性临时统计 → 用数据 API / API 服务；
- 大屏秒级实时 KPI、实时报警 → 用实时接口/推送；metrics 是快照、定时或按需计算，**不是实时流**；
- 指标需要目标值/基线/阈值告警/审批/版本/责任人等治理能力 → 先确认平台是否扩展；PCS 类应用放在业务告警/指标字典处理；
- **不要**把 MetricDef、MetricSnapshot 等指标表建成本域实体；指标定义、值、运行、卡片属于平台 `bizdata.metrics / metric_values / metric_runs / metric_cards`。

### 前置条件
- 指标 SQL 基于**已物化**的 PostgreSQL 表；逻辑模型阶段只能建指标定义，不能跑数；
- SQL 指标须提供 `connectionId` + `queryScript`，且查询必须返回 `value`（可返回 `dimension_key`）；
- 需要的权限：`business_data:metrics:view` / `manage` / `execute`（按实际操作授权）。

### 命名与数据结构
- 指标 code 用冒号分层：`Scope1:Scope2:metric_name`，例如 `sales:order:paid_count`；看板按 code 去掉最后一段分组，scope 前缀取第一段；
- 基础指标：`metricType=sql`；复合指标：`metricType=formula`，`op` 仅支持 `ratio` / `sum` / `diff`，依赖指标必须已存在；
- `computeMode`：`scheduled` / `on_demand` / `both`；`scheduleType`：`manual` / `hourly` / `daily` / `cron`；
- `dimension_key` 只是字符串编码，没有维度标签表；需要可读维度时约定编码并在展示层映射。

### 标准流程
1. `GET /api/v1/business-data/metrics?codePrefix=...` 查重；
2. 先建基础 SQL 指标 → `POST /metrics/{id}/execute` 并检查 `lastValue` / `lastComputedAt` / runs；
3. 再建 formula 指标（依赖基础指标，必须已有 lastValue）；
4. 建 metric_cards（`domainCode` + `vizType=statistic_trend|line|bar|ring`）；
5. `GET /api/v1/business-data/metrics/dashboard` 验证卡片显示；空态优先执行指标。

### 能力边界（必须主动告知用户）
- 指标是快照/定时/按需，不是实时；大屏秒级 KPI 另走实时接口；
- `metric_values` 只有 `computed_at` + `dimension_key`，没有业务日期/周期字段；日报/周报的业务日口径需 SQL 过滤或用运行点约定；
- 无目标值/基线/阈值告警、无版本/审批/责任人/生效时间；这些由业务侧或平台扩展补；
- 权限是平台角色级，不天然支持按业务域/产线做细粒度数据范围；
- SQL 连接是单 PostgreSQL；跨系统 join 需先同步/同库/视图；
- `formula` 只支持 ratio/sum/diff；复杂公式用 SQL；
- `metric_values` 无保留/归档策略；高频指标需约定 retention；
- 指标调度互斥（busy 跳过），不要指望秒级/分钟级高频稳定执行。

$metrics_append$,
    updated_at = NOW()
WHERE slug = 'bizdata-metrics'
  AND content_markdown NOT LIKE '%何时用内置 metrics（先判断，再动手）%';

UPDATE aibase.skills
SET content_markdown = content_markdown || $model_append$


## 统计指标不要建实体（重要）
- 统计指标、指标值、看板卡片属于 EADAF 内置指标模块（`bizdata.metrics / metric_values / metric_runs / metric_cards`），**不是业务实体**；不要创建 `MetricDef`、`MetricSnapshot` 或类似指标表。
- 指标 code 用冒号分层（如 `sales:order:paid_count`）；建模阶段需要表达统计口径时，写入 Scope 业务说明或 `bizdata-metrics` Skill，不建 ER 表。
- 只有用户明确要求“把指标定义做成本域实体保存”且内置 metrics 确实不满足时，才评估扩展；先说明缺口，不要默认建表。

$model_append$,
    updated_at = NOW()
WHERE slug = 'bizdata-model-design'
  AND content_markdown NOT LIKE '%统计指标不要建实体（重要）%';

UPDATE aibase.skills
SET content_markdown = content_markdown || $materialize_append$


## 物化与统计指标
- 物化成功后，统计口径优先使用内置 `metrics`（`bizdata-metrics` Skill）；不要在模型里补 `MetricDef`/`MetricSnapshot` 等指标实体。
- 指标 SQL 使用物化后的真实 schema/table/column；先 `browse_materialized_schema` 或 `materialization/status` 核对表名与列名。

$materialize_append$,
    updated_at = NOW()
WHERE slug = 'bizdata-materialization'
  AND content_markdown NOT LIKE '%物化与统计指标%';

COMMIT;
