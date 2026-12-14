import React, { useEffect, useRef, useState } from 'react';
import { Tabs, ConfigProvider, theme } from 'antd';
import { PageContainer } from '@ant-design/pro-components';
import { useSearchParams } from 'react-router-dom';
import Lottie from 'react-lottie-player';
import ProfileForm from './components/ProfileForm';
import PasswordForm from './components/PasswordForm';
import styles from './index.module.scss';
import { useInitialState } from '@/providers/InitialStateProvider';
import { sanitizeAccountRedirect } from '@/utils/accountCenter';
import goodJobLottie from '@/assets/lotties/good-job.json';

function isEmbedMode(params: URLSearchParams) {
  const embed = params.get('embed');
  const hideHeader = params.get('hideHeader');
  return embed === '1' || embed === 'true' || hideHeader === '1' || hideHeader === 'true';
}

/** 嵌入方通过 ?theme=dark 切换深色；缺省及其余取值均为 light */
export function resolveAccountTheme(params: URLSearchParams): 'light' | 'dark' {
  return params.get('theme')?.trim().toLowerCase() === 'dark' ? 'dark' : 'light';
}

const AccountCenter: React.FC = () => {
  const [searchParams] = useSearchParams();
  const embed = isEmbedMode(searchParams);
  const pageTheme = resolveAccountTheme(searchParams);

  // 平台内跟随主布局主题；只有嵌入业务应用时才按 ?theme= 单独包一层
  if (!embed) {
    return <AccountCenterPage pageTheme={pageTheme} embed={false} />;
  }

  return (
    <ConfigProvider
      theme={{
        algorithm: pageTheme === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: '#1890ff',
        },
      }}
    >
      <AccountCenterPage pageTheme={pageTheme} embed />
    </ConfigProvider>
  );
};

const AccountCenterPage: React.FC<{ pageTheme: 'light' | 'dark'; embed: boolean }> = ({
  pageTheme,
  embed,
}) => {
  const { token } = theme.useToken();
  const { initialState, refresh } = useInitialState();
  const [searchParams] = useSearchParams();
  const canvas = pageTheme === 'dark' ? token.colorBgLayout : token.colorBgContainer;

  useEffect(() => {
    if (!embed) return undefined;
    const html = document.documentElement;
    const body = document.body;
    const prev = {
      htmlBg: html.style.backgroundColor,
      bodyBg: body.style.backgroundColor,
      scheme: html.style.colorScheme,
    };
    html.style.backgroundColor = canvas;
    body.style.backgroundColor = canvas;
    html.style.colorScheme = pageTheme;
    return () => {
      html.style.backgroundColor = prev.htmlBg;
      body.style.backgroundColor = prev.bodyBg;
      html.style.colorScheme = prev.scheme;
    };
  }, [canvas, embed, pageTheme]);
  // 登录 / OAuth 授权流程带 redirect：改完直接回原流程（见下方 handleSuccess）
  const redirect = sanitizeAccountRedirect(searchParams.get('redirect'));
  const parentOrigin = searchParams.get('parent_origin') || '';
  const [activeTab, setActiveTab] = useState(() =>
    searchParams.get('tab') === 'password' ? 'password' : 'profile',
  );
  const [showSuccess, setShowSuccess] = useState(false);
  const parentNotifiedRef = useRef(false);

  /**
   * iframe 嵌入时通知父应用「改完了」。
   * 只发给约定好的 parent_origin；父应用收到消息后仍要回调 /auth/check 复核，不能盲信消息。
   */
  const notifyEmbedParent = (action: 'password-changed' | 'profile-updated') => {
    if (!embed || parentNotifiedRef.current) return;
    if (!parentOrigin || typeof window === 'undefined' || window.parent === window) return;
    parentNotifiedRef.current = true;
    try {
      window.parent.postMessage(
        { type: 'eadaf:account-updated', action },
        parentOrigin,
      );
    } catch {
      // 父窗口 origin 不匹配等场景忽略；父应用还有轮询兜底
    }
  };

  const handleSuccess = (action: 'password-changed' | 'profile-updated' = 'password-changed') => {
    if (redirect) {
      window.location.replace(redirect);
      return;
    }
    notifyEmbedParent(action);
    setShowSuccess(true);
    setTimeout(() => {
      setShowSuccess(false);
      refresh();
    }, 2000);
  };

  if (!initialState?.currentUser) {
    return null;
  }

  const tabs = (
    <Tabs
      activeKey={activeTab}
      onChange={setActiveTab}
      centered
      items={[
        {
          key: 'profile',
          label: '修改资料',
          children: <ProfileForm onSuccess={() => handleSuccess('profile-updated')} />,
        },
        {
          key: 'password',
          label: '修改密码',
          children: <PasswordForm onSuccess={() => handleSuccess('password-changed')} />,
        },
      ]}
    />
  );

  const success = showSuccess ? (
    <div className={styles['account-center-success-animation']}>
      <Lottie
        animationData={goodJobLottie}
        loop={false}
        play
        style={{ width: 200, height: 200 }}
      />
    </div>
  ) : null;

  // 平台内走主布局顶栏，与系统设置同一套 header；嵌入业务应用时仍是独立页。
  // 注意：未改初始密码的用户会被 SecurityLayout 送到 /auth/first-login 独立页，
  // 这里不再渲染首登弹窗（弹窗模式已移除）。
  if (!embed) {
    return (
      <PageContainer title={<></>}>
        <div className={styles['account-center-container']}>{tabs}</div>
        {success}
      </PageContainer>
    );
  }

  return (
    <div
      className={styles['account-center-page']}
      data-theme={pageTheme}
      style={{
        background: canvas,
        color: token.colorText,
        ['--account-label-color' as string]: token.colorText,
        ['--account-extra-color' as string]: token.colorTextSecondary,
        ['--account-overlay-bg' as string]:
          pageTheme === 'dark' ? token.colorBgElevated : 'rgba(255, 255, 255, 0.9)',
      }}
    >
      <div className={styles['account-center-container']}>
        {tabs}
        {success}
      </div>
    </div>
  );
};

export default AccountCenter; 
