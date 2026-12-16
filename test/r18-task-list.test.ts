/**
 * r74 · 右栏任务列表「只列进行中 / 空时只放最近完成一个」口径的单测。
 *
 * 口径（docs/teamflow/2026-11-05-r18-panel-refine/t1-task-list.md §3）：
 *  - 进行中 = status ∉ { done, cancelled, skipped }：pending/blocked/ready/running/paused/gate/
 *    review/rework/waiting/failed/interrupted 都算，保持计划顺序；
 *  - 有进行中任务时 `groups.open` 只列进行中，`groups.done = []`；
 *  - 只有 `groups.open` 为空且存在 done 时，`groups.done` 才放最近完成的一个：
 *    evidence.at 为有限正数者优先、都有时大者胜；相等或都缺失时按计划索引靠后者胜；
 *  - cancelled / skipped 两组都不出现；
 *  - 环仍按全量 `runProgressOf` 口径（done/total/ratio 不受列表过滤影响）。
 *
 * 判据落在纯函数 + 组件源码契约上：本仓没有 react-dom，DOM 断言抓不住分组归属。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  PROGRESS_RING_CIRCUMFERENCE,
  buildTaskDetail,
  isOngoingTaskStatus,
  recentCompletedTaskOf,
  taskOverviewOf,
} from '../src/client/viewmodel.ts'
import type { GateEvidence, PlanTask, TaskDetailView, TaskStatus } from '../src/shared/types.ts'

/* ────────────────────────── 夹具 ────────────────────────── */

function gateAt(at: number): GateEvidence {
  return {
    taskId: 't1',
    command: 'pnpm typecheck',
    exitCode: 0,
    tail: 'ok',
    artifacts: [],
    at,
  }
}

function taskOf(id: string, status: TaskStatus, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status,
    ...extra,
  }
}

/** `evidenceAt` 允许传坏值（0 / 负数 / NaN / Infinity / 非数字），验证「视为没有门禁时间」。 */
function detailOf(id: string, status: TaskStatus, evidenceAt?: unknown): TaskDetailView {
  const extra: Partial<PlanTask> = {}
  if (evidenceAt !== undefined) {
    extra.evidence = { ...gateAt(0), taskId: id, at: evidenceAt as number }
  }
  return buildTaskDetail(taskOf(id, status, extra), { roleName: 'dev', messageCount: 0 })
}

/**
 * 全部 TaskStatus（现共 14 态，含 r42 的 review）→ 归属。
 * 用 `Record<TaskStatus, …>` 让类型检查负责「一态不漏」。
 */
const EXPECTED_GROUP: Record<TaskStatus, 'open' | 'done' | 'none'> = {
  pending: 'open',
  blocked: 'open',
  ready: 'open',
  running: 'open',
  paused: 'open',
  gate: 'open',
  review: 'open',
  rework: 'open',
  failed: 'open',
  interrupted: 'open',
  waiting: 'open',
  done: 'done',
  cancelled: 'none',
  skipped: 'none',
}
const ALL_STATUSES = Object.keys(EXPECTED_GROUP) as TaskStatus[]

const VIEWS_DIR = new URL('../src/client/views/', import.meta.url)
const VIEWMODEL = readFileSync(new URL('../src/client/viewmodel.ts', import.meta.url), 'utf8')

