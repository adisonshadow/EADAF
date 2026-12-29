const Router = require('koa-router');
const ThreeMemberApprovalController = require('../controllers/threeMemberApprovalController');
const authWithBuiltinApiGuard = require('../middlewares/withBuiltinApiGuard');
const requireSuperAdmin = require('../middlewares/requireSuperAdmin');

const router = new Router({ prefix: '/api/v1/admin/three-member-approvals' });

/**
 * @swagger
 * /api/v1/admin/three-member-approvals:
 *   get:
 *     tags: [Admin-Three-Member]
 *     summary: 三员待审批列表 [需要认证]
 *     description: 仅安全保密管理员。三员未开启时调用方会被拒绝。
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: 待审批项
 *       403:
 *         description: 不是安全保密管理员
 */
router.get('/', authWithBuiltinApiGuard, ThreeMemberApprovalController.list);

/**
 * 待直接超管确认的 R0 审批（关闭三员 / 恢复备份）。审批通过不等于执行（权限 v3 D16）。
 */
router.get('/root-pending', authWithBuiltinApiGuard, requireSuperAdmin, ThreeMemberApprovalController.listRootPending);

/**
 * 直接超管对已获安全保密管理员批准的 R0 审批做最终确认 / 拒绝。
 * 必须声明在 `/:id/:decision` 之前，避免被通用审批路由吞掉。
 */
router.post('/:id/root-confirm', authWithBuiltinApiGuard, requireSuperAdmin, ThreeMemberApprovalController.rootConfirm);

/**
 * @swagger
 * /api/v1/admin/three-member-approvals/{id}/{decision}:
 *   post:
 *     tags: [Admin-Three-Member]
 *     summary: 批准或驳回三员审批 [需要认证]
 *     description: decision 为 approve 或 reject。不能审批自己提交的申请。普通操作批准后执行；关闭三员 / 恢复备份等 R0 操作批准后仅进入待超管确认，必须由直接超管调用 root-confirm。
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: path
 *         name: decision
 *         required: true
 *         schema: { type: string, enum: [approve, reject] }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               comment: { type: string, description: 审批意见 }
 *     responses:
 *       200:
 *         description: 已处理
 *       403:
 *         description: 无权或不能审批自己的申请
 */
router.post('/:id/:decision', authWithBuiltinApiGuard, ThreeMemberApprovalController.decide);

module.exports = router;
