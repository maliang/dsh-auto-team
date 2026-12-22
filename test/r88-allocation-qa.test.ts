/**
 * r88 独立 QA：分配模型（solo / team）的端到端验收。
 *
 * 本文件刻意不复用 t1/t2/t3 的 r88 测试夹具：任务 id、写域路径、理由文本与临时目录均为本案自建。
 * 覆盖：推导各分支、显式 solo 拒绝多角色、solo 强制并发 1、extend/revise 单角色约束、
 * 工具层 allocation 参数与落盘/状态透出、队长提示词规则 1/2/9、快照与 RunHeader 徽标。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import { deriveAllocation, validateSoloRoles } from '../src/host/plan/allocation.ts'
import type { AllocationTask } from '../src/host/plan/allocation.ts'
import { buildPlan, extendPlan, revisePlan } from '../src/host/plan/plan.ts'
import type { PlanDraftTask } from '../src/host/plan/plan.ts'
import { createBridge, type Bridge } from '../src/host/bridge.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { buildToolSpecs } from '../src/host/tools.ts'
import { captainSection } from '../src/host/prompt.ts'
import { runDetailOf } from '../src/host/library.ts'
import type { ToolSpec } from '../src/host/adapters.ts'
import {
  ALLOCATION_LABELS,
  allocationBadgeOf,
  buildRunDetail,
  runHeadOf,
} from '../src/client/viewmodel.ts'
import type { AllocationMode, Plan, PlanTask, RunDetailView } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const QA_NOW = 1_800_000_000_000
const QA_SESSION = 'qa-r88-session'
const QA_META = {
  agent: { id: QA_SESSION },
  callId: 'qa-r88-call-1',
  name: 'auto_team_plan',
}

/* ───────────────────────────── 本案独立夹具 ───────────────────────────── */

function qaDraft(id: string, roleId: string, extra: Partial<PlanDraftTask> = {}): PlanDraftTask {
  return {
    id,
    title: `QA 草稿 ${id}`,
    roleId,
    acceptance: `exit ${id}`,
    dependsOn: [],
    ...extra,
  }
}

function qaTask(id: string, roleId: string, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `QA 任务 ${id}`,
    roleId,
    acceptance: `exit ${id}`,
    dependsOn: [],
    status: 'pending',
    ...extra,
  }
}

function qaPlan(over: Partial<Plan> = {}): Plan {
  return {
    runId: 'qa-r88-plan',
    sessionId: QA_SESSION,
    createdAt: QA_NOW,
    status: 'draft',
    tasks: [
      qaTask('qa-spec', 'dev', { writeScopes: ['src/qa-alpha/index.ts'] }),
      qaTask('qa-build', 'dev', {
        dependsOn: ['qa-spec'],
        writeScopes: ['src/qa-beta/index.ts'],
      }),
    ],
    maxConcurrent: 1,
    allocation: 'solo',
    allocationReason: 'QA 记录：单 agent 串行',
    revisions: [],
    ...over,
  }
}

function qaState(runId: string, over: Partial<Plan> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plannedAt: QA_NOW,
    messages: [],
    bindings: [],
    routeAudits: [],
    plan: {
      runId,
      sessionId: QA_SESSION,
      createdAt: QA_NOW,
      status: 'draft',
      tasks: [qaTask('qa-only-task', 'dev')],
      maxConcurrent: 1,
      ...over,
    },
  }
}

interface QaEnv {
  dir: string
  store: RunsStore
  bridge: Bridge
  tools: Map<string, ToolSpec>
  call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
  runsSnapshot(): Record<string, string>
  cleanup(): void
}

function readRunsSnapshot(dir: string): Record<string, string> {
  const runsDir = join(dir, 'runs')
  if (!existsSync(runsDir)) return {}
  const out: Record<string, string> = {}
  for (const name of readdirSync(runsDir).sort()) {
    const file = join(runsDir, name)
    if (!statSync(file).isFile()) continue
    out[name] = readFileSync(file, 'utf8')
  }
  return out
}

