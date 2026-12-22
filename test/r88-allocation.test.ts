/**
 * r88：计划分配模型（solo / team）推导、solo 角色约束与 build/extend/revise 接线。
 * 只测纯函数与纯计划构造，不碰磁盘/网络/宿主。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { deriveAllocation, validateSoloRoles } from '../src/host/plan/allocation.ts'
import type { AllocationTask } from '../src/host/plan/allocation.ts'
import { buildPlan, extendPlan, revisePlan } from '../src/host/plan/plan.ts'
import type { PlanDraftTask } from '../src/host/plan/plan.ts'
import { DEFAULT_MAX_CONCURRENT, MAX_CONCURRENT_LIMIT } from '../src/host/config.ts'
import type { Plan, PlanTask } from '../src/shared/types.ts'

const NOW = 1_700_000_000_000

function draftTask(id: string, roleId: string, extra: Partial<PlanDraftTask> = {}): PlanDraftTask {
  return { id, title: `任务 ${id}`, roleId, acceptance: `exit ${id}`, dependsOn: [], ...extra }
}

function planTask(id: string, roleId: string, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务 ${id}`,
    roleId,
    acceptance: `exit ${id}`,
    dependsOn: [],
    status: 'pending',
    ...extra,
  }
}

function soloPlan(over: Partial<Plan> = {}): Plan {
  return {
    runId: 'run-r88',
    sessionId: 'session-1',
    createdAt: NOW - 1000,
    status: 'draft',
    tasks: [planTask('t1', 'dev'), planTask('t2', 'dev', { dependsOn: ['t1'] })],
    maxConcurrent: 1,
    allocation: 'solo',
    allocationReason: 'solo 计划：单 agent 串行',
    revisions: [],
    ...over,
  }
}

function teamPlan(over: Partial<Plan> = {}): Plan {
  return soloPlan({
    tasks: [planTask('t1', 'dev'), planTask('t2', 'qa', { dependsOn: ['t1'] })],
    maxConcurrent: 3,
    allocation: 'team',
    allocationReason: 'team 计划：多 agent 协作',
    ...over,
  })
}

/** 旧计划：r88 之前落盘的形状，没有 allocation / allocationReason 字段。 */
function legacyPlan(over: Partial<Plan> = {}): Plan {
  return {
    runId: 'run-legacy',
    sessionId: 'session-1',
    createdAt: NOW - 1000,
    status: 'draft',
    tasks: [planTask('t1', 'dev'), planTask('t2', 'dev', { dependsOn: ['t1'] })],
    maxConcurrent: 3,
    revisions: [],
    ...over,
  }
}

// ───────────────────────────── deriveAllocation ─────────────────────────────

test('deriveAllocation：0 / 1 张卡 → solo（理由含“单 agent”）', () => {
  const empty = deriveAllocation([])
  assert.equal(empty.allocation, 'solo')
  assert.match(empty.reason, /单 agent/)

  const single = deriveAllocation([{ id: 't1', roleId: 'dev' }])
  assert.equal(single.allocation, 'solo')
  assert.match(single.reason, /单 agent/)
})

test('deriveAllocation：多角色 → team（即使任务互相依赖）', () => {
  const decision = deriveAllocation([
    { id: 't1', roleId: 'dev' },
    { id: 't2', roleId: 'qa', dependsOn: ['t1'] },
  ])
  assert.equal(decision.allocation, 'team')
  assert.match(decision.reason, /多 agent/)
  assert.match(decision.reason, /并行/)
  assert.match(decision.reason, /dev/)
  assert.match(decision.reason, /qa/)
})

test('deriveAllocation：同角色、依赖互不可达、写域非空且不冲突 → team', () => {
  const decision = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['src/a.ts'] },
    { id: 't2', roleId: 'dev', writeScopes: ['src/b.ts'] },
  ])
  assert.equal(decision.allocation, 'team')
  assert.match(decision.reason, /多 agent/)
  assert.match(decision.reason, /并行/)
  assert.match(decision.reason, /t1/)
  assert.match(decision.reason, /t2/)
})

