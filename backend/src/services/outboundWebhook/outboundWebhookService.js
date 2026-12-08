const { Op } = require('sequelize');
const { OutboundWebhook, OutboundWebhookRun } = require('../../models');
const { executeTransformScript, buildWebhookScriptContext } = require('./outboundScriptRuntime');
const { requestJson, ALLOWED_METHODS } = require('./outboundHttpClient');
const { evaluateResponse } = require('./outboundResponseRules');
const {
  normalizeKeyAuthMode,
  normalizeKeyHeaderName,
  normalizeBoundApplicationIds,
  isInsecureUrl,
  applyIntegrationKeyAuth,
} = require('./outboundIntegrationKeyAuth');
const { encryptApiKey, decryptApiKey } = require('../../utils/encryption');
const logger = require('../../utils/logger');

const AUTH_TYPES = new Set(['none', 'bearer', 'api_key']);
const AUTH_SEND_MODES = new Set(['header', 'query']);

function normalizeHttpMethod(method) {
  const m = String(method || 'POST').toUpperCase();
  return ALLOWED_METHODS.has(m) ? m : 'POST';
}

function normalizeAuthType(type) {
  const t = String(type || 'none').toLowerCase();
  return AUTH_TYPES.has(t) ? t : 'none';
}

function normalizeAuthSendMode(mode) {
  if (mode == null || mode === '') return null;
  const m = String(mode).toLowerCase();
  return AUTH_SEND_MODES.has(m) ? m : 'header';
}

function normalizeResponseConfig(cfg) {
  if (cfg == null) return null;
  if (typeof cfg === 'string') {
    try {
      return JSON.parse(cfg);
    } catch {
      return null;
    }
  }
  if (typeof cfg !== 'object') return null;
  return cfg;
}

function maskSecret(enc) {
  if (!enc) return null;
  try {
    const plain = decryptApiKey(enc);
    if (!plain) return '****';
    if (plain.length <= 4) return '****';
    return `${'*'.repeat(Math.min(8, plain.length - 4))}${plain.slice(-4)}`;
  } catch {
    return '****';
  }
}

/* ========== 格式化 ========== */

