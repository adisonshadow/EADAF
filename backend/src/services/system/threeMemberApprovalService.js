/**
 * 系统管理员的高风险操作：三员开启时先入队，安全保密管理员批准后再执行。
 * 改三员身份、改三员性质不走这里；关闭三员管理由系统管理员提交、走这里审批。
 *
 * 权限 v3（D16）：审批不是根权限的执行授权。
 * - `disable_three_member`：安全保密管理员批准后仅进入 `awaiting_super_admin`，
 *   不关闭三员、不补授 SUPER_ADMIN；必须由直接超管确认执行（或超管直接关闭）。
 * - `restore_backup`：同理，审批批准不恢复数据库，必须由直接超管确认执行。
 * - 普通审批（用户重置 / 停用 / 删除等）执行时做根对象保护：不能通过审批修改
 *   直接绑定 SUPER_ADMIN 的账号。
 */
const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const bcrypt = require('bcryptjs');
const { Op } = require('sequelize');
const { User, UserRole, Role, ThreeMemberApproval } = require('../../models');
const { isThreeMemberEnabled, assertCallerRole } = require('./threeMember');
const { isSuperAdminUser } = require('./developerSecretService');
const { writeOperationLog } = require('../operationAudit/writeOperationLog');

const HOLD_DIR = path.join(os.tmpdir(), 'eadaf-approval-dumps');
const THREE_MEMBER_DISABLE_ACTION = 'disable_three_member';
const RESTORE_BACKUP_ACTION = 'restore_backup';
const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
/** 安全保密管理员批准后仍需直接超管确认执行的 R0 动作 */
const ROOT_CONFIRM_ACTIONS = new Set([THREE_MEMBER_DISABLE_ACTION, RESTORE_BACKUP_ACTION]);
/** 审批待办状态：已批准但待超管确认 */
const AWAITING_SUPER_ADMIN = 'awaiting_super_admin';
/** 普通审批中会修改目标账号的动作（受根对象保护） */
const TARGET_PROTECTED_ACTIONS = new Set(['user_status', 'user_delete', 'reset_password']);
const SUPPORTED_ACTIONS = new Set([
  'user_status',
  'user_delete',
  'reset_password',
  'log_rotation',
  'auth_token_ttl',
  'allow_browser_api_key',
  'file_storage',
  THREE_MEMBER_DISABLE_ACTION,
  RESTORE_BACKUP_ACTION,
]);
/** 普通审批只允许改这些非根功能开关；三员基线 / 开发者密钥等根开关永远不经审批写入。 */
const APPROVAL_FEATURE_KEYS = Object.freeze({
  log_rotation: ['logMaxSize', 'logRetentionDays', 'logErrorRetentionDays', 'logZippedArchive'],
  auth_token_ttl: ['jwtExpiresIn', 'jwtRefreshExpiresIn'],
  allow_browser_api_key: ['allowBrowserApiKey'],
});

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
    status: data.status,
    requesterName: data.requester_name || '',
    createdAt: data.createdAt || data.created_at,
  };
}

// ---------------------------------------------------------------------------
// 纯函数（供单测）：审批结果不能直接产生根权限
// ---------------------------------------------------------------------------

function isRootConfirmAction(actionType) {
  return ROOT_CONFIRM_ACTIONS.has(String(actionType || ''));
}

/**
 * 安全保密管理员批准一条审批后应该发生什么。
 * R0 动作：只标记为待超管确认，绝不执行；普通动作：执行。
 *
 * @returns {{ status: string, execute: boolean, awaitingRootConfirmation: boolean }}
 */
function planApprovalDecision({ actionType, decision } = {}) {
  if (decision !== 'approved') {
    return { status: 'rejected', execute: false, awaitingRootConfirmation: false };
  }
  if (isRootConfirmAction(actionType)) {
    return { status: AWAITING_SUPER_ADMIN, execute: false, awaitingRootConfirmation: true };
  }
  return { status: 'approved', execute: true, awaitingRootConfirmation: false };
}

