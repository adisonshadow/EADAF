/**
 * 语义化路由清单 + 解析/白名单回归验证（node --import tsx src/ai/semanticRoutes.verify.ts）
 *
 * 覆盖（docs/TODOs/AIBase-语义化路由与AI决策跳转方案-v2.md 7.1）：
 * - path 全局唯一、以 / 开头；
 * - :param 与 params 声明一致；
 * - toAIChatSemanticRoutes 过滤 redirect、不泄漏实现细节、hiddenFromAI → hidden；
 * - resolveSemanticRoutePath：无参/参数化、缺参、多余参数、注入防护、类型校验；
 * - isAllowedNavigationTarget 白名单。
 */
import assert from 'node:assert/strict';
import {
  EADAF_SEMANTIC_ROUTES,
  toAIChatSemanticRoutes,
  isSemanticRedirect,
  type AppSemanticEntry,
  type AppSemanticRoute,
} from '../routes/semanticRegistry';
import { resolveSemanticRoutePath, isAllowedNavigationTarget } from './semanticRoutes';
import { appRouteMeta, buildMenuData } from '../routes/config';
import { EADAF_MENU, type MenuNode } from '../routes/menuTree';
import { ICON_DATA } from '../components/AppIcon/icons.generated';
import { pathAllowedWhenThreeMember } from '../utils/threeMember';
import { PAGE_ELEMENTS } from '../routes/routeElements';
import type { SemanticRoute } from '@eadaf/ai-base';

/* ----------------------------- 清单约束 ----------------------------- */

const seen = new Map<string, AppSemanticEntry>();
for (const entry of EADAF_SEMANTIC_ROUTES) {
  assert.ok(entry.path.startsWith('/'), `${entry.path} 应以 / 开头`);
  assert.ok(!seen.has(entry.path), `path 重复: ${entry.path}`);
  seen.set(entry.path, entry);
}

// :param 与 params 声明一致（双向）
for (const entry of EADAF_SEMANTIC_ROUTES) {
  if (isSemanticRedirect(entry)) continue;
  const placeholders = (entry.path.match(/:[a-zA-Z0-9_]+/g) ?? []).map((p) => p.slice(1));
  const declared = entry.params ? Object.keys(entry.params) : [];
  for (const name of placeholders) {
    assert.ok(declared.includes(name), `${entry.path} 占位符 :${name} 未在 params 声明`);
  }
  for (const name of declared) {
    assert.ok(placeholders.includes(name), `${entry.path} 声明了 ${name} 但模板无占位符`);
  }
}

/* ------------------------ toAIChatSemanticRoutes ------------------------ */

const semanticRoutes = toAIChatSemanticRoutes();
assert.ok(semanticRoutes.length > 0, 'AI 清单不应为空');
assert.ok(
  semanticRoutes.every((r) => r.path && r.title && r.description && r.domain),
  '每条 AI 条目须有 path/title/description/domain',
);
assert.ok(
  semanticRoutes.every((r) => !('pageKey' in r) && !('scopeGroup' in r) && !('mode' in r)),
  'AI 条目不应泄漏 pageKey/scopeGroup/mode 实现细节',
);
const redirectPaths = EADAF_SEMANTIC_ROUTES.filter(isSemanticRedirect).map((r) => r.path);
for (const p of redirectPaths) {
  assert.ok(
    !semanticRoutes.some((r) => r.path === p),
    `redirect ${p} 不应出现在 AI 清单`,
  );
}

/* ------------------------- resolveSemanticRoutePath ------------------------- */

// 无参路由
assert.equal(
  resolveSemanticRoutePath('/member_org/member', undefined, semanticRoutes),
  '/member_org/member',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member', {}, semanticRoutes),
  null,
  '无参路由传空对象应拒绝',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member', { a: '1' }, semanticRoutes),
  null,
  '无参路由传参数应拒绝',
);

// 参数化路由
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: 'u-42' }, semanticRoutes),
  '/member_org/member/u-42/edit',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: '你好' }, semanticRoutes),
  '/member_org/member/%E4%BD%A0%E5%A5%BD/edit',
  '非 ASCII 应 encodeURIComponent',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: 'a b' }, semanticRoutes),
  '/member_org/member/a%20b/edit',
  '空格应编码',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', {}, semanticRoutes),
  null,
  '缺参空对象应拒绝',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', undefined, semanticRoutes),
  null,
  '缺参 undefined 应拒绝',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: '1', x: '2' }, semanticRoutes),
  null,
  '多余参数应拒绝',
);

