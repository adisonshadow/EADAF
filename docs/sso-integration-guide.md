# EADAF 用户 SSO 接入指南

> 面向外部应用（含 Electron / Web + BFF）对接 EADAF **用户单点登录**。  
> 调用业务 DataAPI / 内置 API 请另见 [外部应用接入指南](./external-app-integration-guide.md)（应用 Token）。  
> 本文为 SSO 唯一权威说明；旧 `backend/Documents/SSO*.md` 已废弃。

> **2026-12 起的安全行为（先看这几条）**
> 1. 用户 JWT 统一由**平台密钥 HS256** 签发，令牌里带 `application_id` 声明；**应用密钥不再签发用户 JWT**，旧令牌不再被 `auth` 中间件接受（401 `TOKEN_INVALID`）。
> 2. 应用密钥（`app_secret` / `sso_config.client_secret`）主要用于两处：`POST /api/v1/applications/token` 换应用令牌、OAuth `/oauth/token` 的 `client_secret` 客户端认证；老流程 `/applications-sso` 回调校验用的 `secret` hash 仍由它派生，但**不再用于用户 JWT 签名/验签**。
> 3. `?app=` 只做**应用上下文校验**：令牌自述的 `application_id` 必须与之一致，不一致 401 `APP_CONTEXT_INVALID`；它不再决定验签密钥。
> 4. **权限 v3**：SSO 只解决「用户是谁」，用户令牌能调什么由**用户权限**决定（平台接口含菜单 / 操作依赖闭包，业务 API 含「随应用组织范围」）；应用 Token 只看**应用权限**。应用维度判定只认验签后的令牌声明，`?app=` 不建立应用归属；应用绑定组织可在应用页「组织范围」或组织架构页双向管理，决定 SSO 准入、不影响应用 Token。详见 [外部应用接入指南](./external-app-integration-guide.md) 与 [权限 v3 升级与兼容说明](./权限v3-升级与兼容说明.md)。

---

## 1. 两种令牌（务必分清）

| 令牌 | 如何获得 | 用途 | 签名 / 验签 |
|------|----------|------|-------------|
| **用户 SSO JWT** | 老流程：用户在 EADAF `/auth/login?app={application_id}` 登录后回调下发；新接入：§13 授权码 + PKCE 由 `/oauth/token` 换取 | 标识**终端用户**；业务侧会话、`/auth/check` | 老流程：**平台密钥 HS256**（令牌带 `application_id` 声明）；PKCE：平台 RS256 私钥，业务侧用 JWKS 公钥验签 |
| **应用 API Token** | `POST /api/v1/applications/token`（`application_id` + `app_secret`） | 服务端调 DataAPI / 内置 API | **平台密钥 HS256**，`type=application`；`app_secret` 只用于换票，不参与签名 |

- `app_secret` **只保存在应用服务端**，绝不能下发到前端、写进 Git 或塞进 URL。
- 应用 Token **不能**代替用户 SSO JWT；用户 JWT **不能**当作应用 Token 调受保护的应用域 API。
- **「应用密钥签发的用户 JWT」已停用**：平台不再签发，`auth` 中间件也不再接受。业务 BFF 若仍用应用密钥 `jwt.verify` 用户令牌，必然验签失败，须按 §6 / §13 改造。
- **令牌只证明身份，权限另行判定**：用户令牌调用平台接口 / 业务数据 API 时按该用户的**用户权限**判定（默认拒绝，多来源并集）；应用 Token 按**应用权限**判定。两者互不影响，应用绑定组织不影响应用 Token。
- 应用上下文只来自**验签后的令牌声明**（平台 SSO 令牌的 `application_id`；OAuth 令牌的 `azp` / `aud` 经服务端映射到真实应用）。`?app=` 仅做一致性校验；平台会话令牌附带的 `?app=` 不产生应用归属，也不触发应用组织校验 / `app_bound_org`。

---

## 2. EADAF 管理台配置

1. 登录 EADAF 管理后台 → **应用接入**
2. 打开目标应用的 **SSO**
3. 开启 **启用 SSO**
4. 填写：
   - **重定向 URI（`redirect_uri`）**：必须是 **BFF** 回调地址，不要填前端页面地址（见 §3）
   - **跳转模式（`redirect_mode`）**：`POST_REDIRECT`（平台默认）或 `HEADER_REDIRECT`
5. 在 **密钥管理** 中生成应用统一密钥（同步为 API `app_secret` / SSO `client_secret`）
6. 保存

只读信息（如有展示）：`client_id`（应用 code）、`issuer`（当前 EADAF origin）等，一般无需业务侧手填。

> **权限与脱敏**：应用管理按能力分权——基础信息、凭证、SSO、可绑定角色（角色管理中「绑定平台应用」）、应用权限、组织范围分别是可开通的管理台能力（如 SSO 配置由 `application:sso:manage`、凭证由 `application:credential:manage` 控制），**初始仅直接超管持有**，可由超管按管理范围授予管理员；应用 Token 不能调用管理台接口。开发者密钥、集成密钥创建 / 轮换 / 重新生成 / 明文、应用整包导出 / 导入、平台数据导入 / 恢复等根权限仅直接超管可操作。普通登录用户的应用列表 / 详情仍可读（页面需要应用下拉），但响应已脱敏，不返回 `client_secret` / `app_secret` / `salt`。`POST /auth/login` 响应里的 `sso.sso_config` 也只回传跳转所需字段，**不返回任何密钥**。

### 开发/部署两套回调地址（DEV 专用重定向）

开发机 BFF 的端口和部署后的往往不一样（例：本机 `:13303/auth/callback`，部署后 `/auth/callback`），
来回改 `redirect_uri` 很烦。在应用 SSO 配置里勾选 **启用DEV专用重定向** 后，可以同时存两套地址：

| 配置 | 什么时候生效 |
|------|--------------|
| `redirect_uri`（默认） | EADAF 以部署模式运行（`NODE_ENV=production`，`npm run prod` / `pm2prod`） |
| `redirect_uri_dev`（DEV 专用） | EADAF 跑在开发模式（`NODE_ENV=development`，`npm run dev` / `pm2dev`） |

- 两套各自带 **自动跟随本系统域名/IP**（`redirect_uri_use_system_host` / `redirect_uri_dev_use_system_host`），可只填端口路径
- 判定依据是 **EADAF 后端**的运行模式，跟浏览器用什么地址访问无关；DEV 地址没填时自动回落到默认地址
- 登录页拿到的仍是平台解析好的完整地址，业务 BFF 侧不需要改任何东西

### 跳转模式

| 值 | 行为 | 适用 |
|----|------|------|
| `POST_REDIRECT`（平台默认） | 浏览器对 `redirect_uri` **表单 POST**（body 含 `access_token` 等） | 必须有 BFF 接 POST |
| `HEADER_REDIRECT`（对接推荐） | **302** 到 `redirect_uri`，token 在 **query** | BFF 用 GET 收参，再 302 到前端 |

Electron / 典型 Web+BFF：**推荐在应用 SSO 配置里选 `HEADER_REDIRECT`**，与 BFF `GET /auth/callback` 一致。

---

## 3. 回调地址填谁