/** 根对象保护：审批链不能重置 / 停用 / 删除直接超级管理员账号。 */
function isProtectedRootTarget({ actionType, targetIsSuperAdmin } = {}) {
  return Boolean(targetIsSuperAdmin) && TARGET_PROTECTED_ACTIONS.has(String(actionType || ''));
}

/**
 * 审批执行时只保留该动作允许的非根 features 字段。
 * 即使历史/异常审批单的 payload 被塞入 `threeMemberEnabled`、`developerSecretEnabled`
 * 等根开关，也不会经普通审批写入（硬阻断自动补授超管 / 根提权）。
 */
function pickApprovalFeatureUpdates(actionType, features) {
  const allowedKeys = APPROVAL_FEATURE_KEYS[String(actionType || '')] || [];
  const source = features && typeof features === 'object' ? features : {};
  const picked = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) picked[key] = source[key];
  }
  return picked;
}

// ---------------------------------------------------------------------------
// 三员关闭待办查询
// ---------------------------------------------------------------------------

/** 仅待安全保密管理员审批的关闭三员申请（供系统设置页展示「待审批」）。 */
function findPendingThreeMemberDisable() {
  return ThreeMemberApproval.findOne({
    where: { action_type: THREE_MEMBER_DISABLE_ACTION, status: 'pending' },
    order: [['created_at', 'ASC']],
  });
}

/** 已获安全保密管理员批准、等待超管确认执行的关闭三员申请。 */
function findAwaitingThreeMemberDisable() {
  return ThreeMemberApproval.findOne({
    where: { action_type: THREE_MEMBER_DISABLE_ACTION, status: AWAITING_SUPER_ADMIN },
    order: [['created_at', 'ASC']],
  });
}

/** 仍在流程中的关闭三员申请（待审批 + 待超管确认），用于防重复提交。 */
function findInFlightThreeMemberDisable() {
  return ThreeMemberApproval.findOne({
    where: {
      action_type: THREE_MEMBER_DISABLE_ACTION,
      status: { [Op.in]: ['pending', AWAITING_SUPER_ADMIN] },
    },
    order: [['created_at', 'ASC']],
  });
}

async function actorOf(userId) {
  if (!userId) return null;
  return User.findByPk(userId, {
    attributes: ['user_id', 'username', 'name', 'three_member_role', 'status'],
  });
}

async function directSuperAdminRoleIds(userId) {
  if (!userId) return [];
  const links = await UserRole.findAll({
    where: { user_id: userId },
    attributes: ['role_id'],
  });
  return [...new Set(links.map((link) => String(link.role_id)).filter(Boolean))];
}

async function isDirectSuperAdminUser(userId) {
  const roleIds = await directSuperAdminRoleIds(userId);
  if (!roleIds.length) return false;
  const role = await Role.findOne({
    where: { role_id: { [Op.in]: roleIds }, code: SUPER_ADMIN_ROLE_CODE },
    attributes: ['role_id'],
  });
  return Boolean(role);
}

/**
 * 普通审批的目标保护：目标用户必须存在，且不能是直接绑定 SUPER_ADMIN 的根对象。
 * 返回目标 User 供后续更新。
 */
async function loadTargetUserForApproval(userId, actionType) {
  if (!userId) throw Object.assign(new Error('审批单缺少目标用户'), { status: 400 });
  const user = await User.findByPk(userId, {
    attributes: ['user_id', 'username', 'status'],
  });
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  if (isProtectedRootTarget({
    actionType,
    targetIsSuperAdmin: await isDirectSuperAdminUser(userId),
  })) {
    throw Object.assign(
      new Error('不能通过三员审批修改超级管理员账号（根对象保护）'),
      { status: 403, error_code: 'ROOT_TARGET_PROTECTED' },
    );
  }
  return user;
}

/**
 * 系统管理员在三员开启时把动作入队。返回 true 表示已入队，调用方应停止执行。
 *
 * 直接超管 / 开发者密钥不进入审批（它们本身就是根主体），返回 false 让调用方直接执行。
 */
