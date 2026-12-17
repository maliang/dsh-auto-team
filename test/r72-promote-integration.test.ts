/**
 * r72 s3：三振晋升接线（`bridge.recordRunMemory` → `promote.transitionPromote`）。
 *
 * 真实 `createBridge` + `RunsStore` + 文件落盘：用 `updateAcceptance`（非 done 任务直接 saveState）
 * 触发终态 run 的自动记忆沉淀，观察项目轨 `pitfalls.md` 与 `.promote-ledger.json`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { applyMemoryMutation, parseEntryFile, type EntryDraft, type ParsedEntry } from '../src/host/memory/entries.ts'
import {
  PROMOTE_LEDGER_FILE,
  PROMOTE_SOURCE,
  failureSignalOf,
  fingerprintOf,
  isManagedPromotedEntry,
  localDateOf,
  parsePromoteLedger,
  promoteMetaOf,
} from '../src/host/memory/promote.ts'
import { writeMemoryFile } from '../src/host/memory/repo.ts'
import { RUN_STATE_VERSION, type RunState } from '../src/host/store.ts'
import type { GateEvidence, PlanTask } from '../src/shared/types.ts'
import { NOW, SESSION, createHarness, type Harness } from './r21-harness.ts'

const D1 = new Date(2026, 11, 14, 10, 0, 0, 0).getTime()
const D2 = new Date(2026, 11, 15, 10, 0, 0, 0).getTime()
const D3 = new Date(2026, 11, 16, 10, 0, 0, 0).getTime()
const FAIL_COMMAND = 'pnpm test'
const FAIL_TAIL = 'not ok 1 - r72 promote integration fixture'

function taskOf(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return { id, title: `任务 ${id}`, roleId: 'dev', dependsOn: [], acceptance: 'exit 0', status: 'pending', ...over }
}

function evidenceAt(at: number, over: Partial<GateEvidence> = {}): GateEvidence {
  return { taskId: 't1', command: FAIL_COMMAND, exitCode: 1, tail: FAIL_TAIL, artifacts: [], at, ...over }
}

function stateOf(runId: string, finishedAt: number, failure?: GateEvidence): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId,
      sessionId: SESSION,
      createdAt: finishedAt - 60_000,
      status: 'terminated',
      goal: '三振晋升接线',
      tasks: [
        taskOf('t1', failure === undefined ? { status: 'failed' } : { status: 'failed', evidence: failure }),
        // 非 done 任务：updateAcceptance 直接 saveState，不需要重跑门禁。
        taskOf('t2'),
      ],
      maxConcurrent: 3,
    },
    plannedAt: finishedAt - 60_000,
    finishedAt,
    messages: [],
    bindings: [],
    routeAudits: [],
  }
}

/**
 * updateAcceptance 属不可逆动作（done 任务会重跑门禁），先拿 pendingId 再确认，落到执行体的 saveState。
 * 与 test/bridge.test.ts 的 actConfirmed 同形。
 */
async function saveStateViaConfirm(h: Harness, acceptance = 'exit 0'): Promise<void> {
  const first = await h.bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't2', acceptance })
  if (first.pendingId !== undefined) {
    const confirmed = await h.bridge.act(
      SESSION,
      { type: 'confirmPending', pendingId: first.pendingId },
      first.snapshot.runId as string,
    )
    assert.equal(confirmed.rejected, undefined, `确认 updateAcceptance 不应被拒：${(confirmed.notices ?? []).join('；')}`)
    return
  }
  assert.equal(first.rejected, undefined, `updateAcceptance 不应被拒：${(first.notices ?? []).join('；')}`)
}

/** 把终态 run 写进 store，再用一次轻量 saveState 触发 recordRunMemory，返回落盘后的 run。 */
async function sinkRun(h: Harness, runId: string, finishedAt: number, failure?: GateEvidence): Promise<RunState> {
  h.store.save(stateOf(runId, finishedAt, failure))
  await saveStateViaConfirm(h)
  const saved = h.store.load(runId)
  assert.ok(saved, `run ${runId} 必须落盘`)
  return saved
}

const projectDirOf = (h: Harness): string => join(h.dir, 'memory-project')
const pitfallsPathOf = (h: Harness): string => join(projectDirOf(h), 'pitfalls.md')
const ledgerPathOf = (h: Harness): string => join(projectDirOf(h), PROMOTE_LEDGER_FILE)

function ledgerOf(h: Harness) {
  const path = ledgerPathOf(h)
  return parsePromoteLedger(existsSync(path) ? readFileSync(path, 'utf8') : null)
}

function pitfallsOf(h: Harness): ParsedEntry[] {
  const path = pitfallsPathOf(h)
  if (!existsSync(path)) return []
  return parseEntryFile(readFileSync(path, 'utf8'), {
    track: 'project',
    file: 'pitfalls.md',
    now: NOW,
    fallbackAt: NOW,
    acceptLegacy: true,
  }).entries
}

