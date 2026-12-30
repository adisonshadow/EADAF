import type { ScopeTreeNode } from '@/components/SearchableScopeTree';
import { fromApiDomainTree } from '@/components/SearchableScopeTree/normalizers';
import { parseApiDataScopeValue } from '@/components/ApiDomainTreePicker/apiDataScopeUtils';
import { getApiErrorMessage, getApiResponseData } from '@/utils/apiResponse';
import {
  attachApiServicesToDomainTree,
  buildApiServiceDomainTree,
  type ApiServiceListItem,
} from '@/utils/buildApiServiceDomainTree';
import type {
  ApplicationPermissionCatalog,
  ApplicationPermissionScopeType,
  ApplicationPermissionsData,
  PermissionImportMode,
} from '@/services/EADAF/api/applicationPermissions';

/* ------------------------------------------------------------------ */
/* 文案与常量                                                          */
/* ------------------------------------------------------------------ */

export type PermissionTabKey = 'business' | 'builtin' | 'outbound';

export const SCOPE_TYPE_BY_TAB: Record<PermissionTabKey, ApplicationPermissionScopeType> = {
  business: 'BUSINESS_API',
  builtin: 'PLATFORM_API',
  outbound: 'OUTBOUND_WEBHOOK',
};

export const TAB_LABEL: Record<PermissionTabKey, string> = {
  business: '业务数据 API',
  builtin: '平台接口',
  outbound: '事件推送',
};

export const SCOPE_TYPE_LABEL: Record<string, string> = {
  BUSINESS_API: '业务数据 API',
  PLATFORM_API: '平台接口',
  OUTBOUND_WEBHOOK: '事件推送',
};

export const LEGACY_EXEMPT_TAG = '历史豁免、不可新增';

export const LEGACY_FALLBACK_NOTICE =
  '已按旧配置字段（api_data_scope / builtin_api_scope / outbound_webhook_scope）回显；保存后将写入新的应用权限表。';

export function normalizeScopeType(value: unknown): string {
  return String(value ?? '').trim().toUpperCase();
}

export function getScopeTypeLabel(scopeType: unknown): string {
  const type = normalizeScopeType(scopeType);
  return SCOPE_TYPE_LABEL[type] || type || '未知类型';
}

export const DIFF_ACTION_META: Record<string, { label: string; color: string }> = {
  add: { label: '新增', color: 'green' },
  exists: { label: '已存在', color: 'default' },
  remove: { label: '将移除', color: 'red' },
  invalid: { label: '无效', color: 'orange' },
  forbidden: { label: '不可申请', color: 'volcano' },
  unknown: { label: '未识别', color: 'default' },
};

const DIFF_ACTION_ALIASES: Record<string, string> = {
  add: 'add',
  added: 'add',
  new: 'add',
  create: 'add',
  exists: 'exists',
  exist: 'exists',
  existing: 'exists',
  unchanged: 'exists',
  keep: 'exists',
  kept: 'exists',
  remove: 'remove',
  removed: 'remove',
  delete: 'remove',
  invalid: 'invalid',
  not_found: 'invalid',
  forbidden: 'forbidden',
  denied: 'forbidden',
  no_permission: 'forbidden',
  unauthorized: 'forbidden',
};

export function normalizeDiffAction(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase();
  return DIFF_ACTION_ALIASES[raw] || raw || 'unknown';
}

export const BATCH_STATUS_META: Record<string, { label: string; color: string }> = {
  ok: { label: '可应用', color: 'green' },
  applied: { label: '已应用', color: 'green' },
  failed: { label: '失败', color: 'red' },
  skipped: { label: '已跳过', color: 'default' },
  forbidden: { label: '无权限', color: 'volcano' },
  invalid: { label: '校验失败', color: 'orange' },
  not_found: { label: '应用不存在', color: 'red' },
  system: { label: '系统应用不参与', color: 'default' },
  unknown: { label: '状态未知', color: 'default' },
};

const BATCH_STATUS_ALIASES: Record<string, string> = {
  ok: 'ok',
  success: 'ok',
  valid: 'ok',
  applicable: 'ok',
  applied: 'applied',
  import_success: 'applied',
  failed: 'failed',
  fail: 'failed',
  error: 'failed',
  skipped: 'skipped',
  skip: 'skipped',
  forbidden: 'forbidden',
  denied: 'forbidden',
  no_permission: 'forbidden',
  unauthorized: 'forbidden',
  invalid: 'invalid',
  not_found: 'not_found',
  missing: 'not_found',
  system: 'system',
  system_application: 'system',
};

export function normalizeBatchStatus(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase();
  return BATCH_STATUS_ALIASES[raw] || raw || 'unknown';
}

export function getBatchStatusMeta(value: unknown): { label: string; color: string } {
  const status = normalizeBatchStatus(value);
  return BATCH_STATUS_META[status] || { label: status || '未知状态', color: 'default' };
}

export function getDiffActionMeta(value: unknown): { label: string; color: string } {
  const action = normalizeDiffAction(value);
  return DIFF_ACTION_META[action] || { label: action || '未识别', color: 'default' };
}

/* ------------------------------------------------------------------ */
/* IAM 用户权限入口（平台级，不写入应用权限）                             */
/* ------------------------------------------------------------------ */

export const IAM_BUSINESS_API_TAB_PATH = '/permissions/api?tab=business-api';

/**
 * 业务 API「用户权限」快捷入口。
 * IAM 侧在 /permissions/api 的「业务 API 用户权限」页签承接；带 scopeCode 会自动定位。
 */
