const logger = require('../utils/logger');
const { getDashboardOverview } = require('../services/dashboard/dashboardService');

class DashboardController {
  /**
   * GET /api/v1/dashboard/overview
   * 登录后的默认落地页数据：平台计数、近 14 天新增趋势、我的最近操作、待我审批。
   * 只读，无副作用；权限敏感的部分（待审批）由 service 按身份裁掉。
   */
  static async overview(ctx) {
    try {
      const userId = ctx.state?.user?.user_id;
      if (!userId) {
        ctx.status = 401;
        ctx.body = { code: 401, message: '未登录或登录已失效', data: null };
        return;
      }

      const data = await getDashboardOverview({ userId });
      ctx.body = { code: 200, message: 'success', data };
    } catch (error) {
      logger.error('获取工作台数据失败', { message: error.message, stack: error.stack });
      ctx.status = 500;
      ctx.body = { code: 500, message: '获取工作台数据失败', data: null };
    }
  }
}

module.exports = DashboardController;
