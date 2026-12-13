/** 指标页面路径构造：scope 是列表/看板的业务域过滤，跟着 URL 走，没有 scope 即全部 */

const METRICS_BASE = '/business_data/metrics';

function withScope(path: string, scope?: string) {
  return scope ? `${path}?scope=${encodeURIComponent(scope)}` : path;
}

/** 指标管理（列表） */
export function buildMetricsListPath(scope?: string) {
  return withScope(METRICS_BASE, scope);
}

/** 指标看板 */
export function buildMetricsDashboardPath(scope?: string) {
  return withScope(`${METRICS_BASE}/dashboard`, scope);
}
