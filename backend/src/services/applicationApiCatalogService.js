const {
  Application,
  BizdataApiService,
  BizdataApiServiceOperation,
  BizdataApiServicePermission,
  BizdataEntity,
  BizdataCollectionPipeline,
  BizdataCollectionPipelineApplication,
  IntegrationKey,
  OutboundWebhook,
  ApplicationPermission,
} = require('../models');
const { Op } = require('sequelize');
const { validate: isUuid } = require('uuid');
const logger = require('../utils/logger');
const apiServiceService = require('./apiService/apiServiceService');
const businessDataService = require('./businessData/businessDataService');
const { getBuiltinApiByCode, listBuiltinApis } = require('./builtinApi/catalog');
const { enrichBuiltinApiWithSwagger } = require('./builtinApi/swaggerDocs');

/** 系统内置应用 code：本系统拥有全部内置 API 访问权 */
const SYSTEM_APPLICATION_CODE = 'EADAF';
const { resolveEntityTableName } = require('./businessData/entityTableName');
const { getOperationMeta } = require('./apiService/operationCatalog');
const {
  buildMockParameters,
  getParameterSchema,
  getResponseDefinition,
  loadEnumMapForEntity,
} = require('./apiService/operationParameterSchemas');
const { readSavedRequestExample } = require('./apiService/requestExampleStore');
const {
  buildDomainTreeFromServices,
  attachApiServicesToDomainTree,
} = require('./apiService/apiServiceDomainUtils');
const { listEnabledForDocs: listEnabledExceptionResponses } = require('./apiService/exceptionResponseService');

const INGEST_AUTH_HINT = '使用业务系统 application_id + app_secret 换取 JWT，请求头 Authorization: Bearer {token}';
const INGEST_BODY_HINT = 'Content-Type: text/plain 或 application/octet-stream；二进制 body 在解析脚本中收到 hex 字符串';
const INGEST_BASE = '/api/v1/ingest';

const COLLECTION_INGEST_RESPONSE_INTERFACE = `/** 采集 API 成功响应外壳 */
interface CollectionIngestApiResponse {
  code: number;
  message: string;
  data: CollectionIngestResult;
}

/** data 字段：管道执行结果 */
interface CollectionIngestResult {
  runId: string;
  pipelineId: string;
  /** 管道 code */
  code: string;
  runType: 'ingest';
  /** 原始输入（text 或 hex） */
  inputRaw: string;
  /** 解析脚本输出，结构与「目标数据结构」一致 */
  parseOutput: Record<string, unknown>;
  /** 存储脚本返回值 */
  storeOutput: Record<string, unknown>;
  durationMs: number;
  rolledBack: boolean;
  status: 'success';
}`;

function buildCollectionIngestResponseExample(pipeline) {
  const sample = String(pipeline.sampleData || '').trim();
  const inputPreview = sample.length > 200 ? `${sample.slice(0, 200)}…` : sample;
  return {
    code: 200,
    message: '数据采集成功',
    data: {
      runId: '00000000-0000-4000-8000-000000000001',
      pipelineId: pipeline.id || '00000000-0000-4000-8000-000000000002',
      code: pipeline.code,
      runType: 'ingest',
      inputRaw: inputPreview || '<raw payload>',
      parseOutput: {},
      storeOutput: { ok: 1 },
      durationMs: 12,
      rolledBack: false,
      status: 'success',
    },
  };
}

function parseApiDataScope(scope) {
  if (!scope || typeof scope !== 'object') {
    return { domainCodes: [], serviceCodes: [] };
  }
  if (Array.isArray(scope.domainCodes) || Array.isArray(scope.serviceCodes)) {
    return {
      domainCodes: Array.isArray(scope.domainCodes) ? scope.domainCodes.map(String).filter(Boolean) : [],
      serviceCodes: Array.isArray(scope.serviceCodes) ? scope.serviceCodes.map(String).filter(Boolean) : [],
    };
  }
  const legacyCodes = Object.keys(scope).filter((key) => scope[key] != null && scope[key] !== false);
  return { domainCodes: legacyCodes.map(String), serviceCodes: [] };
}

/** 解析应用可访问内置 API 授权，返回清单 code 数组 */
function parseBuiltinApiScope(scope) {
  if (!scope || typeof scope !== 'object') return [];
  const codes = Array.isArray(scope.permissionCodes) ? scope.permissionCodes : [];
  return codes.map(String).filter(Boolean);
}

