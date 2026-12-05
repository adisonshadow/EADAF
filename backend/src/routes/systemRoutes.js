const Router = require('koa-router');
const koaBody = require('koa-body').default;
const os = require('os');
const path = require('path');
const fs = require('fs');
const SystemController = require('../controllers/systemController');
const authWithBuiltinApiGuard = require('../middlewares/withBuiltinApiGuard');
const requireDeveloperSecretAdmin = require('../middlewares/requireDeveloperSecretAdmin');
const requireDutyOrSuperAdmin = require('../middlewares/requireDutyOrSuperAdmin');
const requireBackupAdmin = requireDutyOrSuperAdmin(['system_admin', 'security_admin']);

const { operationAudit } = require('../middlewares/operationAudit');
const router = new Router({ prefix: '/api/v1/system' });

// 恢复备份的文件上传中间件：.dump 格式、单文件、上限 1GB，落在系统临时目录
const restoreUploadDir = path.join(os.tmpdir(), 'eadaf-db-restore');
if (!fs.existsSync(restoreUploadDir)) {
  fs.mkdirSync(restoreUploadDir, { recursive: true });
}
const restoreUploadMiddleware = koaBody({
  multipart: true,
  formidable: {
    uploadDir: restoreUploadDir,
    keepExtensions: true,
    maxFileSize: 1024 * 1024 * 1024,
    filter: ({ originalFilename }) => {
      const name = String(originalFilename || '').toLowerCase();
      return name.endsWith('.dump');
    },
  },
});

/**
 * @swagger
 * /api/v1/system/features:
 *   get:
 *     tags: [System]
 *     summary: 获取系统功能开关 [需要认证]
 *     description: 返回功能开关。data.version 为当前平台版本（仓库根 package.json），只读，不随 PUT 写入。
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: 获取成功，data 为系统功能开关；含只读字段 version（当前平台版本）
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeSystemFeatures'
 *   put:
 *     tags: [System]
 *     summary: 更新系统功能开关 [需要认证]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               navLayout: { type: string, enum: [top, side], description: '导航位置：top 顶部导航（默认）/ side 左侧导航。全站生效' }
 *               metadataEnabled: { type: boolean }
 *               apiServiceAllowWriteOperations: { type: boolean, description: 'API 测试中是否允许执行写操作（仅测试页，含自定义 SQL）' }
 *               apiServiceTestAutoRollback: { type: boolean, description: 'API 测试中写操作是否自动回滚（仅测试页；false 时测试数据落库）' }
 *               autoBackupEnabled: { type: boolean, description: '是否启用自动备份' }
 *               autoBackupCron: { type: string, description: '自动备份 cron，如 0 2 * * *' }
 *               backupDir: { type: string, description: '数据库备份目录（绝对路径，保存前会创建并验证可写；传空串恢复默认目录）' }
 *               logMaxSize: { type: string, description: '单个日志文件最大大小，如 20m、1g', example: "20m" }
 *               logRetentionDays: { type: integer, description: '运行日志保留天数', example: 14 }
 *               logErrorRetentionDays: { type: integer, description: '错误、异常、拒绝日志保留天数', example: 30 }
 *               logZippedArchive: { type: boolean, description: '滚动后的旧日志是否 gzip 压缩' }
 *               logRotationReset: { type: boolean, description: '传 true 时清掉设置页的日志滚动配置，恢复环境变量默认值' }
 *               threeMemberEnabled: { type: boolean, description: '是否启用三员管理。开启时须已有三类三员各一名在职用户，或同时提交 threeMemberAssignments' }
 *               jwtExpiresIn: { type: string, description: '用户登录访问令牌有效期，如 15m、24h。有值时高于环境变量 JWT_EXPIRES_IN / SSO_ACCESS_TOKEN_TTL，只影响之后新签发的登录令牌。传空串恢复环境变量', example: "24h" }
 *               jwtRefreshExpiresIn: { type: string, description: '用户登录刷新令牌有效期，如 7d。有值时高于环境变量 JWT_REFRESH_EXPIRES_IN。传空串恢复环境变量', example: "7d" }
 *               jwtExpiresInReset: { type: boolean, description: '传 true 时清掉设置页的登录有效期，访问令牌和刷新令牌都恢复环境变量' }
 *               allowBrowserApiKey: { type: boolean, description: '是否允许 AI 服务商把 API Key 只保存在浏览器，不写入数据库' }
 *               developerSecretEnabled: { type: boolean, description: '是否开启开发者密钥（面向开发/测试环境；开启后持有密钥者拥有全部内置 API 权限，生产系统建议关闭）' }
 *               threeMemberAssignments:
 *                 type: object
 *                 description: 开启三员时一次性指定三类用户 id
 *                 properties:
 *                   system_admin: { type: string, format: uuid }
 *                   security_admin: { type: string, format: uuid }
 *                   auditor: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: 更新成功，data 为更新后的功能开关
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeSystemFeatures'
 */
