/**
 * r72 s9：约束回收接线（`bridge.recordRunMemory` → `gc.reclaimDue`）。
 *
 * 真实 `createBridge` + `RunsStore` + 文件落盘：先在项目轨 `pitfalls.md` 种入带托管尾注的
 * 自动晋升 P0（以及手写 P0 / public 轨对照），再用一个**无失败证据、无自动草稿**的终态 run
 * 触发 `recordRunMemory`，观察 GC 的降级 / 幂等 / 保护行为。
 * 口径 = docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md §6.3–6.4（G1/G2/G3/G4/G5/G7/G9）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { applyMemoryMutation, parseEntryFile, type EntryDraft, type ParsedEntry } from '../src/host/memory/entries.ts'
import { GC_IDLE_DAYS } from '../src/host/memory/gc.ts'
import {
  PROMOTE_SOURCE,
  composePromotedText,
  fingerprintOf,
  localDateOf,
  promoteMetaOf,
  type PromoteMeta,
} from '../src/host/memory/promote.ts'
import { writeMemoryFile, type MemoryRoots } from '../src/host/memory/repo.ts'
import { RUN_STATE_VERSION, type RunState } from '../src/host/store.ts'
import type { PlanTask } from '../src/shared/types.ts'
import { NOW, SESSION, createHarness, type Harness } from './r21-harness.ts'

const DAY = 86_400_000
/** 最近见到 2026-11-16；2026-12-15 差 29 天（未到阈值），2026-12-16 差 30 天（恰好到期）。 */
const SEEN_AT = new Date(2026, 10, 16, 10, 0, 0, 0).getTime()
const DUE_AT = new Date(2026, 11, 16, 10, 0, 0, 0).getTime()
const NOT_DUE_SEEN = '2026-11-17'

const FP_ALPHA = fingerprintOf({ command: 'pnpm test', errorClass: 'test-failed', testName: 'gc-alpha' })
const FP_BETA = fingerprintOf({ command: 'pnpm test', errorClass: 'test-failed', testName: 'gc-beta' })

function metaOf(over: Partial<PromoteMeta> = {}): PromoteMeta {
  return {
    fingerprint: FP_ALPHA,
    errorClass: 'test-failed',
    testName: 'gc-alpha',
    seen: [localDateOf(SEEN_AT)],
    seenCount: 3,
    runId: 'run-old-1',
    taskId: 't1',
    command: 'pnpm test',
    state: 'active',
    ...over,
  }
}

const rootsOf = (h: Harness): MemoryRoots => ({
  publicDir: join(h.dir, 'memory-public'),
  projectDir: join(h.dir, 'memory-project'),
})
const pitfallsPathOf = (h: Harness): string => join(rootsOf(h).projectDir, 'pitfalls.md')
const publicPitfallsPathOf = (h: Harness): string => join(rootsOf(h).publicDir, 'pitfalls.md')

function managedDraft(rule: string, meta: PromoteMeta, track: 'project' | 'public' = 'project'): EntryDraft {
  return {
    track,
    text: composePromotedText(rule, meta),
    level: 'P0',
    topic: 'pitfalls',
    source: PROMOTE_SOURCE,
    at: SEEN_AT,
  }
}

function manualDraft(text: string): EntryDraft {
  return { track: 'project', text, level: 'P0', topic: 'pitfalls', source: '队长', at: SEEN_AT }
}

function applyDrafts(entries: ParsedEntry[], drafts: EntryDraft[]): ParsedEntry[] {
  let out = entries
  for (const draft of drafts) {
    const outcome = applyMemoryMutation(out, draft, { maxPerFile: 40 })
    assert.ok(outcome.ok, `种子条目应能写入：${draft.text.slice(0, 40)}`)
    out = outcome.entries
  }
  return out
}

