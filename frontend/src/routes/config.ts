import type { MenuDataItem } from '@ant-design/pro-components';
import { matchPath } from 'react-router-dom';
import {
  EADAF_SEMANTIC_ROUTES,
  isSemanticRedirect,
  type AppSemanticEntry,
} from './semanticRegistry';
import {
  ROUTE_UI_BY_PATH,
  EXTRA_ROUTE_META,
  type AppRouteMeta,
} from './routeUi';
import { EADAF_MENU, type MenuDuty, type MenuFeature, type MenuNode } from './menuTree';
import type { EffectivePermissions } from '@/services/EADAF/api/userPermissions';

/**
 * 路由元数据派生：语义清单 + UI 补充表。
 * 只负责布局（hideMenu / layout / noContentPadding）与页面标题，
 * 菜单分组/图标/顺序全部由 menuTree.ts 提供。
 */
export function buildAppRouteMeta(
  entries: AppSemanticEntry[] = EADAF_SEMANTIC_ROUTES,
  uiByPath: Record<string, Partial<AppRouteMeta>> = ROUTE_UI_BY_PATH,
): AppRouteMeta[] {
  const meta: AppRouteMeta[] = [];
  for (const entry of entries) {
    const ui = uiByPath[entry.path] ?? {};
    if (isSemanticRedirect(entry)) {
      // redirect 只保留路径与布局补充；名称/图标在 menuTree
      meta.push({ path: entry.path, ...ui });
      continue;
    }
    meta.push({
      path: entry.path,
      name: ui.name ?? entry.title,
      ...ui,
    });
  }
  return [...meta, ...EXTRA_ROUTE_META];
}

/** 应用路由元数据（布局用） */
export const appRouteMeta: AppRouteMeta[] = buildAppRouteMeta();

interface MenuAccessContext {
  /** 用户角色 id 列表 */
  roleIds?: string[];
  /** 用户角色 code 列表（含 SUPER_ADMIN 时拥有全部权限） */
  roleCodes?: string[];
  /** 用户所属组织 id */
  departmentId?: string | null;
  /** 是否超级管理员 */
  isSuperAdmin?: boolean;
  /**
   * 当前用户有效菜单权限码（来自 /auth/me/permissions）。
   * 传入（含空数组）即启用新逻辑：仅命中 menuCodes 的受限节点可见；
   * 不传时回退旧的 menuPermissions + access_restriction 兼容判断。
   */
  menuCodes?: string[];
  /** 三员开关。关闭时菜单判断与原来完全一致 */
  threeMemberEnabled?: boolean;
  threeMemberRole?: string | null;
}

interface MenuPermissionEntry {
  code: string;
  access_restriction?: { mode: 'none' | 'role' | 'department'; roleIds?: string[]; departmentIds?: string[] } | null;
  three_member_duty?: string | null;
}

/** 菜单可见性依赖的功能开关 / 环境（来自 /system/features） */
export interface MenuFeatures {
  metadataEnabled?: boolean;
  threeMemberEnabled?: boolean;
  devMode?: boolean;
}

/**
 * 判断当前用户是否可访问某个权限码。
 * 新逻辑（优先）：传入了 ctx.menuCodes 时，只按有效 menuCodes 判断；
 *   无权限码的公开节点可见；超级管理员跳过权限码判定（职责过滤仍在 nodeAllowed 中单独执行）。
 * 旧逻辑（兼容）：未传 menuCodes 时按 menuPermissions.access_restriction 判断。
 */
function restrictionAllows(
  permissionCode: string | undefined,
  menuPermissions: MenuPermissionEntry[] | undefined,
  ctx: MenuAccessContext | undefined,
): boolean {
  if (!permissionCode) return true;
  if (ctx?.menuCodes !== undefined) {
    if (ctx.isSuperAdmin) return true;
    return ctx.menuCodes.includes(permissionCode);
  }
  // 旧逻辑兼容：未取回旧菜单权限或未找到对应项时放行（新逻辑不会走这里）
  if (!menuPermissions || !menuPermissions.length) return true;
  const perm = menuPermissions.find((p) => p.code === permissionCode);
  if (!perm) return true;
  const r = perm.access_restriction;
  if (!r || r.mode === 'none') return true;
  if (r.mode === 'role') {
    const userRoleIds = ctx?.roleIds || [];
    return (r.roleIds || []).some((id) => userRoleIds.includes(id));
  }
  if (r.mode === 'department') {
    const deptId = ctx?.departmentId ? String(ctx.departmentId) : null;
    return Boolean(deptId) && (r.departmentIds || []).includes(deptId!);
  }
  return true;
}

function featureEnabled(feature: MenuFeature | undefined, features: MenuFeatures): boolean {
  if (!feature) return true;
  if (feature === 'metadataEnabled') return Boolean(features.metadataEnabled);
  if (feature === 'threeMemberEnabled') return Boolean(features.threeMemberEnabled);
  if (feature === 'devMode') return Boolean(features.devMode);
  return true;
}

/**
 * 三员职责过滤：三员关闭时不生效；开启后按节点声明的 duty 命中。
 * duty 缺省继承父节点，根缺省 ["business"]。
 */