export function buildIamBusinessApiPermissionUrl(scopeCode?: string): string {
  const params = new URLSearchParams({ tab: 'business-api' });
  if (scopeCode) params.set('scopeCode', scopeCode);
  return `/permissions/api?${params.toString()}`;
}

/* ------------------------------------------------------------------ */
/* 作用域树工具                                                        */
/* ------------------------------------------------------------------ */

export function uniqueCodes(codes: Array<string | null | undefined>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  codes.forEach((code) => {
    const value = String(code ?? '').trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    result.push(value);
  });
  return result;
}

export interface ScopeTreeIndex {
  /** 树中所有叶子节点（具体权限码） */
  leafCodes: Set<string>;
  /** 节点 key → 展示名 */
  labels: Map<string, string>;
  /** 节点 key → 该节点覆盖的全部叶子 code（叶子自身即 [key]） */
  leafCodesByKey: Map<string, string[]>;
}

/** 建立作用域树索引：叶子码、名称、域→叶子展开关系 */
export function indexScopeTree(tree: ScopeTreeNode[]): ScopeTreeIndex {
  const leafCodes = new Set<string>();
  const labels = new Map<string, string>();
  const leafCodesByKey = new Map<string, string[]>();
  const walk = (nodes: ScopeTreeNode[]): string[] => {
    const allLeaves: string[] = [];
    nodes.forEach((node) => {
      const isLeaf = !!node.isLeaf || !node.children?.length;
      labels.set(node.key, node.title);
      if (isLeaf) {
        leafCodes.add(node.key);
        leafCodesByKey.set(node.key, [node.key]);
        allLeaves.push(node.key);
      } else {
        const childLeaves = walk(node.children || []);
        leafCodesByKey.set(node.key, childLeaves);
        allLeaves.push(...childLeaves);
      }
    });
    return allLeaves;
  };
  walk(tree);
  return { leafCodes, labels, leafCodesByKey };
}

/**
 * 把树上勾选的 keys（可能含域节点）展开成具体叶子 code。
 * 用于保存 / 回填旧数据时「只落具体叶子权限码」。
 * @param excludedCodes 不可授权 / 不可新增的叶子（如平台接口 appGrantable=false）：
 *   勾选域节点级联时跳过它们，避免把不可授权项带进保存 payload。
 */
export function expandTreeKeysToLeafCodes(
  keys: string[],
  index: ScopeTreeIndex,
  excludedCodes?: Set<string>,
): string[] {
  const result = new Set<string>();
  keys.forEach((key) => {
    if (excludedCodes?.has(key)) return;
    const leaves = index.leafCodesByKey.get(key);
    if (leaves?.length) {
      leaves.forEach((code) => {
        if (!excludedCodes?.has(code)) result.add(code);
      });
    } else {
      // 不在当前树内的 code（已停用 / 已删除 / 历史遗留）原样保留，交给后端校验
      const value = String(key ?? '').trim();
      if (value) result.add(value);
    }
  });
  return [...result];
}

/**
 * 由叶子 code 反推 Tree 的 checkedKeys：全部子项选中的域节点自动纳入勾选，
 * 避免「所有子 API 都已选但域节点看起来未选」。
 */
export function buildTreeCheckedKeys(
  leafCodes: string[],
  tree: ScopeTreeNode[],
  includeDomains: boolean,
): string[] {
  const selected = new Set(leafCodes);
  const keys: string[] = [];
  const walk = (nodes: ScopeTreeNode[]): boolean => {
    let allSelected = nodes.length > 0;
    nodes.forEach((node) => {
      const isLeaf = !!node.isLeaf || !node.children?.length;
      if (isLeaf) {
        const on = selected.has(node.key);
        if (on) keys.push(node.key);
        else allSelected = false;
      } else {
        const childAll = walk(node.children || []);
        if (childAll) {
          if (includeDomains) keys.push(node.key);
        } else {
          allSelected = false;
        }
      }
    });
    return allSelected;
  };
  walk(tree);
  return keys;
}

/** 历史豁免 / 不可新增节点：标 disabled 并加 tag（不改动原始树对象） */
export function decorateLegacyTree(
  nodes: ScopeTreeNode[],
  legacyCodes: Set<string>,
  tagText: string = LEGACY_EXEMPT_TAG,
): ScopeTreeNode[] {
  return nodes.map((node) => {
    const isLeaf = !!node.isLeaf || !node.children?.length;
    const isLegacy = isLeaf && legacyCodes.has(node.key);
    return {
      ...node,
      ...(isLegacy ? { disabled: true, tag: tagText } : {}),
      children: node.children?.length
        ? decorateLegacyTree(node.children, legacyCodes, tagText)
        : undefined,
    };
  });
}

/** 已保存但不在当前清单（树）里的 code：不能静默丢弃，单独列出 */
export function findOrphanCodes(codes: string[], leafCodes: Set<string>): string[] {
  return uniqueCodes(codes.filter((code) => !leafCodes.has(code)));
}

/* ------------------------------------------------------------------ */
/* 由 GET permissions 的 catalog 构建三棵树（优先，避免非超管访问 admin 清单） */
/* ------------------------------------------------------------------ */

function catalogServices(items: Array<{ code?: string; name?: string; status?: string }> | undefined): ApiServiceListItem[] {
  const services: ApiServiceListItem[] = [];
  (items || []).forEach((item) => {
    const code = String(item?.code ?? '').trim();
    if (!code) return;
    services.push({
      id: code,
      code,
      name: item.name || code,
      status: item.status,
    });
  });
  return services;
}

