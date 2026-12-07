/**
 * r65 回归：blocked 语义（「已取消覆盖 blocked」真 bug + 级联终结 + 计数口径）。
 *
 * 真机证据（run-mxcqnyyi-mqz.json，46 任务）：t6–t9 身上 `cancelledBy='revision'` 与
 * `cancelReason` 都在、`status` 却是 `blocked` —— reviePlan 已把它们取消，却被
 * `bridge.ts` 的下游循环用**修订前快照**覆盖；而 `depSatisfied` 只认 done/skipped，
 * cancelled 永不算满足 → 永久阻塞、allSettled 永假、plan 永不收口。
 *
 * 本文件锁四件事（每条都对应一条真实失效路径，不是「实现写完了」的同义改写）：
 *  ① 需求修订同时作废上游与下游时，下游不许被降级成 blocked（走真 reviseRun）；
 *  ② settleUnreachable 纯函数矩阵（含链式、skipped、failed、多依赖、幂等；
 *     D1：pending/ready 也级联、waiting 例外绝不作废）；
 *  ③ progressOf 计入排除 cancelled/skipped 的 total 与单独的 cancelled；
 *  ④ 真机 run 副本启动自愈：t6–t9 → cancelled/upstream、plan 收口、二次零改写；
 *  ⑥ 门禁收口前先级联终结（applyReceipt 的 allSettled 判定）+ 客户端与宿主同口径。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { settleUnreachable } from '../src/host/plan/graph.ts'
import { progressOf } from '../src/host/plan/plan.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import { RunsStore, reconcileStalePlans, repairClosedRuns } from '../src/host/store.ts'
import { runProgressOf, progressParityGaps } from '../src/client/viewmodel.ts'
import type { GateEvidence, PlanTask } from '../src/shared/types.ts'
import {
  bindingOf,
  createHarness,
  NOW,
  planOf,
  RUN,
  runStateOf,
  SESSION,
  seed,
  taskOf,
} from './r21-harness.ts'

const REAL_RUN = join(homedir(), '.dsh', 'auto-team', 'runs', 'run-mxcqnyyi-mqz.json')

function task(id: string, status: PlanTask['status'], extra: Partial<PlanTask> = {}): PlanTask {
  return taskOf(id, status, extra)
}

function evidenceOf(taskId: string): GateEvidence {
  return { taskId, command: 'true', exitCode: 0, tail: '', artifacts: [], at: NOW }
}

/* ───────────── ① 真 bug 回归：修订同时作废上游与下游 ───────────── */

test('r65 ①：修订同时作废上游与下游，下游保持 cancelled（不得被降级 blocked）', async () => {
  const h = createHarness()
  const plan = planOf({
    status: 'dispatching',
    tasks: [
      task('t1', 'running'),
      // 修订前正是 blocked（真机 t6–t9 的形状）：旧自愈循环读旧快照 → 误判「非终态」→ 写回 blocked。
      task('t2', 'blocked', { dependsOn: ['t1'], waitingOn: ['t1'], waitReason: '上游 t1 尚未完成' }),
      task('t3', 'pending', { dependsOn: ['t2'] }),
    ],
  })
  seed(h.store, runStateOf({ plan, bindings: [bindingOf('t1', '开发-1')] }))

  const result = await h.bridge.revise(SESSION, RUN, { goal: '砍掉 t1 与下游 t2', cancelledTaskIds: ['t1', 't2'] })
  assert.equal(result.ok, true, '修订必须成功')

  const stored = h.store.load(RUN)
  assert.ok(stored)
  const t1 = stored.plan.tasks.find((item) => item.id === 't1')
  const t2 = stored.plan.tasks.find((item) => item.id === 't2')
  const t3 = stored.plan.tasks.find((item) => item.id === 't3')

  // 下游 t2 是本次修订直接作废的任务：cancelled 与「作废理由」都必须原样活着。
  assert.equal(t2?.status, 'cancelled', '下游 t2 必须是 cancelled（修前会被写回 blocked）')
  assert.notEqual(t2?.status, 'blocked')
  assert.equal(t2?.cancelledBy, 'revision')
  assert.match(t2?.cancelReason ?? '', /需求修订/, '作废理由必须保留，不得被下游循环抹掉')
  assert.equal(t2?.cancelledAt, NOW)
  assert.equal(t2?.waitingOn, undefined, '已决任务不许留下阻塞等待标记')

  // t3 依赖 t2：t2 取消后依赖永不满足 → 级联作废，原因可追溯到 t2。
  assert.equal(t3?.status, 'cancelled')
  assert.equal(t3?.cancelledBy, 'upstream')
  assert.equal(t3?.cancelReason, '上游 t2 已取消，依赖无法满足')

  // 全部结清 → 计划收口，否则面板永远显示「运行中」。
  assert.equal(stored.plan.status, 'terminated')
  assert.equal(stored.finishedAt, NOW)
})

