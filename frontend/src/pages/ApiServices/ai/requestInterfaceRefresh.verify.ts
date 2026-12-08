/**
 * 请求参数结构生成器 + 「按实体刷新文档」判定回归（issue：实体字段改名后重发布不刷新文档）
 *
 * 运行（frontend 目录）：node --import tsx src/pages/ApiServices/ai/requestInterfaceRefresh.verify.ts
 */
import assert from 'node:assert/strict';
import {
  buildRequestParameterInterface,
  planRefreshRequestInterface,
} from './requestInterfaceLogic';

function field(
  fieldKey: string,
  options: { type?: string; nullable?: boolean; label?: string; enumCode?: string } = {},
): API.BusinessDataField {
  const columnInfo: Record<string, unknown> = {
    type: options.type || 'varchar',
    label: options.label,
    nullable: options.nullable,
  };
  if (options.enumCode) {
    columnInfo.extendType = 'adb-enum';
    columnInfo.enumConfig = { enumCode: options.enumCode };
  }
  return { fieldKey, columnInfo } as unknown as API.BusinessDataField;
}

const fields = [
  field('id', { type: 'uuid', nullable: false }),
  field('target_ref', { nullable: false, label: '操作对象引用' }),
  field('op_type', { nullable: true, enumCode: 'NLAPP:OpType', label: '操作类型' }),
  field('created_at', { type: 'timestamptz', nullable: false }),
];

/* 1) insertOne：body 用最新字段名，排除系统字段，枚举生成类型别名 */
{
  const text = buildRequestParameterInterface('insertOne', fields);
  assert.match(text, /interface RequestParams/);
  assert.match(text, /body: \{/);
  assert.match(text, /target_ref: string;/);
  assert.match(text, /op_type\?: OpType;/);
  assert.match(text, /type OpType = getADBEnumByCode<"NLAPP:OpType">;/);
  assert.equal(text.includes('target_id'), false, '不应再输出旧字段名');
  assert.equal(text.includes('created_at'), false, '系统字段不应进入请求体');
}

/* 2) updateOne：body 全部可选，必须带 id */
{
  const text = buildRequestParameterInterface('updateOne', fields);
  assert.match(text, /id: string;/);
  assert.match(text, /body\?: \{/);
  assert.match(text, /target_ref\?: string;/);
}

/* 3) 空字段：退化为索引签名，不产出非法 TS */
{
  const text = buildRequestParameterInterface('create', []);
  assert.match(text, /\[key: string\]: unknown;/);
}

/* 4) refresh 判定：sql + operation + 实体字段 → 生成最新文档 */
{
  const plan = planRefreshRequestInterface({
    scriptMode: 'sql',
    operation: 'insertOne',
    fields,
  });
  assert.ok('requestParameterInterface' in plan, '应可刷新');
  if ('requestParameterInterface' in plan) {
    assert.equal(plan.operation, 'insertOne');
    assert.match(plan.requestParameterInterface, /target_ref: string;/);
  }
}

/* 5) refresh 跳过：typescript 自定义接口 / 无 operation / 无实体字段 */
{
  const tsPlan = planRefreshRequestInterface({
    scriptMode: 'typescript',
    operation: 'customPush',
    fields,
  });
  assert.ok('skipReason' in tsPlan);
  if ('skipReason' in tsPlan) assert.match(tsPlan.skipReason, /typescript/);

  const noOpPlan = planRefreshRequestInterface({ scriptMode: 'sql', operation: '', fields });
  assert.ok('skipReason' in noOpPlan);

  const noFieldPlan = planRefreshRequestInterface({ scriptMode: 'sql', operation: 'find', fields: [] });
  assert.ok('skipReason' in noFieldPlan);
}

console.log('requestInterfaceRefresh.verify.ts: 通过');
