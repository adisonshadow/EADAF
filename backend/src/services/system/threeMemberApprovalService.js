/**
 * 系统管理员的高风险操作：三员开启时先入队，安全保密管理员批准后再执行。
 * 改三员身份、改三员性质不走这里；关闭三员管理由系统管理员提交、走这里审批。
 */
const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const bcrypt = require('bcryptjs');
const { User, ThreeMemberApproval } = require('../../models');
const { isThreeMemberEnabled, assertCallerRole } = require('./threeMember');
const { writeOperationLog } = require('../operationAudit/writeOperationLog');

const HOLD_DIR = path.join(os.tmpdir(), 'eadaf-approval-dumps');
const THREE_MEMBER_DISABLE_ACTION = 'disable_three_member';

function formatRow(row) {
  const data = row.toJSON ? row.toJSON() : row;
  return {
    id: data.id,
    actionType: data.action_type,
    summary: data.summary,
    status: data.status,
    comment: data.comment,
    requesterId: data.requester_id,
    requesterName: data.requester_name,
    reviewerId: data.reviewer_id,
    reviewerName: data.reviewer_name,
    reviewedAt: data.reviewed_at,
    // findAll 不带 attributes 时 Sequelize 的 toJSON 会输出 camelCase 的 createdAt；
    // 显式选 created_at 时才是 snake_case。两种都兼容，避免审批列表时间显示成「—」。
    createdAt: data.createdAt || data.created_at,
  };
}

function formatPendingThreeMemberDisable(row) {
  const data = row.toJSON ? row.toJSON() : row;
  return {
    id: data.id,
    actionType: data.action_type,
    summary: data.summary,
    requesterName: data.requester_name || '',
    createdAt: data.createdAt || data.created_at,
  };
}

function findPendingThreeMemberDisable() {
  return ThreeMemberApproval.findOne({
    where: { action_type: THREE_MEMBER_DISABLE_ACTION, status: 'pending' },
    order: [['created_at', 'ASC']],
  });
}

async function actorOf(userId) {
  if (!userId) return null;
  return User.findByPk(userId, {
    attributes: ['user_id', 'username', 'name', 'three_member_role', 'status'],
  });
}

/**
 * 系统管理员在三员开启时把动作入队。返回 true 表示已入队，调用方应停止执行。
 */
async function queueSystemAdminAction(ctx, { actionType, summary, payload }) {
  if (ctx.state?.approvalExecution) return false;
  if (!(await isThreeMemberEnabled())) return false;
  const userId = ctx.state?.user?.user_id;
  const actor = await actorOf(userId);
  if (!actor || actor.three_member_role !== 'system_admin') return false;

  // 同一时间只保留一条「关闭三员」待办，重复点击直接复用已有申请
  if (actionType === THREE_MEMBER_DISABLE_ACTION) {
    const existing = await findPendingThreeMemberDisable();
    if (existing) {
      ctx.state.auditContext = {
        resource_id: existing.id,
        resource_name: existing.summary,
        new_data: { actionType, status: 'pending' },
      };
      ctx.status = 200;
      ctx.body = {
        code: 202,
        message: '关闭三员管理的申请已在审批中',
        data: { approvalId: existing.id, summary: existing.summary },
      };
      return true;
    }
  }

  const row = await ThreeMemberApproval.create({
    action_type: actionType,
    summary: String(summary || actionType).slice(0, 500),
    payload: payload || {},
    requester_id: actor.user_id,
    requester_name: actor.name || actor.username,
    status: 'pending',
  });

  ctx.state.auditContext = {
    resource_id: row.id,
    resource_name: row.summary,
    new_data: { actionType, status: 'pending' },
  };
  ctx.status = 200;
  ctx.body = {
    code: 202,
    message: '已提交审批',
    data: { approvalId: row.id, summary: row.summary },
  };
  return true;
}

async function listPending() {
  const rows = await ThreeMemberApproval.findAll({
    where: { status: 'pending' },
    order: [['created_at', 'ASC']],
  });
  return rows.map(formatRow);
}

