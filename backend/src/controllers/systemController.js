const systemService = require('../services/system/systemService');
const developerSecretService = require('../services/system/developerSecretService');
const integrationKeyService = require('../services/system/integrationKeyService');
const config = require('../config');
const logger = require('../utils/logger');
const { formatApiError } = require('../utils/formatApiError');
const fs = require('fs/promises');

function sendError(ctx, error, fallbackStatus = 500) {
  const formatted = formatApiError(error, { fallbackStatus });
  logger.error(formatted.message, { stack: error?.stack });
  ctx.status = formatted.status;
  ctx.body = {
    code: formatted.code,
    message: formatted.message,
    data: formatted.data,
    ...(formatted.error_code ? { error_code: formatted.error_code } : {}),
  };
}

/** 直接超级管理员（或根等效的开发者密钥）。三员职责不作为根权限。 */
async function isDirectSuperAdmin(ctx) {
  if (ctx.state?.developerSecret) return true;
  const userId = ctx.state?.user?.user_id || ctx.state?.user?.id || null;
  if (!userId) return false;
  return developerSecretService.isSuperAdminUser(userId);
}

class SystemController {
  /**
   * 运行时可配（**公开**，供前端启动时读取；只放非敏感值）。
   *
   * 目的：同一份前端产物可部署到不同环境，不必因为"系统存储桶 code 不同"而重新构建。
   * 前端解析顺序：window.__EADAF_DEPLOY__（部署时覆盖 public/runtime-config.js）> 本接口 > 代码默认值。
   */
  static async getRuntimeConfig(ctx) {
    try {
      ctx.body = {
        code: 200,
        message: 'success',
        data: {
          systemStorageBucketCode: config.storage.systemBucket.code,
        },
      };
    } catch (error) {
      sendError(ctx, error);
    }
  }

  static async getFeatures(ctx) {
    try {
      const data = await systemService.getSystemFeatures();
      const pending = data.threeMemberEnabled
        ? await systemService.getPendingThreeMemberDisable()
        : null;
      let awaitingRootConfirmation = null;
      if (data.threeMemberEnabled) {
        const {
          findAwaitingThreeMemberDisable,
          formatPendingThreeMemberDisable,
        } = require('../services/system/threeMemberApprovalService');
        const row = await findAwaitingThreeMemberDisable();
        awaitingRootConfirmation = row ? formatPendingThreeMemberDisable(row) : null;
      }
      ctx.body = {
        code: 200,
        message: '获取系统功能开关成功',
        data: {
          ...data,
          threeMemberDisablePending: Boolean(pending),
          threeMemberDisableApproval: pending,
          // 安全保密管理员已批准关闭三员、等待直接超管最终确认；审批本身不会执行补授。
          threeMemberDisableAwaitingRootConfirmation: Boolean(awaitingRootConfirmation),
          threeMemberDisableAwaitingRootApproval: awaitingRootConfirmation,
        },
      };
    } catch (error) {
      sendError(ctx, error);
    }
  }

