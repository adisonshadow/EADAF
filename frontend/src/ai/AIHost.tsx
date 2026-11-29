/**
 * AI 助手宿主：**只有需要 AI 的路由才挂载它**。
 *
 * 登录 / 重置密码 / 个人中心 / 公开 API 文档这些页面不在 AI 路由分支下，
 * 因此连 `@eadaf/ai-base` 的 JS 与 CSS 都不会下载 —— 不是"先加载再隐藏"。
 *
 * 这里集中了所有 AIBase 相关的副作用（Provider、主题同步、Tool 插件、路径通知、
 * 样式），它们随本文件的 chunk 一起懒加载；`App.tsx` 保持零 AIBase 依赖。
 */
import { AIChatProvider, notifyPathnameChange } from '@eadaf/ai-base';
import '@eadaf/ai-base/style.css';
import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { ChatSessionGroupProvider } from '@/ai/ChatSessionGroupProvider';
import { eadafHostToolsPlugin } from '@/ai/eadafHostToolsPlugin';
import { setupAIMutationRouter } from '@/ai/toolMutation';
import { createAIChatConfig } from '@/config/aiChat';
import { SyncUiThemeWithAiBase } from '@/theme/SyncUiThemeWithAiBase';
import { setupAiToolDevLogger } from '@/utils/aiToolDevLogger';
import { setupAiToolInvokeFileLogger } from '@/utils/toolInvokeFileLogger';

// AI getToken 高频调用，别走带 console.log 的 getAuth
const aiChatConfig = createAIChatConfig(() => localStorage.getItem('token'));

// 这些副作用只对 AI 有意义，放在这里执行一次（chunk 首次加载时）
setupAIMutationRouter();
setupAiToolDevLogger();
setupAiToolInvokeFileLogger();

/** 把路径变化告诉 AIBase（替代 history.pushState monkey-patch）；没挂 AIHost 时不需要通知。 */
function PathnameBridge() {
  const { pathname, search } = useLocation();
  useEffect(() => {
    notifyPathnameChange();
  }, [pathname, search]);
  return null;
}

export default function AIHost() {
  return (
    <ChatSessionGroupProvider>
      <AIChatProvider config={aiChatConfig} plugins={[eadafHostToolsPlugin]}>
        <SyncUiThemeWithAiBase />
        <PathnameBridge />
        <Outlet />
      </AIChatProvider>
    </ChatSessionGroupProvider>
  );
}