/** 把授权的内置 API code 映射为清单明细，供公开目录展示 */
function buildBuiltinApiCatalog(permissionCodes) {
  const apis = [];
  permissionCodes.forEach((code) => {
    const item = getBuiltinApiByCode(code);
    if (item) {
      apis.push(enrichBuiltinApiWithSwagger({
        code: item.code,
        domain: item.domain,
        label: item.label,
        routePath: item.routePath,
        httpMethods: item.httpMethods || [],
        actions: item.actions || [],
        description: item.description || '',
      }));
    }
  });
  return apis;
}

/** 按 code 的 `:` 分层构建 tree（内置 API / 采集 API 共用） */
function buildCodeTree(apis) {
  const root = { code: '', label: '', children: {} };
  apis.forEach((item) => {
    const segments = item.code.split(':');
    let node = root;
    segments.forEach((seg, idx) => {
      const isLeaf = idx === segments.length - 1;
      if (!node.children[seg]) {
        node.children[seg] = { code: seg, label: seg, children: {} };
      }
      node = node.children[seg];
      if (isLeaf) {
        node.label = item.label || item.name || seg;
        node.isLeaf = true;
        node.isApiNode = true;
        node.fullCode = item.code;
      } else if (!node.isLeaf) {
        node.isDomainNode = true;
      }
    });
  });

  function toNodes(mapNode, parentPath = '') {
    return Object.values(mapNode.children)
      .map((child) => {
        const code = parentPath ? `${parentPath}:${child.code}` : child.code;
        const treeNode = {
          code,
          name: child.label,
          isDomainNode: !child.isLeaf,
        };
        if (child.isLeaf) {
          treeNode.isApiNode = true;
        }
        if (!child.isLeaf && Object.keys(child.children).length) {
          treeNode.children = toNodes(child, code);
        }
        return treeNode;
      })
      .sort((a, b) => {
        if (Boolean(a.isApiNode) !== Boolean(b.isApiNode)) return a.isApiNode ? 1 : -1;
        return String(a.code).localeCompare(String(b.code));
      });
  }
  return toNodes(root);
}

/** @deprecated 使用 buildCodeTree */
function buildBuiltinApiTree(apis) {
  return buildCodeTree(apis);
}

function isCollectionPipelineAllowedForApp(pipeline, applicationId) {
  if (!pipeline.restrictSources) return true;
  const allowed = (pipeline.applicationIds || []).map(String);
  // 与运行时 audit 保持一致：配了来源限制但白名单为空 → 谁都提交不了，
  // 文档里也就不该再列出来（旧实现这里直接放行，等于"限制了却没生效"）。
  if (!allowed.length) return false;
  return allowed.includes(String(applicationId || ''));
}

function formatCollectionPipelineForCatalog(row) {
  const data = row.toJSON ? row.toJSON() : row;
  const routePath = data.route_path;
  const basePath = data.base_path || `${INGEST_BASE}/${routePath}`;
  const applicationIds = Array.isArray(data.applications)
    ? data.applications.map((a) => a.application_id)
    : [];
  const item = {
    id: data.id,
    code: data.code,
    label: data.name || data.code,
    name: data.name,
    description: data.description || '',
    protocolType: data.protocol_type,
    status: data.status,
    routePath,
    basePath,
    httpMethods: ['POST'],
    entityCode: data.entity_code || data.entity?.code || null,
    entityLabel: data.entity?.label || null,
    sampleData: data.sample_data || '',
    targetStructure: data.target_structure || '',
    restrictSources: Boolean(data.restrict_sources),
    applicationIds,
    authHint: INGEST_AUTH_HINT,
    bodyHint: INGEST_BODY_HINT,
    responseInterface: COLLECTION_INGEST_RESPONSE_INTERFACE,
    responseExample: null,
  };
  item.responseExample = buildCollectionIngestResponseExample(item);
  return item;
}

async function buildCollectionPipelineCatalog(applicationId, { isSystemApplication = false } = {}) {
  const rows = await BizdataCollectionPipeline.findAll({
    where: { status: { [Op.in]: ['published', 'draft'] } },
    include: [
      {
        model: BizdataCollectionPipelineApplication,
        as: 'applications',
        required: false,
        attributes: ['application_id'],
      },
      {
        model: BizdataEntity,
        as: 'entity',
        attributes: ['id', 'code', 'label'],
        required: false,
      },
    ],
    order: [['code', 'ASC']],
  });

  return rows
    .map(formatCollectionPipelineForCatalog)
    .filter((item) => (
      isSystemApplication || isCollectionPipelineAllowedForApp(item, applicationId)
    ));
}

