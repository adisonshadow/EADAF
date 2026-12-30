import type { ScopeTreeNode } from './index';
import type { ApiServiceDomainTreeItem } from '@/utils/buildApiServiceDomainTree';
import type { BuiltinApiTreeNode } from '@/services/EADAF/api/builtinApis';

/**
 * 业务 API 域树（{ name, isApiNode, code, serviceCount, children }）
 * → 统一 ScopeTreeNode。
 */
export function fromApiDomainTree(items: ApiServiceDomainTreeItem[]): ScopeTreeNode[] {
  return items.map((item) => {
    const isLeaf = !!item.isApiNode || !item.children?.length;
    return {
      key: item.code,
      title: item.name || item.code,
      isLeaf,
      subTitle: item.isApiNode ? item.code : undefined,
      count: item.serviceCount,
      children: item.children?.length ? fromApiDomainTree(item.children) : undefined,
    };
  });
}

/**
 * 内置 API 树（admin 端：{ code, label, isLeaf, children }）
 * → 统一 ScopeTreeNode。
 */
export function fromBuiltinApiTree(nodes: BuiltinApiTreeNode[]): ScopeTreeNode[] {
  return nodes.map((node) => ({
    key: node.code,
    title: node.label || node.code,
    isLeaf: node.isLeaf === true,
    subTitle: node.isLeaf ? node.code : undefined,
    children: node.children?.length ? fromBuiltinApiTree(node.children) : undefined,
  }));
}

/**
 * 默认展开的一级节点：只展开已有勾选内容（自身或后代）的一级分组，未勾选的一级分组默认折叠。
 * 仅影响初始 / 清空搜索后的展开状态；用户手动展开、折叠后以用户操作为准。
 */
export function getDefaultExpandedRootKeys(
  nodes: ScopeTreeNode[],
  value: string[] = [],
): string[] {
  const selected = new Set((value || []).map((key) => String(key)));
  if (!selected.size) return [];
  const hasSelection = (node: ScopeTreeNode): boolean => (
    selected.has(String(node.key)) || (node.children || []).some((child) => hasSelection(child))
  );
  return nodes
    .filter((node) => !!node.children?.length && hasSelection(node))
    .map((node) => String(node.key));
}

function isLeafNode(node: ScopeTreeNode): boolean {
  return !!node.isLeaf || !node.children?.length;
}

/**
 * 树勾选展示态。
 *
 * 为什么不能直接用 rc-tree 的非严格级联：
 * - 历史豁免 / 不可授权叶子的 checkbox 是禁用的，而 rc-tree 的 conductCheck 会跳过
 *   disabled 节点，导致已勾选的历史豁免无法把半选 / 勾选态传播给祖先分组；
 * - 整域都由禁用叶子组成时，域节点看起来仍可勾选，点击却不会有任何变化。
 *
 * 因此这里由前端统一计算：历史豁免叶子（lockReason === 'legacy'）默认参与勾选统计，
 * 不可授权叶子不参与；没有任何可操作叶子的分组勾选框禁用。
 */
export interface ScopeTreeCheckState {
  /** 由 value 展开得到的已选叶子 key（value 中的域 key 会展开为其下叶子） */
  selectedLeafKeys: Set<string>;
  /** 树中全部节点 key（先序） */
  orderedNodeKeys: string[];
  /** 树中全部叶子 key（先序） */
  orderedLeafKeys: string[];
  /** 显示为完全勾选的节点 key（选中的叶子 + 计数项全选的域，先序） */
  checkedKeys: string[];
  /** 显示为半选的域 key（先序） */
  halfCheckedKeys: string[];
  /** 勾选框应禁用的节点 key（显式禁用，或域下没有任何可操作叶子） */
  disabledKeys: Set<string>;
  /** 节点 key → 该节点覆盖的全部叶子 key */
  leafKeysByNode: Map<string, string[]>;
  /** 节点 key → 该节点下可直接勾选（非 disabled）的叶子 key */
  selectableLeafKeysByNode: Map<string, string[]>;
}

