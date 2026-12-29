// @ts-ignore
import { request } from '@/utils/request';

/**
 * 应用权限（权限 v3）与组织范围接口。
 *
 * 契约见 docs/权限v3-实现契约.md §4：
 * - 应用权限唯一事实源为 `application_permissions`（BUSINESS_API / PLATFORM_API / OUTBOUND_WEBHOOK）
 * - 应用 Token 能力与用户权限分开；本文件只负责应用身份（App Token）的权限与组织范围
 * - 旧字段 `api_data_scope` / `builtin_api_scope` / `outbound_webhook_scope` 的同步由后端保存时维护
 */

const APPLICATIONS_BASE = '/api/v1/applications';

/** 应用权限作用域类型（与后端 application_permissions.scope_type 一致） */
export type ApplicationPermissionScopeType = 'BUSINESS_API' | 'PLATFORM_API' | 'OUTBOUND_WEBHOOK';

/** 导出文件 kind（单应用 / 批量） */
export const APPLICATION_PERMISSION_EXPORT_KIND = 'eadaf.application-permissions';
export const APPLICATION_PERMISSION_BATCH_EXPORT_KIND = 'eadaf.application-permissions.batch';

export interface ApiEnvelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

export interface ApplicationPermissionItem {
  scopeType: ApplicationPermissionScopeType | string;
  scopeCode: string;
  legacyExempt?: boolean;
  label?: string;
  appGrantable?: boolean;
}

/** 应用权限导入 / 保存后对 SSO 用户业务 API 可调用范围的影响（随应用组织范围来源） */
export interface UserAccessImpact {
  available?: boolean;
  addedBusinessApis?: string[];
  removedBusinessApis?: string[];
  notes?: string[];
}

/** 应用权限弹窗可勾选清单（由后端随 GET permissions 下发，避免非超管访问 admin 清单接口被门禁拦住） */
export interface ApplicationPermissionCatalog {
  businessApis?: Array<{ code?: string; name?: string; status?: string; [key: string]: unknown }>;
  platformApis?: Array<{
    code?: string;
    label?: string;
    name?: string;
    domain?: string;
    appGrantable?: boolean;
    adminCapability?: boolean;
    [key: string]: unknown;
  }>;
  outboundWebhooks?: Array<{ code?: string; name?: string; status?: string; [key: string]: unknown }>;
}

/** GET /applications/:id/permissions 的 data */
export interface ApplicationPermissionsData {
  application?: {
    applicationId?: string;
    code?: string;
    name?: string;
    status?: string;
    api_enabled?: boolean;
  };
  items?: ApplicationPermissionItem[];
  businessApis?: string[];
  platformApis?: string[];
  outboundWebhooks?: string[];
  legacyExempt?: Array<{ scopeType?: string; scopeCode?: string }>;
  /** 可勾选清单（优先用它建树；缺失时才回退旧接口） */
  catalog?: ApplicationPermissionCatalog;
  readOnly?: boolean;
  isSystemApplication?: boolean;
  diff?: ApplicationPermissionDiff | null;
  userAccessImpact?: UserAccessImpact | null;
  [key: string]: unknown;
}

export interface ApplicationPermissionDiff {
  added?: unknown[];
  removed?: unknown[];
  unchanged?: number;
}

/** PUT /applications/:id/permissions 的 body（items 为最稳的写法） */
export interface PutApplicationPermissionsBody {
  items: Array<{ scopeType: string; scopeCode: string }>;
  replace?: boolean;
}

export async function getApplicationPermissions(
  applicationId: string,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<ApplicationPermissionsData>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/permissions`,
    {
      method: 'GET',
      ...(options || {}),
    },
  );
}

export async function putApplicationPermissions(
  applicationId: string,
  body: PutApplicationPermissionsBody,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<ApplicationPermissionsData>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/permissions`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      data: body,
      ...(options || {}),
    },
  );
}

/* ------------------------------------------------------------------ */
/* 导入 / 导出（单应用）                                                */
/* ------------------------------------------------------------------ */

export type PermissionImportMode = 'merge' | 'replace';

export interface PermissionDiffItemRaw {
  scopeType?: string;
  scopeCode?: string;
  code?: string;
  label?: string;
  name?: string;
  action?: string;
  status?: string;
  legacyExempt?: boolean;
  reason?: string;
  message?: string;
  [key: string]: unknown;
}

export interface PermissionImportErrorRaw {
  scopeType?: string;
  scopeCode?: string;
  code?: string;
  message?: string;
  reason?: string;
  [key: string]: unknown;
}

export interface PermissionImportSummaryRaw {
  added?: number;
  existing?: number;
  existed?: number;
  removed?: number;
  invalid?: number;
  forbidden?: number;
  totalIncoming?: number;
  canApply?: boolean;
  mode?: string;
  requiresUserAccess?: boolean;
  userAccessImpact?: UserAccessImpact;
  [key: string]: unknown;
}

