import {
  PlusOutlined,
  FileDoneOutlined,
  QuestionCircleOutlined,
  UploadOutlined,
  DownloadOutlined,
  IdcardOutlined,
  KeyOutlined,
  SafetyCertificateOutlined,
  LinkOutlined,
  BgColorsOutlined,
} from "@ant-design/icons";
import { AppIcon } from '@/components/AppIcon';
import {
  ActionType,
  PageContainer,
  ProColumns,
  ProForm,
  ProFormText,
  ProFormTextArea,
  ProFormSelect,
  ProFormSwitch,
  ProFormDependency,
  ProFormRadio,
} from '@ant-design/pro-components';
import { UrlSyncedProTable } from '@/components/UrlSyncedProTable';
import { useSetState } from "ahooks";
import { Badge, Button, Modal, Form, Typography, Checkbox, Input, Tooltip, Space, Tag, Switch } from 'antd';
import { message } from '@/utils/antdAppApis';
import React, { useRef, useState, useMemo, useEffect } from "react";
import { useAIChatPrompts, useChatReference } from '@eadaf/ai-base';
import { buildApplicationPrompts } from '@/ai/pageChatPrompts';
import { useNavigate } from 'react-router-dom';
import { tableColumns, SYSTEM_APPLICATION_CODE } from "./Schemas";
import SsoLoginAsideUpload from '@/components/SsoLoginAsideUpload';
import { BizdataScopePickerModal } from '@/components/BizdataScopePicker';
import AppSecretUsageModal from './AppSecretUsageModal';
import { getApplications, putApplicationsId, postApplicationsIdGenerateSecret } from '@/services/EADAF/api/applications';
import ApplicationPermissionsModal from './ApplicationPermissionsModal';
import OrganizationScopeDrawer from './OrganizationScopeDrawer';
import BatchPermissionsExportModal from './BatchPermissionsExportModal';
import PermissionImportModal from './PermissionImportModal';
import './SsoConfigModal.css';
import { isApiSuccess, parseApiListResponse, getApiData } from '@/utils/apiResponse';
import { isMaskedSecret } from '@/utils/secretMask';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { useProTableSearchCollapse } from '@/hooks/useProTableSearchCollapse';
import { TableActionButton, TableActions, TABLE_ACTION_COLUMN_BASE } from '@/components/TableActions';
import { augmentColumnsWithChatReference } from '@/utils/augmentColumnsWithChatReference';
import { buildApplicationReference } from '@/ai/chatReferenceBuilders';

const { Text } = Typography;
const PAGE_SIZE: number = 30;

interface ApplicationRecord extends API.Application {
  application_id: string;
  api_connect_config?: API.APIConnectConfig;
  api_data_scope?: API.APIDataScope;
  builtin_api_scope?: API.BuiltinApiScope;
  outbound_webhook_scope?: API.OutboundWebhookScope;
  bizdata_scope_codes?: string[];
  /** 后端脱敏后仍告知「是否已生成统一密钥」；已生成的密钥只回显掩码 */
  secret_configured?: boolean;
}

/** 预览「跟随本系统域名/IP」时拼出的完整重定向 URI */
function previewSystemHostRedirectUri(suffix: string): string {
  const uri = String(suffix || '').trim();
  if (!uri) return '';
  const { protocol, hostname, host } = window.location;
  if (uri.startsWith(':')) return `${protocol}//${hostname}${uri}`;
  if (uri.startsWith('/')) return `${protocol}//${host}${uri}`;
  return `${protocol}//${hostname}/${uri.replace(/^\//, '')}`;
}

/**
 * 表单项标题行：标题 + 问号提示 + 额外控件（如「启用DEV专用重定向」勾选框）。
 * 复用 antd 的 label 类名，跟其它字段的灰色标题、必填星号保持一致。
 */
const SsoFieldLabel: React.FC<{
  text: string;
  tooltip?: React.ReactNode;
  required?: boolean;
  extra?: React.ReactNode;
}> = ({ text, tooltip, required, extra }) => (
  <div
    className="ant-form-item-label"
    style={{ display: 'flex', alignItems: 'center', gap: 12, maxWidth: '100%', paddingBottom: 8 }}
  >
    <label className={required ? 'ant-form-item-required' : undefined} title={text}>
      {text}
      {tooltip ? (
        <Tooltip title={tooltip}>
          <QuestionCircleOutlined className="ant-form-item-tooltip" />
        </Tooltip>
      ) : null}
    </label>
    {extra}
  </div>
);

