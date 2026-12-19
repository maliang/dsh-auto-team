/**
 * r85 回执巡检（receipt watchdog）纯逻辑单测（P01–P12 + 结构守卫）。
 *
 * 契约见 docs/teamflow/2026-12-18-r85-receipt-watchdog/01-design.md §3 / §13.1。
 * 本文件只测纯模块：零 IO、零时钟（时间全部由入参注入）、零宿主 API；
 * 真实 apply() 集成部分（I01–I22）由后续接线任务补在同一契约下。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  RECEIPT_WATCHDOG_KEY_COOLDOWN_MS,
  RECEIPT_WATCHDOG_PERIOD_MS,
  RECEIPT_WATCHDOG_QUIET_MS,
  RECEIPT_WATCHDOG_TASK_THROTTLE_MS,
  receiptWatchdogCandidateOf,
  receiptWatchdogCooldownElapsed,
  receiptWatchdogDue,
  receiptWatchdogLastActivityAtOf,
  receiptWatchdogThrottled,
  type ReceiptWatchdogFacts,
} from '../src/host/team/receipt-watchdog.ts'
import { autoReceiptKeyOf } from '../src/host/team/auto-receipt.ts'
import type { TaskStatus } from '../src/shared/types.ts'

const NOW = 1_800_000_000_000
const MIN = 60 * 1000
const QUIET = 5 * MIN
/** 全部满足候选的基线事实：时间戳统一为 NOW - 6 分钟（已静默 ≥5 分钟）。 */
function factsOf(overrides: Partial<ReceiptWatchdogFacts> = {}): ReceiptWatchdogFacts {
  const old = NOW - 6 * MIN
  return {
    enabled: true,
    planPaused: false,
    taskPaused: false,
    status: 'running',
    hasEvidence: false,
    hasAcceptance: true,
    hasBinding: true,
    progressAt: old,
    silentFinishAt: old,
    startedAt: old,
    spawnedAt: old,
    revisedAt: old,
    lastResumeAt: old,
    now: NOW,
    ...overrides,
  }
}

test('P01 receiptWatchdogDue：首跑立即；未满周期 false；满周期（含等号）true；时钟回拨 true', () => {
  const t0 = NOW
  assert.equal(receiptWatchdogDue(undefined, t0), true)
  assert.equal(receiptWatchdogDue(t0, t0 + QUIET - 1), false)
  assert.equal(receiptWatchdogDue(t0, t0 + QUIET), true)
  assert.equal(receiptWatchdogDue(t0, t0 - 1), true)
  // 注入 periodMs 而不是只认常量
  assert.equal(receiptWatchdogDue(t0, t0 + 999, 1000), false)
  assert.equal(receiptWatchdogDue(t0, t0 + 1000, 1000), true)
  assert.equal(RECEIPT_WATCHDOG_PERIOD_MS, QUIET)
})

test('P02 静默阈值边界：now - lastActivityAt < 5min → ACTIVE；>= 5min → candidate', () => {
  const t0 = NOW - QUIET
  const before = receiptWatchdogCandidateOf(factsOf({ progressAt: t0, silentFinishAt: t0, startedAt: t0, spawnedAt: t0, revisedAt: t0, lastResumeAt: t0, now: t0 + QUIET - 1 }))
  assert.equal(before.candidate, false)
  assert.equal(before.reason, 'ACTIVE')
  assert.equal(before.lastActivityAt, t0)

  const at = receiptWatchdogCandidateOf(factsOf({ progressAt: t0, silentFinishAt: t0, startedAt: t0, spawnedAt: t0, revisedAt: t0, lastResumeAt: t0, now: t0 + QUIET }))
  assert.equal(at.candidate, true)
  assert.equal(at.reason, undefined)
  assert.equal(at.lastActivityAt, t0)
  // 注入 quietMs 生效
  const custom = receiptWatchdogCandidateOf(factsOf({ progressAt: t0, silentFinishAt: t0, startedAt: t0, spawnedAt: t0, revisedAt: t0, lastResumeAt: t0, now: t0 + 1000 }), 1000)
  assert.equal(custom.candidate, true)
  assert.equal(receiptWatchdogCandidateOf(factsOf({ progressAt: t0, silentFinishAt: t0, startedAt: t0, spawnedAt: t0, revisedAt: t0, lastResumeAt: t0, now: t0 + 999 }), 1000).candidate, false)
})

