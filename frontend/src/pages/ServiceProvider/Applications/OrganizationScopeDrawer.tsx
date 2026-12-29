import { ApartmentOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { message } from '@/utils/antdAppApis';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getDepartments } from '@/services/EADAF/api/departments';
import {
  deleteApplicationOrganization,
  getApplicationOrganizations,
  postApplicationOrganizationCreate,
  postApplicationOrganizations,
  type ApplicationOrganizationItem,
  type ApplicationOrganizationsData,
} from '@/services/EADAF/api/applicationPermissions';
import {
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
  parseApiListResponse,
} from '@/utils/apiResponse';
import { SYSTEM_APPLICATION_CODE } from './Schemas';

const { Text } = Typography;

export interface OrganizationScopeDrawerApplication {
  application_id: string;
  code?: string;
  name?: string;
}

interface OrganizationScopeDrawerProps {
  open: boolean;
  application: OrganizationScopeDrawerApplication | null;
  onClose: () => void;
  /** 绑定 / 解绑 / 新建并绑定成功后的回调（刷新列表等） */
  onChanged?: () => void;
}

function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

interface OrgDisplayStatus {
  label: string;
  color: string;
  unavailable: boolean;
  reason?: string;
}

function getOrgDisplayStatus(org: ApplicationOrganizationItem): OrgDisplayStatus {
  const rawStatus = String(org.effective_status || org.status || '').toUpperCase();
  const expiresAt = org.expires_at ? new Date(org.expires_at).getTime() : NaN;
  const expiredByTime = Number.isFinite(expiresAt) && expiresAt < Date.now();
  const rawReason = org.unavailable_reason ? String(org.unavailable_reason).trim() : '';
  const reasonLabelMap: Record<string, string> = {
    deleted: '组织已删除',
    expired: '临时组已过期',
    disabled: '组织已停用',
  };
  const apiReason = rawReason ? reasonLabelMap[rawReason.toLowerCase()] || rawReason : '';

  if (rawStatus === 'DELETED') {
    return { label: '已删除', color: 'red', unavailable: true, reason: apiReason || '组织已删除' };
  }
  if (rawStatus === 'EXPIRED' || (org.is_temporary && expiredByTime)) {
    return {
      label: '已过期',
      color: 'orange',
      unavailable: true,
      reason:
        apiReason ||
        (org.expires_at
          ? `临时组已于 ${formatDateTime(org.expires_at)} 过期`
          : '临时组已过期'),
    };
  }
  if (rawStatus === 'DISABLED') {
    return { label: '已停用', color: 'red', unavailable: true, reason: apiReason || '组织已停用' };
  }
  if (rawStatus === 'ARCHIVED') {
    return { label: '已归档', color: 'red', unavailable: true, reason: apiReason || '组织已归档' };
  }
  if (apiReason) {
    return { label: '不可用', color: 'red', unavailable: true, reason: apiReason };
  }
  if (rawStatus === 'ACTIVE' || !rawStatus) {
    return {
      label: '生效中',
      color: 'green',
      unavailable: false,
      reason:
        org.is_temporary && org.expires_at
          ? `临时组，${formatDateTime(org.expires_at)} 过期`
          : undefined,
    };
  }
  return { label: rawStatus, color: 'default', unavailable: false };
}