function dutyAllows(duty: MenuDuty[] | undefined, ctx: MenuAccessContext | undefined): boolean {
  if (!ctx?.threeMemberEnabled) return true;
  const allowed = duty ?? ['business'];
  const role = (ctx.threeMemberRole || 'business') as MenuDuty;
  return allowed.includes(role);
}

function nodeAllowed(
  code: string | undefined,
  duty: MenuDuty[] | undefined,
  menuPermissions: MenuPermissionEntry[] | undefined,
  ctx: MenuAccessContext | undefined,
): boolean {
  // 与旧行为一致：三员关闭时超级管理员直接跳过访问限制；三员开启时限制照常检查
  const skipRestriction = !ctx?.threeMemberEnabled && Boolean(ctx?.isSuperAdmin);
  if (!skipRestriction && !restrictionAllows(code, menuPermissions, ctx)) return false;
  return dutyAllows(duty, ctx);
}

function buildMenuLevel(
  nodes: MenuNode[],
  features: MenuFeatures,
  menuPermissions: MenuPermissionEntry[] | undefined,
  ctx: MenuAccessContext | undefined,
  inherited: { code?: string; duty?: MenuDuty[] },
): MenuDataItem[] {
  const items: MenuDataItem[] = [];
  for (const node of nodes) {
    if (!featureEnabled(node.requiresFeature, features)) continue;

    const code = node.menuCode ?? inherited.code;
    const duty = node.duty ?? inherited.duty;

    if (node.children?.length) {
      // 分组只做两件事：功能开关 + 权限码整组限制；是否可见由子项决定
      // （分组的 duty 不参与判断，否则「业务」默认值会把管理员子项一起挡掉）
      const skipRestriction = !ctx?.threeMemberEnabled && Boolean(ctx?.isSuperAdmin);
      if (!skipRestriction && !restrictionAllows(code, menuPermissions, ctx)) continue;

      const children = buildMenuLevel(node.children, features, menuPermissions, ctx, { code, duty });
      if (!children.length) continue;
      items.push({ key: node.key, name: node.label, icon: node.icon, children });
      continue;
    }

    if (!node.path) continue;
    if (!nodeAllowed(code, duty, menuPermissions, ctx)) continue;
    items.push({ key: node.key, name: node.label, icon: node.icon, path: node.path });
  }
  return items;
}

/**
 * 菜单树派生：消费 menuTree.ts，按功能开关 / 有效菜单权限 / 三员职责过滤。
 * 分组没有任何可见子项时整组隐藏。
 * 新逻辑：传入 accessCtx.menuCodes（含空数组）时按有效 menuCodes 过滤，fail-closed；
 * 未传时保持旧 menuPermissions 兼容行为。
 */
export function buildMenuData(
  features?: MenuFeatures,
  menuPermissions?: MenuPermissionEntry[],
  accessCtx?: MenuAccessContext,
): MenuDataItem[] {
  return buildMenuLevel(EADAF_MENU, features ?? {}, menuPermissions, accessCtx, {});
}

/** 菜单树里是否包含某个路径（工作台的卡片 / 快捷入口按它裁剪可见性） */
export function menuContainsPath(items: MenuDataItem[], path: string): boolean {
  return items.some(
    (item) =>
      item.path === path || (item.children ? menuContainsPath(item.children, path) : false),
  );
}

/** 从 initialState 组装菜单访问上下文（AppLayout 与默认落点共用） */
export function buildMenuAccessContext(
  currentUser:
    | {
        role_ids?: string[];
        role_codes?: string[];
        department_id?: string | null;
        three_member_role?: string | null;
      }
    | undefined,
  features: MenuFeatures | undefined,
  effectivePermissions?: Pick<EffectivePermissions, 'superAdmin' | 'menuCodes'>,
): MenuAccessContext {
  return {
    roleIds: currentUser?.role_ids,
    roleCodes: currentUser?.role_codes,
    departmentId: currentUser?.department_id,
    // 新模型以 /auth/me/permissions 的 superAdmin 为准；未提供时保留旧字段兼容
    isSuperAdmin: effectivePermissions
      ? Boolean(effectivePermissions.superAdmin)
      : currentUser?.role_codes?.includes('SUPER_ADMIN'),
    menuCodes: effectivePermissions?.menuCodes,
    threeMemberEnabled: Boolean(features?.threeMemberEnabled),
    threeMemberRole: currentUser?.three_member_role || null,
  };
}

export function findRouteMeta(pathname: string): AppRouteMeta | undefined {
  const exact = appRouteMeta.find((item) => item.path === pathname);
  if (exact) return exact;

  const dynamicMatch = [...appRouteMeta]
    .filter((item) => item.path.includes(':'))
    .filter((item) => matchPath({ path: item.path, end: true }, pathname))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (dynamicMatch) return dynamicMatch;

  // 最长前缀匹配（静态路径嵌套路由元数据）
  return [...appRouteMeta]
    .filter((item) => !item.path.includes(':'))
    .filter((item) => pathname.startsWith(`${item.path}/`) || pathname === item.path)
    .sort((a, b) => b.path.length - a.path.length)[0];
}
