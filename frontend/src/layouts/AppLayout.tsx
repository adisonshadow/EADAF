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
  HomeOutlined,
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
import { cloneElement, isValidElement, Suspense, useCallback, useEffect, useMemo, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import AnimatedOutlet from '@/components/AnimatedOutlet';
import { AvatarDropdown, Footer } from '@/components';
import defaultSettings from '../../config/defaultSettings';
import {
  buildMenuAccessContext,
  buildMenuData,
  findRouteMeta,
  menuContainsPath,
} from '@/routes/config';
import { useInitialState } from '@/providers/InitialStateProvider';
import { useUiTheme } from '@/theme/uiTheme';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import { recordRecentVisit } from '@/utils/recentVisits';
import { pathAllowedWhenThreeMember } from '@/utils/threeMember';

const iconMap: Record<string, ReactNode> = {
  HomeOutlined: <HomeOutlined />,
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

  // 只有能看到「系统运维 → 系统健康」的账号才轮询健康检查。
  // menuPermissions 未取回前菜单按“无限制”渲染，此时若先发健康请求，
  // 受限账号可能因 401 被误判成会话失效（等菜单定稿再决定更稳）。
  const canSeeHealth = useMemo(
    () => initialState?.menuPermissions !== undefined && menuContainsPath(baseMenu, '/system/health'),
    [baseMenu, initialState?.menuPermissions],
  );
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

  // 工作台「最近访问」的数据源：只记业务页，登录/公开文档/个人中心等由 recordRecentVisit 过滤。
  // 被三员职责挡住的页面不记，避免用户点进 403 还留下历史。
  useEffect(() => {
    if (!currentUser?.user_id || threeMemberBlocked || !routeMeta?.name) return;
    recordRecentVisit(currentUser.user_id, location.pathname, routeMeta.name);
  }, [currentUser?.user_id, location.pathname, routeMeta?.name, threeMemberBlocked]);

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
    (props?: { collapsed?: boolean }) => (
      <div
        style={{
          // 顶部导航保留右侧留白；左侧导航的用户区在 sider 底部，贴边即可
          marginRight: navLayout === 'top' ? 16 : 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <AvatarDropdown menu collapsed={navLayout === 'side' && Boolean(props?.collapsed)} />
      </div>
    ),
    [navLayout],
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