// 运行时可配（公开只读：前端启动时读取，用于同一产物跨环境部署）
router.get('/runtime-config', SystemController.getRuntimeConfig);

router.get('/features', authWithBuiltinApiGuard, SystemController.getFeatures);
router.put('/features', authWithBuiltinApiGuard, operationAudit({
  domain: 'system',
  operationType: 'UPDATE',
  resourceType: 'system_features',
  resourceId: () => 'features',
  summaryKeys: ['features'],
}), SystemController.updateFeatures);

/**
 * @swagger
 * /api/v1/system/developer-secrets:
 *   get:
 *     tags: [System]
 *     summary: 获取开发者密钥列表 [需要超级管理员]
 *     description: |
 *       返回开发者密钥总开关与密钥列表。明文密钥只在创建时返回一次，这里只返回前缀。
 *       仅超级管理员、三员中的系统管理员或开发者密钥本身可调用。
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: 获取成功
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeDeveloperSecretList'
 *   post:
 *     tags: [System]
 *     summary: 创建开发者密钥 [需要超级管理员]
 *     description: |
 *       创建一把可直接作为 Bearer 使用的开发者密钥，拥有全部内置 API 权限。
 *       明文只在本次响应中返回一次，服务端只存哈希。须先开启「开发者密钥」功能。
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, description: '密钥名称，便于区分用途', example: "Cursor Agent" }
 *     responses:
 *       200:
 *         description: 创建成功，data.secret 为明文密钥（只显示一次）
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeDeveloperSecret'
 */
router.get('/developer-secrets', requireDeveloperSecretAdmin, SystemController.listDeveloperSecrets);
router.post(
  '/developer-secrets',
  requireDeveloperSecretAdmin,
  operationAudit({
    domain: 'system',
    operationType: 'CREATE',
    resourceType: 'developer_secret',
    resourceId: (ctx) => ctx.body?.data?.id,
    summaryKeys: ['name'],
  }),
  SystemController.createDeveloperSecret,
);

/**
 * @swagger
 * /api/v1/system/developer-secrets/{id}:
 *   patch:
 *     tags: [System]
 *     summary: 启用/禁用开发者密钥 [需要超级管理员]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [ACTIVE, DISABLED] }
 *     responses:
 *       200:
 *         description: 更新成功
 *   delete:
 *     tags: [System]
 *     summary: 删除开发者密钥 [需要超级管理员]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: 删除成功
 */
router.patch(
  '/developer-secrets/:id',
  requireDeveloperSecretAdmin,
  operationAudit({
    domain: 'system',
    operationType: 'UPDATE',
    resourceType: 'developer_secret',
    resourceId: (ctx) => ctx.params.id,
  }),
  SystemController.updateDeveloperSecret,
);
router.delete(
  '/developer-secrets/:id',
  requireDeveloperSecretAdmin,
  operationAudit({
    domain: 'system',
    operationType: 'DELETE',
    resourceType: 'developer_secret',
    resourceId: (ctx) => ctx.params.id,
  }),
  SystemController.deleteDeveloperSecret,
);

/**
 * @swagger
 * /api/v1/system/backups:
 *   get:
 *     tags: [System]
 *     summary: 获取数据库备份文件列表 [需要认证]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: 获取成功，data.backupDir 与 data.items[]（name/path/size/createdAt）
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeSystemBackupList'
 */
router.get('/backups', authWithBuiltinApiGuard, SystemController.listBackups);

/**
 * @swagger
 * /api/v1/system/backups/run:
 *   post:
 *     tags: [System]
 *     summary: 立即执行数据库备份 [需要认证]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: 备份已触发，data.latestBackup 为最新 dump 文件
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeSystemBackupRun'
 */
router.post('/backups/run', authWithBuiltinApiGuard, operationAudit({
  domain: 'system',
  operationType: 'EXECUTE',
  resourceType: 'system_backup',
  resourceId: () => 'run',
}), SystemController.runBackup);

/**
 * @swagger
 * /api/v1/system/backups/restore:
 *   post:
 *     tags: [System]
 *     summary: 上传 .dump 备份文件并恢复数据库（覆盖现有数据，高危操作） [需要认证]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file: { type: string, format: binary, description: '.dump 备份文件' }
 *     responses:
 *       200:
 *         description: 恢复完成，data 含 stdout/stderr
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeSystemBackupRestore'
 */
router.post(
  '/backups/restore',
  authWithBuiltinApiGuard,
  requireBackupAdmin,
  operationAudit({
    domain: 'system',
    operationType: 'EXECUTE',
    resourceType: 'system_backup',
    resourceId: () => 'restore',
  }),
  restoreUploadMiddleware,
  SystemController.restoreBackup,
);

module.exports = router;
