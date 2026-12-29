import React, { useRef, useState, useMemo, useCallback, useEffect } from 'react';
import { useAIChatPrompts, useChatReference } from '@eadaf/ai-base';
import { buildPermissionPrompts } from '@/ai/pageChatPrompts';
import {
  ActionType as ProActionType,
  PageContainer,
  type ProColumns,
} from '@ant-design/pro-components';
import { UrlSyncedProTable } from '@/components/UrlSyncedProTable';
import { Alert, Button, Select, Space, Modal, Drawer, Spin, Tag, Typography } from 'antd';
import { message, modal } from '@/utils/antdAppApis';
import {
  EyeOutlined,
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  SaveOutlined,
  CloseOutlined,
  KeyOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { Form } from 'antd';
import { useSetState } from 'ahooks';
import { Permission, PermissionTableProps, ActionType } from '../../types';
import {
  getPermissions,
  postPermissions,
  putPermissionsPermissionId,
  deletePermissionsPermissionId,
  getPermissionsPermissionId,
} from '@/services/EADAF/api/permissions';
import {
  getUserPermissionCatalog,
  normalizeCatalogItems,
  type ScopeCatalogItem,
  type ScopeType,
} from '@/services/EADAF/api/userPermissions';
import {
  formatRequestError,
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
} from '@/utils/apiResponse';
import { buildPermissionTree, getAllPermissionIds, getNodeLevel, getCurrentLevelCode } from '../../utils';
import { isCatalogActive } from '../../utils/grants';
import { RESOURCE_TYPES, ACTION_LABELS } from '../../constants';
import PermissionForm from '../PermissionForm';
import GrantPermissionsDrawer, { type GrantDrawerMode } from '../GrantPermissionsDrawer';
import EffectivePermissionsDrawer from '../EffectivePermissionsDrawer';
import GrantSummaryTags from '../GrantSummaryTags';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { TableActionButton, TableActions, TABLE_ACTION_COLUMN_BASE } from '@/components/TableActions';
import { wrapWithChatReference } from '@/utils/augmentColumnsWithChatReference';
import { buildPermissionReference } from '@/ai/chatReferenceBuilders';
import { enableDisableStatusEnum } from '@/enums';
import { passthroughStatusCell } from '@/utils/statusBadge';
import { useInitialState } from '@/providers/InitialStateProvider';
import { THREE_MEMBER_DUTY_OPTIONS, effectiveThreeMemberDuty } from '@/utils/threeMember';
import { useSecurityAdminReadOnly } from '@/hooks/useSecurityAdminReadOnly';
import { usePermission } from '@/hooks/usePermission';

const ALL_SCOPE_TYPES: ScopeType[] = ['MENU', 'BUTTON', 'PLATFORM_API', 'BUSINESS_API'];

const PermissionTable: React.FC<PermissionTableProps> = ({
  resourceType,
  allowedActions,
}) => {
  const actionRef = useRef<ProActionType | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [createLoading, setCreateLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [expandedRowKeys, setExpandedRowKeys] = useState<string[]>([]);
  const [highlightedRowId, setHighlightedRowId] = useState<string | null>(null);
  const [isHighlighted, setIsHighlighted] = useState(false);
  const highlightTimerRef = useRef<number | undefined>(undefined);
  const [editform] = Form.useForm();
  const { initialState } = useInitialState();
  const threeOn = Boolean(initialState?.systemFeatures?.threeMemberEnabled);
  const readOnly = useSecurityAdminReadOnly();
  // 安全保密管理员只读；三员性质由系统管理员维护
  const canEditDuty = threeOn && initialState?.currentUser?.three_member_role === 'system_admin';
  const { references } = useChatReference();
  const chatPrompts = useMemo(
    () => buildPermissionPrompts(resourceType, references),
    [resourceType, references],
  );
  useAIChatPrompts(chatPrompts);

  const scopeType: ScopeType =
    resourceType === 'MENU' ? 'MENU' : resourceType === 'BUTTON' ? 'BUTTON' : 'PLATFORM_API';

  // 开通 / 有效权限相关能力
  const canGrantAction = usePermission('permission:grant') && !readOnly;
  const canViewEffective =
    usePermission('permission:grant')
    || usePermission('console:authorization:permission_grant:read');

  // 权限目录（开通情况 / 开通来源）
  const [catalogItems, setCatalogItems] = useState<ScopeCatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const scopeCatalog = useMemo(
    () => catalogItems.filter((item) => item.scopeType === scopeType),
    [catalogItems, scopeType],
  );
  const catalogByCode = useMemo(
    () => new Map(scopeCatalog.map((item) => [item.scopeCode, item])),
    [scopeCatalog],
  );

  // 已加载权限行的索引（permission_id -> 真实权限行），用于批量操作时映射至权限目录
  const rowIndexRef = useRef<Map<string, Permission>>(new Map());
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [grantDrawer, setGrantDrawer] = useState<{
    mode: GrantDrawerMode;
    targets: ScopeCatalogItem[];
  } | null>(null);
  const [effectiveOpen, setEffectiveOpen] = useState(false);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await getUserPermissionCatalog(
        { types: ALL_SCOPE_TYPES },
        { skipErrorHandler: true },
      );
      if (!isApiSuccess(res)) {
        setCatalogError(getApiErrorMessage(res, '权限目录加载失败'));
        setCatalogItems([]);
        return;
      }
      const payload = getApiData<{ items?: ScopeCatalogItem[] }>(res);
      setCatalogItems(normalizeCatalogItems(payload?.items ?? payload));
    } catch (error) {
      setCatalogError(formatRequestError(error, '权限目录加载失败'));
      setCatalogItems([]);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const [state, setState] = useSetState<{
    isCreateModalOpen: boolean;
    createValue: Partial<Permission>;
    isDetailsViewOpen: boolean;
    isDetailsEditable: boolean;
    detailsValue: Partial<Permission>;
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

  /** 按关键词/状态过滤权限树（保留命中节点的祖先链） */
  const filterPermissionTree = (
    nodes: Permission[],
    keyword?: string,
    status?: string,
  ): Permission[] => {
    const matchNode = (node: Permission): boolean => {
      if (node.permission_id.startsWith('virtual-')) return false;
      if (status && node.status !== status) return false;
      if (keyword) {
        const codeMatch = (node.code || '').toLowerCase().includes(keyword);
        if (!codeMatch) return false;
      }
      return true;
    };
    const walk = (list: Permission[]): Permission[] => {
      const result: Permission[] = [];
      list.forEach((node) => {
        const children = node.children?.length ? walk(node.children) : [];
        if (matchNode(node) || children.length) {
          result.push({ ...node, children: children.length ? children : undefined });
        }
      });
      return result;
    };
    return walk(nodes);
  };

  const canSelectRow = (record: Permission) => {
    if (record.permission_id.startsWith('virtual-')) return false;
    if (record.status === 'DISABLED') return false;
    return isCatalogActive(catalogByCode.get(record.code));
  };

  const selectedTargets = useMemo(() => {
    const result: ScopeCatalogItem[] = [];
    const seen = new Set<string>();
    selectedRowKeys.forEach((key) => {
      const record = rowIndexRef.current.get(String(key));
      if (!record) return;
      const item = catalogByCode.get(record.code);
      if (!item || !isCatalogActive(item)) return;
      const itemKey = `${item.scopeType}:${item.scopeCode}`;
      if (seen.has(itemKey)) return;
      seen.add(itemKey);
      result.push(item);
    });
    return result;
  }, [selectedRowKeys, catalogByCode]);

  const openSingleGrant = (record: Permission) => {
    const item = catalogByCode.get(record.code);
    if (!item) {
      message.warning(
        catalogError
          ? '权限目录加载失败，暂不能开通'
          : '权限目录未收录该权限项，暂不能开通',
      );
      return;
    }
    if (!isCatalogActive(item)) {
      message.warning('该权限项已停用，需启用后再开通');
      return;
    }
    setGrantDrawer({ mode: 'single', targets: [item] });
  };

  const openBatch = (mode: 'batch-add' | 'batch-remove') => {
    if (!selectedRowKeys.length) {
      message.warning('请先勾选要操作的权限项');
      return;
    }
    if (!selectedTargets.length) {
      message.warning('所选权限项未在权限目录中或已停用，无法操作');
      return;
    }
    if (selectedTargets.length < selectedRowKeys.length) {
      message.warning('部分所选权限项未在权限目录中或已停用，已忽略');
    }
    setGrantDrawer({ mode, targets: selectedTargets });
  };

  const handleGrantSuccess = () => {
    setSelectedRowKeys([]);
    void loadCatalog();
    actionRef.current?.reload();
  };

  // 添加操作列
  const columns: ProColumns<Permission>[] = [
    {
      title: '权限编码',
      dataIndex: 'code',
      width: 240,
      render: (dom: React.ReactNode, record: Permission) => {
        const text = String(dom || '');
        const nodeLevel = getNodeLevel(record);
        const displayCode = getCurrentLevelCode(text, nodeLevel);
        const content = record.status === 'DISABLED' ? (
          <Typography.Text delete>{displayCode}</Typography.Text>
        ) : displayCode;
        if (record.permission_id.startsWith('virtual-')) {
          return content;
        }
        return wrapWithChatReference(content, record, buildPermissionReference);
      },
    },
    {
      title: '描述',
      dataIndex: 'description',
      width: 200,
      render: (_, record: Permission) => {
        if (record.permission_id.startsWith('virtual-')) {
          return '-';
        }
        return record.description;
      },
    },
    {
      title: '操作权限',
      dataIndex: 'actions',
      width: 180,
      render: (_: unknown, record: Permission) => {
        if (!record.actions || !Array.isArray(record.actions)) {
          return '-';
        }
        return record.actions.map((action) => ACTION_LABELS[action]).join(', ');
      },
    },
    {
      title: '已开通情况',
      dataIndex: 'grantSummary',
      width: 240,
      render: (_: unknown, record: Permission) => {
        if (record.permission_id.startsWith('virtual-')) return null;
        if (catalogError) {
          return <Tag color="default">目录不可用</Tag>;
        }
        const item = catalogByCode.get(record.code);
        if (!item) {
          if (catalogLoading) {
            return <Tag color="default">加载中...</Tag>;
          }
          return <Tag color="default">未收录</Tag>;
        }
        return <GrantSummaryTags grants={item.grants} fallback={item.grantSummary} />;
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      valueType: 'select',
      valueEnum: enableDisableStatusEnum,
      width: 100,
      render: (dom, record: Permission) =>
        passthroughStatusCell(dom, record.permission_id.startsWith('virtual-')),
    },
    ...(threeOn ? [{
      title: '三员性质',
      dataIndex: 'three_member_duty',
      width: 160,
      render: (_: unknown, record: Permission) => {
        if (record.permission_id.startsWith('virtual-')) return null;
        const value = effectiveThreeMemberDuty(record.code, record.three_member_duty);
        return (
          <Select
            size="small"
            style={{ width: 140 }}
            disabled={!canEditDuty}
            value={value}
            options={THREE_MEMBER_DUTY_OPTIONS}
            onChange={async (next) => {
              const response = await putPermissionsPermissionId(
                { permission_id: record.permission_id },
                {
                  description: record.description,
                  resource_type: record.resource_type,
                  actions: record.actions,
                  three_member_duty: next,
                },
              );
              if (response.code === 200) {
                message.success('已更新三员性质');
                actionRef.current?.reload();
              } else {
                message.error(response.message || '更新失败');
              }
            }}
          />
        );
      },
    }] : []),
    ...(!readOnly ? [{
      ...TABLE_ACTION_COLUMN_BASE,
      dataIndex: 'option',
      width: 120,
      render: (_: unknown, record: Permission) => {
        if (record.permission_id.startsWith('virtual-')) {
          return null;
        }
        return (
          <TableActions>
            <TableActionButton
              title="查看 / 编辑"
              key="view"
              icon={<EyeOutlined />}
              onClick={async () => {
                try {
                  setLoading(true);
                  setState({
                    isDetailsViewOpen: false,
                    detailsValue: {},
                    isDetailsEditable: false,
                  });
                  const response = await getPermissionsPermissionId({
                    permission_id: record.permission_id,
                  });
                  if (response.code === 200 && response.data) {
                    const processedData = {
                      ...response.data,
                      resource_type: resourceType,
                      actions: response.data.actions as ActionType[],
                    } as Permission;
                    setTimeout(() => {
                      setState({
                        detailsValue: processedData,
                        isDetailsViewOpen: true,
                        isDetailsEditable: false,
                      });
                    }, 0);
                    editform.setFieldsValue(processedData);
                  } else {
                    message.error('获取权限详情失败');
                  }
                } catch (error) {
                  message.error('获取权限详情失败');
                } finally {
                  setLoading(false);
                }
              }}
            />
            {canGrantAction
              ? (() => {
                  const item = catalogByCode.get(record.code);
                  const active = isCatalogActive(item);
                  return (
                    <TableActionButton
                      title={
                        !item
                          ? catalogError
                            ? '权限目录加载失败'
                            : '权限目录未收录，不可开通'
                          : !active
                            ? '已停用，不可开通'
                            : '开通权限'
                      }
                      key="grant"
                      icon={<KeyOutlined />}
                      disabled={!active}
                      onClick={() => openSingleGrant(record)}
                    />
                  );
                })()
              : null}
            <TableActionButton
              title="删除"
              key="delete"
              danger
              icon={<DeleteOutlined />}
              loading={deleteLoading}
              onClick={() => {
                modal.confirm({
                  title: '确认删除',
                  content: '确定要删除该权限吗？',
                  onOk: async () => {
                    try {
                      setDeleteLoading(true);
                      const response = await deletePermissionsPermissionId({
                        permission_id: record.permission_id,
                      });
                      if (response.code && response.code >= 200 && response.code < 300) {
                        message.success('删除权限成功');
                        if (actionRef.current) {
                          actionRef.current.reload();
                        }
                        void loadCatalog();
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
          </TableActions>
        );
      },
    }] : []),
  ];

  const handleCreate = () => {
    setState({
      isCreateModalOpen: true,
      createValue: {
        actions: ['read'],
        status: 'ACTIVE',
      },
    });
  };

  // 工具栏：新建（保留）/ 批量开通 / 批量收回 / 已开通权限
  const toolBarButtons: React.ReactNode[] = [];
  if (!readOnly) {
    toolBarButtons.push(
      <Button
        type="primary"
        className="btn-gradient-primary"
        key="create"
        icon={<PlusOutlined />}
        loading={createLoading}
        onClick={handleCreate}
      >
        新建
      </Button>,
    );
  }
  if (canGrantAction) {
    toolBarButtons.push(
      <Button
        key="batch-add"
        icon={<SafetyCertificateOutlined />}
        disabled={selectedRowKeys.length === 0}
        onClick={() => openBatch('batch-add')}
      >
        批量开通权限{selectedRowKeys.length ? `（${selectedRowKeys.length}）` : ''}
      </Button>,
      <Button
        key="batch-remove"
        danger
        icon={<SafetyCertificateOutlined />}
        disabled={selectedRowKeys.length === 0}
        onClick={() => openBatch('batch-remove')}
      >
        批量收回权限{selectedRowKeys.length ? `（${selectedRowKeys.length}）` : ''}
      </Button>,
    );
  }
  if (canViewEffective) {
    toolBarButtons.push(
      <Button
        key="effective"
        icon={<TeamOutlined />}
        onClick={() => setEffectiveOpen(true)}
      >
        已开通权限
      </Button>,
    );
  }

  return (
    <>
      <PageContainer
        pageHeaderRender={() => {
          return <></>;
        }}
      >
        {catalogError ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="权限目录加载失败，开通情况与开通操作暂不可用"
            description={catalogError}
            action={
              <Button size="small" loading={catalogLoading} onClick={() => void loadCatalog()}>
                重试
              </Button>
            }
          />
        ) : null}
        <UrlSyncedProTable
          engine="nuqs"
          urlFilterKeys={['code', 'status']}
          syncPagination={false}
          defaultSize="small"
          actionRef={actionRef}
          rowKey="permission_id"
          scroll={{ x: 'max-content' }}
          onRow={(record) => ({
            id: `permission-row-${record.permission_id}`,
            style: {
              backgroundColor: record.status === 'DISABLED' ? '#f5f5f5' :
                highlightedRowId === record.permission_id && isHighlighted ? '#fffbe6' : undefined,
              transition: 'background-color 0.3s',
              opacity: record.status === 'DISABLED' ? 0.8 : 1,
            },
          })}
          search={{
            labelWidth: 'auto',
            defaultCollapsed: false,
          }}
          headerTitle={RESOURCE_TYPES[resourceType].label}
          toolBarRender={() => toolBarButtons}
          rowSelection={
            canGrantAction
              ? {
                  selectedRowKeys,
                  onChange: (keys) => setSelectedRowKeys(keys),
                  getCheckboxProps: (record) => ({
                    disabled: !canSelectRow(record),
                  }),
                }
              : undefined
          }
          request={async (params) => {
            try {
              setLoading(true);
              // 始终拉取全部，按搜索参数前端过滤（树形全量数据）
              const response: any = await getPermissions({ resource_type: resourceType } as any);

              if (response.code === 200 && response.data?.items) {
                let treeData = buildPermissionTree(response.data.items);

                // 索引全部真实权限行（在搜索过滤前），供批量操作解析选中项
                const index = new Map<string, Permission>();
                const collect = (nodes: Permission[]) => {
                  nodes.forEach((node) => {
                    if (!node.permission_id.startsWith('virtual-')) {
                      index.set(node.permission_id, node);
                    }
                    if (node.children?.length) collect(node.children);
                  });
                };
                collect(treeData);
                rowIndexRef.current = index;

                // ProTable 内置 search 过滤：编码 / 状态
                const keyword = (params.code as string | undefined)?.trim().toLowerCase();
                const statusParam = params.status as string | undefined;
                if (keyword || statusParam) {
                  treeData = filterPermissionTree(treeData, keyword, statusParam);
                }

                const allIds = getAllPermissionIds(treeData);
                setExpandedRowKeys(allIds);

                return {
                  data: treeData,
                  success: true,
                  total: treeData.length,
                };
              }

              message.error(response.message || `获取${RESOURCE_TYPES[resourceType].label}列表失败`);
              return {
                data: [],
                success: false,
                total: 0,
              };
            } catch (error) {
              console.error('获取权限数据时发生错误:', error);
              message.error(`获取${RESOURCE_TYPES[resourceType].label}列表失败`);
              return {
                data: [],
                success: false,
                total: 0,
              };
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

        {/* 权限详情 */}
        <Drawer
          key={`${detailsValue?.permission_id || ''}-${isDetailsViewOpen}`}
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
          title={`${RESOURCE_TYPES[resourceType].label}详情 ${detailsValue?.code || ''}`}
          extra={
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
                      if (!detailsValue?.permission_id) return;
                      modal.confirm({
                        title: '确认删除',
                        content: '确定要删除该权限吗？',
                        onOk: async () => {
                          try {
                            setDeleteLoading(true);
                            const response = await deletePermissionsPermissionId({
                              permission_id: detailsValue.permission_id,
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
                              void loadCatalog();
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
          }
        >
          <Spin spinning={loading}>
            {detailsValue?.permission_id && (
              <PermissionForm
                resourceType={resourceType}
                allowedActions={allowedActions}
                initialValues={detailsValue}
                onFinish={async (values) => {
                  try {
                    setSaving(true);
                    const response = await putPermissionsPermissionId({
                      permission_id: detailsValue.permission_id!,
                    }, {
                      ...values,
                      resource_type: resourceType,
                    });

                    if (response.code === 200) {
                      message.success('更新权限成功');
                      setState({
                        isDetailsViewOpen: false,
                        detailsValue: {},
                        isDetailsEditable: false,
                      });
                      if (actionRef.current) {
                        actionRef.current.reload();
                      }
                      void loadCatalog();
                      return true;
                    } else {
                      message.error(response.message || '更新权限失败');
                      return false;
                    }
                  } catch (error: any) {
                    const errMsg = error?.response?.data?.message || '更新权限失败';
                    message.error(errMsg);
                    return false;
                  } finally {
                    setSaving(false);
                  }
                }}
                loading={saving}
                readonly={!isDetailsEditable}
                form={editform}
              />
            )}
          </Spin>
        </Drawer>

        {/* 新建权限 */}
        <Modal
          title={`新建${RESOURCE_TYPES[resourceType].label}`}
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
          <PermissionForm
            resourceType={resourceType}
            allowedActions={allowedActions}
            initialValues={createValue}
            onFinish={async (values: any) => {
              try {
                setCreateLoading(true);
                const response = await postPermissions({
                  code: values.code,
                  description: values.description,
                  resource_type: resourceType,
                  actions: values.actions as ActionType[],
                } as any);

                if (response.code && response.code >= 200 && response.code < 300) {
                  message.success('创建成功');
                  setState({
                    isCreateModalOpen: false,
                    createValue: {},
                  });
                  if (actionRef.current) {
                    setHighlightedRowId(response.data?.permission_id || null);
                    setIsHighlighted(true);
                    actionRef.current.reload();
                    if (highlightTimerRef.current) {
                      window.clearTimeout(highlightTimerRef.current);
                    }
                    highlightTimerRef.current = window.setTimeout(() => {
                      setIsHighlighted(false);
                      setHighlightedRowId(null);
                    }, 3000);
                  }
                  void loadCatalog();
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
            loading={createLoading}
          />
        </Modal>
      </PageContainer>

      {grantDrawer ? (
        <GrantPermissionsDrawer
          open
          mode={grantDrawer.mode}
          targets={grantDrawer.targets}
          catalogItems={catalogItems}
          onClose={() => setGrantDrawer(null)}
          onSuccess={handleGrantSuccess}
        />
      ) : null}

      {effectiveOpen ? (
        <EffectivePermissionsDrawer open onClose={() => setEffectiveOpen(false)} />
      ) : null}
    </>
  );
};

export default PermissionTable;
