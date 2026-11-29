# Agent 协作说明

本仓库远程为 [adisonshadow/EADAF](https://github.com/adisonshadow/EADAF)，默认主干分支是 **`main`**。Issue / PR / checks / release 一律用 GitHub CLI（`gh`），不要手写 curl 调 GitHub API。

## 大陆网络：进程级代理

访问 GitHub（含 `git push` / `git pull` / `gh`）直连失败时，只给当前进程设代理，**不要改 git config**：

```bash
export http_proxy=http://127.0.0.1:7897
export https_proxy=http://127.0.0.1:7897
```

代理端口以本机为准（Clash 等常见 `7897`）。连不上时先确认 `127.0.0.1:7897` 是否在监听。

## 标准流程：Issue → 分支 → PR → 合并 main

未经用户明确要求，不要 commit、不要 push、不要开 PR、不要 merge。

### 1. 先建 Issue

用 Issue 写清要做什么、范围和验收标准。后续提交和 PR 都关联这个 Issue。

```bash
gh issue create --title "简要标题" --body "$(cat <<'EOF'
## 背景
...

## 范围
- ...

## 验收
- [ ] ...
EOF
)"
```

### 2. 从最新 main 拉功能分支

不要直接在 `main` 上提交。

```bash
git checkout main
git pull origin main
git checkout -b feat/short-name
```

分支名沿用仓库习惯：`feat/...`、`fix/...`。

### 3. 提交时引用 Issue

提交信息写 **why**，不要罗列文件。正文用 `Refs #N`；该提交合入后应关闭 Issue 时用 `Closes #N`。

不要提交 `.env*`、密钥、`credentials.json`、`.zcode/plans/` 等本地文件。不要 `--no-verify` / `--no-gpg-sign`。不要改 git config。

### 4. 推送并开 PR

PR 目标为 `main`。Body 含 Summary、Test plan，并写 `Closes #N`，合并后 GitHub 会自动关闭对应 Issue。

```bash
git push -u origin HEAD

gh pr create --title "简要标题" --body "$(cat <<'EOF'
## Summary
- ...

## Test plan
- [ ] ...

Closes #N
EOF
)"
```

### 5. 合并到 main

仅在用户明确要求合并时执行。本仓库历史 PR 使用 merge commit（例如 `#2`），默认：

```bash
gh pr merge --merge
```

不要对 `main` 做 force push。远程已有提交时不要擅自 `--force`；用户明确要求且目标不是 `main`/`master` 时才可考虑。

合并后本地切回 `main` 并拉取：

```bash
git checkout main
git pull origin main
```

## 常用 `gh` 命令

```bash
gh auth status
gh issue list
gh issue view <n>
gh pr list
gh pr view <n>
gh pr checks
gh pr merge <n> --merge
```

给定 GitHub URL 时，用 `gh` 拉取 Issue / PR / check 信息，不要只靠页面猜测。

## 安装 / 升级 / 补丁说明

改了目标机上的安装、升级、补丁步骤时，同一轮改动必须更新对应的 `docs/pack-guides/*.md`。这些文件会打进包根目录，文件名是 `使用说明.md`，发布页的帮助按钮也读它们。

涉及：`eadaf-runtime/install.sh`、`up.sh`、`apply-upgrade.sh`、`apply-patch.sh`、应用包 `apply.sh`、对外端口、是否启用 MySQL、包里有没有数据或表结构。

- 只改某一种说明的正文：改对应的 markdown，不用改对照表。
- 新增或改名一种说明：同时改 `docs/pack-guides/catalog.json`。预览接口和 `pack-eadaf.sh` / `pack-app.sh` 都读这张表。
- 不要把 `docs/` 挂到网页上。页面只传 `target` 和 `kind`，不能传文件路径。

## 改 `docs/eadaf-api-skill/SKILL.md` 的版本规则

这份文件是对外契约：经 `GET /api/v1/applications-public/{key}/api-skill.md` 匿名下发，响应头回 `version`。改它时按 [SKILL.md](docs/eadaf-api-skill/SKILL.md) §11.1 执行：

- **第一位**（`1.x.x` → `2.0.0`）：破坏兼容或整体重写，**先问用户**，不要自动改。
- **第二位**：新增接口 / 参数 / 章节等向后兼容的能力，Agent 按改动内容自己判断。
- **第三位**：纠错、补边界、删冗余、改措辞，Agent 按改动内容自己判断。
- 纯排版 / 内部维护说明不升版本；一次 PR 只升一次，取最高一档。
- 升了就必须同时改 frontmatter `version` 和版本记录表第一行，两处一致。

## 页面分层：谁可以加载 AIBase

页面分两种：**需要 AI 助手的**和**完全不需要的**。不要用"先挂载再隐藏"实现后者（`AIChatDisplay mode="hidden"`、`hiddenPaths` 都是加载后的补救，会闪一下）。

- 只有 AI 路由分支（`frontend/src/ai/AIHost.tsx` 及其下游）允许 `import '@eadaf/ai-base'`；Provider、主题同步、Tool 插件、`style.css` 全在那一个懒加载 chunk 里。
- 以下页面**一律不得**静态引入 ai-base：登录 / 退出 / 重置密码 / OAuth 授权 / 公开 API 文档（`/public/applications/**`）/ 个人中心 / 会话管理 / 4xx 5xx。
- 新增业务页：写进 `frontend/src/routes/semanticRegistry.ts` 的语义清单，自动落在 AI 分支。
- 新增非 AI 页：放在 `frontend/src/routes/index.tsx` 里 AI 分支**之外**的 `<Route>`，并确认它不 import ai-base。
- 改完跑一次校验（先构建）：

```bash
pnpm --filter ./frontend build
pnpm check:ai-bundle
```

## 开发期同步到测试服务器

用户说「同步到远程 / 推到测试机 / 改完叫我测试」时，**不要打包上传**，用增量同步：

```bash
pnpm sync:web      # 前端：构建后只传变化的 dist，不重启容器
pnpm sync:api      # 后端：只传变化的源码，重启 api
pnpm sync:app      # 业务应用：bff 源码 / web dist
pnpm sync:status   # 配置、连通性、挂载、最近一次同步
pnpm sync:off      # 测包前还原（否则镜像里的新代码被 api-src 旧源码遮住）
```

边界：依赖（`pnpm-lock.yaml`）、`.env` / 端口 / compose、镜像内系统依赖、要验收安装升级流程本身 —— 这些 diff 覆盖不了，必须重新打包。详见 [docs/pack-and-deploy.md](docs/pack-and-deploy.md) §6。

### 机器相关信息的唯一缓存位置

用户口述的环境事实（例如「ssh root@x 能直接连，密钥在 WSL 里」「开发期改完直接同步到测试机，好了叫我测试」）按性质分三处，**不要写进其它地方**：

| 信息 | 写哪里 | 入库 |
|------|--------|------|
| SSH 主机、端口、私钥路径、部署目录、应用目录 | `.eadaf-sync.env`（`pnpm sync:init` 生成；模板 `.eadaf-sync.env.example`） | 否 |
| 「改完就同步」「测包前先 sync:off」这类团队约定 | 本文件 | 是 |
| 用户跨会话的偏好、踩过的坑 | AI 助手的项目记忆（`remember` / `save_lesson`） | 否 |

硬规则：

- **禁止**把主机、IP、密钥路径、内网地址写进 `docs/**`、`docs/eadaf-api-skill/SKILL.md`、代码注释或提交信息。`SKILL.md` 会经 `/api/v1/applications-public/{key}/api-skill.md` 匿名对外下发。
- 密钥在 WSL 里时，`EADAF_SYNC_SSH_VIA=wsl`，`EADAF_SYNC_KEY` 用 WSL 内的路径（如 `/home/me/.ssh/id_ed25519`）。
- 用户第一次给服务器信息时，主动执行 `pnpm sync:init` 落盘，而不是每次重新问。

## 换行按文件格式

以 [`.gitattributes`](.gitattributes) 为准，不要按操作系统一刀切。

- **LF**：`*.sh`、`*.bash`、`*.bats`、容器入口脚本、`Dockerfile`、`*.cjs`、`*.sql`、`*.template`、`*.conf`、`*.service`。这些会在 Linux 的 sh 里执行，不能带 CR。
- **CRLF**：`*.bat`、`*.cmd`、`*.ps1`、`*.psm1`。这是 Windows 脚本。
- 改完后按后缀核对，不要把 bat/cmd 存成 LF，也不要把 sh 存成 CRLF。
