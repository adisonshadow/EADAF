const { Op } = require('sequelize');
const { ApplicationExternalApi, Application } = require('../models');

/**
 * 应用外部接口登记：平台无法自动发现的接口（例如 BFF 的集成接口）由管理员在这里登记，
 * 之后进入应用 API 文档的「外部接口」Tab 与 apis.json。
 *
 * 校验放在保存时做（路径/方法/地址），避免把脏数据写进文档。
 */

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const AUTH_TYPES = ['integration_key', 'bearer', 'none'];
const STATUSES = ['enabled', 'disabled'];

function httpError(message, status = 400, errorCode = null) {
  const error = new Error(message);
  error.status = status;
  if (errorCode) error.error_code = errorCode;
  return error;
}

function normalizeMethod(input) {
  const method = String(input || 'GET').trim().toUpperCase();
  if (!METHODS.includes(method)) {
    throw httpError(`请求方法只支持 ${METHODS.join(' / ')}`);
  }
  return method;
}

/**
 * 路径归一：必须以 / 开头；允许 `:id` 或 `{id}` 两种写法，统一存 `{id}`；
 * 不允许空格、query、hash（这些不属于 path）。
 */
function normalizePath(input) {
  let path = String(input || '').trim();
  if (!path) throw httpError('请填写接口路径');
  if (!path.startsWith('/')) path = `/${path}`;
  if (/[?#\s]/.test(path)) throw httpError('接口路径不能包含空格、? 或 #');
  path = path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
  const open = (path.match(/\{/g) || []).length;
  const close = (path.match(/\}/g) || []).length;
  if (open !== close) throw httpError('路径参数的大括号不配对');
  if (path.length > 512) throw httpError('接口路径过长');
  return path;
}

function normalizeBaseUrl(input) {
  const raw = String(input || '').trim().replace(/\/+$/, '');
  if (!raw) throw httpError('请填写服务地址');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw httpError('服务地址不是合法 URL，例如 https://api.example.com');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw httpError('服务地址只支持 http / https');
  }
  if (raw.length > 512) throw httpError('服务地址过长');
  return url.toString().replace(/\/+$/, '');
}

function normalizeAuthType(input) {
  const value = String(input || 'integration_key').trim();
  if (!AUTH_TYPES.includes(value)) {
    throw httpError(`鉴权类型只支持 ${AUTH_TYPES.join(' / ')}`);
  }
  return value;
}

function normalizeStatus(input) {
  const value = String(input || 'enabled').trim();
  if (!STATUSES.includes(value)) throw httpError('状态只支持 enabled / disabled');
  return value;
}

function normalizeSummary(input) {
  const summary = String(input || '').trim();
  if (!summary) throw httpError('请填写接口摘要');
  if (summary.length > 200) throw httpError('接口摘要不能超过 200 个字符');
  return summary;
}

function normalizeJsonField(value, label) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      throw httpError(`${label} 不是合法 JSON`);
    }
  }
  throw httpError(`${label} 须为 JSON 对象`);
}

function normalizeTags(input) {
  if (input === undefined || input === null || input === '') return [];
  let tags = input;
  if (typeof tags === 'string') {
    try {
      const parsed = JSON.parse(tags);
      tags = Array.isArray(parsed) ? parsed : tags.split(',');
    } catch {
      tags = tags.split(',');
    }
  }
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((tag) => String(tag).trim()).filter(Boolean))].slice(0, 10);
}

function normalizeSortOrder(input) {
  if (input === undefined || input === null || input === '') return 0;
  const value = Number(input);
  if (!Number.isInteger(value) || value < -100000 || value > 100000) {
    throw httpError('排序值须为整数');
  }
  return value;
}

function pickFields(body = {}) {
  const payload = {};
  if (body.method !== undefined) payload.method = normalizeMethod(body.method);
  if (body.path !== undefined) payload.path = normalizePath(body.path);
  if (body.baseUrl !== undefined || body.base_url !== undefined) {
    payload.base_url = normalizeBaseUrl(body.baseUrl !== undefined ? body.baseUrl : body.base_url);
  }
  if (body.summary !== undefined) payload.summary = normalizeSummary(body.summary);
  if (body.description !== undefined) {
    payload.description = body.description ? String(body.description).slice(0, 4000) : null;
  }
  if (body.authType !== undefined || body.auth_type !== undefined) {
    payload.auth_type = normalizeAuthType(body.authType !== undefined ? body.authType : body.auth_type);
  }
  if (body.authNote !== undefined || body.auth_note !== undefined) {
    const note = body.authNote !== undefined ? body.authNote : body.auth_note;
    payload.auth_note = note ? String(note).slice(0, 500) : null;
  }
  if (body.tags !== undefined) payload.tags = normalizeTags(body.tags);
  if (body.requestSchema !== undefined) payload.request_schema = normalizeJsonField(body.requestSchema, '请求结构');
  if (body.responseSchema !== undefined) payload.response_schema = normalizeJsonField(body.responseSchema, '响应结构');
  if (body.requestExample !== undefined) payload.request_example = normalizeJsonField(body.requestExample, '请求示例');
  if (body.responseExample !== undefined) payload.response_example = normalizeJsonField(body.responseExample, '响应示例');
  if (body.status !== undefined) payload.status = normalizeStatus(body.status);
  if (body.sortOrder !== undefined || body.sort_order !== undefined) {
    payload.sort_order = normalizeSortOrder(body.sortOrder !== undefined ? body.sortOrder : body.sort_order);
  }
  return payload;
}