function buildDomainScopeTreeFromCatalog(
  items: Array<{ code?: string; name?: string; status?: string }> | undefined,
): ScopeTreeNode[] {
  const services = catalogServices(items);
  if (!services.length) return [];
  const domainTree = buildApiServiceDomainTree(services);
  return fromApiDomainTree(attachApiServicesToDomainTree(domainTree, services));
}

/** catalog.businessApis → 业务数据 API 域树（叶子为具体 API code） */
export function buildBusinessScopeTreeFromCatalog(
  items: ApplicationPermissionCatalog['businessApis'],
): ScopeTreeNode[] {
  return buildDomainScopeTreeFromCatalog(items);
}

/** catalog.outboundWebhooks → 事件推送域树（叶子为具体 webhook code） */
export function buildOutboundScopeTreeFromCatalog(
  items: ApplicationPermissionCatalog['outboundWebhooks'],
): ScopeTreeNode[] {
  return buildDomainScopeTreeFromCatalog(items);
}

/** catalog.platformApis → 平台接口树（按 code 冒号分层，与后端 buildBuiltinApiTree 同构） */
export function buildPlatformScopeTreeFromCatalog(
  items: ApplicationPermissionCatalog['platformApis'],
): ScopeTreeNode[] {
  interface TrieNode {
    code: string;
    label: string;
    isLeaf?: boolean;
    children: Map<string, TrieNode>;
  }
  const root: TrieNode = { code: '', label: '', children: new Map() };
  (items || []).forEach((item) => {
    const code = String(item?.code ?? '').trim();
    if (!code) return;
    const segments = code.split(':').filter(Boolean);
    if (!segments.length) return;
    let node = root;
    segments.forEach((segment, idx) => {
      let child = node.children.get(segment);
      if (!child) {
        child = { code: segment, label: segment, children: new Map() };
        node.children.set(segment, child);
      }
      node = child;
      if (idx === segments.length - 1) {
        node.label = String(item.label || item.name || segment);
        node.isLeaf = true;
      }
    });
  });

  const toNodes = (node: TrieNode, parentPath = ''): ScopeTreeNode[] =>
    [...node.children.values()]
      .map((child) => {
        const code = parentPath ? `${parentPath}:${child.code}` : child.code;
        const isLeaf = !!child.isLeaf;
        const children = isLeaf ? undefined : toNodes(child, code);
        return {
          key: code,
          title: child.label || code,
          isLeaf,
          subTitle: isLeaf ? code : undefined,
          children: children?.length ? children : undefined,
        } as ScopeTreeNode;
      })
      .sort((a, b) => Number(!!a.isLeaf) - Number(!!b.isLeaf) || a.key.localeCompare(b.key));

  return toNodes(root);
}

/** catalog 中 appGrantable=false 的平台接口 code 集合（不可新增授权，UI 禁用） */
export function collectCatalogNonGrantablePlatformCodes(
  items: ApplicationPermissionCatalog['platformApis'],
): Set<string> {
  const set = new Set<string>();
  (items || []).forEach((item) => {
    const code = String(item?.code ?? '').trim();
    if (code && item?.appGrantable === false) set.add(code);
  });
  return set;
}

export interface ScopeTreeDecorationOptions {
  /** 历史豁免：已存在但不可新增的权限（可保留 / 可移除，不能再勾选） */
  legacyCodes?: Set<string>;
  /** 当前已选中的权限 code；用于判断历史豁免是否仍处于勾选态（缺省按 legacyCodes 全部勾选） */
  selectedCodes?: Set<string>;
  /** 当前清单中明确 appGrantable=false 的权限（从未授权过，UI 禁用） */
  nonGrantableCodes?: Set<string>;
}

interface ScopeLockSummary {
  /** 后代叶子总数 */
  leafCount: number;
  /** 后代中可直接勾选的叶子数（非 disabled） */
  selectableCount: number;
  /** 后代中历史豁免叶子数 */
  legacyCount: number;
  /** 后代中仍处于选中态的历史豁免叶子数 */
  legacySelectedCount: number;
  /** 后代中不可授权（且非历史豁免）叶子数 */
  nonGrantableCount: number;
}

function emptyLockSummary(): ScopeLockSummary {
  return {
    leafCount: 0,
    selectableCount: 0,
    legacyCount: 0,
    legacySelectedCount: 0,
    nonGrantableCount: 0,
  };
}

function mergeLockSummary(target: ScopeLockSummary, source: ScopeLockSummary): ScopeLockSummary {
  return {
    leafCount: target.leafCount + source.leafCount,
    selectableCount: target.selectableCount + source.selectableCount,
    legacyCount: target.legacyCount + source.legacyCount,
    legacySelectedCount: target.legacySelectedCount + source.legacySelectedCount,
    nonGrantableCount: target.nonGrantableCount + source.nonGrantableCount,
  };
}

function buildLegacyLeafHint(selected: boolean): string {
  return selected
    ? '历史豁免：该权限在权限迁移前已授予本应用，已默认勾选并锁定，不能在树中新增或取消。如需移除，请点击上方「历史豁免权限」列表中的 ×；移除后不可在树中重新勾选。'
    : '历史豁免：该权限已从本应用移除，不能在树中重新勾选。';
}

const NON_GRANTABLE_LEAF_HINT =
  '不可授权：该接口当前不向应用 Token 开放（appGrantable=false），不能勾选。';

