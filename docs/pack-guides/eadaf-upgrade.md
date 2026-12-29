# EADAF 升级包使用说明

把升级包拷到目标机后解压。目录名与压缩包文件名相同，不要直接盖到正在运行的 `eadaf-runtime` 上。

`DEPLOY_ROOT` 指向已经在跑的平台目录。升级保留 `.env` 和数据卷，不重装 Docker / 集群，也不改已有用户、组织、应用、Skill/Tool 数据；权限 v3 会按迁移规则把旧权限配置回填到新表（旧表 / 旧字段保留一个版本，用于兼容与回滚参考）。

**升级前先备份数据库。** 请在旧版本管理端「系统运维 → 数据备份」执行一次完整备份（或现场既有备份流程），确认宿主机 `<安装目录>/backup` 下的备份文件可用。升级会新增并回填权限数据；旧表和旧字段虽然保留一个版本，误操作时仍以升级前备份恢复最可靠。

**升级不会轮换密钥/口令。** `JWT_SECRET`、`ENCRYPTION_KEY`、数据库 / Redis / MinIO 口令沿用现场 `.env`，升级脚本不会重新生成：轮换 `JWT_SECRET` 会让所有已登录会话失效，轮换 `ENCRYPTION_KEY` 会让已加密数据无法解密，轮换数据库口令会让数据库连不上。随机密钥只在首次安装（`./install.sh`）时生成。

如果现场 `.env` 里 `JWT_SECRET` / `ENCRYPTION_KEY` 仍为空或 `CHANGE_ME` 占位，升级时会打印醒目警告，但**不阻塞升级**，也不会自动生成。请在升级后手工设置（或参考首次安装说明重新生成）再重启 `eadaf-api`。

```bash
tar -zxf eadaf-offline-compose-upgrade-amd64-v1.2.0-20261007-1430.tar.gz
cd eadaf-offline-compose-upgrade-amd64-v1.2.0-20261007-1430
DEPLOY_ROOT=/path/to/eadaf-runtime ./apply.sh
```

导入时先跑表结构升级：已记入 `eadaf.schema_migrations` 的 SQL 跳过，只执行新增脚本（已包含权限 v3 的新表与种子 SQL），然后才重建 API。API 启动后会在后台异步执行权限 v3 的幂等回填（不阻塞启动；已经回填过则跳过）；请在 API 日志确认出现 `[permissions-v3] 回填完成` 或回填结果，完整报告写到 API 容器的 `/app/backend/logs/permission-v3-backfill-latest.json`。如日志提示回填跳过或失败，可在 API 容器内手动重跑：

```bash
docker exec -w /app/backend EADAF-api node scripts/backfill-unified-permissions.js --force
```

升级包不携带用户、组织、应用、Skill/Tool 等业务数据；这些数据仍用管理端「系统运维 → 平台数据导出/导入」或「应用数据导出/导入」更新。

权限 v3 升级后注意：

- 菜单 / 操作改为默认拒绝。升级按「不扩权」规则回填，无法确认的进入迁移报告；非超管可能暂时看不到旧公开菜单 / 按钮，管理员需在「身份与权限 → 权限管理」按报告确认开通。
- 旧业务 API 的 `role` / `department` 策略不会自动启用；旧 `mode=none` 默认收紧为「随应用组织范围」（平台内直调需显式开通「全部登录用户」或对应角色 / 用户）。
- 存量高风险应用权限（`appGrantable=false`）以 `legacy_exempt` 保留运行、不可新增，清理前由直接超管管理。
- 三员关闭需直接超管最终确认：审批链不自动关闭 / 补授；直接超管确认关闭时按现有行为补授在职的系统管理员 / 安全保密管理员。应用管理类能力初始仅直接超管持有，可由超管在权限管理中开通。
- 旧表 / 旧字段保留一个版本。如需回退到旧版本，请同时恢复升级前数据库备份，避免只回退程序造成权限数据不一致。

完整迁移口径、待确认项与检查清单见仓库 `docs/权限v3-升级与兼容说明.md`。

本版起，数据库备份目录从 Docker 卷改为宿主机 `<安装目录>/backup`。旧版本留在 Docker 卷里的备份不会自动迁移，要保留时先执行（卷名用 `docker volume ls | grep db_backup` 查）：

```bash
docker run --rm -v <卷名>:/from -v <安装目录>/backup:/to --entrypoint sh postgres:16-alpine -c 'cp -a /from/. /to/'
```

升级后在「系统运维 → 数据备份」里把自定义备份目录清空（或改回 `/data/db-backup`），否则备份仍会写进容器内部，容器重建时会丢。

若现场还留着旧整包里的 FPCU 容器，这次升级不会删除它们。之后用应用包接管。