// 未知 / 已解析 URL 不是模板
assert.equal(resolveSemanticRoutePath('/nope', undefined, semanticRoutes), null);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/1/edit', undefined, semanticRoutes),
  null,
  '已解析 URL 不是模板',
);

// 注入防护
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: '../x' }, semanticRoutes),
  null,
  '路径穿越 .. 应拒绝',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: 'a//b' }, semanticRoutes),
  null,
  '// 应拒绝',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: 'http://evil.com' }, semanticRoutes),
  null,
  'http(s): 应拒绝',
);
assert.equal(
  resolveSemanticRoutePath('/member_org/member/:id/edit', { id: 'javascript:alert(1)' }, semanticRoutes),
  null,
  'javascript: 应拒绝',
);

// number 参数类型（构造自定义 routes 验证）
const numRoutes: SemanticRoute[] = [
  {
    path: '/x/:n/view',
    title: 'X',
    description: 'x',
    domain: 'x',
    params: { n: { type: 'number', description: '数字参数' } },
  },
];
assert.equal(resolveSemanticRoutePath('/x/:n/view', { n: 7 }, numRoutes), '/x/7/view');
assert.equal(resolveSemanticRoutePath('/x/:n/view', { n: '7' }, numRoutes), '/x/7/view');
assert.equal(resolveSemanticRoutePath('/x/:n/view', { n: 'abc' }, numRoutes), null);
assert.equal(resolveSemanticRoutePath('/x/:n/view', { n: 1.5 }, numRoutes), '/x/1.5/view');

/* -------------------------- isAllowedNavigationTarget -------------------------- */

assert.ok(isAllowedNavigationTarget('/member_org/member', semanticRoutes));
assert.ok(isAllowedNavigationTarget('/member_org/member/u-42/edit', semanticRoutes));
assert.ok(isAllowedNavigationTarget('/business_data/database/tables/tbl-1/schema', semanticRoutes));
assert.ok(isAllowedNavigationTarget('/ai_management/providers', semanticRoutes));
assert.ok(!isAllowedNavigationTarget('/xxx', semanticRoutes));
assert.ok(!isAllowedNavigationTarget('http://evil.com', semanticRoutes));
assert.ok(!isAllowedNavigationTarget('/member_org/member/../etc/edit', semanticRoutes));
assert.ok(!isAllowedNavigationTarget('/api_services/list/extra', semanticRoutes));

console.log('semanticRoutes 清单约束 + 解析 + 白名单 回归验证全部通过');

/* ------------------- buildAppRouteMeta 派生（菜单冒烟） ------------------- */

const metaByPath = new Map(appRouteMeta.map((m) => [m.path, m]));

// 关键 path 必须存在（对照现 index.tsx / config.ts 全量）
const CRITICAL_PATHS = [
  '/dashboard',
  '/member_org', '/member_org/member', '/member_org/member/:id/edit', '/member_org/organization',
  '/permissions', '/permissions/menu', '/permissions/button', '/permissions/api',
  '/service_provider', '/service_provider/:id/top-level-skill',
  '/file_storage', '/file_storage/buckets', '/file_storage/browser',
  '/business_data', '/business_data/model-design', '/business_data/model-design/relations-graph',
  '/business_data/materialization/execute', '/business_data/database-connections', '/business_data/database',
  '/business_data/database/tables/:entityId/schema', '/business_data/database/tables/:entityId/data',
  '/business_data/metrics', '/business_data/metrics/create', '/business_data/metrics/:id/edit',
  '/business_data/metrics/dashboard', '/business_data/data-standards', '/business_data/metadata',
  '/api_services', '/api_services/create', '/api_services/list', '/api_services/:id/edit',
  '/api_services/:id/test', '/api_services/exception-responses', '/api_services/outbound-webhooks',
  '/api_services/collection-pipelines', '/api_services/collection-pipelines/create',
  '/api_services/collection-pipelines/:id/edit', '/api_services/collection-pipelines/:id/test',
  '/app_deployment', '/app_deployment/app-data', '/app_deployment/platform-data',
  '/app_deployment/publish-platform', '/app_deployment/publish-app',
  '/ai_management', '/ai_management/providers', '/ai_management/models', '/ai_management/scopes',
  '/ai_management/tools', '/ai_management/skills', '/ai_management/chat-demo',
  '/ai_management/request-logs', '/system', '/system/operation-logs', '/system/health', '/system/settings',
  '/system/developer-secret', '/system/backup', '/account/center', '/account/sessions',
];
for (const p of CRITICAL_PATHS) {
  assert.ok(metaByPath.has(p), `appRouteMeta 缺少关键 path: ${p}`);
}

