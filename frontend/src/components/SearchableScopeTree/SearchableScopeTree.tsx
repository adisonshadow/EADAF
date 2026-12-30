import { ApiOutlined, AppstoreOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import { Empty, Input, Popover, Spin, Tag, Tree, Typography } from 'antd';
import type { DataNode } from 'antd/es/tree';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildScopeTreeChangeKeys,
  getDefaultExpandedRootKeys,
  getScopeTreeCheckState,
  toggleScopeTreeSelection,
  type ScopeTreeCheckState,
} from './normalizers';
import './index.css';

const { Text } = Typography;

/**
 * 统一的「可检索 + 可勾选 + 域级联」作用域树节点。
 * 抽象掉业务API树（{name,isApiNode}）与内置API树（{label,isLeaf}）的字段差异。
 */
export interface ScopeTreeNode {
  /** 节点唯一 key */
  key: string;
  /** 显示名 */
  title: string;
  /** 是否叶子（具体 API）——叶子才允许勾选授权 */
  isLeaf?: boolean;
  /** 副标题（如 code），显示在标题右侧 */
  subTitle?: string;
  /** 辅助计数（如域下服务数） */
  count?: number;
  /** 是否锁定勾选（如历史豁免 / 不可授权项：保留选中态展示，但不允许新增或改动） */
  disabled?: boolean;
  /** 节点右侧的语义标签（如「历史豁免、不可新增」「不可授权」） */
  tag?: string;
  /**
   * 锁定原因：
   * - legacy：历史豁免，已默认勾选并锁定，可从上方「历史豁免权限」列表移除，但不能在树中新增 / 取消；
   * - nonGrantable：当前不可授权，不能勾选。
   */
  lockReason?: 'legacy' | 'nonGrantable';
  /** 悬停 / 点击标签上的问号时展示的 Popover 说明 */
  lockHint?: string;
  children?: ScopeTreeNode[];
}

export interface SearchableScopeTreeProps {
  /** 已扁平化的树数据（已归一为 ScopeTreeNode） */
  treeData: ScopeTreeNode[];
  /** 已勾选的 key 列表 */
  value?: string[];
  onChange?: (keys: string[]) => void;
  loading?: boolean;
  /** 空数据时的占位文案 */
  emptyText?: string;
  /** 搜索框占位文案 */
  searchPlaceholder?: string;
  /** 容器高度，默认 52vh */
  height?: number | string;
  /**
   * 勾选值保留策略：
   * - 'leaf'（默认）：域节点 checkbox 禁用，仅叶子可勾选；value 只含叶子 key（内置 API 用）
   * - 'all'：域节点也可勾选，级联到子节点；value 含域+叶子 key，由调用方区分（业务 API 用，
   *   后端按 domainCodes/serviceCodes 区分）
   */
  valueStrategy?: 'leaf' | 'all';
}

/** 节点右侧的标签：带锁定说明时附问号，并通过 Popover 展示原因 */
function renderNodeTag(node: ScopeTreeNode): React.ReactNode {
  if (!node.tag) return null;
  // 仅历史豁免（含混合锁定域）用橙色提示；不可授权与普通标签保持默认灰色
  const color = node.lockReason === 'legacy' ? 'orange' : 'default';
  const tag = (
    <Tag color={color} style={{ marginLeft: 8, cursor: node.lockHint ? 'help' : undefined }}>
      {node.tag}
      {node.lockHint ? <QuestionCircleOutlined style={{ marginLeft: 4 }} /> : null}
    </Tag>
  );
  if (!node.lockHint) return tag;
  return (
    <Popover
      trigger={['hover', 'click']}
      content={
        <div style={{ maxWidth: 360, fontSize: 12, lineHeight: 1.7 }}>{node.lockHint}</div>
      }
    >
      <span
        style={{ cursor: 'help' }}
        onClick={(event) => {
          // 点击标签只为打开说明；若分组可操作，避免同时触发标题的勾选切换
          event.stopPropagation();
        }}
      >
        {tag}
      </span>
    </Popover>
  );
}

