/**
 * r72 演进闭环 · QA 独立验收测试（s12）。
 *
 * 与实现方单测独立的夹具 / 断言，逐条对照
 * docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md 验收矩阵：
 *  - 机制① 三振晋升：≥3 个不同本地日期才升 P0、同日去重、重放幂等、非晋升不产 P0；
 *  - 机制② 反假绿门禁：缺红证 / 假红（exitCode 0 或 null）不能 done，合法红证可 review，
 *    未标注任务行为不变；宿主详情投影与 TaskTable 的 data-detail-red-proof 渲染；
 *  - 机制③ 约束回收：超期无回归测试的自动晋升 P0 降级 P1（非删除），手写 P0 受保护，幂等；
 *  - 真机 smoke：--dry-run 的 CLI 契约（退出码、必含输出、零写入、不启动宿主）。
 *
 * 本文件只做验收，不修改 src/** 实现。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import * as ts from 'typescript'

import type { GateEvidence, Plan, PlanTask, RedProofEvidence, TaskStatus } from '../src/shared/types.ts'
import { RUN_STATE_VERSION, type RunState } from '../src/host/store.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import {
  PROMOTE_SOURCE,
  PROMOTE_THRESHOLD_DAYS,
  composePromotedText,
  decodePromoteTail,
  emptyLedger,
  fingerprintOf,
  isManagedPromotedEntry,
  serializePromoteLedger,
  transitionPromote,
  type PromoteMeta,
  type RunObservationInput,
} from '../src/host/memory/promote.ts'
import { entryHash, type ParsedEntry } from '../src/host/memory/entries.ts'
import { GC_IDLE_DAYS, reclaimDue } from '../src/host/memory/gc.ts'
import { runDetailOf } from '../src/host/library.ts'
import { buildTaskDetail, formatStamp, tailLines, taskDetailOf } from '../src/client/viewmodel.ts'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

/* ───────────────────────── 机制② / 详情：夹具 ───────────────────────── */

const NOW = 1_700_000_000_000

function makeTask(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status: 'running',
    ...over,
  }
}

function makePlan(tasks: PlanTask[], over: Partial<Plan> = {}): Plan {
  return {
    runId: 'run-r72-qa',
    sessionId: 'sess-r72-qa',
    createdAt: NOW,
    status: 'dispatching',
    tasks,
    maxConcurrent: 3,
    ...over,
  }
}

function makeState(tasks: PlanTask[], over: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: makePlan(tasks),
    plannedAt: NOW,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...over,
  }
}

function taskIn(state: RunState, id: string): PlanTask {
  const task = state.plan.tasks.find((item) => item.id === id)
  assert.ok(task, `任务 ${id} 应当还在`)
  return task
}

function greenEvidence(taskId: string, over: Partial<GateEvidence> = {}): GateEvidence {
  return {
    taskId,
    command: 'node --test test/x.test.ts',
    exitCode: 0,
    tail: 'ok 1 - x',
    artifacts: [],
    at: NOW - 500,
    ...over,
  }
}

function redProofOf(over: Partial<RedProofEvidence> = {}): RedProofEvidence {
  return {
    command: 'node --test test/x.test.ts',
    exitCode: 1,
    tail: 'not ok 1 - x',
    at: NOW - 1000,
    ...over,
  }
}

function lastMemberBody(state: RunState, taskId: string): string {
  const last = state.messages.filter((m) => m.from === 'member' && m.taskId === taskId).at(-1)
  assert.ok(last, '回执必须落一条 member → captain 账本消息')
  return last.body
}

/* ───────────────────────── 机制①：夹具 ───────────────────────── */

/** 本地时区某天上午 10 点（跨 DST 也稳）。 */
function localAt(y: number, m: number, d: number): number {
  return new Date(y, m - 1, d, 10, 0, 0).getTime()
}

const D14 = localAt(2026, 12, 14)
const D15 = localAt(2026, 12, 15)
const D16 = localAt(2026, 12, 16)

const FAIL_COMMAND = 'pnpm test'
const FAIL_TAIL = 'not ok 1 - qa-alpha'
const FAIL_FP = fingerprintOf({ command: FAIL_COMMAND, errorClass: 'test-failed', testName: 'qa-alpha' })

type ObsTask = RunObservationInput['tasks'][number]

function failedObs(id = 't1', command = FAIL_COMMAND, tail = FAIL_TAIL): ObsTask {
  return { id, status: 'failed', evidence: { command, exitCode: 1, tail } }
}

function runAt(
  runId: string,
  when: number,
  tasks: RunObservationInput['tasks'],
  status: RunObservationInput['status'] = 'terminated',
): RunObservationInput {
  return { runId, status, finishedAt: when, tasks }
}

function step(prev: { entries: ParsedEntry[]; ledgerText: string | null }, run: RunObservationInput, now: number) {
  return transitionPromote({ entries: prev.entries, ledgerText: prev.ledgerText, run, now })
}

function carry(t: ReturnType<typeof transitionPromote>) {
  return { entries: t.entries, ledgerText: serializePromoteLedger(t.ledger) }
}

/* ───────────────────────── 机制③：夹具 ───────────────────────── */

const GC_RULE =
  '门禁 `pnpm test` 反复失败（测「qa-alpha」· 类别 test-failed），共 3 天见。修前先复现根因，不得放宽验收命令。'

