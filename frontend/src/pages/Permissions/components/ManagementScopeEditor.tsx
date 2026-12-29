import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Checkbox, Input, Select, Space, TreeSelect, Typography } from 'antd';
import { useApplicationOptions } from '@/hooks/useApplicationOptions';
import { useDepartmentOptions } from '@/hooks/useDepartmentOptions';
import type {
  ManagementScope,
  ScopeCatalogItem,
  ScopeRef,
  ScopeType,
} from '@/services/EADAF/api/userPermissions';
import {
  PERMISSION_CATEGORY_OPTIONS,
  SCOPE_TYPE_SHORT_LABELS,
  decodeScopeRef,
  encodeScopeRef,
  normalizeManagementScope,
} from '../utils/grants';

const { Text } = Typography;

interface OrgTreeOption {
  title: string;
  value: string;
  key: string;
  disabled?: boolean;
  children?: OrgTreeOption[];
}

function toOrgTree(items: API.DepartmentTreeItem[]): OrgTreeOption[] {
  return items.map((item) => ({
    title: String(item.name || item.department_id || ''),
    value: String(item.department_id || ''),
    key: String(item.department_id || ''),
    disabled: item.status !== 'ACTIVE',
    children: item.children?.length ? toOrgTree(item.children) : undefined,
  }));
}

function collectOrgNames(items: OrgTreeOption[], map: Map<string, string>): void {
  items.forEach((item) => {
    map.set(item.value, item.title);
    if (item.children?.length) collectOrgNames(item.children, map);
  });
}

interface CeilingOptionGroup {
  label: string;
  options: Array<{ label: string; value: string }>;
}

export interface ManagementScopeEditorProps {
  value?: ManagementScope | null;
  onChange?: (next: ManagementScope) => void;
  /** 全量权限目录，用于“应用权限上限”选项 */
  catalogItems?: ScopeCatalogItem[];
  /** 目录正在按需加载（管理范围编辑器首次打开时） */
  catalogLoading?: boolean;
  /** 按需加载目录失败时的错误文案 */
  catalogError?: string | null;
  onRetryCatalog?: () => void;
  disabled?: boolean;
}

/**
 * 管理台能力「管理范围」编辑器。
 * 字段：应用范围 appIds、权限类别 permissionCategories、组织范围 orgIds、应用权限上限 appPermissionCeiling。
 * 界面约定：某维度不选 = 不传该键 = 全部；如需显式空范围（如 appIds: []）请使用高级 JSON。
 */
