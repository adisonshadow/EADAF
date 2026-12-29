const Router = require('koa-router');
const ApplicationController = require('../controllers/applicationController');
const ApplicationPermissionController = require('../controllers/applicationPermissionController');
const ApplicationOrganizationController = require('../controllers/applicationOrganizationController');
const auth = require('../middlewares/auth');
const requireConsoleCapability = require('../middlewares/requireConsoleCapability');
const { operationAudit } = require('../middlewares/operationAudit');
const router = new Router({
  prefix: '/api/v1/applications'
});

const applicationResourceId = (ctx) => ctx.params.id;

/**
 * 应用管理 v3：底层令牌拒绝
 * - 应用令牌 / 集成密钥不能调用应用管理接口（即使 GET list/detail 是登录可读的引用数据）；
 * - 用户令牌（含 SSO 用户）与开发者密钥放行；具体能力由 requireConsoleCapability 或控制器字段级校验。
 */
const requireUserPrincipal = async (ctx, next) => {
  if (ctx.state?.application || ctx.state?.isApplicationToken || ctx.state?.integrationKey || ctx.state?.isIntegrationKey) {
    ctx.status = 403;
    ctx.body = {
      code: 403,
      message: '应用令牌 / 集成密钥不能调用应用管理接口',
      error_code: 'USER_PRINCIPAL_REQUIRED',
      data: null,
    };
    return;
  }
  const user = ctx.state?.user;
  const userId = user?.user_id || user?.id;
  if (!userId && !ctx.state?.developerSecret && !ctx.state?.isDeveloperSecret) {
    ctx.status = 401;
    ctx.body = { code: 401, message: '未登录', error_code: 'AUTH_REQUIRED', data: null };
    return;
  }
  await next();
};

const PERMISSION_AUDIT = (operationType, summaryKeys = ['mode']) => operationAudit({
  domain: 'application',
  operationType,
  resourceType: 'application_permission',
  resourceId: (ctx) => ctx.params.id || 'batch',
  summaryKeys,
});

const ORGANIZATION_AUDIT = (operationType, summaryKeys = ['department_ids', 'departmentIds', 'name']) => operationAudit({
  domain: 'application',
  operationType,
  resourceType: 'application_organization',
  resourceId: (ctx) => ctx.params.id || ctx.params.department_id,
  summaryKeys,
});

/**
 * @swagger
 * /api/v1/applications/permissions/export:
 *   post:
 *     tags: [Applications]
 *     summary: 批量导出应用权限清单 [需要认证]
 *     description: |
 *       按 applicationIds（或 all=true）导出应用权限清单（JSON 附件）。只含稳定 code
 *       （业务 API / 平台接口 / 事件推送）；系统应用 EADAF 不参与；非超管按 appIds 过滤。
 *       能力：console:application:permission:export。
 */
router.post(
  '/permissions/export',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:export'),
  PERMISSION_AUDIT('EXPORT', ['applicationIds', 'application_ids', 'all']),
  ApplicationPermissionController.batchExport,
);

/**
 * @swagger
 * /api/v1/applications/permissions/import/preview:
 *   post:
 *     tags: [Applications]
 *     summary: 批量导入应用权限预览 [需要认证]
 *     description: 解析批量权限 JSON（按 application.code 映射目标应用），返回逐应用 diff 与错误，不写入。能力：console:application:permission:import。
 */
router.post(
  '/permissions/import/preview',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:import'),
  PERMISSION_AUDIT('IMPORT', ['mode']),
  ApplicationPermissionController.batchImportPreview,
);

/**
 * @swagger
 * /api/v1/applications/permissions/import:
 *   post:
 *     tags: [Applications]
 *     summary: 批量导入应用权限 [需要认证]
 *     description: 逐应用校验并独立事务写入（业务 API 变更另需 console:application:user_access；逐应用结果返回）。能力：console:application:permission:import。
 */
router.post(
  '/permissions/import',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:import'),
  PERMISSION_AUDIT('IMPORT', ['mode']),
  ApplicationPermissionController.batchImport,
);

