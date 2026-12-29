import type {
  BusinessApiGroup,
  ScopeCatalogItem,
} from '@/services/EADAF/api/userPermissions';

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
