import { Alert, Button, Card, Form, Input, Space, Spin, Typography } from 'antd';
import { LogoutOutlined } from '@ant-design/icons';
import React, { useEffect, useMemo, useState } from 'react';
import AuthPageFrame from '@/components/AuthPageFrame';
import { useInitialState } from '@/providers/InitialStateProvider';
import { message } from '@/utils/antdAppApis';
import { request } from '@/utils/request';
import { putAuthProfile } from '@/services/EADAF/api/auth';
import { clearSsoAuth } from '@/utils/auth';
import { sanitizeAccountRedirect } from '@/utils/accountCenter';
import '../index.scss';

interface FirstLoginForm {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
  email?: string;
}

/**
 * 首次登录强制改密（独立页）。
 *
 * 为什么不放在个人中心里做弹窗：新用户首次登录时应该只看到「修改密码」这一件事，
 * 不该看到 EADAF 管理台的侧边栏 / 顶栏 / 菜单。本页是一条独立认证路由
 * （`/auth/first-login`，不套 SecurityLayout/AppLayout，不加载 AIBase）：
 * - 管理台 / OAuth 授权流程：独立整页（EADAF 登录页同款外框），改完按 `redirect` 回到原流程；
 * - 业务应用（PCS / 运营平台）改密门：iframe 内只渲染简洁卡片，不带任何 EADAF 导航；
 *   改密成功后向父窗口 postMessage，父应用复核后放行；首登弹窗模式已移除。
 */
