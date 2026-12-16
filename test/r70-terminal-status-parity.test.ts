/**
 * r70 P1-3 守卫：任务终态集合只有一个来源（`src/shared/task-actions.ts` 的
 * `TERMINAL_TASK_STATUSES`）。`store.ts` 的 `SUMMARY_TERMINAL_STATUSES`（列表摘要）
 * 与 `team/dispatch.ts` 的 `TERMINAL_TASK_STATUSES`（写域释放 / `isTerminalTaskStatus`）
 * 都引用它，且对全部 14 个 TaskStatus 逐一与期望集合比对。
 *
 * 变异自检（改任一处集合本测试必须红）：
 *  1. 给共享集合加/删任一状态（如删 `interrupted`、加 `review`）→ 逐态断言与 EXPECTED 不等，红；
 *  2. 把 store.ts 或 dispatch.ts 改回手抄的另一份集合（如漏 `interrupted`）→
 *     该模块导出的集合与共享集合同态断言不等，且源码断言「引用共享常量」也红；
 *  3. 只改 isTerminalTaskStatus 的判据（不再查集合）→ 逐态等价比对红。
 *
 * 不锁定顺序，只锁成员关系（集合语义）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TaskStatus } from '../src/shared/types.ts'
import { TASK_STATUS_LABELS, TERMINAL_TASK_STATUSES } from '../src/shared/task-actions.ts'
import { SUMMARY_TERMINAL_STATUSES } from '../src/host/store.ts'
import {
  TERMINAL_TASK_STATUSES as DISPATCH_TERMINAL_TASK_STATUSES,
  isTerminalTaskStatus,
} from '../src/host/team/dispatch.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 14 态逐条写死：状态机改名/增删时这里与标签表同时失配，强制人工复核终态口径。 */
const ALL_TASK_STATUSES: readonly TaskStatus[] = [
  'pending',
  'ready',
  'blocked',
  'waiting',
  'running',
  'rework',
  'failed',
  'interrupted',
  'gate',
  'review',
  'paused',
  'done',
  'cancelled',
  'skipped',
]

const EXPECTED_TERMINAL: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'done',
  'failed',
  'cancelled',
  'skipped',
  'interrupted',
])

test('TaskStatus 清单与共享标签表都是同一组 14 态（防止测试清单过期）', () => {
  assert.equal(ALL_TASK_STATUSES.length, 14)
  assert.equal(new Set(ALL_TASK_STATUSES).size, 14)
  assert.deepEqual(
    [...Object.keys(TASK_STATUS_LABELS)].sort(),
    [...ALL_TASK_STATUSES].sort(),
    'TASK_STATUS_LABELS 的键必须与 14 态清单一致',
  )
})

for (const status of ALL_TASK_STATUSES) {
  test(`AC-1 终态判定同源且一致：${status}`, () => {
    const shared = TERMINAL_TASK_STATUSES.has(status)
    const summary = SUMMARY_TERMINAL_STATUSES.has(status)
    const dispatchSet = DISPATCH_TERMINAL_TASK_STATUSES.has(status)
    const predicate = isTerminalTaskStatus(status)
    const expected = EXPECTED_TERMINAL.has(status)
    assert.equal(shared, expected, `共享集合对 ${status} 的判定应为 ${expected}`)
    assert.equal(summary, expected, `SUMMARY_TERMINAL_STATUSES 对 ${status} 的判定应为 ${expected}`)
    assert.equal(dispatchSet, expected, `dispatch TERMINAL_TASK_STATUSES 对 ${status} 的判定应为 ${expected}`)
    assert.equal(predicate, expected, `isTerminalTaskStatus(${status}) 应为 ${expected}`)
    assert.equal(summary, dispatchSet, `SUMMARY 与 TERMINAL 对 ${status} 必须等价`)
  })
}

test('SUMMARY_TERMINAL_STATUSES 与 dispatch 的 TERMINAL_TASK_STATUSES 是同一份集合引用', () => {
  assert.equal(SUMMARY_TERMINAL_STATUSES, TERMINAL_TASK_STATUSES)
  assert.equal(DISPATCH_TERMINAL_TASK_STATUSES, TERMINAL_TASK_STATUSES)
})

test('源码守卫：store.ts 与 dispatch.ts 不再手抄终态字面量', () => {
  const store = readFileSync(join(ROOT, 'src/host/store.ts'), 'utf8')
  const dispatch = readFileSync(join(ROOT, 'src/host/team/dispatch.ts'), 'utf8')
  assert.match(store, /import \{[^}]*\bTERMINAL_TASK_STATUSES\b[^}]*\} from '\.\.\/shared\/task-actions\.ts'/)
  assert.match(dispatch, /import \{[^}]*\bTERMINAL_TASK_STATUSES\b[^}]*\} from '\.\.\/\.\.\/shared\/task-actions\.ts'/)
})
