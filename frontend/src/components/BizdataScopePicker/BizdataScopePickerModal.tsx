import { PartitionOutlined } from '@ant-design/icons';
import { Input, Modal, Spin, Tree, Typography } from 'antd';
import type { DataNode } from 'antd/es/tree';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getBusinessDataScopes } from '@/services/EADAF/api/businessData';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import type { BizdataScopeOption, BizdataScopePickerModalProps } from './types';

const { Text } = Typography;

function toTreeData(nodes: BizdataScopeOption[]): DataNode[] {
  return nodes.map((node) => ({
    key: node.code,
    title: (
      <span>
        <PartitionOutlined style={{ marginRight: 6 }} />
        <Text strong>{node.name}</Text>
        <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
          {node.code}
        </Text>
      </span>
    ),
    children: node.children?.length ? toTreeData(node.children) : undefined,
  }));
}

/** 默认展开已有勾选内容的一级分组；没有勾选内容的一级分组默认折叠 */
function getDefaultExpandedRootKeys(nodes: DataNode[], checkedKeys: string[]): React.Key[] {
  const selected = new Set((checkedKeys || []).map(String));
  if (!selected.size) return [];
  const hasSelected = (node: DataNode): boolean => (
    selected.has(String(node.key)) || (node.children || []).some((child) => hasSelected(child))
  );
  return nodes
    .filter((node) => !!node.children?.length && hasSelected(node))
    .map((node) => node.key);
}

/** 搜索时展开结果中的所有分支节点，保证命中的深层 Scope 可见 */
function collectBranchKeys(nodes: DataNode[]): React.Key[] {
  const keys: React.Key[] = [];
  nodes.forEach((node) => {
    if (node.children?.length) {
      keys.push(node.key);
      keys.push(...collectBranchKeys(node.children));
    }
  });
  return keys;
}

function filterTreeNodes(nodes: DataNode[], keyword: string): DataNode[] {
  return nodes
    .map((node) => {
      const key = String(node.key);
      const children = node.children ? filterTreeNodes(node.children, keyword) : undefined;
      const selfMatch = key.toLowerCase().includes(keyword) || key.includes(keyword);
      if (selfMatch || (children && children.length > 0)) {
        return { ...node, children };
      }
      return null;
    })
    .filter(Boolean) as DataNode[];
}

const BizdataScopePickerModal: React.FC<BizdataScopePickerModalProps> = ({
  open,
  title = '选择 Scope',
  value = [],
  maxSelection,
  onOk,
  onCancel,
}) => {
  const [loading, setLoading] = useState(false);
  const [tree, setTree] = useState<BizdataScopeOption[]>([]);
  const [checkedKeys, setCheckedKeys] = useState<string[]>(value);
  const [search, setSearch] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<React.Key[]>([]);
  const searchRef = useRef(search);
  const checkedKeysRef = useRef(checkedKeys);

  useEffect(() => {
    if (open) {
      setCheckedKeys(value);
      checkedKeysRef.current = value;
      setSearch('');
      searchRef.current = '';
      setExpandedKeys(getDefaultExpandedRootKeys(treeData, value));
    }
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getBusinessDataScopes();
        if (!cancelled && isApiSuccess(res)) {
          const data = getApiData<{ tree?: BizdataScopeOption[] }>(res);
          const nextTree = data?.tree || [];
          setTree(nextTree);
          const nextTreeData = toTreeData(nextTree);
          const keyword = searchRef.current.trim().toLowerCase();
          if (keyword) {
            setExpandedKeys(collectBranchKeys(filterTreeNodes(nextTreeData, keyword)));
          } else {
            setExpandedKeys(getDefaultExpandedRootKeys(nextTreeData, checkedKeysRef.current));
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const treeData = useMemo(() => toTreeData(tree), [tree]);

  const filteredTreeData = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return treeData;
    return filterTreeNodes(treeData, keyword);
  }, [search, treeData]);

  const handleSearchChange = (nextValue: string) => {
    setSearch(nextValue);
    searchRef.current = nextValue;
    const keyword = nextValue.trim().toLowerCase();
    if (!keyword) {
      setExpandedKeys(getDefaultExpandedRootKeys(treeData, checkedKeysRef.current));
      return;
    }
    setExpandedKeys(collectBranchKeys(filterTreeNodes(treeData, keyword)));
  };

  return (
    <Modal
      title={title}
      open={open}
      width={560}
      destroyOnHidden
      onOk={() => onOk(checkedKeys)}
      onCancel={onCancel}
    >
      <Input.Search
        placeholder="搜索 Scope 名称或编码"
        allowClear
        value={search}
        onChange={(e) => handleSearchChange(e.target.value)}
        style={{ marginBottom: 12 }}
      />
      <Spin spinning={loading}>
        {filteredTreeData.length ? (
          <Tree
            checkable
            selectable={false}
            expandedKeys={expandedKeys}
            onExpand={(keys) => setExpandedKeys(keys)}
            checkedKeys={checkedKeys}
            onCheck={(keys) => {
              const next = Array.isArray(keys) ? keys : keys.checked;
              let normalized = next.map(String);
              if (maxSelection === 1 && normalized.length > 1) {
                normalized = [normalized[normalized.length - 1]];
              } else if (maxSelection && normalized.length > maxSelection) {
                normalized = normalized.slice(-maxSelection);
              }
              checkedKeysRef.current = normalized;
              setCheckedKeys(normalized);
            }}
            treeData={filteredTreeData}
            height={360}
            style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 8 }}
          />
        ) : (
          <Text type="secondary">暂无 Scope，请先在数据模型中创建实体</Text>
        )}
      </Spin>
    </Modal>
  );
};

export default BizdataScopePickerModal;