EADAF 应用里配置的 `redirect_uri` **必须是 BFF 地址**，不是前端页面地址。

| | 示例 |
|--|------|
| 正确 | `http://localhost:5171/auth/callback`（BFF） |
| 错误 | `http://localhost:5173/auth/callback`（前端直收） |

推荐链路：

```
用户打开业务前端
  → 跳转 EADAF /auth/login?app={application_id}
  → 登录成功
  → HEADER_REDIRECT / POST 到 BFF /auth/callback（带 access_token 等）
  → BFF 再 302 到前端回调页并带上 token（格式见 §4）
```

`redirect_mode` 必须与 BFF 实现一致。

---

## 4. 前端路由形态决定「BFF 二次跳转」格式

BFF 转发前端时，必须按前端 Router 选型拼 URL，否则会出现「有时登录成功又回到登录页」：

| 前端路由 | BFF 应 302 到 |
|----------|----------------|
| HashRouter（Electron 常见） | `{FRONTEND_URL}/#/auth/callback?token=...` |
| BrowserRouter（纯 Web） | `{FRONTEND_URL}/auth/callback?token=...` |

禁止对 HashRouter 应用只跳 `http://host/auth/callback?token=...`（无 hash）：React 路由匹配不到回调页，token 不会写入，随后被鉴权守卫送回登录页。

若历史已存在 pathname 回调，前端可在启动时兜底改写为 `/#/auth/callback?...`，但**契约上应以 BFF 直接发对格式为准**。

---

## 5. 回调查询参数约定

### 5.1 EADAF → BFF

由 `redirect_mode` 决定传递方式（query 或 POST body），字段名一致：

| 字段 | 说明 |
|------|------|
| `access_token` | 必需，用户 JWT |
| `refresh_token` | 可选 |
| `token_type` | 通常 `Bearer` |
| `expires_in` | 秒数（提示值） |
| `state` | 可选，透传登录页 query |
| `user_info` | JSON 字符串（用户摘要） |
| `verify` | JSON（`timestamp` / `public_secret` 等，可选校验） |
| `idp` | POST 模式下常见，如 `EADAF` |

### 5.2 BFF → 前端（建议统一）

| 参数 | 说明 |
|------|------|
| `token`（或兼容 `access_token`） | 必需，用户 JWT |
| `refresh_token` | 可选 |
| `user_info` | 可选；建议 BFF **裁剪**为 `user_id` / `username` / `name` / `avatar` / `department_id` 等，避免 URL 过长导致 token 被截断 |

前端回调页应同时兼容 `token` / `access_token`。

---

## 6. 用户令牌验签与 `/auth/check`

### 6.1 用户令牌由平台密钥签发（不再有「应用签名密钥」）

- `/auth/login`（带 `application_id`）、`/auth/refresh`、`/auth/sso/exchange` 签发的用户 JWT 统一由**平台密钥 HS256** 签发；令牌里仍带 `application_id` 声明，用来标识「这次登录属于哪个 SSO 应用」，刷新时也据此保持归属。
- **应用统一密钥 / 历史「签名盐」不再参与用户 JWT 的签名或验签**：旧文档里的 `SSO_JWT_SECRET` / `APP_SECRET` 本地验签已经不可行。它们现在的用途是：`app_secret`（「生成密钥」时会同步写入 `sso_config.client_secret`，两者同一个值）用于 `POST /api/v1/applications/token` 换应用令牌、OAuth `/oauth/token` 的 `client_secret` 客户端认证；旧版 `sso_config.salt` 只是历史兼容字段，同样不参与签名。
- 旧版本用应用密钥签发的用户 JWT **不再被接受**：`auth` 中间件只用平台密钥（HS256）与平台 RS256 公钥验签，旧令牌一律 401 `TOKEN_INVALID`；重新登录即可拿到新令牌，依赖本地验签的业务必须按下文迁移。

### 6.2 BFF 侧验签策略

| 场景 | 推荐做法 |
|------|----------|
| 已迁移到 §13 授权码 + PKCE | 用 `{eadaf}/.well-known/jwks.json` 公钥**本地验签**（RS256），校验 `iss` / `aud` / `exp`；不需要共享密钥，也不需要 `?app=` |
| 仍在用 `/auth/login?app=` 兼容入口 | 用户 JWT 是 HS256 平台密钥签名，业务侧拿不到也无法本地验签；改为调 `GET {eadaf}/api/v1/auth/check` 做**在线校验** |
| 只想拿当前用户信息 | 在线校验 `/auth/check`，用返回的 `data`（`user_id` / `username` / `role_ids` / …） |

`/auth/check` 推荐策略（BFF）：

1. **优先请求 EADAF**：  
   `GET {eadaf}/api/v1/auth/check?app={application_id}`  
   Header：`Authorization: Bearer <user_jwt>`
2. EADAF 不可达（网络错误 / 5xx）时，不要直接把用户踢回登录页，按「暂不可判定」处理（保留本地会话、稍后重试）
3. 仅当明确 **401 / 无效 token** 时清理本地登录态；网络抖动不要立刻清 token 并踢回登录页
4. `/auth/check` 在「强制首登改密」期间仍可用（§6.7），改密前也允许完成登录态检查

> `{eadaf_frontend}/auth/login?app={application_id}` 兼容入口仍能完成登录并下发平台签名的用户令牌，但它**不是新接入的推荐方式**（令牌经过浏览器地址 / 表单，且业务侧只能在线校验）。新应用请直接走 §13。

### 6.3 `?app=` 的语义：只做应用上下文校验，不建立应用归属

`?app={application_id}` 不再决定验签密钥，也不再区分「用户 JWT / 应用 Token」；它**也不能作为应用维度授权依据**：

- **必须与令牌自述的 `application_id` 一致**：登录 / 刷新 / SSO 换票签发的用户令牌带 `application_id` 声明，与 `?app=` 不同时返回 401 `APP_CONTEXT_INVALID`（「应用上下文与令牌不一致」）；
- `?app=` 指向的应用必须存在、`ACTIVE` 且 `sso_enabled=true`，否则 401 `APP_CONTEXT_INVALID`（「无效的第三方应用认证」）；
- **不带 `application_id` 的平台会话令牌**（管理台登录）带合法 `?app=` 仍可用，但 `?app=` 只做校验、**不产生应用归属**：不会因此通过应用组织范围校验，也不会命中业务 API 的「随应用组织范围」，不改变用户身份；
- OAuth（§13）令牌用 `aud` / `azp` 标识应用。平台按已登记且启用 SSO 的应用把声明映射为可信应用归属；映射不到或存在歧义时不建立应用归属；与 `?app=` 不一致同样 401 `APP_CONTEXT_INVALID`。BFF 用 JWKS 本地验签时自行校验 `aud` / `azp` 即可，不需要 `?app=`；
- 应用组织范围（SSO 准入）、`/auth/check` 的组织校验、业务 API 的「随应用组织范围」等**应用维度判定只认验签后的令牌声明**（平台 SSO 令牌的 `application_id`，或 OAuth 映射结果），不认 `?app=` 或未验签字段。

实践建议：

