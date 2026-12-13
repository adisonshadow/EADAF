import { ProFormColumnsType } from "@ant-design/pro-components";
import UUIDDisplay from "@/components/UUIDDisplay";
import { Tag } from 'antd';
import dayjs from 'dayjs';
import { getDepartmentsTree } from "@/services/EADAF/api/departments";
import { useEffect, useState } from "react";
import type { MixedFieldType } from "@/types/schema";
import { attachCreatedUpdatedAtColumnRender, createdUpdatedAtTableField } from '@/utils/createdUpdatedAtColumn';

// 字段定义
export const fieldDefinitions: MixedFieldType[] = [
  {
    title: "部门名称",
    dataIndex: "name",
    valueType: 'text',
    formItemProps: {
      rules: [
        { required: true, message: '请输入部门名称' },
        { min: 2, message: '部门名称至少2个字符' },
        { max: 50, message: '部门名称最多50个字符' },
      ]
    },
    ifShowInTable: true,
    ifShowInDetail: true,
    ifShowInForm: true,
    width: 240,
  },
  {
    title: "部门ID",
    dataIndex: "department_id",
    valueType: 'text',
    copyable: true,
    ifShowInTable: true,
    hideInSearch: true,
    ifShowInDetail: true,
    ifShowInForm: false,
  },
  {
    title: "上级部门",
    dataIndex: "parent_id",
    valueType: 'treeSelect',
    hideInSearch: true,
    formItemProps: {
      tooltip: '不选择则表示创建为顶级部门',
      rules: [],
    },
    fieldProps: {
      treeData: [],
      allowClear: true,
      treeDefaultExpandAll: true,
      showSearch: true,
      treeNodeFilterProp: 'title',
      fieldNames: {
        label: 'name',
        value: 'department_id',
        children: 'children',
      },
    },
    ifShowInTable: true,
    ifShowInDetail: true,
    ifShowInForm: true,
  },
  {
    title: "组织类型",
    dataIndex: "department_type",
    valueType: 'select',
    initialValue: 'BUSINESS',
    formItemProps: {
      tooltip: '观察者组织在业务应用（如 PCS）中只显示该组织这一层，不展示下级与人员明细，也不可编辑',
    },
    fieldProps: {
      allowClear: false,
      options: [
        { label: '普通组织', value: 'BUSINESS' },
        { label: '观察者组织', value: 'OBSERVER' },
      ],
    },
    ifShowInTable: true,
    hideInSearch: true,
    ifShowInDetail: true,
    ifShowInForm: true,
    width: 120,
  },
  {
    title: "临时组",
    dataIndex: "is_temporary",
    valueType: 'switch',
    formItemProps: {
      tooltip: '临时组到期后，绑定的角色自动失效（成员不再继承）；过期时间随时可改',
    },
    fieldProps: {
      checkedChildren: '是',
      unCheckedChildren: '否',
    },
    ifShowInTable: true,
    hideInSearch: true,
    ifShowInDetail: true,
    ifShowInForm: true,
    width: 100,
  },
  {
    title: "过期时间",
    dataIndex: "expires_at",
    valueType: 'dateTime',
    formItemProps: {
      tooltip: '仅临时组需要；到期后该组织绑定的角色立即失效',
    },
    fieldProps: {
      showTime: true,
      format: 'YYYY-MM-DD HH:mm',
      style: { width: '100%' },
      placeholder: '请选择过期时间',
    },
    ifShowInTable: true,
    hideInSearch: true,
    ifShowInDetail: true,
    ifShowInForm: true,
    width: 190,
  },
  {
    title: "创建时间",
    dataIndex: "created_at",
    valueType: 'dateTime',
    readonly: true,
    hideInSearch: true,
    ifShowInTable: false,
    ifShowInDetail: true,
    ifShowInForm: false,
    width: 180,
  },
  {
    title: "更新时间",
    dataIndex: "updated_at",
    valueType: 'dateTime',
    readonly: true,
    hideInSearch: true,
    ifShowInTable: false,
    ifShowInDetail: true,
    ifShowInForm: false,
    width: 180,
  },
  createdUpdatedAtTableField,
  {
    title: "绑定角色",
    dataIndex: "role_ids",
    valueType: 'select',
    formItemProps: {
      tooltip: '该组织成员可继承的角色，可多选',
    },
    fieldProps: {
      mode: 'multiple',
      allowClear: true,
      placeholder: '请选择角色',
      options: [],
    },
    ifShowInTable: true,
    ifShowInDetail: true,
    ifShowInForm: true,
    width: 200,
  },
  {
    title: "绑定平台应用",
    dataIndex: "application_ids",
    valueType: 'select',
    formItemProps: {
      tooltip: '绑定后，只有该组织及其所有下级部门的成员可以通过 SSO 访问这些应用；超级管理员不受限制。应用令牌（应用自身鉴权）不受影响',
    },
    fieldProps: {
      mode: 'multiple',
      allowClear: true,
      placeholder: '请选择平台应用',
      options: [],
    },
    ifShowInTable: true,
    hideInSearch: true,
    ifShowInDetail: true,
    ifShowInForm: true,
    width: 240,
  },
];

