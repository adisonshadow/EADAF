'use strict';

/**
 * scripts/test-sync-core.cjs
 *
 * 增量同步纯逻辑自测：配置优先级、增量比对、远端命令拼装。
 * 这里不连网、不碰 docker，只保证「算得对、引号安全、参数不被吞」。
 *
 * 运行：node scripts/test-sync-core.cjs（或 pnpm test:sync）
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const core = require('./lib/sync-core.cjs');

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push({ name, err });
  }
}

function tmpDir(t) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'eadaf-sync-test-'));
}

/* ------------------------------------------------------------------ */
test('parseDotenv：注释 / export / 引号 / 行尾注释', () => {
  const parsed = core.parseDotenv(
    [
      '# 注释',
      '',
      'EADAF_SYNC_HOST=root@1.2.3.4',
      'export EADAF_SYNC_DEPLOY_ROOT=/var/www/eadaf-runtime',
      'EADAF_SYNC_KEY="/home/me/.ssh/id ed25519"',
      "EADAF_SYNC_APP_DIR='/opt/app dir'",
      'EADAF_SYNC_PORT=2222 # 自定义端口',
      'NOT_A_PAIR',
    ].join('\n'),
  );
  assert.strictEqual(parsed.EADAF_SYNC_HOST, 'root@1.2.3.4');
  assert.strictEqual(parsed.EADAF_SYNC_DEPLOY_ROOT, '/var/www/eadaf-runtime');
  assert.strictEqual(parsed.EADAF_SYNC_KEY, '/home/me/.ssh/id ed25519');
  assert.strictEqual(parsed.EADAF_SYNC_APP_DIR, '/opt/app dir');
  assert.strictEqual(parsed.EADAF_SYNC_PORT, '2222');
  assert.strictEqual(parsed.NOT_A_PAIR, undefined);
});

test('loadConfig：文件 < 环境变量 < 命令行', () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, core.ENV_FILE),
    'EADAF_SYNC_HOST=from-file\nEADAF_SYNC_DEPLOY_ROOT=/srv/from-file\n',
  );
  const fromFile = core.loadConfig({ repoRoot: dir, env: {} });
  assert.strictEqual(fromFile.host, 'from-file');
  assert.strictEqual(fromFile.deployRoot, '/srv/from-file');
  assert.strictEqual(fromFile.port, 22);
  assert.strictEqual(fromFile.apiContainer, core.DEFAULT_API_CONTAINER);

  const fromEnv = core.loadConfig({ repoRoot: dir, env: { EADAF_SYNC_HOST: 'from-env' } });
  assert.strictEqual(fromEnv.host, 'from-env');

  const fromFlag = core.loadConfig({
    repoRoot: dir,
    env: { EADAF_SYNC_HOST: 'from-env' },
    flags: { host: 'from-flag', root: '/srv/flag/' },
  });
  assert.strictEqual(fromFlag.host, 'from-flag');
  assert.strictEqual(fromFlag.deployRoot, '/srv/flag');
});

test('loadConfig：没有配置文件也不算炸，只是未配置', () => {
  const dir = tmpDir();
  const config = core.loadConfig({ repoRoot: dir, env: {} });
  assert.strictEqual(core.isConfigured(config), false);
  assert.match(core.missingConfigMessage(), /sync:init/);
});

test('stateFileName：主机与路径被压成安全文件名，不同目标不打架', () => {
  const a = core.stateFileName({ host: 'root@8.153.12.64', deployRoot: '/var/www/eadaf-runtime' });
  const b = core.stateFileName({ host: 'root@8.153.12.64', deployRoot: '/opt/eadaf' });
  assert.match(a, /^[a-z0-9._-]+\.json$/);
  assert.notStrictEqual(a, b);
});

test('diffManifest：只传新增/变化，删除远端残留', () => {
  const diff = core.diffManifest(
    { 'a.js': '1', 'b.js': '1', 'gone.js': '1' },
    { 'a.js': '1', 'b.js': '2', 'new.js': '3' },
  );
  assert.deepStrictEqual(diff.upload, ['b.js', 'new.js']);
  assert.deepStrictEqual(diff.remove, ['gone.js']);
  assert.strictEqual(diff.unchanged, 1);
});

test('diffManifest：首次同步时全部上传，不误删', () => {
  const diff = core.diffManifest({}, { 'a.js': '1', 'b/c.js': '2' });
  assert.deepStrictEqual(diff.upload, ['a.js', 'b/c.js']);
  assert.deepStrictEqual(diff.remove, []);
  assert.strictEqual(diff.unchanged, 0);
});

test('collectLocalFiles：递归、POSIX 路径、支持前缀', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), 'index');
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'app');
  const files = core.collectLocalFiles(dir);
  assert.deepStrictEqual(Object.keys(files).sort(), ['assets/app.js', 'index.html']);
  const prefixed = core.collectLocalFiles(dir, 'frontend/dist');
  assert.ok(prefixed['frontend/dist/index.html']);
  assert.strictEqual(Object.keys(files).length, 2);
});

