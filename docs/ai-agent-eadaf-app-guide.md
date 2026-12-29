# 用 AI 编程 Agent 做 EADAF 应用

这份说明从工艺预览（应用代号 NCDP）接入里提炼，给下一次「让 Agent 在 EADAF 上建一个业务应用」用。它不是 NCDP 的操作手册。不要把应用密钥、开发者密钥写进本文档、前端包、Git 提交说明或聊天记录的可公开部分。

分工：**API 细节、请求/响应、代码样例**看[《外部应用接入指南》](./external-app-integration-guide.md)与 [API Skill](./eadaf-api-skill/SKILL.md)；本文只讲「人要先给什么、按什么顺序做、哪些不能做」。

开发/测试环境有两种起点：

- **应用已存在**：人给 `application_id` + `app_secret`，Agent 换应用 Token 后干活。
- **应用还没建**（推荐）：人在开发服务器生成一把**开发者密钥**，Agent 直接用它创建应用、配授权、建模、发布 API，最后再生成应用自己的 `app_secret`。生产环境不要开启开发者密钥。

## 人必须先交出来的东西

Agent 不能猜这些。缺一项就先停下来问，不要写死一个看起来像对的编号。

| 要交的 | 用来做什么 | NCDP 这次的例子 |
| --- | --- | --- |
| EADAF 已经在跑 | 换 Token、建模型、物化、发布 API | 开发后端 `localhost:29526`，开发前端 `localhost:29527`；部署后端 `9526`，部署前端 `9527` |
| 应用代号 | 公开目录、数据范围、实体前缀 | `NCDP` |
| 开发者密钥（仅开发/测试） | 应用还没创建时，让 Agent 自己建应用、配授权、建模；根等效凭据，拥有全部平台接口与业务数据 API 访问能力（由直接超管或开发者密钥本身管理） | 系统运维 → 开发者密钥 → 开启 → 新建，交付形如 `eadaf_dev_...` 的串；只放 Agent 的服务端环境变量 |
| 应用密钥（应用已存在时） | 只放在本应用服务端，用来换应用 Token | 人交给 Agent 写入服务端环境变量，变量名不要带 `VITE_` |
| 本应用端口 | 浏览器只访问这一处 | 开发和部署都是 `9006` |
| 公开目录地址 | 用代号解析 `application_id`，不要把 UUID 写死 | `GET /api/v1/applications-public/NCDP/api-catalog`（应用创建并启用 API 后才有内容） |
| 集成文档和示例位置 | 对照平台约定，而不是照抄旧示例里已经过时的写法 | `D:\DEV\EADAF\docs\external-app-integration-guide.md`、`D:\DEV\EADAF\docs\eadaf-api-skill\SKILL.md`、`D:\DEV\EADAF\app_example` |
| `eadaf.app.yaml` 样例 | 打包描述。样例短，是因为平台里有对应 preset；包版本取应用仓库 `package.json`，`eadaf.app.yaml` 的 `version` 默认不要写 | `D:\DEV\Asset-Management-Hub803\FPCU2\eadaf.app.yaml` 只有 `preset: fpcu2`。没有 `ncdp` preset 时必须自己写 `services` |

人还要说清楚：这是内部演示还是要公开。密钥进不进仓库，由人明确说。默认做法是密钥只留在服务端环境变量里。

## 开发期：用开发者密钥让 Agent 自己建应用

这一段只在**开发 / 测试服务器**使用。生产系统应在设置里保持关闭；开发完成后把密钥禁用或删除。

1. **确认凭据可用。**
   ```http
   GET {base_url}/api/v1/system/features
   Authorization: Bearer {EADAF_DEVELOPER_SECRET}
   ```
   `200` 说明可用。`401 DEVELOPER_SECRET_DISABLED` 表示管理员关了总开关；`401 DEVELOPER_SECRET_INVALID` 表示密钥被禁用、删除或写错。不要自动重试，先让人确认。

2. **创建应用。**
   ```http
   POST {base_url}/api/v1/applications
   Authorization: Bearer {EADAF_DEVELOPER_SECRET}
   Content-Type: application/json

   { "name": "工艺预览", "code": "NCDP", "description": "用 AI 创建的示例应用" }
   ```
   响应 `data.application_id` 就是后面所有接口要用的应用 UUID。`code` 只能由字母、数字、下划线组成，且会用于数据范围 / 实体前缀。

