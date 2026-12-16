/**
 * r72 机制③ 约束回收纯逻辑（src/host/memory/gc.ts）单测。
 *
 * 断言口径 = docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md §6：
 * 阈值边界（29 天不动 / 恰好 30 天回收）、手写与非托管 P0 保护、配对回归测试保护、
 * 不删除可逆（降级 P1 + 尾注 state=reclaimed）、重复执行幂等、非法输入不抛不动、
 * 与 transitionPromote / renderEntryFile / parseEntryFile 的互操作。
 * 任何断言改回「误动非托管条目 / 忽略 regression / 未到阈值就回收 / 不幂等 / 删除条目」都应变红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  GC_IDLE_DAYS,
  dayDiff,
  gcDueAt,
  reclaimDue,
  type GcReclaimed,
  type GcResult,
} from '../src/host/memory/gc.ts'
import {
  PROMOTE_SOURCE,
  PROMOTE_THRESHOLD_DAYS,
  composePromotedText,
  decodePromoteTail,
  fingerprintOf,
  localDateOf,
  transitionPromote,
  type EvidenceSubset,
  type PromoteMeta,
  type RunObservationInput,
} from '../src/host/memory/promote.ts'
import {
  entryHash,
  parseEntryFile,
  renderEntryFile,
  type ParsedEntry,
} from '../src/host/memory/entries.ts'

/* ─────────────────────────────── 夹具 ─────────────────────────────── */

/** 本地时区某天上午 10 点（跨 DST 也稳）。 */
function at(y: number, m: number, d: number): number {
  return new Date(y, m - 1, d, 10, 0, 0).getTime()
}

const D14 = at(2026, 12, 14)
const D16 = at(2026, 12, 16)
/** 上次见到 2026-11-16，D15 恰好 29 天，D16 恰好 30 天。 */
const D15 = at(2026, 12, 15)
const SEEN_LAST = '2026-11-16'

const FP_ALPHA = fingerprintOf({ command: 'pnpm test', errorClass: 'test-failed', testName: 'alpha' })

/** 以 2026-11-16 为最近见到日的托管 meta（3 个不同日期，已晋升态）。 */
function metaOf(over: Partial<PromoteMeta> = {}): PromoteMeta {
  return {
    fingerprint: FP_ALPHA,
    errorClass: 'test-failed',
    testName: 'alpha',
    seen: ['2026-11-14', '2026-11-15', SEEN_LAST],
    seenCount: 3,
    runId: 'r3',
    taskId: 't3',
    command: 'pnpm test',
    state: 'active',
    ...over,
  }
}

function entryOf(over: Partial<ParsedEntry> & Pick<ParsedEntry, 'text'>): ParsedEntry {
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

const RULE = '门禁 `pnpm test` 反复失败（测「alpha」· 类别 test-failed），共 3 天见。修前先复现根因，不得放宽验收命令。'

/** 自动晋升 P0 条目：来源 系统/晋升 + 可解析尾注 + state=active。 */
function managedP0(over: Partial<PromoteMeta> = {}, rule: string = RULE): ParsedEntry {
  const text = composePromotedText(rule, metaOf(over))
  return entryOf({ text })
}

function reclaimOne(entry: ParsedEntry, when: number, idleDays?: number): GcResult {
  return reclaimDue([entry], idleDays === undefined ? { at: when } : { at: when, idleDays })
}

/* ─────────────────────────────── G11 常量与依赖纪律 ─────────────────────────────── */

test('G11 阈值常量锁定：GC_IDLE_DAYS=30、PROMOTE_THRESHOLD_DAYS=3', () => {
  assert.equal(GC_IDLE_DAYS, 30)
  assert.equal(PROMOTE_THRESHOLD_DAYS, 3)
})

test('gc.ts 是纯模块：只 import 纯模块 entries.ts / promote.ts，不碰宿主、bridge、node:fs', () => {
  const raw = readFileSync(new URL('../src/host/memory/gc.ts', import.meta.url), 'utf8')
  const source = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1])
  assert.deepEqual(imports.sort(), ['./entries.ts', './promote.ts'])
  assert.equal(/node:fs|node:os|node:child_process|require\(|\.\.\/(bridge|adapters|index)/.test(source), false)
})