test('deriveAllocation：同角色存在直接或传递依赖 → solo', () => {
  const direct = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'], dependsOn: ['t1'] },
  ])
  assert.equal(direct.allocation, 'solo')
  assert.match(direct.reason, /单 agent/)

  const reverse = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'], dependsOn: ['t2'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'] },
  ])
  assert.equal(reverse.allocation, 'solo', '依赖方向反过来也算可达')

  const transitive = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'], dependsOn: ['t1'] },
    { id: 't3', roleId: 'dev', writeScopes: ['c'], dependsOn: ['t2'] },
  ])
  assert.equal(transitive.allocation, 'solo', 't1 与 t3 经 t2 传递可达，不能只看直接依赖')
})

test('deriveAllocation：共享上游/下游但彼此不可达的同角色任务仍判 team', () => {
  const siblings = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'], dependsOn: ['t1'] },
    { id: 't3', roleId: 'dev', writeScopes: ['c'], dependsOn: ['t1'] },
  ])
  assert.equal(siblings.allocation, 'team', 't2 与 t3 都依赖 t1，但互不依赖 → 可并行')
  assert.match(siblings.reason, /t2/)
  assert.match(siblings.reason, /t3/)

  const sharedSuccessor = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'] },
    { id: 't3', roleId: 'dev', writeScopes: ['c'], dependsOn: ['t1', 't2'] },
  ])
  assert.equal(sharedSuccessor.allocation, 'team')
  assert.match(sharedSuccessor.reason, /t1/)
  assert.match(sharedSuccessor.reason, /t2/)
})

test('deriveAllocation：依赖成环时终止，不把环上任务误判为可并行', () => {
  const decision = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'], dependsOn: ['t2'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'], dependsOn: ['t1'] },
  ])
  assert.equal(decision.allocation, 'solo')
  assert.match(decision.reason, /单 agent/)
})

test('deriveAllocation：未知/重复依赖 id 被安全忽略', () => {
  const decision = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'], dependsOn: ['ghost', 'ghost'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'] },
  ])
  assert.equal(decision.allocation, 'team')
})

test('deriveAllocation：同角色写域冲突（同路径 / 目录边界）→ solo', () => {
  const same = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['src/shared/types.ts'] },
    { id: 't2', roleId: 'dev', writeScopes: ['src/shared/types.ts'] },
  ])
  assert.equal(same.allocation, 'solo')
  assert.match(same.reason, /单 agent/)

  const nested = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['src/host'] },
    { id: 't2', roleId: 'dev', writeScopes: ['src/host/plan/plan.ts'] },
  ])
  assert.equal(nested.allocation, 'solo', '目录与目录内文件算冲突')
})

test('deriveAllocation：目录边界不冲突（src/host vs src/hostile.ts）→ team', () => {
  const decision = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['src/host'] },
    { id: 't2', roleId: 'dev', writeScopes: ['src/hostile.ts'] },
  ])
  assert.equal(decision.allocation, 'team')
})

test('deriveAllocation：任一方写域为空 / 只有空白 → solo（无法证明可并行）', () => {
  const oneEmpty = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['src/a.ts'] },
    { id: 't2', roleId: 'dev' },
  ])
  assert.equal(oneEmpty.allocation, 'solo')
  assert.match(oneEmpty.reason, /单 agent/)

  const blank = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['   ', ''] },
    { id: 't2', roleId: 'dev', writeScopes: ['src/b.ts'] },
  ])
  assert.equal(blank.allocation, 'solo')

  const bothEmpty = deriveAllocation([
    { id: 't1', roleId: 'dev' },
    { id: 't2', roleId: 'dev' },
  ])
  assert.equal(bothEmpty.allocation, 'solo')
})

test('deriveAllocation：角色首尾空白归一后视为同一角色', () => {
  const decision = deriveAllocation([
    { id: 't1', roleId: '  dev  ', writeScopes: ['src/a.ts'] },
    { id: 't2', roleId: 'dev', writeScopes: ['src/b.ts'] },
  ])
  assert.equal(decision.allocation, 'team')
})

test('deriveAllocation：角色全缺省 → solo（保守串行）', () => {
  const decision = deriveAllocation([
    { id: 't1', writeScopes: ['src/a.ts'] },
    { id: 't2', writeScopes: ['src/b.ts'] },
  ])
  assert.equal(decision.allocation, 'solo')
  assert.match(decision.reason, /单 agent/)
})