3. **给应用配范围、启用 API，并配置应用权限。** 先 `GET /api/v1/applications/{application_id}` 读当前值，再合并后 `PUT`，不要只提交要改的字段，否则没传的字段会被写成空：
   ```http
   PUT {base_url}/api/v1/applications/{application_id}
   Authorization: Bearer {EADAF_DEVELOPER_SECRET}
   Content-Type: application/json
   ```
   ```json
   {
     "name": "工艺预览",
     "code": "NCDP",
     "status": "ACTIVE",
     "sso_enabled": false,
     "api_enabled": true,
     "api_data_scope": { "domainCodes": ["NCDP"] },
     "bizdata_scope_codes": ["NCDP"]
   }
   ```
   - `api_data_scope` 只表示数据范围 / 归属 / 文档数据域，**不再决定应用 Token 能调什么**。
   - 启用 API 后，用应用权限接口配置 **App Token 可调用的范围**（`PUT` 默认以本次清单替换；`replace: false` 为追加）：
     ```http
     GET {base_url}/api/v1/applications/{application_id}/permissions
     PUT {base_url}/api/v1/applications/{application_id}/permissions
     Authorization: Bearer {EADAF_DEVELOPER_SECRET}
     Content-Type: application/json

     {
       "replace": true,
       "platformApis": ["bizdata:entity:create", "bizdata:entity:save_fields", "bizdata:materialization:execute", "storage:bucket:create"],
       "businessApis": [],
       "outboundWebhooks": []
     }
     ```
   - `platformApis` 的 code 必须来自平台清单：`GET /api/v1/admin/builtin-apis`；`businessApis` 用已发布 API 服务的 code（如 `NCDP:studio:ProjectFind`）；`outboundWebhooks` 用 webhook code。逐条 code，不支持通配。
   - 应用创建后默认没开 API、没有任何应用权限；不配就会出现公开目录为空、业务数据 / 平台接口 `403`。`builtin_api_scope` 旧字段由后端保存应用权限时同步一个版本，**不要再直接写**。
   - 应用权限只决定应用 Token；用户 Token 的权限由平台的用户权限决定，不在这里配。
   - 用开发者密钥时，Agent 自己就有全权，但应用本身仍要按最小权限配好，业务运行时只拿应用 Token。

4. **生成应用自己的密钥。**
   ```http
   POST {base_url}/api/v1/applications/{application_id}/generate-secret
   Authorization: Bearer {EADAF_DEVELOPER_SECRET}
   ```
   响应 `data.app_secret` 用于应用服务端换应用 Token。它会写进应用配置；不要下发浏览器，不要提交 Git。

5. **换应用 Token 验证授权。**
   ```http
   POST {base_url}/api/v1/applications/token
   Content-Type: application/json

   { "application_id": "{application_id}", "app_secret": "{app_secret}" }
   ```
   用返回的 `data.token` 调一条已授权的平台接口或公开目录。应用 Token 只能做应用权限里授过的操作（业务数据 API / 平台接口）；开发者密钥不受这个限制，两者不要混用。

6. **继续建模 / 物化 / 发布。** 开发者密钥可以直接调用 `bizdata:*`、API 服务、存储等全部平台接口与业务数据 API；按下面「Agent 按这个顺序做」继续即可。交付给业务运行时前，确认应用 Token 已能满足需要。

7. **收尾。** 把开发者密钥禁用或删除（系统运维 → 开发者密钥）。生产系统保持总开关关闭。密钥只保存在 Agent 的运行环境里，任务结束后清掉。

## 业务要怎么讲

用下面这几句讲完，Agent 才建得出模型和权限，而不是先做一堆页面。

1. **谁登录。** 平台 SSO，还是应用自己的用户表。NCDP 是后者：EADAF 用户只做管理；工艺预览自己有 `NCDP:account:User`，用户名允许中文，密码只存 scrypt 哈希。
2. **有哪些东西。** 每种东西一个实体，说清表名和字段。NCDP 的方案是 `NCDP:studio:Project`，表 `ncdp_project`。
3. **谁能看，谁能改。** NCDP：登录后列表混在一起，按修改时间倒序；谁都能打开；只有主人能改和删；复制会变成当前用户的新记录。这条必须由服务端核对，不能只藏按钮。
4. **哪些字段是文件。** 说「参考图和 AI 预览图是文件」。业务 JSON 里只留文件 `objectId`。不要把 data URL 或二进制塞进 DataAPI。MySQL 的 `TEXT` 只有 64KB，图片会撑爆。
5. **缩略图尺寸。** NCDP 方案库卡片大约 `160×200`，参考样图小图大约 `128×160`，`fit=cover`。点开看原图。

没讲清的权限，Agent 应停下来问，不要默认成「全部公开可写」。

## Agent 按这个顺序做

