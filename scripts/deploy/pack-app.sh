#!/usr/bin/env bash
# Shell B：打包一个 EADAF 业务应用。包本身不分离线/普通/K8s，现场按平台 .deploy-mode 安装。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib-pack.sh"

APP_DIR=""
ARCH=""
KIND=""
PATCH_PARTS=""
WEB_PORT=""
API_PORT=""
VERSION=""
OUT_DIR=""
NONINT=0
ASSUME_YES=0
IGNORE_DIAGNOSTICS=0

usage() {
  cat <<'EOF'
用法: bash scripts/deploy/pack-app.sh [选项]

  --app-dir PATH                应用仓库根目录（内含 eadaf.app.yaml）
  --arch amd64|arm64
  --kind install|upgrade|patch
  --patch web,api               补丁种类（数据补丁 bizdata 已暂时停用）
  --web-port N                  仅安装包
  --api-port N                  仅安装包
  --version VER                 覆盖默认版本（默认取应用 package.json 的 version）
  --out DIR                     默认 <仓库>/deploy-artifacts/APP
  --non-interactive --yes
  --ignore-diagnostics          前端跳过 tsc，类型错误和警告不中断打包
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-dir) APP_DIR="${2:-}"; shift 2 ;;
    --arch) ARCH="${2:-}"; shift 2 ;;
    --kind) KIND="${2:-}"; shift 2 ;;
    --patch) PATCH_PARTS="${2:-}"; shift 2 ;;
    --web-port) WEB_PORT="${2:-}"; shift 2 ;;
    --api-port) API_PORT="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --out) OUT_DIR="${2:-}"; shift 2 ;;
    --non-interactive) NONINT=1; shift ;;
    --yes) ASSUME_YES=1; shift ;;
    --ignore-diagnostics) IGNORE_DIAGNOSTICS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数: $1" ;;
  esac
done

ask() {
  local prompt="$1" default="${2:-}" answer
  if [[ -n "$default" ]]; then
    read -r -p "$prompt [$default]: " answer
    echo "${answer:-$default}"
  else
    read -r -p "$prompt: " answer
    echo "$answer"
  fi
}

if [[ "$NONINT" != "1" && -t 0 ]]; then
  APP_DIR="$(ask "应用项目目录" "$APP_DIR")"
  [[ -n "$ARCH" ]] || {
    echo "CPU 架构:  1) amd64  2) arm64"
    read -r -p "选择 [1-2，回车=amd64]: " c
    case "${c:-1}" in 1) ARCH=amd64 ;; 2) ARCH=arm64 ;; *) die "无效架构" ;; esac
  }
  [[ -n "$KIND" ]] || {
    echo "种类:  1) 安装  2) 升级  3) 补丁"
    read -r -p "选择 [1-3]: " c
    case "$c" in 1) KIND=install ;; 2) KIND=upgrade ;; 3) KIND=patch ;; *) die "无效种类" ;; esac
  }
  if [[ "$KIND" == "patch" && -z "$PATCH_PARTS" ]]; then
    echo "补丁: 1) 前端 web  2) 后端 api（可逗号多选）"
    # 数据补丁暂时停用。配置与业务数据改走管理端「系统设置」的应用数据包。
    # echo "  3) 数据 bizdata"
    read -r -p "选择: " c
    PATCH_PARTS=""
    IFS=',' read -r -a arr <<<"$c"
    for item in "${arr[@]}"; do
      item="$(printf '%s' "$item" | tr -d '[:space:]')"
      case "$item" in
        1|web) PATCH_PARTS="${PATCH_PARTS:+$PATCH_PARTS,}web" ;;
        2|api) PATCH_PARTS="${PATCH_PARTS:+$PATCH_PARTS,}api" ;;
        # 3|bizdata) PATCH_PARTS="${PATCH_PARTS:+$PATCH_PARTS,}bizdata" ;;
        3|bizdata) die "数据补丁已暂时停用。请用管理端「系统设置」的应用数据包导出、导入。" ;;
        *) die "无效补丁种类: $item" ;;
      esac
    done
  fi
else
  [[ -n "$APP_DIR" && -n "$ARCH" && -n "$KIND" ]] || die "非交互模式需要 --app-dir --arch --kind"
  [[ "$KIND" != "patch" || -n "$PATCH_PARTS" ]] || die "补丁需要 --patch"
  ASSUME_YES=1
fi

APP_DIR="$(cd "$APP_DIR" && pwd)"
MANIFEST_FILE="$APP_DIR/eadaf.app.yaml"
if [[ ! -f "$MANIFEST_FILE" ]]; then
  cat >&2 <<EOF
缺少 $MANIFEST_FILE
请在应用根目录添加 eadaf.app.yaml。FPCU2 可写成:

name: fpcu2
preset: fpcu2
applicationCode: FPCU
webPort: 13308
apiPort: 13303

版本号不用写在这里：默认取应用仓库 package.json 的 version。
示例文件: scripts/deploy/app-presets/fpcu2/eadaf.app.yaml.example
EOF
  exit 1
fi

META="$(node "$(to_native_path "$SCRIPT_DIR")/read-app-manifest.cjs" "$(to_native_path "$MANIFEST_FILE")")"
meta_get() {
  node -e 'const m=JSON.parse(process.argv[1]); const k=process.argv[2]; process.stdout.write(m[k]==null?"":String(m[k]))' "$META" "$1"
}

APP_NAME="$(meta_get name)"
PRESET="$(meta_get preset)"
APP_CODE="$(meta_get applicationCode)"
# 默认版本以应用仓库的 package.json 为准（历史实现只读 eadaf.app.yaml，容易与 package.json 漂移）；
# eadaf.app.yaml 的 version 是可选项、默认不要写，仅在 package.json 无 version 时回退。
# 来源标注在交互问答之后再定，避免用户改了版本却仍标着旧来源。
EXPLICIT_VERSION="$VERSION"
APP_PACKAGE_VERSION="$(package_version_at "$APP_DIR")"
MANIFEST_VERSION="$(meta_get version)"
if [[ -n "$VERSION" ]]; then
  : # 命令行 --version，保持原值