/** 以 2026-11-16 为最近见到日的托管 meta（3 个不同日期，已晋升态）。 */
function gcMeta(over: Partial<PromoteMeta> = {}): PromoteMeta {
  return {
    fingerprint: FAIL_FP,
    errorClass: 'test-failed',
    testName: 'qa-alpha',
    seen: ['2026-11-14', '2026-11-15', '2026-11-16'],
    seenCount: 3,
    runId: 'r3',
    taskId: 't3',
    command: FAIL_COMMAND,
    state: 'active',
    ...over,
  }
}

function parsedEntry(over: Partial<ParsedEntry> & Pick<ParsedEntry, 'text'>): ParsedEntry {
  return {
    track: 'project',
    file: 'pitfalls.md',
    topic: 'pitfalls',
    level: 'P0',
    source: PROMOTE_SOURCE,
    at: D14,
    revisions: 1,
    lineIndex: 0,
    hash: entryHash(over.text),
    canonical: true,
    superseded: false,
    ...over,
  }
}

/** 自动晋升 P0 条目：来源 系统/晋升 + 可解析尾注 + active。 */
function managedEntry(metaOver: Partial<PromoteMeta> = {}, rule = GC_RULE): ParsedEntry {
  return parsedEntry({ text: composePromotedText(rule, gcMeta(metaOver)) })
}

const GC_DUE = localAt(2026, 12, 16) // 距 2026-11-16 恰好 30 天
const GC_EARLY = localAt(2026, 12, 15) // 29 天

/* ═══════════════════════ 机制①：三振晋升 ═══════════════════════ */

test('P-QA1 阈值常量与「2 个不同日期不晋升、不产 P0」', () => {
  assert.equal(PROMOTE_THRESHOLD_DAYS, 3, '晋升阈值锁死为 3 个不同日期')
  const t1 = step({ entries: [], ledgerText: null }, runAt('r1', D14, [failedObs('t1')]), D14)
  assert.equal(t1.entries.length, 0, '第 1 个日期不得生成任何条目（尤其 P0）')
  assert.equal(t1.ledger.candidates.length, 1)
  assert.deepEqual(t1.ledger.candidates[0]?.dates, ['2026-12-14'])
  assert.ok(t1.events.some((e) => e.type === 'candidate'))

  const t2 = step(carry(t1), runAt('r2', D15, [failedObs('t2')]), D15)
  assert.equal(t2.entries.length, 0, '仅 2 个不同日期：不得晋升、不得产生 P0')
  assert.equal(t2.entries.some((e) => e.level === 'P0'), false)
  assert.equal(t2.ledger.candidates.length, 1, '候选保留（等待第 3 个日期）')
  assert.deepEqual(t2.ledger.candidates[0]?.dates, ['2026-12-14', '2026-12-15'])
  assert.equal(t2.events.some((e) => e.type === 'promoted'), false)
})

test('P-QA2 同一日期 3 个 run / 同 run 3 个失败任务：日期集合去重，不晋升', () => {
  let state: { entries: ParsedEntry[]; ledgerText: string | null } = { entries: [], ledgerText: null }
  let last = step(state, runAt('same-0', D14, [failedObs('t0')]), D14)
  for (let i = 1; i < 2; i += 1) {
    state = carry(last)
    last = step(state, runAt(`same-${i}`, D14, [failedObs(`t${i}`)]), D14)
  }
  assert.equal(last.ledger.candidates[0]?.dates.length, 1, '同一日期多 run 只算 1 天')
  assert.equal(last.entries.length, 0)
  assert.equal(last.events.some((e) => e.type === 'promoted'), false)

  const sameRun = step(
    carry(last),
    runAt('same-run-multi-task', D14, [failedObs('ta'), failedObs('tb'), failedObs('tc')]),
    D14,
  )
  assert.equal(sameRun.ledger.candidates[0]?.dates.length, 1, '同 run 多任务同样只算 1 天')
  assert.equal(sameRun.entries.length, 0, '同日 4 个 run + 同 run 3 任务仍只有 1 个日期，不得晋升')
  assert.equal(sameRun.events.some((e) => e.type === 'promoted'), false)
})

test('P-QA3 3 个不同本地日期：生成恰好 1 条 project pitfalls P0，source=系统/晋升，ledger 删候选', () => {
  const t1 = step({ entries: [], ledgerText: null }, runAt('r1', D14, [failedObs('t1')]), D14)
  const t2 = step(carry(t1), runAt('r2', D15, [failedObs('t2')]), D15)
  const t3 = step(carry(t2), runAt('r3', D16, [failedObs('t3')]), D16)

  assert.equal(t3.entries.length, 1, '第三振恰好晋升 1 条')
  const entry = t3.entries[0]
  assert.ok(entry)
  assert.equal(entry.track, 'project')
  assert.equal(entry.file, 'pitfalls.md')
  assert.equal(entry.level, 'P0')
  assert.equal(entry.source, PROMOTE_SOURCE)
  assert.equal(entry.source, '系统/晋升')
  assert.equal(isManagedPromotedEntry(entry), true, '晋升条目必须可被识别为托管（尾注可解析）')
  const decoded = decodePromoteTail(entry.text)
  assert.ok(decoded, '条目尾注必须可解析')
  assert.equal(decoded.meta.fingerprint, FAIL_FP)
  assert.equal(decoded.meta.seenCount, 3)
  assert.equal(decoded.meta.state, 'active')
  assert.deepEqual(decoded.meta.seen, ['2026-12-14', '2026-12-15', '2026-12-16'])
  assert.equal(entry.hash, entryHash(entry.text))
  assert.equal(t3.events.some((e) => e.type === 'promoted'), true)
  assert.equal(t3.ledger.candidates.length, 0, '晋升成功即从 ledger 删候选（不留两处真值）')
})

