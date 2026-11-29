import { Suspense } from 'react';
import { App as AntdApp, ConfigProvider, Spin, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { BrowserRouter } from 'react-router-dom';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v7';
import { InitialStateProvider } from '@/providers/InitialStateProvider';
import AppRoutes from '@/routes';
import { AntdAppApiBridge } from '@/utils/antdAppApis';
import { UiThemeProvider, useUiTheme } from '@/theme/uiTheme';
import { ProTableDensityProvider } from '@/theme/proTableDensity';

/**
 * 应用外壳**不引入任何 `@eadaf/ai-base`**：
 * 登录 / 重置密码 / 个人中心 / 公开 API 文档这些页面不应该下载 AIBase 的 JS 与 CSS。
 * AI 相关的 Provider、主题同步、Tool 插件、样式都在 `src/ai/AIHost.tsx`，
 * 由 `routes/index.tsx` 只在 AI 路由分支里懒加载。
 */

const originalError = console.error;
console.error = (...args) => {
  if (
    args[0]?.includes?.('is deprecated') ||
    args[0]?.includes?.('net::ERR_FILE_NOT_FOUND') ||
    args[0]?.includes?.('[antd: ConfigProvider]') ||
    args[0]?.includes?.('[antd: Tabs] `indicatorSize`') ||
    args[0]?.includes?.(
      'Unchecked runtime.lastError: The message port closed before a response was received.',
    )
  ) {
    return;
  }
  originalError.call(console, ...args);
};

function ThemedApp() {
  const { resolved } = useUiTheme();

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: resolved === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: '#1890ff',
        },
      }}
    >
      <AntdApp>
        <AntdAppApiBridge>
          <InitialStateProvider>
            <BrowserRouter>
              <NuqsAdapter>
                <Suspense
                  fallback={
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        height: '100vh',
                      }}
                    >
                      <Spin size="large" />
                    </div>
                  }
                >
                  <AppRoutes />
                </Suspense>
              </NuqsAdapter>
            </BrowserRouter>
          </InitialStateProvider>
        </AntdAppApiBridge>
      </AntdApp>
    </ConfigProvider>
  );
}

export default function App() {
  return (
    <UiThemeProvider>
      <ProTableDensityProvider>
        <ThemedApp />
      </ProTableDensityProvider>
    </UiThemeProvider>
  );
}