test('shQuote：单引号被正确转义', () => {
  assert.strictEqual(core.shQuote("/srv/it's here"), `'/srv/it'\\''s here'`);
  assert.strictEqual(core.shQuote('/plain/path'), `'/plain/path'`);
});

test('buildSshInvocation：native 与 wsl 两种走法', () => {
  const native = core.buildSshInvocation(
    { host: 'root@1.2.3.4', port: 22, key: '/k/id', sshVia: 'native' },
    'echo ok',
  );
  assert.strictEqual(native.command, 'ssh');
  assert.deepStrictEqual(native.args.slice(0, 2), ['-i', '/k/id']);
  assert.ok(native.args.includes('-o'));
  assert.strictEqual(native.args[native.args.length - 1], 'echo ok');
  assert.strictEqual(native.args[native.args.length - 2], 'root@1.2.3.4');

  const wsl = core.buildSshInvocation(
    { host: 'eadaf-test', port: 2222, key: '', sshVia: 'wsl' },
    'echo ok',
  );
  assert.strictEqual(wsl.command, 'wsl.exe');
  assert.deepStrictEqual(wsl.args.slice(0, 2), ['-e', 'ssh']);
  assert.ok(wsl.args.includes('-p'));
  assert.ok(wsl.args.includes('2222'));
});

test('远端命令：解包与清理都不删目录本身', () => {
  const extract = core.buildExtractCommand('/srv/eadaf/frontend/dist');
  assert.ok(extract.includes("mkdir -p '/srv/eadaf/frontend/dist'"));
  assert.ok(extract.includes("tar -C '/srv/eadaf/frontend/dist' -xzf -"));

  const prune = core.buildPruneCommand('/srv/eadaf/frontend/dist');
  assert.ok(prune.includes("cd '/srv/eadaf/frontend/dist'"));
  assert.ok(prune.includes('rm -f -- "$f"'));
  assert.ok(!prune.includes('rm -rf'));
});

test('compose 命令：自动回退 docker-compose，带 -f 时不吞服务名', () => {
  const plain = core.buildComposeUpCommand({ deployRoot: '/srv/eadaf', services: ['eadaf-api'] });
  assert.ok(plain.includes('docker compose version'));
  assert.ok(plain.includes('docker-compose'));
  assert.ok(plain.includes("cd '/srv/eadaf'"));
  assert.ok(plain.includes('up -d --no-deps'));
  assert.ok(plain.includes("'eadaf-api'"));

  const withFiles = core.buildComposeUpCommand({
    deployRoot: '/srv/eadaf',
    services: ['fpcu2-bff'],
    extraFiles: ['docker-compose.yml', 'apps/fpcu2/compose.yml', 'apps/fpcu2/compose.sync.yml'],
  });
  assert.ok(withFiles.includes("-f 'docker-compose.yml'"));
  assert.ok(withFiles.includes("-f 'apps/fpcu2/compose.sync.yml'"));
});

test('健康等待：带上容器名与超时，超时不是无限等', () => {
  const cmd = core.buildHealthWaitCommand('EADAF-api', 90);
  assert.ok(cmd.includes("'EADAF-api'"));
  assert.ok(cmd.includes('seq 1 90'));
  assert.ok(cmd.includes('unhealthy) exit 1'));
});

test('platformOverrideYaml：标记 + 两个挂载点 + 可选的 watch', () => {
  const yaml = core.platformOverrideYaml({ apiService: 'eadaf-api' });
  assert.ok(yaml.startsWith(core.OVERRIDE_MARKER));
  assert.ok(yaml.includes('./api-src/src:/app/backend/src:ro'));
  assert.ok(yaml.includes('./api-src/scripts:/app/backend/scripts:ro'));
  assert.ok(!yaml.includes('--watch'));

  const watching = core.platformOverrideYaml({ apiService: 'eadaf-api', watch: true });
  assert.ok(watching.includes('node", "--watch", "src/app.js'));
});

test('应用挂载：默认按 fpcu2 预设，可被 EADAF_SYNC_APP_MOUNT 覆盖', () => {
  const defaults = core.resolveAppMounts({ appName: 'fpcu2' });
  assert.deepStrictEqual(defaults, [
    { container: 'fpcu2-bff', localRel: 'backend/src', remotePath: '/repo/backend/src' },
    { container: 'fpcu2-web', localRel: 'frontend/dist', remotePath: '/usr/share/nginx/html' },
  ]);

  const custom = core.resolveAppMounts({
    appName: 'fpcu2',
    appMount: 'my-bff=server/src:/app/src,my-web=build:/usr/share/nginx/html',
  });
  assert.deepStrictEqual(custom, [
    { container: 'my-bff', localRel: 'server/src', remotePath: '/app/src' },
    { container: 'my-web', localRel: 'build', remotePath: '/usr/share/nginx/html' },
  ]);

  assert.strictEqual(core.mountDirName('backend/src'), 'backend-src');
  assert.strictEqual(core.mountDirName('./frontend/dist/'), 'frontend-dist');
});