// 布局属性（菜单字段已迁到 routes/menuTree.ts，这里只验证布局标志）
assert.equal(metaByPath.get('/business_data/model-design')?.noContentPadding, true);
assert.equal(metaByPath.get('/business_data/metadata')?.noContentPadding, true);
assert.equal(metaByPath.get('/api_services/list')?.noContentPadding, true);
assert.equal(metaByPath.get('/api_services/:id/edit')?.noContentPadding, true);
assert.equal(metaByPath.get('/dashboard')?.name, '工作台');
assert.equal(metaByPath.get('/account/center')?.name, '个人中心');
assert.equal(metaByPath.get('/account/sessions')?.name, '登录设备');

// 菜单树（routes/menuTree.ts）：工作台 + 7 个一级，顺序固定
const menu = buildMenuData();
assert.deepEqual(menu.map((m) => m.key), ['home', 'data', 'api', 'app', 'files', 'ai', 'iam', 'ops']);
assert.deepEqual(
  menu.map((m) => m.name),
  ['工作台', '数据开发', 'API 与集成', '平台应用', '文件存储', 'AI 能力', '身份与权限', '系统运维'],
);
assert.equal(menu.find((m) => m.key === 'home')?.path, '/dashboard');
assert.equal(menu.find((m) => m.key === 'app')?.path, '/service_provider');

// 三员开启后，工作台对四种身份都可进（否则登录默认落地页会撞上 403）
assert.equal(pathAllowedWhenThreeMember('/dashboard', true, 'auditor'), true);
assert.equal(pathAllowedWhenThreeMember('/dashboard', true, 'security_admin'), true);
assert.equal(pathAllowedWhenThreeMember('/dashboard', true, 'system_admin'), true);
assert.equal(pathAllowedWhenThreeMember('/member_org/member', true, 'auditor'), false);

const childPaths = (key: string) =>
  (menu.find((m) => m.key === key)?.children ?? []).map((c) => c.path);

assert.deepEqual(childPaths('data'), [
  '/business_data/model-design',
  '/business_data/database-connections',
  '/business_data/materialization/execute',
  '/business_data/database',
  '/business_data/metrics',
]);
assert.deepEqual(childPaths('api'), [
  '/api_services/list',
  '/api_services/collection-pipelines',
  '/api_services/outbound-webhooks',
  '/api_services/hooks',
]);
assert.deepEqual(childPaths('files'), ['/file_storage/buckets', '/file_storage/browser']);
assert.deepEqual(childPaths('ai'), [
  '/ai_management/providers',
  '/ai_management/models',
  '/ai_management/tools',
  '/ai_management/skills',
  '/ai_management/request-logs',
  '/ai_management/chat-demo',
]);
assert.deepEqual(childPaths('iam'), [
  '/member_org/member',
  '/member_org/organization',
  '/member_org/role',
  '/permissions/menu',
  '/permissions/button',
  '/permissions/api',
]);
assert.deepEqual(childPaths('ops'), [
  '/system/settings',
  '/system/developer-secret',
  '/system/integration-key',
  '/app_deployment/platform-data',
  '/app_deployment/app-data',
  '/app_deployment/publish-platform',
  '/app_deployment/publish-app',
  '/system/backup',
  '/system/operation-logs',
  '/system/health',
]);

// metadata 开启 → 数据标准 / 元数据追加到末尾
const withMeta = buildMenuData({ metadataEnabled: true } as Parameters<typeof buildMenuData>[0]);
assert.deepEqual(
  (withMeta.find((m) => m.key === 'data')?.children ?? []).map((c) => c.path),
  [
    '/business_data/model-design',
    '/business_data/database-connections',
    '/business_data/materialization/execute',
    '/business_data/database',
    '/business_data/metrics',
    '/business_data/data-standards',
    '/business_data/metadata',
  ],
);

// 打包两项：devMode 开关目前注释掉，默认也出现（顺序固定在导出/导入之后）
const withDev = buildMenuData({ devMode: true } as Parameters<typeof buildMenuData>[0]);
assert.deepEqual(
  (withDev.find((m) => m.key === 'ops')?.children ?? [])
    .filter((c) => String(c.path).startsWith('/app_deployment/publish-'))
    .map((c) => c.path),
  ['/app_deployment/publish-platform', '/app_deployment/publish-app'],
);

