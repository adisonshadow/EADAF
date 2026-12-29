import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProColumns } from '@ant-design/pro-components';
import { Alert, Button, Input, Space, Tag, Typography } from 'antd';
import {
  KeyOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { message } from '@/utils/antdAppApis';
import type { ScopeCatalogItem } from '@/services/EADAF/api/userPermissions';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { TableActionButton, TableActions, TABLE_ACTION_COLUMN_BASE } from '@/components/TableActions';
import { UnifiedProTable } from '@/components/UnifiedProTable';
import GrantPermissionsDrawer, {
  type GrantDrawerMode,
} from '../components/GrantPermissionsDrawer';
import GrantSummaryTags from '../components/GrantSummaryTags';
import EffectivePermissionsDrawer from '../components/EffectivePermissionsDrawer';
import {
  catalogStatusColor,
  catalogStatusLabel,
  isCatalogActive,
} from '../utils/grants';

const { Text } = Typography;

type BusinessApiRow = ScopeCatalogItem & { key: string };

export interface BusinessApiPermissionsProps {
  /** 全量权限目录 */
  catalogItems: ScopeCatalogItem[];
  loading: boolean;
  error: string | null;
  onReload: () => void | Promise<void>;
  canGrant: boolean;
  canViewEffective: boolean;
  /** 从应用权限弹窗跳转时定位的业务 API code */
  focusScopeCode?: string;
}

/**
 * 业务 API 用户权限（BUSINESS_API）：
 * 权限项来自权限目录 catalog；支持复选来源开通 / 批量开通 / 批量收回 / 已开通权限查看。
 */
const BusinessApiPermissions: React.FC<BusinessApiPermissionsProps> = ({
  catalogItems,
  loading,
  error,
  onReload,
  canGrant,
  canViewEffective,
  focusScopeCode,
}) => {
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [keyword, setKeyword] = useState('');
  const [grantDrawer, setGrantDrawer] = useState<{
    mode: GrantDrawerMode;
    targets: ScopeCatalogItem[];
  } | null>(null);
  const [effectiveOpen, setEffectiveOpen] = useState(false);
  const focusHandledRef = useRef<string | undefined>(undefined);

  const rows = useMemo<BusinessApiRow[]>(
    () =>
      catalogItems
        .filter((item) => item.scopeType === 'BUSINESS_API')
        .map((item) => ({ ...item, key: `${item.scopeType}:${item.scopeCode}` })),
    [catalogItems],
  );

  const rowMap = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows]);

  const filteredRows = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    if (!text) return rows;
    return rows.filter((row) =>
      `${row.name || ''} ${row.scopeCode} ${row.description || ''} ${row.domain || ''}`
        .toLowerCase()
        .includes(text),
    );
  }, [rows, keyword]);

  // 从应用权限弹窗带 scopeCode 跳转：目录就绪后自动打开该 API 的开通抽屉
  useEffect(() => {
    if (loading || error || !focusScopeCode) return;
    if (focusHandledRef.current === focusScopeCode) return;
    focusHandledRef.current = focusScopeCode;
    const target = rows.find((row) => row.scopeCode === focusScopeCode);
    if (target && isCatalogActive(target)) {
      setGrantDrawer({ mode: 'single', targets: [target] });
    } else if (target) {
      message.warning(`业务 API「${target.name || target.scopeCode}」已停用，暂不能开通`);
    } else {
      message.warning(`未在权限目录中找到业务 API：${focusScopeCode}`);
    }
  }, [loading, error, focusScopeCode, rows]);

  const isRowDisabled = (record: BusinessApiRow) => !isCatalogActive(record);

  const selectedTargets = useMemo(
    () =>
      selectedRowKeys
        .map((key) => rowMap.get(String(key)))
        .filter((row): row is BusinessApiRow => Boolean(row))
        .map(({ key: _key, ...item }) => item as ScopeCatalogItem),
    [selectedRowKeys, rowMap],
  );

  const openBatch = (mode: 'batch-add' | 'batch-remove') => {
    if (!selectedTargets.length) {
      message.warning('请先勾选要操作的业务 API');
      return;
    }
    setGrantDrawer({ mode, targets: selectedTargets });
  };

  const columns: ProColumns<BusinessApiRow>[] = [
    {
      title: '业务 API',
      dataIndex: 'name',
      width: 340,
      render: (_, record) => (
        <Space direction="vertical" size={0}>
          <Text strong>{record.name || record.scopeCode}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>{record.scopeCode}</Text>
          {record.description && record.description !== record.name ? (
            <Text type="secondary" style={{ fontSize: 12 }}>{record.description}</Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: '所属域',
      dataIndex: 'domain',
      width: 160,
      render: (_, record) => record.domain || '-',
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (_, record) => {
        if (!record.status) return '-';
        return <Tag color={catalogStatusColor(record.status)}>{catalogStatusLabel(record.status)}</Tag>;
      },
    },
    {
      title: '已开通情况',
      dataIndex: 'grants',
      width: 260,
      render: (_, record) => (
        <GrantSummaryTags grants={record.grants} fallback={record.grantSummary} />
      ),
    },
    ...(canGrant
      ? [
          {
            ...TABLE_ACTION_COLUMN_BASE,
            dataIndex: 'option',
            width: 70,
            render: (_: unknown, record: BusinessApiRow) => {
              const disabled = isRowDisabled(record);
              return (
                <TableActions>
                  <TableActionButton
                    title={disabled ? '已停用，不可开通' : '开通权限'}
                    key="grant"
                    icon={<KeyOutlined />}
                    disabled={disabled}
                    onClick={() => setGrantDrawer({ mode: 'single', targets: [record] })}
                  />
                </TableActions>
              );
            },
          } as ProColumns<BusinessApiRow>,
        ]
      : []),
  ];

  return (
    <div>
      {error ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="业务 API 权限目录加载失败"
          description={`${error}（业务 API 定义来自 API 服务；权限目录不可用时无法开通/收回）`}
          action={
            <Button size="small" onClick={() => void onReload()}>
              重试
            </Button>
          }
        />
      ) : null}

      <UnifiedProTable<BusinessApiRow>
        headerTitle="业务 API 用户权限"
        rowKey="key"
        search={false}
        loading={loading}
        dataSource={filteredRows}
        columns={columns}
        pagination={false}
        scroll={{ x: 'max-content' }}
        options={DEFAULT_PRO_TABLE_OPTIONS}
        rowSelection={
          canGrant
            ? {
                selectedRowKeys,
                onChange: (keys) => setSelectedRowKeys(keys),
                getCheckboxProps: (record) => ({
                  disabled: isRowDisabled(record),
                }),
              }
            : undefined
        }
        toolBarRender={() => [
          <Input.Search
            key="search"
            allowClear
            placeholder="搜索名称 / 编码 / 域"
            style={{ width: 240 }}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onSearch={(value) => setKeyword(value)}
          />,
          ...(canGrant
            ? [
                <Button
                  key="batch-add"
                  icon={<SafetyCertificateOutlined />}
                  disabled={selectedRowKeys.length === 0}
                  onClick={() => openBatch('batch-add')}
                >
                  批量开通权限{selectedRowKeys.length ? `（${selectedRowKeys.length}）` : ''}
                </Button>,
                <Button
                  key="batch-remove"
                  danger
                  icon={<SafetyCertificateOutlined />}
                  disabled={selectedRowKeys.length === 0}
                  onClick={() => openBatch('batch-remove')}
                >
                  批量收回权限{selectedRowKeys.length ? `（${selectedRowKeys.length}）` : ''}
                </Button>,
              ]
            : []),
          ...(canViewEffective
            ? [
                <Button
                  key="effective"
                  icon={<TeamOutlined />}
                  onClick={() => setEffectiveOpen(true)}
                >
                  已开通权限
                </Button>,
              ]
            : []),
        ]}
      />

      {grantDrawer ? (
        <GrantPermissionsDrawer
          open
          mode={grantDrawer.mode}
          targets={grantDrawer.targets}
          catalogItems={catalogItems}
          onClose={() => setGrantDrawer(null)}
          onSuccess={() => {
            setSelectedRowKeys([]);
            void onReload();
          }}
        />
      ) : null}

      {effectiveOpen ? (
        <EffectivePermissionsDrawer open onClose={() => setEffectiveOpen(false)} />
      ) : null}
    </div>
  );
};

export default BusinessApiPermissions;
