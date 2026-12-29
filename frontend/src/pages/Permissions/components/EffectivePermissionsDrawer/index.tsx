import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { ReloadOutlined, SafetyCertificateOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { getRoles } from '@/services/EADAF/api/roles';
import { getUsers } from '@/services/EADAF/api/users';
import {
  getUserPermissionEffective,
  type EffectiveItem,
  type EffectiveSource,
  type ScopeType,
  type UserPermissionEffective,
} from '@/services/EADAF/api/userPermissions';
import {
  formatRequestError,
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
} from '@/utils/apiResponse';
import {
  DUTY_LABELS,
  SCOPE_TYPE_COLORS,
  SCOPE_TYPE_LABELS,
  SCOPE_TYPE_ORDER,
  SCOPE_TYPE_SHORT_LABELS,
  describeManagementScope,
} from '../../utils/grants';

const { Text } = Typography;

export interface EffectivePermissionsDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 初始查看维度；不传时按 roleId/userId 推断，默认按角色 */
  subjectType?: 'role' | 'user';
  roleId?: string;
  userId?: string;
}

interface SubjectOption {
  label: string;
  value: string;
}

type TypeFilter = 'ALL' | ScopeType;

interface SourceTagView {
  label: string;
  color: string;
  tooltip?: string;
}

function describeEffectiveSource(source: EffectiveSource): SourceTagView {
  const via = source.via || source.subjectType;
  const name = source.subjectName || source.subjectId || '';
  switch (via) {
    case 'direct':
      return { label: name ? `直接开通（${name}）` : '直接开通', color: 'green' };
    case 'all_users':
      return { label: '全部登录用户', color: 'green' };
    case 'role':
      return { label: `角色：${name}`, color: 'purple' };
    case 'user':
      return { label: `用户：${name}`, color: 'blue' };
    case 'department':
      return {
        label: `组织：${name}${source.includeDescendants ? '（含下级组织）' : ''}`,
        color: 'geekblue',
      };
    case 'duty':
      return {
        label: `职责：${source.subjectName || DUTY_LABELS[name] || name}`,
        color: 'gold',
      };
    case 'app_bound_org':
      return {
        label: '随应用组织范围（随应用动态生效）',
        color: 'orange',
        tooltip: '该来源依赖请求上下文：应用需已授权该业务 API，且用户属于该应用绑定的组织范围；不会作为静态来源展示在个人权限清单中。',
      };
    case 'dependency': {
      const scope = source.viaScope;
      const scopeLabel = scope
        ? `${SCOPE_TYPE_SHORT_LABELS[scope.scopeType] || scope.scopeType} ${scope.scopeCode}`
        : name;
      return {
        label: `依赖：${scopeLabel}`,
        color: 'cyan',
        tooltip: '因开通了依赖它的菜单 / 操作权限而自动生效，不需要单独开通。',
      };
    }
    default:
      return {
        label: source.subjectName || source.subjectId || String(via || '来源'),
        color: 'default',
      };
  }
}

function dedupeSources(sources: EffectiveSource[] | undefined): EffectiveSource[] {
  const seen = new Set<string>();
  const list: EffectiveSource[] = [];
  (sources || []).forEach((source) => {
    const key = `${source.via || ''}|${source.subjectType || ''}|${source.subjectId || ''}|${source.subjectName || ''}|${
      source.viaScope ? `${source.viaScope.scopeType}:${source.viaScope.scopeCode}` : ''
    }`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(source);
  });
  return list;
}

function effectiveItemSearchText(item: EffectiveItem): string {
  const sourceText = (item.sources || [])
    .map((source) => `${source.subjectName || ''} ${source.subjectId || ''} ${source.via || ''} ${source.viaScope?.scopeCode || ''}`)
    .join(' ');
  return `${item.name || ''} ${item.scopeCode} ${item.domain || ''} ${sourceText}`.toLowerCase();
}

/**
 * 已开通权限抽屉：按角色 / 按用户查看服务端有效权限。
 * 展示按 MENU / BUTTON / PLATFORM_API / BUSINESS_API 分组、来源标签、依赖/条件标签与数量，并支持类型过滤与搜索。
 */
