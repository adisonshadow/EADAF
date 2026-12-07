function encodeRoutePathSegments(routePath: string): string {
  return routePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** 应用公开 API 文档页路径（站内路由） */
export function buildApplicationApiDocsPath(applicationKey: string, routePath?: string): string {
  const key = String(applicationKey || '').trim();
  if (!key) return '';
  const base = `/public/applications/${encodeURIComponent(key)}/api-docs`;
  const path = String(routePath || '').trim();
  if (!path) return base;
  return `${base}/${encodeRoutePathSegments(path)}`;
}

/** 应用公开 API 文档页完整 URL（供第三方开发人员查看可访问 API） */
export function buildApplicationApiDocsUrl(applicationKey: string, routePath?: string): string {
  const key = String(applicationKey || '').trim();
  if (!key || typeof window === 'undefined') return '';
  return `${window.location.origin}${buildApplicationApiDocsPath(key, routePath)}`;
}

/** 应用异常响应文档页路径（站内路由，所有 API 共享） */
export function buildExceptionResponsesDocsPath(applicationKey: string): string {
  const key = String(applicationKey || '').trim();
  if (!key) return '';
  return `/public/applications/${encodeURIComponent(key)}/api-docs/exception-responses`;
}

/** 应用公开文档页「推送外部」分类的路径（旧名叫提交外部 API，URL 保持不变） */
export function buildOutboundWebhooksDocsPath(applicationKey: string): string {
  return buildApiDocsTabPath(applicationKey, 'external');
}

/** 应用 API Skill 文档页路径（站内路由，EADAF API 调用约定） */
export function buildApiSkillDocsPath(applicationKey: string): string {
  const key = String(applicationKey || '').trim();
  if (!key) return '';
  return `/public/applications/${encodeURIComponent(key)}/api-docs/api-skill`;
}

/** 应用 API Skill 原始 Markdown URL（供 AI / 工具拉取） */
export function buildApiSkillMarkdownUrl(applicationKey: string): string {
  const key = String(applicationKey || '').trim();
  if (!key || typeof window === 'undefined') return '';
  return `${window.location.origin}/api/v1/applications-public/${encodeURIComponent(key)}/api-skill.md`;
}

/* ------------------------- 分类（Segmented）与 URL 联动 ------------------------- */

/**
 * 公开 API 文档页的四个 API 分类，与页面上的 Segmented 一一对应。
 *
 * 每个分类都有可直达的 URL，便于分享 / 刷新后仍停在同一个分类：
 * - business：`/api-docs`（选中项本身就是 `/api-docs/<routePath>`，不另占保留段）
 * - builtin：`/api-docs/builtin-apis`
 * - ingest：`/api-docs/collection-apis`
 * - external：`/api-docs/outbound-webhooks`（历史 URL，保持不变）
 */
export type ApiDocsTab = 'business' | 'builtin' | 'ingest' | 'external';

const API_DOCS_TAB_SEGMENT: Record<Exclude<ApiDocsTab, 'business'>, string> = {
  builtin: 'builtin-apis',
  ingest: 'collection-apis',
  external: 'outbound-webhooks',
};

/** URL 段 → 分类。保留历史/简称别名，避免旧链接失效 */
const API_DOCS_TAB_BY_SEGMENT: Record<string, ApiDocsTab> = {
  'builtin-apis': 'builtin',
  builtin: 'builtin',
  'collection-apis': 'ingest',
  'ingest-apis': 'ingest',
  ingest: 'ingest',
  'outbound-webhooks': 'external',
  outbound: 'external',
};

/**
 * 某个分类的文档页路径。
 * 业务 API 回落到 `/api-docs[/<routePath>]`，其余分类挂在各自的保留段下。
 */
export function buildApiDocsTabPath(
  applicationKey: string,
  tab: ApiDocsTab,
  routePath?: string,
): string {
  const base = buildApplicationApiDocsPath(applicationKey);
  if (!base) return '';
  if (tab === 'business') return buildApplicationApiDocsPath(applicationKey, routePath);
  return `${base}/${API_DOCS_TAB_SEGMENT[tab]}`;
}

/**
 * 从公开文档页 URL 判断当前选中的分类。
 * 未带分类段时返回 undefined —— 由页面自行决定默认分类（例如业务 API 为空时落到内置 API）。
 */
export function parseApiDocsTabFromPathname(
  pathname: string,
  applicationKey: string,
): ApiDocsTab | undefined {
  const rest = parseApiDocsRoutePathFromPathname(pathname, applicationKey);
  if (!rest) return undefined;
  const head = rest.split('/')[0]?.trim().toLowerCase();
  return head ? API_DOCS_TAB_BY_SEGMENT[head] : undefined;
}

/** 从公开文档页 URL 解析 route_path（如 equipment/EquipmentUpdate） */
export function parseApiDocsRoutePathFromPathname(pathname: string, applicationKey: string): string | undefined {
  const key = encodeURIComponent(String(applicationKey || '').trim());
  const prefix = `/public/applications/${key}/api-docs/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const rest = pathname.slice(prefix.length);
  if (!rest) return undefined;
  return rest
    .split('/')
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment))
    .join('/');
}