const managedOf = (h: Harness): ParsedEntry[] => pitfallsOf(h).filter(isManagedPromotedEntry)

/** 终态 run 的同一失败指纹（与 bridge 内部经 promote 纯模块算出的应一致）。 */
const fpOf = (): string => {
  const signal = failureSignalOf({ command: FAIL_COMMAND, exitCode: 1, tail: FAIL_TAIL })
  assert.ok(signal)
  return fingerprintOf(signal)
}

function seedFullPitfalls(h: Harness): void {
  let entries: ParsedEntry[] = []
  for (let i = 0; i < 40; i += 1) {
    const draft: EntryDraft = {
      track: 'project',
      text: `手工 P0 规则 ${i + 1}`,
      level: 'P0',
      topic: 'pitfalls',
      source: '队长',
      at: D1,
    }
    const outcome = applyMemoryMutation(entries, draft, { maxPerFile: 40 })
    assert.ok(outcome.ok, `种子第 ${i + 1} 条 P0 不应失败`)
    entries = outcome.entries
  }
  const written = writeMemoryFile(
    'project',
    'pitfalls.md',
    entries,
    { publicDir: join(h.dir, 'memory-public'), projectDir: projectDirOf(h) },
  )
  assert.ok(written.ok, '种子 40 条 P0 必须写出')
  assert.equal(pitfallsOf(h).filter((entry) => entry.level === 'P0' && !entry.superseded).length, 40)
}

test('r72 接线：首次失败只写项目轨候选（不进 pitfalls P0），既有 P1 自动沉淀不变', async () => {
  const h = createHarness()
  const saved = await sinkRun(h, 'run-r72-1', D1, evidenceAt(D1))
  assert.equal(typeof saved.memorySunkAt, 'number', '记忆沉淀成功要写幂等键')

  const ledger = ledgerOf(h)
  assert.equal(ledger.candidates.length, 1)
  const candidate = ledger.candidates[0]
  assert.ok(candidate)
  assert.equal(candidate.fingerprint, fpOf())
  assert.equal(candidate.command, FAIL_COMMAND)
  assert.equal(candidate.errorClass, 'test-failed')
  assert.deepEqual(candidate.dates, [localDateOf(D1)], '首次失败只记当天')
  assert.equal(candidate.lastRunId, 'run-r72-1')
  assert.equal(candidate.lastTaskId, 't1')

  assert.equal(managedOf(h).length, 0, '首振绝不晋升')
  assert.equal(pitfallsOf(h).filter((entry) => entry.level === 'P0').length, 0, '自动流程不得产出 P0')
  assert.ok(
    pitfallsOf(h).some((entry) => entry.level === 'P1' && entry.source === '系统' && entry.text.includes('门禁 `pnpm test` 失败')),
    '既有自动沉淀的 P1 失败条目必须保留',
  )
})

test('r72 接线：第 3 个不同本地日期晋升为项目轨 P0 规则条目，并删掉 ledger 候选', async () => {
  const h = createHarness()
  await sinkRun(h, 'run-r72-1', D1, evidenceAt(D1))
  await sinkRun(h, 'run-r72-2', D2, evidenceAt(D2))
  assert.equal(managedOf(h).length, 0, '第 2 天仍不晋升')
  assert.deepEqual(ledgerOf(h).candidates[0]?.dates, [localDateOf(D1), localDateOf(D2)])

  await sinkRun(h, 'run-r72-3', D3, evidenceAt(D3))

  const managed = managedOf(h)
  assert.equal(managed.length, 1, '第 3 个不同日期必须晋升 1 条')
  const entry = managed[0]
  assert.ok(entry)
  assert.equal(entry.track, 'project')
  assert.equal(entry.file, 'pitfalls.md')
  assert.equal(entry.level, 'P0', '只有晋升产物允许 P0')
  assert.equal(entry.source, PROMOTE_SOURCE)
  const decoded = promoteMetaOf(entry)
  assert.ok(decoded, '晋升条目必须带可解析尾注')
  assert.equal(decoded.meta.fingerprint, fpOf())
  assert.equal(decoded.meta.seenCount, 3)
  assert.deepEqual(decoded.meta.seen, [localDateOf(D1), localDateOf(D2), localDateOf(D3)])
  assert.equal(decoded.meta.runId, 'run-r72-3')
  assert.equal(decoded.meta.taskId, 't1')
  assert.equal(decoded.meta.state, 'active')
  assert.match(entry.text, /〔晋 fp=/)
  assert.match(decoded.rule, /门禁 `pnpm test` 反复失败/)
  assert.equal(pitfallsOf(h).filter((e) => e.level === 'P0' && !e.superseded).length, 1, 'P0 只此一条')
  assert.deepEqual(ledgerOf(h).candidates, [], '晋升成功后 ledger 删候选')
})