test('P-QA4 重放幂等：同一终态 run 重放 / 已晋升条目再次命中，不重复计数、不改条目或候选', () => {
  const t1 = step({ entries: [], ledgerText: null }, runAt('r1', D14, [failedObs('t1')]), D14)
  const t2 = step(carry(t1), runAt('r2', D15, [failedObs('t2')]), D15)
  const t3 = step(carry(t2), runAt('r3', D16, [failedObs('t3')]), D16)

  // 重放同一终态 run（对已落地的结果再跑一次同一入参）：同一输出，且不再声称为变化、不发事件。
  const replay = step(carry(t3), runAt('r3', D16, [failedObs('t3')]), D16)
  assert.deepEqual(replay.entries, t3.entries)
  assert.deepEqual(replay.ledger, t3.ledger)
  assert.deepEqual(replay.events, [], '重放不得再发 promoted/updated 事件')
  assert.equal(replay.entriesChanged, false, '重放不得再次改写条目')
  assert.equal(replay.ledgerChanged, false, '重放不得再次改写账本')

  // 已晋升条目再收到同日同指纹失败：仍不新增条目 / 候选，不重复计日期。
  const again = step(carry(t3), runAt('r3', D16, [failedObs('t3')]), D16)
  assert.equal(again.entries.length, 1, '不会产生第二条同指纹 P0')
  assert.equal(again.ledger.candidates.length, 0)
  assert.deepEqual(again.entries, t3.entries, '同日重放：条目内容逐字段不变')
  assert.equal(again.entriesChanged, false)
  // 再来一个更晚日期（第 4 天）命中：原地更新同一条目，数量不变、不新建候选。
  const day4 = localAt(2026, 12, 17)
  const next = step(carry(t3), runAt('r4', day4, [failedObs('t4')]), day4)
  assert.equal(next.entries.length, 1, '原地更新同一条目，数量不变')
  assert.equal(next.ledger.candidates.length, 0)
  const meta4 = decodePromoteTail(next.entries[0]?.text ?? '')
  assert.ok(meta4)
  assert.equal(meta4.meta.seenCount, 4)
  assert.deepEqual(meta4.meta.seen, ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
})

test('P-QA5 cancelled / running run 不计失败、不晋升、不产 P0', () => {
  const cancelled = { entries: [] as ParsedEntry[], ledgerText: null as string | null }
  let last = step(cancelled, runAt('c1', D14, [failedObs('t1')], 'cancelled'), D14)
  last = step(carry(last), runAt('c2', D15, [failedObs('t2')], 'cancelled'), D15)
  last = step(carry(last), runAt('c3', D16, [failedObs('t3')], 'dispatching'), D16)
  assert.equal(last.entries.length, 0, '取消 / 进行中不是失败信号，不得晋升 P0')
  assert.equal(last.ledger.candidates.length, 0, '也不得写失败候选')
  assert.equal(last.events.some((e) => e.type === 'promoted'), false)
})

/* ═══════════════════════ 机制②：反假绿门禁 ═══════════════════════ */

test('R-QA1 缺红证：标记 requireRedProof 的任务 done 回执不得 done → rework，attempts 恰 +1，原因可见', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const next = applyReceipt(state, 't1', { verdict: 'done', evidence: greenEvidence('t1') }, NOW)
  const task = taskIn(next, 't1')
  assert.notEqual(task.status, 'done', '缺红证不得 done')
  assert.equal(task.status, 'rework')
  assert.equal(task.attempts, 1, 'attempts 恰 +1')
  assert.equal(task.redProof, undefined, '没有有效红证可落盘')
  const body = lastMemberBody(next, 't1')
  assert.match(body, /先红证明缺失/, '缺红证用 missing 文案（消息正文必须含红证拒绝原因）')
})

test('R-QA2 假红（exitCode=0 / null）不算红证：不得 done，逐项给出拒绝原因且不落盘该假红证', () => {
  for (const badExit of [0, null] as const) {
    const state = makeState([makeTask('t1', { requireRedProof: true })])
    const next = applyReceipt(
      state,
      't1',
      { verdict: 'done', evidence: greenEvidence('t1'), redProof: redProofOf({ exitCode: badExit }) },
      NOW,
    )
    const task = taskIn(next, 't1')
    assert.notEqual(task.status, 'done', `exitCode=${String(badExit)} 不得算红证`)
    assert.equal(task.status, 'rework')
    assert.equal(task.attempts, 1)
    assert.equal(task.redProof, undefined, `exitCode=${String(badExit)} 的无效红证不得写入 task.redProof`)
    const body = lastMemberBody(next, 't1')
    assert.match(body, /redProof\.exitCode 必须是非 0 数字/, '假红拒绝原因必须可读')
  }
})

