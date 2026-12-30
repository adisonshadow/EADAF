/**
 * 权限树勾选态 / 级联纯逻辑回归验证。
 * 运行（frontend 目录）：node --import tsx src/components/SearchableScopeTree/normalizers.verify.ts
 *
 * 覆盖：
 * - 已勾选的历史豁免叶子（disabled）能正确传播为祖先分组的半选 / 勾选态；
 * - 仅由锁定叶子组成的分组勾选框禁用；
 * - 点击分组只级联其下可操作叶子，不改历史豁免勾选态、不勾选不可授权项；
 * - 历史豁免移除后不会被分组级联重新勾选；
 * - 'leaf' / 'all' 两种 valueStrategy 的 onChange 结果。
 */
import assert from 'node:assert/strict';
import {
  buildScopeTreeChangeKeys,
  getDefaultExpandedRootKeys,
  getScopeTreeCheckState,
  toggleScopeTreeSelection,
} from './normalizers';
import type { ScopeTreeNode } from './index';

const tree: ScopeTreeNode[] = [
  {
    key: 'D',
    title: '可操作域',
    children: [
      { key: 'L1', title: '可授权 1', isLeaf: true },
      { key: 'L2', title: '可授权 2', isLeaf: true },
      { key: 'L3', title: '历史豁免', isLeaf: true, disabled: true, lockReason: 'legacy' },
      { key: 'L4', title: '不可授权', isLeaf: true, disabled: true, lockReason: 'nonGrantable' },
    ],
  },
  {
    key: 'MIX',
    title: '仅锁定域',
    children: [
      { key: 'MIX:L', title: '历史豁免', isLeaf: true, disabled: true, lockReason: 'legacy' },
      { key: 'MIX:N', title: '不可授权', isLeaf: true, disabled: true, lockReason: 'nonGrantable' },
    ],
  },
  {
    key: 'NG',
    title: '全部不可授权',
    children: [
      { key: 'NG:1', title: '不可授权 1', isLeaf: true, disabled: true, lockReason: 'nonGrantable' },
      { key: 'NG:2', title: '不可授权 2', isLeaf: true, disabled: true, lockReason: 'nonGrantable' },
    ],
  },
  {
    key: 'E',
    title: '普通域',
    children: [
      { key: 'E1', title: '可授权 1', isLeaf: true },
      { key: 'E2', title: '可授权 2', isLeaf: true },
    ],
  },
];

// 1. 历史豁免已选：D 半选且可操作；仅锁定域按可计数叶子显示勾选 / 未勾选并禁用
{
  const state = getScopeTreeCheckState(tree, ['L3', 'MIX:L', 'E1']);
  assert.deepEqual(state.checkedKeys, ['L3', 'MIX', 'MIX:L', 'E1']);
  assert.deepEqual(state.halfCheckedKeys, ['D', 'E']);
  assert.ok(!state.checkedKeys.includes('NG'));
  assert.ok(!state.halfCheckedKeys.includes('NG'));
  assert.ok(!state.disabledKeys.has('D'));
  assert.ok(!state.disabledKeys.has('E'));
  for (const key of ['MIX', 'NG', 'L3', 'L4', 'MIX:L', 'MIX:N', 'NG:1', 'NG:2']) {
    assert.ok(state.disabledKeys.has(key), `${key} 应禁用`);
  }
  assert.deepEqual(getDefaultExpandedRootKeys(tree, ['L3', 'E1']), ['D', 'E']);
}

// 2. 点击分组 D：只勾选可操作叶子 L1/L2，保留历史豁免 L3，不勾选不可授权 L4
{
  const before = getScopeTreeCheckState(tree, ['L3', 'MIX:L', 'E1']);
  const afterCheck = toggleScopeTreeSelection(before, 'D');
  assert.deepEqual([...afterCheck].sort(), ['E1', 'L1', 'L2', 'L3', 'MIX:L']);
  const afterState = getScopeTreeCheckState(tree, [...afterCheck]);
  assert.ok(afterState.checkedKeys.includes('D'));
  assert.ok(!afterState.checkedKeys.includes('L4'));
  assert.deepEqual(buildScopeTreeChangeKeys(tree, afterCheck, 'leaf'), [
    'L1',
    'L2',
    'L3',
    'MIX:L',
    'E1',
  ]);
  // 全部叶子选中才会带回域 key；D 下 L4 未选，E 下 E2 未选，因此这里只有叶子
  assert.deepEqual(buildScopeTreeChangeKeys(tree, afterCheck, 'all'), [
    'L1',
    'L2',
    'L3',
    'MIX:L',
    'E1',
  ]);

  // 再次点击 D：取消可操作叶子，历史豁免 L3 保持勾选，D 回到半选
  const afterUncheck = toggleScopeTreeSelection(afterState, 'D');
  assert.deepEqual([...afterUncheck].sort(), ['E1', 'L3', 'MIX:L']);
  const uncheckState = getScopeTreeCheckState(tree, [...afterUncheck]);
  assert.ok(uncheckState.halfCheckedKeys.includes('D'));

  // 点击禁用叶子 / 禁用域不改变任何选择
  for (const key of ['L3', 'L4', 'MIX', 'NG']) {
    const noop = toggleScopeTreeSelection(afterState, key);
    assert.deepEqual([...noop].sort(), [...afterState.selectedLeafKeys].sort());
  }
}

// 3. 移除历史豁免 L3 后：点击 D 不会重新勾选 L3；D 因 L3 未选保持半选
{
  const removed = getScopeTreeCheckState(tree, []);
  assert.ok(!removed.checkedKeys.includes('D'));
  assert.ok(!removed.halfCheckedKeys.includes('D'));
  const afterCheck = toggleScopeTreeSelection(removed, 'D');
  assert.deepEqual([...afterCheck].sort(), ['L1', 'L2']);
  const afterState = getScopeTreeCheckState(tree, [...afterCheck]);
  assert.ok(!afterState.checkedKeys.includes('L3'));
  assert.ok(afterState.halfCheckedKeys.includes('D'));
  assert.deepEqual(buildScopeTreeChangeKeys(tree, afterCheck, 'all'), ['L1', 'L2']);
}

// 4. 全部叶子真正选中时，'all' 按「域 + 叶子」返回
{
  const allLeaves = ['L1', 'L2', 'L3', 'L4', 'E1', 'E2'];
  const state = getScopeTreeCheckState(tree, allLeaves);
  assert.ok(state.checkedKeys.includes('D'));
  assert.ok(state.checkedKeys.includes('E'));
  assert.deepEqual(buildScopeTreeChangeKeys(tree, new Set(allLeaves), 'all'), [
    'D',
    'L1',
    'L2',
    'L3',
    'L4',
    'E',
    'E1',
    'E2',
  ]);
  assert.deepEqual(buildScopeTreeChangeKeys(tree, new Set(allLeaves), 'leaf'), allLeaves);
}

console.log('normalizers.verify.ts ok：豁免传播 / 锁定域禁用 / 级联不碰锁定项均已验证');