export interface BatchPermissionApplicationRaw {
  applicationCode?: string;
  applicationId?: string;
  code?: string;
  status?: string;
  canApply?: boolean;
  summary?: PermissionImportSummaryRaw;
  items?: PermissionDiffItemRaw[];
  errors?: Array<PermissionImportErrorRaw | string>;
  message?: string;
  [key: string]: unknown;
}

export interface PermissionImportPreviewRaw {
  summary?: PermissionImportSummaryRaw;
  items?: PermissionDiffItemRaw[];
  errors?: Array<PermissionImportErrorRaw | string>;
  userAccessImpact?: UserAccessImpact;
  applications?: BatchPermissionApplicationRaw[];
  results?: BatchPermissionApplicationRaw[];
  canApply?: boolean;
  [key: string]: unknown;
}

export interface PermissionImportResultRaw extends PermissionImportPreviewRaw {
  applied?: boolean | number;
  failed?: number;
  mode?: string;
  diff?: { added?: unknown[]; removed?: unknown[] } | null;
  application?: { applicationId?: string; code?: string; name?: string };
}

/** 导出附件（JSON 文件）。失败时后端返回 JSON 错误信封，调用方负责解析 blob。 */
export async function getApplicationPermissionsExportBlob(
  applicationId: string,
  options?: { [key: string]: any },
): Promise<Blob> {
  return request<Blob>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/permissions/export`,
    {
      method: 'GET',
      responseType: 'blob',
      skipErrorHandler: true,
      timeout: 120000,
      ...(options || {}),
    },
  );
}

export async function postApplicationPermissionsImportPreview(
  applicationId: string,
  file: Record<string, unknown>,
  mode: PermissionImportMode,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<PermissionImportPreviewRaw>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/permissions/import/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { file, mode },
      ...(options || {}),
    },
  );
}

export async function postApplicationPermissionsImport(
  applicationId: string,
  file: Record<string, unknown>,
  mode: PermissionImportMode,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<PermissionImportResultRaw>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/permissions/import`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { file, mode },
      ...(options || {}),
    },
  );
}

/* ------------------------------------------------------------------ */
/* 批量导入 / 导出                                                      */
/* ------------------------------------------------------------------ */

/** 批量导出：body `{applicationIds}`；返回附件 JSON（kind: eadaf.application-permissions.batch） */
export async function postApplicationsPermissionsExportBlob(
  applicationIds: string[],
  options?: { [key: string]: any },
): Promise<Blob> {
  return request<Blob>(`${APPLICATIONS_BASE}/permissions/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    data: { applicationIds },
    responseType: 'blob',
    skipErrorHandler: true,
    timeout: 120000,
    ...(options || {}),
  });
}

export async function postApplicationsPermissionsImportPreview(
  file: Record<string, unknown>,
  mode: PermissionImportMode,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<PermissionImportPreviewRaw>>(
    `${APPLICATIONS_BASE}/permissions/import/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { file, mode },
      ...(options || {}),
    },
  );
}

export async function postApplicationsPermissionsImport(
  file: Record<string, unknown>,
  mode: PermissionImportMode,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<PermissionImportResultRaw>>(
    `${APPLICATIONS_BASE}/permissions/import`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { file, mode },
      ...(options || {}),
    },
  );
}

/* ------------------------------------------------------------------ */
/* 组织范围                                                            */
/* ------------------------------------------------------------------ */

export interface ApplicationOrganizationItem {
  department_id: string;
  name?: string;
  parent_id?: string | null;
  parent_name?: string | null;
  status?: string;
  is_temporary?: boolean;
  expires_at?: string | null;
  effectiveCount?: number;
  include_descendants?: boolean;
  effective_status?: string;
  unavailable_reason?: string;
  description?: string;
  [key: string]: unknown;
}

export interface ApplicationOrganizationsData {
  items?: ApplicationOrganizationItem[];
  total?: number;
  removed?: boolean;
  [key: string]: unknown;
}

export async function getApplicationOrganizations(
  applicationId: string,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<ApplicationOrganizationsData>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/organizations`,
    {
      method: 'GET',
      ...(options || {}),
    },
  );
}

export async function postApplicationOrganizations(
  applicationId: string,
  departmentIds: string[],
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<ApplicationOrganizationsData>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/organizations`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { department_ids: departmentIds },
      ...(options || {}),
    },
  );
}

export async function deleteApplicationOrganization(
  applicationId: string,
  departmentId: string,
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<ApplicationOrganizationsData>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/organizations/${encodeURIComponent(departmentId)}`,
    {
      method: 'DELETE',
      ...(options || {}),
    },
  );
}

export async function postApplicationOrganizationCreate(
  applicationId: string,
  body: { name: string; parent_id?: string; description?: string },
  options?: { [key: string]: any },
) {
  return request<ApiEnvelope<ApplicationOrganizationItem | { department?: ApplicationOrganizationItem }>>(
    `${APPLICATIONS_BASE}/${encodeURIComponent(applicationId)}/organizations/create`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: body,
      ...(options || {}),
    },
  );
}
