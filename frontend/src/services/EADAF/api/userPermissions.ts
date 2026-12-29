// 用户权限 v3 API（Issue #144）
// 契约见 docs/权限v3-实现契约.md §3：权限目录、批量开通来源、有效权限、当前用户有效权限。
/* eslint-disable */
import { request } from '@/utils/request';

/** 权限项类型（与后端 scope_type 对齐） */
export type ScopeType = 'MENU' | 'BUTTON' | 'PLATFORM_API' | 'BUSINESS_API';

/** 管理范围的应用权限上限还允许事件推送 scope */
export type CeilingScopeType = ScopeType | 'OUTBOUND_WEBHOOK';

/** 开通来源主体类型 */
export type SubjectType =
  | 'all_users'
  | 'role'
  | 'user'
  | 'department'
  | 'duty'
  | 'app_bound_org';

/** 权限项引用 */
export interface ScopeRef {
  scopeType: CeilingScopeType;
  scopeCode: string;
}

/**
 * 管理台能力的管理范围（仅 adminCapability 使用）。
 * 字段名与设计 5.1 对齐：appIds / appPermissionCeiling / orgIds / permissionCategories。
 * 缺省的键表示「全部」；空数组在提交前会被归一化为不传。
 */
export interface ManagementScope {
  appIds?: string[];
  appPermissionCeiling?: ScopeRef[];
  orgIds?: string[];
  /** 权限类别：scopeType（MENU/BUTTON/PLATFORM_API/BUSINESS_API）或业务域字符串 */
  permissionCategories?: string[];
  [key: string]: unknown;
}

/** catalog.grantSummary（后端汇总；前端在缺失时也能从 grants 自行推导） */
export interface GrantSummary {
  allUsers?: boolean;
  roleCount?: number;
  userCount?: number;
  departmentCount?: number;
  dutyCount?: number;
  appBoundOrg?: boolean;
  total?: number;
  text?: string;
}

/** 开通 / 收回来源输入 */
export interface SourceInput {
  subjectType: SubjectType;
  subjectId?: string;
  includeDescendants?: boolean;
  managementScope?: ManagementScope;
}

/** 权限项当前已开通来源（catalog.grants 元素） */
export interface GrantEntry {
  subjectType: SubjectType;
  subjectId?: string;
  subjectName?: string;
  includeDescendants?: boolean;
  managementScope?: ManagementScope | null;
}

/** 权限目录项（catalog items 元素） */
export interface ScopeCatalogItem {
  scopeType: ScopeType;
  scopeCode: string;
  name: string;
  description?: string;
  domain?: string;
  status?: string;
  permissionId?: string;
  adminCapability?: boolean;
  appGrantable?: boolean;
  dependencies?: ScopeRef[];
  grants?: GrantEntry[];
  grantSummary?: GrantSummary | string | null;
}

/** 业务 API 分域汇总（多级懒加载第一、二层） */
export interface BusinessApiGroupDomain {
  domain: string;
  apiCount: number;
  grantedApiCount: number;
}

/** 业务 API 平台前缀分组 */
export interface BusinessApiGroup {
  prefix: string;
  apiCount: number;
  domainCount: number;
  grantedApiCount: number;
  grantedDomainCount: number;
  domains: BusinessApiGroupDomain[];
}

/** GET /user-permissions/catalog/business-groups 返回 data */
export interface BusinessApiGroupsData {
  groups: BusinessApiGroup[];
  totalApis: number;
  totalDomains: number;
}

/** GET /user-permissions/catalog 返回 data（分页时携带 total/page/pageSize） */
export interface CatalogResponseData {
  items?: ScopeCatalogItem[];
  total?: number;
  page?: number;
  pageSize?: number;
}

/** GET /auth/me/permissions */
export interface EffectivePermissions {
  superAdmin: boolean;
  codes: string[];
  menuCodes: string[];
  actionCodes: string[];
  platformApiCodes: string[];
  businessApiCodes: string[];
}

/** 有效权限来源 */
export interface EffectiveSource {
  subjectType: SubjectType | string;
  subjectId?: string;
  subjectName?: string;
  includeDescendants?: boolean;
  managementScope?: ManagementScope | null;
  via?:
    | 'direct'
    | 'dependency'
    | 'role'
    | 'department'
    | 'duty'
    | 'all_users'
    | 'app_bound_org'
    | string;
  viaScope?: ScopeRef | null;
}