- 业务应用调 EADAF 接口时带上 `?app={application_id}` 仍有价值（应用上下文一致性校验 + 日志 / 会话归属），但不能用来获得应用维度授权；`@eadaf/ai-base` 会自动读**令牌自述的 `application_id`** 补上它。
- ⚠️ **别把「AI 归属应用」当 SSO 应用**：ai-base 配置里的 `applicationId`（EADAF 控制台常用内置应用 `EADAF`，它并未启用 SSO）只用于 Skill/Scope 归属，把它塞进 `?app=` 会得到 401「无效的第三方应用认证」。`?app=` 只能是**签发该用户 JWT 的那个应用**。
- 不带 `application_id` 声明的用户令牌（旧版本或平台会话令牌）：ai-base 可用 `ssoApplicationId` 补 `?app=`，但这只做一致性校验，**不再建立应用归属**；需要应用维度判定时请使用带 `application_id` 的 SSO 令牌或 OAuth `azp` / `aud`。**注意 `ssoApplicationId` 和 `applicationId` 不是一个东西**，别把归属应用配进去。

### 6.4 401 / 403 的可编程错误码

`auth` 中间件的 401 响应带 `error_code`，客户端据此区分「该刷新/重新登录」还是「只是这个接口没权限」：

| `error_code` | 含义 | 客户端建议动作 |
|--------------|------|----------------|
| `TOKEN_EXPIRED` | 访问令牌过期 | 静默刷新一次；失败则重新登录 |
| `TOKEN_INVALID` | 验签失败 / 载荷不合法 / 应用令牌无效 / **旧的应用密钥签发用户 JWT** / 刷新令牌已轮换 | 清应用会话 → 回登录页 |
| `SESSION_REVOKED` | 会话已被撤销（登出、退出所有设备、刷新令牌重放） | 清应用会话 → 回登录页 |
| `AUTH_MISSING` / `AUTH_MALFORMED` | 没带 / 格式不对的 Authorization 头 | 清应用会话 → 回登录页 |
| `APP_CONTEXT_INVALID` | `?app=` 指向的应用不可用于 SSO，或与令牌声明（`application_id` / OAuth `azp`·`aud`）不一致 | **不要清会话**：这是配置 / 接口问题，提示并联系管理员 |
| `PASSWORD_CHANGE_REQUIRED`（403） | 账号 `must_change_password=true`，改密前调用了受限接口 | **不要清会话**：引导用户先改密（§6.7） |
| `APP_ORG_FORBIDDEN`（403） | 应用绑定了组织，而当前用户不属于绑定组织（含其下级部门）；或用户所属组织已停用 / 临时组已过期 | **不要清会话**：提示「当前账号不在该应用的可访问组织范围内」，联系管理员在应用页「组织范围」或组织架构页调整；超级管理员不受限制 |
| `BUILTIN_API_FORBIDDEN`（403，`无权访问该内置 API：未开通 <code>`） | 用户令牌调用平台接口，但用户没有该接口的用户权限（未直接开通，也没有已开通菜单 / 操作依赖它） | 提示权限问题，按需联系管理员在权限管理中开通（见 [外部应用接入指南](./external-app-integration-guide.md)） |
| `PERMISSION_DENIED`（403，业务数据 API） | 用户令牌调用业务数据 API，但未开通该业务 API 的用户权限，或未命中「随应用组织范围」（可信应用声明 + 应用权限 + 应用组织范围） | 提示权限问题，联系管理员确认用户权限、应用权限与组织范围；**不要清会话** |

> **应用组织范围**：可在应用页「组织范围」或「组织架构 → 编辑部门 → 绑定平台应用」查看、绑定、解绑；应用页还支持新建并绑定组织，两边读写同一份绑定。绑定后，只有这些组织**及其所有下级部门**的成员能通过 SSO 进入该应用；组织匹配只认 `department_id`，部门改名不影响绑定。超级管理员（直接绑定 `SUPER_ADMIN` 角色）不受限制。组织范围同时决定业务 API「随应用组织范围」的命中人群，但不改变显式开通给角色 / 用户 / 组织的用户权限。应用令牌（`type: application`，用 `app_secret` 换取）代表应用自身，不受组织绑定影响，业务 BFF 的服务端调用链路不变。

> 401 一律当"掉登录"是历史坑（见 §10）；接口级问题请只提示、不清登录态。

### 6.5 会话（`sid`）与「退出所有设备」

一次登录会产生一个**会话**（`sid`），该设备上所有应用共用它：

- `POST /api/v1/auth/login` 响应里带 `sid`；后续登录（包括业务应用的 SSO 登录，由管理台前端发起）带上同一个 `sid` 即并入同一会话；
- 访问令牌里带 `sid`，`auth` 中间件每次请求都检查会话是否被撤销 —— **撤销后令牌即使没过期也立即 401 `SESSION_REVOKED`**，这就是"登出立即级联该设备所有应用"的实现；
- 会话状态存在 Redis（`sso:sess:<sid>` / `sso:revoked:<sid>`）。**Redis 不可用时 fail-open**：撤销查不到就放行，退化为"等 access 过期"，可用性优先；
- 刷新令牌是**不透明随机串**（`rt_…`，46 字符），客户端只回传、不要解码；轮换时旧令牌置 REVOKED，重放（超过 60s 宽限）会撤销整条会话；
- `POST /api/v1/auth/refresh` **不再要求有效 access token**（访问令牌过期后必须还能刷新），凭据是刷新令牌本身。

| 接口 | 用途 |
|------|------|
| `GET /api/v1/auth/sessions` | 当前用户的活跃会话（"登录设备"）；`store_available=false` 表示 Redis 不可用、列表查不到 |
| `DELETE /api/v1/auth/sessions/{sid}` | 撤销指定会话（只能撤自己的） |
| `DELETE /api/v1/auth/sessions` | 退出所有设备（含当前会话，前端随后回登录页） |
| `POST /api/v1/auth/logout` `{ all: true }` | 同上；需能确认身份（有效令牌或刷新令牌），否则 401 `AUTH_MISSING` |

管理台入口：**个人中心 → 登录设备**（列表 / 撤销单台 / 退出所有设备）。

### 6.6 访问令牌有效期与静默刷新

- 访问令牌有效期由 `SSO_ACCESS_TOKEN_TTL` 决定（如 `15m`）；**不设时沿用 `JWT_EXPIRES_IN`**（默认 `24h`）—— 还没实现刷新的老接入方不会被突然收紧；
- 收紧前请确认接入方已按 401 `TOKEN_EXPIRED` 做**静默刷新再重放**（`POST /api/v1/auth/refresh`，凭刷新令牌本身，不需要有效 access token）；
- 令牌快过期/已过期时刷新即可，不必重新登录；`SESSION_REVOKED` / `TOKEN_INVALID` 则必须重新登录；
- 参考实现：管理台 `frontend/src/utils/request.ts`（axios 拦截器 + 单飞刷新）、示例应用 `app_example/src/auth/auth.ts`（fetch 层拦截器，覆盖数据请求与 AI 助手）。

**前端持有 access token 的接入方（SPA / 桌面端）必须做到以下 7 条，否则会出现「用着用着突然跳 EADAF 登录，又自动回首页/工作台」：**

