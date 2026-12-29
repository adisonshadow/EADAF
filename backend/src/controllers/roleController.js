const { Role, Permission, RolePermission, sequelize, User, Application } = require('../models');
const { Op } = require('sequelize');
const { v4: uuidv4, validate: isUuid } = require('uuid');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { syncRolePermissionsToGrants } = require('../services/permissions/userPermissionService');
const iamRootGuard = require('../services/permissions/iamRootGuard');
const appPermissions = require('../services/applicationPermissionsService');

const APP_ROLE_BINDING_CAP = appPermissions.CAPABILITY.ROLE_BINDING;
const ROLE_APPLICATION_ATTRIBUTES = ['application_id', 'code', 'name', 'status'];

function normalizeApplicationIdsInput(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    throw appPermissions.httpError('application_ids 必须为数组', 400);
  }
  const ids = [];
  for (const item of raw) {
    const id = String(item ?? '').trim();
    if (!id) continue;
    if (!isUuid(id)) {
      throw appPermissions.httpError(`application_ids 包含非法 UUID：${id}`, 400);
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function formatApplicationRef(app) {
  const row = typeof app?.toJSON === 'function' ? app.toJSON() : (app || {});
  return {
    application_id: String(row.application_id || ''),
    code: row.code || '',
    name: row.name || '',
    status: row.status || '',
  };
}

function serializeRole(role) {
  const data = typeof role?.toJSON === 'function' ? role.toJSON() : { ...(role || {}) };
  const applications = Array.isArray(data.applications)
    ? data.applications.map(formatApplicationRef)
    : [];
  return {
    ...data,
    applications,
    application_ids: applications.map((app) => app.application_id).filter(Boolean),
  };
}

async function loadApplicationBindings(targetIds) {
  if (!targetIds.length) return [];
  const rows = await Application.findAll({
    where: { application_id: { [Op.in]: targetIds } },
    attributes: ROLE_APPLICATION_ATTRIBUTES,
  });
  if (rows.length !== targetIds.length) {
    const found = new Set(rows.map((row) => String(row.application_id)));
    const missing = targetIds.filter((id) => !found.has(String(id)));
    throw appPermissions.httpError(`部分平台应用不存在：${missing.join('、')}`, 400);
  }
  return rows;
}

/**
 * 角色侧「绑定平台应用」写入校验（与组织「绑定平台应用」对称）：
 * - 仅直接超管可把 SUPER_ADMIN 角色绑定平台应用（且不允许新增）；
 * - 非超管需要 console:application:role_binding，并逐应用校验管理范围；
 * - 非超管只能绑定权限不超过自己上限的角色；
 * - 不能修改系统内置应用 EADAF 的绑定（R0 除外）；
 * - 只增删发生变化的绑定；未变化时不额外要求应用管理能力。
 */
async function prepareApplicationBindingWrite(ctx, { role = null, applicationIdsInput = null }) {
  const currentApps = role
    ? await role.getApplications({ attributes: ROLE_APPLICATION_ATTRIBUTES })
    : [];
  const currentIds = currentApps.map((app) => String(app.application_id || '')).filter(Boolean);
  if (applicationIdsInput === null) {
    return { changed: false, currentApps, targetApps: currentApps, currentIds, targetIds: currentIds };
  }
  const targetIds = applicationIdsInput;
  const currentSet = new Set(currentIds);
  const targetSet = new Set(targetIds);
  const changed = currentSet.size !== targetSet.size
    || [...currentSet].some((id) => !targetSet.has(id))
    || [...targetSet].some((id) => !currentSet.has(id));
  if (!changed) {
    return { changed: false, currentApps, targetApps: currentApps, currentIds, targetIds };
  }

  const operator = await appPermissions.resolveOperatorFromCtx(ctx);
  const roleIsSuperAdmin = Boolean(role) && String(role.code || '').toUpperCase() === 'SUPER_ADMIN';
  if (roleIsSuperAdmin) {
    if (targetIds.length) {
      throw appPermissions.httpError('SUPER_ADMIN 角色不能绑定平台应用', 400);
    }
    if (!operator.isRoot) {
      throw appPermissions.httpError('只有直接超级管理员可以调整 SUPER_ADMIN 角色的平台应用绑定', 403);
    }
    return { changed: true, currentApps, targetApps: [], currentIds, targetIds };
  }

  if (!operator.isRoot) {
    const allowed = await appPermissions.operatorHasCapability(operator, APP_ROLE_BINDING_CAP);
    if (!allowed) {
      throw appPermissions.httpError('绑定平台应用需要能力：console:application:role_binding', 403);
    }
  }
  if (role) {
    await appPermissions.assertApplicationRolesBindable(operator, [role]);
  }

  const targetApps = await loadApplicationBindings(targetIds);
  const affectedIds = [...new Set([...currentIds, ...targetIds])];
  for (const appId of affectedIds) {
    const app = targetApps.find((row) => String(row.application_id) === String(appId))
      || await Application.findByPk(appId, { attributes: ROLE_APPLICATION_ATTRIBUTES });
    if (!app) continue;
    appPermissions.assertSystemApplicationMutable(app, operator);
    await appPermissions.resolveAppCapabilityAccess(ctx, appId, APP_ROLE_BINDING_CAP, { operator });
  }
  return { changed: true, currentApps, targetApps, currentIds, targetIds };
}

class RoleController {
  // 创建角色
  static async create(ctx) {
    console.log('创建角色请求体:', JSON.stringify(ctx.request.body, null, 2));
    const { role_name, code, description } = ctx.request.body;
    if (!(await iamRootGuard.enforce(ctx, () => iamRootGuard.assertRoleCreateAllowed(ctx, { code })))) {
      return;
    }

    // 验证必填字段
    if (!role_name || !code) {
      console.log('参数验证失败:', {
        role_name: role_name,
        code: code,
        role_name_type: typeof role_name,
        code_type: typeof code
      });
      ctx.status = 400;
      ctx.body = {
        code: 400,
        message: '角色名称和编码不能为空',
        debug: {
          received: {
            role_name,
            code,
            description
          },
          validation: {
            role_name_empty: !role_name,
            code_empty: !code
          }
        }
      };
      return;
    }

    try {
      // 检查角色编码是否已存在
      console.log('检查角色编码是否存在:', code);
      const existingRole = await Role.findOne({
        where: { code }
      });

      if (existingRole) {
        console.log('角色编码已存在:', {
          existing_role: existingRole.toJSON()
        });
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '角色编码已存在',
          debug: {
            existing_role: existingRole.toJSON()
          }
        };
        return;
      }

      const applicationIdsInput = normalizeApplicationIdsInput(
        ctx.request.body.application_ids ?? ctx.request.body.applicationIds,
      );
      const binding = await prepareApplicationBindingWrite(ctx, {
        applicationIdsInput,
      });

      // 创建角色
      console.log('开始创建角色:', {
        role_name,
        code,
        description,
        status: 'ACTIVE'
      });
      const role = await sequelize.transaction(async (transaction) => {
        const created = await Role.create({
          role_id: uuidv4(),
          role_name,
          code,
          description,
          status: 'ACTIVE'
        }, { transaction });
        if (binding.changed && binding.targetApps.length) {
          await created.setApplications(binding.targetApps, { transaction });
        }
        return created;
      });
      const applications = binding.changed
        ? binding.targetApps.map(formatApplicationRef)
        : [];
      const applicationIds = applications.map((app) => app.application_id).filter(Boolean);

      console.log('角色创建成功:', role.toJSON());
      ctx.state.auditContext = {
        resource_id: role.role_id,
        resource_name: role.role_name,
        new_data: {
          role_id: role.role_id,
          role_name: role.role_name,
          code: role.code,
          description: role.description,
          status: role.status,
          ...(applicationIdsInput !== null ? { application_ids: applicationIds } : {}),
        },
      };
      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '角色创建成功',
        data: {
          ...serializeRole(role),
          applications,
          application_ids: applicationIds,
        }
      };
    } catch (error) {
      if (error?.status === 400 || error?.status === 403) {
        ctx.status = error.status;
        ctx.body = {
          code: error.status,
          message: error.message,
          ...(error.error_code ? { error_code: error.error_code } : {}),
          data: null,
        };
        return;
      }
      console.error('创建角色失败:', {
        error: {
          name: error.name,
          message: error.message,
          stack: error.stack
        },
        request_body: ctx.request.body
      });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '创建角色失败',
        debug: {
          error_name: error.name,
          error_message: error.message,
          request_body: ctx.request.body
        }
      };
    }
  }

  // 获取角色列表
  static async list(ctx) {
    const { page = 1, size = 10, status } = ctx.query;
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const sizeNum = parseInt(size, 10) || 10;

    try {
      const where = {
        deleted_at: null  // 只查询未删除的角色
      };
      if (status) {
        where.status = status;
      }

      const queryOptions = {
        where,
        order: [['created_at', 'DESC']],
        include: [
          {
            model: Permission,
            through: { attributes: [] }
          },
          {
            model: Application,
            as: 'applications',
            attributes: ROLE_APPLICATION_ATTRIBUTES,
            through: { attributes: [] },
            required: false,
          },
        ]
      };

      if (sizeNum === -1) {
        const rows = await Role.findAll(queryOptions);
        ctx.status = 200;
        ctx.body = {
          code: 200,
          message: '获取角色列表成功',
          data: {
            total: rows.length,
            items: rows.map(serializeRole),
            page: 1,
            size: rows.length
          }
        };
        return;
      }

      const { count, rows } = await Role.findAndCountAll({
        ...queryOptions,
        offset: (pageNum - 1) * sizeNum,
        limit: sizeNum,
      });

      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '获取角色列表成功',
        data: {
          total: count,
          items: rows.map(serializeRole),
          page: pageNum,
          size: sizeNum
        }
      };
    } catch (error) {
      console.error('获取角色列表失败:', error);
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取角色列表失败'
      };
    }
  }

  // 获取角色详情
  static async getById(ctx) {
    const { role_id } = ctx.params;

    try {
      const role = await Role.findOne({
        where: {
          role_id,
          deleted_at: null  // 只查询未删除的角色
        },
        include: [
          {
            model: Permission,
            through: { attributes: [] }
          },
          {
            model: Application,
            as: 'applications',
            attributes: ROLE_APPLICATION_ATTRIBUTES,
            through: { attributes: [] },
            required: false,
          },
        ]
      });

      if (!role) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '角色不存在'
        };
        return;
      }

      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '获取角色详情成功',
        data: serializeRole(role)
      };
    } catch (error) {
      console.error('获取角色详情失败:', error);
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取角色详情失败'
      };
    }
  }

  // 更新角色
  static async update(ctx) {
    const { role_id } = ctx.params;
    const { role_name, description, status } = ctx.request.body;

    try {
      const role = await Role.findByPk(role_id);
      if (!role) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '角色不存在'
        };
        return;
      }

      if (!(await iamRootGuard.enforce(ctx, () => iamRootGuard.assertRoleMutationAllowed(ctx, role, {
        action: 'update',
        nextStatus: status,
      })))) {
        return;
      }

      const applicationIdsInput = normalizeApplicationIdsInput(
        ctx.request.body.application_ids ?? ctx.request.body.applicationIds,
      );
      const binding = await prepareApplicationBindingWrite(ctx, {
        role,
        applicationIdsInput,
      });

      // 记录更新前的数据
      const oldData = {
        role_name: role.role_name,
        description: role.description,
        status: role.status,
        ...(applicationIdsInput !== null ? { application_ids: binding.currentIds } : {}),
      };

      // 更新角色信息；平台应用绑定与角色信息在同一事务内提交
      await sequelize.transaction(async (transaction) => {
        await role.update({
          role_name,
          description,
          status
        }, { transaction });
        if (binding.changed) {
          await role.setApplications(binding.targetApps, { transaction });
        }
      });
      const applications = (applicationIdsInput !== null ? binding.targetApps : binding.currentApps)
        .map(formatApplicationRef);
      const applicationIds = applications.map((app) => app.application_id).filter(Boolean);

      ctx.state.auditContext = {
        resource_id: role_id,
        resource_name: role.role_name,
        old_data: oldData,
        new_data: {
          role_name,
          description,
          status,
          ...(applicationIdsInput !== null ? { application_ids: applicationIds } : {}),
        },
      };

      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '角色更新成功',
        data: {
          ...serializeRole(role),
          applications,
          application_ids: applicationIds,
        }
      };
    } catch (error) {
      if (error?.status === 400 || error?.status === 403) {
        ctx.status = error.status;
        ctx.body = {
          code: error.status,
          message: error.message,
          ...(error.error_code ? { error_code: error.error_code } : {}),
          data: null,
        };
        return;
      }
      console.error('更新角色失败:', error);
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '更新角色失败'
      };
    }
  }

  // 删除角色
  static async delete(ctx) {
    const { role_id } = ctx.params;

    try {
      // 检查角色是否存在
      const role = await Role.findOne({ 
        where: { role_id: role_id }
      });
      
      if (!role) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '角色不存在'
        };
        return;
      }

      if (!(await iamRootGuard.enforce(ctx, () => iamRootGuard.assertRoleMutationAllowed(ctx, role, {
        action: 'delete',
      })))) {
        return;
      }

      // 记录删除前的数据
      const oldData = {
        role_name: role.role_name,
        code: role.code,
        description: role.description,
        status: role.status,
        deleted_at: role.deleted_at
      };

      // 执行软删除
      await role.softDelete();

      ctx.state.auditContext = {
        resource_id: role_id,
        resource_name: oldData.role_name,
        old_data: oldData,
        new_data: {
          deleted_at: new Date(),
        },
      };

      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '角色删除成功'
      };
    } catch (error) {
      console.error('删除角色失败:', error);
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '删除角色失败'
      };
    }
  }

  // 给角色分配权限
  static async assignPermissions(ctx) {
    const { role_id } = ctx.params;
    const { permission_ids } = ctx.request.body;

    if (!Array.isArray(permission_ids)) {
      ctx.status = 400;
      ctx.body = {
        code: 400,
        message: '权限ID列表格式不正确'
      };
      return;
    }

    try {
      const role = await Role.findByPk(role_id);
      if (!role) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '角色不存在'
        };
        return;
      }

      if (!(await iamRootGuard.enforce(ctx, () => iamRootGuard.assertRoleMutationAllowed(ctx, role, {
        action: 'update',
        nextStatus: role.status,
      })))) {
        return;
      }

      // 验证所有权限是否存在
      const permissions = await Permission.findAll({
        where: {
          permission_id: {
            [Op.in]: permission_ids
          }
        }
      });

      if (permissions.length !== permission_ids.length) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '部分权限ID不存在'
        };
        return;
      }

      // 使用事务确保数据一致性
      await sequelize.transaction(async (t) => {
        // 先删除该角色的所有现有权限
        await RolePermission.destroy({
          where: { role_id },
          transaction: t
        });

        // 添加新的权限关联
        const rolePermissions = permission_ids.map(permission_id => ({
          role_id,
          permission_id,
          created_at: new Date(),
          updated_at: new Date()
        }));

        await RolePermission.bulkCreate(rolePermissions, { transaction: t });

        // 权限 v3：旧 role_permissions 仍写（兼容一个版本），同时把 MENU/BUTTON 同步为
        // subject_type='role' 的 grants；授权上限 / 目标保护由统一引擎校验，失败则整体回滚。
        await syncRolePermissionsToGrants(role_id, {
          actor: {
            userId: ctx.state.user?.user_id || ctx.state.user?.id || null,
            rootBypass: ctx.state.isDeveloperSecret === true || Boolean(ctx.state.developerSecret),
          },
          transaction: t,
        });
      });

      ctx.state.auditContext = {
        resource_id: role_id,
        resource_name: role.role_name,
        new_data: { permission_ids },
      };

      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '权限成功'
      };
    } catch (error) {
      console.error('分配权限失败:', error);
      const status = Number(error?.status) || 500;
      ctx.status = status;
      ctx.body = {
        code: status,
        message: status >= 500 ? '分配权限失败' : (error?.message || '分配权限失败'),
        ...(error?.error_code ? { error_code: error.error_code } : {}),
      };
    }
  }

  // 批量更新角色权限
  static async updatePermissions(ctx) {
    const { role_id } = ctx.params;
    const { add_permissions = [], remove_permissions = [] } = ctx.request.body;

    if (!Array.isArray(add_permissions) || !Array.isArray(remove_permissions)) {
      ctx.status = 400;
      ctx.body = {
        code: 400,
        message: '权限列表格式不正确'
      };
      return;
    }

    try {
      const role = await Role.findByPk(role_id);
      if (!role) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '角色不存在'
        };
        return;
      }

      if (!(await iamRootGuard.enforce(ctx, () => iamRootGuard.assertRoleMutationAllowed(ctx, role, {
        action: 'update',
        nextStatus: role.status,
      })))) {
        return;
      }

      await sequelize.transaction(async (t) => {
        // 添加新权限
        if (add_permissions.length > 0) {
          const newRolePermissions = add_permissions.map(permission_id => ({
            role_id,
            permission_id,
            created_at: new Date(),
            updated_at: new Date()
          }));
          await RolePermission.bulkCreate(newRolePermissions, { transaction: t });
        }

        // 移除指定权限
        if (remove_permissions.length > 0) {
          await RolePermission.destroy({
            where: {
              role_id,
              permission_id: {
                [Op.in]: remove_permissions
              }
            },
            transaction: t
          });
        }

        // 权限 v3：仅同步本次增删涉及的 MENU/BUTTON 权限为 role grants
        await syncRolePermissionsToGrants(role_id, {
          actor: {
            userId: ctx.state.user?.user_id || ctx.state.user?.id || null,
            rootBypass: ctx.state.isDeveloperSecret === true || Boolean(ctx.state.developerSecret),
          },
          transaction: t,
          changedPermissionIds: [...add_permissions, ...remove_permissions],
        });
      });

      ctx.state.auditContext = {
        resource_id: role_id,
        resource_name: role.role_name,
        new_data: { add_permissions, remove_permissions },
      };

      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '权限更新成功'
      };
    } catch (error) {
      console.error('更新权限失败:', error);
      const status = Number(error?.status) || 500;
      ctx.status = status;
      ctx.body = {
        code: status,
        message: status >= 500 ? '更新权限失败' : (error?.message || '更新权限失败'),
        ...(error?.error_code ? { error_code: error.error_code } : {}),
      };
    }
  }

  // 检查用户是否拥有某个权限
  static async checkUserPermission(ctx) {
    const { user_id } = ctx.params;
    const { permission_code } = ctx.query;

    if (!permission_code) {
      ctx.status = 400;
      ctx.body = {
        code: 400,
        message: '权限编码不能为空'
      };
      return;
    }

    try {
      const user = await User.findByPk(user_id, {
        include: [{
          model: Role,
          include: [{
            model: Permission,
            where: {
              code: permission_code
            }
          }]
        }]
      });

      if (!user) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '用户不存在'
        };
        return;
      }

      // 检查用户是否通过任何角色拥有该权限
      const hasPermission = user.Roles.some(role => role.Permissions.length > 0);

      ctx.status = 200;
      ctx.body = {
        code: 200,
        message: '权限检查成功',
        data: {
          has_permission: hasPermission
        }
      };
    } catch (error) {
      console.error('检查权限失败:', error);
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '检查权限失败'
      };
    }
  }
}

module.exports = RoleController;