test('deriveAllocation：同角色 3 张卡里存在一对可并行即 team', () => {
  const decision = deriveAllocation([
    { id: 't1', roleId: 'dev', writeScopes: ['a'] },
    { id: 't2', roleId: 'dev', writeScopes: ['b'], dependsOn: ['t1'] },
    { id: 't3', roleId: 'dev', writeScopes: ['c'] },
  ])
  assert.equal(decision.allocation, 'team')
  assert.match(decision.reason, /t1/)
  assert.match(decision.reason, /t3/)
})

test('deriveAllocation 不修改入参数组与任务对象', () => {
  const tasks: AllocationTask[] = [
    { id: 't1', roleId: 'dev', dependsOn: [], writeScopes: ['src/a.ts'] },
    { id: 't2', roleId: 'dev', dependsOn: [], writeScopes: ['src/b.ts'] },
  ]
  const before = JSON.stringify(tasks)
  deriveAllocation(tasks)
  assert.equal(JSON.stringify(tasks), before)
})

// ───────────────────────────── validateSoloRoles ────────────────────────────

test('validateSoloRoles：空任务 / 单角色（含空白角色）通过', () => {
  assert.deepEqual(validateSoloRoles([]), { ok: true })
  assert.deepEqual(
    validateSoloRoles([
      { id: 't1', roleId: 'dev' },
      { id: 't2', roleId: ' dev ' },
    ]),
    { ok: true },
  )
})

test('validateSoloRoles：多角色拒绝，理由含 solo/单 agent/角色名/任务 id', () => {
  const result = validateSoloRoles([
    { id: 't1', roleId: 'dev' },
    { id: 't2', roleId: 'qa' },
  ])
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /solo/)
  assert.match(result.reason, /单 agent/)
  assert.match(result.reason, /dev/)
  assert.match(result.reason, /qa/)
  assert.match(result.reason, /t1/)
  assert.match(result.reason, /t2/)
})

test('validateSoloRoles：传入 lockedRoleId 时，换角色即拒绝（哪怕只剩一个任务）', () => {
  const locked = validateSoloRoles(
    [
      { id: 't1', roleId: 'dev' },
      { id: 't2', roleId: 'qa' },
    ],
    'dev',
  )
  assert.equal(locked.ok, false)
  if (!locked.ok) {
    assert.match(locked.reason, /solo/)
    assert.match(locked.reason, /单 agent/)
    assert.match(locked.reason, /dev/)
    assert.match(locked.reason, /qa/)
    assert.match(locked.reason, /t2/)
  }

  const switched = validateSoloRoles([{ id: 't1', roleId: 'qa' }], 'dev')
  assert.equal(switched.ok, false)
  if (!switched.ok) {
    assert.match(switched.reason, /dev/)
    assert.match(switched.reason, /qa/)
  }

  assert.deepEqual(validateSoloRoles([{ id: 't1', roleId: 'dev' }], 'dev'), { ok: true })
  assert.deepEqual(validateSoloRoles([], 'dev'), { ok: true })
})

test('validateSoloRoles 不修改入参', () => {
  const tasks: AllocationTask[] = [
    { id: 't1', roleId: 'dev' },
    { id: 't2', roleId: 'qa' },
  ]
  const before = JSON.stringify(tasks)
  validateSoloRoles(tasks, 'dev')
  validateSoloRoles(tasks)
  assert.equal(JSON.stringify(tasks), before)
})

test('allocation.ts 保持纯函数边界：只 import types/scope，无 IO/宿主引用', () => {
  const source = readFileSync(new URL('../src/host/plan/allocation.ts', import.meta.url), 'utf8')
  const imports = [...source.matchAll(/^import\s+(?:type\s+)?[^\n]*from\s+'([^']+)'/gm)].map(
    (match) => match[1],
  )
  assert.deepEqual(imports.sort(), ['./scope.ts', '../../shared/types.ts'].sort())
  assert.doesNotMatch(source, /node:fs|node:path|\bprocess\.|\bDate\.now\b|\bMath\.random\b/)
})

// ───────────────────────────── buildPlan ────────────────────────────────────