1. **401 先刷新再重放**：业务请求收到 401（含 HTTP 200 但 `code=401` 的信封）时，先用 refresh_token 刷新（推荐 BFF 代理 `POST /auth/refresh` → EADAF `POST /api/v1/auth/refresh`，body `{ refresh_token, app: <application_id> }`），成功后**重放原请求一次**；只有刷新明确失败（`TOKEN_INVALID` / `SESSION_REVOKED` / 刷新令牌过期或缺失）才清登录态、回登录页。不要把 401 直接当登出。
2. **刷新单飞 + 回写轮换 + 跨标签页协调**：同一页面内并发 401 共用同一个刷新 Promise；**多标签页**需用 Web Locks（或等价跨页锁）串行化刷新，等锁后若本地 `refresh_token` 已被其它标签页轮换，直接复用新 token 重放，不要拿旧令牌再刷；EADAF 的 refresh_token 一次一换，刷新成功后必须同时覆盖保存新的 `refresh_token`（旧令牌再次提交会被判重放并撤销整条会话）。
3. **`/auth/check` 的 401 也先刷新**：路由守卫/定时校验拿到 401/403 时同样先刷新再复检；仅刷新失败才清本地令牌。`/auth/check` 返回 503（EADAF 不可达）时保留登录态。
4. **网络错误 / 5xx 不踢人**：BFF 或 EADAF 暂不可达（网络错误、429、502/503）属于「暂不可判定」，保留本地登录态，等下次重试；`/auth/check` 与刷新请求都要区分「暂不可判定」和「明确 401/403」，不要把上游抖动放大成全员登出。
5. **回跳路径**：401 清登录态前、路由守卫跳登录前，保存当前业务 `pathname + search + hash`（建议 sessionStorage + localStorage 双写，兼容整页跳转）；登录页不要无条件覆盖成 `/`、`/dashboard` 或首页；SSO 回调**只消费一次**（React StrictMode 用 `useRef` 防双执行），且只接受站内业务路径（拒绝 `/auth/*`、`//host`），无效才回默认首页。
6. **登录页自动跳 SSO 要有短路**：`logged_out=1` 或刚 SSO 回来又失败时不要立刻再次自动跳（可记录最近一次回跳时间做短窗口抑制），避免 EADAF 会话与业务 token 判定不一致时无限循环。
7. **必做验收**：① 把 access token 改成无效值、保留有效 refresh_token → 整页刷新与页面内 API 请求都能自动续期并留在原页；② 移除/作废 refresh_token → 回登录页，完成 EADAF 登录后回到**原业务页面**（含 query/hash），而不是首页。

> 前端持有令牌的接入方按上述 1–7 自行实现；BFF 持有令牌的接入方可直接参考 `docs/sso-bff-template/`（令牌不下发浏览器，由 BFF 负责静默刷新）。

### 6.7 强制首登改密（403 `PASSWORD_CHANGE_REQUIRED`）

安装会为初始管理员生成随机口令并置 `must_change_password=true`；管理员重置某个用户密码后也会置位。改密前 `auth` 中间件只放行必要接口：

- 改密（`/api/v1/auth/*`、用户改密接口）、登出、刷新、`/auth/check`、系统 features / runtime-config、公开目录等；
- **其余接口一律 403 `PASSWORD_CHANGE_REQUIRED`**（不是 401，**不要清会话**）。

客户端处理：

- `POST /auth/login` 响应里有 `must_change_password` 字段，登录后可直接先跳改密页；
- 收到 403 `PASSWORD_CHANGE_REQUIRED` 时提示「请先修改初始密码」，改密成功后重试原操作；
- 改密接口会主动失效服务端的强制改密缓存（`invalidateUserSecurityCache`），所以通常**立即生效**；最多 ~5 秒是中间件短缓存的兜底，不要因为首次重试仍 403 就判定失败。
- 用户**自助改密**会撤销该账号在**其它设备**上的刷新令牌，但保留当前浏览器的会话（同 sid 的管理台与各业务应用不会被踢）；管理员重置密码仍会撤销该用户全部刷新令牌。

### 6.8 业务应用让用户改密：首登独立页 / 个人中心

业务应用**不要自建改密表单**。EADAF 提供两个可嵌入页面：

**① 首登强制改密：`/auth/first-login`（未改密用户的唯一入口）**

```text
{eadaf_frontend}/auth/first-login
  ?embed=1                 # 只渲染简洁改密卡片，无管理台导航
  &app={application_id}
  &access_token={用户 access token}
  &parent_origin={业务应用 origin，可选}
  &redirect={同源相对路径，可选}   # 管理台 / OAuth 授权流程用：改完回原流程
```

- 独立页**不套管理台外壳**（没有侧边栏 / 顶栏 / 菜单 / 个人中心 tab），**也不再使用弹窗**；
- 已登录但 `must_change_password=true` 的账号访问管理台任意页面、或 `/oauth/authorize`，EADAF 会自动重定向到本页（带 `redirect` 记住原路）；改完自动回原流程继续 SSO；
- 业务应用改密门应嵌这个页面（不是个人中心）。

**② 个人中心：`/account/center`（仅已改密用户的「修改资料 / 修改密码」入口）**

```text
{eadaf_frontend}/account/center
  ?embed=1&hideHeader=1
  &app={application_id}
  &access_token={用户 access token}
  &parent_origin={业务应用 origin，可选}
  &tab=profile|password
```

- `access_token` 由 EADAF 写入本域 `sso_token:<app>` 后立即从地址栏移除；**不要**放平台管理台 token，也不要把 `app_secret` 带进浏览器；
- 只带应用用户令牌时，页面靠 `?app=` 走应用上下文校验，不要求管理台会话；
- 改密 / 改资料成功后，若传了 `parent_origin`，EADAF 向父窗口发送：

  ```js
  { type: 'eadaf:account-updated', action: 'password-changed' } // 或 profile-updated
  ```

  父应用收到后**必须**再调自己的 BFF（BFF 再调 `/auth/check`）确认 `must_change_password=false`，不能只信消息；同时建议每 3s 轮询一次 BFF 的当前用户接口兜底（EADAF 侧标志有 5s 缓存，改完最多 ~5s 生效）。

- 首登独立页里的「退出登录并返回登录页」会向父窗口发送：

  ```js
  { type: 'eadaf:logout-requested' }
  ```

  父应用校验 origin 后应执行**自己的完整登出**（跳 EADAF 登出中转页，再回应用登录页），不要只隐藏 iframe。父应用未接管时，EADAF 会在 1.5s 后于 iframe 内本地退出当前会话兜底（父应用下一次 `/auth/check` 会拿到 401）。

业务应用侧最小落地（PCS / 运营平台即按此实现）：

1. SSO 回调时把 `/auth/check` 返回的 `must_change_password` 存进 BFF 会话；
2. 当前用户接口返回 `mustChangePassword`；未改密时业务接口返回 403 `PASSWORD_CHANGE_REQUIRED`；
3. 前端未改密时显示阻断层 + 上述 `/auth/first-login` iframe，父应用确认已改完后再进业务；
4. 用户菜单提供「修改资料 / 修改密码」入口，打开 `/account/center`（`tab` 区分）——仅对已改密用户展示。

授权口也做了兜底，账号 `must_change_password=true` 时：

