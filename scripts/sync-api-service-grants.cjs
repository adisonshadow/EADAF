#!/usr/bin/env node
/**
 * 把本地 API 服务的「允许的第三方应用」授权（grant_type=integration_key）同步到测试机。
 *
 * 应用包导入现在会保留这类授权，但**旧版本导入过的包**已经把授权丢掉了；
 * 这个脚本用于补历史数据：按「服务 code + 密钥 key_id」在目标实例幂等 upsert。
 *
 * 前置：目标实例已有对应服务（应用包已导入）和对应密钥（sync-integration-keys.cjs 或平台包）。
 *
 * 用法（仓库根目录）：
 *   node scripts/sync-api-service-grants.cjs --dry-run
 *   node scripts/sync-api-service-grants.cjs
 *   node scripts/sync-api-service-grants.cjs --app NLAPP
 *   node scripts/sync-api-service-grants.cjs --strategy skip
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
  console.log(`用法: node scripts/sync-api-service-grants.cjs [--dry-run] [--app <applicationCode>] [--strategy overwrite|skip]

把本地 API 服务的「允许的第三方应用」授权按「服务 code + 密钥 key_id」同步到测试机。`);
}

async function loadLocalGrants({ app }) {
  const models = require('../backend/src/models');

  const allServices = await models.BizdataApiService.findAll({
    attributes: ['id', 'code'],
    raw: true,
  });
  const services = app
    ? allServices.filter((service) => String(service.code || '').startsWith(`${app}:`))
    : allServices;
  if (!services.length) {
    await models.sequelize.close();
    return [];
  }
  const serviceById = new Map(services.map((service) => [String(service.id), service]));
  const allPermissions = await models.BizdataApiServicePermission.findAll({
    where: { grant_type: 'integration_key' },
    attributes: ['api_service_id', 'grant_id', 'actions'],
    raw: true,
  });
  const permissions = allPermissions.filter((row) => serviceById.has(String(row.api_service_id)));
  const keyIds = [...new Set(permissions.map((row) => String(row.grant_id)))];
  const keys = keyIds.length
    ? await models.IntegrationKey.findAll({
      where: { key_id: keyIds },
      attributes: ['key_id', 'code', 'name'],
      raw: true,
    })
    : [];
  const keyById = new Map(keys.map((key) => [String(key.key_id), key]));

  const grants = [];
  for (const row of permissions) {
    const service = serviceById.get(String(row.api_service_id));
    const key = keyById.get(String(row.grant_id));
    if (!service) continue;
    grants.push({
      service_code: service.code,
      key_id: String(row.grant_id),
      key_code: key?.code || null,
      key_name: key?.name || null,
      actions: Array.isArray(row.actions) && row.actions.length ? row.actions : ['invoke'],
    });
  }
  await models.sequelize.close();
  return grants;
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

  loadLocalGrants({ app: args.app })
    .then((grants) => {
      if (!grants.length) {
        console.log('本地没有需要同步的第三方应用授权。');
        return;
      }
      console.log(`本地待同步 ${grants.length} 条第三方应用授权：`);
      grants.forEach((grant) => {
        console.log(`  - ${grant.service_code} → ${grant.key_name || grant.key_code || grant.key_id}`);
      });
      if (args.dryRun) {
        console.log('--dry-run：未连接测试机，未写入任何数据。');
        return;
      }

      const fileName = `eadaf-grants-${Date.now()}.json`;
      const localFile = path.join(os.tmpdir(), fileName);
      fs.writeFileSync(localFile, JSON.stringify({ grants }), 'utf8');
      const remoteFile = `/tmp/${fileName}`;

      try {
        console.log(`上传到 ${config.host}:${remoteFile} …`);
        runRemote(config, `cat > ${remoteFile}`, { input: fs.readFileSync(localFile) });

        const nodeCode = [
          'const fs=require("fs");',
          `const models=require("${REMOTE_CODE_ROOT}/src/models");`,
          `const payload=JSON.parse(fs.readFileSync("${remoteFile}","utf8"));`,
          '(async()=>{let created=0;let updated=0;let skipped=0;const errors=[];',
          'for(const g of payload.grants){',
          'const svc=await models.BizdataApiService.findOne({where:{code:g.service_code},attributes:["id"]});',
          'if(!svc){skipped++;errors.push(g.service_code+" 在目标实例不存在");continue;}',
          'const key=await models.IntegrationKey.findByPk(g.key_id,{attributes:["key_id"]});',
          'if(!key){skipped++;errors.push("缺少密钥 "+g.key_id);continue;}',
          'const found=await models.BizdataApiServicePermission.findOne({where:{api_service_id:svc.id,grant_type:"integration_key",grant_id:g.key_id}});',
          `if(found){if("${args.strategy}"==="overwrite"){await found.update({actions:g.actions||["invoke"]});updated++;}else skipped++;}`,
          'else{await models.BizdataApiServicePermission.create({api_service_id:svc.id,grant_type:"integration_key",grant_id:g.key_id,actions:g.actions||["invoke"]});created++;}',
          '}',
          'console.log("GRANTS_RESULT "+JSON.stringify({created,updated,skipped,errors:errors.slice(0,20)}));',
          'await models.sequelize.close();',
          '})().catch((e)=>{console.error("GRANTS_FAILED",e&&e.message?e.message:e);process.exit(1);});',
        ].join('');
        const remoteCmd = [
          `docker cp ${remoteFile} ${REMOTE_API_CONTAINER}:${remoteFile}`,
          `docker exec ${REMOTE_API_CONTAINER} node -e '${nodeCode}'`,
          `rm -f ${remoteFile}`,
          `docker exec ${REMOTE_API_CONTAINER} rm -f ${remoteFile}`,
        ].join(' && ');
        runRemote(config, remoteCmd);
        console.log('完成。刷新测试机的 API 文档页即可看到第三方标签。');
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