/** 分组右侧的锁定数量标签：整域锁定时直接列数量；分区仍可操作时冠以「含」提醒 */
function buildDomainTag(summary: ScopeLockSummary): string | undefined {
  const { selectableCount, legacyCount, nonGrantableCount } = summary;
  if (legacyCount === 0 && nonGrantableCount === 0) return undefined;
  const parts: string[] = [];
  if (legacyCount > 0) parts.push(`历史豁免 ${legacyCount} 项`);
  if (nonGrantableCount > 0) parts.push(`不可授权 ${nonGrantableCount} 项`);
  return selectableCount > 0 ? `含${parts.join('、')}` : parts.join(' · ');
}

function buildDomainLockHint(summary: ScopeLockSummary): string | undefined {
  const { selectableCount, legacyCount, legacySelectedCount, nonGrantableCount } = summary;
  if (legacyCount === 0 && nonGrantableCount === 0) return undefined;

  if (selectableCount === 0) {
    if (legacyCount > 0) {
      const legacyPart =
        legacySelectedCount > 0
          ? `已选 ${legacySelectedCount} 项历史豁免（默认勾选并锁定）${
              legacyCount > legacySelectedCount
                ? `，另有 ${legacyCount - legacySelectedCount} 项历史豁免未选 / 已移除`
                : ''
            }`
          : `${legacyCount} 项历史豁免均已移除或未勾选（不可在树中重新勾选）`;
      const nonGrantablePart =
        nonGrantableCount > 0 ? `，另有 ${nonGrantableCount} 项不可授权接口` : '';
      return `该域下没有可直接勾选的接口：${legacyPart}${nonGrantablePart}。整个域的勾选框已锁定；如需移除历史豁免，请点击上方「历史豁免权限」列表中的 ×。`;
    }
    return `该域下的 ${nonGrantableCount} 项接口均为「不可授权」，不向应用 Token 开放，不能勾选。`;
  }

  const lockedParts: string[] = [];
  if (legacyCount > 0) {
    lockedParts.push(
      `${legacyCount} 项历史豁免${
        legacySelectedCount > 0
          ? `（已选 ${legacySelectedCount} 项并锁定）`
          : '（已移除 / 未勾选，不可再勾选）'
      }`,
    );
  }
  if (nonGrantableCount > 0) lockedParts.push(`${nonGrantableCount} 项不可授权接口`);
  return `该域下含 ${lockedParts.join('、')}；勾选此域只会操作其余 ${selectableCount} 项可授权接口，锁定项不会改变。`;
}

/**
 * 按锁定原因装饰树节点：legacy 优先于 nonGrantable。
 *
 * 历史豁免叶子保留选中态并锁定；仅由锁定叶子组成的分组勾选框禁用，并附带数量标签
 * 与 Popover 说明，避免「看起来能点但点了没反应」。普通可授权分组行为不变。
 */
export function decorateScopeTree(
  nodes: ScopeTreeNode[],
  options: ScopeTreeDecorationOptions,
): ScopeTreeNode[] {
  const legacyCodes = options.legacyCodes || new Set<string>();
  const nonGrantableCodes = options.nonGrantableCodes || new Set<string>();
  // 未显式传 selectedCodes 时沿用旧语义：历史豁免默认全部已选
  const selectedCodes = options.selectedCodes || legacyCodes;

  const decorateNode = (
    node: ScopeTreeNode,
  ): { node: ScopeTreeNode; summary: ScopeLockSummary } => {
    const isLeaf = !!node.isLeaf || !node.children?.length;

    if (isLeaf) {
      const isLegacy = legacyCodes.has(node.key);
      const isNonGrantable = !isLegacy && nonGrantableCodes.has(node.key);
      const selected = selectedCodes.has(node.key);
      let disabled = !!node.disabled;
      let tag = node.tag;
      let lockReason = node.lockReason;
      let lockHint = node.lockHint;
      if (isLegacy) {
        disabled = true;
        tag = LEGACY_EXEMPT_TAG;
        lockReason = 'legacy';
        lockHint = buildLegacyLeafHint(selected);
      } else if (isNonGrantable) {
        disabled = true;
        tag = '不可授权';
        lockReason = 'nonGrantable';
        lockHint = NON_GRANTABLE_LEAF_HINT;
      }
      return {
        node: {
          ...node,
          ...(disabled ? { disabled: true } : {}),
          ...(tag ? { tag } : {}),
          ...(lockReason ? { lockReason } : {}),
          ...(lockHint ? { lockHint } : {}),
        },
        summary: {
          leafCount: 1,
          selectableCount: disabled ? 0 : 1,
          legacyCount: isLegacy ? 1 : 0,
          legacySelectedCount: isLegacy && selected ? 1 : 0,
          nonGrantableCount: isNonGrantable ? 1 : 0,
        },
      };
    }

    const decoratedChildren = (node.children || []).map(decorateNode);
    const summary = decoratedChildren.reduce<ScopeLockSummary>(
      (acc, child) => mergeLockSummary(acc, child.summary),
      emptyLockSummary(),
    );
    const disabled = !!node.disabled || summary.selectableCount === 0;
    const tag = buildDomainTag(summary) || (disabled ? '不可勾选' : node.tag);
    const lockHint =
      buildDomainLockHint(summary) ||
      node.lockHint ||
      (disabled ? '该域当前不可勾选。' : undefined);
    const lockReason =
      summary.legacyCount > 0
        ? 'legacy'
        : summary.nonGrantableCount > 0
          ? 'nonGrantable'
          : node.lockReason;
    return {
      node: {
        ...node,
        children: decoratedChildren.map((child) => child.node),
        ...(disabled ? { disabled: true } : {}),
        ...(tag ? { tag } : {}),
        ...(lockReason ? { lockReason } : {}),
        ...(lockHint ? { lockHint } : {}),
      },
      summary,
    };
  };

  return nodes.map((node) => decorateNode(node).node);
}