/**
 * @swagger
 * /api/v1/applications:
 *   post:
 *     tags:
 *       - Applications
 *     summary: 创建应用 [需要认证]
 *     description: |
 *       创建一个新的应用（需要 console:application:create 或 UI action 别名）；基础字段外的
 *       sso_config/api_connect_config/role_ids/权限字段分别需要对应能力，且受管理范围约束。
 *       成功时写入操作日志（CREATE，密钥已脱敏）。
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *               - code
 *             properties:
 *               application_id:
 *                 type: string
 *                 format: uuid
 *                 description: 应用ID（可选；不传时系统自动生成 UUID）
 *                 example: "550e8400-e29b-41d4-a716-446655440000"
 *               name:
 *                 type: string
 *                 description: 应用全称
 *                 example: "人力资源管理系统"
 *               code:
 *                 type: string
 *                 description: 缩写简称
 *                 example: "hrms"
 *               logo_url:
 *                 type: string
 *                 description: 应用 Logo URL（可选）
 *                 example: "/images/EADAF-logo.png"
 *               status:
 *                 type: string
 *                 enum: [ACTIVE, DISABLED]
 *                 description: 应用状态
 *                 example: "ACTIVE"
 *               sso_enabled:
 *                 type: boolean
 *                 description: 是否启用SSO
 *                 example: true
 *               sso_config:
 *                 $ref: '#/components/schemas/SSOConfig'
 *               api_enabled:
 *                 type: boolean
 *                 description: 是否启用API服务
 *                 example: true
 *               api_connect_config:
 *                 $ref: '#/components/schemas/APIConnectConfig'
 *               api_data_scope:
 *                 $ref: '#/components/schemas/APIDataScope'
 *               builtin_api_scope:
 *                 type: object
 *                 description: '可访问内置API { permissionCodes: string[] }'
 *               outbound_webhook_scope:
 *                 type: object
 *                 description: '可关联的提交外部API { domainCodes: string[], webhookCodes: string[] }'
 *                 properties:
 *                   domainCodes:
 *                     type: array
 *                     items:
 *                       type: string
 *                   webhookCodes:
 *                     type: array
 *                     items:
 *                       type: string
 *               bizdata_scope_codes:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: 业务数据 Scope 编码列表（与 bizdata 实体 code 路径前缀对应）
 *               description:
 *                 type: string
 *                 description: 应用描述
 *                 example: "公司人力资源管理系统"
 *     responses:
 *       200:
 *         description: 创建成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: "创建成功"
 *                 data:
 *                   $ref: '#/components/schemas/Application'
 *       400:
 *         description: 请求参数错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: 服务器错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post(
  '/',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:create'),
  operationAudit({
    domain: 'application',
    operationType: 'CREATE',
    resourceType: 'application',
    resourceId: (ctx) => ctx.body?.data?.application_id,
    summaryKeys: ['name', 'code'],
  }),
  ApplicationController.create,
);

/**
 * @swagger
 * /api/v1/applications:
 *   get:
 *     tags:
 *       - Applications
 *     summary: 获取应用列表 [需要认证] 
 *     description: 获取应用列表，支持分页和筛选。当 size 参数为 -1 时，返回所有记录不分页。
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - name: page
 *         in: query
 *         schema:
 *           type: integer
 *           default: 1
 *           minimum: 1
 *         description: 页码（当 size 不为 -1 时有效）
 *       - name: size
 *         in: query
 *         schema:
 *           type: integer
 *           default: 10
 *           minimum: -1
 *           maximum: 100
 *         description: 每页数量，设置为 -1 时返回所有记录不分页
 *       - name: name
 *         in: query
 *         schema:
 *           type: string
 *         description: 应用全称（支持模糊匹配）
 *       - name: code
 *         in: query
 *         schema:
 *           type: string
 *         description: 缩写简称（支持模糊匹配）
 *       - name: status
 *         in: query
 *         schema:
 *           type: string
 *           enum: [ACTIVE, DISABLED]
 *         description: 应用状态
 *     responses:
 *       200:
 *         description: 获取成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: success
 *                 data:
 *                   type: object
 *                   properties:
 *                     total:
 *                       type: integer
 *                       description: 总记录数（当 size 为 -1 时等于 items 的长度）
 *                       example: 100
 *                     page:
 *                       type: integer
 *                       description: 当前页码（当 size 为 -1 时固定为 1）
 *                       example: 1
 *                     size:
 *                       type: integer
 *                       description: 每页数量（当 size 为 -1 时等于总记录数）
 *                       example: 10
 *                     items:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/Application'
 *       401:
 *         description: 未授权
 *       500:
 *         description: 服务器错误
 */
