/**
 * r71（QA 验收）：宿主侧「任务结束大白话总结」——回执落盘 + library 投影。
 *
 * 覆盖 AC：
 *  (a) applyReceipt 收到 plainSummary → 终态任务落盘归一化后的总结；重复回执幂等、
 *      不带 plainSummary 的重放也不覆盖已有总结。
 *  (b) 回执未带 plainSummary → 用任务已有总结，否则按终态模板；review→done 人工复核
 *      路径保留旧总结，不被合成 note / 模板覆盖。
 *  (c) cancel / skip / upstream 级联取消等终态任务经 library 投影到
 *      TaskDetailView.plainSummary：非空且含标题（盘上没有总结也会按状态合成模板）。
 *  (d) 非终态任务（盘上无总结）不伪造总结：TaskDetailView.plainSummary 缺席。
 *
 * 每条断言都有可红的变异（见 04-qa-report.md「r71 补充」变异自检）：
 *  - 删掉终态模板 → (b)(c) 红；
 *  - 去掉 library 投影（src/host/library.ts 的两行）→ (c) 红；
 *  - 回执取值链去掉「任务已有总结」→ (b) review→done 红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { runDetailOf } from '../src/host/library.ts'
import { RUN_STATE_VERSION, type RunState } from '../src/host/store.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import { plainSummaryOf } from '../src/shared/plain-summary.ts'
import type { PlanTask, TaskStatus } from '../src/shared/types.ts'

const RUN_ID = 'run-r71-host'

function taskOf(id: string, title: string, status: TaskStatus, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status,
    ...extra,
  }
}

function stateOf(tasks: PlanTask[], over: Partial<Omit<RunState, 'plan'>> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plannedAt: 1_000,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...over,
    plan: {
      runId: RUN_ID,
      sessionId: 'sess-r71-host',
      createdAt: 1_000,
      status: 'dispatching',
      tasks,
      maxConcurrent: 3,
    },
  }
}

/* ───────────────────────── (a) 回执落盘 ───────────────────────── */

test('(a) applyReceipt：回执带 plainSummary → 终态任务落盘归一化后的总结（不是通用模板）', () => {
  const next = applyReceipt(
    stateOf([taskOf('t1', '修登录', 'running')]),
    't1',
    { verdict: 'done', plainSummary: '  把登录  修好了\n并补了测试  ' },
    2_000,
  )
  const task = next.plan.tasks[0]
  assert.equal(task.status, 'done', '前置：任务确实进入终态')
  assert.equal(task.plainSummary, '把登录 修好了 并补了测试', '总结必须 trim + 折叠空白后落盘')
  assert.notEqual(
    task.plainSummary,
    plainSummaryOf({ title: task.title, status: 'done' }),
    '落盘的必须是成员自述，不是终态模板',
  )
})

test('(a) applyReceipt：重复回执幂等，不改写已落盘的总结；不带 plainSummary 的重放也不覆盖', () => {
  const receipt = { verdict: 'done' as const, plainSummary: '登录页已修好并补齐测试' }
  const once = applyReceipt(stateOf([taskOf('t1', '修登录', 'running')]), 't1', receipt, 2_000)
  const twice = applyReceipt(once, 't1', receipt, 3_000)
  assert.deepEqual(twice.plan.tasks[0], once.plan.tasks[0], '同一条回执重放后任务对象完全一致')
  assert.equal(twice.plan.tasks[0].plainSummary, '登录页已修好并补齐测试')

  const replayBare = applyReceipt(once, 't1', { verdict: 'done' }, 4_000)
  assert.equal(replayBare.plan.tasks[0].plainSummary, '登录页已修好并补齐测试', '不带总结的重放不得覆盖已有总结')
  assert.equal(replayBare.plan.tasks[0].status, 'done')
})

test('(a) applyReceipt：回执带超长 plainSummary → 落盘也受 160 字符上限约束（含省略号）', () => {
  const next = applyReceipt(
    stateOf([taskOf('t1', '长总结', 'running')]),
    't1',
    { verdict: 'done', plainSummary: '字'.repeat(200) },
    2_000,
  )
  const summary = next.plan.tasks[0].plainSummary
  assert.ok(summary, '必须落盘')
  assert.equal(summary!.length, 160)
  assert.ok(summary!.endsWith('…'))
})

/* ───────────────────────── (b) 缺省回落与复核 ───────────────────────── */

test('(b) applyReceipt：回执未带 plainSummary → 任务已有总结优先，否则按终态模板兜底', () => {
  const withExisting = applyReceipt(
    stateOf([taskOf('t1', '已有总结', 'running', { plainSummary: '  成员原来写的总结  ' })]),
    't1',
    { verdict: 'done', note: '队长合成的回执说明' },
    2_000,
  )
  assert.equal(withExisting.plan.tasks[0].status, 'done')
  assert.equal(withExisting.plan.tasks[0].plainSummary, '成员原来写的总结', '已有总结优先于模板，不被 note 覆盖')

  const bare = applyReceipt(stateOf([taskOf('t2', '无总结', 'running')]), 't2', { verdict: 'done' }, 2_000)
  assert.equal(bare.plan.tasks[0].plainSummary, '任务「无总结」已经做完了。', '没有总结时按终态模板兜底')

  const blank = applyReceipt(
    stateOf([taskOf('t3', '空白总结', 'running', { plainSummary: '   ' })]),
    't3',
    { verdict: 'done', plainSummary: '   \n\t ' },
    2_000,
  )
  assert.equal(blank.plan.tasks[0].plainSummary, '任务「空白总结」已经做完了。', '纯空白视同没给，回落模板')

  const failed = applyReceipt(stateOf([taskOf('t4', '失败任务', 'running')]), 't4', { verdict: 'failed' }, 2_000)
  assert.equal(failed.plan.tasks[0].plainSummary, '任务「失败任务」没有做成，需要人工看一下。')
})