test('buildPlan：单任务缺省推导 solo，强制 maxConcurrent=1 并落盘理由', () => {
  const result = buildPlan(
    { sessionId: 's1', maxConcurrent: 6, tasks: [draftTask('t1', 'dev')] },
    'run-1',
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'solo')
  assert.equal(result.plan.maxConcurrent, 1, 'solo 必须强制 maxConcurrent=1（即使草稿写了 6）')
  assert.match(String(result.plan.allocationReason), /单 agent/)
  assert.ok(String(result.plan.allocationReason).trim().length > 0)

  const defaulted = buildPlan({ sessionId: 's1', tasks: [draftTask('t1', 'dev')] }, 'run-2', NOW)
  assert.equal(defaulted.ok, true)
  if (defaulted.ok) {
    assert.equal(defaulted.plan.maxConcurrent, 1)
    assert.equal(defaulted.plan.allocation, 'solo')
  }
})

test('buildPlan：多角色推导 team，maxConcurrent 按原规则夹取', () => {
  const defaulted = buildPlan(
    { sessionId: 's1', tasks: [draftTask('t1', 'dev'), draftTask('t2', 'qa')] },
    'run-1',
    NOW,
  )
  assert.equal(defaulted.ok, true)
  if (!defaulted.ok) return
  assert.equal(defaulted.plan.allocation, 'team')
  assert.match(String(defaulted.plan.allocationReason), /多 agent/)
  assert.match(String(defaulted.plan.allocationReason), /并行/)
  assert.equal(defaulted.plan.maxConcurrent, DEFAULT_MAX_CONCURRENT)

  const explicit = buildPlan(
    { sessionId: 's1', maxConcurrent: 5, tasks: [draftTask('t1', 'dev'), draftTask('t2', 'qa')] },
    'run-2',
    NOW,
  )
  assert.equal(explicit.ok, true)
  if (explicit.ok) assert.equal(explicit.plan.maxConcurrent, 5)

  const clamped = buildPlan(
    { sessionId: 's1', maxConcurrent: 99, tasks: [draftTask('t1', 'dev'), draftTask('t2', 'qa')] },
    'run-3',
    NOW,
  )
  assert.equal(clamped.ok, true)
  if (clamped.ok) assert.equal(clamped.plan.maxConcurrent, MAX_CONCURRENT_LIMIT)

  const low = buildPlan(
    { sessionId: 's1', maxConcurrent: 0, tasks: [draftTask('t1', 'dev'), draftTask('t2', 'qa')] },
    'run-4',
    NOW,
  )
  assert.equal(low.ok, true)
  if (low.ok) assert.equal(low.plan.maxConcurrent, 1)
})

test('buildPlan：同角色可并行写域推导 team 并尊重并发上限', () => {
  const result = buildPlan(
    {
      sessionId: 's1',
      maxConcurrent: 4,
      tasks: [
        draftTask('t1', 'dev', { writeScopes: ['src/a.ts'] }),
        draftTask('t2', 'dev', { writeScopes: ['src/b.ts'] }),
      ],
    },
    'run-1',
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'team')
  assert.match(String(result.plan.allocationReason), /并行/)
  assert.match(String(result.plan.allocationReason), /多 agent/)
  assert.equal(result.plan.maxConcurrent, 4)
})

test('buildPlan：同角色但依赖 / 写域冲突 / 写域为空 → 推导 solo 并强制 maxConcurrent=1', () => {
  const cases: PlanDraftTask[][] = [
    [
      draftTask('t1', 'dev', { writeScopes: ['src/a.ts'] }),
      draftTask('t2', 'dev', { writeScopes: ['src/b.ts'], dependsOn: ['t1'] }),
    ],
    [
      draftTask('t1', 'dev', { writeScopes: ['src/a.ts'] }),
      draftTask('t2', 'dev', { writeScopes: ['src/a.ts'] }),
    ],
    [draftTask('t1', 'dev'), draftTask('t2', 'dev')],
  ]
  cases.forEach((tasks, index) => {
    const result = buildPlan({ sessionId: 's1', maxConcurrent: 6, tasks }, `run-${index}`, NOW)
    assert.equal(result.ok, true, `用例 ${index} 应构建成功`)
    if (!result.ok) return
    assert.equal(result.plan.allocation, 'solo', `用例 ${index} 应推导 solo`)
    assert.equal(result.plan.maxConcurrent, 1, `用例 ${index} maxConcurrent 必须为 1`)
    assert.match(String(result.plan.allocationReason), /单 agent/)
    assert.ok(String(result.plan.allocationReason).trim().length > 0)
  })
})