test('R-QA3 合法红证（exitCode=1）可 review：状态 review、task.redProof 深等于归一后的提交值', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const proof = redProofOf({ command: '  node --test test/x.test.ts  ', tail: '  not ok 1 - x  ' })
  const next = applyReceipt(
    state,
    't1',
    { verdict: 'review', evidence: greenEvidence('t1'), redProof: proof },
    NOW,
  )
  const task = taskIn(next, 't1')
  assert.equal(task.status, 'review', '有效红证 + 门禁通过 → 进入 review 待人工验收')
  assert.ok(task.redProof)
  assert.deepEqual(task.redProof, {
    command: 'node --test test/x.test.ts',
    exitCode: 1,
    tail: 'not ok 1 - x',
    at: proof.at,
  })
  assert.equal(task.attempts ?? 0, 0, '合法红证不得增加返工次数')
})

test('R-QA4 未标注 requireRedProof 的任务行为不变：done 照常、无红证/假红证都不拦截', () => {
  const plain = applyReceipt(
    makeState([makeTask('t1')]),
    't1',
    { verdict: 'done', evidence: greenEvidence('t1') },
    NOW,
  )
  const plainTask = taskIn(plain, 't1')
  assert.equal(plainTask.status, 'done')
  assert.equal(plainTask.attempts, undefined, '未标注任务不得新增 attempts')
  assert.equal(plainTask.redProof, undefined)
  assert.doesNotMatch(lastMemberBody(plain, 't1'), /先红证明/)

  const withFakeRed = applyReceipt(
    makeState([makeTask('t2')]),
    't2',
    { verdict: 'done', evidence: greenEvidence('t2'), redProof: redProofOf({ exitCode: 0 }) },
    NOW,
  )
  const fakeTask = taskIn(withFakeRed, 't2')
  assert.equal(fakeTask.status, 'done', '未标注任务即便带假红证也不得被改为 rework')
  assert.equal(fakeTask.attempts, undefined)
  assert.doesNotMatch(lastMemberBody(withFakeRed, 't2'), /先红证明/)
})

test('R-QA5 本次提交无效红证不得回退到任务已有有效红证，且不覆盖旧有效值', () => {
  const old = redProofOf({ at: NOW - 5000 })
  const state = makeState([makeTask('t1', { requireRedProof: true, redProof: { ...old } })])
  const next = applyReceipt(
    state,
    't1',
    { verdict: 'done', evidence: greenEvidence('t1'), redProof: redProofOf({ exitCode: 0 }) },
    NOW,
  )
  const task = taskIn(next, 't1')
  assert.equal(task.status, 'rework', '本次提交了 redProof 就只认本次（无效即拒，不回退 task.redProof）')
  assert.deepEqual(task.redProof, old, '无效提交永不覆盖已有有效红证')
  // 未提交 redProof 时回退到 task.redProof，可正常收口。
  const fallback = applyReceipt(
    makeState([makeTask('t2', { requireRedProof: true, redProof: { ...old } })]),
    't2',
    { verdict: 'done', evidence: greenEvidence('t2') },
    NOW,
  )
  assert.equal(taskIn(fallback, 't2').status, 'done', '任务级已有有效红证可回退使用')
})

test('R-QA6 返工次数用尽：缺红证在 maxAttempts 达到上限时转 failed', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true, attempts: 1 })])
  const next = applyReceipt(
    state,
    't1',
    { verdict: 'done', evidence: greenEvidence('t1') },
    NOW,
    2,
  )
  const task = taskIn(next, 't1')
  assert.equal(task.status, 'failed', 'attempts+1 >= maxAttempts → failed')
  assert.equal(task.attempts, 2)
  assert.match(lastMemberBody(next, 't1'), /先红证明缺失/)
})

/* ───────────────────── 详情投影 & data-detail-red-proof 渲染 ───────────────────── */

test('R-QA7 宿主详情投影：requireRedProof/redProof 进 TaskDetailView（拷贝），缺席不补默认值', () => {
  const proof = redProofOf()
  const state = makeState([
    makeTask('t1', { status: 'done', requireRedProof: true, redProof: { ...proof } }),
    makeTask('t2', { status: 'done' }),
  ])
  const detail = runDetailOf(state, NOW)
  const [withProof, plain] = detail.tasks
  assert.ok(withProof && plain)
  assert.equal(withProof.requireRedProof, true)
  assert.deepEqual(withProof.redProof, proof, '红证四字段必须深等于任务上落盘的红证')
  assert.notEqual(withProof.redProof, state.plan.tasks[0]?.redProof, '投影必须是拷贝，不得回写状态对象')

  assert.equal(plain.requireRedProof, undefined, '未标注任务不补默认值')
  assert.equal(plain.redProof, undefined)
  assert.equal('requireRedProof' in plain, false)
  assert.equal('redProof' in plain, false)
})

test('R-QA8 客户端视图模型：panel.redProof 生成退出码/命令/输出尾/时间四字段，requireRedProof 透传', () => {
  const proof = redProofOf()
  const task = makeTask('t1', {
    status: 'done',
    requireRedProof: true,
    redProof: { ...proof },
    evidence: greenEvidence('t1'),
  })
  const card = buildTaskDetail(task, { roleName: 'dev', messageCount: 0 })
  const panel = taskDetailOf(card)
  assert.equal(panel.requireRedProof, true)
  assert.ok(panel.redProof)
  assert.equal(panel.redProof.exitText, '退出码 1')
  assert.equal(panel.redProof.exitOk, false)
  assert.equal(panel.redProof.command, proof.command)
  assert.equal(panel.redProof.tail, tailLines(proof.tail, 6).join('\n'))
  assert.equal(panel.redProof.atText, formatStamp(proof.at))

  const plainPanel = taskDetailOf(
    buildTaskDetail(makeTask('t2', { status: 'done' }), { roleName: 'dev', messageCount: 0 }),
  )
  assert.equal(plainPanel.requireRedProof, undefined)
  assert.equal(plainPanel.redProof, undefined)
})