// 系统运维 › 平台数据导出/导入 · 应用数据导出/导入 · 平台打包 · 应用打包：顺序固定，且四项都带图标
assert.deepEqual(
  (withDev.find((m) => m.key === 'ops')?.children ?? [])
    .filter((c) => String(c.path).startsWith('/app_deployment/'))
    .map((c) => [c.path, c.icon]),
  [
    ['/app_deployment/platform-data', 'hugeicons:database'],
    ['/app_deployment/app-data', 'hugeicons:database-01'],
    ['/app_deployment/publish-platform', 'stash:pack'],
    ['/app_deployment/publish-app', 'uix-sharp:case-pack'],
  ],
);

// 菜单图标必须都在 AppIcon/icons.json 的收录范围内（漏收录线上会渲染成空白）
const missingMenuIcons: string[] = [];
(function walkMenuIcons(nodes: MenuNode[]) {
  for (const node of nodes) {
    if (node.icon && !(node.icon in ICON_DATA)) missingMenuIcons.push(`${node.key}: ${node.icon}`);
    if (node.children?.length) walkMenuIcons(node.children);
  }
})(EADAF_MENU);
assert.deepEqual(
  missingMenuIcons,
  [],
  `菜单图标未收录，改 frontend/src/components/AppIcon/icons.json 后跑 pnpm icons:sync：${missingMenuIcons.join(', ')}`,
);

// 三员开启：审计员只看到「工作台」「系统运维（日志/健康）」和「三员（审计）」，不再落到 403
const auditorMenu = buildMenuData({ threeMemberEnabled: true } as Parameters<typeof buildMenuData>[0], undefined, {
  threeMemberEnabled: true,
  threeMemberRole: 'auditor',
});
assert.deepEqual(auditorMenu.map((m) => m.key), ['home', 'ops', 'three']);
assert.deepEqual(
  (auditorMenu.find((m) => m.key === 'ops')?.children ?? []).map((c) => c.path),
  ['/system/operation-logs', '/system/health'],
);
assert.deepEqual(
  (auditorMenu.find((m) => m.key === 'three')?.children ?? []).map((c) => c.path),
  ['/three_member/audit'],
);

// 三员开启：系统管理员只剩「数据开发 → 数据库连接」这一个业务入口
const systemAdminMenu = buildMenuData({ threeMemberEnabled: true } as Parameters<typeof buildMenuData>[0], undefined, {
  threeMemberEnabled: true,
  threeMemberRole: 'system_admin',
});
assert.deepEqual(
  (systemAdminMenu.find((m) => m.key === 'data')?.children ?? []).map((c) => c.path),
  ['/business_data/database-connections'],
);

// 访问限制：业务数据组被限制到角色 r1 时，r2 看不到整组
const restrictedMenu = buildMenuData(
  {},
  [
    {
      code: 'business_data:manage',
      access_restriction: { mode: 'role', roleIds: ['r1'] },
    },
  ] as Parameters<typeof buildMenuData>[1],
  { roleIds: ['r2'] },
);
assert.equal(restrictedMenu.some((m) => m.key === 'data'), false);

console.log('buildAppRouteMeta + 菜单树派生冒烟通过');

/* ---------------- 业务路由派生（P4c） ---------------- */

// pageKey → PAGE_ELEMENTS 映射完整性（工厂页必须有 mode）。
// 注：buildBusinessRoutes 的路由树在 tsc build + 运行时冒烟验证。
for (const entry of EADAF_SEMANTIC_ROUTES) {
  if (isSemanticRedirect(entry)) continue;
  const factory = PAGE_ELEMENTS[entry.pageKey];
  assert.ok(factory, `pageKey 缺少 PAGE_ELEMENTS 映射: ${entry.pageKey} (${entry.path})`);
  if (typeof factory === 'function') {
    assert.ok(entry.mode, `${entry.path} 需要 mode（pageKey: ${entry.pageKey}）`);
  }
}
// 语义清单条目与 PAGE_ELEMENTS 键无悬空（多余映射无害但提示清理）
const usedPageKeys = new Set(
  EADAF_SEMANTIC_ROUTES.filter((e): e is AppSemanticRoute => !isSemanticRedirect(e)).map(
    (e) => e.pageKey,
  ),
);
const extraPageKeys = Object.keys(PAGE_ELEMENTS).filter((k) => !usedPageKeys.has(k));
assert.deepEqual(extraPageKeys, [], `PAGE_ELEMENTS 存在未使用映射: ${extraPageKeys.join(', ')}`);

console.log('业务路由派生（pageKey ↔ element 映射）冒烟通过');
