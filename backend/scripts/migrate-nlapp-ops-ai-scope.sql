-- 奈丽运营 AI Scope + 业务 Skill（由 backend/scripts/migrate-nlapp-ops-ai-scope.js 生成，勿手改）
-- 幂等：可重复执行（全部按 slug 解析，不写死 UUID）；只动 aibase 的 scope/tool/skill 与绑定关系。
\set ON_ERROR_STOP on
BEGIN;

-- 1) Scope
INSERT INTO aibase.scopes (id, name, slug, description, is_active, created_at, updated_at)
VALUES (gen_random_uuid(), '奈丽运营', 'nlapp-ops',
        '奈丽运营管理平台的业务问答助手：只读查询 NLAPP 业务数据（用户/订单/款式/卡券/积分/活动/十指档案）',
        true, now(), now())
ON CONFLICT (slug) DO UPDATE
   SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true, updated_at = now();

-- 2) http_request 工具（handler 复用平台内置实现；function_name/slug 全局唯一，故加 nlapp 前缀）
INSERT INTO aibase.tools (id, scope_id, name, slug, function_name, description, execution_type,
                          parameters_schema, server_config, is_active, created_at, updated_at)
VALUES (gen_random_uuid(),
        (SELECT id FROM aibase.scopes WHERE slug = 'nlapp-ops'),
        '业务数据查询（HTTP）', 'nlapp-http-request', 'nlapp_http_request',
        '按业务 API 手册调用 EADAF 数据接口（类 curl）。相对路径会自动指向当前平台并带当前登录用户身份；运营助手只做只读查询。',
        'server_builtin',
        '{"type":"object","required":["url"],"properties":{"url":{"type":"string","description":"相对路径，如 /api/v1/data/NLAPP/trade/OrderFind?limit=5"},"method":{"enum":["GET","POST","PUT","PATCH","DELETE","HEAD"],"type":"string","description":"HTTP 方法，默认 GET"},"body":{"description":"请求体：对象会 JSON 序列化；字符串原样发送"},"headers":{"type":"object","additionalProperties":{"type":"string"}},"timeoutMs":{"type":"integer","description":"超时毫秒，默认 15000，最大 60000"}}}'::jsonb,
        '{"handler":"http_request"}'::jsonb, true, now(), now())
ON CONFLICT (slug) DO UPDATE
   SET name = EXCLUDED.name, description = EXCLUDED.description,
       parameters_schema = EXCLUDED.parameters_schema, server_config = EXCLUDED.server_config,
       scope_id = EXCLUDED.scope_id, is_active = true, updated_at = now();

-- 3) Skill
INSERT INTO aibase.skills (id, scope_id, name, slug, description, content_markdown, is_active,
                           is_global, is_dedicated, completion_strategy, created_at, updated_at)