test('appOverrideYaml：同一容器的多个挂载合并在一个 services 项里', () => {
  const yaml = core.appOverrideYaml({
    appName: 'fpcu2',
    mounts: [
      { container: 'fpcu2-bff', localRel: 'backend/src', remotePath: '/repo/backend/src' },
      { container: 'fpcu2-bff', localRel: 'packages/shared', remotePath: '/repo/packages/shared' },
      { container: 'fpcu2-web', localRel: 'frontend/dist', remotePath: '/usr/share/nginx/html' },
    ],
  });
  assert.ok(yaml.startsWith(core.OVERRIDE_MARKER));
  assert.strictEqual(yaml.match(/fpcu2-bff:/g).length, 1);
  assert.ok(yaml.includes('./apps/fpcu2/sync/backend-src:/repo/backend/src:ro'));
  assert.ok(yaml.includes('./apps/fpcu2/sync/packages-shared:/repo/packages/shared:ro'));
  assert.ok(yaml.includes('./apps/fpcu2/sync/frontend-dist:/usr/share/nginx/html:ro'));
});

test('parseServiceNames：sync:off 靠它知道要重建哪些应用容器', () => {
  const yaml = core.appOverrideYaml({
    appName: 'fpcu2',
    mounts: []
      .concat([
        { container: 'fpcu2-bff', localRel: 'backend/src', remotePath: '/repo/backend/src' },
        { container: 'fpcu2-web', localRel: 'frontend/dist', remotePath: '/usr/share/nginx/html' },
      ]),
  });
  assert.deepStrictEqual(core.parseServiceNames(yaml), ['fpcu2-bff', 'fpcu2-web']);
  assert.deepStrictEqual(core.parseServiceNames(''), []);
  assert.deepStrictEqual(core.parseServiceNames('services:\n'), []);
});

test('parseArgs：命令、布尔、取值、未知参数报错', () => {  const parsed = core.parseArgs(['web', '--no-build', '--dry-run', '--host', 'root@1.2.3.4']);
  assert.strictEqual(parsed.command, 'web');
  assert.strictEqual(parsed.flags.noBuild, true);
  assert.strictEqual(parsed.flags.dryRun, true);
  assert.strictEqual(parsed.flags.host, 'root@1.2.3.4');

  const inline = core.parseArgs(['api', '--root=/srv/eadaf', '--port=2222']);
  assert.strictEqual(inline.flags.root, '/srv/eadaf');
  assert.strictEqual(inline.flags.port, '2222');

  assert.throws(() => core.parseArgs(['web', '--bogus']), /未知参数/);
  assert.strictEqual(core.parseArgs([]).command, 'help');
});

test('formatBytes：人类可读，不出现 NaN', () => {
  assert.strictEqual(core.formatBytes(0), '0 B');
  assert.strictEqual(core.formatBytes(999), '999 B');
  assert.match(core.formatBytes(2048), /^2\.0 KB$/);
  assert.match(core.formatBytes(3 * 1024 * 1024), /^3\.0 MB$/);
  assert.strictEqual(core.formatBytes(undefined), '0 B');
});

test('tar 管道：只打包清单里的文件，解包后目录结构与内容一致', () => {
  const src = tmpDir();
  fs.mkdirSync(path.join(src, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(src, 'index.html'), '<html>v2</html>');
  fs.writeFileSync(path.join(src, 'assets', 'app-abc.js'), 'console.log(2)');
  fs.writeFileSync(path.join(src, 'assets', 'stale.js'), 'old');

  const work = tmpDir();
  const listFile = path.join(work, 'files.txt');
  const tarFile = path.join(work, 'payload.tar.gz');
  fs.writeFileSync(listFile, 'index.html\nassets/app-abc.js\n');

  const pack = spawnSync('tar', ['-C', src, '-czf', tarFile, '-T', listFile], { encoding: 'utf8' });
  assert.strictEqual(pack.status, 0, pack.stderr);

  const dest = tmpDir();
  const unpack = spawnSync('tar', ['-C', dest, '-xzf', tarFile], { encoding: 'utf8' });
  assert.strictEqual(unpack.status, 0, unpack.stderr);

  assert.strictEqual(fs.readFileSync(path.join(dest, 'index.html'), 'utf8'), '<html>v2</html>');
  assert.strictEqual(fs.readFileSync(path.join(dest, 'assets', 'app-abc.js'), 'utf8'), 'console.log(2)');
  // 没列进清单的文件不应被带过去（增量同步只传变化）
  assert.strictEqual(fs.existsSync(path.join(dest, 'assets', 'stale.js')), false);
});

/* ------------------------------------------------------------------ */
for (const { name, err } of failures) {
  process.stderr.write(`FAIL  ${name}\n      ${String(err && err.message).split('\n')[0]}\n`);
}
process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
process.exitCode = failures.length === 0 ? 0 : 1;
