import {
  BetaSchemaForm,
  PageContainer,
  type ProFormInstance,
} from '@ant-design/pro-components';
import { DeleteOutlined } from '@ant-design/icons';
import { Button, Space, Spin } from 'antd';
import { message, modal } from '@/utils/antdAppApis';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useReturnToList } from '@/hooks/useReturnToList';
import PageContainerTitleWithBack from '@/components/PageContainerTitleWithBack';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import { useRoleOptions } from '@/hooks/useRoleOptions';
import {
  getDepartmentsTree,
  getDepartmentsDepartmentId,
  postDepartments,
  putDepartmentsDepartmentId,
  putDepartmentsDepartmentIdRoles,
  deleteDepartmentsDepartmentId,
} from '@/services/EADAF/api/departments';
import { getApplications } from '@/services/EADAF/api/applications';
import { departmentEditFormColumns, departmentCreateFormColumns } from './Schemas';
import { useSecurityAdminReadOnly } from '@/hooks/useSecurityAdminReadOnly';

export type OrganizationPageMode = 'create' | 'edit';

const PAGE_TITLE: Record<OrganizationPageMode, string> = {
  create: '新建部门',
  edit: '编辑部门',
};

const LIST_PATH = '/member_org/organization';

/** 表单里的日期可能是 dayjs / Date / 'YYYY-MM-DD HH:mm:ss'，统一转 ISO 给后端 */
const toIsoOrNull = (input: unknown): string | null => {
  if (!input) return null;
  const date = input instanceof Date ? input : new Date(String(input).replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

interface OrganizationFormPageProps {
  mode: OrganizationPageMode;
}

const OrganizationFormPage: React.FC<OrganizationFormPageProps> = ({ mode }) => {
  const navigate = useNavigate();
  const navigateToList = useReturnToList();
  const { id } = useParams<{ id: string }>();
  const formRef = useRef<ProFormInstance>(null);
  const { roleOptions } = useRoleOptions();
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [departmentTree, setDepartmentTree] = useState<any[]>([]);
  const [applicationOptions, setApplicationOptions] = useState<{ label: string; value: string }[]>([]);
  /** 临时组开关：关掉时隐藏过期时间，并在提交时把它清空 */
  const [isTemporary, setIsTemporary] = useState(false);
  const readOnly = useSecurityAdminReadOnly();

  const loadDepartmentTree = useCallback(async () => {
    try {
      const response = await getDepartmentsTree();
      if (!isApiSuccess(response)) {
        message.error(getApiErrorMessage(response, '获取部门树失败'));
        return;
      }
      const data = getApiData<{ items?: any[] }>(response);
      if (data?.items) {
        setDepartmentTree(data.items);
      }
    } catch (error) {
      message.error(getApiErrorMessage(error, '获取部门树失败'));
    }
  }, []);

  const loadApplicationOptions = useCallback(async () => {
    try {
      const response = await getApplications({ page: 1, size: -1 });
      if (!isApiSuccess(response)) {
        message.error(getApiErrorMessage(response, '获取平台应用失败'));
        return;
      }
      const data = getApiData<{ items?: API.Application[] }>(response);
      setApplicationOptions(
        (data?.items || [])
          .filter((item) => item.application_id)
          .map((item) => ({
            label: `${item.name || item.code || item.application_id}${item.code ? `（${item.code}）` : ''}`,
            value: String(item.application_id),
          })),
      );
    } catch (error) {
      message.error(getApiErrorMessage(error, '获取平台应用失败'));
    }
  }, []);

  const injectFormOptions = useCallback(
    (columns: typeof departmentEditFormColumns) =>
      columns.map((column) => {
        if (column.dataIndex === 'parent_id') {
          return {
            ...column,
            fieldProps: {
              ...column.fieldProps,
              treeData: departmentTree,
            },
          };
        }
        if (column.dataIndex === 'role_ids') {
          return {
            ...column,
            fieldProps: {
              ...column.fieldProps,
              options: roleOptions,
            },
          };
        }
        if (column.dataIndex === 'application_ids') {
          return {
            ...column,
            fieldProps: {
              ...column.fieldProps,
              options: applicationOptions,
            },
          };
        }
        return column;
      }),
    [applicationOptions, departmentTree, roleOptions],
  );

  const formColumns = useMemo(() => {
    const base = (mode === 'create'
      ? departmentCreateFormColumns
      : [
          {
            title: '部门ID',
            dataIndex: 'department_id',
            valueType: 'text' as const,
            readonly: true,
            colProps: { span: 12 },
          },
          ...departmentEditFormColumns,
        ]) as typeof departmentEditFormColumns;

    // 只有临时组才显示过期时间，且必填
    const visible = base
      .filter((column) => column.dataIndex !== 'expires_at' || isTemporary)
      .map((column) =>
        column.dataIndex === 'expires_at'
          ? {
              ...column,
              formItemProps: {
                ...(column.formItemProps || {}),
                rules: [{ required: true, message: '请选择过期时间' }],
              },
            }
          : column,
      );

    return injectFormOptions(visible);
  }, [injectFormOptions, mode, isTemporary]);

  const loadDetail = useCallback(async () => {
    if (mode !== 'edit' || !id) return;

    setLoading(true);
    try {
      const response = await getDepartmentsDepartmentId({ department_id: id });
      if (response.code !== 200 || !response.data) {
        message.error('获取部门详情失败');
        navigateToList(LIST_PATH, { replace: true });
        return;
      }
      const detail = response.data as API.Department;
      const processedData = {
        ...detail,
        role_ids:
          detail.role_ids ||
          detail.roles?.map((r) => r.role_id).filter(Boolean) ||
          [],
        application_ids:
          detail.application_ids ||
          detail.applications?.map((item) => item.application_id).filter((v): v is string => Boolean(v)) ||
          [],
      };
      formRef.current?.setFieldsValue(processedData);
      setIsTemporary(Boolean(detail.is_temporary));
    } catch {
      message.error('获取部门详情失败');
      navigateToList(LIST_PATH, { replace: true });
    } finally {
      setLoading(false);
    }
  }, [id, mode, navigate]);

  useEffect(() => {
    void loadDepartmentTree();
    void loadApplicationOptions();
  }, [loadApplicationOptions, loadDepartmentTree]);

  useEffect(() => {
    if (mode === 'edit') {
      void loadDetail();
      return;
    }
    formRef.current?.resetFields();
    formRef.current?.setFieldsValue({ auto_create_department_id: true });
  }, [loadDetail, mode]);

  const handleFinish = async (value: Record<string, unknown>) => {
    if (readOnly) {
      message.warning('安全保密管理员在「身份与权限」中只读');
      return false;
    }
    try {
      setSaving(true);
      const temporary = Boolean(value.is_temporary);
      if (temporary && !value.expires_at) {
        message.error('临时组必须设置过期时间');
        return false;
      }
      const temporaryFields = {
        is_temporary: temporary,
        expires_at: temporary ? toIsoOrNull(value.expires_at) : null,
      };

      if (mode === 'create') {
        const applicationIds = Array.isArray(value.application_ids)
          ? (value.application_ids as string[])
          : [];
        const autoCreateDepartmentId = value.auto_create_department_id !== false;
        const requestedDepartmentId = autoCreateDepartmentId
          ? ''
          : String(value.department_id || '').trim();
        const response = await postDepartments({
          name: String(value.name || ''),
          parent_id: (value.parent_id as string) || undefined,
          department_type: (value.department_type as 'BUSINESS' | 'OBSERVER') || 'BUSINESS',
          ...temporaryFields,
          application_ids: applicationIds,
          ...(requestedDepartmentId ? { department_id: requestedDepartmentId } : {}),
        });

        if (!response.code || response.code < 200 || response.code >= 300) {
          message.error(response.message || '创建失败');
          return false;
        }

        const roleIds = Array.isArray(value.role_ids) ? value.role_ids : [];
        const departmentId = response.data?.department_id;
        if (departmentId && roleIds.length) {
          await putDepartmentsDepartmentIdRoles(
            { department_id: departmentId },
            { role_ids: roleIds },
          );
        }

        message.success('创建成功');
        navigateToList(LIST_PATH, { extraSearch: `highlight=${departmentId || ''}` });
        return true;
      }

      if (!id) return false;

      const response = await putDepartmentsDepartmentId(
        { department_id: id },
        {
          name: String(value.name || ''),
          parent_id: (value.parent_id as string) || undefined,
          department_type: (value.department_type as 'BUSINESS' | 'OBSERVER') || 'BUSINESS',
          ...temporaryFields,
          application_ids: Array.isArray(value.application_ids)
            ? (value.application_ids as string[])
            : [],
        },
      );

      if (!response.code || response.code < 200 || response.code >= 300) {
        message.error(response.message || '更新失败');
        return false;
      }

      const roleIds = Array.isArray(value.role_ids) ? value.role_ids : [];
      await putDepartmentsDepartmentIdRoles({ department_id: id }, { role_ids: roleIds });

      message.success('更新成功');
      navigateToList(LIST_PATH);
      return true;
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '保存失败';
      message.error(errMsg);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!id) return;
    modal.confirm({
      title: '确认删除',
      content: '确定要删除该部门吗？',
      onOk: async () => {
        try {
          setDeleteLoading(true);
          const response = await deleteDepartmentsDepartmentId({ department_id: id });
          if (response.code && response.code >= 200 && response.code < 300) {
            message.success('删除成功');
            navigateToList(LIST_PATH);
          } else {
            message.error(response.message || '删除失败');
          }
        } catch (error: unknown) {
          const errMsg =
            (error as { response?: { data?: { message?: string } } })?.response?.data?.message ||
            '删除失败';
          message.error(errMsg);
        } finally {
          setDeleteLoading(false);
        }
      },
    });
  };

  return (
    <>
      <PageContainer
        title={<PageContainerTitleWithBack title={PAGE_TITLE[mode]} backTo={LIST_PATH} />}
        extra={
          <Space>
            {!readOnly && mode === 'edit' && (
              <Button
                danger
                ghost
                icon={<DeleteOutlined />}
                loading={deleteLoading}
                onClick={handleDelete}
              >
                删除
              </Button>
            )}
            {readOnly ? (
              <Button disabled>只读</Button>
            ) : (
              <Button type="primary" loading={saving} onClick={() => formRef.current?.submit()}>
                保存
              </Button>
            )}
          </Space>
        }
      >
        <Spin spinning={loading}>
          <BetaSchemaForm
            formRef={formRef}
            layoutType="Form"
            columns={formColumns}
            submitter={false}
            readonly={readOnly}
            onFinish={handleFinish}
            onValuesChange={(_, allValues) => setIsTemporary(Boolean(allValues.is_temporary))}
            grid
            rowProps={{ gutter: [16, 16] }}
            colProps={{ span: 12 }}
          />
        </Spin>
      </PageContainer>
    </>
  );
};

export default OrganizationFormPage;
