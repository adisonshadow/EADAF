# 应用升级包使用说明

先确认 EADAF 平台已经在运行。升级包不重装 Docker，也不创建集群。

解压后不要盖到正在运行的应用目录上。`DEPLOY_ROOT` 指向已经在跑的 EADAF 平台目录。

```bash
tar -zxf myapp-upgrade-amd64-v0.1.4-20261007-1430.tar.gz
cd myapp-upgrade-amd64-v0.1.4-20261007-1430
DEPLOY_ROOT=/path/to/eadaf-runtime ./apply.sh
```

升级包只含程序：镜像与前端页面。不改模型、不物化表、不写业务数据。这些用管理端「系统运维 → 应用数据导出/导入」。

平台 `.env` 里的对外地址配置（`PUBLIC_URL`、`EADAF_FRONTEND_URL`、`FPCU2_FRONTEND_URL`、`FPCU2_PUBLIC_API_BASE_URL`）会保留；管理端里已登记的 SSO 绝对回调地址也会沿用，不会被重置回端口模式。升级后如果对外的登录跳转/回调地址不对，按「应用安装包使用说明」第 2、4 节检查；改完 `.env` 后在本包目录执行 `DEPLOY_ROOT=/path/to/eadaf-runtime ./restart.sh` 即可，不用重新打包。