test('buildPlan：显式 solo 但多角色 → ok:false，理由含 solo/角色名，入参零副作用', () => {
  const draft = {
    sessionId: 's1',
    allocation: 'solo' as const,
    tasks: [draftTask('t1', 'dev'), draftTask('t2', 'qa')],
  }
  const before = JSON.stringify(draft)
  const result = buildPlan(draft, 'run-1', NOW)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /solo/)
  assert.match(result.reason, /单 agent/)
  assert.match(result.reason, /dev/)
  assert.match(result.reason, /qa/)
  assert.match(result.reason, /t1/)
  assert.match(result.reason, /t2/)
  assert.equal(JSON.stringify(draft), before)
})

test('buildPlan：显式 solo 优先于推导，且强制 maxConcurrent=1', () => {
  const result = buildPlan(
    {
      sessionId: 's1',
      allocation: 'solo',
      maxConcurrent: 6,
      tasks: [
        draftTask('t1', 'dev', { writeScopes: ['src/a.ts'] }),
        draftTask('t2', 'dev', { writeScopes: ['src/b.ts'] }),
      ],
    },
    'run-1',
    NOW,
  )
  assert.equal(result.ok, true, '同角色多任务显式 solo 合法')
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'solo', '显式 solo 优先于可并行的推导结果')
  assert.equal(result.plan.maxConcurrent, 1)
  assert.match(String(result.plan.allocationReason), /solo/)
  assert.match(String(result.plan.allocationReason), /单 agent/)
})

test('buildPlan：显式 team 优先于推导（同角色串行任务也保留 team）', () => {
  const result = buildPlan(
    {
      sessionId: 's1',
      allocation: 'team',
      maxConcurrent: 4,
      tasks: [
        draftTask('t1', 'dev', { writeScopes: ['src/a.ts'] }),
        draftTask('t2', 'dev', { writeScopes: ['src/b.ts'], dependsOn: ['t1'] }),
      ],
    },
    'run-1',
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'team')
  assert.equal(result.plan.maxConcurrent, 4)
  assert.match(String(result.plan.allocationReason), /team/)
  assert.match(String(result.plan.allocationReason), /多 agent/)
})

test('buildPlan：仅 1 张卡即使传 team 也按 solo，并在理由里说明', () => {
  const result = buildPlan(
    { sessionId: 's1', allocation: 'team', maxConcurrent: 6, tasks: [draftTask('t1', 'dev')] },
    'run-1',
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'solo')
  assert.equal(result.plan.maxConcurrent, 1)
  const reason = String(result.plan.allocationReason)
  assert.match(reason, /team/)
  assert.match(reason, /solo/)
  assert.match(reason, /1 张/)
  assert.match(reason, /单 agent/)
})

test('buildPlan：非法 allocation 值被拒绝，不静默降级', () => {
  const result = buildPlan(
    {
      sessionId: 's1',
      allocation: 'swarm' as never,
      tasks: [draftTask('t1', 'dev'), draftTask('t2', 'qa')],
    },
    'run-1',
    NOW,
  )
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /solo/)
  assert.match(result.reason, /team/)
})

// ───────────────────────────── extendPlan ───────────────────────────────────

test('extendPlan：solo 计划只允许追加同角色任务，allocation 字段保持', () => {
  const plan = soloPlan()
  const result = extendPlan(plan, [draftTask('t3', 'dev', { writeScopes: ['src/c.ts'] })], NOW)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.added, ['t3'])
  assert.equal(result.plan.allocation, 'solo')
  assert.equal(result.plan.allocationReason, plan.allocationReason)
  assert.equal(result.plan.maxConcurrent, 1)
  assert.equal(result.plan.tasks.length, 3)
})

test('extendPlan：solo 计划拒绝其它角色的任务（人话理由 + 原计划不动）', () => {
  const plan = soloPlan()
  const before = JSON.stringify(plan)
  const result = extendPlan(plan, [draftTask('t3', 'qa')], NOW)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /solo/)
  assert.match(result.reason, /单 agent/)
  assert.match(result.reason, /dev/)
  assert.match(result.reason, /qa/)
  assert.match(result.reason, /t3/)
  assert.equal(JSON.stringify(plan), before)
})