export function getScopeTreeCheckState(
  nodes: ScopeTreeNode[],
  value: string[] = [],
): ScopeTreeCheckState {
  const leafKeysByNode = new Map<string, string[]>();
  const selectableLeafKeysByNode = new Map<string, string[]>();
  const orderedNodeKeys: string[] = [];
  const orderedLeafKeys: string[] = [];
  const leafNodeByKey = new Map<string, ScopeTreeNode>();

  /** 先序建立节点索引：全量叶子、可直接勾选叶子 */
  const indexNode = (node: ScopeTreeNode): string[] => {
    orderedNodeKeys.push(String(node.key));
    if (isLeafNode(node)) {
      leafKeysByNode.set(node.key, [node.key]);
      orderedLeafKeys.push(String(node.key));
      leafNodeByKey.set(node.key, node);
      selectableLeafKeysByNode.set(node.key, node.disabled ? [] : [node.key]);
      return [node.key];
    }
    const leaves: string[] = [];
    (node.children || []).forEach((child) => {
      leaves.push(...indexNode(child));
    });
    leafKeysByNode.set(node.key, leaves);
    selectableLeafKeysByNode.set(
      node.key,
      leaves.filter((key) => !leafNodeByKey.get(key)?.disabled),
    );
    return leaves;
  };
  nodes.forEach(indexNode);

  // value 可能只含叶子（平台接口），也可能含域 key（业务 / 事件推送，valueStrategy='all'）
  const selectedLeafKeys = new Set<string>();
  (value || []).forEach((key) => {
    const leaves = leafKeysByNode.get(String(key));
    if (leaves) leaves.forEach((leafKey) => selectedLeafKeys.add(leafKey));
  });

  /**
   * 参与域勾选统计的叶子：
   * - 可操作叶子（非 disabled）始终参与；
   * - 历史豁免叶子即使 disabled 也参与（已选时为勾选，移除后为未勾选）；
   * - 不可授权且未选中的叶子不参与，避免「还有不可授权项未选」把域卡在未选状态；
   * - 兜底：value 里若意外带了 disabled 叶子，也参与统计以保持展示与数据一致。
   */
  const isCountableLeaf = (key: string): boolean => {
    const leaf = leafNodeByKey.get(key);
    if (!leaf) return false;
    return !leaf.disabled || leaf.lockReason === 'legacy' || selectedLeafKeys.has(key);
  };

  const checkedKeys: string[] = [];
  const halfCheckedKeys: string[] = [];
  const disabledKeys = new Set<string>();

  const walk = (list: ScopeTreeNode[]) => {
    list.forEach((node) => {
      if (isLeafNode(node)) {
        if (node.disabled) disabledKeys.add(node.key);
        if (selectedLeafKeys.has(node.key)) checkedKeys.push(String(node.key));
        return;
      }
      const leaves = leafKeysByNode.get(node.key) || [];
      const selectable = selectableLeafKeysByNode.get(node.key) || [];
      if (node.disabled || selectable.length === 0) disabledKeys.add(node.key);
      const countable = leaves.filter(isCountableLeaf);
      const checkedCount = countable.filter((key) => selectedLeafKeys.has(key)).length;
      if (countable.length > 0 && checkedCount === countable.length) {
        checkedKeys.push(String(node.key));
      } else if (checkedCount > 0) {
        halfCheckedKeys.push(String(node.key));
      }
      walk(node.children || []);
    });
  };
  walk(nodes);

  return {
    selectedLeafKeys,
    orderedNodeKeys,
    orderedLeafKeys,
    checkedKeys,
    halfCheckedKeys,
    disabledKeys,
    leafKeysByNode,
    selectableLeafKeysByNode,
  };
}

/**
 * 点击节点后的下一组叶子选择：
 * - 叶子：可操作叶子直接切换；禁用叶子（历史豁免 / 不可授权）不变化；
 * - 域：只切换其下可操作叶子。全部可操作叶子已选时取消它们，否则全部选中；
 *   历史豁免保持原有勾选态，不可授权项永远不会被级联勾选。
 */
export function toggleScopeTreeSelection(
  state: ScopeTreeCheckState,
  nodeKey: string,
): Set<string> {
  const next = new Set(state.selectedLeafKeys);
  if (state.disabledKeys.has(nodeKey)) return next;
  const selectable = state.selectableLeafKeysByNode.get(nodeKey);
  if (!selectable?.length) return next;
  const allSelected = selectable.every((key) => next.has(key));
  selectable.forEach((key) => {
    if (allSelected) next.delete(key);
    else next.add(key);
  });
  return next;
}

/**
 * 把下一组叶子选择转成 onChange 值：
 * - 'leaf'：只返回选中的叶子；
 * - 'all'：返回选中的叶子 + 全部叶子均选中的域（保持原「域 + 叶子」约定）。
 */
export function buildScopeTreeChangeKeys(
  nodes: ScopeTreeNode[],
  selectedLeafKeys: Iterable<string>,
  valueStrategy: 'leaf' | 'all',
): string[] {
  const state = getScopeTreeCheckState(nodes, [...selectedLeafKeys]);
  if (valueStrategy === 'leaf') {
    return state.orderedLeafKeys.filter((key) => state.selectedLeafKeys.has(key));
  }
  const checkedSet = new Set(state.checkedKeys);
  return state.orderedNodeKeys.filter((key) => {
    if (state.selectedLeafKeys.has(key)) return true;
    if (!checkedSet.has(key)) return false;
    const leaves = state.leafKeysByNode.get(key) || [];
    return leaves.length > 0 && leaves.every((leafKey) => state.selectedLeafKeys.has(leafKey));
  });
}