test('P03 每个 skip reason 各一例（NOT_RUNNING 覆盖全部非 running 状态；空验收含空串与纯空白）', () => {
  const cases: [Partial<ReceiptWatchdogFacts>, string][] = [
    [{ enabled: false }, 'NOT_ENABLED'],
    [{ planPaused: true }, 'PLAN_PAUSED'],
    [{ taskPaused: true }, 'TASK_PAUSED'],
    [{ hasEvidence: true }, 'HAS_EVIDENCE'],
    [{ hasAcceptance: false }, 'NO_ACCEPTANCE'],
    [{ hasBinding: false }, 'NO_BINDING'],
  ]
  for (const [overrides, reason] of cases) {
    const d = receiptWatchdogCandidateOf(factsOf(overrides))
    assert.equal(d.candidate, false, reason)
    assert.equal(d.reason, reason)
    assert.equal(d.lastActivityAt, NOW - 6 * MIN, `${reason} 仍应回报 lastActivityAt`)
  }
  const nonRunning: TaskStatus[] = ['pending', 'blocked', 'ready', 'paused', 'gate', 'review', 'done', 'rework', 'failed', 'interrupted', 'waiting', 'cancelled', 'skipped']
  for (const status of nonRunning) {
    const d = receiptWatchdogCandidateOf(factsOf({ status }))
    assert.equal(d.candidate, false, `status=${status}`)
    assert.equal(d.reason, 'NOT_RUNNING', `status=${status}`)
  }
  // 生产事实来源：「''」与「'   '」trim 后为空
  for (const acceptance of ['', '   ', '\t\n']) {
    const d = receiptWatchdogCandidateOf(factsOf({ hasAcceptance: acceptance.trim() !== '' }))
    assert.equal(d.reason, 'NO_ACCEPTANCE', `acceptance=${JSON.stringify(acceptance)}`)
    assert.equal(d.candidate, false)
  }
})

test('P04 六个时间戳任一单独为最新且 < 5 分钟 → ACTIVE，lastActivityAt 等于该值', () => {
  const keys = ['progressAt', 'silentFinishAt', 'startedAt', 'spawnedAt', 'revisedAt', 'lastResumeAt'] as const
  const old = NOW - 10 * MIN
  const latest = NOW - QUIET + 1
  for (const key of keys) {
    const d = receiptWatchdogCandidateOf(factsOf({ progressAt: old, silentFinishAt: old, startedAt: old, spawnedAt: old, revisedAt: old, lastResumeAt: old, [key]: latest }))
    assert.equal(d.candidate, false, key)
    assert.equal(d.reason, 'ACTIVE', key)
    assert.equal(d.lastActivityAt, latest, key)
    assert.equal(receiptWatchdogLastActivityAtOf(factsOf({ progressAt: old, silentFinishAt: old, startedAt: old, spawnedAt: old, revisedAt: old, lastResumeAt: old, [key]: latest })), latest, key)
  }
})

test('P05 所有时间戳 undefined → lastActivityAt 0 且立即候选（旧数据可被救）', () => {
  const d = receiptWatchdogCandidateOf(factsOf({ progressAt: undefined, silentFinishAt: undefined, startedAt: undefined, spawnedAt: undefined, revisedAt: undefined, lastResumeAt: undefined }))
  assert.equal(d.lastActivityAt, 0)
  assert.equal(d.candidate, true)
  assert.equal(d.reason, undefined)
  assert.equal(receiptWatchdogLastActivityAtOf(factsOf({ progressAt: undefined, silentFinishAt: undefined, startedAt: undefined, spawnedAt: undefined, revisedAt: undefined, lastResumeAt: undefined })), 0)
})

