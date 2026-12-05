import { Navigate } from 'react-router-dom';
import { useInitialState } from '@/providers/InitialStateProvider';
import { DASHBOARD_PATH } from '@/constants/auth';

/**
 * `/` 的默认落点：工作台。
 *
 * 登录成功后若没有 `redirect`（用户原本要去的地方），前端会回到 `/`，
 * 这里统一落到工作台——不再取"菜单树第一个可见叶子"（不同身份会落到
 * 用户管理 / 数据模型这类不适合当首页的页面）。
 *
 * 三员身份也在工作台查看与职责相关的待办与入口，不再按身份强跳工作区。
 */
export default function LandingRedirect() {
  const { initialState } = useInitialState();

  if (!initialState) return null;

  return <Navigate to={DASHBOARD_PATH} replace />;
}
