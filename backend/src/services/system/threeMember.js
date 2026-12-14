const { Op } = require('sequelize');
const {
  sequelize,
  User,
  Permission,
  BizdataSetting,
  Role,
  UserRole,
} = require('../../models');
const {
  ROLES,
  ROLE_LABEL,
  DEFAULT_DUTY_BY_CODE,
} = require('./threeMemberRules');

const FEATURES_KEY = 'system_features';
const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
/** 关闭三员后需要保留管理能力的职责：系统管理员、安全保密管理员 */
const LEADER_ROLES = ['system_admin', 'security_admin'];

async function isThreeMemberEnabled() {
  const setting = await BizdataSetting.findOne({ where: { key: FEATURES_KEY } });
  return Boolean(setting?.value?.threeMemberEnabled);
}

async function assertThreeMembersPresent() {
  const rows = await User.findAll({
    where: {
      status: 'ACTIVE',
      three_member_role: { [Op.in]: ROLES },
    },
    attributes: ['three_member_role'],
  });
  const present = new Set(rows.map((row) => row.three_member_role));
  const missing = ROLES.filter((role) => !present.has(role));
  if (missing.length) {
    throw Object.assign(
      new Error(`开启三员前，需要各指定一名在职用户：${missing.map((role) => ROLE_LABEL[role]).join('、')}`),
      { status: 400 },
    );
  }
}

/** 开启时一次性指定三类人。三人必须不同且在职。 */
async function assignThreeMembers(assignments) {
  if (!assignments || typeof assignments !== 'object') {
    throw Object.assign(new Error('请为三类三员各指定一名用户'), { status: 400 });
  }
  const ids = ROLES.map((role) => String(assignments[role] || '').trim());
  if (ids.some((id) => !id)) {
    throw Object.assign(new Error('请为三类三员各指定一名用户'), { status: 400 });
  }
  if (new Set(ids).size !== 3) {
    throw Object.assign(new Error('三类三员必须是三个不同的用户'), { status: 400 });
  }
  const users = await User.findAll({
    where: { user_id: { [Op.in]: ids }, status: 'ACTIVE' },
    attributes: ['user_id'],
  });
  if (users.length !== 3) {
    throw Object.assign(new Error('指定的用户不存在或未启用'), { status: 400 });
  }
  for (let index = 0; index < ROLES.length; index += 1) {
    await User.update(
      { three_member_role: ROLES[index] },
      { where: { user_id: ids[index] } },
    );
  }
}

async function applyDefaultDuties() {
  const entries = Object.entries(DEFAULT_DUTY_BY_CODE);
  for (const [code, duty] of entries) {
    await Permission.update(
      { three_member_duty: duty },
      { where: { code, resource_type: { [Op.in]: ['MENU', 'BUTTON'] } } },
    );
  }
}

/** 开关打开时，要求当前用户是指定三员；关闭时不检查。 */
async function assertCallerRole(userId, expectedRole) {
  if (!(await isThreeMemberEnabled())) return null;
  const actor = await User.findByPk(userId, { attributes: ['three_member_role'] });
  const role = actor?.three_member_role || null;
  if (role !== expectedRole) {
    throw Object.assign(
      new Error(`启用三员后，只有${ROLE_LABEL[expectedRole]}可以执行此操作`),
      { status: 403 },
    );
  }
  return role;
}

async function getThreeMemberRole(userId) {
  if (!userId) return null;
  const actor = await User.findByPk(userId, { attributes: ['three_member_role'] });
  return actor?.three_member_role || null;
}

/**
 * 关闭三员管理，并给系统管理员、安全保密管理员补上超级管理员角色。
 *
 * 开关落库和角色绑定放在同一事务里：只关开关不加角色会让原来的系统管理员
 * 失去管理入口；只加角色不关开关又会破坏三员职责分离。
 *
 * @param {{ key: string, value: object }} input 已归一化的 system_features 完整值
 * @returns {Promise<{ grantedUserIds: string[], grantedUserNames: string[] }>}
 */
async function disableThreeMemberAndGrantLeaders({ key, value }) {
  const result = await sequelize.transaction(async (transaction) => {
    const setting = await BizdataSetting.findOne({
      where: { key },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (setting) {
      await setting.update({ value }, { transaction });
    } else {
      await BizdataSetting.create({ key, value }, { transaction });
    }

    const role = await Role.findOne({
      where: { code: SUPER_ADMIN_ROLE_CODE },
      transaction,
    });
    if (!role) {
      throw Object.assign(
        new Error('缺少超级管理员（SUPER_ADMIN）角色，无法关闭三员管理'),
        { status: 500 },
      );
    }

    const users = await User.findAll({
      where: {
        status: 'ACTIVE',
        three_member_role: { [Op.in]: LEADER_ROLES },
      },
      attributes: ['user_id', 'username', 'name', 'three_member_role'],
      transaction,
    });
    if (!users.length) return { grantedUserIds: [], grantedUserNames: [] };

    const userIds = users.map((user) => user.user_id);
    const existing = await UserRole.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        role_id: role.role_id,
      },
      attributes: ['user_id'],
      transaction,
    });
    const bound = new Set(existing.map((row) => String(row.user_id)));
    const toGrant = users.filter((user) => !bound.has(String(user.user_id)));

    if (toGrant.length) {
      await UserRole.bulkCreate(
        toGrant.map((user) => ({ user_id: user.user_id, role_id: role.role_id })),
        { transaction, ignoreDuplicates: true },
      );
    }

    return {
      grantedUserIds: toGrant.map((user) => String(user.user_id)),
      grantedUserNames: toGrant.map((user) => user.name || user.username),
    };
  });

  // 角色变了，清掉认证与内置 API 鉴权缓存，下一次请求立即按新角色判定
  const { invalidateUserSecurityCache } = require('../../middlewares/auth');
  for (const userId of result.grantedUserIds) {
    invalidateUserSecurityCache(userId);
  }
  try {
    require('../builtinApi/builtinApiPermissionService').invalidateCache();
  } catch {
    // 内置 API 缓存清理失败不影响关闭三员本身
  }
  return result;
}

module.exports = {
  isThreeMemberEnabled,
  assertThreeMembersPresent,
  assignThreeMembers,
  applyDefaultDuties,
  assertCallerRole,
  getThreeMemberRole,
  disableThreeMemberAndGrantLeaders,
};
