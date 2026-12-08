const crypto = require('crypto');
const { Op } = require('sequelize');
const sequelize = require('../../config/database');
const { IntegrationKey, Application, BizdataApiServicePermission } = require('../../models');
const { encryptApiKey, decryptApiKey } = require('../../utils/encryption');

/**
 * 第三方集成密钥服务。
 *
 * 设计要点：
 * - 密钥形如 `eadaf_pk_<12位识别前缀>_<64位随机串>`，前缀与应用 Token / 开发者密钥互斥，便于分流。
 * - **双份存储**：`key_hash`（SHA-256）用于鉴权，`key_enc`（AES-256-GCM）供超管查看明文与出站注入。
 *   鉴权路径永远只比对哈希，不做解密，避免主密钥成为高频依赖。
 * - **授权不写在密钥上**：密钥只标识「我是哪个应用」，能调哪些服务由服务侧的访问限制决定；
 *   出站推送用哪把密钥由推送的「绑定应用」决定。因此本服务不维护密钥↔服务的绑定表。
 * - 每应用至多一把默认密钥（部分唯一索引保证），供出站推送与手工测试取用。
 */

const SECRET_PREFIX = 'eadaf_pk_';
const STATUSES = ['ACTIVE', 'DISABLED'];
const MAX_NAME_LENGTH = 100;
const MAX_CODE_LENGTH = 64;
const MAX_REMARK_LENGTH = 255;
const LAST_USED_TOUCH_MS = 60 * 1000;
const DEFAULT_RATE_LIMIT = 600;
const RESOLVE_CACHE_MS = 60 * 1000;
const ROTATE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** 出站/测试取密钥的缓存：applicationId -> { secret, key, at } */
const resolveCache = new Map();

function httpError(message, status = 400, errorCode = null) {
  const error = new Error(message);
  error.status = status;
  if (errorCode) error.error_code = errorCode;
  return error;
}

function isIntegrationKeyToken(token) {
  return typeof token === 'string' && token.startsWith(SECRET_PREFIX);
}

