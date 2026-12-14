import { lazy, Suspense, Fragment, useEffect } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { Spin } from 'antd';
import AppLayout from '@/layouts/AppLayout';
import SecurityLayout from '@/layouts/SecurityLayout';
import {
  EADAF_SEMANTIC_ROUTES,
  isSemanticRedirect,
  type AppSemanticEntry,
  type RouteScopeGroup,
} from './semanticRegistry';
import { resolveRouteElement } from './routeElements';
import LandingRedirect from './landing';
import type { ComponentType, ReactNode } from 'react';
import { setNavigate } from '@/utils/navigation';

/* ------------------------- 特殊路由（手写，不进语义清单） ------------------------- */

const Auth = lazy(() => import('@/pages/Auth'));
const FirstLogin = lazy(() => import('@/pages/Auth/FirstLogin'));
const Logout = lazy(() => import('@/pages/Auth/Logout'));
const OAuthAuthorize = lazy(() => import('@/pages/OAuth/Authorize'));
const ResetPSWD = lazy(() => import('@/pages/ResetPSWD'));
const ApplicationPublicApiCatalog = lazy(() => import('@/pages/ServiceProvider/Applications/PublicApiCatalog'));
const ApplicationExceptionResponses = lazy(() => import('@/pages/ServiceProvider/Applications/PublicApiCatalog/ExceptionResponsesPage'));
const ApplicationApiSkill = lazy(() => import('@/pages/ServiceProvider/Applications/PublicApiCatalog/ApiSkillPage'));
const AccountCenter = lazy(() => import('@/pages/account/center'));
const AccountSessions = lazy(() => import('@/pages/account/sessions'));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const NoAccess = lazy(() => import('@/pages/NoAccess'));
const Page404 = lazy(() => import('@/pages/404'));
const Page403 = lazy(() => import('@/pages/403'));
const Page401 = lazy(() => import('@/pages/401'));
const Page500 = lazy(() => import('@/pages/500'));

/**
 * AI 宿主与页面级 AI scope 包装器全部懒加载。
 * 入口 chunk 不能碰到 `@eadaf/ai-base`，否则登录 / 公开文档页也会下载整包 AIBase。
 */
const AIHost = lazy(() => import('@/ai/AIHost'));
const MemberOrgAI = lazy(() => import('@/wrappers/MemberOrgAI'));
const BusinessDataDesignAI = lazy(() => import('@/wrappers/BusinessDataDesignAI'));
const BusinessDataMaterializeAI = lazy(() => import('@/wrappers/BusinessDataMaterializeAI'));
const BusinessDataMetadataAI = lazy(() => import('@/wrappers/BusinessDataMetadataAI'));
const ApiServicesAI = lazy(() => import('@/wrappers/ApiServicesAI'));
const AIManagementAI = lazy(() => import('@/wrappers/AIManagementAI'));

function NavigationBinder() {
  const navigate = useNavigate();
  useEffect(() => {
    setNavigate(navigate);
  }, [navigate]);
  // 路径变化通知 AIBase 的副作用在 AIHost 里（只有挂了 AI 的页面才需要）
  return null;
}

/** AI 路由分支的宿主：加载 AIHost chunk 期间只占内容区，不整页白屏。 */
function AIHostLayout() {
  return (
    <Suspense
      fallback={
        <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
          <Spin />
        </div>
      }
    >
      <AIHost />
    </Suspense>
  );
}

/* ----------------------------- 业务路由派生层 ----------------------------- */

/**
 * scopeGroup → AIChatPageScope wrapper。
 * - 非 null：同组页面包在同一 layout <Route> 下（与现 index 等价）；
 * - null：平铺（无页面专属 wrapper）。
 * 包装器都是 lazy：AIBase 只在进入这些分组时才加载。
 */
const SCOPE_WRAPPERS: Record<
  RouteScopeGroup,
  ComponentType<{ children?: ReactNode }> | null
> = {
  member_org: MemberOrgAI,
  bizdata_design: BusinessDataDesignAI,
  bizdata_materialize: BusinessDataMaterializeAI,
  bizdata_metadata: BusinessDataMetadataAI,
  api_services: ApiServicesAI,
  ai_management: AIManagementAI,
  service_provider: null,
  file_storage: null,
  app_deployment: null,
  system: null,
};

