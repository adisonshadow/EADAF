---
name: eadaf-api
version: 1.11.0
description: >-
  指导 AI 与外部系统集成方如何正确调用 EADAF 平台 API（鉴权、业务数据 API、参数 filter、
  OpenAPI 发现、用户 SSO、文件存储；以及授权 bizdata 平台接口（内置 API）后在平台外建模、物化、Mock、编排 API 服务）。
  开发/测试环境还可以用开发者密钥让 AI Agent 直接完成应用创建与初始化。
  在对接 EADAF、编写调用脚本、解析 api-docs / apis.json 时使用本 Skill。
---

# EADAF API 调用 Skill

> **版本** `1.11.0` · 面向外部应用后端、AI Agent、自动化脚本。
> 下文路径前都要拼部署地址 `{base_url}`（例：`https://eadaf.example.com`）。
>
> **权限模型（v3）**：**应用 Token 只看「应用权限」**（业务数据 API / 平台接口，不受用户角色、用户权限、绑定组织影响）；**用户令牌按「用户权限」判定**（角色 / 用户 / 组织 / 三员职责 / 全部登录用户多来源并集，业务 API 另有「随应用组织范围」来源）。应用绑定组织影响 SSO 准入与「随应用组织范围」，不影响应用 Token。

## 1. 快速认知

| 概念 | 说明 |
|------|------|
| **应用（Application）** | 平台登记的外部系统，有 `application_id`（UUID）与 `app_secret`（64 位十六进制） |
| **应用 Token** | 用 `application_id` + `app_secret` 换取的 JWT（默认 24h），`type=application`，代表"应用"而非用户；**平台密钥签发**。能调什么只看该应用的**应用权限**（业务数据 API / 平台接口），不受用户角色、用户权限或绑定组织影响 |
| **开发者密钥** | 开发/测试环境专用根等效凭据（由直接超管管理）：管理员在「系统运维 → 开发者密钥」生成一次，直接当 Bearer 使用，拥有全部平台接口与业务数据 API 访问能力；**不是**应用 Token，也不要下发浏览器 |
| **用户令牌** | 终端用户登录后签发的 JWT，代表"某个人"，**由平台密钥签发**（老流程）或平台 RS256 私钥签发（OAuth 授权码流程）；与应用 Token 不能互相替代。能调什么由**用户权限**决定（多来源并集；业务 API 另有「随应用组织范围」来源） |
| **业务数据 API** | 已发布的实体 REST 服务，`/api/v1/data/{routePath}`；应用 Token 需应用权限包含该 API，用户 Token 需用户权限命中 |
| **平台接口（内置 API）** | 平台能力 API（用户、部门、文件、bizdata 建模等）：应用 Token 按应用权限中的平台接口逐条授权；用户 Token 按用户权限（含菜单 / 操作依赖自动带出的平台接口）判定 |
| **公开发现接口** | 免登录：api-catalog / apis.json / api-skill.md，`{key}` = 应用 code 或 application_id |

## 2. 鉴权

### 2.1 换取应用 Token（公开接口）

```http
POST {base_url}/api/v1/applications/token
Content-Type: application/json

{ "application_id": "<UUID>", "app_secret": "<64位十六进制>" }
```

成功 `data.token` 即 JWT。常见失败：`400` 缺参或 `application_id` 非 UUID、`401 无效的 app_secret`、`404 应用不存在`。
应用非 ACTIVE 或未启用 API 时，Token 还能换到，但调任何受保护接口都会 `401 无效的应用令牌`。

**应用 Token 的权限范围**：只看该应用的「应用权限」（业务数据 API / 平台接口），不受用户角色、用户权限或应用绑定组织影响；系统内置应用 `EADAF` 拥有全部权限。未授权调用返回 `403`。用户令牌能调什么由用户权限决定，见 §3.6、§6。

### 2.2 调用受保护 API

`Authorization: Bearer {token}`。`app_secret` 只存在调用方服务端，禁止进前端、Git、日志、URL。

### 2.3 用户 SSO（终端用户登录）

**推荐：OAuth 2.0 授权码 + PKCE**（平台 RS256 私钥签发，业务侧用公钥验签）

1. 浏览器打开 `{frontend}/oauth/authorize?client_id={application_id}&redirect_uri={BFF回调}&response_type=code&scope=openid%20profile&state={state}&nonce={nonce}&code_challenge={challenge}&code_challenge_method=S256`；`redirect_uri` 必须与应用登记值**完全一致**，未登录会先跳登录页。
2. BFF 校验 `state` 后 `POST {base_url}/api/v1/oauth/token`（`grant_type=authorization_code` / `refresh_token`；`client_secret` 支持 post / basic）。返回**扁平** OAuth 结构，不套 `{code,message,data}`：`access_token`、`token_type`、`expires_in`、`refresh_token`、`id_token`、`scope`、`sid`。
3. 验签：`GET {base_url}/.well-known/jwks.json`（RS256 公钥）、`GET {base_url}/.well-known/openid-configuration`。令牌自带 `iss`/`sub`/`aud`/`azp`/`sid`，**不需要** `?app=`。
4. 访问令牌只留在 BFF，不下发浏览器；`code` 一次性，失败不要复用。

**老流程（已停用）**：`/auth/login?app=` 曾用**应用密钥**签发用户 JWT。该路径已不再签发、也不再被接受：

- 应用密钥（`client_secret` / `app_secret` / 旧 `salt`）签发的用户 JWT 调任何受保护接口都会 `401 TOKEN_INVALID`；
- `/auth/login?app=` 兼容入口即使仍能完成登录，下发的也是**平台密钥 HS256** 用户令牌，业务侧**不能**再用应用密钥本地验签；
- 存量接入必须迁移到上面的授权码 + PKCE（平台 RS256 + JWKS），或改为调 `GET {base_url}/api/v1/auth/check` 在线校验。

老流程其余约定（仅迁移期参考）：