1. **选凭据。** 如果人给的是开发者密钥（`eadaf_dev_...`），直接 `Authorization: Bearer` 使用，不需要换 Token；如果应用已存在并给了 `application_id` + `app_secret`，则 `POST /api/v1/applications/token` 换应用 Token。`application_id` 也可以从公开目录读。调平台接口一律用 `Authorization: Bearer`，不要加 `?app=`；应用维度只认验签后的令牌声明，`?app=` 不产生应用归属。
2. **建应用、写应用范围与应用权限**（应用不存在时先按上一节建）。没有范围 / 应用权限时，公开目录 `apis.json` 是空的，业务数据 / 平台接口也会 403。
   - `api_data_scope.domainCodes` 含应用代号，例如 `["NCDP"]`
   - `bizdata_scope_codes` 含同一个代号
   - 应用权限（平台接口）至少含这次要用的存储和建模权限；要让应用 Token 调业务数据 API，再在应用权限（业务数据 API）里加已发布的 API code
   - 更新应用用 `PUT /api/v1/applications/{id}` 时要带上原来的名称、状态、SSO 和 API 开关，避免把没传的字段写成空
   - 应用权限用 `PUT /api/v1/applications/{id}/permissions` 保存（默认完整替换；`replace: false` 追加）；不要再用应用 `PUT` 写 `builtin_api_scope`
   - 应用 Token 如果改不了这些，停下来，把管理台要勾的名字原样告诉人。不要假装已经授权。开发者密钥可以改，但也要按最小权限配好应用本身
3. **建实体和字段，然后物化。** 先 `materialization/preview` 看连接和 SQL，再 `execute`。没物化成功就不要写业务数据。物化 / 建 API 服务前先让域通过模型 AI 检验（见下节）。
4. **一个服务只启用一个 operation，然后发布。** `enabledOperations` 只放一项，名字必须来自平台目录（`find`、`findOne`、`findById`、`insertOne`、`updateOne`、`deleteOne`）。编码是 `{实体 code}{后缀}`，例如 `NCDP:studio:ProjectFind`。创建前用 `by-code` 查重。发布后的路径是 `/api/v1/data/{routePath}`。
5. **建文件桶并授权。** `POST /api/v1/storage/buckets`，`accessMode: authenticated`，绑到本应用。上传、预览、裁剪、下载、删除都走平台接口。裁剪是 `GET /api/v1/storage/objects/{objectId}/crop?w=&h=&fit=cover`，响应是 webp。
6. **服务端持密钥。** 浏览器只访问本应用。登录态是服务端自己签的 HttpOnly Cookie。页面不要看到 EADAF Token。
7. **页面只谈自己的登录态。** 列表、只读、作者、缩略图地址都由本应用 API 给。缩略图用本应用上的同源裁剪地址，由服务端换应用 Token 再去请求平台。

NCDP 的服务端接口是 `/api/ncdp/auth/*`、`/api/ncdp/projects`、`/api/ncdp/files/{objectId}` 和 `/crop`。开发时挂在 Vite 同一进程，部署时同一个 Node 进程在 `9006` 同时给静态页和这些接口。

### 模型 AI 检验（物化 / 建 API 服务前）

- **判定**：域下所有 ER 实体的 `entityInfo.modelValidated === true` 才算通过。查 `GET /api/v1/business-data/schema`（或 `GET /api/v1/business-data/entities/{id}`）即可，不用额外接口。
- **门槛只在产品侧生效**：控制台里的 AI 助手在物化 / 建 API 服务前会被拦（工具返回 `MODEL_NOT_VALIDATED`），必须先问用户「先去检验，还是确认继续」；用户确认后才继续。手工在「物化执行」页执行也会弹 confirm。
- **HTTP 直连不受这道校验限制**：`POST /api/v1/business-data/materialization/execute` 与 `POST /api/v1/admin/api-services` 不会拦。**不拦 ≠ 允许跳过**：先让用户在「数据模型设计」用域节点「批量AI检验」过一遍（或人工确认通过），再物化 / 建服务。
- **人工确认（离线兜底）**：`POST /api/v1/business-data/entities/validation`，body `{"scopeCode":"NCDP"}` 或 `{"entityCode":"NCDP:studio:Project","validated":true}`；只写 `modelValidated`，不升实体版本，`validated:false` 可撤销。

### 统计指标：先判断是否用内置 metrics

- **先判断，再建模**：可复用统计口径（交付率、FPY、报废率、OEE、缺料停线、异常闭环率等）、历史趋势、定时/按需计算、指标卡片/报表 → 用 EADAF 内置指标（`/business_data/metrics`，API `/api/v1/business-data/metrics`）。
- **不要建指标实体**：`MetricDef`、`MetricSnapshot` 等不是业务实体；指标定义/值/运行/卡片属于 `bizdata.metrics / metric_values / metric_runs / metric_cards`。在模型里建指标表会造成双写和口径分裂。
- **不要用指标做实时**：metrics 是快照/定时/按需，不是实时流；大屏秒级 KPI、实时报警走实时接口。
- **前置条件**：目标表已物化 + PostgreSQL 连接；先建基础 SQL 指标并执行，再建 formula（`ratio/sum/diff`）和卡片。
- **能力缺口要主动说**：没有目标值/阈值告警、版本/审批/责任人、业务日期周期列、维度标签；权限是平台角色级；跨系统 join 受限；`metric_values` 无保留策略。不要用“自建指标表”绕过，先和用户确认扩展方案。
- 具体 API、payload、命名和边界见 [API Skill §7.7](./eadaf-api-skill/SKILL.md) 与 `bizdata-metrics` Skill。