router.get('/', auth, requireUserPrincipal, ApplicationController.list);

/* ------------------------------------------------------------------ */
/* 应用权限（v3）：读写 / 单应用导入导出 / 组织范围                      */
/* 静态段路由必须注册在 /:id 之前，避免 permissions / organizations 被当作 id */
/* ------------------------------------------------------------------ */

/**
 * @swagger
 * /api/v1/applications/{id}/permissions:
 *   get:
 *     tags: [Applications]
 *     summary: 获取应用权限 [需要认证]
 *     description: |
 *       读取 application_permissions（BUSINESS_API / PLATFORM_API / OUTBOUND_WEBHOOK），返回
 *       items、三类 code 数组、legacyExempt 与可勾选 catalog；系统应用 EADAF 返回全量只读。
 *       能力：console:application:permission:read（非超管按 appIds 校验）。
 *   put:
 *     tags: [Applications]
 *     summary: 保存应用权限 [需要认证]
 *     description: |
 *       body `{items:[{scopeType,scopeCode}], replace?}` 或 `{businessApis, platformApis, outboundWebhooks}`。
 *       校验 scope 存在 / appGrantable / legacy_exempt（不可新增）/ appPermissionCeiling；业务 API 变更另需
 *       console:application:user_access；事务写入并同步旧字段 builtin_api_scope / outbound_webhook_scope。
 *       能力：console:application:permission:update。
 */
router.get(
  '/:id/permissions',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:read'),
  ApplicationPermissionController.getPermissions,
);
router.put(
  '/:id/permissions',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:update'),
  PERMISSION_AUDIT('UPDATE', ['items', 'replace', 'businessApis', 'platformApis', 'outboundWebhooks']),
  ApplicationPermissionController.updatePermissions,
);

/**
 * @swagger
 * /api/v1/applications/{id}/permissions/export:
 *   get:
 *     tags: [Applications]
 *     summary: 导出当前应用权限清单（JSON 附件）[需要认证]
 *     description: 能力：console:application:permission:export；系统应用 EADAF 不参与导出。
 */
router.get(
  '/:id/permissions/export',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:export'),
  PERMISSION_AUDIT('EXPORT', []),
  ApplicationPermissionController.exportPermissions,
);

/**
 * @swagger
 * /api/v1/applications/{id}/permissions/import/preview:
 *   post:
 *     tags: [Applications]
 *     summary: 预览单应用权限导入 [需要认证]
 *     description: "body `{file, mode?: 'merge'|'replace'}`；校验 code / appGrantable / 上限 / user_access，返回 diff 与用户访问影响，不写入。"
 */
router.post(
  '/:id/permissions/import/preview',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:import'),
  PERMISSION_AUDIT('IMPORT', ['mode']),
  ApplicationPermissionController.importPreview,
);

/**
 * @swagger
 * /api/v1/applications/{id}/permissions/import:
 *   post:
 *     tags: [Applications]
 *     summary: 导入单应用权限 [需要认证]
 *     description: "body `{file, mode?: 'merge'|'replace'}`；校验后事务写入并记录审计；业务 API 变更另需 console:application:user_access。"
 */
router.post(
  '/:id/permissions/import',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:permission:import'),
  PERMISSION_AUDIT('IMPORT', ['mode']),
  ApplicationPermissionController.importPermissions,
);