function hashSecret(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** `eadaf_pk_<12位识别前缀>_<64位随机串>` */
function generateSecret() {
  const hint = crypto.randomBytes(6).toString('hex');
  const body = crypto.randomBytes(32).toString('hex');
  return `${SECRET_PREFIX}${hint}_${body}`;
}

function secretPrefixOf(token) {
  const text = String(token);
  return text.slice(0, SECRET_PREFIX.length + 12);
}

function secretSuffixOf(token) {
  return String(token).slice(-4);
}

function isExpired(row, now = Date.now()) {
  if (!row?.expires_at) return false;
  const at = new Date(row.expires_at).getTime();
  return Number.isFinite(at) && at <= now;
}

function formatKey(row) {
  if (!row) return null;
  const data = row.toJSON ? row.toJSON() : row;
  return {
    id: data.key_id,
    applicationId: data.application_id,
    code: data.code,
    name: data.name,
    prefix: data.key_prefix,
    suffix: data.key_suffix,
    status: data.status,
    isDefault: Boolean(data.is_default),
    expiresAt: data.expires_at || null,
    rateLimitPerMin: data.rate_limit_per_min,
    remark: data.remark || null,
    lastUsedAt: data.last_used_at || null,
    lastUsedIp: data.last_used_ip || null,
    lastRevealedAt: data.last_revealed_at || null,
    lastRevealedBy: data.last_revealed_by || null,
    createdBy: data.created_by || null,
    createdByName: data.created_by_name || null,
    createdAt: data.created_at || null,
    updatedAt: data.updated_at || null,
  };
}

/** 鉴权时挂到 ctx.state.integrationKey 的主体（不含明文、不含授权列表） */
function buildKeyPrincipal(row) {
  return {
    key_id: row.key_id,
    application_id: row.application_id,
    code: row.code,
    name: row.name,
    is_default: Boolean(row.is_default),
  };
}

function normalizeName(input) {
  const name = String(input || '').trim();
  if (!name) throw httpError('请输入密钥名称');
  if (name.length > MAX_NAME_LENGTH) throw httpError(`密钥名称不能超过 ${MAX_NAME_LENGTH} 个字符`);
  return name;
}

function normalizeCode(input, applicationCode) {
  const raw = String(input || '').trim();
  const source = raw || `${applicationCode || 'key'}_${crypto.randomBytes(3).toString('hex')}`;
  const code = source.toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
  if (!code) throw httpError('密钥标识不能为空');
  if (code.length > MAX_CODE_LENGTH) throw httpError(`密钥标识不能超过 ${MAX_CODE_LENGTH} 个字符`);
  return code;
}

function normalizeRemark(input) {
  if (input === undefined || input === null) return null;
  const remark = String(input).trim();
  if (!remark) return null;
  if (remark.length > MAX_REMARK_LENGTH) throw httpError(`备注不能超过 ${MAX_REMARK_LENGTH} 个字符`);
  return remark;
}

function normalizeExpiresAt(input) {
  if (input === undefined || input === null || input === '') return null;
  const at = new Date(input);
  if (Number.isNaN(at.getTime())) throw httpError('过期时间格式不正确');
  return at;
}

function normalizeRateLimit(input) {
  if (input === undefined || input === null || input === '') return DEFAULT_RATE_LIMIT;
  const value = Number(input);
  if (!Number.isInteger(value) || value < 1 || value > 100000) {
    throw httpError('每分钟调用上限须为 1~100000 的整数');
  }
  return value;
}

async function isIntegrationKeyEnabled() {
  // 惰性 require：systemService 依赖较多，避免模型/鉴权模块加载时形成环
  const systemService = require('./systemService');
  return systemService.isIntegrationKeyEnabled();
}

async function assertFeatureEnabled() {
  if (!(await isIntegrationKeyEnabled())) {
    throw httpError('集成密钥功能未开启，请先在设置中开启', 403);
  }
}

async function requireApplication(applicationId) {
  const id = String(applicationId || '').trim();
  if (!id) throw httpError('请选择归属应用');
  const application = await Application.findOne({
    where: { application_id: id, status: 'ACTIVE' },
    attributes: ['application_id', 'code', 'name'],
  });
  if (!application) throw httpError('归属应用不存在或已停用', 404);
  return application;
}

async function listKeys({ applicationId, status } = {}) {
  const where = {};
  if (applicationId) where.application_id = String(applicationId);
  if (status) {
    const normalized = String(status).trim().toUpperCase();
    if (!STATUSES.includes(normalized)) throw httpError('状态只支持 ACTIVE / DISABLED');
    where.status = normalized;
  }
  const rows = await IntegrationKey.findAll({
    where,
    order: [['is_default', 'DESC'], ['created_at', 'DESC']],
  });
  return rows.map(formatKey);
}

async function getKeyRow(id) {
  const row = await IntegrationKey.findByPk(id);
  if (!row) throw httpError('集成密钥不存在', 404);
  return row;
}

async function getKey(id) {
  return formatKey(await getKeyRow(id));
}

async function hasDefaultKey(applicationId, transaction) {
  const row = await IntegrationKey.findOne({
    where: { application_id: applicationId, is_default: true },
    attributes: ['key_id'],
    transaction,
  });
  return Boolean(row);
}

async function createKey({
  name,
  code,
  applicationId,
  expiresAt,
  rateLimitPerMin,
  isDefault,
  remark,
  createdBy,
  createdByName,
} = {}) {
  await assertFeatureEnabled();
  const application = await requireApplication(applicationId);
  const token = generateSecret();
  const normalizedName = normalizeName(name);
  const normalizedCode = normalizeCode(code, application.code);
  const expires = normalizeExpiresAt(expiresAt);
  const rateLimit = normalizeRateLimit(rateLimitPerMin);
  if (expires && expires.getTime() <= Date.now()) throw httpError('过期时间必须晚于当前时间');

  const exists = await IntegrationKey.findOne({ where: { code: normalizedCode }, attributes: ['key_id'] });
  if (exists) throw httpError(`密钥标识「${normalizedCode}」已存在`, 409);

  const row = await sequelize.transaction(async (transaction) => {
    const wantDefault = isDefault === undefined
      ? !(await hasDefaultKey(application.application_id, transaction))
      : Boolean(isDefault);
    if (wantDefault) {
      await IntegrationKey.update(
        { is_default: false },
        { where: { application_id: application.application_id, is_default: true }, transaction },
      );
    }
    return IntegrationKey.create({
      application_id: application.application_id,
      code: normalizedCode,
      name: normalizedName,
      key_hash: hashSecret(token),
      key_enc: encryptApiKey(token),
      key_prefix: secretPrefixOf(token),
      key_suffix: secretSuffixOf(token),
      status: 'ACTIVE',
      is_default: wantDefault,
      expires_at: expires,
      rate_limit_per_min: rateLimit,
      remark: normalizeRemark(remark),
      created_by: createdBy || null,
      created_by_name: createdByName ? String(createdByName).slice(0, MAX_NAME_LENGTH) : null,
    }, { transaction });
  });

  resolveCache.delete(String(application.application_id));
  return { secret: token, item: formatKey(row) };
}

async function updateKey(id, payload = {}) {
  await assertFeatureEnabled();
  const row = await getKeyRow(id);
  const patch = {};
  const previousApplicationId = String(row.application_id);
  let nextApplication = null;

  if (payload.name !== undefined) patch.name = normalizeName(payload.name);
  if (payload.remark !== undefined) patch.remark = normalizeRemark(payload.remark);
  if (payload.expiresAt !== undefined) patch.expires_at = normalizeExpiresAt(payload.expiresAt);
  if (payload.rateLimitPerMin !== undefined) patch.rate_limit_per_min = normalizeRateLimit(payload.rateLimitPerMin);
  if (payload.applicationId !== undefined && payload.applicationId !== null && payload.applicationId !== '') {
    nextApplication = await requireApplication(payload.applicationId);
    patch.application_id = nextApplication.application_id;
  }

  const wantsDefault = payload.isDefault === undefined ? null : Boolean(payload.isDefault);
  if (!Object.keys(patch).length && wantsDefault === null) throw httpError('没有需要更新的字段');

  const movingApplication = patch.application_id
    && String(patch.application_id) !== previousApplicationId;

  const updated = await sequelize.transaction(async (transaction) => {
    if (wantsDefault === true) {
      await IntegrationKey.update(
        { is_default: false },
        { where: { application_id: patch.application_id || row.application_id, is_default: true }, transaction },
      );
      patch.is_default = true;
    } else if (wantsDefault === false) {
      patch.is_default = false;
    }
    // 换归属应用时：目标应用已有默认密钥就把本密钥降为非默认，避免一个应用两把默认
    if (movingApplication && row.is_default && wantsDefault !== true) {
      const targetDefault = await IntegrationKey.findOne({
        where: {
          application_id: patch.application_id,
          is_default: true,
          key_id: { [Op.ne]: row.key_id },
        },
        attributes: ['key_id'],
        transaction,
      });
      if (targetDefault) patch.is_default = false;
    }
    if (Object.keys(patch).length) {
      await row.update(patch, { transaction });
    }
    return row;
  });

  resolveCache.delete(previousApplicationId);
  resolveCache.delete(String(updated.application_id));
  return formatKey(updated);
}

async function setStatus(id, status) {
  await assertFeatureEnabled();
  const normalized = String(status || '').trim().toUpperCase();
  if (!STATUSES.includes(normalized)) throw httpError('状态只支持 ACTIVE / DISABLED');
  const row = await getKeyRow(id);
  await row.update({ status: normalized });
  resolveCache.delete(String(row.application_id));
  return formatKey(row);
}

async function deleteKey(id) {
  const row = await getKeyRow(id);
  const applicationId = String(row.application_id);
  // 清掉引用这把密钥的 API 授权，避免留下指向已删除第三方应用的悬空 grant
  await BizdataApiServicePermission.destroy({
    where: { grant_type: 'integration_key', grant_id: String(row.key_id) },
  });
  await row.destroy();
  resolveCache.delete(applicationId);
  return { id, applicationId };
}

/**
 * 重新生成同一把密钥的明文：key_id / 归属应用 / 状态 / 过期时间 / 额度 / 授权都不变，
 * 只换哈希与密文，旧明文立即失效。
 * @returns {{secret: string, item: object}}
 */
async function regenerateSecret(id) {
  await assertFeatureEnabled();
  const row = await getKeyRow(id);
  const token = generateSecret();
  await row.update({
    key_hash: hashSecret(token),
    key_enc: encryptApiKey(token),
    key_prefix: secretPrefixOf(token),
    key_suffix: secretSuffixOf(token),
  });
  resolveCache.delete(String(row.application_id));
  return { secret: token, item: formatKey(row) };
}

/**
 * 轮换：新建一把同配置密钥，旧密钥保留 7 天宽限期后过期。
 * 不做「原地换哈希」，避免调用方在无感切换期内被打断。
 * 新密钥继承旧密钥的 API 授权（授权挂在 key_id 上，不继承就会在轮换后失去访问权）。
 */
async function rotateKey(id, { createdBy, createdByName } = {}) {
  await assertFeatureEnabled();
  const row = await getKeyRow(id);
  const application = await requireApplication(row.application_id);
  const created = await createKey({
    name: `${row.name}（轮换）`.slice(0, MAX_NAME_LENGTH),
    code: `${row.code}_r${crypto.randomBytes(3).toString('hex')}`.slice(0, MAX_CODE_LENGTH),
    applicationId: application.application_id,
    expiresAt: row.expires_at,
    rateLimitPerMin: row.rate_limit_per_min,
    isDefault: true,
    remark: row.remark,
    createdBy,
    createdByName,
  });
  await BizdataApiServicePermission.update(
    { grant_id: String(created.key_id) },
    { where: { grant_type: 'integration_key', grant_id: String(row.key_id) } },
  );
  const graceUntil = new Date(Date.now() + ROTATE_GRACE_MS);
  // 已过宽限期的不再延长
  const currentExpiry = row.expires_at ? new Date(row.expires_at).getTime() : null;
  if (!currentExpiry || currentExpiry > graceUntil.getTime()) {
    await row.update({ expires_at: graceUntil });
  }
  return { ...created, rotatedFrom: formatKey(row) };
}

/**
 * 查看完整明文：仅超级管理员可调用（路由侧守卫），每次调用都要写审计。
 * 解密失败属于真实故障（主密钥变更/密文损坏），抛 500 而不是静默返回掩码。
 */
async function revealSecret(id, { revealedBy } = {}) {
  const row = await getKeyRow(id);
  let secret;
  try {
    secret = decryptApiKey(row.key_enc);
  } catch (error) {
    throw httpError(`密钥解密失败：${error.message}`, 500, 'KEY_DECRYPT_FAILED');
  }
  if (!secret) throw httpError('密钥密文为空，无法解密', 500, 'KEY_DECRYPT_FAILED');
  await row.update({
    last_revealed_at: new Date(),
    last_revealed_by: revealedBy || null,
  });
  return { secret, item: formatKey(row) };
}

/** 高频路径：last_used_at 最多每分钟落一次库，失败不影响请求 */
function touchLastUsed(row, ip) {
  const last = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
  if (Date.now() - last < LAST_USED_TOUCH_MS) return;
  IntegrationKey.update(
    { last_used_at: new Date(), ...(ip ? { last_used_ip: String(ip).slice(0, 64) } : {}) },
    { where: { key_id: row.key_id }, silent: true },
  ).catch(() => {});
}

/**
 * 校验原始 Bearer 值。
 * @returns {Promise<{ok: true, key: object}|{ok: false, reason: 'invalid'|'feature_disabled'|'expired'}>}
 */
async function authenticateIntegrationKey(token, { ip } = {}) {
  if (!isIntegrationKeyToken(token)) return { ok: false, reason: 'invalid' };
  if (!(await isIntegrationKeyEnabled())) return { ok: false, reason: 'feature_disabled' };

  const row = await IntegrationKey.findOne({
    where: { key_hash: hashSecret(token), status: 'ACTIVE' },
  });
  if (!row) return { ok: false, reason: 'invalid' };
  if (isExpired(row)) return { ok: false, reason: 'expired' };

  touchLastUsed(row, ip);
  return { ok: true, key: buildKeyPrincipal(row) };
}

/**
 * 按密钥 id 直接取密钥明文（出站推送绑定外部应用用）。
 * 只返回 ACTIVE 且未过期的密钥；不存在/失效返回 null。
 * @returns {Promise<{secret: string, key: object}|null>}
 */
async function resolveKeyById(keyId) {
  const id = String(keyId || '').trim();
  if (!id) return null;
  const now = new Date();
  const row = await IntegrationKey.findOne({
    where: {
      key_id: id,
      status: 'ACTIVE',
      [Op.or]: [{ expires_at: null }, { expires_at: { [Op.gt]: now } }],
    },
  });
  if (!row) return null;
  try {
    return { secret: decryptApiKey(row.key_enc), key: formatKey(row) };
  } catch {
    return null;
  }
}

/**
 * 出站推送 / 手工测试：取该应用的一把可用密钥。
 * 优先级：默认密钥 → 最早创建的有效密钥。结果缓存 60s（避免每次推送都解密）。
 * @returns {Promise<{secret: string, key: object}|null>}
 */
async function resolveKeyForApplication(applicationId, { useCache = true } = {}) {
  const appId = String(applicationId || '').trim();
  if (!appId) return null;

  if (useCache) {
    const cached = resolveCache.get(appId);
    if (cached && Date.now() - cached.at < RESOLVE_CACHE_MS) {
      return { secret: cached.secret, key: cached.key };
    }
  }

  const now = new Date();
  const row = await IntegrationKey.findOne({
    where: {
      application_id: appId,
      status: 'ACTIVE',
      [Op.or]: [{ expires_at: null }, { expires_at: { [Op.gt]: now } }],
    },
    order: [['is_default', 'DESC'], ['created_at', 'ASC']],
  });
  if (!row) return null;

  let secret;
  try {
    secret = decryptApiKey(row.key_enc);
  } catch {
    return null;
  }
  if (!secret) return null;

  const key = formatKey(row);
  resolveCache.set(appId, { secret, key, at: Date.now() });
  return { secret, key };
}

/** 测试用：清空解密钥缓存 */
function clearResolveCache() {
  resolveCache.clear();
}

/**
 * 密钥详情里的「该应用当前可调用哪些服务」——派生自各服务的访问限制，
 * 不落冗余表。管理员配完服务再签发密钥时，能在这里看到真实授权面。
 */
async function listAllowedServices(applicationId) {
  const appId = String(applicationId || '').trim();
  if (!appId) return [];
  const { BizdataApiServicePermission, BizdataApiService } = require('../../models');
  const permissions = await BizdataApiServicePermission.findAll({
    where: { grant_type: 'application', grant_id: appId },
    attributes: ['api_service_id'],
  });
  const ids = [...new Set(permissions.map((row) => String(row.api_service_id)).filter(Boolean))];
  if (!ids.length) return [];
  const services = await BizdataApiService.findAll({
    where: { id: ids },
    attributes: ['id', 'code', 'name', 'route_path', 'status'],
    order: [['code', 'ASC']],
  });
  return services.map((service) => ({
    id: service.id,
    code: service.code,
    name: service.name,
    routePath: service.route_path,
    status: service.status,
  }));
}

module.exports = {
  SECRET_PREFIX,
  STATUSES,
  isIntegrationKeyToken,
  hashSecret,
  generateSecret,
  secretPrefixOf,
  secretSuffixOf,
  isExpired,
  formatKey,
  buildKeyPrincipal,
  isIntegrationKeyEnabled,
  listKeys,
  getKey,
  createKey,
  updateKey,
  setStatus,
  deleteKey,
  rotateKey,
  regenerateSecret,
  revealSecret,
  authenticateIntegrationKey,
  resolveKeyById,
  resolveKeyForApplication,
  clearResolveCache,
  listAllowedServices,
};
