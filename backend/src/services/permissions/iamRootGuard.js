'use strict';

/**
 * IAM 根对象保护与目标上限守卫（权限 v3，D13 / D14 / 3.9.5）。
 *
 * 认证与权限引擎（UserPermissionService）保护的是「开通权限」写操作；本模块补上
 * IAM 元数据 / 角色分配接口的同类边界，避免持有 L1 用户 / 角色管理能力的非超管：
 * - 创建 / 修改 / 删除 SUPER_ADMIN 角色，或给角色配置权限；
 * - 把 SUPER_ADMIN 授予自己或他人、把 SUPER_ADMIN 绑定到组织；
 * - 修改 / 停用 / 删除 / 重置 / 恢复超级管理员账号；
 * - 修改 / 删除当前有效权限高于自己的角色或用户（目标保护 / 授权上限）；
 * - 设置三员身份（三员治理基线属 R0）。
 *
 * 系统始终保留至少一个有效超级管理员：即使直接超管也不能移除、停用或删除最后一个
 * 有效超管，也不能删除 / 停用 SUPER_ADMIN 角色本身。
 *
 * 注意：
 * - 开发者密钥是根等效凭据（ctx.state.developerSecret）；
 * - 「超级管理员」只认用户直接绑定的 SUPER_ADMIN 角色，不认组织继承；
 * - 应用 Token / 集成密钥没有用户主体，按无权限主体处理（legacy_exempt 场景下也不能
 *   获得根能力，且无法越过目标上限）。
 */

const { Op } = require('sequelize');
const { Role, User, UserRole } = require('../../models');
const developerSecretService = require('../system/developerSecretService');
const userPermissionService = require('./userPermissionService');

const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';

function guardError(message, { status = 403, error_code } = {}) {
  return Object.assign(new Error(message), {
    status,
    expose: true,
    ...(error_code ? { error_code } : {}),
  });
}

function isSuperAdminRole(role) {
  return String(role?.code || '').trim().toUpperCase() === SUPER_ADMIN_ROLE_CODE;
}

function scopeKey(item) {
  return `${String(item?.scopeType || '').toUpperCase()}:${String(item?.scopeCode || '')}`;
}

function keysOf(items) {
  return new Set((items || []).map(scopeKey).filter((key) => key !== ':'));
}

function actorUserIdOf(ctx) {
  return ctx?.state?.user?.user_id || ctx?.state?.user?.id || null;
}

async function isRootActor(ctx) {
  if (ctx?.state?.developerSecret) return true;
  const userId = actorUserIdOf(ctx);
  if (!userId) return false;
  return developerSecretService.isSuperAdminUser(userId);
}

/** 操作者有效权限键集合；返回 null 表示根（不受上限约束）。 */
async function loadActorKeys(ctx) {
  if (await isRootActor(ctx)) return null;
  const userId = actorUserIdOf(ctx);
  if (!userId) return new Set();
  try {
    const effective = await userPermissionService.getEffectiveForUser(userId, {
      includeConditional: false,
    });
    if (effective.superAdmin) return null;
    return keysOf(effective.items);
  } catch {
    return new Set();
  }
}

