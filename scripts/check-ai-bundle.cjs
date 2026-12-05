'use strict';

/**
 * scripts/check-ai-bundle.cjs
 *
 * 守住一条架构约束：**不需要 AI 的页面不能加载 AIBase**。
 *
 * `@eadaf/ai-base` 只允许出现在 AI 路由分支（`src/ai/AIHost.tsx` 及其下游）的
 * 懒加载 chunk 里。以前是"全局挂 Provider + 用 hidden 隐藏"，结果登录页、公开 API
 * 文档页照样下载整包 AIBase，还出现"先加载再隐藏"的闪烁。
 *
 * 做法：读 `frontend/dist/assets/*.js.map` 找含 `ai-base` 源码的 chunk，再从
 * 「入口 + 非 AI 页面」出发沿静态 `from"./x.js"` 做可达性分析；只要可达就报错。
 *
 * 用法：
 *   pnpm --filter ./frontend build
 *   node scripts/check-ai-bundle.cjs
 */

const fs = require('node:fs');
const path = require('node:path');

const ASSETS = path.join('frontend', 'dist', 'assets');
const NON_AI_CHUNK = /^(Auth|Logout|ResetPSWD|center|sessions|ApiSkillPage|PublicApiCatalog|ExceptionResponsesPage|OutboundWebhooksPage)-/;
/**
 * 按源码路径认领的「非 AI 页」chunk。
 * 不按文件名加进 NON_AI_CHUNK：`pages/Dashboard/index.tsx`（工作台）和
 * `pages/BusinessData/Metrics/Dashboard.tsx`（指标看板，AI 页）都会输出成 `Dashboard-*`，
 * 按名字匹配会把 AI 页误当成非 AI 根节点，等于漏检。
 */
const NON_AI_SOURCE = [
  'src/pages/Dashboard/index.tsx',
];

function fail(message) {
  process.stderr.write(`[ERR] ${message}\n`);
  process.exitCode = 1;
}

if (!fs.existsSync(ASSETS)) {
  fail(`找不到 ${ASSETS}，先执行 pnpm --filter ./frontend build`);
  process.exit();
}

const maps = fs.readdirSync(ASSETS).filter((f) => f.endsWith('.js.map'));
const chunks = fs.readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
const html = fs.readFileSync(path.join('frontend', 'dist', 'index.html'), 'utf8');
const entry = (html.match(/assets\/([A-Za-z0-9._-]+\.js)/) || [])[1];

function sourcesOf(chunkName) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ASSETS, `${chunkName}.js.map`), 'utf8')).sources || [];
  } catch {
    return [];
  }
}

const aiChunks = maps
  .map((f) => path.basename(f, '.js.map'))
  .filter((name) => sourcesOf(name).some((s) => s.includes('ai-base')));

if (aiChunks.length === 0) {
  fail('没找到含 ai-base 的 chunk：AIBase 可能又被打进入口，检查路由是否静态引入了 @eadaf/ai-base');
  process.exit();
}

const nonAiChunks = chunks.filter((f) => {
  if (NON_AI_CHUNK.test(f)) return true;
  return sourcesOf(f).some((source) => NON_AI_SOURCE.some((needle) => source.endsWith(needle)));
});
const roots = [entry, ...nonAiChunks].filter(Boolean);

function staticDeps(file) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(ASSETS, file), 'utf8');
  } catch {
    return [];
  }
  const deps = new Set();
  for (const m of text.matchAll(/from"\.\/([A-Za-z0-9._-]+\.js)"/g)) deps.add(m[1]);
  return [...deps];
}

const seen = new Set();
const queue = [...roots];
while (queue.length) {
  const file = queue.shift();
  if (seen.has(file)) continue;
  seen.add(file);
  for (const dep of staticDeps(file)) if (!seen.has(dep)) queue.push(dep);
}

const leaked = aiChunks.filter((c) => seen.has(c));
if (leaked.length) {
  fail(
    `非 AI 页面静态依赖了 AIBase chunk：${leaked.join(', ')}。\n` +
      '      入口/登录/公开文档/个人中心都不能 import @eadaf/ai-base；' +
      'AI 相关的 Provider 与组件放到 src/ai/ 下并只在 AI 路由分支懒加载。',
  );
} else {
  process.stdout.write(
    `[OK] AIBase 与 ${roots.length} 个非 AI 入口 chunk（${seen.size} 个可达 chunk）无关\n`,
  );
}
