'use strict';

/**
 * 应用侧「组织范围」控制器：查看 / 绑定 / 解绑 / 新建并绑定。
 *
 * 读写同一张 `department_applications`（与组织架构页一致）：
 * - 查看：console:application:organization:read；
 * - 写入：console:application:organization:manage + console:application:user_access，
 *   并受应用范围（appIds）、应用权限上限（appPermissionCeiling 覆盖当前运行时权限）、
 *   legacy_exempt 仅 R0、组织范围（management_scope.orgIds）约束；
 * - 写操作同时记录应用侧与组织侧操作日志。
 */

const { validate: isUuid } = require('uuid');
const { Application, sequelize } = require('../models');
const logger = require('../utils/logger');
const perms = require('../services/applicationPermissionsService');
const orgBinding = require('../services/applicationOrgBindingService');

const { CAPABILITY } = perms;

function respondError(ctx, error, fallbackMessage) {
  const status = Number(error?.status) || 500;
  if (status >= 500) {
    logger.error(fallbackMessage, { error: error?.message, stack: error?.stack });
  }
  ctx.status = status;
  ctx.body = {
    code: status,
    message: error?.message || fallbackMessage,
    data: error?.data ?? null,
  };
}

async function findApplicationOr404(ctx) {
  const { id } = ctx.params;
  if (!isUuid(String(id || ''))) throw perms.httpError('应用不存在', 404);
  const application = await Application.findByPk(id);
  if (!application) throw perms.httpError('应用不存在', 404);
  return application;
}

function ensureConfigurableSystemApplication(application, operator) {
  // 系统内置应用的权限与服务端身份由 R0 维护；组织范围不参与其特殊能力，写操作一律拒绝
  if (perms.isSystemApplication(application)) {
    throw perms.httpError('系统内置应用 EADAF 不支持配置组织范围', 403);
  }
  perms.assertSystemApplicationMutable(application, operator);
}

/** 组织侧操作日志：让组织架构页也能看到应用侧绑定 / 解绑 / 新建变化 */
async function writeDepartmentSideAudit(ctx, {
  action, application, department, oldData = null, extra = {},
}) {
  try {
    const { resolveOperator } = require('../services/operationAudit/resolveOperator');
    const { clientIp } = require('../services/operationAudit/clientIp');
    const { writeOperationLog } = require('../services/operationAudit/writeOperationLog');
    const operator = resolveOperator(ctx);
    await writeOperationLog({
      operator_id: operator.operator_id,
      operator_name: operator.operator_name,
      operator_type: operator.operator_type,
      application_id: null,
      domain: 'department',
      operation_type: action === 'create_and_bind' ? 'CREATE' : 'UPDATE',
      resource_type: 'department',
      resource_id: String(department?.department_id || ''),
      resource_name: department?.name || null,
      old_data: oldData,
      new_data: {
        action,
        application_id: String(application.application_id),
        application_code: application.code,
        application_name: application.name,
        ...extra,
      },
      status: 'SUCCESS',
      ip: clientIp(ctx),
      user_agent: String(ctx.get('user-agent') || '').slice(0, 500),
      trace_id: ctx.state?.traceId ?? null,
      request_summary: {
        method: ctx.method,
        path: ctx.path,
        statusCode: ctx.status || 200,
        bodyKeys: [],
      },
    });
  } catch (error) {
    logger.warn('写入组织侧操作日志失败', { error: error.message });
  }
}

async function buildOrganizationScopeAccess(ctx, access) {
  const scopes = [access.mainScope, access.userAccessScope].filter(Boolean);
  return orgBinding.resolveAllowedOrganizationIds(scopes);
}