test('extendPlan：solo 计划批量追加含其它角色 → 整批拒绝（原子）', () => {
  const plan = soloPlan()
  const before = JSON.stringify(plan)
  const result = extendPlan(plan, [draftTask('t3', 'dev'), draftTask('t4', 'qa')], NOW)
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.match(result.reason, /qa/)
    assert.match(result.reason, /t4/)
  }
  assert.equal(JSON.stringify(plan), before)
  assert.equal(plan.tasks.length, 2)
})

test('extendPlan：solo 计划重复指纹进 skipped，不触发角色拒绝', () => {
  const plan = soloPlan({
    tasks: [
      planTask('t1', 'dev', { title: '重复任务', acceptance: 'exit 0' }),
      planTask('t2', 'dev', { title: '原任务', acceptance: 'exit 0', dependsOn: ['t1'] }),
    ],
  })
  const result = extendPlan(
    plan,
    [draftTask('', 'dev', { title: '重复任务', acceptance: 'exit 0', dependsOn: [] })],
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.added, [])
  assert.deepEqual(result.skipped, ['重复任务'])
  assert.equal(result.plan.tasks.length, 2)
  assert.equal(result.plan.allocation, 'solo')
})

test('extendPlan：team 计划可以追加其它角色的任务', () => {
  const plan = teamPlan()
  const result = extendPlan(plan, [draftTask('t3', 'dev')], NOW)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.added, ['t3'])
  assert.equal(result.plan.allocation, 'team')
  assert.equal(result.plan.maxConcurrent, 3)
  assert.equal(result.plan.tasks.length, 3)
})

test('extendPlan：旧计划（无 allocation 字段）行为不变——可追加其它角色且不补写字段', () => {
  const plan = legacyPlan()
  const result = extendPlan(plan, [draftTask('t3', 'qa')], NOW)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.added, ['t3'])
  assert.equal(result.plan.tasks.length, 3)
  assert.equal('allocation' in result.plan, false)
  assert.equal('allocationReason' in result.plan, false)
  assert.equal(result.plan.maxConcurrent, 3)

  const singleLegacy = legacyPlan({ tasks: [planTask('t1', 'dev')] })
  const second = extendPlan(singleLegacy, [draftTask('t2', 'qa')], NOW)
  assert.equal(second.ok, true)
  if (second.ok) {
    assert.equal(second.plan.tasks.length, 2)
    assert.equal(second.plan.allocation, undefined)
    assert.equal('allocation' in second.plan, false)
  }
})

// ───────────────────────────── revisePlan ───────────────────────────────────

test('revisePlan：solo 计划拒绝换角色（即使只有一个任务），原计划零改动', () => {
  const plan = soloPlan({ tasks: [planTask('t1', 'dev')] })
  const before = JSON.stringify(plan)
  const result = revisePlan(
    plan,
    { tasks: [{ id: 't1', title: '任务 t1', roleId: 'qa', acceptance: 'exit t1' }] },
    NOW,
  )
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /solo/)
  assert.match(result.reason, /单 agent/)
  assert.match(result.reason, /dev/)
  assert.match(result.reason, /qa/)
  assert.match(result.reason, /t1/)
  assert.equal(JSON.stringify(plan), before)
})

test('revisePlan：solo 计划拒绝追加其它角色任务，同批合法改动也不落盘（原子）', () => {
  const plan = soloPlan()
  const before = JSON.stringify(plan)
  const result = revisePlan(
    plan,
    {
      changeSummary: '加个 QA',
      tasks: [
        { id: 't1', title: '改过标题', roleId: 'dev', acceptance: 'exit t1', dependsOn: [] },
        { title: '找 QA 验收', roleId: 'qa', acceptance: 'exit 0', dependsOn: ['t1'] },
      ],
    },
    NOW,
  )
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /solo/)
  assert.match(result.reason, /单 agent/)
  assert.match(result.reason, /qa/)
  assert.equal(JSON.stringify(plan), before)
  assert.equal(plan.tasks[0].title, '任务 t1')
  assert.equal(plan.tasks.length, 2)
})