/**
 * 一条重定向地址：输入框 + 右侧「自动跟随本系统域名/IP」+ 跟随时的完整地址预览。
 * 生产与 DEV 两行共用，靠字段名区分。
 */
const SsoRedirectUriRow: React.FC<{
  uriName: ['sso_config', string];
  useSystemHostName: ['sso_config', string];
  requiredMessage: string;
}> = ({ uriName, useSystemHostName, requiredMessage }) => {
  const form = Form.useFormInstance();
  const useSystemHost = !!Form.useWatch(useSystemHostName);
  const redirectUri = Form.useWatch(uriName);
  const preview = useSystemHost ? previewSystemHostRedirectUri(redirectUri) : '';
  const skipFirstValidate = useRef(true);

  // 勾选/取消「自动跟随本系统域名/IP」后，地址的合法格式变了：重跑一次校验，别留过期的报错
  useEffect(() => {
    if (skipFirstValidate.current) {
      skipFirstValidate.current = false;
      return;
    }
    const value = form.getFieldValue(uriName);
    if (value === undefined || value === null || value === '') return;
    void form.validateFields([uriName]).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useSystemHost]);

  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, width: '100%' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <Form.Item
          name={uriName}
          rules={[
            { required: true, message: requiredMessage },
            {
              validator: async (_: unknown, value: string) => {
                const v = String(value || '').trim();
                if (!v) return;
                if (useSystemHost) {
                  if (/^https?:\/\//i.test(v)) {
                    throw new Error('已勾选「自动跟随本系统域名/IP」时，请只填端口路径或本机路径，不要填完整域名');
                  }
                  if (v.startsWith(':')) {
                    if (!/^:\d{1,5}(\/[^\s]*)?$/.test(v)) {
                      throw new Error('格式应为 :端口/路径，例如 :13303/auth/callback');
                    }
                    return;
                  }
                  if (v.startsWith('/')) return;
                  throw new Error('请填写以 :端口 或 / 开头的路径后缀');
                }
                try {
                  const u = new URL(v);
                  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
                    throw new Error('invalid');
                  }
                } catch {
                  throw new Error('请输入完整的 http(s) 回调地址');
                }
              },
            },
          ]}
          style={{ marginBottom: 0 }}
        >
          <Input
            allowClear
            placeholder={
              useSystemHost
                ? ':13303/auth/callback 或 /auth/callback'
                : 'https://your-app.com/auth/callback'
            }
          />
        </Form.Item>
        {useSystemHost && preview ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            预览（当前访问）：{' '}
            <Typography.Text code copyable={{ text: preview }} style={{ fontSize: 12 }}>
              {preview}
            </Typography.Text>
          </Typography.Text>
        ) : null}
      </div>
      <Form.Item
        name={useSystemHostName}
        valuePropName="checked"
        style={{ marginBottom: 0, flex: 'none' }}
      >
        <Checkbox style={{ whiteSpace: 'nowrap' }}>自动跟随本系统域名/IP</Checkbox>
      </Form.Item>
    </div>
  );
};

