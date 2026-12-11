## 人工口径 · 奈丽运营业务（NLAPP）

> 本节由业务方维护，说明「数据怎么读、字段什么意思、常见问题怎么答」。上面的接口手册是机器生成的，接口有变动要重跑生成脚本；本节可手工改。

### 1. 只读原则

- 本助手面向**运营同学查询与解释数据**。所有写操作（改状态、发券、退款、调分、上下架）都不要直接调接口执行，只给建议和操作路径，让运营在页面上确认。
- 查不到数据就说查不到，不要用 `http_request` 去试未列出的地址，也不要直连数据库。

### 2. 主数据实体（`/api/v1/data/NLAPP/...`）

| 实体 | 路由 | 业务含义 | 关键字段 |
|---|---|---|---|
| 用户 | `account/User` | 小程序注册用户 | `nickname` 昵称、`phone` 手机号（脱敏展示）、`status` 状态、`created_at` 注册时间 |
| 十指档案 | `account/NailProfile` | 与用户 1:1 的甲型档案（用于定制甲片） | `user_id`、`status`、`device_type`（采集设备：ios/android/harmonyos/portable）、`fingers_text`（十指数组，单位 mm、弧度小数）、`synced_at` |
| 收货地址 | `account/Address` | 用户收货地址 | `province`/`city`/`district`/`detail`、`is_default` |
| 订单 | `trade/Order` | 小程序订单主表 | `order_no`、`user_id`、`status`、`payment_status`、`pay_amount`（实付，元）、`original_amount`、`coupon_amount`、`total_amount`、`paid_at`、`promised_ship_at`、`spec_text`（JSON 字符串：甲型/尺寸/贴纸等） |
| 订单明细 | `trade/OrderItem` | 订单内商品行 | `order_id`、`name`、`quantity`、`unit_price`、`amount` |
| 支付记录 | `trade/Payment` | 微信支付单 | `payment_no`、`order_id`、`status`、`amount_total`（**分**）、`transaction_id`、`paid_at`；开发环境可能有 `MOCK` 前缀的交易号 |
| 物流单 | `trade/Shipment` / `trade/Waybill` | 发货单 / 电子面单 | `carrier_name`、`tracking_no`、`status` |
| 生产任务 | `trade/ProductionJob` | 车间生产工单 | `job_no`、`order_id`、`status`（pending/queued/producing/quality_check/done/cancelled）、`started_at`、`finished_at` |
| 售后工单 | `trade/AfterSale` | 售后申请 | `type`、`status`、`description`、`created_at` |
| 退款申请 | `trade/RefundRequest` | 退款 | `refund_no`、`amount`、`status`、`reason` |
| 款式 | `content/Pattern` | 甲片款式 | `name`、`status`（published/draft/archived）、`price`、`tags`、`images` |
| 内容 | `content/Post` | 社区内容 | `title`、`status`、`channel`、`like_count`、`created_at` |
| 卡券 | `asset/Coupon` | 用户持有的券 | `code`、`status`（unused/used/expired）、`template_id`、`used_at`、`expire_at` |
| 卡券模板 | `asset/CouponTemplate` | 券的模板 | `name`、`type`、`value`、`total_stock`、`issued_count`、`start_at`/`end_at` |
| 积分流水 | `asset/PointsLedger` | 积分变动 | `user_id`、`change`（正负）、`balance_after`、`reason`、`created_at` |
| 金币流水 | `asset/CoinLedger` | 金币变动 | 同上口径 |
| 活动 | `growth/Activity` | 运营活动 | `name`、`status`、`start_at`/`end_at`、`join_count` |

> 真实字段以接口返回为准；上面只列回答问题时最常用的字段。**不要凭字段名猜含义**，拿不准就先查一条样本看清楚。

### 3. 状态口径（重要）

- 接口**写入**用平台枚举 code（大写，如 `PAID` / `PRODUCING`）；**读取**返回归一后的 value（小写，如 `paid` / `producing`）。
- `Order.status`：`pending_payment`（待支付）/ `paid`（已支付）/ `producing`（生产中）/ `shipped`（已发货）/ `completed`（已完成）/ `cancelled`（已取消）/ `closed`（已关闭）/ `after_sale`（售后中）。
- `Order.payment_status`：`unpaid` / `paid` / `partial`（部分退款）/ `refunded`。
- `Payment.status`：`pending` / `paying` / `success` / `closed` / `failed` / `refunded`。
- `ProductionJob.status`：`pending` / `queued` / `producing` / `quality_check` / `done` / `cancelled`。
- 历史数据里存在旧口径值（如 `in_production`、`usable`、`active`），读取时按上面归一口径理解；**不要**因为看到旧值就判定数据异常。

### 4. 计算口径

- **金额单位是元**（`pay_amount` 等）；`Payment.amount_total` 单位是**分**，展示要除以 100。
- **GMV / 销售额**：统计 `Order.payment_status` 为 `paid` 的订单 `pay_amount` 之和，按 `paid_at` 落在区间内（不是按 `created_at`）。
- **客单价** = GMV ÷ 已支付订单数；**转化率** = 已支付订单数 ÷ 创建订单数。
- **新增用户**：按 `User.created_at` 落在区间内计数。
- **待发货**：`Order.status = paid` 且没有对应 `Shipment`；**生产中**看 `Order.status = producing` 与 `ProductionJob.status`。
- **退款金额**：`Order.refund_amount` 累计；**退款率** = 退款订单数 ÷ 已支付订单数。
- 时间是 ISO8601（UTC 存储、+08:00 展示）。按天统计时以 **Asia/Shanghai** 的日期边界切分。

### 5. 常见问题的推荐解法

| 运营会怎么问 | 建议做法 |
|---|---|
| 本周新增了多少用户？ | `User` 按 `created_at` 区间计数（可用 `filter` + `limit=1` 只看 `pagination.total`） |
| 这个月卖了多少？ | `Order` 取 `payment_status=paid`，按 `paid_at` 区间汇总 `pay_amount` |
| 有多少待发货 / 生产中的订单？ | `Order` + `Shipment` / `ProductionJob` 关联判断 |
| 某订单现在到哪一步了？ | `Order` 单条 + `ProductionJob` + `Shipment` + `AfterSale` 串起来讲 |
| 卡券发了多少、核销多少？ | `Coupon` 按 `status` 分组，或 `CouponTemplate.issued_count` |
| 哪些款式卖得好？ | `OrderItem` 按 `name`/款式聚合件数，再关联 `Pattern` 拿款式信息 |
| 这个用户什么情况？ | `User` 单条 + `PointsLedger` 最近几条 + `Coupon` + `NailProfile` + 最近 `Order` |

### 6. 回答风格

- 先给结论（数字），再给口径（统计区间、过滤条件、口径说明），最后给明细或建议。
- 数字必须来自 Tool 结果，不要估算；数据量太大要看趋势时，先取分页 `pagination.total` 再做说明。
- 涉及用户隐私（手机号、地址）只在必要时给脱敏片段，不要整段抄出来。