- `auth` 中间件本来就把 `/api/v1/oauth/authorize` 当成受限接口，直接返回 403：

  ```json
  { "code": 403, "message": "请先修改初始密码", "error_code": "PASSWORD_CHANGE_REQUIRED", "data": null }
  ```

- 控制器再兜一层（防后续放行路径变化漏拦）：`{ "error": "password_change_required", "error_description": "..." }`；
- EADAF 授权页识别以上两种 403 后跳 `/auth/first-login?redirect=<授权页>`，改完自动回到授权页继续 OAuth；
- 换发应用用户令牌的 `POST /api/v1/auth/sso/exchange` 同样在控制器里拒绝未改密账号。

新接入方即使没实现 §6.8 的前端引导，也会被授权口拦住，不会带着初始密码进入业务系统。


---

## 7. 应用侧必备接口（BFF 自建）

以下路径是**业务 BFF 约定**，不是 EADAF 内置路由。

| 接口 | 用途 |
|------|------|
| `GET /auth/sso-config` | 返回 `eadaf_frontend_url`、`application_id`、`callback_url`、`redirect_mode` 等（可免登录） |
| `GET` 或 `POST /auth/callback` | 接 EADAF 回调；与应用配置的 `redirect_mode` 一致 |
| `GET /auth/check` | 校验用户 JWT（见 §6） |
| `GET /auth/me` | 可选，返回当前用户声明 |
| `POST /auth/logout` | 可选；**优先走 EADAF 登出中转页**，见 §7.1 |

### 7.1 单点登出（RP-Initiated Logout）

只清应用本地令牌**不叫退出**：EADAF 的 IdP 会话还在，用户下次点登录会被静默 SSO 登回来（看起来像"没退出成功"）。应用退出时应把浏览器交给 EADAF 的登出中转页：

```text
{eadaf_frontend_url}/auth/logout?app={application_id}&post_logout_redirect_uri={应用登录页}&state={opaque}
```

中转页会做三件事：① 撤销本地 refresh 令牌；② 清掉平台令牌与**所有应用**的 `sso_token:<app_id>`；③ 带 `logged_out=1` 与 `state` 回跳 `post_logout_redirect_uri`。

- `post_logout_redirect_uri` 必须与应用的 `redirect_uri`（含 DEV 那套）或 `frontend_url` **同源**，否则 EADAF 返回 400（防开放重定向）；
- 应用登录页收到 `logged_out=1` 应显示"已退出"，并且**不要自动跳 SSO**，必须等用户主动点击，否则会被登回去；
- 纯服务端场景（无浏览器）可直接调后端中转，由它校验并 302：

```http
GET {eadaf}/api/v1/auth/end-session?app={application_id}&post_logout_redirect_uri={url}&state={opaque}
```

**阶段边界**（见 [方案计划](./留底存档/SSO会话与登出方案计划.md)）：Phase 0 的登出只撤当前会话的 refresh 并清**本浏览器**的令牌，其它已登录应用要等下次探测才回登录页；**Phase 1 起**该设备上所有应用共用一个 `sid`，撤销即让它们的令牌**立刻**失效（§6.5）；Phase 3 的 back-channel logout 让应用无需探测、1 秒内回登录页。

前端登录入口推荐：

```text
{eadaf_frontend_url}/auth/login?app={application_id}
```

EADAF 侧可公开拉取的配置（跳转用，非完整密钥）：

```http
GET {eadaf}/api/v1/applications-sso/{application_id}
```

返回含 `redirect_uri`、`redirect_mode`、`currentTimestamp`、`secret`（回调校验用 hash）等，**不会**下发 `app_secret`。该接口是老流程的跳转信息，`secret` 不是用户 JWT 的签名 / 验签密钥。

---

## 8. 前端鉴权守卫注意点

1. **React StrictMode** 下回调 `useEffect` 可能双跑：第二次可能已无 query。须用 `useRef` 保证只处理一次；若本地**已有** token，应直接进业务页，而不是报「缺少 token」并踢回登录。
2. 不要把 `/login`、`/auth/callback` 记成「登录后回跳地址」。
3. 调用 `/auth/check` 时，不要走「HTTP 401 → 立刻 `clearToken` + 强制跳登录」的通用 API 客户端逻辑；仅明确无效 token 再清登录态。否则会出现「刚登录成功又被踢回登录页」。
4. 前端持有用户令牌时，业务请求 401 必须先**静默刷新并重放一次**，刷新失败才清登录态/跳登录（§6.6 第 1–4 条）；`/auth/check` 401 与网络/5xx 同理。
5. 401 或路由守卫跳登录前保存当前业务路径（`pathname+search+hash`）；登录页不要写死 `/`；回调只消费一次、只接受站内路径（§6.6 第 5 条）。否则会出现「用着用着跳 EADAF 登录又自动回首页」。
6. 登录页自动跳 SSO 需要循环短路（`logged_out=1`、刚回跳失败不立即再跳），避免 EADAF 会话与业务 token 判定不一致时无限循环。
7. 路由守卫/定时 `/auth/check` 遇到网络错误 / 503 时保留登录态，不误踢；只有明确 401/403 且刷新失败才登出。

---

## 9. 联调检查清单

- [ ] EADAF 应用 SSO 已启用，`redirect_uri` = BFF `/auth/callback`
- [ ] 本地开发与部署的回调地址不同时，勾选「启用DEV专用重定向」并把 DEV 地址填成本机 BFF（见 §2）
- [ ] `redirect_mode` 与 BFF 一致（推荐 `HEADER_REDIRECT`）
- [ ] 已在「密钥管理」生成统一密钥（只用于应用 Token / OAuth `client_secret`，**不用于用户 JWT 验签**）
- [ ] BFF → 前端二次跳转格式匹配 HashRouter / BrowserRouter
- [ ] 浏览器 / Electron 实际落地 URL 中可见 `token=`（或 `access_token=`），且前端回调页被路由命中
- [ ] 登录后进入业务首页，而不是再次 `/login`
- [ ] DevTools：本地已有用户 token；随后业务 API 带 `Authorization: Bearer ...`
- [ ] BFF 校验用户令牌：PKCE 流程用 JWKS 公钥本地验签（RS256）；仍用 `/auth/login?app=` 兼容入口的则调 `/api/v1/auth/check`（**应用密钥本地验签已不可行**）
- [ ] `?app=` 只做上下文：带 `application_id` 声明的令牌必须与之一致，不一致会 401 `APP_CONTEXT_INVALID`
- [ ] 初始 / 被重置密码的账号首次登录能完成改密（否则其他接口 403 `PASSWORD_CHANGE_REQUIRED`，见 §6.7）
- [ ] 未改密账号走 `/oauth/authorize` 会被引导到个人中心，改完自动回到授权页（后端 403 `password_change_required` 兜底，见 §6.8）
- [ ] 应用内「资料 / 修改密码」入口能正常嵌入个人中心（iframe 两个 tab 可用、地址栏无 token、改完 ≤5s 解锁，见 §6.8）
- [ ] 失效 access + 有效 refresh：整页刷新与页面内 API 请求都能自动续期并留在原页；无跳登录、无 401 报错；并发 401 只刷新一次，轮换后的 refresh_token 已回写（§6.6、§8）
- [ ] 失效 access + 无/无效 refresh：才回登录页；完成 EADAF 登录后回到**原业务页面**（含 query/hash），不是 `/`、`/dashboard` 或首页
- [ ] 网络错误 / EADAF 5xx 期间不清登录态、不误踢；`logged_out=1` 时登录页不自动跳 SSO
- [ ] 多标签页同时过期：刷新只真正执行一次（或复用其它标签页的新 token），各标签页都留在原页、不被踢登录；旧 refresh token 不会被重复提交触发 `TOKEN_INVALID`