/** 把 ScopeTreeNode 转为 antd DataNode；勾选态由 getScopeTreeCheckState 统一计算（checkStrictly）。 */
function toAntTreeData(
  nodes: ScopeTreeNode[],
  matchKeys: Set<string>,
  searchValue: string,
  checkState: ScopeTreeCheckState,
): DataNode[] {
  return nodes
    .map((node) => {
      const isLeaf = !!node.isLeaf || !node.children?.length;
      const titleText = node.title;
      const hit = matchKeys.has(node.key);

      // 搜索高亮
      let title: React.ReactNode = titleText;
      if (searchValue) {
        const idx = titleText.toLowerCase().indexOf(searchValue.toLowerCase());
        if (idx > -1) {
          const before = titleText.substring(0, idx);
          const match = titleText.substring(idx, idx + searchValue.length);
          const after = titleText.slice(idx + searchValue.length);
          title = (
            <span>
              {before}
              <span className="searchable-scope-tree__hit">{match}</span>
              {after}
            </span>
          );
        }
      }

      const nodeTitle = isLeaf ? (
        <span>
          <ApiOutlined style={{ marginRight: 6, color: node.disabled ? '#bfbfbf' : '#1677ff' }} />
          {title}
          {node.subTitle ? (
            <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
              {node.subTitle}
            </Text>
          ) : null}
          {renderNodeTag(node)}
        </span>
      ) : (
        <span>
          <AppstoreOutlined style={{ marginRight: 6, color: node.disabled ? '#bfbfbf' : undefined }} />
          <Text strong>{title}</Text>
          {node.count != null ? (
            <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
              ({node.count})
            </Text>
          ) : null}
          {renderNodeTag(node)}
        </span>
      );

      const children = node.children?.length
        ? toAntTreeData(node.children, matchKeys, searchValue, checkState)
        : undefined;

      // 搜索时：非命中且无命中子节点则过滤掉
      if (searchValue && !hit && (!children || children.length === 0)) {
        return null;
      }

      return {
        key: node.key,
        title: nodeTitle,
        // 域节点可勾选；级联由组件在 onCheck 中按「可操作叶子」自行计算（checkStrictly）。
        // 历史豁免 / 不可授权叶子，以及没有任何可操作叶子的域，由 disableCheckbox 锁定。
        checkable: true,
        // 历史豁免 / 不可授权叶子，以及没有任何可操作叶子的域：禁止用户改动
        disableCheckbox: checkState.disabledKeys.has(String(node.key)),
        selectable: false,
        isLeaf,
        children,
      } as DataNode;
    })
    .filter(Boolean) as DataNode[];
}

/** 收集树中所有节点（用于搜索时匹配 + 展开父节点） */
function collectAllKeys(nodes: ScopeTreeNode[]): { key: string; title: string }[] {
  const list: { key: string; title: string }[] = [];
  const walk = (items: ScopeTreeNode[]) => {
    items.forEach((n) => {
      list.push({ key: n.key, title: `${n.title} ${n.subTitle || ''}` });
      if (n.children?.length) walk(n.children);
    });
  };
  walk(nodes);
  return list;
}

function getParentKey(key: string, tree: ScopeTreeNode[]): string | undefined {
  let parentKey: string | undefined;
  for (const node of tree) {
    if (node.children) {
      if (node.children.some((item) => item.key === key)) {
        parentKey = node.key;
      } else {
        const deeper = getParentKey(key, node.children);
        if (deeper) parentKey = deeper;
      }
    }
  }
  return parentKey;
}

/**
 * 可检索的作用域树（业务API配置 / 内置API配置 共用）。
 *
 * 统一行为：
 * 1. 域（非叶节点）有 checkbox，选中/取消会级联应用到其下所有「可操作」子节点；
 *    历史豁免保持已选锁定，不可授权项不会被级联勾选（见 normalizers 中的勾选态计算）；
 * 2. 都展示具体的 API（叶子节点）；
 * 3. 树上方支持模糊检索（参考 antd SearchableTree demo）；
 * 4. 树外部容器（scroll）高度 52vh。
 */