/** 由 catalog 直接构建的树没有旧 normalizer 的 label 映射，这里补一个名称索引 */
export function buildCatalogLabelMap(
  items: Array<{ code?: string; name?: string; label?: string }> | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  (items || []).forEach((item) => {
    const code = String(item?.code ?? '').trim();
    if (!code) return;
    const label = String(item.label || item.name || '').trim();
    if (label) map.set(code, label);
  });
  return map;
}

/* ------------------------------------------------------------------ */
/* 权限加载 / 保存映射                                                  */
/* ------------------------------------------------------------------ */

export interface ScopeSelectionState {
  business: string[];
  platform: string[];
  outbound: string[];
}

export interface LoadedPermissions extends ScopeSelectionState {
  legacyBusiness: string[];
  legacyPlatform: string[];
  legacyOutbound: string[];
  /**
   * 已保存的「不可授权且非历史豁免」平台接口：后端不允许继续保留，保存（全量替换）时会被移除。
   * 不进入可保存选择集合，仅在 UI 明确提示。
   */
  blockedPlatformCodes: string[];
  /** `${SCOPE_TYPE}:${code}` → 后端返回的 label */
  labels: Record<string, string>;
  /** 服务端是否返回了新的权限清单结构（含 items / 三类数组） */
  newPayload: boolean;
  readOnly: boolean;
  isSystemApplication: boolean;
}

export function emptyLoadedPermissions(): LoadedPermissions {
  return {
    business: [],
    platform: [],
    outbound: [],
    legacyBusiness: [],
    legacyPlatform: [],
    legacyOutbound: [],
    blockedPlatformCodes: [],
    labels: {},
    newPayload: false,
    readOnly: false,
    isSystemApplication: false,
  };
}

/** 归一化 GET /applications/:id/permissions 的 data */
export function normalizeLoadedPermissions(
  raw: ApplicationPermissionsData | null | undefined,
): LoadedPermissions {
  const data = raw || {};
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items = rawItems.filter(
    (item) => item && typeof item === 'object' && String(item.scopeCode ?? '').trim(),
  );
  const newPayload =
    Array.isArray(data.items) ||
    Array.isArray(data.businessApis) ||
    Array.isArray(data.platformApis) ||
    Array.isArray(data.outboundWebhooks);

  const codesByType: Record<string, string[]> = {
    BUSINESS_API: [],
    PLATFORM_API: [],
    OUTBOUND_WEBHOOK: [],
  };
  const legacyByType: Record<string, Set<string>> = {
    BUSINESS_API: new Set(),
    PLATFORM_API: new Set(),
    OUTBOUND_WEBHOOK: new Set(),
  };
  const labels: Record<string, string> = {};
  const readOnly = data.readOnly === true || data.isSystemApplication === true;
  const nonGrantableExistingPlatform = new Set<string>();

  const ensureType = (type: string) => {
    if (!codesByType[type]) codesByType[type] = [];
    if (!legacyByType[type]) legacyByType[type] = new Set();
  };

  items.forEach((item) => {
    const type = normalizeScopeType(item.scopeType);
    const code = String(item.scopeCode ?? '').trim();
    if (!type || !code) return;
    ensureType(type);
    codesByType[type].push(code);
    if (item.label) labels[`${type}:${code}`] = String(item.label);
    if (item.legacyExempt === true) {
      legacyByType[type].add(code);
    } else if (
      type === 'PLATFORM_API' &&
      item.appGrantable === false &&
      !readOnly
    ) {
      // 后端规则：已存在但 appGrantable=false 且非 legacy_exempt 的平台接口不得保留，
      // 保存（replace）时必须移除，否则整单 403；这里不放进可保存集合，单独提示。
      nonGrantableExistingPlatform.add(code);
    }
  });

  const appendArray = (type: string, arr: unknown) => {
    if (!Array.isArray(arr)) return;
    ensureType(type);
    arr.forEach((value) => {
      const code = String(value ?? '').trim();
      if (code) codesByType[type].push(code);
    });
  };
  appendArray('BUSINESS_API', data.businessApis);
  appendArray('PLATFORM_API', data.platformApis);
  appendArray('OUTBOUND_WEBHOOK', data.outboundWebhooks);

  if (Array.isArray(data.legacyExempt)) {
    data.legacyExempt.forEach((entry) => {
      const type = normalizeScopeType(entry?.scopeType);
      const code = String(entry?.scopeCode ?? '').trim();
      if (!type || !code) return;
      ensureType(type);
      codesByType[type].push(code);
      legacyByType[type].add(code);
    });
  }

  const platformCodesAll = uniqueCodes(codesByType.PLATFORM_API);
  const legacyPlatformSet = legacyByType.PLATFORM_API;
  const blockedPlatformCodes = readOnly
    ? []
    : platformCodesAll.filter(
        (code) =>
          nonGrantableExistingPlatform.has(code) && !legacyPlatformSet.has(code),
      );
  const blockedPlatformSet = new Set(blockedPlatformCodes);

  return {
    business: uniqueCodes(codesByType.BUSINESS_API),
    platform: platformCodesAll.filter((code) => !blockedPlatformSet.has(code)),
    outbound: uniqueCodes(codesByType.OUTBOUND_WEBHOOK),
    legacyBusiness: uniqueCodes([...legacyByType.BUSINESS_API]),
    legacyPlatform: uniqueCodes([...legacyByType.PLATFORM_API]),
    legacyOutbound: uniqueCodes([...legacyByType.OUTBOUND_WEBHOOK]),
    blockedPlatformCodes,
    labels,
    newPayload,
    readOnly,
    isSystemApplication: data.isSystemApplication === true,
  };
}

