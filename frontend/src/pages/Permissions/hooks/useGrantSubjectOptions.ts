import { useEffect, useMemo, useState } from 'react';
import { getRoles } from '@/services/EADAF/api/roles';
import { getUsers } from '@/services/EADAF/api/users';
import { useDepartmentOptions } from '@/hooks/useDepartmentOptions';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';

export interface SelectOption {
  label: string;
  value: string;
}

export interface DepartmentTreeOptionNode {
  title: string;
  value: string;
  key: string;
  disabled?: boolean;
  children?: DepartmentTreeOptionNode[];
}

const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';

function buildDepartmentTree(items: API.DepartmentTreeItem[]): DepartmentTreeOptionNode[] {
  return items.map((item) => ({
    title: String(item.name || item.department_id || ''),
    value: String(item.department_id || ''),
    key: String(item.department_id || ''),
    disabled: item.status !== 'ACTIVE',
    children: item.children?.length ? buildDepartmentTree(item.children) : undefined,
  }));
}

function collectDepartmentNames(
  items: API.DepartmentTreeItem[],
  map: Map<string, string>,
): void {
  items.forEach((item) => {
    if (item.department_id) map.set(String(item.department_id), String(item.name || item.department_id));
    if (item.children?.length) collectDepartmentNames(item.children, map);
  });
}

/**
 * 开通来源选择需要的角色 / 用户 / 组织数据。
 * 仅使用现有 getRoles / getUsers / 组织树接口，不构造假数据。
 */
export function useGrantSubjectOptions(enabled = true) {
  const [roleOptions, setRoleOptions] = useState<SelectOption[]>([]);
  const [userOptions, setUserOptions] = useState<SelectOption[]>([]);
  const [rolesLoading, setRolesLoading] = useState(false);
  const [usersLoading, setUsersLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const departmentTreeRaw = useDepartmentOptions();

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setRolesLoading(true);
    getRoles({ page: 1, size: -1, status: 'ACTIVE' })
      .then((res) => {
        if (cancelled) return;
        if (!isApiSuccess(res)) {
          setLoadError((prev) => prev || res?.message || '角色列表加载失败');
          return;
        }
        const items = getApiData<{ items?: API.Role[] }>(res)?.items || [];
        const options = items
          .filter((role) => role.role_id && role.code !== SUPER_ADMIN_ROLE_CODE)
          .map((role) => ({
            label: `${role.role_name || role.code || role.role_id}${role.code ? ` (${role.code})` : ''}`,
            value: String(role.role_id),
          }))
          .sort((a, b) => a.label.localeCompare(b.label, 'zh'));
        setRoleOptions(options);
      })
      .catch(() => {
        if (!cancelled) setLoadError((prev) => prev || '角色列表加载失败');
      })
      .finally(() => {
        if (!cancelled) setRolesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setUsersLoading(true);
    getUsers({ page: 1, size: 500, status: 'ACTIVE' })
      .then((res) => {
        if (cancelled) return;
        if (!isApiSuccess(res)) {
          setLoadError((prev) => prev || res?.message || '用户列表加载失败');
          return;
        }
        const items = getApiData<{ items?: API.User[] }>(res)?.items || [];
        const options = items
          .filter((user) => user.user_id)
          .map((user) => ({
            label: `${user.name || user.username || user.user_id}${user.username ? ` (${user.username})` : ''}`,
            value: String(user.user_id),
          }))
          .sort((a, b) => a.label.localeCompare(b.label, 'zh'));
        setUserOptions(options);
      })
      .catch(() => {
        if (!cancelled) setLoadError((prev) => prev || '用户列表加载失败');
      })
      .finally(() => {
        if (!cancelled) setUsersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const departmentTree = useMemo(
    () => buildDepartmentTree(departmentTreeRaw),
    [departmentTreeRaw],
  );

  const lookup = useMemo(() => {
    const roles = new Map<string, string>();
    roleOptions.forEach((option) => roles.set(option.value, option.label));
    const users = new Map<string, string>();
    userOptions.forEach((option) => users.set(option.value, option.label));
    const departments = new Map<string, string>();
    collectDepartmentNames(departmentTreeRaw, departments);
    return { roles, users, departments };
  }, [roleOptions, userOptions, departmentTreeRaw]);

  return {
    roleOptions,
    userOptions,
    departmentTree,
    departmentTreeRaw,
    lookup,
    rolesLoading,
    usersLoading,
    loadError,
  };
}
