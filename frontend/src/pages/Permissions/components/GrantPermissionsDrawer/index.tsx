import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Space,
  Tag,
  Typography,
} from 'antd';
import { message, modal } from '@/utils/antdAppApis';
import {
  getUserPermissionCatalog,
  normalizeCatalogItems,
  postUserPermissionGrantsBatch,
  type BatchGrantItem,
  type BatchGrantResponseData,
  type GrantEntry,
  type ManagementScope,
  type ScopeCatalogItem,
} from '@/services/EADAF/api/userPermissions';
import {
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
  formatRequestError,
} from '@/utils/apiResponse';
import { useGrantSubjectOptions } from '../../hooks/useGrantSubjectOptions';
import {
  SCOPE_TYPE_COLORS,
  SCOPE_TYPE_LABELS,
  collectBatchRemoveCandidates,
  computeBatchAdd,
  computeBatchRemove,
  computeSingleGrantDiff,
  describeManagementScope,
  describeSourceSubject,
  emptySelection,
  isSelectionEmpty,
  selectionFromGrants,
  type SourceSelection,
} from '../../utils/grants';
import GrantSourceFields from '../GrantSourceFields';
import GrantSummaryTags from '../GrantSummaryTags';
import ManagementScopeEditor from '../ManagementScopeEditor';

const { Text } = Typography;

const ALL_SCOPE_TYPES = 'MENU,BUTTON,PLATFORM_API,BUSINESS_API';
const EMPTY_CATALOG: ScopeCatalogItem[] = [];

export type GrantDrawerMode = 'single' | 'batch-add' | 'batch-remove';

export interface GrantPermissionsDrawerProps {
  open: boolean;
  mode: GrantDrawerMode;
  /** 单权限传 1 项；批量传选中的所有权限项 */
  targets: ScopeCatalogItem[];
  /**
   * 全量权限目录，供管理范围里的“应用权限上限”选项使用。
   * 不传时：只有本次目标包含管理台能力、确实需要管理范围编辑器时才按需加载。
   */
  catalogItems?: ScopeCatalogItem[];
  onClose: () => void;
  onSuccess?: () => void;
}

/**
 * 统一「开通权限」抽屉：
 * - single：单权限复选来源 + 管理范围，只提交 add/remove 差异；
 * - batch-add：为多个权限项增量追加来源；
 * - batch-remove：勾选要收回的来源（或全部来源），二次确认后精确移除。
 */