function viewCode(name: string): string {
  return readFileSync(new URL(`${name}.tsx`, VIEWS_DIR), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

/* ────────────────────────── 状态归属 ────────────────────────── */

test('全部 TaskStatus 的归属：11 个进行中态 / done / cancelled / skipped 两组都不出现', () => {
  assert.equal(ALL_STATUSES.length, 14)
  for (const status of ALL_STATUSES) {
    const expected = EXPECTED_GROUP[status]
    assert.equal(isOngoingTaskStatus(status), expected === 'open', `${status} 的 isOngoingTaskStatus 口径错误`)
    const overview = taskOverviewOf([detailOf('t1', status)])
    assert.deepEqual(
      overview.groups.open.map((row) => row.id),
      expected === 'open' ? ['t1'] : [],
      `${status} 的 open 归属错误`,
    )
    assert.deepEqual(
      overview.groups.done.map((row) => row.id),
      expected === 'done' ? ['t1'] : [],
      `${status} 的 done 归属错误`,
    )
    assert.equal(overview.done, status === 'done' ? 1 : 0, `${status} 的分子口径错误`)
    const expectedText =
      status === 'done' ? '1/1' : status === 'cancelled' ? '取消 1' : status === 'skipped' ? '0/0' : '0/1'
    assert.equal(overview.text, expectedText, `${status} 的圆心文本口径错误`)
  }
  // 未知/缺省状态按进行中处理（与「非 done/cancelled/skipped」字面一致）
  assert.equal(isOngoingTaskStatus(undefined), true)
  assert.equal(isOngoingTaskStatus('something-unknown'), true)
})

test('混合状态：只列进行中任务（保持计划顺序），有进行中时 done 组为空；cancelled/skipped 不出现', () => {
  const overview = taskOverviewOf([
    detailOf('t1', 'done', 100),
    detailOf('t2', 'running'),
    detailOf('t3', 'pending'),
    detailOf('t4', 'done', 200),
    detailOf('t5', 'cancelled'),
    detailOf('t6', 'skipped'),
    detailOf('t7', 'review'),
    detailOf('t8', 'failed'),
  ])
  assert.deepEqual(
    overview.groups.open.map((row) => row.id),
    ['t2', 't3', 't7', 't8'],
    'open 组只列进行中，且保持计划顺序',
  )
  assert.deepEqual(overview.groups.done, [], '有进行中任务时 done 组必须为空')
  // 环仍按全量：done = 2，total = 8 - 2（取消/跳过不计分母）= 6
  assert.equal(overview.done, 2)
  assert.equal(overview.total, 6)
  assert.equal(overview.text, '2/6')
  // 列表里绝不会出现 cancelled / skipped
  const listed = [...overview.groups.open, ...overview.groups.done].map((row) => row.id)
  assert.equal(listed.includes('t5'), false)
  assert.equal(listed.includes('t6'), false)
})

test('cancelled / skipped：两个分组都不出现；环仍按 r65 口径', () => {
  const both = taskOverviewOf([detailOf('t1', 'cancelled'), detailOf('t2', 'skipped')])
  assert.deepEqual(both.groups.open, [])
  assert.deepEqual(both.groups.done, [])
  assert.equal(both.done, 0)
  assert.equal(both.total, 0)
  assert.equal(both.text, '取消 1', 'r65：total 排除取消/跳过，全取消时写取消数而不是 0/0')
  assert.equal(both.ratio, 0)
  // done 与 cancelled/skipped 混排：没有进行中任务 → 最近完成组只放那一个 done
  const mixed = taskOverviewOf([
    detailOf('c1', 'cancelled'),
    detailOf('t1', 'done', 50),
    detailOf('s1', 'skipped'),
  ])
  assert.deepEqual(mixed.groups.open, [])
  assert.deepEqual(mixed.groups.done.map((row) => row.id), ['t1'])
  assert.equal(mixed.total, 1)
  assert.equal(mixed.text, '1/1')
})

test('全部 done：done 组只放最近完成的一个（evidence.at 最大的）', () => {
  const overview = taskOverviewOf([
    detailOf('t1', 'done', 300),
    detailOf('t2', 'done', 200),
    detailOf('t3', 'done', 500),
  ])
  assert.equal(overview.groups.open.length, 0)
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['t3'])
  assert.equal(overview.done, 3, '环的分子仍是全量 done 数')
  assert.equal(overview.total, 3)
  assert.equal(overview.text, '3/3')
})

/* ────────────────────────── 环仍按全量任务算 ────────────────────────── */

test('环仍按全量任务算：2 done + 1 running → 2/3，列表只列 running 一行', () => {
  const overview = taskOverviewOf([
    detailOf('t1', 'done', 100),
    detailOf('t2', 'done', 200),
    detailOf('t3', 'running'),
  ])
  assert.equal(overview.done, 2)
  assert.equal(overview.total, 3)
  assert.equal(overview.text, '2/3')
  assert.equal(overview.ariaLabel, '已完成 2 / 共 3')
  assert.equal(Math.abs(overview.ratio - 2 / 3) < 1e-9, true)
  assert.equal(Math.abs(overview.dashOffset - PROGRESS_RING_CIRCUMFERENCE / 3) < 1e-9, true)
  assert.deepEqual(overview.groups.open.map((row) => row.id), ['t3'])
  assert.deepEqual(overview.groups.done, [])
})

test('空任务列表：0/0、两组都空、不出现 NaN / Infinity', () => {
  const overview = taskOverviewOf([])
  assert.equal(overview.done, 0)
  assert.equal(overview.total, 0)
  assert.equal(overview.text, '0/0')
  assert.equal(overview.ratio, 0)
  assert.equal(Number.isFinite(overview.ratio), true)
  assert.equal(Number.isFinite(overview.dashOffset), true)
  assert.equal(overview.dashOffset, PROGRESS_RING_CIRCUMFERENCE)
  assert.deepEqual(overview.groups.open, [])
  assert.deepEqual(overview.groups.done, [])
  assert.equal(recentCompletedTaskOf([]), undefined)
})

/* ────────────────────────── 最近完成 tie-break ────────────────────────── */

test('最近完成 tie-break：evidence.at 大者胜（胜过更靠后的计划索引）', () => {
  const picked = recentCompletedTaskOf([detailOf('t1', 'done', 999), detailOf('t2', 'done', 100)])
  assert.equal(picked?.id, 't1', '时间更大者胜，哪怕计划索引靠前')
  const overview = taskOverviewOf([detailOf('t1', 'done', 100), detailOf('t2', 'done', 200)])
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['t2'])
})