- `redirect_uri` 必须是**业务 BFF 回调**，不要填前端页面。
- `redirect_mode`：`POST_REDIRECT`（平台默认，表单 POST）或 `HEADER_REDIRECT`（302 + query）。
- EADAF → BFF 字段：`access_token`、`refresh_token`、`token_type`、`expires_in`、`user_info`（JSON 字符串）；不下发 `app_secret`。
- BFF → 前端建议用 `token`，兼容 `access_token`。二次跳转必须匹配前端路由模式：HashRouter 用 `{frontend}/#/auth/callback?token=...`，BrowserRouter 用 `{frontend}/auth/callback?token=...`（用错模式取不到 token）。
- **应用密钥只用于**应用 Token 换取（§2.1）与 OAuth `client_secret` 客户端认证，**不再用于用户 JWT 的签名 / 验签**；旧 `salt` 同理。
- 登录入口 `{frontend}/auth/login?app={application_id}`；`?app=` 仅做应用上下文校验，且必须与令牌自述的 `application_id` 一致（不一致 `401 APP_CONTEXT_INVALID`），新流程不需要。**应用维度判定（应用组织范围、业务 API 的「随应用组织范围」等）只认验签后的令牌声明；仅凭 `?app=`（包括平台会话令牌附带的 `?app=`）不建立应用归属。**
- 校验用户：`GET {base_url}/api/v1/auth/check` + `Bearer <user_jwt>`，`data` 含 `user_id`/`username`/`role_ids`/`role_codes`/`department_id`；`?app=` 非必需，带上则需与令牌 `application_id` 一致；应用组织范围校验只对验签后的可信应用声明生效。
- OAuth（授权码 + PKCE）访问令牌以 `azp` / `aud` 标识应用，由平台服务端映射到已登记且启用 SSO 的应用后作为可信应用归属；映射不到或存在歧义时不建立应用归属，`?app=` 与声明不一致会 `401 APP_CONTEXT_INVALID`。
- 公开只读信息：`GET {base_url}/api/v1/applications-sso/{application_id}`（含 `redirect_uri`、`redirect_mode`、`protocol`，不含密钥）。

**前端持有用户令牌的接入方（SPA / 桌面端，非 BFF 会话）必读**（否则易出现「用着用着跳 EADAF 登录又自动回首页」）：

- 用户 access token 有效期由平台配置，可能短至 **15 分钟**（如 `expires_in=900`）。业务请求或 `/auth/check` 返回 `401/403` 时，先用 refresh_token 刷新（推荐 BFF 代理 `POST /api/v1/auth/refresh`，body `{ refresh_token, app: <application_id> }`），成功后**重放原请求一次**；只有刷新明确失败（`TOKEN_INVALID` / `SESSION_REVOKED` / 刷新令牌过期或缺失）才清登录态。
- refresh_token 一次一换：刷新成功后必须回写新的 `refresh_token`；并发 401 共用一次刷新（单飞），**多标签页**用 Web Locks 或等价跨页锁串行化，等锁后若本地 refresh_token 已被其它标签页轮换则直接复用新 token 重放；不要重复提交旧令牌，否则会被判重放并撤销整条会话。
- 网络错误 / EADAF 5xx / 429（含 `/auth/check` 返回 503、刷新请求 5xx）不清登录态，等下次重试；不要把「暂不可判定」当会话失效。
- 回跳：401 或路由守卫跳登录前保存当前业务路径（`pathname+search+hash`，建议 sessionStorage + localStorage 双写，勿保存 `/auth/*`）；回调只消费一次（React StrictMode 用 `useRef` 防双跑），只接受站内业务路径；登录页不要无条件覆盖成 `/` 或 `/dashboard`。
- 验收：失效 access + 有效 refresh → 整页刷新与接口 401 均自动续期并留在原页；无 refresh → 回登录且 SSO 后回到原页面（含 query/hash）。详细见 `docs/sso-integration-guide.md` §6.6 / §8 / §10。

### 2.4 开发者密钥（仅开发 / 测试环境）

开发服务器上，管理员可以打开 **系统运维 → 开发者密钥**，创建形如
`eadaf_dev_<12位识别段>_<64位随机串>` 的密钥。明文只在创建时显示一次；之后直接当 Bearer 用，不需要再换应用 Token：

```http
GET {base_url}/api/v1/applications
Authorization: Bearer eadaf_dev_xxxxxxxxxxxx_xxxxxxxx...
```

- **权限**：根等效凭据，拥有全部平台接口与业务数据 API 访问能力（应用管理、bizdata 建模 / 物化、API 服务、文件存储、系统设置等），不受用户权限 / 应用权限限制；其创建、明文查看、启停与删除由直接超管（`SUPER_ADMIN`）或开发者密钥本身执行。
- **身份**：代表"开发工具 / AI Agent"，不是终端用户，也不是业务应用。审计日志会记为 `DEVELOPER_SECRET`。
- **失效**：管理员关闭总开关、禁用或删除该密钥后立即返回 `401`，错误码为 `DEVELOPER_SECRET_DISABLED` / `DEVELOPER_SECRET_INVALID`。
- **生产禁用**：生产系统应保持关闭。密钥只放服务端环境变量或密钥管理（如 `EADAF_DEVELOPER_SECRET`），不要进前端、Git、日志、URL 或公开聊天记录。
- **推荐用法**：开发期让 Agent 用开发者密钥自动创建应用、配置数据范围（`api_data_scope` / `bizdata_scope_codes`）与应用权限（业务数据 API / 平台接口；旧 `builtin_api_scope` 已迁为应用权限）、建模并发布 API；业务应用真正运行时仍用 `application_id` + `app_secret` 换应用 Token（§2.1），初始化完成后禁用或删除开发者密钥。

### 2.5 第三方集成密钥（面向外部应用）

先统一两个称呼：

- **平台应用**：基于 EADAF 开发、在「平台应用」（`/service_provider`）登记的应用，用应用 Token 调用。
- **外部应用（第三方应用）**：与 EADAF 技术栈无关、只通过 API 交互的系统，在「系统运维 → 外部应用」登记并签发集成密钥。

外部厂商不应该拿应用 Token（权限过粗）或开发者密钥（全权主体）。管理员在
**系统运维 → 外部应用和密钥** 为某个平台应用签发一把集成密钥：

