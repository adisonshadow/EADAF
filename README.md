# EADAF

智能数据应用底座（Enterprise AI-Driven Data Application Foundation）是一套面向企业应用的数据智能应用平台，由统一身份权限、三方应用接入、基于AI的业务数据建模、基于AI的API 服务构建与 AI 能力编排组成。

推荐使用 AI Agent VibeCoding 基于 EADAF  的应用：把业务需求交给 Deepseek harness、Codex、Grok build等 AI 编程 Agent，让它完成应用创建、数据建模、API 发布和业务应用生成。准备清单、提示词与安全边界见第 7 节。

当前版本：**v3.0.1**；本仓库是 **pnpm monorepo**。

## 1. 仓库组成

| 目录                                              | 说明                                           |
| ----------------------------------------------- | -------------------------------------------- |
| `backend`                                       | Koa + Sequelize REST API                     |
| `frontend`                                      | React + Vite 管理端                             |
| `app_example`                                   | 业务应用示例：雨伞品牌独立站销售管理（前端极简，账号/数据/AI 全部复用平台）     |
| `package/ai-base`                               | `@eadaf/ai-base` 源码包（AI 助手前端组件，workspace 引用） |
| `eadaf-runtime`                                 | 平台运行时骨架（在线 / 离线 × Compose / K8s，不含业务应用）      |
| `scripts/deploy`                                | 开发机打包脚本（平台包、应用包）                             |
| `deploy-artifacts/EADAF`、`deploy-artifacts/APP` | 打包产物目录（不入Git库）                               |

## 2. 能力概览

### 2.1 身份与访问管理（IAM）

- **用户管理**：账号全生命周期、部门归属、状态控制、密码重置
- **组织架构**：多层级部门树（邻接表 + 闭包表）
- **角色管理**：RBAC 角色定义与权限绑定
- **角色绑定**：用户、组织均可绑定多个角色；用户有效角色 = 直接角色 ∪ 组织继承角色
- **权限**：菜单、操作、平台接口、业务 API 四类权限项统一授权：可按角色 / 用户 / 组织（可含下级）/ 三员职责 / 全部登录用户开通，多来源取并集、默认拒绝。权限页提供「开通权限 / 已开通权限」与批量开通 / 收回，已开通可按角色 / 用户查看；应用管理、应用权限、组织范围、导入导出等管理台能力同样作为用户权限开通，根权限仅直接超管持有。升级与兼容说明见 [docs/权限v3-升级与兼容说明.md](./docs/权限v3-升级与兼容说明.md)
- **三员**：可选的职责分离。开启后系统管理员的高风险操作需安全保密管理员审批，安全审计员只核查这两类人的日志并可导出报告。关闭三员需直接超管最终确认：审批链不会自动关闭，也不会自动补授超管；直接超管确认关闭时按现有行为给在职的系统管理员 / 安全保密管理员补授 `SUPER_ADMIN`。用法见 [docs/三员审批与审计.md](./docs/三员审批与审计.md)
- **认证**：登录验证码、JWT / Refresh Token、会话校验、强制首登改密；用户 JWT 由平台密钥签发，应用密钥只用于换应用 Token / OAuth `client_secret`

### 2.2 应用与单点登录（SSO）

- **应用接入**：三方应用注册、密钥与回调配置；基础信息、凭证、SSO、可绑定角色（在角色管理中按角色「绑定平台应用」维护）、应用权限、组织范围按管理台能力分权（初始仅超管持有，可由超管开通），开发者密钥 / 集成密钥签发与明文 / 应用整包导入导出等根权限仅直接超管可操作。密钥只在服务端保存，列表 / 详情与登录响应均不返回密钥
- **SSO**：统一认证入口；推荐 OAuth 2.0 授权码 + PKCE（平台 RS256 + JWKS），用户 JWT 由平台密钥签发；`?app=` 只做与令牌应用声明的一致性校验，应用维度判定只认验签后的令牌声明。应用绑定组织决定 SSO 准入，可在应用页「组织范围」或组织架构页双向维护
- **API 接入**：启用 API 与 API 文档入口集中在应用权限弹窗顶部「API 接入」区；「启用 API」开关即时保存，未启用时下方权限暂不生效，API 文档在启用后可查看。应用凭证 Application ID 可在应用列表或「密钥管理」弹窗中复制，App Secret 在「密钥管理」生成 / 轮换（应用编辑页只维护基础信息）。应用 Token 的调用范围由「应用权限」决定（业务数据 API / 平台接口 / 事件推送），用户 Token 的调用范围由用户权限决定（业务 API 的「随应用组织范围」来源还与组织绑定联动）
- **应用权限**：只作用于应用 Token，不受用户角色 / 组织限制；系统内置应用 `EADAF` 拥有全部权限且不可修改。应用权限清单支持单应用 / 跨应用 JSON 导入导出，默认合并、可显式替换，导入前先预览；应用整包导出 / 导入仍仅直接超管可执行