function seedPitfalls(h: Harness, drafts: EntryDraft[]): void {
  const entries = applyDrafts([], drafts)
  const written = writeMemoryFile('project', 'pitfalls.md', entries, rootsOf(h))
  assert.ok(written.ok, '种子 pitfalls.md 必须写出')
}

function seedPublicPitfalls(h: Harness, drafts: EntryDraft[]): void {
  const entries = applyDrafts([], drafts)
  const written = writeMemoryFile('public', 'pitfalls.md', entries, rootsOf(h))
  assert.ok(written.ok, '种子 public pitfalls.md 必须写出')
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

function publicPitfallsOf(h: Harness): ParsedEntry[] {
  const path = publicPitfallsPathOf(h)
  if (!existsSync(path)) return []
  return parseEntryFile(readFileSync(path, 'utf8'), {
    track: 'public',
    file: 'pitfalls.md',
    now: NOW,
    fallbackAt: NOW,
    acceptLegacy: true,
  }).entries
}

function entryContaining(entries: readonly ParsedEntry[], needle: string): ParsedEntry {
  const found = entries.find((entry) => entry.text.includes(needle))
  assert.ok(found, `找不到包含「${needle}」的条目（现有 ${entries.length} 条）`)
  return found
}

const taskOf = (id: string): PlanTask => ({
  id,
  title: `任务 ${id}`,
  roleId: 'dev',
  dependsOn: [],
  acceptance: 'exit 0',
  status: 'pending',
})

/**
 * 无失败证据、无 exit 0 证据、全 pending 任务 → `autoEntryDraftsOf` 不产草稿、
 * `transitionPromote` 无失败/回归可记：`pitfalls.md` 只可能被 GC 改写，便于字节级断言。
 */
function stateOf(runId: string, finishedAt: number, status: 'terminated' | 'cancelled'): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId,
      sessionId: SESSION,
      createdAt: finishedAt - 60_000,
      status,
      goal: '约束回收接线',
      tasks: [taskOf('t1'), taskOf('t2')],
      maxConcurrent: 3,
    },
    plannedAt: finishedAt - 60_000,
    finishedAt,
    messages: [],
    bindings: [],
    routeAudits: [],
  }
}

/** 写终态 run 进 store，再用一次轻量 saveState 触发 recordRunMemory。 */
async function sinkRun(
  h: Harness,
  runId: string,
  finishedAt: number,
  status: 'terminated' | 'cancelled',
): Promise<RunState> {
  h.store.save(stateOf(runId, finishedAt, status))
  const first = await h.bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't2', acceptance: 'exit 1' })
  if (first.pendingId !== undefined) {
    const confirmed = await h.bridge.act(
      SESSION,
      { type: 'confirmPending', pendingId: first.pendingId },
      first.snapshot.runId as string,
    )
    assert.equal(confirmed.rejected, undefined, `确认 updateAcceptance 不应被拒：${(confirmed.notices ?? []).join('；')}`)
  } else {
    assert.equal(first.rejected, undefined, `updateAcceptance 不应被拒：${(first.notices ?? []).join('；')}`)
  }
  const saved = h.store.load(runId)
  assert.ok(saved, `run ${runId} 必须落盘`)
  return saved
}

async function saveStateAgain(h: Harness): Promise<void> {
  const again = await h.bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't2', acceptance: 'exit 2' })
  if (again.pendingId !== undefined) {
    const confirmed = await h.bridge.act(
      SESSION,
      { type: 'confirmPending', pendingId: again.pendingId },
      again.snapshot.runId as string,
    )
    assert.equal(confirmed.rejected, undefined)
  } else {
    assert.equal(again.rejected, undefined)
  }
}