elif [[ -n "$APP_PACKAGE_VERSION" ]]; then
  VERSION="$APP_PACKAGE_VERSION"
elif [[ -n "$MANIFEST_VERSION" ]]; then
  VERSION="$MANIFEST_VERSION"
else
  VERSION="0.0.0"
fi
VERSION_SOURCE=""
WEB_DEFAULT="$(meta_get webPort)"
API_DEFAULT="$(meta_get apiPort)"
WEB_DEFAULT="${WEB_DEFAULT:-8080}"
API_DEFAULT="${API_DEFAULT:-8081}"

ARCH="$(normalize_arch "$ARCH")" || die "不支持的架构"
KIND="$(printf '%s' "$KIND" | tr '[:upper:]' '[:lower:]')"
PLATFORM="$(platform_of_arch "$ARCH")"
[[ -n "$APP_CODE" ]] || die "eadaf.app.yaml 缺少 applicationCode"

if [[ "$NONINT" != "1" && -t 0 ]]; then
  if [[ "$KIND" == "install" ]]; then
    WEB_PORT="$(ask "应用前端宿主机端口" "${WEB_PORT:-$WEB_DEFAULT}")"
    API_PORT="$(ask "应用后端宿主机端口" "${API_PORT:-$API_DEFAULT}")"
  fi
  VERSION="$(ask "版本" "$VERSION")"
  OUT_DIR="$(ask "输出目录" "${OUT_DIR:-$REPO_ROOT/deploy-artifacts/APP}")"
else
  WEB_PORT="${WEB_PORT:-$WEB_DEFAULT}"
  API_PORT="${API_PORT:-$API_DEFAULT}"
  OUT_DIR="${OUT_DIR:-$REPO_ROOT/deploy-artifacts/APP}"
fi

# 版本来源标注（在交互问答之后判定，用户改了版本就如实标出来）
if [[ -n "$EXPLICIT_VERSION" ]]; then
  # 显式传入的版本若与 package.json / yaml 一致，就按该来源标注（管理端控制台就是这样传的）
  if [[ -n "$APP_PACKAGE_VERSION" && "$VERSION" == "$APP_PACKAGE_VERSION" ]]; then
    VERSION_SOURCE="package.json（应用仓库根）"
  elif [[ -n "$MANIFEST_VERSION" && "$VERSION" == "$MANIFEST_VERSION" ]]; then
    VERSION_SOURCE="eadaf.app.yaml（可选回退，package.json 无 version）"
  else
    VERSION_SOURCE="命令行 --version"
  fi
elif [[ -n "$APP_PACKAGE_VERSION" && "$VERSION" == "$APP_PACKAGE_VERSION" ]]; then
  VERSION_SOURCE="package.json（应用仓库根）"
elif [[ -n "$MANIFEST_VERSION" && "$VERSION" == "$MANIFEST_VERSION" ]]; then
  VERSION_SOURCE="eadaf.app.yaml（回退，package.json 无 version）"
elif [[ -n "$APP_PACKAGE_VERSION" ]]; then
  VERSION_SOURCE="手动输入（默认来自 package.json $APP_PACKAGE_VERSION）"
elif [[ -n "$MANIFEST_VERSION" ]]; then
  VERSION_SOURCE="手动输入（默认来自 eadaf.app.yaml $MANIFEST_VERSION；建议改用 package.json）"
else
  VERSION_SOURCE="手动输入（package.json 无 version，eadaf.app.yaml 也未写 version）"
fi

NEED_WEB=0; NEED_API=0; NEED_BIZ=0; PATCH_SLUG=""
if [[ "$KIND" == "patch" ]]; then
  IFS=',' read -r -a parts <<<"$PATCH_PARTS"
  for p in "${parts[@]}"; do
    p="$(printf '%s' "$p" | tr -d '[:space:]')"
    case "$p" in
      web) NEED_WEB=1 ;;
      api) NEED_API=1 ;;
      # bizdata) NEED_BIZ=1 ;;
      bizdata) die "数据补丁已暂时停用。请用管理端「系统设置」的应用数据包导出、导入。" ;;
      *) die "未知补丁种类: $p" ;;
    esac
    PATCH_SLUG="${PATCH_SLUG:+$PATCH_SLUG+}$p"
  done
else
  NEED_WEB=1; NEED_API=1
fi

DATE_STAMP="$(date +%Y%m%d-%H%M)"
if [[ "$KIND" == "patch" && "$NEED_WEB" == "0" && "$NEED_API" == "0" ]]; then
  ARCHIVE="${APP_NAME}-patch-${PATCH_SLUG}-v${VERSION}-${DATE_STAMP}.tar.gz"
elif [[ "$KIND" == "patch" ]]; then
  ARCHIVE="${APP_NAME}-patch-${PATCH_SLUG}-${ARCH}-v${VERSION}-${DATE_STAMP}.tar.gz"
else
  ARCHIVE="${APP_NAME}-${KIND}-${ARCH}-v${VERSION}-${DATE_STAMP}.tar.gz"
fi

echo ""
echo "摘要"
echo "  应用: $APP_NAME ($APP_CODE) preset=${PRESET:-无}"
echo "  种类: $KIND ${PATCH_SLUG:+($PATCH_SLUG)}"
echo "  架构: $ARCH"
echo "  版本: $VERSION（来源: ${VERSION_SOURCE:-未识别}）"
if [[ "$IGNORE_DIAGNOSTICS" == "1" ]]; then
  echo "  语法检查: 忽略（前端跳过 tsc，只执行 vite build）"
else
  echo "  语法检查: 开启（tsc 失败则中断打包）"
fi
if [[ "$KIND" == "install" ]]; then
  echo "  端口: web=$WEB_PORT api=$API_PORT"
