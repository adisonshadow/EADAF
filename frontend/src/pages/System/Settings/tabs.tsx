import { Alert, Button, Card, Input, InputNumber, Modal, Segmented, Select, Space, Switch, Table, Tag, Typography, Upload, theme } from 'antd';
import type { UploadFile } from 'antd';
import { InboxOutlined } from '@ant-design/icons';
import { message, modal } from '@/utils/antdAppApis';
import React, { useCallback, useEffect, useState } from 'react';
import { Cron } from 'react-js-cron';
import 'react-js-cron/dist/styles.css';
import {
  getSystemBackups,
  getSystemFeatures,
  postSystemBackupRestore,
  postSystemBackupRun,
  putSystemFeatures,
} from '@/services/EADAF/api/system';
import { getUsers } from '@/services/EADAF/api/users';
import { THREE_MEMBER_ROLE_OPTIONS, type ThreeMemberRole } from '@/utils/threeMember';
import { useInitialState } from '@/providers/InitialStateProvider';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import { formatCronSummary } from '@/utils/cron';
import { useUiTheme, type UiThemePreference } from '@/theme/uiTheme';
import {
  IMAGE_FORMAT_OPTIONS,
  resolveFileStorageSettings,
  type FileStorageSettings,
} from '@/utils/fileStorage';
import {
  PRO_TABLE_DENSITY_OPTIONS,
  useProTableDensity,
  type ProTableDensity,
} from '@/theme/proTableDensity';
import { useSecurityAdminReadOnly } from '@/hooks/useSecurityAdminReadOnly';

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const DEFAULT_AUTO_BACKUP_CRON = '0 3 * * *';

const UI_THEME_OPTIONS: { label: string; value: UiThemePreference }[] = [
  { label: '跟随系统', value: 'system' },
  { label: '浅色', value: 'light' },
  { label: '深色', value: 'dark' },
];

/** 导航位置：顶部（默认）/ 左侧。存服务端，全站生效 */
const NAV_LAYOUT_OPTIONS: { label: string; value: 'top' | 'side' }[] = [
  { label: '顶部导航', value: 'top' },
  { label: '左侧导航', value: 'side' },
];

const LOG_SIZE_UNITS = [
  { label: 'MB', value: 'm' },
  { label: 'GB', value: 'g' },
];

const LOGIN_TTL_UNITS = [
  { label: '分钟', value: 'm' },
  { label: '小时', value: 'h' },
  { label: '天', value: 'd' },
];

function splitDuration(value: string | undefined, fallback: { amount: number; unit: 'm' | 'h' | 'd' }) {
  const match = String(value || '').trim().toLowerCase().match(/^(\d+)([mhd])$/);
  if (!match) return fallback;
  return { amount: Number(match[1]), unit: match[2] as 'm' | 'h' | 'd' };
}

function splitLogSize(value?: string) {
  const match = String(value || '20m').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)([mg])$/);
  if (!match) return { amount: 20, unit: 'm' as const };
  return { amount: Number(match[1]), unit: match[2] as 'm' | 'g' };
}