```
eadaf_pk_<12 位识别段>_<64 位随机串>
```

- **用法**：直接当 Bearer 用，不需要换 Token：`Authorization: Bearer eadaf_pk_…`。
- **能调什么**：只有 API 服务「对外访问」里**「允许的第三方应用」包含这把密钥**的接口；未勾选一律 `403 APP_NOT_ALLOWED`。它独立于用户权限 / 应用权限两套模型，互不影响。
- **平台应用不在这里授权**：平台应用的应用 Token 能否调用业务 API，由该应用的「应用权限 → 业务数据 API」决定；API 服务表单只保留第三方应用（集成密钥）名单。
- **与用户 / 平台应用调用互不影响**：同一个服务可以既给用户、平台应用调用，又开放给外部应用；用户 Token 按用户权限判定，平台应用 Token 按应用权限判定，集成密钥按第三方应用名单判定。
- **生命周期**：可设过期时间与每分钟调用上限；禁用/删除后立即 `401`（`INTEGRATION_KEY_INVALID` / `INTEGRATION_KEY_DISABLED` / `INTEGRATION_KEY_EXPIRED`）。轮换会新建一把并给旧密钥 7 天宽限期，**新密钥自动继承旧密钥的 API 授权**。
- **明文与高危操作**：创建、轮换、重新生成与查看完整密钥仅直接超管可操作，每次查看会写操作日志；获授权的管理员只能看到掩码并做元数据 / 启停 / 改名等操作。
- **采集管道**：集成密钥也可提交 ingest，管道若开启来源限制，按应用白名单判定。

## 3. 业务数据 API

### 3.1 调用路径

`GET {base_url}/api/v1/data/{routePath}`（带 `Authorization: Bearer {token}`）。

`routePath` 由服务 `code` 推导：`:` 换成 `/`（`sales:order:OrderFind` → `sales/order/OrderFind`），REST 后缀直接接在后面（`.../sales/order/OrderFind/{id}`）。多 operation 服务用 `?operation=` 指定；单 operation 可省略（按 HTTP 方法推断）。

### 3.2 operation 目录与可执行范围

| operation | HTTP | 路径后缀 | 说明 |
|-----------|------|----------|------|
| `find` | GET | `''` | 分页列表，参数 `limit`/`skip`/`filter`，响应见 §3.3 |
| `findOne` | GET | `/one` | 按 `filter` 等值取一条 |
| `findById` | GET | `/{id}` | 也兼容 `?id=` |
| `count` / `countDocuments` | GET | `/count` | 计数，参数 `filter` |
| `exists` | GET | `/exists` | 内部走 `findOne`，返回 `{ item }`（命中为行，否则 `null`），不是布尔值 |
| `insertOne` / `create` | POST | `''` | 两者运行时等价，只建其中一个 |
| `updateOne` | PATCH | `/{id}` | body 传 `set` 或 `body` |
| `deleteOne` | DELETE | `/{id}` | 兼容 `POST /{routePath}` + `{"id":"..."}` |

这组是网关 SQL 模式（`scriptMode: sql`，绑定物化表）下可放心使用的 operation。目录里另有 `insertMany`、`updateMany`、`deleteMany`、`replaceOne`、`save`、`clone`、`distinct`——调用会 `400`；`aggregate` 返回 `200` 但 `data:null`。要这些语义只能用 TypeScript Handler 自行实现。

错误（含 `405`，如该服务未启用对应访问协议）一律返回 JSON 信封，不是纯文本。

### 3.3 响应外壳与分页

成功恒为 `{"code":200,"message":"调用成功","data":{...}}`；`find` 的 `data` 固定为：

```json
{ "items": [ ], "pagination": { "total": 53, "page": 1, "pageSize": 10, "totalPages": 6, "hasNext": true } }
```

请求侧分页参数是 **`limit`（默认 20）+ `skip`（默认 0）**。不要改用 `page`/`pageSize`/`size`——它们会被当成字段过滤条件拼进 `WHERE`；`limit`/`skip` 也别放进 `filter`。

自定义 SQL 的 `definitionScript` 只写条件与排序，**不要**写 `LIMIT`/`OFFSET`（含 `:limit`/`:skip`）：网关外层统一分页并剥离末尾分页子句，写了也不生效。

### 3.4 参数传递

| 方式 | 写法 | 场景 |
|------|------|------|
| Query | `?limit=20&skip=0&operation=find&filter={"status":"open"}` | GET / HEAD / DELETE |
| JSON Body | `{"body":{...}}`、`{"set":{...}}`、`{"id":"..."}` | 写操作 |
| `parameters` 包裹 | `{"parameters":{"filter":{"status":"pending"}}}` | 与测试页一致，推荐 |

对象型参数在 query 里是 JSON 字符串，或按 OpenAPI 展开（`filter[k]=v` 也支持）。

写操作值必须放在 `body` 或 `set` 里，字段名必须与实体 **fieldKey**（物化表列名）一致；传入未建模字段直接 `400`，`body` 为空也 `400`。读写请求的授权判定见 §3.6：应用 Token 按应用权限、用户 Token 按用户权限（含「随应用组织范围」），默认拒绝。

### 3.5 SSE 流式（只读）

`GET {base_url}/api/v1/stream/data/{routePath}?operation=find` + `Bearer {token}`。

服务须启用 `sse` 访问协议（否则 `405`）。事件顺序 `meta` → `item`（多条）→ `done`；非列表结果改为 `result` + `done`。写类 operation 直接 `400`。

### 3.6 业务数据 API 的权限判定（权限 v3）

**应用 Token**：只看该应用的「应用权限 → 业务数据 API」是否包含本 API 的 code。包含即放行，不检查用户角色 / 组织，也不受应用绑定组织影响；系统内置应用 `EADAF` 拥有全部业务 API。未授权返回 `403`，`error_code: APP_NOT_ALLOWED`（`该 API 未在应用权限中授权给该应用`）。第三方集成密钥不按应用权限判定，见 §2.5。

