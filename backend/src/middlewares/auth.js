const jwt = require('jsonwebtoken');
const config = require('../config');
const logger = require('../utils/logger');
const Application = require('../models/application');
const User = require('../models/user');
const ssoSession = require('../utils/ssoSession');
const { getPublicKey } = require('../utils/ssoKeys');
const { isSecurityAdminReadOnlyViolation } = require('../services/system/securityAdminReadOnly');

/**
 * 查一个 `?app=` 显式声明的 SSO 应用。
 * 应用必须 ACTIVE + 启用 SSO；不再要求应用密钥（2026-12 起停止用应用密钥签用户 JWT）。
 * @returns {Promise<{application: object}|null>}
 */
async function findSsoSigningApp(applicationId) {
  if (!applicationId) return null;

  const application = await Application.findOne({
    where: {
      application_id: applicationId,
      status: 'ACTIVE',
      sso_enabled: true,
    },
  });

  if (!application) return null;

  return { application };
}

const PLATFORM_CONSOLE_AUDIENCE = 'eadaf-console';

function normalizeAudienceList(aud) {
  if (aud === null || aud === undefined) return [];
  const list = Array.isArray(aud) ? aud : [aud];
  return list.map((value) => String(value ?? '').trim()).filter(Boolean);
}

/**
 * 从**验签后的令牌声明**解析应用归属，纯函数。
 *
 * - 平台 SSO 用户 JWT：`application_id`；
 * - OAuth 访问令牌：`azp`（必须与 `aud` 中的一项一致）或单一非控制台 `aud`；
 * - 平台控制台令牌（`aud=eadaf-console`）没有应用归属。
 *
 * `?app=` 不参与本函数：query 只能用于定位 / 一致性校验，不能建立应用上下文。
 *
 * @param {object} payload 已验签的 JWT payload
 * @returns {{ applicationId: string, source: 'application_id'|'azp'|'aud' }|null}
 */
function extractTrustedApplicationClaim(payload) {
  if (!payload || typeof payload !== 'object') return null;
  // 应用令牌代表应用自身，不走用户令牌的应用归属；且其 type 明确为 application。
  if (payload.type === 'application') return null;

  const applicationId = typeof payload.application_id === 'string'
    ? payload.application_id.trim()
    : (payload.application_id ? String(payload.application_id).trim() : '');
  if (applicationId) return { applicationId, source: 'application_id' };

  const audiences = normalizeAudienceList(payload.aud);
  const azp = typeof payload.azp === 'string' ? payload.azp.trim() : '';
  if (azp) {
    // OAuth：azp 必须同时是令牌受众，避免拿 A 应用的令牌声明 B 应用上下文。
    if (!audiences.includes(azp)) return null;
    return { applicationId: azp, source: 'azp' };
  }

  // 只有 aud 的 OAuth 令牌：排除控制台受众后，只接受单一候选，歧义时不建立上下文。
  const candidates = audiences.filter((value) => value !== PLATFORM_CONSOLE_AUDIENCE);
  if (candidates.length === 1) return { applicationId: candidates[0], source: 'aud' };
  return null;
}

/** 仅返回可信应用 ID；没有可信声明时返回 null（不读取 `?app=`）。 */
function resolveTrustedApplicationId(payload) {
  return extractTrustedApplicationClaim(payload)?.applicationId || null;
}

/**
 * 解析请求的可信应用上下文。
 *
 * - 唯一来源是验签后的声明，`?app=` 只能做一致性校验；
 * - `?app=` 指向的应用与令牌声明不一致 → queryMismatch（调用方 401）；
 * - OAuth 的 `azp` / `aud` 需服务端映射到真实存在、ACTIVE 且启用 SSO 的应用；
 *   平台令牌即使带了有效 `?app=`，也不会建立应用上下文。
 *
 * @param {object} input
 * @param {object} input.payload 已验签 payload
 * @param {{application?: object}|null} [input.queryApp] `?app=` 解析出的应用
 * @param {(applicationId: string) => Promise<{application: object}|null>} [input.findApplication]
 * @returns {Promise<{trustedApplicationId: string|null, queryMismatch: boolean}>}
 */