function qaEnv(): QaEnv {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r88-qa-'))
  const store = new RunsStore(join(dir, 'runs'))
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => QA_NOW })
  roles.seed()
  const bridge = createBridge({
    store,
    roles,
    memoryRoots: {
      publicDir: join(dir, 'memory-public'),
      projectDir: join(dir, 'memory-project'),
    },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    applyReceipt: (state) => state,
    sendMessage: async () => ({ ok: true }),
    gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
    now: () => QA_NOW,
    interruptMember: async () => ({ ok: true }),
  })
  bridge.setEnabled(QA_SESSION, true)
  const specs = buildToolSpecs({
    store,
    roles,
    bridge,
    now: () => QA_NOW,
    autoDispatch: () => {},
  })
  const tools = new Map(specs.map((spec) => [spec.name, spec]))
  function call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const spec = tools.get(name)
    if (!spec) throw new Error(`QA 环境缺少工具 ${name}`)
    return spec.handler(args, QA_META) as Promise<Record<string, unknown>>
  }
  return {
    dir,
    store,
    bridge,
    tools,
    call,
    runsSnapshot: () => readRunsSnapshot(dir),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

/* ───────────────────────────── ① 推导规则 ───────────────────────────── */

test('QA-01 推导：空计划与单任务都按 solo 分配', () => {
  const empty = deriveAllocation([])
  assert.equal(empty.allocation, 'solo')
  assert.ok(empty.reason.trim().length > 0, '空计划也要有人话理由')

  const single = deriveAllocation([{ id: 'qa-lone', roleId: 'dev' }])
  assert.equal(single.allocation, 'solo')
  assert.match(single.reason, /单 agent/)
})

test('QA-02 推导：多角色立刻归为 team（即使存在依赖）', () => {
  const decision = deriveAllocation([
    { id: 'qa-impl', roleId: 'dev', writeScopes: ['src/qa-alpha/index.ts'] },
    { id: 'qa-verify', roleId: 'qa', dependsOn: ['qa-impl'], writeScopes: ['test/qa-alpha.test.ts'] },
  ])
  assert.equal(decision.allocation, 'team')
  assert.match(decision.reason, /多 agent/)
  assert.match(decision.reason, /dev/)
  assert.match(decision.reason, /qa/)
})

test('QA-03 推导：同角色、依赖互不可达、写域非空且不冲突 → team', () => {
  const decision = deriveAllocation([
    { id: 'qa-front', roleId: 'dev', writeScopes: ['src/qa-front/index.ts'] },
    { id: 'qa-back', roleId: 'dev', writeScopes: ['src/qa-back/index.ts'] },
  ])
  assert.equal(decision.allocation, 'team')
  assert.match(decision.reason, /多 agent/)
  assert.match(decision.reason, /并行/)
  assert.match(decision.reason, /qa-front/)
  assert.match(decision.reason, /qa-back/)
})

test('QA-04 推导：同角色存在直接、反向或传递依赖 → solo', () => {
  const cases: Array<{ name: string; tasks: AllocationTask[] }> = [
    {
      name: '直接依赖',
      tasks: [
        { id: 'qa-hop-a', roleId: 'dev', writeScopes: ['a/one.ts'] },
        { id: 'qa-hop-b', roleId: 'dev', writeScopes: ['b/two.ts'], dependsOn: ['qa-hop-a'] },
      ],
    },
    {
      name: '反向依赖',
      tasks: [
        { id: 'qa-hop-a2', roleId: 'dev', writeScopes: ['a/one.ts'], dependsOn: ['qa-hop-b2'] },
        { id: 'qa-hop-b2', roleId: 'dev', writeScopes: ['b/two.ts'] },
      ],
    },
    {
      name: '三卡传递依赖（首尾互不可直接依赖但经由中间卡可达）',
      tasks: [
        { id: 'qa-chain-a', roleId: 'dev', writeScopes: ['a/one.ts'], dependsOn: ['qa-chain-b'] },
        { id: 'qa-chain-b', roleId: 'dev', writeScopes: ['b/two.ts'], dependsOn: ['qa-chain-c'] },
        { id: 'qa-chain-c', roleId: 'dev', writeScopes: ['c/three.ts'] },
      ],
    },
  ]
  for (const item of cases) {
    const decision = deriveAllocation(item.tasks)
    assert.equal(decision.allocation, 'solo', `${item.name} 必须按 solo 串行`)
    assert.match(decision.reason, /单 agent/, `${item.name} 的理由要能解释串行`)
  }
})

test('QA-05 推导：同角色写域相同或目录互相包含（冲突）→ solo', () => {
  const identical = deriveAllocation([
    { id: 'qa-same-a', roleId: 'dev', writeScopes: ['src/qa-core/router.ts'] },
    { id: 'qa-same-b', roleId: 'dev', writeScopes: ['src/qa-core/router.ts'] },
  ])
  assert.equal(identical.allocation, 'solo')

  const nested = deriveAllocation([
    { id: 'qa-dir-a', roleId: 'dev', writeScopes: ['src/qa-core'] },
    { id: 'qa-dir-b', roleId: 'dev', writeScopes: ['src/qa-core/router.ts'] },
  ])
  assert.equal(nested.allocation, 'solo')
  assert.match(nested.reason, /单 agent/)
})

test('QA-06 推导：同角色写域为空或仅一方为空 → solo（不能据此证明可并行）', () => {
  const bothEmpty = deriveAllocation([
    { id: 'qa-noscope-a', roleId: 'dev' },
    { id: 'qa-noscope-b', roleId: 'dev', writeScopes: [] },
  ])
  assert.equal(bothEmpty.allocation, 'solo')

  const oneEmpty = deriveAllocation([
    { id: 'qa-onescope-a', roleId: 'dev', writeScopes: ['src/qa-only/index.ts'] },
    { id: 'qa-onescope-b', roleId: 'dev', writeScopes: ['  '] },
  ])
  assert.equal(oneEmpty.allocation, 'solo')
  assert.match(oneEmpty.reason, /单 agent/)
})

test('QA-07 推导：多任务中只要有一对同角色可并行任务就优先 team', () => {
  const decision = deriveAllocation([
    { id: 'qa-pair-a', roleId: 'dev', writeScopes: ['src/qa-pair/a.ts'] },
    { id: 'qa-pair-b', roleId: 'dev', writeScopes: ['src/qa-pair/b.ts'] },
    {
      id: 'qa-after-pair',
      roleId: 'dev',
      writeScopes: ['src/qa-pair/c.ts'],
      dependsOn: ['qa-pair-a'],
    },
  ])
  assert.equal(decision.allocation, 'team')
  assert.match(decision.reason, /qa-pair-a/)
  assert.match(decision.reason, /qa-pair-b/)
})

test('QA-08 显式 solo 多角色拒绝；非法 allocation 不静默降级', () => {
  const rejected = buildPlan(
    {
      sessionId: QA_SESSION,
      allocation: 'solo',
      tasks: [qaDraft('qa-role-dev', 'dev'), qaDraft('qa-role-qa', 'qa')],
    },
    'qa-run-explicit-solo-bad',
    QA_NOW,
  )
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.match(rejected.reason, /显式指定 solo 不可行/)
    assert.match(rejected.reason, /单 agent/)
    assert.match(rejected.reason, /dev/)
    assert.match(rejected.reason, /qa/)
    assert.match(rejected.reason, /team/)
  }

  const invalid = buildPlan(
    {
      sessionId: QA_SESSION,
      allocation: 'hybrid' as unknown as AllocationMode,
      tasks: [qaDraft('qa-bad-mode', 'dev')],
    },
    'qa-run-bad-mode',
    QA_NOW,
  )
  assert.equal(invalid.ok, false)
  if (!invalid.ok) {
    assert.match(invalid.reason, /solo/)
    assert.match(invalid.reason, /team/)
  }
})

