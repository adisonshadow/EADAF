/**
 * update_plan 增量合并回归（Issue #113）
 *
 * 覆盖：
 * 1. schema 层不再因「已有项只传 id + status」而拒绝（原 bug 形状）
 * 2. merge 差量成功，缺省字段从现有 plan 继承
 * 3. label/title 别名可当 content
 * 4. 首次全量创建 / merge=false 全量替换
 * 5. 真非法输入仍被拒，且错误文案可执行
 * 6. 合并后不变量（至多一个 in_progress）在合并结果上校验
 *
 * 运行：node --import tsx src/registry/updatePlanArgs.verify.ts
 */
import assert from 'node:assert/strict';
import type { PlanItem } from '../types';
import type { ToolResponse } from '../types/toolResponse';
import {
  HARNESS_OPENAI_TOOLS,
  UPDATE_PLAN_TOOL,
  normalizeIncomingPlan,
  registerBuiltinTools,
  unregisterBuiltinTools,
  validateIncomingPlanItems,
  validatePlanInvariants,
} from './builtinTools';
import { beginTurn } from './agentPlanState';
import { invokeFunctionCall } from './functionRegistry';
import { validateToolArgs } from '../utils/validateToolArgs';

const updatePlanParameters = HARNESS_OPENAI_TOOLS.find(
  (tool) => tool.function.name === UPDATE_PLAN_TOOL,
)?.function.parameters as Record<string, unknown> | undefined;
assert.ok(updatePlanParameters, 'HARNESS_OPENAI_TOOLS 必须包含 update_plan');

/** 事故现场的 plan（4 步，进行中在 t3） */
const BASE_PLAN: PlanItem[] = [
  { id: 't1', content: '加载业务数据模型设计 Skill，获取校验与实体查询工具', status: 'completed' },
  { id: 't2', content: '查询 Scope「NLAPP:account」下的实体清单', status: 'completed' },
  { id: 't3', content: '对每个实体逐个执行 bizdata_validate_model 并标记验证通过', status: 'in_progress' },
  { id: 't4', content: '汇总校验结果并向用户交付', status: 'pending' },
];

/* -------------------------------------------------------------------------- */
/* 1) schema 层                                                               */
/* -------------------------------------------------------------------------- */

// 原 bug 形状：只传 id + status 的差量项必须通过客户端 ajv 校验
const deltaValidation = validateToolArgs(
  {
    plan: [
      { id: 't2', status: 'completed' },
      { id: 't3', status: 'completed' },
      { id: 't4', status: 'in_progress' },
    ],
  },
  updatePlanParameters,
);
assert.equal(deltaValidation.valid, true, 'merge 差量项不应再被 schema 拒绝');

// 只有 id 也合法（merge 时其余字段可从现有 plan 继承）
assert.equal(
  validateToolArgs({ plan: [{ id: 't2' }] }, updatePlanParameters).valid,
  true,
  '已有项只传 id 应合法',
);

// id 仍是必填
assert.equal(
  validateToolArgs({ plan: [{ status: 'completed' }] }, updatePlanParameters).valid,
  false,
  'plan 项缺少 id 必须拒绝',
);

/* -------------------------------------------------------------------------- */
/* 2) 归一化 / 校验纯函数                                                       */
/* -------------------------------------------------------------------------- */

{
  const items = normalizeIncomingPlan(
    [
      { id: 't2', status: 'completed' },
      { id: 't3', status: 'completed' },
      { id: 't4', status: 'in_progress' },
    ],
    BASE_PLAN,
    true,
  );
  assert.equal(items.length, 3);
  assert.equal(items[0].content, BASE_PLAN[1].content, 'content 应沿用现有 plan');
  assert.equal(items[1].content, BASE_PLAN[2].content);
  assert.equal(items[2].content, BASE_PLAN[3].content);
  assert.equal(validateIncomingPlanItems(items, true), null);

  const aliasItems = normalizeIncomingPlan(
    [{ id: 't9', label: '用界面词汇写的任务', status: 'pending' }],
    BASE_PLAN,
    true,
  );
  assert.equal(aliasItems[0].content, '用界面词汇写的任务', 'label 应作为 content 别名');

  // 非法 status 不被静默吞掉，保留原值交给校验报错
  const badStatus = normalizeIncomingPlan([{ id: 't2', status: 'done' }], BASE_PLAN, true);
  assert.match(String(validateIncomingPlanItems(badStatus, true)), /status 非法：done/);

  // 合并后不变量：双 in_progress 必须被拦
  const dirty: PlanItem[] = BASE_PLAN.map((item) => ({ ...item }));
  dirty[3] = { ...dirty[3], status: 'in_progress' };
  assert.match(String(validatePlanInvariants(dirty)), /2 个进行中任务/);
  assert.equal(validatePlanInvariants(BASE_PLAN), null);
}

/* -------------------------------------------------------------------------- */
/* 3) handler 端到端                                                           */
/* -------------------------------------------------------------------------- */

registerBuiltinTools();

let turnSeq = 0;

