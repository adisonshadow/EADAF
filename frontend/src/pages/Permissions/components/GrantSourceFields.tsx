import { useEffect, useRef, useState } from 'react';
import { Alert, Checkbox, Select, Space, TreeSelect, Typography } from 'antd';
import type { DepartmentTreeOptionNode, SelectOption } from '../hooks/useGrantSubjectOptions';
import {
  DUTY_OPTIONS,
  type DepartmentSelection,
  type SourceSelection,
} from '../utils/grants';

const { Text } = Typography;

export interface GrantSourceFieldsProps {
  value: SourceSelection;
  onChange: (next: SourceSelection) => void;
  /** 管理台能力不提供「全部登录用户」 */
  allowAllUsers: boolean;
  /** 仅 BUSINESS_API 提供「随应用组织范围」 */
  allowAppBoundOrg: boolean;
  roleOptions: SelectOption[];
  userOptions: SelectOption[];
  departmentTree: DepartmentTreeOptionNode[];
  departmentNameMap?: Map<string, string>;
  rolesLoading?: boolean;
  usersLoading?: boolean;
  disabled?: boolean;
}

interface SectionEnabled {
  role: boolean;
  user: boolean;
  department: boolean;
  duty: boolean;
}

/**
 * 复选「开通来源」编辑器（并集语义，不提供互斥模式）。
 * 勾选来源不会清空其他来源；「全部登录用户」与其它来源共存时仅提示冗余。
 */