function matchesApiDataScope(serviceCode, scope) {
  const code = String(serviceCode || '');
  if (!code) return false;
  const { domainCodes, serviceCodes } = parseApiDataScope(scope);
  if (!domainCodes.length && !serviceCodes.length) return false;
  if (serviceCodes.includes(code)) return true;
  return domainCodes.some((domain) => code === domain || code.startsWith(`${domain}:`));
}

/**
 * 公开文档业务 API 可见性（纯函数）：
 * - 新模型已生效（存在 application_permissions 行）→ 只按 BUSINESS_API 显式 code；
 * - 否则回退旧 api_data_scope（数据范围 / 兼容）。
 */
function isServiceVisibleInPublicCatalog(serviceCode, {
  useNewPermissions = false,
  businessCodes = null,
  apiDataScope = null,
} = {}) {
  if (useNewPermissions) {
    return Boolean(businessCodes && typeof businessCodes.has === 'function' && businessCodes.has(String(serviceCode || '')));
  }
  return matchesApiDataScope(serviceCode, apiDataScope);
}

/**
 * 公开文档 v3：应用权限（application_permissions）优先。
 *
 * - 非系统应用只要存在任一 application_permissions 行，即视为「新权限模型已生效」：
 *   业务 API / 平台接口 / 事件推送全部按对应 scope_type 的显式 code 过滤；
 * - 没有任何行的应用（迁移前 / 未配置）回退旧字段（api_data_scope / builtin_api_scope / outbound_webhook_scope），
 *   保证迁移前公开文档不中断；
 * - 系统应用 EADAF 继续短路为全部平台接口（业务 API 仍按旧数据域，保持既有行为）。
 */
async function loadPublicDocumentPermissionState(application, { isSystemApplication = false } = {}) {
  const empty = {
    hasExplicitPermissions: false,
    businessCodes: null,
    platformCodes: null,
    outboundCodes: null,
  };
  if (isSystemApplication) return empty;
  const applicationId = application?.application_id;
  if (!applicationId || !ApplicationPermission) return empty;
  try {
    const rows = await ApplicationPermission.findAll({
      where: { application_id: applicationId },
      attributes: ['scope_type', 'scope_code'],
      raw: true,
    });
    if (!rows.length) return empty;
    const codes = { BUSINESS_API: [], PLATFORM_API: [], OUTBOUND_WEBHOOK: [] };
    rows.forEach((row) => {
      const type = String(row.scope_type || '').toUpperCase();
      const code = String(row.scope_code || '').trim();
      if (codes[type] && code) codes[type].push(code);
    });
    return {
      hasExplicitPermissions: true,
      businessCodes: new Set(codes.BUSINESS_API),
      platformCodes: codes.PLATFORM_API,
      outboundCodes: codes.OUTBOUND_WEBHOOK,
    };
  } catch (error) {
    // 新表尚未迁移 / 读取失败：回退旧字段，避免公开文档整体报错
    logger.warn('读取应用权限表失败，公开文档回退旧字段', {
      applicationId,
      error: error.message,
    });
    return empty;
  }
}

/** 是否存在任何 BUSINESS_API 应用权限行（用于判断平台应用标注是否切换到新模型） */
async function hasAnyBusinessApiPermissionRows() {
  if (!ApplicationPermission) return false;
  try {
    const count = await ApplicationPermission.count({ where: { scope_type: 'BUSINESS_API' } });
    return count > 0;
  } catch {
    return false;
  }
}

/** 解析应用关联的提交外部 API 授权 */
function parseOutboundWebhookScope(scope) {
  if (!scope || typeof scope !== 'object') {
    return { domainCodes: [], webhookCodes: [] };
  }
  return {
    domainCodes: Array.isArray(scope.domainCodes) ? scope.domainCodes.map(String).filter(Boolean) : [],
    webhookCodes: Array.isArray(scope.webhookCodes) ? scope.webhookCodes.map(String).filter(Boolean) : [],
  };
}