test('最近完成 tie-break：没有 evidence.at 时按计划索引，靠后者胜', () => {
  const overview = taskOverviewOf([
    detailOf('t1', 'done'),
    detailOf('t2', 'done'),
    detailOf('t3', 'done'),
  ])
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['t3'])
})

test('最近完成 tie-break：有 evidence.at 的优先于没有的；缺失/非正/非有限/非数字一律当「没有」', () => {
  const badValues: unknown[] = [
    0,
    -1,
    -100,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    '100',
    null,
  ]
  for (const bad of badValues) {
    // 带坏 at 的任务在更靠后的索引上，也不能胜过一个带有效 at 的靠前任务
    const picked = recentCompletedTaskOf([detailOf('t1', 'done', 5), detailOf('t2', 'done', bad)])
    assert.equal(picked?.id, 't1', `at=${String(bad)} 应视为没有门禁时间`)
    // 两个都没有有效 at 时回退计划索引，靠后者胜
    const both = recentCompletedTaskOf([detailOf('t1', 'done'), detailOf('t2', 'done', bad)])
    assert.equal(both?.id, 't2', `at=${String(bad)} 时两边都按「没有」回退索引`)
  }
  // 有效 evidence.at 优先于缺失（缺失的更靠后也不胜）
  const withAt = recentCompletedTaskOf([
    detailOf('t1', 'done', 1),
    detailOf('t2', 'done'),
  ])
  assert.equal(withAt?.id, 't1')
})

test('最近完成 tie-break：evidence.at 相等回退计划索引，靠后者胜', () => {
  const overview = taskOverviewOf([detailOf('t1', 'done', 500), detailOf('t2', 'done', 500)])
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['t2'])
})

test('最近完成只在 done 里挑：running / cancelled / skipped 有更大时间也不参与', () => {
  const picked = recentCompletedTaskOf([
    detailOf('t1', 'done', 100),
    detailOf('t2', 'running', 999),
    detailOf('t3', 'cancelled', 999),
    detailOf('t4', 'skipped', 999),
    detailOf('t5', 'done', 200),
  ])
  assert.equal(picked?.id, 't5')
})

/* ────────────────────────── 组件契约 ────────────────────────── */

