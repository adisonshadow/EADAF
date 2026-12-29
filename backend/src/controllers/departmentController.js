const { Department, Role, Application, DepartmentApplication, sequelize } = require('../models');
const User = require('../models/user');
const { Op } = require('sequelize');
const { validate: isUuid } = require('uuid');
const logger = require('../utils/logger');
const { formatRole, assignRolesToEntity, invalidateDepartmentStateCache } = require('../services/roleBindingService');
const { normalizeTemporaryFields, withExpiryState } = require('../services/departmentExpiry');
const iamRootGuard = require('../services/permissions/iamRootGuard');

/** 允许客户端写入的字段（其余一律忽略，避免 is_temporary 之类被顺手改掉） */
const WRITABLE_FIELDS = ['name', 'description', 'parent_id', 'status'];
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const MAX_BOUND_APPLICATIONS = 100;
const DEPARTMENT_TYPES = new Set(['BUSINESS', 'OBSERVER']);

function normalizeDepartmentType(value, fallback = 'BUSINESS') {
  const type = String(value ?? '').trim().toUpperCase();
  if (!type) return fallback;
  if (!DEPARTMENT_TYPES.has(type)) {
    throw Object.assign(new Error('组织类型只能是 BUSINESS / OBSERVER'), { status: 400 });
  }
  return type;
}

function formatApplication(application) {
  const row = application?.toJSON ? application.toJSON() : (application || {});
  if (!row.application_id) return null;
  return {
    application_id: String(row.application_id),
    name: row.name,
    code: row.code,
    status: row.status,
  };
}

/**
 * 校验并解析 application_ids：必须是 UUID 数组，且应用都存在。
 * 空数组表示解绑全部；未传该字段时由调用方决定是否保持原绑定。
 */
async function normalizeApplicationsInput(value, { transaction } = {}) {
  if (!Array.isArray(value)) {
    throw Object.assign(new Error('application_ids 必须为数组'), { status: 400 });
  }
  const ids = [...new Set(value.map((id) => String(id || '').trim()).filter(Boolean))];
  if (ids.length > MAX_BOUND_APPLICATIONS) {
    throw Object.assign(
      new Error(`单个组织最多绑定 ${MAX_BOUND_APPLICATIONS} 个平台应用`),
      { status: 400 },
    );
  }
  for (const id of ids) {
    if (!isUuid(id)) {
      throw Object.assign(new Error('application_ids 包含非法 UUID'), { status: 400 });
    }
  }
  if (!ids.length) return [];
  const applications = await Application.findAll({
    where: { application_id: ids },
    attributes: ['application_id', 'name', 'code', 'status'],
    transaction,
  });
  if (applications.length !== ids.length) {
    throw Object.assign(new Error('部分平台应用不存在'), { status: 400 });
  }
  return applications;
}

function auditSummary(department, applications) {
  const summary = {
    department_id: department.department_id,
    name: department.name,
    description: department.description,
    parent_id: department.parent_id,
    status: department.status,
    department_type: department.department_type,
    is_temporary: department.is_temporary,
    expires_at: department.expires_at,
  };
  if (Array.isArray(applications)) {
    summary.application_ids = applications.map((item) => String(item.application_id)).filter(Boolean);
  }
  return summary;
}


