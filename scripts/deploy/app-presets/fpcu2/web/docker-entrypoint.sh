#!/bin/sh
set -eu

LISTEN_PORT="${LISTEN_PORT:-13308}"
FPCU2_BFF_UPSTREAM="${FPCU2_BFF_UPSTREAM:-fpcu2-bff:13303}"
EADAF_WEB_HOST_PORT="${EADAF_WEB_HOST_PORT:-9527}"
FPCU2_SSO_APPLICATION_ID="${FPCU2_SSO_APPLICATION_ID:-10000000-0001-4000-8000-000000006666}"

export LISTEN_PORT FPCU2_BFF_UPSTREAM

# 浏览器访问 EADAF 的完整地址。优先级：
#   1) EADAF_FRONTEND_URL（显式覆盖，一般不用配）
#   2) PUBLIC_URL（平台 .env 里的平台对外地址；域名 / HTTPS 反代部署配这一项）
#   3) 旧配置 EADAF_PUBLIC_URL + EADAF_PUBLIC_URL_FORCE=1（兼容老现场 .env）
#   4) 都没有 → 不注入，前端按「当前页面 hostname + EADAF_WEB_HOST_PORT」拼（纯 IP 直访模式）
EADAF_PUBLIC_URL_EFFECTIVE=""
if [ -n "${EADAF_FRONTEND_URL:-}" ]; then
  EADAF_PUBLIC_URL_EFFECTIVE="${EADAF_FRONTEND_URL%/}"
elif [ -n "${PUBLIC_URL:-}" ]; then
  EADAF_PUBLIC_URL_EFFECTIVE="${PUBLIC_URL%/}"
elif [ "${EADAF_PUBLIC_URL_FORCE:-}" = "1" ] && [ -n "${EADAF_PUBLIC_URL:-}" ]; then
  EADAF_PUBLIC_URL_EFFECTIVE="${EADAF_PUBLIC_URL%/}"
fi

# 浏览器访问 FPCU2 BFF 的根地址（登出回跳等）。和 BFF 侧的 FPCU2_PUBLIC_API_BASE_URL 同名同门槛；
# 没单独配时跟着 FPCU2_FRONTEND_URL 走（同一域名靠 443 反代转发就是这种）。
FPCU2_PUBLIC_API_BASE_URL_EFFECTIVE=""
if [ "${FPCU2_PUBLIC_API_BASE_URL_FORCE:-}" = "1" ] && [ -n "${FPCU2_PUBLIC_API_BASE_URL:-}" ]; then
  FPCU2_PUBLIC_API_BASE_URL_EFFECTIVE="${FPCU2_PUBLIC_API_BASE_URL%/}"
elif [ "${FRONTEND_URL_FORCE:-}" = "1" ] && [ -n "${FPCU2_FRONTEND_URL:-}" ]; then
  FPCU2_PUBLIC_API_BASE_URL_EFFECTIVE="${FPCU2_FRONTEND_URL%/}"
fi

# 运行时配置：容器启动时写一次。改平台 .env 后重建容器（不是 restart）即可生效，不用重新打包前端。
json_escape() {
  printf '%s' "$1" | tr -d '\r\n' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

cat > /usr/share/nginx/html/runtime-config.js <<EOF
window.__EADAF_DEPLOY__ = {
  eadafPublicUrl: "$(json_escape "$EADAF_PUBLIC_URL_EFFECTIVE")",
  eadafWebPort: "$(json_escape "$EADAF_WEB_HOST_PORT")",
  bffPublicUrl: "$(json_escape "$FPCU2_PUBLIC_API_BASE_URL_EFFECTIVE")",
  ssoApplicationId: "$(json_escape "$FPCU2_SSO_APPLICATION_ID")"
};
EOF

envsubst '${LISTEN_PORT} ${FPCU2_BFF_UPSTREAM}' \
  < /etc/nginx/templates/default.conf.template \
  > /etc/nginx/conf.d/default.conf

exec "$@"