/* ── TaskTable 静态渲染（同 r71/r72-ui：react 垫片 + typescript 转 .tsx） ── */

const REACT_SHIM_SOURCE = [
  'const ELEMENT = Symbol.for("react.element")',
  'export const Fragment = Symbol.for("react.fragment")',
  'export function createElement(type, config, ...children) {',
  '  const props = {}',
  '  let key = null',
  '  if (config) {',
  '    for (const name of Object.keys(config)) {',
  '      if (name === "key") { key = config[name]; continue }',
  '      if (name === "ref" || name === "__self" || name === "__source") continue',
  '      props[name] = config[name]',
  '    }',
  '  }',
  '  if (children.length === 1) props.children = children[0]',
  '  else if (children.length > 1) props.children = children',
  '  return { $$typeof: ELEMENT, type, key, props }',
  '}',
  'export function isValidElement(value) {',
  '  return typeof value === "object" && value !== null && value.$$typeof === ELEMENT',
  '}',
  'let hookStates = []',
  'let hookIndex = 0',
  'export function __beginComponent() { hookStates = []; hookIndex = 0 }',
  'export function useState(initial) {',
  '  const i = hookIndex++',
  '  if (i >= hookStates.length) hookStates.push(typeof initial === "function" ? initial() : initial)',
  '  return [hookStates[i], () => {}]',
  '}',
  'export function useEffect() {}',
  'export function useLayoutEffect() {}',
  'export function useMemo(factory) { return factory() }',
  'export function useCallback(fn) { return fn }',
  'export function useRef(initial) { return { current: initial } }',
  'export function useContext(context) { return context && context._currentValue }',
  'export function createContext(value) {',
  '  return { _currentValue: value, Provider: "Provider", Consumer: "Consumer" }',
  '}',
  'export function memo(component) { return component }',
  'export default { createElement, Fragment, isValidElement, useState, useEffect, useMemo, useCallback, useRef }',
].join('\n')

const REACT_SHIM_URL = `data:text/javascript;base64,${Buffer.from(REACT_SHIM_SOURCE).toString('base64')}`

interface ReactShim {
  __beginComponent(): void
  Fragment: symbol
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') return { url: REACT_SHIM_URL, shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const filename = fileURLToPath(url)
      const source = readFileSync(filename, 'utf8')
      const output = ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: {
          jsx: ts.JsxEmit.React,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      })
      return { format: 'module', source: output.outputText, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const reactShim = (await import(REACT_SHIM_URL)) as unknown as ReactShim
const { TaskTable } = await import('../src/client/views/TaskTable.tsx')

const REACT_ELEMENT = Symbol.for('react.element')
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

type AnyElement = { $$typeof: symbol; type: unknown; props: Record<string, unknown> }

/** 与 test/r71-plain-summary-client.test.ts 同口径的静态渲染：函数组件 / Fragment / 宿主元素 / 文本。 */
function renderToStaticMarkup(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string') return escapeHtml(node)
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => renderToStaticMarkup(child)).join('')
  if (typeof node !== 'object') return ''
  const element = node as AnyElement
  if (element.$$typeof !== REACT_ELEMENT) return ''
  if (element.type === reactShim.Fragment) return renderToStaticMarkup(element.props.children)
  if (typeof element.type === 'function') {
    reactShim.__beginComponent()
    return renderToStaticMarkup((element.type as (props: Record<string, unknown>) => unknown)(element.props))
  }
  if (typeof element.type === 'string') {
    let attrs = ''
    for (const [key, value] of Object.entries(element.props)) {
      if (key === 'children' || key === 'key' || key === 'ref') continue
      if (typeof value === 'function' || value === undefined || value === null || value === false) continue
      if (key === 'style' && typeof value === 'object') continue
      const name = key === 'className' ? 'class' : key === 'htmlFor' ? 'for' : key
      let text: string
      if (value === true) text = name.startsWith('data-') || name.startsWith('aria-') ? 'true' : ''
      else if (typeof value === 'object') continue
      else text = String(value)
      attrs += ` ${name}="${escapeHtml(text)}"`
    }
    if (VOID_TAGS.has(element.type)) return `<${element.type}${attrs}>`
    return `<${element.type}${attrs}>${renderToStaticMarkup(element.props.children)}</${element.type}>`
  }
  return ''
}

function renderTask(task: PlanTask): string {
  const card = buildTaskDetail(task, { roleName: 'dev', messageCount: 0 })
  return renderToStaticMarkup(TaskTable({ tasks: [card], expandedTaskId: task.id, onToggleTask: () => {} }))
}

function openTagOf(html: string, hook: string): string | undefined {
  const match = new RegExp(`<[a-z]+[^>]*\\b${hook}\\b[^>]*>`).exec(html)
  return match?.[0]
}