### 2.3 数据开发（BizData）

- **数据模型**：Scope 树、ER 实体、字段、枚举、关系的可视化设计
- **物化执行**：按实体生成 DDL / 结构预览，把模型物化到目标库
- **数据库连接**：支持 PostgreSQL、MongoDB、Redis 连接管理与测试
- **物化历史**：执行记录、版本 stale 状态、按连接筛选
- **AI 联动**：通过 AISurface / Tool 与对话侧联动刷新页面状态

### 2.4 AI 能力（AIBase）

- **模型服务商与 AI 模型**：Provider、Model、能力标签管理
- **Scopes / 工具 / 技能**：工具注册、技能编排、应用绑定
- **AI 网关**：统一 Chat 上游转发、流式响应、Tool 调用
- **AI 请求日志**：AI 调用审计与排查
- **前端 AI Chat**：基于 `@eadaf/ai-base` 的嵌入式对话与 Tool 步骤展示
- **AI 编程 Agent（VibeCoding）**：配合开发者密钥、API Skill 与接入指南，可用外部 AI 编程 Agent 基于 EADAF VibeCoding 应用，详见第 7 节

## 3. 本地开发

环境要求：Node.js **≥ 22.13**、pnpm **10+**、PostgreSQL 14+、Redis（可选）；文件上传 / 预览需要 MinIO。

```bash
pnpm install
cd backend
cp .env.development .env.development.local   # 可选：本机覆盖（不入库）
pnpm compose:up                    # PostgreSQL + Redis + MinIO（含 MySQL 用 compose:mysql:up）
pnpm init-db                       # 仅本机 / 空库，会重建 eadaf schema
cd ..
pnpm dev                           # API 29526 + 管理端 29527（停止：pnpm killdev）
```