/**
 * @swagger
 * /api/v1/applications/{id}/organizations:
 *   get:
 *     tags: [Applications]
 *     summary: 获取应用组织范围 [需要认证]
 *     description: 返回直接绑定的组织列表（含状态 / 临时组 / 过期 / 生效数量）；能力：console:application:organization:read。
 *   post:
 *     tags: [Applications]
 *     summary: 绑定已有组织到应用 [需要认证]
 *     description: "body `{department_ids}`；幂等绑定；写入需 console:application:organization:manage + console:application:user_access。"
 */
router.get(
  '/:id/organizations',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:organization:read'),
  ApplicationOrganizationController.list,
);
router.post(
  '/:id/organizations',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:organization:manage'),
  ORGANIZATION_AUDIT('UPDATE', ['department_ids', 'departmentIds']),
  ApplicationOrganizationController.bind,
);

/**
 * @swagger
 * /api/v1/applications/{id}/organizations/create:
 *   post:
 *     tags: [Applications]
 *     summary: 新建组织并绑定到应用 [需要认证]
 *     description: "body `{name, parent_id?, description?, status?}`；复用 departments 表与 setApplications；受组织范围约束；写入需 organization:manage + user_access。"
 */
router.post(
  '/:id/organizations/create',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:organization:manage'),
  ORGANIZATION_AUDIT('CREATE', ['name', 'parent_id']),
  ApplicationOrganizationController.create,
);

/**
 * @swagger
 * /api/v1/applications/{id}/organizations/{department_id}:
 *   delete:
 *     tags: [Applications]
 *     summary: 解除应用组织绑定 [需要认证]
 *     description: 仅解除直接绑定，独立绑定的子组织不受影响；写入需 organization:manage + user_access。
 */
router.delete(
  '/:id/organizations/:department_id',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:organization:manage'),
  ORGANIZATION_AUDIT('DELETE', []),
  ApplicationOrganizationController.unbind,
);

/**
 * @swagger
 * /api/v1/applications/{id}:
 *   get:
 *     tags:
 *       - Applications
 *     summary: 获取应用详情 [需要认证]
 *     description: 根据ID获取应用详情
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: 应用ID
 *     responses:
 *       200:
 *         description: 获取成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: "获取成功"
 *                 data:
 *                   $ref: '#/components/schemas/Application'
 *       404:
 *         description: 应用不存在
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: 服务器错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/:id', auth, requireUserPrincipal, ApplicationController.getById);

/**
 * @swagger
 * /api/v1/applications/{id}:
 *   put:
 *     tags:
 *       - Applications
 *     summary: 更新应用 [需要认证]
 *     description: |
 *       按实际变更字段校验能力：基础信息 → console:application:edit（改 code 还需 R0）；
 *       api_connect_config/api_enabled → console:application:credential；sso_config/sso_enabled →
 *       console:application:sso（改 client_secret 另需 credential）；role_ids →
 *       console:application:role_binding；旧权限字段（builtin_api_scope/outbound_webhook_scope/
 *       api_data_scope）→ console:application:permission:update 并写入 application_permissions。
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: 应用ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *                 description: 应用全称
 *                 example: "人力资源管理系统"
 *               code:
 *                 type: string
 *                 description: 缩写简称
 *                 example: "hrms"
 *               logo_url:
 *                 type: string
 *                 description: 应用 Logo URL（可选）
 *                 example: "/images/EADAF-logo.png"
 *               status:
 *                 type: string
 *                 enum: [ACTIVE, DISABLED]
 *                 description: 应用状态
 *                 example: "ACTIVE"
 *               sso_enabled:
 *                 type: boolean
 *                 description: 是否启用SSO
 *                 example: true
 *               sso_config:
 *                 $ref: '#/components/schemas/SSOConfig'
 *               api_enabled:
 *                 type: boolean
 *                 description: 是否启用API服务
 *                 example: true
 *               api_connect_config:
 *                 $ref: '#/components/schemas/APIConnectConfig'
 *               api_data_scope:
 *                 $ref: '#/components/schemas/APIDataScope'
 *               builtin_api_scope:
 *                 type: object
 *                 description: '可访问内置API { permissionCodes: string[] }'
 *               outbound_webhook_scope:
 *                 type: object
 *                 description: '可关联的提交外部API { domainCodes: string[], webhookCodes: string[] }'
 *                 properties:
 *                   domainCodes:
 *                     type: array
 *                     items:
 *                       type: string
 *                   webhookCodes:
 *                     type: array
 *                     items:
 *                       type: string
 *               bizdata_scope_codes:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: 业务数据 Scope 编码列表（与 bizdata 实体 code 路径前缀对应）
 *               description:
 *                 type: string
 *                 description: 应用描述
 *                 example: "公司人力资源管理系统"
 *     responses:
 *       200:
 *         description: 更新成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: "更新成功"
 *                 data:
 *                   $ref: '#/components/schemas/Application'
 *       404:
 *         description: 应用不存在
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: 服务器错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.put(
  '/:id',
  auth,
  requireUserPrincipal,
  operationAudit({
    domain: 'application',
    operationType: 'UPDATE',
    resourceType: 'application',
    resourceId: applicationResourceId,
    summaryKeys: ['name', 'code', 'status', 'sso_enabled'],
  }),
  ApplicationController.update,
);

/**
 * @swagger
 * /api/v1/applications/{id}/delete-preview:
 *   get:
 *     tags:
 *       - Applications
 *     summary: 应用删除预览 [需要认证]
 *     description: |
 *       返回应用基本信息、按 bizdata_scope_codes / api_data_scope 命中的业务数据计数，
 *       以及归属该应用（来源应用）的 Bucket 清单与对象数量，供删除确认页展示。
 *       能力：console:application:delete；受应用范围 / appPermissionCeiling 约束。
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: 应用ID
 *     responses:
 *       200:
 *         description: 预览成功；data.cascade.counts 含 entities/apiServices/pipelines/metrics/materializations 等
 *       403:
 *         description: 系统内置应用不可删除
 *       404:
 *         description: 应用不存在
 */
