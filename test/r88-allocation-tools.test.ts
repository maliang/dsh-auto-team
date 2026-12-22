/**
 * r88 队长决策与工具契约（t2）。
 *
 * 覆盖：
 *  - `auto_team_plan` 暴露可选 `allocation`（enum solo/team，非必填）并改写描述（单/多 agent 判据、切卡口径、续聊）；
 *  - 新建计划返回并落盘 allocation/allocationReason（缺省推导 / 显式优先 / 单卡 team 降级 / 非法与不可行拒绝）；
 *  - revision 返回透出计划既有 allocation/allocationReason，且不允许显式切换分配模式；
 *  - `auto_team_status` 透出 allocation/allocationReason（旧计划缺席）；
 *  - `auto_team_add_tasks` 对 solo 计划的角色拒绝把 `extendPlan` 的 reason 原样返回且不落盘；
 *  - 提示词规则 1/2/9 的新判据与 9 条编号连续、≤2600 字符。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { captainSection } from '../src/host/prompt.ts'
import { buildPlan, extendPlan, revisePlan } from '../src/host/plan/plan.ts'
import { NOW, RUN, SESSION, createHarness, planOf, runStateOf, seed, taskOf } from './r21-harness.ts'

const SOLO_TASK = { title: '单卡', roleId: 'dev', acceptance: 'exit 0' }
const PARALLEL_TASKS = [
  { title: '独立变更 A', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/a.ts'] },
  { title: '独立变更 B', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/b.ts'] },
]
const SERIAL_TASKS = [
  { title: '串行 A', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/a.ts'] },
  { title: '串行 B', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/b.ts'], dependsOn: ['t1'] },
]
const MULTI_ROLE_TASKS = [
  { title: '实现', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/a.ts'] },
  { title: '验收', roleId: 'qa', acceptance: 'exit 0', writeScopes: ['test/a.test.ts'] },
]

function captainText(): string {
  const h = createHarness()
  return captainSection({ bridge: h.bridge }, SESSION)
}

function ruleLines(text: string): Array<{ n: number; line: string }> {
  const out: Array<{ n: number; line: string }> = []
  for (const line of text.split('\n')) {
    const matched = /^(\d+)\. /.exec(line)
    if (matched) out.push({ n: Number(matched[1]), line })
  }
  return out
}

function ruleOf(text: string, n: number): string {
  const hit = ruleLines(text).find((item) => item.n === n)
  assert.ok(hit, `缺少第 ${n} 条规则`)
  return hit.line
}

test('r88-tools-01：plan schema 暴露可选 allocation（enum solo/team），描述含单/多 agent 判据与切卡口径', () => {
  const h = createHarness()
  const planSpec = h.tools.get('auto_team_plan')
  assert.ok(planSpec)
  const properties = (planSpec.parameters.properties ?? {}) as Record<string, Record<string, unknown>>
  assert.equal(properties.allocation?.type, 'string')
  assert.deepEqual(properties.allocation?.enum, ['solo', 'team'])
  const required = (planSpec.parameters.required ?? []) as string[]
  assert.equal(required.includes('allocation'), false, 'allocation 必须是可选参数')
  assert.match(String(properties.allocation?.description), /缺省自动推导/)
  assert.match(String(properties.allocation?.description), /solo/)
  assert.match(String(properties.allocation?.description), /team/)

  const description = planSpec.description
  for (const token of [
    '小改动',
    '串行',
    '强耦合',
    '`solo`',
    '≥2 个互不依赖',
    '写域不重叠',
    '可并行的独立变更',
    '`team`',
    '切卡按变更单元',
    '≤3 个文件只是软提示',
    '同角色任务由同一成员续聊',
    '不为每张卡新建 agent',
  ]) {
    assert.ok(description.includes(token), `plan 描述必须包含「${token}」`)
  }
  // 旧契约仍保留（单任务合法、不自己动手、默认路径）。
  for (const token of ['单任务', '简单任务', '不自己动手', '合法', '改代码任务的默认路径']) {
    assert.ok(description.includes(token), `plan 描述不得丢失既有契约「${token}」`)
  }
})

test('r88-tools-02：新建计划缺省推导 —— 单卡/串行→solo(并发 1)，可并行同角色/多角色→team', async () => {
  const h = createHarness()

  const single = await h.call('auto_team_plan', { goal: '单卡', tasks: [SOLO_TASK], maxConcurrent: 6 })
  assert.equal(single.ok, true)
  assert.equal(single.allocation, 'solo')
  assert.equal(single.maxConcurrent, 1, 'solo 忽略显式 maxConcurrent，恒为 1')
  assert.match(String(single.allocationReason), /单 agent/)
  const singleState = h.store.load(String(single.runId))
  assert.equal(singleState?.plan.allocation, 'solo')
  assert.equal(singleState?.plan.allocationReason, single.allocationReason)

  const parallel = await h.call('auto_team_plan', { goal: '并行', tasks: PARALLEL_TASKS })
  assert.equal(parallel.ok, true)
  assert.equal(parallel.allocation, 'team')
  assert.match(String(parallel.allocationReason), /多 agent/)
  assert.match(String(parallel.allocationReason), /并行/)
  assert.equal(parallel.maxConcurrent, 3, 'team 缺省并发 3')
  assert.equal(h.store.load(String(parallel.runId))?.plan.allocation, 'team')

  const serial = await h.call('auto_team_plan', { goal: '串行', tasks: SERIAL_TASKS, maxConcurrent: 4 })
  assert.equal(serial.ok, true)
  assert.equal(serial.allocation, 'solo')
  assert.equal(serial.maxConcurrent, 1)
  assert.match(String(serial.allocationReason), /单 agent/)

  const multiRole = await h.call('auto_team_plan', { goal: '多角色', tasks: MULTI_ROLE_TASKS })
  assert.equal(multiRole.ok, true)
  assert.equal(multiRole.allocation, 'team')
  assert.match(String(multiRole.allocationReason), /多 agent/)
})

test('r88-tools-03：显式 allocation —— solo 可行/不可行、team 优先与单卡降级、非法值拒绝零写入', async () => {
  const h = createHarness()

  const explicitSolo = await h.call('auto_team_plan', {
    goal: '显式 solo',
    tasks: PARALLEL_TASKS,
    allocation: 'solo',
    maxConcurrent: 5,
  })
  assert.equal(explicitSolo.ok, true)
  assert.equal(explicitSolo.allocation, 'solo', '显式 solo 优先于可并行推导')
  assert.equal(explicitSolo.maxConcurrent, 1)
  assert.match(String(explicitSolo.allocationReason), /显式指定 solo/)

  const explicitTeam = await h.call('auto_team_plan', {
    goal: '显式 team',
    tasks: SERIAL_TASKS,
    allocation: 'team',
    maxConcurrent: 4,
  })
  assert.equal(explicitTeam.ok, true)
  assert.equal(explicitTeam.allocation, 'team', '显式 team 优先于串行推导')
  assert.equal(explicitTeam.maxConcurrent, 4)
  assert.match(String(explicitTeam.allocationReason), /显式指定 team/)

  const downgraded = await h.call('auto_team_plan', {
    goal: '单卡传 team',
    tasks: [SOLO_TASK],
    allocation: 'team',
    maxConcurrent: 5,
  })
  assert.equal(downgraded.ok, true)
  assert.equal(downgraded.allocation, 'solo')
  assert.equal(downgraded.maxConcurrent, 1)
  assert.match(String(downgraded.allocationReason), /仅 1 张任务卡/)
  assert.match(String(downgraded.allocationReason), /即使显式指定 team/)

  const before = h.snapshotRuns()
  const impossible = await h.call('auto_team_plan', {
    goal: 'solo 多角色',
    tasks: MULTI_ROLE_TASKS,
    allocation: 'solo',
  })
  assert.equal(impossible.ok, false)
  assert.equal(impossible.code, 'BAD_REQUEST')
  assert.match(String(impossible.error), /显式指定 solo 不可行/)
  assert.match(String(impossible.error), /单 agent/)
  assert.match(String(impossible.error), /qa/)
  assert.deepEqual(h.snapshotRuns(), before, '显式 solo 多角色拒绝时零写入')

  for (const [value, shown] of [['parallel', 'parallel'], [null, 'null'], [1, '1']] as const) {
    const invalid = await h.call('auto_team_plan', { goal: '非法', tasks: [SOLO_TASK], allocation: value })
    assert.equal(invalid.ok, false, `allocation=${String(value)} 必须拒绝`)
    assert.equal(invalid.code, 'BAD_REQUEST')
    assert.match(String(invalid.error), /allocation 只能是 solo 或 team/)
    assert.ok(String(invalid.error).includes(shown))
    assert.deepEqual(h.snapshotRuns(), before, `非法 allocation=${String(value)} 拒绝时零写入`)
  }
})

test('r88-tools-04：revise 透出既有 allocation/allocationReason，保持分配模式并拒绝显式切换', async () => {
  const h = createHarness()
  const created = await h.call('auto_team_plan', { goal: '团队计划', tasks: PARALLEL_TASKS, maxConcurrent: 5 })
  const runId = String(created.runId)
  const originalReason = created.allocationReason

  const revised = await h.call('auto_team_plan', {
    revise: true,
    runId,
    goal: '追加第三个独立变更',
    changeSummary: '新增 C',
    tasks: [{ title: '独立变更 C', roleId: 'dev', acceptance: 'exit 0', writeScopes: ['src/c.ts'] }],
  })
  assert.equal(revised.ok, true)
  assert.equal(revised.allocation, 'team')
  assert.equal(revised.allocationReason, originalReason, 'revise 保持原分配与理由')
  const after = h.store.load(runId)
  assert.equal(after?.plan.allocation, 'team')
  assert.equal(after?.plan.allocationReason, originalReason)
  assert.equal(after?.plan.tasks.length, 3)

  // 显式给不同的 allocation 属于试图切换模式：明确拒绝且不落盘。
  const beforeSwitch = h.snapshotRuns()
  const switched = await h.call('auto_team_plan', {
    revise: true,
    runId,
    goal: '想改成 solo',
    allocation: 'solo',
    tasks: [],
  })
  assert.equal(switched.ok, false)
  assert.equal(switched.code, 'BAD_REQUEST')
  assert.match(String(switched.error), /修订不能改变分配模式/)
  assert.match(String(switched.error), /allocation=team/)
  assert.deepEqual(h.snapshotRuns(), beforeSwitch, '切换分配模式被拒时零写入')

  // solo 计划 revise：同角色追加合法、保持 solo 与 maxConcurrent=1，返回值同样透出。
  const solo = await h.call('auto_team_plan', { goal: '单人计划', tasks: [SOLO_TASK] })
  const soloId = String(solo.runId)
  const soloRevised = await h.call('auto_team_plan', {
    revise: true,
    runId: soloId,
    goal: '追加同角色任务',
    tasks: [{ title: '同角色第二卡', roleId: 'dev', acceptance: 'exit 0' }],
  })
  assert.equal(soloRevised.ok, true)
  assert.equal(soloRevised.allocation, 'solo')
  assert.match(String(soloRevised.allocationReason), /单 agent/)
  assert.equal(soloRevised.maxConcurrent, 1)
  assert.equal(h.store.load(soloId)?.plan.tasks.length, 2)

  // solo 计划换角色仍被 revisePlan 拒绝，返回值不带成功态。
  const beforeRole = h.snapshotRuns()
  const changedRole = await h.call('auto_team_plan', {
    revise: true,
    runId: soloId,
    goal: '改成 QA',
    tasks: [{ id: 't1', title: '改角色', roleId: 'qa', acceptance: 'exit 0' }],
  })
  assert.equal(changedRole.ok, false)
  assert.equal(changedRole.code, 'BAD_REQUEST')
  assert.match(String(changedRole.error), /solo 计划/)
  assert.match(String(changedRole.error), /不能换角色/)
  assert.deepEqual(h.snapshotRuns(), beforeRole, 'solo 换角色被拒时零写入')
})

test('r88-tools-05：旧计划（无 allocation 字段）revise 行为不变且不补写/不透出字段', async () => {
  const h = createHarness()
  seed(
    h.store,
    runStateOf({
      plan: planOf({ tasks: [taskOf('t1', 'pending')] }),
      bindings: [],
    }),
  )
  const before = h.snapshotRuns()
  const revised = await h.call('auto_team_plan', {
    revise: true,
    runId: RUN,
    goal: '旧计划追加 QA',
    tasks: [{ title: 'QA 验收', roleId: 'qa', acceptance: 'pnpm test' }],
  })
  assert.equal(revised.ok, true, '旧计划没有 solo 锁，应允许追加其它角色')
  assert.equal('allocation' in revised, false, '旧计划不补写也不透出 allocation')
  assert.equal('allocationReason' in revised, false)
  const state = h.store.load(RUN)
  assert.equal(state?.plan.allocation, undefined)
  assert.equal(state?.plan.allocationReason, undefined)
  assert.equal(state?.plan.tasks.length, 2)
  assert.notEqual(h.snapshotRuns()[`${RUN}.json`], before[`${RUN}.json`], '合法修订应已落盘')
})

test('r88-tools-06：auto_team_status 透出 allocation/allocationReason；旧计划缺席', async () => {
  const h = createHarness()
  const team = await h.call('auto_team_plan', { goal: '团队', tasks: PARALLEL_TASKS, maxConcurrent: 4 })
  const teamId = String(team.runId)
  const teamStatus = await h.call('auto_team_status', { runId: teamId })
  assert.equal(teamStatus.ok, true)
  assert.equal(teamStatus.allocation, 'team')
  assert.equal(teamStatus.allocationReason, team.allocationReason)
  assert.ok(String(teamStatus.allocationReason).length > 0)

  const solo = await h.call('auto_team_plan', { goal: '单人', tasks: [SOLO_TASK] })
  const soloId = String(solo.runId)
  const soloStatus = await h.call('auto_team_status', { runId: soloId })
  assert.equal(soloStatus.ok, true)
  assert.equal(soloStatus.allocation, 'solo')
  assert.equal(soloStatus.allocationReason, solo.allocationReason)
  assert.match(String(soloStatus.allocationReason), /单 agent/)

  const legacyId = 'run-r88-legacy'
  seed(
    h.store,
    runStateOf({
      plan: planOf({ runId: legacyId, tasks: [taskOf('t1', 'pending')] }),
      bindings: [],
    }),
  )
  const legacyStatus = await h.call('auto_team_status', { runId: legacyId })
  assert.equal(legacyStatus.ok, true)
  assert.equal('allocation' in legacyStatus, false, '旧计划不让模型误以为已记录分配模式')
  assert.equal('allocationReason' in legacyStatus, false)
})

test('r88-tools-07：add_tasks 对 solo 计划原样返回 extendPlan 的拒绝原因并零写入；team 计划可加其它角色', async () => {
  const h = createHarness()
  const solo = await h.call('auto_team_plan', { goal: '单人', tasks: [SOLO_TASK] })
  const soloId = String(solo.runId)
  const batch = [
    { title: '同角色合法条目', roleId: 'dev', acceptance: 'exit 0' },
    { title: '跨角色非法条目', roleId: 'qa', acceptance: 'pnpm test' },
  ]
  const state = h.store.load(soloId)
  assert.ok(state)
  const direct = extendPlan(state.plan, batch, NOW)
  assert.equal(direct.ok, false)
  assert.ok(!direct.ok)

  const before = h.snapshotRuns()
  const rejected = await h.call('auto_team_add_tasks', { runId: soloId, tasks: batch })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'BAD_REQUEST')
  assert.equal(rejected.error, direct.reason, '必须把 extendPlan 的 reason 一字不改返回给模型')
  assert.match(String(rejected.error), /这是 solo 计划，不能换角色或加入其它角色的任务/)
  assert.match(String(rejected.error), /单 agent/)
  assert.match(String(rejected.error), /要多人协作请新开 team 计划/)
  assert.deepEqual(h.snapshotRuns(), before, 'solo 角色拒绝必须整批零写入')
  assert.equal(h.store.load(soloId)?.plan.tasks.length, 1)

  // team 计划追加其它角色合法，且 allocation 不变。
  const team = await h.call('auto_team_plan', { goal: '团队', tasks: PARALLEL_TASKS })
  const teamId = String(team.runId)
  const reason = h.store.load(teamId)?.plan.allocationReason
  const added = await h.call('auto_team_add_tasks', {
    runId: teamId,
    tasks: [{ title: 'QA 验收', roleId: 'qa', acceptance: 'pnpm test', writeScopes: ['test/a.test.ts'] }],
  })
  assert.equal(added.ok, true)
  assert.deepEqual(added.added, ['t3'])
  const teamAfter = h.store.load(teamId)
  assert.equal(teamAfter?.plan.allocation, 'team')
  assert.equal(teamAfter?.plan.allocationReason, reason)
  assert.equal(teamAfter?.plan.tasks.length, 3)
})

test('r88-tools-08：提示词规则 1/2/9 含单/多 agent 判据与切卡口径，恰 9 条 [1..9]、长度 ≤2600', () => {
  const text = captainText()
  const rules = ruleLines(text)
  assert.equal(rules.length, 9, '规则行必须恰好 9 条')
  assert.deepEqual(rules.map((item) => item.n), [1, 2, 3, 4, 5, 6, 7, 8, 9], '编号必须 1..9 连续')
  assert.ok(text.length <= 2600, `段落长度 ${text.length} 超过 2600`)

  const rule1 = ruleOf(text, 1)
  for (const token of ['小改动', '串行', '强耦合', '`solo`', '单 agent', '`team`', '多 agent', '互不依赖', '写域不重叠', '可并行']) {
    assert.ok(rule1.includes(token), `规则 1 缺少单/多 agent 判据「${token}」`)
  }

  const rule2 = ruleOf(text, 2)
  for (const token of [
    'allocation',
    '缺省自动推导',
    '切卡按变更单元',
    '≤3 个文件只是软提示',
    '同角色任务由同一成员续聊',
    '不为每张卡新建 agent',
  ]) {
    assert.ok(rule2.includes(token), `规则 2 缺少「${token}」`)
  }
  assert.equal(rule2.includes('maxConcurrent'), false, '规则 2 不得写 maxConcurrent（旧提醒已删除）')

  const rule9 = ruleOf(text, 9)
  for (const token of ['变更单元', '≤3 个文件只是软提示', 'path:line', '预计 >40 步就拆成两张卡', '超过 60 步']) {
    assert.ok(rule9.includes(token), `规则 9 缺少切卡口径「${token}」`)
  }
})

test('r88-tools-09：store round-trip 保留合法 allocation/allocationReason（solo 角色锁不丢）；team 保留；旧计划/坏值不补写', () => {
  const h = createHarness()

  // buildPlan(solo) → save → load：字段原样往返，且读回后 solo 角色锁仍生效。
  const builtSolo = buildPlan(
    { sessionId: SESSION, goal: '单人往返', tasks: [SOLO_TASK] },
    'run-r88-rt-solo',
    NOW,
  )
  assert.ok(builtSolo.ok)
  assert.equal(builtSolo.plan.allocation, 'solo')
  assert.ok(typeof builtSolo.plan.allocationReason === 'string' && builtSolo.plan.allocationReason.trim() !== '')
  seed(h.store, runStateOf({ plan: builtSolo.plan, bindings: [] }))
  const loadedSolo = h.store.load('run-r88-rt-solo')
  assert.ok(loadedSolo)
  assert.equal(loadedSolo.plan.allocation, 'solo')
  assert.ok(typeof loadedSolo.plan.allocationReason === 'string' && loadedSolo.plan.allocationReason.trim() !== '')
  assert.equal(loadedSolo.plan.allocationReason, builtSolo.plan.allocationReason)
  assert.equal(loadedSolo.plan.maxConcurrent, 1)

  const ext = extendPlan(loadedSolo.plan, [{ title: 'QA 验收', roleId: 'qa', acceptance: 'pnpm test' }], NOW + 1)
  assert.equal(ext.ok, false, '读回后的 solo 计划仍拒绝追加其它角色')
  assert.match(ext.reason, /这是 solo 计划，不能换角色或加入其它角色的任务/)
  const revRole = revisePlan(
    loadedSolo.plan,
    { goal: '换角色', tasks: [{ id: 't1', title: '改角色', roleId: 'qa', acceptance: 'pnpm test' }] },
    NOW + 2,
  )
  assert.equal(revRole.ok, false, '读回后的 solo 计划仍拒绝换角色')
  assert.match(revRole.reason, /solo 计划/)
  assert.match(revRole.reason, /不能换角色/)
  const revAdd = revisePlan(
    loadedSolo.plan,
    { goal: '加多角色', tasks: [{ title: 'QA 追加', roleId: 'qa', acceptance: 'pnpm test' }] },
    NOW + 3,
  )
  assert.equal(revAdd.ok, false, '读回后的 solo 计划仍拒绝加多角色任务')
  assert.match(revAdd.reason, /solo 计划/)

  // buildPlan(team) → save → load：字段原样往返。
  const builtTeam = buildPlan(
    { sessionId: SESSION, goal: '团队往返', tasks: PARALLEL_TASKS, maxConcurrent: 5 },
    'run-r88-rt-team',
    NOW,
  )
  assert.ok(builtTeam.ok)
  assert.equal(builtTeam.plan.allocation, 'team')
  seed(h.store, runStateOf({ plan: builtTeam.plan, bindings: [] }))
  const loadedTeam = h.store.load('run-r88-rt-team')
  assert.ok(loadedTeam)
  assert.equal(loadedTeam.plan.allocation, 'team')
  assert.equal(loadedTeam.plan.allocationReason, builtTeam.plan.allocationReason)
  assert.equal(loadedTeam.plan.maxConcurrent, 5)

  // 旧计划（无字段）save→load 零补写、不推断。
  seed(
    h.store,
    runStateOf({
      plan: planOf({ runId: 'run-r88-rt-old', tasks: [taskOf('t1', 'pending')] }),
      bindings: [],
    }),
  )
  const loadedOld = h.store.load('run-r88-rt-old')
  assert.ok(loadedOld)
  assert.equal('allocation' in loadedOld.plan, false)
  assert.equal('allocationReason' in loadedOld.plan, false)

  // 非法 allocation → 不写字段；空白理由 → 不写理由；合法理由原样保留（不 trim 改写）。
  seed(
    h.store,
    runStateOf({
      plan: {
        ...planOf({ runId: 'run-r88-rt-bad', tasks: [taskOf('t1', 'pending')] }),
        allocation: 'parallel' as never,
        allocationReason: '非法模式连带理由也应被丢弃',
      },
      bindings: [],
    }),
  )
  const loadedBad = h.store.load('run-r88-rt-bad')
  assert.ok(loadedBad)
  assert.equal('allocation' in loadedBad.plan, false)
  assert.equal('allocationReason' in loadedBad.plan, false)

  seed(
    h.store,
    runStateOf({
      plan: {
        ...planOf({ runId: 'run-r88-rt-blank', tasks: [taskOf('t1', 'pending')] }),
        allocation: 'team',
        allocationReason: '   ',
      },
      bindings: [],
    }),
  )
  const loadedBlank = h.store.load('run-r88-rt-blank')
  assert.ok(loadedBlank)
  assert.equal(loadedBlank.plan.allocation, 'team')
  assert.equal('allocationReason' in loadedBlank.plan, false)

  seed(
    h.store,
    runStateOf({
      plan: {
        ...planOf({ runId: 'run-r88-rt-keep', tasks: [taskOf('t1', 'pending')] }),
        allocation: 'team',
        allocationReason: '  保留原样理由  ',
      },
      bindings: [],
    }),
  )
  const loadedKeep = h.store.load('run-r88-rt-keep')
  assert.ok(loadedKeep)
  assert.equal(loadedKeep.plan.allocation, 'team')
  assert.equal(loadedKeep.plan.allocationReason, '  保留原样理由  ')
})
