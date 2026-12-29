import type {
  BatchGrantItem,
  GrantEntry,
  GrantSummary,
  ManagementScope,
  ScopeCatalogItem,
  ScopeRef,
  ScopeType,
  SourceInput,
  SubjectType,
} from '@/services/EADAF/api/userPermissions';

export const SCOPE_TYPE_ORDER: ScopeType[] = ['MENU', 'BUTTON', 'PLATFORM_API', 'BUSINESS_API'];

export const SCOPE_TYPE_LABELS: Record<string, string> = {
  MENU: '菜单权限',
  BUTTON: '操作权限',
  PLATFORM_API: '平台接口权限',
  BUSINESS_API: '业务 API 权限',
};

export const SCOPE_TYPE_SHORT_LABELS: Record<string, string> = {
  MENU: '菜单',
  BUTTON: '操作',
  PLATFORM_API: '平台接口',
  BUSINESS_API: '业务 API',
  OUTBOUND_WEBHOOK: '事件推送',
};

export const SCOPE_TYPE_COLORS: Record<string, string> = {
  MENU: 'blue',
  BUTTON: 'purple',
  PLATFORM_API: 'cyan',
  BUSINESS_API: 'orange',
  OUTBOUND_WEBHOOK: 'magenta',
};

export const SUBJECT_TYPE_LABELS: Record<SubjectType, string> = {
  all_users: '全部登录用户',
  role: '角色',
  user: '用户',
  department: '组织',
  duty: '三员职责',
  app_bound_org: '随应用组织范围',
};

export const SUBJECT_TYPE_COLORS: Record<SubjectType, string> = {
  all_users: 'green',
  role: 'purple',
  user: 'blue',
  department: 'geekblue',
  duty: 'gold',
  app_bound_org: 'orange',
};

export const DUTY_LABELS: Record<string, string> = {
  system_admin: '系统管理员',
  security_admin: '安全保密管理员',
  auditor: '审计员',
};

export const DUTY_OPTIONS = [
  { label: '系统管理员', value: 'system_admin' },
  { label: '安全保密管理员', value: 'security_admin' },
  { label: '审计员', value: 'auditor' },
];

export const PERMISSION_CATEGORY_OPTIONS: Array<{ label: string; value: ScopeType }> = [
  { label: '菜单权限', value: 'MENU' },
  { label: '操作权限', value: 'BUTTON' },
  { label: '平台接口权限', value: 'PLATFORM_API' },
  { label: '业务 API 权限', value: 'BUSINESS_API' },
];

export function isScopeType(value: unknown): value is ScopeType {
  return typeof value === 'string' && (SCOPE_TYPE_ORDER as string[]).includes(value);
}

const CEILING_SCOPE_TYPES = [...SCOPE_TYPE_ORDER, 'OUTBOUND_WEBHOOK'];

export function isCeilingScopeType(value: unknown): value is ScopeRef['scopeType'] {
  return typeof value === 'string' && CEILING_SCOPE_TYPES.includes(value);
}

/**
 * 权限项是否可开通 / 启用。
 * 兼容不同来源的状态值：菜单/操作为 ACTIVE/DISABLED；
 * 业务 API 底层可能是 published/draft/disabled；统一按不区分大小写判断，
 * 空状态视为启用（平台接口定义默认没有 status 字段）。
 */
export function isCatalogActive(
  item?: { status?: string | null; scopeType?: ScopeType | string } | null,
): boolean {
  if (!item) return false;
  const status = String(item.status || '').trim().toLowerCase();
  if (!status) return true;
  return ['active', 'enabled', 'published'].includes(status);
}

/** 权限项状态文案（宽容识别业务 API 的 published/draft/disabled） */
export function catalogStatusLabel(status?: string | null): string {
  const value = String(status || '').trim().toLowerCase();
  if (!value) return '启用';
  if (['active', 'enabled'].includes(value)) return '启用';
  if (value === 'published') return '已发布';
  if (value === 'draft') return '草稿';
  if (value === 'disabled') return '已停用';
  if (value === 'archived') return '已归档';
  return status || '未知';
}