const FirstLogin: React.FC = () => {
  const { initialState, loading } = useInitialState();
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [done, setDone] = useState(false);

  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const appId = query.get('app') || '';
  const parentOrigin = query.get('parent_origin') || '';
  /** 嵌入业务应用改密门：只渲染简洁卡片，不带 EADAF 外壳 */
  const embedded = query.get('embed') === '1' || Boolean(parentOrigin);
  const redirect = sanitizeAccountRedirect(query.get('redirect'));
  const currentUser = initialState?.currentUser;

  const notifyParent = (payload: Record<string, unknown>) => {
    if (!parentOrigin || typeof window === 'undefined') return;
    try {
      window.parent.postMessage(payload, parentOrigin);
    } catch {
      // 父窗口 origin 不匹配等场景忽略；父应用还有轮询兜底
    }
  };

  // 未登录回登录页（登录后回到本页）；已经改过密码的直接回原流程 / 通知父应用
  useEffect(() => {
    if (loading) return;
    if (!currentUser) {
      const here = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/auth/login?redirect=${encodeURIComponent(here)}`);
      return;
    }
    if (!currentUser.must_change_password) {
      if (embedded) {
        setDone(true);
        notifyParent({ type: 'eadaf:account-updated', action: 'password-changed' });
        return;
      }
      window.location.replace(redirect || '/');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, currentUser, embedded, redirect]);

  const logoutLocally = async () => {
    try {
      await request('/api/v1/auth/logout', {
        method: 'POST',
        data: {},
        ...(appId ? { params: { app: appId } } : {}),
      });
    } catch {
      // 忽略登出接口错误，仍清除本地登录态
    }
    if (appId) clearSsoAuth(appId);
    localStorage.removeItem('token');
    localStorage.removeItem('refresh_token');
    setLoggingOut(false);
    window.location.replace('/auth/login?logged_out=1');
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    if (parentOrigin) {
      // 嵌入业务应用：交给父应用做完整单点登出并回到它自己的登录页；父应用没接管时本地兜底
      notifyParent({ type: 'eadaf:logout-requested' });
      window.setTimeout(() => {
        void logoutLocally();
      }, 1500);
      return;
    }
    await logoutLocally();
  };

  const handleSubmit = async (values: FirstLoginForm) => {
    const userId = currentUser?.user_id;
    if (!userId) {
      message.error('用户信息不存在，请重新登录');
      return;
    }
    setSubmitting(true);
    try {
      const res = await request<{ code?: number; message?: string }>(
        `/api/v1/users/${userId}/change-password`,
        {
          method: 'POST',
          data: { old_password: values.oldPassword, new_password: values.newPassword },
          ...(appId ? { params: { app: appId } } : {}),
        },
      );
      if (res.code !== 200) {
        message.error(res.message || '密码修改失败');
        return;
      }
      const email = values.email?.trim();
      if (email) {
        // 走「改自己」的接口：PUT /users/:id 受内置 API 访问限制，普通成员会被 403
        const profileRes = await putAuthProfile(
          { email },
          { skipErrorHandler: true, ...(appId ? { params: { app: appId } } : {}) },
        );
        if (profileRes.code !== 200) {
          message.warning(profileRes.message || '密码已修改，但邮箱保存失败');
        }
      }
      form.resetFields();
      message.success('密码已更新');
      if (embedded) {
        setDone(true);
        notifyParent({ type: 'eadaf:account-updated', action: 'password-changed' });
        return;
      }
      // 独立页流程：改完按 redirect 回到 OAuth 授权页 / 原页面；没有则回管理台首页
      window.location.replace(redirect || '/');
    } catch (error: unknown) {
      const err = error as { message?: string; response?: { data?: { message?: string } } };
      message.error(err?.response?.data?.message || err?.message || '密码修改失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading || !currentUser) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f6f8fa',
        }}
      >
        <Spin size="large" />
      </div>
    );
  }

  const card = (
    <Card
      className={embedded ? undefined : 'auth-card'}
      variant="borderless"
      style={embedded ? { width: '100%', maxWidth: 460, borderRadius: 12 } : undefined}
      styles={embedded ? { body: { padding: '20px 22px' } } : undefined}
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {/* 嵌入业务应用时：外层改密门已有「您好，xxx：+ 首次登录需要修改初始密码」，
            这里只保留表单，避免 iframe 内外重复两套标题 */}
        {!embedded ? (
          <div>
            <Typography.Paragraph style={{ margin: '0 0 6px', fontSize: 15 }}>
              您好，{currentUser.name || currentUser.username}：
            </Typography.Paragraph>
            <Typography.Title level={3} style={{ margin: 0 }}>
              首次登录需要修改初始密码
            </Typography.Title>
            <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>
              你的账号仍在使用系统生成的初始密码，修改后才能继续使用。
              「当前密码」请填写管理员提供 / 系统生成的初始密码。
            </Typography.Paragraph>
          </div>
        ) : null}

        {done ? (
          <Alert
            type="success"
            showIcon
            message="密码已更新"
            description="正在进入系统…如页面没有自动跳转，请等待几秒或关闭本窗口。"
          />
        ) : (
          <Form form={form} layout="vertical" onFinish={handleSubmit} requiredMark={false}>
            <Form.Item
              name="oldPassword"
              label="当前密码"
              rules={[{ required: true, message: '请输入当前密码' }]}
            >
              <Input.Password placeholder="系统生成的初始密码" autoComplete="current-password" />
            </Form.Item>
            <Form.Item
              name="newPassword"
              label="新密码"
              rules={[
                { required: true, message: '请输入新密码' },
                { min: 8, message: '密码至少 8 位' },
              ]}
            >
              <Input.Password placeholder="请设置新密码（至少 8 位）" autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              name="confirmPassword"
              label="确认新密码"
              dependencies={['newPassword']}
              rules={[
                { required: true, message: '请确认新密码' },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                    return Promise.reject(new Error('两次输入的密码不一致'));
                  },
                }),
              ]}
            >
              <Input.Password placeholder="请再次输入新密码" autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              name="email"
              label="邮箱（推荐设置）"
              extra="设置邮箱可用于找回密码和接收通知，非必填。"
              rules={[{ type: 'email', message: '请输入有效的邮箱地址' }]}
            >
              <Input placeholder="name@example.com（可选）" autoComplete="email" />
            </Form.Item>
            <Form.Item style={{ marginBottom: 0 }}>
              <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                <Button type="primary" htmlType="submit" block loading={submitting}>
                  完成设置
                </Button>
                <Button block icon={<LogoutOutlined />} loading={loggingOut} onClick={() => void handleLogout()}>
                  退出登录并返回登录页
                </Button>
              </Space>
            </Form.Item>
          </Form>
        )}
      </Space>
    </Card>
  );

  if (embedded) {
    // 业务应用 iframe：只给「修改密码」这一张卡片，不渲染 EADAF 任何导航/页脚
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f6f8fa',
          padding: '16px 12px',
          boxSizing: 'border-box',
        }}
      >
        {card}
      </div>
    );
  }

  // 管理台 / OAuth 授权流程：EADAF 登录页同款独立外框（无管理台侧边栏/顶栏）
  return (
    <AuthPageFrame shortName="EADAF" helmetTitle="首次登录 - EADAF">
      {card}
    </AuthPageFrame>
  );
};

export default FirstLogin;