class ApplicationOrganizationController {
  /** GET /applications/:id/organizations */
  static async list(ctx) {
    try {
      const application = await findApplicationOr404(ctx);
      const { operator, scope: readScope } = await perms.resolveAppCapabilityAccess(
        ctx,
        application.application_id,
        CAPABILITY.ORGANIZATION_READ,
      );
      const data = await orgBinding.listApplicationOrganizations(application);

      // 组织范围限制：只用于标注（列表仍保留全部绑定，避免隐藏已失效 / 越界绑定）；
      // 越界组织的解绑会被写接口拒绝。
      let allowed = { all: true, allowedIds: null };
      if (!operator.isRoot && readScope && Array.isArray(readScope.orgIds)) {
        allowed = await orgBinding.resolveAllowedOrganizationIds([readScope]);
      }
      const items = data.items.map((item) => ({
        ...item,
        within_management_scope: allowed.all ? true : allowed.allowedIds.has(String(item.department_id)),
      }));

      ctx.body = {
        code: 200,
        message: 'success',
        data: { ...data, items, total: items.length, readOnly: Boolean(data.isSystemApplication) },
      };
    } catch (error) {
      respondError(ctx, error, '获取应用组织范围失败');
    }
  }

  /** POST /applications/:id/organizations  body { department_ids: [] } */
  static async bind(ctx) {
    try {
      const application = await findApplicationOr404(ctx);
      const operator = await perms.resolveOperatorFromCtx(ctx);
      ensureConfigurableSystemApplication(application, operator);

      const existingRows = await perms.loadExistingPermissionRows(application.application_id);
      const existingItems = perms.normalizeExistingItems(existingRows);
      const access = await perms.assertCanManageApplication(ctx, {
        application,
        capabilityCode: CAPABILITY.ORGANIZATION_MANAGE,
        existingItems,
        requireUserAccess: true,
        requireCeiling: true,
      });

      const body = ctx.request.body || {};
      const departmentsInput = body.department_ids !== undefined ? body.department_ids : body.departmentIds;
      const departmentIds = orgBinding.normalizeIdList(departmentsInput, 'department_ids');
      if (!departmentIds.length) throw perms.httpError('department_ids 不能为空', 400);

      const allowed = await buildOrganizationScopeAccess(ctx, access);
      orgBinding.assertOrganizationAllowed(allowed, departmentIds, { action: '绑定' });

      const beforeBinding = await orgBinding.listApplicationOrganizations(application);
      let result;
      await sequelize.transaction(async (transaction) => {
        result = await orgBinding.bindApplicationDepartments(application, departmentIds, { transaction });
      });

      const list = await orgBinding.listApplicationOrganizations(application);
      const addedSet = new Set(result.added.map(String));
      const addedDepartments = list.items.filter((item) => addedSet.has(String(item.department_id)));

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        old_data: {
          bound_department_ids: beforeBinding.items.map((item) => String(item.department_id)),
        },
        new_data: {
          action: 'bind',
          department_ids: departmentIds,
          added: result.added,
          alreadyBound: result.alreadyBound,
          departments: list.items
            .filter((item) => departmentIds.includes(String(item.department_id)))
            .map((item) => ({
              department_id: item.department_id,
              name: item.name,
              status: item.effective_status,
              unavailable_reason: item.unavailable_reason,
              effectiveCount: item.effectiveCount,
            })),
        },
      };

      for (const dept of addedDepartments) {
        await writeDepartmentSideAudit(ctx, {
          action: 'bind',
          application,
          department: { department_id: dept.department_id, name: dept.name },
          oldData: { bound: false },
          extra: { effectiveCount: dept.effectiveCount },
        });
      }

      ctx.body = {
        code: 200,
        message: result.added.length
          ? `已绑定 ${result.added.length} 个组织`
          : '所选组织均已绑定',
        data: {
          ...list,
          items: list.items.map((item) => ({
            ...item,
            within_management_scope: allowed.all ? true : allowed.allowedIds.has(String(item.department_id)),
          })),
          added: result.added,
          alreadyBound: result.alreadyBound,
          warnings: result.warnings,
          readOnly: false,
        },
      };
    } catch (error) {
      respondError(ctx, error, '绑定应用组织范围失败');
    }
  }

  /** DELETE /applications/:id/organizations/:department_id */
  static async unbind(ctx) {
    try {
      const application = await findApplicationOr404(ctx);
      const operator = await perms.resolveOperatorFromCtx(ctx);
      ensureConfigurableSystemApplication(application, operator);

      const departmentId = String(ctx.params.department_id || '').trim();
      if (!isUuid(departmentId)) throw perms.httpError('组织 ID 格式无效', 400);

      const existingRows = await perms.loadExistingPermissionRows(application.application_id);
      const existingItems = perms.normalizeExistingItems(existingRows);
      const access = await perms.assertCanManageApplication(ctx, {
        application,
        capabilityCode: CAPABILITY.ORGANIZATION_MANAGE,
        existingItems,
        requireUserAccess: true,
        requireCeiling: true,
      });

      const allowed = await buildOrganizationScopeAccess(ctx, access);
      orgBinding.assertOrganizationAllowed(allowed, [departmentId], { action: '解绑' });

      // 解绑前取组织信息，供两侧审计
      const before = (await orgBinding.listApplicationOrganizations(application)).items
        .find((item) => String(item.department_id) === departmentId) || null;

      let result;
      await sequelize.transaction(async (transaction) => {
        result = await orgBinding.unbindApplicationDepartment(application, departmentId, { transaction });
      });

      const list = await orgBinding.listApplicationOrganizations(application);

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        old_data: {
          bound: true,
          department: before ? {
            department_id: before.department_id,
            name: before.name,
            parent_id: before.parent_id,
            effectiveCount: before.effectiveCount,
          } : { department_id: departmentId },
        },
        new_data: { action: 'unbind', removed: true, department_id: departmentId },
      };

      await writeDepartmentSideAudit(ctx, {
        action: 'unbind',
        application,
        department: result.department,
        oldData: {
          bound: true,
          application_id: String(application.application_id),
          application_code: application.code,
          effectiveCount: before?.effectiveCount ?? null,
        },
        extra: { removed: true },
      });

      ctx.body = {
        code: 200,
        message: '已解除组织绑定',
        data: {
          ...list,
          removed: true,
          department: result.department,
          readOnly: false,
        },
      };
    } catch (error) {
      respondError(ctx, error, '解除应用组织绑定失败');
    }
  }

  /** POST /applications/:id/organizations/create  body { name, parent_id?, description?, status? } */
  static async create(ctx) {
    try {
      const application = await findApplicationOr404(ctx);
      const operator = await perms.resolveOperatorFromCtx(ctx);
      ensureConfigurableSystemApplication(application, operator);

      const existingRows = await perms.loadExistingPermissionRows(application.application_id);
      const existingItems = perms.normalizeExistingItems(existingRows);
      const access = await perms.assertCanManageApplication(ctx, {
        application,
        capabilityCode: CAPABILITY.ORGANIZATION_MANAGE,
        existingItems,
        requireUserAccess: true,
        requireCeiling: true,
      });

      const input = orgBinding.normalizeCreateDepartmentInput(ctx.request.body || {});
      const allowed = await buildOrganizationScopeAccess(ctx, access);
      if (!allowed.all) {
        if (input.parent_id) {
          orgBinding.assertOrganizationAllowed(allowed, [input.parent_id], { action: '在该上级组织下新建' });
        } else {
          throw perms.httpError('当前操作者的组织管理范围限定为选定组织，不能新建根组织', 403);
        }
      }

      let created;
      await sequelize.transaction(async (transaction) => {
        created = await orgBinding.createDepartmentForApplication(application, ctx.request.body || {}, { transaction });
      });

      const department = created.department;

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        new_data: {
          action: 'create_and_bind',
          department: {
            department_id: department.department_id,
            name: department.name,
            parent_id: department.parent_id,
            description: department.description,
            status: department.status,
          },
          bound: true,
        },
      };

      await writeDepartmentSideAudit(ctx, {
        action: 'create_and_bind',
        application,
        department,
        extra: {
          name: department.name,
          parent_id: department.parent_id,
          description: department.description,
          status: department.status,
        },
      });

      ctx.status = 201;
      ctx.body = {
        code: 201,
        message: '组织创建并绑定成功',
        data: {
          ...department,
          applications: created.applications,
          bound: true,
          include_descendants: true,
        },
      };
    } catch (error) {
      respondError(ctx, error, '新建并绑定组织失败');
    }
  }
}

module.exports = ApplicationOrganizationController;