async function resolveTrustedApplicationContext({ payload, queryApp, findApplication } = {}) {
  const claim = extractTrustedApplicationClaim(payload);
  if (!claim) return { trustedApplicationId: null, queryMismatch: false };

  const queryApplicationId = queryApp?.application?.application_id
    ? String(queryApp.application.application_id)
    : null;
  if (queryApplicationId && queryApplicationId !== String(claim.applicationId)) {
    return { trustedApplicationId: null, queryMismatch: true };
  }

  // 平台 SSO 令牌的 application_id 由平台密钥直接签发，无需再查库；
  // 保留既有行为（应用后续停用由应用组织校验 / 业务判定各自负责）。
  if (claim.source === 'application_id') {
    return { trustedApplicationId: String(claim.applicationId), queryMismatch: false };
  }

  // OAuth azp/aud 只是声明，必须映射到真实应用并确认应用仍可用于 SSO。
  const finder = typeof findApplication === 'function' ? findApplication : findSsoSigningApp;
  let mapped = null;
  try {
    mapped = await finder(claim.applicationId);
  } catch (error) {
    logger.warn('可信应用上下文映射失败', {
      applicationId: claim.applicationId,
      message: error.message,
    });
    mapped = null;
  }
  const mappedId = mapped?.application?.application_id
    ? String(mapped.application.application_id)
    : null;
  return { trustedApplicationId: mappedId, queryMismatch: false };
}

/**
 * 候选验签密钥（纯函数，自检见 scripts/verify-auth-secret-candidates.js）。
 *
 * 2026-12 起用户令牌也由平台密钥签名，应用密钥不再参与验签：
 * - HS256 平台密钥：平台会话 JWT、应用 Token、SSO 用户 JWT；
 * - RS256 公钥：OAuth Phase 2 由 `/oauth/token` 签发的用户令牌。
 *
 * `queryApp` 仅用于把应用元信息带到日志/会话归属，不改变验签密钥。
 *
 * @param {object} input
 * @param {{application: object|null}|null} [input.queryApp] `?app=` 解析出的应用
 * @param {string} input.platformSecret 平台 JWT 对称密钥
 * @param {string} [input.platformPublicKey] 平台 RS256 公钥（PEM）
 * @returns {Array<{key: string, algorithms: string[], application: object|null, source: 'platform'}>}
 */
function buildSecretCandidates({
  queryApp,
  platformSecret,
  platformPublicKey,
} = {}) {
  const HMAC_ALGS = ['HS256', 'HS384', 'HS512'];
  const candidates = [
    {
      key: platformSecret,
      algorithms: HMAC_ALGS,
      application: queryApp?.application || null,
      source: 'platform',
    },
  ];
  if (platformPublicKey) {
    candidates.push({
      key: platformPublicKey,
      algorithms: ['RS256'],
      application: null,
      source: 'platform',
    });
  }
  return candidates.filter((candidate) => Boolean(candidate.key));
}

/**
 * 强制首登改密：初始管理员/被重置密码的账号在改密前只允许访问改密与登出等必要接口。
 * 轻量缓存避免每个请求查库；改密后最多 5 秒生效。
 */
const USER_SECURITY_TTL_MS = 5 * 1000;
const userSecurityCache = new Map();

const PASSWORD_CHANGE_ALLOW_PATTERNS = [
  /^\/api\/v1\/auth(\/|$)/,
  /^\/api\/v1\/users\/[^/]+\/change-password$/,
  /^\/api\/v1\/system\/(features|runtime-config)$/,
  /^\/api\/v1\/applications-public\//,
];

function isPasswordChangeAllowed(method, path) {
  if (String(method).toUpperCase() === 'OPTIONS') return true;
  return PASSWORD_CHANGE_ALLOW_PATTERNS.some((re) => re.test(String(path || '')));
}

