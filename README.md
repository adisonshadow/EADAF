# EADAF

智能数据应用底座（Enterprise AI-Driven Data Application Foundation）是一套面向企业应用的数据智能应用平台，由统一身份权限、三方应用接入、业务数据建模、API 服务与 AI 能力编排组成。本仓库是 **pnpm monorepo**。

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
- **AI 编程 Agent（VibeCoding）**：配合开发者密钥、API Skill 与接入指南，可用外部 AI 编程 Agent 创建应用、建模、发布 API 并生成业务应用，详见第 8 节

## 3. 本地开发

### 3.1 环境要求

- Node.js **≥ 22.13**（与 `backend` 的 `engines` 一致）
- pnpm **10+**（仓库使用 `pnpm@10.33.2`）
- PostgreSQL 14+（开发默认 `localhost:25432`）
- Redis（开发默认 `localhost:26379`，可选）

### 3.2 安装依赖

在仓库根目录执行一次即可，不要再进 `backend` 单独 `npm install`。

```bash
pnpm install
```

### 3.3 初始化数据库

后端读取 `backend/.env.development`（或 `backend/.env.development.local`，后者优先，见 `backend/src/config/index.js`）。仓库里只有 `.env.example`，第一次要自己复制一份：

```bash
cd backend
cp .env.example .env.development              # 默认值即可连本机 Docker 起的 PostgreSQL / Redis
# 或只做本地覆盖，保持 .env.development 干净：
cp .env.example .env.development.local        # 按需修改连接信息
pnpm init-db                                  # 结构 + 超管 + EADAF 全局/专用 Skill/Tool
# pnpm init-db-with-mock                      # 另含 Mock 用户/部门与销售示例实体
# pnpm init-db-with-aibase-seed               # 另含 Demo 全量 AI 种子（会 TRUNCATE Skill/Tool）
```

`pnpm dev` 在后端启动前也会检查这两个文件；缺失时只打印告警（用内置默认值继续），不会阻断启动。

默认 `init-db` 会 **DROP 并重建** `eadaf` **schema**，只用于本机或空库。它不会写入销售域测试实体。EADAF 系统 Skill（如 `bizdata-model-design`）由 `scripts/migrate-eadaf-ai-skills.sql` 幂等写入。

### 3.4 同步 Skill 与 Tool

本地改完 Skill / Tool、需要推到已有库时用下面的命令。它不重置库。

```bash
cd backend
pnpm export-eadaf-ai-skills    # 从本地库导出 upsert SQL，然后提交

# 目标库上执行
pnpm migrate-eadaf-ai-skills
```

### 3.5 启动服务

仓库根目录一条命令会先等 API 监听成功，再起前端（**Windows / macOS / Linux 同一条命令**）：

```bash
pnpm dev          # API 29526 + 管理端 29527
pnpm killdev      # 停掉本次 dev 拉起的进程（会先列进程并要一次确认）
pnpm killdev:yes  # 同上，跳过确认（CI / 脚本里用）
```

也可以分两个终端：

```bash
cd backend && pnpm dev     # API，默认 29526，nodemon 热重载
cd frontend && pnpm dev    # 管理端，默认 29527
```

文件上传、预览和裁剪走本机 MinIO。在 `backend` 目录用开发 Compose 拉起（数据卷 `EADAF_minio_data`，账号与 `backend/.env.example` 一致）：

```bash
# 端口/库名等跟随同一套 env 级联（.env → .env.development → .env.development.local），
# 不要在 compose 里再抄一份：脚本会先生成 backend/.env.compose 再拉起
pnpm --filter ./backend compose:up            # PostgreSQL + Redis + MinIO
pnpm --filter ./backend compose:mysql:up      # 另含 MySQL
pnpm --filter ./backend compose:down

# 只想拉某个服务（minio 等）：先生成 env，再自己指定服务名
pnpm --filter ./backend compose:env
cd backend && docker compose --env-file .env.compose up -d minio
```