fi
echo "  输出: $OUT_DIR/$ARCHIVE"
if [[ "${PRESET:-}" == "fpcu2" && -z "${FPCU2_APP_SECRET:-}" ]]; then
  # 不再使用固定默认密钥：应用密钥由应用安装流程 / 管理端「应用接入 → 密钥管理」生成后写入，
  # 打包时留空占位，避免仓库和安装包里出现同一把可签 JWT 的密钥。
  if [[ "$NONINT" != "1" && -t 0 ]]; then
    read -r -p "FPCU2 应用密钥（可留空，留空则由应用安装/管理端生成）: " FPCU2_APP_SECRET
  fi
  if [[ -n "${FPCU2_APP_SECRET:-}" ]]; then
    export FPCU2_APP_SECRET
    echo "  密钥: 使用已提供的值（${FPCU2_APP_SECRET:0:8}…）"
  else
    echo "  密钥: 未提供，包内 .env 写入空占位（不再使用固定默认值）"
  fi
fi
confirm_or_die "$ASSUME_YES"

if [[ "$NEED_WEB" == "1" || "$NEED_API" == "1" ]]; then
  need_cmd docker
  if ! docker_err="$(docker info 2>&1 >/dev/null)"; then
    die "Docker 没有启动。请先打开 Docker Desktop，等引擎起来后再打包。${docker_err:+ 详情: ${docker_err}}"
  fi
fi

STAGE="$(mktemp -d "$REPO_ROOT/deploy-artifacts/.staging.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
INNER="${ARCHIVE%.tar.gz}"
DEST="$STAGE/$INNER"
mkdir -p "$DEST/docker-images" "$DEST/k8s"

# 容器内 pnpm install / corepack 的 registry（取主机当前生效的源）。
# 不取到时不传 --build-arg，Dockerfile 里 ARG 为空即退回默认 npmjs。
CONTAINER_NPM_REGISTRY="$(resolve_npm_registry || true)"

build_fpcu2() {
  local bff_image="fpcu2-bff:v1" web_image="fpcu2-web:v1"
  local staging="$REPO_ROOT/.pack-fpcu2-staging"
  local reg_args=()
  [[ -n "$CONTAINER_NPM_REGISTRY" ]] && reg_args=(--build-arg "NPM_REGISTRY=$CONTAINER_NPM_REGISTRY")
  rm -rf "$staging"
  mkdir -p "$staging/fpcu2" "$staging/docker/fpcu2-web"
  need_cmd node
  # rsync 不可用时（Git for Windows 不自带）自动回退到 Node 复制器，见 lib-pack.sh
  copy_dir_filtered "$APP_DIR" "$staging/fpcu2" \
    node_modules .git EADAF-Deploy .build-staging .DS_Store '**/dist'
  cp "$SCRIPT_DIR/app-presets/fpcu2/bff/Dockerfile" "$staging/fpcu2/Dockerfile.bff"
  cp "$SCRIPT_DIR/app-presets/fpcu2/bff/dockerignore" "$staging/fpcu2/.dockerignore"
  cp "$SCRIPT_DIR/app-presets/fpcu2/web/Dockerfile" "$staging/docker/fpcu2-web/Dockerfile"
  cp "$SCRIPT_DIR/app-presets/fpcu2/web/nginx.conf.template" "$staging/docker/fpcu2-web/nginx.conf.template"
  cp "$SCRIPT_DIR/app-presets/fpcu2/web/docker-entrypoint.sh" "$staging/docker/fpcu2-web/docker-entrypoint.sh"
  chmod +x "$staging/docker/fpcu2-web/docker-entrypoint.sh"
  # 容器内 pnpm install 的 registry：注入主机当前生效的源，避免直连 npmjs 被 TLS 重置
  prepare_container_registry "$staging/fpcu2"
  if [[ "$NEED_API" == "1" ]]; then
    pull_platform_image "node:22-bookworm" "$PLATFORM" "$ARCH"
    docker build --platform "$PLATFORM" -f "$staging/fpcu2/Dockerfile.bff" -t "$bff_image" \
      ${reg_args[@]+"${reg_args[@]}"} "$staging/fpcu2"
    save_image "$bff_image" "$DEST/docker-images" "$ARCH"
  fi
  if [[ "$NEED_WEB" == "1" ]]; then
    pull_platform_image "node:22-bookworm" "$PLATFORM" "$ARCH"
    pull_platform_image "nginx:1.25-alpine" "$PLATFORM" "$ARCH"
    local diag_args=()
    if [[ "${IGNORE_DIAGNOSTICS:-0}" == "1" ]]; then
      diag_args=(--build-arg IGNORE_DIAGNOSTICS=1)
      log "已忽略语法错误/警告：应用前端跳过 tsc，只执行 vite build"
    fi
    docker build --platform "$PLATFORM" -f "$staging/docker/fpcu2-web/Dockerfile" -t "$web_image" \
      ${reg_args[@]+"${reg_args[@]}"} ${diag_args[@]+"${diag_args[@]}"} "$staging"
    save_image "$web_image" "$DEST/docker-images" "$ARCH"
  fi
  rm -rf "$staging"
  BFF_IMAGE="$bff_image"
  WEB_IMAGE="$web_image"
  BFF_CONTAINER_PORT=13303
  WEB_CONTAINER_PORT=13308
}

