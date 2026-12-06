import {
  CopyOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  PlusOutlined,
  ReloadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs, { type Dayjs } from 'dayjs';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  deleteIntegrationKey,
  getIntegrationKey,
  getIntegrationKeySecret,
  getIntegrationKeys,
  postIntegrationKey,
  postIntegrationKeyRotate,
  postIntegrationKeyStatus,
  putIntegrationKey,
} from '@/services/EADAF/api/integrationKeys';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import { isSuperAdmin } from '@/utils/auth';
import { useApplicationOptions } from '@/hooks/useApplicationOptions';
import { useInitialState } from '@/providers/InitialStateProvider';

const { Text, Paragraph, Link } = Typography;

function formatTime(value?: string | null) {
  return value ? dayjs(value).format('YYYY-MM-DD HH:mm:ss') : '-';
}

/** 掩码：`eadaf_pk_xxxxxxxxxxxx…abcd` */
function formatMaskedKey(item: API.IntegrationKeyItem) {
  if (!item.prefix && !item.suffix) return '-';
  return `${item.prefix || ''}…${item.suffix || ''}`;
}

/** 与开发者密钥页判定一致：超管，或启用三员后的系统管理员 */
function useCanManage() {
  const { initialState } = useInitialState();
  const currentUser = initialState?.currentUser;
  const threeMemberEnabled = Boolean(initialState?.systemFeatures?.threeMemberEnabled);
  const canManage = isSuperAdmin(currentUser)
    || (threeMemberEnabled && currentUser?.three_member_role === 'system_admin');
  return { canManage, currentUser };
}

interface CreateFormValues {
  applicationId: string;
  name: string;
  code?: string;
  expiresAt?: Dayjs | null;
  rateLimitPerMin?: number;
  isDefault?: boolean;
  remark?: string;
}

interface EditFormValues {
  name: string;
  remark?: string;
  expiresAt?: Dayjs | null;
  rateLimitPerMin?: number;
  isDefault?: boolean;
}

/** 明文密钥弹窗：创建与轮换共用 */
interface SecretDialogState {
  title: string;
  name: string;
  secret: string;
  hint?: string;
}

/**
 * 系统运维 → 第三方密钥。
 *
 * 外部厂商持 `eadaf_pk_…` 调用我方 API；授权不在这把密钥上，而在
 * API 服务的「访问限制 = 外部应用访问」里勾选应用。所以详情页只读展示
 * 「该应用当前可调用的服务」，引导去服务侧配置。
 *
 * 明文仅超级管理员可见（默认展开、可隐藏），关闭抽屉即丢弃，不落 localStorage。
 */
