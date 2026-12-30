import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  PageContainer,
  type ProColumns,
} from '@ant-design/pro-components';
import { Alert, Button, Checkbox, Space, Tabs, Tag, Tooltip, Typography } from 'antd';
import { useLocation } from 'react-router-dom';
import { message } from '@/utils/antdAppApis';
import {
  UnlockOutlined,
  LockOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import {
  getBuiltinApis,
  type BuiltinApiItem,
} from '@/services/EADAF/api/builtinApis';
import {
  getUserPermissionCatalog,
  normalizeCatalogItems,
  type ScopeCatalogItem,
  type ScopeType,
} from '@/services/EADAF/api/userPermissions';
import {
  formatRequestError,
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
} from '@/utils/apiResponse';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { TableActionButton, TableActions, TABLE_ACTION_COLUMN_BASE } from '@/components/TableActions';
import { UnifiedProTable } from '@/components/UnifiedProTable';
import { useSecurityAdminReadOnly } from '@/hooks/useSecurityAdminReadOnly';
import { usePermission } from '@/hooks/usePermission';
import GrantPermissionsDrawer, {
  type GrantDrawerMode,
} from '../components/GrantPermissionsDrawer';
import GrantSummaryTags from '../components/GrantSummaryTags';
import EffectivePermissionsDrawer from '../components/EffectivePermissionsDrawer';
import BusinessApiPermissions from '../BusinessApi';
import { isCatalogActive } from '../utils/grants';

const { Text } = Typography;

const PLATFORM_SCOPE_TYPES: ScopeType[] = ['PLATFORM_API'];

const METHOD_COLORS: Record<string, string> = {
  GET: 'blue',
  POST: 'green',
  PUT: 'orange',
  DELETE: 'red',
  PATCH: 'cyan',
};

interface BuiltinApiTreeRow extends BuiltinApiItem {
  key: string;
  isDomain?: boolean;
  children?: BuiltinApiTreeRow[];
}

interface PlatformGroupCheckState {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  selectableLeafKeys: string[];
  allLeafKeys: string[];
}

interface TreeBuildNode {
  code: string;
  children: Record<string, TreeBuildNode>;
  label?: string;
  isLeaf?: boolean;
}

/** 把后端 tree + items 合并成带明细的树表行 */
function buildTreeRows(items: BuiltinApiItem[]): BuiltinApiTreeRow[] {
  const itemMap = new Map(items.map((i) => [i.code, i]));
  const root: TreeBuildNode = { code: '', children: {} };
  items.forEach((item) => {
    const segments = item.code.split(':');
    let node = root;
    segments.forEach((seg, idx) => {
      const isLeaf = idx === segments.length - 1;
      if (!node.children[seg]) node.children[seg] = { code: seg, children: {} };
      node = node.children[seg];
      if (isLeaf) {
        node.label = item.label;
        node.isLeaf = true;
      }
    });
  });

  function toRows(mapNode: TreeBuildNode, parentPath = ''): BuiltinApiTreeRow[] {
    return Object.values(mapNode.children)
      .map((child) => {
        const code = parentPath ? `${parentPath}:${child.code}` : child.code;
        if (child.isLeaf) {
          const item = itemMap.get(code);
          return { ...(item as BuiltinApiItem), key: code, isDomain: false, children: undefined };
        }
        return {
          code,
          key: code,
          isDomain: true,
          domain: '',
          label: child.code,
          routePath: '',
          httpMethods: [],
          actions: [],
          description: '',
          accessRestriction: null,
          configured: false,
          children: toRows(child, code),
        };
      })
      .sort((a, b) => {
        const aLeaf = Boolean(a.routePath);
        const bLeaf = Boolean(b.routePath);
        if (aLeaf !== bLeaf) return aLeaf ? 1 : -1;
        return String(a.code).localeCompare(String(b.code));
      });
  }
  return toRows(root);
}

function collectLeafRows(record: BuiltinApiTreeRow): BuiltinApiTreeRow[] {
  if (record.routePath) return [record];
  const leaves: BuiltinApiTreeRow[] = [];
  (record.children || []).forEach((child) => leaves.push(...collectLeafRows(child)));
  return leaves;
}

const BuiltinApiPage: React.FC = () => {
  const location = useLocation();
  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const initialTab: 'platform' | 'business-api' =
    query.get('tab') === 'business-api' || query.get('scopeType') === 'BUSINESS_API'
      ? 'business-api'
      : 'platform';
  const focusScopeCode = query.get('scopeCode') || undefined;

  const [activeTab, setActiveTab] = React.useState<'platform' | 'business-api'>(initialTab);
  const [rows, setRows] = useState<BuiltinApiItem[]>([]);
  const [catalogItems, setCatalogItems] = useState<ScopeCatalogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [builtinError, setBuiltinError] = useState<string | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [expandedRowKeys, setExpandedRowKeys] = useState<React.Key[]>([]);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [grantDrawer, setGrantDrawer] = useState<{
    mode: GrantDrawerMode;
    targets: ScopeCatalogItem[];
  } | null>(null);
  const [effectiveOpen, setEffectiveOpen] = useState(false);
  const platformRequestedRef = useRef(false);

  const readOnly = useSecurityAdminReadOnly();
  const canGrantAction = usePermission('permission:grant') && !readOnly;
  const canViewEffective =
    usePermission('permission:grant')
    || usePermission('console:authorization:permission_grant:read');

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const treeRows = useMemo(() => buildTreeRows(rows), [rows]);

  /** PLATFORM_API 目录项（按内置 API code 索引） */
  const catalogByCode = useMemo(() => {
    const map = new Map<string, ScopeCatalogItem>();
    catalogItems
      .filter((item) => item.scopeType === 'PLATFORM_API')
      .forEach((item) => map.set(item.scopeCode, item));
    return map;
  }, [catalogItems]);

  const loadBuiltinApis = useCallback(async () => {
    setLoading(true);
    setBuiltinError(null);
    try {
      const res = await getBuiltinApis();
      if (isApiSuccess(res)) {
        setRows(getApiData<{ items?: BuiltinApiItem[] }>(res)?.items || []);
      } else {
        const errorMessage = getApiErrorMessage(res, '加载平台接口失败');
        setBuiltinError(errorMessage);
        message.error(errorMessage);
      }
    } catch (error) {
      const errorMessage = formatRequestError(error, '加载平台接口失败');
      setBuiltinError(errorMessage);
      message.error(errorMessage);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await getUserPermissionCatalog(
        { types: PLATFORM_SCOPE_TYPES },
        { skipErrorHandler: true },
      );
      if (!isApiSuccess(res)) {
        setCatalogError(getApiErrorMessage(res, '权限目录加载失败'));
        setCatalogItems([]);
        return;
      }
      const payload = getApiData<{ items?: ScopeCatalogItem[] }>(res);
      setCatalogItems(normalizeCatalogItems(payload?.items ?? payload));
    } catch (error) {
      setCatalogError(formatRequestError(error, '权限目录加载失败'));
      setCatalogItems([]);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  // 只有切到「平台接口权限」页签时才加载；业务 API 页签完全不请求平台接口数据。
  useEffect(() => {
    if (activeTab !== 'platform' || platformRequestedRef.current) return;
    platformRequestedRef.current = true;
    void loadBuiltinApis();
    void loadCatalog();
  }, [activeTab, loadBuiltinApis, loadCatalog]);

  const leafRowMap = useMemo(() => {
    const map = new Map<string, BuiltinApiTreeRow>();
    const walk = (nodes: BuiltinApiTreeRow[]) => {
      nodes.forEach((node) => {
        if (node.routePath) map.set(node.key, node);
        if (node.children?.length) walk(node.children);
      });
    };
    walk(treeRows);
    return map;
  }, [treeRows]);

  const isRowSelectable = useCallback(
    (record: BuiltinApiTreeRow) => {
      if (!record.routePath) return false;
      const item = catalogByCode.get(record.code);
      return isCatalogActive(item);
    },
    [catalogByCode],
  );

  const groupSelectionStateByKey = useMemo(() => {
    const states = new Map<string, PlatformGroupCheckState>();
    const selectedKeySet = new Set(selectedRowKeys.map(String));
    const walk = (list: BuiltinApiTreeRow[]) => {
      list.forEach((row) => {
        if (!row.routePath) {
          const leaves = collectLeafRows(row);
          const selectableKeys = leaves
            .filter((leaf) => isRowSelectable(leaf))
            .map((leaf) => String(leaf.key));
          const allKeys = leaves.map((leaf) => String(leaf.key));
          const selectedCount = selectableKeys.filter((key) => selectedKeySet.has(key)).length;
          states.set(String(row.key), {
            checked: selectableKeys.length > 0 && selectedCount === selectableKeys.length,
            indeterminate: selectedCount > 0 && selectedCount < selectableKeys.length,
            disabled: selectableKeys.length === 0,
            selectableLeafKeys: selectableKeys,
            allLeafKeys: allKeys,
          });
        }
        if (row.children?.length) walk(row.children);
      });
    };
    walk(treeRows);
    return states;
  }, [treeRows, selectedRowKeys, isRowSelectable]);

  /** 分组三态复选框：选中 / 取消其下全部可开通叶子，selectedRowKeys 只保存叶子 API */
  const handleGroupSelection = (record: BuiltinApiTreeRow, targetChecked: boolean) => {
    const state = groupSelectionStateByKey.get(String(record.key));
    if (!state || state.disabled) return;
    setSelectedRowKeys((prev) => {
      const next = new Set(prev.map(String));
      if (targetChecked) {
        state.selectableLeafKeys.forEach((key) => next.add(key));
      } else {
        state.allLeafKeys.forEach((key) => next.delete(key));
      }
      return Array.from(next);
    });
  };

  const renderSelectionCell = (
    _checked: boolean,
    record: BuiltinApiTreeRow,
    _index: number,
    originNode: ReactNode,
  ) => {
    if (record.routePath) return originNode;
    const state = groupSelectionStateByKey.get(String(record.key));
    const disabled = !state || state.disabled;
    const checkbox = (
      <Checkbox
        checked={Boolean(state?.checked)}
        indeterminate={Boolean(state?.indeterminate)}
        disabled={disabled}
        onChange={(event) => handleGroupSelection(record, event.target.checked)}
        onClick={(event) => event.stopPropagation()}
        aria-label={`选择分组 ${record.code} 下全部平台接口`}
      />
    );
    if (!disabled) return checkbox;
    const reason =
      catalogError && catalogItems.length === 0
        ? '权限目录不可用，暂无可勾选接口'
        : catalogLoading && catalogItems.length === 0
          ? '权限目录加载中，请稍后再试'
          : '该分组下暂无可开通的平台接口';
    return (
      <Tooltip title={reason}>
        <span style={{ display: 'inline-block' }}>{checkbox}</span>
      </Tooltip>
    );
  };

  const selectedTargets = useMemo(
    () =>
      selectedRowKeys
        .map((key) => leafRowMap.get(String(key)))
        .map((row) => (row ? catalogByCode.get(row.code) : undefined))
        .filter((item): item is ScopeCatalogItem => Boolean(item)),
    [selectedRowKeys, leafRowMap, catalogByCode],
  );

  const openSingleGrant = (record: BuiltinApiTreeRow) => {
    const item = catalogByCode.get(record.code);
    if (!item) {
      message.warning(
        catalogLoading
          ? '权限目录加载中，请稍后再试'
          : catalogError
            ? '权限目录加载失败，暂不能开通平台接口'
            : '权限目录未收录该平台接口，暂不能开通',
      );
      return;
    }
    if (!isCatalogActive(item)) {
      message.warning('该平台接口已停用，需启用后再开通');
      return;
    }
    setGrantDrawer({ mode: 'single', targets: [item] });
  };

  const openDomainBatch = (record: BuiltinApiTreeRow) => {
    const leaves = collectLeafRows(record);
    const targets = leaves
      .map((leaf) => catalogByCode.get(leaf.code))
      .filter((item): item is ScopeCatalogItem => Boolean(item))
      .filter((item) => isCatalogActive(item));
    if (!targets.length) {
      message.warning(
        catalogLoading
          ? '权限目录加载中，请稍后再试'
          : catalogError
            ? '权限目录加载失败，暂不能批量开通'
            : '该域暂无可开通的平台接口（权限目录未收录或已停用）',
      );
      return;
    }
    setGrantDrawer({ mode: 'batch-add', targets });
  };

  const openBatch = (mode: 'batch-add' | 'batch-remove') => {
    if (!selectedTargets.length) {
      message.warning('请先勾选要操作的平台接口');
      return;
    }
    setGrantDrawer({ mode, targets: selectedTargets });
  };

  const handleGrantSuccess = () => {
    setSelectedRowKeys([]);
    void loadCatalog();
  };

  const actionColumn: ProColumns<BuiltinApiTreeRow> = {
    ...TABLE_ACTION_COLUMN_BASE,
    dataIndex: 'option',
    width: 70,
    render: (_, record) => {
      if (!record.routePath) {
        return (
          <TableActions>
            <TableActionButton
              title="批量开通权限（当前分组下全部权限项，仅追加来源）"
              key="domain-batch"
              icon={<UnlockOutlined />}
              onClick={() => openDomainBatch(record)}
            />
          </TableActions>
        );
      }
      const item = catalogByCode.get(record.code);
      const disabled = !isCatalogActive(item);
      return (
        <TableActions>
          <TableActionButton
            title={
              !item
                ? catalogError
                  ? '权限目录加载失败'
                  : '权限目录未收录'
                : disabled
                  ? '已停用，不可开通'
                  : '开通权限'
            }
            key="grant"
            icon={<UnlockOutlined />}
            disabled={disabled}
            onClick={() => openSingleGrant(record)}
          />
        </TableActions>
      );
    },
  };

  const columns: ProColumns<BuiltinApiTreeRow>[] = [
    {
      title: '内置 API',
      dataIndex: 'code',
      width: 320,
      render: (_, record) => {
        if (!record.routePath) {
          return <Text strong>{record.label}</Text>;
        }
        return (
          <Space direction="vertical" size={0}>
            <span>{record.label}</span>
            <Text type="secondary" style={{ fontSize: 12 }}>{record.code}</Text>
          </Space>
        );
      },
    },
    {
      title: '路由',
      dataIndex: 'routePath',
      width: 280,
      render: (_, record) => {
        if (!record.routePath) return '-';
        return (
          <Space direction="vertical" size={0}>
            <Text code style={{ fontSize: 12 }}>{record.routePath}</Text>
            <Space size={4}>
              {(record.httpMethods || []).map((m) => (
                <Tag key={m} color={METHOD_COLORS[m] || 'default'} style={{ margin: 0 }}>{m}</Tag>
              ))}
            </Space>
          </Space>
        );
      },
    },
    {
      title: '操作类型',
      dataIndex: 'actions',
      width: 140,
      render: (_, record) => {
        if (!record.routePath) return '-';
        return (record.actions || []).map((a) => <Tag key={a}>{a}</Tag>);
      },
    },
    {
      title: '已开通情况',
      dataIndex: 'grantSummary',
      width: 240,
      render: (_, record) => {
        if (!record.routePath) {
          if (catalogLoading && catalogItems.length === 0) {
            return <Tag color="default">加载中...</Tag>;
          }
          if (catalogError && catalogItems.length === 0) {
            return <Tag color="default">目录不可用</Tag>;
          }
          const leaves = collectLeafRows(record);
          const items = leaves
            .map((leaf) => catalogByCode.get(leaf.code))
            .filter((item): item is ScopeCatalogItem => Boolean(item));
          if (!items.length) return '-';
          const grantedCount = items.filter((item) => (item.grants || []).length > 0).length;
          return (
            <Text type="secondary">
              已开通 {grantedCount}/{items.length} 项
            </Text>
          );
        }
        const item = catalogByCode.get(record.code);
        if (!item) {
          if (catalogLoading) {
            return <Tag color="default">加载中...</Tag>;
          }
          return catalogError ? <Tag color="default">目录不可用</Tag> : <Tag color="default">未收录</Tag>;
        }
        return <GrantSummaryTags grants={item.grants} fallback={item.grantSummary} />;
      },
    },
    ...(canGrantAction ? [actionColumn] : []),
  ];

  const platformTab = (
    <>
      {readOnly ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="安全保密管理员只读，不能修改平台接口开通情况"
        />
      ) : null}
      {catalogError ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message="权限目录加载失败，开通情况与开通操作暂不可用"
          description={catalogError}
          action={
            <Button size="small" onClick={() => void loadCatalog()}>
              重试
            </Button>
          }
        />
      ) : null}
      {builtinError ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message="平台接口清单加载失败，接口树暂不可用"
          description={builtinError}
          action={
            <Button size="small" onClick={() => void loadBuiltinApis()}>
              重试
            </Button>
          }
        />
      ) : null}
      <Text type="secondary" style={{ display: 'block', marginBottom: 8, fontSize: 12 }}>
        接口按「域 → 资源」分组并默认收起；展开对应分组时才显示接口明细，支持按分组批量开通。
      </Text>
      <UnifiedProTable<BuiltinApiTreeRow>
        headerTitle="平台接口权限"
        rowKey="key"
        search={false}
        loading={loading || (catalogLoading && catalogItems.length === 0)}
        dataSource={treeRows}
        columns={columns}
        pagination={false}
        scroll={{ x: 'max-content' }}
        options={DEFAULT_PRO_TABLE_OPTIONS}
        expandable={{
          expandedRowKeys,
          onExpandedRowsChange: (keys) => setExpandedRowKeys([...keys]),
        }}
        rowSelection={
          canGrantAction
            ? {
                selectedRowKeys,
                checkStrictly: true,
                onChange: (keys) =>
                  setSelectedRowKeys(keys.map(String).filter((key) => leafRowMap.has(key))),
                getCheckboxProps: (record) => ({
                  // 分组行勾选由 renderSelectionCell 的自定义三态复选框接管；
                  // 这里的 disabled 仅用于让表头全选忽略分组行。
                  disabled: record.routePath ? !isRowSelectable(record) : true,
                }),
                renderCell: renderSelectionCell,
              }
            : undefined
        }
        toolBarRender={() => [
          ...(canGrantAction
            ? [
                <Button
                  key="batch-add"
                  icon={<UnlockOutlined />}
                  disabled={selectedRowKeys.length === 0}
                  onClick={() => openBatch('batch-add')}
                >
                  批量开通权限{selectedRowKeys.length ? `（${selectedRowKeys.length}）` : ''}
                </Button>,
                <Button
                  key="batch-remove"
                  danger
                  icon={<LockOutlined />}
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
    </>
  );

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'platform' | 'business-api')}
        items={[
          {
            key: 'platform',
            label: '平台接口权限',
            children: platformTab,
          },
          {
            key: 'business-api',
            label: '业务 API 用户权限',
            children: (
              <BusinessApiPermissions
                canGrant={canGrantAction}
                canViewEffective={canViewEffective}
                focusScopeCode={focusScopeCode}
              />
            ),
          },
        ]}
      />

      {grantDrawer ? (
        <GrantPermissionsDrawer
          open
          mode={grantDrawer.mode}
          targets={grantDrawer.targets}
          onClose={() => setGrantDrawer(null)}
          onSuccess={handleGrantSuccess}
        />
      ) : null}

      {effectiveOpen ? (
        <EffectivePermissionsDrawer open onClose={() => setEffectiveOpen(false)} />
      ) : null}
    </PageContainer>
  );
};

export default BuiltinApiPage;
