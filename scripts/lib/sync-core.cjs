'use strict';

/**
 * scripts/lib/sync-core.cjs
 *
 * 开发期增量同步（`pnpm sync:*`）的纯逻辑层：配置解析、增量比对、远端命令拼装。
 * 这里不直接 ssh、不碰 docker，便于 scripts/test-sync-core.cjs 单测。
 *
 * 设计取舍见 docs/pack-and-deploy.md「开发期增量同步」一节：
 *   - 不依赖 rsync（Git for Windows 没有），用「本地 sha1 状态 + tar 覆盖」实现只传变化文件；
 *   - 所有路径以部署目录 DEPLOY_ROOT 为基准，远端命令里一律用 POSIX 路径。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ENV_FILE = '.eadaf-sync.env';
const ENV_EXAMPLE_FILE = '.eadaf-sync.env.example';
const STATE_DIR = '.eadaf-sync-state';
const OVERRIDE_FILE = 'docker-compose.override.yml';
const OVERRIDE_MARKER = '# managed-by: eadaf-sync';
const STATE_VERSION = 1;

const DEFAULT_API_CONTAINER = 'EADAF-api';
const DEFAULT_API_SERVICE = 'eadaf-api';
const DEFAULT_WEB_CONTAINER = 'EADAF-web';

/** 配置项：环境变量名 -> config 字段。文件与环境变量同名，环境变量优先。 */
const CONFIG_KEYS = {
  EADAF_SYNC_HOST: 'host',
  EADAF_SYNC_PORT: 'port',
  EADAF_SYNC_KEY: 'key',
  EADAF_SYNC_DEPLOY_ROOT: 'deployRoot',
  EADAF_SYNC_SSH_VIA: 'sshVia',
  EADAF_SYNC_API_CONTAINER: 'apiContainer',
  EADAF_SYNC_API_SERVICE: 'apiService',
  EADAF_SYNC_WEB_CONTAINER: 'webContainer',
  EADAF_SYNC_APP_DIR: 'appDir',
  EADAF_SYNC_APP_NAME: 'appName',
  EADAF_SYNC_APP_MOUNT: 'appMount',
};

/** .env 风格解析：忽略注释与空行，支持 export 前缀与成对引号。 */
function parseDotenv(text) {
  const out = {};
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2);
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      // 未加引号时支持行尾注释：`VALUE # 说明`
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    out[m[1]] = value;
  }
  return out;
}

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  return parseDotenv(fs.readFileSync(filePath, 'utf8'));
}

/**
 * 合并「配置文件 < 进程环境变量 < 命令行参数」。
 * 返回的 config 只做归一化，不做可达性校验。
 */
function loadConfig({ repoRoot = REPO_ROOT, env = process.env, flags = {} } = {}) {
  const envFile = path.join(repoRoot, ENV_FILE);
  const fromFile = readEnvFile(envFile);
  const merged = { ...fromFile };
  for (const key of Object.keys(CONFIG_KEYS)) {
    if (env[key] !== undefined && env[key] !== '') merged[key] = env[key];
  }

  const config = {
    host: '',
    port: 22,
    key: '',
    deployRoot: '',
    sshVia: 'native',
    apiContainer: DEFAULT_API_CONTAINER,
    apiService: DEFAULT_API_SERVICE,
    webContainer: DEFAULT_WEB_CONTAINER,
    appDir: '',
    appName: '',
    appMount: '',
    envFile,
    envFileExists: fs.existsSync(envFile),
  };
  for (const [envKey, field] of Object.entries(CONFIG_KEYS)) {
    if (merged[envKey] !== undefined && merged[envKey] !== '') config[field] = merged[envKey];
  }

  // 命令行参数优先级最高（只覆盖显式传入的项）
  if (flags.host) config.host = flags.host;
  if (flags.port) config.port = Number(flags.port);
  if (flags.key) config.key = flags.key;
  if (flags.root) config.deployRoot = flags.root;
  if (flags.sshVia) config.sshVia = flags.sshVia;
  if (flags.appDir) config.appDir = flags.appDir;
  if (flags.appName) config.appName = flags.appName;
  if (flags.mount) config.appMount = flags.mount;

  config.port = Number(config.port) || 22;
  if (config.deployRoot) config.deployRoot = normalizeRemotePath(config.deployRoot);
  return config;
}

