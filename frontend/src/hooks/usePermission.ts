import { useMemo } from 'react';
import { useInitialState } from '@/providers/InitialStateProvider';
import {
  hasEffectivePermission,
  type EffectivePermissions,
} from '@/utils/auth';

/**
 * 读取 initialState.effectivePermissions，判断当前用户是否拥有某个权限码。
 *
 * - 有效权限来源：`/auth/me/permissions`（菜单 menuCodes / 操作 actionCodes / 平台接口 / 业务 API）。
 * - `superAdmin=true` 时命中全部权限码。
 * - 加载完成但接口失败（fail-closed 空权限）时返回 false。
 * - 嵌入页不加载有效权限（effectivePermissions 为 undefined）时回退旧行为 true，避免影响嵌入页按钮。
 * - 初始状态加载中（initialState 尚未就绪）返回 false，避免先显示再消失。
 *
 * 可传单个 code 或 code 数组（任一命中即返回 true）。
 */
export function usePermission(code?: string | string[] | null): boolean {
  const { initialState } = useInitialState();
  const effective = initialState?.effectivePermissions;
  return useMemo(() => {
    if (!code || (Array.isArray(code) && code.length === 0)) return true;
    if (!effective) {
      // 初始状态未就绪：fail-closed；已就绪但没有有效权限对象（嵌入页）：保持旧行为
      return initialState !== undefined;
    }
    return hasEffectivePermission(effective, code);
  }, [code, effective, initialState]);
}

/** 当前用户是否超级管理员（以有效权限为准；未加载时回退旧字段） */
export function useIsSuperAdmin(): boolean {
  const { initialState } = useInitialState();
  const effective = initialState?.effectivePermissions;
  if (effective) return effective.superAdmin;
  return Boolean(initialState?.currentUser?.role_codes?.includes('SUPER_ADMIN'));
}

/** 当前用户有效权限对象（可能为 undefined：未加载 / 嵌入页） */
export function useEffectivePermissions(): EffectivePermissions | undefined {
  const { initialState } = useInitialState();
  return initialState?.effectivePermissions;
}