test('r72 接线 GC：超期 30 天且无配对测试的自动晋升 P0 原地降级 P1（规则正文不变、可解析尾注），未满 30 天 / 手写 P0 / public 轨不动', async () => {
  const h = createHarness()
  seedPitfalls(h, [
    managedDraft('rule-alpha 超期自动晋升规则', metaOf()),
    managedDraft('rule-beta 未满 30 天规则', metaOf({ fingerprint: FP_BETA, testName: 'gc-beta', seen: [NOT_DUE_SEEN] })),
    manualDraft('rule-manual 手写 P0 不得被回收'),
  ])
  seedPublicPitfalls(h, [managedDraft('rule-public 公共轨托管条目不得被项目 GC 触碰', metaOf())])

  const before = pitfallsOf(h)
  const alphaBefore = entryContaining(before, 'rule-alpha')
  const alphaMetaBefore = promoteMetaOf(alphaBefore)?.meta
  const alphaRuleBefore = promoteMetaOf(alphaBefore)?.rule
  assert.ok(alphaMetaBefore && alphaRuleBefore)
  assert.equal(alphaMetaBefore.state, 'active')
  const betaBefore = entryContaining(before, 'rule-beta')
  const manualBefore = entryContaining(before, 'rule-manual')
  const publicBefore = publicPitfallsOf(h)
  const publicBytesBefore = readFileSync(publicPitfallsPathOf(h), 'utf8')

  const saved = await sinkRun(h, 'run-gc-1', DUE_AT, 'terminated')
  assert.equal(typeof saved.memorySunkAt, 'number', 'GC 成功路径必须写 memorySunkAt')

  const after = pitfallsOf(h)
  assert.equal(after.length, before.length, '原地降级：不删除、不新增、不写 tombstone')
  assert.deepEqual(
    after.map((entry) => (entry.text.includes('rule-alpha') ? '<alpha>' : entry.hash)),
    before.map((entry) => (entry.text.includes('rule-alpha') ? '<alpha>' : entry.hash)),
    '只有到期条目变，其余条目与顺序不变',
  )

  const alpha = entryContaining(after, 'rule-alpha')
  assert.equal(alpha.level, 'P1', '到期自动晋升 P0 必须降为 P1')
  assert.equal(alpha.source, PROMOTE_SOURCE, '来源不变')
  assert.equal(alpha.topic, 'pitfalls')
  assert.equal(alpha.file, 'pitfalls.md')
  assert.equal(alpha.canonical, true)
  assert.equal(alpha.superseded, false, 'GC 不 supersede / 不作废')
  assert.equal(alpha.at, alphaBefore.at, '落盘时间戳不变')
  assert.equal(alpha.revisions, alphaBefore.revisions + 1, 'revisions 必须 +1')
  const decoded = promoteMetaOf(alpha)
  assert.ok(decoded, '降级后尾注必须仍可解析')
  assert.equal(decoded.rule, alphaRuleBefore, '规则正文不变')
  assert.equal(decoded.meta.state, 'reclaimed')
  assert.equal(decoded.meta.reclaimedAt, localDateOf(DUE_AT), 'reclaimedAt = 本次终态 run 的本地日期')
  assert.deepEqual(decoded.meta.seen, alphaMetaBefore.seen, 'seen 不变')
  assert.equal(decoded.meta.seenCount, alphaMetaBefore.seenCount)
  assert.equal(decoded.meta.runId, alphaMetaBefore.runId)
  assert.equal(decoded.meta.fingerprint, FP_ALPHA)
  assert.match(readFileSync(pitfallsPathOf(h), 'utf8'), /\[P1\].*rule-alpha/)

  const beta = entryContaining(after, 'rule-beta')
  assert.equal(beta.level, 'P0', '未满 30 天不得回收')
  assert.equal(beta.text, betaBefore.text, '未到期条目正文/尾注不变')
  assert.equal(promoteMetaOf(beta)?.meta.state, 'active')

  const manual = entryContaining(after, 'rule-manual')
  assert.equal(manual.level, 'P0', '手写 P0 不得被回收')
  assert.equal(manual.source, '队长')
  assert.equal(manual.text, manualBefore.text, '手写 P0 正文/元数据一字不动')

  assert.equal(readFileSync(publicPitfallsPathOf(h), 'utf8'), publicBytesBefore, 'public 轨字节不动')
  assert.deepEqual(publicPitfallsOf(h), publicBefore, 'public 轨条目不动')
  assert.equal(publicPitfallsOf(h)[0]?.level, 'P0')
  assert.equal(GC_IDLE_DAYS, 30)
})

