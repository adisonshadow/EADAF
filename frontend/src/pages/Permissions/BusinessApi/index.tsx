import { useCallback, useEffect, useMemo, useRef, useState, type Key, type ReactNode } from 'react';
import type { ProColumns } from '@ant-design/pro-components';
import { Alert, Button, Checkbox, Input, Pagination, Space, Tag, Tooltip, Typography } from 'antd';
import {
  LoadingOutlined,
  LockOutlined,
  TeamOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import { message } from '@/utils/antdAppApis';
import {
  getUserPermissionBusinessGroups,
  getUserPermissionCatalog,
  normalizeCatalogItems,
  type BusinessApiGroup,
  type BusinessApiGroupsData,
  type CatalogResponseData,
  type ScopeCatalogItem,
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
import {
  buildBusinessSelectionContext,
  buildBusinessTreeRows,
  getBusinessGroupSelectionState,
  getBusinessScopePath,
  isBusinessApiLeaf,
  resolveBusinessLeafScope,
  toBusinessApiLeaf,
  type BusinessApiLeaf,
  type BusinessGroupSelectionState,
  type BusinessTreeRow,
} from './tree';

const { Text } = Typography;

const DEFAULT_SEARCH_PAGE_SIZE = 20;
const SEARCH_PAGE_SIZE_OPTIONS = ['20', '50', '100'];
const SEARCH_DEBOUNCE_MS = 350;

export interface BusinessApiPermissionsProps {
  canGrant: boolean;
  canViewEffective: boolean;
  /** 从应用权限弹窗跳转时定位的业务 API code */
  focusScopeCode?: string;
}

/**
 * 业务 API 用户权限（BUSINESS_API）：
 * - 初始只拉取「前缀 → 业务域」的分组汇总；
 * - 展开业务域时才加载该域 API，并缓存已加载的域；
 * - 搜索走服务端查询 + 分页，避免一次平铺全部业务 API；
 * - 结构：前缀 → 业务域 → API，支持勾选后批量开通 / 批量收回与已开通权限查看。
 */
const BusinessApiPermissions: React.FC<BusinessApiPermissionsProps> = ({
  canGrant,
  canViewEffective,
  focusScopeCode,
}) => {
  const [groups, setGroups] = useState<BusinessApiGroup[]>([]);
  const [summaryTotals, setSummaryTotals] = useState({ apis: 0, domains: 0 });
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupsError, setGroupsError] = useState<string | null>(null);

  const [loadedDomains, setLoadedDomains] = useState<Map<string, BusinessApiLeaf[]>>(new Map());
  const [loadingDomains, setLoadingDomains] = useState<Set<string>>(new Set());
  const [failedDomains, setFailedDomains] = useState<Set<string>>(new Set());
  const [expandedRowKeys, setExpandedRowKeys] = useState<Key[]>([]);
  const [selectingGroupKeys, setSelectingGroupKeys] = useState<Set<string>>(new Set());

  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);

  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [searchPage, setSearchPage] = useState(1);
  const [searchPageSize, setSearchPageSize] = useState(DEFAULT_SEARCH_PAGE_SIZE);
  const [searchItems, setSearchItems] = useState<BusinessApiLeaf[]>([]);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [grantDrawer, setGrantDrawer] = useState<{
    mode: GrantDrawerMode;
    targets: ScopeCatalogItem[];
  } | null>(null);
  const [effectiveOpen, setEffectiveOpen] = useState(false);

  const loadedDomainsRef = useRef<Map<string, BusinessApiLeaf[]>>(new Map());
  const loadingDomainsRef = useRef<Set<string>>(new Set());
  const domainLoadPromisesRef = useRef<Map<string, Promise<BusinessApiLeaf[] | null>>>(new Map());
  const selectingGroupKeysRef = useRef<Set<string>>(new Set());
  const knownRowsRef = useRef<Map<string, BusinessApiLeaf>>(new Map());
  const searchSeqRef = useRef(0);
  const focusHandledRef = useRef<string | undefined>(undefined);

  const setDomainLoading = useCallback((domain: string, loading: boolean) => {
    const next = new Set(loadingDomainsRef.current);
    if (loading) next.add(domain);
    else next.delete(domain);
    loadingDomainsRef.current = next;
    setLoadingDomains(next);
  }, []);

  const setDomainFailed = useCallback((domain: string, failed: boolean) => {
    setFailedDomains((prev) => {
      const next = new Set(prev);
      if (failed) next.add(domain);
      else next.delete(domain);
      return next;
    });
  }, []);

  const storeDomainItems = useCallback((domain: string, items: BusinessApiLeaf[]) => {
    const next = new Map(loadedDomainsRef.current);
    next.set(domain, items);
    loadedDomainsRef.current = next;
    setLoadedDomains(next);
  }, []);

  const loadGroups = useCallback(async (options: { silent?: boolean } = {}) => {
    if (!options.silent) setGroupsLoading(true);
    try {
      const response = await getUserPermissionBusinessGroups({ skipErrorHandler: true });
      if (!isApiSuccess(response)) {
        setGroupsError(getApiErrorMessage(response, '加载业务 API 分组失败'));
        return;
      }
      const data = getApiData<BusinessApiGroupsData>(response);
      setGroups(Array.isArray(data?.groups) ? data.groups : []);
      setSummaryTotals({
        apis: Number(data?.totalApis) || 0,
        domains: Number(data?.totalDomains) || 0,
      });
      setGroupsError(null);
    } catch (error) {
      setGroupsError(formatRequestError(error, '加载业务 API 分组失败'));
    } finally {
      if (!options.silent) setGroupsLoading(false);
    }
  }, []);

  const loadDomainItems = useCallback(
    async (
      domain: string,
      options: { force?: boolean; silentError?: boolean } = {},
    ): Promise<BusinessApiLeaf[] | null> => {
      const pending = domainLoadPromisesRef.current.get(domain);
      if (pending) return pending;
      if (!options.force) {
        const cached = loadedDomainsRef.current.get(domain);
        if (cached) return cached;
      }
      setDomainLoading(domain, true);
      setDomainFailed(domain, false);
      const request = (async (): Promise<BusinessApiLeaf[] | null> => {
        try {
          const response = await getUserPermissionCatalog(
            { types: ['BUSINESS_API'], domain },
            { skipErrorHandler: true },
          );
          if (!isApiSuccess(response)) {
            setDomainFailed(domain, true);
            if (!options.silentError) {
              message.error(getApiErrorMessage(response, '加载业务域 API 失败'));
            }
            return null;
          }
          const payload = getApiData<CatalogResponseData>(response);
          const items = normalizeCatalogItems(payload?.items ?? payload);
          const leaves = items.map(toBusinessApiLeaf);
          leaves.forEach((leaf) => knownRowsRef.current.set(leaf.key, leaf));
          storeDomainItems(domain, leaves);
          return leaves;
        } catch (error) {
          setDomainFailed(domain, true);
          if (!options.silentError) {
            message.error(formatRequestError(error, '加载业务域 API 失败'));
          }
          return null;
        } finally {
          setDomainLoading(domain, false);
        }
      })();
      domainLoadPromisesRef.current.set(domain, request);
      void request.finally(() => {
        if (domainLoadPromisesRef.current.get(domain) === request) {
          domainLoadPromisesRef.current.delete(domain);
        }
      });
      return request;
    },
    [setDomainFailed, setDomainLoading, storeDomainItems],
  );

  const loadSearch = useCallback(async (keywordValue: string, page: number, pageSize: number) => {
    const seq = ++searchSeqRef.current;
    setSearchLoading(true);
    setSearchError(null);
    try {
      const response = await getUserPermissionCatalog(
        { types: ['BUSINESS_API'], search: keywordValue, page, pageSize },
        { skipErrorHandler: true },
      );
      if (seq !== searchSeqRef.current) return;
      if (!isApiSuccess(response)) {
        setSearchError(getApiErrorMessage(response, '搜索业务 API 失败'));
        setSearchItems([]);
        setSearchTotal(0);
        return;
      }
      const payload = getApiData<CatalogResponseData>(response);
      const items = normalizeCatalogItems(payload?.items ?? payload);
      const total = typeof payload?.total === 'number' ? payload.total : items.length;
      // 搜索结果页越界（例如批量收回后总数变少）：跳到最后一页重新查询
      if (page > 1 && items.length === 0 && total > 0) {
        const lastPage = Math.max(1, Math.ceil(total / pageSize));
        if (lastPage < page) {
          setSearchPage(lastPage);
          return;
        }
      }
      const leaves = items.map(toBusinessApiLeaf);
      leaves.forEach((leaf) => knownRowsRef.current.set(leaf.key, leaf));
      setSearchItems(leaves);
      setSearchTotal(total);
    } catch (error) {
      if (seq !== searchSeqRef.current) return;
      setSearchError(formatRequestError(error, '搜索业务 API 失败'));
      setSearchItems([]);
      setSearchTotal(0);
    } finally {
      if (seq === searchSeqRef.current) setSearchLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  // 输入防抖：停止输入后再走服务端搜索；清空输入立即回到分组视图
  useEffect(() => {
    const trimmed = keyword.trim();
    if (!trimmed) {
      setAppliedKeyword('');
      setSearchPage(1);
      return;
    }
    const timer = window.setTimeout(() => {
      setSearchPage(1);
      setAppliedKeyword(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    if (!appliedKeyword) {
      searchSeqRef.current += 1;
      setSearchLoading(false);
      setSearchError(null);
      return;
    }
    void loadSearch(appliedKeyword, searchPage, searchPageSize);
  }, [appliedKeyword, searchPage, searchPageSize, loadSearch]);

  // 从应用权限弹窗带 scopeCode 跳转：精确拉取该 API 后自动打开开通抽屉，并展开所属分组
  useEffect(() => {
    if (!focusScopeCode || focusHandledRef.current === focusScopeCode) return;
    focusHandledRef.current = focusScopeCode;
    let cancelled = false;
    void (async () => {
      try {
        const response = await getUserPermissionCatalog(
          { types: ['BUSINESS_API'], scopeCode: focusScopeCode },
          { skipErrorHandler: true },
        );
        if (cancelled) return;
        if (!isApiSuccess(response)) {
          message.error(getApiErrorMessage(response, '加载业务 API 失败'));
          return;
        }
        const payload = getApiData<CatalogResponseData>(response);
        const items = normalizeCatalogItems(payload?.items ?? payload);
        const targetItem = items.find((item) => item.scopeCode === focusScopeCode) || items[0];
        if (!targetItem) {
          message.warning(`未在权限目录中找到业务 API：${focusScopeCode}`);
          return;
        }
        const leaf = toBusinessApiLeaf(targetItem);
        knownRowsRef.current.set(leaf.key, leaf);
        if (!isCatalogActive(leaf)) {
          message.warning(`业务 API「${leaf.name || leaf.scopeCode}」已停用，暂不能开通`);
          return;
        }
        const { prefix, domain } = getBusinessScopePath(leaf.domain);
        const keysToExpand: Key[] = [];
        if (prefix !== domain) keysToExpand.push(`prefix:${prefix}`);
        keysToExpand.push(`domain:${domain}`);
        setExpandedRowKeys((prev) => Array.from(new Set([...prev, ...keysToExpand])));
        void loadDomainItems(domain);
        setGrantDrawer({ mode: 'single', targets: [leaf] });
      } catch (error) {
        if (!cancelled) message.error(formatRequestError(error, '加载业务 API 失败'));
      }
    })();
    return () => {
      cancelled = true;
      // 兼容 StrictMode 的 effect 二次执行：清理后允许下一次重新定位
      focusHandledRef.current = undefined;
    };
  }, [focusScopeCode, loadDomainItems]);

  const refreshAfterMutation = useCallback(async () => {
    const jobs: Array<Promise<void>> = [loadGroups({ silent: true })];
    loadedDomainsRef.current.forEach((_items, domain) => {
      jobs.push(loadDomainItems(domain, { force: true }).then(() => undefined));
    });
    if (appliedKeyword) {
      jobs.push(loadSearch(appliedKeyword, searchPage, searchPageSize));
    }
    await Promise.all(jobs);
  }, [appliedKeyword, loadDomainItems, loadGroups, loadSearch, searchPage, searchPageSize]);

  const handleGrantSuccess = () => {
    setSelectedRowKeys([]);
    void refreshAfterMutation();
  };

  const isSearchMode = Boolean(appliedKeyword);
  const treeRows = useMemo(
    () => buildBusinessTreeRows(groups, loadedDomains, loadingDomains, failedDomains),
    [groups, loadedDomains, loadingDomains, failedDomains],
  );
  const tableRows = isSearchMode ? searchItems : treeRows;
  const tableLoading = isSearchMode ? searchLoading : groupsLoading && groups.length === 0;

  const handleExpand = (expanded: boolean, record: BusinessTreeRow) => {
    if (!expanded || record.rowType !== 'domain') return;
    if (loadedDomainsRef.current.has(record.domain) || loadingDomainsRef.current.has(record.domain)) {
      return;
    }
    void loadDomainItems(record.domain);
  };

  const markGroupSelecting = useCallback((key: string, selecting: boolean) => {
    if (selecting) selectingGroupKeysRef.current.add(key);
    else selectingGroupKeysRef.current.delete(key);
    setSelectingGroupKeys(new Set(selectingGroupKeysRef.current));
  }, []);

  /**
   * 分组复选框的三态交互：
   * - 选中：懒加载该分组下尚未加载的业务域，再勾选其中全部启用 API；
   * - 取消：移除该分组下所有已选叶子（含搜索结果里已选、但域尚未加载的叶子）；
   * - selectedRowKeys 始终只保存叶子 API，批量开通 / 收回只作用于具体 API。
   */
  const handleGroupSelection = useCallback(
    async (record: BusinessTreeRow, targetChecked: boolean) => {
      if (!canGrant || isBusinessApiLeaf(record)) return;
      const groupKey = String(record.key);
      if (selectingGroupKeysRef.current.has(groupKey)) return;
      const domains =
        record.rowType === 'prefix'
          ? (record.children || []).map((domainRow) => domainRow.domain)
          : [record.domain];
      if (!domains.length) return;
      markGroupSelecting(groupKey, true);
      setExpandedRowKeys((prev) => Array.from(new Set([...prev, groupKey])));
      try {
        const results = await Promise.all(
          domains.map(async (domain) => {
            const cached = loadedDomainsRef.current.get(domain);
            if (cached) return { domain, leaves: cached };
            const leaves = await loadDomainItems(domain, { silentError: true });
            return { domain, leaves: leaves || [] };
          }),
        );
        const loadedLeaves = results.flatMap((result) => result.leaves);
        const failedDomains = results.filter(
          (result) => !loadedDomainsRef.current.has(result.domain),
        );
        const selectableKeys = loadedLeaves
          .filter(isCatalogActive)
          .map((leaf) => String(leaf.key));
        if (targetChecked) {
          if (!selectableKeys.length) {
            message.warning(
              failedDomains.length
                ? `部分业务域加载失败（${failedDomains.length} 个），未能勾选业务 API`
                : '该分组下暂无可勾选的业务 API',
            );
            return;
          }
          setSelectedRowKeys((prev) =>
            Array.from(new Set([...prev.map(String), ...selectableKeys])),
          );
        } else {
          setSelectedRowKeys((prev) => {
            const keysToRemove = new Set(loadedLeaves.map((leaf) => String(leaf.key)));
            prev.forEach((selectedKey) => {
              const leaf = knownRowsRef.current.get(String(selectedKey));
              if (!leaf) return;
              const scope = resolveBusinessLeafScope(leaf);
              const matched =
                record.rowType === 'prefix'
                  ? scope.prefix === record.prefix
                  : scope.domain === record.domain;
              if (matched) keysToRemove.add(String(selectedKey));
            });
            return prev.map(String).filter((key) => !keysToRemove.has(key));
          });
        }
        if (failedDomains.length) {
          message.warning(
            `部分业务域加载失败（${failedDomains.length} 个），已按已加载的 API 更新选择`,
          );
        }
      } finally {
        markGroupSelecting(groupKey, false);
      }
    },
    [canGrant, loadDomainItems, markGroupSelecting],
  );

  const groupSelectionStateByKey = useMemo(() => {
    const selectedLeaves = selectedRowKeys
      .map((key) => knownRowsRef.current.get(String(key)))
      .filter((leaf): leaf is BusinessApiLeaf => Boolean(leaf));
    const context = buildBusinessSelectionContext(selectedLeaves);
    const states = new Map<string, BusinessGroupSelectionState>();
    const walk = (rows: BusinessTreeRow[]) => {
      rows.forEach((row) => {
        if (isBusinessApiLeaf(row)) return;
        states.set(String(row.key), getBusinessGroupSelectionState(row, context));
        if (row.children?.length) walk(row.children as BusinessTreeRow[]);
      });
    };
    walk(treeRows);
    return states;
  }, [treeRows, selectedRowKeys, loadedDomains]);

  const renderSelectionCell = (
    _checked: boolean,
    record: BusinessTreeRow,
    _index: number,
    originNode: ReactNode,
  ) => {
    if (isBusinessApiLeaf(record)) return originNode;
    const state = groupSelectionStateByKey.get(String(record.key));
    const selecting = selectingGroupKeys.has(String(record.key));
    const disabled = Boolean(state?.disabled) || selecting;
    const checkbox = (
      <Checkbox
        checked={Boolean(state?.checked)}
        indeterminate={Boolean(state?.indeterminate)}
        disabled={disabled}
        onChange={(event) => void handleGroupSelection(record, event.target.checked)}
        onClick={(event) => event.stopPropagation()}
        aria-label={`选择${
          record.rowType === 'prefix' ? `前缀 ${record.prefix}` : `业务域 ${record.domain}`
        }下全部业务 API`}
      />
    );
    if (!disabled) return checkbox;
    return (
      <Tooltip title={selecting ? '正在加载该分组的业务 API…' : '该分组下暂无可勾选的业务 API'}>
        <span style={{ display: 'inline-block' }}>{checkbox}</span>
      </Tooltip>
    );
  };

  const handleSearchSubmit = (value: string) => {
    const trimmed = value.trim();
    setSearchPage(1);
    setAppliedKeyword(trimmed);
  };

  const handleSearchPageChange = (page: number, pageSize: number) => {
    if (pageSize !== searchPageSize) {
      setSearchPageSize(pageSize);
      setSearchPage(1);
      return;
    }
    setSearchPage(page);
  };

  const handleExitSearch = () => {
    setKeyword('');
    setAppliedKeyword('');
    setSearchPage(1);
  };

  const getSelectedTargets = (): ScopeCatalogItem[] =>
    selectedRowKeys
      .map((key) => knownRowsRef.current.get(String(key)))
      .filter((row): row is BusinessApiLeaf => Boolean(row))
      .map(({ key: _key, rowType: _rowType, ...item }) => item as ScopeCatalogItem);

  const openBatch = (mode: 'batch-add' | 'batch-remove') => {
    const targets = getSelectedTargets();
    if (!targets.length) {
      message.warning('请先勾选要操作的业务 API');
      return;
    }
    setGrantDrawer({ mode, targets });
  };

  const actionColumn: ProColumns<BusinessTreeRow> = {
    ...TABLE_ACTION_COLUMN_BASE,
    dataIndex: 'option',
    width: 70,
    render: (_, record) => {
      if (!isBusinessApiLeaf(record)) return null;
      const disabled = !isCatalogActive(record);
      return (
        <TableActions>
          <TableActionButton
            title={disabled ? '已停用，不可开通' : '开通权限'}
            key="grant"
            icon={<UnlockOutlined />}
            disabled={disabled}
            onClick={() => setGrantDrawer({ mode: 'single', targets: [record] })}
          />
        </TableActions>
      );
    },
  };

  const columns: ProColumns<BusinessTreeRow>[] = [
    {
      title: '业务 API',
      dataIndex: 'name',
      width: 360,
      render: (_, record) => {
        if (record.rowType === 'prefix') {
          return (
            <Space direction="vertical" size={0}>
              <Space size={6}>
                <Text strong>{record.prefix}</Text>
                {selectingGroupKeys.has(String(record.key)) ? <LoadingOutlined /> : null}
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {record.domainCount} 个业务域 · {record.apiCount} 个业务 API
              </Text>
            </Space>
          );
        }
        if (record.rowType === 'domain') {
          return (
            <Space direction="vertical" size={0}>
              <Space size={6}>
                <Text strong>{record.domain}</Text>
                {record.loading || selectingGroupKeys.has(String(record.key)) ? (
                  <LoadingOutlined />
                ) : null}
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {record.loading
                  ? '正在加载该域 API…'
                  : record.failed && !record.loaded
                    ? '加载失败，收起后重新展开重试'
                    : record.failed && record.loaded
                      ? '刷新失败，显示上次加载的数据'
                      : record.loaded
                        ? `已加载 ${record.children.length} 个 API`
                        : `展开加载该域 ${record.apiCount} 个 API`}
              </Text>
            </Space>
          );
        }
        return (
          <Space direction="vertical" size={0}>
            <Text strong>{record.name || record.scopeCode}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>{record.scopeCode}</Text>
            {record.description && record.description !== record.name ? (
              <Text type="secondary" style={{ fontSize: 12 }}>{record.description}</Text>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: '所属域',
      dataIndex: 'domain',
      width: 150,
      render: (_, record) => {
        if (record.rowType === 'prefix') return `${record.domainCount} 个业务域`;
        if (record.rowType === 'domain') return `${record.apiCount} 个 API`;
        return record.domain || '-';
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (_, record) => {
        if (record.rowType !== 'api') return '-';
        if (!record.status) return '-';
        return <Tag color={catalogStatusColor(record.status)}>{catalogStatusLabel(record.status)}</Tag>;
      },
    },
    {
      title: '已开通情况',
      dataIndex: 'grants',
      width: 260,
      render: (_, record) => {
        if (record.rowType === 'prefix') {
          return (
            <Space direction="vertical" size={0}>
              <Text type="secondary">已开通 {record.grantedApiCount}/{record.apiCount} 项</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                覆盖 {record.grantedDomainCount}/{record.domainCount} 个业务域
              </Text>
            </Space>
          );
        }
        if (record.rowType === 'domain') {
          return <Text type="secondary">已开通 {record.grantedApiCount}/{record.apiCount} 项</Text>;
        }
        return <GrantSummaryTags grants={record.grants} fallback={record.grantSummary} />;
      },
    },
  ];
  if (canGrant) columns.push(actionColumn);

  const selectedHint = selectedRowKeys.length ? `，已选 ${selectedRowKeys.length} 项` : '';
  const hintText = isSearchMode
    ? `搜索「${appliedKeyword}」：共 ${searchTotal} 个业务 API${selectedHint}`
    : `按「平台前缀 → 业务域 → API」逐级展开，展开业务域时才加载该域 API${
        summaryTotals.apis > 0
          ? `（共 ${summaryTotals.apis} 个业务 API / ${summaryTotals.domains} 个业务域）`
          : ''
      }${selectedHint}`;

  return (
    <div>
      {!isSearchMode && groupsError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="业务 API 分组加载失败"
          description={`${groupsError}${groups.length ? '（当前显示上次加载的数据）' : '（业务 API 定义来自 API 服务；分组汇总不可用时无法按域加载）'}`}
          action={
            <Button size="small" onClick={() => void loadGroups()}>
              重试
            </Button>
          }
        />
      ) : null}
      {isSearchMode && searchError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="搜索业务 API 失败"
          description={searchError}
          action={
            <Button
              size="small"
              onClick={() => void loadSearch(appliedKeyword, searchPage, searchPageSize)}
            >
              重试
            </Button>
          }
        />
      ) : null}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          marginBottom: 8,
        }}
      >
        <Text type="secondary" style={{ fontSize: 12 }}>{hintText}</Text>
        {isSearchMode ? (
          <Button type="link" size="small" onClick={handleExitSearch}>
            返回分组视图
          </Button>
        ) : null}
      </div>

      <UnifiedProTable<BusinessTreeRow>
        headerTitle="业务 API 用户权限"
        rowKey="key"
        search={false}
        loading={tableLoading}
        dataSource={tableRows}
        columns={columns}
        pagination={false}
        scroll={{ x: 'max-content' }}
        options={DEFAULT_PRO_TABLE_OPTIONS}
        expandable={{
          expandedRowKeys,
          onExpandedRowsChange: (keys) => setExpandedRowKeys([...keys]),
          onExpand: handleExpand,
        }}
        rowSelection={
          canGrant
            ? {
                selectedRowKeys,
                preserveSelectedRowKeys: true,
                checkStrictly: true,
                onChange: (keys) =>
                  setSelectedRowKeys(
                    keys
                      .map(String)
                      .filter((key) => !key.startsWith('prefix:') && !key.startsWith('domain:')),
                  ),
                getCheckboxProps: (record) => ({
                  // 分组行勾选由 renderSelectionCell 的自定义三态复选框接管；
                  // 这里的 disabled 仅用于让表头全选忽略分组行，避免 prefix/domain key 进入选择集。
                  disabled: isBusinessApiLeaf(record) ? !isCatalogActive(record) : true,
                }),
                renderCell: renderSelectionCell,
              }
            : undefined
        }
        toolBarRender={() => [
          <Input.Search
            key="search"
            allowClear
            placeholder="搜索名称 / 编码 / 描述 / 域"
            style={{ width: 280 }}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onSearch={handleSearchSubmit}
          />,
          ...(canGrant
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

      {isSearchMode && searchTotal > 0 ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
          <Pagination
            current={searchPage}
            pageSize={searchPageSize}
            total={searchTotal}
            showSizeChanger
            pageSizeOptions={SEARCH_PAGE_SIZE_OPTIONS}
            showTotal={(total, range) => `第 ${range[0]}-${range[1]} 条 / 共 ${total} 条`}
            onChange={handleSearchPageChange}
          />
        </div>
      ) : null}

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
    </div>
  );
};

export default BusinessApiPermissions;