test('R-QA9 TaskTable：有红证渲染 data-detail-red-proof（退出码/命令/输出尾/时间）', () => {
  const proof = redProofOf({
    command: 'node --test test/x.test.ts',
    exitCode: 1,
    tail: 'TAP version 13\nnot ok 1 - x\n  expected 1 to equal 2',
  })
  const task = makeTask('t1', {
    status: 'done',
    requireRedProof: true,
    redProof: proof,
    evidence: greenEvidence('t1'),
  })
  const html = renderTask(task)
  const redTag = openTagOf(html, 'data-detail-red-proof')
  assert.ok(redTag, '必须渲染 data-detail-red-proof')
  assert.match(redTag!, /data-red-proof-missing="false"/, '有红证不得标为缺失')
  assert.match(html, /<span[^>]*data-red-proof-exit[^>]*>退出码 1<\/span>/)
  assert.match(html, /<code[^>]*data-red-proof-command[^>]*>node --test test\/x\.test\.ts<\/code>/)
  assert.match(html, /<pre[^>]*data-red-proof-tail[^>]*>TAP version 13\nnot ok 1 - x\n {2}expected 1 to equal 2<\/pre>/)
  assert.ok(html.includes(escapeHtml(formatStamp(proof.at))), '红证时间按既有时间格式渲染')
  assert.ok(html.includes('data-gate-evidence'), '前置：绿门禁证据已渲染')
  assert.ok(
    html.indexOf('data-gate-evidence') < html.indexOf('data-detail-red-proof'),
    '红证块位于门禁证据之后（门禁在前，红证在后）',
  )
})

test('R-QA10 TaskTable：requireRedProof 但缺红证 → 缺失提示且不伪造命令/退出码；旧快照不渲染该块', () => {
  const missing = renderTask(
    makeTask('t1', { status: 'rework', requireRedProof: true, evidence: greenEvidence('t1') }),
  )
  const missingTag = openTagOf(missing, 'data-detail-red-proof')
  assert.ok(missingTag, 'requireRedProof 且缺红证时必须渲染缺失状态')
  assert.match(missingTag!, /data-red-proof-missing="true"/)
  assert.match(missing, /未提交先红证明/)
  assert.ok(!missing.includes('data-red-proof-exit'), '缺红证不得伪造退出码')
  assert.ok(!missing.includes('data-red-proof-command'), '缺红证不得伪造命令')
  assert.ok(!missing.includes('data-red-proof-tail'), '缺红证不得伪造输出尾')

  const legacy = renderTask(makeTask('t2', { status: 'done', evidence: greenEvidence('t2') }))
  assert.ok(legacy.includes('data-task-detail'), '前置：详情块确实展开')
  assert.ok(!legacy.includes('data-detail-red-proof'), '旧快照（无新字段）不得渲染红证块')
  assert.ok(!legacy.includes('data-red-proof-'), '旧快照不得出现任何红证子钩子')
  assert.ok(!legacy.includes('红证'), '旧快照不得出现红证占位文案')

  const disabled = renderTask(makeTask('t3', { status: 'running', requireRedProof: false }))
  assert.ok(!disabled.includes('data-detail-red-proof'), 'requireRedProof=false 且无红证不渲染')
})

/* ═══════════════════════ 机制③：约束回收 ═══════════════════════ */

test('G-QA1 阈值常量 + 29 天不回收：仍为 P0/active，原样不写', () => {
  assert.equal(GC_IDLE_DAYS, 30, 'GC 闲置阈值锁死为 30 天')
  const input = managedEntry()
  const early = reclaimDue([input], { at: GC_EARLY })
  assert.equal(early.changed, false, 'last seen + 29 天不得回收')
  assert.deepEqual(early.entries, [input])
  assert.equal(early.reclaimed.length, 0)
  assert.equal(early.entries[0]?.level, 'P0')
  assert.equal(decodePromoteTail(early.entries[0]?.text ?? '')?.meta.state, 'active')
})

test('G-QA2 超期无回归测试（30 天）→ 原地降级 P1 / state=reclaimed（非删除、非作废），规则正文不变', () => {
  const input = managedEntry()
  const due = reclaimDue([input], { at: GC_DUE })
  assert.equal(due.changed, true)
  assert.equal(due.entries.length, 1, '降级不删除条目、不写 tombstone')
  const after = due.entries[0]
  assert.ok(after)
  assert.equal(after.level, 'P1', '到期降级为 P1（不是删除/作废）')
  assert.equal(after.source, PROMOTE_SOURCE, '来源保持 系统/晋升')
  assert.equal(after.track, 'project')
  assert.equal(after.file, 'pitfalls.md')
  assert.equal(after.topic, input.topic)
  assert.equal(after.at, input.at, 'at 不变')
  assert.equal(after.canonical, true, '仍为 canonical（仍可注入/检索）')
  assert.equal(after.superseded, false, '不作废')
  assert.equal(after.revisions, input.revisions + 1, 'revisions+1')
  assert.equal(after.hash, entryHash(after.text), 'hash 随新正文重算')
  const decoded = decodePromoteTail(after.text)
  assert.ok(decoded, '降级后尾注仍可解析')
  assert.equal(decoded.rule, GC_RULE, '规则正文不变')
  assert.equal(decoded.meta.state, 'reclaimed')
  assert.equal(decoded.meta.reclaimedAt, '2026-12-16')
  assert.equal(decoded.meta.fingerprint, FAIL_FP)
  assert.deepEqual(due.reclaimed, [
    { fingerprint: FAIL_FP, file: 'pitfalls.md', from: 'P0', to: 'P1', date: '2026-12-16' },
  ])
})

