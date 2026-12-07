import { request } from '@/utils/request';

/** 近 N 天新增趋势的一个自然日桶（服务端已补零，日期为本地时区 yyyy-MM-dd） */
export type DashboardTrendPoint = {
  date: string;
  entities: number;
  apiServices: number;
};

/** 我的最近操作（只含当前用户自己的操作日志） */
export type DashboardRecentActivity = {
  id: string;
  operationType: string;
  resourceType: string;
  resourceId: string;
  resourceName: string;
  status: 'SUCCESS' | 'FAILED' | 'PENDING' | string;
  createdAt: string;
};

/** 待审批预览；非安全保密管理员或未开启三员时服务端返回 null */
export type DashboardApprovals = {
  pending: number;
  items: Array<{
    id: string;
    actionType: string;
    summary: string;
    requesterName: string;
    createdAt: string;
  }>;
};

export type DashboardOverview = {
  generatedAt: string;
  platform: {
    version: string;
    threeMemberEnabled: boolean;
  };
  stats: {
    entities: number;
    apiServices: { total: number; published: number };
    applications: { total: number; active: number };
    storageBuckets: { total: number; active: number };
    aiModels: { total: number; active: number };
    metrics: number;
    collectionPipelines: number;
    /** 在职账号数（仅用户管理可见时展示） */
    users: number;
    /** 启用部门数（仅组织架构可见时展示） */
    departments: number;
    /** 业务数据库连接数（仅数据库连接可见时展示） */
    databaseConnections: number;
    /** 模型 AI 检验：只统计可物化的 ER 实体 */
    modelValidation: { total: number; validated: number; unvalidated: number };
  };
  trend: {
    days: number;
    points: DashboardTrendPoint[];
  };
  recentActivity: DashboardRecentActivity[];
  approvals: DashboardApprovals | null;
};

/** 工作台概览：登录后的默认落地页数据，一次请求拿齐 */
export async function getDashboardOverview(options?: { [key: string]: any }) {
  return request<{
    code?: number;
    message?: string;
    data?: DashboardOverview;
  }>('/api/v1/dashboard/overview', {
    method: 'GET',
    ...(options || {}),
  });
}
