# EADAF 补丁包使用说明

把补丁包拷到目标机后解压。目录名与压缩包文件名相同，不要直接盖到正在运行的 `eadaf-runtime` 上。

补丁只换所选程序（前端 `web`、后端 `api`，或两者）。不重装 Docker，不跑表结构，也不改已有数据。

```bash
tar -zxf eadaf-offline-compose-patch-web+api-amd64-v1.2.0-20261007-1430.tar.gz
cd eadaf-offline-compose-patch-web+api-amd64-v1.2.0-20261007-1430
DEPLOY_ROOT=/path/to/eadaf-runtime ./apply.sh
```

`DEPLOY_ROOT` 指向已经在跑的平台目录。用户、组织、权限、应用、Skill/Tool 和业务数据都不在补丁包里。要更新这些，用管理端「系统运维 → 平台数据导出/导入」或「应用数据导出/导入」。

补丁**只换程序**，不会生成或轮换 `.env` 里的密钥/口令；若 `JWT_SECRET` / `ENCRYPTION_KEY` 仍为空或占位，会打印警告但不影响打补丁。已有部署的密钥请保持不变。

前端补丁只替换 `frontend/dist` 里的文件（不删目录本身），nginx 容器会重建一次以保证状态干净。若现场报 `Device or resource busy`，先 `docker compose stop EADAF-web` 再执行。
