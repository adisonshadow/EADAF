/**
 * 路由 UI 补充表 —— 只放"布局"信息，不放菜单信息。
 *
 * 菜单的分组 / 标签 / 图标 / 顺序 / 可见性在 `routes/menuTree.ts`；
 * 本表只补充：无内边距、全屏、隐藏顶栏/侧栏等布局差异。
 * 页面语义来自 `semanticRegistry.ts`，这里不再重复写 name（页面标题统一由语义清单 title 派生）。
 */

export interface AppRouteMeta {
  path: string;
  /** 页面标题（语义清单 title；个人中心等手写路由在这里给） */
  name?: string;
  /** 隐藏整块导航（预留：全屏编辑页） */
  hideMenu?: boolean;
  /** 不套管理台布局 */
  layout?: false;
  /** 主内容区无内边距（用于全屏编辑类页面） */
  noContentPadding?: boolean;
  redirect?: string;
}

/** path → 布局补充；未列出的走默认 */
export const ROUTE_UI_BY_PATH: Record<string, Partial<AppRouteMeta>> = {
  /* 业务数据：图形化 / 分栏页面，内容区不需要内边距 */
  '/business_data/model-design': { noContentPadding: true },
  '/business_data/model-design/relations-graph': { noContentPadding: true },
  '/business_data/materialization/execute': { noContentPadding: true },
  '/business_data/metrics': { noContentPadding: true },
  '/business_data/metrics/dashboard': { noContentPadding: true },
  '/business_data/metadata': { noContentPadding: true },
  '/business_data/database': { noContentPadding: true },

  /* API 服务：列表 / 编辑 / 测试都是分栏或全屏工作区 */
  '/api_services/list': { noContentPadding: true },
  '/api_services/create': { noContentPadding: true },
  '/api_services/collection-pipelines': { noContentPadding: true },
  '/api_services/outbound-webhooks/create': { noContentPadding: true },
  '/api_services/outbound-webhooks/:id/edit': { noContentPadding: true },
  '/api_services/outbound-webhooks/:id/test': { noContentPadding: true },
  '/api_services/hooks/create': { noContentPadding: true },
  '/api_services/hooks/:id/edit': { noContentPadding: true },
  '/api_services/hooks/:id/runs': { noContentPadding: true },
  '/api_services/collection-pipelines/create': { noContentPadding: true },
  '/api_services/collection-pipelines/:id/edit': { noContentPadding: true },
  '/api_services/collection-pipelines/:id/test': { noContentPadding: true },
  '/api_services/:id/edit': { noContentPadding: true },
  '/api_services/:id/test': { noContentPadding: true },
};

/**
 * 不进语义清单的手写路由元数据（个人中心等）。
 * 走主布局，但不进主导航。
 */
export const EXTRA_ROUTE_META: AppRouteMeta[] = [
  { path: '/dashboard', name: '工作台' },
  { path: '/account/center', name: '个人中心' },
  { path: '/account/sessions', name: '登录设备' },
];