**用户令牌**：按统一用户权限判定，默认拒绝。来源包括全部登录用户 / 角色 / 用户 / 组织（可含下级） / 三员职责，多个来源取并集；直接绑定 `SUPER_ADMIN` 的用户不受权限项限制。业务 API 额外支持「随应用组织范围」来源（`app_bound_org`），命中需同时满足：

1. 该业务 API 已开通「随应用组织范围」来源（旧 `mode=none` 已回填，可在权限管理中收回）。
2. 令牌带**验签后的可信应用归属**（平台 SSO 用户令牌的 `application_id`；OAuth 访问令牌的 `azp` / `aud` 经服务端映射到真实应用）。仅凭 `?app=` 或未验签的声明不算。
3. 该应用处于 ACTIVE、已启用 API，且应用权限包含这个业务 API。
4. 用户通过该应用的组织范围校验：应用未绑定组织则放行该应用的 SSO 用户；已绑定则用户所属组织须位于任一绑定组织及其下级内，且组织有效。

应用 Token 与用户令牌互不影响：应用绑定 / 解绑组织不改变应用 Token 的能力，只改变 SSO 准入和「随应用组织范围」。用户 Token 未命中返回 `403`，`error_code: PERMISSION_DENIED`（`无权访问该 API 服务：未开通该业务 API 的用户权限`）。

**升级兼容**：旧 API 服务内部策略 `mode=none` 默认迁为「随应用组织范围」，比旧行为收紧（旧版任意登录用户令牌可调、不校验应用组织）；旧 `role` / `department` 行对真实用户令牌从未生效，升级不自动启用，需管理员显式开通。平台内部不经应用的直调，需显式开通「全部登录用户」或对应角色 / 用户。新建业务 API 默认带「随应用组织范围」来源，但至少一个应用的应用权限包含它后才可能命中。

## 4. `filter` 查询参数

`find`、`count`、`findOne`、`exists` 等读操作支持字段**等值**过滤。

### 4.1 写法（GET 三种等价）

```http
GET .../sales/order/OrderFind?limit=20&skip=0&filter={"status":"open"}   # JSON 字符串
GET .../sales/order/OrderFind?status=open                               # 顶层字段
GET .../sales/order/OrderFind?filter[status]=open                       # bracket
```

POST / 测试页传对象：`{"limit":20,"skip":0,"filter":{"status":"open"}}`。

### 4.2 优先级：顶层 > filter

顶层同名字段胜出（`stationNo=D01` 会盖掉 `filter.stationNo`）；自定义 SQL 同理，顶层优先填 `:stationNo`。
顶层标量字段（除 `limit`/`skip`/`filter`/`body`/`set`/`id`/`field`/`pipeline`/`operation`/`app` 这类结构性参数）也会进外层等值 `WHERE`。

### 4.3 自定义 SQL 的 `:param`

- 优先在**顶层**传同名参数完成 SQL 替换；
- 顶层未传时，`filter.同名` 会自动回填（自 v1.0.0 起）；
- 已在 SQL 中作为 `:param` 的字段，不再进外层 `WHERE`。

### 4.4 物化表（无自定义 SQL）

`filter` 转成 `WHERE col = $n`（`null` → `IS NULL`）。只支持标量等值，不支持范围/模糊/嵌套操作符。

### 4.5 常见错误

| 写法 | 结果 |
|------|------|
| `filter` 传非法 JSON 字符串 | `400` 参数校验失败 |
| 服务 SQL 必填 `:status` 没传、也没进 `filter` | `400 自定义 SQL 包含未填写的参数: :status` |
| 期待 `filter` 模糊匹配 | 实际为等值匹配 |

## 5. API 发现

对应用 `{key}`（code 或 application_id，应用须已启用 API）：

| 用途 | 路径 |
|------|------|
| 本 Skill（Markdown，响应头 `X-EADAF-Api-Skill-Version`） | `GET {base_url}/api/v1/applications-public/{key}/api-skill.md` |
| OpenAPI 3.0（纯对象，无信封） | `GET {base_url}/api/v1/applications-public/{key}/apis.json` |
| 结构化目录 | `GET {base_url}/api/v1/applications-public/{key}/api-catalog` |
| 人类页面 / 本 Skill 页 | `{frontend}/public/applications/{key}/api-docs` 与 `.../api-docs/api-skill` |

`api-catalog.data` 含 `services[].operations[]`（`operation`、`httpMethod`、`routePattern`、`parametersSchema`、`mockParameters`/`requestExample`、`responseInterface`、`responseSchema`、`responseExample`）、`builtinApis[]`（只含已授权 code）等。

目录里还可能有：

| 字段 | 含义 |
|------|------|
| `collectionApis[]` | 可调用的采集管道（ingest） |
| `outboundWebhooks[]` | 关联的「推送外部」（出站推送），仅文档页展示 |
| **`externalApis[]`** | **应用自建/托管、平台发现不了的外部接口**（如 BFF 的集成接口）；带 `code`（`METHOD /path`）、`baseUrl`、`fullPath`、`authType`、`authNote`、请求响应结构与示例 |
| `externalServers[]` | 上述接口用到的服务地址集合 |

`apis.json` 里外部接口的 operation 带 `x-eadaf-api-kind: "external"`、`x-eadaf-auth-type`、`x-eadaf-base-url`，并用 **operation 级 `servers`** 写服务地址（不同接口可能不同源）。

**构造请求以 `parametersSchema` 为准，以 `mockParameters` / `requestExample` 为样本**；`routePattern`（如 `/:id`）就是 §3.2 的路径后缀。

## 6. 平台接口（内置 API）

`GET {base_url}/api/v1/users?page=1&size=20`、`GET {base_url}/api/v1/departments/tree`。

完整清单与参数看 `api-catalog.builtinApis[]`。

**应用 Token**：在应用页「应用权限 → 平台接口」逐条授权对应 code（如 `user:account:list`、`organization:department:tree`），不支持通配。命中即放行，**不受用户角色 / 用户权限 / 组织绑定影响**；系统内置应用 `EADAF` 拥有全部权限。未授权返回 `403`，`error_code: APPLICATION_API_FORBIDDEN`（`无权访问该内置 API：应用未开通 <code>`）；管理面 / 不可授予应用的能力返回 `403 APPLICATION_API_NOT_GRANTABLE`。升级前已存在的高风险授权以「历史豁免」保留运行，不能新增 / 导入。应用权限以 `application_permissions` 为事实源（过渡期兼容旧 `builtin_api_scope`）。