async function queueSystemAdminAction(ctx, { actionType, summary, payload }) {
  if (ctx.state?.approvalExecution) return false;
  if (ctx.state?.developerSecret) return false;
  if (!(await isThreeMemberEnabled())) return false;
  const userId = ctx.state?.user?.user_id;
  if (!userId) return false;
  // 直接超管是根主体：不排审批、不被审批阻塞（例如超管直接关闭三员 / 恢复备份）。
  if (await isSuperAdminUser(userId)) return false;
  const actor = await actorOf(userId);
  if (!actor || actor.three_member_role !== 'system_admin') return false;

  // 普通审批在入队前也拒绝根对象，避免产生「批准后仍必须拒绝」的无效审批单。
  if (TARGET_PROTECTED_ACTIONS.has(String(actionType || ''))) {
    await loadTargetUserForApproval(payload?.userId, actionType);
  }

  // 同一时间只保留一条「关闭三员」待办（待审批或待超管确认），重复点击直接复用已有申请
  if (actionType === THREE_MEMBER_DISABLE_ACTION) {
    const existing = await findInFlightThreeMemberDisable();
    if (existing) {
      ctx.state.auditContext = {
        resource_id: existing.id,
        resource_name: existing.summary,
        new_data: { actionType, status: existing.status },
      };
      ctx.status = 200;
      ctx.body = {
        code: 202,
        message: existing.status === AWAITING_SUPER_ADMIN
          ? '关闭三员管理的申请已获安全保密管理员批准，待超级管理员确认执行'
          : '关闭三员管理的申请已在审批中',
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

async function listAwaitingRootConfirmation() {
  const rows = await ThreeMemberApproval.findAll({
    where: { status: AWAITING_SUPER_ADMIN },
    order: [['created_at', 'ASC']],
  });
  return rows.map((row) => ({ ...formatRow(row), requiresSuperAdminConfirmation: true }));
}

async function cleanupHeldDump(row) {
  if (row?.action_type === RESTORE_BACKUP_ACTION && row.payload?.filepath) {
    await fs.unlink(row.payload.filepath).catch(() => {});
  }
}

async function writeReviewAudit({ ctx, row, reviewer, decision, comment, execution, plan }) {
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
      awaitingSuperAdminConfirmation: Boolean(plan?.awaitingRootConfirmation),
      ...(execution ? { execution } : {}),
    },
    request_summary: { method: ctx.method, path: ctx.path },
  });
}

/**
 * 安全保密管理员审批。注意：R0 动作（关闭三员 / 恢复备份）在这里只改状态为
 * `awaiting_super_admin`，绝不执行；必须由直接超管调用 rootConfirm 或直接操作。
 */
async function review(ctx, id, decision, comment) {
  await assertCallerRole(ctx.state?.user?.user_id, 'security_admin');
  const row = await ThreeMemberApproval.findByPk(id);
  if (!row || row.status !== 'pending') {
    throw Object.assign(new Error('审批单不存在或已处理'), { status: 404 });
  }
  if (String(row.requester_id) === String(ctx.state.user.user_id)) {
    throw Object.assign(new Error('不能审批自己提交的申请'), { status: 403 });
  }
  if (decision !== 'approved' && decision !== 'rejected') {
    throw Object.assign(new Error('无效的审批动作'), { status: 400 });
  }
  if (!SUPPORTED_ACTIONS.has(String(row.action_type || ''))) {
    throw Object.assign(new Error('不支持的审批动作'), { status: 400 });
  }

  const reviewer = await actorOf(ctx.state.user.user_id);
  const plan = planApprovalDecision({ actionType: row.action_type, decision });
  let execution = null;

  if (plan.execute) {
    execution = await execute(row);
  } else if (!plan.awaitingRootConfirmation) {
    // 驳回恢复备份：清理暂存的 dump 文件；待超管确认时保留文件供根确认执行。
    await cleanupHeldDump(row);
  }

  await row.update({
    status: plan.status,
    comment: comment ? String(comment).slice(0, 2000) : null,
    reviewer_id: reviewer?.user_id || null,
    reviewer_name: reviewer?.name || reviewer?.username || null,
    reviewed_at: new Date(),
  });
  await writeReviewAudit({ ctx, row, reviewer, decision, comment, execution, plan });
  return {
    ...formatRow(row),
    requiresSuperAdminConfirmation: plan.awaitingRootConfirmation,
    ...(execution ? { execution } : {}),
  };
}

/**
 * 普通审批的执行层。根权限动作在这里硬拒绝，确保任何调用路径都不可能因
 * 「审批通过」而自动补授 SUPER_ADMIN 或恢复数据库。
 */
async function execute(row) {
  const actionType = String(row.action_type || '');
  const payload = row.payload || {};

  if (isRootConfirmAction(actionType)) {
    throw Object.assign(
      new Error('该审批涉及根权限，必须由直接超级管理员确认执行，审批通过不会自动执行'),
      { status: 403, error_code: 'ROOT_CONFIRMATION_REQUIRED' },
    );
  }

  if (actionType === 'user_status') {
    const user = await loadTargetUserForApproval(payload.userId, actionType);
    await user.update({ status: payload.status });
    return;
  }
  if (actionType === 'user_delete') {
    const user = await loadTargetUserForApproval(payload.userId, actionType);
    if (typeof user.softDelete === 'function') await user.softDelete();
    else await user.destroy();
    return;
  }
  if (actionType === 'reset_password') {
    const user = await loadTargetUserForApproval(payload.userId, actionType);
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
  if (actionType === 'log_rotation') {
    const systemService = require('./systemService');
    await systemService.updateSystemFeatures(
      pickApprovalFeatureUpdates(actionType, payload.features),
      { skipApproval: true },
    );
    return;
  }
  if (actionType === 'auth_token_ttl' || actionType === 'allow_browser_api_key') {
    const systemService = require('./systemService');
    await systemService.updateSystemFeatures(
      pickApprovalFeatureUpdates(actionType, payload.features),
      { skipApproval: true },
    );
    return;
  }
  if (actionType === 'file_storage') {
    const systemService = require('./systemService');
    await systemService.updateSystemFeatures(
      { fileStorage: payload.features?.fileStorage },
      { skipApproval: true },
    );
    return;
  }

  throw Object.assign(new Error('不支持的审批动作'), { status: 400 });
}

/** 直接超管确认执行 R0 动作。调用方必须先通过 rootConfirm 的根主体校验。 */
async function executeRootAction(row) {
  const actionType = String(row.action_type || '');
  const payload = row.payload || {};

  if (actionType === THREE_MEMBER_DISABLE_ACTION) {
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

  if (actionType === RESTORE_BACKUP_ACTION) {
    if (!payload.filepath) {
      throw Object.assign(new Error('审批单缺少备份文件'), { status: 400 });
    }
    const systemService = require('./systemService');
    try {
      await systemService.restoreBackup(payload.filepath);
    } finally {
      await fs.unlink(payload.filepath).catch(() => {});
    }
    return { restored: true };
  }

  throw Object.assign(new Error('该审批动作不需要超级管理员确认'), { status: 400 });
}

/**
 * 直接超管对已获安全保密管理员批准的 R0 审批做最终确认 / 拒绝。
 * - 关闭三员：确认后才真正关闭并（按现有行为）补授系统管理员 / 安全保密管理员；
 * - 恢复备份：确认后才执行 restoreBackup。
 */
async function rootConfirm(ctx, id, decision, comment) {
  if (decision !== 'approved' && decision !== 'rejected') {
    throw Object.assign(new Error('无效的根确认动作'), { status: 400 });
  }
  const actorId = ctx.state?.user?.user_id || ctx.state?.developerSecret?.created_by || null;
  const isRoot = Boolean(ctx.state?.developerSecret)
    || (actorId ? await isDirectSuperAdminUser(actorId) : false);
  if (!isRoot) {
    throw Object.assign(
      new Error('只有直接超级管理员可以确认根权限审批结果'),
      { status: 403, error_code: 'ROOT_CONFIRMATION_REQUIRED' },
    );
  }

  const row = await ThreeMemberApproval.findByPk(id);
  if (!row) throw Object.assign(new Error('审批单不存在'), { status: 404 });
  if (!isRootConfirmAction(row.action_type)) {
    throw Object.assign(new Error('该审批不涉及根权限，无需超级管理员确认'), { status: 400 });
  }
  if (row.status !== AWAITING_SUPER_ADMIN) {
    throw Object.assign(
      new Error('该审批尚未经安全保密管理员批准或已处理'),
      { status: 400 },
    );
  }

  const actor = await actorOf(actorId);
  const actorName = actor?.name || actor?.username
    || (ctx.state?.developerSecret?.name ? `开发者密钥：${ctx.state.developerSecret.name}` : null);

  let execution = null;
  if (decision === 'approved') {
    execution = await executeRootAction(row);
  } else {
    await cleanupHeldDump(row);
  }

  const rootConfirmation = {
    decision,
    confirmedBy: actorId,
    confirmedByName: actorName,
    confirmedAt: new Date().toISOString(),
    ...(execution ? { execution } : {}),
  };
  await row.update({
    status: decision,
    comment: comment ? String(comment).slice(0, 2000) : row.comment,
    payload: { ...(row.payload || {}), rootConfirmation },
  });

  await writeOperationLog({
    operator_id: actorId,
    operator_name: actorName,
    operator_type: ctx.state?.developerSecret ? 'DEVELOPER_SECRET' : 'USER',
    domain: 'system',
    operation_type: decision === 'approved' ? 'EXECUTE' : 'REJECT',
    resource_type: 'three_member_approval',
    resource_id: row.id,
    resource_name: row.summary,
    status: 'SUCCESS',
    new_data: {
      decision,
      comment: comment || null,
      actionType: row.action_type,
      rootConfirmation,
      ...(execution ? { execution } : {}),
    },
    request_summary: { method: ctx.method, path: ctx.path },
  });

  return { ...formatRow(row), execution, rootConfirmation };
}

/**
 * 直接超管通过 PUT /system/features 关闭三员时，收口此前流程中的关闭三员审批单，
 * 避免残留 pending / awaiting 记录。审批链本身从未执行补授。
 */
async function closeThreeMemberDisableApprovalsByRoot({ ctx, grant } = {}) {
  const rows = await ThreeMemberApproval.findAll({
    where: {
      action_type: THREE_MEMBER_DISABLE_ACTION,
      status: { [Op.in]: ['pending', AWAITING_SUPER_ADMIN] },
    },
    order: [['created_at', 'ASC']],
  });
  if (!rows.length) return { closedIds: [] };

  const actorId = ctx?.state?.user?.user_id || ctx?.state?.developerSecret?.created_by || null;
  const actor = await actorOf(actorId);
  const actorName = actor?.name || actor?.username
    || (ctx?.state?.developerSecret?.name ? `开发者密钥：${ctx.state.developerSecret.name}` : null);
  const confirmedAt = new Date().toISOString();

  for (const row of rows) {
    const rootConfirmation = {
      decision: 'approved',
      confirmedBy: actorId,
      confirmedByName: actorName,
      confirmedAt,
      directRootClose: true,
      execution: { threeMemberEnabled: false, superAdminGrant: grant || null },
    };
    await row.update({
      status: 'approved',
      payload: { ...(row.payload || {}), rootConfirmation },
    });
  }
  return { closedIds: rows.map((row) => row.id) };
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
  listAwaitingRootConfirmation,
  review,
  rootConfirm,
  execute,
  executeRootAction,
  holdDumpFile,
  hashPassword,
  findPendingThreeMemberDisable,
  findAwaitingThreeMemberDisable,
  findInFlightThreeMemberDisable,
  closeThreeMemberDisableApprovalsByRoot,
  formatPendingThreeMemberDisable,
  isRootConfirmAction,
  planApprovalDecision,
  isProtectedRootTarget,
  pickApprovalFeatureUpdates,
  THREE_MEMBER_DISABLE_ACTION,
  RESTORE_BACKUP_ACTION,
  AWAITING_SUPER_ADMIN,
};