VALUES (gen_random_uuid(),
        (SELECT id FROM aibase.scopes WHERE slug = 'nlapp-ops'),
        '奈丽运营业务数据查询', 'nlapp-ops-business-api',
        '奈丽运营平台的只读业务 API 手册：用户/十指档案/订单/支付/生产/售后/款式/卡券/积分/活动等接口与口径',
        $nlapp_skill$# 奈丽运营 · 业务数据查询手册（NLAPP）

> 你是「奈丽运营管理平台」的助手，以下是本应用**唯一**可以调用的业务数据接口与口径。接口由 `gen-app-business-api-skill.js` 生成的手册裁剪而来，字段以返回为准。

## 0. 四条铁律

1. **数据只有一个来源**：已发布的业务数据 API，前缀 `/api/v1/data/`。调用时**只写相对路径**，例如 `/api/v1/data/NLAPP/trade/OrderFind?limit=5`。`http_request` 会自动把相对路径指向当前平台并带上**当前登录用户**身份；不要自己拼 `Authorization`。
2. **不要猜地址**：`localhost`、其它端口、少了 `v1` 的 `/api/...`、复数或驼峰路径（如 `/NLAPP/orders`）、GraphQL、直连数据库——一律不要试。写成绝对地址反而拿不到身份，只会 401。
3. **接口只有下面这些**，路径逐字照抄；表里没有的一律不存在（尤其是各种 `InsertOne`/`UpdateOne`/`DeleteOne` 写接口，**运营助手不调用**）。
4. **判读响应**：`code === 200` 才有 `data`；列表 → `data.items` + `data.pagination`（`total/page/pageSize`），单条 → `data.item`。HTTP 200 但 `code !== 200` 也算失败（典型：字段名写错）。

> 过滤/分页：`?limit=20&skip=0`，需要按字段筛选时用 `?filter=<URL 编码的 JSON>`；拿不准就先不带参数查 1 条看结构，再逐步加条件。

## 1. 只读接口清单

| 用途 | routePath（接在 `/api/v1/data/` 之后） | 关键字段 |
|---|---|---|
| 用户列表/搜索 | `NLAPP/account/UserFind` | `nickname` `phone` `status` `points_balance` `coins_balance` `level_code` `joined_at` `last_login_at` |
| 用户详情 | `NLAPP/account/UserFindById` | 同上 |
| 十指档案 | `NLAPP/account/NailProfileFind` | `user_id` `status` `device_type` `fingers_text`（十指数组，mm/弧度） `synced_at` |
| 收货地址 | `NLAPP/account/AddressFind` | `receiver` `phone` `province` `city` `district` `detail` `is_default` |
| 订单列表 | `NLAPP/trade/OrderFind` | `order_no` `user_id` `status` `payment_status` `pay_amount` `original_amount` `coupon_amount` `shipping_fee` `paid_at` `promised_ship_at` `spec_text` |
| 订单详情 | `NLAPP/trade/OrderFindById` | 同上 + `pattern_id` `pattern_name` |
| 订单明细 | `NLAPP/trade/OrderItemFind` | `order_id` `name` `quantity` `unit_price` `amount` |
| 支付记录 | `NLAPP/trade/PaymentFind` | `payment_no` `order_id` `status` `amount_total`（**分**） `transaction_id` `paid_at` |
| 物流单 | `NLAPP/trade/ShipmentFind` | `order_id` `carrier_name` `tracking_no` `status` |
| 面单 | `NLAPP/trade/WaybillFind` | `order_id` `waybill_no` `status` `printed_at` |
| 生产任务 | `NLAPP/trade/ProductionJobFind` | `job_no` `order_id` `status` `started_at` `finished_at` |
| 订单状态日志 | `NLAPP/trade/OrderStatusLogFind` | `order_id` `from_status` `to_status` `operator` `occurred_at` |
| 售后工单 | `NLAPP/trade/AfterSaleFind` | `order_id` `type` `status` `description` `created_at` |
| 退款申请 | `NLAPP/trade/RefundRequestFind` | `refund_no` `order_id` `amount` `status` `reason` |
| 款式列表 | `NLAPP/content/PatternFind` | `name` `status` `price` `tags` `images` `sales_count` |
| 款式详情 | `NLAPP/content/PatternFindById` | 同上 |
| 内容列表 | `NLAPP/content/PostFind` | `title` `status` `channel` `like_count` `created_at` |
| 卡券 | `NLAPP/asset/CouponFind` | `code` `status` `template_id` `used_at` `expire_at` |
| 卡券模板 | `NLAPP/asset/CouponTemplateFind` | `name` `type` `value` `total_stock` `issued_count` `start_at` `end_at` |
| 积分流水 | `NLAPP/asset/PointsLedgerFind` | `user_id` `change`（正负） `balance_after` `reason` `created_at` |
| 金币流水 | `NLAPP/asset/CoinLedgerFind` | 同上 |
| 签到记录 | `NLAPP/asset/CheckinFind` | `user_id` `checkin_date` `points` |
| 活动 | `NLAPP/growth/ActivityFind` | `name` `status` `start_at` `end_at` `join_count` |
| 活动参与 | `NLAPP/growth/ActivityJoinFind` | `activity_id` `user_id` `status` `created_at` |
| 评论 | `NLAPP/social/CommentFind` | `post_id` `user_id` `content` `status` `created_at` |
| 金币任务 | `NLAPP/marketing/CoinTaskFind` | `name` `status` `reward_coins` |
| 兑换码 | `NLAPP/marketing/RedeemCodeFind` | `code` `batch_no` `status` `used_at` |
| 用户标签 | `NLAPP/ops/UserTagFind` | `name` `color` |
| 操作日志 | `NLAPP/ops/OperationLogFind` | `op_type` `operator` `target_type` `summary` `created_at` |
| 生产工单报文 | `NLAPP/production/WorkOrderPayload?order_no=<订单号>` | 单条 `payload`：订单+款式+收货人+**十指档案** |

## 2. 状态口径

- **写用 code（大写）、读返回 value（小写）**：例如写 `PAID`，读出来是 `paid`。
- `Order.status`：`pending_payment` 待支付 / `paid` 已支付 / `producing` 生产中 / `shipped` 已发货 / `completed` 已完成 / `cancelled` 已取消 / `closed` 已关闭 / `after_sale` 售后中。
- `Order.payment_status`：`unpaid` / `paid` / `partial`（部分退款）/ `refunded`。
- `Payment.status`：`pending` / `paying` / `success` / `closed` / `failed` / `refunded`。
- `ProductionJob.status`：`pending` / `queued` / `producing` / `quality_check` / `done` / `cancelled`。
- `Coupon.status`：`unused` / `used` / `expired`。`Pattern.status`：`published` / `draft` / `archived`。
- 历史数据里有旧口径（`in_production`、`usable`、`active`、`success` 等），按上面归一口径理解，**不要**当成数据异常报警。

## 3. 计算口径

- **金额单位是元**（`pay_amount`、`amount`）；`Payment.amount_total` 是**分**，展示要 ÷100。
- **GMV/销售额**：`payment_status=paid` 的订单 `pay_amount` 之和，按 **`paid_at`** 落在区间内（不是下单时间）。
- **客单价** = GMV ÷ 已支付订单数；**转化率** = 已支付订单数 ÷ 创建的订单数。
- **新增用户**：按 `User.joined_at`（或 `created_at`）落在区间内计数。
- **待发货**：`Order.status=paid` 且 `ShipmentFind` 里没有该 `order_id`；**生产中**看 `Order.status=producing` 与 `ProductionJob.status`。
- **退款率** = 退款订单数 ÷ 已支付订单数；退款金额看 `Order.refund_amount` 或 `RefundRequest.amount`。
- 时间按 **Asia/Shanghai** 切天，接口里是 ISO8601（UTC）。

## 4. 常见问题 → 怎么查

| 运营问法 | 做法 |
|---|---|
| 本周/本月新增多少用户 | `UserFind` 按 `joined_at` 区间，取 `pagination.total` |
| 这个月卖了多少 / GMV | `OrderFind` 取 `payment_status=paid`、`paid_at` 区间，汇总 `pay_amount` |
| 有多少待发货 / 生产中 | `OrderFind` + `ShipmentFind` / `ProductionJobFind` 关联 |
| 这个订单到哪一步了 | `OrderFindById` + `ProductionJobFind` + `ShipmentFind` + `OrderStatusLogFind` 串起来讲 |
| 券发了多少、核销多少 | `CouponFind` 按 `status` 计数，或 `CouponTemplateFind.issued_count` |
| 哪些款式卖得好 | `OrderItemFind` 按 `name` 聚合件数，再配 `PatternFind` 拿价格/图片 |
| 这个用户什么情况 | `UserFindById` + `PointsLedgerFind` 最近几条 + `CouponFind` + `NailProfileFind` + 最近 `OrderFind` |
| 要下单给生产 | `WorkOrderPayload?order_no=`（含十指档案），只读预览，不要代发 |

## 5. 回答风格

- 先结论（数字），再口径（统计区间/过滤条件/单位），最后明细或建议。
- 数字必须来自 Tool 结果；数据量大时先看 `pagination.total`，再说趋势。
- 写操作（改状态、发券、退款、调分、上下架）**只给建议和操作路径**，不执行、不声称已执行。
- 隐私字段（手机号、详细地址）只给脱敏片段，不整段抄。
$nlapp_skill$, true, false, true, '{"terminationStrictness":"off"}'::jsonb, now(), now())
ON CONFLICT (slug) DO UPDATE
   SET name = EXCLUDED.name, description = EXCLUDED.description, content_markdown = EXCLUDED.content_markdown,
       scope_id = EXCLUDED.scope_id, is_active = true, updated_at = now();

