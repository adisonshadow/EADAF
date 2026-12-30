# EADAF 外部应用接入指南

> **以仓库里的示例应用 [`app_example`](../app_example/README.md) 为例**（雨伞品牌独立站，应用 code 为 `YS`），讲解外部系统如何接入 EADAF 平台，配置鉴权并调用 API。
>
> 本指南面向接入 EADAF 的业务应用开发者。EADAF 侧的数据模型创建、API 服务发布、指标配置等管理操作由 EADAF 管理员完成，本指南不展开。
>
> 用 AI 编程 Agent 从零建一个 EADAF 应用时，先看 [《用 AI 编程 Agent 做 EADAF 应用》](./ai-agent-eadaf-app-guide.md)：那份讲顺序、边界与踩坑，本文提供 API 细节。

---

## 目录

1. [整体架构与对接全景](#1-整体架构与对接全景)
2. [EADAF 管理员侧准备（以 app_example 为例）](#2-eadaf-管理员侧准备以-app_example-为例)
3. [第一步：获取应用凭证](#第一步获取应用凭证)
4. [第二步：换取访问令牌](#第二步换取访问令牌)
5. [第三步：调用平台接口（内置 API）](#第三步调用平台接口内置-api)
6. [第四步：调用业务数据 API](#第四步调用业务数据-api)
7. [第五步：提交采集数据（采集管道）](#第五步提交采集数据采集管道)
8. [第五步补充：第三方集成密钥（外部厂商专用）](#第五步补充第三方集成密钥外部厂商专用)
9. [第六步：文件存储](#第六步文件存储)
10. [API 发现：公开目录](#api-发现公开目录)
11. [完整代码示例](#完整代码示例)
12. [用户 SSO 单点登录](#用户-sso-单点登录)
13. [常见问题与注意事项](#常见问题与注意事项)

---

## 1. 整体架构与对接全景

```
┌─────────────────────────┐         ┌──────────────────────────────────┐
│ app_example（雨伞独立站） │         │            EADAF 平台              │
│                         │         │                                  │
│  BFF（server/index.mjs） │         │  ┌────────────────────────────┐  │
│  （Java / Python / …）   │         │  │  内置 API（用户/组织/权限）   │  │
│                         │  HTTPS  │  │  GET /api/v1/users          │  │
│   1. 换取 Token          │ ──────► │  │  GET /api/v1/departments    │  │
│   2. 调用 API            │ ◄────── │  └────────────────────────────┘  │
│   3. 提交采集数据         │         │  ┌────────────────────────────┐  │
│   4. 上传/下载文件        │         │  │  业务数据 API（已发布服务）   │  │
│                         │         │  │  GET /api/v1/data/YS/...    │  │
└─────────────────────────┘         │  └────────────────────────────┘  │
                                    │  ┌────────────────────────────┐  │
                                    │  │  采集管道（数据接入）         │  │
                                    │  │  POST /api/v1/ingest/...   │  │
                                    │  └────────────────────────────┘  │
                                    └──────────────────────────────────┘
```

**核心概念：**

| 概念 | 说明 |
|------|------|
| **应用（Application）** | EADAF 中注册的业务应用。示例是 `app_example`，code 为 `YS`，拥有独立的 `application_id` + `app_secret` |
| **app_secret** | 应用统一密钥，用于换取应用 Token（**只在 BFF 或其它服务端保存，绝不暴露到前端**）；**不再用于用户 JWT 的签名 / 验签** |
| **访问令牌（JWT）** | 用 `app_secret` 换取的 Bearer Token，默认有效期 24 小时；由平台密钥签发 |
| **平台接口（内置 API）** | EADAF 平台自带的用户/组织/角色/权限等管理 API |
| **业务数据 API** | EADAF 为该应用数据模型创建并发布的 REST API。示例是订单、会员、伞品，路径形如 `/api/v1/data/YS/order/Order` |
| **采集管道** | 业务应用向 EADAF 提交原始数据的入口。`app_example` 本身不靠采集管道取数，接法与下面第五节相同 |
| **用户 SSO JWT** | 终端用户经 EADAF 登录后回调下发的用户令牌（与下方应用 Token **不是同一种**）；由**平台密钥**签发，应用密钥不参与 |

> `app_example` 的页面登录走用户 SSO（BFF 换票），见 [用户 SSO 接入指南](./sso-integration-guide.md)。本章后续步骤讲的是 **服务端应用 Token** 调 API。

---

## 2. EADAF 管理员侧准备（以 app_example 为例）

在 `app_example` 开始对接前，EADAF 管理员需要完成以下准备工作（这些由管理员在 EADAF 控制台操作，也可以直接导入示例应用的数据包）：

| 步骤 | 操作 | 产出 |
|------|------|------|
| ① | 在导航「应用接入」里创建应用，名称填「雨伞品牌独立站销售管理系统」，code 填 `YS` | 获得 `application_id`（示例为 `1e71c653-630f-4006-b6df-081172b15752`） |
| ② | 在应用列表点击「密钥管理」→「生成密钥」 | 获得 `app_secret`（64 位十六进制字符串） |
| ③ | 打开「应用权限」弹窗，在顶部「API 接入」中开启「启用 API」（即时生效） | 应用 API 功能激活；API 文档可在同一区域打开（Application ID 可在应用列表或「密钥管理」弹窗复制，App Secret 在「密钥管理」生成 / 轮换） |
| ④ | 打开「应用权限」→「业务数据 API」勾选需要的 API（可勾选 `YS` 域批量选择） | App Token 的业务数据 API 范围 |
| ⑤ | 在「应用权限」→「平台接口」勾选该应用需要调用的平台接口（如用户列表、部门列表等） | App Token 的平台接口范围 |
| ⑥ | （按需）在「应用权限」→「事件推送」配置可关联的事件推送；在「组织范围」绑定 / 解绑或新建并绑定允许通过 SSO 进入的组织（组织架构页同步可见） | 事件关联范围 / SSO 准入范围（不影响 App Token） |
| ⑦ | （如需采集）创建采集管道并发布，将 `YS` 应用加入允许列表 | 获得 ingest 路由路径 |

> **应用权限清单**可由管理员在应用「应用权限」弹窗导入 / 导出（单应用），或在应用列表「批量导出权限 / 批量导入权限」（跨应用）。JSON 只含应用身份权限 code，默认合并（merge）、可显式替换（replace），导入前先预览；不包含用户权限、组织范围、密钥、数据范围与启用状态。应用整包导出 / 导入仍仅直接超管可执行。

> **安全边界（2026-12 起）**
> - 应用管理按能力分权：创建 / 基础信息编辑 / 凭证 / SSO / 可绑定角色（角色管理中「绑定平台应用」）/ 应用权限 / 组织范围等是平台可开通的管理台能力，**初始仅超级管理员持有**，由超管按管理范围授予管理员；应用 Token 不能调用管理台接口。开发者密钥、集成密钥创建 / 轮换 / 重新生成 / 明文、应用整包导出 / 导入、平台数据导入 / 恢复、三员治理基线等根权限仅直接超管（`SUPER_ADMIN`）可操作。
> - 普通登录用户的应用列表 / 详情仍可读（页面需要应用下拉），但响应已脱敏，**不返回** `client_secret` / `app_secret` / `salt`。
> - 密钥**只在服务端保存**：生成响应里的 `app_secret` 只出现一次，之后列表 / 详情 / 登录响应都不会再返回。`POST /auth/login` 响应里的 `sso.sso_config` 也只回传跳转所需字段，不含任何密钥。
> - 用户 JWT 由**平台密钥**签发，业务 BFF **不能**再用应用密钥本地验签（见 [SSO §6](./sso-integration-guide.md)）。新接入请走 OAuth 授权码 + PKCE。
> - **应用权限只决定 App Token**（业务数据 API / 平台接口）；用户 Token 能调什么由用户权限决定。应用绑定组织决定 SSO 准入与业务 API 的「随应用组织范围」，不影响 App Token。

**开发者需要向 EADAF 管理员索要：**

- `application_id`（如 `550e8400-e29b-41d4-a716-446655440000`）
- `app_secret`（如 `a1b2c3d4...` 共 64 位）
- EADAF 服务基地址（如 `https://eadaf.your-company.com`）
- 已授权的 API 清单（或公开目录地址）

---

## 第一步：获取应用凭证

EADAF 管理员在控制台完成应用注册和密钥生成后，会提供以下信息：

```
application_id = 550e8400-e29b-41d4-a716-446655440000
app_secret     = a1b2c3d4e5f6...（64 位十六进制，仅出现一次，请妥善保存）
base_url       = https://eadaf.your-company.com
```

> ⚠️ **安全要求**
> - `app_secret` **只在 `app_example` 的 BFF 或其它服务端保存**（环境变量 / 密钥管理服务），绝不写入前端代码、Git 仓库、日志或 URL 参数
> - 生产环境务必使用 HTTPS
> - 开发/测试/生产环境使用不同的应用和密钥

---

## 第二步：换取访问令牌

`app_example` 的服务端使用 `application_id` + `app_secret` 向 EADAF 换取 JWT 访问令牌。页面登录不走这个接口。

### 请求

```http
POST {base_url}/api/v1/applications/token
Content-Type: application/json

{
  "application_id": "550e8400-e29b-41d4-a716-446655440000",
  "app_secret": "a1b2c3d4e5f6..."
}
```

### 成功响应

```json
{
  "code": 200,
  "message": "获取成功",
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

### 错误响应

| HTTP 状态码 | message | 原因 |
|------------|---------|------|
| 400 | application_id和app_secret不能为空 | 参数缺失 |
| 400 | 无效的application_id | `application_id` 不是 UUID |
| 401 | 无效的app_secret | 密钥错误 |
| 404 | 应用不存在 | application_id 错误 |

### 令牌有效期

- 默认 **24 小时**，由服务端 `JWT_EXPIRES_IN` 决定
- 管理端「登录有效期」只影响用户登录令牌，不改变这个应用令牌
- 令牌过期后需重新调用本接口换取新令牌
- 建议在到期前主动再换一次（如提前 5 分钟）
- 这里说的是**应用令牌**；用户 SSO 令牌有效期可能短至 15 分钟，续期用 refresh_token，见 [SSO 接入指南 §6.6](./sso-integration-guide.md)

### 说明

该接口为**公开接口**，无需携带已有 Token。EADAF 通过 body 中的 `application_id + app_secret` 校验应用身份后签发 JWT。外部应用首次对接时直接调用即可。

---

## 第三步：调用平台接口（内置 API）

获取令牌后，业务应用可以调用 EADAF 的平台接口（用户、组织、角色、权限等；文档、代码与错误信息中也常称「内置 API / builtin API」）。

### 认证方式

所有 API 请求在 Header 中携带：

```
Authorization: Bearer {token}
```

### 示例：获取用户列表

```http
GET {base_url}/api/v1/users?page=1&size=20
Authorization: Bearer eyJhbGciOiJIUzI1NiIs...
```

**响应：**

```json
{
  "code": 200,
  "message": "获取用户列表成功",
  "data": {
    "total": 156,
    "items": [
      {
        "user_id": "10000000-0000-4000-8000-000000000001",
        "username": "zhang_san",
        "name": "张三",
        "email": "zhangsan@company.com",
        "department_id": "dept-001",
        "status": "ACTIVE"
      }
    ],
    "page": 1,
    "size": 20
  }
}
```

### 常用平台接口（内置 API）速查

| 功能 | 方法 | 路径 | 需要应用权限 code |
|------|------|------|--------------|
| 用户列表 | GET | `/api/v1/users` | `user:account:list` |
| 用户详情 | GET | `/api/v1/users/:user_id` | `user:account:get` |
| 创建用户 | POST | `/api/v1/users` | `user:account:create` |
| 部门列表 | GET | `/api/v1/departments` | `organization:department:list` |
| 部门树 | GET | `/api/v1/departments/tree` | `organization:department:tree` |
| 部门成员 | GET | `/api/v1/departments/:department_id/users` | `organization:department:members` |
| 角色列表 | GET | `/api/v1/roles` | `authorization:role:list` |
| 权限列表 | GET | `/api/v1/permissions` | `authorization:permission:list` |
| 业务数据模型 | GET | `/api/v1/business-data/schema` | `bizdata:entity:schema` |
| 物化执行 | POST | `/api/v1/business-data/materialization/execute` | `bizdata:materialization:execute` |
| 指标看板 | GET | `/api/v1/business-data/metrics/dashboard` | `bizdata:metrics:dashboard` |
| AI 对话 | POST | `/api/v1/ai/chat/completions` | `ai:runtime:chat` |

> **应用 Token 的授权**：应用令牌（`type: 'application'`）调用平台接口时，只检查该接口 code 是否在应用的「应用权限 → 平台接口」中（`application_permissions`，`scope_type=PLATFORM_API`），逐条生效、不支持通配；**不受用户角色 / 用户权限 / 组织绑定影响**。未授权返回 `403`，`error_code: APPLICATION_API_FORBIDDEN`（`无权访问该内置 API：应用未开通 <code>`）；管理面 / 不可授予应用的能力返回 `403 APPLICATION_API_NOT_GRANTABLE`。系统内置应用 `EADAF` 拥有全部权限。升级前已存在的高风险授权会以「历史豁免」保留运行，但不能新增或导入。

> **用户令牌的授权（管理台 / BFF 代用户）**：按统一用户权限判定。管理员可把接口开通给角色 / 用户 / 组织（可含下级）/ 三员职责 / 全部登录用户，多来源取并集；开通菜单 / 操作权限会自动带出所依赖的平台接口（依赖生效）。未开通、也没有已开通菜单 / 操作依赖它的接口默认 `403`。直接绑定 `SUPER_ADMIN` 的用户不受权限项限制，但账号状态与三员菜单职责隔离仍然生效；用户角色 / 组织 / 职责一律**以数据库为准**，不采信令牌自带声明。
>
> 升级迁移会把旧的平台接口访问限制回填为用户权限；旧表 `builtin_api_configs.access_restriction` 保留一个版本用于回滚，**不再作为判定事实源**。升级后如用户暂时看不到旧菜单或调不通原接口，请管理员在「权限管理」里确认开通（详细迁移口径见 [权限 v3 升级与兼容说明](./权限v3-升级与兼容说明.md)）。

### 示例：获取部门树

```http
GET {base_url}/api/v1/departments/tree
Authorization: Bearer {token}
```

```json
{
  "code": 200,
  "data": [
    {
      "department_id": "dept-001",
      "name": "设备维修中心",
      "code": "repair_center",
      "children": [
        {
          "department_id": "dept-001-01",
          "name": "机械维修科",
          "code": "mechanical"
        }
      ]
    }
  ]
}
```

---

## 第四步：调用业务数据 API

EADAF 为 `app_example` 的数据模型（订单、会员、伞品、售后工单）创建并发布 API 服务后，业务应用可通过数据 API 查询和操作这些数据。

### 调用方式

```http
GET {base_url}/api/v1/data/{routePath}
Authorization: Bearer {token}
```

`routePath` 是 API 服务的路由路径（由 EADAF 管理员在创建 API 服务时定义）。`app_example` 的订单列表是 `YS/order/Order`。

写操作（删除 / 更新）按 OpenAPI 使用 REST 方法与 path id，例如：

```http
DELETE {base_url}/api/v1/data/IPS/master/WorkstationDelete/{id}
PATCH  {base_url}/api/v1/data/IPS/master/WorkstationUpdate/{id}
Content-Type: application/json

{ "body": { "name": "新名称" } }
```

亦兼容 `POST` 到无后缀的 `routePath`，在 JSON body 中传 `id`。错误响应（含 405）均为 `{ "code", "message", "data" }` JSON 信封。

### 示例：查询订单列表

```http
GET {base_url}/api/v1/data/YS/order/Order?operation=find&limit=10&skip=0
Authorization: Bearer {token}
```

> 业务数据 API 的分页请求参数为 **`limit` + `skip`**（不要用平台内置用户列表的 `page`/`size` 混用）。

**响应（分页列表必须遵守）：**

```json
{
  "code": 200,
  "message": "调用成功",
  "data": {
    "items": [
      {
        "order_no": "YS-2026-0001",
        "status": "paid",
        "created_at": "2026-07-10T08:30:00Z"
      }
    ],
    "pagination": {
      "total": 42,
      "page": 1,
      "pageSize": 10,
      "totalPages": 5,
      "hasNext": true
    }
  }
}
```

| 字段 | 说明 |
|------|------|
| `items` | 当前页记录 |
| `pagination.total` | 总记录数（必须） |
| `pagination.page` | 当前页，从 1 开始 |
| `pagination.pageSize` | 每页条数 |
| `pagination.totalPages` | 总页数 |
| `pagination.hasNext` | 是否有下一页 |

**所有带分页的业务数据列表 API** 均须返回上述 `items` + `pagination` 结构；禁止仅平铺 `total`/`count`。

### 参数传递

参数可通过三种方式传递：

| 方式 | 示例 | 适用场景 |
|------|------|---------|
| Query 参数 | `?limit=10&skip=0&operation=find` | GET 请求，简单过滤与分页 |
| JSON Body | `{"status": "open", "level": "urgent"}` | POST 请求 |
| parameters 嵌套 | `{"parameters": {"status": "open"}}` | POST 请求（推荐） |

### SSE 流式查询

对于大数据量查询，支持 SSE 流式返回：

```http
GET {base_url}/api/v1/stream/data/YS/order/Order?status=paid
Authorization: Bearer {token}
Accept: text/event-stream
```

**SSE 事件流：**

```
event: meta
data: {"serviceId":"...","code":"YS:order:Order","operation":"find"}

event: item
data: {"index":0,"item":{"order_no":"YS-2026-0001",...}}

event: item
data: {"index":1,"item":{"order_no":"YS-2026-0002",...}}

event: done
data: {"total":42,"count":2}
```

> **注意**：SSE 仅支持读类操作（find / aggregate 等），不支持写入操作。

### ⚠️ 业务数据 API 的权限判定（权限 v3）

**应用 Token**：只看该应用的「应用权限 → 业务数据 API」是否包含本 API；包含即放行，不检查用户角色 / 组织，也不受应用绑定组织影响。未授权返回 `403`，`error_code: APP_NOT_ALLOWED`（`该 API 未在应用权限中授权给该应用`）。系统内置应用 `EADAF` 拥有全部业务 API。第三方集成密钥不是平台应用 Token，按服务侧「允许的第三方应用」名单判定（见第五步补充）。

**用户令牌**：按用户权限判定，默认拒绝。来源包括角色 / 用户 / 组织（可含下级）/ 三员职责 / 全部登录用户，多个来源取并集；直接绑定 `SUPER_ADMIN` 的用户不受权限项限制。业务 API 另支持**「随应用组织范围」**来源，命中需同时满足：

1. 该业务 API 已开通「随应用组织范围」来源（旧 `mode=none` 已回填，管理员可在「业务 API 用户权限」中收回）。
2. 令牌带**验签后的可信应用归属**：平台 SSO 用户令牌的 `application_id`，或 OAuth 访问令牌的 `azp` / `aud` 由服务端映射到真实应用。仅凭 `?app=` 查询参数不算。
3. 该应用处于 ACTIVE、已启用 API，且应用权限包含这个业务 API。
4. 用户通过该应用的组织范围校验：应用未绑定组织则放行该应用的 SSO 用户；已绑定则用户所属组织须位于任一绑定组织及其下级内，且组织有效。

用户 Token 未命中返回 `403`，`error_code: PERMISSION_DENIED`（`无权访问该 API 服务：未开通该业务 API 的用户权限`）。

> **升级兼容**：旧 API 服务内部策略 `mode=none` 默认迁为「随应用组织范围」，比旧行为收紧（旧版任意已登录用户令牌可调、不校验应用组织）；旧 `role` / `department` 策略对真实用户令牌从未生效，升级**不自动启用**，需管理员显式开通。平台内不经应用的直调，需显式开通「全部登录用户」或对应角色 / 用户。
>
> 新建业务 API 默认带「随应用组织范围」来源，但需至少一个应用的应用权限包含该 API 后才可能命中；管理员可收回该来源。
>
> 应用绑定 / 解绑组织只改变 SSO 准入和「随应用组织范围」，不改变应用 Token，也不改变显式角色 / 用户 / 组织授权。

---

## 第五步：提交采集数据（采集管道）

业务应用可通过采集管道向 EADAF 提交原始数据，由 EADAF 侧的管道脚本解析、转换并存储。`app_example` 的页面数据不走采集管道，下面只说明接法。

### 请求格式

```http
POST {base_url}/api/v1/ingest/{routePath}
Authorization: Bearer {token}
Content-Type: application/octet-stream

<原始字节数据>
```

- `routePath`：采集管道的路由路径（由 EADAF 管理员创建管道时定义）
- **Content-Type**：根据管道协议类型选择（`application/octet-stream` / `text/plain` 等）
- **请求体**：原始数据（非 JSON），最大 **1MB**

### 示例：提交原始数据

路径由管理员在采集管道上配置。下面用 `YS/orderIngest` 示意，不是 `app_example` 自带的管道。

```bash
curl -X POST "{base_url}/api/v1/ingest/YS/orderIngest" \
  -H "Authorization: Bearer {token}" \
  -H "Content-Type: application/octet-stream" \
  --data-binary "@/tmp/payload.bin"
```

**响应：**

```json
{
  "code": 200,
  "message": "数据采集成功",
  "data": {
    "processed": 1,
    "pipeline": "YS:orderIngest"
  }
}
```

### 采集管道授权

采集管道可配置应用白名单（`restrictSources` + `applicationIds`）：
- **未开启限制**：任何持有有效令牌的应用均可提交
- **已开启限制**：仅白名单内的 `application_id` 可提交，否则返回 `403`
- 开启限制但白名单为空 → **一律拒绝**（配了限制就必须配名单，避免"以为配了其实没配"）
- 第三方集成密钥（见下节）同样可以提交，按密钥所属应用判定

---

## 第五步补充：第三方集成密钥（外部应用专用）

先约定两个称呼：

- **平台应用**：基于 EADAF 开发、在「平台应用」（`/service_provider`）登记，用应用 Token 调用。
- **外部应用（第三方应用）**：与 EADAF 技术栈无关、只通过 API 交互的系统，在「系统运维 → 外部应用」登记并签发集成密钥。

外部厂商不建议使用 `app_secret`（权限过粗）或开发者密钥（全权主体）。由我方管理员在
**系统运维 → 外部应用和密钥** 为厂商对应的平台应用签发一把集成密钥：

```
eadaf_pk_<12 位识别段>_<64 位随机串>
```

直接当 Bearer 使用，**不需要换取 Token**：

```http
GET {base_url}/api/v1/data/NLAPP/trade/OrderFind?limit=20
Authorization: Bearer eadaf_pk_xxxxxxxxxxxx_xxxxxxxx...
```

**能调什么**：只有 API 服务「对外访问」里**「允许的第三方应用」包含这把密钥**的接口。
未勾选返回 `403 APP_NOT_ALLOWED`。它独立于用户权限 / 应用权限两套模型，互不影响。平台应用 Token 不在这里授权：由该应用的「应用权限 → 业务数据 API」决定；API 服务表单只保留第三方应用（集成密钥）名单。

**常见错误码**：

| HTTP | error_code | 含义 |
|------|------------|------|
| 401 | `INTEGRATION_KEY_INVALID` | 密钥不存在 / 已禁用 / 已删除 |
| 401 | `INTEGRATION_KEY_EXPIRED` | 超过过期时间 |
| 401 | `INTEGRATION_KEY_DISABLED` | 平台关闭了集成密钥总开关 |
| 403 | `APP_NOT_ALLOWED` | 服务未对外开放，或该应用不在允许列表 |

**安全约定**：密钥只放对方服务端；不要写进前端、Git、日志或公开聊天记录。密钥可设过期时间与每分钟上限，
禁用/删除后立即失效；轮换会新建一把并给旧密钥 7 天宽限期。创建 / 轮换 / 重新生成 / 查看明文仅直接超管可操作；获授权的管理员可管理元数据、启停与改名。

---

## 第六步：文件存储

业务应用可使用 EADAF 的文件存储能力上传/下载附件（如售后图片）。

### 上传文件

```http
POST {base_url}/api/v1/storage/objects/upload
Authorization: Bearer {token}
Content-Type: multipart/form-data

# FormData:
#   bucketId: <目标 Bucket ID>
#   file: <文件二进制>
```

### 下载文件

```http
GET {base_url}/api/v1/storage/objects/{objectId}/download
Authorization: Bearer {token}
```

大文件支持 HTTP Range 断点续传：

- 先 `HEAD` 同一地址，从 `Content-Length` 取总大小、从 `ETag` 取版本；
- 续传时带 `Range: bytes=<已写字节数>-`（或 `bytes=start-end`），响应 `206` 并带 `Content-Range`；
- 建议同时带 `If-Range: <ETag>`：文件变化时服务端返回 `200` 全量，客户端应从头重下；
- 范围越界返回 `416`；多段或非法 `Range` 会被忽略并返回 `200` 全量；
- 每次请求都需要重新带 `Authorization`，`/preview` 同样支持 Range。

### 预览图片

```http
GET {base_url}/api/v1/storage/objects/{objectId}/preview
Authorization: Bearer {token}
```

---

## API 发现：公开目录

开发者可通过公开目录接口**无需登录**地查看 `YS` 应用被授权的全部 API 清单（含参数结构、响应结构）。

### 请求

```http
GET {base_url}/api/v1/applications-public/{key}/api-catalog
```

`key` 可以是应用 code（`YS`）或 `application_id`。

### 返回内容

```json
{
  "code": 200,
  "data": {
    "application": {
      "application_id": "550e8400-...",
      "name": "雨伞品牌独立站销售管理系统",
      "code": "YS"
    },
    "tree": [
      {
        "code": "YS",
        "name": "YS",
        "isDomainNode": true,
        "children": [...]
      }
    ],
    "services": [
      {
        "code": "YS:order:Order",
        "name": "订单",
        "routePath": "YS/order/Order",
        "basePath": "/api/v1/data/YS/order/Order",
        "operations": [
          {
            "operation": "find",
            "httpMethod": "GET",
            "routePattern": "",
            "parametersSchema": { "type": "object", "properties": {...} },
            "mockParameters": { "status": "open" },
            "responseInterface": "interface Result { items: FaultOrder[]; pagination: { total: number; page: number; pageSize: number; totalPages: number; hasNext: boolean } }"
          }
        ]
      }
    ],
    "builtinApis": [
      {
        "code": "user:account:list",
        "label": "用户列表",
        "routePath": "/api/v1/users",
        "httpMethods": ["GET"],
        "actions": ["read"]
      }
    ],
    "builtinApiTree": [...]
  }
}
```

> 💡 **提示**：公开目录还提供了 Swagger 风格的在线文档页面，访问地址为：
> `{前端地址}/public/applications/YS/api-docs`
> 可直接在浏览器中打开查阅，无需登录。
> 页面上的四个分类也各自有可直达、可分享的地址：
> `…/api-docs/builtin-apis`（平台内置 API）、`…/api-docs/collection-apis`（采集管道）、
> `…/api-docs/outbound-webhooks`（推送外部）；业务 API 的选中项本身就是 `…/api-docs/<routePath>`。

---

## 完整代码示例

### Python 示例

```python
import json
import requests
import os

class EADAFClient:
    """EADAF 平台 API 客户端"""

    def __init__(self, base_url, application_id, app_secret):
        self.base_url = base_url.rstrip('/')
        self.application_id = application_id
        self.app_secret = app_secret
        self.token = None

    def get_token(self):
        """换取访问令牌"""
        headers = {"Content-Type": "application/json"}

        resp = requests.post(
            f"{self.base_url}/api/v1/applications/token",
            json={
                "application_id": self.application_id,
                "app_secret": self.app_secret,
            },
            headers=headers,
        )
        data = resp.json()
        if data.get("code") == 200:
            self.token = data["data"]["token"]
            return self.token
        raise Exception(f"获取 Token 失败: {data.get('message')}")

    def _request(self, method, path, **kwargs):
        """发送已认证请求"""
        if not self.token:
            raise Exception("未获取 Token，请先调用 get_token()")
        headers = kwargs.pop("headers", {})
        headers["Authorization"] = f"Bearer {self.token}"
        resp = requests.request(
            method,
            f"{self.base_url}{path}",
            headers=headers,
            **kwargs,
        )
        return resp.json()

    # ===== 内置 API =====

    def list_users(self, page=1, size=20):
        """获取用户列表"""
        return self._request("GET", "/api/v1/users", params={"page": page, "size": size})

    def get_department_tree(self):
        """获取部门树"""
        return self._request("GET", "/api/v1/departments/tree")

    # ===== 业务数据 API =====

    def query_orders(self, status=None, limit=10, skip=0):
        """查询订单（业务数据 find：limit/skip）"""
        params = {"operation": "find", "limit": limit, "skip": skip}
        if status:
            params["filter"] = json.dumps({"status": status})
        return self._request("GET", "/api/v1/data/YS/order/Order", params=params)

    # ===== 采集管道 =====

    def ingest_payload(self, raw_bytes):
        """向采集管道提交原始数据"""
        resp = requests.post(
            f"{self.base_url}/api/v1/ingest/YS/orderIngest",
            data=raw_bytes,
            headers={
                "Authorization": f"Bearer {self.token}",
                "Content-Type": "application/octet-stream",
            },
        )
        return resp.json()


# ===== 使用示例 =====
if __name__ == "__main__":
    client = EADAFClient(
        base_url=os.getenv("EADAF_BASE_URL", "https://eadaf.your-company.com"),
        application_id=os.getenv("EADAF_APP_ID"),
        app_secret=os.getenv("EADAF_APP_SECRET"),
    )

    # 1. 获取 Token（公开接口，直接用 application_id + app_secret 换取）
    token = client.get_token()
    print(f"Token: {token[:20]}...")

    # 2. 调用内置 API
    users = client.list_users(page=1, size=5)
    print(f"用户总数: {users['data']['total']}")

    dept_tree = client.get_department_tree()
    print(f"部门: {len(dept_tree['data'])} 个根部门")

    # 3. 查询业务数据
    orders = client.query_orders(status="paid")
    print(f"订单: {orders['data']['pagination']['total']} 条")

    # 4. 提交采集数据
    payload = b"\x01\x02\x03\x04"  # 实际的原始字节
    result = client.ingest_payload(payload)
    print(f"采集结果: {result}")
```

### Java 示例（关键片段）

```java
// EADAF 客户端 - Token 获取与 API 调用
public class EadafClient {
    private final String baseUrl;
    private final String applicationId;
    private final String appSecret;
    private String token;

    // 换取 Token（公开接口，无需已有 Token）
    public void refreshToken() throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(baseUrl + "/api/v1/applications/token").openConnection();
        conn.setRequestMethod("POST");
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setDoOutput(true);
        String body = String.format(
            "{\"application_id\":\"%s\",\"app_secret\":\"%s\"}",
            applicationId, appSecret
        );
        conn.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8));

        // 解析响应获取 token
        String response = new String(conn.getInputStream().readAllBytes());
        // JSON 解析提取 data.token ...
        this.token = parseTokenFromResponse(response);
    }

    // 调用内置 API
    public String listUsers(int page, int size) throws Exception {
        return apiGet("/api/v1/users?page=" + page + "&size=" + size);
    }

    // 调用业务数据 API
    public String queryOrders(String status) throws Exception {
        return apiGet("/api/v1/data/YS/order/Order?status=" + status);
    }

    private String apiGet(String path) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(baseUrl + path).openConnection();
        conn.setRequestProperty("Authorization", "Bearer " + token);
        return new String(conn.getInputStream().readAllBytes());
    }
}
```

---

## 用户 SSO 单点登录

当需要**终端用户**登录 EADAF 并进入业务前端（而非仅服务端调 API）时，使用用户 SSO，而不是 `applications/token`。

要点（详情见权威文档）：

- EADAF 应用配置的 `redirect_uri` 填 **BFF** 回调，不要填前端页面
- 对接推荐 `HEADER_REDIRECT`；平台默认仍为 `POST_REDIRECT`
- **用户 JWT 由平台密钥签发**，与应用 Token 的用途和密钥体系都不同，不可混用；**应用密钥不再参与用户 JWT 的签名 / 验签**
- 老流程（应用密钥签发的用户 JWT）**已停用**：旧令牌不再被接受（401 `TOKEN_INVALID`），业务侧用应用密钥本地验签也不再可行。新接入走 **OAuth 2.0 授权码 + PKCE**（平台 RS256 + JWKS 公钥本地验签），存量接入至少改为调用 `/auth/check` 在线校验
- `?app={application_id}` 仅做应用上下文校验，且必须与令牌声明（平台 SSO 令牌的 `application_id`，或 OAuth `azp` / `aud` 的服务端映射结果）一致（不一致 401 `APP_CONTEXT_INVALID`）；签名校验由平台密钥 / JWKS 完成，与 `?app=` 无关。应用维度授权只认验签后的令牌声明，`?app=` 不建立应用归属
- 初始账号或管理员刚重置密码的账号，在改密前调其他接口会返回 `403 PASSWORD_CHANGE_REQUIRED`；先完成改密
- **首登改密（独立页）**：业务应用不要自建改密表单，改密门直接嵌入 EADAF `/auth/first-login`（`embed=1&app=&access_token=&parent_origin=`）——独立页只有改密表单，不带管理台侧边栏/顶栏/菜单，也不再使用弹窗；改密成功后 EADAF 会 `postMessage`，父应用还要轮询 BFF 复核后解锁。未改密时 `/oauth/authorize` 返回 403 `password_change_required`，EADAF 授权页会自动引导到该独立页并回跳。
- **个人中心（已改密用户）**：资料 / 修改密码入口用 `/account/center`（`embed=1&hideHeader=1&app=&access_token=&parent_origin=&tab=`）。参数与父应用处理见 [SSO 接入指南 §6.8](./sso-integration-guide.md)
- HashRouter（Electron）二次跳转必须带 `/#/auth/callback?...`
- **用户令牌续期与回跳**：access token 可能只有 15 分钟；前端持有用户令牌的接入方必须在 401 时先用 refresh_token 静默刷新并重放（单飞刷新 + 回写轮换后的 refresh_token），刷新失败才回登录；401/路由守卫跳登录前保存当前业务路径，回调只消费一次、只接受站内路径，否则会出现「用着用着跳 EADAF 登录又回首页」。详见 [SSO 接入指南 §6.6、§8、§10](./sso-integration-guide.md)

完整流程、BFF 接口清单、联调与排障：**[用户 SSO 接入指南](./sso-integration-guide.md)**。

应用和 EADAF 可以不在同一个域名或 IP。登录态不靠两边共用 Cookie，靠浏览器跳转：

- 业务页发现未登录或令牌失效，先回到**本应用**的登录页，不要带着失效令牌继续停在业务页。
- 本应用登录页在地址**没有** `logged_out=1` 时，转到 EADAF `/auth/login?app={application_id}`。管理台会话还在时，EADAF 显示「您已登录，正在打开……」并回到应用。这个登录页**不得**清掉 EADAF 的登录状态。
- 退出不能只删本站 `localStorage`。必须打开 EADAF `/auth/logout?app={application_id}&post_logout_redirect_uri={与 SSO 回调同源的地址}`。登录页往往和 BFF 回调不在同一个端口，所以回跳先落到 BFF（例如 `/auth/logged-out`），再由 BFF 转到前端登录页并附上 `logged_out=1`。中转页会撤销会话并清掉本浏览器里的平台令牌和应用令牌。
- 登录页收到 `logged_out=1` 时停在本页，等用户再点登录。不要马上自动跳回 EADAF，否则会被还没清掉的会话重新登进去。
- `post_logout_redirect_uri` 必须和该应用已登记的 `redirect_uri`、DEV 重定向或 `frontend_url` 同源。

---

## 常见问题与注意事项

### Token 相关

| 问题 | 解决方案 |
|------|---------|
| Token 过期（401） | 重新调用 `/api/v1/applications/token` 换取新 Token |
| `app_secret` 泄露 | 立即通知 EADAF 管理员重新生成密钥，旧 Token 失效 |
| 频繁换 Token | Token 默认 24h 有效，建议缓存并在到期前 5 分钟刷新 |
| 用户 SSO 登录后又回登录页 | 见 [SSO 故障速查](./sso-integration-guide.md#10-常见故障速查)：Hash 回调格式、StrictMode、check 误清 token |
| SSO `check` 总是 401 | 旧的应用密钥签发用户令牌不再被接受；业务侧仍用应用密钥本地验签（已不可行）；未登录 / 令牌过期。用 `/api/v1/auth/check` 或迁移授权码 + PKCE |
| 业务应用一发 EADAF 请求就掉登录 | 401 语义混淆：旧版「应用密钥签发」的用户令牌已不再被接受（401 `TOKEN_INVALID`），需重新登录或迁移；缺 `?app=` 不再导致平台签名令牌 401。先复核 `/auth/check` 再清登录态，见 [SSO §6.3](./sso-integration-guide.md) |
| `403 请先修改初始密码`（`PASSWORD_CHANGE_REQUIRED`） | 账号处于 `must_change_password=true`（初始 admin 或管理员刚重置密码）。先完成改密；改密前只放行改密 / 登出 / 刷新 / check 等必要接口。业务应用可嵌入 EADAF 个人中心引导改密，见 [SSO §6.8](./sso-integration-guide.md) |
| DataAPI 403 但用户已登录 | 先看令牌类型：**应用 Token** 是应用权限（业务数据 API）未授权（`APP_NOT_ALLOWED`）；**用户令牌** 是用户权限未开通（`PERMISSION_DENIED`），或未命中「随应用组织范围」（检查应用权限、组织范围和可信应用声明）。与 SSO 登录会话本身无关，不要清登录态 |
| `401 APP_CONTEXT_INVALID` | `?app=` 指向的应用不可用于 SSO，或与令牌声明（`application_id` / OAuth `azp`·`aud`）不一致。先核对应用与令牌归属；**不要靠 `?app=` 建立应用维度授权**，应用维度只认验签后的令牌声明 |

### 权限相关

| 问题 | 原因 | 解决方案 |
|------|------|---------|
| `403 APPLICATION_API_FORBIDDEN`（`无权访问该内置 API：应用未开通 <code>`） | **应用 Token** 调用平台接口，但该接口未在应用的「应用权限 → 平台接口」中授权 | 联系 EADAF 管理员在应用「应用权限 → 平台接口」勾选对应接口（历史高风险授权以「历史豁免」保留，不能新增） |
| `403 APPLICATION_API_NOT_GRANTABLE` | **应用 Token** 调用管理面 / 不可授予应用的能力，或存量高风险授权没有 `legacy_exempt` | 应用 Token 不能调用管理台接口；该能力应改用用户令牌或独立服务账号。存量高风险授权由管理员核对迁移报告后处理 |
| `403 BUILTIN_API_FORBIDDEN`（`无权访问该内置 API：未开通 <code>`） | 用**用户令牌**调用平台接口，但用户没有该接口的用户权限（未直接开通，也没有已开通菜单 / 操作依赖它） | 管理员在「权限管理」给用户所属角色 / 用户 / 组织 / 职责开通；菜单 / 操作开通会自动带出所依赖的平台接口。升级迁移后如个别用户暂时不可用，请在权限管理确认开通 |
| `403` `APP_NOT_ALLOWED`（业务数据 API） | **应用 Token** 调用业务数据 API，但该 API 不在应用的「应用权限 → 业务数据 API」中 | 联系管理员在「应用权限 → 业务数据 API」勾选该 API；系统应用 `EADAF` 默认拥有全部业务 API |
| `403` `PERMISSION_DENIED`（业务数据 API） | **用户令牌**调用业务数据 API，但未开通该业务 API 的用户权限，或未命中「随应用组织范围」 | 管理员确认用户权限（角色 / 用户 / 组织 / 职责 / 全部登录用户）与「随应用组织范围」来源；命中后者还需应用已启用 API 且 ACTIVE、应用权限包含该 API、应用组织范围校验通过、令牌带可信应用声明（`?app=` 不算） |
| `403 APP_ORG_FORBIDDEN`（用户 SSO） | 应用绑定了组织，而当前用户不属于绑定组织（含其下级部门）；或所属组织已停用/过期 | 联系管理员把用户调整到绑定组织，或在应用页「组织范围」/「组织架构 → 绑定平台应用」调整绑定；超级管理员不受限制。**应用令牌不受此限制**；组织范围同时影响业务 API 的「随应用组织范围」 |
| `401 无效的应用令牌` | 应用未启用 API 或状态非 ACTIVE | 联系管理员检查应用状态和 `api_enabled` |
| `403 当前业务系统无权向该采集管道提交数据` | 采集管道开启了来源限制且未包含该应用 | 联系管理员将 `YS` 加入管道应用白名单 |

### 请求格式

| 问题 | 原因 |
|------|------|
| `413 请求体超过 1MB 限制` | 采集管道请求体超过 1MB，需分批提交 |
| `400` 参数错误 | 检查请求参数是否符合 API 目录中的 JSON Schema 定义 |
| 采集数据解析失败 | 确认 Content-Type 与管道协议类型匹配 |

### 最佳实践

1. **Token 管理**：在服务端缓存 Token，设置定时刷新（提前于过期时间），避免每次请求都换 Token
2. **错误重试**：对 401 错误实现自动刷新 Token 后重试的机制
3. **分页查询**：业务数据列表使用 `limit` + `skip`，响应读取 `data.items` 与 `data.pagination`；平台内置列表仍可用 `page` + `size`。大数据量也可使用 SSE 流式接口
4. **环境隔离**：开发/测试/生产环境使用不同的 EADAF 应用和密钥
5. **日志脱敏**：日志中不要记录完整的 `app_secret` 和 `token`
6. **超时设置**：HTTP 客户端设置合理的连接超时（建议 10s）和读取超时（建议 30s）
7. **别再本地验用户 JWT**：应用密钥只用于换应用 Token / OAuth `client_secret`，用户 JWT 的校验走平台 `/auth/check` 或授权码 + PKCE 的 JWKS 公钥验签

---

## 附录：标准响应格式

所有 EADAF API 使用统一的响应格式：

```json
{
  "code": 200,
  "message": "success",
  "data": { ... }
}
```

错误响应：

```json
{
  "code": 403,
  "message": "无权访问该内置 API：应用未开通 user:account:list",
  "error_code": "APPLICATION_API_FORBIDDEN",
  "data": null
}
```

---

> **文档版本**：2026-12-30（权限 v3：用户权限 / 应用权限 / 应用组织范围）
> **SSO 权威文档**：[sso-integration-guide.md](./sso-integration-guide.md)  
> **权限升级说明**：[权限v3-升级与兼容说明.md](./权限v3-升级与兼容说明.md)