const GrantPermissionsDrawer: React.FC<GrantPermissionsDrawerProps> = ({
  open,
  mode,
  targets,
  catalogItems,
  onClose,
  onSuccess,
}) => {
  const subjectOptions = useGrantSubjectOptions(open);
  const lookup = subjectOptions.lookup;

  const [selection, setSelection] = useState<SourceSelection>(() =>
    mode === 'single' ? selectionFromGrants(targets[0]?.grants || []).selection : emptySelection(),
  );
  const [managementScope, setManagementScope] = useState<ManagementScope>(() =>
    mode === 'single' ? (selectionFromGrants(targets[0]?.grants || []).managementScope || {}) : {},
  );
  const [scopeDirty, setScopeDirty] = useState(false);
  const [mixedScopes, setMixedScopes] = useState(() =>
    mode === 'single' ? selectionFromGrants(targets[0]?.grants || []).mixedManagementScopes : false,
  );
  const [selectedRemoveKeys, setSelectedRemoveKeys] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [lazyCatalog, setLazyCatalog] = useState<ScopeCatalogItem[] | null>(null);
  const [lazyCatalogLoading, setLazyCatalogLoading] = useState(false);
  const [lazyCatalogError, setLazyCatalogError] = useState<string | null>(null);
  const [lazyCatalogNonce, setLazyCatalogNonce] = useState(0);
  const lazyCatalogStartedRef = useRef(false);

  const singleTarget = mode === 'single' ? targets[0] : undefined;
  const anyAdmin = targets.some((target) => Boolean(target.adminCapability));
  const allowAllUsers = !anyAdmin;
  const allowAppBoundOrg =
    mode !== 'batch-remove' && targets.some((target) => target.scopeType === 'BUSINESS_API');
  const allowManagementScope = mode !== 'batch-remove' && anyAdmin;
  const useLazyCatalog = catalogItems === undefined;

  // 平台接口页只加载平台目录；只有需要配置管理范围时，才补拉完整目录供“应用权限上限”选择。
  useEffect(() => {
    if (!open || !allowManagementScope || !useLazyCatalog) return;
    if (lazyCatalogStartedRef.current) return;
    lazyCatalogStartedRef.current = true;
    let cancelled = false;
    setLazyCatalogLoading(true);
    setLazyCatalogError(null);
    void (async () => {
      try {
        const response = await getUserPermissionCatalog(
          { types: ALL_SCOPE_TYPES },
          { skipErrorHandler: true },
        );
        if (cancelled) return;
        if (!isApiSuccess(response)) {
          setLazyCatalogError(getApiErrorMessage(response, '权限目录加载失败'));
          return;
        }
        const payload = getApiData<{ items?: ScopeCatalogItem[] }>(response);
        setLazyCatalog(normalizeCatalogItems(payload?.items ?? payload));
      } catch (error) {
        if (!cancelled) {
          setLazyCatalogError(formatRequestError(error, '权限目录加载失败'));
        }
      } finally {
        if (!cancelled) setLazyCatalogLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      // 兼容 StrictMode 的 effect 二次执行：清理后允许下一次重新加载
      lazyCatalogStartedRef.current = false;
    };
  }, [open, allowManagementScope, useLazyCatalog, lazyCatalogNonce]);

  const retryLazyCatalog = () => {
    lazyCatalogStartedRef.current = false;
    setLazyCatalogNonce((value) => value + 1);
  };

  const effectiveCatalogItems = catalogItems ?? lazyCatalog ?? EMPTY_CATALOG;

  const targetSignature = useMemo(
    () =>
      `${mode}|${targets
        .map(
          (target) =>
            `${target.scopeType}:${target.scopeCode}:${target.adminCapability ? 'admin' : 'normal'}:${(target.grants || []).length}`,
        )
        .join(',')}`,
    [mode, targets],
  );

  useEffect(() => {
    if (!open) return;
    setSaving(false);
    setSelectedRemoveKeys([]);
    if (mode === 'single') {
      const info = selectionFromGrants(targets[0]?.grants || []);
      setSelection(info.selection);
      setManagementScope(info.managementScope || {});
      setScopeDirty(false);
      setMixedScopes(info.mixedManagementScopes);
      return;
    }
    if (mode === 'batch-add') {
      setSelection(emptySelection());
      setManagementScope({});
      setScopeDirty(false);
      setMixedScopes(false);
      return;
    }
    setSelection(emptySelection());
    setManagementScope({});
    setScopeDirty(false);
    setMixedScopes(false);
    // 仅在打开 / 权限项集合变化时重置，避免输入过程中被父组件重渲染重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetSignature]);

  const currentGrants: GrantEntry[] = singleTarget?.grants || [];

  const singleDiff = useMemo(
    () =>
      mode === 'single'
        ? computeSingleGrantDiff(currentGrants, selection, {
            adminCapability: Boolean(singleTarget?.adminCapability),
            managementScope,
            scopeDirty,
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, currentGrants, selection, managementScope, scopeDirty, singleTarget?.adminCapability],
  );

  const batchAddResult = useMemo(
    () =>
      mode === 'batch-add'
        ? computeBatchAdd(targets, selection, anyAdmin ? managementScope : undefined)
        : null,
    [mode, targets, selection, anyAdmin, managementScope],
  );

  const removeCandidates = useMemo(
    () => (mode === 'batch-remove' ? collectBatchRemoveCandidates(targets) : []),
    [mode, targets],
  );

  const batchRemoveResult = useMemo(
    () =>
      mode === 'batch-remove'
        ? computeBatchRemove(targets, selectedRemoveKeys)
        : null,
    [mode, targets, selectedRemoveKeys],
  );

  const previewText = (() => {
    if (mode === 'single' && singleDiff) {
      if (singleDiff.addCount === 0 && singleDiff.removeCount === 0) return '本次无变更';
      return `本次新增 ${singleDiff.addCount} 项、收回 ${singleDiff.removeCount} 项`;
    }
    if (mode === 'batch-add' && batchAddResult) {
      if (batchAddResult.addCount === 0) {
        return isSelectionEmpty(selection) ? '请选择要追加的开通来源' : '所选权限项均已开通这些来源';
      }
      return `将新增 ${batchAddResult.addCount} 项${
        batchAddResult.skippedCount ? `（已存在跳过 ${batchAddResult.skippedCount} 项）` : ''
      }`;
    }
    if (mode === 'batch-remove' && batchRemoveResult) {
      if (batchRemoveResult.removeCount === 0) return '请选择要收回的来源';
      return `将收回 ${batchRemoveResult.removeCount} 项来源（涉及 ${batchRemoveResult.items.length} 个权限项）`;
    }
    return '';
  })();

  const canSubmit = (() => {
    if (saving) return false;
    if (mode === 'single') return Boolean(singleDiff && (singleDiff.addCount > 0 || singleDiff.removeCount > 0));
    if (mode === 'batch-add') return Boolean(batchAddResult && batchAddResult.items.length > 0);
    return Boolean(batchRemoveResult && batchRemoveResult.items.length > 0);
  })();

  const submitItems = async (
    items: BatchGrantItem[],
    addCount: number,
    removeCount: number,
  ): Promise<boolean> => {
    if (!items.length) {
      message.info('没有需要提交的变更');
      return false;
    }
    setSaving(true);
    try {
      const response = await postUserPermissionGrantsBatch({ items });
      if (!isApiSuccess(response)) {
        message.error(response?.message || '保存失败');
        return false;
      }
      const data = getApiData<BatchGrantResponseData>(response);
      const applied = data?.applied;
      const detail =
        addCount || removeCount
          ? `新增 ${addCount} 项、收回 ${removeCount} 项`
          : typeof applied === 'number'
            ? `已处理 ${applied} 个权限项`
            : '';
      message.success(detail ? `保存成功：${detail}` : '保存成功');
      onSuccess?.();
      onClose();
      return true;
    } catch (error) {
      message.error(formatRequestError(error, '保存失败'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (mode === 'single') {
      if (!singleTarget || !singleDiff) return;
      if (singleDiff.addCount === 0 && singleDiff.removeCount === 0) {
        message.info('本次没有需要保存的变更');
        return;
      }
      const item: BatchGrantItem = {
        scopeType: singleTarget.scopeType,
        scopeCode: singleTarget.scopeCode,
        ...(singleDiff.add.length ? { add: singleDiff.add } : {}),
        ...(singleDiff.remove.length ? { remove: singleDiff.remove } : {}),
      };
      await submitItems([item], singleDiff.addCount, singleDiff.removeCount);
      return;
    }
    if (mode === 'batch-add') {
      if (!batchAddResult) return;
      if (isSelectionEmpty(selection)) {
        message.warning('请选择至少一个开通来源');
        return;
      }
      if (!batchAddResult.items.length) {
        message.info('所选权限项均已开通这些来源，无需重复开通');
        return;
      }
      await submitItems(batchAddResult.items, batchAddResult.addCount, 0);
      return;
    }
    if (!batchRemoveResult || batchRemoveResult.items.length === 0) {
      message.warning('请选择要收回的来源');
      return;
    }
    modal.confirm({
      title: '确认批量收回权限',
      content: (
        <div>
          <div>
            将从 {batchRemoveResult.items.length} 个权限项收回 {batchRemoveResult.removeCount} 项来源。
          </div>
          <div style={{ marginTop: 8, color: '#cf1322' }}>
            命中这些来源的已开通用户/角色/组织将失去对应权限；不会删除权限项本身。
          </div>
        </div>
      ),
      okText: '确认收回',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        await submitItems(batchRemoveResult.items, 0, batchRemoveResult.removeCount);
      },
    });
  };

  const handleClearAll = () => {
    setSelection(emptySelection());
    setScopeDirty(false);
    message.info('已清空来源选择，保存后将收回该权限项的全部来源');
  };

  const title =
    mode === 'single'
      ? `开通权限 · ${singleTarget?.name || singleTarget?.scopeCode || ''}`
      : mode === 'batch-add'
        ? `批量开通权限（${targets.length} 项）`
        : `批量收回权限（${targets.length} 项）`;

  const allRemoveSelected =
    removeCandidates.length > 0 && selectedRemoveKeys.length === removeCandidates.length;
  const removeIndeterminate =
    selectedRemoveKeys.length > 0 && selectedRemoveKeys.length < removeCandidates.length;

  const renderTargetTags = () => (
    <div
      style={{
        border: '1px solid #f0f0f0',
        borderRadius: 8,
        padding: 10,
        maxHeight: 140,
        overflow: 'auto',
        background: '#fafafa',
      }}
    >
      <Space size={[4, 4]} wrap>
        {targets.map((target) => (
          <Tag key={`${target.scopeType}:${target.scopeCode}`} color={SCOPE_TYPE_COLORS[target.scopeType]}>
            {target.name || target.scopeCode}
            {target.adminCapability ? ' · 管理台能力' : ''}
          </Tag>
        ))}
      </Space>
    </div>
  );

  return (
    <Drawer
      title={title}
      width={680}
      open={open}
      onClose={onClose}
      destroyOnHidden
      maskClosable={false}
      closable={!saving}
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <Text type="secondary">{previewText}</Text>
          <Space>
            {mode === 'single' && currentGrants.length > 0 ? (
              <Button danger onClick={handleClearAll} disabled={saving}>
                收回全部权限
              </Button>
            ) : null}
            <Button onClick={onClose} disabled={saving}>取消</Button>
            <Button type="primary" loading={saving} disabled={!canSubmit} onClick={handleSave}>
              保存
            </Button>
          </Space>
        </div>
      }
    >
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        {mode === 'single' && singleTarget ? (
          <div>
            <Space size={[6, 6]} wrap>
              <Tag color={SCOPE_TYPE_COLORS[singleTarget.scopeType]}>
                {SCOPE_TYPE_LABELS[singleTarget.scopeType]}
              </Tag>
              {singleTarget.adminCapability ? <Tag color="volcano">管理台能力</Tag> : null}
              {singleTarget.appGrantable === false ? <Tag>不可授予应用</Tag> : null}
              {singleTarget.status && singleTarget.status !== 'ACTIVE' ? (
                <Tag color="red">已停用</Tag>
              ) : null}
            </Space>
            {singleTarget.description && singleTarget.description !== singleTarget.name ? (
              <div style={{ marginTop: 6 }}>{singleTarget.description}</div>
            ) : null}
            <div style={{ marginTop: 4 }}><Text code>{singleTarget.scopeCode}</Text></div>
            {singleTarget.dependencies && singleTarget.dependencies.length > 0 ? (
              <div style={{ marginTop: 8 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  开通后自动生效的依赖平台接口（依赖生效，不需要单独开通）：
                </Text>
                <Space size={[4, 4]} wrap style={{ marginTop: 4 }}>
                  {singleTarget.dependencies.map((dep) => (
                    <Tag key={`${dep.scopeType}:${dep.scopeCode}`} color="cyan">
                      {dep.scopeCode}
                    </Tag>
                  ))}
                </Space>
              </div>
            ) : null}
            <div style={{ marginTop: 10 }}>
              <Text type="secondary" style={{ fontSize: 12, marginRight: 8 }}>当前已开通来源：</Text>
              <GrantSummaryTags grants={currentGrants} fallback={singleTarget.grantSummary} />
            </div>
            {currentGrants.length > 0 ? (
              <div
                style={{
                  marginTop: 8,
                  border: '1px solid #f0f0f0',
                  borderRadius: 6,
                  padding: '6px 10px',
                  maxHeight: 150,
                  overflow: 'auto',
                }}
              >
                {currentGrants.map((grant, index) => {
                  const scopeText = describeManagementScope(grant.managementScope);
                  return (
                    <div
                      key={`${grant.subjectType}:${grant.subjectId || ''}:${index}`}
                      style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '2px 0', fontSize: 12 }}
                    >
                      <span>{describeSourceSubject(grant, lookup)}</span>
                      {grant.managementScope ? (
                        <Tag style={{ margin: 0 }} color="geekblue">管理范围：{scopeText}</Tag>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : (
          <div>
            <div style={{ marginBottom: 6 }}>
              <Text type="secondary">已选权限项</Text>
            </div>
            {renderTargetTags()}
          </div>
        )}

        {mode === 'batch-add' ? (
          <Alert
            type="info"
            showIcon
            message="增量开通，不覆盖已有来源"
            description="保存时只追加各权限项缺失的来源；已存在的来源自动跳过，不会清空或覆盖其他来源。"
          />
        ) : null}

        {mode === 'batch-remove' ? (
          <>
            <Alert
              type="warning"
              showIcon
              message="收回来源后，命中该来源的用户将失去此权限"
              description="不会删除权限项本身，也不会影响其他未勾选的来源。若某来源在多个选中权限项中同时存在，将一并收回；管理范围不同的来源按行精确区分。同一主体未限定管理范围的来源会同时收回其其他管理范围（界面会联动勾选）。"
            />
            {removeCandidates.length === 0 ? (
              <Empty description="所选权限项目前没有可收回的开通来源" />
            ) : (
              <div>
                <div style={{ marginBottom: 8 }}>
                  <Checkbox
                    indeterminate={removeIndeterminate}
                    checked={allRemoveSelected}
                    onChange={(event) =>
                      setSelectedRemoveKeys(
                        event.target.checked ? removeCandidates.map((item) => item.key) : [],
                      )
                    }
                  >
                    全选（全部来源）
                  </Checkbox>
                </div>
                <div
                  style={{
                    border: '1px solid #f0f0f0',
                    borderRadius: 8,
                    padding: '6px 10px',
                    maxHeight: 360,
                    overflow: 'auto',
                  }}
                >
                  {removeCandidates.map((candidate) => {
                    const checked = selectedRemoveKeys.includes(candidate.key);
                    const hasScope = Boolean(candidate.source.managementScope);
                    return (
                      <div
                        key={candidate.key}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 0',
                          borderBottom: '1px solid #f5f5f5',
                        }}
                      >
                        <Checkbox
                          checked={checked}
                          onChange={(event) => {
                            setSelectedRemoveKeys((prev) => {
                              const next = new Set(prev);
                              const groupCandidates = removeCandidates.filter(
                                (item) => item.subjectGroup === candidate.subjectGroup,
                              );
                              if (event.target.checked) {
                                // 选中「未限定范围」会删除该主体全部范围：联动勾选同主体所有范围，
                                // 让界面选择与实际删除保持一致。
                                if (candidate.unscoped) {
                                  groupCandidates.forEach((item) => next.add(item.key));
                                } else {
                                  next.add(candidate.key);
                                }
                              } else {
                                next.delete(candidate.key);
                                if (!candidate.unscoped) {
                                  // 不能只保留「未限定范围」而取消某个具体范围（后端仍会删除全部范围）
                                  groupCandidates
                                    .filter((item) => item.unscoped)
                                    .forEach((item) => next.delete(item.key));
                                }
                              }
                              return Array.from(next);
                            });
                          }}
                        >
                          <span>{describeSourceSubject(candidate.source, lookup)}</span>
                        </Checkbox>
                        <Space size={4} wrap style={{ justifyContent: 'flex-end' }}>
                          {candidate.unscoped && candidate.hasScopedSiblings ? (
                            <Tag color="orange" style={{ margin: 0 }}>
                              同时移除该主体其他管理范围
                            </Tag>
                          ) : null}
                          {hasScope ? (
                            <Tag color="geekblue" style={{ margin: 0 }}>
                              管理范围：{describeManagementScope(candidate.source.managementScope)}
                            </Tag>
                          ) : null}
                          <Tag style={{ margin: 0 }}>涉及 {candidate.targetCount} 个权限项</Tag>
                        </Space>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <GrantSourceFields
              value={selection}
              onChange={setSelection}
              allowAllUsers={allowAllUsers}
              allowAppBoundOrg={allowAppBoundOrg}
              roleOptions={subjectOptions.roleOptions}
              userOptions={subjectOptions.userOptions}
              departmentTree={subjectOptions.departmentTree}
              departmentNameMap={lookup.departments}
              rolesLoading={subjectOptions.rolesLoading}
              usersLoading={subjectOptions.usersLoading}
              disabled={saving}
            />
            {subjectOptions.loadError ? (
              <Alert type="warning" showIcon message={subjectOptions.loadError} />
            ) : null}
            {allowManagementScope ? (
              <>
                {mode === 'batch-add' ? (
                  <Alert
                    type="info"
                    showIcon
                    message="管理范围仅应用到本次选中的管理台能力权限项"
                    description="非管理台能力不会附带管理范围；管理台能力会忽略「全部登录用户」。"
                  />
                ) : null}
                {mode === 'single' && mixedScopes ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="当前来源使用了不同的管理范围"
                    description="不修改下方管理范围时，将保留原有来源各自的范围，仅对新增来源应用下方范围；修改后将把全部已选来源统一为新的管理范围。"
                  />
                ) : null}
                <ManagementScopeEditor
                  value={managementScope}
                  onChange={(next) => {
                    setManagementScope(next);
                    setScopeDirty(true);
                  }}
                  catalogItems={effectiveCatalogItems}
                  catalogLoading={useLazyCatalog && lazyCatalogLoading}
                  catalogError={useLazyCatalog ? lazyCatalogError : null}
                  onRetryCatalog={retryLazyCatalog}
                  disabled={saving}
                />
              </>
            ) : null}
          </>
        )}
      </Space>
    </Drawer>
  );
};

export default GrantPermissionsDrawer;