const GrantSourceFields: React.FC<GrantSourceFieldsProps> = ({
  value,
  onChange,
  allowAllUsers,
  allowAppBoundOrg,
  roleOptions,
  userOptions,
  departmentTree,
  departmentNameMap,
  rolesLoading,
  usersLoading,
  disabled,
}) => {
  const [enabled, setEnabled] = useState<SectionEnabled>({
    role: value.roleIds.length > 0,
    user: value.userIds.length > 0,
    department: value.departments.length > 0,
    duty: value.duties.length > 0,
  });
  const prevCounts = useRef({
    role: value.roleIds.length,
    user: value.userIds.length,
    department: value.departments.length,
    duty: value.duties.length,
  });

  useEffect(() => {
    const nextCounts = {
      role: value.roleIds.length,
      user: value.userIds.length,
      department: value.departments.length,
      duty: value.duties.length,
    };
    setEnabled((prev) => ({
      role:
        nextCounts.role > 0
          ? true
          : prevCounts.current.role > 0
            ? false
            : prev.role,
      user:
        nextCounts.user > 0
          ? true
          : prevCounts.current.user > 0
            ? false
            : prev.user,
      department:
        nextCounts.department > 0
          ? true
          : prevCounts.current.department > 0
            ? false
            : prev.department,
      duty:
        nextCounts.duty > 0
          ? true
          : prevCounts.current.duty > 0
            ? false
            : prev.duty,
    }));
    prevCounts.current = nextCounts;
  }, [value.roleIds.length, value.userIds.length, value.departments.length, value.duties.length]);

  // 不支持的来源（如批量里含管理台能力时的 all_users）自动去掉，避免误提交
  useEffect(() => {
    if (!allowAllUsers && value.allUsers) {
      onChange({ ...value, allUsers: false });
    }
  }, [allowAllUsers, value, onChange]);

  useEffect(() => {
    if (!allowAppBoundOrg && value.appBoundOrg) {
      onChange({ ...value, appBoundOrg: false });
    }
  }, [allowAppBoundOrg, value, onChange]);

  const hasOtherSources =
    value.roleIds.length > 0
    || value.userIds.length > 0
    || value.departments.length > 0
    || value.duties.length > 0
    || value.appBoundOrg;

  const toggleSection = (key: keyof SectionEnabled, checked: boolean) => {
    setEnabled((prev) => ({ ...prev, [key]: checked }));
    if (!checked) {
      if (key === 'role') onChange({ ...value, roleIds: [] });
      if (key === 'user') onChange({ ...value, userIds: [] });
      if (key === 'department') onChange({ ...value, departments: [] });
      if (key === 'duty') onChange({ ...value, duties: [] });
    }
  };

  const departmentValue = Array.from(new Set(value.departments.map((d) => d.id))).map((id) => ({
    value: id,
    label: departmentNameMap?.get(id) || id,
  }));

  const handleDepartmentSelect = (next: unknown) => {
    const list = Array.isArray(next) ? next : next == null ? [] : [next];
    const ids = list
      .map((item) => (typeof item === 'object' && item !== null ? String((item as { value?: string }).value || '') : String(item)))
      .filter(Boolean);
    const nextDepartments: DepartmentSelection[] = [];
    ids.forEach((id) => {
      const existing = value.departments.filter((d) => d.id === id);
      if (existing.length) nextDepartments.push(...existing);
      else nextDepartments.push({ id, includeDescendants: true });
    });
    onChange({ ...value, departments: nextDepartments });
  };

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <div>
        <Text strong>开通来源</Text>
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            多个来源取并集；取消勾选/移除来源即收回，不会影响未改动的来源。
          </Text>
        </div>
      </div>

      {allowAllUsers ? (
        <div>
          <Checkbox
            checked={value.allUsers}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, allUsers: event.target.checked })}
          >
            全部登录用户
          </Checkbox>
          {value.allUsers && hasOtherSources ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 8 }}
              message="已被「全部登录用户」覆盖，建议移除其他来源"
              description="取消勾选「全部登录用户」不会清空已选的角色/用户/组织/职责，仍会保留。"
            />
          ) : null}
        </div>
      ) : (
        <Alert
          type="info"
          showIcon
          message="管理台能力不支持「全部登录用户」来源，只能开通给指定角色、用户、组织或三员职责。"
        />
      )}

      <div>
        <Checkbox
          checked={enabled.role}
          disabled={disabled}
          onChange={(event) => toggleSection('role', event.target.checked)}
        >
          指定角色
        </Checkbox>
        <Select
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          maxTagCount="responsive"
          style={{ width: '100%', marginTop: 8 }}
          placeholder="选择角色（超级管理员默认拥有全部权限，无需选择）"
          disabled={disabled || !enabled.role}
          loading={rolesLoading}
          options={roleOptions}
          value={value.roleIds}
          onChange={(next: string[]) => {
            if (next.length > 0) setEnabled((prev) => ({ ...prev, role: true }));
            onChange({ ...value, roleIds: next || [] });
          }}
        />
      </div>

      <div>
        <Checkbox
          checked={enabled.user}
          disabled={disabled}
          onChange={(event) => toggleSection('user', event.target.checked)}
        >
          指定用户
        </Checkbox>
        <Select
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          maxTagCount="responsive"
          style={{ width: '100%', marginTop: 8 }}
          placeholder="搜索并选择用户"
          disabled={disabled || !enabled.user}
          loading={usersLoading}
          options={userOptions}
          value={value.userIds}
          onChange={(next: string[]) => {
            if (next.length > 0) setEnabled((prev) => ({ ...prev, user: true }));
            onChange({ ...value, userIds: next || [] });
          }}
        />
      </div>

      <div>
        <Checkbox
          checked={enabled.department}
          disabled={disabled}
          onChange={(event) => toggleSection('department', event.target.checked)}
        >
          指定组织
        </Checkbox>
        <TreeSelect
          multiple
          treeCheckable
          treeCheckStrictly
          allowClear
          showSearch
          treeNodeFilterProp="title"
          treeDefaultExpandAll
          treeLine
          maxTagCount="responsive"
          style={{ width: '100%', marginTop: 8 }}
          placeholder="选择组织（新选组织默认包含下级组织）"
          disabled={disabled || !enabled.department}
          treeData={departmentTree}
          value={departmentValue as never}
          onChange={handleDepartmentSelect}
        />
        {enabled.department && value.departments.length > 0 ? (
          <div
            style={{
              marginTop: 8,
              border: '1px solid #f0f0f0',
              borderRadius: 6,
              padding: '6px 10px',
              maxHeight: 180,
              overflow: 'auto',
            }}
          >
            {value.departments.map((dept, index) => (
              <div
                key={`${dept.id}-${index}`}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '3px 0' }}
              >
                <Text ellipsis style={{ flex: 1 }}>{departmentNameMap?.get(dept.id) || dept.id}</Text>
                <Checkbox
                  checked={dept.includeDescendants}
                  disabled={disabled}
                  onChange={(event) => {
                    const nextDepartments = value.departments.map((item, i) =>
                      i === index ? { ...item, includeDescendants: event.target.checked } : item,
                    );
                    onChange({ ...value, departments: nextDepartments });
                  }}
                >
                  包含下级组织
                </Checkbox>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div>
        <Checkbox
          checked={enabled.duty}
          disabled={disabled}
          onChange={(event) => toggleSection('duty', event.target.checked)}
        >
          三员职责
        </Checkbox>
        <Checkbox.Group
          style={{ marginTop: 8, display: 'flex' }}
          disabled={disabled || !enabled.duty}
          options={DUTY_OPTIONS}
          value={value.duties}
          onChange={(next) => {
            if (next.length > 0) setEnabled((prev) => ({ ...prev, duty: true }));
            onChange({ ...value, duties: next as string[] });
          }}
        />
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>仅在启用三员模式时生效。</Text>
        </div>
      </div>

      {allowAppBoundOrg ? (
        <div>
          <Checkbox
            checked={value.appBoundOrg}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, appBoundOrg: event.target.checked })}
          >
            随应用组织范围
          </Checkbox>
          <div style={{ marginTop: 4 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              用户需通过已授权该业务 API 的应用 SSO 进入，且属于该应用绑定的组织范围；该来源与其他来源是并集，
              只有显式取消勾选才会收回。
            </Text>
          </div>
        </div>
      ) : null}
    </Space>
  );
};

export default GrantSourceFields;