test('G-QA3 回收幂等：对已降级条目再跑 reclaimDue → changed:false、原样返回；后再过 1000 天仍不动', () => {
  const input = managedEntry()
  const due = reclaimDue([input], { at: GC_DUE })
  const again = reclaimDue(due.entries, { at: GC_DUE })
  assert.equal(again.changed, false, '同一天再跑必须幂等：changed:false')
  assert.deepEqual(again.entries, due.entries, '已回收条目不得再次改写')
  assert.equal(again.reclaimed.length, 0)
  const far = localAt(2029, 12, 16)
  const later = reclaimDue(due.entries, { at: far })
  assert.equal(later.changed, false, '已 reclaimed 的 P1 永不再被回收/改写')
  assert.deepEqual(later.entries, due.entries)
})

test('G-QA4 手写 P0 保护：来源不是 系统/晋升 / 无尾注 / public 轨 / 已有回归测试锁定 / 非 canonical 都不回收', () => {
  const far = localAt(2029, 12, 16)
  const manualPlain = parsedEntry({ text: '队长手写的 P0 铁律：任何年龄都不许动。', source: '队长' })
  const manualWithTail = parsedEntry({ text: composePromotedText(GC_RULE, gcMeta()), source: '队长' })
  const publicManaged = parsedEntry({ text: composePromotedText(GC_RULE, gcMeta()), track: 'public' })
  const locked = managedEntry({ regression: FAIL_COMMAND })
  const nonCanonical = parsedEntry({ text: composePromotedText(GC_RULE, gcMeta()), canonical: false })
  const superseded = parsedEntry({ text: composePromotedText(GC_RULE, gcMeta()), superseded: true })
  const noTail = parsedEntry({ text: '没有尾注的普通 P0 条目' })

  const cases: Array<[string, ParsedEntry]> = [
    ['手写 P0（无尾注）', manualPlain],
    ['手写 P0（恰好带同形尾注但来源=队长）', manualWithTail],
    ['public 轨托管条目（只动 project pitfalls）', publicManaged],
    ['已有配对回归测试锁定（meta.regression）', locked],
    ['canonical=false', nonCanonical],
    ['superseded=true（在作废区）', superseded],
  ]
  for (const [label, entry] of cases) {
    const result = reclaimDue([entry], { at: far })
    assert.equal(result.changed, false, `${label}：即使 1000 天也不得回收`)
    assert.deepEqual(result.entries, [entry], `${label}：条目必须原样返回`)
    assert.equal(result.reclaimed.length, 0, `${label}：不得记录回收`)
    assert.equal(result.entries[0]?.level, 'P0', `${label}：等级保持 P0`)
  }

  // 反向对照：同一批里真正到期的托管 P0 仍会被回收（避免「全部 false」的假绿）。
  const due = reclaimDue([manualPlain, managedEntry()], { at: locals(2026, 12, 16) })
  assert.equal(due.changed, true, '手写条目 + 到期托管条目混合时：只回收托管的那一条')
  assert.equal(due.entries[0]?.level, 'P0', '手写 P0 保持 P0')
  assert.equal(due.entries[1]?.level, 'P1', '到期托管 P0 降级 P1')
  assert.equal(due.reclaimed.length, 1)
  assert.equal(due.reclaimed[0]?.fingerprint, FAIL_FP)
})

function locals(y: number, m: number, d: number): number {
  return new Date(y, m - 1, d, 10, 0, 0).getTime()
}

/* ═══════════════════════ 真机 smoke：--dry-run 契约 ═══════════════════════ */

interface SmokeModule {
  main: (argv: string[], deps?: Record<string, unknown>) => Promise<number>
}

function treeDigest(dir: string): string {
  const hash = createHash('sha256')
  const walk = (rel: string): void => {
    const abs = rel ? join(dir, rel) : dir
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const childAbs = join(dir, childRel)
      if (entry.isDirectory()) {
        hash.update(`D ${childRel}\n`)
        walk(childRel)
      } else if (entry.isSymbolicLink()) {
        hash.update(`L ${childRel} ${readlinkSync(childAbs)}\n`)
      } else {
        hash.update(`F ${childRel} `)
        hash.update(readFileSync(childAbs))
        hash.update('\n')
      }
    }
  }
  walk('')
  return hash.digest('hex')
}

function makeSmokeFixture(): { root: string; home: string; tmpDir: string; clean: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'r72-qa-smoke-'))
  const home = join(root, 'home')
  const tmpDir = join(root, 'tmp')
  const profileDir = join(home, '.dsh', 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'cordis.yml'), 'plugins: {}\n')
  writeFileSync(join(profileDir, 'package.json'), '{"name":"desktop"}\n')
  mkdirSync(join(home, '.dsh', 'auto-team'), { recursive: true })
  writeFileSync(join(home, '.dsh', 'auto-team', 'memory.md'), '# memory baseline\n')
  mkdirSync(tmpDir, { recursive: true })
  if (!statSync(tmpDir).isDirectory()) throw new Error('fixture tmpDir 创建失败')
  return { root, home, tmpDir, clean: () => rmSync(root, { recursive: true, force: true }) }
}