async function review(ctx, id, decision, comment) {
  await assertCallerRole(ctx.state?.user?.user_id, 'security_admin');
  const row = await ThreeMemberApproval.findByPk(id);
  if (!row || row.status !== 'pending') {
    throw Object.assign(new Error('审批单不存在或已处理'), { status: 404 });
  }
  if (String(row.requester_id) === String(ctx.state.user.user_id)) {
    throw Object.assign(new Error('不能审批自己提交的申请'), { status: 403 });
  }
  const reviewer = await actorOf(ctx.state.user.user_id);
  let execution = null;
  if (decision === 'approved') {
    execution = await execute(row);
  } else if (row.action_type === 'restore_backup' && row.payload?.filepath) {
    await fs.unlink(row.payload.filepath).catch(() => {});
  }
  await row.update({
    status: decision,
    comment: comment ? String(comment).slice(0, 2000) : null,
    reviewer_id: reviewer?.user_id || null,
    reviewer_name: reviewer?.name || reviewer?.username || null,
    reviewed_at: new Date(),
  });
  await writeOperationLog({
    operator_id: reviewer?.user_id || null,
    operator_name: reviewer?.name || reviewer?.username || null,
    operator_type: 'USER',
    domain: 'system',
    operation_type: row.action_type === THREE_MEMBER_DISABLE_ACTION && decision === 'approved'
      ? 'DISABLE'
      : decision === 'approved' ? 'ENABLE' : 'DISABLE',
    resource_type: 'three_member_approval',
    resource_id: row.id,
    resource_name: row.summary,
    status: 'SUCCESS',
    new_data: {
      decision,
      comment: comment || null,
      actionType: row.action_type,
      ...(execution ? { execution } : {}),
    },
    request_summary: { method: ctx.method, path: ctx.path },
  });
  return formatRow(row);
}

async function execute(row) {
  const payload = row.payload || {};
  if (row.action_type === 'user_status') {
    const user = await User.findByPk(payload.userId);
    if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
    await user.update({ status: payload.status });
    return;
  }
  if (row.action_type === 'user_delete') {
    const user = await User.findByPk(payload.userId);
    if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
    if (typeof user.softDelete === 'function') await user.softDelete();
    else await user.destroy();
    return;
  }
  if (row.action_type === 'reset_password') {
    const user = await User.findByPk(payload.userId);
    if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
    await user.update({
      password_hash: payload.passwordHash,
      last_password_updated: new Date(),
      must_change_password: payload.mustChangePassword !== false,
    });
    try {
      require('../../middlewares/auth').invalidateUserSecurityCache(payload.userId);
    } catch {
      // ignore cache cleanup failure
    }
    return;
  }
  if (row.action_type === 'log_rotation') {
    const systemService = require('./systemService');
    await systemService.updateSystemFeatures(payload.features, { skipApproval: true });
    return;
  }
  if (row.action_type === 'auth_token_ttl' || row.action_type === 'allow_browser_api_key') {
    const systemService = require('./systemService');
    await systemService.updateSystemFeatures(payload.features || {}, { skipApproval: true });
    return;
  }
  if (row.action_type === 'file_storage') {
    const systemService = require('./systemService');
    await systemService.updateSystemFeatures(
      { fileStorage: payload.features?.fileStorage },
      { skipApproval: true },
    );
    return;
  }
  if (row.action_type === THREE_MEMBER_DISABLE_ACTION) {
    const systemService = require('./systemService');
    let grant = null;
    await systemService.updateSystemFeatures(
      { threeMemberEnabled: false },
      {
        skipApproval: true,
        onThreeMemberDisabled: (result) => {
          grant = result;
        },
      },
    );
    return { threeMemberEnabled: false, superAdminGrant: grant };
  }
  if (row.action_type === 'restore_backup') {
    const systemService = require('./systemService');
    try {
      await systemService.restoreBackup(payload.filepath);
    } finally {
      await fs.unlink(payload.filepath).catch(() => {});
    }
  }
}

async function holdDumpFile(sourcePath) {
  await fs.mkdir(HOLD_DIR, { recursive: true });
  const dest = path.join(HOLD_DIR, `${Date.now()}-${path.basename(sourcePath)}`);
  await fs.copyFile(sourcePath, dest);
  return dest;
}

async function hashPassword(plain) {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(plain, salt);
}

module.exports = {
  queueSystemAdminAction,
  listPending,
  review,
  holdDumpFile,
  hashPassword,
  findPendingThreeMemberDisable,
  formatPendingThreeMemberDisable,
  THREE_MEMBER_DISABLE_ACTION,
};