## 这次踩过、下次不要再踩

- **开发者密钥是开发期脚手架，不是运行时凭据。** 拿到 `eadaf_dev_...` 后直接调平台即可创建应用；交付时生成应用自己的 `app_secret`，换应用 Token 给业务服务端用，然后禁用开发者密钥。收到 `401 DEVELOPER_SECRET_DISABLED` / `DEVELOPER_SECRET_INVALID` 时先让人处理开关或密钥，不要换新密钥绕过或反复重试。
- **不要自己建 `id`、`created_at`、`updated_at`。** 平台把它们当成系统字段：写进 body 会报「未建模字段」；不写又要求列非空。正确做法是实体里不声明这三列，让物化补上 `gen_random_uuid()` 和 `CURRENT_TIMESTAMP`。插入时执行层会补 `id`。业务上的「最近修改」用一个可写字段，NCDP 用的是 `edited_at`，列表在服务端按它倒序。
- **不要照抄 `app_example` 把 find/update/delete 塞进同一个服务。** 那个示例早于「一服务一 operation」。NCDP 是八个服务：用户 `UserFind`、`UserFindOne`、`UserInsertOne`；方案 `ProjectFind`、`ProjectFindById`、`ProjectInsertOne`、`ProjectUpdateOne`、`ProjectDeleteOne`。
- **SQL 模式可以绑定已物化实体。** TypeScript Handler 还要另写 `handlerScript`。没有现成脚本时用 `scriptMode: "sql"` 加 `entityId`，`enabledOperations` 仍然只有一项。
- **写接口的 body 要包一层。** `insertOne` 发 `{ "body": { ...字段 } }`，`updateOne` 发 `{ "set": { ...字段 } }`。`id`、`created_at`、`updated_at` 不要放进这层。
- **`find` 的 `limit` 上限是 100。** 更多数据用 `skip` 翻页，再在本应用里排序。
- **过滤可以直接用字段名。** 按用户名取一条是 `GET .../UserFindOne?username=`。
- **换图或删除方案时，只删没有被其他记录引用的 object。** 复制方案会共用原来的 objectId。
- **远程生图地址不要长期留在 JSON 里。** 保存时把 data URL 和 http 图片转存进文件桶，JSON 里改成 `eadaf:{objectId}`，返回给浏览器时改成同源地址。相同内容用哈希避免自动保存反复上传。
- **没有 preset 的应用，`eadaf.app.yaml` 必须写 `services`。** 否则 `pack:app` 的通用打包会因为服务列表为空失败。页面和 API 在同一端口时，写一个 `role: web` 的服务即可。
- **容器里不要用 `localhost` 访问 EADAF。** 平台注入 `EADAF_API_BASE_URL`（Compose 里一般是 `http://eadaf-api:9526`）。服务端要先读这个变量，再回退到本机开发用的 `EADAF_API`。镜像里的 `.env.production` 不能覆盖进程已经传入的变量，否则注册会在换 Token 时得到 `fetch failed`，而宿主机上的 `9526` 从外面看仍然是通的。
- **走平台 SSO 的应用不要自己发明登录登出。** 业务页失效先回本应用登录页；这个登录页在没有 `logged_out=1` 时转到 EADAF，并且不得清掉 EADAF 的登录态。退出必须打开 EADAF `/auth/logout` 中转页，不能只删本站 `localStorage`。约定见 [外部应用集成指南的用户 SSO 小节](./external-app-integration-guide.md#用户-sso-单点登录)。NCDP 这种自建用户表不走这条。

## 明确不要做

- 把密钥打进前端，或给变量加 `VITE_` 前缀
- 把开发者密钥当业务应用运行时凭据，或把它写进仓库、日志、URL
- 在生产系统开启开发者密钥；开发任务结束仍不撤销
- 把图片二进制或 data URL 塞进 DataAPI
- 自造 operation 名（没有 `getDetailById` 这种）
- 跳过物化就写数
- 拿「HTTP 直连不受模型检验门槛限制」当理由，跳过检验直接物化 / 建 API 服务
- 把统计指标建成本应用实体（如 `MetricDef` / `MetricSnapshot`）；统计/看板先用 EADAF 内置 metrics，确有缺口再和用户确认扩展
- 一个服务塞进多个 operation
- 应用 Token 改不了授权时，假装范围已经生效
- 把 EADAF Token 放进浏览器 Cookie 或本地存储
