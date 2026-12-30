import type {
  BusinessApiGroup,
  ScopeCatalogItem,
} from '@/services/EADAF/api/userPermissions';
import { isCatalogActive } from '../utils/grants';

/** 业务 API 叶子行（可勾选、可开通） */
export type BusinessApiLeaf = ScopeCatalogItem & {
  key: string;
  rowType: 'api';
  children?: undefined;
};

/** 平台前缀分组行（第一级，展开显示业务域） */
export interface BusinessPrefixRow {
  key: string;
  rowType: 'prefix';
  prefix: string;
  name: string;
  apiCount: number;
  domainCount: number;
  grantedApiCount: number;
  grantedDomainCount: number;
  children: BusinessDomainRow[];
}

/** 业务域分组行（第二级，展开时才加载该域 API） */
export interface BusinessDomainRow {
  key: string;
  rowType: 'domain';
  prefix: string;
  domain: string;
  name: string;
  apiCount: number;
  grantedApiCount: number;
  loaded: boolean;
  loading: boolean;
  failed: boolean;
  children: BusinessApiLeaf[];
}

export type BusinessTreeRow = BusinessApiLeaf | BusinessPrefixRow | BusinessDomainRow;

export function toBusinessApiLeaf(item: ScopeCatalogItem): BusinessApiLeaf {
  return {
    ...item,
    key: `${item.scopeType}:${item.scopeCode}`,
    rowType: 'api',
  };
}

export function isBusinessApiLeaf(row: BusinessTreeRow): row is BusinessApiLeaf {
  return row.rowType === 'api';
}

/** 勾选上下文：由 selectedRowKeys 对应的叶子项汇总而来（兼容搜索结果中已选、但域尚未加载的叶子） */
export interface BusinessSelectionContext {
  selectedLeafKeys: Set<string>;
  selectedLeafDomains: Map<string, number>;
  selectedLeafPrefixes: Map<string, number>;
}

/** 分组行三态勾选展示 */
export interface BusinessGroupSelectionState {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
}

/** 叶子所属的平台前缀 / 业务域（优先使用后端 domain，缺失时从 scopeCode 推导） */
export function resolveBusinessLeafScope(
  leaf: Pick<BusinessApiLeaf, 'domain' | 'scopeCode'>,
): { prefix: string; domain: string } {
  let domain = String(leaf.domain || '').trim();
  if (!domain) {
    const code = String(leaf.scopeCode || '').trim();
    const colonIndex = code.lastIndexOf(':');
    domain = colonIndex > 0 ? code.slice(0, colonIndex) : code;
  }
  return getBusinessScopePath(domain);
}

export function buildBusinessSelectionContext(
  selectedLeaves: BusinessApiLeaf[],
): BusinessSelectionContext {
  const selectedLeafKeys = new Set<string>();
  const selectedLeafDomains = new Map<string, number>();
  const selectedLeafPrefixes = new Map<string, number>();
  selectedLeaves.forEach((leaf) => {
    selectedLeafKeys.add(String(leaf.key));
    const { prefix, domain } = resolveBusinessLeafScope(leaf);
    selectedLeafDomains.set(domain, (selectedLeafDomains.get(domain) || 0) + 1);
    selectedLeafPrefixes.set(prefix, (selectedLeafPrefixes.get(prefix) || 0) + 1);
  });
  return { selectedLeafKeys, selectedLeafDomains, selectedLeafPrefixes };
}

/**
 * 分组行三态勾选：
 * - 域已加载（前缀下所有域都已加载）且全部启用 API 已选 → checked；
 * - 有任何下级已选（含搜索结果里已选、但域尚未加载的叶子）→ indeterminate；
 * - 已加载但该分组下没有启用 API → disabled（无勾选目标）；
 * - 未加载的域 / 前缀仍可点击，点击时再懒加载其 API 并全选。
 */