function formatWebhook(row) {
  if (!row) return null;
  const data = row.toJSON ? row.toJSON() : row;
  const authType = normalizeAuthType(data.auth_type);
  return {
    id: data.id,
    code: data.code,
    name: data.name,
    description: data.description,
    status: data.status,
    triggerType: data.trigger_type,
    triggerApiServiceId: data.trigger_api_service_id,
    triggerApiServiceCode: data.trigger_api_service_code,
    targetUrl: data.target_url,
    httpMethod: normalizeHttpMethod(data.http_method),
    authType,
    authSendMode: data.auth_send_mode || null,
    authKeyName: data.auth_key_name || null,
    authSecretSet: Boolean(data.auth_secret_enc),
    authSecretMasked: maskSecret(data.auth_secret_enc),
    requestStructure: data.request_structure,
    requestExample: data.request_example,
    transformScript: data.transform_script,
    mockData: data.mock_data,
    responseConfig: data.response_config || null,
    // 出站携带我方集成密钥：绑定的外部应用（集成密钥）决定用哪把密钥
    boundApplicationIds: normalizeBoundApplicationIds(data.bound_application_ids),
    boundIntegrationKeyIds: normalizeBoundApplicationIds(data.bound_integration_key_ids),
    keyHeaderName: data.key_header_name || 'X-API-Key',
    keyAuthMode: normalizeKeyAuthMode(data.key_auth_mode),
    // 非 HTTPS 只警告不拦截：仅用于前端提示与运行记录标记
    insecureUrl: isInsecureUrl(data.target_url),
    version: data.version,
    publishedAt: data.published_at,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

/**
 * 根据 webhook 行构建外呼鉴权 headers / query
 */
function buildAuthOptions(row) {
  const authType = normalizeAuthType(row.auth_type);
  const headers = {};
  const query = {};
  if (authType === 'none' || !row.auth_secret_enc) {
    return { headers, query };
  }

  let secret;
  try {
    secret = decryptApiKey(row.auth_secret_enc);
  } catch (err) {
    throw Object.assign(new Error(`鉴权密钥解密失败: ${err.message}`), { status: 500 });
  }
  if (!secret) return { headers, query };

  if (authType === 'bearer') {
    const keyName = row.auth_key_name || 'Authorization';
    const value = secret.startsWith('Bearer ') ? secret : `Bearer ${secret}`;
    headers[keyName] = value;
    return { headers, query };
  }

  if (authType === 'api_key') {
    const sendMode = normalizeAuthSendMode(row.auth_send_mode) || 'header';
    const keyName = row.auth_key_name || (sendMode === 'query' ? 'api_key' : 'X-API-Key');
    if (sendMode === 'query') {
      query[keyName] = secret;
    } else {
      headers[keyName] = secret;
    }
  }

  return { headers, query };
}

/**
 * 绑定外部应用（集成密钥）决定「用哪把密钥」。多选时 header 只能带一个值，先定序：
 * 触发来源应用名下的密钥优先（按 api_data_scope 反查），其余按绑定顺序。
 * @returns {{keyId: string, applicationId: string|null, secret: string, key: object}|{missing: true, ordered: string[]}|null}
 */
async function resolveDispatchIntegrationKey(row) {
  const bound = normalizeBoundApplicationIds(row.bound_integration_key_ids);
  if (!bound.length) return null;

  const triggerApplicationIds = await resolveTriggerApplicationIds(row.trigger_api_service_code);
  const integrationKeyService = require('../system/integrationKeyService');
  const resolvedList = [];
  for (const keyId of bound) {
    const resolved = await integrationKeyService.resolveKeyById(keyId);
    if (resolved?.secret) {
      resolvedList.push({ keyId, secret: resolved.secret, key: resolved.key });
    }
  }
  if (!resolvedList.length) return { missing: true, ordered: bound };

  const preferred = resolvedList.find((item) => {
    const appId = item.key?.applicationId ? String(item.key.applicationId) : '';
    return appId && triggerApplicationIds.includes(appId);
  });
  const chosen = preferred || resolvedList[0];
  return {
    keyId: chosen.keyId,
    applicationId: chosen.key?.applicationId ? String(chosen.key.applicationId) : null,
    secret: chosen.secret,
    key: chosen.key,
  };
}

/**
 * 触发这条推送的业务 API 属于哪些应用（按应用的 api_data_scope 匹配服务 code）。
 * 用于「绑定多应用时优先用触发来源那把密钥」。
 */
async function resolveTriggerApplicationIds(serviceCode) {
  if (!serviceCode) return [];
  try {
    const { Application } = require('../../models');
    const { matchesApiDataScope } = require('../applicationApiCatalogService');
    const applications = await Application.findAll({
      where: { status: 'ACTIVE' },
      attributes: ['application_id', 'api_data_scope'],
    });
    return applications
      .filter((application) => {
        try {
          return matchesApiDataScope(serviceCode, application.api_data_scope);
        } catch {
          return false;
        }
      })
      .map((application) => String(application.application_id));
  } catch (error) {
    logger.warn('反查触发应用失败，退回绑定顺序', { message: error.message });
    return [];
  }
}

/**
 * 构造即将发出的 HTTP 请求（不发网络）。
 * 「发起测试」与真实推送共用这一段，保证测试看到的请求就是会发出去的请求。
 * 绑定了外部应用但取不到可用集成密钥时不抛错，而是带 keyMissing 标记返回，便于测试页展示"缺哪一步"。
 * @returns {{method,url,headers,query,keyId,keyApplicationId,keyApplied,keyMissing,skippedReason}}
 */
async function buildOutboundRequest(row, transformedBody) {
  const { headers, query } = buildAuthOptions(row);
  const keyResolution = await resolveDispatchIntegrationKey(row);

  if (keyResolution?.missing) {
    return {
      method: normalizeHttpMethod(row.http_method),
      url: row.target_url,
      headers,
      query,
      body: transformedBody,
      keyId: null,
      keyApplicationId: null,
      keyApplied: false,
      keyMissing: true,
      keySkippedReason: 'no_integration_key',
      orderedApplications: keyResolution.ordered,
    };
  }

  const authApplied = keyResolution
    ? applyIntegrationKeyAuth({
      mode: row.key_auth_mode,
      headerName: row.key_header_name,
      secret: keyResolution.secret,
      headers,
    })
    : { headers, applied: false };

  if (keyResolution && !authApplied.applied) {
    logger.warn('集成密钥未写入请求头（同名头已被占用）', {
      webhookCode: row.code,
      reason: authApplied.skippedReason,
    });
  }

  return {
    method: normalizeHttpMethod(row.http_method),
    url: row.target_url,
    headers: authApplied.headers,
    query,
    body: transformedBody,
    keyId: keyResolution?.keyId || null,
    keyApplicationId: keyResolution?.applicationId || null,
    keyApplied: Boolean(authApplied.applied),
    keyMissing: false,
    keySkippedReason: authApplied.skippedReason || null,
  };
}

async function dispatchOutbound(row, transformedBody) {
  const request = await buildOutboundRequest(row, transformedBody);

  if (request.keyMissing) {
    const message = '绑定应用无可用集成密钥，已跳过发送';
    logger.warn(message, { webhookCode: row.code, ordered: request.orderedApplications });
    return {
      resp: { ok: false, status: 0, body: null, error: message },
      status: 'failed',
      errorMessage: message,
      keyId: null,
      keyApplicationId: null,
      keyApplied: false,
      evaluation: { ok: false, matchedRules: [], httpFailed: true, errorMessage: message },
    };
  }

  const resp = await requestJson(request.url, request.body, {
    method: request.method,
    headers: request.headers,
    query: request.query,
  });

  const evaluation = evaluateResponse({
    httpStatus: resp.status,
    responseBody: resp.body,
    responseConfig: row.response_config,
  });

  // 网络层错误优先
  if (resp.error && !resp.status) {
    return {
      resp,
      status: 'failed',
      errorMessage: resp.error,
      keyId: request.keyId,
      keyApplicationId: request.keyApplicationId,
      keyApplied: request.keyApplied,
      evaluation: {
        ok: false,
        matchedRules: [],
        httpFailed: true,
        errorMessage: resp.error,
      },
    };
  }

  return {
    resp,
    status: evaluation.ok ? 'success' : 'failed',
    errorMessage: evaluation.ok ? null : (evaluation.errorMessage || resp.error || null),
    keyId: request.keyId,
    keyApplicationId: request.keyApplicationId,
    keyApplied: request.keyApplied,
    evaluation,
  };
}

function applyAuthSecretUpdate(updates, body) {
  // authSecret 未传或空字符串：保留原密钥；有非空值才覆盖加密
  // 清除密钥：将 authType 设为 none（见下方）
  if (body.authSecret === undefined && body.auth_secret === undefined) return;
  const secret = body.authSecret !== undefined ? body.authSecret : body.auth_secret;
  if (typeof secret === 'string' && secret.length > 0) {
    updates.auth_secret_enc = encryptApiKey(secret);
  }
}

function pickWritableFields(body) {
  const updates = {};
  const fieldMap = {
    name: 'name',
    description: 'description',
    targetUrl: 'target_url',
    httpMethod: 'http_method',
    authType: 'auth_type',
    authSendMode: 'auth_send_mode',
    authKeyName: 'auth_key_name',
    requestStructure: 'request_structure',
    requestExample: 'request_example',
    transformScript: 'transform_script',
    mockData: 'mock_data',
    triggerApiServiceId: 'trigger_api_service_id',
    triggerApiServiceCode: 'trigger_api_service_code',
  };

  Object.keys(fieldMap).forEach((f) => {
    if (body[f] !== undefined) {
      let val = body[f];
      if (f === 'httpMethod') val = normalizeHttpMethod(val);
      if (f === 'authType') val = normalizeAuthType(val);
      if (f === 'authSendMode') val = normalizeAuthSendMode(val);
      updates[fieldMap[f]] = val;
    }
  });

  if (body.responseConfig !== undefined) {
    updates.response_config = normalizeResponseConfig(body.responseConfig);
  }
  if (body.boundApplicationIds !== undefined || body.bound_application_ids !== undefined) {
    updates.bound_application_ids = normalizeBoundApplicationIds(
      body.boundApplicationIds !== undefined ? body.boundApplicationIds : body.bound_application_ids,
    );
  }
  if (body.boundIntegrationKeyIds !== undefined || body.bound_integration_key_ids !== undefined) {
    updates.bound_integration_key_ids = normalizeBoundApplicationIds(
      body.boundIntegrationKeyIds !== undefined
        ? body.boundIntegrationKeyIds
        : body.bound_integration_key_ids,
    );
  }
  if (body.keyHeaderName !== undefined) {
    updates.key_header_name = normalizeKeyHeaderName(body.keyHeaderName);
  }
  if (body.keyAuthMode !== undefined) {
    updates.key_auth_mode = normalizeKeyAuthMode(body.keyAuthMode);
  }

  applyAuthSecretUpdate(updates, body);

  // 鉴权关闭时清除密钥与发送配置
  if (updates.auth_type === 'none') {
    updates.auth_secret_enc = null;
    updates.auth_send_mode = null;
    updates.auth_key_name = null;
  }

  return updates;
}

/* ========== CRUD ========== */

async function listWebhooks({ codePrefix, status, page = 1, size = 100 } = {}) {
  const where = { status: { [Op.ne]: 'deleted' } };
  if (codePrefix) where.code = { [Op.iLike]: `${codePrefix}%` };
  if (status && status !== 'ALL') where.status = status;

  const { count, rows } = await OutboundWebhook.findAndCountAll({
    where,
    offset: (page - 1) * size,
    limit: size === -1 ? undefined : size,
    order: [['created_at', 'DESC']],
  });
  return { total: count, items: rows.map(formatWebhook), page, size };
}

async function getWebhookById(id, { includeRuns = false } = {}) {
  const include = [];
  if (includeRuns) {
    include.push({
      model: OutboundWebhookRun,
      as: 'runs',
      separate: true,
      limit: 10,
      order: [['created_at', 'DESC']],
    });
  }
  return OutboundWebhook.findByPk(id, { include });
}

async function createWebhook(body) {
  const { code, name, targetUrl } = body;

  if (!code || !name || !targetUrl) {
    throw Object.assign(new Error('code、name、targetUrl 为必填项'), { status: 400 });
  }

  const existing = await OutboundWebhook.findOne({ where: { code } });
  if (existing) {
    throw Object.assign(new Error('code 已存在'), { status: 409 });
  }

  const writable = pickWritableFields(body);
  const row = await OutboundWebhook.create({
    code,
    name,
    description: body.description || null,
    status: 'draft',
    trigger_type: 'api_hook',
    trigger_api_service_id: body.triggerApiServiceId || null,
    trigger_api_service_code: body.triggerApiServiceCode || null,
    target_url: targetUrl,
    http_method: normalizeHttpMethod(body.httpMethod),
    auth_type: normalizeAuthType(body.authType),
    auth_send_mode: normalizeAuthSendMode(body.authSendMode),
    auth_key_name: body.authKeyName || null,
    request_structure: body.requestStructure || null,
    request_example: body.requestExample || null,
    transform_script: body.transformScript || null,
    mock_data: body.mockData || null,
    response_config: normalizeResponseConfig(body.responseConfig),
    ...writable,
  });
  return formatWebhook(row);
}

async function updateWebhook(id, body) {
  const row = await OutboundWebhook.findByPk(id);
  if (!row) {
    throw Object.assign(new Error('Webhook 不存在'), { status: 404 });
  }

  const updates = pickWritableFields(body);
  if (Object.keys(updates).length) {
    await row.update(updates);
  }
  return formatWebhook(row);
}

async function setWebhookStatus(id, status) {
  const row = await OutboundWebhook.findByPk(id);
  if (!row) {
    throw Object.assign(new Error('Webhook 不存在'), { status: 404 });
  }
  if (status === 'published') {
    if (!row.target_url) {
      throw Object.assign(new Error('发布前须填写目标 URL'), { status: 400 });
    }
    if (!row.trigger_api_service_id) {
      throw Object.assign(new Error('发布前须绑定触发业务 API'), { status: 400 });
    }
    if (!row.transform_script) {
      throw Object.assign(new Error('发布前须编写处置脚本'), { status: 400 });
    }
    row.version = (row.version || 0) + 1;
    row.published_at = new Date();
  }
  row.status = status;
  await row.save();
  return formatWebhook(row);
}

async function deleteWebhook(id) {
  return setWebhookStatus(id, 'deleted');
}

/* ========== 测试 ========== */

async function getTestProfile(id) {
  const row = await getWebhookById(id);
  if (!row) {
    throw Object.assign(new Error('Webhook 不存在'), { status: 404 });
  }
  const w = formatWebhook(row);
  return {
    ...w,
    hint: '两步验证：①「发起测试」只构造请求（跑处置脚本 + 拼鉴权头），确认请求正确；②「推送测试」真实外呼，只要请求发出即算成功，对方响应另行展示。',
  };
}

const SENSITIVE_KEY_PATTERN = /authorization|api[-_]?key|token|secret|cookie/i;

/** 预览时脱敏：请求头/query 里像是凭据的值只留头尾 */
function maskSensitiveMap(map = {}) {
  const out = {};
  for (const [key, value] of Object.entries(map || {})) {
    out[key] = SENSITIVE_KEY_PATTERN.test(key) && value ? maskSecretText(String(value)) : value;
  }
  return out;
}

function maskSecretText(text) {
  if (!text) return text;
  if (text.length <= 8) return '******';
  return `${text.slice(0, 6)}…${text.slice(-4)}`;
}

function resolveMockInput(row, mockData) {
  const rawMock = mockData || row.mock_data || '{}';
  try {
    return typeof rawMock === 'string' ? JSON.parse(rawMock) : rawMock;
  } catch {
    return rawMock;
  }
}

/**
 * 发起测试（只构造请求，不发网络）。
 *
 * 用途：先确认「触发 → 处置脚本 → 请求」这一段是否正确，再决定要不要真打外部接口。
 * 通过标准：脚本能跑通、产出非空 body、目标地址可用、密钥能取到（绑了应用时）。
 */
async function previewWebhookRequest(id, { mockData } = {}) {
  const row = await getWebhookById(id);
  if (!row) throw Object.assign(new Error('Webhook 不存在'), { status: 404 });

  const start = Date.now();
  let status = 'success';
  let errorMessage = null;
  let transformedBody = null;
  let request = null;
  const warnings = [];

  try {
    const inputData = resolveMockInput(row, mockData);

    if (row.transform_script) {
      const ctx = buildWebhookScriptContext({ webhook: row });
      transformedBody = await executeTransformScript(row.transform_script, inputData, ctx);
    } else {
      transformedBody = inputData;
      warnings.push('未配置处置脚本，将原样发送触发数据');
    }

    if (transformedBody === null || transformedBody === undefined) {
      throw Object.assign(new Error('处置脚本没有返回内容，无法构造请求'), { status: 400 });
    }

    const built = await buildOutboundRequest(row, transformedBody);
    request = {
      method: built.method,
      url: built.url,
      headers: maskSensitiveMap(built.headers),
      query: maskSensitiveMap(built.query),
      body: built.body,
      keyApplied: built.keyApplied,
      keyId: built.keyId || null,
      keyApplicationId: built.keyApplicationId,
    };
    if (built.keyMissing) {
      // 请求本身能拼出来，但缺凭据 → 推送一定会被跳过，测试判失败并明确指出
      status = 'failed';
      errorMessage = '绑定应用无可用集成密钥：请先为该应用签发集成密钥，或解除绑定应用';
      warnings.push(errorMessage);
    } else if (built.keySkippedReason) {
      warnings.push(`集成密钥未写入请求头（${built.keySkippedReason}）`);
    }
    if (!built.url) {
      throw Object.assign(new Error('未配置目标地址'), { status: 400 });
    }
  } catch (error) {
    status = 'failed';
    errorMessage = error.message;
  }

  const durationMs = Date.now() - start;
  const run = await OutboundWebhookRun.create({
    webhook_id: id,
    run_type: 'preview',
    trigger_data: resolveMockInput(row, mockData),
    transformed_body: transformedBody,
    status,
    error_message: errorMessage,
    duration_ms: durationMs,
    insecure: isInsecureUrl(row.target_url),
  });

  return {
    runId: run.id,
    webhookId: id,
    runType: 'preview',
    ok: status === 'success',
    status,
    errorMessage,
    durationMs,
    request,
    transformedBody,
    warnings,
  };
}

async function testWebhook(id, { mockData } = {}) {
  const row = await getWebhookById(id);
  if (!row) {
    throw Object.assign(new Error('Webhook 不存在'), { status: 404 });
  }

  const start = Date.now();
  let status = 'success';
  let errorMessage = null;
  let transformedBody = null;
  let respStatus = null;
  let respBody = null;
  let evaluation = null;
  let responseMatched = null;

  try {
    const rawMock = mockData || row.mock_data || '{}';
    let inputData;
    try {
      inputData = typeof rawMock === 'string' ? JSON.parse(rawMock) : rawMock;
    } catch {
      inputData = rawMock;
    }

    if (row.transform_script) {
      const ctx = buildWebhookScriptContext({ webhook: row });
      transformedBody = await executeTransformScript(row.transform_script, inputData, ctx);
    } else {
      transformedBody = inputData;
    }

    const dispatched = await dispatchOutbound(row, transformedBody);
    respStatus = dispatched.resp.status;
    respBody = dispatched.resp.body;
    evaluation = dispatched.evaluation;

    // 推送测试只看「请求有没有发出去」：拿到任何 HTTP 状态即视为推送成功。
    // 对方的响应是否合规属于第二步（responseMatched 单独回传，不参与测试成败）。
    const delivered = Number(respStatus) > 0;
    status = delivered ? 'success' : 'failed';
    errorMessage = delivered ? null : (dispatched.errorMessage || dispatched.resp?.error || '请求未发出');
    responseMatched = Boolean(evaluation?.ok);
  } catch (err) {
    status = 'failed';
    errorMessage = err.message;
  }

  const durationMs = Date.now() - start;

  const run = await OutboundWebhookRun.create({
    webhook_id: id,
    run_type: 'test',
    trigger_data: typeof mockData === 'string'
      ? (() => { try { return JSON.parse(mockData); } catch { return mockData; } })()
      : mockData,
    transformed_body: transformedBody,
    response_status: respStatus,
    response_body: respBody,
    status,
    error_message: errorMessage,
    duration_ms: durationMs,
    insecure: isInsecureUrl(row.target_url),
  });

  return {
    runId: run.id,
    webhookId: id,
    runType: 'test',
    transformedBody,
    responseStatus: respStatus,
    responseBody: respBody,
    /** 推送是否成功：拿到任何 HTTP 状态即 true（不看响应内容） */
    delivered: status === 'success',
    /** 响应是否符合契约（第二步的事，不影响测试成败） */
    responseMatched,
    status,
    errorMessage,
    durationMs,
    evaluation,
  };
}

/* ========== 触发（被业务 API Hook 调用） ========== */

/**
 * 业务 API 成功后触发：查找绑定的 webhook，运行处置脚本，调用外部 API。
 * 同步触发但用 catch 吞错，不影响业务 API 主流程。
 */
async function triggerByApiService(apiServiceId, apiServiceResult) {
  const webhooks = await OutboundWebhook.findAll({
    where: {
      trigger_api_service_id: apiServiceId,
      status: 'published',
    },
  });

  if (!webhooks.length) return;

  for (const webhook of webhooks) {
    const start = Date.now();
    let status = 'success';
    let errorMessage = null;
    let transformedBody = null;
    let respStatus = null;
    let respBody = null;

    try {
      if (webhook.transform_script) {
        const ctx = buildWebhookScriptContext({ webhook });
        transformedBody = await executeTransformScript(
          webhook.transform_script,
          apiServiceResult,
          ctx,
        );
      } else {
        transformedBody = apiServiceResult;
      }

      const dispatched = await dispatchOutbound(webhook, transformedBody);
      respStatus = dispatched.resp.status;
      respBody = dispatched.resp.body;
      status = dispatched.status;
      errorMessage = dispatched.errorMessage;
    } catch (err) {
      status = 'failed';
      errorMessage = err.message;
    }

    const durationMs = Date.now() - start;
    await OutboundWebhookRun.create({
      webhook_id: webhook.id,
      run_type: 'trigger',
      trigger_data: apiServiceResult,
      transformed_body: transformedBody,
      response_status: respStatus,
      response_body: respBody,
      status,
      error_message: errorMessage,
      duration_ms: durationMs,
      insecure: isInsecureUrl(webhook.target_url),
    });

    if (status === 'failed') {
      logger.warn('外部 API 提交失败（不影响业务 API）', {
        webhookCode: webhook.code,
        error: errorMessage,
      });
    }
  }
}

/* ========== Run 历史 ========== */

async function listRuns(id, { page = 1, size = 20 } = {}) {
  const { count, rows } = await OutboundWebhookRun.findAndCountAll({
    where: { webhook_id: id },
    offset: (page - 1) * size,
    limit: size,
    order: [['created_at', 'DESC']],
  });
  return {
    total: count,
    items: rows.map((r) => ({
      id: r.id,
      webhookId: r.webhook_id,
      runType: r.run_type,
      triggerData: r.trigger_data,
      transformedBody: r.transformed_body,
      responseStatus: r.response_status,
      responseBody: r.response_body,
      status: r.status,
      errorMessage: r.error_message,
      durationMs: r.duration_ms,
      insecure: Boolean(r.insecure),
      createdAt: r.created_at,
    })),
    page,
    size,
  };
}

module.exports = {
  formatWebhook,
  listWebhooks,
  getWebhookById,
  createWebhook,
  updateWebhook,
  setWebhookStatus,
  deleteWebhook,
  getTestProfile,
  previewWebhookRequest,
  testWebhook,
  triggerByApiService,
  listRuns,
  evaluateResponse,
  buildAuthOptions,
};