async function loadUserSecurityState(userId) {
  const key = String(userId || '');
  if (!key) return null;
  const cached = userSecurityCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < USER_SECURITY_TTL_MS) return cached.state;
  const user = await User.findByPk(userId, {
    attributes: ['user_id', 'status', 'must_change_password', 'three_member_role'],
  });
  const state = user
    ? {
        status: user.status,
        mustChangePassword: Boolean(user.must_change_password),
        threeMemberRole: user.three_member_role || null,
      }
    : null;
  userSecurityCache.set(key, { state, at: now });
  return state;
}

/**
 * Bearer Token 认证中间件
 * 支持标准 JWT 认证和第三方应用 SSO 认证
 *
 * 2026-12 起用户令牌统一由平台密钥签名，应用密钥只用于应用 Token 的换取（/applications/token），
 * 不再参与任何用户身份的验签。`?app=` 仅校验应用上下文，不改变验签密钥。
 */
module.exports = async (ctx, next) => {
  const authHeader = ctx.headers.authorization;
  
  if (!authHeader) {
    logger.warn('认证失败：未提供 Authorization 头', {
      method: ctx.method,
      url: ctx.url,
      ip: ctx.ip
    });
    
    ctx.status = 401;
    ctx.body = {
      code: 401,
      message: '未提供认证令牌',
      error_code: 'AUTH_MISSING',
      data: null
    };
    return;
  }

  // 检查 Authorization 头格式
  if (!authHeader.startsWith('Bearer ')) {
    logger.warn('认证失败：Authorization 头格式错误', {
      method: ctx.method,
      url: ctx.url,
      ip: ctx.ip,
      authHeader: authHeader.substring(0, 20) + '...'
    });
    
    ctx.status = 401;
    ctx.body = {
      code: 401,
      message: '认证令牌格式错误，请使用 Bearer 格式',
      error_code: 'AUTH_MALFORMED',
      data: null
    };
    return;
  }

  const token = authHeader.replace('Bearer ', '');
  
  if (!token) {
    logger.warn('认证失败：令牌为空', {
      method: ctx.method,
      url: ctx.url,
      ip: ctx.ip
    });
    
    ctx.status = 401;
    ctx.body = {
      code: 401,
      message: '认证令牌不能为空',
      error_code: 'AUTH_MISSING',
      data: null
    };
    return;
  }
  
  // 认证通过后请求进入下游路由。下游抛出的错误（403 无权限、业务 500 等）必须原样
  // 交给 errorHandler，不能被本函数的 catch 改写成「401 无效的令牌」——否则一次
  // 权限不足会被前端误判成会话失效，直接清 token 踢回登录页。
  let reachedDownstream = false;

  try {
    // 开发者密钥（开发/测试环境，明文当 Bearer 直接使用）：不参与 JWT 验签，
    // 由服务端按 SHA-256 查库并校验系统开关。命中后视为全权主体。
    const { isDeveloperSecretToken, authenticateDeveloperSecret } = require('../services/system/developerSecretService');
    if (isDeveloperSecretToken(token)) {
      const result = await authenticateDeveloperSecret(token);
      if (!result.ok) {
        const disabled = result.reason === 'feature_disabled';
        logger.warn('开发者密钥认证失败', {
          method: ctx.method,
          url: ctx.url,
          reason: result.reason,
          secretPrefix: token.slice(0, 22),
        });
        ctx.status = 401;
        ctx.body = {
          code: 401,
          message: disabled ? '开发者密钥功能已关闭' : '无效或已禁用的开发者密钥',
          error_code: disabled ? 'DEVELOPER_SECRET_DISABLED' : 'DEVELOPER_SECRET_INVALID',
          data: null,
        };
        return;
      }
      ctx.state.user = result.user;
      ctx.state.developerSecret = result.secret;
      ctx.state.isDeveloperSecret = true;
      logger.debug('开发者密钥认证成功', {
        method: ctx.method,
        url: ctx.url,
        secret_id: result.secret.secret_id,
      });
      reachedDownstream = true;
      await next();
      return;
    }

    // 第三方集成密钥（外部厂商凭据）：`eadaf_pk_` 前缀，不参与 JWT 验签。
    // 命中后只写 ctx.state.integrationKey，**不写 ctx.state.user**——
    // 它不是用户身份，避免下游按用户权限判定时被它绕过。
    const {
      isIntegrationKeyToken,
      authenticateIntegrationKey,
    } = require('../services/system/integrationKeyService');
    if (isIntegrationKeyToken(token)) {
      const result = await authenticateIntegrationKey(token, { ip: ctx.ip });
      if (!result.ok) {
        const reasonMap = {
          feature_disabled: ['集成密钥功能已关闭', 'INTEGRATION_KEY_DISABLED'],
          expired: ['集成密钥已过期', 'INTEGRATION_KEY_EXPIRED'],
          invalid: ['无效或已禁用的集成密钥', 'INTEGRATION_KEY_INVALID'],
        };
        const [message, error_code] = reasonMap[result.reason] || reasonMap.invalid;
        logger.warn('集成密钥认证失败', {
          method: ctx.method,
          url: ctx.url,
          reason: result.reason,
        });
        ctx.status = 401;
        ctx.body = { code: 401, message, error_code, data: null };
        return;
      }
      ctx.state.integrationKey = result.key;
      ctx.state.isIntegrationKey = true;
      logger.debug('集成密钥认证成功', {
        method: ctx.method,
        url: ctx.url,
        key_id: result.key.key_id,
      });
      reachedDownstream = true;
      await next();
      return;
    }

    // 先不验签解一层只用于日志/上下文判断，是否可信仍由下面的 jwt.verify 决定
    const { app } = ctx.query;

    const platformSecret = config.api.security.jwtSecret;

    // ?app= 是显式声明：指定的应用必须存在且启用 SSO，否则保持原语义直接 401
    let queryApp = null;
    if (app) {
      queryApp = await findSsoSigningApp(app);
      if (!queryApp) {
        logger.warn('SSO 认证失败：应用不存在或未启用 SSO', {
          method: ctx.method,
          url: ctx.url,
          app: app
        });

        ctx.status = 401;
        ctx.body = {
          code: 401,
          message: '无效的第三方应用认证',
          error_code: 'APP_CONTEXT_INVALID',
          data: null
        };
        return;
      }
      logger.debug('使用 SSO 认证', {
        application_id: app,
        application_name: queryApp.application.name
      });
    }

    // 候选验签密钥：2026-12 起用户令牌也由平台密钥签名，不再使用应用密钥。
    const secretCandidates = buildSecretCandidates({
      queryApp,
      platformSecret,
      platformPublicKey: getPublicKey(),
    });

    let payload = null;
    let matchedCandidate = null;
    let lastError = null;
    let expiredError = null;
    for (const candidate of secretCandidates) {
      try {
        payload = jwt.verify(token, candidate.key, { algorithms: candidate.algorithms });
        matchedCandidate = candidate;
        break;
      } catch (error) {
        if (error.name === 'TokenExpiredError') expiredError = error;
        lastError = error;
      }
    }
    if (!matchedCandidate) throw expiredError || lastError || new Error('invalid token');

    // `?app=` 与令牌自述的 application_id 必须一致，避免拿 A 应用令牌去声明 B 应用上下文
    if (
      queryApp?.application
      && payload?.application_id
      && String(payload.application_id) !== String(queryApp.application.application_id)
    ) {
      logger.warn('认证失败：?app= 与令牌 application_id 不一致', {
        method: ctx.method,
        url: ctx.url,
        query_app: queryApp.application.application_id,
        token_app: payload.application_id,
      });
      ctx.status = 401;
      ctx.body = {
        code: 401,
        message: '应用上下文与令牌不一致',
        error_code: 'APP_CONTEXT_INVALID',
        data: null,
      };
      return;
    }

    // 应用令牌（type=application）：外部系统通过 app_secret 换取的 JWT，用于调用内置 API。
    // 校验应用启用 API 且状态为 ACTIVE，设置 ctx.state.application（不设 user），
    // 后续由 requireBuiltinApiPermission 中间件按 builtin_api_scope 鉴权。
    if (payload && payload.type === 'application' && payload.application_id) {
      const application = await Application.findOne({
        where: { application_id: payload.application_id, status: 'ACTIVE' },
      });
      if (!application || !application.api_enabled) {
        logger.warn('应用令牌认证失败：应用不存在、已停用或未启用 API', {
          method: ctx.method,
          url: ctx.url,
          application_id: payload.application_id,
        });
        ctx.status = 401;
        ctx.body = { code: 401, message: '无效的应用令牌', error_code: 'TOKEN_INVALID', data: null };
        return;
      }
      ctx.state.application = application;
      ctx.state.trustedApplicationId = String(application.application_id);
      ctx.state.isApplicationToken = true;
      ctx.state.isSsoAuth = false;
      logger.debug('应用令牌认证成功', {
        method: ctx.method,
        url: ctx.url,
        application_id: application.application_id,
        application_code: application.code,
      });
      reachedDownstream = true;
      await next();
      return;
    }

    // 用户令牌：确保 payload 包含必要的用户信息。
    // Phase 2 的平台签发令牌用 OIDC 的 `sub`，这里统一映射成 `user_id` 供下游使用。
    if (payload && !payload.user_id && payload.sub) {
      payload.user_id = payload.sub;
    }

    if (!payload || !payload.user_id) {
      logger.warn('认证失败：令牌载荷无效', {
        method: ctx.method,
        url: ctx.url,
        ip: ctx.ip,
        payload: payload ? Object.keys(payload) : null
      });
      
      ctx.status = 401;
      ctx.body = {
        code: 401,
        message: '无效的令牌',
        error_code: 'TOKEN_INVALID',
        data: null
      };
      return;
    }

    // 检查令牌是否过期
    if (payload.exp && Date.now() >= payload.exp * 1000) {
      logger.warn('认证失败：令牌已过期', {
        method: ctx.method,
        url: ctx.url,
        ip: ctx.ip,
        user_id: payload.user_id,
        exp: payload.exp
      });
      
      ctx.status = 401;
      ctx.body = {
        code: 401,
        message: '认证令牌已过期',
        error_code: 'TOKEN_EXPIRED',
        data: null
      };
      return;
    }

    // 会话撤销校验：登出/重放撤销会话后，access token 即使没过期也立即失效。
    // Redis 不可用时 fail-open（isSessionRevoked 返回 false），退化为"等 access 过期"。
    if (payload.sid && await ssoSession.isSessionRevoked(payload.sid)) {
      logger.warn('认证失败：会话已撤销', {
        method: ctx.method,
        url: ctx.url,
        user_id: payload.user_id,
        sid: payload.sid,
      });
      ctx.status = 401;
      ctx.body = {
        code: 401,
        message: '会话已退出，请重新登录',
        error_code: 'SESSION_REVOKED',
        data: null
      };
      return;
    }

    // 将用户信息存储到 ctx.state 中
    ctx.state.user = payload;
    ctx.state.isSsoAuth = false;
    // 可信应用上下文：只来自验签后的令牌声明（application_id 或 OAuth azp/aud 映射）。
    // `?app=` 只用于定位 / 一致性校验，不再作为应用上下文兜底，避免平台令牌伪造应用归属。
    const trustedAppContext = await resolveTrustedApplicationContext({
      payload,
      queryApp,
      findApplication: findSsoSigningApp,
    });
    if (trustedAppContext.queryMismatch) {
      logger.warn('认证失败：?app= 与令牌应用声明不一致', {
        method: ctx.method,
        url: ctx.url,
        query_app: queryApp?.application?.application_id || null,
        token_app: extractTrustedApplicationClaim(payload)?.applicationId || null,
      });
      ctx.status = 401;
      ctx.body = {
        code: 401,
        message: '应用上下文与令牌不一致',
        error_code: 'APP_CONTEXT_INVALID',
        data: null,
      };
      return;
    }
    ctx.state.trustedApplicationId = trustedAppContext.trustedApplicationId;
    // ssoApplicationId 保留给既有会话 / 日志消费者，但值同样只来自可信声明。
    ctx.state.ssoApplicationId = trustedAppContext.trustedApplicationId;

    // 账号状态与强制改密：禁用/删除立即失效，初始密码未改只放行改密相关接口
    const securityState = await loadUserSecurityState(payload.user_id);
    if (!securityState || securityState.status !== 'ACTIVE') {
      ctx.status = 401;
      ctx.body = { code: 401, message: '用户不存在或已被禁用', error_code: 'USER_INACTIVE', data: null };
      return;
    }
    if (
      securityState.mustChangePassword
      && !isPasswordChangeAllowed(ctx.method, ctx.path)
    ) {
      ctx.status = 403;
      ctx.body = {
        code: 403,
        message: '请先修改初始密码',
        error_code: 'PASSWORD_CHANGE_REQUIRED',
        data: null,
      };
      return;
    }

    // 三员开启时，安全保密管理员在「身份与权限」「系统运维」只读。
    // 未登录/应用令牌/开发者密钥/集成密钥不走这里；三员关闭时角色不生效。
    if (!ctx.state.developerSecret && securityState.threeMemberRole === 'security_admin') {
      // 先做纯路径判断，只有确实命中受保护写接口时才查三员开关
      const wouldBlock = isSecurityAdminReadOnlyViolation({
        method: ctx.method,
        path: ctx.path,
        userId: payload.user_id,
        threeMemberEnabled: true,
        threeMemberRole: securityState.threeMemberRole,
      });
      if (wouldBlock) {
        const { isThreeMemberEnabled } = require('../services/system/threeMember');
        if (await isThreeMemberEnabled()) {
          ctx.status = 403;
          ctx.body = {
            code: 403,
            message: '安全保密管理员在「身份与权限」「系统运维」中只读，不能执行写操作',
            data: null,
          };
          return;
        }
      }
    }
    
    logger.debug('认证成功', {
      method: ctx.method,
      url: ctx.url,
      user_id: payload.user_id,
      username: payload.username,
    });
    
    reachedDownstream = true;
    await next();
  } catch (error) {
    // 下游路由自己的错误（403 无权限 / 500 等）：原样上抛给 errorHandler，
    // 不要改写成 401，否则前端会当成令牌失效并清会话。
    if (reachedDownstream) throw error;

    logger.error('令牌验证失败', {
      method: ctx.method,
      url: ctx.url,
      ip: ctx.ip,
      name: error.name,
      message: error.message,
      stack: error.stack
    });
    
    let errorMessage = '无效的令牌';
    
    if (error.name === 'TokenExpiredError') {
      errorMessage = '认证令牌已过期';
    } else if (error.name === 'JsonWebTokenError') {
      error.message = '认证令牌格式错误';
    } else if (error.name === 'NotBeforeError') {
      errorMessage = '认证令牌尚未生效';
    }
    
    ctx.status = 401;
    ctx.body = {
      code: 401,
      message: errorMessage,
      // 机器可读：客户端据此区分「该刷新还是该重新登录」
      error_code: error.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
      data: null
    };
  }
};

// 供自检脚本使用（不改中间件行为）
module.exports.buildSecretCandidates = buildSecretCandidates;
module.exports.findSsoSigningApp = findSsoSigningApp;
module.exports.extractTrustedApplicationClaim = extractTrustedApplicationClaim;
module.exports.resolveTrustedApplicationId = resolveTrustedApplicationId;
module.exports.resolveTrustedApplicationContext = resolveTrustedApplicationContext;
module.exports.invalidateUserSecurityCache = (userId) => {
  if (userId) userSecurityCache.delete(String(userId));
};
