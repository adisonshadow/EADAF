'use strict';

/**
 * scripts/sync.cjs
 *
 * 开发期增量同步：把本地改动直接推到已经在跑的测试服务器，不重建镜像、不上传整包。
 *
 *   pnpm sync:init    # 一次性：记录远端主机/部署目录，给测试机装 api 源码挂载
 *   pnpm sync:web     # 构建前端，只传变化的 dist 文件（不重启任何容器）
 *   pnpm sync:api     # 只传变化的 backend 源码，重启 api（不重建镜像）
 *   pnpm sync:app     # 应用（bff 源码 / web dist）增量同步到应用容器
 *   pnpm sync:off     # 摘掉测试机挂载，容器回退到镜像里的代码
 *   pnpm sync:status  # 看配置、连通性、挂载与最近一次同步
 *
 * 边界：依赖（pnpm-lock / node_modules）、`.env`、compose、镜像内系统依赖变了，
 * 增量同步不覆盖，必须重新打包。详见 docs/pack-and-deploy.md。
 *
 * 本机环境信息（主机、密钥、部署目录）只写 .eadaf-sync.env（已 gitignore），
 * 不写进 docs / SKILL.md / 代码。
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const core = require('./lib/sync-core.cjs');

class SyncError extends Error {}

const q = core.shQuote;

function out(line = '') {
  process.stdout.write(`${line}\n`);
}

function step(title) {
  out('');
  out(`== ${title} ==`);
}

function info(msg) {
  out(`  ${msg}`);
}

function warn(msg) {
  out(`  [WARN] ${msg}`);
}

function requireConfigured(config) {
  if (core.isConfigured(config)) return;
  throw new SyncError(core.missingConfigMessage());
}

/* ------------------------------------------------------------------ *
 * 进程执行
 * ------------------------------------------------------------------ */

function runLocal(command, args, { cwd = core.REPO_ROOT, input, shell = false, env } = {}) {
  const res = spawnSync(command, args, {
    cwd,
    input,
    shell,
    env,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: res.status === null ? 1 : res.status,
    signal: res.signal,
    stdout: res.stdout ? res.stdout.toString('utf8') : '',
    stderr: res.stderr ? res.stderr.toString('utf8') : '',
    error: res.error,
  };
}

/** 执行远端命令；失败抛 SyncError（带上 stderr 尾部）。 */
function ssh(config, remoteCommand, { input, label = '远端命令' } = {}) {
  const invocation = core.buildSshInvocation(config, remoteCommand);
  const res = runLocal(invocation.command, invocation.args, { input });
  if (res.error) {
    throw new SyncError(
      `${label}失败：无法启动 ${invocation.command}（${res.error.message}）。` +
        (config.sshVia === 'wsl' ? '' : ' 若密钥在 WSL 里，设置 EADAF_SYNC_SSH_VIA=wsl。'),
    );
  }
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || '').trim().split(/\r?\n/).slice(-6).join('\n');
    throw new SyncError(`${label}失败（exit ${res.status}）${detail ? `：\n${detail}` : ''}`);
  }
  return res.stdout;
}

/** 试探性执行，不抛异常。 */
function probe(config, remoteCommand, opts) {
  try {
    return { ok: true, stdout: ssh(config, remoteCommand, opts) };
  } catch (err) {
    return { ok: false, stdout: '', error: err.message };
  }
}

function runPnpm(args, cwd, label) {
  info(label);
  const res = runLocal('pnpm', args, { cwd, shell: process.platform === 'win32' });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || '').trim().split(/\r?\n/).slice(-8).join('\n');
    throw new SyncError(`${label}失败${detail ? `：\n${detail}` : ''}`);
  }
}

/* ------------------------------------------------------------------ *
 * 增量传输
 * ------------------------------------------------------------------ */

/**
 * Windows 自带的 bsdtar 读 `-T` 文件列表时会按系统代码页转换路径，
 * `frontend/dist` 里的中文文件名（如 `images/模型算法.svg`）会直接报
 * “Can't convert a path to a wchar_t string”。优先用 Git for Windows 的 GNU tar；
 * 它的 gzip 在同目录，所以执行时把该目录加进 PATH。
 */
