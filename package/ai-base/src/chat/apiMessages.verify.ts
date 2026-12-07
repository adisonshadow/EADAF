/**
 * 请求体体积回归（Issue #115）：
 * 历史消息里的 UI 专用字段（segments 工具卡等）不得随 chat 请求发给后端，
 * 否则长工具回合后请求体可达 MB 级，触发 413 request entity too large。
 *
 * 运行：node --import tsx src/chat/apiMessages.verify.ts
 */
import assert from 'node:assert/strict';
import type { EADAFChatMessage } from './EADAFChatProvider';
import { toApiMessages } from './apiMessages';

/** 模拟长回合：assistant 消息携带大量工具卡（每个卡片含 2 万字符 args） */
const bigSegments = Array.from({ length: 20 }, (_, index) => ({
  kind: 'tool',
  id: `tool-step-${index}`,
  step: {
    functionName: 'bizdata_update_entity',
    args: { entityId: `e-${index}`, body: 'x'.repeat(20_000) },
    display: { kind: 'entity', payload: { rows: [{ id: index }] } },
  },
}));

const history = [
  { role: 'system', content: '你是 EADAF 的 AI 助手', reasoningContent: '内部思考' },
  {
    role: 'user',
    content: [{ type: 'text', text: '帮我检验并修复数据模型' }],
    apiContent: [{ type: 'text', text: '帮我检验并修复数据模型' }],
    attachments: [{ uid: 'a1', name: '截图.png', mimeType: 'image/png' }],
  },
  {
    role: 'assistant',
    content: '已完成 46 张表检验',
    reasoningContent: '很长的思考内容'.repeat(100),
    segments: bigSegments,
  },
  {
    role: 'assistant',
    content: '',
    tool_calls: [
      { id: 'call_1', type: 'function', function: { name: 'bizdata_validate_model', arguments: '{}' } },
    ],
  },
  { role: 'tool', tool_call_id: 'call_1', name: 'bizdata_validate_model', content: '{"ok":true}' },
] as unknown as EADAFChatMessage[];

const apiMessages = toApiMessages(history);

// 1) 条数与角色保持不变
assert.equal(apiMessages.length, history.length);
assert.deepEqual(
  apiMessages.map((message) => message.role),
  ['system', 'user', 'assistant', 'assistant', 'tool'],
);

// 2) UI 专用字段全部剥离
for (const message of apiMessages) {
  const row = message as unknown as Record<string, unknown>;
  for (const field of ['segments', 'reasoningContent', 'attachments', 'apiContent', 'status', 'id']) {
    assert.equal(row[field], undefined, `${field} 不应出现在 API 消息里`);
  }
}

// 3) 协议字段保留
assert.deepEqual(apiMessages[1].content, [{ type: 'text', text: '帮我检验并修复数据模型' }]);
assert.equal(apiMessages[3].tool_calls?.length, 1);
assert.equal(apiMessages[4].tool_call_id, 'call_1');
assert.equal(apiMessages[4].name, 'bizdata_validate_model');
assert.equal(apiMessages[4].content, '{"ok":true}');

// 4) 体积对比：原始对象 MB 级，裁剪后 < 2KB
const rawSize = JSON.stringify(history).length;
const apiSize = JSON.stringify(apiMessages).length;
assert.ok(rawSize > 400_000, `原始消息应达到 MB 级，实际 ${rawSize}`);
assert.ok(apiSize < 2_000, `裁剪后应小于 2KB，实际 ${apiSize}`);

// 5) 边界：content 缺失 / 非法项不炸
assert.deepEqual(
  toApiMessages([{ role: 'assistant', content: null } as unknown as EADAFChatMessage])[0].content,
  '',
);
assert.equal(toApiMessages([null as unknown as EADAFChatMessage]).length, 0);

console.log(
  `apiMessages.verify.ts: 通过（原始 ${rawSize} 字符 → API 请求 ${apiSize} 字符）`,
);