**用户令牌**（管理台 / BFF 代用户调用）按统一用户权限判定：

- 权限项为 `PLATFORM_API`，可开通给角色 / 用户 / 组织（可含下级）/ 三员职责（仅三员模式启用时生效）/ 全部登录用户，多个来源取并集，**默认拒绝**；
- 未开通返回 `403`，`error_code: BUILTIN_API_FORBIDDEN`（`无权访问该内置 API：未开通 <code>`）；
- 菜单 / 操作权限被开通时，其依赖的平台接口自动生效（依赖闭包）；收回菜单 / 操作后，仅被它依赖的接口随之失效，直接开通或其他依赖仍保留；
- 用户角色 / 组织 / 三员职责一律**以数据库为准**，不采信令牌自带声明；直接绑定 `SUPER_ADMIN` 的用户不受权限项限制，但账号状态与三员菜单职责隔离仍然生效；
- 管理台能力（应用管理、应用权限、用户权限开通等）只能开通给显式角色 / 用户 / 组织 / 职责，不支持「全部登录用户」，且受授权上限与管理范围约束；应用管理类能力初始仅直接超管持有（可由超管开通），用户权限开通初始按三员职责由 `system_admin` 可写、`security_admin` 只读（三员开启时生效）；管理台接口不接受应用 Token / 集成密钥；
- 旧 `builtin_api_configs.access_restriction` 已迁为用户权限：`mode=none` → 全部登录用户，`role` / `department` / `duty` → 对应来源；未配置保持默认拒绝。旧表保留一个版本用于回滚，**不再作为判定事实源**。升级后个别用户暂时调不通原接口时，请管理员在「权限管理」确认开通。

## 7. 用 bizdata 平台接口在平台外交付

管理员在应用页「应用权限 → 平台接口」把 `bizdata:*` 等具体 code 逐条授权给应用后，外部后端 / AI 不必打开控制台即可完成建模 → 物化 → Mock → 编排 API 服务。未授权 code 一律 `403`。

如果开发 / 测试服务器上已经拿到**开发者密钥**（§2.4），可以跳过逐条授权，直接按本节流水线执行；但正式运行的应用仍应回到最小授权 + 应用 Token。

推荐流水线：`exists 探活 → 建模（实体/字段）→ 数据库连接 → 物化预览/执行 → Mock 数据 → 创建服务（draft）→ check-handler / test → publish → 按 §3 调用`。

### 7.1 探活（恒 `200`，看 `data.exists`；命中就走 get/update，不要再 POST create）

| 目的 | 方法 | 路径 | permission code |
|------|------|------|-----------------|
| Scope 下是否已有实体 | GET | `/api/v1/business-data/scopes/exists?code=` | `bizdata:scope:exists` |
| 实体 code 是否存在 | GET | `/api/v1/business-data/entities/exists?code=` | `bizdata:entity:exists` |
| 枚举 code 是否存在 | GET | `/api/v1/business-data/enums/exists?code=` | `bizdata:enum:exists` |

### 7.2 数据模型

| 步骤 | 方法 | 路径 | permission code |
|------|------|------|-----------------|
| 全量模型快照 | GET | `/api/v1/business-data/schema` | `bizdata:entity:schema` |
| Scope 列表 | GET | `/api/v1/business-data/scopes` | `bizdata:scope:list` |
| 创建实体 | POST | `/api/v1/business-data/entities` | `bizdata:entity:create` |
| 保存字段 | PUT | `/api/v1/business-data/entities/{id}/fields` | `bizdata:entity:save_fields` |
| 创建枚举 | POST | `/api/v1/business-data/enums` | `bizdata:enum:create` |
| 创建关系 | POST | `/api/v1/business-data/relations` | `bizdata:relation:create` |

实体最小体 `{"code":"sales:order:Order","label":"订单"}`；`code` 用冒号分层（`Scope:…:Entity`）。**字段 `fieldKey` 就是物化列名**，数据 API 写字段必须与之一致（§3.4）。

### 7.3 物化

| 步骤 | 方法 | 路径 | permission code |
|------|------|------|-----------------|
| 连接列表 / 创建 / 测连 | GET / POST / POST | `/api/v1/business-data/database-connections`、`/{id}/test` | `bizdata:connection:list` / `create` / `test` |
| 预览 / 执行 / 状态 | POST / POST / GET | `/api/v1/business-data/materialization/preview`、`/execute`、`/status` | `bizdata:materialization:preview` / `execute` / `status` |

`preview` 与 `execute` 都传 `{"entityIds":["<uuid>"],"connectionId":"<uuid>","targetSchema":"可选"}`。目标 Schema/库不存在返回 `409`，确认后带 `createTargetIfMissing:true` 重试。先 `preview` 再 `execute`。

> **模型检验门槛只拦 AI 工具链，不拦 HTTP 直连。**
> 控制台里的 AI 助手在物化 / 建 API 服务前，会先要求该域实体都通过「模型 AI 检验」；未通过时 AI 工具返回 `MODEL_NOT_VALIDATED`，需先检验或由用户明确确认后才继续。
> 本 Skill 走 **HTTP 直连**，`POST /api/v1/business-data/materialization/execute`（以及 `POST /api/v1/admin/api-services`）**不会**做这道校验，脚本 / 其他客户端可照常调用。
> 门槛是产品侧的建模质量约定：直连时请自行确认目标实体已通过检验——`GET /api/v1/business-data/schema` 或 `GET /api/v1/business-data/entities/{id}` 看 `entityInfo.modelValidated === true`，避免把半成品模型直接物化。

### 7.4 Mock 数据

物化成功后向物理表插入测试行（列名必须是 fieldKey）：