export const GeneralSettingsTab: React.FC = () => {
  const { token } = theme.useToken();
  const { preference, setPreference } = useUiTheme();
  const { density, setDensity } = useProTableDensity();
  const { initialState, setInitialState, refresh } = useInitialState();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState(initialState?.systemFeatures?.version || '');
  const [metadataEnabled, setMetadataEnabled] = useState(
    initialState?.systemFeatures?.metadataEnabled ?? false,
  );
  const initialSize = splitLogSize(initialState?.systemFeatures?.logMaxSize);
  const [logAmount, setLogAmount] = useState(initialSize.amount);
  const [logUnit, setLogUnit] = useState<'m' | 'g'>(initialSize.unit);
  const [logRetentionDays, setLogRetentionDays] = useState(
    initialState?.systemFeatures?.logRetentionDays ?? 14,
  );
  const [logErrorRetentionDays, setLogErrorRetentionDays] = useState(
    initialState?.systemFeatures?.logErrorRetentionDays ?? 30,
  );
  const [logZippedArchive, setLogZippedArchive] = useState(
    initialState?.systemFeatures?.logZippedArchive ?? true,
  );
  const [logRotationIsCustom, setLogRotationIsCustom] = useState(
    Boolean(initialState?.systemFeatures?.logRotationIsCustom),
  );
  const [logSaving, setLogSaving] = useState(false);
  const initialFileStorage = resolveFileStorageSettings(
    initialState?.systemFeatures?.fileStorage,
  );
  const [fileStorageImageMaxMb, setFileStorageImageMaxMb] = useState(
    initialFileStorage.imageMaxMb,
  );
  const [fileStorageDocumentMaxMb, setFileStorageDocumentMaxMb] = useState(
    initialFileStorage.documentMaxMb,
  );
  const [fileStorageVideoMaxMb, setFileStorageVideoMaxMb] = useState(
    initialFileStorage.videoMaxMb,
  );
  const [fileStorageImageFormats, setFileStorageImageFormats] = useState<string[]>(
    initialFileStorage.imageFormats,
  );
  const [fileStorageImageCompress, setFileStorageImageCompress] = useState(
    initialFileStorage.imageCompress,
  );
  const [fileStorageIsCustom, setFileStorageIsCustom] = useState(
    Boolean(initialState?.systemFeatures?.fileStorage?.isCustom),
  );
  const fileStorageInfo = initialState?.systemFeatures?.fileStorage?.info;
  const fileStorageHardMaxMb = fileStorageInfo?.hardMaxMb || 5120;
  const [fileStorageSaving, setFileStorageSaving] = useState(false);
  const [threeMemberEnabled, setThreeMemberEnabled] = useState(
    Boolean(initialState?.systemFeatures?.threeMemberEnabled),
  );
  const [threeMemberDisablePending, setThreeMemberDisablePending] = useState(
    Boolean(initialState?.systemFeatures?.threeMemberDisablePending),
  );
  const [navLayout, setNavLayout] = useState<'top' | 'side'>(
    initialState?.systemFeatures?.navLayout === 'side' ? 'side' : 'top',
  );
  const [navLayoutSaving, setNavLayoutSaving] = useState(false);
  const initialAccessTtl = splitDuration(initialState?.systemFeatures?.jwtExpiresIn, { amount: 24, unit: 'h' });
  const initialRefreshTtl = splitDuration(initialState?.systemFeatures?.jwtRefreshExpiresIn, { amount: 7, unit: 'd' });
  const [accessAmount, setAccessAmount] = useState(initialAccessTtl.amount);
  const [accessUnit, setAccessUnit] = useState<'m' | 'h' | 'd'>(initialAccessTtl.unit);
  const [refreshAmount, setRefreshAmount] = useState(initialRefreshTtl.amount);
  const [refreshUnit, setRefreshUnit] = useState<'m' | 'h' | 'd'>(initialRefreshTtl.unit);
  const [jwtExpiresInIsCustom, setJwtExpiresInIsCustom] = useState(
    Boolean(initialState?.systemFeatures?.jwtExpiresInIsCustom),
  );
  const [jwtRefreshExpiresInIsCustom, setJwtRefreshExpiresInIsCustom] = useState(
    Boolean(initialState?.systemFeatures?.jwtRefreshExpiresInIsCustom),
  );
  const [authTokenSaving, setAuthTokenSaving] = useState(false);
  const [allowBrowserApiKey, setAllowBrowserApiKey] = useState(
    Boolean(initialState?.systemFeatures?.allowBrowserApiKey),
  );
  const [assignOpen, setAssignOpen] = useState(false);
  const [userOptions, setUserOptions] = useState<{ label: string; value: string }[]>([]);
  const [assignments, setAssignments] = useState<Record<ThreeMemberRole, string>>({
    system_admin: '',
    security_admin: '',
    auditor: '',
  });
  const memberRole = initialState?.currentUser?.three_member_role || null;
  const readOnly = useSecurityAdminReadOnly();
  // 三员开启时只有系统管理员能发起关闭（提交后进入审批）；
  // 安全保密管理员只在「三员 → 审批」里批准或驳回，避免自己审自己。
  const canGovern = !readOnly && (!threeMemberEnabled || memberRole === 'system_admin');
  const canMaintain = !readOnly && (!threeMemberEnabled || memberRole === 'system_admin');

  const applyLogFields = (data?: API.SystemFeatures) => {
    const size = splitLogSize(data?.logMaxSize);
    setLogAmount(size.amount);
    setLogUnit(size.unit);
    setLogRetentionDays(data?.logRetentionDays ?? 14);
    setLogErrorRetentionDays(data?.logErrorRetentionDays ?? 30);
    setLogZippedArchive(data?.logZippedArchive !== false);
    setLogRotationIsCustom(Boolean(data?.logRotationIsCustom));
  };

  const applyAuthTokenFields = (data?: API.SystemFeatures) => {
    const access = splitDuration(data?.jwtExpiresIn, { amount: 24, unit: 'h' });
    const refresh = splitDuration(data?.jwtRefreshExpiresIn, { amount: 7, unit: 'd' });
    setAccessAmount(access.amount);
    setAccessUnit(access.unit);
    setRefreshAmount(refresh.amount);
    setRefreshUnit(refresh.unit);
    setJwtExpiresInIsCustom(Boolean(data?.jwtExpiresInIsCustom));
    setJwtRefreshExpiresInIsCustom(Boolean(data?.jwtRefreshExpiresInIsCustom));
    setAllowBrowserApiKey(Boolean(data?.allowBrowserApiKey));
  };

  const applyFileStorageFields = (data?: API.FileStorageFeature) => {
    const settings: FileStorageSettings = resolveFileStorageSettings(data);
    setFileStorageImageMaxMb(settings.imageMaxMb);
    setFileStorageDocumentMaxMb(settings.documentMaxMb);
    setFileStorageVideoMaxMb(settings.videoMaxMb);
    setFileStorageImageFormats(settings.imageFormats);
    setFileStorageImageCompress(settings.imageCompress);
    setFileStorageIsCustom(Boolean(data?.isCustom));
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getSystemFeatures();
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setVersion(data?.version || '');
        setMetadataEnabled(Boolean(data?.metadataEnabled));
        setThreeMemberEnabled(Boolean(data?.threeMemberEnabled));
        setThreeMemberDisablePending(Boolean(data?.threeMemberDisablePending));
        setNavLayout(data?.navLayout === 'side' ? 'side' : 'top');
        applyAuthTokenFields(data);
        applyLogFields(data);
        applyFileStorageFields(data?.fileStorage);
        setInitialState((prev) =>
          prev
            ? {
                ...prev,
                systemFeatures: { ...prev.systemFeatures, ...data },
              }
            : prev,
        );
      }
    } finally {
      setLoading(false);
    }
  }, [setInitialState]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveLogRotation = async (body: API.SystemFeatures) => {
    setLogSaving(true);
    try {
      const res = await putSystemFeatures(body);
      if (res.code === 202) {
        message.info(res.message || '已提交审批');
        return;
      }
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        applyLogFields(data);
        setInitialState((prev) =>
          prev ? { ...prev, systemFeatures: { ...prev.systemFeatures, ...data } } : prev,
        );
        message.success(body.logRotationReset ? '已恢复默认日志配置' : '日志配置已保存');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setLogSaving(false);
    }
  };

  const saveFileStorage = async (reset = false) => {
    setFileStorageSaving(true);
    try {
      const res = await putSystemFeatures(
        reset
          ? { fileStorageReset: true }
          : {
            fileStorage: {
              imageMaxMb: fileStorageImageMaxMb,
              documentMaxMb: fileStorageDocumentMaxMb,
              videoMaxMb: fileStorageVideoMaxMb,
              imageFormats: fileStorageImageFormats,
              imageCompress: fileStorageImageCompress,
            },
          },
      );
      if (res.code === 202) {
        message.info(res.message || '已提交审批');
        return;
      }
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        applyFileStorageFields(data?.fileStorage);
        setInitialState((prev) =>
          prev
            ? {
                ...prev,
                systemFeatures: {
                  ...prev.systemFeatures,
                  fileStorage: data?.fileStorage,
                },
              }
            : prev,
        );
        message.success(reset ? '已恢复默认文件存储设置' : '文件存储设置已保存');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setFileStorageSaving(false);
    }
  };

  const openAssignModal = async () => {
    const res = await getUsers({ page: 1, size: 500, status: 'ACTIVE' });
    const items = isApiSuccess(res) ? (getApiData<{ items?: API.User[] }>(res)?.items || []) : [];
    setUserOptions(items.map((user) => ({
      value: String(user.user_id || ''),
      label: `${user.name || user.username}（${user.username}）`,
    })).filter((item) => item.value));
    setAssignOpen(true);
  };

  const saveThreeMember = async (enabled: boolean) => {
    setSaving(true);
    try {
      const res = await putSystemFeatures(enabled
        ? { threeMemberEnabled: true, threeMemberAssignments: assignments }
        : { threeMemberEnabled: false });
      if (res.code === 202) {
        setAssignOpen(false);
        if (!enabled) {
          setThreeMemberDisablePending(true);
          setInitialState((prev) =>
            prev
              ? {
                  ...prev,
                  systemFeatures: { ...prev.systemFeatures, threeMemberDisablePending: true },
                }
              : prev,
          );
        }
        message.info(res.message || '已提交审批，请等待安全保密管理员处理');
        return;
      }
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setThreeMemberEnabled(Boolean(data?.threeMemberEnabled));
        setThreeMemberDisablePending(Boolean(data?.threeMemberDisablePending));
        setAssignOpen(false);
        message.success(enabled ? '已启用三员管理' : '已关闭三员管理，系统管理员与安全保密管理员已获得超级管理员角色');
        await refresh();
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  const saveAuthToken = async (reset = false) => {
    setAuthTokenSaving(true);
    try {
      const res = await putSystemFeatures(reset
        ? { jwtExpiresInReset: true }
        : {
          jwtExpiresIn: `${accessAmount}${accessUnit}`,
          jwtRefreshExpiresIn: `${refreshAmount}${refreshUnit}`,
        });
      if (res.code === 202) {
        message.info(res.message || '已提交审批');
        return;
      }
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        applyAuthTokenFields(data);
        setInitialState((prev) =>
          prev ? { ...prev, systemFeatures: { ...prev.systemFeatures, ...data } } : prev,
        );
        message.success(reset ? '已恢复系统默认的登录有效期' : '登录有效期已保存');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setAuthTokenSaving(false);
    }
  };

  const handleBrowserApiKeyChange = async (checked: boolean) => {
    setSaving(true);
    try {
      const res = await putSystemFeatures({ allowBrowserApiKey: checked });
      if (res.code === 202) {
        message.info(res.message || '已提交审批');
        return;
      }
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setAllowBrowserApiKey(Boolean(data?.allowBrowserApiKey));
        setInitialState((prev) =>
          prev
            ? {
                ...prev,
                systemFeatures: {
                  ...prev.systemFeatures,
                  ...data,
                  allowBrowserApiKey: Boolean(data?.allowBrowserApiKey),
                },
              }
            : prev,
        );
        message.success('已保存');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleMetadataChange = async (checked: boolean) => {
    setSaving(true);
    try {
      const res = await putSystemFeatures({ metadataEnabled: checked });
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setVersion(data?.version || '');
        setMetadataEnabled(Boolean(data?.metadataEnabled));
        setInitialState((prev) =>
          prev
            ? {
                ...prev,
                systemFeatures: {
                  ...prev.systemFeatures,
                  ...data,
                  metadataEnabled: Boolean(data?.metadataEnabled),
                },
              }
            : prev,
        );
        message.success('已保存');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  /** 导航位置：存服务端 system_features.navLayout，保存成功后立刻套到 AppLayout，不用刷新 */
  const handleNavLayoutChange = async (value: 'top' | 'side') => {
    if (value === navLayout) return;
    const previous = navLayout;
    setNavLayout(value);
    setNavLayoutSaving(true);
    try {
      const res = await putSystemFeatures({ navLayout: value });
      if (res.code === 202) {
        setNavLayout(previous);
        message.info(res.message || '已提交审批');
        return;
      }
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        const next: 'top' | 'side' = data?.navLayout === 'side' ? 'side' : 'top';
        setNavLayout(next);
        setInitialState((prev) =>
          prev ? { ...prev, systemFeatures: { ...prev.systemFeatures, navLayout: next } } : prev,
        );
        message.success('导航位置已保存，已全站生效');
      } else {
        setNavLayout(previous);
        message.error(res.message || '保存失败');
      }
    } catch {
      setNavLayout(previous);
    } finally {
      setNavLayoutSaving(false);
    }
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Card title="系统">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <Typography.Text strong>当前版本</Typography.Text>
            <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
              当前运行的平台版本
            </div>
          </div>
          <Typography.Text>{loading && !version ? '…' : version || '-'}</Typography.Text>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: token.margin }}>
          <div>
            <Space size={token.marginXXS} align="center">
              <Typography.Text strong>是否启用三员管理</Typography.Text>
              {threeMemberDisablePending && <Tag color="processing">待审批</Tag>}
            </Space>
            <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
              涉密 / 等保的职责分离。关闭时与现在完全一样；开启后按系统管理员、安全保密管理员、安全审计员隔离菜单
            </div>
            {threeMemberDisablePending && (
              <div style={{ color: token.colorWarning, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                关闭申请已提交，等待安全保密管理员在「三员 → 审批」中处理；批准后系统管理员、安全保密管理员都会获得超级管理员角色
              </div>
            )}
            {threeMemberEnabled && memberRole === 'security_admin' && !threeMemberDisablePending && (
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                关闭申请由系统管理员提交，您可在「三员 → 审批」中批准或驳回
              </div>
            )}
          </div>
          <Switch
            checked={threeMemberEnabled}
            loading={saving || loading}
            disabled={!canGovern || threeMemberDisablePending}
            onChange={(checked) => {
              if (checked) {
                void openAssignModal();
                return;
              }
              void saveThreeMember(false);
            }}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: token.margin }}>
          <div>
            <Typography.Text strong>是否启用元数据</Typography.Text>
            <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
              开启后，业务数据菜单将显示「数据标准」与「元数据」，并可在模型/指标/枚举中编辑元数据
            </div>
          </div>
          <Switch
            checked={metadataEnabled}
            loading={saving || loading}
            disabled={!canMaintain}
            onChange={(checked) => void handleMetadataChange(checked)}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: token.margin }}>
          <div>
            <Typography.Text strong>允许保存API Key到浏览器</Typography.Text>
            <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
              开启后，添加、列表和编辑 AI 服务商时可以选「只存储API Key在浏览器」。选中的密钥只留在本机，不写入数据库
            </div>
          </div>
          <Switch
            checked={allowBrowserApiKey}
            loading={saving || loading}
            disabled={!canMaintain}
            onChange={(checked) => void handleBrowserApiKeyChange(checked)}
          />
        </div>
        <Modal
          title="指定三类三员"
          open={assignOpen}
          confirmLoading={saving}
          onCancel={() => setAssignOpen(false)}
          onOk={() => void saveThreeMember(true)}
          okText="启用"
        >
          <Typography.Paragraph type="secondary">
            三类必须是三个不同的在职用户。请把当前账号放进其中一类，否则启用后将进不了管理功能。
          </Typography.Paragraph>
          <Space orientation="vertical" style={{ width: '100%' }} size="middle">
            {THREE_MEMBER_ROLE_OPTIONS.map((option) => (
              <div key={option.value}>
                <div style={{ marginBottom: token.marginXXS }}>{option.label}</div>
                <Select
                  style={{ width: '100%' }}
                  placeholder="选择用户"
                  options={userOptions}
                  value={assignments[option.value] || undefined}
                  onChange={(value) => setAssignments((prev) => ({ ...prev, [option.value]: value }))}
                  showSearch
                  optionFilterProp="label"
                />
              </div>
            ))}
          </Space>
        </Modal>
      </Card>
      <Card title="登录有效期">
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {jwtExpiresInIsCustom || jwtRefreshExpiresInIsCustom
              ? '当前使用这里保存的时间，只影响之后新的登录。已经登录的用户要重新登录后才按新时间计算。'
              : '当前使用系统默认时间。在这里保存后，以填写的时间为准，只影响之后新的登录。'}
          </Typography.Text>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>访问令牌</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                这次登录保持多久。到期后如果还能续期，会自动换新，不用重新输入密码
              </div>
            </div>
            <Space.Compact>
              <InputNumber
                min={1}
                max={3650}
                value={accessAmount}
                disabled={!canMaintain}
                onChange={(value) => setAccessAmount(typeof value === 'number' ? value : 1)}
              />
              <Select
                value={accessUnit}
                options={LOGIN_TTL_UNITS}
                disabled={!canMaintain}
                onChange={(value) => setAccessUnit(value)}
                style={{ width: 88 }}
              />
            </Space.Compact>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>刷新令牌</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                多久之内不用重新输入密码。过了这个时间必须重新登录。
              </div>
            </div>
            <Space.Compact>
              <InputNumber
                min={1}
                max={3650}
                value={refreshAmount}
                disabled={!canMaintain}
                onChange={(value) => setRefreshAmount(typeof value === 'number' ? value : 1)}
              />
              <Select
                value={refreshUnit}
                options={LOGIN_TTL_UNITS}
                disabled={!canMaintain}
                onChange={(value) => setRefreshUnit(value)}
                style={{ width: 88 }}
              />
            </Space.Compact>
          </div>
          <Space>
            <Button
              type="primary"
              loading={authTokenSaving}
              disabled={!canMaintain}
              onClick={() => void saveAuthToken(false)}
            >
              保存
            </Button>
            <Button
              disabled={!canMaintain || (!jwtExpiresInIsCustom && !jwtRefreshExpiresInIsCustom) || authTokenSaving}
              onClick={() => void saveAuthToken(true)}
            >
              恢复默认
            </Button>
          </Space>
        </Space>
      </Card>
      <Card title="样式">
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <Typography.Text strong>导航位置</Typography.Text>
              <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
                全站生效（保存到服务端）。左侧为折叠式侧边菜单；顶部为一级横排、二级在下拉里。
                两种位置的菜单项与图标一致
              </div>
            </div>
            <Segmented
              options={NAV_LAYOUT_OPTIONS}
              value={navLayout}
              disabled={!canMaintain || navLayoutSaving}
              onChange={(value) => void handleNavLayoutChange(value as 'top' | 'side')}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <Typography.Text strong>界面主题</Typography.Text>
              <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
                仅保存在本浏览器；跟随系统时会随操作系统浅色/深色自动切换
              </div>
            </div>
            <Segmented
              options={UI_THEME_OPTIONS}
              value={preference}
              onChange={(value) => setPreference(value as UiThemePreference)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <Typography.Text strong>表格密度</Typography.Text>
              <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
                统一应用到站内所有数据表格（工具栏已不再提供密度按钮）；仅保存在本浏览器
              </div>
            </div>
            <Segmented
              options={PRO_TABLE_DENSITY_OPTIONS}
              value={density}
              onChange={(value) => setDensity(value as ProTableDensity)}
            />
          </div>
        </Space>
      </Card>
      <Card title="文件存储">
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {fileStorageIsCustom
              ? '当前使用这里保存的上限，保存后立即作用于所有上传通道。'
              : '当前使用代码默认值。保存后改为这里的配置，并立即作用于所有上传通道，无需重启。'}
            上限由服务端在写入 MinIO 前校验；图片、文档之外的视频/音频/压缩包等统一按「视频/大文件」上限。
          </Typography.Text>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>图片上限</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                头像、应用 Logo、登录页插图等展示类图片；同时约束下方允许的格式
              </div>
            </div>
            <InputNumber
              min={1}
              max={fileStorageHardMaxMb}
              addonAfter="MB"
              value={fileStorageImageMaxMb}
              disabled={!canMaintain}
              onChange={(value) => setFileStorageImageMaxMb(typeof value === 'number' ? value : 1)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>文档上限</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                PDF、Word、Excel、PPT、纯文本等文档类文件
              </div>
            </div>
            <InputNumber
              min={1}
              max={fileStorageHardMaxMb}
              addonAfter="MB"
              value={fileStorageDocumentMaxMb}
              disabled={!canMaintain}
              onChange={(value) => setFileStorageDocumentMaxMb(typeof value === 'number' ? value : 1)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>视频 / 大文件上限</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                视频、音频、压缩包、安装包，以及未归到图片/文档的其它类型
              </div>
            </div>
            <InputNumber
              min={1}
              max={fileStorageHardMaxMb}
              addonAfter="MB"
              value={fileStorageVideoMaxMb}
              disabled={!canMaintain}
              onChange={(value) => setFileStorageVideoMaxMb(typeof value === 'number' ? value : 1)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>允许的图片格式</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                保存后以这里的名单为准。可输入自定义后缀，如 tiff。已识别的格式会核对文件头
              </div>
            </div>
            <Select
              mode="tags"
              allowClear
              disabled={!canMaintain}
              tokenSeparators={[',', '，', ' ']}
              style={{ minWidth: 280 }}
              options={IMAGE_FORMAT_OPTIONS}
              value={fileStorageImageFormats}
              onChange={(value) => {
                const next: string[] = [];
                for (const item of value) {
                  const raw = String(item).trim().toLowerCase().replace(/^\.+/, '');
                  const format = raw === 'jpeg' ? 'jpg' : raw === 'dib' ? 'bmp' : raw;
                  if (format && !next.includes(format)) next.push(format);
                }
                setFileStorageImageFormats(next);
              }}
              placeholder="输入后缀后回车"
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>图片转 WebP 存储</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                开启后 JPEG/PNG 落库前压成 WebP（质量 80），体积更小；GIF 保留动画、SVG 保留矢量，均不转换
              </div>
            </div>
            <Switch
              checked={fileStorageImageCompress}
              disabled={!canMaintain}
              onChange={setFileStorageImageCompress}
            />
          </div>
          <div
            style={{
              color: token.colorTextDescription,
              fontSize: token.fontSizeSM,
              lineHeight: 1.9,
              borderTop: `1px solid ${token.colorSplit}`,
              paddingTop: token.paddingSM,
            }}
          >
            <div>存储后端：MinIO（唯一二进制后端，由环境变量决定，界面不提供切换）</div>
            <div>
              存储桶：<Typography.Text code>{fileStorageInfo?.bucket || '-'}</Typography.Text>
              ；对象键：<Typography.Text code>{fileStorageInfo?.objectKeyPattern || '{bucketCode}/{objectId}{ext}'}</Typography.Text>
            </div>
            <div>
              图片裁剪缓存：同桶 <Typography.Text code>{fileStorageInfo?.cropCachePrefix || 'img-crop-cache/'}</Typography.Text>
              ；断点续传临时目录：<Typography.Text code>{fileStorageInfo?.tusTempDir || '-'}</Typography.Text>
            </div>
            <div>
              硬顶：{fileStorageHardMaxMb} MB（环境变量 STORAGE_TUS_MAX_SIZE，上面的上限不能超过它）
            </div>
          </div>
          <Space>
            <Button
              type="primary"
              loading={fileStorageSaving}
              disabled={!canMaintain}
              onClick={() => void saveFileStorage(false)}
            >
              保存
            </Button>
            <Button
              disabled={!canMaintain || !fileStorageIsCustom || fileStorageSaving}
              onClick={() => void saveFileStorage(true)}
            >
              恢复默认
            </Button>
          </Space>
        </Space>
      </Card>
      <Card title="日志">
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {logRotationIsCustom
              ? '当前使用这里保存的配置，保存后立即作用于本进程。'
              : '当前使用环境变量默认值。保存后改为这里的配置，并立即作用于本进程。'}
            单个文件超过大小会切到新文件；超过保留天数的旧文件会被删除。
          </Typography.Text>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>单个文件最大</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                运行日志、错误日志、异常日志共用这个上限
              </div>
            </div>
            <Space.Compact>
              <InputNumber
                min={1}
                max={1024}
                value={logAmount}
                disabled={!canMaintain}
                onChange={(value) => setLogAmount(typeof value === 'number' ? value : 1)}
              />
              <Select
                value={logUnit}
                options={LOG_SIZE_UNITS}
                disabled={!canMaintain}
                onChange={(value) => setLogUnit(value)}
                style={{ width: 72 }}
              />
            </Space.Compact>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>运行日志保留</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                app-*.log 保留天数
              </div>
            </div>
            <InputNumber
              min={1}
              max={3650}
              addonAfter="天"
              value={logRetentionDays}
              disabled={!canMaintain}
              onChange={(value) => setLogRetentionDays(typeof value === 'number' ? value : 1)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>错误日志保留</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                error / exceptions / rejections 共用
              </div>
            </div>
            <InputNumber
              min={1}
              max={3650}
              addonAfter="天"
              value={logErrorRetentionDays}
              disabled={!canMaintain}
              onChange={(value) => setLogErrorRetentionDays(typeof value === 'number' ? value : 1)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.margin }}>
            <div>
              <Typography.Text strong>压缩旧日志</Typography.Text>
              <div style={{ color: token.colorTextDescription, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                滚动后的旧文件打成 gzip
              </div>
            </div>
            <Switch
              checked={logZippedArchive}
              disabled={!canMaintain}
              onChange={setLogZippedArchive}
            />
          </div>
          <Space>
            <Button
              type="primary"
              loading={logSaving}
              disabled={!canMaintain}
              onClick={() => void saveLogRotation({
                logMaxSize: `${logAmount}${logUnit}`,
                logRetentionDays,
                logErrorRetentionDays,
                logZippedArchive,
              })}
            >
              保存
            </Button>
            <Button
              disabled={!canMaintain || !logRotationIsCustom || logSaving}
              onClick={() => void saveLogRotation({ logRotationReset: true })}
            >
              恢复默认
            </Button>
          </Space>
        </Space>
      </Card>
    </Space>
  );
};

/** react-js-cron 中文本地化文案 */
const AUTO_BACKUP_CRON_LOCALE = {
  everyText: '每',
  emptyMonths: '每月',
  emptyMonthDays: '每天',
  emptyMonthDaysShort: '每天',
  emptyWeekDays: '每周',
  emptyWeekDaysShort: '每周',
  emptyHours: '每小时',
  emptyMinutes: '每分钟',
  emptyMinutesForHourPeriod: '每分钟',
  yearOption: '年',
  monthOption: '月',
  weekOption: '周',
  dayOption: '天',
  hourOption: '小时',
  minuteOption: '分钟',
  rebootOption: '重启',
  prefixPeriod: '每',
  prefixMonths: '',
  prefixMonthDays: '',
  prefixWeekDays: '',
  prefixWeekDaysForMonthAndYearPeriod: '',
  prefixHours: '',
  prefixMinutes: '',
  prefixMinutesForHourPeriod: '在',
  suffixMinutesForHourPeriod: '分钟',
  errorInvalidCron: '无效的 cron 表达式',
  clearButtonText: '清除',
};

export const BackupSettingsTab: React.FC = () => {
  const { initialState } = useInitialState();
  const threeOn = Boolean(initialState?.systemFeatures?.threeMemberEnabled);
  const canMaintain = !threeOn || initialState?.currentUser?.three_member_role === 'system_admin';
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [backupDir, setBackupDir] = useState('');
  const [backupDirIsCustom, setBackupDirIsCustom] = useState(false);
  const [defaultBackupDir, setDefaultBackupDir] = useState('');
  const [backupDirModalOpen, setBackupDirModalOpen] = useState(false);
  const [draftBackupDir, setDraftBackupDir] = useState('');
  const [savingBackupDir, setSavingBackupDir] = useState(false);
  const [items, setItems] = useState<API.SystemBackupItem[]>([]);
  const [autoBackupModalOpen, setAutoBackupModalOpen] = useState(false);
  const [autoBackupSaving, setAutoBackupSaving] = useState(false);
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(false);
  const [autoBackupCron, setAutoBackupCron] = useState(DEFAULT_AUTO_BACKUP_CRON);
  const [draftEnabled, setDraftEnabled] = useState(false);
  const [draftCron, setDraftCron] = useState(DEFAULT_AUTO_BACKUP_CRON);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restoreFileList, setRestoreFileList] = useState<UploadFile[]>([]);
  const [restoring, setRestoring] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getSystemBackups();
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemBackupList>(res);
        setBackupDir(data?.backupDir || '');
        setItems(data?.items || []);
      }
      const featRes = await getSystemFeatures();
      if (isApiSuccess(featRes)) {
        const data = getApiData<API.SystemFeatures>(featRes);
        setAutoBackupEnabled(Boolean(data?.autoBackupEnabled));
        setAutoBackupCron(data?.autoBackupCron || DEFAULT_AUTO_BACKUP_CRON);
        setBackupDirIsCustom(Boolean(data?.backupDirIsCustom));
        setDefaultBackupDir(data?.defaultBackupDir || '');
        if (data?.backupDir) setBackupDir(data.backupDir);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await postSystemBackupRun();
      if (isApiSuccess(res)) {
        message.success('备份已完成');
        await load();
      } else {
        message.error(res.message || '备份失败');
      }
    } finally {
      setRunning(false);
    }
  };

  const openAutoBackupModal = () => {
    setDraftEnabled(autoBackupEnabled);
    setDraftCron(autoBackupCron || DEFAULT_AUTO_BACKUP_CRON);
    setAutoBackupModalOpen(true);
  };

  const handleSaveAutoBackup = async () => {
    setAutoBackupSaving(true);
    try {
      const res = await putSystemFeatures({
        autoBackupEnabled: draftEnabled,
        autoBackupCron: draftCron,
      });
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setAutoBackupEnabled(Boolean(data?.autoBackupEnabled));
        setAutoBackupCron(data?.autoBackupCron || DEFAULT_AUTO_BACKUP_CRON);
        setAutoBackupModalOpen(false);
        message.success('已保存');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setAutoBackupSaving(false);
    }
  };

  const openBackupDirModal = () => {
    // 自定义过就回填当前目录，否则留空（占位符提示默认目录）
    setDraftBackupDir(backupDirIsCustom ? backupDir : '');
    setBackupDirModalOpen(true);
  };

  const handleSaveBackupDir = async () => {
    setSavingBackupDir(true);
    try {
      const res = await putSystemFeatures({ backupDir: draftBackupDir.trim() });
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setBackupDirIsCustom(Boolean(data?.backupDirIsCustom));
        if (data?.backupDir) setBackupDir(data.backupDir);
        setBackupDirModalOpen(false);
        message.success(draftBackupDir.trim() ? '备份目录已切换' : '已恢复默认备份目录');
        await load();
      } else {
        message.error(res.message || '保存失败');
      }
    } catch {
      // 目录校验失败（如不可写）已由请求拦截器弹出后端返回的提示，这里保持弹窗打开即可
    } finally {
      setSavingBackupDir(false);
    }
  };

  const handleRestore = () => {
    const file = restoreFileList[0]?.originFileObj as File | undefined;
    if (!file) {
      message.warning('请先选择 .dump 备份文件');
      return;
    }
    modal.confirm({
      title: '确认恢复数据？',
      content: `将用「${file.name}」覆盖当前数据库数据，此操作不可撤销，请确认已提前备份。`,
      okText: '确认恢复',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setRestoring(true);
        try {
          const res = await postSystemBackupRestore(file);
          if (res.code === 202) {
            message.info(res.message || '已提交审批');
            setRestoreModalOpen(false);
            setRestoreFileList([]);
            return;
          }
          if (isApiSuccess(res)) {
            message.success('数据恢复完成');
            setRestoreModalOpen(false);
            setRestoreFileList([]);
          } else {
            message.error(res.message || '恢复失败');
          }
        } finally {
          setRestoring(false);
        }
      },
    });
  };

  return (
    <Card
      loading={loading}
      extra={
        <Space>
          <Button type="primary" loading={running} disabled={!canMaintain} onClick={() => void handleRun()}>
            立即备份
          </Button>
          <Button disabled={!canMaintain} onClick={openAutoBackupModal}>自动备份</Button>
          <Button danger disabled={!canMaintain} onClick={() => setRestoreModalOpen(true)}>
            恢复数据
          </Button>
        </Space>
      }
    >
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        备份目录：{backupDir || '-'}
        {backupDirIsCustom ? '（自定义）' : ''}
        <Button type="link" size="small" disabled={!canMaintain} style={{ paddingInline: 4 }} onClick={openBackupDirModal}>
          修改
        </Button>
        {autoBackupEnabled && (
          <>
            <br />
            自动备份已开启，周期：
            {formatCronSummary(autoBackupCron)}
          </>
        )}
      </Typography.Paragraph>
      <Table
        rowKey="name"
        size="small"
        pagination={false}
        dataSource={items}
        columns={[
          { title: '文件名', dataIndex: 'name' },
          {
            title: '大小',
            dataIndex: 'size',
            width: 100,
            render: (v: number) => formatSize(v),
          },
          {
            title: '时间',
            dataIndex: 'createdAt',
            width: 180,
            render: (v: string) => (v ? new Date(v).toLocaleString() : '-'),
          },
        ]}
      />

      <Modal
        title="自动备份设置"
        open={autoBackupModalOpen}
        onCancel={() => setAutoBackupModalOpen(false)}
        onOk={() => void handleSaveAutoBackup()}
        confirmLoading={autoBackupSaving}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <Typography.Text strong>自动备份</Typography.Text>
              <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
                开启后，服务端将按下方周期自动执行数据库备份
              </div>
            </div>
            <Switch checked={draftEnabled} onChange={setDraftEnabled} />
          </div>
          <div>
            <Typography.Text strong>备份周期</Typography.Text>
            <div style={{ color: '#888', fontSize: 12, margin: '4px 0 8px' }}>
              支持可视化点选或直接输入标准 cron 表达式（分 时 日 月 周）
            </div>
            <Cron
              value={draftCron}
              setValue={setDraftCron}
              disabled={!draftEnabled}
              defaultPeriod="day"
              allowEmpty="never"
              locale={AUTO_BACKUP_CRON_LOCALE}
            />
          </div>
        </Space>
      </Modal>

      <Modal
        title="修改备份目录"
        open={backupDirModalOpen}
        onCancel={() => setBackupDirModalOpen(false)}
        onOk={() => void handleSaveBackupDir()}
        confirmLoading={savingBackupDir}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <div style={{ color: '#888', fontSize: 12 }}>
            「立即备份」与自动备份都会写入该目录。目录不存在会自动创建，保存时会先写探针文件验证权限。
            留空表示使用后端默认目录
            {defaultBackupDir ? `（${defaultBackupDir}）` : ''}。
          </div>
          <Input
            value={draftBackupDir}
            onChange={(e) => setDraftBackupDir(e.target.value)}
            placeholder={defaultBackupDir || '如 D:\\EADAF_backups 或 /data/backups'}
            allowClear
          />
          <div style={{ color: '#888', fontSize: 12, lineHeight: 1.8 }}>
            <div>
              Linux 部署提示：该目录必须对服务运行用户可写，否则自动备份会在凌晨静默失败。
              建议先用 root 建好目录并授权：
            </div>
            <Typography.Text code style={{ fontSize: 12 }}>
              {'mkdir -p /data/eadaf-backups && chown <运行用户>:<运行组> /data/eadaf-backups'}
            </Typography.Text>
            <div>
              容器部署时这里填的是<strong>容器内路径</strong>：安装包默认
              <Typography.Text code style={{ fontSize: 12 }}>/data/db-backup</Typography.Text>
              ，已挂载到宿主机
              <Typography.Text code style={{ fontSize: 12 }}>{'<安装目录>/backup'}</Typography.Text>
              。填宿主机路径（如 /opt/eadaf/backup）不会写到宿主机，容器重建或升级后还会丢失。
            </div>
          </div>
          <div style={{ color: '#888', fontSize: 12, lineHeight: 1.8 }}>
            <div>
              双机备份（可选）：这里只保证备份落在本机目录。若要在另一台机器/异地再留一份，
              可用 rsync 定时把整个目录同步过去（先配好 SSH 免密，再用 cron 或 systemd timer 触发）：
            </div>
            <Typography.Text code style={{ fontSize: 12 }}>
              {'rsync -avz --delete /data/eadaf-backups/ backup@10.0.0.2:/data/eadaf-backups/'}
            </Typography.Text>
            <div>
              注意 <Typography.Text code style={{ fontSize: 12 }}>--delete</Typography.Text> 会删除对端多余文件，
              请确认目标目录专用于本系统备份；不想删可去掉该参数（对端会累积旧文件）。
            </div>
          </div>
          <div style={{ color: '#888', fontSize: 12 }}>
            切换目录后，原目录里的历史备份不再列出（文件仍在，可手工拷回）。
          </div>
        </Space>
      </Modal>

      <Modal
        title="恢复数据"
        open={restoreModalOpen}
        onCancel={() => setRestoreModalOpen(false)}
        onOk={handleRestore}
        confirmLoading={restoring}
        okText="确认恢复"
        okButtonProps={{ danger: true }}
        cancelText="取消"
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          message="恢复操作将覆盖当前数据库中的现有数据"
          description="请确认已提前备份。恢复期间请勿操作系统，执行完成后数据将回退到备份文件的状态。"
          style={{ marginBottom: 12 }}
        />
        <Upload.Dragger
          accept=".dump"
          maxCount={1}
          fileList={restoreFileList}
          beforeUpload={() => false}
          onChange={({ fileList }) => setRestoreFileList(fileList)}
        >
          <p className="ant-upload-drag-icon">
            <InboxOutlined />
          </p>
          <p className="ant-upload-text">点击或拖拽 .dump 备份文件到此处</p>
          <p className="ant-upload-hint">仅支持本系统备份产生的 .dump 格式文件</p>
        </Upload.Dragger>
      </Modal>
    </Card>
  );
};

export const ApiServiceSettingsTab: React.FC = () => {
  const readOnly = useSecurityAdminReadOnly();
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [allowWriteOperations, setAllowWriteOperations] = useState(false);
  const [testAutoRollback, setTestAutoRollback] = useState(true);
  const [writeValidationMode, setWriteValidationMode] = useState<'off' | 'warn' | 'reject'>('off');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getSystemFeatures();
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setAllowWriteOperations(Boolean(data?.apiServiceAllowWriteOperations));
        setTestAutoRollback(data?.apiServiceTestAutoRollback !== false);
        setWriteValidationMode(data?.writeValidationMode ?? 'off');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (
    key: 'apiServiceAllowWriteOperations' | 'apiServiceTestAutoRollback',
    checked: boolean,
  ) => {
    setSavingKey(key);
    try {
      const res = await putSystemFeatures({ [key]: checked });
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setAllowWriteOperations(Boolean(data?.apiServiceAllowWriteOperations));
        setTestAutoRollback(data?.apiServiceTestAutoRollback !== false);
        message.success('已保存');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setSavingKey(null);
    }
  };

  const handleWriteValidationMode = async (mode: 'off' | 'warn' | 'reject') => {
    setSavingKey('writeValidationMode');
    try {
      const res = await putSystemFeatures({ writeValidationMode: mode });
      if (isApiSuccess(res)) {
        const data = getApiData<API.SystemFeatures>(res);
        setWriteValidationMode(data?.writeValidationMode ?? mode);
        message.success('已保存');
      } else {
        message.error(res.message || '淇濆瓨澶辫触');
      }
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <Card loading={loading}>
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <Typography.Text strong>API 测试中允许写操作</Typography.Text>
            <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
              仅作用于 API 服务测试页的「执行测试」，不影响已发布 API 的线上调用。
              <br />
              开启：测试页可对 create / update / delete 等写操作真实执行 SQL（含未绑定实体表的自定义 SQL 服务）。
              <br />
              关闭：上述写操作在测试页仅校验参数结构，不执行 SQL。
            </div>
          </div>
          <Switch
            checked={allowWriteOperations}
            disabled={readOnly}
            loading={savingKey === 'apiServiceAllowWriteOperations'}
            onChange={(checked) => void handleSave('apiServiceAllowWriteOperations', checked)}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <Typography.Text strong>API 测试中写操作自动回滚</Typography.Text>
            <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
              仅当「API 测试中允许写操作」已开启时生效；同样只影响测试页，不影响已发布 API。
              <br />
              开启（默认）：测试页写操作在事务内执行，结束后自动回滚，测试数据不落库。
              <br />
              关闭：测试页写操作执行后会提交事务，测试数据会写入数据库，请谨慎使用。
            </div>
          </div>
          <Switch
            checked={testAutoRollback}
            disabled={readOnly || !allowWriteOperations}
            loading={savingKey === 'apiServiceTestAutoRollback'}
            onChange={(checked) => void handleSave('apiServiceTestAutoRollback', checked)}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
          <div>
            <Typography.Text strong>写入校验（高级）</Typography.Text>
            <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
              默认关闭，不影响现有写入。仅对网关实体 create / update 生效（自定义 SQL / TypeScript Handler 不受影响）。
              <br />
              仅告警：非法数据放行并记日志；拒绝：返回 400 与 validationErrors，阻止落库。
              <br />
              校验范围：必填（新建）、类型、varchar 长度、字段枚举。建议先用“仅告警”观察，再切“拒绝”。
            </div>
          </div>
          <Select
            value={writeValidationMode}
            disabled={readOnly}
            loading={savingKey === 'writeValidationMode'}
            style={{ width: 160, flex: '0 0 auto' }}
            onChange={(value) => void handleWriteValidationMode(value as 'off' | 'warn' | 'reject')}
            options={[
              { value: 'off', label: '关闭（默认）' },
              { value: 'warn', label: '仅告警' },
              { value: 'reject', label: '拒绝非法写入' },
            ]}
          />
        </div>
      </Space>
    </Card>
  );
};
