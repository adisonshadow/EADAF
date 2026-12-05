import { getUserHabit, setUserHabit } from './userHabit';

/**
 * 最近访问页面（仅浏览器本地，按用户隔离）。
 *
 * 用途：登录落地页是工作台，用户回到上次做事的地方不应该靠翻菜单。
 * 只记录“能被菜单/语义清单命名”的业务页；登录、公开文档、个人中心等不进历史。
 */
export type RecentVisit = {
  path: string;
  title: string;
  /** 毫秒时间戳，用于排序与展示 */
  at: number;
};

const MAX_VISITS = 8;

/** 这些前缀不是“去处”：登录流、公开文档、个人中心、错误页、工作台自身 */
const SKIP_PREFIXES = [
  '/auth',
  '/oauth',
  '/public',
  '/account',
  '/no-access',
  '/dashboard',
  '/401',
  '/403',
  '/404',
  '/500',
];

function storageKey(userId?: string | null) {
  return `recentVisits.v1.${userId || 'anonymous'}`;
}

export function shouldRecordVisit(pathname: string): boolean {
  if (!pathname || !pathname.startsWith('/')) return false;
  return !SKIP_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function readRecentVisits(userId?: string | null): RecentVisit[] {
  const raw = getUserHabit<unknown>(storageKey(userId), []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is RecentVisit => {
      if (!item || typeof item !== 'object') return false;
      const visit = item as Partial<RecentVisit>;
      return Boolean(visit.path && visit.title) && typeof visit.at === 'number';
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_VISITS);
}

/** 记录一次访问：同路径去重后置顶，最多保留 MAX_VISITS 条 */
export function recordRecentVisit(
  userId: string | null | undefined,
  pathname: string,
  title: string,
): void {
  if (!shouldRecordVisit(pathname) || !title) return;
  const current = readRecentVisits(userId);
  const next: RecentVisit[] = [
    { path: pathname, title, at: Date.now() },
    ...current.filter((visit) => visit.path !== pathname),
  ].slice(0, MAX_VISITS);
  setUserHabit(storageKey(userId), next);
}

export function clearRecentVisits(userId?: string | null): void {
  setUserHabit(storageKey(userId), []);
}