// 表格列配置
export const tableColumns = attachCreatedUpdatedAtColumnRender(
  fieldDefinitions
  .filter(field => field.ifShowInTable)
  .map(field => {
    if (field.dataIndex === 'department_id') {
      return {
        ...field,
        width: field.width,
        render: (text: any, record: any) => {
          const department_id = record.department_id;
          if (!department_id || department_id === '') return null;
          return <UUIDDisplay uuid={String(department_id)} />;
        },
      };
    }
    if (field.dataIndex === 'parent_id') {
      return {
        ...field,
        width: field.width,
        render: (text: any, record: any) => {
          const parent_id = record.parent_id;
          if (!parent_id || parent_id === '') return '无';
          return <UUIDDisplay uuid={String(parent_id)} />;
        },
      };
    }
    if (field.dataIndex === 'department_type') {
      return {
        ...field,
        width: field.width,
        render: (_: unknown, record: any) => (
          String(record.department_type || 'BUSINESS').toUpperCase() === 'OBSERVER'
            ? <Tag color="purple">观察者</Tag>
            : <Tag>普通</Tag>
        ),
      };
    }
    if (field.dataIndex === 'is_temporary') {
      return {
        ...field,
        width: field.width,
        render: (_: unknown, record: any) => {
          if (!record.is_temporary) return <span style={{ color: 'rgba(0,0,0,0.45)' }}>常设</span>;
          return <Tag color={record.expired ? 'red' : 'blue'}>{record.expired ? '已过期' : '临时组'}</Tag>;
        },
      };
    }
    if (field.dataIndex === 'expires_at') {
      return {
        ...field,
        width: field.width,
        render: (_: unknown, record: any) => {
          if (!record.is_temporary || !record.expires_at) return '-';
          const text = dayjs(record.expires_at).format('YYYY-MM-DD HH:mm');
          return record.expired
            ? <span style={{ color: '#cf1322' }}>{text}（已过期）</span>
            : <span>{text}</span>;
        },
      };
    }
    if (field.dataIndex === 'role_ids') {
      return {
        ...field,
        width: field.width,
        render: (_: unknown, record: any) => {
          const roles = record.roles || [];
          if (!roles.length) return '-';
          return (
            <>
              {roles.map((role: { role_id: string; role_name: string }) => (
                <Tag
                  key={role.role_id}
                  style={record.expired ? { opacity: 0.45, textDecoration: 'line-through' } : undefined}
                >
                  {role.role_name}
                </Tag>
              ))}
            </>
          );
        },
      };
    }
    if (field.dataIndex === 'application_ids') {
      return {
        ...field,
        width: field.width,
        render: (_: unknown, record: any) => {
          const applications = record.applications || [];
          if (!applications.length) return '-';
          return (
            <>
              {applications.map((application: { application_id: string; name?: string; code?: string }) => (
                <Tag key={application.application_id} color="blue">
                  {application.name || application.code || application.application_id}
                </Tag>
              ))}
            </>
          );
        },
      };
    }
    return {
      ...field,
      width: field.width,
    };
  }),
);