/* ───────────── ② settleUnreachable 纯函数矩阵 ───────────── */

const AT = 1_700_000_000_123

test('r65 ②：cancelled 上游 → 直接下游级联取消（原因写明上游）', () => {
  const tasks = [task('a', 'cancelled'), task('b', 'blocked', { dependsOn: ['a'] })]
  const result = settleUnreachable(tasks, AT)
  assert.equal(result.changed, 1)
  const b = result.tasks.find((item) => item.id === 'b')
  assert.equal(b?.status, 'cancelled')
  assert.equal(b?.cancelledBy, 'upstream')
  assert.equal(b?.cancelledAt, AT)
  assert.equal(b?.cancelReason, '上游 a 已取消，依赖无法满足')
})

test('r65 ②：skipped 上游按 depSatisfied 口径视为「满足」，不级联（只解锁）', () => {
  // 口径依据 src/host/plan/graph.ts 的 depSatisfied：done 与 skipped 都算满足。
  // 「跳过」= 用户判定这条不必做，下游照常可被解锁，不是「永远等不到」。
  const tasks = [task('a', 'skipped'), task('b', 'blocked', { dependsOn: ['a'] })]
  assert.equal(settleUnreachable(tasks, AT).changed, 0)
})

test('r65 ②：链式 A→B→C 一次调用迭代到不动点', () => {
  const tasks = [
    task('a', 'cancelled'),
    task('b', 'blocked', { dependsOn: ['a'] }),
    task('c', 'blocked', { dependsOn: ['b'] }),
  ]
  const result = settleUnreachable(tasks, AT)
  assert.equal(result.changed, 2, 'A、B 都要级联（单趟扫描抓不到 C）')
  assert.equal(result.tasks.find((item) => item.id === 'b')?.status, 'cancelled')
  assert.equal(result.tasks.find((item) => item.id === 'c')?.status, 'cancelled')
})

test('r65 ②：failed 上游也级联（r65 t4），且死因写明「已失败」', () => {
  const tasks = [task('a', 'failed'), task('b', 'blocked', { dependsOn: ['a'] })]
  const result = settleUnreachable(tasks, AT)
  assert.equal(result.changed, 1)
  const b = result.tasks.find((item) => item.id === 'b')
  assert.equal(b?.status, 'cancelled')
  assert.equal(b?.cancelReason, '上游 a 已失败，依赖无法满足', '失败上游与取消上游必须可区分')
})

test('r65 ②：上游 done 不级联；多依赖只取消其一不级联', () => {
  const doneUpstream = [task('a', 'done'), task('b', 'blocked', { dependsOn: ['a'] })]
  assert.equal(settleUnreachable(doneUpstream, AT).changed, 0, 'done 满足依赖')

  const multi = [
    task('a', 'cancelled'),
    // 还有一条 pending 的上游：它不是永远等不到，不能替用户把它级联掉。
    task('b', 'pending'),
    task('c', 'blocked', { dependsOn: ['a', 'b'] }),
  ]
  assert.equal(settleUnreachable(multi, AT).changed, 0, '只有部分未满足依赖已死时不许级联')
})

test('r65 ②：已决任务身份不变；非 blocked 的不被改写；幂等（第二次 changed===0）', () => {
  const terminal = [
    task('d', 'done'),
    task('f', 'failed'),
    task('c', 'cancelled', { dependsOn: ['d'] }),
    task('s', 'skipped', { dependsOn: ['f'] }),
  ]
  const untouched = settleUnreachable(terminal, AT)
  assert.equal(untouched.changed, 0)
  assert.deepEqual(untouched.tasks.map((item) => item.status), ['done', 'failed', 'cancelled', 'skipped'])

  const blockedWithDoneDep = [task('d', 'done'), task('b', 'blocked', { dependsOn: ['d'] })]
  assert.equal(settleUnreachable(blockedWithDoneDep, AT).changed, 0)

  const once = settleUnreachable(
    [task('a', 'cancelled'), task('b', 'blocked', { dependsOn: ['a'] })],
    AT,
  )
  const twice = settleUnreachable(once.tasks, AT)
  assert.equal(twice.changed, 0, '第二次必须零改动（启动对账每 tick 都会跑）')
})