router.get(
  '/:id/delete-preview',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:delete'),
  ApplicationController.deletePreview,
);

/**
 * @swagger
 * /api/v1/applications/{id}:
 *   delete:
 *     tags:
 *       - Applications
 *     summary: 删除应用 [需要认证]
 *     description: |
 *       物理删除指定应用（非软删，避免同 code tombstone 阻断再次导入）。
 *       默认同时按与导出相同的 scope 前缀规则级联删除数据模型、API、管道、指标、
 *       Webhook、Hook、枚举、Scope 文档、仅绑定本应用的专用 Skill 及其独占 Tool、物化元数据等；
 *       全局 Skill 与仍被其他 Skill 使用的 Tool 只解除绑定。可选删除物理物化表、以及归属 Bucket/文件。
 *       系统 Bucket 中仍归属该应用的文件记录不会删除，但会先摘掉 application_id，避免外键拦住删除。
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: 应用ID
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               deleteBizdata:
 *                 type: boolean
 *                 default: true
 *                 description: 是否按应用 scope 级联删除业务数据（实体/API/管道/指标/Webhook/Hook/专用 Skill 及其独占 Tool 等）
 *               dropPhysicalTables:
 *                 type: boolean
 *                 default: false
 *                 description: 级联删实体时是否同时 DROP 已物化的物理表/集合（需 deleteBizdata=true）
 *               deleteBuckets:
 *                 type: boolean
 *                 default: false
 *                 description: 是否同时删除来源应用归属的 Bucket 及其下文件
 *     responses:
 *       200:
 *         description: 删除成功；data 含 cascade 摘要，以及可选的 deletedBuckets / deletedObjects / skippedSystemBuckets
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: "删除成功"
 *       403:
 *         description: 系统内置应用不可删除
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: 应用不存在
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: 服务器错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.delete(
  '/:id',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:delete'),
  operationAudit({
    domain: 'application',
    operationType: 'DELETE',
    resourceType: 'application',
    resourceId: applicationResourceId,
  }),
  ApplicationController.delete,
);

/**
 * @swagger
 * /api/v1/applications/{id}/generate-secret:
 *   post:
 *     tags:
 *       - Applications
 *     summary: 生成应用统一密钥 [需要认证]
 *     description: 生成 app_secret 并同步写入 api_connect_config 与 sso_config.client_secret；成功时写入操作日志（UPDATE，密钥已脱敏）。能力：console:application:credential；受应用范围 / appPermissionCeiling 约束。
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: 应用ID
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: 无需传参，服务端随机生成统一密钥
 *     responses:
 *       200:
 *         description: 生成成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: "生成成功"
 *                 data:
 *                   type: object
 *                   properties:
 *                     app_secret:
 *                       type: string
 *                       description: 完整应用密钥（仅生成时返回一次；之后列表/详情只回显头尾掩码）
 *                       example: "a1b2c3d4e5f6g7h8i9j0..."
 *       400:
 *         description: 请求参数错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: 应用不存在
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: 服务器错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post(
  '/:id/generate-secret',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:credential'),
  operationAudit({
    domain: 'application',
    operationType: 'UPDATE',
    resourceType: 'application',
    resourceId: applicationResourceId,
  }),
  ApplicationController.generateSecret,
);

/**
 * @swagger
 * /api/v1/applications/{id}/top-level-skill:
 *   get:
 *     tags:
 *       - Applications
 *     summary: 获取应用顶层 Skill [需要认证]
 *     description: 获取应用的顶层 Skill 说明（Markdown，可选）
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: 应用ID
 *     responses:
 *       200:
 *         description: 获取成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: "success"
 *                 data:
 *                   type: object
 *                   properties:
 *                     applicationId:
 *                       type: string
 *                       format: uuid
 *                     applicationName:
 *                       type: string
 *                     contentMarkdown:
 *                       type: string
 *                     updatedAt:
 *                       type: string
 *                       format: date-time
 *       404:
 *         description: 应用不存在
 *   put:
 *     tags:
 *       - Applications
 *     summary: 更新应用顶层 Skill [需要认证]
 *     description: 保存或清空应用的顶层 Skill 说明（空字符串表示未配置）。能力：console:application:edit（受应用范围约束）。
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: 应用ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               contentMarkdown:
 *                 type: string
 *                 description: 顶层 Skill Markdown 内容，空字符串表示清空
 *     responses:
 *       200:
 *         description: 保存成功
 *       400:
 *         description: 请求参数错误
 *       404:
 *         description: 应用不存在
 */