test('P06 progress.at 新于 silentFinish.at：5 分钟内 ACTIVE，推进到 >=5 分钟才候选（不依赖 silentFinish 是否存在）', () => {
  const progressAt = NOW - MIN
  const inWindow = receiptWatchdogCandidateOf(factsOf({ progressAt, silentFinishAt: NOW - 10 * MIN }))
  assert.equal(inWindow.candidate, false)
  assert.equal(inWindow.reason, 'ACTIVE')
  assert.equal(inWindow.lastActivityAt, progressAt)

  const later = receiptWatchdogCandidateOf(factsOf({ progressAt, silentFinishAt: NOW - 10 * MIN, now: progressAt + QUIET }))
  assert.equal(later.candidate, true)
  assert.equal(later.lastActivityAt, progressAt)

  // 完全无 silentFinish 的 alive 静默任务同样可被选中
  const noSilent = receiptWatchdogCandidateOf(factsOf({ progressAt: NOW - 6 * MIN, silentFinishAt: undefined }))
  assert.equal(noSilent.candidate, true)
})

test('P07 时钟回拨（now < lastActivityAt）→ ACTIVE 保守不踢', () => {
  const future = NOW + 10 * MIN
  const d = receiptWatchdogCandidateOf(factsOf({ progressAt: future }))
  assert.equal(d.candidate, false)
  assert.equal(d.reason, 'ACTIVE')
  assert.equal(d.lastActivityAt, future)
})

test('P08 receiptWatchdogThrottled：无记录 false；未满 ms（含回拨）true；满 ms 与注入 ms 生效', () => {
  const t0 = NOW
  assert.equal(receiptWatchdogThrottled(undefined, t0), false)
  assert.equal(receiptWatchdogThrottled(t0, t0 + QUIET - 1), true)
  assert.equal(receiptWatchdogThrottled(t0, t0 + QUIET), false)
  assert.equal(receiptWatchdogThrottled(t0, t0 - 1), true)
  assert.equal(receiptWatchdogThrottled(t0, t0 + 999, 1000), true)
  assert.equal(receiptWatchdogThrottled(t0, t0 + 1000, 1000), false)
  assert.equal(RECEIPT_WATCHDOG_TASK_THROTTLE_MS, QUIET)
})

test('P09 receiptWatchdogCooldownElapsed：无记录 true；未满 ms 或回拨 false；满 ms（含等号）与注入 ms 生效', () => {
  const t0 = NOW
  assert.equal(receiptWatchdogCooldownElapsed(undefined, t0), true)
  assert.equal(receiptWatchdogCooldownElapsed(t0, t0 + QUIET - 1), false)
  assert.equal(receiptWatchdogCooldownElapsed(t0, t0 + QUIET), true)
  assert.equal(receiptWatchdogCooldownElapsed(t0, t0 - 1), false)
  assert.equal(receiptWatchdogCooldownElapsed(t0, t0 + 999, 1000), false)
  assert.equal(receiptWatchdogCooldownElapsed(t0, t0 + 1000, 1000), true)
  assert.equal(RECEIPT_WATCHDOG_KEY_COOLDOWN_MS, QUIET)
})