// 部门详情表单配置
export const departmentDetailFormColumns = fieldDefinitions
  .filter(field => field.ifShowInDetail)
  .map(field => {
    const { width, ...rest } = field;
    if (field.dataIndex === 'department_type') {
      return {
        ...rest,
        render: (_: unknown, record: any) => (
          String(record.department_type || 'BUSINESS').toUpperCase() === 'OBSERVER'
            ? '观察者组织'
            : '普通组织'
        ),
      };
    }
    if (field.dataIndex === 'is_temporary') {
      return {
        ...rest,
        render: (_: unknown, record: any) => (record.is_temporary ? '是' : '否'),
      };
    }
    if (field.dataIndex === 'expires_at') {
      return {
        ...rest,
        render: (_: unknown, record: any) =>
          record.is_temporary && record.expires_at
            ? `${dayjs(record.expires_at).format('YYYY-MM-DD HH:mm')}${record.expired ? '（已过期）' : ''}`
            : '-',
      };
    }
    if (field.dataIndex === 'role_ids') {
      return {
        ...rest,
        render: (_: unknown, record: any) => {
          const roles = record.roles || [];
          if (!roles.length) return '-';
          return (
            <>
              {roles.map((role: { role_id: string; role_name: string }) => (
                <Tag
                  key={role.role_id}
                  style={record.expired ? { opacity: 0.45, textDecoration: 'line-through' } : undefined}
                >
                  {role.role_name}
                </Tag>
              ))}
            </>
          );
        },
      };
    }
    if (field.dataIndex === 'application_ids') {
      return {
        ...rest,
        render: (_: unknown, record: any) => {
          const applications = record.applications || [];
          if (!applications.length) return '-';
          return (
            <>
              {applications.map((application: { application_id: string; name?: string; code?: string }) => (
                <Tag key={application.application_id} color="blue">
                  {application.name || application.code || application.application_id}
                </Tag>
              ))}
            </>
          );
        },
      };
    }
    return {
      ...rest,
    };
  });

// 部门编辑表单配置
export const departmentEditFormColumns = fieldDefinitions
  .filter(field => field.ifShowInForm)
  .map(field => {
    const { width, ...rest } = field;
    return {
      ...rest,
    };
  });

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 新建部门表单（含「是否自动创建唯一ID」；关闭后手填部门ID）
export const departmentCreateFormColumns = [
  {
    title: '是否自动创建唯一ID',
    dataIndex: 'auto_create_department_id',
    valueType: 'switch' as const,
    initialValue: true,
    colProps: { span: 12 },
    fieldProps: {
      checkedChildren: '是',
      unCheckedChildren: '否',
    },
  },
  {
    valueType: 'dependency' as const,
    name: ['auto_create_department_id'],
    columns: ({ auto_create_department_id }: { auto_create_department_id?: boolean }) => {
      if (auto_create_department_id !== false) return [];
      return [
        {
          title: '部门ID',
          dataIndex: 'department_id',
          valueType: 'text' as const,
          colProps: { span: 12 },
          formItemProps: {
            tooltip: '部门 ID 为标准 UUID，须全局唯一；例如 50000001-0000-4000-8000-100000000001',
            rules: [
              { required: true, message: '请输入部门 ID' },
              { pattern: UUID_PATTERN, message: '请输入有效的 UUID 格式' },
            ],
          },
          fieldProps: {
            placeholder: '50000001-0000-4000-8000-100000000001',
          },
        },
      ];
    },
  },
  ...departmentEditFormColumns,
];

// 创建一个自定义 hook 来获取部门数据
export const useDepartmentOptions = () => {
  const [departmentTree, setDepartmentTree] = useState<any[]>([]);

  useEffect(() => {
    const fetchDepartments = async () => {
      try {
        const response = await getDepartmentsTree();
        if (response.code === 200 && response.data?.items) {
          setDepartmentTree(response.data.items);
        }
      } catch (error) {
        console.error('获取部门树失败:', error);
      }
    };

    fetchDepartments();
  }, []);

  return departmentTree;
}; 