/** 有效权限项 */
export interface EffectiveItem {
  scopeType: ScopeType;
  scopeCode: string;
  name?: string;
  domain?: string;
  direct?: boolean;
  conditional?: boolean;
  sources?: EffectiveSource[];
}

/** GET /user-permissions/effective 返回 data */
export interface UserPermissionEffective {
  subjectType: 'role' | 'user' | string;
  subjectId: string;
  subjectName?: string;
  superAdmin?: boolean;
  items: EffectiveItem[];
}

/** 批量开通 / 收回请求项 */
export interface BatchGrantItem {
  scopeType: ScopeType;
  scopeCode: string;
  add?: SourceInput[];
  remove?: SourceInput[];
}

export interface BatchGrantResponseData {
  applied?: number;
  items?: Array<{
    scopeType?: ScopeType | string;
    scopeCode?: string;
    added?: number;
    removed?: number;
    skipped?: unknown[];
    [key: string]: unknown;
  }>;
}

interface ApiEnvelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

/** 未被权限接口填充时的 fail-closed 结果（受限菜单隐藏、按钮不可用） */
export const EMPTY_EFFECTIVE_PERMISSIONS: EffectivePermissions = Object.freeze({
  superAdmin: false,
  codes: [],
  menuCodes: [],
  actionCodes: [],
  platformApiCodes: [],
  businessApiCodes: [],
});

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item : item == null ? '' : String(item)))
    .filter(Boolean);
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values));
}

function parseManagementScope(raw: unknown): ManagementScope | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as ManagementScope)
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as ManagementScope;
  }
  return undefined;
}

function normalizeScopeRef(raw: unknown): ScopeRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const scopeType = String(obj.scopeType ?? obj.scope_type ?? '') as CeilingScopeType;
  const scopeCode = String(obj.scopeCode ?? obj.scope_code ?? '');
  if (!scopeType || !scopeCode) return undefined;
  return { scopeType, scopeCode };
}

/** 归一化 grant 元素，兼容数据库返回 null / 空字符串 */
export function normalizeGrantEntry(raw: unknown): GrantEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const subjectType = String(obj.subjectType ?? obj.subject_type ?? '') as SubjectType;
  if (!subjectType) return undefined;
  return {
    subjectType,
    subjectId:
      obj.subjectId != null || obj.subject_id != null
        ? String(obj.subjectId ?? obj.subject_id)
        : '',
    subjectName:
      obj.subjectName != null || obj.subject_name != null
        ? String(obj.subjectName ?? obj.subject_name)
        : undefined,
    includeDescendants: Boolean(obj.includeDescendants ?? obj.include_descendants),
    managementScope: parseManagementScope(obj.managementScope ?? obj.management_scope) ?? null,
  };
}

/** 归一化 catalog item */
export function normalizeCatalogItem(raw: unknown): ScopeCatalogItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const scopeType = String(obj.scopeType ?? obj.scope_type ?? '') as ScopeType;
  const scopeCode = String(obj.scopeCode ?? obj.scope_code ?? '');
  if (!scopeType || !scopeCode) return undefined;
  const dependencies = Array.isArray(obj.dependencies)
    ? obj.dependencies.map(normalizeScopeRef).filter((d): d is ScopeRef => Boolean(d))
    : [];
  const grants = Array.isArray(obj.grants)
    ? obj.grants.map(normalizeGrantEntry).filter((g): g is GrantEntry => Boolean(g))
    : [];
  return {
    scopeType,
    scopeCode,
    name: String(obj.name ?? obj.description ?? scopeCode),
    description: obj.description == null ? undefined : String(obj.description),
    domain: obj.domain == null ? undefined : String(obj.domain),
    status: obj.status == null ? undefined : String(obj.status),
    permissionId:
      obj.permissionId == null && obj.permission_id == null
        ? undefined
        : String(obj.permissionId ?? obj.permission_id),
    adminCapability: Boolean(obj.adminCapability ?? obj.admin_capability),
    appGrantable: obj.appGrantable === undefined && obj.app_grantable === undefined
      ? true
      : Boolean(obj.appGrantable ?? obj.app_grantable),
    dependencies,
    grants,
    grantSummary:
      (obj.grantSummary ?? obj.grant_summary) as ScopeCatalogItem['grantSummary'],
  };
}