  static async updateFeatures(ctx) {
    try {
      const body = ctx.request.body || {};
      const threeMemberTouched = body.threeMemberEnabled !== undefined
        || body.threeMemberAssignments !== undefined;
      let directSuperAdminCache = null;
      const getDirectSuperAdmin = async () => {
        if (directSuperAdminCache === null) directSuperAdminCache = await isDirectSuperAdmin(ctx);
        return directSuperAdminCache;
      };
      // 三员开关与三员身份指派属于安全基线。
      // - 超管 / 开发者密钥：可开启、关闭、改指派；
      // - 三员中的系统管理员：只能提交「关闭三员管理」，由安全保密管理员审批；
      // - 安全保密管理员：不直接改开关，只在三员 → 审批里处理申请。
      if (threeMemberTouched) {
        const userId = ctx.state.user?.user_id;
        const isSuperAdmin = await getDirectSuperAdmin();
        if (!isSuperAdmin) {
          const { isThreeMemberEnabled, getThreeMemberRole } = require('../services/system/threeMember');
          const { canSubmitThreeMemberChange } = require('../services/system/threeMemberRules');
          const threeMemberEnabled = await isThreeMemberEnabled();
          const allowed = canSubmitThreeMemberChange({
            isSuperAdmin: false,
            threeMemberEnabled,
            threeMemberRole: threeMemberEnabled ? await getThreeMemberRole(userId) : null,
            nextEnabled: body.threeMemberEnabled,
            hasAssignments: body.threeMemberAssignments !== undefined,
          });
          if (!allowed) {
            throw Object.assign(
              new Error('只有超级管理员可以开启三员管理或修改三员身份指派；关闭三员管理需由系统管理员提交、安全保密管理员审批'),
              { status: 403 },
            );
          }
        }
      }
      if (body.threeMemberEnabled === false) {
        const {
          findInFlightThreeMemberDisable,
          queueSystemAdminAction,
        } = require('../services/system/threeMemberApprovalService');
        const isSuperAdmin = await getDirectSuperAdmin();
        if (!isSuperAdmin) {
          const pending = await findInFlightThreeMemberDisable();
          if (pending) {
            ctx.status = 200;
            ctx.body = {
              code: 202,
              message: pending.status === 'awaiting_super_admin'
                ? '关闭三员管理的申请已获安全保密管理员批准，待超级管理员确认执行'
                : '关闭三员管理的申请已在审批中，请等待安全保密管理员处理',
              data: { approvalId: pending.id, summary: pending.summary },
            };
            return;
          }
          // 三员中的系统管理员提交后进入审批；审批只是流程意见，最终关闭与超管晋升
          // 必须由直接超级管理员确认 / 执行（权限 v3 D16）。
          const queued = await queueSystemAdminAction(ctx, {
            actionType: 'disable_three_member',
            summary: '关闭三员管理（审批通过不会自动授予超级管理员，需超级管理员最终确认）',
            payload: {},
          });
          if (queued) return;
        }
      }
      // 开发者密钥是提权入口：R0，只有直接超管 / 开发者密钥本身能开关
      if (body.developerSecretEnabled !== undefined
        && !(await getDirectSuperAdmin())) {
        throw Object.assign(
          new Error('只有超级管理员可以开关开发者密钥功能'),
          { status: 403 },
        );
      }
      const logTouched = body.logRotationReset === true
        || body.logMaxSize !== undefined
        || body.logRetentionDays !== undefined
        || body.logErrorRetentionDays !== undefined
        || body.logZippedArchive !== undefined;
      if (logTouched && body.logRotationReset !== true) {
        const { queueSystemAdminAction } = require('../services/system/threeMemberApprovalService');
        const queued = await queueSystemAdminAction(ctx, {
          actionType: 'log_rotation',
          summary: '修改日志滚动配置',
          payload: {
            features: {
              logMaxSize: body.logMaxSize,
              logRetentionDays: body.logRetentionDays,
              logErrorRetentionDays: body.logErrorRetentionDays,
              logZippedArchive: body.logZippedArchive,
            },
          },
        });
        if (queued) return;
      }
      const authTokenTouched = body.jwtExpiresIn !== undefined || body.jwtRefreshExpiresIn !== undefined;
      if (authTokenTouched && body.jwtExpiresInReset !== true) {
        const { normalizeDuration } = require('../services/system/authTokenSettings');
        if (body.jwtExpiresIn !== undefined) normalizeDuration(body.jwtExpiresIn, '访问令牌有效期');
        if (body.jwtRefreshExpiresIn !== undefined) normalizeDuration(body.jwtRefreshExpiresIn, '刷新令牌有效期');
        const { queueSystemAdminAction } = require('../services/system/threeMemberApprovalService');
        const queued = await queueSystemAdminAction(ctx, {
          actionType: 'auth_token_ttl',
          summary: '修改用户登录有效期',
          payload: {
            features: {
              jwtExpiresIn: body.jwtExpiresIn,
              jwtRefreshExpiresIn: body.jwtRefreshExpiresIn,
            },
          },
        });
        if (queued) return;
      }
      if (body.allowBrowserApiKey !== undefined) {
        const { queueSystemAdminAction } = require('../services/system/threeMemberApprovalService');
        const queued = await queueSystemAdminAction(ctx, {
          actionType: 'allow_browser_api_key',
          summary: body.allowBrowserApiKey ? '允许把 API Key 只保存在浏览器' : '关闭浏览器保存 API Key',
          payload: { features: { allowBrowserApiKey: body.allowBrowserApiKey } },
        });
        if (queued) return;
      }
      const fileStorageTouched = body.fileStorageReset === true
        || body.fileStorage !== undefined;
      if (fileStorageTouched && body.fileStorageReset !== true) {
        const { queueSystemAdminAction } = require('../services/system/threeMemberApprovalService');
        const queued = await queueSystemAdminAction(ctx, {
          actionType: 'file_storage',
          summary: '修改文件存储上传限制',
          payload: { features: { fileStorage: body.fileStorage } },
        });
        if (queued) return;
      }
      let superAdminGrant = null;
      const data = await systemService.updateSystemFeatures(body, {
        skipApproval: Boolean(ctx.state.approvalExecution),
        onThreeMemberDisabled: (grant) => {
          superAdminGrant = grant;
        },
      });
      if (superAdminGrant) {
        ctx.state.auditContext = {
          ...(ctx.state.auditContext || {}),
          new_data: {
            ...(ctx.state.auditContext?.new_data || {}),
            threeMemberEnabled: false,
            superAdminGrant,
          },
        };
      }
      // 直接超管关闭三员时，同步收口此前由系统管理员提交、安全保密管理员已批准的待确认单；
      // 审批本身没有执行任何补授，超管晋升只随本次直接超管操作发生。
      if (
        body.threeMemberEnabled === false
        && data?.threeMemberEnabled === false
        && await getDirectSuperAdmin()
      ) {
        try {
          const { closeThreeMemberDisableApprovalsByRoot } = require('../services/system/threeMemberApprovalService');
          await closeThreeMemberDisableApprovalsByRoot({ ctx, grant: superAdminGrant });
        } catch (error) {
          logger.warn('收口关闭三员待确认审批失败（不影响超管直接关闭）', { message: error.message });
        }
      }
      ctx.body = { code: 200, message: '更新系统功能开关成功', data };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async listDeveloperSecrets(ctx) {
    try {
      const [enabled, items] = await Promise.all([
        systemService.isDeveloperSecretEnabled(),
        developerSecretService.listSecrets(),
      ]);
      ctx.body = {
        code: 200,
        message: '获取开发者密钥列表成功',
        data: { enabled, items },
      };
    } catch (error) {
      sendError(ctx, error);
    }
  }

  static async createDeveloperSecret(ctx) {
    try {
      const creator = ctx.state.developerSecret
        ? { id: ctx.state.developerSecret.created_by, name: `开发者密钥：${ctx.state.developerSecret.name}` }
        : {
            id: ctx.state.user?.user_id || null,
            name: ctx.state.user?.name || ctx.state.user?.username || null,
          };
      const data = await developerSecretService.createSecret({
        name: ctx.request.body?.name,
        createdBy: creator.id,
        createdByName: creator.name,
      });
      ctx.body = {
        code: 200,
        message: '开发者密钥创建成功，请立即复制保存（只显示一次）',
        data: {
          ...data.item,
          secret: data.secret,
        },
      };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async updateDeveloperSecret(ctx) {
    try {
      const data = await developerSecretService.updateSecretStatus(
        ctx.params.id,
        String(ctx.request.body?.status || '').trim().toUpperCase(),
      );
      ctx.body = { code: 200, message: '开发者密钥状态已更新', data };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async deleteDeveloperSecret(ctx) {
    try {
      const data = await developerSecretService.deleteSecret(ctx.params.id);
      ctx.body = { code: 200, message: '开发者密钥已删除', data };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  /* ===== 第三方集成密钥 ===== */

  static async listIntegrationKeys(ctx) {
    try {
      const { applicationId, status } = ctx.query || {};
      const [enabled, items] = await Promise.all([
        integrationKeyService.isIntegrationKeyEnabled(),
        integrationKeyService.listKeys({ applicationId, status }),
      ]);
      ctx.body = {
        code: 200,
        message: '获取集成密钥列表成功',
        data: { enabled, items },
      };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async createIntegrationKey(ctx) {
    try {
      const body = ctx.request.body || {};
      const data = await integrationKeyService.createKey({
        name: body.name,
        code: body.code,
        applicationId: body.applicationId || body.application_id,
        expiresAt: body.expiresAt || body.expires_at,
        rateLimitPerMin: body.rateLimitPerMin ?? body.rate_limit_per_min,
        isDefault: body.isDefault ?? body.is_default,
        remark: body.remark,
        createdBy: ctx.state.user?.user_id || null,
        createdByName: ctx.state.user?.name || ctx.state.user?.username || null,
      });
      ctx.body = {
        code: 200,
        message: '集成密钥创建成功，请复制并妥善保管',
        data: { ...data.item, secret: data.secret },
      };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async getIntegrationKey(ctx) {
    try {
      const item = await integrationKeyService.getKey(ctx.params.id);
      const allowedServices = await integrationKeyService.listAllowedServices(item.applicationId);
      ctx.body = {
        code: 200,
        message: '获取集成密钥详情成功',
        data: { item, allowedServices },
      };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  /**
   * 查看完整明文：仅超级管理员（路由守卫），每次调用写审计并刷新 last_revealed_*。
   * 显式 no-store，避免明文被中间层缓存。
   */
  static async revealIntegrationKeySecret(ctx) {
    try {
      const data = await integrationKeyService.revealSecret(ctx.params.id, {
        revealedBy: ctx.state.user?.user_id || null,
      });
      ctx.set('Cache-Control', 'no-store');
      ctx.body = {
        code: 200,
        message: '获取集成密钥明文成功',
        data: { secret: data.secret, item: data.item },
      };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async updateIntegrationKey(ctx) {
    try {
      const body = ctx.request.body || {};
      const data = await integrationKeyService.updateKey(ctx.params.id, {
        name: body.name,
        remark: body.remark,
        applicationId: body.applicationId ?? body.application_id,
        expiresAt: body.expiresAt ?? body.expires_at,
        rateLimitPerMin: body.rateLimitPerMin ?? body.rate_limit_per_min,
        isDefault: body.isDefault ?? body.is_default,
      });
      ctx.body = { code: 200, message: '集成密钥已更新', data };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async updateIntegrationKeyStatus(ctx) {
    try {
      const body = ctx.request.body || {};
      const data = await integrationKeyService.setStatus(ctx.params.id, body.status);
      ctx.body = { code: 200, message: '集成密钥状态已更新', data };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async deleteIntegrationKey(ctx) {
    try {
      const data = await integrationKeyService.deleteKey(ctx.params.id);
      ctx.body = { code: 200, message: '集成密钥已删除', data };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  /**
   * 重新生成同一把密钥的明文（key_id 不变，旧明文立即失效）。
   * 返回一次明文，仅超级管理员可调（路由用 reveal 守卫）。
   */
  static async regenerateIntegrationKeySecret(ctx) {
    try {
      const data = await integrationKeyService.regenerateSecret(ctx.params.id);
      ctx.set('Cache-Control', 'no-store');
      ctx.body = {
        code: 200,
        message: '集成密钥已重新生成：旧密钥立即失效，请把新密钥发给对方',
        data: { ...data.item, secret: data.secret },
      };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async rotateIntegrationKey(ctx) {    try {
      const data = await integrationKeyService.rotateKey(ctx.params.id, {
        createdBy: ctx.state.user?.user_id || null,
        createdByName: ctx.state.user?.name || ctx.state.user?.username || null,
      });
      ctx.body = {
        code: 200,
        message: '集成密钥已轮换：新密钥请立即复制，旧密钥 7 天后过期',
        data: { ...data.item, secret: data.secret, rotatedFrom: data.rotatedFrom },
      };
    } catch (error) {
      sendError(ctx, error, 400);
    }
  }

  static async listBackups(ctx) {
    try {
      const data = await systemService.listBackups();
      ctx.body = { code: 200, message: '获取备份列表成功', data };
    } catch (error) {
      sendError(ctx, error);
    }
  }

  static async runBackup(ctx) {
    try {
      const data = await systemService.runBackup();
      ctx.body = { code: 200, message: '备份任务已执行', data };
    } catch (error) {
      sendError(ctx, error, 500);
    }
  }

  static async restoreBackup(ctx) {
    const files = ctx.request.files || {};
    const raw = files.file;
    const file = Array.isArray(raw) ? raw[0] : raw;

    if (!file || !file.filepath) {
      ctx.status = 400;
      ctx.body = { code: 400, message: '请上传 .dump 备份文件', data: null };
      return;
    }

    try {
      const { queueSystemAdminAction, holdDumpFile } = require('../services/system/threeMemberApprovalService');
      const held = await holdDumpFile(file.filepath);
      // 路由层已要求直接超级管理员；queueSystemAdminAction 对根主体直接返回 false，
      // 因此超管直接执行。若未来有其他入口残留审批单，审批通过也不会自动恢复备份，
      // 必须由超管在根确认端点最终确认（见 threeMemberApprovalService）。
      const queued = await queueSystemAdminAction(ctx, {
        actionType: 'restore_backup',
        summary: '恢复数据库',
        payload: { filepath: held },
      });
      if (queued) return;
      await fs.unlink(held).catch(() => {});
      const data = await systemService.restoreBackup(file.filepath);
      ctx.body = { code: 200, message: '数据恢复完成', data };
    } catch (error) {
      sendError(ctx, error, 500);
    } finally {
      // 无论成败都清理上传的临时文件
      try {
        await fs.unlink(file.filepath);
      } catch (cleanupError) {
        logger.warn('恢复备份临时文件清理失败', {
          filepath: file.filepath,
          message: cleanupError.message,
        });
      }
    }
  }
}

module.exports = SystemController;
