import type { AIChatConfig } from '@eadaf/ai-base';
import { toAIChatSemanticRoutes } from '@/routes/semanticRegistry';
import { resolveSemanticRoutePath } from '@/ai/semanticRoutes';
import { EADAF_TOOL_DISPLAY_NAMES } from '@/ai/toolDisplayNames';
import { history } from '@/utils/navigation';

/** 全站 Tool 成功汇报硬约束；页面 systemPromptPrefix 覆盖根配置时须自行拼接本段 */
export const AI_CHAT_TOOL_VERIFICATION_RULES = [
  '## Tool 结果汇报（硬约束）',
  '- 写操作（创建/更新/删除/执行/发布）**禁止**在未调用 Tool，或 Tool 信封中 `verified !== true` / `kind !== success` 时向用户声称成功',
  '- 必须以最近一次相关 Tool 返回的 `ok`、`verified`、`kind`、`error.message`、`_verification` 为准；禁止编造 id、code、lastValue、卡片数量',
  '- Tool 返回 `business_error` 或 `verified: false` 时，向用户说明失败原因（引用 error.message），不要脑补成功',
  '- 「列出已有数据」≠「创建成功」；创建后必须看到写操作 Tool 的 `verified: true`，必要时再 list/get/dashboard 回读',
].join('\n');

const AI_CHAT_SYSTEM_PROMPT_PREFIX = [
  '你是 EADAF 的 AI 助手，已接入后端 API、Skill 与 Tool。',
  '涉及成员组织、权限、业务数据、物化状态等可查询信息时，必须先调用 Tool 获取数据再回答，禁止编造或声称无法访问系统。',
  '若当前页面有专属助手（如业务数据模型设计/物化），优先遵循页面上下文与用户添加的引用内容。',
  '',
  AI_CHAT_TOOL_VERIFICATION_RULES,
].join('\n');

const AI_CHAT_WELCOME = {
  title: 'Hi，我是您的AI助手',
  description:
    '我会根据你的任务自动选择合适的专家技能与工具，直接描述需求即可，也可点击下方的快捷提示。',
};

const AI_CHAT_PROMPTS = [
  { key: '1', description: '了解一下我可以帮你做什么' },
  { key: '2', description: '当前系统配置了哪些 AI 技能与工具？' },
  { key: '3', description: '成员与组织有哪些常用操作？' },
  { key: '4', description: '业务数据模块能做什么？' },
];

/**
 * 语义路由清单（单一事实源）：注入 AIBase 后，
 * 1) prompt 追加「可用页面」协议；2) 注入 harness Tool navigate_to_page。
 */
const semanticRoutes = toAIChatSemanticRoutes();

export function createAIChatConfig(
  getToken: NonNullable<AIChatConfig['getToken']>,
  options: { headerOffset?: number } = {},
): AIChatConfig {
  return {
    apiBase: '/api',
    getToken,
    // AI 面板是 position: fixed + top/bottom 定高：顶部导航要让开 64px 头部，
    // 左侧导航占满整屏（见 AIHost 按 navLayout 传入）。
    headerOffset: options.headerOffset ?? 64,
    hiddenPaths: ['/auth/login', '/auth/first-login', '/auth/reset-password', '/account/center'],
    systemPromptPrefix: AI_CHAT_SYSTEM_PROMPT_PREFIX,
    welcome: AI_CHAT_WELCOME,
    prompts: AI_CHAT_PROMPTS,
    applicationId: '10000000-0000-4000-8000-000000000002',
    // 开启结构化终止（task_complete / update_plan）：模型必须显式调用 task_complete 才终止，
    // 反转「text-only 默认 STOP」的旧逻辑，治「过早结束 / 迟迟不结束」。
    // 详见 docs/AIBase 成熟闭环与 Planning next moves 统一方案.md。skill 的校验强度由 completion_strategy.terminationStrictness 控制。
    enableStructuredTermination: true,
    // 语义化路由：清单注入 AIBase + navigate 执行器（白名单 + history.push）。
    // autoNavigate 默认 true；用户可在面板设置关闭，userHabit 持久化。
    // toolConcurrency 默认 10；decisionPreference 默认 user（优先 ask_user）。
    // reasoningDisplayMode 默认 collapsed（思考内容折叠，点击展开）。
    // toolDisplayNames：EADAF 业务 Tool 中文短标题（不写进 ai-base 内核）。
    semanticRoutes,
    autoNavigate: true,
    toolConcurrency: 10,
    decisionPreference: 'user',
    // 默认跟随系统；实际以系统设置「界面主题」为准（SyncUiThemeWithAiBase 会写入 chat.theme）
    theme: 'auto',
    toolDisplayNames: EADAF_TOOL_DISPLAY_NAMES,
    navigate: async ({ path, params }) => {
      const target = resolveSemanticRoutePath(path, params, semanticRoutes);
      if (!target) {
        return {
          navigated: false,
          reason: 'invalid_target',
          message: `未知或非法页面: ${path}`,
        };
      }
      history.push(target);
      return { navigated: true, path: target };
    },
    // topLevelSkillMarkdown: '本应用 Skill 使用说明…', // 开发期硬编码注入，覆盖 DB
  };
}
