const config = require('../../config');
const { AIBaseError } = require('../../utils/aiErrors');

function buildUpstreamUrl(baseUrl) {
  const normalized = baseUrl.replace(/\/$/, '');
  if (normalized.endsWith('/chat/completions')) {
    return normalized;
  }
  if (normalized.endsWith('/v1') || normalized.endsWith('/v3') || normalized.endsWith('/v4')) {
    return `${normalized}/chat/completions`;
  }
  return `${normalized}/v1/chat/completions`;
}

/**
 * 只保留 OpenAI Chat Completions 协议字段，剥离客户端 UI 专用结构
 * （segments 工具卡、reasoningContent、attachments 等）。
 * 浏览器可能仍缓存旧版前端，这里做一道兜底，避免把 UI 结构转发给上游。
 */
function pickChatMessageFields(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((message) => {
    if (!message || typeof message !== 'object') return message;
    const out = { role: message.role, content: message.content ?? '' };
    if (typeof message.name === 'string' && message.name) out.name = message.name;
    if (typeof message.tool_call_id === 'string' && message.tool_call_id) {
      out.tool_call_id = message.tool_call_id;
    }
    if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
      out.tool_calls = message.tool_calls;
    }
    return out;
  });
}

function buildUpstreamBody(resolvedModel, body) {
  const {
    slug: _slug,
    modelId: _modelId,
    providerApiKey: _providerApiKey,
    messages,
    stream = false,
    enable_thinking: enableThinking,
    ...rest
  } = body;

  const upstreamBody = {
    ...resolvedModel.defaultParams,
    ...rest,
    model: resolvedModel.upstreamModelId,
    messages: pickChatMessageFields(messages),
    stream
  };

  // 兼容 DeepSeek / 通义等 OpenAI 兼容接口：未开启时显式关闭，避免模型默认输出 reasoning
  if (resolvedModel.adapterType === 'openai_compatible') {
    upstreamBody.enable_thinking = enableThinking === true;
  }

  return upstreamBody;
}

function buildHeaders(resolvedModel) {
  const headers = {
    'Content-Type': 'application/json'
  };
  if (resolvedModel.apiKey) {
    headers.Authorization = `Bearer ${resolvedModel.apiKey}`;
  }
  return headers;
}

async function forwardChat(resolvedModel, body, traceId) {
  if (!resolvedModel.apiKey) {
    throw new AIBaseError(
      'UPSTREAM_ERROR',
      resolvedModel.apiKeyStorage === 'browser'
        ? '该服务商的 API Key 只保存在浏览器，当前请求没有带上本机保存的密钥'
        : 'Provider API Key 未配置',
      traceId
    );
  }

  const upstreamBody = buildUpstreamBody(resolvedModel, body);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.ai.upstreamTimeoutMs);

  try {
    const response = await fetch(buildUpstreamUrl(resolvedModel.baseUrl), {
      method: 'POST',
      headers: buildHeaders(resolvedModel),
      body: JSON.stringify(upstreamBody),
      signal: controller.signal
    });

    return {
      response,
      stream: Boolean(upstreamBody.stream)
    };
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new AIBaseError('TIMEOUT', '上游大模型请求超时', traceId);
    }
    throw new AIBaseError(
      'UPSTREAM_ERROR',
      error.message || '上游大模型请求失败',
      traceId
    );
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  forwardChat,
  buildUpstreamBody,
  buildUpstreamUrl
};