test('QA-09 solo 强制 maxConcurrent=1（单卡缺省、同角色可并行对显式 solo、同角色串行）', () => {
  const single = buildPlan(
    { sessionId: QA_SESSION, maxConcurrent: 7, tasks: [qaDraft('qa-conc-one', 'dev')] },
    'qa-run-conc-one',
    QA_NOW,
  )
  assert.equal(single.ok, true)
  if (single.ok) {
    assert.equal(single.plan.allocation, 'solo')
    assert.equal(single.plan.maxConcurrent, 1)
    assert.ok(String(single.plan.allocationReason).trim().length > 0)
  }

  const forced = buildPlan(
    {
      sessionId: QA_SESSION,
      allocation: 'solo',
      maxConcurrent: 7,
      tasks: [
        qaDraft('qa-conc-a', 'dev', { writeScopes: ['src/qa-conc/a.ts'] }),
        qaDraft('qa-conc-b', 'dev', { writeScopes: ['src/qa-conc/b.ts'] }),
      ],
    },
    'qa-run-conc-forced',
    QA_NOW,
  )
  assert.equal(forced.ok, true)
  if (forced.ok) {
    assert.equal(forced.plan.allocation, 'solo')
    assert.equal(forced.plan.maxConcurrent, 1)
    assert.match(String(forced.plan.allocationReason), /显式指定 solo/)
  }

  const serial = buildPlan(
    {
      sessionId: QA_SESSION,
      maxConcurrent: 6,
      tasks: [
        qaDraft('qa-serial-a', 'dev', { writeScopes: ['src/qa-serial/a.ts'] }),
        qaDraft('qa-serial-b', 'dev', {
          dependsOn: ['qa-serial-a'],
          writeScopes: ['src/qa-serial/b.ts'],
        }),
      ],
    },
    'qa-run-conc-serial',
    QA_NOW,
  )
  assert.equal(serial.ok, true)
  if (serial.ok) {
    assert.equal(serial.plan.allocation, 'solo')
    assert.equal(serial.plan.maxConcurrent, 1)
  }
})