const SsoRedirectUriFields: React.FC = () => {
  const useSystemHost = !!Form.useWatch(['sso_config', 'redirect_uri_use_system_host']);
  const devEnabled = !!Form.useWatch(['sso_config', 'redirect_uri_dev_enabled']);

  return (
    <div className="sso-redirect-fields">
      <Form.Item style={{ marginBottom: 0 }}>
        <SsoFieldLabel
          required
          text="重定向 URI"
          tooltip={
            useSystemHost
              ? '只填端口与路径（或本机路径）。登录/跳转时按当前访问本系统的域名或 IP 自动拼完整地址，适配客户环境 IP 常变。'
              : 'SSO 登录成功后，将携带 Token 跳转到此地址（POST 或 302 方式由跳转模式决定）'
          }
        />
        <SsoRedirectUriRow
          uriName={['sso_config', 'redirect_uri']}
          useSystemHostName={['sso_config', 'redirect_uri_use_system_host']}
          requiredMessage="请输入重定向 URI"
        />
      </Form.Item>
      <div className="sso-dev-toggle" style={{ marginBottom: devEnabled ? 12 : 0 }}>
        <Form.Item
          name={['sso_config', 'redirect_uri_dev_enabled']}
          valuePropName="checked"
          noStyle
        >
          <Checkbox>启用 DEV 专用重定向</Checkbox>
        </Form.Item>
        <Text type="secondary" style={{ fontSize: 12 }}>
          开发模式与部署环境可以分别使用不同的回调地址
        </Text>
      </div>
      {devEnabled ? (
        <div className="sso-dev-redirect">
          <SsoFieldLabel
            required
            text="DEV 专用重定向 URI"
            tooltip="平台跑在开发模式（后端 NODE_ENV=development，即 npm run dev / pm2dev）时，登录成功跳到这里；服务器部署仍用上面的重定向 URI。开发机与部署环境的地址（尤其端口）常不同，两套都填好就不用每次改。"
          />
          <SsoRedirectUriRow
            uriName={['sso_config', 'redirect_uri_dev']}
            useSystemHostName={['sso_config', 'redirect_uri_dev_use_system_host']}
            requiredMessage="请输入 DEV 专用重定向 URI"
          />
        </div>
      ) : null}
    </div>
  );
};

const SsoAsideAssetField: React.FC = () => {
  const kind = Form.useWatch(['sso_config', 'login_page', 'aside_kind']) === 'image' ? 'image' : 'lottie';
  return (
    <Form.Item
      name={['sso_config', 'login_page', kind === 'image' ? 'aside_image' : 'aside_lottie']}
      label={kind === 'image' ? '侧边栏图片' : '侧边栏 Lottie 动画'}
      style={{ marginBottom: 0 }}
    >
      <SsoLoginAsideUpload kind={kind} />
    </Form.Item>
  );
};

