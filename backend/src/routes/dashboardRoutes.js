const Router = require('koa-router');
const auth = require('../middlewares/auth');
const DashboardController = require('../controllers/dashboardController');

const router = new Router({ prefix: '/api/v1/dashboard' });

/**
 * @swagger
 * /api/v1/dashboard/overview:
 *   get:
 *     tags: [Dashboard]
 *     summary: 工作台概览 [需要认证]
 *     description: |
 *       登录后的默认落地页数据，一次请求返回：
 *       平台计数、近 14 天新增趋势、当前用户最近操作；
 *       三员开启且调用者是安全保密管理员时，额外返回待审批数量与预览。
 *       纯只读聚合，不写操作日志。
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: 获取成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code: { type: integer, example: 200 }
 *                 message: { type: string, example: success }
 *                 data:
 *                   type: object
 *                   properties:
 *                     generatedAt: { type: string, format: date-time }
 *                     platform:
 *                       type: object
 *                       properties:
 *                         version: { type: string, example: 2.0.0 }
 *                         threeMemberEnabled: { type: boolean }
 *                     stats:
 *                       type: object
 *                       properties:
 *                         entities: { type: integer }
 *                         apiServices:
 *                           type: object
 *                           properties:
 *                             total: { type: integer }
 *                             published: { type: integer }
 *                         applications:
 *                           type: object
 *                           properties:
 *                             total: { type: integer }
 *                             active: { type: integer }
 *                         storageBuckets:
 *                           type: object
 *                           properties:
 *                             total: { type: integer }
 *                             active: { type: integer }
 *                         aiModels:
 *                           type: object
 *                           properties:
 *                             total: { type: integer }
 *                             active: { type: integer }
 *                         metrics: { type: integer }
 *                         collectionPipelines: { type: integer }
 *                         users: { type: integer }
 *                         departments: { type: integer }
 *                         databaseConnections: { type: integer }
 *                     trend:
 *                       type: object
 *                       properties:
 *                         days: { type: integer, example: 14 }
 *                         points:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               date: { type: string, example: '2026-12-06' }
 *                               entities: { type: integer }
 *                               apiServices: { type: integer }
 *                     recentActivity:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           id: { type: string, format: uuid }
 *                           operationType: { type: string }
 *                           resourceType: { type: string }
 *                           resourceId: { type: string }
 *                           resourceName: { type: string }
 *                           status: { type: string, enum: [SUCCESS, FAILED, PENDING] }
 *                           createdAt: { type: string, format: date-time }
 *                     approvals:
 *                       type: object
 *                       nullable: true
 *                       description: 非安全保密管理员或未开启三员时为 null
 *                       properties:
 *                         pending: { type: integer }
 *                         items:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               id: { type: string, format: uuid }
 *                               actionType: { type: string }
 *                               summary: { type: string }
 *                               requesterName: { type: string }
 *                               createdAt: { type: string, format: date-time }
 *       401:
 *         description: 未登录
 *       500:
 *         description: 获取失败
 */
router.get('/overview', auth, DashboardController.overview);

module.exports = router;