test('QA-10 显式 team：单卡降级 solo；多角色保持 team 与并发上限', () => {
  const downgraded = buildPlan(
    {
      sessionId: QA_SESSION,
      allocation: 'team',
      maxConcurrent: 5,
      tasks: [qaDraft('qa-team-one', 'dev')],
    },
    'qa-run-team-one',
    QA_NOW,
  )
  assert.equal(downgraded.ok, true)
  if (downgraded.ok) {
    assert.equal(downgraded.plan.allocation, 'solo')
    assert.equal(downgraded.plan.maxConcurrent, 1)
    assert.match(String(downgraded.plan.allocationReason), /team/)
    assert.match(String(downgraded.plan.allocationReason), /solo/)
    assert.match(String(downgraded.plan.allocationReason), /1 张/)
  }

  const team = buildPlan(
    {
      sessionId: QA_SESSION,
      allocation: 'team',
      maxConcurrent: 5,
      tasks: [qaDraft('qa-team-dev', 'dev'), qaDraft('qa-team-qa', 'qa')],
    },
    'qa-run-team-two',
    QA_NOW,
  )
  assert.equal(team.ok, true)
  if (team.ok) {
    assert.equal(team.plan.allocation, 'team')
    assert.equal(team.plan.maxConcurrent, 5)
    assert.match(String(team.plan.allocationReason), /显式指定 team/)
  }
})

/* ─────────────────────────── ② extend / revise ─────────────────────────── */

test('QA-11 extendPlan：solo 只允许同角色追加，换角色或混入其它角色整批拒绝且原计划不动', () => {
  const plan = qaPlan()
  const same = extendPlan(plan, [qaDraft('qa-extra-ok', 'dev', { writeScopes: ['src/qa-extra.ts'] })], QA_NOW)
  assert.equal(same.ok, true)
  if (same.ok) {
    assert.deepEqual(same.added, ['qa-extra-ok'])
    assert.equal(same.plan.tasks.length, 3)
    assert.equal(same.plan.allocation, 'solo')
    assert.equal(same.plan.allocationReason, plan.allocationReason)
    assert.equal(same.plan.maxConcurrent, 1)
  }

  const before = JSON.stringify(plan)
  const foreign = extendPlan(plan, [qaDraft('qa-extra-qa', 'qa')], QA_NOW)
  assert.equal(foreign.ok, false)
  if (!foreign.ok) {
    assert.match(foreign.reason, /solo/)
    assert.match(foreign.reason, /单 agent/)
    assert.match(foreign.reason, /qa-extra-qa/)
    assert.match(foreign.reason, /dev/)
    assert.match(foreign.reason, /qa/)
  }
  assert.equal(JSON.stringify(plan), before, '被拒绝时不得修改原计划')

  const mixed = extendPlan(
    plan,
    [qaDraft('qa-extra-dev', 'dev'), qaDraft('qa-extra-foreign', 'qa')],
    QA_NOW,
  )
  assert.equal(mixed.ok, false)
  if (!mixed.ok) {
    assert.match(mixed.reason, /qa-extra-foreign/)
    assert.match(mixed.reason, /单 agent/)
  }
  assert.equal(JSON.stringify(plan), before, '混入其它角色时整批拒绝、合法的新增也不落盘')
})