/** 旧字段回显（仅当新权限接口没有返回权限清单结构时使用） */
export interface LegacyPermissionFallback {
  businessKeys: string[];
  platformCodes: string[];
  outboundKeys: string[];
}

export function parseOutboundWebhookScopeValue(scope: unknown): string[] {
  if (!scope || typeof scope !== 'object') return [];
  const record = scope as Record<string, unknown>;
  const domainCodes = Array.isArray(record.domainCodes)
    ? record.domainCodes.map(String).filter(Boolean)
    : [];
  const webhookCodes = Array.isArray(record.webhookCodes)
    ? record.webhookCodes.map(String).filter(Boolean)
    : [];
  return [...domainCodes, ...webhookCodes];
}

export function parseLegacyPermissionFallback(application: {
  api_data_scope?: unknown;
  builtin_api_scope?: { permissionCodes?: string[] } | null;
  outbound_webhook_scope?: unknown;
} | null | undefined): LegacyPermissionFallback {
  if (!application) {
    return { businessKeys: [], platformCodes: [], outboundKeys: [] };
  }
  return {
    businessKeys: parseApiDataScopeValue(application.api_data_scope),
    platformCodes: uniqueCodes(application.builtin_api_scope?.permissionCodes ?? []),
    outboundKeys: parseOutboundWebhookScopeValue(application.outbound_webhook_scope),
  };
}

export function hasLegacyPermissionFallback(fallback: LegacyPermissionFallback): boolean {
  return (
    fallback.businessKeys.length > 0 ||
    fallback.platformCodes.length > 0 ||
    fallback.outboundKeys.length > 0
  );
}

export function buildLegacyFallbackSelection(
  fallback: LegacyPermissionFallback,
  businessTree: ScopeTreeNode[],
  outboundTree: ScopeTreeNode[],
): ScopeSelectionState {
  const businessIndex = indexScopeTree(businessTree);
  const outboundIndex = indexScopeTree(outboundTree);
  return {
    business: uniqueCodes(expandTreeKeysToLeafCodes(fallback.businessKeys, businessIndex)),
    platform: uniqueCodes(fallback.platformCodes),
    outbound: uniqueCodes(expandTreeKeysToLeafCodes(fallback.outboundKeys, outboundIndex)),
  };
}

/** 保存用：三类叶子 code 展开成 PUT items（只落具体叶子 code，不含域通配） */
export function buildApplicationPermissionItems(
  selection: ScopeSelectionState,
): Array<{ scopeType: ApplicationPermissionScopeType; scopeCode: string }> {
  return [
    ...uniqueCodes(selection.business).map((scopeCode) => ({
      scopeType: 'BUSINESS_API' as const,
      scopeCode,
    })),
    ...uniqueCodes(selection.platform).map((scopeCode) => ({
      scopeType: 'PLATFORM_API' as const,
      scopeCode,
    })),
    ...uniqueCodes(selection.outbound).map((scopeCode) => ({
      scopeType: 'OUTBOUND_WEBHOOK' as const,
      scopeCode,
    })),
  ];
}

export function selectionSnapshotKey(selection: ScopeSelectionState): string {
  const part = (codes: string[]) => [...new Set(codes)].sort().join('\u0001');
  return `${part(selection.business)}\u0002${part(selection.platform)}\u0002${part(selection.outbound)}`;
}

/* ------------------------------------------------------------------ */
/* 导入预览 / 结果归一化                                                */
/* ------------------------------------------------------------------ */

export interface NormalizedImportItem {
  scopeType: string;
  scopeCode: string;
  label?: string;
  action: string;
  legacyExempt: boolean;
  reason?: string;
}

export interface NormalizedImportError {
  scopeType?: string;
  scopeCode?: string;
  message: string;
}

export interface NormalizedUserAccessImpact {
  available: boolean;
  addedBusinessApis: string[];
  removedBusinessApis: string[];
  notes: string[];
}

export interface NormalizedImportSummary {
  added?: number;
  existing?: number;
  removed?: number;
  invalid?: number;
  forbidden?: number;
  totalIncoming?: number;
  canApply?: boolean;
  mode?: string;
  requiresUserAccess?: boolean;
  /** 批量摘要字段 */
  total?: number;
  ok?: number;
  applied?: number;
  failed?: number;
  skipped?: number;
}

export interface NormalizedBatchApplication {
  applicationCode: string;
  applicationId?: string;
  status: string;
  canApply?: boolean;
  summary?: NormalizedImportSummary;
  items: NormalizedImportItem[];
  errors: NormalizedImportError[];
  message?: string;
  userAccessImpact?: NormalizedUserAccessImpact;
}