export function getBusinessGroupSelectionState(
  row: BusinessTreeRow,
  context: BusinessSelectionContext,
): BusinessGroupSelectionState {
  if (isBusinessApiLeaf(row)) {
    return {
      checked: context.selectedLeafKeys.has(String(row.key)),
      indeterminate: false,
      disabled: false,
    };
  }
  if (row.rowType === 'domain') {
    const children = row.children || [];
    const activeKeys = children.filter(isCatalogActive).map((leaf) => String(leaf.key));
    const selectedActive = activeKeys.filter((key) => context.selectedLeafKeys.has(key)).length;
    const selectedKnown = context.selectedLeafDomains.get(row.domain) || 0;
    const checked = row.loaded && activeKeys.length > 0 && selectedActive === activeKeys.length;
    return {
      checked,
      indeterminate: !checked && (selectedActive > 0 || selectedKnown > 0),
      disabled: row.loaded && activeKeys.length === 0,
    };
  }
  const domains = row.children || [];
  const allDomainsLoaded = domains.length > 0 && domains.every((domain) => domain.loaded);
  const activeKeys = domains.flatMap((domain) =>
    (domain.children || []).filter(isCatalogActive).map((leaf) => String(leaf.key)),
  );
  const selectedActive = activeKeys.filter((key) => context.selectedLeafKeys.has(key)).length;
  const selectedKnown = context.selectedLeafPrefixes.get(row.prefix) || 0;
  const checked = allDomainsLoaded && activeKeys.length > 0 && selectedActive === activeKeys.length;
  return {
    checked,
    indeterminate: !checked && (selectedActive > 0 || selectedKnown > 0),
    disabled: allDomainsLoaded && activeKeys.length === 0,
  };
}

/** 从业务域计算平台前缀；无冒号时前缀与域同名（直接作为顶层域展示） */
export function getBusinessScopePath(domain?: string): { prefix: string; domain: string } {
  const resolvedDomain = domain || 'business_api';
  const colonIndex = resolvedDomain.indexOf(':');
  const prefix = colonIndex > 0 ? resolvedDomain.slice(0, colonIndex) : resolvedDomain;
  return { prefix, domain: resolvedDomain };
}

/**
 * 组装「前缀 → 域 → API」树：
 * - 前缀行始终带业务域 children，可直接展开；
 * - 业务域行初始 children 为空数组，让表格展示展开图标；展开后由界面加载并填入 API；
 * - 已加载的域保留 children（缓存），折叠不会丢数据。
 */
export function buildBusinessTreeRows(
  groups: BusinessApiGroup[],
  loadedDomains: Map<string, BusinessApiLeaf[]>,
  loadingDomains: Set<string>,
  failedDomains: Set<string>,
): BusinessTreeRow[] {
  const rows: BusinessTreeRow[] = [];
  groups.forEach((group) => {
    const domainRows = group.domains.map<BusinessDomainRow>((domain) => {
      const loadedItems = loadedDomains.get(domain.domain);
      return {
        key: `domain:${domain.domain}`,
        rowType: 'domain',
        prefix: group.prefix,
        domain: domain.domain,
        name: domain.domain,
        apiCount: domain.apiCount,
        grantedApiCount: domain.grantedApiCount,
        loaded: Boolean(loadedItems),
        loading: loadingDomains.has(domain.domain),
        failed: failedDomains.has(domain.domain),
        children: loadedItems || [],
      };
    });

    // 没有前缀层级的业务域（scope_code 不含冒号）：直接作为顶层域行
    if (group.domains.length === 1 && group.domains[0].domain === group.prefix) {
      rows.push(domainRows[0]);
      return;
    }

    rows.push({
      key: `prefix:${group.prefix}`,
      rowType: 'prefix',
      prefix: group.prefix,
      name: group.prefix,
      apiCount: group.apiCount,
      domainCount: group.domainCount,
      grantedApiCount: group.grantedApiCount,
      grantedDomainCount: group.grantedDomainCount,
      children: domainRows,
    });
  });
  return rows;
}
