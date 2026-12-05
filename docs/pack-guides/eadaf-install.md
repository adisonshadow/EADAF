# EADAF 安装包使用说明

把安装包拷到目标 Linux 后解压。解压出来的目录名是 `eadaf-runtime`。

```bash
tar -zxf eadaf-offline-compose-install-amd64-v1.2.0-20261007-1430.tar.gz
cd eadaf-runtime
```

编辑 `.env`：主要填 `PUBLIC_HOST` 等对外地址。

- 纯 IP + 端口直访（默认）：`PUBLIC_HOST` 填服务器 IP 或域名，`PUBLIC_SCHEME=http`，`PUBLIC_URL` 留空。
- 域名 + HTTPS 反向代理（浏览器只访问 443）：`PUBLIC_SCHEME=https`，并把 `PUBLIC_URL` 填成完整地址（如 `https://eadaf.example.com`，末尾不要斜杠、不要带端口）。平台访问地址展示和业务应用的登录跳转都会用它。

**密钥与口令不要手填。** `JWT_SECRET`、`ENCRYPTION_KEY`、Postgres / Redis / MinIO 口令（启用 MySQL 时还有 MySQL root 口令）保持留空，首次执行 `./install.sh` 时会生成随机值写入 `.env`，并把 `.env` 权限设为 `600`。安装脚本只填空值或 `CHANGE_ME` 占位，**已有非空值绝不覆盖**，所以重复执行安装或升级都不会轮换密钥。

```bash
chmod +x install.sh up.sh status.sh ctl.sh init-db.sh
./install.sh
```

`./install.sh` 会先检查 `.env` 并生成缺失的随机密钥/口令。域名/`PUBLIC_URL` 一类配置请在**首次安装前**填好；密钥不用填。

端口绑定地址（可选）：数据库 / 缓存 / 对象存储端口默认仍发布到宿主机，用 `POSTGRES_HOST_BIND`、`REDIS_HOST_BIND`、`MYSQL_HOST_BIND`、`MINIO_HOST_BIND` 控制绑定到哪个网卡。默认 `0.0.0.0` 保持原行为；只允许本机访问时改成 `127.0.0.1`，也可填指定网卡地址。这不影响容器之间互访。

`./install.sh` 是安装入口。菜单第 1 项是全自动：先安装 Docker（已有则跳过），再执行 `./up.sh` 启动整栈，并由 `./up.sh` 在结束时执行 `./status.sh`。第 2 项只安装 Docker，不启动容器，也不会自动接着执行 `./up.sh`。每次执行都会把屏幕输出写到 `logs/install-日期-时间.log`。失败时脚本会打印这个日志路径；Docker 起不来时，同一份日志里还有 `systemctl status` 和 `journalctl`。

`./install.sh` 会先列出安装包里的平台和端口。启用 MySQL 时，这一行写成「使用MySQL作为业务数据库（端口 …）」。接着问「是否沿用上面的配置继续安装？」，按回车默认 Y，沿用这些值，不再询问 MySQL 和端口。选 n 才重新选择操作系统、架构和端口。下一步菜单按回车默认第 1 项（全自动安装并启动）。端口被占用时仍会提示重填或退出。安装包没打入 MySQL 时，全程不出现 MySQL。

在线 Compose 会走 `install-docker.sh`（已有 Docker 则跳过）。离线 Compose 安装包内带静态 Docker。

K8s（在线或离线）在同一目录执行 `./k8s/install.sh`。集群需要已经存在。

非交互示例：`./install.sh --os ubuntu --arch amd64 --action up`。

`./up.sh` 会加载镜像、启动 Postgres / Redis（以及已选择的 MySQL）、初始化库、启动 MinIO、API 与 Web，最后用 `./status.sh` 判断是否成功。库里已有表时不会 DROP。

直接执行 `./up.sh`（不经过 `./install.sh`）**不会**生成或轮换密钥：若 `.env` 里 `JWT_SECRET` / `ENCRYPTION_KEY` 仍为空或占位，它会打印醒目警告但不阻塞启动。首次安装请走 `./install.sh`；已有部署请手工设置后重启 `eadaf-api`。

安装包只含最小种子：超级管理员 `admin`、根部门「总部」、平台权限码、应用 EADAF，以及 EADAF 自己的 Skill/Tool。不含业务应用和演示数据。`admin` 不再使用固定初始密码：平台健康检查通过后，安装脚本会给它设置一个随机初始口令，同时置「首次登录必须修改密码」。该口令**只在安装终端显示一次**，不会写入 `.env`、也不会写进安装日志，请当场保存。容器内端口仍是 API `9526`、Web `9527`，上面填写的是宿主机映射。

如果初始管理员口令设置失败（例如容器刚起、执行超时），安装**不会因此失败**，终端会打印手工命令；也可以自行执行：

```bash
docker compose exec -T eadaf-api node scripts/set-initial-admin-password.js '<随机口令>'
```

该脚本只在 `admin` 仍使用种子默认密码时生效；管理员改过密码后重复执行会跳过，不会覆盖已有密码。

装好后打开「系统运维 → 系统健康」。`admin` 若未改初始密码，登录后会被要求先修改密码。若安装时选择使用 MySQL 作为业务数据库，「数据开发 → 数据库连接」里会有「本地 MySQL（业务库）」，并作为默认连接；PostgreSQL 连接仍保留。

数据库备份与恢复都在 API 容器内执行：镜像已内置 PostgreSQL 16 客户端（`pg_dump` / `pg_restore` / `psql`），备份文件写到宿主机 `<安装目录>/backup`，容器重建或升级都不会清掉。「系统运维 → 数据备份」里显示的 `/data/db-backup` 是容器内路径，已挂载到上面那个宿主机目录；不要改成宿主机路径，那样会写进容器内部，重建容器后就没了。

```bash
./ctl.sh reinstall eadaf-web
./ctl.sh logs eadaf-api --tail 100
./ctl.sh down          # 停栈，保留数据卷
```