function matchesOutboundWebhookScope(webhookCode, scope) {
  const code = String(webhookCode || '');
  if (!code) return false;
  const { domainCodes, webhookCodes } = parseOutboundWebhookScope(scope);
  if (!domainCodes.length && !webhookCodes.length) return false;
  if (webhookCodes.includes(code)) return true;
  return domainCodes.some((domain) => code === domain || code.startsWith(`${domain}:`));
}

/** 公开文档用：不含密钥与内部脚本密文 */
function formatOutboundWebhookForCatalog(row) {
  if (!row) return null;
  const data = row.toJSON ? row.toJSON() : row;
  return {
    id: data.id,
    code: data.code,
    name: data.name,
    description: data.description || null,
    status: data.status,
    triggerType: data.trigger_type,
    triggerApiServiceId: data.trigger_api_service_id,
    triggerApiServiceCode: data.trigger_api_service_code,
    // 出站携带的集成密钥（外部应用）——文档树里用名称做标签
    boundIntegrationKeyIds: Array.isArray(data.bound_integration_key_ids)
      ? data.bound_integration_key_ids.map(String)
      : [],
    targetUrl: data.target_url,
    httpMethod: data.http_method || 'POST',
    authType: data.auth_type || 'none',
    authSendMode: data.auth_send_mode || null,
    authKeyName: data.auth_key_name || null,
    authSecretSet: Boolean(data.auth_secret_enc),
    requestStructure: data.request_structure || null,
    requestExample: data.request_example || null,
    responseConfig: data.response_config || null,
    version: data.version,
    publishedAt: data.published_at,
  };
}

async function buildOutboundWebhookCatalog(scope) {
  const { domainCodes, webhookCodes } = parseOutboundWebhookScope(scope);
  if (!domainCodes.length && !webhookCodes.length) {
    return { outboundWebhooks: [], outboundWebhookTree: [] };
  }

  const rows = await OutboundWebhook.findAll({
    where: { status: { [Op.ne]: 'deleted' } },
    order: [['code', 'ASC']],
  });

  const outboundWebhooks = rows
    .filter((row) => matchesOutboundWebhookScope(row.code, scope))
    .map(formatOutboundWebhookForCatalog)
    .filter(Boolean);

  // 出站记录绑定的外部应用（集成密钥）→ 带上名称，文档树里与业务 API 用同款标签
  const boundKeyIds = [...new Set(
    outboundWebhooks.flatMap((item) => item.boundIntegrationKeyIds || []),
  )];
  const boundKeys = boundKeyIds.length
    ? await IntegrationKey.findAll({
      where: { key_id: { [Op.in]: boundKeyIds } },
      attributes: ['key_id', 'code', 'name'],
      raw: true,
    })
    : [];
  const boundKeyMap = new Map(boundKeys.map((key) => [String(key.key_id), key]));
  outboundWebhooks.forEach((item) => {
    item.boundExternalApplications = (item.boundIntegrationKeyIds || [])
      .map((id) => boundKeyMap.get(id))
      .filter(Boolean)
      .map((key) => ({ id: String(key.key_id), code: key.code, name: key.name }));
  });

  const tree = buildCatalogDomainTree(domainCodes, outboundWebhooks.map((w) => ({
    code: w.code,
    name: w.name || w.code,
  })));

  return { outboundWebhooks, outboundWebhookTree: tree };
}

async function enrichServiceTableName(service) {
  if (service?.tableName || !service?.entityId) return service;
  const entity = await businessDataService.getEntityById(service.entityId);
  if (!entity) return service;
  const tableName = resolveEntityTableName(entity.code, entity.table_name || entity.tableName);
  if (!tableName) return service;
  return { ...service, tableName };
}

function resolveMockParameters(service, operation, entity, securityConfig, enumMap = null) {
  const saved = readSavedRequestExample(securityConfig, operation);
  if (saved) {
    return saved;
  }
  return buildMockParameters(service, operation, entity, enumMap);
}

function buildOperationForCatalog(service, operationRow, entity, enumMap = null) {
  const meta = getOperationMeta(operationRow.operation);
  const { jsonSchema } = getParameterSchema(service, operationRow.operation, entity, enumMap);
  const mockParameters = resolveMockParameters(
    service,
    operationRow.operation,
    entity,
    service.securityConfig || {},
    enumMap,
  );
  const {
    responseInterface,
    responsesSchema,
    responseSchema,
    responseExample,
  } = getResponseDefinition(service, operationRow.operation, entity, mockParameters);
  return {
    operation: operationRow.operation,
    httpMethod: operationRow.httpMethod || meta?.httpMethod,
    routePattern: operationRow.routePattern || meta?.routePattern,
    parametersSchema: jsonSchema,
    mockParameters,
    requestExample: mockParameters,
    responseInterface,
    responsesSchema,
    responseSchema,
    responseExample,
    label: meta?.label || operationRow.operation,
    category: meta?.category,
  };
}