test('S-QA1 smoke --dry-run：exit 0、必含契约输出、零写入、不启动宿主；--help/用法错误无副作用', async () => {
  const scriptPath = join(REPO_ROOT, 'scripts', 'real-host-smoke.mjs')
  const mod = (await import(pathToFileURL(scriptPath).href)) as unknown as SmokeModule
  const fx = makeSmokeFixture()
  try {
    const before = treeDigest(fx.root)
    const out: string[] = []
    const err: string[] = []
    let spawnCalls = 0
    let cloneCalls = 0
    let pluginAddCalls = 0
    const deps: Record<string, unknown> = {
      home: fx.home,
      tmpDir: fx.tmpDir,
      repoRoot: REPO_ROOT,
      env: { ...process.env, HOME: fx.home },
      resolveHost: () => ({ binary: '/fake/DeepSeek Harness', cliJs: '/fake/bin.js' }),
      connectPort: async () => false,
      spawnHost: () => {
        spawnCalls += 1
        throw new Error('dry-run 不得启动宿主')
      },
      cloneProfile: async () => {
        cloneCalls += 1
        throw new Error('dry-run 不得克隆 profile')
      },
      pluginAdd: async () => {
        pluginAddCalls += 1
        throw new Error('dry-run 不得安装插件')
      },
      stdout: (line: string) => {
        out.push(line)
      },
      stderr: (line: string) => {
        err.push(line)
      },
    }

    const code = await mod.main(['--dry-run'], deps)
    assert.equal(code, 0, `dry-run 前置齐全时应 exit 0；实际 ${code}；stderr=${err.join('\n')}`)
    assert.equal(err.length, 0, '成功 dry-run 不应写 stderr')
    const text = out.join('\n')
    assert.match(text, /mode: dry-run \(no side effects\)/, '必须声明 dry-run 无副作用')
    for (const literal of ['[ok]', '[would]', '51890', 'HOME', 'DSH_HOME', '克隆', 'profile', '--execute', '~/.dsh']) {
      assert.ok(text.includes(literal), `dry-run 输出必须含字面量 ${literal}`)
    }
    assert.match(text, /\[r72-smoke\] PASS/)
    assert.ok(
      /^\[would\] \d+\. /m.test(text) || text.includes('[would] 1.'),
      '必须打印编号步骤清单（[would] N. …）',
    )
    for (const stepLiteral of ['克隆 profile', '隔离环境', '启动宿主', '就绪', '断言', '收尾']) {
      assert.ok(text.includes(stepLiteral), `步骤清单必须覆盖阶段：${stepLiteral}`)
    }

    assert.equal(spawnCalls, 0, 'dry-run 不得调用 spawnHost')
    assert.equal(cloneCalls, 0, 'dry-run 不得调用 cloneProfile')
    assert.equal(pluginAddCalls, 0, 'dry-run 不得调用 pluginAdd')
    assert.equal(treeDigest(fx.root), before, 'dry-run 前后临时 HOME 目录树必须完全一致（零写入）')

    // 显式 --dry-run 与缺省模式等价；--execute 与 --dry-run 同给 / 未知参数 → exit 2，且不启动宿主。
    const defaultOut: string[] = []
    const defaultCode = await mod.main([], { ...deps, stdout: (line: string) => defaultOut.push(line) })
    assert.equal(defaultCode, 0, '缺省模式等同 --dry-run')
    assert.ok(defaultOut.join('\n').includes('mode: dry-run (no side effects)'))

    const doubleOut: string[] = []
    const doubleErr: string[] = []
    const doubleCode = await mod.main(['--execute', '--dry-run'], {
      ...deps,
      stdout: (line: string) => doubleOut.push(line),
      stderr: (line: string) => doubleErr.push(line),
    })
    assert.equal(doubleCode, 2, '--execute 与 --dry-run 同给 → exit 2')
    assert.ok(doubleErr.join('\n').length > 0, '用法错误必须在 stderr 打用法提示')
    assert.equal(spawnCalls, 0)

    const unknownErr: string[] = []
    const unknownOut: string[] = []
    const unknownCode = await mod.main(['--port', '1234'], {
      ...deps,
      stdout: (line: string) => unknownOut.push(line),
      stderr: (line: string) => unknownErr.push(line),
    })
    assert.equal(unknownCode, 2, '未知参数 / 不允许的 --port 覆盖 → exit 2')
    assert.equal(unknownErr.length > 0, true)
    assert.equal(spawnCalls, 0, '用法错误不得启动宿主')
    assert.equal(treeDigest(fx.root), before, '用法错误 / 缺省 dry-run 全程零写入')
  } finally {
    fx.clean()
  }
})

test('S-QA2 package.json：smoke 脚本为 --dry-run、smoke:real 为 --execute（缺省安全）', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>
  }
  assert.equal(pkg.scripts?.smoke, 'node scripts/real-host-smoke.mjs --dry-run')
  assert.match(pkg.scripts?.['smoke:real'] ?? '', /^node scripts\/real-host-smoke\.mjs --execute$/)
  assert.equal(pkg.scripts?.['smoke']?.includes('--execute') ?? false, false, 'smoke 缺省不得带 --execute')
  assert.ok(!('slack' in (pkg.scripts ?? {})), '旧命名 slack 不得残留')
  assert.ok(!('slack:real' in (pkg.scripts ?? {})), '旧命名 slack:real 不得残留')
})