test('(b) applyReceipt：review→done 人工复核路径保留旧总结，不被合成 note / 模板覆盖', () => {
  const reviewed = applyReceipt(
    stateOf([taskOf('t1', '等人工验收', 'running')]),
    't1',
    { verdict: 'review', plainSummary: '  改完了，等人工验收  ' },
    2_000,
  )
  assert.equal(reviewed.plan.tasks[0].status, 'review')
  assert.equal(reviewed.plan.tasks[0].plainSummary, '改完了，等人工验收')

  const approved = applyReceipt(
    reviewed,
    't1',
    { verdict: 'done', note: '复核通过：人工验收 OK' },
    3_000,
  )
  const task = approved.plan.tasks[0]
  assert.equal(task.status, 'done')
  assert.equal(task.plainSummary, '改完了，等人工验收', 'review→done 不得用模板或 note 覆盖已有总结')
  assert.notEqual(task.plainSummary, '复核通过：人工验收 OK')
  assert.notEqual(task.plainSummary, plainSummaryOf({ title: task.title, status: 'done' }), '不得回落成通用模板')
})

/* ───────────────────────── (c) library 投影 ───────────────────────── */

test('(c) library 投影：cancel / skip / upstream 级联取消等终态任务的 TaskDetailView.plainSummary 非空且含标题', () => {
  const tasks: PlanTask[] = [
    taskOf('t-done', '修登录', 'done'),
    taskOf('t-failed', '改支付', 'failed'),
    taskOf('t-cancel', '删旧接口', 'cancelled'),
    taskOf('t-upstream', '发布版本', 'cancelled', { cancelledBy: 'upstream' }),
    taskOf('t-skip', '补文档', 'skipped'),
    taskOf('t-interrupted', '迁移数据', 'interrupted'),
  ]
  const detail = runDetailOf(stateOf(tasks), 5_000)
  assert.equal(detail.tasks.length, tasks.length)

  for (const source of tasks) {
    const view = detail.tasks.find((item) => item.id === source.id)
    assert.ok(view, `投影必须包含任务 ${source.id}`)
    assert.equal(typeof view!.plainSummary, 'string', `${source.id} 是终态，必须有 plainSummary（去掉 library 投影 → 红）`)
    assert.ok(view!.plainSummary!.length > 0, `${source.id} 的 plainSummary 不能是空串`)
    assert.ok(view!.plainSummary!.includes(source.title), `${source.id} 的总结必须含任务标题「${source.title}」`)
  }

  const byId = new Map(detail.tasks.map((item) => [item.id, item]))
  assert.equal(byId.get('t-done')!.plainSummary, '任务「修登录」已经做完了。')
  assert.equal(byId.get('t-failed')!.plainSummary, '任务「改支付」没有做成，需要人工看一下。')
  assert.equal(byId.get('t-cancel')!.plainSummary, '任务「删旧接口」被取消了。')
  assert.equal(byId.get('t-upstream')!.plainSummary, '任务「发布版本」没有执行，因为前面的任务没做成。')
  assert.equal(byId.get('t-skip')!.plainSummary, '任务「补文档」跳过了，没有执行。')
  assert.equal(byId.get('t-interrupted')!.plainSummary, '任务「迁移数据」中途断了，没有跑完。')
})

test('(c) library 投影：盘上已有成员自述总结时原样（归一化后）投影，不被模板覆盖', () => {
  const detail = runDetailOf(
    stateOf([taskOf('t1', '修登录', 'done', { plainSummary: '  登录页已经修好，补了 3 条回归  ' })]),
    5_000,
  )
  assert.equal(detail.tasks[0].plainSummary, '登录页已经修好，补了 3 条回归')
})

/* ───────────────────────── (d) 非终态不伪造 ───────────────────────── */

test('(d) library 投影：非终态任务（盘上无总结）不伪造总结，plainSummary 缺席', () => {
  const nonTerminal: TaskStatus[] = ['pending', 'blocked', 'ready', 'running', 'paused', 'gate', 'review', 'rework', 'waiting']
  const tasks = nonTerminal.map((status) => taskOf(`t-${status}`, `任务-${status}`, status))
  const detail = runDetailOf(stateOf(tasks), 5_000)
  for (const status of nonTerminal) {
    const view = detail.tasks.find((item) => item.id === `t-${status}`)
    assert.ok(view, `投影必须包含任务 t-${status}`)
    assert.equal(
      view!.plainSummary,
      undefined,
      `非终态 ${status} 且没有总结时不得伪造 plainSummary（删掉终态判断 → 红）`,
    )
  }
})

test('(d) library 投影：非终态任务若已有真实总结则投影该总结（不丢成员自述）', () => {
  const detail = runDetailOf(
    stateOf([taskOf('t1', '修登录', 'running', { plainSummary: '  还在改登录页  ' })]),
    5_000,
  )
  assert.equal(detail.tasks[0].plainSummary, '还在改登录页')
})