function resolveLocalTar() {
  if (process.platform !== 'win32') return null;
  const programFiles = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const candidates = [
    process.env.EADAF_SYNC_TAR,
    ...programFiles.map((root) => path.join(root, 'Git', 'usr', 'bin', 'tar.exe')),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function makeTarArchive(localRoot, files) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eadaf-sync-'));
  const listFile = path.join(tmpDir, 'files.txt');
  const tarFile = path.join(tmpDir, 'payload.tar.gz');
  try {
    fs.writeFileSync(listFile, `${files.join('\n')}\n`, 'utf8');
    const gitTar = resolveLocalTar();
    const tarArgs = [
      // GNU tar 默认把 `C:\...` 里的冒号当成远端主机；Windows 盘符必须加 --force-local
      ...(gitTar ? ['--force-local'] : []),
      '-C', localRoot, '-czf', tarFile, '-T', listFile,
    ];
    const env = gitTar
      ? {
          ...process.env,
          // Git tar 调用同目录的 gzip
          PATH: `${path.dirname(gitTar)}${path.delimiter}${process.env.PATH || ''}`,
        }
      : undefined;
    const res = runLocal(gitTar || 'tar', tarArgs, { cwd: core.REPO_ROOT, env });
    if (res.status !== 0) {
      const detail = (res.stderr || res.stdout || '').trim();
      throw new SyncError(`本地打包失败${detail ? `：${detail}` : ''}（需要 tar；Windows 10+ 自带）`);
    }
    return fs.readFileSync(tarFile);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function printFileList(files, limit = 20) {
  for (const file of files.slice(0, limit)) info(`    + ${file}`);
  if (files.length > limit) info(`    … 另有 ${files.length - limit} 个`);
}

/**
 * 把一个同步集（本地目录 -> 远端目录）推到服务器。
 * 用本地状态文件记录「上次推上去的内容」，因此只传变化文件，并按需删除远端残留。
 */
function pushSet(config, state, statePath, { id, localRoot, remoteDir }, { prune, dryRun }) {
  if (!fs.existsSync(localRoot)) {
    throw new SyncError(`本地目录不存在：${path.relative(core.REPO_ROOT, localRoot) || localRoot}`);
  }
  const current = core.collectLocalFiles(localRoot);
  const previous = (state.sets[id] && state.sets[id].files) || {};
  const diff = core.diffManifest(previous, current);
  const uploadSize = core.totalSizeOf(localRoot, diff.upload);

  info(
    `${id}: ${Object.keys(current).length} 个文件；待传 ${diff.upload.length} 个（${core.formatBytes(uploadSize)}），` +
      `待删 ${diff.remove.length} 个，未变 ${diff.unchanged} 个`,
  );

  if (dryRun) {
    printFileList(diff.upload);
    if (diff.remove.length) {
      info('  将删除：');
      printFileList(diff.remove, 10);
    }
    return diff;
  }

  if (diff.upload.length > 0) {
    info(`上传 → ${config.host}:${remoteDir}`);
    const archive = makeTarArchive(localRoot, diff.upload);
    ssh(config, core.buildExtractCommand(remoteDir), { input: archive, label: '上传' });
  }

  if (prune && diff.remove.length > 0) {
    info(`清理远端残留 ${diff.remove.length} 个文件`);
    ssh(config, core.buildPruneCommand(remoteDir), {
      input: `${diff.remove.join('\n')}\n`,
      label: '清理残留',
    });
  }

  state.sets[id] = {
    dest: remoteDir,
    syncedAt: new Date().toISOString(),
    files: current,
  };
  core.saveState(statePath, state);
  return diff;
}

function lockSha1(filePath) {
  try {
    return core.sha1Buffer(fs.readFileSync(filePath));
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ *
 * 远端 compose / 容器
 * ------------------------------------------------------------------ */

function remoteMounts(config, container) {
  const res = probe(config, core.buildMountsCommand(container));
  if (!res.ok) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function waitHealthy(config, container, timeoutSec = 180) {
  info(`等待 ${container} healthy（最多 ${timeoutSec}s）`);
  const res = probe(config, core.buildHealthWaitCommand(container, timeoutSec));
  if (res.ok) {
    info(`${container} healthy`);
    return true;
  }
  const logs = probe(config, `docker logs --tail 40 ${q(container)} 2>&1 || true`);
  if (logs.stdout) out(logs.stdout.trim());
  throw new SyncError(`${container} 未在 ${timeoutSec}s 内 healthy，见上面的容器日志`);
}

function composeUp(config, { services, extraFiles = [], label }) {
  info(label);
  ssh(
    config,
    core.buildComposeUpCommand({
      deployRoot: config.deployRoot,
      services,
      extraFiles,
    }),
    { label },
  );
}

function readRemoteFile(config, filePath) {
  const res = probe(config, `cat ${q(filePath)} 2>/dev/null`);
  if (!res.ok || res.stdout === '') return null;
  return res.stdout;
}

function writeRemoteFile(config, filePath, content) {
  const existing = readRemoteFile(config, filePath);
  if (existing === content) {
    info(`未变化，跳过：${filePath}`);
    return;
  }
  const dir = path.posix.dirname(filePath);
  const script = `mkdir -p ${q(dir)} && cat > ${q(filePath)}`;
  ssh(config, script, { input: content, label: `写远端文件 ${filePath}` });
  info(`已写入 ${filePath}`);
}

function removeRemoteFile(config, filePath) {
  ssh(config, `rm -f ${q(filePath)}`, { label: `删除 ${filePath}` });
  info(`已删除 ${filePath}`);
}

/* ------------------------------------------------------------------ *
 * 平台 api 挂载（测试机 override）
 * ------------------------------------------------------------------ */

function installPlatformOverride(config, { watch = null, force = false } = {}) {
  const file = `${config.deployRoot}/${core.OVERRIDE_FILE}`;
  const existing = readRemoteFile(config, file);
  if (existing !== null && !existing.includes(core.OVERRIDE_MARKER)) {
    if (!force) {
      throw new SyncError(
        `${file} 已存在且不是 eadaf-sync 生成，拒绝覆盖。\n` +
          '  确认无冲突后加 --force，或先手工备份再删除该文件。',
      );
    }
    warn('覆盖已存在的 docker-compose.override.yml（--force）');
  }
  // watch 是「装一次就一直开着」的开关：不显式传就保持现状，避免普通 sync:api 把 --watch 悄悄关掉
  const existingHasWatch = existing !== null && existing.includes('--watch');
  const desiredWatch = watch === null || watch === undefined ? existingHasWatch : Boolean(watch);
  const desired = core.platformOverrideYaml({ apiService: config.apiService, watch: desiredWatch });
  if (existing === desired) return false;
  writeRemoteFile(config, file, desired);
  return true;
}

/**
 * 确保 api 容器确实挂着宿主机源码。
 * 返回 true 表示容器被重建过（一次性），之后同步只需 restart。
 */
function ensureApiMounted(config, { watch = null, force = false, quiet = false } = {}) {
  const changed = installPlatformOverride(config, { watch, force });
  const mounts = remoteMounts(config, config.apiContainer);
  if (!changed && mounts.includes('/app/backend/src')) return false;

  if (!quiet) info('应用 api 源码挂载（重建容器，仅此一次）');
  composeUp(config, {
    services: [config.apiService],
    label: `重建 ${config.apiService} 以挂载源码`,
  });
  waitHealthy(config, config.apiContainer, 240);
  return true;
}

/* ------------------------------------------------------------------ *
 * 命令实现
 * ------------------------------------------------------------------ */

function writeLocalConfig(config, { force }) {
  const file = path.join(core.REPO_ROOT, core.ENV_FILE);
  if (fs.existsSync(file) && !force) {
    info(`${core.ENV_FILE} 已存在，保留原内容（--force 可重写）`);
    return;
  }
  const lines = [
    '# 开发期增量同步（pnpm sync:*）的本机配置。',
    '# 含主机与密钥路径，已被 .gitignore 忽略；不要写进 docs / SKILL.md / 提交。',
    `EADAF_SYNC_HOST=${config.host}`,
    `EADAF_SYNC_DEPLOY_ROOT=${config.deployRoot}`,
  ];
  if (config.port && Number(config.port) !== 22) lines.push(`EADAF_SYNC_PORT=${config.port}`);
  if (config.key) lines.push(`EADAF_SYNC_KEY=${config.key}`);
  if (config.sshVia && config.sshVia !== 'native') lines.push(`EADAF_SYNC_SSH_VIA=${config.sshVia}`);
  if (config.appDir) lines.push(`EADAF_SYNC_APP_DIR=${config.appDir}`);
  if (config.appName) lines.push(`EADAF_SYNC_APP_NAME=${config.appName}`);
  if (config.appMount) lines.push(`EADAF_SYNC_APP_MOUNT=${config.appMount}`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  info(`已写入 ${core.ENV_FILE}`);
}

function watchPreference(flags) {
  if (flags.watch) return true;
  if (flags.noWatch) return false;
  return null; // 不显式指定就保持测试机现状
}

function cmdInit(config, flags) {
  if (!config.host || !config.deployRoot) throw new SyncError(core.missingConfigMessage());

  step('检查 SSH 连接');
  const ping = probe(config, 'echo eadaf-sync-ok');
  if (!ping.ok) throw new SyncError(`连不上 ${config.host}。\n${ping.error}`);
  info(`${config.host} 可连接（ssh via ${config.sshVia}）`);

  step('检查远端部署目录');
  const rootProbe = probe(
    config,
    `test -f ${q(config.deployRoot)}/docker-compose.yml && test -f ${q(config.deployRoot)}/.env && echo ok`,
  );
  if (!rootProbe.ok || !rootProbe.stdout.includes('ok')) {
    throw new SyncError(
      `${config.deployRoot} 不像 EADAF 部署目录（缺 docker-compose.yml 或 .env）。\n` +
        '  --root 要指向解压后的 eadaf-runtime 目录。',
    );
  }
  info(`${config.deployRoot} 存在 docker-compose.yml 与 .env`);

  step('写入本机配置');
  writeLocalConfig(config, { force: Boolean(flags.force) });

  step('准备 api 源码目录');
  ssh(
    config,
    [
      `mkdir -p ${q(`${config.deployRoot}/api-src/src`)} ${q(`${config.deployRoot}/api-src/scripts`)}`,
      `mkdir -p ${q(`${config.deployRoot}/apps`)}`,
    ].join(' && '),
    { label: '创建远端目录' },
  );
  info(`${config.deployRoot}/api-src/{src,scripts}`);

  step('安装测试机 override 并挂载源码');
  installPlatformOverride(config, { watch: watchPreference(flags), force: Boolean(flags.force) });
  // 重建与健康等待都在 ensureApiMounted 里完成
  ensureApiMounted(config, {
    watch: watchPreference(flags),
    force: Boolean(flags.force),
  });

  step('完成');
  info('下一步：');
  info('  pnpm sync:web    # 改前端：只传 dist，不重启容器');
  info('  pnpm sync:api    # 改后端：只传源码，重启 api');
  info(`  pnpm sync:off    # 还原：摘掉挂载，容器回退到镜像`);
}

function cmdWeb(config, flags) {
  requireConfigured(config);

  if (!flags.noBuild) {
    if (!flags.noBase) {
      runPnpm(['--filter', './package/ai-base', 'build'], core.REPO_ROOT, '构建 @eadaf/ai-base');
    }
    runPnpm(['--filter', './frontend', 'build'], core.REPO_ROOT, '构建前端（vite）');
  }

  const distDir = path.join(core.REPO_ROOT, 'frontend', 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new SyncError('frontend/dist 缺少 index.html。先构建，或去掉 --no-build。');
  }

  const statePath = core.stateFilePath(core.REPO_ROOT, config);
  const state = core.loadState(statePath);
  step(`同步前端 → ${config.host}:${config.deployRoot}/frontend/dist`);
  const diff = pushSet(
    config,
    state,
    statePath,
    {
      id: 'web',
      localRoot: distDir,
      remoteDir: `${config.deployRoot}/frontend/dist`,
    },
    { prune: !flags.noPrune, dryRun: Boolean(flags.dryRun) },
  );

  if (flags.dryRun) return;
  step('完成');
  info('dist 是只读挂载，nginx 直接读磁盘：没有重启/重建容器。');
  info(`浏览器 Ctrl+F5 强制刷新（本次上传 ${diff.upload.length} 个文件）。`);
}

function cmdApi(config, flags) {
  requireConfigured(config);

  step('确认测试机 api 源码挂载');
  if (!flags.dryRun) ensureApiMounted(config, { watch: watchPreference(flags) });

  const lockPath = path.join(core.REPO_ROOT, 'pnpm-lock.yaml');
  const lockSha = lockSha1(lockPath);
  const statePath = core.stateFilePath(core.REPO_ROOT, config);
  const state = core.loadState(statePath);
  const previousLock = state.lockSha1 || '';

  step(`同步后端 → ${config.host}:${config.deployRoot}/api-src`);
  const targets = [
    { id: 'api-src', localRel: 'backend/src', remoteRel: 'api-src/src' },
    { id: 'api-scripts', localRel: 'backend/scripts', remoteRel: 'api-src/scripts' },
  ];
  let uploaded = 0;
  for (const target of targets) {
    const diff = pushSet(
      config,
      state,
      statePath,
      {
        id: target.id,
        localRoot: path.join(core.REPO_ROOT, target.localRel),
        remoteDir: `${config.deployRoot}/${target.remoteRel}`,
      },
      { prune: !flags.noPrune, dryRun: Boolean(flags.dryRun) },
    );
    uploaded += diff.upload.length;
  }
  state.lockSha1 = lockSha;
  if (!flags.dryRun) core.saveState(statePath, state);

  if (previousLock && lockSha && previousLock !== lockSha) {
    warn('pnpm-lock.yaml 变了：diff 同步不带 node_modules，依赖变化必须重新打包/重建镜像。');
  }
  if (flags.dryRun) return;

  const overrideText =
    readRemoteFile(config, `${config.deployRoot}/${core.OVERRIDE_FILE}`) || '';
  if (overrideText.includes('--watch')) {
    step('完成');
    info('override 已启用 `node --watch`，文件落地后进程会自动重载。');
    return;
  }

  if (flags.noRestart) {
    step('完成');
    info('已跳过重启（--no-restart）。新代码要等下次 api 重启才生效。');
    return;
  }

  step(`重启 ${config.apiContainer}`);
  ssh(config, `docker restart ${q(config.apiContainer)}`, { label: '重启 api' });
  waitHealthy(config, config.apiContainer, 240);

  step('完成');
  info(`本次上传 ${uploaded} 个文件；未重建镜像，未动 postgres / redis / minio。`);
}

function readAppName(appDir, config) {
  if (config.appName) return config.appName;
  const manifest = path.join(appDir, 'eadaf.app.yaml');
  if (fs.existsSync(manifest)) {
    const text = fs.readFileSync(manifest, 'utf8');
    const m = /^name:\s*([A-Za-z0-9._-]+)\s*$/m.exec(text);
    if (m) return m[1];
  }
  return path.basename(path.resolve(appDir)).replace(/[^A-Za-z0-9._-]+/g, '-').toLowerCase();
}

function ensureAppOverride(config, appName, mounts) {
  const relFile = `apps/${appName}/compose.sync.yml`;
  const file = `${config.deployRoot}/${relFile}`;
  const existing = readRemoteFile(config, file);
  if (existing !== null && !existing.includes(core.OVERRIDE_MARKER)) {
    throw new SyncError(
      `${file} 已存在且不是 eadaf-sync 生成，拒绝覆盖。备份后删除，或手工合并。`,
    );
  }
  writeRemoteFile(config, file, core.appOverrideYaml({ appName, mounts }));

  const missing = [];
  for (const mount of mounts) {
    const points = remoteMounts(config, mount.container);
    if (!points.includes(mount.remotePath)) missing.push(mount.container);
  }
  if (missing.length === 0) return;
  if (!remoteFileExists(config, `${config.deployRoot}/apps/${appName}/compose.yml`)) {
    throw new SyncError(
      `应用 ${appName} 没有安装到这台机器（缺 apps/${appName}/compose.yml），先装应用包。`,
    );
  }

  const services = [...new Set(missing)];
  composeUp(config, {
    services,
    extraFiles: ['docker-compose.yml', `apps/${appName}/compose.yml`, relFile],
    label: `应用挂载：重建 ${services.join(', ')}（一次性）`,
  });
}

function remoteFileExists(config, filePath) {
  return probe(config, `test -f ${q(filePath)}`).ok;
}

function cmdApp(config, flags) {
  requireConfigured(config);
  if (!config.appDir) {
    throw new SyncError(
      '缺少应用目录。在 ' +
        core.ENV_FILE +
        ' 里设 EADAF_SYNC_APP_DIR=<应用仓库根目录>，或加 --app-dir <目录>。',
    );
  }
  const appDir = config.appDir;
  if (!fs.existsSync(appDir)) {
    throw new SyncError(`应用目录不存在：${appDir}`);
  }
  const appName = readAppName(appDir, config);
  const mounts = core.resolveAppMounts({ ...config, appName });
  if (mounts.length === 0) {
    throw new SyncError(
      '没有可同步的应用挂载。设 EADAF_SYNC_APP_MOUNT，例如：\n' +
        '  EADAF_SYNC_APP_MOUNT=fpcu2-bff=backend/src:/repo/backend/src,fpcu2-web=frontend/dist:/usr/share/nginx/html',
    );
  }

  if (flags.build) {
    runPnpm(['--filter', './frontend', 'build'], appDir, `构建应用前端（${appName}）`);
  }

  step(`应用 ${appName}：确认测试机挂载`);
  if (!flags.dryRun) ensureAppOverride(config, appName, mounts);

  const statePath = core.stateFilePath(core.REPO_ROOT, config);
  const state = core.loadState(statePath);
  let uploaded = 0;
  for (const mount of mounts) {
    const localRoot = path.join(appDir, mount.localRel);
    if (!fs.existsSync(localRoot)) {
      warn(`跳过 ${mount.localRel}（本地不存在；前端先构建，或用 --build）`);
      continue;
    }
    const dirName = core.mountDirName(mount.localRel);
    const diff = pushSet(
      config,
      state,
      statePath,
      {
        id: `app:${appName}:${dirName}`,
        localRoot,
        remoteDir: `${config.deployRoot}/apps/${appName}/sync/${dirName}`,
      },
      { prune: !flags.noPrune, dryRun: Boolean(flags.dryRun) },
    );
    uploaded += diff.upload.length;
  }

  if (flags.dryRun) return;

  const containers = [...new Set(mounts.map((m) => m.container))];
  for (const container of containers) {
    if (flags.noRestart) continue;
    step(`重启 ${container}`);
    ssh(config, `docker restart ${q(container)}`, { label: `重启 ${container}` });
  }

  step('完成');
  info(`应用 ${appName}：本次上传 ${uploaded} 个文件（${containers.join(', ')}）。`);
}

function cmdOff(config, flags) {
  requireConfigured(config);

  let removedPlatformOverride = false;
  const removedApps = [];

  step('摘掉测试机挂载');
  for (const file of listAppOverrideFiles(config)) {
    const content = readRemoteFile(config, file);
    if (content === null) continue;
    if (!content.includes(core.OVERRIDE_MARKER)) {
      warn(`不是 eadaf-sync 生成，保留不动：${file}`);
      continue;
    }
    const name = path.posix.basename(path.posix.dirname(file));
    removedApps.push({ name, services: core.parseServiceNames(content) });
    removeRemoteFile(config, file);
  }

  const platformFile = `${config.deployRoot}/${core.OVERRIDE_FILE}`;
  const platformContent = readRemoteFile(config, platformFile);
  if (platformContent !== null && platformContent.includes(core.OVERRIDE_MARKER)) {
    removeRemoteFile(config, platformFile);
    removedPlatformOverride = true;
  }

  if (removedPlatformOverride) {
    step(`重建 ${config.apiService}（回到镜像内代码）`);
    composeUp(config, { services: [config.apiService], label: '重建 api' });
    waitHealthy(config, config.apiContainer, 240);
  } else {
    info('平台本来就没有 api 源码挂载');
  }

  for (const app of removedApps) {
    if (app.services.length === 0) continue;
    const composeRel = `apps/${app.name}/compose.yml`;
    if (!remoteFileExists(config, `${config.deployRoot}/${composeRel}`)) {
      warn(`应用 ${app.name} 没有 compose.yml，跳过重建（容器仍挂着旧目录）`);
      continue;
    }
    step(`重建应用容器：${app.services.join(', ')}（回到镜像内代码）`);
    composeUp(config, {
      services: app.services,
      extraFiles: ['docker-compose.yml', composeRel],
      label: `重建 ${app.services.join(', ')}`,
    });
  }

  step('完成');
  info('api / 应用容器已回退到镜像里的代码；同步目录与状态保留（可删）。');
  info('要再开热更：pnpm sync:init');
}

function listAppOverrideFiles(config) {
  const appsDir = `${config.deployRoot}/apps`;
  const res = probe(config, `find ${q(appsDir)} -maxdepth 2 -name compose.sync.yml -print 2>/dev/null`);
  if (!res.ok || !res.stdout.trim()) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function cmdStatus(config, flags) {
  requireConfigured(config);
  const statePath = core.stateFilePath(core.REPO_ROOT, config);
  const state = core.loadState(statePath);
  const report = {
    config: {
      host: config.host,
      deployRoot: config.deployRoot,
      sshVia: config.sshVia,
      key: config.key || '',
      apiContainer: config.apiContainer,
      envFile: config.envFile,
      envFileExists: config.envFileExists,
    },
    ssh: false,
    mounts: {},
    containers: {},
    sets: {},
  };

  const ping = probe(config, 'echo ok');
  report.ssh = ping.ok;
  if (ping.ok) {
    for (const container of [config.apiContainer, config.webContainer]) {
      const res = probe(
        config,
        `docker inspect -f '{{.State.Status}}' ${q(container)} 2>/dev/null || echo missing`,
      );
      report.containers[container] = res.stdout.trim() || 'unknown';
    }
    report.mounts[config.apiContainer] = remoteMounts(config, config.apiContainer);
  }
  for (const [id, set] of Object.entries(state.sets)) {
    report.sets[id] = {
      dest: set.dest,
      syncedAt: set.syncedAt,
      files: Object.keys(set.files || {}).length,
    };
  }

  if (flags.json) {
    out(JSON.stringify(report, null, 2));
    return;
  }

  step('同步配置');
  info(`主机：${report.config.host}（ssh via ${config.sshVia}${config.key ? `，key ${config.key}` : ''}）`);
  info(`部署目录：${config.deployRoot}`);
  info(`配置文件：${config.envFile}${config.envFileExists ? '' : '（不存在）'}`);
  step('连通性');
  info(report.ssh ? 'SSH 可用' : 'SSH 不可用（检查主机 / 密钥 / EADAF_SYNC_SSH_VIA）');
  for (const [name, status] of Object.entries(report.containers)) info(`${name}: ${status}`);
  const apiMounts = report.mounts[config.apiContainer] || [];
  info(
    apiMounts.includes('/app/backend/src')
      ? 'api 源码挂载：已启用（可 sync:api）'
      : 'api 源码挂载：未启用（先 pnpm sync:init）',
  );
  step('最近同步');
  const entries = Object.entries(report.sets);
  if (entries.length === 0) info('还没有同步记录');
  for (const [id, set] of entries) {
    info(`${id}: ${set.files} 个文件，${set.syncedAt} → ${set.dest}`);
  }
}

function printHelp() {
  out(
    [
      '开发期增量同步（只传改动，不重建镜像）',
      '',
      '  pnpm sync:init   --host <ssh 目标> --root <部署目录> [--key <私钥>] [--watch|--no-watch] [--force]',
      '  pnpm sync:web    [--no-build] [--no-base] [--dry-run] [--no-prune]',
      '  pnpm sync:api    [--watch|--no-watch] [--no-restart] [--dry-run] [--no-prune]',
      '  pnpm sync:app    [--build] [--app-dir <目录>] [--dry-run]',
      '  pnpm sync:off',
      '  pnpm sync:status [--json]',
      '',
      '全局：--host / --root / --key / --port / --ssh-via native|wsl 覆盖 .eadaf-sync.env',
      '',
      '环境信息写 ' + core.ENV_FILE + '（已 gitignore），不要写进 docs / SKILL.md / 提交。',
      '细节见 docs/pack-and-deploy.md「开发期增量同步」。',
    ].join('\n'),
  );
}

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

function main() {
  let parsed;
  try {
    parsed = core.parseArgs(process.argv.slice(2));
  } catch (err) {
    throw new SyncError(err.message);
  }
  const { command, flags } = parsed;
  if (command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }
  const config = core.loadConfig({ flags });
  switch (command) {
    case 'init':
      cmdInit(config, flags);
      return 0;
    case 'web':
      cmdWeb(config, flags);
      return 0;
    case 'api':
      cmdApi(config, flags);
      return 0;
    case 'app':
      cmdApp(config, flags);
      return 0;
    case 'off':
      cmdOff(config, flags);
      return 0;
    case 'status':
      cmdStatus(config, flags);
      return 0;
    default:
      printHelp();
      throw new SyncError(`未知命令：${command}`);
  }
}

try {
  process.exitCode = main();
} catch (err) {
  if (err instanceof SyncError) {
    out('');
    out(`[ERR] ${err.message}`);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
