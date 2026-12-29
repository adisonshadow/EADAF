const {
  listPending,
  listAwaitingRootConfirmation,
  review,
  rootConfirm,
} = require('../services/system/threeMemberApprovalService');

class ThreeMemberApprovalController {
  static async list(ctx) {
    try {
      const { assertCallerRole } = require('../services/system/threeMember');
      await assertCallerRole(ctx.state?.user?.user_id, 'security_admin');
      const items = await listPending();
      ctx.body = { code: 200, message: 'success', data: { items } };
    } catch (error) {
      ctx.status = error.status || 500;
      ctx.body = { code: ctx.status, message: error.message || '获取审批列表失败', data: null };
    }
  }

  /** 待直接超管确认的 R0 审批（仅超管，路由层 requireSuperAdmin 已把关）。 */
  static async listRootPending(ctx) {
    try {
      const items = await listAwaitingRootConfirmation();
      ctx.body = { code: 200, message: 'success', data: { items } };
    } catch (error) {
      ctx.status = error.status || 500;
      ctx.body = { code: ctx.status, message: error.message || '获取待确认审批失败', data: null };
    }
  }

  static async decide(ctx) {
    try {
      const decision = ctx.params.decision === 'approve' ? 'approved' : 'rejected';
      if (ctx.params.decision !== 'approve' && ctx.params.decision !== 'reject') {
        ctx.status = 400;
        ctx.body = { code: 400, message: '无效的审批动作', data: null };
        return;
      }
      const data = await review(ctx, ctx.params.id, decision, ctx.request.body?.comment);
      const awaitingSuperAdmin = data.status === 'awaiting_super_admin'
        || data.requiresSuperAdminConfirmation === true;
      ctx.body = {
        code: 200,
        message: awaitingSuperAdmin
          ? '安全保密管理员已批准，待超级管理员确认执行'
          : (decision === 'approved' ? '已批准并执行' : '已驳回'),
        data,
      };
    } catch (error) {
      ctx.status = error.status || 500;
      ctx.body = { code: ctx.status, message: error.message || '审批失败', data: null };
    }
  }

  /**
   * 直接超管对已获安全保密管理员批准的 R0 审批做最终确认 / 拒绝。
   * body: { decision: 'approve' | 'reject', comment?: string }
   */
  static async rootConfirm(ctx) {
    try {
      const raw = String(ctx.request.body?.decision || '').trim().toLowerCase();
      const decision = raw === 'approve' || raw === 'approved'
        ? 'approved'
        : (raw === 'reject' || raw === 'rejected' ? 'rejected' : null);
      if (!decision) {
        ctx.status = 400;
        ctx.body = { code: 400, message: 'decision 只能是 approve 或 reject', data: null };
        return;
      }
      const data = await rootConfirm(ctx, ctx.params.id, decision, ctx.request.body?.comment);
      ctx.body = {
        code: 200,
        message: decision === 'approved' ? '超级管理员已确认执行' : '超级管理员已拒绝',
        data,
      };
    } catch (error) {
      ctx.status = error.status || 500;
      ctx.body = { code: ctx.status, message: error.message || '根确认失败', data: null };
    }
  }
}

module.exports = ThreeMemberApprovalController;
