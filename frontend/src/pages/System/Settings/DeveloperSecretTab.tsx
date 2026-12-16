import { CopyOutlined, PlusOutlined, WarningOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import React, { useCallback, useEffect, useState } from 'react';
import {
  deleteDeveloperSecret,
  getDeveloperSecrets,
  patchDeveloperSecret,
  postDeveloperSecret,
  putSystemFeatures,
} from '@/services/EADAF/api/system';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import { isSuperAdmin } from '@/utils/auth';
import { useInitialState } from '@/providers/InitialStateProvider';
import { AppIcon } from '@/components/AppIcon';
import { TableActionButton } from '@/components/TableActions';
import { useSecurityAdminReadOnly } from '@/hooks/useSecurityAdminReadOnly';

/** 密钥前缀展示：`eadaf_dev_xxxxxxxxxxxx_` 后省略 */
function formatPrefix(prefix?: string) {
  if (!prefix) return '-';
  return prefix.endsWith('_') ? `${prefix}…` : prefix;
}

function formatTime(value?: string | null) {
  return value ? dayjs(value).format('YYYY-MM-DD HH:mm:ss') : '-';
}

/**
 * 系统设置 → 开发者密钥。
 *
 * 面向开发 / 测试服务器：开启后可创建一把可直接当 Bearer 使用的长期密钥，
 * 持有者拥有全部内置 API 权限。生产系统建议保持关闭。
 */
export const DeveloperSecretTab: React.FC = () => {
  const { initialState, setInitialState } = useInitialState();
  const currentUser = initialState?.currentUser;
  const threeMemberEnabled = Boolean(initialState?.systemFeatures?.threeMemberEnabled);
  const threeMemberRole = currentUser?.three_member_role;
  const readOnly = useSecurityAdminReadOnly();
  const canView = isSuperAdmin(currentUser)
    || (threeMemberEnabled && (threeMemberRole === 'system_admin' || threeMemberRole === 'security_admin'));
  const canManage = !readOnly
    && (isSuperAdmin(currentUser)
      || (threeMemberEnabled && threeMemberRole === 'system_admin'));

  const [loading, setLoading] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [items, setItems] = useState<API.DeveloperSecretItem[]>([]);
  const [toggling, setToggling] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdSecret, setCreatedSecret] = useState('');
  const [createdName, setCreatedName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    try {
      const res = await getDeveloperSecrets();
      if (isApiSuccess(res)) {
        const data = getApiData<API.DeveloperSecretList>(res);
        setEnabled(Boolean(data?.enabled));
        setItems(data?.items || []);
      }
    } finally {
      setLoading(false);
    }
  }, [canView]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyEnabled = (next: boolean) => {
    setEnabled(next);
    setInitialState((prev) => (prev
      ? {
          ...prev,
          systemFeatures: {
            ...prev.systemFeatures,
            developerSecretEnabled: next,
          },
        }
      : prev));
  };

  const saveEnabled = async (next: boolean) => {
    setToggling(true);
    try {
      const res = await putSystemFeatures({ developerSecretEnabled: next });
      if (isApiSuccess(res)) {
        applyEnabled(next);
        message.success(next ? '开发者密钥功能已开启' : '开发者密钥功能已关闭');
      } else {
        message.error(res.message || '保存失败');
      }
    } finally {
      setToggling(false);
    }
  };

  const handleToggle = (checked: boolean) => {
    if (!canManage) return;
    if (!checked) {
      void saveEnabled(false);
      return;
    }
    modal.confirm({
      title: '开启开发者密钥？',
      icon: <WarningOutlined style={{ color: '#faad14' }} />,
      content:
        '开启后，任何拿到开发者密钥的人都可以调用 EADAF 全部内置 API（等同超级管理员）。请仅在开发 / 测试服务器使用，生产系统建议保持关闭。',
      okText: '开启',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => saveEnabled(true),
    });
  };

  const openCreate = () => {
    if (!canManage) return;
    setCreateName('');
    setCreateOpen(true);
  };

  const handleCreate = async () => {
    const name = createName.trim();
    if (!name) {
      message.warning('请输入密钥名称');
      return;
    }
    setCreating(true);
    try {
      const res = await postDeveloperSecret(name);
      if (isApiSuccess(res)) {
        const data = getApiData<API.DeveloperSecretCreated>(res);
        setCreateOpen(false);
        setCreateName('');
        setCreatedName(data?.name || name);
        setCreatedSecret(data?.secret || '');
        await load();
      } else {
        message.error(res.message || '创建失败');
      }
    } finally {
      setCreating(false);
    }
  };

  const handleStatus = async (record: API.DeveloperSecretItem) => {
    if (!canManage) return;
    if (!record.id) return;
    const next: API.DeveloperSecretStatus = record.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    setBusyId(record.id);
    try {
      const res = await patchDeveloperSecret(record.id, next);
      if (isApiSuccess(res)) {
        message.success(next === 'ACTIVE' ? '密钥已启用' : '密钥已禁用，持有者立即失效');
        await load();
      } else {
        message.error(res.message || '更新失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (record: API.DeveloperSecretItem) => {
    if (!canManage) return;
    if (!record.id) return;
    setBusyId(record.id);
    try {
      const res = await deleteDeveloperSecret(record.id);
      if (isApiSuccess(res)) {
        message.success('密钥已删除');
        await load();
      } else {
        message.error(res.message || '删除失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(createdSecret);
      message.success('已复制到剪贴板');
    } catch {
      message.warning('复制失败，请手动选中复制');
    }
  };

  const closeCreatedModal = () => {
    setCreatedSecret('');
    setCreatedName('');
  };

  const actionColumn: ColumnsType<API.DeveloperSecretItem>[number] = {
    title: '操作',
    key: 'actions',
    width: 90,
    fixed: 'right',
    align: 'center',
    render: (_, record) => (
      <Space size={0}>
        <TableActionButton
          title={record.status === 'ACTIVE' ? '禁用' : '启用'}
          icon={
            <AppIcon
              icon={
                record.status === 'ACTIVE'
                  ? 'ant-design:lock-outlined'
                  : 'ant-design:unlock-outlined'
              }
            />
          }
          loading={busyId === record.id}
          onClick={() => void handleStatus(record)}
        />
        <Popconfirm
          title="删除后立即失效，确定删除？"
          okText="删除"
          okButtonProps={{ danger: true }}
          cancelText="取消"
          onConfirm={() => void handleDelete(record)}
        >
          <Button
            type="link"
            size="small"
            danger
            disabled={busyId === record.id}
            icon={<AppIcon icon="ant-design:delete-outlined" />}
          />
        </Popconfirm>
      </Space>
    ),
  };

  const columns: ColumnsType<API.DeveloperSecretItem> = [
    {
      title: '名称',
      dataIndex: 'name',
      width: 160,
      render: (value?: string) => value || '-',
    },
    {
      title: '密钥',
      dataIndex: 'prefix',
      width: 240,
      render: (value?: string) => (
        <Typography.Text code>{formatPrefix(value)}</Typography.Text>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value?: API.DeveloperSecretStatus) => (value === 'ACTIVE'
        ? <Tag color="success">启用</Tag>
        : <Tag>已禁用</Tag>),
    },
    {
      title: '创建人',
      dataIndex: 'createdByName',
      width: 160,
      render: (value?: string | null) => value || '-',
    },
    {
      title: '最近使用',
      dataIndex: 'lastUsedAt',
      width: 180,
      render: (value?: string | null) => formatTime(value),
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      width: 180,
      render: (value?: string | null) => formatTime(value),
    },
    // 操作按钮：图标 + Tooltip，与其他列表页保持一致
    ...(canManage ? [actionColumn] : []),
  ];

  if (!canView) {
    return (
      <Alert
        type="error"
        showIcon
        message="无权查看开发者密钥"
        description="只有超级管理员，或启用三员后的系统管理员 / 安全保密管理员，可以查看开发者密钥。"
      />
    );
  }

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Alert
        type="warning"
        showIcon
        message="仅建议在开发 / 测试服务器开启"
        description="开发者密钥拥有 EADAF 全部内置 API 权限，等同于超级管理员。请勿写入前端、Git、日志或公开聊天记录；生产系统建议保持关闭，开发完成后及时禁用或删除密钥。"
      />
      {!canManage ? (
        <Alert
          type="info"
          showIcon
          message="安全保密管理员只读"
          description="可以查看开发者密钥列表，但不能开关功能、创建、禁用或删除密钥。"
        />
      ) : null}

      <Card
        title="开发者密钥功能"
        loading={loading && !items.length}
        extra={(
          <Switch
            checked={enabled}
            disabled={!canManage}
            loading={toggling}
            checkedChildren="已开启"
            unCheckedChildren="已关闭"
            onChange={handleToggle}
          />
        )}
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          开启后，AI Agent 或自动化脚本可以直接把密钥当作
          {' '}
          <Typography.Text code>Authorization: Bearer &lt;密钥&gt;</Typography.Text>
          {' '}
          调用 EADAF 全部内置 API（创建应用、配置应用范围、建模、发布 API 等）。
          关闭功能后，已创建的密钥立即全部失效；重新开启时会保持各密钥原来的启用 / 禁用状态。
        </Typography.Paragraph>
      </Card>

      <Card
        title="已创建的密钥"
        extra={(
          canManage ? (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={!enabled}
              onClick={openCreate}
            >
              新建密钥
            </Button>
          ) : null
        )}
      >
        {!enabled && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            message="开发者密钥功能当前已关闭，列表中的密钥均不可用。"
          />
        )}
        <Table
          rowKey={(record) => record.id || record.prefix || ''}
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={items}
          pagination={false}
          scroll={{ x: 1000 }}
          locale={{ emptyText: enabled ? '还没有开发者密钥，点击右上角新建' : '暂无开发者密钥' }}
        />
      </Card>

      <Modal
        title="新建开发者密钥"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void handleCreate()}
        confirmLoading={creating}
        okText="创建"
        cancelText="取消"
        destroyOnHidden
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            给密钥起一个能看出用途的名字，例如「Cursor Agent」或「数据初始化脚本」。
          </Typography.Paragraph>
          <Input
            placeholder="密钥名称"
            value={createName}
            maxLength={100}
            showCount
            autoFocus
            onChange={(event) => setCreateName(event.target.value)}
            onPressEnter={() => void handleCreate()}
          />
        </Space>
      </Modal>

      <Modal
        title="请立即保存开发者密钥"
        open={Boolean(createdSecret)}
        maskClosable={false}
        keyboard={false}
        closable={false}
        footer={[
          <Button key="copy" icon={<CopyOutlined />} onClick={() => void handleCopy()}>
            复制密钥
          </Button>,
          <Button key="done" type="primary" onClick={closeCreatedModal}>
            我已保存
          </Button>,
        ]}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="warning"
            showIcon
            message="密钥只显示这一次"
            description="关闭窗口后无法再次查看明文。如丢失，请删除这把密钥并重新创建。"
          />
          <div>
            <Typography.Text strong>{createdName || '开发者密钥'}</Typography.Text>
          </div>
          <Input.TextArea
            readOnly
            value={createdSecret}
            autoSize={{ minRows: 3, maxRows: 5 }}
            onFocus={(event) => event.target.select()}
          />
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            给 AI Agent 时，让它放在服务端环境变量里（例如
            {' '}
            <Typography.Text code>EADAF_DEVELOPER_SECRET</Typography.Text>
            ），不要写进前端或提交到 Git。
          </Typography.Paragraph>
        </Space>
      </Modal>
    </Space>
  );
};
