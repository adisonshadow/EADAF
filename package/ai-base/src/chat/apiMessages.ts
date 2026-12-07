import type { EADAFChatMessage } from './EADAFChatProvider';

/**
 * 发给上游 Chat Completions 的最小消息形状（OpenAI 兼容）。
 * 只允许协议字段，其余一律丢弃。
 */
export interface ApiChatMessage {
  role: EADAFChatMessage['role'];
  content: EADAFChatMessage['content'];
  name?: string;
  tool_call_id?: string;
  tool_calls?: unknown[];
}

/**
 * 把内部会话消息裁剪成 OpenAI 兼容的请求消息。
 *
 * 背景：会话历史 = 持久化的 UI 消息对象，assistant 消息带 `segments`（每个工具卡的
 * args / display payload / 结果）、`reasoningContent`、`attachments`、`apiContent` 等
 * UI 专用字段。原样回传时这些字段会随工具回合不断累积（长回合可达 MB 级），
 * 既撑爆服务端请求体（线上曾触发 413 `request entity too large`），也浪费上游 token。
 *
 * 保留：role / content / name / tool_call_id / tool_calls（assistant 工具调用必需）。
 * 丢弃：segments / reasoningContent / attachments / apiContent 及其它非协议字段。
 */
export function toApiMessages(messages: EADAFChatMessage[]): ApiChatMessage[] {
  const result: ApiChatMessage[] = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const row = message as EADAFChatMessage & { tool_calls?: unknown[] };
    if (!row.role) continue;
    const next: ApiChatMessage = { role: row.role, content: row.content ?? '' };
    if (typeof row.name === 'string' && row.name) next.name = row.name;
    if (typeof row.tool_call_id === 'string' && row.tool_call_id) {
      next.tool_call_id = row.tool_call_id;
    }
    if (Array.isArray(row.tool_calls) && row.tool_calls.length) {
      next.tool_calls = row.tool_calls;
    }
    result.push(next);
  }
  return result;
}
