const jwt = require('jsonwebtoken');
const config = require('../config');
const logger = require('../utils/logger');

function parseBearerToken(ctx) {
  const authHeader = ctx.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.replace('Bearer ', '').trim();
  return token || null;
}

/**
 * 第三方集成密钥：外部厂商持 `eadaf_pk_` 凭据调用采集管道。
 * 只在采集/导入链路启用；存储链路（上传/下载）仍只认用户与应用令牌，
 * 避免把「能提交数据」扩大成「能读写文件」。
 */
async function verifyIntegrationKeyToken(token) {
  const {
    isIntegrationKeyToken,
    authenticateIntegrationKey,
  } = require('../services/system/integrationKeyService');
  if (!isIntegrationKeyToken(token)) return null;
  const result = await authenticateIntegrationKey(token);
  if (!result.ok) return null;
  return {
    kind: 'integration_key',
    applicationId: String(result.key.application_id || ''),
    keyId: result.key.key_id,
    keyName: result.key.name,
    payload: {
      type: 'integration_key',
      key_id: result.key.key_id,
      application_id: result.key.application_id,
    },
  };
}

async function verifyIngestToken(token) {
  const keyContext = await verifyIntegrationKeyToken(token);
  if (keyContext) return keyContext;
  return verifyStorageToken(token);
}

/**
 * 存储链路（multipart / tus / 下载）的令牌校验。
 * 除 JWT（用户 / 应用）外也接受开发者密钥：它同样折成 kind=user 的主体，
 * 这样上传归属、下载权限与普通用户一致，且受开发者密钥总开关约束。
 */
async function verifyStorageToken(token) {
  const {
    isDeveloperSecretToken,
    authenticateDeveloperSecret,
  } = require('../services/system/developerSecretService');

  if (isDeveloperSecretToken(token)) {
    const result = await authenticateDeveloperSecret(token);
    if (!result.ok) return null;
    return {
      kind: 'user',
      userId: result.user.user_id,
      username: result.user.username,
      isDeveloperSecret: true,
      payload: {
        type: 'developer_secret',
        developer_secret_id: result.secret.secret_id,
      },
    };
  }

  const payload = jwt.verify(token, config.api.security.jwtSecret);
  if (payload.type === 'application' && payload.application_id) {
    return {
      kind: 'application',
      applicationId: payload.application_id,
      payload,
    };
  }
  if (payload.user_id) {
    return {
      kind: 'user',
      userId: payload.user_id,
      username: payload.username,
      payload,
    };
  }
  return null;
}

async function authRequired(ctx, next) {
  const token = parseBearerToken(ctx);
  if (!token) {
    ctx.status = 401;
    ctx.body = { code: 401, message: '未提供认证令牌', data: null };
    return;
  }
  try {
    const authContext = await verifyStorageToken(token);
    if (!authContext) {
      ctx.status = 401;
      ctx.body = { code: 401, message: '无效的令牌', data: null };
      return;
    }
    ctx.state.authContext = authContext;
    await next();
  } catch (error) {
    logger.warn('存储认证失败', { message: error.message });
    ctx.status = 401;
    ctx.body = { code: 401, message: '无效的令牌', data: null };
  }
}

/** 采集链路专用：在存储链路的基础上额外接受第三方集成密钥 */
async function authRequiredWithIntegrationKey(ctx, next) {
  const token = parseBearerToken(ctx);
  if (!token) {
    ctx.status = 401;
    ctx.body = { code: 401, message: '未提供认证令牌', data: null };
    return;
  }
  try {
    const authContext = await verifyIngestToken(token);
    if (!authContext) {
      ctx.status = 401;
      ctx.body = { code: 401, message: '无效的令牌', data: null };
      return;
    }
    ctx.state.authContext = authContext;
    await next();
  } catch (error) {
    logger.warn('采集认证失败', { message: error.message });
    ctx.status = 401;
    ctx.body = { code: 401, message: '无效的令牌', data: null };
  }
}

async function authOptional(ctx, next) {
  const token = parseBearerToken(ctx);
  if (token) {
    try {
      const authContext = await verifyStorageToken(token);
      if (authContext) ctx.state.authContext = authContext;
    } catch {
      // 公开访问场景忽略无效 token
    }
  }
  await next();
}

/** 下载/预览专用：在 authOptional 基础上也接受第三方集成密钥（桶白名单决定能否访问） */
async function authOptionalWithIntegrationKey(ctx, next) {
  const token = parseBearerToken(ctx);
  if (token) {
    try {
      const authContext = await verifyIngestToken(token);
      if (authContext) ctx.state.authContext = authContext;
    } catch {
      // 公开访问场景忽略无效 token
    }
  }
  await next();
}

module.exports = {
  authRequired,
  authRequiredWithIntegrationKey,
  authOptional,
  authOptionalWithIntegrationKey,
  parseBearerToken,
  verifyStorageToken,
  verifyIngestToken,
};