export function catalogStatusColor(status?: string | null): string {
  const value = String(status || '').trim().toLowerCase();
  if (!value || ['active', 'enabled', 'published'].includes(value)) return 'green';
  if (value === 'draft') return 'gold';
  return 'red';
}

/** 将 scopeRef 编码为 Select 值（scopeCode 可包含冒号，按第一个冒号拆分） */
export function encodeScopeRef(ref: ScopeRef): string {
  return `${ref.scopeType}:${ref.scopeCode}`;
}

export function decodeScopeRef(value: string): ScopeRef | undefined {
  const index = String(value).indexOf(':');
  if (index <= 0) return undefined;
  const scopeType = value.slice(0, index);
  const scopeCode = value.slice(index + 1);
  if (!isCeilingScopeType(scopeType) || !scopeCode) return undefined;
  return { scopeType, scopeCode };
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter((v) => typeof v === 'string' && v.length > 0)));
}

function normalizeScopeRefList(list: unknown): ScopeRef[] {
  if (!Array.isArray(list)) return [];
  const map = new Map<string, ScopeRef>();
  list.forEach((item) => {
    if (typeof item === 'string') {
      const parsed = decodeScopeRef(item);
      if (parsed) map.set(encodeScopeRef(parsed), parsed);
      return;
    }
    if (!item || typeof item !== 'object') return;
    const obj = item as Record<string, unknown>;
    const scopeType = String(obj.scopeType ?? obj.scope_type ?? '');
    const scopeCode = String(obj.scopeCode ?? obj.scope_code ?? '');
    if (!isCeilingScopeType(scopeType) || !scopeCode) return;
    const ref: ScopeRef = { scopeType, scopeCode };
    map.set(encodeScopeRef(ref), ref);
  });
  return Array.from(map.values()).sort((a, b) =>
    `${a.scopeType}:${a.scopeCode}`.localeCompare(`${b.scopeType}:${b.scopeCode}`),
  );
}

/**
 * 归一化管理范围：保留显式空数组（空数组 = 显式空范围），去掉 undefined/null/空串；
 * `{}` 归一化为 undefined（等同全部）。
 */