/**
 * 服务的「对外访问」授权：
 * - grant_type='application'     → 允许的 EADAF 平台应用（application_id）
 * - grant_type='integration_key' → 允许的第三方应用（集成密钥 key_id）
 * 返回 Map<serviceId, { applicationIds, integrationKeyIds }>。
 */
async function loadExternalGrants(serviceIds = [], { useNewApplicationPermissions = false } = {}) {
  const ids = (serviceIds || []).map(String).filter(Boolean);
  if (!ids.length) return new Map();
  const rows = await BizdataApiServicePermission.findAll({
    where: {
      api_service_id: { [Op.in]: ids },
      grant_type: { [Op.in]: ['application', 'integration_key'] },
    },
    attributes: ['api_service_id', 'grant_type', 'grant_id'],
  });
  const map = new Map();
  for (const row of rows) {
    const key = String(row.api_service_id);
    if (!map.has(key)) map.set(key, { applicationIds: [], integrationKeyIds: [] });
    const entry = map.get(key);
    if (!row.grant_id) continue;
    if (row.grant_type === 'integration_key') entry.integrationKeyIds.push(String(row.grant_id));
    else if (!useNewApplicationPermissions) entry.applicationIds.push(String(row.grant_id));
  }

  // 新模型：平台应用名单以 application_permissions(BUSINESS_API) 为准；
  // 第三方集成密钥仍保留旧 grant_type='integration_key'（不并入应用权限）。
  if (useNewApplicationPermissions && ApplicationPermission) {
    try {
      const services = await BizdataApiService.findAll({
        where: { id: { [Op.in]: ids } },
        attributes: ['id', 'code'],
        raw: true,
      });
      const codeById = new Map(services.map((service) => [String(service.id), String(service.code)]));
      const codes = [...new Set(services.map((service) => String(service.code)).filter(Boolean))];
      if (codes.length) {
        const permissionRows = await ApplicationPermission.findAll({
          where: { scope_type: 'BUSINESS_API', scope_code: { [Op.in]: codes } },
          attributes: ['scope_code', 'application_id'],
          raw: true,
        });
        const idByCode = new Map();
        for (const [id, code] of codeById.entries()) idByCode.set(code, id);
        for (const row of permissionRows) {
          const serviceId = idByCode.get(String(row.scope_code));
          if (!serviceId) continue;
          if (!map.has(serviceId)) map.set(serviceId, { applicationIds: [], integrationKeyIds: [] });
          const entry = map.get(serviceId);
          const appId = String(row.application_id || '');
          if (appId) entry.applicationIds.push(appId);
        }
      }
    } catch (error) {
      logger.warn('读取应用权限（BUSINESS_API）失败，平台应用标注回退旧 grant', { error: error.message });
      // 回退：把旧 grant_type='application' 补回，避免标注缺失
      for (const row of rows) {
        if (row.grant_type !== 'application' || !row.grant_id) continue;
        const key = String(row.api_service_id);
        if (!map.has(key)) map.set(key, { applicationIds: [], integrationKeyIds: [] });
        map.get(key).applicationIds.push(String(row.grant_id));
      }
    }
  }
  return map;
}