---

## 10. 常见故障速查

| 现象 | 优先排查 |
|------|----------|
| 登录后又回登录页 | Hash 回调格式错误；StrictMode 双跑；check 误清 token；回跳路径写成了 `/login` |
| **用着用着突然跳 EADAF 登录页，又自动回首页/工作台** | 访问令牌过期（默认 15min）时前端把 401 直接当登出：没有先用 refresh_token 静默刷新并重放；或 `/auth/check` 401 直接清；同时回跳路径未保存/被登录页写死 `/`/被 StrictMode 二次消费。排查：refresh_token 是否保存并轮换回写、401 是否单飞刷新并只重放一次、网络/5xx 是否误清、return path 是否在 401/守卫跳登录前写入且回调只消费一次（§6.6、§8） |
| 登录成功后总回到首页/工作台，不回原页面 | 回跳路径丢失：401/守卫跳登录前未保存；登录页无条件写 `/`；回调兜底成 `/`；StrictMode 二次消费或把 `/auth/*` 记成回跳地址。按 §6.6 第 5 条检查 |
| **EADAF/网络短暂 5xx 后突然要重新登录** | 把网络错误、429、5xx 当会话失效清 token。刷新请求与 `/auth/check` 都要区分 transient（保留登录态、稍后重试）与明确 401/403（清会话）；只有 refresh 明确被拒才登出（§6.6 第 4 条） |
| **多标签页同时过期，只掉了一个/全部被踢登录** | 各标签页各自用旧 refresh_token 并发刷新；轮换后旧令牌在宽限内复用返回 401 `TOKEN_INVALID`，前端误当会话失效清共享 localStorage。需跨标签页串行刷新（Web Locks/跨页锁），等锁后读 localStorage 复用新 token（§6.6 第 2 条） |
| **应用里退出后，一点登录又自动登进去** | 只清了应用本地令牌，没退 EADAF 的 IdP 会话。退出要走登出中转页（§7.1），登录页收到 `logged_out=1` 时不要自动跳 SSO |
| **EADAF 退出后，应用仍停着 / 只报"无效的令牌"** | Phase 0 的能力边界：其它应用要等自己下次探测（`/auth/check` 返回 401）才回登录页；Phase 1 起 `sid` 撤销即时生效，Phase 3 back-channel 后无需探测 |
| **一发后端请求就掉登录** | 401 语义混淆：旧版「应用密钥签发」的用户令牌已不再被接受（401 `TOKEN_INVALID`），需重新登录或迁移 §13；缺 `?app=` 不再导致平台签名令牌 401。先复核 `/auth/check` 再决定是否清 token（见 §8 第 3 条） |
| 401 **无效的第三方应用认证**（`APP_CONTEXT_INVALID`） | `?app=` 指向的应用不可用于 SSO：不存在 / 非 `ACTIVE` / `sso_enabled=false`；或 `?app=` 与令牌声明（`application_id`，或 OAuth `azp` / `aud` 映射结果）不一致。常见误用是把「AI 归属应用」（如控制台的内置应用 EADAF）塞进了 `?app=`，以及把「AI 归属应用」和「签发该 JWT 的应用」混为一谈 |
| 回调 400「缺少 token」 | `redirect_mode` / 参数名与 BFF 不一致（EADAF 下发的是 `access_token`） |
| check 总是 401 | 旧的应用密钥签发用户令牌不再被接受；业务侧仍用应用密钥本地验签；未登录 / 令牌已过期。用 `/auth/check` 或 §13 PKCE 重试 |
| 403 **请先修改初始密码**（`PASSWORD_CHANGE_REQUIRED`） | 账号处于 `must_change_password=true`（初始 admin / 管理员刚重置密码）。先完成改密，改密前只放行改密、登出、刷新、check 等接口（§6.7）；`/oauth/authorize` 返回 403 `password_change_required` 同理（§6.8） |
| DataAPI 403、登录却正常 | 先看令牌类型：**应用 Token** 是应用权限（业务数据 API）未授权；**用户令牌** 是用户权限未开通（`403 PERMISSION_DENIED`），或未命中「随应用组织范围」（检查该应用是否已授权此 API、是否绑定组织、令牌是否带可信应用声明）。与登录会话本身无关，不要清登录态 |
| 用户调业务 API 403 `PERMISSION_DENIED`、菜单正常 | 用户权限没有该业务 API；如依赖「随应用组织范围」，确认应用权限包含该 API、应用已绑定正确组织且调用令牌带可信应用声明（`?app=` 不算） |
| URL 超长、偶发丢参 | `user_info` 未裁剪；改用 POST 模式或 BFF 会话存 token |
| POST 回调前端收不到 | POST 必须由 BFF 接；纯前端页面无法可靠读 body |

---

## 11. EADAF API 速查

### 11.1 SSO 登录入口（浏览器）

```text
GET {eadaf_frontend}/auth/login?app={application_id}
```

可选透传：`state`、`redirect`（仅管理台场景；业务 SSO 以应用 `redirect_uri` 为准）。

### 11.2 登录（EADAF 前端调用；业务一般不直连）

```http
POST {eadaf}/api/v1/auth/login
Content-Type: application/json

{
  "username": "...",
  "password": "...",
  "application_id": "<UUID>"
}
```

提供且应用已启用 SSO 时：由**平台密钥**签发 `token` / `refresh_token`，令牌里带 `application_id` 声明；`data.sso.sso_config` 只回传跳转所需字段（`protocol` / `redirect_mode` / `redirect_uri` / `client_id` / `issuer` / `frontend_url` 等），**不返回** `client_secret` / `app_secret` / `salt`。

### 11.3 校验用户 JWT

```http
GET {eadaf}/api/v1/auth/check?app={application_id}
Authorization: Bearer {user_jwt}
```

`?app=` 只做应用上下文校验：带了就必须与令牌自述的 `application_id` 一致，不带不影响用户令牌自身的验签。

### 11.4 拉取公开 SSO 跳转信息

```http
GET {eadaf}/api/v1/applications-sso/{application_id}
```

### 11.5 应用 API Token（与用户 SSO 无关）

```http
POST {eadaf}/api/v1/applications/token
Content-Type: application/json

{
  "application_id": "<UUID>",
  "app_secret": "<密钥>"
}
```

详见 [外部应用接入指南](./external-app-integration-guide.md)。

### 11.6 单点登出

浏览器（应用退出按钮用这个）：

```text
{eadaf_frontend}/auth/logout?app={application_id}&post_logout_redirect_uri={应用登录页}&state={opaque}
```

服务端/无浏览器（校验回跳地址后 302）：

```http
GET {eadaf}/api/v1/auth/end-session?app={application_id}&post_logout_redirect_uri={url}&state={opaque}
```

