import { LogoutOutlined, UserOutlined } from '@ant-design/icons';
import { history } from '@/utils/navigation';
import { useInitialState } from '@/providers/InitialStateProvider';
import { Spin, Avatar, theme } from 'antd';
import type { MenuInfo } from 'rc-menu/lib/interface';
import React, { useCallback } from 'react';
import { flushSync } from 'react-dom';
import HeaderDropdown from '../HeaderDropdown';
import { getImageUrlIfValid } from '@/utils/image';

export type GlobalHeaderRightProps = {
  menu?: boolean;
  /**
   * 侧边栏收起时只显示头像：头像 + 姓名在 64px 宽的收起侧栏里放不下，
   * 与顶部「logo + 系统名」收起时只留 logo 的行为保持一致。
   */
  collapsed?: boolean;
  children?: React.ReactNode;
};

export const AvatarName = () => {
  const { initialState } = useInitialState();
  const { currentUser } = initialState || {};
  return <span className="anticon">{currentUser?.username}</span>;
};

/**
 * 头像菜单只放"关于我的"：个人中心、退出登录。
 * 头像和姓名已经在 header 上，下拉里不再重复一份身份头。
 * 平台功能（系统设置 / 操作日志 / 系统健康）在「系统运维」导航里，不在这里。
 */
export const AvatarDropdown: React.FC<GlobalHeaderRightProps> = ({ menu, collapsed = false, children }) => {
  /**
   * 退出登录。
   *
   * 统一走登出中转页 `/auth/logout`：由它撤销刷新令牌、清掉平台会话位**与所有应用的
   * `sso_token:<app_id>`**，再决定回管理台登录页还是回业务应用。
   */
  const loginOut = () => {
    const appId = new URLSearchParams(window.location.search).get('app');
    history.push(appId ? `/auth/logout?app=${encodeURIComponent(appId)}` : '/auth/logout');
  };

  const { token } = theme.useToken();
  const { initialState, setInitialState } = useInitialState();
  const currentUser = initialState?.currentUser;

  const onMenuClick = useCallback(
    (event: MenuInfo) => {
      const { key } = event;
      if (key === 'logout') {
        flushSync(() => {
          setInitialState((s) => {
            if (!s) return s;
            return { ...s, currentUser: undefined };
          });
        });
        loginOut();
        return;
      }
      if (key === 'center') {
        history.push('/account/center');
      }
    },
    [setInitialState],
  );

  const loading = (
    <span>
      <Spin
        size="small"
        style={{
          marginLeft: 8,
          marginRight: 8,
          display: 'flex',
          height: '48px',
          overflow: 'hidden',
          alignItems: 'center',
          padding: '0 8px',
          cursor: 'pointer',
        }}
      />
    </span>
  );

  if (!initialState) {
    return loading;
  }

  if (!currentUser || !currentUser.username) {
    return loading;
  }

  const menuItems = menu
    ? [
        {
          key: 'center',
          icon: <UserOutlined />,
          label: '个人中心',
        },
        {
          type: 'divider' as const,
        },
        {
          key: 'logout',
          icon: <LogoutOutlined />,
          label: '退出登录',
        },
      ]
    : [
        {
          key: 'logout',
          icon: <LogoutOutlined />,
          label: '退出登录',
        },
      ];

  return (
    <HeaderDropdown
      menu={{
        selectedKeys: [],
        onClick: onMenuClick,
        items: menuItems,
      }}
    >
      <span className="anticon">
        {children || (
          <span
            style={{
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: collapsed ? 'center' : undefined,
            }}
            title={collapsed ? currentUser?.name || currentUser?.username : undefined}
          >
            <Avatar
              src={getImageUrlIfValid(currentUser?.avatar)}
              icon={<UserOutlined />}
              style={collapsed ? undefined : { marginRight: token.marginXS }}
            />
            {!collapsed ? <span>{currentUser?.name || currentUser?.username}</span> : null}
          </span>
        )}
      </span>
    </HeaderDropdown>
  );
};