async function loadRolesByIds(roleIds) {
  const ids = [...new Set((Array.isArray(roleIds) ? roleIds : []).map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (!ids.length) return [];
  return Role.findAll({ where: { role_id: { [Op.in]: ids } } });
}

async function loadRoleEffect(role) {
  if (isSuperAdminRole(role)) return { superAdmin: true, keys: null };
  try {
    const effective = await userPermissionService.getEffectiveForRole(String(role.role_id));
    return { superAdmin: effective.superAdmin === true, keys: keysOf(effective.items) };
  } catch {
    return { superAdmin: false, keys: new Set() };
  }
}

/**
 * 非 ACTIVE / 已删除用户的回退：按其直接角色估算潜在权限，避免非超管通过
 * 「先停用、再由低权限管理员恢复/启用」绕过目标保护。
 */
async function loadDirectRoleFallback(user) {
  try {
    const links = await UserRole.findAll({
      where: { user_id: user.user_id },
      attributes: ['role_id'],
    });
    const roles = await loadRolesByIds(links.map((link) => link.role_id));
    const keys = new Set();
    for (const role of roles) {
      if (isSuperAdminRole(role)) return { superAdmin: true, keys: null };
      if (role.status !== 'ACTIVE') continue;
      const effect = await loadRoleEffect(role);
      for (const key of effect.keys) keys.add(key);
    }
    return { superAdmin: false, keys };
  } catch {
    return { superAdmin: false, keys: new Set() };
  }
}

async function loadUserEffect(user) {
  if (!user?.user_id) return { superAdmin: false, keys: new Set() };
  if (user.status && user.status !== 'ACTIVE') {
    return loadDirectRoleFallback(user);
  }
  try {
    const effective = await userPermissionService.getEffectiveForUser(String(user.user_id), {
      includeConditional: false,
    });
    return { superAdmin: effective.superAdmin === true, keys: keysOf(effective.items) };
  } catch {
    // 已删除用户（restore 场景）无法走常规有效权限计算：按其直接角色回退估算，
    // 防止非超管恢复一个权限更高的已删除账号。
    return loadDirectRoleFallback(user);
  }
}

function assertKeysWithinActor(actorKeys, targetKeys, message) {
  if (actorKeys === null) return; // 根
  for (const key of targetKeys || []) {
    if (!actorKeys.has(key)) {
      throw guardError(message, { error_code: 'TARGET_EXCEEDS_ACTOR' });
    }
  }
}

async function hasOtherActiveSuperAdmin(excludeUserId) {
  const role = await Role.findOne({
    where: { code: SUPER_ADMIN_ROLE_CODE },
    attributes: ['role_id'],
  });
  if (!role) return false;
  const links = await UserRole.findAll({
    where: { role_id: role.role_id },
    attributes: ['user_id'],
  });
  const ids = links
    .map((link) => String(link.user_id))
    .filter((id) => id !== String(excludeUserId));
  if (!ids.length) return false;
  const count = await User.count({
    where: { user_id: { [Op.in]: ids }, status: 'ACTIVE' },
  });
  return count > 0;
}

/**
 * 角色创建：非超管不能创建 SUPER_ADMIN 角色。
 */
async function assertRoleCreateAllowed(ctx, { code } = {}) {
  if (String(code || '').trim().toUpperCase() !== SUPER_ADMIN_ROLE_CODE) return;
  if (await isRootActor(ctx)) return;
  throw guardError('只有直接超级管理员可以创建 SUPER_ADMIN 角色', {
    error_code: 'ROOT_OBJECT_FORBIDDEN',
  });
}

/**
 * 角色元数据修改 / 删除：
 * - SUPER_ADMIN 角色仅直接超管可改；不可删除、不可停用 / 归档；
 * - 非超管只能修改有效权限不超过自己的角色。
 */
async function assertRoleMutationAllowed(ctx, role, { action = 'update', nextStatus } = {}) {
  if (!role) return;
  const root = await isRootActor(ctx);
  if (isSuperAdminRole(role)) {
    if (!root) {
      throw guardError('只有直接超级管理员可以修改 SUPER_ADMIN 角色', {
        error_code: 'ROOT_OBJECT_FORBIDDEN',
      });
    }
    if (action === 'delete') {
      throw guardError('SUPER_ADMIN 角色不可删除（系统必须保留超级管理员）', {
        error_code: 'ROOT_ROLE_IMMUTABLE',
      });
    }
    if (action === 'update' && nextStatus !== undefined && nextStatus !== null
      && String(nextStatus).toUpperCase() !== 'ACTIVE') {
      throw guardError('SUPER_ADMIN 角色不可停用或归档（系统必须保留超级管理员）', {
        error_code: 'ROOT_ROLE_IMMUTABLE',
      });
    }
    return;
  }
  if (!root) {
    const actorKeys = await loadActorKeys(ctx);
    const effect = await loadRoleEffect(role);
    assertKeysWithinActor(actorKeys, effect.keys, '目标角色当前有效权限超出操作者上限，不能修改');
  }
}

/**
 * 用户修改 / 停用 / 删除 / 重置密码 / 恢复：
 * - 非超管不能修改直接超管账号，也不能修改有效权限高于自己的用户；
 * - 直接超管也不能停用 / 归档 / 删除最后一个有效超级管理员。
 */
async function assertUserMutationAllowed(ctx, targetUser, { action = 'update', nextStatus } = {}) {
  if (!targetUser) return;
  const root = await isRootActor(ctx);
  const targetIsRoot = await developerSecretService.isSuperAdminUser(targetUser.user_id);
  if (targetIsRoot && !root) {
    throw guardError('只有直接超级管理员可以修改超级管理员账号', {
      error_code: 'ROOT_OBJECT_FORBIDDEN',
    });
  }
  if (!root) {
    const actorKeys = await loadActorKeys(ctx);
    const targetEffect = await loadUserEffect(targetUser);
    if (targetEffect.superAdmin) {
      throw guardError('只有直接超级管理员可以修改超级管理员账号', {
        error_code: 'ROOT_OBJECT_FORBIDDEN',
      });
    }
    assertKeysWithinActor(actorKeys, targetEffect.keys, '目标用户当前有效权限超出操作者上限，不能修改');
    return;
  }
  const disabling = action === 'delete'
    || ['DISABLED', 'ARCHIVED'].includes(String(nextStatus || '').toUpperCase());
  if (targetIsRoot && targetUser.status === 'ACTIVE' && disabling) {
    if (!(await hasOtherActiveSuperAdmin(targetUser.user_id))) {
      throw guardError('系统至少保留一个有效超级管理员，不能停用、归档或删除最后一个有效超级管理员', {
        error_code: 'LAST_SUPER_ADMIN',
      });
    }
  }
}

/**
 * 用户角色分配 / 新建用户时指定角色：
 * - 只有直接超管能授予或移除 SUPER_ADMIN；
 * - 非超管只能分配有效权限不超过自己的角色，且不能修改权限高于自己的用户；
 * - 即使是直接超管，也不能把最后一个有效超管的 SUPER_ADMIN 移除。
 */
async function assertUserRoleAssignmentAllowed(ctx, { targetUser = null, roleIds = [] } = {}) {
  const root = await isRootActor(ctx);
  const roles = await loadRolesByIds(roleIds);
  const assignsSuperAdmin = roles.some(isSuperAdminRole);
  const targetIsRoot = targetUser?.user_id
    ? await developerSecretService.isSuperAdminUser(targetUser.user_id)
    : false;

  if (targetUser?.user_id) {
    if (targetIsRoot && !root) {
      throw guardError('只有直接超级管理员可以修改超级管理员账号的角色', {
        error_code: 'ROOT_OBJECT_FORBIDDEN',
      });
    }
  }

  if (!root) {
    if (assignsSuperAdmin) {
      throw guardError('只有直接超级管理员可以授予 SUPER_ADMIN 角色', {
        error_code: 'ROOT_ROLE_ASSIGNMENT_FORBIDDEN',
      });
    }
    const actorKeys = await loadActorKeys(ctx);
    if (targetUser) {
      const targetEffect = await loadUserEffect(targetUser);
      if (targetEffect.superAdmin) {
        throw guardError('只有直接超级管理员可以修改超级管理员账号的角色', {
          error_code: 'ROOT_OBJECT_FORBIDDEN',
        });
      }
      assertKeysWithinActor(actorKeys, targetEffect.keys, '目标用户当前有效权限超出操作者上限，不能修改其角色');
    }
    for (const role of roles) {
      const effect = await loadRoleEffect(role);
      assertKeysWithinActor(
        actorKeys,
        effect.keys,
        `不能分配权限高于自己的角色：${role.role_name || role.code || role.role_id}`,
      );
    }
    return;
  }

  // 根操作者：防止把最后一个有效超管的 SUPER_ADMIN 角色移除
  if (
    targetIsRoot
    && targetUser?.status === 'ACTIVE'
    && !assignsSuperAdmin
  ) {
    if (!(await hasOtherActiveSuperAdmin(targetUser.user_id))) {
      throw guardError('系统至少保留一个有效超级管理员，不能移除最后一个有效超级管理员的 SUPER_ADMIN 角色', {
        error_code: 'LAST_SUPER_ADMIN',
      });
    }
  }
}

/**
 * 组织绑定角色：
 * - 任何主体都不能把 SUPER_ADMIN 绑定到组织（超管只认直接绑定）；
 * - 非超管只能绑定有效权限不超过自己的角色。
 */
async function assertDepartmentRoleAssignmentAllowed(ctx, { roleIds = [] } = {}) {
  const roles = await loadRolesByIds(roleIds);
  if (roles.some(isSuperAdminRole)) {
    throw guardError('SUPER_ADMIN 角色不能绑定到组织（超级管理员只认直接绑定）', {
      status: 400,
      error_code: 'ROOT_ROLE_ORG_BINDING_FORBIDDEN',
    });
  }
  if (await isRootActor(ctx)) return;
  const actorKeys = await loadActorKeys(ctx);
  for (const role of roles) {
    const effect = await loadRoleEffect(role);
    assertKeysWithinActor(
      actorKeys,
      effect.keys,
      `不能给组织绑定权限高于自己的角色：${role.role_name || role.code || role.role_id}`,
    );
  }
}

/**
 * 三员身份指派（three_member_role）属 R0 三员治理基线：只有直接超管可设置 / 变更。
 * 值未变化时不拦截，避免普通资料更新被误伤。
 */
async function assertThreeMemberFieldAllowed(ctx, {
  hasField = false,
  nextRole,
  currentRole = null,
} = {}) {
  if (!hasField) return;
  const normalizedNext = String(nextRole || '').trim();
  const normalizedCurrent = String(currentRole || '').trim();
  if (normalizedNext === normalizedCurrent) return;
  if (await isRootActor(ctx)) return;
  throw guardError('只有直接超级管理员可以设置三员身份', {
    error_code: 'ROOT_OBJECT_FORBIDDEN',
  });
}

/**
 * 控制器便捷封装：执行守卫；若守卫以 400 / 403 拒绝，直接写入响应并返回 false。
 */
async function enforce(ctx, task) {
  try {
    await task();
    return true;
  } catch (error) {
    const status = Number(error?.status);
    if (status === 400 || status === 403) {
      ctx.status = status;
      ctx.body = {
        code: status,
        message: error.message,
        ...(error.error_code ? { error_code: error.error_code } : {}),
        data: null,
      };
      return false;
    }
    throw error;
  }
}

module.exports = {
  SUPER_ADMIN_ROLE_CODE,
  isSuperAdminRole,
  isRootActor,
  assertRoleCreateAllowed,
  assertRoleMutationAllowed,
  assertUserMutationAllowed,
  assertUserRoleAssignmentAllowed,
  assertDepartmentRoleAssignmentAllowed,
  assertThreeMemberFieldAllowed,
  enforce,
};