```http
POST {base_url}/api/v1/business-data/materialization/tables/{entityId}/mock-data?connectionId={connectionId}

{ "rows": [ { "orderNo": "MOCK-001", "status": "open" } ] }
```

也可传 `rowCount` 让服务生成占位行；浏览已有数据用 `GET .../materialization/tables/{entityId}/rows?connectionId=`。Mock 只用于联调，正式写入走已发布的数据 API（§3），才有校验、权限与审计。

### 7.5 编排 API 服务

| 步骤 | 方法 | 路径 |
|------|------|------|
| **operation 目录（必读）** | GET | `/api/v1/admin/api-services/operations/catalog` |
| 列表 / 创建 draft | GET / POST | `/api/v1/admin/api-services` |
| 读 / 改 / 删 | GET / PATCH / DELETE | `/api/v1/admin/api-services/{id}` |
| 按 code 读 | GET | `/api/v1/admin/api-services/by-code/{code}` |
| Handler 语法检查 | POST | `/api/v1/admin/api-services/check-handler` |
| 测试上下文 / 生成参数 / 存 Example | GET / POST / PUT | `.../{id}/test-profile`、`.../suggest-test-params`、`.../test-mock-parameters` |
| **执行测试** | POST | `/api/v1/admin/api-services/{id}/test` |
| 发布 / 停用 / 启用 | POST | `.../{id}/publish`、`.../{id}/disable`、`.../{id}/enable` |

```http
POST {base_url}/api/v1/admin/api-services
{ "scopeCode": "sales:order", "serviceSlug": "OrderFind", "name": "订单列表",
  "entityId": "<entity-uuid>", "connectionId": "<connection-uuid>",
  "enabledOperations": ["find"], "scriptMode": "typescript" }
```

**硬规则（违反会 400 / 白建）**

- operation 名必须来自 `operations/catalog`，禁止自造（没有 `getDetailById` / `inertOne`）。
- **一个服务 = 一个 operation**，`enabledOperations` 只放一项。
- `code` 至少两段、每段字母开头且仅字母数字下划线；调用路径由 code 自动生成（冒号→斜杠），改 code 就改路径。code 重复返回 `409`。
- `entityId` 须是 ER 表实体且已物化；自己写 `definitionScript` 时可跳过物化校验。
- 创建 draft 时给 `scopeCode` + `serviceSlug`（或直接 `code`）、`name`、`enabledOperations`、`scriptMode`（`sql` / `typescript`，TS 必须给 `handlerScript`）；绑定物化表时再给 `entityId` + `connectionId`。TS Handler 保存前先 `check-handler`，请求参数以 `requestParameterInterface` 为准。
- 创建前用 `GET .../admin/api-services?codePrefix=` 或 `by-code/{code}` 查重。

**每个已物化实体默认建这套 CRUD**（用户未指定子集时；已存在就 skip）：按 §3.2 的 `find`、`findOne`、`findById`、`exists`、`insertOne`、`updateOne`、`deleteOne` 各建一个服务。批量/整行替换等见 §3.2 末段，SQL 模式跑不通，不要默认群建。
命名建议 `code = {实体 Scope}:{实体末段}{后缀}`，后缀 `Find` / `FindOne` / `FindById` / `Exists` / `InsertOne` / `UpdateOne` / `DeleteOne`（例：`sales:order:Order` → `sales:order:OrderFind`）。

测试：`POST /api/v1/admin/api-services/{id}/test`，body `{"operation":"find","parameters":{"limit":20,"skip":0}}`。写类 operation 默认在事务中回滚（控制台可关）。`publish` 后对外入口即 §3 的 `/api/v1/data/{routePath}`——**不要**拿 admin `/test` 当生产接口。

### 7.6 约束

- 先读 `api-catalog` / `apis.json`，对照 `parametersSchema` 与 Example，不臆造字段名。
- 没有写权限时不要尝试"先建表再补授权"；不要跳过物化直接对未物化实体发写请求。
- 编排时：operation 来自目录、一服务一 operation、按上面套件建 CRUD 并查重。

### 7.7 统计指标（metrics）：优先使用内置指标

EADAF 内置指标模块（前端 `/business_data/metrics`，API `/api/v1/business-data/metrics`），负责指标定义 → 执行 → 值/运行记录 → 指标卡片/看板。**统计指标不要自建 `MetricDef` / `MetricSnapshot` 等实体**；逻辑模型里建指标表会和平台的 `bizdata.metrics` 双写。

**先判断：什么时候用**

| 场景 | 选择 |
|---|---|
| 可复用口径（交付率、FPY、报废率、OEE、缺料停线、异常闭环率等），需要报表/看板/详情同源 | ✅ 内置 metrics |
| 需要历史趋势、日结/小时结、定时或按需计算 | ✅ 内置 metrics |
| 公式指标（分子/分母、合计、差额）复用基础指标 | ✅ 内置 metrics + formula |
| 页面明细查询、单条记录、一次性临时统计 | ❌ 数据 API / API 服务 |
| 大屏秒级实时 KPI、实时报警 | ❌ 实时接口/推送；metrics 不是实时流 |
| 指标需要目标值、基线、阈值告警、审批、版本、责任人 | ❌ 先确认平台扩展；PCS 类应用放业务告警/指标字典，不要自建指标实体 |

**前置条件**

- 指标基于**已物化**的 PostgreSQL 表；逻辑模型阶段只能建定义，不能执行；
- SQL 指标必须提供 `connectionId` + `queryScript`，查询返回 `value`（必需），可选 `dimension_key`；
- 权限：`business_data:metrics:view` / `manage` / `execute`（按实际操作逐条授权）。

**命名与类型**

- code 用冒号分层：`Scope1:Scope2:metric_name`，如 `sales:order:paid_count`；列表/看板按 code 分层和分组，scope 前缀取第一段；
- `metricType=sql`：直查物化表；`metricType=formula`：`op` 仅支持 `ratio` / `sum` / `diff`，依赖指标必须已存在；
- `computeMode`：`scheduled` / `on_demand` / `both`；
- `scheduleType`：`manual` / `hourly` / `daily` / `cron`（cron 表达式放 `scheduleConfig.expression`）；
- `dimension_key` 只是字符串编码，无维度标签；需要可读维度时约定 `line:L1`、`shift:A` 等并在展示层映射。