test('dayDiff（GC 再导出）：按日历天数差计算，跨月/跨年/闰年/DST 安全，非法日期为 NaN', () => {
  assert.equal(dayDiff('2026-11-16', '2026-12-16'), 30)
  assert.equal(dayDiff('2026-11-17', '2026-12-16'), 29)
  assert.equal(dayDiff('2026-12-16', '2026-12-16'), 0)
  assert.equal(dayDiff('2026-12-16', '2026-11-16'), -30)
  assert.equal(dayDiff('2026-01-01', '2027-01-01'), 365)
  assert.equal(dayDiff('2024-02-28', '2024-03-01'), 2)
  assert.equal(dayDiff('2026-03-01', '2026-04-01'), 31)
  assert.ok(Number.isNaN(dayDiff('2026-02-30', '2026-03-30')))
  assert.ok(Number.isNaN(dayDiff('', '2026-03-30')))
  assert.ok(Number.isNaN(dayDiff('2026-13-01', '2026-03-30')))
})

/* ─────────────────────────────── G1 / G2 阈值边界 ─────────────────────────────── */

test('G1/G2 阈值边界：last seen + 29 天不动；恰好 +30 天原地降级为 P1 / reclaimed 尾注', () => {
  const entry = managedP0()
  const before = structuredClone(entry)

  const r29 = reclaimOne(entry, D15)
  assert.equal(r29.changed, false, '29 天（阈值边界前 1 天）不得回收')
  assert.deepEqual(r29.reclaimed, [])
  assert.deepEqual(r29.entries, [entry])

  const r30 = reclaimOne(entry, D16)
  assert.equal(r30.changed, true, '恰好 30 天必须回收')
  assert.equal(r30.entries.length, 1, '不删除、条数不变')
  assert.deepEqual(r30.reclaimed, [
    { fingerprint: FP_ALPHA, file: 'pitfalls.md', from: 'P0', to: 'P1', date: '2026-12-16' } satisfies GcReclaimed,
  ])

  const next = r30.entries[0] as ParsedEntry
  assert.equal(next.level, 'P1')
  assert.equal(next.revisions, entry.revisions + 1)
  assert.equal(next.hash, entryHash(next.text))
  assert.equal(next.text.length <= 500, true)
  // 原地降级：不删除、不 supersede、不动来源/时间/主题/位置
  assert.equal(next.superseded, false)
  assert.equal(next.canonical, true)
  assert.equal(next.source, entry.source)
  assert.equal(next.at, entry.at)
  assert.equal(next.topic, entry.topic)
  assert.equal(next.file, entry.file)
  assert.equal(next.track, entry.track)
  assert.equal(next.lineIndex, entry.lineIndex)

  const decodedBefore = decodePromoteTail(entry.text)
  const decodedAfter = decodePromoteTail(next.text)
  assert.ok(decodedBefore && decodedAfter)
  assert.equal(decodedAfter.rule, decodedBefore.rule, '规则正文不变')
  assert.equal(decodedAfter.meta.state, 'reclaimed')
  assert.equal(decodedAfter.meta.reclaimedAt, '2026-12-16')
  assert.equal('regression' in decodedAfter.meta, false)
  // 除 state/reclaimedAt 外 meta 字段原样保留
  const { state: _s1, reclaimedAt: _r1, ...beforeRest } = decodedBefore.meta
  const { state: _s2, reclaimedAt: _r2, ...afterRest } = decodedAfter.meta
  assert.deepEqual(afterRest, beforeRest)

  // 输入不被修改（纯函数）
  assert.deepEqual(entry, before)
})

test('G2 晚于阈值（+1000 天）：同样回收，收=今天（at 的本地日期）而不是 last seen + N', () => {
  const entry = managedP0()
  const far = at(2029, 9, 12)
  const result = reclaimOne(entry, far)
  assert.equal(result.changed, true)
  assert.equal(result.reclaimed[0]?.date, localDateOf(far))
  assert.equal(localDateOf(far), '2029-09-12')
  const meta = decodePromoteTail(result.entries[0]!.text)?.meta
  assert.equal(meta?.state, 'reclaimed')
  assert.equal(meta?.reclaimedAt, '2029-09-12')
  assert.equal(result.entries[0]?.level, 'P1')
})

