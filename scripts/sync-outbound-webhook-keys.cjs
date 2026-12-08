#!/usr/bin/env node
/**
 * 把本地「推送外部」的「绑定外部应用」（bound_integration_key_ids）同步到测试机。
 *
 * 应用包导入现在会在目标存在同 key_id 时保留绑定；这个脚本用于补历史数据：
 * 按 webhook code 匹配，只保留目标实例真实存在的 key_id。
 *
 * 用法（仓库根目录）：
 *   node scripts/sync-outbound-webhook-keys.cjs --dry-run
 *   node scripts/sync-outbound-webhook-keys.cjs
 *   node scripts/sync-outbound-webhook-keys.cjs --app NLAPP
 *   node scripts/sync-outbound-webhook-keys.cjs --strategy skip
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
  const out = { dryRun: false, app: null, strategy: 'overwrite' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') out.dryRun = true;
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
  console.log(`用法: node scripts/sync-outbound-webhook-keys.cjs [--dry-run] [--app <applicationCode>] [--strategy overwrite|skip]

把本地推送外部（outbound webhook）绑定的外部应用按 code 同步到测试机。`);
}

async function loadLocalBindings({ app }) {
  const models = require('../backend/src/models');
  const rows = await models.OutboundWebhook.findAll({
    attributes: ['code', 'name', 'bound_integration_key_ids', 'key_header_name', 'key_auth_mode'],
    raw: true,
    order: [['code', 'ASC']],
  });
  const keyIds = [...new Set(rows.flatMap((row) => (row.bound_integration_key_ids || []).map(String)))];
  const keys = keyIds.length
    ? await models.IntegrationKey.findAll({
      where: { key_id: keyIds },
      attributes: ['key_id', 'code', 'name'],
      raw: true,
    })
    : [];
  const keyById = new Map(keys.map((key) => [String(key.key_id), key]));
  await models.sequelize.close();

  return rows
    .filter((row) => (app ? String(row.code || '').startsWith(`${app}:`) : true))
    .map((row) => ({
      code: row.code,
      name: row.name,
      key_header_name: row.key_header_name || 'X-API-Key',
      key_auth_mode: row.key_auth_mode || 'header',
      bound_integration_key_ids: (row.bound_integration_key_ids || []).map(String),
      bound_keys: (row.bound_integration_key_ids || [])
        .map((id) => keyById.get(String(id)))
        .filter(Boolean)
        .map((key) => ({ key_id: String(key.key_id), code: key.code, name: key.name })),
    }));
}

function runRemote(config, remoteCommand, { input } = {}) {
  const invocation = buildSshInvocation(config, remoteCommand);
  const result = spawnSync(invocation.command, invocation.args, {
    input,
    stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`远程命令失败（exit ${result.status}）`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const config = loadConfig({ repoRoot: REPO_ROOT });

  loadLocalBindings({ app: args.app })
    .then((items) => {
      if (!items.length) {
        console.log('本地没有需要同步的推送外部配置。');
        return;
      }
      console.log(`本地待同步 ${items.length} 条推送外部绑定：`);
      items.forEach((item) => {
        const names = item.bound_keys.map((key) => key.name).join('、') || '(未绑定)';
        console.log(`  - ${item.code} → ${names}`);
      });
      if (args.dryRun) {
        console.log('--dry-run：未连接测试机，未写入任何数据。');
        return;
      }

      const fileName = `eadaf-webhook-keys-${Date.now()}.json`;
      const localFile = path.join(os.tmpdir(), fileName);
      fs.writeFileSync(localFile, JSON.stringify({ items }), 'utf8');
      const remoteFile = `/tmp/${fileName}`;

      try {
        console.log(`上传到 ${config.host}:${remoteFile} …`);
        runRemote(config, `cat > ${remoteFile}`, { input: fs.readFileSync(localFile) });

        const nodeCode = [
          'const fs=require("fs");',
          `const models=require("${REMOTE_CODE_ROOT}/src/models");`,
          `const payload=JSON.parse(fs.readFileSync("${remoteFile}","utf8"));`,
          '(async()=>{let updated=0;let skipped=0;const errors=[];',
          'for(const item of payload.items){',
          'const hook=await models.OutboundWebhook.findOne({where:{code:item.code}});',
          'if(!hook){skipped++;errors.push(item.code+" 在目标实例不存在");continue;}',
          'const wanted=[];',
          'for(const keyId of item.bound_integration_key_ids||[]){',
          'const key=await models.IntegrationKey.findByPk(keyId,{attributes:["key_id"]});',
          'if(key) wanted.push(keyId); else errors.push(item.code+" 缺少密钥 "+keyId);',
          '}',
          `if("${args.strategy}"==="skip"&&(hook.bound_integration_key_ids||[]).length){skipped++;continue;}`,
          'await hook.update({bound_integration_key_ids:wanted,key_header_name:item.key_header_name,key_auth_mode:item.key_auth_mode});updated++;',
          '}',
          'console.log("WEBHOOK_KEYS_RESULT "+JSON.stringify({updated,skipped,errors:errors.slice(0,20)}));',
          'await models.sequelize.close();',
          '})().catch((e)=>{console.error("WEBHOOK_KEYS_FAILED",e&&e.message?e.message:e);process.exit(1);});',
        ].join('');
        const remoteCmd = [
          `docker cp ${remoteFile} ${REMOTE_API_CONTAINER}:${remoteFile}`,
          `docker exec ${REMOTE_API_CONTAINER} node -e '${nodeCode}'`,
          `rm -f ${remoteFile}`,
          `docker exec ${REMOTE_API_CONTAINER} rm -f ${remoteFile}`,
        ].join(' && ');
        runRemote(config, remoteCmd);
        console.log('完成。刷新测试机的推送外部文档页即可看到标签。');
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