/** 远端路径统一成 POSIX：去尾斜杠、反斜杠转正斜杠。 */
function normalizeRemotePath(p) {
  const posix = String(p).replace(/\\/g, '/');
  const trimmed = posix.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

function isConfigured(config) {
  return Boolean(config && config.host && config.deployRoot);
}

function missingConfigMessage() {
  return [
    '缺少同步配置（远端 SSH 与部署目录）。二选一：',
    '',
    '  pnpm sync:init --host root@<服务器IP> --root /var/www/eadaf-runtime',
    '',
    '  或手工创建 ' + ENV_FILE + '（格式见 ' + ENV_EXAMPLE_FILE + '）：',
    '    EADAF_SYNC_HOST=root@<服务器IP>',
    '    EADAF_SYNC_DEPLOY_ROOT=/var/www/eadaf-runtime',
    '    # EADAF_SYNC_KEY=/home/me/.ssh/id_ed25519   # 密钥在 WSL 时再设 EADAF_SYNC_SSH_VIA=wsl',
    '',
    '该文件含主机与密钥路径，已被 .gitignore 忽略；不要写进 docs / SKILL.md / 提交。',
  ].join('\n');
}

/** 单引号包裹，供远端 POSIX shell 使用。 */
function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** 生成远端命令前缀：优先 `docker compose`，回退 `docker-compose`。 */
function composePrefix() {
  return 'if docker compose version >/dev/null 2>&1; then dc="docker compose"; else dc="docker-compose"; fi; ';
}

/**
 * ssh 调用方式。
 * - native：直接用本机 ssh（Windows 自带 OpenSSH 即可）。
 * - wsl：经 wsl.exe 调 WSL 里的 ssh（密钥、~/.ssh/config 别名都在 WSL 时用这个）。
 */
function buildSshInvocation(config, remoteCommand) {
  const sshArgs = [];
  if (config.key) sshArgs.push('-i', config.key);
  if (config.port && Number(config.port) !== 22) sshArgs.push('-p', String(config.port));
  sshArgs.push('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15');
  sshArgs.push(config.host, remoteCommand);

  if ((config.sshVia || 'native') === 'wsl') {
    return { command: 'wsl.exe', args: ['-e', 'ssh', ...sshArgs] };
  }
  return { command: 'ssh', args: sshArgs };
}

function sha1Buffer(buffer) {
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

function sha1File(filePath) {
  return sha1Buffer(fs.readFileSync(filePath));
}

function walkFiles(dir, rel, prefix, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    throw err;
  }
  // 排序只为输出稳定，便于单测与日志对比
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walkFiles(abs, relPath, prefix, out);
    } else if (entry.isFile()) {
      out[prefix ? `${prefix}/${relPath}` : relPath] = sha1File(abs);
    }
    // 符号链接与其它类型跳过：dist 与 backend 源码里不应出现，出现时宁可漏传也不要乱删
  }
}

/** 收集本地目录下的文件 -> sha1，键为 POSIX 相对路径（可加 prefix）。 */
function collectLocalFiles(rootDir, prefix = '') {
  const out = {};
  walkFiles(rootDir, '', prefix, out);
  return out;
}

/**
 * 增量比对：上传「新增或内容变化」的文件，删除「上次有、这次没有」的文件。
 * 远端状态以本地状态文件为准（不每次都 stat 远端，省一次往返）。
 */
function diffManifest(previous = {}, current = {}) {
  const upload = [];
  const remove = [];
  for (const rel of Object.keys(current)) {
    if (previous[rel] !== current[rel]) upload.push(rel);
  }
  for (const rel of Object.keys(previous)) {
    if (!(rel in current)) remove.push(rel);
  }
  upload.sort();
  remove.sort();
  return { upload, remove, unchanged: Object.keys(current).length - upload.length };
}

function formatBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / 1024 / 1024).toFixed(1)} MB`;
}

function totalSizeOf(rootDir, files) {
  let total = 0;
  for (const rel of files) {
    try {
      total += fs.statSync(path.join(rootDir, rel)).size;
    } catch {
      /* 并发删除时忽略 */
    }
  }
  return total;
}

function stateFileName(config) {
  const raw = `${config.host}-${config.deployRoot}`;
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'default'}.json`;
}

function stateFilePath(repoRoot, config) {
  return path.join(repoRoot, STATE_DIR, stateFileName(config));
}