const OrganizationScopeDrawer: React.FC<OrganizationScopeDrawerProps> = ({
  open,
  application,
  onClose,
  onChanged,
}) => {
  const appId = application?.application_id || '';
  const isSystemApplication = application?.code === SYSTEM_APPLICATION_CODE;

  const [organizations, setOrganizations] = useState<ApplicationOrganizationItem[]>([]);
  const [orgLoading, setOrgLoading] = useState(false);
  const [orgError, setOrgError] = useState<string | null>(null);
  const [serverReadOnly, setServerReadOnly] = useState(false);
  const [departments, setDepartments] = useState<API.Department[]>([]);
  const [departmentsLoaded, setDepartmentsLoaded] = useState(false);
  const [departmentsError, setDepartmentsError] = useState<string | null>(null);

  const [bindOpen, setBindOpen] = useState(false);
  const [bindIds, setBindIds] = useState<string[]>([]);
  const [binding, setBinding] = useState(false);
  const [unbindingId, setUnbindingId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm();

  const loadOrganizations = useCallback(async () => {
    if (!appId) return;
    setOrgLoading(true);
    setOrgError(null);
    try {
      const response = await getApplicationOrganizations(appId);
      if (!isApiSuccess(response)) {
        setOrgError((response as { message?: string }).message || '加载组织范围失败');
        return;
      }
      const data = getApiData<ApplicationOrganizationsData>(response);
      setOrganizations(Array.isArray(data?.items) ? data.items : []);
      setServerReadOnly(data?.readOnly === true);
    } catch (error) {
      setOrgError(getApiErrorMessage(error, '加载组织范围失败'));
    } finally {
      setOrgLoading(false);
    }
  }, [appId]);

  const loadDepartments = useCallback(async () => {
    setDepartmentsError(null);
    try {
      const response = await getDepartments({ page: 1, size: -1 });
      if (!isApiSuccess(response)) {
        setDepartmentsError(
          (response as { message?: string }).message || '加载组织列表失败',
        );
        return;
      }
      const { items } = parseApiListResponse<API.Department>(response);
      setDepartments(items);
    } catch (error) {
      setDepartmentsError(getApiErrorMessage(error, '加载组织列表失败'));
    } finally {
      setDepartmentsLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!open || !appId) return;
    setOrganizations([]);
    setOrgError(null);
    setServerReadOnly(false);
    setBindOpen(false);
    setBindIds([]);
    setCreateOpen(false);
    setUnbindingId(null);
    setDepartmentsLoaded(false);
    setDepartmentsError(null);
    createForm.resetFields();
    void loadOrganizations();
    void loadDepartments();
  }, [open, appId, loadOrganizations, loadDepartments, createForm]);

  const departmentById = useMemo(() => {
    const map = new Map<string, API.Department>();
    departments.forEach((department) => {
      if (department.department_id) map.set(department.department_id, department);
    });
    return map;
  }, [departments]);

  const getParentName = useCallback(
    (org: ApplicationOrganizationItem): string => {
      if (org.parent_name) return String(org.parent_name);
      if (!org.parent_id) return '顶级组织';
      return departmentById.get(String(org.parent_id))?.name || `未知父组织（${org.parent_id}）`;
    },
    [departmentById],
  );

  const boundIdSet = useMemo(
    () => new Set(organizations.map((org) => org.department_id)),
    [organizations],
  );
  const readOnly = isSystemApplication || serverReadOnly;

  const departmentIsUnavailable = useCallback((department: API.Department): boolean => {
    const effectiveStatus = String(department.effective_status || department.status || '').toUpperCase();
    if (effectiveStatus === 'DISABLED' || effectiveStatus === 'EXPIRED' || effectiveStatus === 'ARCHIVED') {
      return true;
    }
    if (department.is_temporary && department.expires_at) {
      const expiresAt = new Date(department.expires_at).getTime();
      if (Number.isFinite(expiresAt) && expiresAt < Date.now()) return true;
    }
    return false;
  }, []);

  const buildDepartmentLabel = useCallback(
    (department: API.Department): string => {
      const id = department.department_id || '';
      const name = department.name || id;
      const parentName = department.parent_id
        ? departmentById.get(department.parent_id)?.name || '上级组织'
        : '';
      const parentPart = parentName ? `（上级：${parentName}）` : '（顶级组织）';
      const tempPart = department.is_temporary ? ' · 临时组' : '';
      const unavailablePart = departmentIsUnavailable(department) ? ' · 已停用/过期' : '';
      return `${name}${parentPart}${tempPart}${unavailablePart}`;
    },
    [departmentById, departmentIsUnavailable],
  );

  const bindOptions = useMemo(
    () =>
      departments
        .filter(
          (department) =>
            !!department.department_id && !boundIdSet.has(department.department_id),
        )
        .map((department) => ({
          value: department.department_id as string,
          label: buildDepartmentLabel(department),
          disabled: departmentIsUnavailable(department),
        })),
    [departments, boundIdSet, buildDepartmentLabel, departmentIsUnavailable],
  );

  const parentOptions = useMemo(
    () =>
      departments
        .filter((department) => !!department.department_id)
        .map((department) => ({
          value: department.department_id as string,
          label: buildDepartmentLabel(department),
          disabled: departmentIsUnavailable(department),
        })),
    [departments, buildDepartmentLabel, departmentIsUnavailable],
  );

  const handleBind = async () => {
    if (!appId) return;
    if (!bindIds.length) {
      message.warning('请至少选择一个组织');
      return;
    }
    setBinding(true);
    try {
      const response = await postApplicationOrganizations(appId, bindIds);
      if (!isApiSuccess(response)) {
        message.error((response as { message?: string }).message || '绑定组织失败');
        return;
      }
      const data = getApiData<ApplicationOrganizationsData>(response);
      if (Array.isArray(data?.items)) setOrganizations(data.items);
      else await loadOrganizations();
      const added = Array.isArray(data?.added) ? data.added : bindIds;
      message.success(added.length ? `已绑定 ${added.length} 个组织` : '所选组织均已绑定');
      setBindOpen(false);
      setBindIds([]);
      onChanged?.();
    } catch (error) {
      message.error(getApiErrorMessage(error, '绑定组织失败'));
    } finally {
      setBinding(false);
    }
  };

  const handleUnbind = async (org: ApplicationOrganizationItem) => {
    if (!appId) return;
    setUnbindingId(org.department_id);
    try {
      const response = await deleteApplicationOrganization(appId, org.department_id);
      if (!isApiSuccess(response)) {
        message.error((response as { message?: string }).message || '解除绑定失败');
        return;
      }
      const data = getApiData<ApplicationOrganizationsData>(response);
      if (Array.isArray(data?.items)) setOrganizations(data.items);
      else await loadOrganizations();
      message.success('已解除组织绑定');
      onChanged?.();
    } catch (error) {
      message.error(getApiErrorMessage(error, '解除绑定失败'));
    } finally {
      setUnbindingId(null);
    }
  };

  const handleCreate = async () => {
    if (!appId) return;
    let values: { name?: string; parent_id?: string; description?: string };
    try {
      values = await createForm.validateFields();
    } catch {
      return;
    }
    setCreating(true);
    try {
      const name = String(values.name || '').trim();
      const body: { name: string; parent_id?: string; description?: string } = { name };
      if (values.parent_id) body.parent_id = values.parent_id;
      const description = String(values.description || '').trim();
      if (description) body.description = description;
      const response = await postApplicationOrganizationCreate(appId, body);
      if (!isApiSuccess(response)) {
        message.error((response as { message?: string }).message || '新建并绑定组织失败');
        return;
      }
      message.success('组织已创建并绑定到本应用');
      setCreateOpen(false);
      createForm.resetFields();
      await loadOrganizations();
      void loadDepartments();
      onChanged?.();
    } catch (error) {
      message.error(getApiErrorMessage(error, '新建并绑定组织失败'));
    } finally {
      setCreating(false);
    }
  };

  const refreshAll = () => {
    void loadOrganizations();
    void loadDepartments();
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        width={840}
        title={`组织范围${application?.name ? ` - ${application.name}` : application?.code ? ` - ${application.code}` : ''}`}
        extra={
          <Button icon={<ReloadOutlined />} size="small" onClick={refreshAll} loading={orgLoading}>
            刷新
          </Button>
        }
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="组织范围说明"
          description={
            <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.9, fontSize: 12 }}>
              <li>决定哪些组织的成员可以通过 SSO 进入本应用（SSO 准入）。</li>
              <li>
                不影响应用 Token：应用 Token 的权限在「应用权限」中配置，绑定组织不会改变 App Token 能力。
              </li>
              <li>不改变显式授予角色 / 用户 / 组织的权限。</li>
              <li>
                会经 <Text code>app_bound_org</Text> 来源影响这些 SSO 用户可调用的业务 API 范围（尤其带「随应用组织范围」来源的业务 API）。
              </li>
              <li>绑定父组织时默认包含全部下级组织；解除父组织绑定不影响独立绑定的子组织。</li>
              <li>组织范围不随应用权限导入 / 导出文件携带，需单独维护。</li>
            </ul>
          }
        />

        {readOnly ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="当前应用的组织范围为只读"
            description="系统内置应用 EADAF 的组织范围绑定不可修改，绑定 / 解绑 / 新建并绑定操作会被后端拒绝。"
          />
        ) : null}

        <Space wrap style={{ marginBottom: 12 }}>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={readOnly}
            onClick={() => {
              setBindIds([]);
              setBindOpen(true);
            }}
          >
            绑定已有组织
          </Button>
          <Button
            icon={<ApartmentOutlined />}
            disabled={readOnly}
            onClick={() => {
              createForm.resetFields();
              setCreateOpen(true);
            }}
          >
            新建并绑定组织
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            共直接绑定 {organizations.length} 个组织
          </Text>
        </Space>

        {orgError ? (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            message="加载组织范围失败"
            description={orgError}
            action={
              <Button size="small" onClick={() => void loadOrganizations()}>
                重试
              </Button>
            }
          />
        ) : null}

        <Table<ApplicationOrganizationItem>
          size="small"
          rowKey="department_id"
          loading={orgLoading}
          dataSource={organizations}
          pagination={false}
          scroll={{ x: 760 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="尚未直接绑定组织；当前仅显式授权的用户 / 角色 / 组织可通过 SSO 进入本应用"
              />
            ),
          }}
          columns={[
            {
              title: '组织名称',
              dataIndex: 'name',
              width: 180,
              render: (_: unknown, record: ApplicationOrganizationItem) => (
                <div>
                  <Text strong>{record.name || record.department_id}</Text>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {record.department_id}
                    </Text>
                  </div>
                </div>
              ),
            },
            {
              title: '父组织',
              key: 'parent',
              width: 140,
              render: (_: unknown, record: ApplicationOrganizationItem) => (
                <span>{getParentName(record)}</span>
              ),
            },
            {
              title: '状态 / 过期',
              key: 'status',
              width: 180,
              render: (_: unknown, record: ApplicationOrganizationItem) => {
                const status = getOrgDisplayStatus(record);
                return (
                  <div>
                    <Tag color={status.color}>{status.label}</Tag>
                    {record.is_temporary ? (
                      <Tag color={status.unavailable ? 'default' : 'blue'}>临时组</Tag>
                    ) : null}
                    {record.within_management_scope === false ? (
                      <Tag color="red">超出管理范围</Tag>
                    ) : null}
                    {record.is_temporary && record.expires_at ? (
                      <div style={{ fontSize: 12 }}>
                        <Text type="secondary">过期时间：{formatDateTime(record.expires_at)}</Text>
                      </div>
                    ) : null}
                    {status.reason && !record.is_temporary ? (
                      <div style={{ fontSize: 12 }}>
                        <Text type="secondary">{status.reason}</Text>
                      </div>
                    ) : null}
                    {status.reason && record.is_temporary && status.unavailable ? (
                      <div style={{ fontSize: 12 }}>
                        <Text type="danger">{status.reason}</Text>
                      </div>
                    ) : null}
                  </div>
                );
              },
            },
            {
              title: '生效范围',
              key: 'effective',
              width: 150,
              render: (_: unknown, record: ApplicationOrganizationItem) => (
                <div>
                  <Tag color={record.include_descendants === false ? 'default' : 'geekblue'}>
                    {record.include_descendants === false ? '仅本组织' : '含下级'}
                  </Tag>
                  {typeof record.effectiveCount === 'number' ? (
                    <div style={{ fontSize: 12 }}>
                      <Text type="secondary">生效组织数：{record.effectiveCount}</Text>
                    </div>
                  ) : null}
                </div>
              ),
            },
            {
              title: '操作',
              key: 'action',
              width: 110,
              fixed: 'right',
              render: (_: unknown, record: ApplicationOrganizationItem) => (
                <Popconfirm
                  title="解除该组织的直接绑定？"
                  description={
                    <div style={{ maxWidth: 360, fontSize: 12, lineHeight: 1.8 }}>
                      <div>
                        影响的子树：该组织及其全部下级组织（除非某个子组织另有独立绑定）将不再通过本应用 SSO 准入。
                      </div>
                      <div>
                        显式授予的角色 / 用户 / 组织权限不受影响；若本应用有带「随应用组织范围」来源的业务
                        API，这些 SSO 用户可调用的业务 API 范围可能缩小，请到业务 API 用户权限中复核。
                      </div>
                    </div>
                  }
                  okText="解除绑定"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  disabled={
                    readOnly ||
                    record.within_management_scope === false ||
                    !!unbindingId
                  }
                  onConfirm={() => handleUnbind(record)}
                >
                  <Tooltip
                    title={
                      readOnly
                        ? '当前应用组织范围为只读'
                        : record.within_management_scope === false
                          ? '该组织超出当前操作者的组织管理范围，无法解绑'
                          : undefined
                    }
                  >
                    <Button
                      type="link"
                      size="small"
                      danger
                      disabled={
                        readOnly || record.within_management_scope === false
                      }
                      loading={unbindingId === record.department_id}
                    >
                      解除绑定
                    </Button>
                  </Tooltip>
                </Popconfirm>
              ),
            },
          ]}
        />
      </Drawer>

      <Modal
        open={bindOpen}
        title="绑定已有组织"
        width={640}
        onCancel={() => {
          if (!binding) setBindOpen(false);
        }}
        onOk={() => void handleBind()}
        okText="绑定"
        cancelText="取消"
        confirmLoading={binding}
        maskClosable={false}
        destroyOnHidden
        centered
      >
        <div style={{ marginBottom: 12, fontSize: 12 }}>
          <Text type="secondary">
            可多选搜索；已直接绑定的组织不重复出现在选项中。绑定父组织默认包含全部下级组织。停用 /
            过期的组织不可新绑定，但仍会保留在已绑定列表中展示。
          </Text>
        </div>
        {departmentsError ? (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            message="加载组织列表失败"
            description={departmentsError}
          />
        ) : null}
        {!departmentsLoaded ? (
          <div style={{ marginBottom: 12, fontSize: 12 }}>
            <Text type="secondary">正在加载组织列表…</Text>
          </div>
        ) : null}
        <Select
          mode="multiple"
          showSearch
          allowClear
          optionFilterProp="label"
          style={{ width: '100%' }}
          placeholder="搜索并选择要绑定的组织（支持多选）"
          value={bindIds}
          onChange={(values) => setBindIds(values.map(String))}
          options={bindOptions}
          notFoundContent={
            departmentsLoaded && bindOptions.length === 0
              ? '没有可绑定的组织（可能已全部绑定，或请先到组织架构创建）'
              : undefined
          }
        />
      </Modal>

      <Modal
        open={createOpen}
        title="新建并绑定组织"
        width={600}
        onCancel={() => {
          if (!creating) {
            setCreateOpen(false);
            createForm.resetFields();
          }
        }}
        onOk={() => void handleCreate()}
        okText="创建并绑定"
        cancelText="取消"
        confirmLoading={creating}
        maskClosable={false}
        destroyOnHidden
        centered
      >
        {departmentsError ? (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            message="上级组织列表加载失败，仍可创建顶级组织"
            description={departmentsError}
          />
        ) : null}
        <Form form={createForm} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="组织名称"
            rules={[
              { required: true, whitespace: true, message: '请输入组织名称' },
              { max: 100, message: '组织名称最多 100 个字符' },
            ]}
          >
            <Input placeholder="请输入组织名称" maxLength={100} showCount />
          </Form.Item>
          <Form.Item
            name="parent_id"
            label="所属上级"
            tooltip="不选则创建为顶级组织；新组织自动成为所选上级的下级"
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="不选则为顶级组织"
              options={parentOptions}
            />
          </Form.Item>
          <Form.Item
            name="description"
            label="描述"
            rules={[{ max: 500, message: '描述最多 500 个字符' }]}
          >
            <Input.TextArea rows={3} placeholder="选填" maxLength={500} showCount />
          </Form.Item>
        </Form>
        <Alert
          type="info"
          showIcon
          message="创建后会自动绑定本应用"
          description="组织创建校验与临时组规则由后端共享组织服务统一处理；如需设置临时组 / 过期时间等更多属性，请到组织架构维护后再通过「绑定已有组织」绑定。"
        />
      </Modal>
    </>
  );
};

export default OrganizationScopeDrawer;