class DepartmentController {
  // 创建部门
  static async create(ctx) {
    try {
      const body = ctx.request.body || {};
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        ctx.status = 400;
        ctx.body = { code: 400, message: '部门名称不能为空', data: null };
        return;
      }

      // 临时组必须有过期时间；常设组会强制清空 expires_at
      const temporaryFields = normalizeTemporaryFields(body, {});
      const departmentType = normalizeDepartmentType(body.department_type, 'BUSINESS');

      // 可选：客户端指定部门 ID（「是否自动创建唯一ID」关闭时），不传则由模型默认 UUIDV4 生成
      const requestedDepartmentId = body.department_id
        ? String(body.department_id).trim()
        : '';
      if (requestedDepartmentId) {
        if (!isUuid(requestedDepartmentId)) {
          ctx.status = 400;
          ctx.body = { code: 400, message: '部门ID格式无效，须为标准 UUID', data: null };
          return;
        }
        const existing = await Department.findByPk(requestedDepartmentId, { paranoid: false });
        if (existing) {
          ctx.status = 400;
          ctx.body = { code: 400, message: '部门ID已存在', data: null };
          return;
        }
      }

      const { department, applications } = await sequelize.transaction(async (transaction) => {
        const created = await Department.create({
          ...(requestedDepartmentId ? { department_id: requestedDepartmentId } : {}),
          name,
          description: body.description,
          parent_id: body.parent_id,
          status: body.status || 'ACTIVE',
          department_type: departmentType,
          ...temporaryFields,
        }, { transaction });

        let boundApplications = [];
        if (hasOwn(body, 'application_ids')) {
          boundApplications = await normalizeApplicationsInput(body.application_ids, { transaction });
          await created.setApplications(boundApplications, { transaction });
        }
        return { department: created, applications: boundApplications };
      });

      const formattedApplications = applications.map(formatApplication).filter(Boolean);

      ctx.state.auditContext = {
        resource_id: department.department_id,
        resource_name: department.name,
        new_data: auditSummary(department, formattedApplications),
      };

      ctx.status = 201;
      ctx.body = {
        code: 201,
        message: '部门创建成功',
        data: {
          ...withExpiryState(department),
          applications: formattedApplications,
          application_ids: formattedApplications.map((item) => item.application_id),
        }
      };
    } catch (error) {
      if (error.status === 400) {
        ctx.status = 400;
        ctx.body = { code: 400, message: error.message, data: null };
        return;
      }
      logger.error('创建部门失败', {
        error: error.message,
        body: ctx.request.body
      });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '创建部门失败',
        error: error.message
      };
    }
  }

  // 获取部门列表
  static async list(ctx) {
    try {
      const { page, size, name, status } = ctx.query;
      const where = {};
      if (name) where.name = { [Op.like]: `%${name}%` };
      if (status) where.status = status;

      // 构建查询选项
      const queryOptions = {
        where,
        order: [['created_at', 'DESC']],
        attributes: [
          'department_id',
          'name',
          'parent_id',
          'status',
          'description',
          'department_type',
          'is_temporary',
          'expires_at',
          'created_at',
          'updated_at',
          'deleted_at'
        ],
        include: [{
          model: Application,
          as: 'applications',
          attributes: ['application_id', 'name', 'code', 'status'],
          through: { attributes: [] },
          required: false,
        }],
      };

      const parsedPage = page != null ? parseInt(page, 10) : null;
      const parsedSize = size != null ? parseInt(size, 10) : null;

      // size=-1 表示不分页，返回全部记录
      if (parsedSize === -1) {
        // 不设置 offset/limit
      } else if (parsedPage && parsedSize) {
        queryOptions.offset = (parsedPage - 1) * parsedSize;
        queryOptions.limit = parsedSize;
      }

      const { count, rows } = await Department.findAndCountAll(queryOptions);

      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          total: count,
          items: rows.map((row) => {
            const state = withExpiryState(row);
            const applications = (state.applications || []).map(formatApplication).filter(Boolean);
            const { applications: _applications, ...rest } = state;
            return {
              ...rest,
              applications,
              application_ids: applications.map((item) => item.application_id),
            };
          }),
          ...(page && size ? {
            current: parseInt(page),
            size: parseInt(size)
          } : {})
        }
      };
    } catch (error) {
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取部门列表失败',
        error: error.message
      };
    }
  }

  // 获取部门详情
  static async getById(ctx) {
    try {
      const { department_id } = ctx.params;

      // 新增：UUID 校验
      if (!isUuid(department_id)) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '部门不存在',
          data: null
        };
        return;
      }

      const department = await Department.findByPk(department_id, {
        include: [{
          model: Role,
          attributes: ['role_id', 'role_name', 'code', 'status'],
          through: { attributes: [] },
          required: false
        }, {
          model: Application,
          as: 'applications',
          attributes: ['application_id', 'name', 'code', 'status'],
          through: { attributes: [] },
          required: false,
        }]
      });

      if (!department) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '部门不存在',
          data: null
        };
        return;
      }

      const state = withExpiryState(department);
      const roles = (state.Roles || []).map(formatRole);
      const applications = (state.applications || []).map(formatApplication).filter(Boolean);

      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          ...state,
          roles,
          role_ids: roles.map((r) => r.role_id),
          applications,
          application_ids: applications.map((item) => item.application_id),
        }
      };
    } catch (error) {
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取部门详情失败',
        error: error.message
      };
    }
  }

  // 获取部门树
  static async getTree(ctx) {
    try {
      // 一次查出全部部门 + 绑定的角色（树里直接展示，避免前端逐节点再请求）
      const allDepartments = await Department.findAll({
        attributes: [
          'department_id',
          'name',
          'parent_id',
          'status',
          'description',
          'department_type',
          'is_temporary',
          'expires_at',
          'created_at',
          'updated_at'
        ],
        include: [{
          model: Role,
          attributes: ['role_id', 'role_name', 'code', 'status'],
          through: { attributes: [] },
          required: false,
        }, {
          model: Application,
          as: 'applications',
          attributes: ['application_id', 'name', 'code', 'status'],
          through: { attributes: [] },
          required: false,
        }],
        order: [['created_at', 'ASC']]
      });

      const nodes = allDepartments.map((department) => {
        const state = withExpiryState(department);
        const roles = (state.Roles || []).map(formatRole);
        const applications = (state.applications || []).map(formatApplication).filter(Boolean);
        const { Roles: _roles, applications: _applications, ...rest } = state;
        return {
          ...rest,
          roles,
          applications,
          application_ids: applications.map((item) => item.application_id),
        };
      });

      // 构建部门树
      const buildTree = (departments, parentId = null) => {
        return departments
          .filter(dept => (dept.parent_id || null) === parentId)
          .map(dept => ({
            ...dept,
            children: buildTree(departments, dept.department_id)
          }));
      };

      const tree = buildTree(nodes);

      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          items: tree
        }
      };
    } catch (error) {
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取部门树失败',
        error: error.message
      };
    }
  }

  // 更新部门
  static async update(ctx) {
    try {
      const { department_id } = ctx.params;
      const body = ctx.request.body || {};

      if (!isUuid(department_id)) {
        ctx.status = 404;
        ctx.body = { code: 404, message: '部门不存在', data: null };
        return;
      }

      const department = await Department.findByPk(department_id);

      if (!department) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '部门不存在',
          data: null
        };
        return;
      }

      const oldApplications = (await department.getApplications({
        attributes: ['application_id', 'name', 'code', 'status'],
      })).map(formatApplication).filter(Boolean);
      const oldData = auditSummary(department, oldApplications);

      // 只接受白名单字段；临时组字段可以单独改（例如只延长过期时间）
      const patch = {};
      for (const key of WRITABLE_FIELDS) {
        if (hasOwn(body, key)) patch[key] = body[key];
      }
      if (hasOwn(body, 'is_temporary') || hasOwn(body, 'expires_at')) {
        Object.assign(patch, normalizeTemporaryFields(body, department));
      }
      if (hasOwn(body, 'department_type')) {
        patch.department_type = normalizeDepartmentType(
          body.department_type,
          department.department_type || 'BUSINESS',
        );
      }

      let nextApplications = oldApplications;
      if (hasOwn(body, 'application_ids')) {
        await sequelize.transaction(async (transaction) => {
          await department.update(patch, { transaction });
          const applications = await normalizeApplicationsInput(body.application_ids, { transaction });
          await department.setApplications(applications, { transaction });
          nextApplications = applications.map(formatApplication).filter(Boolean);
        });
      } else {
        await department.update(patch);
      }
      invalidateDepartmentStateCache(department_id);

      ctx.state.auditContext = {
        resource_id: department_id,
        resource_name: department.name,
        old_data: oldData,
        new_data: auditSummary(department, nextApplications),
      };

      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          ...withExpiryState(department),
          applications: nextApplications,
          application_ids: nextApplications.map((item) => item.application_id),
        }
      };
    } catch (error) {
      if (error.status === 400) {
        ctx.status = 400;
        ctx.body = { code: 400, message: error.message, data: null };
        return;
      }
      if (error.name === 'SequelizeUniqueConstraintError') {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '部门编码已存在',
          error: error.message
        };
      } else {
        ctx.status = 500;
        ctx.body = {
          code: 500,
          message: '更新部门失败',
          error: error.message
        };
      }
    }
  }

  // 删除部门
  static async delete(ctx) {
    try {
      const { department_id } = ctx.params;
      const department = await Department.findByPk(department_id);

      if (!department) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: '部门不存在',
          data: null
        };
        return;
      }

      // 检查是否有子部门
      const hasChildren = await Department.count({
        where: { parent_id: department_id }
      });

      if (hasChildren > 0) {
        ctx.status = 400;
        ctx.body = {
          code: 400,
          message: '该部门下存在子部门，无法删除',
          data: null
        };
        return;
      }

      await sequelize.transaction(async (transaction) => {
        // 软删部门后绑定不应残留：否则恢复部门时绑定会"悄悄回来"
        await DepartmentApplication.destroy({
          where: { department_id },
          transaction,
        });
        await department.destroy({ transaction });
      });
      invalidateDepartmentStateCache(department_id);

      ctx.state.auditContext = {
        resource_id: department_id,
        resource_name: department.name,
        old_data: auditSummary(department),
      };
      
      ctx.body = {
        code: 200,
        message: 'success',
        data: null
      };
    } catch (error) {
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '删除部门失败',
        error: error.message
      };
    }
  }

  // 获取部门成员
  static async getMembers(ctx) {
    try {
      const { department_id } = ctx.params;
      const { include_children } = ctx.query;

      let departmentIds = [department_id];

      if (include_children === 'true') {
        const childDepartments = await Department.findAll({
          where: {
            parent_id: department_id
          }
        });
        departmentIds = departmentIds.concat(
          childDepartments.map(dept => dept.department_id)
        );
      }

      const users = await User.findAll({
        where: {
          department_id: departmentIds
        }
      });

      ctx.body = {
        code: 200,
        message: 'success',
        data: users
      };
    } catch (error) {
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: '获取部门成员失败',
        error: error.message
      };
    }
  }

  // 为部门分配角色
  static async assignRoles(ctx) {
    const { department_id } = ctx.params;
    const { role_ids } = ctx.request.body;

    if (!isUuid(department_id)) {
      ctx.status = 404;
      ctx.body = { code: 404, message: '部门不存在', data: null };
      return;
    }

    if (!Array.isArray(role_ids)) {
      ctx.status = 400;
      ctx.body = { code: 400, message: 'role_ids 必须为数组', data: null };
      return;
    }

    try {
      const department = await Department.findByPk(department_id);
      if (!department) {
        ctx.status = 404;
        ctx.body = { code: 404, message: '部门不存在', data: null };
        return;
      }

      if (!(await iamRootGuard.enforce(ctx, () => iamRootGuard.assertDepartmentRoleAssignmentAllowed(ctx, {
        roleIds: role_ids,
      })))) {
        return;
      }

      const roles = await sequelize.transaction((t) =>
        assignRolesToEntity(department, role_ids, { transaction: t })
      );

      ctx.state.auditContext = {
        resource_id: department_id,
        resource_name: department.name,
        new_data: { role_ids },
      };

      ctx.body = {
        code: 200,
        message: '分配成功',
        data: {
          department_id,
          roles
        }
      };
    } catch (error) {
      if (error.status === 400) {
        ctx.status = 400;
        ctx.body = { code: 400, message: error.message, data: null };
        return;
      }
      logger.error('为部门分配角色失败', { error: error.message, department_id });
      ctx.status = 500;
      ctx.body = { code: 500, message: '服务器内部错误', data: null };
    }
  }
}

module.exports = DepartmentController;
