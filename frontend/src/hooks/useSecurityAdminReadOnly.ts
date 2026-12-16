import { useInitialState } from '@/providers/InitialStateProvider';

/**
 * 三员开启时，安全保密管理员在「身份与权限」「系统运维」只读。
 * 仅用于界面收敛；后端在 auth 中间件里做同样的写操作拦截。
 */
export function useSecurityAdminReadOnly(): boolean {
  const { initialState } = useInitialState();
  return Boolean(initialState?.systemFeatures?.threeMemberEnabled)
    && initialState?.currentUser?.three_member_role === 'security_admin';
}
