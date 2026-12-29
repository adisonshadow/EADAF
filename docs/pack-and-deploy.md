# 打包与部署

开发机打出压缩包，到 Linux 服务器上再安装。平台包不含业务应用。只支持 CentOS、Ubuntu、Debian，以及 amd64 / arm64。

自己盯测试机改代码时不要每次打整包：用 `pnpm sync:*` 只传改动（见 [§6](#6-开发期增量同步测试服务器)）。包是给现场和验收用的。

服务器上用 Node 直接跑开发环境见 [dev-server-deploy.md](./dev-server-deploy.md)。

> 本节说的是 **运行时安装包 / 升级包 / 补丁包**（`deploy-artifacts/EADAF`、`deploy-artifacts/APP` 下的 `.tar.gz`）。  
> 管理端导航「系统运维」里按实例迁配置与业务数据的 ZIP，见 [data-transfer.md](./data-transfer.md)，二者不要混用。
>
> **数据包补丁已暂时停用。** 安装包只含最小种子（超级管理员、根部门「总部」、平台权限码、应用 EADAF、EADAF 自己的 Skill/Tool）。升级包只有程序、尚未执行的表结构 / 种子 SQL（含权限 v3 新表与种子）及 API 启动时的权限回填，不含用户、组织、应用、Skill/Tool 等业务数据。补丁包只有程序。要更新这些业务数据，用「系统运维」里的平台 / 应用数据包导出、导入；权限 v3 的升级、回填与待确认处理见 [权限v3-升级与兼容说明.md](./权限v3-升级与兼容说明.md)。

---

## 0. 两种入口：命令行 与 管理端「系统运维」

| 入口 | 位置 | 说明 |
|------|------|------|
| 命令行 | 仓库根 `pnpm pack:eadaf` / `pnpm pack:app` | 交互式问答（网络、运行方式、种类、端口、版本、输出目录），见第 2、3 节 |
| 管理端 | 导航 **系统运维 → 平台打包 / 应用打包** | 表单填同样的参数，后端在 **DEV 模式** 开发机上执行同一套脚本，页面实时输出日志，结束后给出产物（`.tar.gz`）的目标目录与完整路径 |

「系统运维」菜单项：

- **应用数据导出/导入**、**平台数据导出/导入**：实例间迁移数据，见 [data-transfer.md](./data-transfer.md)。这两项已从「系统设置」迁到这里，设置页不再展示。
- **平台打包**（`pnpm pack:eadaf`）、**应用打包**（`pnpm pack:app`）：**仅 DEV 模式可用**（后端 `NODE_ENV=development`，即 `pnpm dev` / `pnpm pm2dev` 起的开发栈）。非 DEV 模式页面会明确提示并禁用按钮，后端接口也会返回 403。

两个打包页的约定：

- **目标目录默认按项目地址拼出**：平台 `<项目目录>/deploy-artifacts/EADAF`、应用 `<项目目录>/deploy-artifacts/APP`（后端用仓库根拼好回给页面，页面上的示例也只显示 `<项目目录>/...` 这种相对写法）。
- **应用打包分两步**：先「选择应用 + 填项目目录」并点校验（目录下必须有 `eadaf.app.yaml`），校验通过后按「应用 → 项目目录」记进**浏览器本地缓存**，下次选同一个应用会自动回填并重新校验；再点「下一步」才出现其余打包配置。
- **打包历史存在浏览器**（`localStorage`）：任务结束后自动记一条（版本、种类配置、状态、目标目录、产物文件名与大小），可直接复制目标目录去取包；换浏览器或清缓存后，服务端若还留着最近一次任务，会补记进历史。历史上限 50 条，可单条移除或整体清空。

### 0.1 默认版本号从哪来

| 目标 | 默认版本来源 | 回退顺序 |
|------|--------------|----------|
| 平台包（`pnpm pack:eadaf`） | 仓库根 `package.json` 的 `version` | `--version` 显式指定 → 根 `package.json` → `0.0.0` |
| 应用包（`pnpm pack:app`） | **应用仓库** `package.json` 的 `version` | `--version` 显式指定 → 应用 `package.json` → `eadaf.app.yaml` 的 `version`（可选回退，默认不要写）→ `0.0.0` |

摘要区会打印 `版本: x.y.z（来源: package.json（仓库根）/ package.json（应用仓库根）/ eadaf.app.yaml（可选回退）/ 命令行 --version）`，便于核对包名里的版本。

**`eadaf.app.yaml` 的 `version` 是可选项，默认不要写。** 应用版本统一以应用仓库 `package.json` 的 `version` 为准，两处都写只会增加漂移风险；只有没有 `package.json`、或 `package.json` 里没有 `version` 的旧项目才需要它作为回退。旧应用里已经写的 `version` 可以直接删掉，不影响打包。

### 0.2 Windows 开发机能否打 Linux 包

可以，前提是 **Git for Windows（Git Bash）+ Docker Desktop**：

- 镜像由 Docker Desktop 的 Linux 引擎构建/导出（`docker build --platform linux/amd64`、`docker save`），产物就是目标机 `docker load` 能用的 Linux 镜像 tar；
- 打包脚本由 Git Bash 执行，包内 `.sh` 保留可执行位（`0755`），脚本换行已在打包时统一为 LF；
- 打包需要 `docker`、`git`、`tar`、`curl`、`pnpm`、`node`；`rsync` 可选——Git for Windows 不自带 rsync，fpcu2 预设的构建上下文复制会自动回退到 Node 复制器（`scripts/deploy/copy-tree.cjs`，排除规则与 rsync 版一致）；
- 网络与磁盘开销：安装包会导出 postgres / mysql / minio / nginx 等镜像（数 GB），并下载静态 Docker（离线包），Windows 上同样可行但更慢；
- 仍需注意：`tar`/`bash` 走的是 Git Bash 的实现，建议打包后按第 4 节在目标 Linux 上先 `tar -tzf` 检查一次包结构。

---

## 1. 网络与运行方式

打包时连续问两件事，程序镜像只构建一次，并且始终打进包里。

1. **网络**：离线还是在线。离线的 Compose 包带静态 Docker。在线的 Compose 包在目标机用 yum/apt 安装 Docker，已经装好则跳过。
2. **运行方式**：Compose，还是 K8s Pod。K8s 需要目标机上已经有集群。镜像用 `k3s ctr`、`ctr -n k8s.io` 或 `docker load` 导入，不从公网拉取。清单是 Deployment / Service / PVC，`hostPort`，副本数为 1，不含 Helm、不含 Ingress。

因此有四种包：离线 + Compose、在线 + Compose、离线 + K8s、在线 + K8s。在线和离线的 K8s 包里装的文件相同，差别写在 `.deploy-mode` 里。

应用包不分这两种选择。现场 `apply.sh` 读取平台目录里的 `.deploy-mode`：Compose 走 `docker compose`，K8s 走 `kubectl apply`。

导出在开发机完成，得到 `.tar.gz`。导入在目标 Linux 上完成：先导入 EADAF 包，平台起来之后再导入应用包。

---

## 2. 导出 EADAF 包

在本仓库根目录执行。交互顺序：网络 → 运行方式 → 默认发行版（回车为 Ubuntu）→ CPU 架构 → 安装 / 升级 / 补丁 → 版本 → 输出目录。仅安装包还会问宿主机端口（前端、后端、Postgres、Redis、MinIO）以及是否把 MySQL 当作业务库、是否把 MySQL 打进安装包。

对应管理端「系统运维 → 平台打包」（仅 DEV 模式，见第 0 节）。种类旁边的「使用说明」打开的就是将打进包里的 `使用说明.md`。

```bash
pnpm pack:eadaf
# 非交互示例（默认发行版 ubuntu；不打入 MySQL）
bash scripts/deploy/pack-eadaf.sh --network offline --runtime compose --os ubuntu --arch amd64 --kind install --non-interactive --yes
```

默认写到 `deploy-artifacts/EADAF/`。文件名：

| 种类 | 文件名 |
|------|--------|
| 安装、升级 | `eadaf-<网络>-<运行方式>-<种类>-<架构>-v<版本>-<日期>-<时分>.tar.gz` |
| 补丁 | `eadaf-<网络>-<运行方式>-patch-<种类>-<架构>-v<版本>-<日期>-<时分>.tar.gz` |

补丁种类是 `web`（前端）、`api`（后端），多选用 `web+api`。~~`bizdata`（数据）；只有数据补丁时文件名不带架构。~~ 数据补丁已暂时停用。

| 种类 | 包里有什么 |
|------|------------|
| 安装 | 运行时引导 + 程序镜像 + 前端 dist + 表结构 SQL + 最小种子（超级管理员、根部门「总部」、平台权限码、应用 EADAF、EADAF 自己的 Skill/Tool）+ 根目录 `使用说明.md`。不含业务应用和演示数据。宿主机端口写入 `.env`，容器内仍是 API `9526`、Web `9527`。`.env` 里的 `JWT_SECRET` / `ENCRYPTION_KEY` / 数据库 / 缓存 / 对象存储口令一律为空占位，由目标机首次执行 `./install.sh` 生成随机值（`.env` 置 `600`）；初始 `admin` 随机口令只在终端显示一次并要求首登改密。选了使用 MySQL 时会写入默认业务连接「本地 MySQL（业务库）」；选了不打入 MySQL 时安装过程没有 MySQL。目标机执行 `./install.sh` 时先列出这些默认值，回车即沿用 |
| 升级 | 程序镜像 + 前端 dist + 尚未执行的表结构 / 种子 SQL（含权限 v3 新表与种子）+ API 启动时的权限回填。不含用户、组织、应用、Skill/Tool 等业务数据；旧表 / 旧字段保留一个版本。旧库第一次升级只把 `schema-baseline.txt` 里的表结构脚本记为已执行，不重放。升级后 API 首次启动自动回填并写迁移报告（`/app/backend/logs/permission-v3-backfill-latest.json`）；升级前请先备份数据库。业务数据更新仍用「系统运维 → 平台数据导出/导入」或「应用数据导出/导入」 |
| 补丁 | 只含所选程序种类（`web` / `api`）。~~数据补丁只含系统应用 `EADAF` 的 BizData 模型 upsert~~ 已暂时停用 |

~~数据补丁从开发库读取 `EADAF` 的 `bizdata_scope_codes`。没有 scope、或 scope 下没有实体时，导出失败，不会打出空包或整库。~~ 配置与业务数据改走管理端「系统运维」的平台 / 应用数据包，见 [data-transfer.md](./data-transfer.md)。

> **密钥不随包分发。** 打包时 `env.template` 原样落成包内 `.env` 后，`scripts/deploy/lib-pack.sh` 会把密钥/口令类值再清空一遍（`JWT_SECRET`、`ENCRYPTION_KEY`、`POSTGRES_PASSWORD`、`REDIS_PASSWORD`、`MINIO_*` 口令、`MYSQL_ROOT_PASSWORD`、`FPCU2_APP_SECRET`、`SYSTEM_APPLICATION_SECRET`）。模板里的占位值不再被当成真实值打进包，也不在打包机生成随机值——统一由目标机首次安装时生成。升级包 / 补丁包不含 `.env`，升级时也不会轮换密钥。

兼容入口（只出离线包）：

```bash
pnpm offline:deploy                              # 离线安装包，默认 centos + amd64
OFFLINE_OS=ubuntu OFFLINE_ARCH=arm64 pnpm offline:deploy
pnpm offline:patch eadaf-api                     # 后端补丁
pnpm offline:patch eadaf-web                     # 前端补丁
pnpm offline:patch all                           # web + api
```

---

## 3. 导出应用包

在本仓库根目录执行，源码指向应用仓库。交互顺序：应用目录 → CPU 架构（与 EADAF 包一致）→ 安装 / 升级 / 补丁 →（仅安装包）应用前后端端口 → 版本（默认取应用仓库 `package.json`）→ 输出目录。

对应管理端「系统运维 → 应用打包」（仅 DEV 模式，见第 0 节）：页面上填应用目录、点「校验」读回 `eadaf.app.yaml` 与应用 `package.json` 版本后再打包。

```bash
pnpm pack:app
```

应用仓库根目录需要 `eadaf.app.yaml`。FPCU2 使用 `preset: fpcu2`，示例见 `scripts/deploy/app-presets/fpcu2/eadaf.app.yaml.example`。

`eadaf.app.yaml` 必填 `name`；`applicationCode`、`preset` / `services` 按应用情况填写；`webPort` / `apiPort` 可选。**`version` 可选且默认不要写**：版本号取应用仓库 `package.json` 的 `version`，详见 §0.1。

FPCU2 的应用密钥不再有固定默认值：打包时若未显式提供 `FPCU2_APP_SECRET`，包内 `.env` 只写空占位并附注释，由应用安装流程 / 管理端「应用接入 → 密钥管理」生成后回填，保证平台侧记录与应用服务端一致。已有现场的非空密钥不会被覆盖。

默认写到 `deploy-artifacts/APP/`。文件名不含网络和运行方式：

| 种类 | 文件名 |
|------|--------|
| 安装、升级 | `<应用名>-<种类>-<架构>-v<版本>-<日期>-<时分>.tar.gz` |
| 补丁 | `<应用名>-patch-<种类>-<架构>-v<版本>-<日期>-<时分>.tar.gz` |

~~应用数据补丁写入的是该应用在 EADAF 里的 BizData，不是应用自带的另一套库。~~ 应用数据补丁已暂时停用。该应用的配置、模型与业务数据用「系统运维 → 应用数据导出/导入」。

---

## 4. 导入 EADAF 包

把对应 `.tar.gz` 拷到目标机后解压。安装包解压出来的目录名是 `eadaf-runtime`。升级包和补丁包的目录名与压缩包文件名相同，不要直接盖到正在运行的目录上。每种包根目录都有 `使用说明.md`，步骤以那份为准：

- 安装：[pack-guides/eadaf-install.md](./pack-guides/eadaf-install.md)
- 升级：[pack-guides/eadaf-upgrade.md](./pack-guides/eadaf-upgrade.md)
- 补丁：[pack-guides/eadaf-patch.md](./pack-guides/eadaf-patch.md)

安装包首次执行 `./install.sh` 时会：生成缺失的随机 `JWT_SECRET` / `ENCRYPTION_KEY` / 数据库 / 缓存 / 对象存储口令并 `chmod 600 .env`；平台健康检查通过后给 `admin` 设置随机初始口令并要求首登改密（口令只在终端显示一次，不写 `.env` 和安装日志）。已有非空值绝不会被覆盖，因此重复安装 / 升级不轮换密钥。

数据库 / 缓存 / 对象存储端口仍发布到宿主机，绑定地址由 `.env` 的 `POSTGRES_HOST_BIND` / `REDIS_HOST_BIND` / `MYSQL_HOST_BIND` / `MINIO_HOST_BIND` 控制：默认 `0.0.0.0`（原行为），可改成 `127.0.0.1` 或指定网卡地址。

---

## 5. 导入应用包

先完成第 4 节，确认 EADAF 已经启动，再导入应用包。应用包不负责安装 Docker 或创建集群。每种包根目录都有 `使用说明.md`：

- 安装：[pack-guides/app-install.md](./pack-guides/app-install.md)
- 升级：[pack-guides/app-upgrade.md](./pack-guides/app-upgrade.md)
- 补丁：[pack-guides/app-patch.md](./pack-guides/app-patch.md)

### 5.1 应用包不含数据结构与数据

应用包（安装 / 升级 / 补丁）**只含程序**：镜像与前端 `dist`。包内**不跑**任何建模型、物化表或写业务数据的脚本，`apply.sh` 只做两件事——注册应用到 EADAF（`application.sql.template`，写 `eadaf.applications` 一行）与拉起容器。

**模型、表结构、数据 API 与业务数据一律走管理端「系统运维 → 应用数据导出/导入」**，见 [data-transfer.md](./data-transfer.md)：

| 内容 | 走哪里 |
|------|--------|
| 实体 / 字段 / 枚举 / 关系 / scope 文档 | 应用导出包的 `entities` 节 |
| 数据 API 服务与 operation | 应用导出包的 `apiServices` 节 |
| 物化表（`bizdata_mat.…`） | 导入链的 `materialization` 步骤自动完成 |
| 业务数据 | 应用导出包的 `entityData` 节 |
| 存储对象与文件 | 应用导出包的 `storageBuckets` / `storageObjects` + `files/` |

原因：包内 seed 会绕过平台导入的事务与记录（导入结果里有逐节计数与告警），且与「数据结构只在 EADAF 安装包的 init-db SQL、运行期数据走应用导入」这条约定冲突。此前 `07dc330` 曾让应用包自动跑 FPCU seed（`seed-fpcu-bizdata.mjs` / `materialize-fpcu.mjs` / `seed-fpcu-api-services.mjs`），已移除。

> FPCU2 仓库里那几个 seed 脚本仍然保留，作为**开发/演示**用途手工执行（`cd backend && node --env-file=.env.development scripts/seed-fpcu-*.mjs`），只是不再由应用包自动触发。

### 5.2 排障：登录成功后却跳到 localhost 或旧端口

链路是两跳，**两跳都要查**；成因都是「地址按请求 Host 推导，而那一跳的 Host / 协议 / 端口不是浏览器实际用的那个」。

**第一跳：应用前端 → EADAF 登录页**

应用前端默认用「当前页面 hostname + `EADAF_WEB_HOST_PORT`」拼登录地址。域名 + HTTPS 反代部署时端口不该出现、主机名也通常不同，必须显式配置平台 `.env` 的 `PUBLIC_URL`（业务应用登录跳转读它；也可用 `EADAF_FRONTEND_URL` 单独覆盖）。改完 `.env` 后在应用包目录执行 `./restart.sh` 重建应用容器；`docker restart` 不会重新读取 `.env`。

**第二跳：EADAF → 应用回调 → 应用前端**

- 回调地址：IP 直访时用「跟随 Host」的端口后缀（如 `:13303/auth/callback`）；域名模式必须在管理端登记**完整地址**（如 `https://fpcu.example.com/auth/callback`），并关闭「自动跟随本系统域名/IP」。
- 回调到应用后跳前端：BFF 默认按回调请求的 Host + 应用前端端口拼地址。域名模式配 `FPCU2_FRONTEND_URL` + `FRONTEND_URL_FORCE=1`；BFF 对外根和前端不同域时才另配 `FPCU2_PUBLIC_API_BASE_URL` + `FPCU2_PUBLIC_API_BASE_URL_FORCE=1`，不配则跟随 `FPCU2_FRONTEND_URL`。
- 回调若是 EADAF 服务端发起的，Host 可能是 localhost；显式配置的绝对地址优先，所以域名模式不受影响。

排查命令（`<application_id>` 换成 FPCU 的 ID）：

```bash
# 1) EADAF 侧实际使用的回调地址（IP 模式两种 Host 应一致；域名模式应是完整域名地址）
curl -s http://127.0.0.1:9526/api/v1/applications-sso/<application_id> | grep -o '"redirect_uri":"[^"]*"'
curl -s https://eadaf.example.com/api/v1/applications-sso/<application_id> | grep -o '"redirect_uri":"[^"]*"'

# 2) 应用容器实际拿到的运行时配置（应有 eadafPublicUrl / bffPublicUrl）
curl -s https://fpcu.example.com/runtime-config.js

# 3) 应用 BFF 认为的对外地址（callback_url 应与管理端登记的一致）
curl -s https://fpcu.example.com/auth/sso-config
```

### 5.3 域名 + HTTPS 反向代理部署（可选）

纯 IP + 端口直访是默认方式，不用配任何东西。用域名访问时，配置全部落在**平台 `.env`**（不是应用包的构建参数），改完重建应用容器即可生效，不用重新打包应用：

```bash
# <平台目录>/.env
PUBLIC_URL=https://eadaf.example.com          # 浏览器打开 EADAF 的地址
FPCU2_FRONTEND_URL=https://fpcu.example.com   # 浏览器打开应用的地址
FRONTEND_URL_FORCE=1
# 仅当 BFF 有独立对外域名时才需要：
# FPCU2_PUBLIC_API_BASE_URL=https://fpcu-api.example.com
# FPCU2_PUBLIC_API_BASE_URL_FORCE=1
```

步骤：

1. 反代把 `fpcu.example.com:443` 转到应用前端 `13308`、`eadaf.example.com:443` 转到平台前端 `9527`；保留原始 `Host`，传 `X-Forwarded-Proto: https`。域名启用后 `13303` / `13308` / `9526` / `9527` 不必再对外暴露。
2. 管理端 → 应用接入 → FPCU → SSO：重定向 URI 填 `https://fpcu.example.com/auth/callback`，关闭「自动跟随本系统域名/IP」。
3. 应用包目录执行 `DEPLOY_ROOT=/path/to/eadaf-runtime ./restart.sh`，浏览器 `Ctrl+F5`。
4. 按 §5.2 的三条 curl 自检。

细节和「退回 IP 模式」的步骤见打包进应用包的 [pack-guides/app-install.md](./pack-guides/app-install.md) 第 2、3 节。

> `pack-app.sh` 生成的 `apply.sh` 只清掉指到 `localhost` / `127.0.0.1` 的旧地址，不再删除现场配好的绝对地址；升级/补丁时会沿用库里已登记的绝对 SSO 回调，不会悄悄重置回端口模式。`apply.sh` 同时会在包根目录生成 `restart.sh`，用于改完 `.env` 后重建应用容器。

---

## 6. 开发期增量同步（测试服务器）

包是给现场和验收用的。**自己盯测试机改代码时不要每次打整包**：测试机装好之后，用 `pnpm sync:*` 只传改动的文件——前端不重启容器，后端只重启 api，都不重建镜像、不 `docker load`。

### 6.1 三条通道

| 改了什么 | 命令 | 远端动作 | 传输量 |
|----------|------|----------|--------|
| 前端页面 / 组件 | `pnpm sync:web` | 覆盖挂载着的 `frontend/dist`，nginx 直接读盘 | 只传变化的 chunk |
| `backend/src`、`backend/scripts` | `pnpm sync:api` | 写进 `api-src/`，`docker restart EADAF-api` | 只传变化的 js |
| 业务应用 bff / web | `pnpm sync:app` | 写进 `apps/<应用>/sync/`，重启对应容器 | 只传变化的文件 |

原理：本地留一份「上次推上去的文件 sha1 清单」（`.eadaf-sync-state/`），每次只上传新增/变化的文件，并按清单删掉远端已经删掉的文件。不依赖 `rsync`（Git for Windows 没有），Windows 上也能直接用。

### 6.2 一次性准备

```bash
pnpm sync:init --host root@<服务器IP> --root /var/www/eadaf-runtime
# 密钥在 WSL 里：再加 --ssh-via wsl --key /home/you/.ssh/id_ed25519
```

它会：

1. 验证 SSH 与部署目录（`docker-compose.yml` + `.env`）；
2. 把主机 / 目录 / 密钥写进 `.eadaf-sync.env`（已 gitignore）；
3. 在测试机写 `docker-compose.override.yml`，把 `api-src/src`、`api-src/scripts` 只读挂进 `eadaf-api`；
4. 重建一次 `eadaf-api` 让挂载生效——只此一次，之后同步不再重建。

### 6.3 日常命令

```bash
pnpm sync:web             # 自动构建（ai-base + frontend）→ 只传差异；浏览器 Ctrl+F5
pnpm sync:web --no-build  # dist 已构建好，只推送
pnpm sync:api             # 只传后端源码，重启 api 并等 healthy
pnpm sync:app --build     # 应用：构建前端后推 bff / web
pnpm sync:status          # 配置、连通性、挂载、最近一次同步
pnpm sync:off             # 摘掉挂载，容器回退到镜像里的代码
```

`--dry-run` 只打印将上传 / 删除哪些文件，不动远端。`pnpm sync:help` 是命令速查。

想让 api 改完**自动重载**、连 `docker restart` 都省掉：`pnpm sync:init --watch`（写入 `node --watch`，`--no-watch` 关闭）。应用默认按 fpcu2 预设同步 `backend/src` 与 `frontend/dist`；其他布局用 `EADAF_SYNC_APP_MOUNT` 指定（模板见 `.eadaf-sync.env.example`），`packages/shared` 这类共享包改动仍建议重新打包。

### 6.4 边界：diff 覆盖不了什么

| 变了什么 | 为什么不行 | 怎么办 |
|----------|------------|--------|
| `pnpm-lock.yaml` / 依赖 | 容器里的 `node_modules` 没变，运行时会 `MODULE_NOT_FOUND` | 重新打包（或在测试机重建镜像） |
| `.env` / 端口 / compose | `docker restart` 不重读 `env_file`（create 时注入） | 改完 `.env` 后按 §4 / §5 重新 `up -d` |
| 镜像内系统依赖（如 `postgresql-client-16`） | 在镜像层里 | 重新打包 |
| 表结构 | 包里的 SQL 要按 `schema_migrations` 跑 | 只同步新增的 `init-sql/*.sql` 后 `bash apply-schema.sh` |
| `docs/eadaf-api-skill/SKILL.md` | 它不在挂载的 `backend/src` 里，是随镜像拷到 `/app/docs` 的固定文件（`scripts/deploy/build/Dockerfile.api`） | 重新打包（补丁包选 api 即可重建镜像） |
| 要验收安装 / 升级流程本身 | diff 不等于安装包 | 老老实实打包装 |

> **热更开着的时候不要测包。** `docker-compose.override.yml` 还在时，升级 / 补丁重建 api 后，镜像里的新代码会被 `api-src` 里的旧源码遮住，看起来像「补丁没生效」。测包前先 `pnpm sync:off`。

> 补丁包 / 升级包覆盖 `frontend/dist` 时只覆盖文件、不删目录本身（该目录是容器挂载源）；如果现场遇到 `Device or resource busy`，先 `docker compose stop EADAF-web` 再打补丁。

### 6.5 环境信息写在哪（给人和 AI）

| 信息 | 位置 | 入库 |
|------|------|------|
| SSH 主机、端口、私钥路径、部署目录、应用目录 | `.eadaf-sync.env`（`pnpm sync:init` 生成，模板 `.eadaf-sync.env.example`） | 否（gitignore） |
| 同步约定、边界、什么时候必须打真包 | 本文 + [`AGENTS.md`](../AGENTS.md) | 是 |
| 跨会话偏好（「改完直接同步，好了叫我测试」） | AI 助手的项目记忆 | 否 |
| 任何主机 / 密钥 / 内网地址 | **只写 `.eadaf-sync.env`**；禁止写 docs、`SKILL.md`、代码注释、提交信息 | — |

`docs/eadaf-api-skill/SKILL.md` 会通过 `GET /api/v1/applications-public/{key}/api-skill.md` **匿名下发**给外部集成方，写进去等于对外泄露，所以它只讲 API 契约。

API 进程读的是容器内的 `/app/docs/eadaf-api-skill/SKILL.md`（`backend/src/services/eadafApiSkillService.js` 按 `__dirname` 反推）。镜像构建时由 `scripts/deploy/build/Dockerfile.api` 把这个目录拷进去，`scripts/deploy/build/dockerignore.api` 里对应的 `!docs/eadaf-api-skill/**` 不能删——`docs` 与 `**/*.md` 两条规则本来会把它排除掉。漏了的话该接口返回 503 `API Skill 文档未随本服务发布`，前端 `/public/applications/:code/api-docs/api-skill` 页面就显示这个错。