const EffectivePermissionsDrawer: React.FC<EffectivePermissionsDrawerProps> = ({
  open,
  onClose,
  subjectType,
  roleId,
  userId,
}) => {
  const initialType: 'role' | 'user' = subjectType || (roleId ? 'role' : userId ? 'user' : 'role');
  const [activeType, setActiveType] = useState<'role' | 'user'>(initialType);
  const [selectedRoleId, setSelectedRoleId] = useState<string | undefined>(roleId);
  const [selectedUserId, setSelectedUserId] = useState<string | undefined>(userId);
  const [roleOptions, setRoleOptions] = useState<SubjectOption[]>([]);
  const [userOptions, setUserOptions] = useState<SubjectOption[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [data, setData] = useState<UserPermissionEffective | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!open) return;
    setActiveType(subjectType || (roleId ? 'role' : userId ? 'user' : 'role'));
    setSelectedRoleId(roleId);
    setSelectedUserId(userId);
    setKeyword('');
    setTypeFilter('ALL');
  }, [open, subjectType, roleId, userId]);

  // 加载角色 / 用户下拉数据
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setOptionsLoading(true);
    setOptionsError(null);
    Promise.all([
      getRoles({ page: 1, size: -1, status: 'ACTIVE' }).catch(() => null),
      getUsers({ page: 1, size: 500, status: 'ACTIVE' }).catch(() => null),
    ])
      .then(([rolesRes, usersRes]) => {
        if (cancelled) return;
        if (rolesRes === null && usersRes === null) {
          setOptionsError('角色 / 用户选项加载失败，请检查权限或稍后重试');
        } else {
          if (rolesRes && isApiSuccess(rolesRes)) {
            const items = getApiData<{ items?: API.Role[] }>(rolesRes)?.items || [];
            setRoleOptions(
              items
                .filter((role) => role.role_id)
                .map((role) => ({
                  label: `${role.role_name || role.code || role.role_id}${role.code ? ` (${role.code})` : ''}`,
                  value: String(role.role_id),
                }))
                .sort((a, b) => a.label.localeCompare(b.label, 'zh')),
            );
          }
          if (usersRes && isApiSuccess(usersRes)) {
            const items = getApiData<{ items?: API.User[] }>(usersRes)?.items || [];
            setUserOptions(
              items
                .filter((user) => user.user_id)
                .map((user) => ({
                  label: `${user.name || user.username || user.user_id}${user.username ? ` (${user.username})` : ''}`,
                  value: String(user.user_id),
                }))
                .sort((a, b) => a.label.localeCompare(b.label, 'zh')),
            );
          }
        }
      })
      .finally(() => {
        if (!cancelled) setOptionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const subjectId = activeType === 'role' ? selectedRoleId : selectedUserId;

  // 加载服务端有效权限
  useEffect(() => {
    if (!open) return;
    if (!subjectId) {
      setData(undefined);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = activeType === 'role' ? { roleId: subjectId } : { userId: subjectId };
    getUserPermissionEffective(params, { skipErrorHandler: true })
      .then((res) => {
        if (cancelled) return;
        if (!isApiSuccess(res)) {
          setError(getApiErrorMessage(res, '加载已开通权限失败'));
          setData(undefined);
          return;
        }
        const payload = getApiData<UserPermissionEffective>(res);
        if (!payload || !Array.isArray(payload.items)) {
          setError('已开通权限返回格式异常');
          setData(undefined);
          return;
        }
        setData({ ...payload, items: payload.items.filter((item) => item && item.scopeCode) });
      })
      .catch((requestError) => {
        if (cancelled) return;
        setError(formatRequestError(requestError, '加载已开通权限失败'));
        setData(undefined);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeType, subjectId, reloadToken]);

  // 切换主体时重置筛选
  useEffect(() => {
    setKeyword('');
    setTypeFilter('ALL');
  }, [activeType, subjectId]);

  const typeCounts = useMemo(() => {
    const counts: Record<ScopeType, number> = {
      MENU: 0,
      BUTTON: 0,
      PLATFORM_API: 0,
      BUSINESS_API: 0,
    };
    (data?.items || []).forEach((item) => {
      if (item.scopeType in counts) counts[item.scopeType] += 1;
    });
    return counts;
  }, [data]);

  const filteredByType = useMemo(() => {
    const keywordLower = keyword.trim().toLowerCase();
    const result: Record<ScopeType, EffectiveItem[]> = {
      MENU: [],
      BUTTON: [],
      PLATFORM_API: [],
      BUSINESS_API: [],
    };
    (data?.items || []).forEach((item) => {
      if (!(item.scopeType in result)) return;
      if (typeFilter !== 'ALL' && item.scopeType !== typeFilter) return;
      if (keywordLower && !effectiveItemSearchText(item).includes(keywordLower)) return;
      result[item.scopeType].push(item);
    });
    const sortItems = (items: EffectiveItem[]) =>
      items.sort((a, b) =>
        `${a.name || ''}${a.scopeCode}`.localeCompare(`${b.name || ''}${b.scopeCode}`, 'zh'),
      );
    SCOPE_TYPE_ORDER.forEach((type) => sortItems(result[type]));
    return result;
  }, [data, typeFilter, keyword]);

  const visibleCount = SCOPE_TYPE_ORDER.reduce((sum, type) => sum + filteredByType[type].length, 0);
  const selectedLabel =
    activeType === 'role'
      ? roleOptions.find((item) => item.value === selectedRoleId)?.label
      : userOptions.find((item) => item.value === selectedUserId)?.label;

  // 输入框已有 id 但选项尚未加载完时，用服务端返回的 subjectName 作为兜底选项
  const currentOptions = useMemo<SubjectOption[]>(() => {
    const base = activeType === 'role' ? roleOptions : userOptions;
    const selected = activeType === 'role' ? selectedRoleId : selectedUserId;
    if (selected && data?.subjectName && !base.some((item) => item.value === selected)) {
      return [{ label: data.subjectName, value: selected }, ...base];
    }
    return base;
  }, [activeType, roleOptions, userOptions, selectedRoleId, selectedUserId, data?.subjectName]);

  const renderItem = (item: EffectiveItem) => {
    const sources = dedupeSources(item.sources);
    const hasDirectSource = sources.some((source) => source.via === 'direct');
    const showDirectTag = activeType === 'role' ? Boolean(item.direct) : hasDirectSource;
    const dependencyOnly =
      !item.direct && sources.some((source) => source.via === 'dependency');
    return (
      <div
        key={`${item.scopeType}:${item.scopeCode}`}
        style={{
          border: '1px solid #f0f0f0',
          borderRadius: 8,
          padding: '10px 12px',
          background: '#fff',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <div>
              <Text strong>{item.name || item.scopeCode}</Text>
              {item.domain ? <Tag style={{ marginLeft: 8 }}>{item.domain}</Tag> : null}
            </div>
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>{item.scopeCode}</Text>
            </div>
          </div>
          <Space size={[4, 4]} wrap style={{ justifyContent: 'flex-end' }}>
            {showDirectTag ? <Tag color="green" style={{ margin: 0 }}>直接开通</Tag> : null}
            {dependencyOnly ? (
              <Tooltip title="因开通了依赖它的菜单 / 操作权限而自动生效">
                <Tag color="cyan" style={{ margin: 0 }}>依赖生效</Tag>
              </Tooltip>
            ) : null}
            {item.conditional ? (
              <Tooltip title="该权限可能随请求上下文 / 应用组织范围生效">
                <Tag color="orange" icon={<ThunderboltOutlined />} style={{ margin: 0 }}>条件生效</Tag>
              </Tooltip>
            ) : null}
          </Space>
        </div>
        <div style={{ marginTop: 8 }}>
          {sources.length ? (
            <Space size={[4, 4]} wrap>
              {sources.map((source, index) => {
                const view = describeEffectiveSource(source);
                const tag = (
                  <Tag key={`${view.label}-${index}`} color={view.color} style={{ margin: 0 }}>
                    {view.label}
                  </Tag>
                );
                return (
                  <Fragment key={`${view.label}-${index}`}>
                    {view.tooltip ? (
                      <Tooltip title={view.tooltip}>{tag}</Tooltip>
                    ) : (
                      tag
                    )}
                    {source.managementScope ? (
                      <Tooltip title="该来源附带的管理范围">
                        <Tag color="geekblue" style={{ margin: 0 }}>
                          管理范围：{describeManagementScope(source.managementScope)}
                        </Tag>
                      </Tooltip>
                    ) : null}
                  </Fragment>
                );
              })}
            </Space>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>未返回来源明细</Text>
          )}
        </div>
      </div>
    );
  };

  const typeFilterOptions = [
    { label: `全部类型（${data?.items.length || 0}）`, value: 'ALL' },
    ...SCOPE_TYPE_ORDER.map((type) => ({
      label: `${SCOPE_TYPE_LABELS[type]}（${typeCounts[type]}）`,
      value: type,
    })),
  ];

  return (
    <Drawer
      title={
        <Space size={8}>
          <SafetyCertificateOutlined />
          <span>已开通权限</span>
        </Space>
      }
      width={860}
      open={open}
      onClose={onClose}
      destroyOnHidden
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            数据来自服务端有效权限计算（含依赖闭包与来源并集）
          </Text>
          <Button onClick={onClose}>关闭</Button>
        </div>
      }
    >
      <Space direction="vertical" size={14} style={{ width: '100%' }}>
        <Space wrap>
          <Select
            style={{ width: 130 }}
            value={activeType}
            options={[
              { label: '按角色', value: 'role' },
              { label: '按用户', value: 'user' },
            ]}
            onChange={(next: 'role' | 'user') => setActiveType(next)}
          />
          <Select
            style={{ width: 340 }}
            showSearch
            allowClear
            optionFilterProp="label"
            placeholder={activeType === 'role' ? '选择角色查看已开通权限' : '搜索并选择用户查看已开通权限'}
            loading={optionsLoading}
            options={currentOptions}
            value={activeType === 'role' ? selectedRoleId : selectedUserId}
            onChange={(value) => {
              if (activeType === 'role') setSelectedRoleId(value);
              else setSelectedUserId(value);
            }}
          />
          <Button
            icon={<ReloadOutlined />}
            onClick={() => setReloadToken((prev) => prev + 1)}
            disabled={!subjectId || loading}
          >
            刷新
          </Button>
        </Space>

        {optionsError ? <Alert type="warning" showIcon message={optionsError} /> : null}

        <Alert
          type="info"
          showIcon
          message={
            activeType === 'role'
              ? '按角色查看：展示该角色直接开通与因依赖自动生效的权限；角色被组织继承时，请在「按用户」视图查看具体用户的继承来源。'
              : '按用户查看：展示该用户的静态有效权限与全部来源（直接、角色、组织、职责、依赖）；「随应用组织范围」属于请求上下文相关来源，按应用调用时动态生效。'
          }
        />

        {!subjectId ? (
          <Empty
            style={{ marginTop: 48 }}
            description={activeType === 'role' ? '请选择角色查看已开通权限' : '请选择用户查看已开通权限'}
          />
        ) : (
          <Spin spinning={loading}>
            {error ? (
              <Alert
                type="error"
                showIcon
                message="加载已开通权限失败"
                description={error}
                action={
                  <Button size="small" onClick={() => setReloadToken((prev) => prev + 1)}>
                    重试
                  </Button>
                }
              />
            ) : data ? (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 12,
                    border: '1px solid #f0f0f0',
                    borderRadius: 8,
                    padding: '10px 12px',
                    background: '#fafafa',
                  }}
                >
                  <div>
                    <Space size={8} wrap>
                      <Text strong style={{ fontSize: 16 }}>
                        {data.subjectName || selectedLabel || subjectId}
                      </Text>
                      <Tag color={activeType === 'role' ? 'purple' : 'blue'}>
                        {activeType === 'role' ? '角色' : '用户'}
                      </Tag>
                      {data.superAdmin ? (
                        <Tooltip title="超级管理员直接绑定，视为拥有全部有效权限">
                          <Tag color="gold">超级管理员</Tag>
                        </Tooltip>
                      ) : null}
                    </Space>
                    <div style={{ marginTop: 4 }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        共 {data.items.length} 项有效权限：
                        菜单 {typeCounts.MENU} · 操作 {typeCounts.BUTTON} · 平台接口 {typeCounts.PLATFORM_API} · 业务 API {typeCounts.BUSINESS_API}
                      </Text>
                    </div>
                  </div>
                </div>

                <Space wrap>
                  <Select
                    style={{ width: 220 }}
                    value={typeFilter}
                    options={typeFilterOptions}
                    onChange={(value: TypeFilter) => setTypeFilter(value)}
                  />
                  <Input.Search
                    allowClear
                    style={{ width: 320 }}
                    placeholder="搜索权限名称 / 编码 / 来源"
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                    onSearch={(value) => setKeyword(value)}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    当前展示 {visibleCount} 项
                  </Text>
                </Space>

                {data.items.length === 0 ? (
                  <Empty style={{ marginTop: 32 }} description="该主体暂无已开通权限" />
                ) : visibleCount === 0 ? (
                  <Empty style={{ marginTop: 32 }} description="没有符合条件的权限项" />
                ) : (
                  <Space direction="vertical" size={14} style={{ width: '100%' }}>
                    {SCOPE_TYPE_ORDER.map((type) => {
                      if (typeFilter !== 'ALL' && type !== typeFilter) return null;
                      const items = filteredByType[type];
                      return (
                        <div key={type}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              marginBottom: 8,
                              paddingBottom: 6,
                              borderBottom: '1px dashed #e8e8e8',
                            }}
                          >
                            <Tag color={SCOPE_TYPE_COLORS[type]} style={{ margin: 0 }}>
                              {SCOPE_TYPE_LABELS[type]}
                            </Tag>
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {items.length} 项
                            </Text>
                          </div>
                          {items.length ? (
                            <Space direction="vertical" size={8} style={{ width: '100%' }}>
                              {items.map(renderItem)}
                            </Space>
                          ) : (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description={keyword ? '无匹配项' : '暂无'}
                              style={{ margin: '8px 0' }}
                            />
                          )}
                        </div>
                      );
                    })}
                  </Space>
                )}
              </>
            ) : null}
          </Spin>
        )}
      </Space>
    </Drawer>
  );
};

export default EffectivePermissionsDrawer;