/** 归一化 catalog 响应（items 可以直接是数组或 { items }） */
export function normalizeCatalogItems(raw: unknown): ScopeCatalogItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? ((raw as { items: unknown[] }).items)
      : [];
  return list.map(normalizeCatalogItem).filter((item): item is ScopeCatalogItem => Boolean(item));
}

/** 归一化当前用户有效权限；数组字段缺失时按空数组处理，绝不补全为全部权限 */
export function normalizeEffectivePermissions(raw: unknown): EffectivePermissions {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const menuCodes = asStringArray(obj.menuCodes ?? obj.menu_codes);
  const actionCodes = asStringArray(obj.actionCodes ?? obj.action_codes);
  const platformApiCodes = asStringArray(obj.platformApiCodes ?? obj.platform_api_codes);
  const businessApiCodes = asStringArray(obj.businessApiCodes ?? obj.business_api_codes);
  const rawCodes = asStringArray(obj.codes ?? obj.permissionCodes);
  const codes = rawCodes.length
    ? uniqueStrings(rawCodes)
    : uniqueStrings([...menuCodes, ...actionCodes, ...platformApiCodes, ...businessApiCodes]);
  return {
    superAdmin: Boolean(obj.superAdmin ?? obj.super_admin),
    codes,
    menuCodes,
    actionCodes,
    platformApiCodes,
    businessApiCodes,
  };
}

/** 当前登录用户的有效权限 GET /api/v1/auth/me/permissions */
export async function getMyPermissions(options?: { [key: string]: any }) {
  return request<ApiEnvelope<EffectivePermissions>>('/api/v1/auth/me/permissions', {
    method: 'GET',
    ...(options || {}),
  });
}

/**
 * 权限目录 GET /api/v1/user-permissions/catalog?types=...
 * - domain：仅 BUSINESS_API，按业务域精确过滤（展开域时加载）
 * - search：名称 / 编码 / 描述 / 域子串搜索
 * - scopeCode：精确查找单个权限项（应用权限弹窗跳转定位）
 * - page / pageSize：分页（搜索结果）
 */
export async function getUserPermissionCatalog(
  params: {
    types?: ScopeType[] | string;
    domain?: string;
    search?: string;
    scopeCode?: string;
    page?: number;
    pageSize?: number;
  } = {},
  options?: { [key: string]: any },
) {
  const types = Array.isArray(params.types) ? params.types.join(',') : params.types;
  const query: Record<string, string | number> = {};
  if (types) query.types = types;
  if (params.domain) query.domain = params.domain;
  if (params.search) query.search = params.search;
  if (params.scopeCode) query.scopeCode = params.scopeCode;
  if (typeof params.page === 'number') query.page = params.page;
  if (typeof params.pageSize === 'number') query.pageSize = params.pageSize;
  return request<ApiEnvelope<CatalogResponseData>>(
    '/api/v1/user-permissions/catalog',
    {
      method: 'GET',
      ...(Object.keys(query).length ? { params: query } : {}),
      ...(options || {}),
    },
  );
}

/** 业务 API 分组汇总（前缀 → 域 的数量与已开通数） GET /api/v1/user-permissions/catalog/business-groups */
export async function getUserPermissionBusinessGroups(
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<BusinessApiGroupsData>>(
    '/api/v1/user-permissions/catalog/business-groups',
    {
      method: 'GET',
      ...(options || {}),
    },
  );
}

/** 批量增量开通 / 收回 POST /api/v1/user-permissions/grants/batch */
export async function postUserPermissionGrantsBatch(
  body: { items: BatchGrantItem[] },
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<BatchGrantResponseData>>(
    '/api/v1/user-permissions/grants/batch',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: body,
      ...(options || {}),
    },
  );
}

/** 查看角色 / 用户有效权限 GET /api/v1/user-permissions/effective?userId=|roleId= */
export async function getUserPermissionEffective(
  params: { userId?: string; roleId?: string },
  options?: { [key: string]: any },
) {
  const query: Record<string, string> = {};
  if (params.userId) query.userId = params.userId;
  if (params.roleId) query.roleId = params.roleId;
  return request<ApiEnvelope<UserPermissionEffective>>('/api/v1/user-permissions/effective', {
    method: 'GET',
    params: query,
    ...(options || {}),
  });
}