test('r72 接线：同一 run 重放不累加日期、不产生第二条 P0', async () => {
  const h = createHarness()
  await sinkRun(h, 'run-r72-1', D1, evidenceAt(D1))
  await sinkRun(h, 'run-r72-2', D2, evidenceAt(D2))
  const saved = await sinkRun(h, 'run-r72-3', D3, evidenceAt(D3))
  const before = managedOf(h)
  assert.equal(before.length, 1)
  const beforeMeta = promoteMetaOf(before[0] as ParsedEntry)?.meta
  assert.ok(beforeMeta)
  assert.equal(beforeMeta.seenCount, 3)

  // 幂等键仍在：再次 saveState 一个字节都不该动。
  const fileBefore = readFileSync(pitfallsPathOf(h), 'utf8')
  await saveStateViaConfirm(h)
  assert.equal(readFileSync(pitfallsPathOf(h), 'utf8'), fileBefore, 'memorySunkAt 挡住重复沉淀')
  assert.deepEqual(managedOf(h), before)

  // 绕过幂等键重放同 run：meta 的 seen/seenCount 不变，仍只有一条 P0。
  h.store.save({ ...saved, memorySunkAt: undefined })
  await saveStateViaConfirm(h)
  const after = managedOf(h)
  assert.equal(after.length, 1, '重放不得再产出第二条 P0')
  const afterMeta = promoteMetaOf(after[0] as ParsedEntry)?.meta
  assert.ok(afterMeta)
  assert.deepEqual(afterMeta.seen, beforeMeta.seen, '同 run 同日期重放不累加')
  assert.equal(afterMeta.seenCount, beforeMeta.seenCount)
  assert.equal(afterMeta.runId, beforeMeta.runId)
  assert.equal(after[0]?.text, before[0]?.text, '晋升条目正文（含尾注）必须完全不变')
})

test('r72 接线：同一天多次失败（多 run、同 run 多任务、同指纹）只计 1 个日期', async () => {
  const h = createHarness()
  // run-a：同 run 两个任务同指纹失败 → run 内只计一次。
  const first = stateOf('run-r72-a', D1, evidenceAt(D1))
  first.plan.tasks.push(taskOf('t3', { status: 'failed', evidence: evidenceAt(D1, { taskId: 't3' }) }))
  h.store.save(first)
  await saveStateViaConfirm(h)
  assert.deepEqual(ledgerOf(h).candidates[0]?.dates, [localDateOf(D1)])

  // 同日（相隔 2 小时）再落两个 run：最新证据覆盖，但日期集合不增；仍不晋升。
  await sinkRun(h, 'run-r72-b', D1 + 3_600_000, evidenceAt(D1 + 3_600_000))
  await sinkRun(h, 'run-r72-c', D1 + 7_200_000, evidenceAt(D1 + 7_200_000))

  const ledger = ledgerOf(h)
  assert.equal(ledger.candidates.length, 1)
  assert.equal(ledger.candidates[0]?.fingerprint, fpOf())
  assert.deepEqual(ledger.candidates[0]?.dates, [localDateOf(D1)], '同日多次失败只计 1 日')
  assert.equal(ledger.candidates[0]?.lastRunId, 'run-r72-c')
  assert.equal(managedOf(h).length, 0, '只 1 个日期不得晋升')
})

test('r72 接线：配额满（40 条全 P0）时晋升跳过、候选保留，run 照常落盘', async () => {
  const h = createHarness()
  seedFullPitfalls(h)

  const first = await sinkRun(h, 'run-r72-q1', D1, evidenceAt(D1))
  assert.equal(typeof first.memorySunkAt, 'number', '配额满也不得挡住 run 落盘')
  const second = await sinkRun(h, 'run-r72-q2', D2, evidenceAt(D2))
  assert.equal(typeof second.memorySunkAt, 'number')
  const third = await sinkRun(h, 'run-r72-q3', D3, evidenceAt(D3))
  assert.equal(typeof third.memorySunkAt, 'number')
  assert.equal(h.store.load('run-r72-q3')?.plan.tasks.find((task) => task.id === 't1')?.status, 'failed', '终态 run 原样落盘')
  assert.equal(h.store.load('run-r72-q3')?.plan.status, 'terminated')

  // 40 条原有 P0 一条不淘汰、不新增（不产生第 41 条，也没有晋升产物）。
  const entries = pitfallsOf(h)
  assert.equal(entries.filter((entry) => entry.level === 'P0' && !entry.superseded).length, 40)
  assert.equal(entries.length, 40)
  assert.equal(entries.filter(isManagedPromotedEntry).length, 0)
  assert.equal(entries.some((entry) => entry.source === PROMOTE_SOURCE), false)

  // 候选保留且已有 3 个日期（quota-deferred，不重试循环）。
  const ledger = ledgerOf(h)
  assert.equal(ledger.candidates.length, 1)
  assert.equal(ledger.candidates[0]?.fingerprint, fpOf())
  assert.deepEqual(ledger.candidates[0]?.dates, [localDateOf(D1), localDateOf(D2), localDateOf(D3)])
  assert.equal(ledger.candidates[0]?.lastRunId, 'run-r72-q3')
})
