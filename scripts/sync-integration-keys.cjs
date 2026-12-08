#!/usr/bin/env node
/**
 * 把本地「外部应用与密钥」（eadaf.integration_keys）同步到测试机。
 *
 * 走的是测试机自带的「平台数据导入」逻辑（platformTransfer/platformImportService）：
 * - 保留 key_id，因此 API 服务的「允许的第三方应用」授权不用重配；
 * - 密钥明文只在内存/临时文件里，导入时由目标实例用它的 ENCRYPTION_KEY 重新加密；
 * - 目标实例已有的其他密钥不会被删除；同 code 不同 key_id 会跳过并报错。
 *
 * 用法（仓库根目录）：
 *   node scripts/sync-integration-keys.cjs                 # 全部密钥，覆盖更新
 *   node scripts/sync-integration-keys.cjs --dry-run       # 只打印将同步哪些，不连机器
 *   node scripts/sync-integration-keys.cjs --only pads     # 只同步 code=pads 的密钥
 *   node scripts/sync-integration-keys.cjs --app NLAPP     # 只同步归属 NLAPP 的密钥
 *   node scripts/sync-integration-keys.cjs --strategy skip # 目标已存在则跳过
 *
 * 依赖 .eadaf-sync.env（pnpm sync:init 生成）里的 SSH 配置。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadConfig, buildSshInvocation } = require('./lib/sync-core.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const REMOTE_API_CONTAINER = process.env.EADAF_SYNC_API_CONTAINER || 'EADAF-api';
const REMOTE_CODE_ROOT = '/app/backend';

function parseArgs(argv) {
  const out = { dryRun: false, only: null, app: null, strategy: 'overwrite' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--only') out.only = argv[++i];
    else if (arg === '--app') out.app = argv[++i];
    else if (arg === '--strategy') out.strategy = argv[++i];
    else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error(`未知参数：${arg}`);
  }
  if (!['overwrite', 'skip'].includes(out.strategy)) {
    throw new Error('--strategy 只支持 overwrite / skip');
  }
  return out;
}

function usage() {
  console.log(`用法: node scripts/sync-integration-keys.cjs [--dry-run] [--only <code>] [--app <applicationCode>] [--strategy overwrite|skip]

把本地 eadaf.integration_keys 同步到 .eadaf-sync.env 指向的测试机。
保留 key_id，导入时由目标实例重新加密密钥明文；不会删除目标实例里的其他密钥。`);
}

async function loadLocalKeys({ only, app }) {
  const models = require('../backend/src/models');
  const { decryptApiKey } = require('../backend/src/utils/encryption');

  const where = {};
  if (only) where.code = only;
  if (app) {
    const application = await models.Application.findOne({
      where: { code: app },
      attributes: ['application_id', 'code'],
      raw: true,
    });
    if (!application) throw new Error(`本地找不到平台应用 code=${app}`);
    where.application_id = application.application_id;
  }

  const rows = await models.IntegrationKey.findAll({ where, raw: true, order: [['created_at', 'ASC']] });
  const appIds = [...new Set(rows.map((row) => String(row.application_id)))];
  const applications = appIds.length
    ? await models.Application.findAll({
      where: { application_id: appIds },
      attributes: ['application_id', 'code', 'name'],
      raw: true,
    })
    : [];
  const appById = new Map(applications.map((item) => [String(item.application_id), item]));

  const items = [];
  const skipped = [];
  for (const row of rows) {
    let secret = null;
    try {
      secret = row.key_enc ? decryptApiKey(row.key_enc) : null;
    } catch (error) {
      skipped.push({ code: row.code, reason: `密钥解密失败：${error.message}` });
      continue;
    }
    if (!secret) {
      skipped.push({ code: row.code, reason: '缺少密钥密文' });
      continue;
    }
    const application = appById.get(String(row.application_id));
    items.push({
      key_id: String(row.key_id),
      application_id: String(row.application_id),
      application_code: application?.code || null,
      application_name: application?.name || null,
      code: row.code,
      name: row.name,
      secret,
      key_prefix: row.key_prefix,
      key_suffix: row.key_suffix,
      status: row.status,
      is_default: Boolean(row.is_default),
      expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      rate_limit_per_min: row.rate_limit_per_min,
      remark: row.remark,
      created_by: row.created_by,
      created_by_name: row.created_by_name,
    });
  }
  await models.sequelize.close();
  return { items, skipped };
}

function buildPayload(items) {
  return {
    format: 'eadaf-platform-export',
    formatVersion: 1,
    options: {
      includeFiles: false,
      secretsInPlaintext: true,
      exportedAt: new Date().toISOString(),
      exportedBy: 'scripts/sync-integration-keys.cjs',
    },
    platform: { applicationCode: 'EADAF', name: 'EADAF' },
    integrationKeys: { items },
  };
}

function runRemote(config, remoteCommand, { input } = {}) {
  const invocation = buildSshInvocation(config, remoteCommand);
  const result = spawnSync(invocation.command, invocation.args, {
    input,
    stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`远程命令失败（exit ${result.status}）`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const config = loadConfig({ repoRoot: REPO_ROOT });

  loadLocalKeys({ only: args.only, app: args.app })
    .then(({ items, skipped }) => {
      if (skipped.length) {
        skipped.forEach((item) => console.warn(`[跳过] ${item.code}: ${item.reason}`));
      }
      if (!items.length) {
        console.log('本地没有可同步的集成密钥。');
        return;
      }
      console.log(`本地待同步 ${items.length} 把密钥：`);
      items.forEach((item) => {
        console.log(`  - ${item.name} (${item.code}) → 归属 ${item.application_code || item.application_id}${item.status === 'ACTIVE' ? '' : ` [${item.status}]`}`);
      });
      if (args.dryRun) {
        console.log('--dry-run：未连接测试机，未写入任何数据。');
        return;
      }

      const payload = buildPayload(items);
      const fileName = `eadaf-keys-${Date.now()}.json`;
      const localFile = path.join(os.tmpdir(), fileName);
      fs.writeFileSync(localFile, JSON.stringify(payload), 'utf8');
      const remoteFile = `/tmp/${fileName}`;

      try {
        console.log(`上传到 ${config.host}:${remoteFile} …`);
        runRemote(config, `cat > ${remoteFile}`, { input: fs.readFileSync(localFile) });

        const nodeCode = [
          `require('${REMOTE_CODE_ROOT}/src/services/platformTransfer/platformImportService')`,
          `.importPlatformFile('${remoteFile}','${args.strategy}')`,
          ".then((r)=>{const s=r.sections.integrationKeys||{};console.log('INTEGRATION_KEYS_RESULT '+JSON.stringify({counts:s.counts,errors:(s.errors||[]).slice(0,20),notes:(s.notes||[]).slice(0,5)}));})",
          ".catch((e)=>{console.error('IMPORT_FAILED',e&&e.message?e.message:e);process.exit(1);})",
        ].join('');
        const remoteCmd = [
          `docker cp ${remoteFile} ${REMOTE_API_CONTAINER}:${remoteFile}`,
          `docker exec ${REMOTE_API_CONTAINER} node -e "${nodeCode}"`,
          `rm -f ${remoteFile}`,
          `docker exec ${REMOTE_API_CONTAINER} rm -f ${remoteFile}`,
        ].join(' && ');
        runRemote(config, remoteCmd);
        console.log('完成。到测试机「系统运维 → 外部应用和密钥」确认即可（API 授权按 key_id 自动对上）。');
      } finally {
        fs.rmSync(localFile, { force: true });
      }
    })
    .catch((error) => {
      console.error(`失败：${error.message}`);
      process.exitCode = 1;
    });
}

if (require.main === module) main();
