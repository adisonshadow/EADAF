import {
  ActionType,
  BetaSchemaForm,
  PageContainer,
  type ProColumns,
} from '@ant-design/pro-components';
import { UrlSyncedProTable } from '@/components/UrlSyncedProTable';
import { Button, Space, Modal, Drawer, Spin, Typography } from 'antd';
import { message, modal } from '@/utils/antdAppApis';
import { EyeOutlined, PlusOutlined, EditOutlined, DeleteOutlined, SaveOutlined, CloseOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import React, { useRef, useState, useEffect, useMemo, useCallback } from "react";
import { useAIChatPrompts, useChatReference } from '@eadaf/ai-base';
import { buildRolePrompts } from '@/ai/pageChatPrompts';
import { 
  getRoles, 
  postRoles, 
  putRolesRoleId, 
  deleteRolesRoleId, 
  getRolesRoleId,
  postRolesRoleIdPermissions,
  putRolesRoleIdPermissions,
} from "@/services/EADAF/api/roles";
import { getPermissions } from "@/services/EADAF/api/permissions";
import { tableColumns, formFields, editFormFields, detailFields } from "./schema";
import { buildRoleTree } from "./utils";
import type { Role } from "./types";
import { useSetState } from "ahooks";
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { TableActionButton, TableActions, TABLE_ACTION_COLUMN_BASE } from '@/components/TableActions';
import { Form } from 'antd';
import { augmentColumnsWithChatReference, wrapWithChatReference } from '@/utils/augmentColumnsWithChatReference';
import { buildRoleReference } from '@/ai/chatReferenceBuilders';
import { useSecurityAdminReadOnly } from '@/hooks/useSecurityAdminReadOnly';
import { useApplicationOptions } from '@/hooks/useApplicationOptions';
import { usePermission } from '@/hooks/usePermission';
import EffectivePermissionsDrawer from '@/pages/Permissions/components/EffectivePermissionsDrawer';

type PermissionOption = { label: string; value: string; code?: string };

/** 下拉展示权限名称（描述），并附编码，避免只看到 permission_id */
function permissionOptionLabel(item: API.Permission) {
  const name = String(item.description || item.name || '').trim();
  const code = String(item.code || '').trim();
  if (name && code) return `${name}（${code}）`;
  return name || code;
}

const Page: React.FC = () => {
  const actionRef = useRef<ActionType | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [createLoading, setCreateLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [expandedRowKeys, setExpandedRowKeys] = useState<string[]>([]);
  const [highlightedRowId, setHighlightedRowId] = useState<string | null>(null);
  const [isHighlighted, setIsHighlighted] = useState(false);
  const highlightTimerRef = useRef<number | undefined>(undefined);
  const [editform] = Form.useForm();
  const { references } = useChatReference();
  const chatPrompts = useMemo(() => buildRolePrompts(references), [references]);
  useAIChatPrompts(chatPrompts);
  const readOnly = useSecurityAdminReadOnly();
  const { applicationOptions } = useApplicationOptions({ includeInactive: true });
  const canBindApplications =
    usePermission(['application:role_binding:manage', 'console:application:role_binding']) && !readOnly;
  const [effectiveDrawer, setEffectiveDrawer] = useState<{
    open: boolean;
    roleId?: string;
  }>({ open: false });

  // 递归获取所有角色的 ID
  const getAllRoleIds = (roles: Role[]): string[] => {
    return roles.reduce((acc: string[], role: Role) => {
      if (role.role_id) {
        acc.push(role.role_id);
      }
      if (role.children && role.children.length > 0) {
        acc.push(...getAllRoleIds(role.children));
      }
      return acc;
    }, []);
  };

  // 按关键词/状态过滤角色树（保留命中节点的祖先链以便树形展示）
  const filterRoleTree = (roles: Role[], keyword?: string, status?: string): Role[] => {
    const matchNode = (role: Role): boolean => {
      if (role.role_id.startsWith('virtual-')) return false;
      if (status && role.status !== status) return false;
      if (keyword) {
        const nameMatch = (role.role_name || '').toLowerCase().includes(keyword);
        const codeMatch = (role.code || '').toLowerCase().includes(keyword);
        if (!nameMatch && !codeMatch) return false;
      }
      return true;
    };
    const walk = (nodes: Role[]): Role[] => {
      const result: Role[] = [];
      nodes.forEach((node) => {
        const children = node.children?.length ? walk(node.children) : [];
        if (matchNode(node) || children.length) {
          result.push({ ...node, children: children.length ? children : undefined });
        }
      });
      return result;
    };
    return walk(roles);
  };

  const [state, setState] = useSetState<{
    isCreateModalOpen: boolean;
    createValue: Partial<Role>;
    isDetailsViewOpen: boolean;
    isDetailsEditable: boolean;
    detailsValue: Partial<Role> & { role_id?: string };
  }>({
    isCreateModalOpen: false,
    createValue: {},
    isDetailsViewOpen: false,
    isDetailsEditable: false,
    detailsValue: {},
  });

  const {
    isCreateModalOpen,
    createValue,
    isDetailsViewOpen,
    isDetailsEditable,
    detailsValue,
  } = state;

  const [permissionOptions, setPermissionOptions] = useState<PermissionOption[]>([]);

  const fetchPermissions = async () => {
    try {
      // size=-1 走后端全量；pageSize 兼容尚未热更新、仍只认 pageSize 的进程
      const response = await getPermissions({
        page: 1,
        size: -1,
        pageSize: 500,
      } as API.getPermissionsParams);
      if (response.code === 200 && response.data?.items) {
        return response.data.items
          .map((item) => ({
            label: permissionOptionLabel(item),
            value: item.permission_id || '',
            code: item.code || '',
          }))
          .filter((item) => item.value && item.label)
          .sort((a, b) => a.label.localeCompare(b.label, 'zh'));
      }
      return [];
    } catch (error) {
      console.error('获取权限列表失败:', error);
      return [];
    }
  };

  // 处理保存详情
  const handleSaveDetails = async (values: any) => {
    if (readOnly) {
      message.warning('安全保密管理员在「身份与权限」中只读');
      return;
    }
    try {
      setLoading(true);
      setSaving(true);
      if (!detailsValue.role_id) {
        message.error('角色ID不存在');
        return;
      }

      const nextApplicationIds: string[] = Array.isArray(values.application_ids)
        ? values.application_ids
        : (detailsValue.application_ids || []);
      const nextApplications = nextApplicationIds.map((id: string) => (
        detailsValue.applications?.find((app) => String(app.application_id) === String(id))
        || {
          application_id: String(id),
          name: applicationOptions.find((opt) => String(opt.value) === String(id))?.label,
        }
      ));

      // 更新基本信息
      const updateData = {
        role_name: values.role_name,
        description: values.description,
        status: values.status,
        application_ids: nextApplicationIds,
      };
      
      const response = await putRolesRoleId(
        { role_id: detailsValue.role_id },
        updateData
      );

      if (response.code && response.code >= 200 && response.code < 300) {
        // 更新权限
        if (values.permissions) {
          const currentPermissions = detailsValue.permissions?.map(p => p.permission_id) || [];
          const newPermissions = values.permissions;
          
          const addPermissions = newPermissions.filter((id: string) => !currentPermissions.includes(id));
          const removePermissions = currentPermissions.filter(id => !newPermissions.includes(id));

          if (addPermissions.length > 0 || removePermissions.length > 0) {
            await putRolesRoleIdPermissions(
              { role_id: detailsValue.role_id },
              {
                add_permissions: addPermissions,
                remove_permissions: removePermissions,
              }
            );
          }
        }

        message.success('更新成功');
        setState({ 
          isDetailsEditable: false,
          detailsValue: { 
            ...detailsValue, 
            ...updateData,
            application_ids: nextApplicationIds,
            applications: nextApplications,
            permissions: values.permissions
              ? (permissionOptions.length ? permissionOptions : await fetchPermissions())
                  .filter((p) => values.permissions.includes(p.value))
                  .map((p) => ({ permission_id: p.value, name: p.label, code: p.code || '' }))
              : detailsValue.permissions,
          } as Role,
        });
        if (actionRef.current) {
          actionRef.current.reload();
        }
      } else {
        message.error(response.message || '更新失败');
      }
    } catch (error) {
      console.error('更新角色信息失败:', error);
      message.error('更新失败');
    } finally {
      setLoading(false);
      setSaving(false);
    }
  };

  const loadPermissionOptions = useCallback(async () => {
    const options = await fetchPermissions();
    setPermissionOptions(options);
    return options;
  }, []);

  useEffect(() => {
    void loadPermissionOptions();
  }, [loadPermissionOptions]);

  const detailColumns = useMemo(() => {
    const valueEnum = Object.fromEntries(
      permissionOptions.map((item) => [item.value, { text: item.label }]),
    );
    const withOptions = <T extends { dataIndex?: unknown; fieldProps?: object }>(
      fields: T[],
    ) =>
      fields.map((field) => {
        if (field.dataIndex === 'application_ids') {
          const fieldProps = (field.fieldProps || {}) as Record<string, unknown>;
          return {
            ...field,
            fieldProps: {
              ...fieldProps,
              options: applicationOptions,
              disabled: !canBindApplications,
            },
          };
        }
        if (field.dataIndex !== 'permissions') return field;
        const fieldProps = (field.fieldProps || {}) as Record<string, unknown>;
        return {
          ...field,
          valueEnum,
          fieldProps: {
            ...fieldProps,
            mode: 'multiple',
            showSearch: true,
            options: permissionOptions,
            optionFilterProp: 'label',
            optionLabelProp: 'label',
            filterOption: (input: string, option?: { label?: string; code?: string }) => {
              const text = `${option?.label ?? ''} ${option?.code ?? ''}`.toLowerCase();
              return text.includes(input.toLowerCase());
            },
          },
        };
      });
    return {
      detail: withOptions(detailFields),
      edit: withOptions(editFormFields),
    };
  }, [applicationOptions, canBindApplications, permissionOptions]);

  /** 新建角色表单：注入平台应用选项；无绑应用能力时禁用 */
  const createFields = useMemo(() => (
    formFields.map((field) => {
      if (field.dataIndex !== 'application_ids') return field;
      const fieldProps = (field.fieldProps || {}) as Record<string, unknown>;
      return {
        ...field,
        fieldProps: {
          ...fieldProps,
          options: applicationOptions,
          disabled: !canBindApplications,
        },
      };
    })
  ), [applicationOptions, canBindApplications]);

  // 添加操作列
  const columns: ProColumns<Role>[] = [
    {
      title: "角色名称",
      dataIndex: "role_name",
      width: 300,
      render: (dom: React.ReactNode, record: Role) => {
        const text = String(dom || '');
        if (record.role_id.startsWith('virtual-')) {
          return text;
        }
        return wrapWithChatReference(text, record, buildRoleReference);
      },
    },
    {
      title: "角色编码",
      dataIndex: "code",
      width: 160,
      render: (dom: React.ReactNode, record: Role) => {
        const text = String(dom || '');
        if (record.role_id.startsWith('virtual-')) {
          return text;
        }
        const nodeLevel = record.code.split(':').length - 1;
        const displayCode = text.split(':')[nodeLevel] || text;
        return record.status === 'ARCHIVED' ? (
          <Typography.Text delete>{displayCode}</Typography.Text>
        ) : displayCode;
      },
    },
    ...tableColumns.filter((col: any) => !['role_name', 'code'].includes(col.dataIndex)),
    {
      ...TABLE_ACTION_COLUMN_BASE,
      dataIndex: 'option',
      width: 100,
      render: (_: unknown, record: Role) => {
        // 虚拟节点不显示操作按钮
        if (record.role_id.startsWith('virtual-')) {
          return null;
        }
        return (
          <TableActions>
            <TableActionButton
              title="已开通权限"
              key="effective"
              icon={<SafetyCertificateOutlined />}
              onClick={() => setEffectiveDrawer({ open: true, roleId: record.role_id })}
            />
            <TableActionButton
              title="查看"
              key="view"
              icon={<EyeOutlined />}
              onClick={async () => {
              try {
                setLoading(true);
                // 先关闭抽屉，确保状态被重置
                setState({
                  isDetailsViewOpen: false,
                  detailsValue: {},
                  isDetailsEditable: false,
                });
                
                const response = await getRolesRoleId({
                  role_id: record.role_id,
                });
                
                if (response.code === 200 && response.data) {
                  const detail = response.data as Role;
                  const processedData = {
                    ...detail,
                    application_ids:
                      detail.application_ids
                      || detail.applications?.map((app) => String(app.application_id)).filter(Boolean)
                      || [],
                  } as Role;
                  
                  setTimeout(() => {
                    setState({
                      detailsValue: processedData,
                      isDetailsViewOpen: true,
                      isDetailsEditable: false,  // 默认是查看模式
                    });
                  }, 0);

                  editform.setFieldsValue(processedData);
                } else {
                  message.error('获取角色详情失败');
                }
              } catch (error) {
                message.error('获取角色详情失败');
              } finally {
                setLoading(false);
              }
            }}
            />
            {!readOnly ? (
              <TableActionButton
                title="删除"
                key="delete"
                danger
                icon={<DeleteOutlined />}
                loading={deleteLoading}
                onClick={() => {
                modal.confirm({
                  title: '确认删除',
                  content: '确定要删除该角色吗？',
                  onOk: async () => {
                    try {
                      setDeleteLoading(true);
                      const response = await deleteRolesRoleId({
                        role_id: record.role_id,
                      });
                      if (response.code && response.code >= 200 && response.code < 300) {
                        message.success('删除角色成功');
                        if (actionRef.current) {
                          actionRef.current.reload();
                        }
                      } else {
                        message.error(response.message || '删除失败');
                      }
                    } catch (error: any) {
                      const errMsg = error?.response?.data?.message || '删除失败';
                      message.error(errMsg);
                    } finally {
                      setDeleteLoading(false);
                    }
                  },
                });
              }}
              />
            ) : null}
          </TableActions>
        );
      },
    },
  ];

  return (
    <>
      <PageContainer
        pageHeaderRender={() => {
          return <></>;
        }}
      >
        <UrlSyncedProTable
          engine="nuqs"
          urlFilterKeys={['role_name', 'status']}
          syncPagination={false}
          defaultSize="small"
          actionRef={actionRef}
          rowKey="role_id"
          scroll={{ x: 'max-content' }}
          onRow={(record) => ({
            id: `role-row-${record.role_id}`,
            style: {
              backgroundColor: record.status === 'ARCHIVED' ? '#f5f5f5' : 
                highlightedRowId === record.role_id && isHighlighted ? '#fffbe6' : undefined,
              transition: 'background-color 0.3s',
              opacity: record.status === 'ARCHIVED' ? 0.8 : 1,
            },
          })}
          search={{
            labelWidth: 'auto',
            defaultCollapsed: false,
          }}
          headerTitle="角色管理"
          toolBarRender={() => [
            <Button
              key="effective"
              icon={<SafetyCertificateOutlined />}
              onClick={() => setEffectiveDrawer({ open: true })}
            >
              已开通权限
            </Button>,
            ...(readOnly
              ? []
              : [
              <Button
                type="primary" className="btn-gradient-primary"
                key="create"
                icon={<PlusOutlined />}
                loading={createLoading}
                onClick={() => {
                  setState({
                    isCreateModalOpen: true,
                    createValue: {
                      status: 'ACTIVE',
                    },
                  });
                }}
              >
                新建
              </Button>,
                ]),
          ]}
          request={async (params) => {
            try {
              setLoading(true);
              // 始终拉取全部角色，按搜索参数在前端过滤（树形全量数据）
              const response = await getRoles({});

              if (response.code === 200 && response.data?.items) {
                const roles = response.data.items.map(item => ({
                  role_id: item.role_id || '',
                  role_name: item.role_name || '',
                  code: item.code || '',
                  description: item.description,
                  status: (item.status || 'ACTIVE') as 'ACTIVE' | 'ARCHIVED',
                  application_ids:
                    item.application_ids
                    || item.applications?.map((app) => String(app.application_id)).filter(Boolean)
                    || [],
                  applications: (item.applications || []).map((app) => ({
                    application_id: String(app.application_id || ''),
                    code: app.code,
                    name: app.name,
                    status: app.status,
                  })),
                  permissions: item.permissions?.map(p => ({
                    permission_id: p.permission_id || '',
                    name: p.name || '',
                    code: p.code || '',
                  })) || [],
                }));

                let treeData = buildRoleTree(roles);

                // ProTable 内置 search 过滤：角色名称 / 状态
                const keyword = (params.role_name as string | undefined)?.trim().toLowerCase();
                const statusParam = params.status as string | undefined;
                if (keyword || statusParam) {
                  treeData = filterRoleTree(treeData, keyword, statusParam);
                }

                const allIds = getAllRoleIds(treeData);
                setExpandedRowKeys(allIds);

                return {
                  data: treeData,
                  success: true,
                  total: treeData.length,
                };
              }

              message.error(response.message || '获取角色列表失败');
              return { data: [], success: false, total: 0 };
            } catch (error) {
              message.error('获取角色列表失败');
              return { data: [], success: false, total: 0 };
            } finally {
              setLoading(false);
            }
          }}
          columns={columns}
          pagination={false}
          options={DEFAULT_PRO_TABLE_OPTIONS}
          expandable={{
            expandedRowKeys,
            onExpandedRowsChange: (expandedRows) => {
              setExpandedRowKeys(expandedRows as string[]);
            },
            childrenColumnName: 'children',
            indentSize: 20,
          }}
          loading={loading}
        />

        {/* 角色详情 */}
        {detailsValue?.role_id && (
          <Drawer
            key={`${detailsValue.role_id}-${isDetailsViewOpen}`}
            width={800}
            forceRender={true}
            open={isDetailsViewOpen}
            destroyOnHidden={true}
            onClose={() => {
              setState({ 
                isDetailsViewOpen: false,
                isDetailsEditable: false,
                detailsValue: {},
              });
            }}
            title={"角色详情 " + (detailsValue?.role_name || '')}
            extra={readOnly ? null : (
              <Space>
                {isDetailsEditable ? (
                  <>
                    <Button
                      type="primary"
                      icon={<SaveOutlined />}
                      loading={saving}
                      onClick={() => {
                        editform.submit();
                      }}
                    >
                      保存
                    </Button>
                    <Button
                      icon={<CloseOutlined />}
                      onClick={() => {
                        setState({ isDetailsEditable: false });
                      }}
                    >
                      取消
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="primary"
                      icon={<EditOutlined />}
                      onClick={() => {
                        setState({ isDetailsEditable: true });
                      }}
                    >
                      编辑
                    </Button>
                    <Button
                      danger
                      ghost
                      icon={<DeleteOutlined />}
                      loading={deleteLoading}
                      onClick={() => {
                        if (!detailsValue?.role_id) return;
                        modal.confirm({
                          title: '确认删除',
                          content: '确定要删除该角色吗？',
                          onOk: async () => {
                            try {
                              setDeleteLoading(true);
                              const response = await deleteRolesRoleId({
                                role_id: detailsValue.role_id,
                              });
                              if (response.code && response.code >= 200 && response.code < 300) {
                                message.success('删除成功');
                                setState({ 
                                  isDetailsViewOpen: false,
                                  detailsValue: {},
                                  isDetailsEditable: false,
                                });
                                if (actionRef.current) {
                                  actionRef.current.reload();
                                }
                              } else {
                                message.error(response.message || '删除失败');
                              }
                            } catch (error) {
                              message.error('删除失败');
                            } finally {
                              setDeleteLoading(false);
                            }
                          },
                        });
                      }}
                    >
                      删除
                    </Button>
                  </>
                )}
              </Space>
            )}
          >
            <Spin spinning={loading}>
              <BetaSchemaForm
                key={`form-${detailsValue.role_id}`}
                layoutType="Form"
                columns={isDetailsEditable ? detailColumns.edit : detailColumns.detail}
                readonly={readOnly || !isDetailsEditable}
                title={detailsValue.role_name}
                initialValues={{
                  ...detailsValue,
                  application_ids:
                    detailsValue.application_ids
                    || detailsValue.applications?.map((app) => String(app.application_id)).filter(Boolean)
                    || [],
                  permissions: detailsValue.permissions?.map(p => p.permission_id),
                }}
                grid={true}
                rowProps={{
                  gutter: [16, 16],
                }}
                colProps={{
                  span: 12,
                }}
                onFinish={handleSaveDetails}
                submitter={false}
                form={editform}
              />
            </Spin>
          </Drawer>
        )}

        {/* 新建角色 */}
        <Modal
          title="新建角色"
          open={isCreateModalOpen}
          onCancel={() => {
            setState({ 
              isCreateModalOpen: false,
              createValue: {},
            });
          }}
          footer={null}
          width={800}
        >
          <BetaSchemaForm
            layoutType="Form"
            columns={createFields}
            initialValues={createValue}
            grid={true}
            rowProps={{
              gutter: [16, 16],
            }}
            colProps={{
              span: 12,
            }}
            submitter={{
              searchConfig: {
                submitText: '创建',
              },
              submitButtonProps: {
                loading: createLoading,
              },
            }}
            onFinish={async (values: any) => {
              try {
                setCreateLoading(true);
                console.log('提交的表单数据:', values);
                const applicationIds = Array.isArray(values.application_ids)
                  ? values.application_ids
                  : [];
                const response = await postRoles({
                  role_name: values.role_name,
                  code: values.code,
                  description: values.description,
                  status: values.status,
                  ...(canBindApplications ? { application_ids: applicationIds } : {}),
                });
                
                console.log('提交到 API 的数据:', {
                  role_name: values.role_name,
                  code: values.code,
                  description: values.description,
                  status: values.status,
                });
                
                if (response.code && response.code >= 200 && response.code < 300) {
                  message.success('创建成功');
                  setState({
                    isCreateModalOpen: false,
                    createValue: {},
                  });
                  if (actionRef.current) {
                    // 设置要高亮的行 ID
                    setHighlightedRowId(response.data?.role_id || null);
                    setIsHighlighted(true);
                    // 重新加载表格
                    actionRef.current.reload();
                    // 3秒后清除高亮状态
                    if (highlightTimerRef.current) {
                      window.clearTimeout(highlightTimerRef.current);
                    }
                    highlightTimerRef.current = window.setTimeout(() => {
                      setIsHighlighted(false);
                      setHighlightedRowId(null);
                    }, 3000);
                  }
                  return true;
                } else {
                  message.error(response.message || '创建失败');
                  return false;
                }
              } catch (error: any) {
                message.error(error.message || '创建失败');
                return false;
              } finally {
                setCreateLoading(false);
              }
            }}
          />
        </Modal>

        {effectiveDrawer.open ? (
          <EffectivePermissionsDrawer
            open
            subjectType="role"
            roleId={effectiveDrawer.roleId}
            onClose={() => setEffectiveDrawer({ open: false })}
          />
        ) : null}
      </PageContainer>
    </>
  );
};

export default Page;