test('r72 接线 GC：重复终态保存幂等；绕过 memorySunkAt 重放同 run 与后续终态 run 都不再改动已回收条目', async () => {
  const h = createHarness()
  seedPitfalls(h, [
    managedDraft('rule-alpha 超期自动晋升规则', metaOf()),
    manualDraft('rule-manual 手写 P0 不得被回收'),
  ])
  const manualBefore = entryContaining(pitfallsOf(h), 'rule-manual')
  const saved = await sinkRun(h, 'run-gc-1', DUE_AT, 'terminated')
  const fileAfterGc = readFileSync(pitfallsPathOf(h), 'utf8')
  const entriesAfterGc = pitfallsOf(h)
  const alphaAfterGc = entryContaining(entriesAfterGc, 'rule-alpha')
  assert.equal(alphaAfterGc.level, 'P1', '前置：首次沉淀已回收')

  // 幂等键仍在：再次 saveState 一个字节都不该动。
  await saveStateAgain(h)
  assert.equal(readFileSync(pitfallsPathOf(h), 'utf8'), fileAfterGc, 'memorySunkAt 挡住重复沉淀与重复回收')

  // 绕过幂等键重放同一 run（同日同证据）：已降级条目不再满足候选，revisions/尾注不变。
  h.store.save({ ...saved, memorySunkAt: undefined })
  await saveStateAgain(h)
  assert.equal(readFileSync(pitfallsPathOf(h), 'utf8'), fileAfterGc, '同 run 重放不得再降级 / 再加 revisions')
  assert.equal(typeof h.store.load('run-gc-1')?.memorySunkAt, 'number', '重放成功后幂等键重新落地')

  // 后续终态 run 让时间继续前进：已回收条目仍不动，reclaimedAt 保持首次回收日期。
  const later = await sinkRun(h, 'run-gc-2', DUE_AT + 5 * DAY, 'terminated')
  assert.equal(typeof later.memorySunkAt, 'number')
  assert.equal(readFileSync(pitfallsPathOf(h), 'utf8'), fileAfterGc, '后续终态 run 对已回收条目零改写')
  const alphaLater = entryContaining(pitfallsOf(h), 'rule-alpha')
  const metaLater = promoteMetaOf(alphaLater)?.meta
  assert.ok(metaLater)
  assert.equal(metaLater.state, 'reclaimed')
  assert.equal(metaLater.reclaimedAt, localDateOf(DUE_AT), 'reclaimedAt 不被后续 run 重写')
  assert.equal(alphaLater.revisions, alphaAfterGc.revisions, 'revisions 不重复累加')
  assert.equal(entryContaining(pitfallsOf(h), 'rule-manual').text, manualBefore.text, '手写 P0 在多次沉淀后仍一字不动')
})