**API 速查**

| 目的 | 方法/路径 |
|---|---|
| 列表/创建 | `GET/POST /api/v1/business-data/metrics` |
| 读/改/删 | `GET/PATCH/DELETE /api/v1/business-data/metrics/{id}` |
| 执行 | `POST /api/v1/business-data/metrics/{id}/execute` |
| 运行记录 | `GET /api/v1/business-data/metrics/{id}/runs` |
| 历史值/最新值 | `GET /api/v1/business-data/metrics/{id}/values`、`/value` |
| 卡片列表/创建 | `GET/POST /api/v1/business-data/metrics/cards` |
| 看板 | `GET /api/v1/business-data/metrics/dashboard` |

创建 SQL 指标（示例）：

```http
POST {base_url}/api/v1/business-data/metrics
Authorization: Bearer {token}
Content-Type: application/json

{
  "code": "sales:order:paid_count",
  "label": "支付订单数",
  "description": "status=PAID 的订单数",
  "metricType": "sql",
  "connectionId": "{connectionId}",
  "queryScript": "SELECT COUNT(*)::numeric AS value FROM \"bizdata_mat\".\"sales_order_Order\" WHERE status = 'PAID'",
  "computeMode": "on_demand",
  "scheduleType": "manual",
  "unit": "单",
  "category": "订单",
  "scopeCode": "sales",
  "status": "enabled"
}
```

创建公式指标（示例，依赖指标须先存在）：

```json
{
  "code": "sales:order:paid_rate",
  "label": "支付率",
  "metricType": "formula",
  "formulaConfig": {
    "op": "ratio",
    "numerator_code": "sales:order:paid_count",
    "denominator_code": "sales:order:total_count"
  },
  "computeMode": "on_demand",
  "scheduleType": "manual",
  "unit": "%",
  "scopeCode": "sales",
  "status": "enabled"
}
```

**标准流程**

1. 先 `GET /metrics?codePrefix=...` 查重；
2. 建基础 SQL 指标，`POST /metrics/{id}/execute`，回读 `lastValue` / `lastComputedAt` / runs；
3. 建 formula 指标（依赖指标必须已有值）；
4. 建 metric_cards：`domainCode` + `metricId` + `vizType=statistic_trend|line|bar|ring`；
5. `GET /metrics/dashboard` 验证卡片出现在对应域名下；空态先执行指标；
6. 报表/大屏通过 `/metrics/{id}/value`、`/values`、`/dashboard` 取数，不要直接查 `bizdata.metric_values`。

**能力边界（主动告知用户，不要当成“平台没做”）**

- 快照/定时/按需，不是实时流；秒级大屏另走实时接口；
- 值表只有 `computed_at + dimension_key`，无业务日期/周期列；日报/周报用 SQL 业务日过滤或运行点约定；
- 无目标值/基线/阈值告警；无版本/审批/责任人/生效时间；
- 权限是平台角色级，非业务域/产线细粒度；
- SQL 仅 PostgreSQL，跨系统 join 需同库/视图/同步；
- 公式仅 `ratio` / `sum` / `diff`，复杂公式用 SQL；
- `metric_values` 无保留/归档策略；高频调度互斥（busy 跳过），不要指望秒级稳定执行。

> 若任务明确是“统计指标/报表/看板”，先按本节用内置 metrics；只有用户明确要求且平台能力确实不满足时，才评估扩展。

## 8. 采集与文件

| 能力 | 方法 | 路径 | 关键点 |
|------|------|------|--------|
| 采集管道 | POST | `/api/v1/ingest/{routePath}` | body 为原始字节（非 JSON），**只接受应用 Token**，上限 1MB（超限 `413`） |
| 轻量上传 | POST | `/api/v1/storage/objects/upload` | multipart：`file` + `bucketCode`，成功 `201`，取 `data.objectId` |
| 大文件 / 断点续传 | POST / HEAD / PATCH / DELETE | `/api/v1/storage/tus` | tus 1.0，默认上限 5GB，结果轮询 `GET /api/v1/storage/tus/{id}/result` |
| MD5 去重预检 | POST | `/api/v1/storage/objects/dedup-check` | JSON `{bucketCode, md5}`（32 位 hex），返回 `data.duplicate` / `data.object` |
| 下载 / 预览 | GET / HEAD | `/api/v1/storage/objects/{objectId}/download`、`/preview` | 公开桶可匿名，其余按桶策略；支持单段 `Range` 断点续传（206 / 416），见下 |
| 图片裁剪 | GET | `/api/v1/storage/objects/{objectId}/crop?w=&h=&fit=` | 见下 |

- 鉴权用**应用 Token**（采集接口只认它）。采集接口对用户令牌 / OAuth 令牌一律 `401`；存储接口接受**平台密钥签发**的用户令牌与应用 Token，但不接受**应用密钥签发的用户 JWT（已停用）**或 OAuth（RS256）访问令牌。业务表只存返回的 **objectId（UUID）**，不要把文件二进制塞进数据 API。
- `Upload-Metadata` 必填 `bucketCode`；`filename` 缺省为 `file`，建议显式传；可选 `contentType`、`md5`、`applicationId`。
- 通道选择：普通文件走 multipart，但受"按类别"上限约束（默认图片 5MB / 文档 50MB / 视频 500MB，平台可调）；超限或要断点续传走 tus（tus 也能传小文件）。
- 最后一次 PATCH 后轮询 `/result`：`uploading` / `pending_finalize` / `finalizing` 继续等（`202`）；`completed` / `duplicate` 取 `data.object`；`failed` / `expired` 失败。同 Bucket 内 MD5 相同自动去重，不重复落盘。
- 大文件断点续传下载：先 `HEAD` 下载地址取 `Content-Length` 与 `ETag`；失败后带 `Range: bytes=<已写字节数>-` 续传（关闭区间用 `bytes=start-end`），`206` 响应含 `Content-Range`，`Content-Length` 为本次范围长度。建议同时带 `If-Range: <ETag>`：文件被替换时服务端退回 `200` 全量，客户端应丢弃已下部分重下；范围越界返回 `416`（`Content-Range: bytes */总大小`）。只支持单段 Range，多段或非法 Range 按规范忽略并返回 `200` 全量。每次请求都要重新带 Token，不能假设续传 URL 免鉴权。
- 裁剪：`w`/`h` 取值 1–4096，都没传则默认 `w=480`；同时给 `w`+`h` 时 `fit=cover` 裁到精确尺寸、`fit=contain`（默认）等比缩进框内（输出未必等于 w×h）；只给一边则按比例算另一边并忽略 `fit`。正常返回 `image/webp`（源图无法处理时回退原类型，SVG 占位为 png）。