router.get('/:id/top-level-skill', auth, requireUserPrincipal, ApplicationController.getTopLevelSkill);
router.put(
  '/:id/top-level-skill',
  auth,
  requireUserPrincipal,
  requireConsoleCapability('console:application:edit'),
  operationAudit({
    domain: 'application',
    operationType: 'UPDATE',
    resourceType: 'application',
    resourceId: applicationResourceId,
  }),
  ApplicationController.updateTopLevelSkill,
);

/**
 * @swagger
 * /api/v1/applications/token:
 *   post:
 *     tags:
 *       - Applications
 *     summary: 获取应用Token [需要认证]
 *     description: 根据应用ID和app_secret获取JWT Token，用于应用API认证
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - application_id
 *               - app_secret
 *             properties:
 *               application_id:
 *                 type: string
 *                 format: uuid
 *                 description: 应用ID
 *                 example: "550e8400-e29b-41d4-a716-446655440000"
 *               app_secret:
 *                 type: string
 *                 description: 应用密钥
 *                 example: "a1b2c3d4e5f6g7h8i9j0..."
 *     responses:
 *       200:
 *         description: 获取成功
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 code:
 *                   type: integer
 *                   example: 200
 *                 message:
 *                   type: string
 *                   example: "获取成功"
 *                 data:
 *                   type: object
 *                   properties:
 *                     token:
 *                       type: string
 *                       description: JWT Token
 *                       example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *       400:
 *         description: 请求参数错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: 认证失败
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: 应用不存在
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: 服务器错误
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post('/token', ApplicationController.getToken);

module.exports = router;