export interface NormalizedImportPreview {
  summary?: NormalizedImportSummary;
  items: NormalizedImportItem[];
  errors: NormalizedImportError[];
  impact: NormalizedUserAccessImpact;
  applications: NormalizedBatchApplication[];
  canApply: boolean;
  applied?: boolean | number;
  failed?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toStringList(value: unknown): string[] {
  return uniqueCodes(
    asArray(value).map((item) => {
      if (typeof item === 'string') return item;
      const rec = asRecord(item);
      return rec ? String(rec.scopeCode ?? rec.code ?? '') : '';
    }),
  );
}

function normalizeErrorEntry(raw: unknown): NormalizedImportError | null {
  if (typeof raw === 'string') {
    const text = raw.trim();
    return text ? { message: text } : null;
  }
  const rec = asRecord(raw);
  if (!rec) return null;
  const message = String(rec.message ?? rec.reason ?? rec.error ?? '').trim();
  const scopeCode = rec.scopeCode ?? rec.code;
  if (!message && scopeCode == null) return null;
  return {
    scopeType: rec.scopeType != null ? String(rec.scopeType) : undefined,
    scopeCode: scopeCode != null ? String(scopeCode) : undefined,
    message: message || '校验失败',
  };
}

function normalizeItemEntry(raw: unknown): NormalizedImportItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const scopeCode = rec.scopeCode ?? rec.code ?? rec.apiCode;
  const label = rec.label ?? rec.name;
  if (scopeCode == null && label == null) return null;
  const rawReason = rec.reason ?? rec.message ?? rec.detail;
  return {
    scopeType: String(rec.scopeType ?? rec.type ?? ''),
    scopeCode: String(scopeCode ?? ''),
    label: label != null ? String(label) : undefined,
    action: normalizeDiffAction(rec.action ?? rec.status ?? rec.change ?? rec.result),
    legacyExempt: rec.legacyExempt === true,
    reason: rawReason != null && String(rawReason).trim() ? String(rawReason) : undefined,
  };
}

function normalizeSummary(raw: unknown): NormalizedImportSummary | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const num = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  return {
    added: num(rec.added),
    existing: num(rec.existing ?? rec.existed),
    removed: num(rec.removed),
    invalid: num(rec.invalid),
    forbidden: num(rec.forbidden),
    totalIncoming: num(rec.totalIncoming ?? rec.total),
    canApply: typeof rec.canApply === 'boolean' ? rec.canApply : undefined,
    mode: rec.mode != null ? String(rec.mode) : undefined,
    requiresUserAccess:
      typeof rec.requiresUserAccess === 'boolean' ? rec.requiresUserAccess : undefined,
    total: num(rec.total),
    ok: num(rec.ok),
    applied: num(rec.applied),
    failed: num(rec.failed),
    skipped: num(rec.skipped),
  };
}

export function normalizeUserAccessImpact(
  raw: unknown,
  container?: unknown,
): NormalizedUserAccessImpact {
  const containerRecord = asRecord(container);
  const summaryRecord = asRecord(containerRecord?.summary);
  const rec =
    asRecord(raw) ||
    asRecord(summaryRecord?.userAccessImpact) ||
    asRecord(containerRecord?.userAccessImpact);
  const empty: NormalizedUserAccessImpact = {
    available: false,
    addedBusinessApis: [],
    removedBusinessApis: [],
    notes: [],
  };
  if (!rec) return empty;
  const added = toStringList(rec.addedBusinessApis ?? rec.addedApis ?? rec.businessApisAdded);
  const removed = toStringList(
    rec.removedBusinessApis ?? rec.removedApis ?? rec.businessApisRemoved,
  );
  const notes = [
    ...toStringList(rec.notes ?? rec.messages ?? rec.warnings),
    ...(typeof rec.note === 'string' && rec.note.trim() ? [rec.note.trim()] : []),
  ];
  const available =
    typeof rec.available === 'boolean'
      ? rec.available
      : added.length > 0 || removed.length > 0 || notes.length > 0;
  return {
    available,
    addedBusinessApis: added,
    removedBusinessApis: removed,
    notes,
  };
}

function normalizeBatchApplication(raw: unknown): NormalizedBatchApplication | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const appRecord = asRecord(rec.application);
  const applicationCode = String(
    rec.applicationCode ?? rec.code ?? rec.application_code ?? appRecord?.code ?? '',
  ).trim();
  const errors = asArray(rec.errors)
    .map(normalizeErrorEntry)
    .filter((item): item is NormalizedImportError => !!item);
  const items = asArray(rec.items)
    .map(normalizeItemEntry)
    .filter((item): item is NormalizedImportItem => !!item);
  const message = rec.message != null && String(rec.message).trim() ? String(rec.message) : undefined;
  if (!applicationCode && !errors.length && !message && rec.status == null) return null;
  return {
    applicationCode: applicationCode || '（未知应用）',
    applicationId:
      rec.applicationId != null
        ? String(rec.applicationId)
        : appRecord?.applicationId != null
          ? String(appRecord.applicationId)
          : undefined,
    status: normalizeBatchStatus(rec.status ?? rec.result),
    canApply: typeof rec.canApply === 'boolean' ? rec.canApply : undefined,
    summary: normalizeSummary(rec.summary),
    items,
    errors,
    message,
    userAccessImpact: normalizeUserAccessImpact(rec.userAccessImpact, rec),
  };
}