- 管理端：[http://localhost:29527](http://localhost:29527) · API 文档：[http://localhost:29526/swagger](http://localhost:29526/swagger) · 默认账号：`admin / 123456`（初始化后尽快改密）。
- 默认 `init-db` 会 **DROP 并重建** `eadaf` schema，只用于本机或空库；已有数据的库不要执行，详见第 8 节。
- 环境变量、启动自检、Skill / Tool 同步与分端启动见 [backend/README.md](./backend/README.md)、[frontend/README.md](./frontend/README.md)；开发/测试服务器 DEV 部署见 [docs/dev-server-deploy.md](./docs/dev-server-deploy.md)。

注意：如果你只是想开发基于EADAF的应用，而不是修改EADAF源码，强烈建议你在本地使用 EADAF的depoly安装包来安装。

## 4. pm2 托管

前后端内置 `pm2dev` / `pm2prod`，基于 `pm2 startOrReload`，重复执行不会产生重复进程；pm2 是 workspace 依赖，无需全局安装。

```bash
pnpm pm2dev        # eadaf-api-dev + eadaf-web-dev
pnpm pm2prod       # eadaf-api + eadaf-web（前端需先构建）
```

进程对照、日志、开机自启与低配服务器注意事项见 [docs/dev-server-deploy.md](./docs/dev-server-deploy.md) 第 7 节；进程配置见 [backend/ecosystem.config.cjs](./backend/ecosystem.config.cjs)、[frontend/ecosystem.config.cjs](./frontend/ecosystem.config.cjs)。

注意：我们不推荐在生产服务器上使用 pm2 托管模式，这个模式我们通常用在协同开发/测试服务器上。

## 5. 打包与部署

开发机打出运行时压缩包，到 Linux 上安装 / 升级；平台包不含业务应用，支持 CentOS、Ubuntu、Debian 与 amd64 / arm64。

```bash
pnpm pack:eadaf    # 平台安装 / 升级 / 补丁 → deploy-artifacts/EADAF/
pnpm pack:app      # 业务应用包 → deploy-artifacts/APP/
```

- 网络与 Compose / K8s、包内容、安装 / 升级步骤、域名与 HTTPS 反代见 [docs/pack-and-deploy.md](./docs/pack-and-deploy.md)。
- 开发期增量同步（`pnpm sync:web` / `pnpm sync:api` 等）见 [docs/pack-and-deploy.md](./docs/pack-and-deploy.md) 第 6 节；服务器 DEV 部署见 [docs/dev-server-deploy.md](./docs/dev-server-deploy.md)。
- 安装包只含最小种子，升级包不含业务数据；实例间迁移见第 6 节与 [docs/data-transfer.md](./docs/data-transfer.md)，权限 v3 升级见 [docs/权限v3-升级与兼容说明.md](./docs/权限v3-升级与兼容说明.md)。
- 上传文件存放在 MinIO 独立卷 `eadaf_minio_data`；升级会先启动 MinIO 再重建 API。

## 6. 数据包导出 / 导入（系统运维）

两套**已运行**的 EADAF 之间同步配置与业务数据，只用管理端。升级包不携带用户、组织、应用、Skill/Tool 等业务数据（权限配置会从现场旧数据自动回填）；要更新这些数据，用下面两个菜单，不要打进升级包。安装包只在首次部署时写入最小种子。

| 菜单项               | 文件名示例                           | 迁什么                               |
| ----------------- | ------------------------------- | --------------------------------- |
| **平台数据导出/导入**  | `eadaf-platform-export-*.zip`   | 平台 Skill、AI 目录、数据标准、系统开关、权限码等 |
| **应用数据导出/导入**   | `eadaf-app-export-<应用编码>-*.zip` | 单个业务应用的配置、模型、API、可选行数据、文件 |

路径：管理端导航 → **系统运维** → 对应菜单项（这两项已从「系统设置」迁出，设置页不再展示）。内置应用 `EADAF` 不可走「应用数据导出/导入」（平台能力用平台菜单项）。导出可能含明文密钥，请妥善保管。

应用权限清单（应用 Token 可调用的业务数据 API / 平台接口 / 事件推送）可单独导入 / 导出：单应用与跨应用 JSON、导入前预览、默认合并（merge）、显式替换（replace），不含用户权限、组织范围、密钥；系统内置应用 `EADAF` 不参与。应用整包导出 / 导入仍归根权限，仅直接超管可执行。

同一「系统运维」分组下的 **平台打包**（`pnpm pack:eadaf`）与 **应用打包**（`pnpm pack:app`）是第 5 节那两个打包脚本的 Web 控制台：**仅 DEV 模式可用**，表单填参数、实时看日志，结束后给出产物 `.tar.gz` 的目标目录与完整路径。默认版本分别取仓库根 / 应用仓库的 `package.json`。

选项、冲突策略与和运行时包的区别见 [docs/data-transfer.md](./docs/data-transfer.md)；控制台与 Windows 打包说明见 [docs/pack-and-deploy.md](./docs/pack-and-deploy.md)。

## 7. 用 AI Agent VibeCoding EADAF 应用

准备一把仅用于 DEV 的开发者密钥（系统运维 → **开发者密钥**），把业务需求与仓库文档交给 AI 编程 Agent，即可在 EADAF 上完成应用创建、数据建模、API 发布和业务应用生成。

1. 启动 EADAF（本地 `pnpm dev`），在管理端 **系统运维 → 开发者密钥** 新建开发者密钥；生产环境保持关闭。应用已存在时，也可直接提供 `application_id` + `app_secret`。
2. 将本仓库（至少 `docs/` 与 `app_example/`）提供给 Agent，让它先读 [AI Agent 应用开发指南](./docs/ai-agent-eadaf-app-guide.md)，按指南顺序建模、物化、发布 API 并生成业务应用。
3. 密钥只放服务端环境变量，不写入代码、日志或 Git，也不下发浏览器；任务结束后禁用或删除开发者密钥。

更多资料：

- [docs/ai-agent-eadaf-app-guide.md](./docs/ai-agent-eadaf-app-guide.md)：完整准备清单、调用顺序、业务描述要点与踩坑。
- [docs/app-api-skill/README.md](./docs/app-api-skill/README.md)：给业务应用生成「业务 API Skill」，让应用内 AI 准确调用业务 API。
- [docs/ai-api-contract.md](./docs/ai-api-contract.md)：用 `eadaf_api_contract` 查询契约，避免 AI 猜接口。
- 接入细节与示例：[外部应用接入指南](./docs/external-app-integration-guide.md)、[API Skill](./docs/eadaf-api-skill/SKILL.md)、[app_example](./app_example)。

## 8. 注意事项

### 8.1 不要对已有数据的库执行 init-db

`pnpm init-db` 会 DROP 并重建 `eadaf` schema，只用于本机或空库。安装包带表结构和最小种子。升级包只补尚未执行的表结构 / 种子，并在 API 启动时自动回填权限 v3；不带用户、组织、应用、Skill/Tool 等业务数据。已运行实例的用户、组织、应用、Skill/Tool 走第 6 节的数据包；权限升级、待确认项与回填规则见 [docs/权限v3-升级与兼容说明.md](./docs/权限v3-升级与兼容说明.md)。

### 8.2 端口

本地开发默认 API `29526`、管理端 `29527`，监听 `0.0.0.0`。修改本地端口时同时改 `backend/.env.*` 与 `frontend/config/env.ts`。

部署服务器上的安装包只改宿主机映射和对外地址：纯 IP 直访改 `PUBLIC_HOST` / `PUBLIC_SCHEME` / `EADAF_WEB_HOST_PORT`；域名 + HTTPS 反代再填 `PUBLIC_URL`（如 `https://eadaf.example.com`，不带端口）。容器内端口保持 9526 / 9527，nginx 把 `/api` 反代到 `eadaf-api:9526`。前端生产构建使用相对路径 `/api/v1`。

### 8.3 配置文件

后端以 `.env.development` / `.env.production` 为准，不读 `config.json`。

### 8.4 构建前端前先构建 AI Base

本仓库通过 workspace 引用 `@eadaf/ai-base`，没有直接使用 npm （支持直接使用npm 包， 需要你自己修改配置）。修改 `package/ai-base` 后先在该目录 `pnpm build`，再构建前端。前端也可执行 `pnpm refresh:ai-base` 刷新依赖。

### 8.5 物化执行

目标 Schema 或库不存在时，前端会提示确认，然后自动创建（PostgreSQL / MongoDB）。

## 9. 相关文档

1. [docs/pack-and-deploy.md](./docs/pack-and-deploy.md) — 运行时平台包 / 应用包的打包与导入
2. [docs/data-transfer.md](./docs/data-transfer.md) — 系统运维中的平台 / 应用数据包
3. [docs/dev-server-deploy.md](./docs/dev-server-deploy.md) — 服务器 DEV 部署
4. [backend/README.md](./backend/README.md) — API 服务
5. [frontend/README.md](./frontend/README.md) — 管理端前端
6. [docs/ai-agent-eadaf-app-guide.md](./docs/ai-agent-eadaf-app-guide.md) — 用 AI 编程 Agent 做 EADAF 应用（准备、顺序、边界与踩坑）
7. [docs/app-api-skill/README.md](./docs/app-api-skill/README.md) — 给业务应用的 AI 准备「业务 API Skill」（生成顶层 Skill，别再让模型猜接口）
8. [docs/ai-api-contract.md](./docs/ai-api-contract.md) — 让 AI 准确调用 API：`eadaf_api_contract` 契约查询 Tool + 全局 Skill（附实测对比）
9. [docs/三员审批与审计.md](./docs/三员审批与审计.md) — 三员开关、审批队列和审计员导出报告的用法
10. [docs/权限v3-升级与兼容说明.md](./docs/权限v3-升级与兼容说明.md) — 用户权限 / 应用权限 v3 的升级、数据迁移与兼容说明
11. [docs/用户权限与应用权限重构方案.md](./docs/用户权限与应用权限重构方案.md) — 权限 v3 设计（用户权限、应用权限、组织范围与根权限治理）