build_generic() {
  node -e '
    const m = JSON.parse(process.argv[1]);
    const services = m.services || [];
    if (!services.length) { console.error("eadaf.app.yaml 缺少 services，且没有 preset"); process.exit(1); }
    for (const s of services) {
      if (!s.name || !s.role || !s.image || !s.dockerfile) {
        console.error("service 需要 name/role/image/dockerfile"); process.exit(1);
      }
      console.log([s.role, s.name, s.image, s.dockerfile, s.context || ".", s.containerPort || ""].join("\t"));
    }
  ' "$META" >"$DEST/services.tsv"
  while IFS=$'\t' read -r role name image dockerfile context port; do
    [[ -n "$role" ]] || continue
    if [[ "$role" == "api" && "$NEED_API" != "1" ]]; then continue; fi
    if [[ "$role" == "web" && "$NEED_WEB" != "1" ]]; then continue; fi
    local ctx="$APP_DIR/$context"
    # 通用流程同理：registry 既落到上下文 .npmrc，也通过 build-arg 传给 Dockerfile
    prepare_container_registry "$ctx"
    local reg_args=()
    [[ -n "$CONTAINER_NPM_REGISTRY" ]] && reg_args=(--build-arg "NPM_REGISTRY=$CONTAINER_NPM_REGISTRY")
    if [[ "${IGNORE_DIAGNOSTICS:-0}" == "1" && "$role" == "web" ]]; then
      reg_args+=(--build-arg IGNORE_DIAGNOSTICS=1)
      log "已忽略语法错误/警告：向 Web 镜像传入 IGNORE_DIAGNOSTICS=1（Dockerfile 需声明该 ARG，并在为 1 时跳过 tsc）"
    fi
    docker build --platform "$PLATFORM" -f "$APP_DIR/$dockerfile" -t "$image" \
      ${reg_args[@]+"${reg_args[@]}"} "$ctx"
    save_image "$image" "$DEST/docker-images" "$ARCH"
    if [[ "$role" == "api" ]]; then
      BFF_IMAGE="$image"; BFF_CONTAINER_PORT="${port:-8081}"
    fi
    if [[ "$role" == "web" ]]; then
      WEB_IMAGE="$image"; WEB_CONTAINER_PORT="${port:-8080}"
    fi
  done <"$DEST/services.tsv"
}

BFF_IMAGE=""; WEB_IMAGE=""; BFF_CONTAINER_PORT=""; WEB_CONTAINER_PORT=""
if [[ "$NEED_WEB" == "1" || "$NEED_API" == "1" ]]; then
  if [[ "$PRESET" == "fpcu2" ]]; then
    build_fpcu2
  else
    build_generic
  fi
fi

# 数据补丁暂时停用。应用的配置与业务数据改走管理端「系统设置」。
# if [[ "$NEED_BIZ" == "1" ]]; then
#   export_bizdata_sql "$APP_CODE" "$DEST/bizdata-patch.sql"
# fi

# 安装包附带注册 SQL（端口写入 URL 占位，现场 apply 再按 PUBLIC_HOST 替换）
if [[ "$KIND" == "install" && "$PRESET" == "fpcu2" ]]; then
  cp "$SCRIPT_DIR/app-presets/fpcu2/application.sql.template" "$DEST/application.sql.template"
fi

HOST_WEB="$WEB_PORT"
HOST_API="$API_PORT"
if [[ "$KIND" != "install" ]]; then
  HOST_WEB="$WEB_DEFAULT"
  HOST_API="$API_DEFAULT"
fi

if [[ -n "$BFF_IMAGE" || -n "$WEB_IMAGE" ]]; then
  {
    echo "services:"
    if [[ -n "$WEB_IMAGE" ]]; then
      cat <<EOF
  ${APP_NAME}-web:
    image: ${WEB_IMAGE}
    container_name: ${APP_NAME}-web
    restart: unless-stopped
    ports:
      - "${HOST_WEB}:${WEB_CONTAINER_PORT}"
    env_file:
      - .env
    environment:
      EADAF_WEB_HOST_PORT: "\${EADAF_WEB_HOST_PORT:-9527}"
      FPCU2_SSO_APPLICATION_ID: "\${FPCU2_APPLICATION_ID:-10000000-0001-4000-8000-000000006666}"
      FPCU2_BFF_UPSTREAM: "${APP_NAME}-bff:${BFF_CONTAINER_PORT:-13303}"
      # 平台 .env 是多应用共用的，LISTEN_PORT 可能被别的应用占用；这里按本应用端口固定
      LISTEN_PORT: "${WEB_CONTAINER_PORT}"
EOF
    fi
    if [[ -n "$BFF_IMAGE" ]]; then
      cat <<EOF
  ${APP_NAME}-bff:
    image: ${BFF_IMAGE}
    container_name: ${APP_NAME}-bff
    restart: unless-stopped
    ports:
      - "${HOST_API}:${BFF_CONTAINER_PORT}"
    env_file:
      - .env
    environment:
      # 容器内互调，与客户访问 IP/域名无关
      EADAF_API_BASE_URL: "\${EADAF_API_BASE_URL:-http://eadaf-api:9526}"
      EADAF_WEB_HOST_PORT: "\${EADAF_WEB_HOST_PORT:-9527}"
      FPCU2_WEB_HOST_PORT: "${HOST_WEB}"
      FPCU2_API_HOST_PORT: "${HOST_API}"
      # 同上：平台 .env 的 BFF_PORT 可能是别的应用的端口，不能让应用继承
      BFF_PORT: "${BFF_CONTAINER_PORT}"
      FPCU2_APPLICATION_ID: "\${FPCU2_APPLICATION_ID:-10000000-0001-4000-8000-000000006666}"
      FPCU2_APP_SECRET: "\${FPCU2_APP_SECRET:-}"
      SSO_JWT_SALT: "\${SSO_JWT_SALT:-\${FPCU2_APP_SECRET:-}}"
      # 勿继承平台 .env 的 SSO_REDIRECT_MODE=POST_REDIRECT
      SSO_REDIRECT_MODE: HEADER_REDIRECT
    depends_on:
      eadaf-api:
        condition: service_healthy
EOF
    fi
  } >"$DEST/compose.yml"

  : >"$DEST/k8s/app.yaml"
  if [[ -n "$BFF_IMAGE" ]]; then
    cat >>"$DEST/k8s/app.yaml" <<EOF
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${APP_NAME}-bff
  namespace: eadaf
spec:
  replicas: 1
  selector:
    matchLabels:
      app: ${APP_NAME}-bff
  template:
    metadata:
      labels:
        app: ${APP_NAME}-bff
    spec:
      containers:
        - name: bff
          image: ${BFF_IMAGE}
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: ${BFF_CONTAINER_PORT}
              hostPort: ${HOST_API}
---
apiVersion: v1
kind: Service
metadata:
  name: ${APP_NAME}-bff
  namespace: eadaf
spec:
  selector:
    app: ${APP_NAME}-bff
  ports:
    - port: ${BFF_CONTAINER_PORT}
      targetPort: ${BFF_CONTAINER_PORT}