test('QA-12 revisePlan：solo 拒绝换角色/加其它角色；允许同角色改加并保持并发 1', () => {
  const plan = qaPlan()
  const before = JSON.stringify(plan)

  const switched = revisePlan(
    plan,
    {
      tasks: [{ id: 'qa-spec', title: '换成 QA', roleId: 'qa', acceptance: 'exit 0' }],
    },
    QA_NOW,
  )
  assert.equal(switched.ok, false)
  if (!switched.ok) {
    assert.match(switched.reason, /solo/)
    assert.match(switched.reason, /单 agent/)
    assert.match(switched.reason, /dev/)
    assert.match(switched.reason, /qa/)
    assert.match(switched.reason, /qa-spec/)
  }
  assert.equal(JSON.stringify(plan), before, '换角色被拒时原计划零改动')

  const addedForeign = revisePlan(
    plan,
    {
      changeSummary: '追加 QA 任务',
      tasks: [
        { id: 'qa-spec', title: 'QA 任务 qa-spec（改标题）', roleId: 'dev', acceptance: 'exit qa-spec' },
        { title: '追加的 QA 验收', roleId: 'qa', acceptance: 'exit 0', dependsOn: ['qa-spec'] },
      ],
    },
    QA_NOW,
  )
  assert.equal(addedForeign.ok, false)
  if (!addedForeign.ok) {
    assert.match(addedForeign.reason, /solo/)
    assert.match(addedForeign.reason, /qa/)
  }
  assert.equal(JSON.stringify(plan), before, '混入其它角色时同批合法修改也不落盘')

  const allowed = revisePlan(
    plan,
    {
      changeSummary: '同角色追加并提高并发',
      maxConcurrent: 6,
      tasks: [
        { id: 'qa-spec', title: 'QA 任务 qa-spec（已更新）', roleId: 'dev', acceptance: 'exit qa-spec' },
        { title: '追加的同角色任务', roleId: 'dev', acceptance: 'exit 0', dependsOn: ['qa-build'] },
      ],
    },
    QA_NOW,
  )
  assert.equal(allowed.ok, true)
  if (allowed.ok) {
    assert.equal(allowed.plan.allocation, 'solo')
    assert.equal(allowed.plan.allocationReason, plan.allocationReason)
    assert.equal(allowed.plan.maxConcurrent, 1, '修订 solo 后并发仍强制为 1')
    assert.equal(allowed.plan.tasks.length, 3)
    assert.equal(allowed.plan.tasks[0].title, 'QA 任务 qa-spec（已更新）')
    assert.equal(allowed.added.length, 1)
    assert.equal(allowed.added[0].roleId, 'dev')
  }
})

test('QA-13 team 与旧计划不受单角色锁限制，旧计划不补写 allocation 字段', () => {
  const team = qaPlan({
    allocation: 'team',
    allocationReason: 'QA 记录：dev 与 qa 协作',
    maxConcurrent: 3,
    tasks: [
      qaTask('qa-team-dev', 'dev'),
      qaTask('qa-team-qa', 'qa', { dependsOn: ['qa-team-dev'] }),
    ],
  })
  const teamExtended = extendPlan(team, [qaDraft('qa-team-arch', 'architect')], QA_NOW)
  assert.equal(teamExtended.ok, true)
  if (teamExtended.ok) {
    assert.equal(teamExtended.plan.tasks.length, 3)
    assert.equal(teamExtended.plan.allocation, 'team')
    assert.equal(teamExtended.plan.maxConcurrent, 3)
  }

  const legacy = qaPlan({
    tasks: [qaTask('qa-legacy-dev', 'dev'), qaTask('qa-legacy-qa', 'qa')],
    maxConcurrent: 3,
  })
  delete legacy.allocation
  delete legacy.allocationReason
  const legacyExtended = extendPlan(legacy, [qaDraft('qa-legacy-arch', 'architect')], QA_NOW)
  assert.equal(legacyExtended.ok, true)
  if (legacyExtended.ok) {
    assert.equal(legacyExtended.plan.tasks.length, 3)
    assert.equal(legacyExtended.plan.maxConcurrent, 3)
    assert.equal('allocation' in legacyExtended.plan, false)
    assert.equal('allocationReason' in legacyExtended.plan, false)
  }
})