## 9. 调用检查清单

- [ ] 调数据 API / 内置 API 用**应用 Token**；用户登录场景用 SSO 用户令牌，两者不混用
- [ ] 用户令牌由**平台密钥**签发（老流程）或平台 RS256 私钥签发（OAuth）；应用密钥只用于换应用 Token / OAuth `client_secret`，**不能**验用户 JWT
- [ ] 平台接口（内置 API）：应用 Token 按「应用权限 → 平台接口」判定；用户令牌按用户权限（含菜单 / 操作依赖闭包）判定；默认拒绝。旧 `access_restriction` 已迁为用户权限，不再作为判定依据
- [ ] 业务数据 API：应用 Token 需「应用权限 → 业务数据 API」包含该 API；用户 Token 需用户权限命中，或命中「随应用组织范围」（可信应用声明 + 应用权限 + 应用组织范围，`?app=` 不算）
- [ ] 不要把 `?app=` 当授权：应用维度判定只认验签后的令牌声明；应用绑定组织不影响应用 Token
- [ ] 开发期若用**开发者密钥**：确认只在开发/测试系统开启，任务完成禁用或删除；业务运行时仍用应用 Token
- [ ] 路径 = `/api/v1/data/{code 冒号换斜杠}`，方法/后缀按 §3.2，不臆造 operation
- [ ] 过滤用 `filter`（或顶层字段），知道顶层优先；分页只用 `limit` + `skip`
- [ ] `find` 按 `data.items` + `data.pagination` 解析
- [ ] 写字段与实体 fieldKey 一致，放在 `body` / `set` 里
- [ ] 要契约就拉 `apis.json` / `api-catalog`，按 `parametersSchema` 构造
- [ ] 文件：小文件 multipart（注意类别上限）、大文件 tus；库里只存 objectId
- [ ] 平台外建模/物化/Mock/编排：确认 `bizdata:*` 已逐条授权，按 §7 流水线与硬规则

## 10. 环境事实与凭据（不要写进本文档）

本文档会通过 `GET /api/v1/applications-public/{key}/api-skill.md` **匿名公开下发**，因此：

- 服务器地址、账号、密码、密钥、内网域名、SSH / 部署信息，一律**不要**写进本文档，也不要写进示例代码注释或提交信息。
- 调用方自己的 `base_url`、`application_id`、`app_secret`、`EADAF_DEVELOPER_SECRET` 放在调用方的配置或密钥管理里，不进 Git、前端、日志、URL。
- 要"让 AI 记住"这类事实时，写进**不进仓库的环境配置**，不要写进任何会公开下发的文档。本仓库开发者见 §12。

## 11. 版本号

### 11.1 本文档的版本

本文档**不维护逐版本变更记录**。判断手上的文档是否滞后，对比 frontmatter `version` 或响应头 `X-EADAF-Api-Skill-Version`（两者同源）；需要某一版的历史口径，以那个版本下发的内容或仓库提交为准。

### 11.2 开发中的版本号怎么升（给 AI）

版本号三段：`主.次.修`。业务应用看应用仓库的 `package.json`；`eadaf.app.yaml` 里**不需要写 `version`（默认不要写，避免两处漂移）**，只有 `package.json` 没有 `version` 的旧项目才作为可选回退。`pnpm pack:app` 打出的包名与包内版本取自 `package.json`；EADAF 平台自身看仓库根 `package.json`。

| 改动性质 | 升哪一段 | 谁决定 |
|---|---|---|
| 不兼容：删 / 改名已有接口、字段、页面路径，改鉴权或数据模型，或整体重写 | 主（`X.0.0`） | **先问用户**，不要自动改 |
| 向后兼容的新增：新接口、新页面、新字段、新配置项 | 次（`X.Y.0`） | AI 按改动内容自行判断 |
| 修 bug、文案、样式、性能、内部重构（对外行为不变） | 修（`X.Y.Z`） | AI 按改动内容自行判断 |
| 纯本地调试、格式化、注释、锁文件、只改文档 | 不升 | — |

- **不是每次改动都要升**：同一次需求 / 同一个 PR 只升一次，取其中最高的一档；不要改一处升一处。
- **交付前必须升**：打安装包、升级包、补丁包或上线之前，版本号要代表这次交付的内容。
- 用户明确指定版本时以用户为准。
- 拿不准「新增」还是「修复」：升次版本；拿不准会不会破坏兼容：按主版本处理，先问用户。

## 12. 仓库内参考（仅内部开发者）

外部集成方不需要这些；保留是为了改这份 Skill 时能定位事实来源。

- `docs/sso-integration-guide.md`：SSO 唯一权威长文（老流程已停用说明 + 第 13 节授权码/PKCE 全流程 + 强制首登改密），公开仓库内可读。
- `docs/external-app-integration-guide.md`：应用 API 接入长文（更详细，更新频率低于代码）。
- `backend/src/services/apiService/operationCatalog.js`、`operationParameterSchemas.js`：operation 目录与参数/响应的单一定义处；改语义先改这里，再同步 §3.2。
- 开发期把改动增量同步到测试机（`pnpm sync:*`）、以及 SSH 主机 / 密钥 / 部署目录记在哪：见 `AGENTS.md`「开发期同步到测试服务器」与 `.eadaf-sync.env`（已 gitignore）。这些**不是** API 契约，不要写进上面的正文。