说明见 §7.1（回跳地址必须与应用同源，否则 400）。

### 11.7 会话（登录设备）

```http
GET    {eadaf}/api/v1/auth/sessions            # 列出（需认证）
DELETE {eadaf}/api/v1/auth/sessions/{sid}      # 撤销指定会话（需认证）
DELETE {eadaf}/api/v1/auth/sessions            # 退出所有设备（需认证）
```

---

## 12. 时序（推荐 HEADER_REDIRECT）

```mermaid
sequenceDiagram
  participant FE as AppFrontend
  participant BFF as AppBFF
  participant EADAF as EADAF
  FE->>BFF: GET /auth/sso-config
  BFF-->>FE: eadaf_frontend_url application_id
  FE->>EADAF: 打开 /auth/login?app=application_id
  EADAF->>BFF: 302 GET /auth/callback?access_token=...
  BFF->>FE: 302 按 Router 形态带 token
  FE->>BFF: GET /auth/check
  BFF->>EADAF: GET /api/v1/auth/check?app=...
  EADAF-->>BFF: 用户信息
  BFF-->>FE: ok
```

---

## 13. 新接入（唯一推荐）：授权码 + PKCE

> **§2–§12 描述的老流程已停用**：用**应用密钥**签发用户 JWT、业务侧用应用密钥本地验签的路径不再签发也不再接受（旧令牌 401 `TOKEN_INVALID`）。新接入一律走本节，存量应用必须迁移。
> `/auth/login?app=` 兼容入口现在签发的是**平台密钥**用户令牌，只能靠 `/auth/check` 在线校验、不能本地验签，建议尽快迁到本节。

**业务应用获取用户身份的推荐方式**

| 场景 | 推荐方式 |
|------|----------|
| 浏览器里登录业务应用（BFF 形态） | **本节授权码 + PKCE**：浏览器只拿 `code`，BFF 换票并用 JWKS 公钥本地验签，令牌只落服务端 |
| 业务 BFF 已有用户令牌，只想确认「这人是谁 / 会话是否有效」 | 调 `GET {eadaf}/api/v1/auth/check` 在线校验（§6.2）；不要用应用密钥本地验签 |
| 服务端调 EADAF DataAPI / 内置 API（与用户身份无关） | `POST /api/v1/applications/token` 换**应用 Token**（§11.5、[外部应用接入指南](./external-app-integration-guide.md)） |
| Electron / 纯前端直连 | 同样走授权码 + PKCE（BFF 或主进程承载换票与验签），不要把应用密钥打进客户端 |

### 13.1 和老的相比，好在哪

| 维度 | 老流程（已停用） | 授权码 + PKCE |
|------|------------------|----------------|
| 令牌是否进浏览器地址栏 | 是（`?access_token=...` / 表单） | **否**，浏览器只拿一次性 `code` |
| 令牌签名密钥 | 应用统一密钥（已停用，平台不再使用 / 接受） | **平台私钥 RS256**，应用用 JWKS 公钥验签 |
| 验签是否需要 `?app=` | 需要共享应用密钥（已不可行） | **不需要**（`iss`/`aud`/`azp`/`sid` 都在令牌里） |
| 刷新令牌存放 | 浏览器 localStorage | **只落 BFF**（服务端会话） |
| CSRF / 重放防护 | `state` 仅透传 | `state` + PKCE(S256) + 一次性 code（120s） |

### 13.2 准备（管理台）

1. 应用接入 → 该应用 → **SSO**：启用 SSO，`redirect_uri` 填 **BFF 的回调**（如 `http://localhost:4100/auth/callback`）；
2. **密钥管理**：生成应用统一密钥（= OAuth `client_secret`，只放 BFF）。凭证由 `application:credential:manage` 管理台能力控制，初始仅超管持有，可由超管按管理范围授予管理员；应用 Token 不能调用管理台接口。

### 13.3 端点

| 端点 | 谁调用 | 说明 |
|------|--------|------|
| `GET {eadaf_frontend}/oauth/authorize?client_id=&redirect_uri=&scope=&state=&nonce=&code_challenge=&code_challenge_method=S256` | 浏览器（跳转） | 管理台授权页；未登录会先去登录，登录后自动继续 |
| `POST {eadaf}/api/v1/oauth/token` | BFF（服务端） | `grant_type=authorization_code` 或 `refresh_token`；客户端认证 `client_secret_post` / `client_secret_basic` |
| `GET {eadaf}/.well-known/jwks.json` | BFF | 平台公钥（RS256），用于本地验签 |
| `GET {eadaf}/.well-known/openid-configuration` | BFF | 发现文档 |
| `{eadaf}/api/v1/auth/end-session` | 浏览器 | RP-Initiated Logout（§7.1） |
| `GET/POST {eadaf_frontend}/auth/logout` | 浏览器 | 登出中转页（§7.1） |

`POST /api/v1/oauth/token` 返回**标准 OAuth 扁平结构**（不套 `{code,message,data}`）：

```json
{
  "access_token": "eyJhbGciOiJSUzI1NiIsImtpZCI6...",
  "token_type": "Bearer",
  "expires_in": 900,
  "refresh_token": "rt_...",
  "id_token": "eyJhbGciOiJSUzI1NiIs...",
  "scope": "openid profile",
  "sid": "…"
}
```

令牌 claims：`iss`（平台 origin）、`sub`（user_id）、`aud`/`azp`（application_id）、`sid`（会话）、`scope`、`jti`、`exp`。

### 13.4 时序

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant BFF as 应用 BFF
  participant OP as EADAF
  B->>BFF: GET /login
  BFF->>BFF: 生成 state + code_verifier（存会话）
  BFF-->>B: 302 {eadaf_frontend}/oauth/authorize?...&code_challenge=...
  OP->>OP: 未登录 → 登录页（登录后自动继续）
  OP-->>B: 302 {BFF}/auth/callback?code=...&state=...
  B->>BFF: GET /auth/callback
  BFF->>BFF: 校验 state
  BFF->>OP: POST /api/v1/oauth/token (code + code_verifier + client_secret)
  OP-->>BFF: access_token / refresh_token / id_token
  BFF->>BFF: 建服务端会话（令牌只落服务端）
  BFF-->>B: Set-Cookie: app_session=...; 302 /dashboard
```

### 13.5 BFF 侧要点（含 JWKS 本地验签）

1. `code_verifier` 用随机串（43–128 字符），`code_challenge = BASE64URL(SHA256(verifier))`，`code_challenge_method=S256`；`state` 存会话并在回调时**严格比对**；
2. 回调里立刻用 `code` + `code_verifier` + `client_secret` 换票；**授权码一次性**，失败不要重试同一个码，重新走授权；
3. 访问令牌**不要下发给前端**；前端用 BFF 的 httpOnly 会话 Cookie；
4. 验签：用 JWKS 公钥本地验（无需共享密钥），并校验 `iss`/`aud`/`exp`：

```js
// 依赖：jsonwebtoken（Node 内置 crypto 足够处理 JWK）
const jwt = require('jsonwebtoken');