EOF
  fi
  if [[ -n "$WEB_IMAGE" ]]; then
    cat >>"$DEST/k8s/app.yaml" <<EOF
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${APP_NAME}-web
  namespace: eadaf
spec:
  replicas: 1
  selector:
    matchLabels:
      app: ${APP_NAME}-web
  template:
    metadata:
      labels:
        app: ${APP_NAME}-web
    spec:
      containers:
        - name: web
          image: ${WEB_IMAGE}
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: ${WEB_CONTAINER_PORT}
              hostPort: ${HOST_WEB}
---
apiVersion: v1
kind: Service
metadata:
  name: ${APP_NAME}-web
  namespace: eadaf
spec:
  selector:
    app: ${APP_NAME}-web
  ports:
    - port: ${WEB_CONTAINER_PORT}
      targetPort: ${WEB_CONTAINER_PORT}
EOF
  fi
fi

cat >"$DEST/apply.sh" <<'APPLY'
#!/usr/bin/env bash
# 把应用包装进已经装好的 EADAF 平台。模式读取平台目录的 .deploy-mode。
set -euo pipefail
PATCH_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
die() { printf '[ERR] %s\n' "$*" >&2; exit 1; }
if [[ -z "${DEPLOY_ROOT:-}" ]]; then
  die "请设置 DEPLOY_ROOT=/path/to/eadaf-runtime（已安装的 EADAF 平台目录）"
fi
DEPLOY_ROOT="$(cd "$DEPLOY_ROOT" && pwd)"
[[ -f "$DEPLOY_ROOT/docker-compose.yml" || -d "$DEPLOY_ROOT/k8s" ]] || die "$DEPLOY_ROOT 不是 EADAF 平台目录"
# 平台 lib.sh 可能是旧版（无 load_deploy_choice）；应用包自带兼容实现，不依赖平台脚本版本。
# shellcheck disable=SC1091
[[ -f "$DEPLOY_ROOT/lib.sh" ]] && source "$DEPLOY_ROOT/lib.sh"
if ! declare -F load_deploy_choice >/dev/null 2>&1; then
  load_deploy_choice() {
    local root="${1:-.}"
    if [[ -f "$root/.deploy-mode" ]]; then
      # shellcheck disable=SC1091
      source "$root/.deploy-mode"
    fi
    if [[ -z "${DEPLOY_RUNTIME:-}" && -n "${DEPLOY_MODE:-}" ]]; then
      case "$DEPLOY_MODE" in
        k8s) DEPLOY_RUNTIME=k8s; DEPLOY_NETWORK="${DEPLOY_NETWORK:-offline}" ;;
        normal|online) DEPLOY_RUNTIME=compose; DEPLOY_NETWORK=online ;;
        *) DEPLOY_RUNTIME=compose; DEPLOY_NETWORK="${DEPLOY_NETWORK:-offline}" ;;
      esac
    fi
    DEPLOY_NETWORK="${DEPLOY_NETWORK:-offline}"
    DEPLOY_RUNTIME="${DEPLOY_RUNTIME:-compose}"
    if [[ "$DEPLOY_RUNTIME" == "k8s" ]]; then
      DEPLOY_MODE=k8s
    elif [[ "$DEPLOY_NETWORK" == "online" ]]; then
      DEPLOY_MODE=normal
    else
      DEPLOY_MODE=offline
    fi
    export DEPLOY_NETWORK DEPLOY_RUNTIME DEPLOY_MODE
  }
fi
load_deploy_choice "$DEPLOY_ROOT"
APP_NAME="$(awk -F= '/^name=/{print $2}' "$PATCH_ROOT/app.meta")"
APP_CODE="$(awk -F= '/^code=/{print $2}' "$PATCH_ROOT/app.meta")"
APP_CODE="${APP_CODE:-FPCU}"
APP_WEB_PORT="$(awk -F= '/^web_port=/{print $2}' "$PATCH_ROOT/app.meta")"
APP_API_PORT="$(awk -F= '/^api_port=/{print $2}' "$PATCH_ROOT/app.meta")"
APP_WEB_PORT="${APP_WEB_PORT:-13308}"
APP_API_PORT="${APP_API_PORT:-13303}"