test('r65 ②：pending/ready 且未满足依赖全死 → 级联取消（D1 链尾缺口）', () => {
  // D1 的形状：修订只把**直接下游**转 blocked，更下游（修订前就是 pending/ready）没有任何
  // 环节再把它转 blocked。旧候选集只含 blocked → 它停在 pending，依赖已 cancelled、
  // readyTasks 不派、allSettled 不收 → 面板永远「运行中」。
  // 候选集合必须含 pending/ready，否则这条会红（t5 的修复点，见 src/host/plan/graph.ts:167）。
  const tasks = [
    task('a', 'cancelled'),
    task('b', 'pending', { dependsOn: ['a'] }),
    task('c', 'ready', { dependsOn: ['a'] }),
  ]
  const result = settleUnreachable(tasks, AT)
  assert.equal(result.changed, 2, 'pending 与 ready 都必须被级联（不是只有 blocked）')
  const b = result.tasks.find((item) => item.id === 'b')
  assert.equal(b?.status, 'cancelled')
  assert.equal(b?.cancelledBy, 'upstream')
  assert.equal(b?.cancelReason, '上游 a 已取消，依赖无法满足')
  assert.equal(b?.cancelledAt, AT)
  const c = result.tasks.find((item) => item.id === 'c')
  assert.equal(c?.status, 'cancelled', 'ready 也是「还没开跑、只在等依赖」')
  assert.equal(c?.cancelReason, '上游 a 已取消，依赖无法满足')
})

test('r65 ②：waiting（写域等待）即使未满足依赖全死也不作废（防修复过头）', () => {
  // `waiting` 等的是写域锁、不是依赖：锁释放后它必须还能自己跑。
  // 把它一起作废就是「修复过头」——用户什么都没取消，任务却被悄悄取消。
  const waitingOnScope = {
    dependsOn: ['a'],
    waitingOn: ['lock-holder'],
    waitReason: '等待写域 test/ 释放',
  }
  const tasks = [
    task('a', 'cancelled'),
    task('b', 'waiting', waitingOnScope),
  ]
  const result = settleUnreachable(tasks, AT)
  assert.equal(result.changed, 0, 'waiting 不在候选状态里，不得被级联')
  const b = result.tasks.find((item) => item.id === 'b')
  assert.equal(b?.status, 'waiting')
  assert.deepEqual(b?.waitingOn, ['lock-holder'], '写域等待标记必须原样保留')
  assert.equal(b?.waitReason, '等待写域 test/ 释放')
  assert.equal(b?.cancelReason, undefined)
  assert.equal(b?.cancelledBy, undefined)
  assert.equal(b?.cancelledAt, undefined)
  assert.equal(result.tasks, tasks, '零改动时应原样返回同一数组')
})

/* ───────────── ③ progressOf 计数口径 ───────────── */

test('r65 ③：取消/跳过不进 total，cancelled 单独计数', () => {
  const tasks = [
    task('t1', 'done'),
    task('t2', 'done'),
    task('t3', 'cancelled'),
    task('t4', 'skipped'),
    task('t5', 'pending'),
  ]
  const progress = progressOf(tasks)
  assert.equal(progress.done, 2)
  assert.equal(progress.total, 3, 'cancelled 与 skipped 都不算要完成的总数')
  assert.equal(progress.cancelled, 1, 'cancelled 只统计 cancelled，不含 skipped')
  assert.equal(progress.ratio, 2 / 3)
})

test('r65 ③：全部取消 → total 0 / ratio 1（不是 NaN，也不是 0/0 未开始）', () => {
  const progress = progressOf([task('t1', 'cancelled'), task('t2', 'cancelled')])
  assert.deepEqual(progress, { done: 0, total: 0, ratio: 1, cancelled: 2 })
})

/* ───────────── ④ 真机 run 副本：启动自愈 + 零改写 ───────────── */