const SearchableScopeTree: React.FC<SearchableScopeTreeProps> = ({
  treeData,
  value = [],
  onChange,
  loading = false,
  emptyText = '暂无数据',
  searchPlaceholder = '检索域 / API 名称',
  height = '42vh',
  valueStrategy = 'leaf',
}) => {
  const [searchValue, setSearchValue] = useState('');
  // 默认展开规则：已勾选内容所在的一级分组展开，没有勾选的一级分组折叠。
  // 数据 / 勾选值就绪后只初始化一次；之后跟随用户展开、折叠与搜索操作。
  const [expandedKeys, setExpandedKeys] = useState<React.Key[]>(() => (
    loading ? [] : getDefaultExpandedRootKeys(treeData, value)
  ));
  const initialExpandSettledRef = useRef(!loading && treeData.length > 0);
  const [autoExpandParent, setAutoExpandParent] = useState(false);

  const flatList = useMemo(() => collectAllKeys(treeData), [treeData]);
  const checkState = useMemo(() => getScopeTreeCheckState(treeData, value), [treeData, value]);

  useEffect(() => {
    if (initialExpandSettledRef.current) return;
    if (loading || !treeData.length) return;
    initialExpandSettledRef.current = true;
    setExpandedKeys(getDefaultExpandedRootKeys(treeData, value));
  }, [loading, treeData, value]);

  const handleSearch = (val: string) => {
    const v = val.trim();
    if (!v) {
      setSearchValue('');
      setExpandedKeys(getDefaultExpandedRootKeys(treeData, value));
      setAutoExpandParent(false);
      return;
    }
    const newExpandedKeys = flatList
      .map((item) => {
        if (item.title.toLowerCase().includes(v.toLowerCase())) {
          return getParentKey(item.key, treeData);
        }
        return undefined;
      })
      .filter((k, i, self): k is string => !!k && self.indexOf(k) === i);
    setExpandedKeys(newExpandedKeys);
    setAutoExpandParent(true);
    setSearchValue(v);
  };

  const matchKeySet = useMemo(() => {
    if (!searchValue) return new Set<string>();
    const v = searchValue.toLowerCase();
    return new Set(flatList.filter((i) => i.title.toLowerCase().includes(v)).map((i) => i.key));
  }, [flatList, searchValue]);

  const antTreeData = useMemo(
    () => toAntTreeData(treeData, matchKeySet, searchValue, checkState),
    [treeData, matchKeySet, searchValue, checkState],
  );

  return (
    <div className="searchable-scope-tree">
      <Input.Search
        className="searchable-scope-tree__search"
        placeholder={searchPlaceholder}
        allowClear
        onChange={(e) => handleSearch(e.target.value)}
        style={{ marginBottom: 8 }}
      />
      <Spin spinning={loading}>
        {antTreeData.length ? (
          <div className="searchable-scope-tree__scroll" style={{ height }}>
            <Tree
              showLine
              checkable
              checkStrictly
              selectable={false}
              expandedKeys={expandedKeys}
              autoExpandParent={autoExpandParent}
              onExpand={(keys) => {
                setExpandedKeys(keys);
                setAutoExpandParent(false);
              }}
              checkedKeys={{
                checked: checkState.checkedKeys,
                halfChecked: checkState.halfCheckedKeys,
              }}
              onCheck={(_, info) => {
                const nextLeaves = toggleScopeTreeSelection(checkState, String(info.node.key));
                onChange?.(buildScopeTreeChangeKeys(treeData, nextLeaves, valueStrategy));
              }}
              treeData={antTreeData}
            />
          </div>
        ) : (
          <Empty description={emptyText} />
        )}
      </Spin>
    </div>
  );
};

export default SearchableScopeTree;