/** 归一化单应用 / 批量导入预览与导入结果（兼容不同字段别名） */
export function normalizeImportPreview(raw: unknown): NormalizedImportPreview {
  const rec = asRecord(raw) || {};
  const items = asArray(rec.items)
    .map(normalizeItemEntry)
    .filter((item): item is NormalizedImportItem => !!item);
  const errors = asArray(rec.errors)
    .map(normalizeErrorEntry)
    .filter((item): item is NormalizedImportError => !!item);
  const summary = normalizeSummary(rec.summary);
  const impact = normalizeUserAccessImpact(rec.userAccessImpact, rec);
  const rawApplications = asArray(rec.applications).length
    ? asArray(rec.applications)
    : asArray(rec.results);
  const applications = rawApplications
    .map(normalizeBatchApplication)
    .filter((item): item is NormalizedBatchApplication => !!item);
  const topCanApply =
    typeof rec.canApply === 'boolean' ? rec.canApply : summary?.canApply;
  const applied =
    typeof rec.applied === 'boolean' || typeof rec.applied === 'number'
      ? rec.applied
      : undefined;
  const failed = typeof rec.failed === 'number' ? rec.failed : undefined;

  return {
    summary,
    items,
    errors,
    impact,
    applications,
    canApply: topCanApply !== false,
    applied,
    failed,
  };
}

/** 批量预览时逐应用是否可应用 */
export function isBatchApplicationApplicable(app: NormalizedBatchApplication): boolean {
  if (app.canApply === false) return false;
  return !['invalid', 'forbidden', 'not_found', 'system', 'failed', 'skipped'].includes(app.status);
}

export function isBatchPreviewApplicable(preview: NormalizedImportPreview): boolean {
  if (preview.applications.length === 0) return preview.canApply;
  return preview.canApply && preview.applications.some(isBatchApplicationApplicable);
}

/* ------------------------------------------------------------------ */
/* 错误 / 文件 / 下载工具                                               */
/* ------------------------------------------------------------------ */

export function extractApiError(
  error: unknown,
  fallback: string,
): { message: string; data?: Record<string, unknown> } {
  const message = getApiErrorMessage(error, fallback) || fallback;
  const data = getApiResponseData(error);
  return { message, data };
}

/** 读取并解析导入文件（后端要求传 JSON 对象，而非 multipart） */
export async function readPermissionJsonFile(file: File): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new Error('读取文件失败，请重新选择文件');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('文件不是合法的 JSON，请选择由「导出」生成的权限文件');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('权限文件格式不正确：顶层必须是 JSON 对象');
  }
  return parsed as Record<string, unknown>;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function buildTimestamp(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

export function buildPermissionsExportFileName(
  applicationCode?: string,
  date: Date = new Date(),
): string {
  const safeCode = String(applicationCode || 'application').replace(/[^a-zA-Z0-9._-]+/g, '-');
  return `${safeCode}-permissions-${buildTimestamp(date)}.json`;
}

export function buildBatchPermissionsExportFileName(date: Date = new Date()): string {
  return `eadaf-application-permissions-batch-${buildTimestamp(date)}.json`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/**
 * 导出响应处理：正常附件直接下载；若后端返回 JSON 错误信封（或错误文件），抛出后端 message。
 * 返回解析后的导出文件对象（若可解析），便于提示 skipped 等信息。
 */
export async function savePermissionExportBlob(
  blob: Blob,
  options: { fallbackName: string; kindPrefix: string },
): Promise<Record<string, unknown> | null> {
  const isJsonType = (blob.type || '').toLowerCase().includes('json');
  if (!isJsonType) {
    // 少数部署把附件标成 octet-stream：小文件先探测是否为错误信封
    if (blob.size > 0 && blob.size <= 8192) {
      try {
        const text = await blob.text();
        const parsed = JSON.parse(text) as unknown;
        const rec = asRecord(parsed);
        if (
          rec &&
          typeof rec.code === 'number' &&
          rec.code >= 400 &&
          typeof rec.message === 'string' &&
          !rec.kind
        ) {
          throw new Error(rec.message);
        }
      } catch (error) {
        if (error instanceof Error && error.message && !/JSON|Unexpected/i.test(error.message)) {
          throw error;
        }
      }
    }
    triggerBlobDownload(blob, options.fallbackName);
    return null;
  }

  const text = await blob.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('导出失败：服务返回的不是合法的导出文件');
  }
  const rec = asRecord(parsed);
  const kind = typeof rec?.kind === 'string' ? rec.kind : '';
  const looksLikePermissionFile =
    kind.startsWith(options.kindPrefix) ||
    !!rec?.permissions ||
    (Array.isArray(rec?.applications) && typeof rec?.schemaVersion === 'number');
  if (!looksLikePermissionFile) {
    throw new Error(
      (typeof rec?.message === 'string' && rec.message) || '导出失败：服务返回异常响应',
    );
  }
  triggerBlobDownload(new Blob([text], { type: 'application/json' }), options.fallbackName);
  return rec || null;
}

/** 导出失败（blob 响应体）时解析后端 message */
export async function extractBlobErrorMessage(
  error: unknown,
  fallback = '请求失败',
): Promise<string> {
  const err = error as { response?: { data?: unknown; status?: number } } | undefined;
  const data = err?.response?.data;
  if (data instanceof Blob) {
    try {
      const text = await data.text();
      const parsed = JSON.parse(text) as { message?: string };
      if (parsed?.message) return parsed.message;
    } catch {
      // ignore
    }
  }
  return getApiErrorMessage(error, fallback) || fallback;
}

/** 导入预览/结果里的中文说明（便于统一展示） */
export function describeImportMode(mode: PermissionImportMode): string {
  return mode === 'replace'
    ? '替换全部（文件中未包含的现有权限将被移除）'
    : '合并（仅追加，不删除已有权限）';
}