test('r65 ④：真机 run 副本启动自愈（t6–t9 → cancelled、plan 收口、二次零改写）', { skip: !existsSync(REAL_RUN) }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'r65-real-'))
  const runsDir = join(dir, 'runs')
  mkdirSync(runsDir)
  const target = join(runsDir, 'run-mxcqnyyi-mqz.json')
  copyFileSync(REAL_RUN, target)
  const store = new RunsStore(runsDir)

  // 启动对账：now 远晚于最后活动、staleMs=0 → 这条 dispatching 的残留 run 必须被收口。
  const now = Date.now() + 7 * 86_400_000
  const reconciled = reconcileStalePlans(store, { now, staleMs: 0 })
  assert.deepEqual(reconciled, ['run-mxcqnyyi-mqz'], '残留 run 必须被对账收口')

  const state = store.load('run-mxcqnyyi-mqz')
  assert.ok(state)
  assert.equal(state.plan.tasks.length, 46)
  for (const id of ['t4', 't5', 'j9b']) {
    assert.equal(state.plan.tasks.find((item) => item.id === id)?.status, 'cancelled')
  }
  // 真机脏点：修订作废过、却停在 blocked 的四条任务。
  for (const id of ['t6', 't7', 't8', 't9']) {
    const item: PlanTask | undefined = state.plan.tasks.find((candidate) => candidate.id === id)
    assert.equal(item?.status, 'cancelled', `${id} 必须被级联作废，而不是永远 blocked`)
    assert.equal(item?.cancelledBy, 'upstream', `${id} 的死因必须可追溯`)
    assert.match(item?.cancelReason ?? '', /^上游 t\d 已取消，依赖无法满足$/, `${id} 的原因要写明上游`)
  }
  assert.equal(state.plan.status, 'terminated')
  assert.equal(typeof state.finishedAt, 'number', '收口必须带结束时刻（面板否则显示「不可得」）')

  const progress = progressOf(state.plan.tasks)
  assert.deepEqual(progress, { done: 39, total: 39, ratio: 1, cancelled: 7 }, '39 done + 7 cancelled = 46')

  // 二次启动：已是终态 → 对账与修复都零写入，文件字节逐字不变。
  const before = readFileSync(target)
  assert.deepEqual(reconcileStalePlans(store, { now: now + 1, staleMs: 0 }), [])
  assert.deepEqual(repairClosedRuns(store), [])
  assert.deepEqual(readFileSync(target), before, '幂等：第二次启动不得改写任何字节')
})

/* ───────────── ⑥ 收口判定前必须级联终结 ───────────── */

test('r65 ⑥：收口前先 settleUnreachable —— 只剩「上游已取消的下游 blocked」时计划也要 terminated', () => {
  const state = runStateOf({
    plan: planOf({
      status: 'dispatching',
      tasks: [
        task('t1', 'running'),
        task('t9', 'cancelled', { dependsOn: [] }),
        task('t2', 'blocked', { dependsOn: ['t9'] }),
        task('t3', 'blocked', { dependsOn: ['t2'] }),
      ],
    }),
  })
  const next = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, NOW)

  assert.equal(next.plan.tasks.find((item) => item.id === 't1')?.status, 'done')
  assert.equal(next.plan.tasks.find((item) => item.id === 't2')?.status, 'cancelled')
  assert.equal(next.plan.tasks.find((item) => item.id === 't2')?.cancelledBy, 'upstream')
  assert.equal(next.plan.tasks.find((item) => item.id === 't3')?.status, 'cancelled')
  assert.equal(next.plan.status, 'terminated', 'blocked 不在 SETTLED 里，必须先级联再判收口')
  assert.equal(next.finishedAt, NOW)
})

/* ───────────── ⑥ 客户端与宿主同口径 ───────────── */

test('r65 ⑥：客户端 runProgressOf 与宿主 progressOf 逐字段同口径', () => {
  const tasks = [
    task('t1', 'done'),
    task('t2', 'cancelled'),
    task('t3', 'done'),
    task('t4', 'skipped'),
    task('t5', 'running'),
  ]
  assert.deepEqual(runProgressOf(tasks), progressOf(tasks))
  assert.deepEqual(progressParityGaps(runProgressOf(tasks), progressOf(tasks)), [])
})