test('idleDays 参数可覆盖默认阈值（供测试/人工策略）：5 天阈值下 4 天不动、5 天回收', () => {
  assert.equal(GC_IDLE_DAYS, 30)
  // 最近见到 2026-11-16
  assert.equal(reclaimOne(managedP0(), at(2026, 11, 20), 5).changed, false) // 4 天
  const r5 = reclaimOne(managedP0(), at(2026, 11, 21), 5) // 5 天
  assert.equal(r5.changed, true)
  assert.equal(r5.reclaimed[0]?.date, '2026-11-21')
  // 默认参数下 5 天远未到期
  assert.equal(reclaimOne(managedP0(), at(2026, 11, 21)).changed, false)

  // 乱序 seen 取最新日期：['2026-11-16','2026-01-01'] 不能因末尾是旧日期而误回收
  const unsorted = managedP0({ seen: ['2026-11-16', '2026-01-01'] })
  assert.equal(reclaimOne(unsorted, at(2026, 12, 1)).changed, false)
  assert.equal(reclaimOne(unsorted, D16).changed, true)
})

/* ─────────────────────────────── G3 幂等 ─────────────────────────────── */

test('G3 重复执行幂等：同一天再跑 changed:false、reclaimed 为空、条目逐字段不变', () => {
  const entry = managedP0()
  const first = reclaimOne(entry, D16)
  assert.equal(first.changed, true)
  const second = reclaimDue(first.entries, { at: D16 })
  assert.equal(second.changed, false)
  assert.deepEqual(second.reclaimed, [])
  assert.deepEqual(second.entries, first.entries)
  assert.equal(second.entries[0]?.text, first.entries[0]?.text)
  assert.equal(second.entries[0]?.level, 'P1')
  assert.equal(second.entries[0]?.revisions, first.entries[0]?.revisions)

  // 第三次、以及隔很久（已回收条目不被二次降级/不重复加 revisions）
  const third = reclaimDue(second.entries, { at: D16 })
  assert.deepEqual(third, second)
  const later = reclaimDue(first.entries, { at: at(2030, 1, 1) })
  assert.equal(later.changed, false)
  assert.deepEqual(later.entries, first.entries)

  // 同一输入重复调用结果确定（无时钟/随机依赖）
  const a = reclaimOne(entry, D16)
  const b = reclaimOne(entry, D16)
  assert.deepEqual(a, b)
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

/* ─────────────────────────────── G4 手写 / 非托管保护 ─────────────────────────────── */

test('G4 手写 P0（无尾注）与来源为「系统」的 P0：即使 1000 天后也一律不动', () => {
  const far = at(2029, 9, 12)
  const handwritten = entryOf({ source: '队长', text: '手写：修门禁前先复现根因' })
  const autoSource = entryOf({ source: '系统', text: '自动 P1/P2 同源条目' })
  for (const entry of [handwritten, autoSource]) {
    const result = reclaimOne(entry, far)
    assert.equal(result.changed, false)
    assert.deepEqual(result.reclaimed, [])
    assert.deepEqual(result.entries, [entry])
  }
})

test('G4 来源不是系统/晋升但正文带合法尾注 / 来源是系统/晋升但尾注坏或缺失：不托管、不动', () => {
  const far = at(2029, 9, 12)
  const validText = composePromotedText('规则', metaOf())

  // 带合法尾注，但来源是手写或自动「系统」
  for (const source of ['队长', '系统']) {
    const entry = entryOf({ source, text: validText })
    assert.equal(reclaimOne(entry, far).changed, false, `source=${source} 不得被 GC`)
  }

  // 来源正确但正文无尾注 / 尾注被截断 / 尾注被篡改
  const badTexts = [
    '门禁 `pnpm test` 反复失败，共 3 天见。修前先复现根因，不得放宽验收命令。',
    validText.slice(0, validText.length - 3),
    validText.replace('态=active', '态=weird'),
    `${validText} 尾巴`,
  ]
  for (const text of badTexts) {
    const entry = entryOf({ source: PROMOTE_SOURCE, text })
    const result = reclaimOne(entry, far)
    assert.equal(result.changed, false, `坏尾注必须当未托管：${text.slice(-30)}`)
    assert.deepEqual(result.entries, [entry])
  }
})

test('G4 canonical=false / superseded=true / 非项目轨 / 非 pitfalls.md / 非 P0：全部不动', () => {
  const far = at(2029, 9, 12)
  const base = managedP0()
  const variants: Array<[string, ParsedEntry]> = [
    ['canonical=false', { ...base, canonical: false }],
    ['superseded=true', { ...base, superseded: true }],
    ['其他文件', { ...base, file: 'rules.md' }],
    ['其他轨道', { ...base, track: 'public' }],
    ['已是 P1', { ...base, level: 'P1' }],
    ['已是 P2', { ...base, level: 'P2' }],
    ['meta 仍 active 但等级 P0 不一致已 cleared', { ...base }],
  ]
  for (const [label, entry] of variants.slice(0, 6)) {
    const result = reclaimOne(entry, far)
    assert.equal(result.changed, false, label)
    assert.deepEqual(result.entries, [entry], label)
  }

  // 元信息已 reclaimed 但等级被手工改回 P0（不一致态）：state 非 active → 不重复回收、不再加 revisions
  const inconsistent = entryOf({ text: composePromotedText('规则', metaOf({ state: 'reclaimed', reclaimedAt: '2026-12-01' })) })
  const result = reclaimOne(inconsistent, far)
  assert.equal(result.changed, false)
  assert.deepEqual(result.entries, [inconsistent])
})

/* ─────────────────────────────── G5 配对回归测试保护 ─────────────────────────────── */

test('G5 meta.regression 存在：永不自动回收（即使 1000 天），而无 regression 的同型条目会回收', () => {
  const far = at(2029, 9, 12)
  for (const regression of ['pnpm test', 'pnpm test:unit']) {
    // 尾注里带回归命令的条目锁定不回收
    const locked = managedP0({ regression })
    const result = reclaimOne(locked, far)
    assert.equal(result.changed, false, `regression=${JSON.stringify(regression)} 必须锁定`)
    assert.deepEqual(result.entries, [locked])
  }
  const unlocked = managedP0()
  assert.equal(reclaimOne(unlocked, far).changed, true, '对照组：无 regression 的同型条目到期即回收')
})

test('gcDueAt 纯判定：阈值、state、regression、seen、at、idleDays 各条件的真值表', () => {
  const base = metaOf()
  assert.equal(gcDueAt(base, D15), false, '29 天')
  assert.equal(gcDueAt(base, D16), true, '30 天')
  assert.equal(gcDueAt(base, at(2026, 12, 16), 31), false, '自定义 31 天')
  assert.equal(gcDueAt(base, at(2026, 12, 17), 31), true, '自定义 31 天恰好')
  assert.equal(gcDueAt(base, D16, 0), true, 'idleDays=0 允许')

  assert.equal(gcDueAt({ ...base, state: 'reclaimed', reclaimedAt: '2026-12-01' }, D16), false)
  assert.equal(gcDueAt({ ...base, regression: 'pnpm test' }, D16), false)
  assert.equal(gcDueAt({ ...base, regression: '' }, D16), false, 'regression 只要已定义即锁定（保守口径）')
  assert.equal(gcDueAt({ ...base, seen: [] }, D16), false, '空 seen 不可判定')
  assert.equal(gcDueAt({ ...base, seen: ['2026-11-30'] }, D16), false, '16 天不够')
  assert.equal(gcDueAt({ ...base, seen: ['2026-13-01'] }, D16), false, '非法日期')
  assert.equal(gcDueAt({ ...base, seen: ['2026-11-16', 'not-a-date'] }, D16), false, 'seen 含非法日期 → 整体不可判定')
  assert.equal(gcDueAt({ ...base, seen: ['2026-12-20'] }, D16), false, '未来日期 dayDiff<0')
  assert.equal(gcDueAt(base, Number.NaN), false, 'at=NaN（不回落 Date.now）')
  assert.equal(gcDueAt(base, Number.POSITIVE_INFINITY), false)
  assert.equal(gcDueAt(base, D16, Number.NaN), false, 'idleDays=NaN')
  assert.equal(gcDueAt(base, D16, -1), false, 'idleDays<0')
  assert.equal(gcDueAt(base, D16, Number.POSITIVE_INFINITY), false)
  assert.equal(gcDueAt(null as unknown as PromoteMeta, D16), false, 'null meta')
})

/* ─────────────────────────────── G8 坏输入不抛 ─────────────────────────────── */

test('G8 非法/空输入不抛且不动：entries 非数组、opts 缺失、at/idleDays 非法、混入 null 条目', () => {
  const entry = managedP0()

  for (const bad of [null, undefined, 'x', 42, {}]) {
    const result = reclaimDue(bad as unknown as ParsedEntry[], { at: D16 })
    assert.deepEqual(result, { entries: [], changed: false, reclaimed: [] })
  }

  const noOpts = reclaimDue([entry], undefined as unknown as { at: number })
  assert.equal(noOpts.changed, false)
  assert.deepEqual(noOpts.entries, [entry])

  for (const at of [Number.NaN, Number.POSITIVE_INFINITY, '2026-12-16' as unknown as number, undefined as unknown as number]) {
    const result = reclaimDue([entry], { at })
    assert.equal(result.changed, false, `at=${String(at)}`)
    assert.deepEqual(result.entries, [entry])
  }

  for (const idleDays of [-1, Number.NaN, Number.POSITIVE_INFINITY, '30' as unknown as number]) {
    const result = reclaimDue([entry], { at: D16, idleDays })
    assert.equal(result.changed, false, `idleDays=${String(idleDays)}`)
    assert.deepEqual(result.entries, [entry])
  }

  // 真实坏条目（seen=[] / 非法日期）在批量里被跳过，不抛
  const emptySeen = entryOf({ text: composePromotedText('规则', metaOf({ seen: [] })) })
  const badDate = entryOf({ text: composePromotedText('规则', metaOf({ seen: ['2026-02-30'] })) })
  const mixed = reclaimDue([null as unknown as ParsedEntry, emptySeen, badDate], { at: D16 })
  assert.equal(mixed.changed, false)
  assert.equal(mixed.entries.length, 3)
  assert.equal(mixed.entries[1]?.text, emptySeen.text)
  assert.equal(mixed.entries[2]?.text, badDate.text)

  // 空数组 → 空结果
  assert.deepEqual(reclaimDue([], { at: D16 }), { entries: [], changed: false, reclaimed: [] })
})

/* ─────────────────────────────── 批量与顺序 ─────────────────────────────── */

test('批量：只回收到期且托管的条目，未命中条目保持原引用与原顺序，reclaimed 按输入顺序列出', () => {
  const far = at(2029, 9, 12)
  const fpBeta = fingerprintOf({ command: 'pnpm build', errorClass: 'test-failed', testName: 'beta' })
  const entryA = managedP0()
  const handwritten = entryOf({ source: '队长', text: '手写 P0' })
  const entryB = managedP0({
    fingerprint: fpBeta,
    command: 'pnpm build',
    testName: 'beta',
  })
  const locked = managedP0({ regression: 'pnpm test' })
  const notDue = managedP0()
  const entries = [entryA, handwritten, entryB, locked]

  const result = reclaimDue(entries, { at: far })
  assert.equal(result.changed, true)
  assert.equal(result.entries.length, entries.length, '条数不变')
  assert.equal(result.reclaimed.length, 2)
  assert.deepEqual(
    result.reclaimed.map((item) => item.fingerprint),
    [FP_ALPHA, fpBeta],
    'reclaimed 顺序与输入一致',
  )
  assert.deepEqual(result.reclaimed.map((item) => item.file), ['pitfalls.md', 'pitfalls.md'])
  assert.deepEqual(result.reclaimed.map((item) => [item.from, item.to]), [['P0', 'P1'], ['P0', 'P1']])

  const nextA = result.entries[0] as ParsedEntry
  const nextHand = result.entries[1] as ParsedEntry
  const nextB = result.entries[2] as ParsedEntry
  const nextLocked = result.entries[3] as ParsedEntry
  assert.equal(nextA.level, 'P1')
  assert.equal(nextB.level, 'P1')
  assert.equal(nextB.text.includes('pnpm build'), true)
  assert.strictEqual(nextHand, handwritten, '手写 P0 原引用返回、不复制不改写')
  assert.strictEqual(nextLocked, locked, '配对回归锁定的条目原引用返回')
  assert.notStrictEqual(nextA, entryA, '被回收条目是新对象，不改入参')
  assert.equal(entryA.level, 'P0', '入参条目未被原地修改')
  assert.equal(entryB.level, 'P0', '入参条目未被原地修改')

  // 未到期的那一份永远不动（避免误用批量里的 far）
  assert.equal(reclaimOne(notDue, D15).changed, false)
})

/* ─────────────────────────────── G6 / G7 互操作 ─────────────────────────────── */

test('G6 降级后再次失败命中：transitionPromote 把 reclaimed P1 升回 P0/active，无 reclaimedAt、seenCount+1、事件 revived', () => {
  const entry = managedP0()
  const reclaimed = reclaimOne(entry, D16)
  assert.equal(reclaimed.changed, true)
  const p1 = reclaimed.entries[0] as ParsedEntry
  assert.equal(p1.level, 'P1')

  const d17 = at(2026, 12, 17)
  const evidence: EvidenceSubset = { command: 'pnpm test', exitCode: 1, tail: 'not ok 1 - alpha' }
  const run: RunObservationInput = {
    runId: 'r17',
    status: 'terminated',
    finishedAt: d17,
    tasks: [{ id: 't17', status: 'failed', evidence }],
  }
  const transition = transitionPromote({ entries: reclaimed.entries, ledgerText: null, run, now: d17 })
  assert.equal(transition.entriesChanged, true)
  const revived = transition.entries[0] as ParsedEntry
  assert.equal(revived.level, 'P0')
  assert.equal(revived.revisions, p1.revisions + 1)
  const decoded = decodePromoteTail(revived.text)
  assert.ok(decoded)
  assert.equal(decoded.meta.state, 'active')
  assert.equal('reclaimedAt' in decoded.meta, false)
  assert.equal(decoded.meta.seenCount, 4)
  assert.equal(decoded.meta.seen[decoded.meta.seen.length - 1], '2026-12-17')
  assert.equal(decoded.rule, decodePromoteTail(entry.text)?.rule, '规则正文不变')
  assert.equal(revived.hash, entryHash(revived.text))
  const revivedEvents = transition.events.filter((event) => event.type === 'revived')
  assert.equal(revivedEvents.length, 1)
  assert.equal(revivedEvents[0]?.fingerprint, FP_ALPHA)
  // ledger 无候选遗留
  assert.equal(transition.ledger.candidates.length, 0)

  // 复活后的条目重新受 GC 保护：新 last seen 当天未到期；+30 天可再次回收
  assert.equal(reclaimOne(revived, d17).changed, false)
  const again = reclaimOne(revived, at(2027, 1, 16))
  assert.equal(again.changed, true)
  assert.equal(again.entries[0]?.level, 'P1')
  assert.equal(decodePromoteTail(again.entries[0]!.text)?.meta.reclaimedAt, '2027-01-16')
})

test('G7 renderEntryFile → parseEntryFile 往返：文件里是 [P1] + 来源 系统/晋升，尾注可解析且再次 GC 幂等', () => {
  const entry = managedP0()
  const reclaim = reclaimOne(entry, D16)
  assert.equal(reclaim.changed, true)
  const fileText = renderEntryFile('pitfalls', reclaim.entries)
  assert.equal(fileText.includes('[P1]'), true)
  assert.equal(fileText.includes('（来源：系统/晋升'), true)
  assert.equal(fileText.includes('[P0]'), false)

  const parsed = parseEntryFile(fileText, { track: 'project', file: 'pitfalls.md', now: D16, fallbackAt: D16 })
  assert.equal(parsed.entries.length, 1)
  const roundTrip = parsed.entries[0] as ParsedEntry
  assert.equal(roundTrip.level, 'P1')
  assert.equal(roundTrip.canonical, true)
  assert.equal(roundTrip.superseded, false)
  assert.equal(roundTrip.source, PROMOTE_SOURCE)
  const meta = decodePromoteTail(roundTrip.text)?.meta
  assert.equal(meta?.state, 'reclaimed')
  assert.equal(meta?.reclaimedAt, '2026-12-16')

  // 往返后重复执行：仍幂等不动
  const again = reclaimDue(parsed.entries, { at: D16 })
  assert.equal(again.changed, false)
  const later = reclaimDue(parsed.entries, { at: at(2030, 1, 1) })
  assert.equal(later.changed, false)
})