async function buildServiceForCatalog(serviceRow, entityCache, enumMapCache) {
  const service = apiServiceService.formatService(serviceRow, { includeOperations: true });
  if (!service) return null;

  const serviceForSchema = await enrichServiceTableName(service);
  let entity = null;
  let enumMap = null;
  if (serviceForSchema.entityId) {
    if (!entityCache.has(serviceForSchema.entityId)) {
      entityCache.set(
        serviceForSchema.entityId,
        await businessDataService.getEntityById(serviceForSchema.entityId),
      );
    }
    entity = entityCache.get(serviceForSchema.entityId);
  }
  const enumCacheKey = serviceForSchema.id || serviceForSchema.entityId || 'none';
  if (!enumMapCache.has(enumCacheKey)) {
    enumMapCache.set(
      enumCacheKey,
      await loadEnumMapForEntity(entity, serviceForSchema),
    );
  }
  enumMap = enumMapCache.get(enumCacheKey);

  const enabledOps = (serviceForSchema.operations || []).filter((op) => op.isEnabled !== false);
  return {
    id: serviceForSchema.id,
    code: serviceForSchema.code,
    name: serviceForSchema.name,
    description: serviceForSchema.description,
    tags: serviceForSchema.tags || [],
    status: serviceForSchema.status,
    routePath: serviceForSchema.routePath,
    basePath: serviceForSchema.basePath,
    transportProtocols: serviceForSchema.transportProtocols || ['http'],
    entityCode: serviceForSchema.entityCode,
    entityLabel: serviceForSchema.entity?.label,
    version: serviceForSchema.version,
    requestParameterInterface: serviceForSchema.requestParameterInterface || '',
    operations: enabledOps.map((op) => buildOperationForCatalog(serviceForSchema, op, entity, enumMap)),
  };
}

async function findApplicationByKey(applicationKey) {
  const key = String(applicationKey || '').trim();
  if (!key) return null;
  const where = isUuid(key) ? { application_id: key } : { code: key };
  return Application.findOne({ where });
}

function buildCatalogDomainTree(domainCodes, services) {
  const serviceItems = services.map((s) => ({ code: s.code, name: s.name || s.code }));
  const placeholderItems = domainCodes
    .filter(Boolean)
    .map((code) => ({ code: `${code}:__catalog_placeholder__`, name: code.split(':').pop() || code }));
  const domainTree = buildDomainTreeFromServices([...serviceItems, ...placeholderItems]);
  return attachApiServicesToDomainTree(domainTree, services);
}