/**
 * 由语义清单生成与现 index 等价的业务 <Route> 树（含 Navigate redirect）。
 * 同 scopeGroup 页面包在同一 wrapper 下；redirect → <Navigate to replace />。
 */
export function buildBusinessRoutes(
  entries: AppSemanticEntry[] = EADAF_SEMANTIC_ROUTES,
): ReactNode {
  const groups = new Map<RouteScopeGroup, AppSemanticEntry[]>();
  for (const entry of entries) {
    const list = groups.get(entry.scopeGroup) ?? [];
    list.push(entry);
    groups.set(entry.scopeGroup, list);
  }

  return (
    <>
      {Array.from(groups.entries()).map(([group, groupEntries]) => {
        const Wrapper = SCOPE_WRAPPERS[group];
        const children = groupEntries.map((entry) => {
          if (isSemanticRedirect(entry)) {
            return (
              <Route
                key={entry.path}
                path={entry.path}
                element={<Navigate to={entry.to} replace />}
              />
            );
          }
          return (
            <Route
              key={entry.path}
              path={entry.path}
              element={resolveRouteElement(entry)}
            />
          );
        });

        if (Wrapper) {
          return (
            <Route key={`group-${group}`} element={<Wrapper />}>
              {children}
            </Route>
          );
        }
        return <Fragment key={`group-${group}`}>{children}</Fragment>;
      })}
    </>
  );
}

export default function AppRoutes() {
  return (
    <>
      <NavigationBinder />
      <Routes>
        <Route path="/" element={<LandingRedirect />} />

        {/* 公开 API 文档：独立路由，不挂 AI、也不用管理台外壳 */}
        <Route path="/public/applications/:code/api-docs" element={<ApplicationPublicApiCatalog />} />
        {/* 异常响应明细页（所有 API 共享，需在通配路由前匹配） */}
        <Route path="/public/applications/:code/api-docs/exception-responses" element={<ApplicationExceptionResponses />} />
        <Route path="/public/applications/:code/api-docs/api-skill" element={<ApplicationApiSkill />} />
        {/* 分类段（/outbound-webhooks、/builtin-apis、/collection-apis）由目录页按 URL 选中对应分类 */}
        <Route path="/public/applications/:code/api-docs/*" element={<ApplicationPublicApiCatalog />} />

        {/* 登录 / 退出 / 重置密码 / OAuth 授权：不挂 AI，也不需要管理台外壳 */}
        <Route path="/auth/login" element={<Auth />} />
        {/* 首次登录强制改密：独立页（无管理台导航/弹窗），管理台流程与业务应用 iframe 共用 */}
        <Route path="/auth/first-login" element={<FirstLogin />} />
        <Route path="/auth/logout" element={<Logout />} />
        <Route path="/auth/reset-password" element={<ResetPSWD />} />
        {/* 授权码中转：已登录的管理台页面登记一次性 code 后 302 到业务 BFF */}
        <Route path="/oauth/authorize" element={<OAuthAuthorize />} />

        <Route element={<SecurityLayout />}>
          <Route element={<AppLayout />}>
            {/* 登录后的默认落地页：不挂 AI，首屏不下载 AIBase */}
            <Route path="/dashboard" element={<Dashboard />} />
            {/* 只有这一支会加载 AIBase */}
            <Route element={<AIHostLayout />}>
              {buildBusinessRoutes()}
            </Route>
            {/* 个人中心 / 会话管理 / 无权限空状态：保留管理台外壳，但不加载 AIBase */}
            <Route path="/account/center" element={<AccountCenter />} />
            <Route path="/account/sessions" element={<AccountSessions />} />
            <Route path="/no-access" element={<NoAccess />} />
          </Route>
        </Route>

        <Route path="/403" element={<Page403 />} />
        <Route path="/401" element={<Page401 />} />
        <Route path="/500" element={<Page500 />} />
        <Route path="*" element={<Page404 />} />
      </Routes>
    </>
  );
}
