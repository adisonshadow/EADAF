import type { ReactNode } from 'react';
import {
  ApiOutlined,
  AuditOutlined,
  BuildOutlined,
  CloudSyncOutlined,
  CloudUploadOutlined,
  DatabaseOutlined,
  DeploymentUnitOutlined,
  FolderOutlined,
  HeartOutlined,
  PartitionOutlined,
  RobotOutlined,
  SettingOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
  TeamOutlined,
  UserOutlined,
  CloseCircleFilled,
  ExclamationCircleFilled,
} from '@ant-design/icons';
import type { MenuDataItem } from '@ant-design/pro-components';
import { ProLayout } from '@ant-design/pro-components';
import { Badge, Result, theme } from 'antd';
import { cloneElement, isValidElement, Suspense, useCallback, useMemo, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import AnimatedOutlet from '@/components/AnimatedOutlet';
import { AvatarDropdown, Footer } from '@/components';
import defaultSettings from '../../config/defaultSettings';
import { buildMenuAccessContext, buildMenuData, findRouteMeta } from '@/routes/config';
import { useInitialState } from '@/providers/InitialStateProvider';
import { useUiTheme } from '@/theme/uiTheme';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import { pathAllowedWhenThreeMember } from '@/utils/threeMember';

const iconMap: Record<string, ReactNode> = {
  TeamOutlined: <TeamOutlined />,
  AuditOutlined: <AuditOutlined />,
  PartitionOutlined: <PartitionOutlined />,
  FolderOutlined: <FolderOutlined />,
  HeartOutlined: <HeartOutlined />,
  DatabaseOutlined: <DatabaseOutlined />,
  ApiOutlined: <ApiOutlined />,
  DeploymentUnitOutlined: <DeploymentUnitOutlined />,
  RobotOutlined: <RobotOutlined />,
  SettingOutlined: <SettingOutlined />,
  SafetyCertificateOutlined: <SafetyCertificateOutlined />,
  UserOutlined: <UserOutlined />,
  CloudSyncOutlined: <CloudSyncOutlined />,
  SwapOutlined: <SwapOutlined />,
  CloudUploadOutlined: <CloudUploadOutlined />,
  BuildOutlined: <BuildOutlined />,
};

function menuContainsPath(items: MenuDataItem[], path: string): boolean {
  return items.some(
    (item) => item.path === path || (item.children ? menuContainsPath(item.children, path) : false),
  );
}

type DecoratedMenuItem = MenuDataItem & { menuLevel?: number };

/**
 * ProLayout 的 BaseMenu 只给「第一级菜单」或「菜单分组(group) 的第二级」渲染 icon：
 * 普通子菜单（如 系统运维 › 平台数据导出/导入）即使节点带 icon 也会被丢掉。
 * 这里把层级带在数据上，由 menuItemRender 对二级项自行补 icon。
 */
function decorateMenu(
  items: MenuDataItem[],
  health?: { severity: 'error' | 'warning' | null; count: number; color: string; icon: ReactNode },
  level = 0,
): DecoratedMenuItem[] {
  return items.map((item) => {
    const isHealth = item.path === '/system/health';
    const baseIcon = typeof item.icon === 'string' ? iconMap[item.icon] : item.icon;
    // 系统健康有异常时，把角标挂在菜单图标上（不占用 name，name 保持 string）
    const icon =
      isHealth && health?.severity && health.count > 0 ? (
        <Badge count={health.count} size="small" color={health.color}>
          {health.icon ?? <HeartOutlined />}
        </Badge>
      ) : (
        baseIcon
      );

    return {
      ...item,
      menuLevel: level,
      icon,
      children: item.children ? decorateMenu(item.children, health, level + 1) : undefined,
    };
  });
}

export default function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { initialState } = useInitialState();
  const { resolved: uiTheme } = useUiTheme();
  const { token } = theme.useToken();
  // 嵌入业务应用时个人中心不套平台顶栏（?embed=1 / ?hideHeader=1）
  const embedAccountCenter = (() => {
    if (location.pathname !== '/account/center') return false;
    const params = new URLSearchParams(location.search);
    const embed = params.get('embed');
    const hideHeader = params.get('hideHeader');
    return embed === '1' || embed === 'true' || hideHeader === '1' || hideHeader === 'true';
  })();
  const currentUser = initialState?.currentUser;
  const systemFeatures = initialState?.systemFeatures;
  const metadataEnabled = Boolean(systemFeatures?.metadataEnabled);
  /**
   * 导航位置（系统设置 → 通用 → 样式）：默认顶部，可切到左侧。
   * 放在 defaultSettings / initialState.settings 之后覆盖，否则会被默认值盖掉。
   */
  const navLayout: 'top' | 'side' = systemFeatures?.navLayout === 'side' ? 'side' : 'top';
  const routeMeta = findRouteMeta(location.pathname);

  const baseMenu = useMemo(
    () =>
      buildMenuData(
        systemFeatures,
        initialState?.menuPermissions as Parameters<typeof buildMenuData>[1],
        buildMenuAccessContext(currentUser, systemFeatures),
      ),
    [
      systemFeatures,
      initialState?.menuPermissions,
      currentUser?.role_ids,
      currentUser?.role_codes,
      currentUser?.department_id,
      currentUser?.three_member_role,
    ],
  );

  // 只有能看到「系统运维 → 系统健康」的账号才轮询健康检查
  const canSeeHealth = useMemo(() => menuContainsPath(baseMenu, '/system/health'), [baseMenu]);
  const { report } = useSystemHealth(Boolean(currentUser?.username) && canSeeHealth);
  const unhealthyCount = (report?.errorCount || 0) + (report?.warningCount || 0);
  const severity = report?.status === 'error' || report?.status === 'warning' ? report.status : null;

  const menuData = useMemo(() => {
    const color = severity === 'error' ? token.colorError : token.colorWarning;
    const icon =
      severity === 'error' ? (
        <CloseCircleFilled style={{ color }} />
      ) : severity === 'warning' ? (
        <ExclamationCircleFilled style={{ color }} />
      ) : undefined;
    return decorateMenu(baseMenu, {
      severity,
      count: unhealthyCount,
      color,
      icon: icon ?? null,
    });
  }, [baseMenu, severity, unhealthyCount, token.colorError, token.colorWarning]);

  const threeMemberBlocked = !pathAllowedWhenThreeMember(
    location.pathname,
    Boolean(systemFeatures?.threeMemberEnabled),
    currentUser?.three_member_role,
  );

  const menuDataRender = useCallback(() => menuData, [menuData]);

  const menuItemRender = useCallback(
    (item: MenuDataItem, dom: ReactNode) => {
      if (!item.path) return dom;
      // 二级菜单的 icon 被 ProLayout 丢掉（见 decorateMenu 注释），这里补回来。
      // 必须塞进 ProLayout 自己的标题容器（-item-title 是 flex + gap，文字带 ellipsis），
      // 不能套在 <Link> 外面再加图标：那样标题不参与 flex 收缩，窄侧栏下文字会被裁掉。
      const level = (item as DecoratedMenuItem).menuLevel ?? 0;
      const icon = level > 0 ? item.icon : null;
      const content =
        icon && isValidElement(dom)
          ? cloneElement(
              dom as ReactElement<{ children?: ReactNode }>,
              {},
              icon,
              (dom as ReactElement<{ children?: ReactNode }>).props.children,
            )
          : dom;
      return <Link to={item.path}>{content}</Link>;
    },
    [],
  );

  const actionsRender = useCallback(
    () => (
      <div style={{ marginRight: 16, display: 'flex', alignItems: 'center' }}>
        <AvatarDropdown menu />
      </div>
    ),
    [],
  );

  const footerRender = useCallback(() => <Footer />, []);

  return (
    <ProLayout
      {...defaultSettings}
      {...initialState?.settings}
      layout={navLayout}
      // 左侧菜单：208 放下「平台数据导出/导入」+ 图标会被省略号截断，这里放宽到 240
      siderWidth={navLayout === 'side' ? 240 : defaultSettings.siderWidth}
      navTheme={uiTheme === 'dark' ? 'realDark' : 'light'}
      location={location}
      route={{ routes: menuData }}
      menu={{
        ...defaultSettings.menu,
        ...initialState?.settings?.menu,
        // 不要传 type: 'group'：那会让 ProLayout 也渲染二级 icon，
        // 和 menuItemRender 里手工补的那颗叠成两个（见 decorateMenu 注释）。
        params: { metadataEnabled },
      }}
      menuDataRender={menuDataRender}
      menuItemRender={menuItemRender}
      actionsRender={actionsRender}
      footerRender={footerRender}
      menuRender={routeMeta?.hideMenu ? false : undefined}
      pure={routeMeta?.layout === false || embedAccountCenter}
      contentStyle={
        routeMeta?.hideMenu || routeMeta?.noContentPadding
          ? {
              ...(routeMeta?.hideMenu ? { margin: 0 } : {}),
              ...(routeMeta?.noContentPadding ? { padding: 0 } : {}),
            }
          : undefined
      }
      onMenuHeaderClick={() => navigate('/')}
    >
      <Suspense fallback={null}>
        {threeMemberBlocked ? (
          <Result status="403" title="当前身份不能访问此页" subTitle="三员管理已启用，此功能不属于你的职责。" />
        ) : (
          <AnimatedOutlet />
        )}
      </Suspense>
    </ProLayout>
  );
}