test('r72 接线 GC：有配对回归测试的托管 P0 即使 1000 天也永不回收；同批真正到期的无回归条目照常降级', async () => {
  const h = createHarness()
  seedPitfalls(h, [
    managedDraft(
      'rule-paired 已有配对回归测试',
      metaOf({
        fingerprint: FP_BETA,
        testName: 'gc-beta',
        seen: ['2023-01-01'],
        seenCount: 9,
        regression: 'pnpm test',
      }),
    ),
    managedDraft('rule-alpha 无配对测试超期规则', metaOf()),
  ])
  const pairedBefore = entryContaining(pitfallsOf(h), 'rule-paired')
  assert.equal(pairedBefore.level, 'P0')
  assert.equal(promoteMetaOf(pairedBefore)?.meta.regression, 'pnpm test')

  await sinkRun(h, 'run-gc-3', DUE_AT, 'terminated')

  const after = pitfallsOf(h)
  const paired = entryContaining(after, 'rule-paired')
  assert.equal(paired.level, 'P0', '有配对回归测试的 P0 永不自动回收')
  assert.equal(paired.text, pairedBefore.text, '配对回归保护的条目连尾注都不该变')
  assert.equal(paired.revisions, pairedBefore.revisions)
  const pairedMeta = promoteMetaOf(paired)?.meta
  assert.ok(pairedMeta)
  assert.equal(pairedMeta.state, 'active')
  assert.equal(pairedMeta.regression, 'pnpm test')
  assert.equal(pairedMeta.reclaimedAt, undefined)
  assert.equal(entryContaining(after, 'rule-alpha').level, 'P1', '同批真正到期的条目必须被回收（证明 GC 确实执行）')
})

test('r72 接线 GC：cancelled 终态同样触发 GC；已回收条目重放不重复降级', async () => {
  const h = createHarness()
  seedPitfalls(h, [managedDraft('rule-alpha 超期自动晋升规则', metaOf())])
  const before = entryContaining(pitfallsOf(h), 'rule-alpha')

  const saved = await sinkRun(h, 'run-gc-c1', DUE_AT, 'cancelled')
  assert.equal(typeof saved.memorySunkAt, 'number', 'cancelled 终态也走沉淀并写幂等键')
  const after = entryContaining(pitfallsOf(h), 'rule-alpha')
  assert.equal(after.level, 'P1', 'cancelled 终态的时间驱动 GC 也必须执行')
  assert.equal(after.revisions, before.revisions + 1)
  const meta = promoteMetaOf(after)?.meta
  assert.ok(meta)
  assert.equal(meta.state, 'reclaimed')
  assert.equal(meta.reclaimedAt, localDateOf(DUE_AT))

  const fileAfter = readFileSync(pitfallsPathOf(h), 'utf8')
  h.store.save({ ...saved, memorySunkAt: undefined })
  await saveStateAgain(h)
  assert.equal(readFileSync(pitfallsPathOf(h), 'utf8'), fileAfter, '已回收条目再次沉淀不重复降级 / 不重复加 revisions')
})

test(
  'r72 接线 GC：写回失败 fail-open（run 照常落盘、memorySunkAt 不写），恢复可写后重试收敛',
  { skip: typeof process.getuid === 'function' && process.getuid() === 0 },
  async () => {
    const h = createHarness()
    seedPitfalls(h, [managedDraft('rule-alpha 超期自动晋升规则', metaOf())])
    const path = pitfallsPathOf(h)
    const originalMode = 0o644
    chmodSync(path, 0o444)
    try {
      const failed = await sinkRun(h, 'run-gc-f1', DUE_AT, 'terminated')
      assert.equal(failed.memorySunkAt, undefined, '写失败时不得写幂等键')
      assert.equal(failed.plan.status, 'terminated', 'store.save 与终态快照必须照常落盘')
      assert.equal(h.store.load('run-gc-f1')?.plan.tasks.find((task) => task.id === 't2')?.acceptance, 'exit 1')
      assert.equal(entryContaining(pitfallsOf(h), 'rule-alpha').level, 'P0', '写失败时磁盘上的条目仍是降级前旧值')
    } finally {
      chmodSync(path, originalMode)
    }

    // 恢复可写后下一次 saveState 重试：GC 回收落盘并写幂等键。
    await saveStateAgain(h)
    const retried = h.store.load('run-gc-f1')
    assert.equal(typeof retried?.memorySunkAt, 'number', '重试成功后必须写幂等键')
    const after = entryContaining(pitfallsOf(h), 'rule-alpha')
    assert.equal(after.level, 'P1', '重试必须把到期条目降级落盘')
    assert.equal(promoteMetaOf(after)?.meta.state, 'reclaimed')
  },
)
