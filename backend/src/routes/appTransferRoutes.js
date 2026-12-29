const Router = require('koa-router');
const koaBody = require('koa-body').default;
const os = require('os');
const path = require('path');
const fs = require('fs');
const AppTransferController = require('../controllers/appTransferController');
const authWithBuiltinApiGuard = require('../middlewares/withBuiltinApiGuard');
const requireSuperAdmin = require('../middlewares/requireSuperAdmin');
const { operationAudit } = require('../middlewares/operationAudit');
const { isTransferUploadName } = require('../services/appTransfer/transferZip');

const router = new Router({ prefix: '/api/v1/system/app-transfer' });

const uploadDir = path.join(os.tmpdir(), 'eadaf-app-transfer');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
const MAX_TRANSFER_UPLOAD = 5 * 1024 * 1024 * 1024;
const uploadMiddleware = koaBody({
  multipart: true,
  formidable: {
    uploadDir,
    keepExtensions: true,
    maxFileSize: MAX_TRANSFER_UPLOAD,
    filter: ({ originalFilename }) => isTransferUploadName(originalFilename),
  },
});

/**
 * @swagger
 * /api/v1/system/app-transfer/export:
 *   post:
 *     tags: [System]
 *     summary: 按应用导出 zip 迁移包(manifest.json + payload.json + 可选 files/,含明文密钥,高危)。实体/管道/指标优先 bizdata_scope_codes,为空时回退 api_data_scope.domainCodes [需要认证]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [applicationId]
 *             properties:
 *               applicationId: { type: string, format: uuid, description: '应用 ID(内置应用 EADAF 拒绝导出)' }
 *               dataMode: { type: string, enum: [structure_and_data, data_only], default: structure_and_data, description: 'data_only 时导入端不落结构,仅对目标已有同版本实体写数' }
 *               includeEadaf: { type: boolean, default: false, description: '是否携带用户/部门/授权等 EADAF 数据(不勾选仅携带被引用的角色与权限,含存储桶 access_restrictions.role_ids)' }
 *               includeFiles: { type: boolean, default: false, description: '是否携带存储对象文件(该应用桶内对象 + 归属本应用的对象,以及这些对象引用的共享桶如 fpcu;不勾选仅桶元数据)' }
 *               includeEntityData: { type: boolean, default: true, description: '是否携带业务行数据。默认 true。关闭时导出包不含行(实体仍保留表名/schema/列摘要并标记 rowsOmitted),导入未另传时沿用该值且不覆盖目标业务表。打开且导入策略为 overwrite 时清空目标表后重写' }
 *               safeMode: { type: boolean, default: false, description: '安全模式,写入导出包。导入未另传 safeMode 时沿用该值。开启:覆盖导入把已发布 API、采集管道、出站 Webhook 退回未发布。关闭:保持源端发布状态' }
 *     responses:
 *       200:
 *         description: 返回 eadaf-app-export zip 附件(Content-Disposition;body 为 octet-stream)
 *         content:
 *           application/octet-stream:
 *             schema:
 *               type: string
 *               format: binary
 *               description: zip 包,内含 manifest.json / payload.json,勾选 includeFiles 时另含 files/
 *       400:
 *         description: 参数错误 / EADAF 拒绝导出
 */
// 应用整包导出 / 预览 / 导入属于 R0 根权限（含明文密钥与身份权限数据），仅直接超管。
router.post('/export', authWithBuiltinApiGuard, requireSuperAdmin, operationAudit({
  domain: 'system',
  operationType: 'EXPORT',
  resourceType: 'system_app_transfer',
  resourceId: () => 'export',
}), AppTransferController.exportApp);