test('revisePlan：solo 计划可改/加同角色任务，allocation 不变且 maxConcurrent 恒为 1', () => {
  const plan = soloPlan()
  const result = revisePlan(
    plan,
    {
      changeSummary: '补一张同角色任务',
      maxConcurrent: 5,
      tasks: [
        { id: 't1', title: '任务 t1（改）', roleId: 'dev', acceptance: 'exit t1', dependsOn: [] },
        { title: '同角色追加', roleId: 'dev', acceptance: 'exit 0', dependsOn: ['t2'] },
      ],
    },
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'solo')
  assert.equal(result.plan.allocationReason, plan.allocationReason)
  assert.equal(result.plan.maxConcurrent, 1, 'solo 计划修订后 maxConcurrent 仍强制为 1')
  assert.equal(result.plan.tasks.length, 3)
  assert.equal(result.plan.tasks[0].title, '任务 t1（改）')
  assert.deepEqual(result.updated.map((task) => task.id), ['t1'])
  assert.deepEqual(result.added.map((task) => task.id), ['t3'])
})

test('revisePlan：solo 计划只改目标也保持 allocation 与 maxConcurrent=1', () => {
  const plan = soloPlan({ maxConcurrent: 1 })
  const result = revisePlan(plan, { goal: '补一个目标' }, NOW)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'solo')
  assert.equal(result.plan.maxConcurrent, 1)
  assert.match(String(result.plan.allocationReason), /单 agent/)
})

test('revisePlan：solo 计划可以作废任务，allocation 与 maxConcurrent 不变', () => {
  const plan = soloPlan({ tasks: [planTask('t1', 'dev'), planTask('t2', 'dev')] })
  const result = revisePlan(plan, { cancelledTaskIds: ['t2'], cancelReason: '不需要了' }, NOW)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.cancelled.map((task) => task.id), ['t2'])
  assert.equal(result.plan.allocation, 'solo')
  assert.equal(result.plan.maxConcurrent, 1)
})

test('revisePlan：team 计划可换角色 / 加其它角色，maxConcurrent 按旧规则夹取', () => {
  const plan = teamPlan()
  const result = revisePlan(
    plan,
    {
      changeSummary: '换人',
      maxConcurrent: 5,
      tasks: [
        { id: 't1', title: '任务 t1', roleId: 'qa', acceptance: 'exit t1' },
        { title: '追加 dev', roleId: 'dev', acceptance: 'exit 0', dependsOn: ['t2'] },
      ],
    },
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.allocation, 'team')
  assert.equal(result.plan.maxConcurrent, 5)
  assert.equal(result.plan.tasks[0].roleId, 'qa')
  assert.equal(result.plan.tasks.length, 3)

  const high = revisePlan(teamPlan(), { goal: '高并发', maxConcurrent: 99 }, NOW)
  assert.equal(high.ok, true)
  if (high.ok) assert.equal(high.plan.maxConcurrent, MAX_CONCURRENT_LIMIT)
})

test('revisePlan：旧计划（无 allocation 字段）可换角色/加其它角色，maxConcurrent 旧语义不变', () => {
  const plan = legacyPlan({ maxConcurrent: 3 })
  const before = JSON.stringify(plan)
  const result = revisePlan(
    plan,
    {
      changeSummary: '旧计划换角色',
      maxConcurrent: 5,
      tasks: [
        { id: 't1', title: '任务 t1', roleId: 'qa', acceptance: 'exit t1' },
        { title: '旧计划新角色', roleId: 'architect', acceptance: 'exit 0', dependsOn: ['t1'] },
      ],
    },
    NOW,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.tasks[0].roleId, 'qa')
  assert.equal(result.plan.tasks.length, 3)
  assert.equal(result.plan.maxConcurrent, 5, '旧计划仍按输入调整 maxConcurrent')
  assert.equal('allocation' in result.plan, false, '旧计划不被补写 allocation')
  assert.equal('allocationReason' in result.plan, false)
  assert.equal(JSON.stringify(plan), before, 'revisePlan 不原地改旧计划对象')

  const kept = revisePlan(plan, { goal: '只改目标' }, NOW)
  assert.equal(kept.ok, true)
  if (kept.ok) {
    assert.equal(kept.plan.maxConcurrent, 3, '旧计划未传 maxConcurrent 时保持原值')
    assert.equal(kept.plan.allocation, undefined)
  }

  const clamped = revisePlan(plan, { goal: '高并发', maxConcurrent: 99 }, NOW)
  assert.equal(clamped.ok, true)
  if (clamped.ok) assert.equal(clamped.plan.maxConcurrent, MAX_CONCURRENT_LIMIT)
})
