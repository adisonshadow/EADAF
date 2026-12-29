import {
  DownloadOutlined,
  EyeOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  UploadOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Alert, Button, Modal, Space, Spin, Tabs, Tag, Tooltip, Typography } from 'antd';
import { message, modal } from '@/utils/antdAppApis';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import SearchableScopeTree, {
  fromApiDomainTree,
  fromBuiltinApiTree,
  type ScopeTreeNode,
} from '@/components/SearchableScopeTree';
import { getBuiltinApis, type BuiltinApiTreeNode } from '@/services/EADAF/api/builtinApis';
import { getOutboundWebhooks } from '@/services/EADAF/api/outboundWebhooks';
import { getApiServiceTree, getApiServices } from '@/services/EADAF/api/apiServices';
import {
  attachApiServicesToDomainTree,
  buildApiServiceDomainTree,
  type ApiServiceDomainTreeItem,
  type ApiServiceListItem,
} from '@/utils/buildApiServiceDomainTree';
import { buildApplicationApiDocsUrl } from '@/utils/applicationApiDocsUrl';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import { SYSTEM_APPLICATION_CODE } from './Schemas';
import {
  APPLICATION_PERMISSION_EXPORT_KIND,
  getApplicationPermissions,
  getApplicationPermissionsExportBlob,
  putApplicationPermissions,
  type ApplicationPermissionsData,
} from '@/services/EADAF/api/applicationPermissions';
import PermissionImportModal from './PermissionImportModal';
import PermissionImpactNotice, { hasUserAccessImpact } from './PermissionImpactNotice';
import {
  buildApplicationPermissionItems,
  buildBusinessScopeTreeFromCatalog,
  buildCatalogLabelMap,
  buildIamBusinessApiPermissionUrl,
  buildLegacyFallbackSelection,
  buildOutboundScopeTreeFromCatalog,
  buildPermissionsExportFileName,
  buildPlatformScopeTreeFromCatalog,
  buildTreeCheckedKeys,
  collectCatalogNonGrantablePlatformCodes,
  decorateScopeTree,
  emptyLoadedPermissions,
  expandTreeKeysToLeafCodes,
  extractBlobErrorMessage,
  findOrphanCodes,
  indexScopeTree,
  IAM_BUSINESS_API_TAB_PATH,
  LEGACY_EXEMPT_TAG,
  LEGACY_FALLBACK_NOTICE,
  normalizeLoadedPermissions,
  normalizeScopeType,
  normalizeUserAccessImpact,
  parseLegacyPermissionFallback,
  hasLegacyPermissionFallback,
  savePermissionExportBlob,
  selectionSnapshotKey,
  uniqueCodes,
  SCOPE_TYPE_BY_TAB,
  type LoadedPermissions,
  type PermissionTabKey,
  type ScopeSelectionState,
  type ScopeTreeIndex,
} from './permissionUtils';

const { Text } = Typography;

/** 弹窗所需的最小应用信息（列表行 record 结构兼容） */
export interface ApplicationPermissionsModalApplication {
  application_id: string;
  code?: string;
  name?: string;
  api_enabled?: boolean;
  api_data_scope?: unknown;
  builtin_api_scope?: { permissionCodes?: string[] } | null;
  outbound_webhook_scope?: unknown;
}

interface ApplicationPermissionsModalProps {
  open: boolean;
  application: ApplicationPermissionsModalApplication | null;
  onClose: () => void;
  onSaved: () => void;
}

interface LockedNoticeItem {
  code: string;
  label: string;
  legacy: boolean;
}

const ScopeLockedNotices: React.FC<{
  legacyItems: LockedNoticeItem[];
  orphanItems: LockedNoticeItem[];
  onRemove: (codes: string[]) => void;
}> = ({ legacyItems, orphanItems, onRemove }) => (
  <>
    {legacyItems.length ? (
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message={`历史豁免权限（${legacyItems.length} 项）`}
        description={
          <div style={{ fontSize: 12 }}>
            <div>
              {legacyItems.map((item) => (
                <Tag
                  key={`legacy-${item.code}`}
                  color="orange"
                  closable
                  onClose={(event) => {
                    event.preventDefault();
                    onRemove([item.code]);
                  }}
                  style={{ marginBottom: 4 }}
                >
                  {item.label && item.label !== item.code
                    ? `${item.label}（${item.code}）`
                    : item.code}
                </Tag>
              ))}
            </div>
            <div style={{ marginTop: 4, lineHeight: 1.7 }}>
              以上权限标记为「{LEGACY_EXEMPT_TAG}」：保存时原样保留，树中已锁定勾选，不能再新增；
              点击标签 × 可移除，移除后不可再次勾选。含历史豁免权限的应用，保存操作需超级管理员（R0）。
            </div>
          </div>
        }
      />
    ) : null}
    {orphanItems.length ? (
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={`已保存但不在当前清单中的权限（${orphanItems.length} 项）`}
        description={
          <div style={{ fontSize: 12 }}>
            <div>
              {orphanItems.map((item) => (
                <Tag
                  key={`orphan-${item.code}`}
                  closable
                  onClose={(event) => {
                    event.preventDefault();
                    onRemove([item.code]);
                  }}
                  style={{ marginBottom: 4 }}
                >
                  {item.label && item.label !== item.code
                    ? `${item.label}（${item.code}）`
                    : item.code}
                </Tag>
              ))}
            </div>
            <div style={{ marginTop: 4, lineHeight: 1.7 }}>
              这些 code 可能已停用、被删除或不在当前可授权清单中；保存时若不移除会原样保留，由后端校验。
              点击标签 × 可移除。
            </div>
          </div>
        }
      />
    ) : null}
  </>
);

