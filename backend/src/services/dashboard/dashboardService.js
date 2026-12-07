/**
 * 工作台聚合数据。
 *
 * 设计取舍：
 * - 只做**只读聚合**，不引入新的业务语义；所有数字都来自现有模型，避免工作台与各页统计口径漂移；
 * - 一个接口一次返回，登录后首屏只打一枪（再加一次系统健康轮询）；
 * - 与权限相关的部分由服务端裁掉：待审批只给三员开启时的安全保密管理员，
 *   最近操作只给当前用户自己的日志，不把审计数据混给普通业务用户；
 * - 统计卡片本身不含敏感明细，各卡片是否展示由前端按菜单可见性决定。
 */
const { Op, literal } = require('sequelize');
const {
  AiModel,
  Application,
  BizdataApiService,
  BizdataCollectionPipeline,
  BizdataDatabaseConnection,
  BizdataEntity,
  BizdataMetric,
  Department,
  OperationLog,
  StorageBucket,
  ThreeMemberApproval,
  User,
} = require('../../models');
const { getSystemFeatures } = require('../system/systemService');
const {
  startOfLocalDay,
  buildTrendBuckets,
  fillTrend,
} = require('../../utils/dashboardTrend');

const TREND_DAYS = 14;
const RECENT_ACTIVITY_LIMIT = 8;
const APPROVAL_PREVIEW_LIMIT = 3;

async function loadStats() {
  const [
    entities,
    apiServices,
    publishedApiServices,
    applications,
    activeApplications,
    storageBuckets,
    activeStorageBuckets,
    aiModels,
    activeAiModels,
    metrics,
    collectionPipelines,
    users,
    departments,
    databaseConnections,
    erEntities,
    validatedErEntities,
  ] = await Promise.all([
    BizdataEntity.count(),
    BizdataApiService.count(),
    BizdataApiService.count({ where: { status: 'published' } }),
    Application.count(),
    Application.count({ where: { status: 'ACTIVE' } }),
    StorageBucket.count(),
    StorageBucket.count({ where: { status: 'ACTIVE' } }),
    AiModel.count(),
    AiModel.count({ where: { is_active: true } }),
    BizdataMetric.count(),
    BizdataCollectionPipeline.count(),
    User.count({ where: { status: 'ACTIVE' } }),
    Department.count({ where: { status: 'ACTIVE' } }),
    BizdataDatabaseConnection.count(),
    // 模型 AI 检验：分母只算可物化的 ER 实体（json_schema 不参与物化门槛）
    BizdataEntity.count({ where: { entity_kind: 'er_table' } }),
    BizdataEntity.count({
      where: {
        entity_kind: 'er_table',
        [Op.and]: literal("entity_info->>'modelValidated' = 'true'"),
      },
    }),
  ]);

  return {
    entities,
    apiServices: { total: apiServices, published: publishedApiServices },
    applications: { total: applications, active: activeApplications },
    storageBuckets: { total: storageBuckets, active: activeStorageBuckets },
    aiModels: { total: aiModels, active: activeAiModels },
    metrics,
    collectionPipelines,
    users,
    departments,
    databaseConnections,
    modelValidation: {
      total: erEntities,
      validated: validatedErEntities,
      unvalidated: Math.max(erEntities - validatedErEntities, 0),
    },
  };
}

async function loadTrend() {
  const since = startOfLocalDay();
  since.setDate(since.getDate() - (TREND_DAYS - 1));

  const [entityRows, apiServiceRows] = await Promise.all([
    BizdataEntity.findAll({
      attributes: ['created_at'],
      where: { created_at: { [Op.gte]: since } },
      raw: true,
    }),
    BizdataApiService.findAll({
      attributes: ['created_at'],
      where: { created_at: { [Op.gte]: since } },
      raw: true,
    }),
  ]);

  const buckets = buildTrendBuckets(TREND_DAYS);
  fillTrend(buckets, entityRows, 'entities');
  fillTrend(buckets, apiServiceRows, 'apiServices');
  return { days: TREND_DAYS, points: buckets };
}

async function loadRecentActivity(userId) {
  if (!userId) return [];
  const rows = await OperationLog.findAll({
    where: { operator_id: userId },
    attributes: [
      'log_id',
      'operation_type',
      'resource_type',
      'resource_id',
      'resource_name',
      'status',
      'created_at',
    ],
    order: [['created_at', 'DESC']],
    limit: RECENT_ACTIVITY_LIMIT,
  });

  return rows.map((row) => ({
    id: row.log_id,
    operationType: row.operation_type,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    resourceName: row.resource_name || '',
    status: row.status,
    createdAt: row.created_at,
  }));
}

/**
 * 待审批：只有「三员开启 + 当前用户是安全保密管理员」才返回。
 * 其他身份返回 null（前端据此不渲染卡片），而不是返回 0 条空列表。
 */
async function loadPendingApprovals(userId, threeMemberEnabled) {
  if (!userId || !threeMemberEnabled) return null;
  const user = await User.findByPk(userId, { attributes: ['three_member_role'] });
  if (user?.three_member_role !== 'security_admin') return null;

  const where = { status: 'pending' };
  const [pending, rows] = await Promise.all([
    ThreeMemberApproval.count({ where }),
    ThreeMemberApproval.findAll({
      where,
      attributes: ['id', 'action_type', 'summary', 'requester_name', 'created_at'],
      order: [['created_at', 'ASC']],
      limit: APPROVAL_PREVIEW_LIMIT,
    }),
  ]);

  return {
    pending,
    items: rows.map((row) => ({
      id: row.id,
      actionType: row.action_type,
      summary: row.summary,
      requesterName: row.requester_name || '',
      createdAt: row.created_at,
    })),
  };
}

async function getDashboardOverview({ userId } = {}) {
  const features = await getSystemFeatures();
  const threeMemberEnabled = Boolean(features.threeMemberEnabled);

  const [stats, trend, recentActivity, approvals] = await Promise.all([
    loadStats(),
    loadTrend(),
    loadRecentActivity(userId),
    loadPendingApprovals(userId, threeMemberEnabled),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    platform: {
      version: features.version || '',
      threeMemberEnabled,
    },
    stats,
    trend,
    recentActivity,
    approvals,
  };
}

module.exports = {
  getDashboardOverview,
};