/* ─────────────────────────── ③ 工具层与提示词 ─────────────────────────── */

test('QA-14 auto_team_plan：schema 可选 allocation，落盘与 auto_team_status 同值透出', async (t) => {
  const env = qaEnv()
  t.after(() => env.cleanup())

  const spec = env.tools.get('auto_team_plan')
  assert.ok(spec, 'auto_team_plan 必须存在')
  const properties = (spec.parameters.properties ?? {}) as Record<string, Record<string, unknown>>
  assert.equal(properties.allocation?.type, 'string')
  assert.deepEqual(properties.allocation?.enum, ['solo', 'team'])
  const required = (spec.parameters.required ?? []) as string[]
  assert.equal(required.includes('allocation'), false, 'allocation 必须保持可选')

  const solo = await env.call('auto_team_plan', {
    goal: 'QA 单卡',
    maxConcurrent: 6,
    tasks: [{ title: 'QA 单卡任务', roleId: 'dev', acceptance: 'exit 0' }],
  })
  assert.equal(solo.ok, true)
  assert.equal(solo.allocation, 'solo')
  assert.equal(solo.maxConcurrent, 1)
  assert.match(String(solo.allocationReason), /单 agent/)
  const soloId = String(solo.runId)
  const soloSaved = env.store.load(soloId)
  assert.equal(soloSaved?.plan.allocation, 'solo')
  assert.equal(soloSaved?.plan.allocationReason, solo.allocationReason)
  const soloStatus = await env.call('auto_team_status', { runId: soloId })
  assert.equal(soloStatus.ok, true)
  assert.equal(soloStatus.allocation, 'solo')
  assert.equal(soloStatus.allocationReason, solo.allocationReason)

  const team = await env.call('auto_team_plan', {
    goal: 'QA 并行',
    maxConcurrent: 4,
    tasks: [
      { title: 'QA 并行 A', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/qa-tool/a.ts'] },
      { title: 'QA 并行 B', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/qa-tool/b.ts'] },
    ],
  })
  assert.equal(team.ok, true)
  assert.equal(team.allocation, 'team')
  assert.equal(team.maxConcurrent, 4)
  assert.match(String(team.allocationReason), /多 agent/)
  const teamId = String(team.runId)
  const teamSaved = env.store.load(teamId)
  assert.equal(teamSaved?.plan.allocation, 'team')
  assert.equal(teamSaved?.plan.allocationReason, team.allocationReason)
  const teamStatus = await env.call('auto_team_status', { runId: teamId })
  assert.equal(teamStatus.ok, true)
  assert.equal(teamStatus.allocation, 'team')
  assert.equal(teamStatus.allocationReason, team.allocationReason)

  const explicitSolo = await env.call('auto_team_plan', {
    goal: 'QA 显式 solo',
    allocation: 'solo',
    maxConcurrent: 5,
    tasks: [
      { title: 'QA solo A', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/qa-forced/a.ts'] },
      { title: 'QA solo B', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/qa-forced/b.ts'] },
    ],
  })
  assert.equal(explicitSolo.ok, true)
  assert.equal(explicitSolo.allocation, 'solo')
  assert.equal(explicitSolo.maxConcurrent, 1)
  assert.match(String(explicitSolo.allocationReason), /显式指定 solo/)
  const forcedStatus = await env.call('auto_team_status', { runId: String(explicitSolo.runId) })
  assert.equal(forcedStatus.allocation, 'solo')
})

test('QA-15 auto_team_plan：显式 solo 多角色与非法 allocation 在落盘前拒绝且零写入', async (t) => {
  const env = qaEnv()
  t.after(() => env.cleanup())
  const before = env.runsSnapshot()

  const multiRole = await env.call('auto_team_plan', {
    goal: 'QA 非法显式 solo',
    allocation: 'solo',
    tasks: [
      { title: 'QA 实现', roleId: 'dev', acceptance: 'exit 0' },
      { title: 'QA 验收', roleId: 'qa', acceptance: 'exit 0' },
    ],
  })
  assert.equal(multiRole.ok, false)
  assert.equal(multiRole.code, 'BAD_REQUEST')
  assert.match(String(multiRole.error), /solo/)
  assert.match(String(multiRole.error), /单 agent/)
  assert.match(String(multiRole.error), /dev/)
  assert.match(String(multiRole.error), /qa/)
  assert.deepEqual(env.runsSnapshot(), before, '显式 solo 多角色被拒时不得落盘')

  const invalid = await env.call('auto_team_plan', {
    goal: 'QA 非法模式',
    allocation: 'hybrid',
    tasks: [{ title: 'QA 单卡', roleId: 'dev', acceptance: 'exit 0' }],
  })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'BAD_REQUEST')
  assert.match(String(invalid.error), /allocation 只能是 solo 或 team/)
  assert.deepEqual(env.runsSnapshot(), before, '非法 allocation 被拒时不得落盘')
})

test('QA-16 captainSection：规则 1/2/9 含分配判据与切卡口径、编号 1..9 连续、总长 ≤2600', async (t) => {
  const env = qaEnv()
  t.after(() => env.cleanup())
  const text = captainSection({ bridge: env.bridge }, QA_SESSION)
  assert.ok(text.length > 0)
  assert.ok(text.length <= 2600, `常驻提示词 ${text.length} 字符，超过 2600 上限`)

  const rules = new Map<number, string>()
  for (const line of text.split('\n')) {
    const matched = /^(\d+)\. (.*)$/.exec(line)
    if (matched) rules.set(Number(matched[1]), matched[2])
  }
  assert.deepEqual([...rules.keys()].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9], '规则必须是连续的 1..9')

  const rule1 = rules.get(1) ?? ''
  for (const token of ['小改动', '串行', '强耦合', 'solo', '≥2 个互不依赖', '写域不重叠', '可并行', 'team', '单 agent', '多 agent']) {
    assert.ok(rule1.includes(token), `规则 1 缺少「${token}」`)
  }
  const rule2 = rules.get(2) ?? ''
  for (const token of ['auto_team_plan', 'allocation', '缺省自动推导', '切卡按变更单元', '≤3 个文件', '软提示', '同角色任务由同一成员续聊', '不为每张卡新建 agent']) {
    assert.ok(rule2.includes(token), `规则 2 缺少「${token}」`)
  }
  const rule9 = rules.get(9) ?? ''
  for (const token of ['任务卡要小', '切卡按变更单元', '≤3 个文件', '软提示', 'path:line', '>40 步', '超过 60 步']) {
    assert.ok(rule9.includes(token), `规则 9 缺少「${token}」`)
  }
})

/* ─────────────────────── ④ 快照 / 详情 / RunHeader ─────────────────────── */

const requireCjs = createRequire(import.meta.url)
const ts = requireCjs('typescript') as typeof import('typescript')
const react = requireCjs('react') as unknown as Record<string, unknown>

interface HostElement {
  type: string
  props: Record<string, unknown>
}

function loadQaRunHeader(): (props: Record<string, unknown>) => unknown {
  const file = join(ROOT, 'src/client/views/RunHeader.tsx')
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText
  const localRequire = (id: string): unknown => {
    if (id === 'react') return { createElement: react.createElement, Fragment: react.Fragment }
    if (id.startsWith('.')) return requireCjs(join(dirname(file), id))
    return requireCjs(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.RunHeader as (props: Record<string, unknown>) => unknown
}

const QaRunHeader = loadQaRunHeader()

function hostElementsOf(node: unknown, out: HostElement[] = []): HostElement[] {
  if (Array.isArray(node)) {
    for (const child of node) hostElementsOf(child, out)
    return out
  }
  if (node === null || node === undefined || typeof node !== 'object') return out
  const el = node as { type?: unknown; props?: Record<string, unknown> }
  if (!el.props) return out
  if (typeof el.type === 'function') {
    hostElementsOf((el.type as (props: Record<string, unknown>) => unknown)(el.props), out)
    return out
  }
  if (typeof el.type === 'string') out.push({ type: el.type, props: el.props })
  hostElementsOf(el.props.children, out)
  return out
}

function textOfHost(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOfHost).join('')
  if (typeof node !== 'object') return ''
  const el = node as { props?: Record<string, unknown> }
  return el.props ? textOfHost(el.props.children) : ''
}

function qaBadgeOfHeader(detail: RunDetailView): HostElement | undefined {
  const tree = hostElementsOf(QaRunHeader({ detail, inflight: 'idle' }))
  return tree.find((node) => 'data-run-allocation' in node.props)
}

test('QA-17 快照/历史详情透出分配字段，buildRunDetail → RunHeader 渲染 solo/team 徽标且旧 run 不渲染', async (t) => {
  const env = qaEnv()
  t.after(() => env.cleanup())

  const teamId = 'qa-r88-visible-team'
  const teamReason = 'QA 理由：dev 与 qa 两个角色协作'
  const teamState = qaState(teamId, {
    tasks: [qaTask('qa-visible-dev', 'dev'), qaTask('qa-visible-qa', 'qa')],
    maxConcurrent: 3,
    allocation: 'team',
    allocationReason: teamReason,
  })
  env.store.save(teamState)
  const teamSnap = env.bridge.snapshot(QA_SESSION, teamId)
  assert.equal(teamSnap.allocation, 'team')
  assert.equal(teamSnap.allocationReason, teamReason)
  const teamDetail = buildRunDetail({ snapshot: teamSnap })
  assert.ok(teamDetail)
  if (teamDetail) {
    assert.equal(teamDetail.allocation, 'team')
    assert.equal(teamDetail.allocationReason, teamReason)
    assert.equal(runHeadOf(teamDetail).allocationBadge?.label, ALLOCATION_LABELS.team)
    const badge = qaBadgeOfHeader(teamDetail)
    assert.ok(badge, 'team 详情必须渲染分配徽标')
    assert.equal(badge?.type, 'span')
    assert.equal(badge?.props['data-run-allocation'], 'team')
    assert.equal(badge?.props.title, teamReason)
    assert.equal(textOfHost(badge?.props.children), '多 agent · 并行')
  }
  const teamLibDetail = runDetailOf(teamState, QA_NOW)
  assert.equal(teamLibDetail.allocation, 'team')
  assert.equal(teamLibDetail.allocationReason, teamReason)

  const soloId = 'qa-r88-visible-solo'
  const soloReason = 'QA 理由：单卡只走串行'
  const soloState = qaState(soloId, {
    allocation: 'solo',
    allocationReason: soloReason,
  })
  env.store.save(soloState)
  const soloSnap = env.bridge.snapshot(QA_SESSION, soloId)
  assert.equal(soloSnap.allocation, 'solo')
  assert.equal(soloSnap.allocationReason, soloReason)
  const soloDetail = buildRunDetail({ snapshot: soloSnap })
  assert.ok(soloDetail)
  if (soloDetail) {
    const badge = qaBadgeOfHeader(soloDetail)
    assert.ok(badge, 'solo 详情也必须渲染分配徽标')
    assert.equal(badge?.props['data-run-allocation'], 'solo')
    assert.equal(badge?.props.title, soloReason)
    assert.equal(textOfHost(badge?.props.children), '单 agent · 串行')
  }
  assert.deepEqual(allocationBadgeOf('solo', soloReason), {
    allocation: 'solo',
    label: '单 agent · 串行',
    title: soloReason,
  })

  const legacyId = 'qa-r88-visible-legacy'
  const legacyState = qaState(legacyId, { maxConcurrent: 3 })
  delete legacyState.plan.allocation
  delete legacyState.plan.allocationReason
  env.store.save(legacyState)
  const legacySnap = env.bridge.snapshot(QA_SESSION, legacyId)
  assert.equal('allocation' in legacySnap, false, '旧 run 快照不得补写 allocation')
  assert.equal('allocationReason' in legacySnap, false, '旧 run 快照不得补写 allocationReason')
  const legacyDetail = buildRunDetail({ snapshot: legacySnap })
  assert.ok(legacyDetail)
  if (legacyDetail) {
    assert.equal('allocation' in legacyDetail, false)
    assert.equal('allocationReason' in legacyDetail, false)
    assert.equal(runHeadOf(legacyDetail).allocationBadge, undefined)
    assert.equal(qaBadgeOfHeader(legacyDetail), undefined, '旧 run 的 RunHeader 不得渲染徽标')
  }
  const legacyLibDetail = runDetailOf(legacyState, QA_NOW)
  assert.equal('allocation' in legacyLibDetail, false)
  assert.equal('allocationReason' in legacyLibDetail, false)
})
