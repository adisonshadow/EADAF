import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageContainer } from '@ant-design/pro-components';
import {
  ApiOutlined,
  ApartmentOutlined,
  AppstoreOutlined,
  ArrowRightOutlined,
  AuditOutlined,
  BarChartOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  CloudServerOutlined,
  DatabaseOutlined,
  FolderOutlined,
  HeartOutlined,
  PartitionOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Row,
  Skeleton,
  Tag,
  theme,
  Tooltip,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import type { ReactNode } from 'react';
import type { MenuDataItem } from '@ant-design/pro-components';
import { useInitialState } from '@/providers/InitialStateProvider';
import { buildMenuAccessContext, buildMenuData, menuContainsPath } from '@/routes/config';
import { EMPTY_EFFECTIVE_PERMISSIONS } from '@/services/EADAF/api/userPermissions';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import {
  getDashboardOverview,
  type DashboardOverview,
} from '@/services/EADAF/api/dashboard';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import { readRecentVisits, clearRecentVisits } from '@/utils/recentVisits';
import TrendChart from './TrendChart';
import './index.scss';

const { Text } = Typography;

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const ROLE_LABEL: Record<string, string> = {
  system_admin: '系统管理员',
  security_admin: '安全保密管理员',
  auditor: '安全审计员',
};

/** 操作类型 → 动词；未列出的直接显示原码，避免"猜错含义" */
const OPERATION_LABEL: Record<string, string> = {
  CREATE: '新建',
  UPDATE: '更新',
  DELETE: '删除',
  PUBLISH: '发布',
  UNPUBLISH: '下线',
  STATUS_CHANGE: '变更状态',
  EXECUTE: '执行',
  EXPORT: '导出',
  IMPORT: '导入',
  READ: '查看',
  LOGIN: '登录',
  LOGOUT: '退出',
  LOGOUT_ALL: '退出全部设备',
  ASSIGN_ROLE: '分配角色',
  ASSIGN_ROLES: '分配角色',
  ASSIGN_PERMISSIONS: '分配权限',
  RESTORE: '恢复',
  CHANGE_PASSWORD: '修改密码',
  RESET_PASSWORD: '重置密码',
};

const RESOURCE_LABEL: Record<string, string> = {
  application: '应用',
  api_service: 'API 服务',
  entity: '数据模型',
  entity_field: '模型字段',
  relation: '模型关系',
  enum: '枚举',
  metric: '指标',
  metric_card: '指标卡片',
  collection_pipeline: '采集管道',
  database_connection: '数据库连接',
  materialization: '物化任务',
  materialized_mock: '模拟数据',
  storage_bucket: '存储桶',
  object: '文件',
  ai_provider: '模型服务商',
  ai_model: 'AI 模型',
  ai_scope: 'AI Scope',
  ai_tool: 'AI 工具',
  ai_skill: 'AI 技能',
  user: '用户',
  department: '部门',
  role: '角色',
  permission: '权限',
  system_features: '系统设置',
  system_backup: '数据备份',
  developer_secret: '开发者密钥',
  automation_hook: '事件钩子',
  outbound_webhook: '推送外部',
};

type StatCard = {
  key: string;
  title: string;
  value: number;
  hint: string;
  icon: ReactNode;
  color: string;
  path: string;
};

type QuickAction = {
  key: string;
  label: string;
  icon: ReactNode;
  to: string;
};

function greetingOf(hour: number): string {
  if (hour < 6) return '夜深了';
  if (hour < 9) return '早上好';
  if (hour < 12) return '上午好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

function relativeTime(value?: string): string {
  if (!value) return '';
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return '';
  const diff = Date.now() - time;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return dayjs(time).format('M月D日 HH:mm');
}

function flattenMenuLeaves(items: MenuDataItem[]): Array<{ name: string; path: string }> {
  const leaves: Array<{ name: string; path: string }> = [];
  for (const item of items) {
    if (item.path) leaves.push({ name: String(item.name || item.path), path: item.path });
    if (item.children?.length) leaves.push(...flattenMenuLeaves(item.children));
  }
  return leaves;
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const { initialState } = useInitialState();
  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visits, setVisits] = useState(() => readRecentVisits(initialState?.currentUser?.user_id));

  const currentUser = initialState?.currentUser;
  const systemFeatures = initialState?.systemFeatures;
  // 与 AppLayout 一致：有效权限未就绪 / 接口失败时按 fail-closed 空权限渲染
  const effectivePermissions = initialState?.effectivePermissions ?? EMPTY_EFFECTIVE_PERMISSIONS;

  const menu = useMemo(
    () =>
      buildMenuData(
        systemFeatures,
        initialState?.menuPermissions as Parameters<typeof buildMenuData>[1],
        buildMenuAccessContext(currentUser, systemFeatures, effectivePermissions),
      ),
    [
      systemFeatures,
      initialState?.menuPermissions,
      effectivePermissions,
      currentUser?.role_ids,
      currentUser?.role_codes,
      currentUser?.department_id,
      currentUser?.three_member_role,
    ],
  );
  const can = useCallback((path: string) => menuContainsPath(menu, path), [menu]);

  // 有效权限还没取回时，菜单按 fail-closed 渲染；健康接口对受限账号可能是 401，
  // 先别发请求，等 permissions 定稿后再判断（与 AppLayout 的轮询门槛一致）。
  const canSeeHealth =
    initialState?.effectivePermissions !== undefined && can('/system/health');
  const health = useSystemHealth(Boolean(currentUser?.username) && canSeeHealth);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const response = await getDashboardOverview({ skipErrorHandler: true });
      if (!isApiSuccess(response)) {
        setError(getApiErrorMessage(response, '工作台数据加载失败'));
        return;
      }
      setOverview(getApiData<DashboardOverview>(response) || null);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, '工作台数据加载失败'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    setVisits(readRecentVisits(currentUser?.user_id));
  }, [currentUser?.user_id]);

  const displayName = currentUser?.name || currentUser?.username || '用户';
  const departmentName = initialState?.departments?.find(
    (department) => department.department_id === currentUser?.department_id,
  )?.name;
  const roleLabel =
    systemFeatures?.threeMemberEnabled && currentUser?.three_member_role
      ? ROLE_LABEL[currentUser.three_member_role]
      : effectivePermissions.superAdmin
        ? '超级管理员'
        : '';

  const greeting = useMemo(() => greetingOf(new Date().getHours()), []);
  const todayText = useMemo(
    () => `${dayjs().format('YYYY年M月D日')} ${WEEKDAYS[dayjs().day()]}`,
    [],
  );
  const accessibleLeaves = useMemo(() => flattenMenuLeaves(menu), [menu]);
  const accessiblePageCount = accessibleLeaves.length;

  const quickActions = useMemo<QuickAction[]>(() => {
    const actions: QuickAction[] = [];
    if (can('/three_member/approvals')) {
      actions.push({
        key: 'approvals',
        label: '审批',
        icon: <SafetyCertificateOutlined />,
        to: '/three_member/approvals',
      });
    }
    if (can('/three_member/audit')) {
      actions.push({
        key: 'audit',
        label: '三员审计',
        icon: <AuditOutlined />,
        to: '/three_member/audit',
      });
    }
    // 审计员 / 安全保密管理员的日常入口基本只有职责页，补一个系统健康入口；
    // 业务管理员后面会排满 4 个快捷入口，不会被这条挤掉
    if (can('/system/health') && actions.length > 0 && actions.length < 2) {
      actions.push({
        key: 'health',
        label: '系统健康',
        icon: <HeartOutlined />,
        to: '/system/health',
      });
    }
    if (can('/business_data/model-design')) {
      actions.push({
        key: 'model',
        label: '数据模型设计',
        icon: <DatabaseOutlined />,
        to: '/business_data/model-design',
      });
    }
    if (can('/api_services/list')) {
      actions.push({
        key: 'api',
        label: '新建 API 服务',
        icon: <ApiOutlined />,
        to: '/api_services/create',
      });
    }
    if (can('/service_provider')) {
      actions.push({
        key: 'app',
        label: '新建应用',
        icon: <PartitionOutlined />,
        to: '/service_provider/create',
      });
    }
    if (can('/file_storage/buckets')) {
      actions.push({
        key: 'files',
        label: '文件管理',
        icon: <FolderOutlined />,
        to: '/file_storage/browser',
      });
    }
    if (actions.length === 0) {
      // 兜底：职责型账号（如三员系统管理员）的主入口不在上面几个固定动作里，
      // 直接按菜单顺序取可访问的功能页，避免工作台只有一句“没有可进入的功能页”。
      for (const leaf of accessibleLeaves) {
        if (leaf.path === '/dashboard') continue;
        if (actions.length >= 4) break;
        actions.push({
          key: leaf.path,
          label: leaf.name,
          icon: <AppstoreOutlined />,
          to: leaf.path,
        });
      }
    }
    return actions.slice(0, 4);
  }, [can, accessibleLeaves]);

  const statCards = useMemo<StatCard[]>(() => {
    const stats = overview?.stats;
    if (!stats) return [];
    const cards: StatCard[] = [
      {
        key: 'entities',
        title: '数据模型',
        value: stats.entities,
        hint: '实体、字段与关系',
        icon: <DatabaseOutlined />,
        color: '#1677ff',
        path: '/business_data/model-design',
      },
      // 模型 AI 检验结果：通过 / 未通过两个数字（旧后端没有该字段、或还没有 ER 实体时不显示这张卡）
      ...(stats.modelValidation && stats.modelValidation.total > 0
        ? [{
          key: 'modelValidation',
          title: '检验通过实体',
          value: stats.modelValidation.validated,
          hint: stats.modelValidation.unvalidated > 0
            ? `未通过实体 ${stats.modelValidation.unvalidated}`
            : '全部实体通过',
          icon: <SafetyCertificateOutlined />,
          color: stats.modelValidation.unvalidated > 0 ? '#faad14' : '#52c41a',
          path: '/business_data/model-design',
        }]
        : []),
      {
        key: 'apiServices',
        title: 'API 服务',
        value: stats.apiServices.total,
        hint: `已发布 ${stats.apiServices.published}`,
        icon: <ApiOutlined />,
        color: '#13c2c2',
        path: '/api_services/list',
      },
      {
        key: 'applications',
        title: '应用接入',
        value: stats.applications.total,
        hint: `启用 ${stats.applications.active}`,
        icon: <PartitionOutlined />,
        color: '#722ed1',
        path: '/service_provider',
      },
      {
        key: 'storageBuckets',
        title: '存储桶',
        value: stats.storageBuckets.total,
        hint: `启用 ${stats.storageBuckets.active}`,
        icon: <FolderOutlined />,
        color: '#fa8c16',
        path: '/file_storage/buckets',
      },
      {
        key: 'aiModels',
        title: 'AI 模型',
        value: stats.aiModels.total,
        hint: `启用 ${stats.aiModels.active}`,
        icon: <RobotOutlined />,
        color: '#eb2f96',
        path: '/ai_management/models',
      },
      {
        key: 'metrics',
        title: '指标管理',
        value: stats.metrics,
        hint: '已定义的业务指标',
        icon: <BarChartOutlined />,
        color: '#52c41a',
        path: '/business_data/metrics',
      },
      // 管理型角色（三员系统管理员、安全保密管理员）看不到上面大部分业务模块，
      // 用账号 / 组织 / 数据库连接补足，保证工作台不会整块空白。
      {
        key: 'users',
        title: '用户管理',
        value: stats.users,
        hint: '在职账号',
        icon: <TeamOutlined />,
        color: '#2f54eb',
        path: '/member_org/member',
      },
      {
        key: 'departments',
        title: '组织架构',
        value: stats.departments,
        hint: '启用部门',
        icon: <ApartmentOutlined />,
        color: '#fa541c',
        path: '/member_org/organization',
      },
      {
        key: 'databaseConnections',
        title: '数据库连接',
        value: stats.databaseConnections,
        hint: '业务库连接',
        icon: <CloudServerOutlined />,
        color: '#08979c',
        path: '/business_data/database-connections',
      },
    ];
    return cards.filter((card) => can(card.path));
  }, [overview?.stats, can]);

  const trendPoints = overview?.trend?.points ?? [];
  const showTrend = can('/business_data/model-design') || can('/api_services/list');

  const approvals = overview?.approvals;
  const healthIssues = (health.report?.errorCount || 0) + (health.report?.warningCount || 0);
  const healthTone =
    health.report?.status === 'error'
      ? 'error'
      : health.report?.status === 'warning'
        ? 'warning'
        : 'ok';
  const todoCount = (approvals?.pending || 0) + (canSeeHealth ? healthIssues : 0);

  const handleClearVisits = () => {
    clearRecentVisits(currentUser?.user_id);
    setVisits([]);
  };

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <div className="dashboard">
        <section
          className="dashboard-hero"
          style={{
            borderColor: token.colorBorderSecondary,
            background: `linear-gradient(115deg, ${token.colorPrimaryBg} 0%, ${token.colorBgContainer} 62%)`,
          }}
        >
          <div
            className="dashboard-hero__orb dashboard-hero__orb--a"
            style={{ backgroundColor: token.colorPrimary }}
          />
          <div
            className="dashboard-hero__orb dashboard-hero__orb--b"
            style={{ backgroundColor: token.colorPrimary }}
          />

          <div className="dashboard-hero__main">
            <div className="dashboard-hero__eyebrow">
              工作台 · {todayText}
              {overview?.platform.version ? (
                <span className="dashboard-hero__version">v{overview.platform.version}</span>
              ) : null}
            </div>
            <h1 className="dashboard-hero__title">
              {greeting}，{displayName}
            </h1>
            <div className="dashboard-hero__subtitle">
              {roleLabel ? <Tag color="blue">{roleLabel}</Tag> : null}
              {departmentName ? <span>{departmentName}</span> : null}
              <span className="dashboard-hero__divider" />
              <span>可访问 {accessiblePageCount} 个功能页</span>
              {overview?.generatedAt ? (
                <>
                  <span className="dashboard-hero__divider" />
                  <span>数据更新于 {dayjs(overview.generatedAt).format('HH:mm:ss')}</span>
                </>
              ) : null}
            </div>

            <div className="dashboard-hero__actions">
              {quickActions.length ? (
                quickActions.map((action, index) => (
                  <Button
                    key={action.key}
                    type={index === 0 ? 'primary' : 'default'}
                    icon={action.icon}
                    onClick={() => navigate(action.to)}
                  >
                    {action.label}
                  </Button>
                ))
              ) : (
                <Text type="secondary">当前账号还没有可进入的功能页，请联系管理员授权。</Text>
              )}
            </div>
          </div>

          <div className="dashboard-hero__aside">
            <Tooltip title="刷新工作台数据">
              <Button
                type="text"
                icon={<ReloadOutlined />}
                loading={refreshing}
                aria-label="刷新工作台数据"
                onClick={() => void load(true)}
              />
            </Tooltip>
          </div>
        </section>

        {error ? (
          <Alert
            type="error"
            showIcon
            message="工作台数据加载失败"
            description={error}
            action={
              <Button size="small" onClick={() => void load(false)}>
                重试
              </Button>
            }
          />
        ) : null}

        <section className="dashboard-section">
          {loading && !overview ? (
            <Row gutter={[16, 16]}>
              {Array.from({ length: 4 }).map((_, index) => (
                <Col key={index} xs={12} sm={8} lg={6} xl={4}>
                  <Card>
                    <Skeleton active paragraph={{ rows: 1 }} />
                  </Card>
                </Col>
              ))}
            </Row>
          ) : statCards.length ? (
            <Row gutter={[16, 16]}>
              {statCards.map((card) => (
                <Col key={card.key} xs={12} sm={8} lg={6} xl={4}>
                  <Card
                    hoverable
                    className="dashboard-stat"
                    role="link"
                    tabIndex={0}
                    onClick={() => navigate(card.path)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        navigate(card.path);
                      }
                    }}
                  >
                    <div className="dashboard-stat__top">
                      <span
                        className="dashboard-stat__icon"
                        style={{ color: card.color, backgroundColor: `${card.color}1a` }}
                      >
                        {card.icon}
                      </span>
                      <ArrowRightOutlined className="dashboard-stat__arrow" />
                    </div>
                    <div className="dashboard-stat__value">{card.value.toLocaleString('zh-CN')}</div>
                    <div className="dashboard-stat__title">{card.title}</div>
                    <div className="dashboard-stat__hint">{card.hint}</div>
                  </Card>
                </Col>
              ))}
            </Row>
          ) : (
            <Card>
              <Empty description="当前账号没有可统计的业务模块，可从上方快捷入口进入功能页" />
            </Card>
          )}
        </section>

        <Row gutter={[16, 16]}>
          <Col xs={24} xl={15}>
            {showTrend ? (
              <Card
                className="dashboard-card"
                title="新增趋势"
                extra={<Tag color="blue">近 {overview?.trend?.days ?? 14} 天</Tag>}
              >
                {loading && !overview ? (
                  <Skeleton active paragraph={{ rows: 4 }} />
                ) : (
                  <TrendChart points={trendPoints} />
                )}
              </Card>
            ) : null}

            <Card
              className="dashboard-card"
              title="最近操作"
              extra={
                can('/system/operation-logs') ? (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => navigate('/system/operation-logs')}
                  >
                    全部日志
                  </Button>
                ) : (
                  <Text type="secondary">仅显示我的操作</Text>
                )
              }
            >
              {loading && !overview ? (
                <Skeleton active paragraph={{ rows: 4 }} />
              ) : overview?.recentActivity?.length ? (
                <ul className="dashboard-activity">
                  {overview.recentActivity.map((item) => {
                    const failed = item.status !== 'SUCCESS';
                    return (
                      <li key={item.id} className="dashboard-activity__item">
                        <span
                          className={`dashboard-activity__dot${failed ? ' dashboard-activity__dot--failed' : ''}`}
                        >
                          {failed ? <CloseCircleFilled /> : <CheckCircleFilled />}
                        </span>
                        <div className="dashboard-activity__body">
                          <div className="dashboard-activity__title">
                            {OPERATION_LABEL[item.operationType] || item.operationType}
                            {item.resourceName ? (
                              <span className="dashboard-activity__name">「{item.resourceName}」</span>
                            ) : (
                              <span className="dashboard-activity__name">
                                {RESOURCE_LABEL[item.resourceType] || item.resourceType}
                              </span>
                            )}
                          </div>
                          <div className="dashboard-activity__meta">
                            {RESOURCE_LABEL[item.resourceType] || item.resourceType}
                            {item.status !== 'SUCCESS' ? ` · ${item.status}` : ''}
                          </div>
                        </div>
                        <span className="dashboard-activity__time">
                          <ClockCircleOutlined /> {relativeTime(item.createdAt)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="当前账号还没有操作记录"
                />
              )}
            </Card>
          </Col>

          <Col xs={24} xl={9}>
            {approvals || canSeeHealth ? (
              <Card
                className="dashboard-card"
                title="待办与提醒"
                extra={
                  todoCount > 0 ? (
                    <Tag color={healthTone === 'error' ? 'error' : 'processing'}>{todoCount} 项</Tag>
                  ) : null
                }
              >
                {approvals ? (
                  approvals.pending > 0 ? (
                    <div className="dashboard-todo">
                      <div className="dashboard-todo__head">
                        <SafetyCertificateOutlined />
                        <span>待我审批</span>
                        <Tag color="processing">{approvals.pending}</Tag>
                      </div>
                      <ul className="dashboard-todo__list">
                        {approvals.items.map((item) => (
                          <li key={item.id}>
                            <div className="dashboard-todo__summary">{item.summary}</div>
                            <div className="dashboard-todo__meta">
                              {item.requesterName || '未知提交人'} · {relativeTime(item.createdAt)}
                            </div>
                          </li>
                        ))}
                      </ul>
                      <Button
                        type="link"
                        size="small"
                        onClick={() => navigate('/three_member/approvals')}
                      >
                        去处理 <ArrowRightOutlined />
                      </Button>
                    </div>
                  ) : (
                    <div className="dashboard-todo-empty">
                      <CheckCircleFilled /> 审批队列已清空
                    </div>
                  )
                ) : null}

                {canSeeHealth ? (
                  <div className={`dashboard-health dashboard-health--${healthTone}`}>
                    <div className="dashboard-health__head">
                      <span className="dashboard-health__dot" />
                      <span>系统健康</span>
                      <Tag
                        color={
                          !health.report
                            ? 'default'
                            : healthTone === 'error'
                              ? 'error'
                              : healthTone === 'warning'
                                ? 'warning'
                                : 'success'
                        }
                      >
                        {health.report
                          ? healthTone === 'error'
                            ? `${health.report.errorCount} 项错误`
                            : healthTone === 'warning'
                              ? `${health.report.warningCount} 项警告`
                              : '全部正常'
                          : health.loading
                            ? '检查中'
                            : '未检查'}
                      </Tag>
                    </div>
                    <div className="dashboard-health__hint">
                      {health.report?.checkedAt
                        ? `检查于 ${dayjs(health.report.checkedAt).format('HH:mm:ss')}`
                        : health.error || '正在读取系统健康报告…'}
                    </div>
                    <Button type="link" size="small" onClick={() => navigate('/system/health')}>
                      查看详情 <ArrowRightOutlined />
                    </Button>
                  </div>
                ) : null}
              </Card>
            ) : null}

            <Card
              className="dashboard-card"
              title="最近访问"
              extra={
                visits.length ? (
                  <Button type="link" size="small" onClick={handleClearVisits}>
                    清除
                  </Button>
                ) : null
              }
            >
              {visits.length ? (
                <ul className="dashboard-visits">
                  {visits.map((visit) => (
                    <li key={visit.path}>
                      <Button
                        type="link"
                        className="dashboard-visits__link"
                        onClick={() => navigate(visit.path)}
                      >
                        <span className="dashboard-visits__title">{visit.title}</span>
                        <span className="dashboard-visits__time">{relativeTime(new Date(visit.at).toISOString())}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="还没有历史访问记录，进入任意页面后会自动记住"
                />
              )}
            </Card>
          </Col>
        </Row>
      </div>
    </PageContainer>
  );
}