/** 在指定 plan 下执行一次 update_plan（每例独立 turn，互不污染） */
async function runUpdatePlan(
  args: Record<string, unknown>,
  plan: PlanItem[] = BASE_PLAN,
): Promise<ToolResponse> {
  turnSeq += 1;
  const end = beginTurn({
    conversationKey: `verify-update-plan-${turnSeq}`,
    plan: plan.map((item) => ({ ...item })),
    toolOutcomes: [],
    invokedToolNames: new Set<string>(),
  });
  try {
    return (await invokeFunctionCall(UPDATE_PLAN_TOOL, args)) as ToolResponse;
  } finally {
    end();
  }
}

function planOf(res: ToolResponse): PlanItem[] {
  return ((res.data || {}) as { plan?: PlanItem[] }).plan || [];
}

function assertInvalidPlan(res: ToolResponse, pattern: RegExp): void {
  assert.equal(res.kind, 'business_error', `应返回 business_error，实际 ${res.kind}`);
  assert.equal(res.error?.code, 'INVALID_PLAN');
  assert.match(String(res.error?.message), pattern);
}

// 用例 1：merge 差量（事故形状）—— 三段状态推进一次提交
{
  const res = await runUpdatePlan({
    plan: [
      { id: 't2', status: 'completed' },
      { id: 't3', status: 'completed' },
      { id: 't4', status: 'in_progress' },
    ],
  });
  assert.equal(res.kind, 'success', `merge 差量应成功，实际：${res.error?.message}`);
  assert.deepEqual(
    planOf(res).map((item) => `${item.id}:${item.status}`),
    ['t1:completed', 't2:completed', 't3:completed', 't4:in_progress'],
  );
  assert.equal(planOf(res)[3].content, BASE_PLAN[3].content, 'content 应从现有 plan 继承');
}

// 用例 2：已有项只传 id —— 状态与描述都保持不变
{
  const res = await runUpdatePlan({ plan: [{ id: 't2' }], merge: true });
  assert.equal(res.kind, 'success');
  const t2 = planOf(res).find((item) => item.id === 't2');
  assert.equal(t2?.content, BASE_PLAN[1].content);
  assert.equal(t2?.status, 'completed');
}

// 用例 3：label 别名 + 新增项
{
  const current: PlanItem[] = [
    { id: 'a1', content: '旧描述', status: 'completed' },
    { id: 'a2', content: '进行中项', status: 'in_progress' },
  ];
  const res = await runUpdatePlan(
    {
      plan: [
        { id: 'a2', label: '用 label 改写的描述', status: 'completed' },
        { id: 'a3', label: '新增任务（label 别名）', status: 'in_progress' },
      ],
    },
    current,
  );
  assert.equal(res.kind, 'success', `label 别名应被接受，实际：${res.error?.message}`);
  const plan = planOf(res);
  assert.equal(plan.find((item) => item.id === 'a2')?.content, '用 label 改写的描述');
  assert.equal(plan.find((item) => item.id === 'a3')?.content, '新增任务（label 别名）');
}

// 用例 4：首次全量创建（无现有 plan）
{
  const res = await runUpdatePlan(
    {
      plan: [
        { id: 'c1', content: '第一步', status: 'in_progress' },
        { id: 'c2', content: '第二步', status: 'pending' },
      ],
    },
    [],
  );
  assert.equal(res.kind, 'success');
  assert.equal(planOf(res).length, 2);
  assert.equal((res.data as { mode?: string }).mode, 'create');
}

// 用例 5：merge=false 全量替换
{
  const res = await runUpdatePlan({
    merge: false,
    plan: [{ id: 'n1', content: '替换后的唯一一步', status: 'in_progress' }],
  });
  assert.equal(res.kind, 'success');
  assert.deepEqual(
    planOf(res).map((item) => item.id),
    ['n1'],
  );
}

// 用例 6：新增项缺 content —— 仍拒绝，且提示可执行
{
  const res = await runUpdatePlan({ plan: [{ id: 't5', status: 'pending' }] });
  assertInvalidPlan(res, /新增项 t5 缺少 content/);
  assert.deepEqual(
    planOf(res).map((item) => item.id),
    ['t1', 't2', 't3', 't4'],
    '校验失败不得改动现有 plan',
  );
}

// 用例 7：新增项缺 status / status 非法 / id 重复
{
  const noStatus = await runUpdatePlan({ plan: [{ id: 't5', content: '新任务' }] });
  assertInvalidPlan(noStatus, /新增项 t5 缺少 status/);

  const badStatus = await runUpdatePlan({ plan: [{ id: 't2', status: 'done' }] });
  assertInvalidPlan(badStatus, /status 非法：done/);

  const dupIds = await runUpdatePlan({
    plan: [
      { id: 't2', status: 'completed' },
      { id: 't2', status: 'in_progress' },
    ],
  });
  assertInvalidPlan(dupIds, /id 重复：t2/);
}

// 用例 8：合并后双 in_progress（旧实现漏检）—— 必须拒绝并指出旧项
{
  const res = await runUpdatePlan({ plan: [{ id: 't4', status: 'in_progress' }] });
  assertInvalidPlan(res, /2 个进行中任务（t3、t4）/);
  assert.equal(planOf(res).find((item) => item.id === 't3')?.status, 'in_progress');
}

unregisterBuiltinTools();

console.log('updatePlanArgs.verify.ts: all assertions passed');