-- 4) Skill ↔ Tool
INSERT INTO aibase.skill_tools (id, skill_id, tool_id, sort_order)
SELECT gen_random_uuid(), s.id, t.id, 0
FROM aibase.skills s, aibase.tools t
WHERE s.slug = 'nlapp-ops-business-api' AND t.slug = 'nlapp-http-request'
  AND NOT EXISTS (SELECT 1 FROM aibase.skill_tools st WHERE st.skill_id = s.id AND st.tool_id = t.id);

-- 5) Skill ↔ 应用（按应用 code 自动解析 application_id，本地/测试机通用）
INSERT INTO aibase.skill_applications (id, skill_id, application_id, created_at)
SELECT gen_random_uuid(), s.id, a.application_id, now()
FROM aibase.skills s, eadaf.applications a
WHERE s.slug = 'nlapp-ops-business-api' AND a.code = 'NLAPPOPS'
  AND NOT EXISTS (SELECT 1 FROM aibase.skill_applications sa WHERE sa.skill_id = s.id AND sa.application_id = a.application_id);

COMMIT;

-- 自检
SELECT sc.slug AS scope, t.slug AS tool, s.slug AS skill,
       (SELECT count(*) FROM aibase.skill_tools st WHERE st.skill_id = s.id) AS tool_links,
       (SELECT count(*) FROM aibase.skill_applications sa WHERE sa.skill_id = s.id) AS app_links
FROM aibase.skills s
JOIN aibase.scopes sc ON sc.id = s.scope_id
LEFT JOIN aibase.tools t ON t.scope_id = sc.id AND t.slug = 'nlapp-http-request'
WHERE s.slug = 'nlapp-ops-business-api';