const Page: React.FC = () => {
  const actionRef = useRef<ActionType | undefined>(undefined);
  const navigate = useNavigate();
  const [permissionModalVisible, setPermissionModalVisible] = useState(false);
  const [organizationDrawerVisible, setOrganizationDrawerVisible] = useState(false);
  const [batchExportVisible, setBatchExportVisible] = useState(false);
  const [batchImportVisible, setBatchImportVisible] = useState(false);
  const [ssoConfigModalVisible, setSsoConfigModalVisible] = useState(false);
  const [keyManagementModalVisible, setKeyManagementModalVisible] = useState(false);
  const [secretUsageModalVisible, setSecretUsageModalVisible] = useState(false);
  const [scopeModalVisible, setScopeModalVisible] = useState(false);
  const [scopeSaving, setScopeSaving] = useState(false);
  const [currentApplication, setCurrentApplication] = useState<ApplicationRecord | null>(null);
  const [ssoConfigForm] = Form.useForm();
  const { references } = useChatReference();
  const chatPrompts = useMemo(() => buildApplicationPrompts(references), [references]);
  useAIChatPrompts(chatPrompts);
  const search = useProTableSearchCollapse('service-provider.applications', { labelWidth: 120 });
  // 生成成功后本页持有完整密钥；再次打开时后端只回显「头 + ***** + 尾」的掩码
  const displayedAppSecret = currentApplication?.api_connect_config?.app_secret
    || currentApplication?.sso_config?.client_secret;
  const displayedAppSecretMasked = isMaskedSecret(displayedAppSecret);
  const appSecret = displayedAppSecret || '';
  const applicationId = currentApplication?.application_id || '';
  const hasLegacyAppSecret = !appSecret && Boolean(currentApplication?.secret_configured);

  const [state, setState] = useSetState<any>({
    tableColumns: augmentColumnsWithChatReference<ApplicationRecord>(
      [
        ...(tableColumns as ProColumns<ApplicationRecord>[]),
        {
      ...TABLE_ACTION_COLUMN_BASE,
      dataIndex: "option",
      // 8 个图标按钮：图标尺寸由 overrides.scss 的 .table-action-btn 统一控制（12px），
      // 本页不再单独传 size；24px 热区 × 8，列宽 220 刚好放下
      // 图标名必须先在 components/AppIcon/icons.json 收录，否则编译期报错
      width: 220,
      render: (_: unknown, record: ApplicationRecord) => {
        const missingBusinessApiPermission =
          record.code !== SYSTEM_APPLICATION_CODE
          && record.business_api_permission_count === 0;
        return (
        <TableActions>
          <TableActionButton
            title="编辑"
            key="edit"
            icon={<AppIcon icon="ant-design:edit-outlined" />}
            onClick={() => navigate(`/service_provider/${record.application_id}/edit`)}
          />
          <TableActionButton
            title="顶层SKILL"
            key="top-level-skill"
            icon={<AppIcon icon="fluent:lightbulb-sparkle-16-regular" />}
            onClick={() => navigate(`/service_provider/${record.application_id}/top-level-skill`)}
          />
          <TableActionButton
            title="密钥管理(App Secret)"
            key="key-management"
            icon={<AppIcon icon="boxicons:key" />}
            onClick={() => {
              setCurrentApplication(record);
              setKeyManagementModalVisible(true);
            }}
          />
          <TableActionButton
            title="Scope 设置"
            key="scope-config"
            icon={<AppIcon icon="tabler:binary-tree" />}
            disabled={record.code === SYSTEM_APPLICATION_CODE}
            onClick={() => {
              setCurrentApplication(record);
              setScopeModalVisible(true);
            }}
          />
          <Badge dot={missingBusinessApiPermission} color="#faad14" offset={[-2, 2]}>
            <TableActionButton
              title={
                missingBusinessApiPermission
                  ? '应用权限（尚未选择业务数据 API）'
                  : '应用权限'
              }
              key="application-permissions"
              icon={<AppIcon icon="ant-design:api-outlined" />}
              disabled={record.code === SYSTEM_APPLICATION_CODE}
              onClick={() => {
                setCurrentApplication(record);
                setPermissionModalVisible(true);
              }}
            />
          </Badge>
          <TableActionButton
            title="组织范围"
            key="organization-scope"
            icon={<AppIcon icon="fa7-solid:user-group" />}
            disabled={record.code === SYSTEM_APPLICATION_CODE}
            onClick={() => {
              setCurrentApplication(record);
              setOrganizationDrawerVisible(true);
            }}
          />
          <TableActionButton
            title="SSO 配置"
            key="sso-config"
            icon={<AppIcon icon="mdi:account-lock-open-outline" />}
            disabled={record.code === SYSTEM_APPLICATION_CODE}
            onClick={() => {
              setCurrentApplication(record);
        ssoConfigForm.setFieldsValue({
          sso_enabled: record.sso_enabled,
          sso_config: {
            ...record.sso_config,
            redirect_mode: record.sso_config?.redirect_mode ?? 'POST_REDIRECT',
            redirect_uri_use_system_host: !!record.sso_config?.redirect_uri_use_system_host,
            redirect_uri_dev_enabled: !!record.sso_config?.redirect_uri_dev_enabled,
            redirect_uri_dev_use_system_host: !!record.sso_config?.redirect_uri_dev_use_system_host,
            // 未配置过时按「需要验证」展示，与平台默认一致
            login_verify_enabled: record.sso_config?.login_verify_enabled ?? true,
            base_url: window.location.origin,
            client_id: record.code,
            issuer: window.location.origin,
            login_page: {
              theme: 'light',
              aside_kind: 'lottie',
              large_text: false,
              ...record.sso_config?.login_page,
            },
          },
        });

              setSsoConfigModalVisible(true);
            }}
          />
          <TableActionButton
            title="删除"
            key="delete"
            danger
            icon={<AppIcon icon="ant-design:delete-outlined" />}
            disabled={record.code === SYSTEM_APPLICATION_CODE}
            onClick={() => {
              if (record.code === SYSTEM_APPLICATION_CODE) {
                message.warning('系统内置应用不可删除');
                return;
              }
              navigate(`/service_provider/${record.application_id}/delete`);
            }}
          />
        </TableActions>
        );
      },
    },
      ],
      'name',
      buildApplicationReference,
    ),
  });

  const { tableColumns: columns } = state;

  const handleGenerateAppSecret = async () => {
    try {
      if (!currentApplication) return;

      const res = await postApplicationsIdGenerateSecret(
        { id: currentApplication.application_id },
        {}
      );

      if (isApiSuccess(res)) {
        const secret = getApiData<{ app_secret?: string }>(res)?.app_secret;
        if (secret) {
          setCurrentApplication({
            ...currentApplication,
            secret_configured: true,
            api_connect_config: {
              ...currentApplication.api_connect_config,
              app_secret: secret,
            },
            sso_config: {
              ...currentApplication.sso_config,
              protocol: 'OIDC',
              redirect_uri: currentApplication.sso_config?.redirect_uri || '',
              client_secret: secret,
            },
          });
          message.success('生成统一密钥成功');
          if (actionRef.current) {
            actionRef.current.reload();
          }
        } else {
          message.error('生成失败');
        }
      } else {
        message.error((res as { message?: string }).message || '生成失败');
      }
    } catch (e) {
      message.error('生成失败');
    }
  };

  const handleSaveSsoConfig = async () => {
    try {
      if (!currentApplication) return;
      
      const values = await ssoConfigForm.validateFields();
      
      // 密钥（client_secret）只由「密钥管理」生成/轮换；这里不要回传，
      // 否则会把回显的掩码写回库，或把未变更的密钥置空。后端会与旧配置合并。
      const ssoValues: API.SSOConfig = { ...(values.sso_config || {}) };
      delete ssoValues.client_secret;
      const ssoConfig = {
        ...currentApplication.sso_config,
        ...ssoValues,
        protocol: 'OIDC' as const,
        base_url: window.location.origin,
        client_id: currentApplication.code,
        issuer: window.location.origin,
        redirect_uri_use_system_host: !!values.sso_config?.redirect_uri_use_system_host,
        redirect_uri_dev_enabled: !!values.sso_config?.redirect_uri_dev_enabled,
        redirect_uri_dev_use_system_host: !!values.sso_config?.redirect_uri_dev_use_system_host,
      };
      delete ssoConfig.client_secret;
      
      const response = await putApplicationsId(
        { id: currentApplication.application_id || '' },
        {
          sso_enabled: values.sso_enabled,
          sso_config: ssoConfig,
        }
      );

      if (isApiSuccess(response)) {
        message.success('保存成功');
        setSsoConfigModalVisible(false);
        if (actionRef.current) {
          actionRef.current.reload();
        }
      } else {
        message.error(response.message || '保存失败');
      }
    } catch (error) {
      message.error('保存失败');
    }
  };

  return (
    <PageContainer pageHeaderRender={() => {
      return <></>;
    }}>
      <UrlSyncedProTable<ApplicationRecord, API.getApplicationsParams, API.Application>
        defaultPageSize={PAGE_SIZE}
        headerTitle="平台应用"
        actionRef={actionRef}
        rowKey="application_id"
        scroll={{ x: 'max-content' }}
        search={search}
        toolBarRender={() => [
          <Button
            key="batch-export-permissions"
            icon={<DownloadOutlined />}
            onClick={() => setBatchExportVisible(true)}
          >
            批量导出权限
          </Button>,
          <Button
            key="batch-import-permissions"
            icon={<UploadOutlined />}
            onClick={() => setBatchImportVisible(true)}
          >
            批量导入权限
          </Button>,
          <Button
            key="button"
            icon={<PlusOutlined />}
            type="primary" className="btn-gradient-primary"
            onClick={() => navigate('/service_provider/create')}
          >
            新建
          </Button>,
        ]}
        request={async (params) => {
          const { current, pageSize, ...rest } = params;
          try {
            const response = await getApplications({
              page: current,
              size: pageSize,
              ...rest,
            });
            const { items, total, success } = parseApiListResponse<API.Application>(response);
            const mappedItems = items.map((item: API.Application) => ({
              ...item,
              application_id: item.application_id || '',
          sso_config: item.sso_config ? {
            ...item.sso_config,
            redirect_uri: item.sso_config.redirect_uri,
            redirect_mode: item.sso_config.redirect_mode || 'POST_REDIRECT',
            salt: item.sso_config.salt,
            base_url: item.sso_config.base_url,
            client_id: item.sso_config.client_id,
            client_secret: item.sso_config.client_secret,
            issuer: item.sso_config.issuer,
            additional_params: item.sso_config.additional_params,
          } : undefined,
              api_connect_config: item.api_connect_config,
              api_data_scope: item.api_data_scope,
              builtin_api_scope: item.builtin_api_scope,
              outbound_webhook_scope: item.outbound_webhook_scope,
            } as ApplicationRecord));
            return {
              data: mappedItems,
              success,
              total,
            };
          } catch (error) {
            return {
              data: [],
              success: false,
              total: 0,
            };
          }
        }}
        columns={columns}
        options={DEFAULT_PRO_TABLE_OPTIONS}
      />

      <ApplicationPermissionsModal
        open={permissionModalVisible}
        application={currentApplication}
        onClose={() => setPermissionModalVisible(false)}
        onSaved={() => {
          actionRef.current?.reload();
        }}
      />

      <OrganizationScopeDrawer
        open={organizationDrawerVisible}
        application={currentApplication}
        onClose={() => setOrganizationDrawerVisible(false)}
        onChanged={() => {
          actionRef.current?.reload();
        }}
      />

      <BatchPermissionsExportModal
        open={batchExportVisible}
        onClose={() => setBatchExportVisible(false)}
      />

      <PermissionImportModal
        open={batchImportVisible}
        target={{ mode: 'batch' }}
        onClose={() => setBatchImportVisible(false)}
        onImported={() => {
          actionRef.current?.reload();
        }}
      />

      <Modal
        title={currentApplication?.code ? `${currentApplication.code} SSO 配置` : 'SSO 配置'}
        open={ssoConfigModalVisible}
        onCancel={() => setSsoConfigModalVisible(false)}
        width={920}
        centered
        onOk={handleSaveSsoConfig}
        okText="保存"
        cancelText="取消"
        styles={{ body: { maxHeight: '76vh', overflowY: 'auto' } }}
      >
        <ProForm
          form={ssoConfigForm}
          submitter={false}
          layout="vertical"
        >
          <ProFormDependency name={['sso_enabled']}>
            {({ sso_enabled }) => {
              const enabled = Boolean(sso_enabled);
              return (
                <div className="sso-config-content">
                  <div className="sso-config-status">
                    <div className="sso-config-status__head">
                      <div className="sso-config-status__title">
                        <SafetyCertificateOutlined
                          style={{ color: enabled ? '#52c41a' : '#faad14' }}
                        />
                        <Text strong style={{ fontSize: 14 }}>
                          SSO 登录
                        </Text>
                        <Tag
                          color={enabled ? 'green' : 'orange'}
                          style={{ marginInlineEnd: 0 }}
                        >
                          {enabled ? '已启用' : '未启用'}
                        </Tag>
                      </div>
                      <div className="sso-config-status__switch">
                        <Text>启用 SSO</Text>
                        <Form.Item name="sso_enabled" valuePropName="checked" noStyle>
                          <Switch checkedChildren="开" unCheckedChildren="关" />
                        </Form.Item>
                      </div>
                    </div>
                    <Text type="secondary" style={{ fontSize: 12, lineHeight: 1.7 }}>
                      {enabled
                        ? '用户可通过统一身份认证（OIDC）登录本应用；在下方维护回调地址和登录页外观。'
                        : '开启后，用户可通过统一身份认证（OIDC）登录本应用。'}
                    </Text>
                  </div>

                  {enabled ? (
                    <>
                      <section className="sso-section-card">
                        <div className="sso-section-card__header">
                          <LinkOutlined className="sso-section-card__icon" />
                          <Text strong>重定向配置</Text>
                          <Text type="secondary" className="sso-section-card__desc">
                            登录成功后把用户带回应用的地址
                          </Text>
                        </div>
                        <SsoRedirectUriFields />
                        <div className="sso-mode-grid">
                          <ProFormSelect
                            name={['sso_config', 'redirect_mode']}
                            label="跳转模式"
                            valueEnum={{
                              'POST_REDIRECT': 'POST 跳转',
                              'HEADER_REDIRECT': '302 重定向 + URL参数',
                            }}
                            initialValue="POST_REDIRECT"
                            tooltip="POST跳转模式：JWT信息在请求体中传递；302重定向模式：JWT信息在URL参数中传递"
                          />
                          <ProFormTextArea
                            name={['sso_config', 'additional_params']}
                            label="额外参数"
                            placeholder='{"scope": "openid profile email", "response_type": "code"}'
                            tooltip="其他SSO协议特定的参数，JSON格式"
                            rows={3}
                          />
                        </div>
                      </section>

                      <section className="sso-section-card">
                        <div className="sso-section-card__header">
                          <BgColorsOutlined className="sso-section-card__icon" />
                          <Text strong>登录页外观</Text>
                          <Text type="secondary" className="sso-section-card__desc">
                            登录页的主题、文案与侧边栏素材
                          </Text>
                        </div>
                        <div className="sso-login-layout">
                          <div className="sso-login-fields">
                            <ProFormSwitch
                              name={['sso_config', 'login_verify_enabled']}
                              label="登录时验证是人类"
                              tooltip="开启后登录页需滑动验证通过才能登录；内部应用可关闭，登录将直接进行（密码校验与登录失败次数限制不受影响）"
                            />
                            <ProFormText
                              name={['sso_config', 'login_page', 'subtitle']}
                              label="登录页副标题"
                              placeholder="选填，不填则不显示"
                              tooltip="显示在应用名称下方。不填写则不展示副标题，不会使用应用描述。"
                              fieldProps={{ maxLength: 80, showCount: true }}
                            />
                            <ProFormRadio.Group
                              name={['sso_config', 'login_page', 'theme']}
                              label="页面主题"
                              radioType="button"
                              options={[
                                { label: '浅色', value: 'light' },
                                { label: '深色', value: 'dark' },
                                { label: '跟随系统', value: 'system' },
                              ]}
                              tooltip="SSO 登录页的配色：浅色、深色，或跟随设备系统外观"
                            />
                            <Form.Item
                              name={['sso_config', 'login_page', 'large_text']}
                              valuePropName="checked"
                              style={{ marginBottom: 0 }}
                            >
                              <Checkbox>使用更大的文字（适合 Pad 显示，文字放大一号）</Checkbox>
                            </Form.Item>
                          </div>
                          <div className="sso-aside-panel">
                            <ProFormRadio.Group
                              name={['sso_config', 'login_page', 'aside_kind']}
                              label="左侧侧边栏素材"
                              radioType="button"
                              options={[
                                { label: 'Lottie 动画', value: 'lottie' },
                                { label: '图片', value: 'image' },
                              ]}
                              tooltip="选择上传 Lottie JSON 动画，或静态图片（支持 SVG）"
                            />
                            <SsoAsideAssetField />
                          </div>
                        </div>
                      </section>
                    </>
                  ) : (
                    <div className="sso-config-empty">
                      <Text type="secondary">启用 SSO 后，可配置重定向地址与登录页外观。</Text>
                    </div>
                  )}
                </div>
              );
            }}
          </ProFormDependency>
        </ProForm>
      </Modal>

      <Modal
        title="密钥管理(App Secret)"
        open={keyManagementModalVisible}
        onCancel={() => setKeyManagementModalVisible(false)}
        width={640}
        footer={null}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div
            style={{
              border: '1px solid #e6f0ff',
              background: '#f7fbff',
              borderRadius: 10,
              padding: '16px 18px',
            }}
          >
            <Space size={6} style={{ marginBottom: 8 }}>
              <IdcardOutlined style={{ color: '#1677ff' }} />
              <Text strong>Application ID</Text>
            </Space>
            <div
              style={{
                padding: '10px 12px',
                background: '#fff',
                border: '1px solid #e8e8e8',
                borderRadius: 8,
              }}
            >
              <Text
                copyable={applicationId ? { text: applicationId } : false}
                style={{
                  fontSize: 14,
                  wordBreak: 'break-all',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                }}
              >
                {applicationId || '—'}
              </Text>
            </div>

            <div style={{ borderTop: '1px dashed #d9e6f7', marginTop: 16, paddingTop: 16 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 8,
                }}
              >
                <Space size={6}>
                  <FileDoneOutlined
                    style={{
                      color: appSecret ? '#52c41a' : hasLegacyAppSecret ? '#faad14' : '#bfbfbf',
                    }}
                  />
                  <Text strong>
                    {appSecret
                      ? '已生成的密钥（App Secret）'
                      : hasLegacyAppSecret
                        ? '已生成统一密钥'
                        : '应用密钥'}
                  </Text>
                </Space>
                <Tag
                  color={appSecret ? 'green' : hasLegacyAppSecret ? 'orange' : 'default'}
                  style={{ marginInlineEnd: 0 }}
                >
                  {appSecret ? '已生成' : hasLegacyAppSecret ? '旧版数据' : '未生成'}
                </Tag>
              </div>

              {appSecret ? (
                <>
                  <div
                    style={{
                      padding: '10px 12px',
                      background: '#fff',
                      border: '1px solid #e8e8e8',
                      borderRadius: 8,
                    }}
                  >
                    <Text
                      copyable={displayedAppSecretMasked ? false : { text: appSecret }}
                      style={{
                        fontSize: 14,
                        wordBreak: 'break-all',
                        fontFamily:
                          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                      }}
                    >
                      {appSecret}
                    </Text>
                  </div>
                  <div
                    style={{
                      marginTop: 8,
                      fontSize: 12,
                      color: 'rgba(0,0,0,0.45)',
                      lineHeight: 1.7,
                    }}
                  >
                    {displayedAppSecretMasked
                      ? '仅显示头尾用于辨认；完整密钥只在生成时显示一次，遗失请重新生成（旧密钥立即失效）。'
                      : '请立即复制保存；关闭后再次打开只显示掩码。'}
                  </div>
                </>
              ) : hasLegacyAppSecret ? (
                <div
                  style={{
                    padding: '10px 12px',
                    background: '#fffbe6',
                    border: '1px solid #ffe58f',
                    borderRadius: 8,
                    fontSize: 12,
                    lineHeight: 1.7,
                    color: 'rgba(0,0,0,0.65)',
                  }}
                >
                  当前密钥是旧版数据，无法回显掩码；如已遗失请重新生成（旧密钥立即失效）。
                </div>
              ) : (
                <div
                  style={{
                    padding: '14px 12px',
                    background: '#fff',
                    border: '1px dashed #d9d9d9',
                    borderRadius: 8,
                    fontSize: 12,
                    textAlign: 'center',
                    color: 'rgba(0,0,0,0.45)',
                  }}
                >
                  尚未生成 App Secret，点击下方「生成密钥」创建。
                </div>
              )}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <Space size={8} wrap>
              <Button type="primary" icon={<KeyOutlined />} onClick={handleGenerateAppSecret}>
                生成密钥
              </Button>
              <Button
                icon={<QuestionCircleOutlined />}
                onClick={() => setSecretUsageModalVisible(true)}
              >
                密钥使用说明
              </Button>
            </Space>
            <Text
              type="secondary"
              style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <SafetyCertificateOutlined /> 同时用于 API 认证与 SSO 认证
            </Text>
          </div>
        </div>
      </Modal>

      <AppSecretUsageModal
        open={secretUsageModalVisible}
        application={currentApplication}
        onClose={() => setSecretUsageModalVisible(false)}
      />

      <BizdataScopePickerModal
        open={scopeModalVisible}
        title={currentApplication ? `Scope 设置 - ${currentApplication.name}` : 'Scope 设置'}
        value={currentApplication?.bizdata_scope_codes || []}
        onCancel={() => setScopeModalVisible(false)}
        onOk={async (codes) => {
          if (!currentApplication?.application_id) return;
          try {
            setScopeSaving(true);
            const res = await putApplicationsId(
              { id: currentApplication.application_id },
              { bizdata_scope_codes: codes },
            );
            if (isApiSuccess(res)) {
              message.success('Scope 已保存');
              setScopeModalVisible(false);
              actionRef.current?.reload();
            } else {
              message.error('保存失败');
            }
          } catch {
            message.error('保存失败');
          } finally {
            setScopeSaving(false);
          }
        }}
      />
    </PageContainer>
  );
};

export default Page;