# 只写入端口与容器内互调地址；对外 IP/域名由请求 Host 推导，换服务器不必改 .env
upsert_env() {
  local file="$1" key="$2" val="$3"
  touch "$file"
  if grep -qE "^${key}=" "$file" 2>/dev/null; then
    if [[ "$(uname -s)" == "Darwin" ]]; then
      sed -i '' -e "s|^${key}=.*|${key}=${val}|" "$file"
    else
      sed -i -e "s|^${key}=.*|${key}=${val}|" "$file"
    fi
  else
    printf '%s=%s\n' "$key" "$val" >>"$file"
  fi
}
ENV_FILE="$DEPLOY_ROOT/.env"
[[ -f "$ENV_FILE" ]] || { [[ -f "$DEPLOY_ROOT/env.template" ]] && cp "$DEPLOY_ROOT/env.template" "$ENV_FILE"; }
if [[ -f "$ENV_FILE" ]]; then
  upsert_env "$ENV_FILE" EADAF_API_BASE_URL "http://eadaf-api:9526"
  upsert_env "$ENV_FILE" EADAF_WEB_HOST_PORT "${EADAF_WEB_HOST_PORT:-9527}"
  upsert_env "$ENV_FILE" FPCU2_WEB_HOST_PORT "$APP_WEB_PORT"
  upsert_env "$ENV_FILE" FPCU2_API_HOST_PORT "$APP_API_PORT"
  upsert_env "$ENV_FILE" FPCU2_APPLICATION_ID "${FPCU2_APPLICATION_ID:-10000000-0001-4000-8000-000000006666}"
  # 应用密钥不再写死默认值：缺失时只写空占位 + 注释，由应用安装流程 / 管理端生成后回填。
  # 已有非空值（现场已生成过的密钥）保持不动，升级不轮换。
  if ! grep -qE '^FPCU2_APP_SECRET=' "$ENV_FILE" 2>/dev/null; then
    {
      printf '\n# FPCU2 应用密钥：由应用安装流程生成，或管理端「应用接入 → 密钥管理」生成后回填\n'
      printf 'FPCU2_APP_SECRET=\n'
    } >>"$ENV_FILE"
  fi

  # 应用密钥为空时自动补：优先沿用平台库里已有的密钥（升级/重装不轮换），
  # 都没有才生成随机值。生成后同时写 .env 与 application.sql，保证两边一致。
  resolve_fpcu2_app_secret() {
    local current existing pod
    current="$(grep -E '^FPCU2_APP_SECRET=' "$ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
    [[ -n "$current" ]] && return 0

    set -a
    # shellcheck disable=SC2046
    export $(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ENV_FILE" | sed 's/#.*//' | xargs) 2>/dev/null || true
    set +a

    existing=""
    if [[ "${DEPLOY_RUNTIME:-compose}" == "k8s" ]]; then
      pod="$(kubectl get pod -n "${K8S_NAMESPACE:-eadaf}" -l app=eadaf-postgres -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
      if [[ -n "$pod" ]]; then
        existing="$(kubectl exec -i -n "${K8S_NAMESPACE:-eadaf}" "$pod" -- \
          env PGPASSWORD="${POSTGRES_PASSWORD:-123456}" \
          psql -U "${POSTGRES_USER:-my_name}" -d "${POSTGRES_DATABASE:-eadaf_db}" -tA \
          -c "select coalesce(sso_config->>'client_secret', api_connect_config->>'app_secret', '') from eadaf.applications where code='${APP_CODE}' limit 1;" 2>/dev/null || true)"
      fi
    else
      existing="$(docker exec -i -e PGPASSWORD="${POSTGRES_PASSWORD:-123456}" "${POSTGRES_CONTAINER:-EADAF-postgres}" \
        psql -U "${POSTGRES_USER:-my_name}" -d "${POSTGRES_DATABASE:-eadaf_db}" -tA \
        -c "select coalesce(sso_config->>'client_secret', api_connect_config->>'app_secret', '') from eadaf.applications where code='${APP_CODE}' limit 1;" 2>/dev/null || true)"
    fi
    existing="$(printf '%s' "$existing" | tr -d '\r' | sed -n '1p')"

    if [[ -z "$existing" ]]; then
      existing="$(openssl rand -hex 32 2>/dev/null || od -An -tx1 -N32 /dev/urandom 2>/dev/null | tr -d ' \n')"
      [[ -n "$existing" ]] || { echo "[WARN] 无法生成 FPCU2 应用密钥，请稍后在管理端生成后写入 .env"; return 0; }
      echo "[OK] 已生成 FPCU2 应用密钥（首次安装，不打印）"
    else
      echo "[OK] 沿用平台库中已有的 FPCU2 应用密钥（未打印）"
    fi
    upsert_env "$ENV_FILE" FPCU2_APP_SECRET "$existing"
  }
  resolve_fpcu2_app_secret

  # 清掉旧包里已废弃的绝对对外地址；当前在用的域名配置（PUBLIC_URL / EADAF_FRONTEND_URL /
  # FPCU2_FRONTEND_URL / FPCU2_PUBLIC_API_BASE_URL）必须保留，否则每次升级都会把现场配置冲掉。
  # 只删除把地址写死成 localhost / 127.0.0.1 的残留值，避免盖过 Host 跟随 / 域名配置。
  drop_localhost_url() {
    local key="$1"
    grep -qE "^${key}=.*(localhost|127\.0\.0\.1)" "$ENV_FILE" 2>/dev/null || return 0
    if [[ "$(uname -s)" == "Darwin" ]]; then
      sed -i '' -e "/^${key}=/d" "$ENV_FILE" || true
    else
      sed -i -e "/^${key}=/d" "$ENV_FILE" || true
    fi
    echo "[WARN] 已删除指到 localhost 的旧配置 ${key}（${ENV_FILE}）"
  }
  if [[ "$(uname -s)" == "Darwin" ]]; then
    sed -i '' \
      -e '/^FRONTEND_URL=/d' \
      -e '/^SSO_CALLBACK_URL=/d' \
      -e '/^FPCU2_PUBLIC_URL=/d' \
      "$ENV_FILE" || true
  else
    sed -i \
      -e '/^FRONTEND_URL=/d' \
      -e '/^SSO_CALLBACK_URL=/d' \
      -e '/^FPCU2_PUBLIC_URL=/d' \
      "$ENV_FILE" || true
  fi
  drop_localhost_url EADAF_FRONTEND_URL
  drop_localhost_url PUBLIC_URL
  drop_localhost_url FPCU2_FRONTEND_URL
  drop_localhost_url FPCU2_PUBLIC_API_BASE_URL
fi

mkdir -p "$DEPLOY_ROOT/apps/$APP_NAME"
if [[ -f "$PATCH_ROOT/compose.yml" ]]; then
  cp "$PATCH_ROOT/compose.yml" "$DEPLOY_ROOT/apps/$APP_NAME/compose.yml"
fi
if [[ -d "$PATCH_ROOT/k8s" ]]; then
  mkdir -p "$DEPLOY_ROOT/apps/$APP_NAME/k8s"
  cp -a "$PATCH_ROOT/k8s/." "$DEPLOY_ROOT/apps/$APP_NAME/k8s/"
fi
if [[ -d "$PATCH_ROOT/docker-images" ]]; then
  mkdir -p "$DEPLOY_ROOT/docker-images"
  cp -a "$PATCH_ROOT/docker-images/." "$DEPLOY_ROOT/docker-images/"
fi
if [[ "$DEPLOY_RUNTIME" == "k8s" ]]; then
  if [[ -d "$PATCH_ROOT/docker-images" ]] && compgen -G "$PATCH_ROOT/docker-images/*.tar" >/dev/null; then
    IMG_DIR="$PATCH_ROOT/docker-images" bash "$DEPLOY_ROOT/k8s/load-images.sh" || {
      for tar in "$PATCH_ROOT"/docker-images/*.tar; do
        docker load -i "$tar" || ctr -n k8s.io images import "$tar" || k3s ctr images import "$tar"
      done
    }
  fi
  if [[ -f "$DEPLOY_ROOT/apps/$APP_NAME/k8s/app.yaml" ]]; then
    kubectl apply -f "$DEPLOY_ROOT/apps/$APP_NAME/k8s/app.yaml"
  fi
else
  # shellcheck disable=SC1091
  source "$DEPLOY_ROOT/lib.sh"
  OFFLINE_ROOT="$DEPLOY_ROOT"
  require_docker
  init_compose
  if compgen -G "$PATCH_ROOT/docker-images/*.tar" >/dev/null; then
    for tar in "$PATCH_ROOT"/docker-images/*.tar; do
      docker load <"$tar"
    done
  fi
  if [[ -f "$DEPLOY_ROOT/apps/$APP_NAME/compose.yml" ]]; then
    (cd "$DEPLOY_ROOT" && "${COMPOSE[@]}" -f docker-compose.yml -f "apps/$APP_NAME/compose.yml" up -d --force-recreate)
  fi
fi
if [[ -f "$PATCH_ROOT/application.sql.template" && -f "$DEPLOY_ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC2046
  export $(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$DEPLOY_ROOT/.env" | sed 's/#.*//' | xargs)
  set +a

  # SSO 回调地址：域名 + HTTPS 反代时必须是完整地址；纯 IP 直访仍是「跟随 Host」的端口后缀。
  # 优先级：平台 .env 显式配置 > 库里已有的绝对地址（现场可能在管理端手工配过域名回调）> 端口后缀。
  # 这样应用升级时不会把现场配好的域名回调重置回端口模式。
  CALLBACK_PATH="/auth/callback"
  APP_CODE="$(awk -F= '/^code=/{print $2}' "$PATCH_ROOT/app.meta")"
  APP_CODE="${APP_CODE:-FPCU}"
  REDIRECT_URI=":${FPCU2_API_HOST_PORT:-${APP_API_PORT}}${CALLBACK_PATH}"
  REDIRECT_USE_SYSTEM_HOST=true
  if [[ "${FPCU2_PUBLIC_API_BASE_URL_FORCE:-0}" == "1" && -n "${FPCU2_PUBLIC_API_BASE_URL:-}" ]]; then
    REDIRECT_URI="${FPCU2_PUBLIC_API_BASE_URL%/}${CALLBACK_PATH}"
    REDIRECT_USE_SYSTEM_HOST=false
    echo "SSO 回调: 使用 FPCU2_PUBLIC_API_BASE_URL=${FPCU2_PUBLIC_API_BASE_URL}"
  elif [[ "${FRONTEND_URL_FORCE:-0}" == "1" && -n "${FPCU2_FRONTEND_URL:-}" ]]; then
    REDIRECT_URI="${FPCU2_FRONTEND_URL%/}${CALLBACK_PATH}"
    REDIRECT_USE_SYSTEM_HOST=false
    echo "SSO 回调: 跟随 FPCU2_FRONTEND_URL=${FPCU2_FRONTEND_URL}"
  else
    existing="$(
      if [[ "$DEPLOY_RUNTIME" == "k8s" ]]; then
        pod="$(kubectl get pod -n "${K8S_NAMESPACE:-eadaf}" -l app=eadaf-postgres -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
        if [[ -n "$pod" ]]; then
          kubectl exec -i -n "${K8S_NAMESPACE:-eadaf}" "$pod" -- \
            env PGPASSWORD="${POSTGRES_PASSWORD:-123456}" \
            psql -U "${POSTGRES_USER:-my_name}" -d "${POSTGRES_DATABASE:-eadaf_db}" -tA \
            -c "select coalesce(sso_config->>'redirect_uri','') || '|' || coalesce(sso_config->>'redirect_uri_use_system_host','') from eadaf.applications where code='${APP_CODE}' limit 1;" 2>/dev/null
        fi
      else
        docker exec -i -e PGPASSWORD="${POSTGRES_PASSWORD:-123456}" "${POSTGRES_CONTAINER:-EADAF-postgres}" \
          psql -U "${POSTGRES_USER:-my_name}" -d "${POSTGRES_DATABASE:-eadaf_db}" -tA \
          -c "select coalesce(sso_config->>'redirect_uri','') || '|' || coalesce(sso_config->>'redirect_uri_use_system_host','') from eadaf.applications where code='${APP_CODE}' limit 1;" 2>/dev/null
      fi
    )" || existing=""
    existing="$(printf '%s' "$existing" | tr -d '\r' | sed -n '1p')"
    existing_uri="${existing%%|*}"
    existing_use="${existing#*|}"
    if [[ "$existing_uri" =~ ^https?:// ]]; then
      REDIRECT_URI="$existing_uri"
      REDIRECT_USE_SYSTEM_HOST=false
      echo "SSO 回调: 沿用库里已有的绝对地址 ${REDIRECT_URI}"
    elif [[ -n "$existing_uri" ]]; then
      REDIRECT_URI="$existing_uri"
      REDIRECT_USE_SYSTEM_HOST="${existing_use:-true}"
    fi
  fi

  sed_escape() { printf '%s' "$1" | sed 's/[&|\\]/\\&/g'; }
  tmp="$(mktemp)"
  sed \
    -e "s|\${FPCU2_APPLICATION_ID}|$(sed_escape "${FPCU2_APPLICATION_ID:-10000000-0001-4000-8000-000000006666}")|g" \
    -e "s|\${FPCU2_APP_SECRET}|$(sed_escape "${FPCU2_APP_SECRET:-}")|g" \
    -e "s|\${FPCU2_REDIRECT_URI}|$(sed_escape "$REDIRECT_URI")|g" \
    -e "s|\${FPCU2_REDIRECT_USE_SYSTEM_HOST}|${REDIRECT_USE_SYSTEM_HOST}|g" \
    "$PATCH_ROOT/application.sql.template" >"$tmp"
  if [[ "$DEPLOY_RUNTIME" == "k8s" ]]; then
    pod="$(kubectl get pod -n "${K8S_NAMESPACE:-eadaf}" -l app=eadaf-postgres -o jsonpath='{.items[0].metadata.name}')"
    kubectl exec -i -n "${K8S_NAMESPACE:-eadaf}" "$pod" -- \
      env PGPASSWORD="${POSTGRES_PASSWORD:-123456}" \
      psql -U "${POSTGRES_USER:-my_name}" -d "${POSTGRES_DATABASE:-eadaf_db}" -v ON_ERROR_STOP=1 <"$tmp"
  else
    docker exec -i -e PGPASSWORD="${POSTGRES_PASSWORD:-123456}" "${POSTGRES_CONTAINER:-EADAF-postgres}" \
      psql -U "${POSTGRES_USER:-my_name}" -d "${POSTGRES_DATABASE:-eadaf_db}" -v ON_ERROR_STOP=1 <"$tmp"
  fi
  rm -f "$tmp"
fi

echo "应用 ${APP_NAME} 已应用到 ${DEPLOY_ROOT} （网络 ${DEPLOY_NETWORK}，运行方式 ${DEPLOY_RUNTIME}）"
echo "对外地址默认跟随浏览器 Host；仅端口 FPCU2_WEB_HOST_PORT=${APP_WEB_PORT} / FPCU2_API_HOST_PORT=${APP_API_PORT}"
echo "域名 / HTTPS 反代部署：在平台 .env 里配 PUBLIC_URL、FPCU2_FRONTEND_URL(+FRONTEND_URL_FORCE=1)，"
echo "然后在本包目录执行 DEPLOY_ROOT=${DEPLOY_ROOT} ./restart.sh 即可生效，不用重新打包。"
APPLY
chmod +x "$DEST/apply.sh"

cat >"$DEST/restart.sh" <<'RESTART'
#!/usr/bin/env bash
# 用平台当前 .env 重建本应用的容器。
# 改完对外地址（PUBLIC_URL / EADAF_FRONTEND_URL / FPCU2_FRONTEND_URL 等）后执行本脚本即可生效，
# 不需要重新打包、不用换镜像。注意：改 .env 后 docker restart 不会重新读取，这里用的是重建。
#
# 用法: DEPLOY_ROOT=/path/to/eadaf-runtime ./restart.sh
set -euo pipefail
PATCH_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
die() { printf '[ERR] %s\n' "$*" >&2; exit 1; }
if [[ -z "${DEPLOY_ROOT:-}" ]]; then
  die "请设置 DEPLOY_ROOT=/path/to/eadaf-runtime（已安装的 EADAF 平台目录）"
fi
DEPLOY_ROOT="$(cd "$DEPLOY_ROOT" && pwd)"
APP_NAME="$(awk -F= '/^name=/{print $2}' "$PATCH_ROOT/app.meta")"
APP_NAME="${APP_NAME:-fpcu2}"
[[ -d "$DEPLOY_ROOT/apps/$APP_NAME" ]] || die "$DEPLOY_ROOT/apps/$APP_NAME 不存在：应用还没安装"
# shellcheck disable=SC1091
if [[ -f "$DEPLOY_ROOT/lib.sh" ]]; then source "$DEPLOY_ROOT/lib.sh"; fi
if ! declare -F init_compose >/dev/null 2>&1; then
  die "$DEPLOY_ROOT/lib.sh 缺少 init_compose（平台包版本过旧）"
fi
OFFLINE_ROOT="$DEPLOY_ROOT"
require_docker
init_compose

# 平台 .deploy-mode 决定 Compose / K8s；这里只重建 Compose 下的应用容器
if declare -F load_deploy_choice >/dev/null 2>&1; then
  load_deploy_choice "$DEPLOY_ROOT"
else
  [[ -f "$DEPLOY_ROOT/.deploy-mode" ]] && source "$DEPLOY_ROOT/.deploy-mode"
fi
if [[ "${DEPLOY_RUNTIME:-}" == "k8s" ]]; then
  die "K8s 现场请改用: kubectl -n ${K8S_NAMESPACE:-eadaf} rollout restart deployment/$APP_NAME-web deployment/$APP_NAME-bff（并在部署清单里注入平台 .env 的对外地址变量）"
fi

merged_services="$(cd "$DEPLOY_ROOT" && "${COMPOSE[@]}" -f docker-compose.yml -f "apps/$APP_NAME/compose.yml" config --services 2>/dev/null || true)"
args=()
for svc in "$APP_NAME-web" "$APP_NAME-bff"; do
  if grep -qx "$svc" <<<"$merged_services"; then args+=("$svc"); fi
done
[[ ${#args[@]} -gt 0 ]] || die "compose 里没有 $APP_NAME-web / $APP_NAME-bff，无法重建"
(cd "$DEPLOY_ROOT" && "${COMPOSE[@]}" -f docker-compose.yml -f "apps/$APP_NAME/compose.yml" up -d --force-recreate --no-deps "${args[@]}")
echo "已按当前 .env 重建: ${args[*]}。若改了域名地址，请在浏览器里强制刷新（Ctrl+F5）。"
RESTART
chmod +x "$DEST/restart.sh"

cat >"$DEST/app.meta" <<EOF
name=${APP_NAME}
code=${APP_CODE}
preset=${PRESET}
web_port=${HOST_WEB}
api_port=${HOST_API}
EOF
cat >"$DEST/MANIFEST.txt" <<EOF
product=app
name=${APP_NAME}
application=${APP_CODE}
kind=${KIND}
parts=${PATCH_SLUG:-all}
arch=${ARCH}
version=${VERSION}
date=${DATE_STAMP}
web_host_port=${HOST_WEB}
api_host_port=${HOST_API}
git=$(git_sha)
EOF

if [[ "$KIND" == "patch" ]]; then
  printf '%s' "$(printf '%s' "$PATCH_SLUG" | tr '+' ',')" >"$DEST/patch-parts"
fi

copy_pack_guide app "$KIND" "$DEST"
lf_fix "$DEST"
mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR/$ARCHIVE"
tar -C "$STAGE" -czf "$OUT_DIR/$ARCHIVE" "$INNER"
log "完成"
echo "压缩包: $OUT_DIR/$ARCHIVE"
ls -lh "$OUT_DIR/$ARCHIVE"