const ApplicationPermissionsModal: React.FC<ApplicationPermissionsModalProps> = ({
  open,
  application,
  onClose,
  onSaved,
}) => {
  const navigate = useNavigate();
  const appId = application?.application_id || '';
  const applicationRef = useRef(application);
  applicationRef.current = application;

  const [permissions, setPermissions] = useState<LoadedPermissions>(emptyLoadedPermissions);
  const [permissionsLoading, setPermissionsLoading] = useState(false);
  const [permissionsLoaded, setPermissionsLoaded] = useState(false);
  const [permissionsError, setPermissionsError] = useState<string | null>(null);
  const [snapshotKey, setSnapshotKey] = useState<string | null>(null);
  const [apiEnabledFromServer, setApiEnabledFromServer] = useState<boolean | null>(null);
  const [activeTab, setActiveTab] = useState<PermissionTabKey>('business');
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [blockedPlatformExpanded, setBlockedPlatformExpanded] = useState(false);
  const [lastImpact, setLastImpact] = useState<ReturnType<typeof normalizeUserAccessImpact> | null>(
    null,
  );
  const [usedLegacyFallback, setUsedLegacyFallback] = useState(false);
  /** 新表为空但旧字段有值：不自动回显，提示用户确认后手动按旧配置回显 */
  const [legacyFallbackOffer, setLegacyFallbackOffer] = useState<ReturnType<
    typeof parseLegacyPermissionFallback
  > | null>(null);

  // catalog 树（优先）；缺失时回退旧接口
  const [catalogTrees, setCatalogTrees] = useState<{
    business?: ScopeTreeNode[];
    platform?: ScopeTreeNode[];
    outbound?: ScopeTreeNode[];
  }>({});
  const [platformNonGrantable, setPlatformNonGrantable] = useState<Set<string>>(new Set());
  const [fallbackFlags, setFallbackFlags] = useState({
    business: false,
    platform: false,
    outbound: false,
  });
  const [fallbackPending, setFallbackPending] = useState<ReturnType<
    typeof parseLegacyPermissionFallback
  > | null>(null);

  useEffect(() => {
    setBlockedPlatformExpanded(false);
  }, [open, appId]);

  // 旧接口回退树
  const [businessFallbackTree, setBusinessFallbackTree] = useState<ScopeTreeNode[]>([]);
  const [businessFallbackLoading, setBusinessFallbackLoading] = useState(false);
  const [businessFallbackLoaded, setBusinessFallbackLoaded] = useState(false);
  const [platformFallbackTree, setPlatformFallbackTree] = useState<ScopeTreeNode[]>([]);
  const [platformFallbackLoading, setPlatformFallbackLoading] = useState(false);
  const [platformFallbackLoaded, setPlatformFallbackLoaded] = useState(false);
  const [outboundFallbackTree, setOutboundFallbackTree] = useState<ScopeTreeNode[]>([]);
  const [outboundFallbackLoading, setOutboundFallbackLoading] = useState(false);
  const [outboundFallbackLoaded, setOutboundFallbackLoaded] = useState(false);

  const loadSeq = useRef(0);

  const loadPermissions = useCallback(async (options?: { silent?: boolean }) => {
    const currentApp = applicationRef.current;
    if (!currentApp?.application_id) return;
    const seq = ++loadSeq.current;
    if (!options?.silent) setPermissionsLoading(true);
    setPermissionsError(null);
    try {
      const response = await getApplicationPermissions(currentApp.application_id);
      if (seq !== loadSeq.current) return;
      if (!isApiSuccess(response)) {
        setPermissionsError(
          (response as { message?: string }).message || '加载应用权限失败',
        );
        setPermissionsLoaded(false);
        return;
      }
      const data = getApiData<ApplicationPermissionsData>(response) || {};
      const loaded = normalizeLoadedPermissions(data);
      const catalog =
        data.catalog && typeof data.catalog === 'object' ? data.catalog : undefined;
      const hasBusinessCatalog = !!catalog && Array.isArray(catalog.businessApis);
      const hasPlatformCatalog = !!catalog && Array.isArray(catalog.platformApis);
      const hasOutboundCatalog = !!catalog && Array.isArray(catalog.outboundWebhooks);

      const catalogLabels: Record<string, string> = {};
      if (hasBusinessCatalog && catalog?.businessApis) {
        buildCatalogLabelMap(catalog.businessApis).forEach((label, code) => {
          catalogLabels[`BUSINESS_API:${code}`] = label;
        });
      }
      if (hasPlatformCatalog && catalog?.platformApis) {
        buildCatalogLabelMap(catalog.platformApis).forEach((label, code) => {
          catalogLabels[`PLATFORM_API:${code}`] = label;
        });
      }
      if (hasOutboundCatalog && catalog?.outboundWebhooks) {
        buildCatalogLabelMap(catalog.outboundWebhooks).forEach((label, code) => {
          catalogLabels[`OUTBOUND_WEBHOOK:${code}`] = label;
        });
      }

      setCatalogTrees({
        business: hasBusinessCatalog
          ? buildBusinessScopeTreeFromCatalog(catalog?.businessApis)
          : undefined,
        platform: hasPlatformCatalog
          ? buildPlatformScopeTreeFromCatalog(catalog?.platformApis)
          : undefined,
        outbound: hasOutboundCatalog
          ? buildOutboundScopeTreeFromCatalog(catalog?.outboundWebhooks)
          : undefined,
      });
      setPlatformNonGrantable(
        hasPlatformCatalog
          ? collectCatalogNonGrantablePlatformCodes(catalog?.platformApis)
          : new Set<string>(),
      );
      setFallbackFlags({
        business: !hasBusinessCatalog,
        platform: !hasPlatformCatalog,
        outbound: !hasOutboundCatalog,
      });

      loaded.labels = { ...catalogLabels, ...loaded.labels };
      setApiEnabledFromServer(
        typeof data.application?.api_enabled === 'boolean'
          ? data.application.api_enabled
          : null,
      );

      const legacyFallback = parseLegacyPermissionFallback(currentApp);
      if (loaded.newPayload) {
        setPermissions(loaded);
        setSnapshotKey(selectionSnapshotKey(loaded));
        setFallbackPending(null);
        setUsedLegacyFallback(false);
        const newSelectionEmpty =
          loaded.business.length === 0 &&
          loaded.platform.length === 0 &&
          loaded.outbound.length === 0;
        setLegacyFallbackOffer(
          newSelectionEmpty && hasLegacyPermissionFallback(legacyFallback)
            ? legacyFallback
            : null,
        );
        setPermissionsLoaded(true);
      } else {
        // 新接口未返回权限清单结构（极端兼容场景）：按旧字段回显，待树就绪后展开
        const fallback = legacyFallback;
        const base = emptyLoadedPermissions();
        base.labels = loaded.labels;
        base.readOnly = loaded.readOnly || currentApp.code === SYSTEM_APPLICATION_CODE;
        base.isSystemApplication =
          loaded.isSystemApplication || currentApp.code === SYSTEM_APPLICATION_CODE;
        setPermissions(base);
        setFallbackPending(fallback);
        setUsedLegacyFallback(hasLegacyPermissionFallback(fallback));
        setLegacyFallbackOffer(null);
        setSnapshotKey(null);
        setPermissionsLoaded(true);
      }
    } catch (error) {
      if (seq !== loadSeq.current) return;
      setPermissionsError(getApiErrorMessage(error, '加载应用权限失败'));
      setPermissionsLoaded(false);
    } finally {
      if (seq === loadSeq.current && !options?.silent) setPermissionsLoading(false);
    }
  }, []);

  // 打开 / 切换应用：重置并加载
  useEffect(() => {
    if (!open) return;
    setPermissions(emptyLoadedPermissions());
    setPermissionsLoading(false);
    setPermissionsLoaded(false);
    setPermissionsError(null);
    setSnapshotKey(null);
    setApiEnabledFromServer(null);
    setActiveTab('business');
    setSaving(false);
    setExporting(false);
    setImportOpen(false);
    setLastImpact(null);
    setUsedLegacyFallback(false);
    setLegacyFallbackOffer(null);
    setFallbackPending(null);
    setCatalogTrees({});
    setPlatformNonGrantable(new Set<string>());
    setFallbackFlags({ business: false, platform: false, outbound: false });
    setBusinessFallbackTree([]);
    setBusinessFallbackLoading(false);
    setBusinessFallbackLoaded(false);
    setPlatformFallbackTree([]);
    setPlatformFallbackLoading(false);
    setPlatformFallbackLoaded(false);
    setOutboundFallbackTree([]);
    setOutboundFallbackLoading(false);
    setOutboundFallbackLoaded(false);
    void loadPermissions();
  }, [open, appId, loadPermissions]);

  // 旧接口回退：业务 API 树（仅当 catalog 缺失时）
  useEffect(() => {
    if (!open || !fallbackFlags.business) return;
    let cancelled = false;
    setBusinessFallbackLoading(true);
    setBusinessFallbackLoaded(false);
    const load = async () => {
      try {
        const [treeRes, listRes] = await Promise.all([
          getApiServiceTree(),
          getApiServices({ size: -1 }),
        ]);
        if (cancelled) return;
        let items: ApiServiceListItem[] = [];
        if (listRes && isApiSuccess(listRes)) {
          const listData = getApiData<API.ApiServiceListResult>(listRes);
          items = (listData?.items || []).map((item) => ({
            id: item.id!,
            code: item.code!,
            name: item.name,
            status: item.status,
            version: item.version,
            transportProtocols: item.transportProtocols,
            entityCode: item.entityCode,
            routePath: item.routePath,
            apiUrl:
              item.basePath || (item.routePath ? `/api/v1/data/${item.routePath}` : undefined),
            tags: item.tags,
          }));
        }
        const treeData = getApiData<ApiServiceDomainTreeItem[]>(treeRes);
        let domainTree: ApiServiceDomainTreeItem[];
        if (isApiSuccess(treeRes) && Array.isArray(treeData) && treeData.length) {
          domainTree = treeData.map((node) => ({
            code: String(node.code || ''),
            name: String(node.name || node.code || ''),
            isDomainNode: node.isDomainNode !== false,
            serviceCount: node.serviceCount,
            children: node.children as ApiServiceDomainTreeItem[] | undefined,
          }));
        } else {
          domainTree = buildApiServiceDomainTree(items);
        }
        const attached = attachApiServicesToDomainTree(domainTree, items);
        setBusinessFallbackTree(fromApiDomainTree(attached));
      } catch {
        if (!cancelled) setBusinessFallbackTree([]);
      } finally {
        if (!cancelled) {
          setBusinessFallbackLoading(false);
          setBusinessFallbackLoaded(true);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [open, fallbackFlags.business]);

  // 旧接口回退：平台接口树
  useEffect(() => {
    if (!open || !fallbackFlags.platform) return;
    let cancelled = false;
    setPlatformFallbackLoading(true);
    setPlatformFallbackLoaded(false);
    const load = async () => {
      try {
        const response = await getBuiltinApis({ skipErrorHandler: true });
        if (cancelled) return;
        if (isApiSuccess(response)) {
          const tree = getApiData<{ tree: BuiltinApiTreeNode[] }>(response)?.tree || [];
          setPlatformFallbackTree(fromBuiltinApiTree(tree));
        } else {
          setPlatformFallbackTree([]);
        }
      } catch {
        if (!cancelled) setPlatformFallbackTree([]);
      } finally {
        if (!cancelled) {
          setPlatformFallbackLoading(false);
          setPlatformFallbackLoaded(true);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [open, fallbackFlags.platform]);

  // 旧接口回退：事件推送树
  useEffect(() => {
    if (!open || !fallbackFlags.outbound) return;
    let cancelled = false;
    setOutboundFallbackLoading(true);
    setOutboundFallbackLoaded(false);
    const load = async () => {
      try {
        const response = await getOutboundWebhooks({ size: -1 }, { skipErrorHandler: true });
        if (cancelled) return;
        if (isApiSuccess(response)) {
          const items = getApiData<{ items?: API.OutboundWebhook[] }>(response)?.items || [];
          const services: ApiServiceListItem[] = items
            .filter((webhook) => webhook.code && webhook.status !== 'deleted')
            .map((webhook) => ({
              id: webhook.id || webhook.code!,
              code: webhook.code!,
              name: webhook.name || webhook.code,
              status: webhook.status,
            }));
          const domains = buildApiServiceDomainTree(services);
          setOutboundFallbackTree(
            fromApiDomainTree(attachApiServicesToDomainTree(domains, services)),
          );
        } else {
          setOutboundFallbackTree([]);
        }
      } catch {
        if (!cancelled) setOutboundFallbackTree([]);
      } finally {
        if (!cancelled) {
          setOutboundFallbackLoading(false);
          setOutboundFallbackLoaded(true);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [open, fallbackFlags.outbound]);

  const businessTreeRaw = useMemo(
    () =>
      catalogTrees.business ??
      (fallbackFlags.business ? businessFallbackTree : []),
    [catalogTrees.business, fallbackFlags.business, businessFallbackTree],
  );
  const platformTreeRaw = useMemo(
    () =>
      catalogTrees.platform ??
      (fallbackFlags.platform ? platformFallbackTree : []),
    [catalogTrees.platform, fallbackFlags.platform, platformFallbackTree],
  );
  const outboundTreeRaw = useMemo(
    () =>
      catalogTrees.outbound ??
      (fallbackFlags.outbound ? outboundFallbackTree : []),
    [catalogTrees.outbound, fallbackFlags.outbound, outboundFallbackTree],
  );

  const businessIndex = useMemo(() => indexScopeTree(businessTreeRaw), [businessTreeRaw]);
  const platformIndex = useMemo(() => indexScopeTree(platformTreeRaw), [platformTreeRaw]);
  const outboundIndex = useMemo(() => indexScopeTree(outboundTreeRaw), [outboundTreeRaw]);

  const businessLegacySet = useMemo(
    () => new Set(permissions.legacyBusiness),
    [permissions.legacyBusiness],
  );
  const platformLegacySet = useMemo(
    () => new Set(permissions.legacyPlatform),
    [permissions.legacyPlatform],
  );
  const outboundLegacySet = useMemo(
    () => new Set(permissions.legacyOutbound),
    [permissions.legacyOutbound],
  );
  const platformDecorationNonGrantable = useMemo(() => {
    const merged = new Set(platformNonGrantable);
    permissions.blockedPlatformCodes.forEach((code) => merged.add(code));
    return merged;
  }, [platformNonGrantable, permissions.blockedPlatformCodes]);

  const businessTree = useMemo(
    () => decorateScopeTree(businessTreeRaw, { legacyCodes: businessLegacySet }),
    [businessTreeRaw, businessLegacySet],
  );
  const platformTree = useMemo(
    () =>
      decorateScopeTree(platformTreeRaw, {
        legacyCodes: platformLegacySet,
        nonGrantableCodes: platformDecorationNonGrantable,
      }),
    [platformTreeRaw, platformLegacySet, platformDecorationNonGrantable],
  );
  const outboundTree = useMemo(
    () => decorateScopeTree(outboundTreeRaw, { legacyCodes: outboundLegacySet }),
    [outboundTreeRaw, outboundLegacySet],
  );

  const businessCheckedKeys = useMemo(
    () => buildTreeCheckedKeys(permissions.business, businessTreeRaw, true),
    [permissions.business, businessTreeRaw],
  );
  const platformCheckedKeys = useMemo(
    () => buildTreeCheckedKeys(permissions.platform, platformTreeRaw, false),
    [permissions.platform, platformTreeRaw],
  );
  const outboundCheckedKeys = useMemo(
    () => buildTreeCheckedKeys(permissions.outbound, outboundTreeRaw, true),
    [permissions.outbound, outboundTreeRaw],
  );

  const orphanBusinessCodes = useMemo(
    () => findOrphanCodes(permissions.business, businessIndex.leafCodes),
    [permissions.business, businessIndex.leafCodes],
  );
  const orphanPlatformCodes = useMemo(
    () => findOrphanCodes(permissions.platform, platformIndex.leafCodes),
    [permissions.platform, platformIndex.leafCodes],
  );
  const orphanOutboundCodes = useMemo(
    () => findOrphanCodes(permissions.outbound, outboundIndex.leafCodes),
    [permissions.outbound, outboundIndex.leafCodes],
  );

  const fallbackTreesReady =
    (!fallbackFlags.business || businessFallbackLoaded) &&
    (!fallbackFlags.platform || platformFallbackLoaded) &&
    (!fallbackFlags.outbound || outboundFallbackLoaded);

  // 旧字段回显：等所需树均加载完成后，把旧域/服务 keys 展开成叶子 code
  useEffect(() => {
    if (!fallbackPending || !fallbackTreesReady) return;
    const selection = buildLegacyFallbackSelection(
      fallbackPending,
      businessTreeRaw,
      outboundTreeRaw,
    );
    // 旧字段里的平台接口若当前 appGrantable=false：后端不允许作为新增保存，转为 blocked 提示
    const fallbackBlockedPlatform = selection.platform.filter((code) =>
      platformDecorationNonGrantable.has(code),
    );
    const fallbackBlockedSet = new Set(fallbackBlockedPlatform);
    const nextSelection = {
      ...selection,
      platform: selection.platform.filter((code) => !fallbackBlockedSet.has(code)),
    };
    setPermissions((prev) => ({
      ...prev,
      ...nextSelection,
      blockedPlatformCodes: uniqueCodes([
        ...prev.blockedPlatformCodes,
        ...fallbackBlockedPlatform,
      ]),
    }));
    setSnapshotKey(selectionSnapshotKey(nextSelection));
    setFallbackPending(null);
  }, [
    fallbackPending,
    fallbackTreesReady,
    businessTreeRaw,
    outboundTreeRaw,
    platformDecorationNonGrantable,
  ]);

  const resolveScopeLabel = useCallback(
    (scopeType: string, scopeCode: string): string => {
      const type = normalizeScopeType(scopeType);
      const serverLabel = permissions.labels[`${type}:${scopeCode}`];
      if (serverLabel) return serverLabel;
      if (type === 'BUSINESS_API') return businessIndex.labels.get(scopeCode) || scopeCode;
      if (type === 'PLATFORM_API') return platformIndex.labels.get(scopeCode) || scopeCode;
      if (type === 'OUTBOUND_WEBHOOK') return outboundIndex.labels.get(scopeCode) || scopeCode;
      return scopeCode;
    },
    [permissions.labels, businessIndex, platformIndex, outboundIndex],
  );

  const readOnly =
    permissions.readOnly || application?.code === SYSTEM_APPLICATION_CODE;
  const apiEnabled = apiEnabledFromServer ?? (application?.api_enabled === true);
  const apiDocsUrl = application?.code
    ? buildApplicationApiDocsUrl(application.code)
    : '';

  const preserveNonTreeOrLegacy = (
    prevCodes: string[],
    treeIndex: ScopeTreeIndex,
    legacyCodes: string[],
  ): string[] => {
    const legacySet = new Set(legacyCodes);
    return prevCodes.filter(
      (code) => !treeIndex.leafCodes.has(code) || legacySet.has(code),
    );
  };

  const handleBusinessChange = useCallback(
    (keys: string[]) => {
      setPermissions((prev) => {
        const leaves = expandTreeKeysToLeafCodes(keys, businessIndex);
        const preserved = preserveNonTreeOrLegacy(
          prev.business,
          businessIndex,
          prev.legacyBusiness,
        );
        return { ...prev, business: uniqueCodes([...leaves, ...preserved]) };
      });
    },
    [businessIndex],
  );

  const handlePlatformChange = useCallback(
    (keys: string[]) => {
      setPermissions((prev) => {
        // 勾选域节点时跳过 appGrantable=false / 不可授权的平台接口；
        // 已激活的历史豁免项由 preserved 保留，未激活的不会被重新加回。
        const leaves = expandTreeKeysToLeafCodes(
          keys,
          platformIndex,
          platformDecorationNonGrantable,
        );
        const preserved = preserveNonTreeOrLegacy(
          prev.platform,
          platformIndex,
          prev.legacyPlatform,
        );
        return { ...prev, platform: uniqueCodes([...leaves, ...preserved]) };
      });
    },
    [platformIndex, platformDecorationNonGrantable],
  );

  const handleOutboundChange = useCallback(
    (keys: string[]) => {
      setPermissions((prev) => {
        const leaves = expandTreeKeysToLeafCodes(keys, outboundIndex);
        const preserved = preserveNonTreeOrLegacy(
          prev.outbound,
          outboundIndex,
          prev.legacyOutbound,
        );
        return { ...prev, outbound: uniqueCodes([...leaves, ...preserved]) };
      });
    },
    [outboundIndex],
  );

  const removeFromSelection = useCallback((tab: PermissionTabKey, codes: string[]) => {
    if (!codes.length) return;
    const removeSet = new Set(codes);
    setPermissions((prev) => {
      if (tab === 'business') {
        return { ...prev, business: prev.business.filter((code) => !removeSet.has(code)) };
      }
      if (tab === 'builtin') {
        return { ...prev, platform: prev.platform.filter((code) => !removeSet.has(code)) };
      }
      return { ...prev, outbound: prev.outbound.filter((code) => !removeSet.has(code)) };
    });
  }, []);

  const currentSelection: ScopeSelectionState = useMemo(
    () => ({
      business: permissions.business,
      platform: permissions.platform,
      outbound: permissions.outbound,
    }),
    [permissions.business, permissions.platform, permissions.outbound],
  );

  const hasUnsavedChanges =
    !!snapshotKey && selectionSnapshotKey(currentSelection) !== snapshotKey;

  const handleOpenApiDocsClick = (event: React.MouseEvent<HTMLElement>) => {
    if (!apiDocsUrl) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!hasUnsavedChanges) return;
    event.preventDefault();
    modal.confirm({
      title: '应用权限尚未保存',
      content:
        '当前应用权限有未保存的修改，API 文档只会展示已保存的权限范围。是否保存后再打开 API 文档？',
      okText: '保存并打开',
      cancelText: '直接打开',
      centered: true,
      keyboard: false,
      onOk: async () => {
        const pendingWindow = window.open('', '_blank');
        const saved = await handleSave({ closeModal: false });
        if (!saved) {
          pendingWindow?.close();
          return;
        }
        if (pendingWindow && !pendingWindow.closed) {
          pendingWindow.location.replace(apiDocsUrl);
        } else if (!window.open(apiDocsUrl, '_blank', 'noopener,noreferrer')) {
          message.warning('新窗口被浏览器拦截，请重新点击「API 文档」');
        }
      },
      onCancel: () => {
        window.open(apiDocsUrl, '_blank', 'noopener,noreferrer');
      },
    });
  };

  const doExport = async () => {
    if (!application?.application_id) return;
    setExporting(true);
    try {
      const blob = await getApplicationPermissionsExportBlob(application.application_id);
      const parsed = await savePermissionExportBlob(blob, {
        fallbackName: buildPermissionsExportFileName(application.code),
        kindPrefix: APPLICATION_PERMISSION_EXPORT_KIND,
      });
      const skipped = Array.isArray(parsed?.skipped) ? parsed.skipped : [];
      if (skipped.length) {
        message.warning(`应用权限已导出，但有 ${skipped.length} 项被跳过，请查看导出文件`);
      } else {
        message.success('应用权限已导出，文件开始下载');
      }
    } catch (error) {
      message.error(await extractBlobErrorMessage(error, '导出应用权限失败'));
    } finally {
      setExporting(false);
    }
  };

  /**
   * 导出服务端已保存的权限清单；有未保存修改时先确认（可选先保存再导出），
   * 避免导出的文件与当前勾选不一致。
   */
  const handleExport = async () => {
    if (!application?.application_id) return;
    if (!readOnly && hasUnsavedChanges) {
      modal.confirm({
        title: '应用权限有未保存的修改',
        content: '导出的是服务端已保存的应用权限，当前勾选尚未保存。是否先保存再导出？',
        okText: '保存并导出',
        cancelText: '直接导出已保存',
        centered: true,
        onOk: async () => {
          const saved = await handleSave({ closeModal: false });
          if (saved) await doExport();
        },
        onCancel: () => {
          void doExport();
        },
      });
      return;
    }
    await doExport();
  };

  /**
   * 保存应用权限：只调用新 permissions 端点（PUT items + replace），不再写旧字段。
   * 系统应用 / 只读应用不调用。
   */
  const handleSave = async (
    options: { closeModal?: boolean } = {},
  ): Promise<boolean> => {
    if (!application?.application_id || saving || readOnly) return false;
    const { closeModal = true } = options;
    setSaving(true);
    try {
      const items = buildApplicationPermissionItems(currentSelection);
      const response = await putApplicationPermissions(application.application_id, {
        items,
        replace: true,
      });
      if (!isApiSuccess(response)) {
        message.error((response as { message?: string }).message || '保存应用权限失败');
        return false;
      }
      const data = getApiData<ApplicationPermissionsData>(response);
      const impact = normalizeUserAccessImpact(data?.userAccessImpact, data);
      const hasImpact = hasUserAccessImpact(impact);
      setLastImpact(hasImpact ? impact : null);
      message.success('应用权限已保存');
      if (closeModal) {
        onClose();
        if (hasImpact) {
          modal.info({
            title: '保存成功 · 用户访问影响',
            width: 600,
            centered: true,
            content: (
              <PermissionImpactNotice
                impact={impact}
                title="随应用组织范围用户访问影响"
              />
            ),
            okText: '知道了',
          });
        }
      } else {
        setSnapshotKey(selectionSnapshotKey(currentSelection));
      }
      void loadPermissions({ silent: true });
      onSaved();
      return true;
    } catch (error) {
      message.error(getApiErrorMessage(error, '保存应用权限失败'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (saving) return;
    if (!readOnly && permissionsLoaded && !permissionsError && hasUnsavedChanges) {
      modal.confirm({
        title: '放弃未保存的修改？',
        content: '当前应用权限有未保存的修改，关闭后将丢失。',
        okText: '放弃修改',
        cancelText: '继续编辑',
        centered: true,
        onOk: () => onClose(),
      });
      return;
    }
    onClose();
  };

  /** 前往应用编辑页「API 接入」；有未保存修改时先确认，避免静默丢失勾选 */
  const goToEditPage = () => {
    const editUrl = `/service_provider/${application?.application_id}/edit`;
    if (!readOnly && permissionsLoaded && !permissionsError && hasUnsavedChanges) {
      modal.confirm({
        title: '放弃未保存的修改？',
        content: '当前应用权限有未保存的修改，前往编辑页将丢失这些修改。',
        okText: '放弃并前往',
        cancelText: '继续编辑',
        centered: true,
        onOk: () => {
          onClose();
          navigate(editUrl);
        },
      });
      return;
    }
    onClose();
    navigate(editUrl);
  };

  const buildLockedItems = (
    tab: PermissionTabKey,
  ): { legacyItems: LockedNoticeItem[]; orphanItems: LockedNoticeItem[] } => {
    const selection =
      tab === 'business'
        ? permissions.business
        : tab === 'builtin'
          ? permissions.platform
          : permissions.outbound;
    const legacyCodes =
      tab === 'business'
        ? permissions.legacyBusiness
        : tab === 'builtin'
          ? permissions.legacyPlatform
          : permissions.legacyOutbound;
    const index =
      tab === 'business' ? businessIndex : tab === 'builtin' ? platformIndex : outboundIndex;
    const scopeType = SCOPE_TYPE_BY_TAB[tab];
    const selectedSet = new Set(selection);
    const legacySet = new Set(legacyCodes);
    const legacyItems = legacyCodes
      .filter((code) => selectedSet.has(code))
      .map((code) => ({
        code,
        label: resolveScopeLabel(scopeType, code),
        legacy: true,
      }));
    const orphanItems = selection
      .filter((code) => !index.leafCodes.has(code) && !legacySet.has(code))
      .map((code) => ({
        code,
        label: resolveScopeLabel(scopeType, code),
        legacy: false,
      }));
    return { legacyItems, orphanItems };
  };

  const selectedBusinessForUserPermission = permissions.business.map((code) => ({
    code,
    label: resolveScopeLabel('BUSINESS_API', code),
    legacy: permissions.legacyBusiness.includes(code),
  }));

  const fallbackTreesLoading =
    (fallbackFlags.business && businessFallbackLoading) ||
    (fallbackFlags.platform && platformFallbackLoading) ||
    (fallbackFlags.outbound && outboundFallbackLoading);

  const effectiveLoading =
    permissionsLoading || !!fallbackPending || fallbackTreesLoading;

  const canSave =
    !readOnly &&
    permissionsLoaded &&
    !permissionsError &&
    !permissionsLoading &&
    !fallbackPending &&
    !saving;

  const businessNotices = buildLockedItems('business');
  const platformNotices = buildLockedItems('builtin');
  const outboundNotices = buildLockedItems('outbound');

  const saveFooter = readOnly
    ? [
        <Button key="close" onClick={requestClose}>
          关闭
        </Button>,
      ]
    : [
        <Button key="cancel" onClick={requestClose} disabled={saving}>
          取消
        </Button>,
        <Button
          key="save"
          type="primary"
          loading={saving}
          disabled={!canSave}
          onClick={() => void handleSave()}
        >
          保存
        </Button>,
      ];

  return (
    <>
      <Modal
        open={open}
        title="应用权限"
        width={900}
        onCancel={requestClose}
        footer={saveFooter}
        maskClosable={false}
        destroyOnHidden
        centered
        styles={{ body: { maxHeight: '72vh', overflowY: 'auto' } }}
      >
        {!readOnly ? (
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              marginBottom: 12,
            }}
          >
            <Button
              size="small"
              icon={<UploadOutlined />}
              disabled={!permissionsLoaded || !!permissionsError || permissionsLoading}
              onClick={() => setImportOpen(true)}
            >
              导入
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={exporting}
              onClick={() => void handleExport()}
            >
              导出
            </Button>
          </div>
        ) : null}

        {/* API 接入状态条：启用 API / 密钥 / 文档地址属于「API 接入」，与权限分开 */}
        <div
          style={{
            border: '1px solid #e6f0ff',
            background: '#f7fbff',
            borderRadius: 8,
            padding: '10px 12px',
            marginBottom: 12,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <Space wrap size={[8, 4]}>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                应用 Token 权限
              </Tag>
              <Text strong>只配置 App Token 可调用的权限范围</Text>
            </Space>
            <Space wrap size={[8, 4]}>
              <Tag
                color={apiEnabled ? 'green' : 'orange'}
                style={{ marginInlineEnd: 0 }}
              >
                {apiEnabled ? 'API 已启用' : 'API 未启用'}
              </Tag>
              <Button
                type="link"
                size="small"
                style={{ paddingInline: 0 }}
                onClick={goToEditPage}
              >
                API 接入设置
              </Button>
              {apiEnabled && apiDocsUrl ? (
                <Typography.Link
                  href={apiDocsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleOpenApiDocsClick}
                >
                  <EyeOutlined /> API 文档
                </Typography.Link>
              ) : null}
            </Space>
          </div>
        </div>

        {!apiEnabled ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="应用 API 未启用，以下权限暂不生效"
            description="请到应用编辑页「API 接入」开启 API；本页只维护权限范围。"
            action={
              <Button size="small" onClick={goToEditPage}>
                前往编辑页
              </Button>
            }
          />
        ) : null}

        {readOnly ? (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message="系统内置应用只读"
            description="系统内置应用 EADAF 拥有全部权限，不可修改，也不参与应用权限导入 / 导出。"
          />
        ) : null}

        {usedLegacyFallback ? (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message="已按旧配置字段回显"
            description={LEGACY_FALLBACK_NOTICE}
          />
        ) : null}

        {legacyFallbackOffer && !fallbackPending ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="新权限表为空，但旧配置字段仍有值"
            description="可能是升级前的旧数据尚未回填。本页默认按新权限表展示；如确认要沿用旧配置，可点击「按旧配置回显」核对后再保存（保存后会写入新的应用权限表，旧字段仅在迁移期内保留）。"
            action={
              <Button
                size="small"
                onClick={() => {
                  setFallbackPending(legacyFallbackOffer);
                  setLegacyFallbackOffer(null);
                  setUsedLegacyFallback(true);
                }}
              >
                按旧配置回显
              </Button>
            }
          />
        ) : null}

        {lastImpact && hasUserAccessImpact(lastImpact) ? (
          <PermissionImpactNotice impact={lastImpact} title="保存成功 · 用户访问影响" />
        ) : null}

        {permissionsError ? (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            message="加载应用权限失败"
            description={permissionsError}
            action={
              <Button
                size="small"
                icon={<ReloadOutlined />}
                onClick={() => void loadPermissions()}
              >
                重试
              </Button>
            }
          />
        ) : null}

        {effectiveLoading ? (
          <div style={{ padding: '12px 0', textAlign: 'center' }}>
            <Spin tip={fallbackPending ? '正在按旧配置字段回显权限…' : '正在加载应用权限…'}>
              <div style={{ minHeight: 32 }} />
            </Spin>
          </div>
        ) : null}

        {permissionsLoaded && !permissionsError ? (
          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as PermissionTabKey)}
            items={[
              {
                key: 'business',
                label: '业务数据 API',
                children: (
                  <div>
                    <Alert
                      type="info"
                      showIcon
                      style={{ marginBottom: 12 }}
                      message="这里只配置应用 Token 可调用的业务数据 API"
                      description="用户 / 角色 / 组织能否调用由平台级「用户权限」决定，可在下方或「权限管理 → 业务 API 用户权限」维护。"
                    />
                    {!effectiveLoading && permissions.business.length === 0 ? (
                      <Alert
                        type="warning"
                        showIcon
                        style={{ marginBottom: 12 }}
                        message="尚未选择任何业务数据 API"
                        description={
                          readOnly
                            ? '当前应用 Token 将无法调用业务数据 API；如需调用，请联系有权限的管理员配置。'
                            : '当前应用 Token 将无法调用业务数据 API；请在下方勾选需要开放的业务数据 API 并保存。如无需调用可忽略。'
                        }
                      />
                    ) : null}
                    <div
                      style={{
                        border: '1px solid #f0f0f0',
                        borderRadius: 8,
                        padding: '8px 12px',
                        marginBottom: 12,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <Space size={6}>
                          <Text strong>用户权限</Text>
                          <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                            平台级
                          </Tag>
                        </Space>
                        <Typography.Link
                          href={IAM_BUSINESS_API_TAB_PATH}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <UserOutlined /> 打开用户权限管理
                        </Typography.Link>
                      </div>
                      <div style={{ fontSize: 12, margin: '4px 0 8px', lineHeight: 1.7 }}>
                        <Text type="secondary">
                          以下为已选业务数据 API 的快捷入口，不会改动应用权限数据。
                        </Text>
                      </div>
                      {selectedBusinessForUserPermission.length ? (
                        <div style={{ maxHeight: 140, overflowY: 'auto' }}>
                          {selectedBusinessForUserPermission.map((item) => (
                            <div
                              key={`user-perm-${item.code}`}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 8,
                                padding: '4px 0',
                                borderBottom: '1px dashed #f0f0f0',
                              }}
                            >
                              <span style={{ minWidth: 0 }}>
                                <Text>{item.label}</Text>
                                {item.label !== item.code ? (
                                  <Text
                                    type="secondary"
                                    code
                                    style={{ marginLeft: 8, fontSize: 12 }}
                                  >
                                    {item.code}
                                  </Text>
                                ) : null}
                                {item.legacy ? (
                                  <Tag color="orange" style={{ marginLeft: 8 }}>
                                    历史豁免
                                  </Tag>
                                ) : null}
                              </span>
                              <Typography.Link
                                href={buildIamBusinessApiPermissionUrl(item.code)}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ whiteSpace: 'nowrap' }}
                              >
                                <UserOutlined /> 用户权限
                              </Typography.Link>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          尚未勾选业务数据 API；勾选后可为对应 API 打开「用户权限」。
                        </Text>
                      )}
                    </div>
                    <ScopeLockedNotices
                      legacyItems={businessNotices.legacyItems}
                      orphanItems={businessNotices.orphanItems}
                      onRemove={(codes) => removeFromSelection('business', codes)}
                    />
                    <SearchableScopeTree
                      treeData={businessTree}
                      value={businessCheckedKeys}
                      onChange={handleBusinessChange}
                      loading={effectiveLoading}
                      valueStrategy="all"
                      height="34vh"
                      emptyText="暂无业务数据 API，请先在 API 服务中创建服务"
                      searchPlaceholder="检索域 / 业务数据 API 名称 / code"
                    />
                  </div>
                ),
              },
              {
                key: 'builtin',
                label: '平台接口',
                children: (
                  <div>
                    <Alert
                      type="info"
                      showIcon
                      style={{ marginBottom: 12 }}
                      message="这里只配置应用 Token 可调用的平台接口"
                      description="用户 / 角色权限请到「权限管理」维护。标有「不可授权」的接口不能勾选；历史豁免项保留但不可新增。"
                    />
                    {permissions.blockedPlatformCodes.length ? (
                      <Alert
                        type="warning"
                        showIcon
                        style={{ marginBottom: 12 }}
                        message={`不可授权且非历史豁免的平台接口（${permissions.blockedPlatformCodes.length} 项，保存时将被移除）`}
                        description={
                          <div style={{ fontSize: 12 }}>
                            {blockedPlatformExpanded ? (
                              <div>
                                {permissions.blockedPlatformCodes.map((code) => (
                                  <Tag
                                    key={`blocked-platform-${code}`}
                                    color="red"
                                    style={{ marginBottom: 4 }}
                                  >
                                    {resolveScopeLabel('PLATFORM_API', code)}
                                    {resolveScopeLabel('PLATFORM_API', code) !== code
                                      ? `（${code}）`
                                      : ''}
                                  </Tag>
                                ))}
                              </div>
                            ) : null}
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, marginBottom: 4 }}
                              onClick={() => setBlockedPlatformExpanded((prev) => !prev)}
                            >
                              {blockedPlatformExpanded
                                ? '收起'
                                : `展开查看（${permissions.blockedPlatformCodes.length} 项）`}
                            </Button>
                            <div style={{ lineHeight: 1.7 }}>
                              这些平台接口当前不可授予应用且没有历史豁免标记，保存后会移除；历史豁免项请在上方确认，不会在此处自动移除。
                            </div>
                          </div>
                        }
                      />
                    ) : null}
                    <ScopeLockedNotices
                      legacyItems={platformNotices.legacyItems}
                      orphanItems={platformNotices.orphanItems}
                      onRemove={(codes) => removeFromSelection('builtin', codes)}
                    />
                    <SearchableScopeTree
                      treeData={platformTree}
                      value={platformCheckedKeys}
                      onChange={handlePlatformChange}
                      loading={effectiveLoading}
                      valueStrategy="leaf"
                      height="34vh"
                      emptyText="暂无可授权的平台接口"
                      searchPlaceholder="检索平台接口名称 / code"
                    />
                  </div>
                ),
              },
              {
                key: 'outbound',
                label: (
                  <span>
                    事件推送
                    <Tooltip title="事件推送是「可关联范围」（用于 API 文档、整包导出筛选与关联），不是运行时门禁：应用 Token 调用事件推送不按此范围鉴权。">
                      <QuestionCircleOutlined style={{ marginLeft: 4 }} />
                    </Tooltip>
                  </span>
                ),
                children: (
                  <div>
                    <Alert
                      type="warning"
                      showIcon
                      style={{ marginBottom: 12 }}
                      message="事件推送是「可关联范围」，不是运行时门禁"
                      description="事件推送范围用于 API 文档、整包导出筛选与事件关联；应用 Token 调用事件推送不按此范围鉴权，请勿把它当作安全边界。"
                    />
                    <ScopeLockedNotices
                      legacyItems={outboundNotices.legacyItems}
                      orphanItems={outboundNotices.orphanItems}
                      onRemove={(codes) => removeFromSelection('outbound', codes)}
                    />
                    <SearchableScopeTree
                      treeData={outboundTree}
                      value={outboundCheckedKeys}
                      onChange={handleOutboundChange}
                      loading={effectiveLoading}
                      valueStrategy="all"
                      height="34vh"
                      emptyText="暂无事件推送，请先在「事件推送」中创建"
                      searchPlaceholder="检索域 / 事件推送名称 / code"
                    />
                  </div>
                ),
              },
            ]}
          />
        ) : null}

      </Modal>

      {application ? (
        <PermissionImportModal
          open={open && importOpen}
          target={{
            mode: 'single',
            applicationId: application.application_id,
            applicationCode: application.code,
            applicationName: application.name,
          }}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            void loadPermissions({ silent: true });
            onSaved();
          }}
          labelResolver={(scopeType, code) => resolveScopeLabel(scopeType, code)}
        />
      ) : null}
    </>
  );
};

export default ApplicationPermissionsModal;
