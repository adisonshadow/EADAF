import { Navigate } from 'react-router-dom';
import type { MenuDataItem } from '@ant-design/pro-components';
import { useInitialState } from '@/providers/InitialStateProvider';
import { buildMenuAccessContext, buildMenuData } from './config';

/** 三员模式下的推荐落地页（按职责） */
const ROLE_LANDING: Record<string, string> = {
  auditor: '/three_member/audit',
  security_admin: '/three_member/approvals',
  system_admin: '/member_org/member',
};

/** 菜单树里第一个可点的叶子 */
function firstLeafPath(items: MenuDataItem[]): string | undefined {
  for (const item of items) {
    if (item.path) return item.path;
    if (item.children?.length) {
      const found = firstLeafPath(item.children);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * `/` 的默认落点：
 * 1. 三员开启时按职责进对应工作区；
 * 2. 否则取菜单树第一个可见叶子（普通用户不会再落到"用户管理"）；
 * 3. 一项都没有 → 空状态页，而不是 403。
 */
export default function LandingRedirect() {
  const { initialState } = useInitialState();

  if (!initialState) return null;

  const features = initialState.systemFeatures;
  const currentUser = initialState.currentUser;

  if (features?.threeMemberEnabled && currentUser?.three_member_role) {
    const target = ROLE_LANDING[currentUser.three_member_role];
    if (target) return <Navigate to={target} replace />;
  }

  const menu = buildMenuData(
    features,
    initialState.menuPermissions as Parameters<typeof buildMenuData>[1],
    buildMenuAccessContext(currentUser, features),
  );

  return <Navigate to={firstLeafPath(menu) ?? '/no-access'} replace />;
}