export function normalizeManagementScope(
  scope?: ManagementScope | null,
): ManagementScope | undefined {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return undefined;
  const out: Record<string, unknown> = {};
  Object.entries(scope).forEach(([key, raw]) => {
    if (raw === undefined || raw === null || raw === '') return;
    if (Array.isArray(raw)) {
      if (key === 'appPermissionCeiling') {
        out[key] = normalizeScopeRefList(raw);
      } else if (key === 'appIds' || key === 'orgIds') {
        out[key] = uniqueStrings(raw.map((v) => String(v))).sort();
      } else if (key === 'permissionCategories') {
        out[key] = uniqueStrings(raw.map((v) => String(v))).sort();
      } else {
        out[key] = raw;
      }
      return;
    }
    if (typeof raw === 'object') {
      const cleaned = normalizeManagementScope(raw as ManagementScope);
      if (cleaned) out[key] = cleaned;
      return;
    }
    out[key] = raw;
  });
  return Object.keys(out).length ? (out as ManagementScope) : undefined;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(',')}}`;
}

/** 管理范围比较键（规范化 JSON；undefined/null/{} 都为空串） */
export function canonicalManagementScope(scope?: ManagementScope | null): string {
  const normalized = normalizeManagementScope(scope);
  return normalized ? stableStringify(normalized) : '';
}

/** 来源比较键：同一主体 + includeDescendants + 管理范围 */
export function sourceKey(source: {
  subjectType: SubjectType | string;
  subjectId?: string;
  includeDescendants?: boolean;
  managementScope?: ManagementScope | null;
}): string {
  const subjectType = String(source.subjectType);
  const subjectId =
    subjectType === 'all_users' || subjectType === 'app_bound_org'
      ? ''
      : String(source.subjectId || '');
  const includeDescendants = subjectType === 'department' && source.includeDescendants ? '1' : '0';
  return [subjectType, subjectId, includeDescendants, canonicalManagementScope(source.managementScope)].join('|');
}

/** 主体键（忽略管理范围）：同一主体 + includeDescendants */
export function subjectGroupKey(source: {
  subjectType: SubjectType | string;
  subjectId?: string;
  includeDescendants?: boolean;
}): string {
  const subjectType = String(source.subjectType);
  const subjectId =
    subjectType === 'all_users' || subjectType === 'app_bound_org'
      ? ''
      : String(source.subjectId || '');
  const includeDescendants = subjectType === 'department' && source.includeDescendants ? '1' : '0';
  return [subjectType, subjectId, includeDescendants].join('|');
}

/** GrantEntry -> SourceInput（保留管理范围，供精确 remove/比较） */
export function grantToSourceInput(grant: GrantEntry): SourceInput {
  const subjectType = String(grant.subjectType) as SubjectType;
  const subjectId =
    subjectType === 'all_users' || subjectType === 'app_bound_org'
      ? ''
      : String(grant.subjectId || '');
  const scope = normalizeManagementScope(grant.managementScope);
  return {
    subjectType,
    ...(subjectType === 'department'
      ? { subjectId, includeDescendants: Boolean(grant.includeDescendants) }
      : { subjectId }),
    ...(scope ? { managementScope: scope } : {}),
  };
}

function withoutScope(source: SourceInput): SourceInput {
  const { managementScope: _drop, ...rest } = source;
  return rest;
}

export interface DepartmentSelection {
  id: string;
  includeDescendants: boolean;
}

/** 抽屉中的来源选择状态（复选来源，并集语义） */
export interface SourceSelection {
  allUsers: boolean;
  roleIds: string[];
  userIds: string[];
  departments: DepartmentSelection[];
  duties: string[];
  appBoundOrg: boolean;
}

export function emptySelection(): SourceSelection {
  return {
    allUsers: false,
    roleIds: [],
    userIds: [],
    departments: [],
    duties: [],
    appBoundOrg: false,
  };
}

export function isSelectionEmpty(selection: SourceSelection): boolean {
  return (
    !selection.allUsers &&
    selection.roleIds.length === 0 &&
    selection.userIds.length === 0 &&
    selection.departments.length === 0 &&
    selection.duties.length === 0 &&
    !selection.appBoundOrg
  );
}

export interface SelectionFromGrantsResult {
  selection: SourceSelection;
  /** 所有现有来源共用的管理范围（不一致时为第一个非空范围，供编辑器初始值） */
  managementScope?: ManagementScope;
  /** 现有来源使用了不同的管理范围 */
  mixedManagementScopes: boolean;
}

/** 从 catalog.grants 还原复选来源状态 */
export function selectionFromGrants(grants: GrantEntry[] | undefined): SelectionFromGrantsResult {
  const selection = emptySelection();
  const list = Array.isArray(grants) ? grants : [];
  const scopeKeys = new Set<string>();
  let firstScope: ManagementScope | undefined;
  list.forEach((grant) => {
    const source = grantToSourceInput(grant);
    const scope = normalizeManagementScope(source.managementScope);
    scopeKeys.add(canonicalManagementScope(scope));
    if (!firstScope && scope) firstScope = scope;
    switch (source.subjectType) {
      case 'all_users':
        selection.allUsers = true;
        break;
      case 'app_bound_org':
        selection.appBoundOrg = true;
        break;
      case 'role':
        if (source.subjectId && !selection.roleIds.includes(source.subjectId)) {
          selection.roleIds.push(source.subjectId);
        }
        break;
      case 'user':
        if (source.subjectId && !selection.userIds.includes(source.subjectId)) {
          selection.userIds.push(source.subjectId);
        }
        break;
      case 'department':
        if (
          source.subjectId &&
          !selection.departments.some(
            (d) => d.id === source.subjectId && d.includeDescendants === Boolean(source.includeDescendants),
          )
        ) {
          selection.departments.push({
            id: source.subjectId,
            includeDescendants: Boolean(source.includeDescendants),
          });
        }
        break;
      case 'duty':
        if (source.subjectId && !selection.duties.includes(source.subjectId)) {
          selection.duties.push(source.subjectId);
        }
        break;
      default:
        break;
    }
  });
  return {
    selection,
    managementScope: firstScope,
    mixedManagementScopes: scopeKeys.size > 1,
  };
}

/** 把复选来源转换为输出；管理范围仅附加到 adminCapability 的来源 */
export function selectionToSources(
  selection: SourceSelection,
  managementScope?: ManagementScope | null,
): SourceInput[] {
  const scope = normalizeManagementScope(managementScope);
  const sources: SourceInput[] = [];
  if (selection.allUsers) {
    sources.push({ subjectType: 'all_users' });
  }
  uniqueStrings(selection.roleIds).forEach((id) => {
    sources.push({ subjectType: 'role', subjectId: id });
  });
  uniqueStrings(selection.userIds).forEach((id) => {
    sources.push({ subjectType: 'user', subjectId: id });
  });
  const seenDepartments = new Set<string>();
  selection.departments.forEach((dept) => {
    if (!dept.id) return;
    const key = `${dept.id}|${dept.includeDescendants ? '1' : '0'}`;
    if (seenDepartments.has(key)) return;
    seenDepartments.add(key);
    sources.push({
      subjectType: 'department',
      subjectId: dept.id,
      includeDescendants: Boolean(dept.includeDescendants),
    });
  });
  uniqueStrings(selection.duties).forEach((duty) => {
    sources.push({ subjectType: 'duty', subjectId: duty });
  });
  if (selection.appBoundOrg) {
    sources.push({ subjectType: 'app_bound_org' });
  }
  return scope ? sources.map((source) => ({ ...source, managementScope: scope })) : sources;
}

export interface SingleGrantDiff {
  add: SourceInput[];
  remove: SourceInput[];
  addCount: number;
  removeCount: number;
}

export interface GrantDiffOptions {
  adminCapability?: boolean;
  managementScope?: ManagementScope | null;
  /** 用户是否修改了管理范围编辑器 */
  scopeDirty?: boolean;
}

/**
 * 单个权限项的来源差异。
 * - 非管理台能力：直接按主体 + includeDescendants 做差集，不提交 managementScope；
 * - 管理台能力：所有来源共用同一管理范围；若原来源存在多个管理范围且本次未修改范围，
 *   保留这些来源各自的范围（只对新增来源应用编辑器当前范围），避免打开抽屉不动也产生差异。
 */
export function computeSingleGrantDiff(
  currentGrants: GrantEntry[] | undefined,
  selection: SourceSelection,
  options: GrantDiffOptions,
): SingleGrantDiff {
  const adminCapability = Boolean(options.adminCapability);
  const current = (currentGrants || []).map(grantToSourceInput);
  const formScope = adminCapability ? normalizeManagementScope(options.managementScope) : undefined;
  const currentScopeKeys = new Set(current.map((source) => canonicalManagementScope(source.managementScope)));
  const allSameScope = currentScopeKeys.size <= 1;
  const useUnifiedScope = adminCapability && (options.scopeDirty || allSameScope || current.length === 0);

  // 每个主体（忽略管理范围）对应的现有来源
  const currentBySubject = new Map<string, SourceInput[]>();
  current.forEach((source) => {
    const key = subjectGroupKey(source);
    const list = currentBySubject.get(key) || [];
    list.push(source);
    currentBySubject.set(key, list);
  });

  const desired: SourceInput[] = [];
  const pushSubject = (
    subjectType: SubjectType,
    subjectId: string,
    includeDescendants = false,
  ) => {
    if (subjectType === 'all_users' || subjectType === 'app_bound_org') {
      desired.push({
        subjectType,
        ...(adminCapability && formScope ? { managementScope: formScope } : {}),
      });
      return;
    }
    const base: SourceInput = {
      subjectType,
      subjectId,
      ...(subjectType === 'department' ? { includeDescendants } : {}),
    };
    if (!adminCapability) {
      desired.push(base);
      return;
    }
    if (useUnifiedScope) {
      desired.push(formScope ? { ...base, managementScope: formScope } : base);
      return;
    }
    // 多管理范围且未改范围：保留已有来源各自范围；新增来源使用当前编辑器范围
    const subjectKey = subjectGroupKey({ subjectType, subjectId, includeDescendants });
    const existing = currentBySubject.get(subjectKey) || [];
    if (existing.length) existing.forEach((source) => desired.push(source));
    else desired.push(formScope ? { ...base, managementScope: formScope } : base);
  };

  if (selection.allUsers && !adminCapability) pushSubject('all_users', '');
  uniqueStrings(selection.roleIds).forEach((id) => pushSubject('role', id));
  uniqueStrings(selection.userIds).forEach((id) => pushSubject('user', id));
  selection.departments.forEach((dept) => {
    if (dept.id) pushSubject('department', dept.id, Boolean(dept.includeDescendants));
  });
  uniqueStrings(selection.duties).forEach((duty) => pushSubject('duty', duty));
  if (selection.appBoundOrg) pushSubject('app_bound_org', '');

  // 去重（同一来源只提交一次）
  const desiredMap = new Map<string, SourceInput>();
  desired.forEach((source) => desiredMap.set(sourceKey(source), source));
  const currentMap = new Map<string, SourceInput>();
  current.forEach((source) => currentMap.set(sourceKey(source), source));

  const add: SourceInput[] = [];
  desiredMap.forEach((source, key) => {
    if (!currentMap.has(key)) add.push(source);
  });
  const remove: SourceInput[] = [];
  currentMap.forEach((source, key) => {
    if (!desiredMap.has(key)) remove.push(source);
  });
  return { add, remove, addCount: add.length, removeCount: remove.length };
}

export interface BatchAddResult {
  items: BatchGrantItem[];
  addCount: number;
  skippedCount: number;
}

/** 批量开通：对每个目标权限项追加来源，只提交各目标真正缺失的来源 */
export function computeBatchAdd(
  targets: ScopeCatalogItem[],
  selection: SourceSelection,
  managementScope?: ManagementScope | null,
): BatchAddResult {
  const adminScope = normalizeManagementScope(managementScope);
  const baseSources = selectionToSources(selection, adminScope);
  const items: BatchGrantItem[] = [];
  let addCount = 0;
  let skippedCount = 0;

  targets.forEach((target) => {
    const isAdmin = Boolean(target.adminCapability);
    const existingKeys = new Set((target.grants || []).map((grant) => sourceKey(grantToSourceInput(grant))));
    const seen = new Set<string>();
    const add: SourceInput[] = [];
    baseSources.forEach((source) => {
      // 管理台能力永不接受「全部登录用户」
      if (isAdmin && source.subjectType === 'all_users') return;
      // 随应用组织范围仅适用于业务 API
      if (source.subjectType === 'app_bound_org' && target.scopeType !== 'BUSINESS_API') return;
      const next = isAdmin ? source : withoutScope(source);
      const key = sourceKey(next);
      if (seen.has(key)) return;
      seen.add(key);
      if (existingKeys.has(key)) {
        skippedCount += 1;
        return;
      }
      add.push(next);
    });
    if (add.length) {
      addCount += add.length;
      items.push({ scopeType: target.scopeType, scopeCode: target.scopeCode, add });
    }
  });

  return { items, addCount, skippedCount };
}

export interface BatchRemoveCandidate {
  key: string;
  source: SourceInput;
  /** 主体键（忽略管理范围） */
  subjectGroup: string;
  /** 该来源未限定管理范围（后端 remove 省略 managementScope 会删除该主体全部范围行） */
  unscoped: boolean;
  /** 同一主体还存在带管理范围的其他来源 */
  hasScopedSiblings: boolean;
  /** 拥有该来源的选中权限项数量 */
  targetCount: number;
}

/** 汇总选中权限项现有的全部来源（按完整来源键去重），供批量收回勾选 */
export function collectBatchRemoveCandidates(targets: ScopeCatalogItem[]): BatchRemoveCandidate[] {
  const map = new Map<string, BatchRemoveCandidate>();
  targets.forEach((target) => {
    const seen = new Set<string>();
    (target.grants || []).forEach((grant) => {
      const source = grantToSourceInput(grant);
      const key = sourceKey(source);
      if (seen.has(key)) return;
      seen.add(key);
      const existing = map.get(key);
      if (existing) existing.targetCount += 1;
      else {
        map.set(key, {
          key,
          source,
          subjectGroup: subjectGroupKey(source),
          unscoped: canonicalManagementScope(source.managementScope) === '',
          hasScopedSiblings: false,
          targetCount: 1,
        });
      }
    });
  });
  const list = Array.from(map.values());
  const scopedGroupSet = new Set(
    list.filter((item) => !item.unscoped).map((item) => item.subjectGroup),
  );
  list.forEach((item) => {
    item.hasScopedSiblings = item.unscoped && scopedGroupSet.has(item.subjectGroup);
  });
  return list;
}

export interface BatchRemoveResult {
  items: BatchGrantItem[];
  removeCount: number;
}

/** 批量收回：只对实际拥有所选来源的权限项提交 remove，按完整来源（含管理范围）精确移除 */
export function computeBatchRemove(
  targets: ScopeCatalogItem[],
  selectedKeys: string[],
): BatchRemoveResult {
  const keySet = new Set(selectedKeys);
  const items: BatchGrantItem[] = [];
  let removeCount = 0;
  targets.forEach((target) => {
    const grants = target.grants || [];
    const selectedSources = grants
      .map(grantToSourceInput)
      .filter((source) => keySet.has(sourceKey(source)));
    // 后端删除「未限定管理范围」的来源时会删除该主体全部范围行；
    // 因此若选中了同一主体的未限定来源，该主体的其他管理范围也一并收回，保证预览与实际一致。
    const broadGroups = new Set(
      selectedSources
        .filter((source) => canonicalManagementScope(source.managementScope) === '')
        .map((source) => subjectGroupKey(source)),
    );
    const remove: SourceInput[] = [];
    const seen = new Set<string>();
    grants.forEach((grant) => {
      const source = grantToSourceInput(grant);
      const key = sourceKey(source);
      const shouldRemove = keySet.has(key) || broadGroups.has(subjectGroupKey(source));
      if (!shouldRemove || seen.has(key)) return;
      seen.add(key);
      remove.push(source);
    });
    if (remove.length) {
      removeCount += remove.length;
      items.push({ scopeType: target.scopeType, scopeCode: target.scopeCode, remove });
    }
  });
  return { items, removeCount };
}

export interface GrantSummaryView {
  allUsers: boolean;
  roleCount: number;
  userCount: number;
  departmentCount: number;
  dutyCount: number;
  appBoundOrg: boolean;
  total: number;
  text: string;
}

/** 已开通情况摘要（优先从 grants 推导；没有明细时回退后端 grantSummary） */
export function summarizeGrants(
  grants: GrantEntry[] | undefined,
  fallback?: GrantSummary | string | null,
): GrantSummaryView {
  const list = Array.isArray(grants) ? grants : [];
  if (list.length === 0 && fallback && typeof fallback === 'object') {
    const total = Number(fallback.total ?? 0);
    const roleCount = Number(fallback.roleCount ?? 0);
    const userCount = Number(fallback.userCount ?? 0);
    const departmentCount = Number(fallback.departmentCount ?? 0);
    const dutyCount = Number(fallback.dutyCount ?? 0);
    const allUsers = Boolean(fallback.allUsers);
    const appBoundOrg = Boolean(fallback.appBoundOrg);
    return {
      allUsers,
      roleCount,
      userCount,
      departmentCount,
      dutyCount,
      appBoundOrg,
      total,
      text: fallback.text || buildGrantSummaryText({ allUsers, roleCount, userCount, departmentCount, dutyCount, appBoundOrg }),
    };
  }
  const roles = new Set<string>();
  const users = new Set<string>();
  const departments = new Set<string>();
  const duties = new Set<string>();
  let allUsers = false;
  let appBoundOrg = false;
  list.forEach((grant) => {
    switch (grant.subjectType) {
      case 'all_users':
        allUsers = true;
        break;
      case 'app_bound_org':
        appBoundOrg = true;
        break;
      case 'role':
        if (grant.subjectId) roles.add(grant.subjectId);
        break;
      case 'user':
        if (grant.subjectId) users.add(grant.subjectId);
        break;
      case 'department':
        if (grant.subjectId) departments.add(grant.subjectId);
        break;
      case 'duty':
        if (grant.subjectId) duties.add(grant.subjectId);
        break;
      default:
        break;
    }
  });
  const summary = {
    allUsers,
    roleCount: roles.size,
    userCount: users.size,
    departmentCount: departments.size,
    dutyCount: duties.size,
    appBoundOrg,
    total: list.length,
  };
  return { ...summary, text: buildGrantSummaryText(summary) };
}

function buildGrantSummaryText(summary: {
  allUsers: boolean;
  roleCount: number;
  userCount: number;
  departmentCount: number;
  dutyCount: number;
  appBoundOrg: boolean;
}): string {
  const parts: string[] = [];
  if (summary.allUsers) parts.push('全部登录用户');
  if (summary.roleCount) parts.push(`${summary.roleCount} 个角色`);
  if (summary.userCount) parts.push(`${summary.userCount} 个用户`);
  if (summary.departmentCount) parts.push(`${summary.departmentCount} 个组织`);
  if (summary.dutyCount) parts.push(`${summary.dutyCount} 个职责`);
  if (summary.appBoundOrg) parts.push('随应用组织范围');
  return parts.length ? parts.join(' · ') : '未开通';
}

export interface SourceNameLookup {
  roles?: Map<string, string>;
  users?: Map<string, string>;
  departments?: Map<string, string>;
}

/** 来源主体的可读标签（用于批量收回列表 / 已开通权限来源） */
export function describeSourceSubject(
  source: Pick<SourceInput, 'subjectType' | 'subjectId' | 'includeDescendants'>,
  lookup?: SourceNameLookup,
): string {
  const type = String(source.subjectType);
  const id = String(source.subjectId || '');
  switch (type) {
    case 'all_users':
      return '全部登录用户';
    case 'app_bound_org':
      return '随应用组织范围';
    case 'role':
      return `角色：${lookup?.roles?.get(id) || id}`;
    case 'user':
      return `用户：${lookup?.users?.get(id) || id}`;
    case 'department':
      return `组织：${lookup?.departments?.get(id) || id}${source.includeDescendants ? '（含下级组织）' : ''}`;
    case 'duty':
      return `职责：${DUTY_LABELS[id] || id}`;
    default:
      return `${type}${id ? `：${id}` : ''}`;
  }
}

/** 管理范围摘要文本 */
export function describeManagementScope(scope?: ManagementScope | null): string {
  const normalized = normalizeManagementScope(scope);
  if (!normalized) return '全部';
  const parts: string[] = [];
  if (Array.isArray(normalized.appIds)) {
    parts.push(normalized.appIds.length ? `${normalized.appIds.length} 个应用` : '未选应用');
  }
  if (Array.isArray(normalized.orgIds)) {
    parts.push(normalized.orgIds.length ? `${normalized.orgIds.length} 个组织` : '未选组织');
  }
  if (Array.isArray(normalized.permissionCategories)) {
    parts.push(
      normalized.permissionCategories.length
        ? normalized.permissionCategories
            .map((c) => SCOPE_TYPE_SHORT_LABELS[c as ScopeType] || c)
            .join('/')
        : '未选类别',
    );
  }
  if (Array.isArray(normalized.appPermissionCeiling)) {
    parts.push(`应用权限上限 ${normalized.appPermissionCeiling.length} 项`);
  }
  return parts.length ? parts.join(' · ') : '全部';
}