test('TaskTable：组头文案是「进行中」/「最近完成」，旧文案不得残留', () => {
  const code = viewCode('TaskTable')
  assert.match(code, /open: '进行中'/)
  assert.match(code, /done: '最近完成'/)
  assert.equal(/open: '未完成'/.test(code), false, '旧组头文案「未完成」不得回流')
  assert.equal(/done: '已完成'/.test(code), false, '旧组头文案「已完成」不得回流')
  // 分组行直接消费 overview.groups（组件不做二次过滤）
  assert.match(code, /overview\.groups\[key\]/)
  assert.match(code, /taskOverviewOf\(/)
  // data-* 钩子不变
  assert.match(code, /data-task-group=\{key\}/)
  assert.match(code, /data-group-head/)
  assert.match(code, /data-task-row/)
})

/**
 * 取 TaskTable 的 grouped 分支源码（`if (grouped === true)` → 历史详情页分支的
 * `data-task-head` 之前），用于钉住「空组不渲染」这层保留的渲染逻辑。
 */
function groupedBranchOf(code: string): string {
  const start = code.indexOf('if (grouped === true)')
  const end = code.indexOf('data-task-head')
  assert.ok(start >= 0, 'TaskTable 必须保留 grouped 分支')
  assert.ok(end > start, 'TaskTable 必须保留非 grouped（历史详情页全量）分支')
  return code.slice(start, end)
}

test('TaskTable grouped：空组整组不渲染（组头一起省掉），渲染入口是过滤后的 groups', () => {
  const branch = groupedBranchOf(viewCode('TaskTable'))
  const filterAt = branch.indexOf('.filter((group) => group.rows.length > 0)')
  assert.ok(filterAt >= 0, '必须按 rows.length === 0 过滤空组，否则空分组仍出组头')
  const renderAt = branch.indexOf('groups.map(')
  assert.ok(renderAt > filterAt, '渲染入口必须是过滤后的 groups，而不是原始 key 元组')
  const sectionAt = branch.indexOf('data-task-group')
  const headAt = branch.indexOf('data-group-head')
  const rowsAt = branch.indexOf('data-task-rows')
  assert.ok(sectionAt > renderAt, 'section 由 groups.map 产出')
  assert.ok(headAt > sectionAt, '组头在 section 内')
  assert.ok(rowsAt > headAt, '行列表在组头之后')
})

test('TaskTable grouped：两组都空时整块分组列表不渲染（环不受影响）', () => {
  const branch = groupedBranchOf(viewCode('TaskTable'))
  const guardAt = branch.indexOf('groups.length === 0')
  const listAt = branch.indexOf('data-region="task-list"')
  assert.ok(guardAt >= 0, '两组都空必须有显式分支')
  assert.ok(listAt > guardAt, '空态必须在渲染分组列表之前直接返回')
  assert.equal(
    /data-progress-ring|ProgressRing/.test(branch),
    false,
    '分组分支不许自己画环：环在 TaskOverview，空列表不影响 0/0',
  )
})

test('真实场景：全完成只出「最近完成」组；有进行中时只出「进行中」组；只剩取消/跳过两组都空', () => {
  const visibleKeys = (overview: ReturnType<typeof taskOverviewOf>): readonly ('open' | 'done')[] =>
    (['open', 'done'] as const).filter((key) => overview.groups[key].length > 0)

  const allDone = taskOverviewOf([detailOf('t1', 'done', 100), detailOf('t2', 'done', 200)])
  assert.deepEqual(visibleKeys(allDone), ['done'], '全部完成时不能出现「进行中 · 0」组头')
  assert.equal(allDone.groups.done.length, 1, '最近完成组只放一个')
  assert.deepEqual(allDone.groups.done.map((row) => row.id), ['t2'])

  const mixed = taskOverviewOf([detailOf('t1', 'done', 100), detailOf('t2', 'running')])
  assert.deepEqual(visibleKeys(mixed), ['open'], '有进行中任务时 done 组为空，只渲染进行中组')

  const none = taskOverviewOf([detailOf('t1', 'cancelled'), detailOf('t2', 'skipped')])
  assert.deepEqual(visibleKeys(none), [], 'cancelled/skipped 两个分组都不出现')
})

test('导出契约：isOngoingTaskStatus / recentCompletedTaskOf 已导出并被 taskOverviewOf 使用', () => {
  assert.match(VIEWMODEL, /export function isOngoingTaskStatus\(/)
  assert.match(VIEWMODEL, /export function recentCompletedTaskOf</)
  assert.match(VIEWMODEL, /isOngoingTaskStatus\(task\.status\)/)
  assert.match(VIEWMODEL, /recentCompletedTaskOf\(tasks\)/)
})

test('TaskOverview：环与列表仍是同一次 taskOverviewOf 派生', () => {
  const code = viewCode('TaskOverview')
  assert.match(code, /taskOverviewOf\(/)
  assert.match(code, /grouped/)
})