const ManagementScopeEditor: React.FC<ManagementScopeEditorProps> = ({
  value,
  onChange,
  catalogItems = [],
  catalogLoading,
  catalogError,
  onRetryCatalog,
  disabled,
}) => {
  const { applicationOptions, applicationOptionsLoading } = useApplicationOptions();
  const departmentTreeRaw = useDepartmentOptions();
  const orgTreeData = useMemo(() => toOrgTree(departmentTreeRaw), [departmentTreeRaw]);
  const orgNameMap = useMemo(() => {
    const map = new Map<string, string>();
    collectOrgNames(orgTreeData, map);
    return map;
  }, [orgTreeData]);

  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  useEffect(() => {
    // 外部切换权限项时收起高级编辑，避免串数据
    setJsonOpen(false);
    setJsonError(null);
  }, [value]);

  const current = (value || {}) as ManagementScope;

  const emitPatch = (key: keyof ManagementScope | string, next: unknown) => {
    if (!onChange) return;
    const draft: Record<string, unknown> = { ...current };
    if (next === undefined || next === null || next === '') {
      delete draft[key];
    } else if (Array.isArray(next)) {
      if (next.length === 0) delete draft[key];
      else draft[key] = next;
    } else {
      draft[key] = next;
    }
    onChange(draft as ManagementScope);
  };

  const ceilingOptions = useMemo<CeilingOptionGroup[]>(() => {
    const groups: Record<string, Array<{ label: string; value: string }>> = {
      BUSINESS_API: [],
      PLATFORM_API: [],
    };
    const existingScopes = (Array.isArray(current.appPermissionCeiling)
      ? current.appPermissionCeiling
      : []) as unknown[];
    const known = new Set<string>();
    catalogItems.forEach((item) => {
      if (!item.scopeCode) return;
      const eligible =
        item.scopeType === 'BUSINESS_API'
        || (item.scopeType === 'PLATFORM_API' && item.appGrantable !== false);
      if (!eligible) return;
      const key = encodeScopeRef({ scopeType: item.scopeType, scopeCode: item.scopeCode });
      known.add(key);
      const bucket = groups[item.scopeType] || (groups[item.scopeType] = []);
      bucket.push({
        label: `${item.name || item.description || item.scopeCode}（${item.scopeCode}）`,
        value: key,
      });
    });
    // 已保存但当前目录未返回的 scope 也要显示出来，避免编辑时丢失
    existingScopes.forEach((raw) => {
      const ref = typeof raw === 'string' ? decodeScopeRef(raw) : (raw as ScopeRef);
      if (!ref || !ref.scopeType || !ref.scopeCode) return;
      const key = encodeScopeRef(ref);
      if (known.has(key)) return;
      known.add(key);
      const bucket = groups[ref.scopeType] || (groups[ref.scopeType] = []);
      bucket.push({ label: `${SCOPE_TYPE_SHORT_LABELS[ref.scopeType] || ref.scopeType}：${ref.scopeCode}`, value: key });
    });
    return Object.entries(groups)
      .filter(([, options]) => options.length > 0)
      .map(([type, options]) => ({
        label: SCOPE_TYPE_SHORT_LABELS[type as ScopeType] || type,
        options: options.sort((a, b) => a.label.localeCompare(b.label, 'zh')),
      }));
  }, [catalogItems, current.appPermissionCeiling]);

  const selectedCeilingValues = useMemo(
    () =>
      (Array.isArray(current.appPermissionCeiling) ? current.appPermissionCeiling : [])
        .map((item) => {
          if (typeof item === 'string') return item;
          const ref = item as ScopeRef;
          return ref?.scopeType && ref?.scopeCode ? encodeScopeRef(ref) : '';
        })
        .filter(Boolean),
    [current.appPermissionCeiling],
  );

  const categoryOptions = useMemo(() => {
    const options: Array<{ label: string; value: string }> = [...PERMISSION_CATEGORY_OPTIONS];
    const existing = Array.isArray(current.permissionCategories) ? current.permissionCategories : [];
    existing.forEach((category) => {
      if (category && !options.some((option) => option.value === category)) {
        options.push({ label: String(category), value: String(category) });
      }
    });
    return options;
  }, [current.permissionCategories]);

  const openJson = () => {
    setJsonDraft(JSON.stringify(normalizeManagementScope(value) ?? {}, null, 2));
    setJsonError(null);
    setJsonOpen(true);
  };

  const applyJson = () => {
    try {
      const parsed = JSON.parse(jsonDraft);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setJsonError('管理范围必须是 JSON 对象，例如 {"appIds":["..."]}');
        return;
      }
      const supported = ['appIds', 'appPermissionCeiling', 'orgIds', 'permissionCategories'];
      const unsupported = Object.keys(parsed).filter((key) => !supported.includes(key));
      if (unsupported.length) {
        setJsonError(`不支持的字段：${unsupported.join(', ')}（仅支持 ${supported.join(' / ')}）`);
        return;
      }
      onChange?.(parsed as ManagementScope);
      setJsonError(null);
      setJsonOpen(false);
    } catch {
      setJsonError('JSON 格式不合法，请检查后重试');
    }
  };

  return (
    <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 12, background: '#fafafa' }}>
      <Space direction="vertical" size={10} style={{ width: '100%' }}>
        <div>
          <Text strong>管理范围</Text>
          <div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              未选择某个维度表示不限制（全部）；管理台能力禁止「全部登录用户」来源。
            </Text>
          </div>
        </div>

        <div>
          <div style={{ marginBottom: 4 }}>
            <Text>应用范围</Text>
            <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>不选表示全部应用</Text>
          </div>
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            maxTagCount="responsive"
            style={{ width: '100%' }}
            placeholder="选择可管理的应用（不选=全部）"
            loading={applicationOptionsLoading}
            options={applicationOptions.map((item) => ({ label: item.label, value: item.value }))}
            value={Array.isArray(current.appIds) ? current.appIds : []}
            disabled={disabled}
            onChange={(next) => emitPatch('appIds', next)}
          />
        </div>

        <div>
          <div style={{ marginBottom: 4 }}>
            <Text>权限类别</Text>
            <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>不选表示全部类别</Text>
          </div>
          <Checkbox.Group
            options={categoryOptions}
            value={(Array.isArray(current.permissionCategories)
              ? current.permissionCategories
              : []) as ScopeType[]}
            disabled={disabled}
            onChange={(next) => emitPatch('permissionCategories', next)}
          />
        </div>

        <div>
          <div style={{ marginBottom: 4 }}>
            <Text>组织范围</Text>
            <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>不选表示全部组织</Text>
          </div>
          <TreeSelect
            multiple
            treeCheckable
            treeCheckStrictly
            allowClear
            showSearch
            treeNodeFilterProp="title"
            treeDefaultExpandAll
            maxTagCount="responsive"
            style={{ width: '100%' }}
            placeholder="选择可管理的组织（不选=全部）"
            treeData={orgTreeData}
            value={
              (Array.isArray(current.orgIds) ? current.orgIds : []).map((id) => ({
                value: id,
                label: orgNameMap.get(id) || id,
              })) as never
            }
            disabled={disabled}
            onChange={(next: unknown) => {
              const list = Array.isArray(next) ? next : next == null ? [] : [next];
              const ids = list
                .map((item) =>
                  typeof item === 'object' && item !== null
                    ? String((item as { value?: string }).value || '')
                    : String(item),
                )
                .filter(Boolean);
              emitPatch('orgIds', ids);
            }}
          />
        </div>

        <div>
          <div style={{ marginBottom: 4 }}>
            <Text>应用权限上限</Text>
            <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
              允许配置给应用的业务 API / 平台接口 / 事件推送 scope；不选表示不限制，建议显式限定（事件推送可经高级 JSON 添加）
            </Text>
          </div>
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            maxTagCount="responsive"
            style={{ width: '100%' }}
            placeholder="选择允许配置给应用的业务 API / 平台接口"
            loading={catalogLoading}
            options={ceilingOptions}
            value={selectedCeilingValues}
            disabled={disabled}
            onChange={(next: string[]) => {
              const refs: ScopeRef[] = [];
              const seen = new Set<string>();
              (next || []).forEach((raw) => {
                const ref = decodeScopeRef(raw);
                if (!ref) return;
                const key = encodeScopeRef(ref);
                if (seen.has(key)) return;
                seen.add(key);
                refs.push(ref);
              });
              emitPatch('appPermissionCeiling', refs);
            }}
          />
          {catalogError ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 6 }}
              message="权限目录加载失败，应用权限上限的可选项可能不完整"
              description={catalogError}
              action={
                onRetryCatalog ? (
                  <Button size="small" onClick={onRetryCatalog}>
                    重试
                  </Button>
                ) : undefined
              }
            />
          ) : null}
        </div>

        <div>
          <Button type="link" size="small" style={{ padding: 0 }} onClick={() => (jsonOpen ? setJsonOpen(false) : openJson())}>
            {jsonOpen ? '收起高级 JSON' : '高级 JSON（查看 / 直接编辑管理范围）'}
          </Button>
          {jsonOpen ? (
            <div style={{ marginTop: 8 }}>
              <Input.TextArea
                rows={8}
                value={jsonDraft}
                onChange={(event) => setJsonDraft(event.target.value)}
                placeholder='{"appIds":["..."],"orgIds":["..."],"permissionCategories":["MENU"],"appPermissionCeiling":[{"scopeType":"BUSINESS_API","scopeCode":"..."}]}'
              />
              {jsonError ? (
                <div style={{ color: '#ff4d4f', fontSize: 12, marginTop: 4 }}>{jsonError}</div>
              ) : null}
              <Space style={{ marginTop: 8 }}>
                <Button size="small" type="primary" onClick={applyJson}>应用 JSON</Button>
                <Button size="small" onClick={() => setJsonOpen(false)}>取消</Button>
              </Space>
              <div style={{ marginTop: 6 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  字段：appIds（应用范围）、orgIds（组织范围）、permissionCategories（权限类别）、
                  appPermissionCeiling（应用权限上限，元素为 {'{scopeType, scopeCode}'}，scopeType 支持
                  BUSINESS_API / PLATFORM_API / OUTBOUND_WEBHOOK）。
                  空数组表示显式空范围，缺省表示全部；{'{}'} 等同于全部。
                </Text>
              </div>
            </div>
          ) : null}
        </div>
      </Space>
    </div>
  );
};

export default ManagementScopeEditor;