function loadState(filePath) {
  if (!fs.existsSync(filePath)) return { version: STATE_VERSION, sets: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || parsed.version !== STATE_VERSION || typeof parsed.sets !== 'object') {
      return { version: STATE_VERSION, sets: {} };
    }
    return { version: STATE_VERSION, sets: parsed.sets || {} };
  } catch {
    return { version: STATE_VERSION, sets: {} };
  }
}

function saveState(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

/** `container=localRel:remotePath` 逗号分隔，可重复多个。 */
function parseAppMounts(raw) {
  if (!raw) return [];
  const out = [];
  for (const item of String(raw).split(',')) {
    const spec = item.trim();
    if (!spec) continue;
    const eq = spec.indexOf('=');
    const colon = spec.lastIndexOf(':');
    if (eq < 0 || colon <= eq) continue;
    out.push({
      container: spec.slice(0, eq).trim(),
      localRel: spec.slice(eq + 1, colon).trim().replace(/^\.\//, '').replace(/\/+$/, ''),
      remotePath: spec.slice(colon + 1).trim(),
    });
  }
  return out;
}

/** 应用默认映射：按 fpcu2 预设（bff 跑 tsx 源码、web 是 nginx 静态目录）。 */
function defaultAppMounts(appName) {
  return [
    {
      container: `${appName}-bff`,
      localRel: 'backend/src',
      remotePath: '/repo/backend/src',
    },
    {
      container: `${appName}-web`,
      localRel: 'frontend/dist',
      remotePath: '/usr/share/nginx/html',
      // web 容器的 entrypoint 会在启动时重写 runtime-config.js，
      // 挂 ro 会让 nginx 容器直接退出（can't create ... Read-only file system）
      readOnly: false,
    },
  ];
}

function resolveAppMounts(config) {
  const explicit = parseAppMounts(config.appMount);
  if (explicit.length > 0) return explicit;
  if (config.appName) return defaultAppMounts(config.appName);
  return [];
}

/** 本地相对路径 -> 远端同步目录名：backend/src -> backend-src */
function mountDirName(localRel) {
  return String(localRel)
    .replace(/^\.\//, '')
    .replace(/[\\/]+/g, '-')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** 平台测试机 override：把 api 源码挂进容器。 */
function platformOverrideYaml({ apiService = DEFAULT_API_SERVICE, watch = false } = {}) {
  const lines = [
    OVERRIDE_MARKER,
    '# 由 `pnpm sync:init` 生成：让后端读宿主机源码，改完用 `pnpm sync:api` 增量同步。',
    '# 仅供测试机；还原（回退到镜像内代码）：pnpm sync:off',
    'services:',
    `  ${apiService}:`,
    '    volumes:',
    '      - ./api-src/src:/app/backend/src:ro',
    '      - ./api-src/scripts:/app/backend/scripts:ro',
  ];
  if (watch) {
    lines.push('    command: ["node", "--watch", "src/app.js"]');
  }
  return lines.join('\n') + '\n';
}

/** 应用测试机 override：把应用目录挂进对应容器。 */
function appOverrideYaml({ appName, mounts, appDirRel = null }) {
  const lines = [
    OVERRIDE_MARKER,
    '# 由 `pnpm sync:app` 生成：让应用容器读宿主机目录。',
    '# 仅供测试机；还原：pnpm sync:off',
    'services:',
  ];
  const byContainer = new Map();
  for (const mount of mounts) {
    if (!byContainer.has(mount.container)) byContainer.set(mount.container, []);
    const hostPath = appDirRel
      ? `./${appDirRel}/${mountDirName(mount.localRel)}`
      : `./apps/${appName}/sync/${mountDirName(mount.localRel)}`;
    const mode = mount.readOnly === false ? 'rw' : 'ro';
    byContainer.get(mount.container).push(`      - ${hostPath}:${mount.remotePath}:${mode}`);
  }
  for (const [container, volumes] of byContainer) {
    lines.push(`  ${container}:`);
    lines.push('    volumes:');
    lines.push(...volumes);
  }
  return lines.join('\n') + '\n';
}

/** 远端：解包当前 tar 流到 dest（父目录自动创建）。 */
function buildExtractCommand(dest) {
  return `mkdir -p ${shQuote(dest)} && tar -C ${shQuote(dest)} -xzf -`;
}

/** 远端：按行读取 stdin，删除列出的文件（保留目录本身，避免删到绑定挂载源）。 */
function buildPruneCommand(dest) {
  return `cd ${shQuote(dest)} && while IFS= read -r f; do if [ -n "$f" ]; then rm -f -- "$f"; fi; done`;
}

/** 远端：列出容器挂载点（每行一个）。 */
function buildMountsCommand(container) {
  return (
    'docker inspect -f ' +
    shQuote('{{range .Mounts}}{{.Destination}}{{"\\n"}}{{end}}') +
    ' ' +
    shQuote(container)
  );
}

/** 远端：等待容器 healthy（无 healthcheck 的容器只要求 running）。 */
function buildHealthWaitCommand(container, timeoutSec = 120) {
  const script = [
    `for i in $(seq 1 ${Math.max(1, timeoutSec)}); do`,
    `  s=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' ${shQuote(
      container,
    )} 2>/dev/null || echo missing)`,
    '  case "$s" in',
    '    healthy) exit 0 ;;',
    '    unhealthy) exit 1 ;;',
    '    none) if [ "$i" -ge 3 ]; then exit 0; fi ;;',
    '  esac',
    '  sleep 1',
    'done',
    'exit 1',
  ].join('\n');
  return script;
}

/** 从生成的 compose 片段里取出 services 下的服务名（只认两空格缩进的 `name:` 行）。 */
function parseServiceNames(yaml) {
  const names = [];
  let inServices = false;
  for (const line of String(yaml ?? '').split(/\r?\n/)) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (!inServices) continue;
    const m = /^  ([A-Za-z0-9._-]+):\s*$/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

function buildComposeUpCommand({ deployRoot, services, extraFiles = [] }) {
  const fileArgs = extraFiles.map((f) => `-f ${shQuote(f)}`).join(' ');
  const svcArgs = services.map((s) => shQuote(s)).join(' ');
  return (
    composePrefix() +
    `cd ${shQuote(deployRoot)} && $dc ${fileArgs ? fileArgs + ' ' : ''}up -d --no-deps ${svcArgs}`
  );
}

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  const BOOLEAN = new Set([
    'dryRun',
    'noBuild',
    'noRestart',
    'watch',
    'noWatch',
    'force',
    'noPrune',
    'json',
    'yes',
    'noBase',
    'build',
  ]);
  const VALUE = new Set(['host', 'port', 'key', 'root', 'sshVia', 'appDir', 'appName', 'mount']);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const rawName = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const inlineValue = eq >= 0 ? arg.slice(eq + 1) : undefined;
    const name = rawName.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

    if (BOOLEAN.has(name)) {
      flags[name] = inlineValue === undefined ? true : inlineValue !== 'false';
      continue;
    }
    if (VALUE.has(name)) {
      const value = inlineValue !== undefined ? inlineValue : argv[i + 1];
      if (inlineValue === undefined) i += 1;
      if (value === undefined) throw new Error(`参数 --${rawName} 缺少值`);
      flags[name] = value;
      continue;
    }
    // 未知参数不静默吞掉，避免拼错后行为诡异
    throw new Error(`未知参数 --${rawName}（见 pnpm sync:help）`);
  }

  return { command: positionals[0] || 'help', positionals: positionals.slice(1), flags };
}

module.exports = {
  REPO_ROOT,
  ENV_FILE,
  ENV_EXAMPLE_FILE,
  STATE_DIR,
  OVERRIDE_FILE,
  OVERRIDE_MARKER,
  STATE_VERSION,
  DEFAULT_API_CONTAINER,
  DEFAULT_API_SERVICE,
  DEFAULT_WEB_CONTAINER,
  CONFIG_KEYS,
  parseDotenv,
  readEnvFile,
  loadConfig,
  normalizeRemotePath,
  isConfigured,
  missingConfigMessage,
  shQuote,
  composePrefix,
  buildSshInvocation,
  sha1Buffer,
  sha1File,
  collectLocalFiles,
  diffManifest,
  formatBytes,
  totalSizeOf,
  stateFileName,
  stateFilePath,
  loadState,
  saveState,
  parseAppMounts,
  defaultAppMounts,
  resolveAppMounts,
  mountDirName,
  platformOverrideYaml,
  appOverrideYaml,
  buildExtractCommand,
  buildPruneCommand,
  buildMountsCommand,
  buildHealthWaitCommand,
  buildComposeUpCommand,
  parseServiceNames,
  parseArgs,
};
