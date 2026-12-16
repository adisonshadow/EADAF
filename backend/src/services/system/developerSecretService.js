const crypto = require('crypto');
const { Op } = require('sequelize');
const { DeveloperSecret, User, UserRole, Role } = require('../../models');

/**
 * 开发者密钥服务。
 *
 * 设计要点：
 * - 明文只返回一次，库里只存 SHA-256；密钥本身是 256-bit 随机串，不可枚举。
 * - 鉴权时先看系统开关 `developerSecretEnabled`，再查状态为 ACTIVE 的记录，
 *   所以「关功能」与「禁用单把密钥」都能立即生效。
 * - 认证主体沿用真实用户（创建人）id，方便审计与 created_by 外键；但角色固定为
 *   SUPER_ADMIN，并在 builtin API 鉴权处直接放行，达到「全部内置 API 权限」。
 */

const SECRET_PREFIX = 'eadaf_dev_';
const STATUSES = ['ACTIVE', 'DISABLED'];
const MAX_NAME_LENGTH = 100;
const LAST_USED_TOUCH_MS = 60 * 1000;

function isDeveloperSecretToken(token) {
  return typeof token === 'string' && token.startsWith(SECRET_PREFIX);
}

function hashSecret(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** `eadaf_dev_<12位识别前缀>_<64位随机串>` */
function generateSecret() {
  const hint = crypto.randomBytes(6).toString('hex');
  const body = crypto.randomBytes(32).toString('hex');
  return `${SECRET_PREFIX}${hint}_${body}`;
}

function secretPrefixOf(token) {
  return String(token).slice(0, SECRET_PREFIX.length + 12 + 1);
}

function formatSecret(row) {
  if (!row) return null;
  const data = row.toJSON ? row.toJSON() : row;
  return {
    id: data.secret_id,
    name: data.name,
    prefix: data.secret_prefix,
    status: data.status,
    createdBy: data.created_by || null,
    createdByName: data.created_by_name || null,
    lastUsedAt: data.last_used_at || null,
    createdAt: data.created_at || null,
  };
}

function normalizeName(input) {
  const name = String(input || '').trim();
  if (!name) {
    throw Object.assign(new Error('请输入密钥名称'), { status: 400 });
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw Object.assign(new Error(`密钥名称不能超过 ${MAX_NAME_LENGTH} 个字符`), { status: 400 });
  }
  return name;
}

async function isDeveloperSecretEnabled() {
  // 惰性 require：systemService 依赖较多，避免模型/鉴权模块加载时形成环
  const systemService = require('./systemService');
  return systemService.isDeveloperSecretEnabled();
}

async function listSecrets() {
  const rows = await DeveloperSecret.findAll({
    order: [['created_at', 'DESC']],
  });
  return rows.map(formatSecret);
}

async function createSecret({ name, createdBy, createdByName }) {
  if (!(await isDeveloperSecretEnabled())) {
    throw Object.assign(
      new Error('开发者密钥功能未开启，请先在设置中开启'),
      { status: 403 },
    );
  }
  const token = generateSecret();
  const row = await DeveloperSecret.create({
    name: normalizeName(name),
    secret_hash: hashSecret(token),
    secret_prefix: secretPrefixOf(token),
    status: 'ACTIVE',
    created_by: createdBy || null,
    created_by_name: createdByName ? String(createdByName).slice(0, MAX_NAME_LENGTH) : null,
  });
  return {
    secret: token,
    item: formatSecret(row),
  };
}

async function updateSecretStatus(id, status) {
  if (!STATUSES.includes(status)) {
    throw Object.assign(new Error('状态只支持 ACTIVE / DISABLED'), { status: 400 });
  }
  const row = await DeveloperSecret.findByPk(id);
  if (!row) {
    throw Object.assign(new Error('开发者密钥不存在'), { status: 404 });
  }
  await row.update({ status });
  return formatSecret(row);
}

async function deleteSecret(id) {
  const row = await DeveloperSecret.findByPk(id);
  if (!row) {
    throw Object.assign(new Error('开发者密钥不存在'), { status: 404 });
  }
  await row.destroy();
  return { id };
}

function buildPrincipal(row) {
  return {
    // 认证主体沿用创建人：部分控制器会把 ctx.state.user.user_id 记为 created_by
    user_id: row.created_by || null,
    username: `developer_secret:${row.name}`,
    name: `开发者密钥：${row.name}`,
    is_developer_secret: true,
    developer_secret_id: row.secret_id,
    role_codes: ['SUPER_ADMIN'],
    roleCodes: ['SUPER_ADMIN'],
  };
}

/** 高频路径：last_used_at 最多每分钟落一次库，失败不影响请求 */
function touchLastUsed(row) {
  const last = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
  if (Date.now() - last < LAST_USED_TOUCH_MS) return;
  DeveloperSecret.update(
    { last_used_at: new Date() },
    { where: { secret_id: row.secret_id }, silent: true },
  ).catch(() => {});
}

/**
 * 校验原始 Bearer 值。
 * @returns {Promise<{ok: true, secret: object, user: object}|{ok: false, reason: 'invalid'|'feature_disabled'}>}
 */
async function authenticateDeveloperSecret(token) {
  if (!isDeveloperSecretToken(token)) {
    return { ok: false, reason: 'invalid' };
  }
  if (!(await isDeveloperSecretEnabled())) {
    return { ok: false, reason: 'feature_disabled' };
  }
  const row = await DeveloperSecret.findOne({
    where: { secret_hash: hashSecret(token), status: 'ACTIVE' },
  });
  if (!row) {
    return { ok: false, reason: 'invalid' };
  }
  touchLastUsed(row);
  return {
    ok: true,
    secret: row,
    user: buildPrincipal(row),
  };
}

async function isSuperAdminUser(userId) {
  if (!userId) return false;
  const links = await UserRole.findAll({
    where: { user_id: userId },
    attributes: ['role_id'],
  });
  const roleIds = links.map((link) => link.role_id).filter(Boolean);
  if (!roleIds.length) return false;
  const role = await Role.findOne({
    where: { role_id: { [Op.in]: roleIds }, code: 'SUPER_ADMIN' },
    attributes: ['role_id'],
  });
  return Boolean(role);
}

/**
 * 谁可以管理开发者密钥：超级管理员；三员开启时，系统管理员也可以。
 * 开发者密钥本身视为全权主体，可继续管理（它本来就能调所有接口）。
 */
async function isDeveloperSecretAdmin(ctx) {
  if (ctx.state?.developerSecret) return true;
  const userId = ctx.state?.user?.user_id;
  if (!userId) return false;
  if (await isSuperAdminUser(userId)) return true;

  const { isThreeMemberEnabled } = require('./threeMember');
  if (!(await isThreeMemberEnabled())) return false;
  const user = await User.findByPk(userId, { attributes: ['three_member_role'] });
  return user?.three_member_role === 'system_admin';
}

/**
 * 谁可以查看开发者密钥列表：超级管理员；三员开启时系统管理员、安全保密管理员都可查看。
 * 安全保密管理员只读，写操作仍由 isDeveloperSecretAdmin / auth 只读守卫拦截。
 */
async function isDeveloperSecretViewer(ctx) {
  if (ctx.state?.developerSecret) return true;
  const userId = ctx.state?.user?.user_id;
  if (!userId) return false;
  if (await isSuperAdminUser(userId)) return true;

  const { isThreeMemberEnabled } = require('./threeMember');
  if (!(await isThreeMemberEnabled())) return false;
  const user = await User.findByPk(userId, { attributes: ['three_member_role'] });
  return user?.three_member_role === 'system_admin'
    || user?.three_member_role === 'security_admin';
}

module.exports = {
  SECRET_PREFIX,
  STATUSES,
  isDeveloperSecretToken,
  hashSecret,
  generateSecret,
  secretPrefixOf,
  formatSecret,
  isDeveloperSecretEnabled,
  listSecrets,
  createSecret,
  updateSecretStatus,
  deleteSecret,
  authenticateDeveloperSecret,
  isSuperAdminUser,
  isDeveloperSecretAdmin,
  isDeveloperSecretViewer,
};