/**
 * @swagger
 * /api/v1/system/app-transfer/preview:
 *   post:
 *     tags: [System]
 *     summary: 预览应用导出包(节条数/冲突/连接匹配与将创建/物化库表摘要/schema 改写/缺失引用/文件计数,不写数据) [需要认证]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file: { type: string, format: binary, description: 'eadaf-app-export .zip 包(仍接受旧版单 .json)' }
 *     responses:
 *       200:
 *         description: 预览摘要
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeAppTransferPreview'
 *       400:
 *         description: 文件格式不正确 / EADAF 拒绝导入 / 误传平台导出文件
 */
router.post('/preview', authWithBuiltinApiGuard, requireSuperAdmin, operationAudit({
  domain: 'system',
  operationType: 'READ',
  resourceType: 'system_app_transfer',
  resourceId: () => 'preview',
}), uploadMiddleware, AppTransferController.previewImport);

/**
 * @swagger
 * /api/v1/system/app-transfer/import:
 *   post:
 *     tags: [System]
 *     summary: 按策略导入应用导出包(写操作,不可自动撤销;连接未匹配时用目标凭证创建本地连接;物化 run.created_by 记操作者 UUID) [需要认证]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file: { type: string, format: binary, description: 'eadaf-app-export .zip 包(仍接受旧版单 .json)' }
 *               strategy: { type: string, enum: [overwrite, skip, abort], default: overwrite, description: '冲突策略:覆盖更新 / 跳过已存在 / 有冲突即中止(不写任何数据)' }
 *               safeMode: { type: boolean, description: '安全模式,与导出包是同一设置。未传时沿用包内 options.safeMode。开启:覆盖导入把已发布 API、采集管道、出站 Webhook 退回未发布。关闭:保持源端发布状态' }
 *               includeEntityData: { type: boolean, description: '是否写入业务行数据,与导出包是同一设置。未传时沿用包内 options.includeEntityData;旧包缺省为 true。false:跳过行数据节,不 DELETE/INSERT,目标业务表保持不变。true 且 strategy=overwrite:清空目标表后重写。true 但包内行已省略:只记说明并跳过,不改目标表' }
 *               forceTargetSchema: { type: string, description: '用户确认后的本地 schema。包内物理表 schema 与本地连接不一致时传入;物化、行数据，以及 API/采集管道里指向这些表的 schema 限定名都改到该 schema。须为预览 schemaRelocation.localSchemas 中的名称' }
 *     responses:
 *       200:
 *         description: 导入结果(分节计数/errors/notes)。新建应用保持源 application_id;仅 overwrite 且目标同 code 但 ID 不同时才对齐为源 ID,skip 沿用目标 ID。安全模式与导出包是同一设置,未传 safeMode 时沿用包内值;开启且覆盖导入时把已发布 API/管道/Webhook 退回未发布。includeEntityData 同样未传时沿用包内值(旧包缺省 true);为 false 时跳过行数据节且不改目标业务表,为 true 且 strategy=overwrite 时清空目标表后重写。传入 forceTargetSchema 时,物化、行数据，以及 API/采集管道 SQL 中指向包内表的 schema 限定名都写入该本地 schema(用户已在预览中确认)。行数据 json/jsonb 列会先序列化再写入。钩子 action_config.apiServiceId / event_filter.apiServiceIds 与存储桶 access_restrictions.role_ids 按 idMap 改写(未映射完时不落空过滤/空角色以免放宽访问)。物化与行数据失败不终止后续 API 等元数据节;源行含空值时会放开目标列 NOT NULL 再写入,避免整表回滚;对象引用的桶在目标不存在时会按 code 自动创建(public)。未勾选 includeEadaf / includeFiles / includeEntityData 写入 notes 而非 errors。不含平台 AI 目录/全局 Skill
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/EnvelopeAppTransferImport'
 *       400:
 *         description: 文件或策略不合法
 */
router.post('/import', authWithBuiltinApiGuard, requireSuperAdmin, operationAudit({
  domain: 'system',
  operationType: 'IMPORT',
  resourceType: 'system_app_transfer',
  resourceId: () => 'import',
}), uploadMiddleware, AppTransferController.importApp);

module.exports = router;