let cachedJwks = null;
async function getSigningKey(kid, eadafBaseUrl) {
  if (!cachedJwks) {
    cachedJwks = await (await fetch(`${eadafBaseUrl}/.well-known/jwks.json`)).json();
  }
  const jwk = cachedJwks.keys.find((k) => k.kid === kid) || cachedJwks.keys[0];
  if (!jwk) throw new Error('JWKS 中没有可用公钥');
  return require('crypto').createPublicKey({ key: jwk, format: 'jwk' });
}

async function verifyEadafToken(token, { eadafBaseUrl, applicationId }) {
  const { kid } = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
  const publicKey = await getSigningKey(kid, eadafBaseUrl);
  return jwt.verify(token, publicKey, {
    algorithms: ['RS256'],          // 必须限定算法，防算法混淆
    issuer: eadafBaseUrl,
    audience: applicationId,
  });
}
```

5. 刷新：`grant_type=refresh_token`（带 `client_id`/`client_secret`）→ 轮换后的新令牌；**刷新令牌会轮换**，务必存新的。401 `TOKEN_EXPIRED` 时刷新一次再重放原请求；`SESSION_REVOKED`/`TOKEN_INVALID` 则清会话回登录页（§6.4）；
6. 登出：清 BFF 会话 + 跳 §7.1 的登出中转页（可带 `post_logout_redirect_uri` 回应用登录页）。

### 13.6 常见错误

| 现象 | 原因 |
|------|------|
| 授权页报"redirect_uri 未在该应用中登记" | 必须与应用登记的回调**完全一致**（含端口与路径）；两套地址见 §2 的 DEV 专用重定向 |
| 换票 400 `invalid_grant` | 授权码已用过/超时（120s）；`redirect_uri` 与授权时不一致；`code_verifier` 与 `code_challenge` 不匹配 |
| 换票 401 `invalid_client` | `client_secret` 不对（注意用「密钥管理」里生成的那把） |
| 授权页提示"授权码存储不可用" | 平台 Redis 不可用（授权码必须一次性，宁可不发） |
| 本地验签总失败 | 忘了限定 `algorithms: ['RS256']`、`iss` 与实际访问地址不一致（可用 `SSO_ISSUER` 固定）、容器重建换了密钥（生产用 `SSO_JWT_PRIVATE_KEY` 固定） |
| 用应用密钥验 `/auth/login` 下发的用户令牌失败 | 老流程用户令牌已是**平台密钥 HS256** 签名，应用密钥本地验签**已不可行**；改调 `/api/v1/auth/check` 在线校验，或迁移到本节 PKCE（JWKS RS256） |

---

## 14. 单点登出（SLO）与老流程迁移

### 14.1 RP-Initiated Logout（应用发起，推荐）

BFF 清掉自己的会话后，把浏览器送到 EADAF：

```http
GET {eadaf}/api/v1/auth/end-session
      ?id_token_hint={授权码流程拿到的 id_token}
      &post_logout_redirect_uri={应用登录页}
      &state={opaque}
```

- 带 `id_token_hint`：EADAF **验签后服务端直接撤销会话**（不依赖浏览器里还有令牌），
  并按 §14.2 通知该设备上用过的每个应用；然后 302 回 `post_logout_redirect_uri`（附 `state` 与 `logged_out=1`）；
- 不带 hint：兼容 Phase 0 的浏览器侧流程（管理台 `/auth/logout` 页撤销 + 回跳白名单校验），行为见 §7.1；
- `post_logout_redirect_uri` 必须与应用登记的 `redirect_uri`（含 DEV 那套）或 `frontend_url` **同源**，否则 400；
- 伪造/过期 hint 不会撤销任何会话（只记日志并按回跳处理）。

### 14.2 Back-Channel Logout（EADAF 主动通知应用）

在管理台该应用的 SSO 配置里填 **`backchannel_logout_uri`**（应用 BFF 的接收地址）。EADAF 撤销会话时会向它发：

```http
POST {backchannel_logout_uri}
Content-Type: application/x-www-form-urlencoded

logout_token=<RS256 签名的 JWT>
```

应用侧**必须**逐项校验，然后按 `sid` 清掉本地会话并返回 200：

1. 用 JWKS 公钥验签，且限定 `algorithms: ['RS256']`；
2. `iss` 等于 EADAF 的 issuer、`aud` 等于自己的 `application_id`、未过期；
3. 必须带 `events["http://schemas.openid.net/event/backchannel-logout"]`；
4. **不能带 `nonce`**（否则等于允许把 ID Token 当 logout token 重放）；
5. 校验失败返回 400，别清会话。

参考实现（可直接抄）：

- 示例应用 BFF：[`app_example/server/index.mjs`](../app_example/server/index.mjs) 的 `/auth/backchannel-logout`
- 通用 BFF 模板：[`docs/sso-bff-template/server.mjs`](./sso-bff-template/server.mjs) 的同名端点

> 实测效果：在 EADAF 侧撤销会话后，应用 BFF **无需轮询**即清掉会话，`/auth/me` 立刻 401。

### 14.3 老流程（应用密钥签发用户 JWT）已停用

**已停用**的是「用应用密钥签发 / 验签用户 JWT」这条路径。现状：`/auth/login`（带 `application_id`）、`/auth/refresh`、`/auth/sso/exchange` 签发的用户 JWT 统一由**平台密钥 HS256** 签发；`auth` 中间件只接受平台密钥签发的令牌。由此：

- 用应用密钥（`app_secret` / `sso_config.client_secret` / 旧 `salt`）签发的用户 JWT **不再签发、也不再被接受**，调用任何受保护接口都会 401 `TOKEN_INVALID`；
- 业务 BFF 用应用密钥 `jwt.verify` 用户 JWT 的写法**已不可行**，必须二选一：
  1. 迁移到 §13 授权码 + PKCE（平台 RS256，业务侧用 JWKS 公钥本地验签）—— 推荐；
  2. 改为调 `GET /api/v1/auth/check` 做在线校验（不本地验签）；
- `?app=` 仍可用，但只做应用上下文校验（§6.3），不再承担验签密钥选择；
- 旧版本为观测存量而返回的 `Deprecation` / `Warning` / `Link` 响应头已随老路径移除，**不要**再依赖响应头判断迁移进度。

**迁移步骤**：

1. 在管理台确认该应用已启用 SSO、`redirect_uri` = BFF 回调（§2、§13.2）；
2. 按 §13 实现授权码 + PKCE，BFF 用 `/.well-known/jwks.json` 公钥验签并校验 `iss` / `aud` / `exp`；
3. 删除 BFF 里「用应用密钥验用户 JWT」的代码路径；应用密钥只保留「换应用 Token」与「OAuth `client_secret`」两个用途；
4. 可对照 [`app_example/server/index.mjs`](../app_example/server/index.mjs)（示例应用已按 BFF 形态改造）或 [`docs/sso-bff-template`](./sso-bff-template/README.md)。

---

> **文档版本**：2026-12-30（权限 v3：应用组织范围 / 用户权限 / 应用权限）
> **适用**：当前 EADAF 开发版  
> **相关**：AI 调用约定见 [`docs/eadaf-api-skill/SKILL.md`](./eadaf-api-skill/SKILL.md)；权限升级与兼容见 [`docs/权限v3-升级与兼容说明.md`](./权限v3-升级与兼容说明.md)
