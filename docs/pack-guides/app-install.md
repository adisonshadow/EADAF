# 应用安装包使用说明

先确认 EADAF 平台已经启动，再导入应用包。应用包不负责安装 Docker 或创建集群。`apply.sh` 读取平台目录里的 `.deploy-mode`：Compose 走 `docker compose`，K8s 走 `kubectl apply`。

```bash
tar -zxf myapp-install-amd64-v0.1.3-20261007-1430.tar.gz
cd myapp-install-amd64-v0.1.3-20261007-1430
DEPLOY_ROOT=/path/to/eadaf-runtime ./apply.sh
```

安装包只含程序：镜像与前端页面。`apply.sh` 只注册应用到 EADAF，并拉起容器。不建模型、不物化表、不写业务数据。模型、数据 API 与业务数据用管理端「系统运维 → 应用数据导出/导入」。

## 1. 访问方式：默认 IP + 端口，支持域名 + HTTPS

默认「跟随浏览器 Host」：登录跳转、SSO 回调、登出回跳都用**当前访问的 hostname + 应用端口**拼地址，不把 IP 或域名写进包，换服务器一般不用改 `.env`。

| 访问 | 默认地址 |
|------|----------|
| 业务应用（FPCU2） | `http://<服务器IP>:13308` |
| EADAF 管理端 | `http://<服务器IP>:9527` |

如果前面有 Nginx 等做 HTTPS 反向代理、用域名访问，再加下面这组配置。**改完不用重新打包应用，重建应用容器即可生效。**

## 2. 用域名 + HTTPS 访问（可选）

### 2.1 在平台 `.env` 里增加 3 行

平台目录就是 `DEPLOY_ROOT`（安装包解压出来的 `eadaf-runtime`）。编辑其中的 `.env`：

```bash
# 浏览器访问 EADAF 的地址（登录跳转用）
PUBLIC_URL=https://eadaf.example.com
# 浏览器访问本应用的地址（登录成功后回跳用）
FPCU2_FRONTEND_URL=https://fpcu.example.com
FRONTEND_URL_FORCE=1
```

- 末尾不要带斜杠；地址要和浏览器地址栏里的一致。
- 如果本应用的 BFF 另有一个对外地址（不和前端同域名），再补：
  ```bash
  FPCU2_PUBLIC_API_BASE_URL=https://fpcu-api.example.com
  FPCU2_PUBLIC_API_BASE_URL_FORCE=1
  ```
  不补时，回调/登出会跟着 `FPCU2_FRONTEND_URL` 走（同一域名靠 443 反代转发 `/auth` 就是这种，推荐）。
- 平台的 `PUBLIC_HOST` / `PUBLIC_SCHEME` 建议一并改成域名和 `https`。`EADAF_PUBLIC_URL`（只影响平台页面上的访问地址展示）会在下次执行 `./up.sh` 或 `./ctl.sh reinstall` 时按 `PUBLIC_URL` 刷新。

### 2.2 在 EADAF 管理端登记 SSO 回调

管理端 → **应用接入 → FPCU设备管理 → SSO**，把「重定向 URI」改成完整地址：

```text
https://fpcu.example.com/auth/callback
```

并**取消**「自动跟随本系统域名/IP」。域名模式下回调必须填完整地址；端口后缀模式（`:13303/auth/callback`）只适合 IP 直访。

> 之后重新执行应用包的 `apply.sh`（升级/补丁）会**沿用**这里已经登记的绝对地址，不会重置回端口模式。

### 2.3 让配置生效

改完 `.env` 后，在应用包目录执行：

```bash
DEPLOY_ROOT=/path/to/eadaf-runtime ./restart.sh
```

> 注意：改 `.env` 后 `docker restart` **不会**重新读取变量，必须重建容器。`restart.sh` 只重建本应用的 `fpcu2-web` / `fpcu2-bff`，不动平台其它容器；没有重新打包、没有换镜像。

然后浏览器强制刷新（`Ctrl+F5`）。

### 2.4 反向代理要求

| 域名 | 443 反代到 |
|------|-----------|
| `fpcu.example.com` | 应用前端端口 `13308`（和平台同机时为 `127.0.0.1:13308`） |
| `eadaf.example.com` | 平台前端端口 `9527`（`127.0.0.1:9527`） |

- 反代要保留原始 `Host` 头，并传 `X-Forwarded-Proto: https`。
- 用域名之后，`13303` / `13308` / `9526` / `9527` 不必再对外暴露。

### 2.5 检查是否生效

```bash
# 1) 运行时配置：应有 eadafPublicUrl / bffPublicUrl
curl -s https://fpcu.example.com/runtime-config.js

# 2) SSO 回调地址：callback_url 应是 https://fpcu.example.com/auth/callback
curl -s https://fpcu.example.com/auth/sso-config

# 3) 浏览器打开应用，未登录时应跳到 https://eadaf.example.com/auth/login?app=...
```

## 3. 退回 IP + 端口模式

1. 在平台 `.env` 里删掉/注释第 2.1 节新增的配置。
2. 在 EADAF 管理端把 FPCU 的 SSO「重定向 URI」改回 `:13303/auth/callback` 并勾选「自动跟随本系统域名/IP」（这一步必须先做，否则 `apply.sh` 会继续沿用绝对地址）。
3. 再执行 `DEPLOY_ROOT=/path/to/eadaf-runtime ./restart.sh`。

## 4. 登录成功后跳错地址的排查

两个跳转都按配置或 Host 推导，都要查：

- **跳到 `http://<IP或域名>:9527/auth/login` 且端口/域名不对**：平台 `.env` 的 `PUBLIC_URL`（或 `EADAF_FRONTEND_URL`）没配或没生效。改完必须用 `./restart.sh` 重建容器。
- **登录成功后跳到 `127.0.0.1` / `localhost` 或旧端口**：管理端登记的回调地址是旧地址，或回调那一跳的 `Host` 被反代改写了。按 2.2 改成域名完整地址；反代保留 `Host`。
- **登录后回到 `http://...:13308` 而不是 `https://...`**：`FPCU2_FRONTEND_URL` / `FRONTEND_URL_FORCE=1` 没配或没生效。

这些绝对地址要在安装完成之后再写；安装过程只会清掉指到 `localhost` 的旧值，不会删掉现场配好的域名地址。