async function getPublicApiCatalog(applicationKey) {
  const application = await findApplicationByKey(applicationKey);
  if (!application) {
    throw Object.assign(new Error('应用不存在'), { status: 404 });
  }
  if (!application.api_enabled) {
    throw Object.assign(new Error('该应用未启用 API'), { status: 400 });
  }

  // 权限 v3：存在 application_permissions 时以新表为准；迁移前无行则回退旧字段
  const isSystemApplication = application.code === SYSTEM_APPLICATION_CODE;
  const permissionState = await loadPublicDocumentPermissionState(application, { isSystemApplication });
  const useNewPermissions = permissionState.hasExplicitPermissions;
  const useNewApplicationPermissions = useNewPermissions || await hasAnyBusinessApiPermissionRows();

  const rows = await BizdataApiService.findAll({
    where: { status: { [Op.in]: ['published', 'draft'] } },
    include: [
      { model: BizdataApiServiceOperation, as: 'operations', required: false },
      { model: BizdataEntity, as: 'entity', attributes: ['id', 'code', 'label'], required: false },
    ],
    order: [
      ['code', 'ASC'],
      [{ model: BizdataApiServiceOperation, as: 'operations' }, 'sort_order', 'ASC'],
    ],
  });

  const scope = application.api_data_scope;
  const { domainCodes } = parseApiDataScope(scope);
  const entityCache = new Map();
  const enumMapCache = new Map();
  const scopedRows = rows.filter((row) => {
    const service = apiServiceService.formatService(row, { includeOperations: true });
    if (!service) return false;
    return isServiceVisibleInPublicCatalog(service.code, {
      useNewPermissions,
      businessCodes: permissionState.businessCodes,
      apiDataScope: scope,
    });
  });
  const services = (
    await Promise.all(scopedRows.map((row) => buildServiceForCatalog(row, entityCache, enumMapCache)))
  ).filter(Boolean);

  // 标注「已对外开放」的服务：入站接口要在业务 API 里可辨识，
  // 而不是另开一个「外部接口」分类（外部接口 = 出站推送，见 catalog.outboundWebhooks）。
  // 同时带上被授权对象的名字：
  // - 第三方应用（集成密钥）在 API 名称前用标签展示（截断 3 个字）；
  // - EADAF 平台应用在详情里列出，供调用方辨认。
  const externalGrants = await loadExternalGrants(services.map((service) => service.id), {
    useNewApplicationPermissions,
  });
  const grantedAppIds = [...new Set(
    [...externalGrants.values()].flatMap((entry) => entry.applicationIds),
  )];
  const grantedKeyIds = [...new Set(
    [...externalGrants.values()].flatMap((entry) => entry.integrationKeyIds),
  )];
  const [grantedApps, grantedKeys] = await Promise.all([
    grantedAppIds.length
      ? Application.findAll({
        where: { application_id: { [Op.in]: grantedAppIds } },
        attributes: ['application_id', 'code', 'name'],
        raw: true,
      })
      : [],
    grantedKeyIds.length
      ? IntegrationKey.findAll({
        where: { key_id: { [Op.in]: grantedKeyIds } },
        attributes: ['key_id', 'code', 'name', 'application_id'],
        raw: true,
      })
      : [],
  ]);
  const grantedAppMap = new Map(grantedApps.map((app) => [String(app.application_id), app]));
  const grantedKeyMap = new Map(grantedKeys.map((key) => [String(key.key_id), key]));
  services.forEach((service) => {
    const grant = externalGrants.get(String(service.id)) || { applicationIds: [], integrationKeyIds: [] };
    const applicationIds = grant.applicationIds;
    const integrationKeyIds = grant.integrationKeyIds;
    service.externalAccess = applicationIds.length > 0 || integrationKeyIds.length > 0;
    // 第三方应用（集成密钥）——文档页标签用
    service.integrationKeyIds = integrationKeyIds;
    service.externalApplicationIds = integrationKeyIds;
    service.externalApplications = integrationKeyIds
      .map((id) => grantedKeyMap.get(id))
      .filter(Boolean)
      .map((key) => ({
        id: String(key.key_id),
        code: key.code,
        name: key.name,
        applicationId: String(key.application_id || ''),
      }));
    // 允许的 EADAF 平台应用——详情页展示
    service.platformApplicationIds = applicationIds;
    service.platformApplications = applicationIds
      .map((id) => grantedAppMap.get(id))
      .filter(Boolean)
      .map((app) => ({ id: String(app.application_id), code: app.code, name: app.name }));
  });

  // 新模型下公开文档以应用权限为准，不再用旧数据域生成空占位域
  const tree = buildCatalogDomainTree(useNewPermissions ? [] : domainCodes, services);

  // 平台接口：系统内置应用拥有全部；其他应用新模型按 application_permissions(PLATFORM_API)，
  // 迁移前没有任何权限行时回退旧 builtin_api_scope。
  const builtinPermissionCodes = isSystemApplication
    ? listBuiltinApis().map((item) => item.code)
    : (useNewPermissions
      ? permissionState.platformCodes
      : parseBuiltinApiScope(application.builtin_api_scope));
  const builtinApis = buildBuiltinApiCatalog(builtinPermissionCodes);
  const builtinApiTree = buildCodeTree(builtinApis);

  // 该应用可调用的采集管道（draft/published；系统应用看全部，其他按来源白名单）
  const collectionApis = await buildCollectionPipelineCatalog(application.application_id, {
    isSystemApplication,
  });
  const collectionApiTree = buildCodeTree(collectionApis);

  // 全局共享的异常响应模板（用于 API 文档页与 apis.json 展示）
  const exceptionResponses = await listEnabledExceptionResponses();

  // 关联提交外部 API（仅公开文档页展示，不进入 apis.json / OpenAPI）：
  // 新模型按 OUTBOUND_WEBHOOK 显式 code；迁移前回退旧 outbound_webhook_scope。
  const outboundWebhookScope = useNewPermissions
    ? { domainCodes: [], webhookCodes: permissionState.outboundCodes }
    : application.outbound_webhook_scope;
  const { outboundWebhooks, outboundWebhookTree } = await buildOutboundWebhookCatalog(
    outboundWebhookScope,
  );

  return {
    application: {
      application_id: application.application_id,
      name: application.name,
      code: application.code,
      description: application.description,
      logo_url: application.logo_url,
    },
    tree,
    services,
    builtinApis,
    builtinApiTree,
    collectionApis,
    collectionApiTree,
    outboundWebhooks,
    outboundWebhookTree,
    exceptionResponses,
    permissionSource: useNewPermissions ? 'application_permissions' : 'legacy',
    generatedAt: new Date().toISOString(),
  };
}

module.exports = {
  getPublicApiCatalog,
  findApplicationByKey,
  matchesApiDataScope,
  isServiceVisibleInPublicCatalog,
  parseApiDataScope,
  isCollectionPipelineAllowedForApp,
};