function formatItem(row) {
  if (!row) return null;
  const data = row.toJSON ? row.toJSON() : row;
  return {
    id: data.id,
    applicationId: data.application_id,
    method: data.method,
    path: data.path,
    baseUrl: data.base_url,
    summary: data.summary,
    description: data.description || null,
    authType: data.auth_type,
    authNote: data.auth_note || null,
    tags: Array.isArray(data.tags) ? data.tags : [],
    requestSchema: data.request_schema || null,
    responseSchema: data.response_schema || null,
    requestExample: data.request_example || null,
    responseExample: data.response_example || null,
    status: data.status,
    sortOrder: data.sort_order,
    createdAt: data.created_at || null,
    updatedAt: data.updated_at || null,
  };
}

/** 文档页用的形态：带 code（方法 + 路径，供左侧树使用）与拼好的 basePath */
function formatForCatalog(row) {
  const item = formatItem(row);
  if (!item) return null;
  return {
    ...item,
    code: `${item.method} ${item.path}`,
    label: `${item.method} ${item.path}`,
    fullPath: `${item.baseUrl}${item.path}`,
  };
}

async function requireApplication(applicationId) {
  const application = await Application.findOne({
    where: { application_id: String(applicationId || '') },
    attributes: ['application_id', 'code', 'name', 'status'],
  });
  if (!application) throw httpError('应用不存在', 404);
  return application;
}

async function getRow(applicationId, id) {
  const row = await ApplicationExternalApi.findOne({
    where: { id, application_id: String(applicationId) },
  });
  if (!row) throw httpError('外部接口不存在', 404);
  return row;
}

async function listByApplication(applicationId) {
  await requireApplication(applicationId);
  const rows = await ApplicationExternalApi.findAll({
    where: { application_id: String(applicationId) },
    order: [['sort_order', 'ASC'], ['created_at', 'ASC']],
  });
  return rows.map(formatItem);
}

/** 公开文档用：只取 enabled，且不暴露 created_by 等管理字段 */
async function listEnabledForCatalog(applicationId) {
  const rows = await ApplicationExternalApi.findAll({
    where: { application_id: String(applicationId), status: 'enabled' },
    order: [['sort_order', 'ASC'], ['created_at', 'ASC']],
  });
  return rows.map(formatForCatalog);
}

async function createExternalApi(applicationId, body = {}, { createdBy } = {}) {
  const application = await requireApplication(applicationId);
  const payload = pickFields(body);
  for (const field of ['method', 'path', 'base_url', 'summary']) {
    if (!payload[field]) throw httpError('method / path / baseUrl / summary 均为必填');
  }
  const duplicate = await ApplicationExternalApi.findOne({
    where: {
      application_id: String(application.application_id),
      method: payload.method,
      path: payload.path,
    },
    attributes: ['id'],
  });
  if (duplicate) {
    throw httpError(`${payload.method} ${payload.path} 已登记过`, 409);
  }
  const row = await ApplicationExternalApi.create({
    ...payload,
    application_id: String(application.application_id),
    created_by: createdBy || null,
  });
  return formatItem(row);
}

async function updateExternalApi(applicationId, id, body = {}) {
  const row = await getRow(applicationId, id);
  const payload = pickFields(body);
  if (!Object.keys(payload).length) throw httpError('没有需要更新的字段');

  if (payload.method || payload.path) {
    const nextMethod = payload.method || row.method;
    const nextPath = payload.path || row.path;
    const duplicate = await ApplicationExternalApi.findOne({
      where: {
        application_id: String(row.application_id),
        method: nextMethod,
        path: nextPath,
        id: { [Op.ne]: row.id },
      },
      attributes: ['id'],
    });
    if (duplicate) throw httpError(`${nextMethod} ${nextPath} 已登记过`, 409);
  }

  await row.update(payload);
  return formatItem(row);
}

async function deleteExternalApi(applicationId, id) {
  const row = await getRow(applicationId, id);
  await row.destroy();
  return { id: row.id, applicationId: row.application_id };
}

module.exports = {
  METHODS,
  AUTH_TYPES,
  STATUSES,
  normalizeMethod,
  normalizePath,
  normalizeBaseUrl,
  normalizeAuthType,
  normalizeTags,
  pickFields,
  formatItem,
  formatForCatalog,
  listByApplication,
  listEnabledForCatalog,
  createExternalApi,
  updateExternalApi,
  deleteExternalApi,
};