const IntegrationKeyPage: React.FC = () => {
  const { canManage, currentUser } = useCanManage();
  const superAdmin = isSuperAdmin(currentUser);
  const { applicationOptions, applicationOptionsLoading } = useApplicationOptions();
  const appNameOf = useMemo(() => {
    const map = new Map<string, string>();
    applicationOptions.forEach((option) => map.set(option.value, option.label));
    return map;
  }, [applicationOptions]);

  const [loading, setLoading] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [items, setItems] = useState<API.IntegrationKeyItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  // 新建
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm<CreateFormValues>();

  // 明文弹窗
  const [secretDialog, setSecretDialog] = useState<SecretDialogState | null>(null);

  // 详情
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<API.IntegrationKeyDetail | null>(null);
  const [revealedSecret, setRevealedSecret] = useState('');
  const [secretVisible, setSecretVisible] = useState(false);
  const [rotating, setRotating] = useState(false);

  // 编辑
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editForm] = Form.useForm<EditFormValues>();

  const load = useCallback(async () => {
    if (!canManage) return;
    setLoading(true);
    try {
      const res = await getIntegrationKeys();
      if (isApiSuccess(res)) {
        const data = getApiData<API.IntegrationKeyList>(res);
        setEnabled(data?.enabled !== false);
        setItems(data?.items || []);
      } else {
        message.error(res.message || '加载第三方密钥失败');
      }
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const clearRevealed = () => {
    setRevealedSecret('');
    setSecretVisible(false);
  };

  const openDetail = async (record: API.IntegrationKeyItem) => {
    if (!record.id) return;
    setDetailOpen(true);
    setDetail(null);
    clearRevealed();
    setDetailLoading(true);
    try {
      const res = await getIntegrationKey(record.id);
      if (!isApiSuccess(res)) {
        message.error(res.message || '加载密钥详情失败');
        return;
      }
      setDetail(getApiData<API.IntegrationKeyDetail>(res) || null);
      if (superAdmin) {
        // 非超管不调该接口，避免必然 403 的噪音请求
        const secretRes = await getIntegrationKeySecret(record.id);
        if (isApiSuccess(secretRes)) {
          setRevealedSecret(getApiData<{ secret: string }>(secretRes)?.secret || '');
          setSecretVisible(true);
        }
      }
    } finally {
      setDetailLoading(false);
    }
  };

  const closeDetail = () => {
    setDetailOpen(false);
    setDetail(null);
    clearRevealed();
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      message.success('已复制到剪贴板');
    } catch {
      message.warning('复制失败，请手动选中复制');
    }
  };

  const reloadDetail = async (id: string) => {
    const res = await getIntegrationKey(id);
    if (isApiSuccess(res)) setDetail(getApiData<API.IntegrationKeyDetail>(res) || null);
  };

  const openCreate = () => {
    createForm.resetFields();
    createForm.setFieldsValue({ rateLimitPerMin: 600, isDefault: false });
    setCreateOpen(true);
  };

  const handleCreate = async () => {
    try {
      const values = await createForm.validateFields();
      setCreating(true);
      const res = await postIntegrationKey({
        applicationId: values.applicationId,
        name: values.name.trim(),
        code: values.code?.trim() || undefined,
        expiresAt: values.expiresAt ? values.expiresAt.toISOString() : null,
        rateLimitPerMin: values.rateLimitPerMin,
        // 只在勾选时传 true；不勾选则省略，让后端在该应用还没有默认密钥时自动置为默认
        isDefault: values.isDefault ? true : undefined,
        remark: values.remark?.trim() || undefined,
      });
      if (isApiSuccess(res)) {
        const data = getApiData<API.IntegrationKeyCreated>(res);
        setCreateOpen(false);
        await load();
        setSecretDialog({
          title: '请立即保存第三方密钥',
          name: data?.name || values.name,
          secret: data?.secret || '',
          hint: '关闭窗口后仍可在详情里查看明文（仅超级管理员），但请勿通过聊天、邮件等渠道明文外发。',
        });
      } else {
        message.error(res.message || '签发失败');
      }
    } catch (error) {
      if ((error as { errorFields?: unknown })?.errorFields) return;
      message.error('签发失败');
    } finally {
      setCreating(false);
    }
  };

  const handleStatus = async (record: API.IntegrationKeyItem) => {
    if (!record.id) return;
    const next: API.IntegrationKeyStatus = record.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    setBusyId(record.id);
    try {
      const res = await postIntegrationKeyStatus(record.id, next);
      if (isApiSuccess(res)) {
        message.success(next === 'ACTIVE' ? '密钥已启用' : '密钥已禁用，持有者立即失效');
        await load();
        if (detail?.item?.id === record.id) await reloadDetail(record.id);
      } else {
        message.error(res.message || '更新失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRotate = (record: API.IntegrationKeyItem) => {
    if (!record.id) return;
    const keyId = record.id;
    modal.confirm({
      title: '轮换这把密钥？',
      icon: <WarningOutlined style={{ color: '#faad14' }} />,
      content:
        '将签发一把同配置的新密钥并设为默认，旧密钥保留 7 天宽限期后过期。请把新密钥发给对方，并确认对方已切换。',
      okText: '轮换',
      cancelText: '取消',
      onOk: async () => {
        setRotating(true);
        try {
          const res = await postIntegrationKeyRotate(keyId);
          if (!isApiSuccess(res)) {
            message.error(res.message || '轮换失败');
            return;
          }
          const data = getApiData<API.IntegrationKeyRotated>(res);
          await load();
          if (record.id) await reloadDetail(record.id);
          setSecretDialog({
            title: '新密钥已生成',
            name: data?.name || record.name || '',
            secret: data?.secret || '',
            hint: '旧密钥保留 7 天宽限期，到期后自动失效。',
          });
        } finally {
          setRotating(false);
        }
      },
    });
  };

  const openEdit = () => {
    const item = detail?.item;
    if (!item) return;
    editForm.setFieldsValue({
      name: item.name,
      remark: item.remark || undefined,
      expiresAt: item.expiresAt ? dayjs(item.expiresAt) : null,
      rateLimitPerMin: item.rateLimitPerMin ?? 600,
      isDefault: Boolean(item.isDefault),
    });
    setEditOpen(true);
  };

  const handleEdit = async () => {
    const item = detail?.item;
    if (!item?.id) return;
    try {
      const values = await editForm.validateFields();
      setEditing(true);
      const res = await putIntegrationKey(item.id, {
        name: values.name.trim(),
        remark: values.remark?.trim() || null,
        expiresAt: values.expiresAt ? values.expiresAt.toISOString() : null,
        rateLimitPerMin: values.rateLimitPerMin,
        isDefault: Boolean(values.isDefault),
      });
      if (isApiSuccess(res)) {
        message.success('已保存');
        setEditOpen(false);
        await load();
        await reloadDetail(item.id);
      } else {
        message.error(res.message || '保存失败');
      }
    } catch (error) {
      if ((error as { errorFields?: unknown })?.errorFields) return;
      message.error('保存失败');
    } finally {
      setEditing(false);
    }
  };

  const handleDelete = async (record: API.IntegrationKeyItem) => {
    if (!record.id) return;
    setBusyId(record.id);
    try {
      const res = await deleteIntegrationKey(record.id);
      if (isApiSuccess(res)) {
        message.success('密钥已删除');
        if (detail?.item?.id === record.id) closeDetail();
        await load();
      } else {
        message.error(res.message || '删除失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const columns: ColumnsType<API.IntegrationKeyItem> = [
    {
      title: '名称',
      dataIndex: 'name',
      width: 180,
      render: (value?: string, record?: API.IntegrationKeyItem) => (
        <Link onClick={() => record && void openDetail(record)}>{value || '-'}</Link>
      ),
    },
    {
      title: '归属应用',
      dataIndex: 'applicationId',
      width: 180,
      render: (value?: string) => (
        <Text>{value ? appNameOf.get(value) || value : '-'}</Text>
      ),
    },
    {
      title: '密钥',
      dataIndex: 'prefix',
      width: 280,
      render: (_: unknown, record) => (
        <Tooltip title="列表只显示掩码；进入详情可查看完整明文（仅超级管理员）">
          <Text code>{formatMaskedKey(record)}</Text>
        </Tooltip>
      ),
    },
    {
      title: '默认',
      dataIndex: 'isDefault',
      width: 80,
      render: (value?: boolean) => (value ? <Tag color="gold">默认</Tag> : <Text type="secondary">-</Text>),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (value?: API.IntegrationKeyStatus) => (value === 'ACTIVE'
        ? <Tag color="success">启用</Tag>
        : <Tag>已禁用</Tag>),
    },
    {
      title: '最后使用',
      dataIndex: 'lastUsedAt',
      width: 180,
      render: (value?: string | null) => formatTime(value),
    },
    {
      title: '过期时间',
      dataIndex: 'expiresAt',
      width: 180,
      render: (value?: string | null) => (value ? formatTime(value) : '长期'),
    },
    {
      title: '操作',
      key: 'actions',
      width: 190,
      fixed: 'right',
      render: (_, record) => (
        <Space size="small">
          <Button size="small" onClick={() => void openDetail(record)}>
            详情
          </Button>
          <Button
            size="small"
            loading={busyId === record.id}
            onClick={() => void handleStatus(record)}
          >
            {record.status === 'ACTIVE' ? '禁用' : '启用'}
          </Button>
        </Space>
      ),
    },
  ];

  if (!canManage) {
    return (
      <PageContainer title="第三方密钥">
        <Alert
          type="error"
          showIcon
          message="无权管理第三方密钥"
          description="只有超级管理员，或启用三员后的系统管理员，可以签发 / 禁用第三方密钥。查看完整明文仅超级管理员可用。"
        />
      </PageContainer>
    );
  }

  const detailItem = detail?.item;

  return (
    <PageContainer title="第三方密钥">
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message="第三方密钥用于「外部厂商调用我方 API」与「我方推送外部时自报身份」"
          description="密钥绑定一个应用，只能调用访问限制为「外部应用访问」且允许该应用的服务。授权配置在 API 服务详情里，不在这把密钥上；同一应用可以有多把密钥用于轮换。"
        />

        {!enabled && (
          <Alert
            type="warning"
            showIcon
            message="集成密钥功能已关闭"
            description="系统设置里关闭「第三方集成密钥」后，所有已签发密钥立即失效（401 INTEGRATION_KEY_DISABLED）。"
          />
        )}

        <Card
          title="已签发的密钥"
          extra={(
            <Space>
              <Button icon={<ReloadOutlined />} onClick={() => void load()}>
                刷新
              </Button>
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                签发密钥
              </Button>
            </Space>
          )}
        >
          <Table
            rowKey={(record) => record.id || record.code || record.prefix || ''}
            size="middle"
            loading={loading}
            columns={columns}
            dataSource={items}
            pagination={false}
            scroll={{ x: 1260 }}
            locale={{ emptyText: '还没有第三方密钥，点击右上角签发' }}
          />
        </Card>
      </Space>

      {/* 签发 */}
      <Modal
        title="签发第三方密钥"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void handleCreate()}
        confirmLoading={creating}
        okText="签发"
        cancelText="取消"
        width={640}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" initialValues={{ rateLimitPerMin: 600 }}>
          <Form.Item
            name="applicationId"
            label="归属应用"
            rules={[{ required: true, message: '请选择归属应用' }]}
            extra="密钥只能调用「允许该应用」的服务；下拉只显示应用名"
          >
            <Select
              showSearch
              placeholder="选择应用"
              loading={applicationOptionsLoading}
              options={applicationOptions}
              filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>
          <Form.Item
            name="name"
            label="名称"
            rules={[{ required: true, message: '请输入密钥名称' }]}
          >
            <Input placeholder="如：生产物流-顺丰" maxLength={100} showCount />
          </Form.Item>
          <Form.Item
            name="code"
            label="标识 code（可选）"
            extra="留空自动生成；用于日志与引用，如 vendor_v001"
          >
            <Input placeholder="vendor_v001" maxLength={64} />
          </Form.Item>
          <Space size={16} style={{ display: 'flex' }} align="start">
            <Form.Item name="expiresAt" label="过期时间（可选）" style={{ flex: 1 }}>
              <DatePicker
                showTime
                style={{ width: '100%' }}
                placeholder="留空表示长期有效"
                disabledDate={(current) => current && current < dayjs().startOf('day')}
              />
            </Form.Item>
            <Form.Item name="rateLimitPerMin" label="每分钟上限">
              <InputNumber min={1} max={100000} style={{ width: 160 }} />
            </Form.Item>
            <Form.Item
              name="isDefault"
              label="设为默认"
              valuePropName="checked"
              tooltip="该应用的默认密钥：推送外部与手工测试取这一把"
            >
              <Switch />
            </Form.Item>
          </Space>
          <Form.Item name="remark" label="备注（可选）">
            <Input.TextArea rows={2} maxLength={255} showCount placeholder="用途、对接人、有效期说明等" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 明文 */}
      <Modal
        title={secretDialog?.title || '密钥'}
        open={Boolean(secretDialog?.secret)}
        maskClosable={false}
        keyboard={false}
        closable={false}
        footer={[
          <Button
            key="copy"
            icon={<CopyOutlined />}
            onClick={() => secretDialog && void handleCopy(secretDialog.secret)}
          >
            复制密钥
          </Button>,
          <Button key="done" type="primary" onClick={() => setSecretDialog(null)}>
            我已保存
          </Button>,
        ]}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="warning"
            showIcon
            message="请勿通过聊天、邮件等渠道明文外发"
            description={secretDialog?.hint
              || '建议通过密码管理器或对方的安全通道传递；超管可随时在详情里再次查看。'}
          />
          <div>
            <Text strong>{secretDialog?.name || '第三方密钥'}</Text>
          </div>
          <Input.TextArea
            readOnly
            value={secretDialog?.secret || ''}
            autoSize={{ minRows: 3, maxRows: 5 }}
            onFocus={(event) => event.target.select()}
          />
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            对方调用时放在
            {' '}
            <Text code>Authorization: Bearer &lt;密钥&gt;</Text>
            {' '}
            （或按约定放到 <Text code>X-API-Key</Text>）。
          </Paragraph>
        </Space>
      </Modal>

      {/* 详情 */}
      <Drawer
        title="密钥详情"
        open={detailOpen}
        onClose={closeDetail}
        width={720}
        extra={detailItem ? (
          <Space>
            <Button loading={rotating} onClick={() => handleRotate(detailItem)}>轮换</Button>
            <Button onClick={openEdit}>编辑</Button>
            <Popconfirm
              title="删除后立即失效，确定删除？"
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => void handleDelete(detailItem)}
            >
              <Button danger>删除</Button>
            </Popconfirm>
          </Space>
        ) : null}
      >
        <Spin spinning={detailLoading}>
          {detailItem ? (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <Card size="small" title="基本信息">
              <Descriptions column={1} size="small" colon={false}>
                <Descriptions.Item label="名称">{detailItem.name || '-'}</Descriptions.Item>
                <Descriptions.Item label="归属应用">
                  {detailItem.applicationId
                    ? appNameOf.get(detailItem.applicationId) || detailItem.applicationId
                    : '-'}
                </Descriptions.Item>
                <Descriptions.Item label="标识">{detailItem.code || '-'}</Descriptions.Item>
                <Descriptions.Item label="状态">
                  {detailItem.status === 'ACTIVE'
                    ? <Tag color="success">启用</Tag>
                    : <Tag>已禁用</Tag>}
                  {detailItem.isDefault ? <Tag color="gold">默认密钥</Tag> : null}
                </Descriptions.Item>
                <Descriptions.Item label="每分钟上限">{detailItem.rateLimitPerMin ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="过期时间">
                  {detailItem.expiresAt ? formatTime(detailItem.expiresAt) : '长期有效'}
                </Descriptions.Item>
                <Descriptions.Item label="最后使用">{formatTime(detailItem.lastUsedAt)}</Descriptions.Item>
                <Descriptions.Item label="最近查看明文">
                  {detailItem.lastRevealedAt ? formatTime(detailItem.lastRevealedAt) : '从未'}
                </Descriptions.Item>
                <Descriptions.Item label="创建人">{detailItem.createdByName || '-'}</Descriptions.Item>
                <Descriptions.Item label="备注">{detailItem.remark || '-'}</Descriptions.Item>
              </Descriptions>
            </Card>

            <Card
              size="small"
              title="密钥"
              extra={(
                <Space>
                  {superAdmin && revealedSecret ? (
                    <Button
                      size="small"
                      icon={secretVisible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                      onClick={() => setSecretVisible((prev) => !prev)}
                    >
                      {secretVisible ? '隐藏' : '显示'}
                    </Button>
                  ) : null}
                  {superAdmin && revealedSecret ? (
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => void handleCopy(revealedSecret)}
                    >
                      复制
                    </Button>
                  ) : null}
                </Space>
              )}
            >
              {superAdmin ? (
                revealedSecret ? (
                  <Input.TextArea
                    readOnly
                    value={secretVisible ? revealedSecret : formatMaskedKey(detailItem)}
                    autoSize={{ minRows: 2, maxRows: 4 }}
                    onFocus={(event) => secretVisible && event.target.select()}
                  />
                ) : (
                  <Space orientation="vertical" size={8}>
                    <Text type="secondary">掩码：</Text>
                    <Text code>{formatMaskedKey(detailItem)}</Text>
                    <Button
                      size="small"
                      onClick={() => detailItem.id && void openDetail(detailItem)}
                    >
                      重新读取明文
                    </Button>
                  </Space>
                )
              ) : (
                <Space orientation="vertical" size={8}>
                  <Text code>{formatMaskedKey(detailItem)}</Text>
                  <Text type="secondary">仅超级管理员可以查看完整明文。</Text>
                </Space>
              )}
            </Card>

            <Card
              size="small"
              title="该应用当前可调用的服务"
              extra={<Text type="secondary">授权在服务侧配置</Text>}
            >
              {(detail?.allowedServices || []).length ? (
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  {(detail?.allowedServices || []).map((service) => (
                    <div key={service.id || service.code}>
                      <Text code>{service.routePath || service.code}</Text>
                      <Text type="secondary" style={{ marginLeft: 8 }}>
                        {service.name}
                      </Text>
                      {service.status && service.status !== 'published' ? (
                        <Tag style={{ marginLeft: 8 }}>{service.status}</Tag>
                      ) : null}
                    </div>
                  ))}
                </Space>
              ) : (
                <Alert
                  type="info"
                  showIcon
                  message="该应用还没有被任何服务放开"
                  description="请先到「API 服务 → 编辑 → API 访问限制」把访问策略改为「外部应用访问」并勾选该应用，这把密钥才有接口可调。"
                />
              )}
            </Card>
          </Space>
        ) : null}
        </Spin>
      </Drawer>

      {/* 编辑 */}
      <Modal
        title="编辑第三方密钥"
        open={editOpen}
        onCancel={() => setEditOpen(false)}
        onOk={() => void handleEdit()}
        confirmLoading={editing}
        okText="保存"
        cancelText="取消"
        width={560}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入密钥名称' }]}>
            <Input maxLength={100} showCount />
          </Form.Item>
          <Space size={16} style={{ display: 'flex' }} align="start">
            <Form.Item name="expiresAt" label="过期时间" style={{ flex: 1 }}>
              <DatePicker showTime style={{ width: '100%' }} placeholder="留空表示长期有效" />
            </Form.Item>
            <Form.Item name="rateLimitPerMin" label="每分钟上限">
              <InputNumber min={1} max={100000} style={{ width: 160 }} />
            </Form.Item>
            <Form.Item name="isDefault" label="设为默认" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          <Form.Item name="remark" label="备注">
            <Input.TextArea rows={2} maxLength={255} showCount />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default IntegrationKeyPage;