test('P10 多条件同时成立时按固定优先级返回：NOT_ENABLED > PLAN_PAUSED > TASK_PAUSED > NOT_RUNNING > HAS_EVIDENCE > NO_ACCEPTANCE > NO_BINDING > ACTIVE', () => {
  const allBad: Partial<ReceiptWatchdogFacts> = { enabled: false, planPaused: true, taskPaused: true, status: 'done', hasEvidence: true, hasAcceptance: false, hasBinding: false }
  assert.equal(receiptWatchdogCandidateOf(factsOf(allBad)).reason, 'NOT_ENABLED')
  assert.equal(receiptWatchdogCandidateOf(factsOf({ ...allBad, enabled: true })).reason, 'PLAN_PAUSED')
  assert.equal(receiptWatchdogCandidateOf(factsOf({ ...allBad, enabled: true, planPaused: false })).reason, 'TASK_PAUSED')
  assert.equal(receiptWatchdogCandidateOf(factsOf({ ...allBad, enabled: true, planPaused: false, taskPaused: false })).reason, 'NOT_RUNNING')
  assert.equal(receiptWatchdogCandidateOf(factsOf({ ...allBad, enabled: true, planPaused: false, taskPaused: false, status: 'running' })).reason, 'HAS_EVIDENCE')
  assert.equal(receiptWatchdogCandidateOf(factsOf({ ...allBad, enabled: true, planPaused: false, taskPaused: false, status: 'running', hasEvidence: false })).reason, 'NO_ACCEPTANCE')
  assert.equal(receiptWatchdogCandidateOf(factsOf({ ...allBad, enabled: true, planPaused: false, taskPaused: false, status: 'running', hasEvidence: false, hasAcceptance: true })).reason, 'NO_BINDING')
  const justActive = NOW - MIN
  const last = receiptWatchdogCandidateOf(factsOf({ ...allBad, enabled: true, planPaused: false, taskPaused: false, status: 'running', hasEvidence: false, hasAcceptance: true, hasBinding: true, progressAt: justActive, silentFinishAt: justActive, startedAt: justActive, spawnedAt: justActive, revisedAt: justActive, lastResumeAt: justActive }))
  assert.equal(last.reason, 'ACTIVE')
  assert.equal(last.candidate, false)
  assert.equal(last.lastActivityAt, justActive)
})

test('P11 四个常量导出值均为 300000（5 分钟），但彼此独立可调（函数参数注入）', () => {
  assert.equal(RECEIPT_WATCHDOG_PERIOD_MS, 300_000)
  assert.equal(RECEIPT_WATCHDOG_QUIET_MS, 300_000)
  assert.equal(RECEIPT_WATCHDOG_TASK_THROTTLE_MS, 300_000)
  assert.equal(RECEIPT_WATCHDOG_KEY_COOLDOWN_MS, 300_000)
})

test('P12 autoReceiptKeyOf 回归：attempts / revisedAt / calls 任一变化键变化，同输入同键', () => {
  const base = { runId: 'r1', task: { id: 't1', attempts: 0, revisedAt: 100 }, calls: 3 }
  const baseKey = autoReceiptKeyOf(base)
  assert.equal(autoReceiptKeyOf({ ...base, task: { ...base.task } }), baseKey)
  assert.notEqual(autoReceiptKeyOf({ ...base, task: { ...base.task, attempts: 1 } }), baseKey)
  assert.notEqual(autoReceiptKeyOf({ ...base, task: { ...base.task, revisedAt: 101 } }), baseKey)
  assert.notEqual(autoReceiptKeyOf({ ...base, calls: 4 }), baseKey)
  assert.notEqual(autoReceiptKeyOf({ ...base, runId: 'r2' }), baseKey)
  assert.equal(baseKey, 'r1|t1|0|100|3')
})

test('S01 结构守卫：receipt-watchdog 是纯模块——只 type import、零宿主 API、零时钟/IO/定时器', () => {
  const src = readFileSync(new URL('../src/host/team/receipt-watchdog.ts', import.meta.url), 'utf8')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const imports = [...code.matchAll(/^\s*import\s[^\n]*$/gm)].map(m => m[0].trim())
  assert.deepEqual(imports, ["import type { TaskStatus } from '../../shared/types.ts'"])
  for (const forbidden of ['Date.now', 'setInterval', 'setTimeout', 'node:fs', 'adapters', 'ctx.', 'process.', 'fetch(']) {
    assert.equal(code.includes(forbidden), false, `纯模块不得出现 ${forbidden}`)
  }
})