> 为什么不在 compose 里写死默认值：`${POSTGRES_PORT:-25432}` 这类默认值只认 shell 环境，
> 读不到 `.env.development.local` 的个人覆盖 —— 于是"应用连 35432、compose 却把容器发布到 25432"。
> `compose:env` 用与后端相同的解析器生成 `backend/.env.compose`（已 gitignore），从根上避免这类漂移。

- 管理端：[http://localhost:29527](http://localhost:29527)
- API 文档：[http://localhost:29526/swagger](http://localhost:29526/swagger)
- 健康检查：`curl http://localhost:29526/api/v1/health`

### 3.5.1 启动自检

这张表由 backend 进程在监听端口之前打出。根目录 `pnpm dev` 会把 backend 的输出先写到临时日志，再把其中最近一次「启动自检」贴回当前终端。`pnpm dev:check` 不打这张表。

如果 `29526` 上已经有健康的 backend，根脚本会打印「跳过重复启动」然后只起前端，这时不再贴自检。要再看一次：`pnpm killdev && pnpm dev`。

开发环境每次启动都打完整清单（运行环境、env、三条连接、库结构、系统存储桶）。地址来自 env 级联，`.env.development.local` 覆盖了端口就会显示成你的端口，不是写死的 `25432`。下面是默认端口都连不上时的样子：

```
────────────── 启动自检 ──────────────
  ✓ 运行环境      node v24.11.0 · development · :29526
  ✓ env 配置      .env.development → .env.development.local · 关键键 10/10
  ✗ PostgreSQL    localhost:25432 · ECONNREFUSED｜影响：数据库不可用，几乎所有接口都会失败
                  🔧 cd backend && docker compose up -d
  ✗ MinIO         127.0.0.1:9000 · ECONNREFUSED｜影响：上传 / 预览 / 导出不可用
                  🔧 cd backend && docker compose up -d
  ✗ Redis         localhost:26379 · ECONNREFUSED｜影响：指标与上传进度降级，功能仍可用
                  🔧 cd backend && docker compose up -d
  · 库结构        PostgreSQL 不可达，跳过表检查
  · 系统存储桶    PostgreSQL 不可达，跳过
  ── 2/7 通过 · 5 项需处理 ──
  🔇 依赖不可用期间的同类报错只写入 logs/error-*.log，控制台不再重复刷屏
────────────────────────────────────────────────────────────
```

- 必需依赖是 PostgreSQL 与 MinIO。不可用时服务仍会启动（便于 nodemon / 前端继续连着），但相关接口会失败。Redis 不可用自动降级，并每 30s 自动重试，起好容器后无需重启即可恢复。
- 某个依赖判为不可用后，控制台只说一次；之后的同类报错只写 `logs/error-*.log`（完整堆栈和出现次数都在），不会每几百毫秒刷一条。
- 依赖已恢复时日志里会补一条 `依赖已恢复：...`。
- 生产环境在全部通过且没有告警时只留一行 `✅ 启动自检通过`。
- 探活实现见 [backend/src/utils/dependencyDiagnostics.js](./backend/src/utils/dependencyDiagnostics.js)，判定逻辑有单测：`cd backend && node --test src/utils/dependencyDiagnostics.test.js`。



### 3.6 默认账号

`init-db` 创建超级管理员 **admin / 123456**（见 `backend/scripts/superadmin.sql`）。初始化完成后尽快修改密码。

## 4. pm2 托管

前后端都提供 `pm2dev` / `pm2prod`。底层是 `pm2 startOrReload`：没在跑就启动，已在跑就按新配置重载，重复执行不会多出进程。

pm2 是 workspace 的 devDependency，不必全局安装。根目录用 `pnpm --filter ./backend exec pm2 <cmd>`；进到包目录后可以直接用 `pm2`。

### 4.1 启动

```bash
# 仓库根目录同时挂起前后端
pnpm pm2dev        # 开发：eadaf-api-dev + eadaf-web-dev
pnpm pm2prod       # 生产：eadaf-api + eadaf-web

# 或只挂一边
pnpm --filter ./backend pm2dev
pnpm --filter ./frontend pm2prod
```

### 4.2 进程对照

| 命令                 | pm2 进程名         | 说明                                                                                                |
| ------------------ | --------------- | ------------------------------------------------------------------------------------------------- |
| `backend pm2dev`   | `eadaf-api-dev`   | `NODE_ENV=development`，pm2 watch 文件变更后自动重启                                                        |
| `backend pm2prod`  | `eadaf-api`       | `NODE_ENV=production`，加载 `.env.production`                                                        |
| `frontend pm2dev`  | `eadaf-web-dev` | Vite 开发服务（29527，自带 HMR）                                                                           |
| `frontend pm2prod` | `eadaf-web`     | `vite preview` 托管已构建的 `dist`。需要先 `pnpm --filter ./frontend build`。`/api/v1` 代理到 `localhost:29526` |

配置文件：`backend/ecosystem.config.cjs`、`frontend/ecosystem.config.cjs`。每个文件里有 dev / prod 两个进程，脚本用 `--only` 选择。



## 5. 打包与部署

开发机打出运行时压缩包，到 Linux 上安装 / 升级。平台包不含业务应用；支持 CentOS、Ubuntu、Debian 与 amd64 / arm64。

安装包只含最小种子：超级管理员、根部门「总部」、平台权限码、应用 EADAF，以及 EADAF 自己的 Skill/Tool。升级包只有程序、尚未执行的表结构 SQL（含权限 v3 表结构 / 种子）及 API 启动时的权限回填，不含用户、组织、应用、Skill/Tool 等业务数据；这些数据仍用第 6 节的数据包更新。权限 v3 的升级与兼容见 [docs/权限v3-升级与兼容说明.md](./docs/权限v3-升级与兼容说明.md)。补丁包只有程序。~~数据补丁（~~`bizdata`~~）~~ 已暂时停用。

```bash
pnpm pack:eadaf    # 平台安装 / 升级 / 补丁 → deploy-artifacts/EADAF/
pnpm pack:app      # 业务应用包 → deploy-artifacts/APP/
```

上传的文件放在 **MinIO** 独立卷 `eadaf_minio_data`，不在 API 容器磁盘里。安装包和升级包带 MinIO 镜像；升级会先启动 MinIO，再重建 API。只打前端补丁不动 MinIO。已经写在旧容器磁盘里的文件不会自动搬进 MinIO。

完整说明（网络与运行方式、包内容、导入步骤）见 [docs/pack-and-deploy.md](./docs/pack-and-deploy.md)。

### 5.1 开发期增量同步（不打包）

测试机装好之后，改代码不必每次打整包：

```bash
pnpm sync:init --host root@<服务器IP> --root /var/www/eadaf-runtime   # 一次性
pnpm sync:web    # 前端：构建后只传变化的 dist，不重启容器
pnpm sync:api    # 后端：只传变化的源码，重启 api（不重建镜像）
```

依赖、`.env`、表结构变了仍然要打真包；测包前先 `pnpm sync:off`。命令、边界与「环境信息写哪里」见 [docs/pack-and-deploy.md](./docs/pack-and-deploy.md) 第 6 节。

服务器上用 Node 直接跑开发环境见 [docs/dev-server-deploy.md](./docs/dev-server-deploy.md)。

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

## 7. 注意事项

### 7.1 不要对已有数据的库执行 init-db

`pnpm init-db` 会 DROP 并重建 `eadaf` schema，只用于本机或空库。安装包带表结构和最小种子。升级包只补尚未执行的表结构 / 种子，并在 API 启动时自动回填权限 v3；不带用户、组织、应用、Skill/Tool 等业务数据。已运行实例的用户、组织、应用、Skill/Tool 走第 6 节的数据包；权限升级、待确认项与回填规则见 [docs/权限v3-升级与兼容说明.md](./docs/权限v3-升级与兼容说明.md)。

### 7.2 端口

本地开发默认 API `29526`、管理端 `29527`，监听 `0.0.0.0`。修改本地端口时同时改 `backend/.env.*` 与 `frontend/config/env.ts`。

部署服务器上的安装包只改宿主机映射和对外地址：纯 IP 直访改 `PUBLIC_HOST` / `PUBLIC_SCHEME` / `EADAF_WEB_HOST_PORT`；域名 + HTTPS 反代再填 `PUBLIC_URL`（如 `https://eadaf.example.com`，不带端口）。容器内端口保持 9526 / 9527，nginx 把 `/api` 反代到 `eadaf-api:9526`。前端生产构建使用相对路径 `/api/v1`。

### 7.3 配置文件

后端以 `.env.development` / `.env.production` 为准，不读 `config.json`。

### 7.4 构建前端前先构建 AI Base

本仓库通过 workspace 引用 `@eadaf/ai-base`，没有直接使用 npm （支持直接使用npm 包， 需要你自己修改配置）。修改 `package/ai-base` 后先在该目录 `pnpm build`，再构建前端。前端也可执行 `pnpm refresh:ai-base` 刷新依赖。

### 7.5 物化执行

目标 Schema 或库不存在时，前端会提示确认，然后自动创建（PostgreSQL / MongoDB）。

## 8. 用 AI Agent VibeCoding EADAF 应用

把需求交给 **AI 编程 Agent**（Claude Code、Codex、Cursor 等），让它通过 EADAF API 完成应用创建、数据建模、API 发布和业务应用生成。

### 8.1 准备

1. 启动 EADAF（推荐 `pnpm dev`），确认 API 可访问（本地 `http://localhost:29526`）。
2. 在管理端 **系统运维 → 开发者密钥** 开启开关并新建一把开发者密钥（仅开发 / 测试环境使用，根等效权限）；应用已存在时，也可以直接提供该应用的 `application_id` + `app_secret`。
3. 把本仓库（至少 `docs/` 与 `app_example/`）提供给 Agent。

### 8.2 给 Agent 的提示词

```text
你是 EADAF 应用开发 Agent。请先阅读：
- docs/ai-agent-eadaf-app-guide.md
- docs/eadaf-api-skill/SKILL.md
- docs/external-app-integration-guide.md

EADAF 开发地址：http://localhost:29526
应用名称：____
应用代号：____（字母、数字、下划线）
开发者密钥：只从环境变量 EADAF_DEVELOPER_SECRET 读取，不要写入代码、日志或 Git，也不要回显完整密钥

请先复述我的业务需求，列出要建的实体、API 和页面，然后按指南顺序完成：
1. 创建应用，配置 Scope、启用 API、配置应用权限
2. 设计数据模型并物化，发布业务 API
3. 创建文件桶（如需要）
4. 生成业务应用前后端，参考 app_example
5. 生成应用自己的 app_secret（只放服务端），并告诉我如何启动和验证

不确定的字段、权限或范围先问我；任何密钥都不要下发浏览器。
```

> 应用已存在时，可以改为提供该应用的 `application_id` + `app_secret`，让 Agent 先换应用 Token 再工作，无需开启开发者密钥。

### 8.3 安全与参考

- 开发者密钥只在开发 / 测试期使用，任务完成后禁用或删除；生产环境保持关闭。应用运行时只使用自己的 `app_secret`，且只放在服务端。
- 完整准备清单、调用顺序与踩坑：[docs/ai-agent-eadaf-app-guide.md](./docs/ai-agent-eadaf-app-guide.md)
- API 细节：[外部应用接入指南](./docs/external-app-integration-guide.md)、[API Skill](./docs/eadaf-api-skill/SKILL.md)
- 可运行示例：[app_example](./app_example)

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
