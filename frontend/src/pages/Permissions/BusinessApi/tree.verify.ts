/**
 * 业务 API 用户权限：分组行三态勾选纯逻辑回归验证。
 * 运行（frontend 目录）：node --import tsx src/pages/Permissions/BusinessApi/tree.verify.ts
 */
import assert from 'node:assert/strict';
import {
  buildBusinessSelectionContext,
  getBusinessGroupSelectionState,
  resolveBusinessLeafScope,
  toBusinessApiLeaf,
  type BusinessApiLeaf,
  type BusinessDomainRow,
  type BusinessPrefixRow,
} from './tree';

function leaf(code: string, domain: string, status = 'ACTIVE'): BusinessApiLeaf {
  return toBusinessApiLeaf({
    scopeType: 'BUSINESS_API',
    scopeCode: code,
    name: code,
    domain,
    status,
  });
}

function domainRow(
  prefix: string,
  domain: string,
  children: BusinessApiLeaf[],
  loaded = true,
): BusinessDomainRow {
  return {
    key: `domain:${domain}`,
    rowType: 'domain',
    prefix,
    domain,
    name: domain,
    apiCount: children.length,
    grantedApiCount: 0,
    loaded,
    loading: false,
    failed: false,
    children,
  };
}

function prefixRow(
  prefix: string,
  domains: BusinessDomainRow[],
  apiCount = domains.reduce((total, item) => total + item.apiCount, 0),
): BusinessPrefixRow {
  return {
    key: `prefix:${prefix}`,
    rowType: 'prefix',
    prefix,
    name: prefix,
    apiCount,
    domainCount: domains.length,
    grantedApiCount: 0,
    grantedDomainCount: 0,
    children: domains,
  };
}

const a1 = leaf('P:dom:A1', 'P:dom');
const a2 = leaf('P:dom:A2', 'P:dom');
const inactive = leaf('P:dom:Disabled', 'P:dom', 'DISABLED');
const pOther = leaf('P:other:B1', 'P:other');

// 叶子 / 域的归属推导
assert.deepEqual(resolveBusinessLeafScope(a1), { prefix: 'P', domain: 'P:dom' });
assert.deepEqual(resolveBusinessLeafScope({ scopeCode: 'P:dom:A1' }), {
  prefix: 'P',
  domain: 'P:dom',
});

// 未加载的域仍可点击（不能禁用）；没有任何下级已选时显示未选
{
  const unloaded = domainRow('P', 'P:dom', [], false);
  const state = getBusinessGroupSelectionState(unloaded, buildBusinessSelectionContext([]));
  assert.deepEqual(state, { checked: false, indeterminate: false, disabled: false });

  // 搜索结果里已选、但该域尚未加载：显示部分已选
  const selectedOther = getBusinessGroupSelectionState(
    unloaded,
    buildBusinessSelectionContext([a1]),
  );
  assert.deepEqual(selectedOther, { checked: false, indeterminate: true, disabled: false });
}

// 已加载的域：按启用 API 的三态统计，停用 API 不参与「全部已选」
{
  const domain = domainRow('P', 'P:dom', [a1, a2, inactive]);
  assert.deepEqual(getBusinessGroupSelectionState(domain, buildBusinessSelectionContext([])), {
    checked: false,
    indeterminate: false,
    disabled: false,
  });
  assert.deepEqual(
    getBusinessGroupSelectionState(domain, buildBusinessSelectionContext([a1])),
    { checked: false, indeterminate: true, disabled: false },
  );
  assert.deepEqual(
    getBusinessGroupSelectionState(domain, buildBusinessSelectionContext([a1, a2])),
    { checked: true, indeterminate: false, disabled: false },
  );
  assert.deepEqual(
    getBusinessGroupSelectionState(domain, buildBusinessSelectionContext([a1, a2, inactive])),
    { checked: true, indeterminate: false, disabled: false },
  );
  // 只有停用 API 的域：禁用，避免可点却无任何勾选目标
  const onlyInactive = domainRow('P', 'P:dom', [inactive]);
  assert.deepEqual(
    getBusinessGroupSelectionState(onlyInactive, buildBusinessSelectionContext([])),
    { checked: false, indeterminate: false, disabled: true },
  );
}

// 前缀：存在未加载业务域时不能误显示为「全部已选」，但可显示部分已选
{
  const loadedDomain = domainRow('P', 'P:dom', [a1, a2]);
  const unloadedDomain = domainRow('P', 'P:other', [], false);
  const prefix = prefixRow('P', [loadedDomain, unloadedDomain], 5);

  assert.deepEqual(getBusinessGroupSelectionState(prefix, buildBusinessSelectionContext([])), {
    checked: false,
    indeterminate: false,
    disabled: false,
  });
  assert.deepEqual(
    getBusinessGroupSelectionState(prefix, buildBusinessSelectionContext([a1])),
    { checked: false, indeterminate: true, disabled: false },
  );
  // 搜索结果里选中了未加载域下的叶子，也要反映为部分已选
  assert.deepEqual(
    getBusinessGroupSelectionState(prefix, buildBusinessSelectionContext([a1, pOther])),
    { checked: false, indeterminate: true, disabled: false },
  );
  // 已加载域全部选中，但还有一个域未加载：仍不是「全部已选」
  assert.deepEqual(
    getBusinessGroupSelectionState(prefix, buildBusinessSelectionContext([a1, a2])),
    { checked: false, indeterminate: true, disabled: false },
  );
}

// 前缀下所有域都加载后的三态
{
  const otherLeaves = [pOther, leaf('P:other:B2', 'P:other')];
  const prefix = prefixRow('P', [
    domainRow('P', 'P:dom', [a1, a2]),
    domainRow('P', 'P:other', otherLeaves),
  ]);
  assert.deepEqual(
    getBusinessGroupSelectionState(prefix, buildBusinessSelectionContext([a1])),
    { checked: false, indeterminate: true, disabled: false },
  );
  assert.deepEqual(
    getBusinessGroupSelectionState(prefix, buildBusinessSelectionContext([a1, a2, ...otherLeaves])),
    { checked: true, indeterminate: false, disabled: false },
  );
  const inactivePrefix = prefixRow('P', [domainRow('P', 'P:dom', [inactive])]);
  assert.deepEqual(
    getBusinessGroupSelectionState(inactivePrefix, buildBusinessSelectionContext([])),
    { checked: false, indeterminate: false, disabled: true },
  );
}

// 叶子自身的三态（供统一 helper 调用）
assert.equal(
  getBusinessGroupSelectionState(a1, buildBusinessSelectionContext([a1])).checked,
  true,
);
assert.equal(
  getBusinessGroupSelectionState(a1, buildBusinessSelectionContext([a2])).checked,
  false,
);

console.log('tree.verify.ts ok：业务 API 分组未选 / 已选 / 部分已选 / 未加载域 / 停用 API 均已验证');
