'use strict';

/**
 * 应用权限读写 / 导入导出控制器。
 *
 * 路由层已做端点能力守卫（requireConsoleCapability）+ 应用令牌拒绝；
 * 本控制器负责资源级校验（应用范围 appIds、appPermissionCeiling、legacy_exempt 仅 R0、
 * 业务 API 变更另需 user_access）与响应组装。
 */

const { Op } = require('sequelize');
const { validate: isUuid } = require('uuid');
const { Application, sequelize } = require('../models');
const logger = require('../utils/logger');
const perms = require('../services/applicationPermissionsService');
const transfer = require('../services/applicationPermissionTransferService');

const { CAPABILITY } = perms;

function respondError(ctx, error, fallbackMessage) {
  const status = Number(error?.status) || (error?.name === 'SequelizeUniqueConstraintError' ? 409 : 500);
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

function ensureNotSystemApplication(application, message) {
  if (perms.isSystemApplication(application)) {
    throw perms.httpError(message || '系统内置应用 EADAF 拥有全部权限且不可修改，不参与应用权限变更', 403);
  }
}

function previewErrorStatus(errors = []) {
  return transfer.resolveImportFailureStatus(errors);
}

function firstErrorMessage(errors = [], fallback = '应用权限校验未通过') {
  const first = (errors || []).find((error) => error && error.message);
  return first?.message || fallback;
}

function publicApplicationRef(application) {
  return {
    applicationId: String(application.application_id),
    code: application.code,
    name: application.name,
  };
}

function emptyPreviewSummary(mode) {
  return {
    mode,
    totalIncoming: 0,
    added: 0,
    existing: 0,
    existed: 0,
    removed: 0,
    invalid: 0,
    forbidden: 0,
    unchanged: 0,
    requiresUserAccess: false,
    canApply: false,
  };
}

class ApplicationPermissionController {
  /** GET /applications/:id/permissions */
  static async getPermissions(ctx) {
    try {
      const application = await findApplicationOr404(ctx);
      await perms.resolveAppCapabilityAccess(ctx, application.application_id, CAPABILITY.PERMISSION_READ);
      const summary = await perms.buildApplicationPermissionSummary(application);
      ctx.body = { code: 200, message: 'success', data: summary };
    } catch (error) {
      respondError(ctx, error, '获取应用权限失败');
    }
  }

  /** PUT /applications/:id/permissions */
  static async updatePermissions(ctx) {
    try {
      const application = await findApplicationOr404(ctx);
      ensureNotSystemApplication(application, '系统内置应用 EADAF 拥有全部权限，不可修改应用权限');

      const payload = perms.parsePermissionPayload(ctx.request.body || {});
      const existingRows = await perms.loadExistingPermissionRows(application.application_id);
      const existingItems = perms.normalizeExistingItems(existingRows);
      const [catalogData, appBound] = await Promise.all([
        perms.loadPermissionCatalog(),
        perms.loadAppBoundOrgScopeCodes(),
      ]);

      const mode = payload.replace ? 'replace' : 'merge';
      const changes = perms.computeBusinessApiChanges({
        mode,
        incomingItems: payload.items,
        existingItems,
      });
      const access = await perms.resolveApplicationWriteContext(ctx, {
        application,
        capabilityCode: CAPABILITY.PERMISSION_UPDATE,
        requireUserAccess: changes.businessChanged,
        existingItems,
      });
      if (changes.businessChanged && !access.hasUserAccess) {
        throw perms.httpError('变更业务 API 的应用权限需要「应用用户访问」能力（console:application:user_access）', 403);
      }

      const plan = perms.buildApplicationPermissionPlan({
        mode,
        incomingItems: payload.items,
        existingItems,
        catalog: catalogData,
        ceilingPolicy: access.ceilingPolicy,
        isSuperAdmin: access.isRoot,
        hasLegacyExempt: existingItems.some((item) => item.legacyExempt),
        hasUserAccess: access.hasUserAccess,
        requireUserAccess: true,
        appBoundOrgCodes: appBound.available ? appBound.codes : null,
      });

      if (!plan.canApply) {
        const status = previewErrorStatus(plan.errors);
        ctx.state.auditContext = {
          resource_id: application.application_id,
          resource_name: application.name,
          old_data: { permissions: transfer.buildPermissionsShape(existingRows) },
          new_data: {
            imported: false,
            mode,
            summary: plan.summary,
            errors: plan.errors,
          },
        };
        ctx.status = status;
        ctx.body = {
          code: status,
          message: firstErrorMessage(plan.errors, '应用权限校验未通过，未写入任何变更'),
          data: {
            summary: plan.summary,
            items: plan.items,
            errors: plan.errors,
            userAccessImpact: plan.userAccessImpact,
          },
        };
        return;
      }

      let saved;
      await sequelize.transaction(async (transaction) => {
        saved = await perms.saveApplicationPermissionPlan({
          application,
          plan,
          operatorId: access.operator.userId,
          transaction,
        });
      });

      const summary = await perms.buildApplicationPermissionSummary(application, {
        catalogData,
        existingRows: saved.rows,
      });

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        old_data: { permissions: transfer.buildPermissionsShape(existingRows) },
        new_data: {
          permissions: transfer.buildPermissionsShape(saved.rows),
          added: plan.added,
          removed: plan.removed,
          userAccessImpact: plan.userAccessImpact,
        },
      };

      ctx.body = {
        code: 200,
        message: '应用权限保存成功',
        data: {
          ...summary,
          diff: {
            added: plan.added,
            removed: plan.removed,
            unchanged: plan.unchanged,
          },
          userAccessImpact: plan.userAccessImpact,
        },
      };
    } catch (error) {
      respondError(ctx, error, '保存应用权限失败');
    }
  }

  /** GET /applications/:id/permissions/export（附件 JSON） */
  static async exportPermissions(ctx) {
    try {
      const application = await findApplicationOr404(ctx);
      await perms.resolveAppCapabilityAccess(ctx, application.application_id, CAPABILITY.PERMISSION_EXPORT);
      ensureNotSystemApplication(application, '系统内置应用 EADAF 拥有全部权限且不可修改，不参与应用权限导出');

      const rows = await perms.loadExistingPermissionRows(application.application_id);
      const document = transfer.buildSingleExportDocument(application, rows);
      const filename = transfer.buildSingleExportFilename(application.code);

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        new_data: {
          exported: true,
          permissions: document.permissions,
        },
      };

      ctx.set('Content-Type', 'application/json; charset=utf-8');
      ctx.set('Content-Disposition', `attachment; filename="${filename}"`);
      ctx.status = 200;
      ctx.body = document;
    } catch (error) {
      respondError(ctx, error, '导出应用权限失败');
    }
  }

  /** 单应用导入的公共准备：解析、能力/范围、目录、预览 */
  static async _prepareSingleImport(ctx) {
    const application = await findApplicationOr404(ctx);
    ensureNotSystemApplication(application, '系统内置应用 EADAF 拥有全部权限且不可修改，不参与应用权限导入');

    const { file, mode } = transfer.parseImportRequest(ctx.request.body || {});
    const parsed = transfer.parseSingleImportDocument(file, { targetApplicationCode: application.code });
    const existingRows = await perms.loadExistingPermissionRows(application.application_id);
    const existingItems = perms.normalizeExistingItems(existingRows);
    const [catalogData, appBound] = await Promise.all([
      perms.loadPermissionCatalog(),
      perms.loadAppBoundOrgScopeCodes(),
    ]);

    const changes = perms.computeBusinessApiChanges({
      mode,
      incomingItems: parsed.items,
      existingItems,
    });
    const access = await perms.resolveApplicationWriteContext(ctx, {
      application,
      capabilityCode: CAPABILITY.PERMISSION_IMPORT,
      requireUserAccess: changes.businessChanged,
      existingItems,
    });

    const preview = transfer.buildParsedImportPreview({
      parsed,
      existingItems,
      catalog: catalogData,
      mode,
      ceilingPolicy: access.ceilingPolicy,
      isSuperAdmin: access.isRoot,
      hasUserAccess: access.hasUserAccess,
      hasLegacyExempt: existingItems.some((item) => item.legacyExempt),
      appBoundOrgCodes: appBound.available ? appBound.codes : null,
    });

    return {
      application,
      mode,
      file,
      parsed,
      existingRows,
      existingItems,
      catalogData,
      appBound,
      access,
      preview,
    };
  }

  /** POST /applications/:id/permissions/import/preview */
  static async importPreview(ctx) {
    try {
      const prepared = await ApplicationPermissionController._prepareSingleImport(ctx);
      const { application, preview, mode } = prepared;

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        new_data: {
          preview: true,
          mode,
          summary: preview.summary,
          errors: preview.errors,
        },
      };

      ctx.body = {
        code: 200,
        message: preview.canApply ? '预览成功' : '预览完成，存在校验问题',
        data: {
          mode,
          application: publicApplicationRef(application),
          file: preview.file,
          summary: preview.summary,
          items: preview.items,
          errors: preview.errors,
          userAccessImpact: preview.userAccessImpact,
          canApply: preview.canApply,
        },
      };
    } catch (error) {
      respondError(ctx, error, '预览应用权限导入失败');
    }
  }

  /** POST /applications/:id/permissions/import */
  static async importPermissions(ctx) {
    try {
      const prepared = await ApplicationPermissionController._prepareSingleImport(ctx);
      const {
        application, preview, existingRows, catalogData, access, mode,
      } = prepared;

      if (!preview.canApply) {
        const status = previewErrorStatus(preview.errors);
        ctx.state.auditContext = {
          resource_id: application.application_id,
          resource_name: application.name,
          new_data: {
            imported: false,
            mode,
            summary: preview.summary,
            errors: preview.errors,
          },
        };
        ctx.status = status;
        ctx.body = {
          code: status,
          message: firstErrorMessage(preview.errors, '导入校验未通过，未写入任何权限'),
          data: {
            applied: false,
            mode,
            application: publicApplicationRef(application),
            summary: preview.summary,
            items: preview.items,
            errors: preview.errors,
            userAccessImpact: preview.userAccessImpact,
            canApply: false,
          },
        };
        return;
      }

      let saved;
      await sequelize.transaction(async (transaction) => {
        saved = await perms.saveApplicationPermissionPlan({
          application,
          plan: preview.plan,
          operatorId: access.operator.userId,
          transaction,
        });
      });

      const currentSummary = await perms.buildApplicationPermissionSummary(application, {
        catalogData,
        existingRows: saved.rows,
      });

      ctx.state.auditContext = {
        resource_id: application.application_id,
        resource_name: application.name,
        old_data: { permissions: transfer.buildPermissionsShape(existingRows) },
        new_data: {
          imported: true,
          mode,
          permissions: transfer.buildPermissionsShape(saved.rows),
          added: preview.plan.added,
          removed: preview.plan.removed,
          summary: {
            ...preview.summary,
            canApply: true,
          },
          errors: [],
          userAccessImpact: preview.userAccessImpact,
        },
      };

      ctx.body = {
        code: 200,
        message: '应用权限导入成功',
        data: {
          applied: true,
          mode,
          application: publicApplicationRef(application),
          summary: {
            ...preview.summary,
            canApply: true,
          },
          items: preview.items,
          errors: [],
          diff: {
            added: preview.plan.added,
            removed: preview.plan.removed,
            unchanged: preview.plan.unchanged,
          },
          userAccessImpact: preview.userAccessImpact,
          permissions: {
            businessApis: currentSummary.businessApis,
            platformApis: currentSummary.platformApis,
            outboundWebhooks: currentSummary.outboundWebhooks,
          },
        },
      };
    } catch (error) {
      respondError(ctx, error, '导入应用权限失败');
    }
  }

  /** POST /applications/permissions/export（批量，附件 JSON） */
  static async batchExport(ctx) {
    try {
      const body = ctx.request.body || {};
      const all = body.all === true || body.all === 'true';
      const rawIds = body.applicationIds !== undefined ? body.applicationIds : body.application_ids;
      const operator = await perms.resolveOperatorFromCtx(ctx);

      let exportScope = null;
      if (!operator.isRoot) {
        if (!operator.userId) throw perms.httpError('应用令牌 / 匿名主体无权导出应用权限', 403);
        // 端点能力已由 requireConsoleCapability('console:application:permission:export') 校验，
        // 这里读取管理范围用于按 appIds 过滤 / 跳过超范围应用。
        exportScope = await perms.getOperatorCapabilityScope(operator, CAPABILITY.PERMISSION_EXPORT);
        if (!exportScope) throw perms.httpError('无法确认操作者的应用导出管理范围，已拒绝操作', 403);
      }

      let requested = [];
      if (all) {
        const rows = await Application.findAll({ order: [['code', 'ASC']] });
        requested = rows.map((row) => ({ application: row }));
      } else {
        if (!Array.isArray(rawIds) || !rawIds.length) {
          throw perms.httpError('请提供 applicationIds（应用 ID 数组）或 all: true', 400);
        }
        const ids = [];
        for (const raw of rawIds) {
          const id = String(raw ?? '').trim();
          if (!id) continue;
          if (!isUuid(id)) throw perms.httpError(`applicationIds 包含非法 UUID：${id}`, 400);
          if (!ids.includes(id)) ids.push(id);
        }
        if (!ids.length) throw perms.httpError('请提供 applicationIds（应用 ID 数组）或 all: true', 400);
        const rows = await Application.findAll({ where: { application_id: { [Op.in]: ids } } });
        const map = new Map(rows.map((row) => [String(row.application_id), row]));
        requested = ids.map((id) => ({ applicationId: id, application: map.get(id) || null }));
      }

      const entries = [];
      const skipped = [];
      for (const item of requested) {
        const application = item.application;
        if (!application) {
          skipped.push({ applicationId: item.applicationId, reason: '应用不存在' });
          continue;
        }
        if (perms.isSystemApplication(application)) {
          skipped.push({
            applicationId: String(application.application_id),
            code: application.code,
            reason: '系统内置应用 EADAF 拥有全部权限且不可修改，不参与应用权限导出',
          });
          continue;
        }
        if (exportScope && !perms.appScopeAllows(exportScope, application.application_id)) {
          skipped.push({
            applicationId: String(application.application_id),
            code: application.code,
            reason: '超出操作者的应用导出管理范围',
          });
          continue;
        }
        let rows;
        try {
          rows = await perms.loadExistingPermissionRows(application.application_id);
        } catch (error) {
          skipped.push({
            applicationId: String(application.application_id),
            code: application.code,
            reason: `读取应用权限失败：${error.message}`,
          });
          continue;
        }
        entries.push({ application, items: rows });
      }

      if (!entries.length) {
        throw perms.httpError('没有可导出的应用权限（所选应用不存在、为系统应用或超出管理范围）', 400, {
          data: { skipped },
        });
      }

      const document = transfer.buildBatchExportDocument(entries, { skipped });
      const filename = transfer.buildBatchExportFilename();

      ctx.state.auditContext = {
        resource_id: 'batch',
        resource_name: '应用权限批量导出',
        new_data: {
          exported: true,
          applicationCodes: entries.map((entry) => entry.application.code),
          skipped,
        },
      };

      ctx.set('Content-Type', 'application/json; charset=utf-8');
      ctx.set('Content-Disposition', `attachment; filename="${filename}"`);
      ctx.status = 200;
      ctx.body = document;
    } catch (error) {
      respondError(ctx, error, '批量导出应用权限失败');
    }
  }

  /**
   * 批量预览/导入公共准备：解析批量文件，按 application.code 映射目标应用，
   * 逐应用生成计划（不写入）。
   */
  static async _prepareBatch(ctx, { forImport = false } = {}) {
    const { file, mode } = transfer.parseImportRequest(ctx.request.body || {});
    const parsed = transfer.parseBatchImportDocument(file);
    const operator = await perms.resolveOperatorFromCtx(ctx);
    const codes = [...new Set(parsed.applications.map((entry) => entry.applicationCode).filter(Boolean))];
    const appRows = codes.length
      ? await Application.findAll({ where: { code: { [Op.in]: codes } } })
      : [];
    const appMap = new Map(appRows.map((row) => [row.code, row]));
    const catalogData = await perms.loadPermissionCatalog();
    const appBound = await perms.loadAppBoundOrgScopeCodes();

    const computed = [];
    for (const entry of parsed.applications) {
      const code = entry.applicationCode;
      const base = {
        applicationCode: code,
        items: entry.invalidItems || [],
        errors: entry.errors || [],
        canApply: false,
        summary: null,
        userAccessImpact: null,
        plan: null,
        app: null,
        existingRows: [],
        existingItems: [],
      };
      if (!code) {
        computed.push({
          ...base,
          status: 'invalid',
          errors: [...base.errors, { code: 'INVALID_APPLICATION_CODE', message: '批量文件项缺少应用 code' }],
        });
        continue;
      }
      const application = appMap.get(code);
      if (!application) {
        computed.push({
          ...base,
          status: 'not_found',
          errors: [...base.errors, { code: 'APPLICATION_NOT_FOUND', message: `目标应用不存在：${code}` }],
        });
        continue;
      }
      base.applicationId = String(application.application_id);
      base.app = application;

      if (perms.isSystemApplication(application)) {
        computed.push({
          ...base,
          status: 'system',
          errors: [...base.errors, { code: 'SYSTEM_APPLICATION', message: '系统内置应用 EADAF 不参与应用权限导入' }],
        });
        continue;
      }
      if (entry.entryError) {
        computed.push({ ...base, status: 'invalid' });
        continue;
      }

      let existingRows;
      try {
        existingRows = await perms.loadExistingPermissionRows(application.application_id);
      } catch (error) {
        computed.push({
          ...base,
          status: 'failed',
          errors: [...base.errors, { code: 'LOAD_FAILED', message: `读取应用现有权限失败：${error.message}` }],
        });
        continue;
      }
      base.existingRows = existingRows;
      base.existingItems = perms.normalizeExistingItems(existingRows);

      const changes = perms.computeBusinessApiChanges({
        mode,
        incomingItems: entry.items,
        existingItems: base.existingItems,
      });

      let access;
      try {
        access = await perms.resolveApplicationWriteContext(ctx, {
          application,
          capabilityCode: CAPABILITY.PERMISSION_IMPORT,
          requireUserAccess: changes.businessChanged,
          existingItems: base.existingItems,
          operator,
        });
      } catch (error) {
        computed.push({
          ...base,
          status: 'forbidden',
          errors: [...base.errors, { code: 'APP_ACCESS_DENIED', status: Number(error.status) || 403, message: error.message }],
        });
        continue;
      }

      const preview = transfer.buildParsedImportPreview({
        parsed: entry,
        existingItems: base.existingItems,
        catalog: catalogData,
        mode,
        ceilingPolicy: access.ceilingPolicy,
        isSuperAdmin: access.isRoot,
        hasUserAccess: access.hasUserAccess,
        hasLegacyExempt: base.existingItems.some((item) => item.legacyExempt),
        appBoundOrgCodes: appBound.available ? appBound.codes : null,
      });

      const forbidden = preview.errors.some((error) => Number(error.status) === 403
        || ['LEGACY_EXEMPT_APP', 'CEILING_CURRENT', 'USER_ACCESS_REQUIRED'].includes(error.code));
      const status = preview.canApply ? (forImport ? 'ok' : 'ok') : (forbidden ? 'forbidden' : 'invalid');
      computed.push({
        ...base,
        status,
        canApply: preview.canApply,
        summary: preview.summary,
        items: preview.items,
        errors: preview.errors,
        userAccessImpact: preview.userAccessImpact,
        plan: preview.plan,
        operator,
        mode,
      });
    }
    return { parsed, mode, computed, operator, catalogData, appBound };
  }

  /** POST /applications/permissions/import/preview（批量） */
  static async batchImportPreview(ctx) {
    try {
      const { parsed, mode, computed } = await ApplicationPermissionController._prepareBatch(ctx, { forImport: false });
      const results = computed.map((entry) => ({
        applicationCode: entry.applicationCode || '',
        ...(entry.applicationId ? { applicationId: entry.applicationId } : {}),
        status: entry.status,
        canApply: entry.canApply,
        summary: entry.summary || emptyPreviewSummary(mode),
        items: entry.items || [],
        errors: entry.errors || [],
        ...(entry.userAccessImpact ? { userAccessImpact: entry.userAccessImpact } : {}),
        ...(entry.status === 'ok' ? {} : {}),
      }));
      const summary = transfer.summarizeBatchResults(results, { mode });
      summary.canApply = summary.ok > 0;
      const errors = parsed.errors || [];

      ctx.state.auditContext = {
        resource_id: 'batch',
        resource_name: '应用权限批量导入预览',
        new_data: { preview: true, mode, summary, errors },
      };

      ctx.body = {
        code: 200,
        message: summary.canApply ? '批量预览成功' : '批量预览完成，存在校验问题',
        data: {
          mode,
          summary,
          applications: results,
          results,
          errors,
          userAccessImpact: {
            available: results.some((result) => result.userAccessImpact?.available),
            addedBusinessApis: [...new Set(results.flatMap((result) => result.userAccessImpact?.addedBusinessApis || []))],
            removedBusinessApis: [...new Set(results.flatMap((result) => result.userAccessImpact?.removedBusinessApis || []))],
            notes: results.flatMap((result) => result.userAccessImpact?.notes || []),
          },
          canApply: summary.canApply,
        },
      };
    } catch (error) {
      respondError(ctx, error, '批量预览应用权限导入失败');
    }
  }

  /** POST /applications/permissions/import（批量，逐应用事务） */
  static async batchImport(ctx) {
    try {
      const { parsed, mode, computed } = await ApplicationPermissionController._prepareBatch(ctx, { forImport: true });
      const results = [];
      let appliedCount = 0;

      for (const entry of computed) {
        const baseResult = {
          applicationCode: entry.applicationCode || '',
          ...(entry.applicationId ? { applicationId: entry.applicationId } : {}),
          items: entry.items || [],
          errors: entry.errors || [],
          canApply: entry.canApply,
          summary: entry.summary || emptyPreviewSummary(mode),
          ...(entry.userAccessImpact ? { userAccessImpact: entry.userAccessImpact } : {}),
        };

        if (entry.status !== 'ok' || !entry.plan || !entry.app) {
          let status;
          if (entry.status === 'not_found') status = 'not_found';
          else if (entry.status === 'system') status = 'skipped';
          else if (entry.status === 'forbidden') status = 'forbidden';
          else status = 'failed';
          results.push({ ...baseResult, status });
          continue;
        }

        try {
          let saved;
          await sequelize.transaction(async (transaction) => {
            saved = await perms.saveApplicationPermissionPlan({
              application: entry.app,
              plan: entry.plan,
              operatorId: entry.operator?.userId || null,
              transaction,
            });
          });
          appliedCount += 1;
          results.push({
            ...baseResult,
            status: 'applied',
            canApply: true,
            summary: { ...baseResult.summary, canApply: true },
            errors: [],
            diff: {
              added: entry.plan.added,
              removed: entry.plan.removed,
              unchanged: entry.plan.unchanged,
            },
            permissions: {
              businessApis: perms.codesByType(perms.normalizeExistingItems(saved.rows), perms.SCOPE_TYPE.BUSINESS_API),
              platformApis: perms.codesByType(perms.normalizeExistingItems(saved.rows), perms.SCOPE_TYPE.PLATFORM_API),
              outboundWebhooks: perms.codesByType(perms.normalizeExistingItems(saved.rows), perms.SCOPE_TYPE.OUTBOUND_WEBHOOK),
            },
          });
        } catch (error) {
          logger.error('批量导入单应用应用权限失败', {
            applicationCode: entry.applicationCode,
            error: error.message,
          });
          results.push({
            ...baseResult,
            status: 'failed',
            canApply: false,
            errors: [...baseResult.errors, { code: 'APPLY_FAILED', message: error.message || '写入应用权限失败' }],
          });
        }
      }

      const summary = transfer.summarizeBatchResults(results, { mode });
      summary.applied = results.filter((result) => result.status === 'applied').length;
      summary.failed = results.filter((result) => ['failed', 'forbidden', 'not_found'].includes(result.status)).length;
      summary.skipped = results.filter((result) => result.status === 'skipped').length;
      summary.ok = 0;
      summary.canApply = appliedCount > 0;
      const failedCount = summary.failed;

      ctx.state.auditContext = {
        resource_id: 'batch',
        resource_name: '应用权限批量导入',
        new_data: {
          imported: true,
          mode,
          summary,
          results: results.map((result) => ({
            applicationCode: result.applicationCode,
            status: result.status,
            errors: result.errors,
          })),
        },
      };

      ctx.body = {
        code: 200,
        message: failedCount === 0
          ? `批量导入完成，已应用 ${appliedCount} 个应用`
          : `批量导入完成：成功 ${appliedCount} 个应用，失败 ${failedCount} 个`,
        data: {
          applied: appliedCount,
          failed: failedCount,
          skipped: summary.skipped,
          mode,
          summary,
          applications: results,
          results,
          errors: parsed.errors || [],
        },
      };
    } catch (error) {
      respondError(ctx, error, '批量导入应用权限失败');
    }
  }
}

module.exports = ApplicationPermissionController;
