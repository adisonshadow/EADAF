#!/usr/bin/env node
/**
 * 生成「奈丽运营 AI Scope + 业务 Skill」的 SQL 迁移（幂等，无固定 UUID）。
 *
 * 产物：backend/scripts/migrate-nlapp-ops-ai-scope.sql
 * 内容：
 *   1) aibase.scopes   新建/更新 nlapp-ops
 *   2) aibase.tools    在该 scope 下建一个 http_request 工具（handler 复用内置实现；按 slug 幂等）
 *   3) aibase.skills   upsert nlapp-ops-business-api（正文来自 docs/app-api-skill/NLAPPOPS.skill.md）
 *   4) aibase.skill_tools / skill_applications  按 slug 解析 id 后绑定工具与 NLAPPOPS 应用
 *
 * 为什么不用固定 UUID：aibase 里已有种子数据用过 6666… 段，写死 id 会撞主键。
 *
 * 用法：
 *   node backend/scripts/migrate-nlapp-ops-ai-scope.js                    # 只生成 SQL
 *   node backend/scripts/migrate-nlapp-ops-ai-scope.js --apply            # 本地执行（docker cp + psql -f）
 *   node backend/scripts/migrate-nlapp-ops-ai-scope.js --apply --remote   # 测试机执行（ssh + docker cp）
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const SKILL_MD = path.join(REPO_ROOT, 'docs/app-api-skill/NLAPPOPS.skill.md');
const OUT_SQL = path.join(REPO_ROOT, 'backend/scripts/migrate-nlapp-ops-ai-scope.sql');

const SCOPE_SLUG = 'nlapp-ops';
const TOOL_SLUG = 'nlapp-http-request';
const TOOL_FUNCTION = 'nlapp_http_request';
const SKILL_SLUG = 'nlapp-ops-business-api';
const APP_CODE = 'NLAPPOPS';

function buildSql(markdown) {
  const tag = '$nlapp_skill$';
  if (markdown.includes(tag)) throw new Error('markdown 里不能包含 dollar-quote 标记');
  return `-- 奈丽运营 AI Scope + 业务 Skill（由 backend/scripts/migrate-nlapp-ops-ai-scope.js 生成，勿手改）
-- 幂等：可重复执行（全部按 slug 解析，不写死 UUID）；只动 aibase 的 scope/tool/skill 与绑定关系。
\\set ON_ERROR_STOP on
BEGIN;

-- 1) Scope
INSERT INTO aibase.scopes (id, name, slug, description, is_active, created_at, updated_at)
VALUES (gen_random_uuid(), '奈丽运营', '${SCOPE_SLUG}',
        '奈丽运营管理平台的业务问答助手：只读查询 NLAPP 业务数据（用户/订单/款式/卡券/积分/活动/十指档案）',
        true, now(), now())
ON CONFLICT (slug) DO UPDATE
   SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true, updated_at = now();

-- 2) http_request 工具（handler 复用平台内置实现；function_name/slug 全局唯一，故加 nlapp 前缀）
INSERT INTO aibase.tools (id, scope_id, name, slug, function_name, description, execution_type,
                          parameters_schema, server_config, is_active, created_at, updated_at)
VALUES (gen_random_uuid(),
        (SELECT id FROM aibase.scopes WHERE slug = '${SCOPE_SLUG}'),
        '业务数据查询（HTTP）', '${TOOL_SLUG}', '${TOOL_FUNCTION}',
        '按业务 API 手册调用 EADAF 数据接口（类 curl）。相对路径会自动指向当前平台并带当前登录用户身份；运营助手只做只读查询。',
        'server_builtin',
        '{"type":"object","required":["url"],"properties":{"url":{"type":"string","description":"相对路径，如 /api/v1/data/NLAPP/trade/OrderFind?limit=5"},"method":{"enum":["GET","POST","PUT","PATCH","DELETE","HEAD"],"type":"string","description":"HTTP 方法，默认 GET"},"body":{"description":"请求体：对象会 JSON 序列化；字符串原样发送"},"headers":{"type":"object","additionalProperties":{"type":"string"}},"timeoutMs":{"type":"integer","description":"超时毫秒，默认 15000，最大 60000"}}}'::jsonb,
        '{"handler":"http_request"}'::jsonb, true, now(), now())
ON CONFLICT (slug) DO UPDATE
   SET name = EXCLUDED.name, description = EXCLUDED.description,
       parameters_schema = EXCLUDED.parameters_schema, server_config = EXCLUDED.server_config,
       scope_id = EXCLUDED.scope_id, is_active = true, updated_at = now();

-- 3) Skill
INSERT INTO aibase.skills (id, scope_id, name, slug, description, content_markdown, is_active,
                           is_global, is_dedicated, completion_strategy, created_at, updated_at)
VALUES (gen_random_uuid(),
        (SELECT id FROM aibase.scopes WHERE slug = '${SCOPE_SLUG}'),
        '奈丽运营业务数据查询', '${SKILL_SLUG}',
        '奈丽运营平台的只读业务 API 手册：用户/十指档案/订单/支付/生产/售后/款式/卡券/积分/活动等接口与口径',
        ${tag}${markdown}${tag}, true, false, true, '{"terminationStrictness":"off"}'::jsonb, now(), now())
ON CONFLICT (slug) DO UPDATE
   SET name = EXCLUDED.name, description = EXCLUDED.description, content_markdown = EXCLUDED.content_markdown,
       scope_id = EXCLUDED.scope_id, is_active = true, updated_at = now();

-- 4) Skill ↔ Tool
INSERT INTO aibase.skill_tools (id, skill_id, tool_id, sort_order)
SELECT gen_random_uuid(), s.id, t.id, 0
FROM aibase.skills s, aibase.tools t
WHERE s.slug = '${SKILL_SLUG}' AND t.slug = '${TOOL_SLUG}'
  AND NOT EXISTS (SELECT 1 FROM aibase.skill_tools st WHERE st.skill_id = s.id AND st.tool_id = t.id);

-- 5) Skill ↔ 应用（按应用 code 自动解析 application_id，本地/测试机通用）
INSERT INTO aibase.skill_applications (id, skill_id, application_id, created_at)
SELECT gen_random_uuid(), s.id, a.application_id, now()
FROM aibase.skills s, eadaf.applications a
WHERE s.slug = '${SKILL_SLUG}' AND a.code = '${APP_CODE}'
  AND NOT EXISTS (SELECT 1 FROM aibase.skill_applications sa WHERE sa.skill_id = s.id AND sa.application_id = a.application_id);

COMMIT;

-- 自检
SELECT sc.slug AS scope, t.slug AS tool, s.slug AS skill,
       (SELECT count(*) FROM aibase.skill_tools st WHERE st.skill_id = s.id) AS tool_links,
       (SELECT count(*) FROM aibase.skill_applications sa WHERE sa.skill_id = s.id) AS app_links
FROM aibase.skills s
JOIN aibase.scopes sc ON sc.id = s.scope_id
LEFT JOIN aibase.tools t ON t.scope_id = sc.id AND t.slug = '${TOOL_SLUG}'
WHERE s.slug = '${SKILL_SLUG}';
`;
}

function main() {
  const markdown = fs.readFileSync(SKILL_MD, 'utf8');
  const sql = buildSql(markdown);
  fs.writeFileSync(OUT_SQL, sql, 'utf8');
  console.log(`✓ 写出 ${path.relative(REPO_ROOT, OUT_SQL)}`);
  console.log(`  skill 正文 ${markdown.length} 字符；scope=${SCOPE_SLUG} tool=${TOOL_SLUG} skill=${SKILL_SLUG}`);

  if (!process.argv.includes('--apply')) return;

  const remote = process.argv.includes('--remote');
  const runner = remote
    ? ['wsl', '-e', 'bash', '-lc',
       `scp -o BatchMode=yes /mnt/d/DEV/EADAF/backend/scripts/migrate-nlapp-ops-ai-scope.sql root@8.153.12.64:/tmp/ && ssh -o BatchMode=yes root@8.153.12.64 'docker cp /tmp/migrate-nlapp-ops-ai-scope.sql EADAF-postgres:/tmp/m.sql && docker exec -e PGPASSWORD=$(grep -E "^POSTGRES_PASSWORD=" /opt/eadaf/eadaf-runtime/.env | tail -1 | cut -d= -f2-) EADAF-postgres psql -U my_name -d eadaf_db -f /tmp/m.sql'`]
    : ['docker', ['cp', OUT_SQL, 'EADAF-dev-postgres:/tmp/m.sql']];

  if (remote) {
    execFileSync(runner[0], runner.slice(1), { stdio: 'inherit' });
    return;
  }
  execFileSync(runner[0], runner[1], { stdio: 'inherit' });
  const pw = process.env.POSTGRES_PASSWORD || '123456';
  execFileSync('docker', ['exec', '-e', `PGPASSWORD=${pw}`, 'EADAF-dev-postgres', 'psql', '-U', 'my_name', '-d', 'eadaf_db', '-f', '/tmp/m.sql'], { stdio: 'inherit' });
}

main();
