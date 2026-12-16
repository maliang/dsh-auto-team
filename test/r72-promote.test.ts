/**
 * r72 机制① 三振晋升纯逻辑（promote.ts）单测。
 *
 * 断言口径 = docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md §4：
 * 失败指纹归一 / 尾注 grammar / 账本 / 观察 / 单次终态迁移 transitionPromote。
 * 任何断言改回「不归一 / 不截断 / 不幂等 / 误动非托管条目 / 配额满静默丢弃」都应变红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {
  PROMOTE_LEDGER_FILE,
  PROMOTE_LEDGER_VERSION,
  PROMOTE_RULE_MAX_CHARS,
  PROMOTE_SOURCE,
  PROMOTE_TAIL_MAX_CHARS,
  PROMOTE_THRESHOLD_DAYS,
  composePromotedText,
  decodePromoteTail,
  emptyLedger,
  encodePromoteTail,
  failureSignalOf,
  fingerprintOf,
  isManagedPromotedEntry,
  localDateOf,
  normalizeGateCommand,
  parsePromoteLedger,
  promoteMetaOf,
  runObservationOf,
  serializePromoteLedger,
  transitionPromote,
  type PromoteCandidate,
  type PromoteLedgerV1,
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
const D15 = at(2026, 12, 15)
const D16 = at(2026, 12, 16)
const D17 = at(2026, 12, 17)
const D18 = at(2026, 12, 18)

const FP_ALPHA = fingerprintOf({ command: 'pnpm test', errorClass: 'test-failed', testName: 'alpha' })

type ObsTask = RunObservationInput['tasks'][number]

function failTask(id = 't1', command = 'pnpm test', tail = 'not ok 1 - alpha'): ObsTask {
  return { id, status: 'failed', evidence: { command, exitCode: 1, tail } }
}

function passTask(id = 't9', command = 'pnpm test:unit'): ObsTask {
  return { id, status: 'done', evidence: { command, exitCode: 0, tail: '' } }
}

function runAt(runId: string, finishedAt: number, tasks: ObsTask[]): RunObservationInput {
  return { runId, status: 'terminated', finishedAt, tasks }
}

function entryOf(over: Partial<ParsedEntry> & Pick<ParsedEntry, 'text'>): ParsedEntry {
  return {
    track: 'project',
    file: 'pitfalls.md',
    topic: 'pitfalls',
    level: 'P0',
    source: '队长',
    at: D14,
    revisions: 1,
    lineIndex: 0,
    hash: entryHash(over.text),
    canonical: true,
    superseded: false,
    ...over,
  }
}

function metaOf(over: Partial<PromoteMeta> = {}): PromoteMeta {
  return {
    fingerprint: FP_ALPHA,
    errorClass: 'test-failed',
    testName: 'alpha',
    seen: ['2026-12-14', '2026-12-15', '2026-12-16'],
    seenCount: 3,
    runId: 'r3',
    taskId: 't3',
    command: 'pnpm test',
    state: 'active',
    ...over,
  }
}

/** 连续跑 3 个不同日期（D14/D15/D16）各 1 次失败，返回最终迁移结果。 */
function promoteThreeDays() {
  const t1 = transitionPromote({
    entries: [],
    ledgerText: null,
    run: runAt('r1', D14, [failTask('t1')]),
    now: D14,
  })
  const t2 = transitionPromote({
    entries: t1.entries,
    ledgerText: serializePromoteLedger(t1.ledger),
    run: runAt('r2', D15, [failTask('t2')]),
    now: D15,
  })
  const t3 = transitionPromote({
    entries: t2.entries,
    ledgerText: serializePromoteLedger(t2.ledger),
    run: runAt('r3', D16, [failTask('t3')]),
    now: D16,
  })
  return { t1, t2, t3 }
}

/* ─────────────────────────────── 归一命令 §4.2 ─────────────────────────────── */

test('P1 归一命令：NFKC / 空白折叠 / 结尾分号与 && / 空输入', () => {
  assert.equal(normalizeGateCommand('  pnpm   test  --foo  '), 'pnpm test --foo')
  assert.equal(normalizeGateCommand('ｐｎｐｍ　ｒｕｎ　ｔｅｓｔ'), 'pnpm test')
  assert.equal(normalizeGateCommand('pnpm test &&'), 'pnpm test')
  assert.equal(normalizeGateCommand('pnpm test;'), 'pnpm test')
  assert.equal(normalizeGateCommand('pnpm test && ;'), 'pnpm test')
  assert.equal(normalizeGateCommand(''), '')
  assert.equal(normalizeGateCommand('   \t  '), '')
  assert.equal(normalizeGateCommand(null as unknown as string), '')
  assert.equal(normalizeGateCommand(undefined as unknown as string), '')
  // 行尾/行中的 cd 只去行首前缀，不误删真实命令参数
  assert.equal(normalizeGateCommand('echo cd /a && pnpm test'), 'echo cd /a && pnpm test')
})

test('P1 归一命令：去行首 cd 前缀（单个/多个/带引号路径）与 pnpm run 缩写', () => {
  assert.equal(normalizeGateCommand('cd /Users/x/repo && pnpm test'), 'pnpm test')
  assert.equal(normalizeGateCommand('cd /a && cd "/b c" && pnpm test'), 'pnpm test')
  assert.equal(normalizeGateCommand('  cd /abs/path &&   pnpm run test  &&  '), 'pnpm test')
  assert.equal(normalizeGateCommand('pnpm run test:unit -- --watch=false'), 'pnpm test:unit -- --watch=false')
  // 整词：runner 不是 run 子命令
  assert.equal(normalizeGateCommand('pnpm runner'), 'pnpm runner')
  // 改写过（多管道）的命令不应被合并成原命令
  assert.notEqual(normalizeGateCommand('pnpm test | tail -5'), normalizeGateCommand('pnpm test'))
  // 幂等
  const once = normalizeGateCommand('cd /x && pnpm run test  --a &&')
  assert.equal(normalizeGateCommand(once), once)
})

test('P1 归一命令：硬截 200 字符、不追加省略号标记', () => {
  const raw = `pnpm test ${'x'.repeat(400)}`
  const out = normalizeGateCommand(raw)
  assert.equal(out.length, 200)
  assert.ok(!out.endsWith('…'))
  assert.ok(out.startsWith('pnpm test '))
})

/* ─────────────────────────────── 失败指纹 §4.2 ─────────────────────────────── */

test('失败信号：exitCode 0 / 空命令 / 非法证据 → null', () => {
  assert.equal(failureSignalOf({ command: 'pnpm test', exitCode: 0, tail: 'not ok 1 - alpha' }), null)
  assert.equal(failureSignalOf({ command: '   ', exitCode: 1, tail: 'not ok 1 - alpha' }), null)
  assert.equal(failureSignalOf({ command: 'cd /x &&', exitCode: 1, tail: '' }), null)
  assert.equal(failureSignalOf(null as never), null)
  assert.equal(failureSignalOf(undefined as never), null)
  assert.equal(failureSignalOf({ command: 'pnpm test', exitCode: undefined as never, tail: '' }), null)
  assert.equal(failureSignalOf({ command: 'pnpm test', exitCode: Number.NaN as never, tail: '' }), null)
})

test('失败测试名：先 TAP 后 spec；剥离 # 指令；跳过汇总词与空名', () => {
  const tap = failureSignalOf({ command: 'pnpm test', exitCode: 1, tail: 'TAP version 13\nnot ok 1 - alpha # SKIP\n  ---' })
  assert.equal(tap?.testName, 'alpha')
  assert.equal(tap?.errorClass, 'test-failed')

  const spec = failureSignalOf({ command: 'pnpm test', exitCode: 1, tail: '  ✖ beta spec (12.3ms)' })
  assert.equal(spec?.testName, 'beta spec')
  assert.equal(spec?.errorClass, 'test-failed')

  // spec 行在 TAP 行之前：仍优先 TAP
  const both = failureSignalOf({ command: 'pnpm test', exitCode: 1, tail: '  ✖ beta (1.2ms)\nnot ok 1 - alpha' })
  assert.equal(both?.testName, 'alpha')

  // 通用汇总词不是测试名
  const summary = failureSignalOf({ command: 'pnpm test', exitCode: 1, tail: 'not ok 1 - tests\nnot ok 2 - pass\nnot ok 3 - duration_ms' })
  assert.equal(summary?.testName, undefined)
  assert.equal(summary?.errorClass, 'exit-nonzero')

  // 没名字的 TAP 行（不是「not ok N - 名字」格式）不算
  const anonymous = failureSignalOf({ command: 'pnpm test', exitCode: 1, tail: 'not ok 1 -\nnot ok 2' })
  assert.equal(anonymous?.testName, undefined)

  // 廉价超长测试名：指纹输入截断 120
  const long = failureSignalOf({ command: 'pnpm test', exitCode: 1, tail: `not ok 1 - ${'n'.repeat(150)}` })
  assert.equal(long?.testName, 'n'.repeat(120))
  assert.equal(long?.fingerprint, fingerprintOf({ command: 'pnpm test', errorClass: 'test-failed', testName: 'n'.repeat(120) }))
})

test('错误类别按序命中：test-failed > timeout > signal > assertion > exception > env-missing > command-failed > exit-nonzero', () => {
  const cls = (ev: { exitCode: number | null; tail: string }): string | undefined =>
    failureSignalOf({ command: 'pnpm test', ...ev })?.errorClass

  // 测试名存在时总是 test-failed，即使 tail 同时有 AssertionError
  assert.equal(cls({ exitCode: 1, tail: 'not ok 1 - alpha\nAssertionError: x' }), 'test-failed')
  // exitCode null：超时 vs 信号
  assert.equal(cls({ exitCode: null, tail: 'timed out after 300000ms' }), 'timeout')
  assert.equal(cls({ exitCode: null, tail: '门禁超时' }), 'timeout')
  assert.equal(cls({ exitCode: null, tail: 'terminated by SIGTERM' }), 'signal')
  assert.equal(cls({ exitCode: null, tail: '' }), 'signal')
  // 非 null 的 failure 不走 timeout/signal 分支
  assert.equal(cls({ exitCode: 124, tail: 'timed out' }), 'exit-nonzero')
  assert.equal(cls({ exitCode: 1, tail: 'AssertionError: expected 1 to equal 2' }), 'assertion')
  assert.equal(cls({ exitCode: 1, tail: 'Assertion failed' }), 'assertion')
  assert.equal(cls({ exitCode: 1, tail: 'expected 1 received 2' }), 'assertion')
  assert.equal(cls({ exitCode: 1, tail: 'TypeError: x is not a function' }), 'exception')
  assert.equal(cls({ exitCode: 1, tail: 'ReferenceError: y is not defined' }), 'exception')
  assert.equal(cls({ exitCode: 1, tail: 'sh: foo: command not found' }), 'env-missing')
  assert.equal(cls({ exitCode: 1, tail: 'ENOENT: no such file' }), 'env-missing')
  assert.equal(cls({ exitCode: 1, tail: 'No such file or directory' }), 'env-missing')
  assert.equal(cls({ exitCode: 1, tail: 'The command failed with exit code 1' }), 'command-failed')
  assert.equal(cls({ exitCode: 1, tail: 'FAIL test/x.test.ts' }), 'command-failed')
  assert.equal(cls({ exitCode: 1, tail: 'error: boom' }), 'command-failed')
  assert.equal(cls({ exitCode: 1, tail: 'something broke' }), 'exit-nonzero')
  assert.equal(cls({ exitCode: 1, tail: '' }), 'exit-nonzero')
})

test('指纹：sha256 公式固定 16 hex；归一后同指纹；测试名/类别/命令不同则不同', () => {
  const expected = createHash('sha256').update('r72:v1\npnpm test\ntest-failed\nalpha').digest('hex').slice(0, 16)
  assert.match(FP_ALPHA, /^[0-9a-f]{16}$/)
  assert.equal(FP_ALPHA, expected)

  // 同命令不同写法（cd 前缀、pnpm run、空白）→ 同指纹
  assert.equal(
    fingerprintOf({ command: '  cd /abs/repo && pnpm   run test  ', errorClass: 'test-failed', testName: 'alpha' }),
    FP_ALPHA,
  )
  // 不同测试名 / 不同类别 / 不同命令 → 不同指纹
  assert.notEqual(fingerprintOf({ command: 'pnpm test', errorClass: 'test-failed', testName: 'beta' }), FP_ALPHA)
  assert.notEqual(fingerprintOf({ command: 'pnpm test', errorClass: 'assertion', testName: 'alpha' }), FP_ALPHA)
  assert.notEqual(fingerprintOf({ command: 'pnpm test:unit', errorClass: 'test-failed', testName: 'alpha' }), FP_ALPHA)
  // 无测试名：尾随空串
  const noName = fingerprintOf({ command: 'pnpm test', errorClass: 'exit-nonzero' })
  assert.equal(noName, createHash('sha256').update('r72:v1\npnpm test\nexit-nonzero\n').digest('hex').slice(0, 16))
  assert.match(noName, /^[0-9a-f]{16}$/)
  // 归一后的命令与 failureSignalOf 产出的指纹一致
  const viaSignal = failureSignalOf({ command: 'cd /abs && pnpm run test', exitCode: 1, tail: 'not ok 1 - alpha' })
  assert.equal(viaSignal?.fingerprint, FP_ALPHA)
  assert.equal(viaSignal?.command, 'pnpm test')
})

/* ─────────────────────────────── 本地日期 §4.2 ─────────────────────────────── */

test('本地日期：YYYY-MM-DD 补零；非法时间回落当前本地日期', () => {
  assert.equal(localDateOf(new Date(2026, 11, 14, 23, 59, 59).getTime()), '2026-12-14')
  assert.equal(localDateOf(new Date(2026, 0, 1, 0, 0, 0).getTime()), '2026-01-01')
  const before = localDateOf(Date.now())
  assert.equal(localDateOf(Number.NaN), before)
  assert.equal(localDateOf(undefined as never), before)
})

/* ─────────────────────────────── 尾注 grammar §4.3 ─────────────────────────────── */

test('尾注往返：无回归 / 带回归 / reclaimed 三种 meta 编解码深等', () => {
  const plain = metaOf()
  const plainText = composePromotedText('规则正文', plain)
  const plainDecoded = decodePromoteTail(plainText)
  assert.ok(plainDecoded)
  assert.equal(plainDecoded.rule, '规则正文')
  assert.deepEqual(plainDecoded.meta, plain)

  // 只有尾注（空规则）也能解码，rule 为空串
  assert.deepEqual(decodePromoteTail(encodePromoteTail(plain)), { rule: '', meta: plain })

  const paired = metaOf({ regression: 'pnpm test', seen: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'], seenCount: 4 })
  assert.deepEqual(decodePromoteTail(composePromotedText('规则', paired))?.meta, paired)

  const reclaimed = metaOf({ state: 'reclaimed', reclaimedAt: '2026-12-17' })
  const reclaimedDecoded = decodePromoteTail(composePromotedText('规则', reclaimed))
  assert.deepEqual(reclaimedDecoded?.meta, reclaimed)
  assert.equal(reclaimedDecoded?.meta.reclaimedAt, '2026-12-17')
  // active 不带 reclaimedAt
  assert.ok(!('reclaimedAt' in plainDecoded.meta))

  // 无测试名：encode 整段省略「测=」，decode 后也没有这个 key
  const noName = metaOf({ testName: undefined })
  const noNameTail = encodePromoteTail(noName)
  assert.ok(!noNameTail.includes('测='))
  const noNameDecoded = decodePromoteTail(composePromotedText('规则', noName))
  assert.ok(noNameDecoded)
  assert.ok(!('testName' in noNameDecoded.meta))
  assert.equal(noNameDecoded.meta.fingerprint, FP_ALPHA)
})

test('尾注上限：最坏字段 ≤280；compose ≤500；超长规则截到 219 且 decode→encode 稳定', () => {
  assert.equal(PROMOTE_TAIL_MAX_CHARS, 280)
  assert.equal(PROMOTE_RULE_MAX_CHARS, 219)
  assert.equal(PROMOTE_THRESHOLD_DAYS, 3)

  const worst = metaOf({
    fingerprint: 'f'.repeat(16),
    errorClass: 'e'.repeat(40),
    testName: 't'.repeat(200),
    seen: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'],
    seenCount: 99_999,
    runId: 'r'.repeat(40),
    taskId: 'k'.repeat(40),
    command: 'c'.repeat(200),
    regression: 'g'.repeat(200),
    state: 'reclaimed',
    reclaimedAt: '2026-12-17',
  })
  const tail = encodePromoteTail(worst)
  assert.ok(tail.length <= PROMOTE_TAIL_MAX_CHARS, `尾注 ${tail.length} 应 ≤ 280`)
  assert.ok(tail.startsWith('〔晋 fp='))
  assert.ok(tail.endsWith('〕'))

  const text = composePromotedText('x'.repeat(400), worst)
  assert.ok(text.length <= 500, `条目 text ${text.length} 应 ≤ 500`)
  const decoded = decodePromoteTail(text)
  assert.ok(decoded)
  assert.equal(decoded.rule.length, 219)
  assert.equal(decoded.meta.seenCount, 99_999)
  assert.equal(decoded.meta.state, 'reclaimed')

  // decode → encode 稳定（字节级）
  const tailStart = text.lastIndexOf('〔晋 ')
  assert.equal(encodePromoteTail(decoded.meta), text.slice(tailStart))
  const reDecoded = decodePromoteTail(composePromotedText(decoded.rule, decoded.meta))
  assert.deepEqual(reDecoded, decoded)

  // 规则被规范化：多行/多空白折叠，尾注完整保留
  const multi = composePromotedText('第一行\n  第二行   还有\t空白', metaOf())
  const multiDecoded = decodePromoteTail(multi)
  assert.equal(multiDecoded?.rule, '第一行 第二行 还有 空白')
  assert.equal(multiDecoded?.meta.fingerprint, FP_ALPHA)
})

test('尾注值清洗与逐字段截断：｜〕〔 换行 → 空白；类16 测32 runId16 taskId12 命令48 归32 见≤4', () => {
  const dirty = metaOf({
    fingerprint: 'a'.repeat(16),
    errorClass: 'e'.repeat(30),
    testName: 'a｜b〕c〔d\n e',
    seen: ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16'],
    seenCount: 6,
    runId: 'r'.repeat(30),
    taskId: 'k'.repeat(30),
    command: 'c'.repeat(100),
    regression: 'g'.repeat(50),
  })
  const tail = encodePromoteTail(dirty)
  assert.ok(tail.length <= 280)
  // 值里不允许出现分隔符闭合格
  const inner = tail.slice('〔晋 '.length, -1)
  for (const part of inner.split('｜')) {
    assert.equal(part.split('=').length - 1, 1, `字段 ${part} 只能有一个 =`)
  }
  const decoded = decodePromoteTail(composePromotedText('规则', dirty))
  assert.ok(decoded)
  assert.equal(decoded.meta.testName, 'a b c d e')
  assert.equal(decoded.meta.errorClass.length, 16)
  assert.equal(decoded.meta.runId.length, 16)
  assert.equal(decoded.meta.taskId.length, 12)
  assert.equal(decoded.meta.command.length, 48)
  assert.equal(decoded.meta.regression?.length, 32)
  // seen 只保留最近 4 个（升序）；seenCount 保留历史总数
  assert.deepEqual(decoded.meta.seen, ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16'])
  assert.equal(decoded.meta.seenCount, 6)
  // 值全由分隔符组成：清洗后为空 → 可选字段「测」整段省略，其余字段完好可解析
  const sep = metaOf({ testName: '｜｜｜' })
  const sepTail = encodePromoteTail(sep)
  assert.ok(!sepTail.includes('测='))
  const sepDecoded = decodePromoteTail(composePromotedText('规则', sep))
  assert.ok(sepDecoded)
  assert.equal(sepDecoded.meta.testName, undefined)
  assert.equal(sepDecoded.meta.command, 'pnpm test')
})

test('尾注解析失败：旧条目 / 手写 / 截断 / 缺字段 / 未知 key / 坏日期 / 空 seen → null 不抛', () => {
  const tail = encodePromoteTail(metaOf())
  assert.notEqual(decodePromoteTail(composePromotedText('规则', metaOf())), null)

  assert.equal(decodePromoteTail('一条没有尾注的旧条目'), null)
  assert.equal(decodePromoteTail(''), null)
  assert.equal(decodePromoteTail(null as never), null)
  assert.equal(decodePromoteTail(undefined as never), null)
  assert.equal(decodePromoteTail(123 as never), null)
  // 手写条目只有「〔晋」字样、无闭合格
  assert.equal(decodePromoteTail('手写〔晋 fp=xxx 没闭合'), null)
  // 截断：去掉闭合格
  assert.equal(decodePromoteTail(`规则 ${tail.slice(0, -1)}`), null)
  // 双闭合格：内部出现 〕
  assert.equal(decodePromoteTail(`规则 ${tail}〕`), null)
  // 字段被拦腰截断后硬补闭合格
  assert.equal(decodePromoteTail(`规则 ${tail.slice(0, tail.length - 8)}〕`), null)
  // 缺必需字段（收）
  assert.equal(decodePromoteTail(`规则 ${tail.replace('｜收=-', '')}`), null)
  // 缺必需字段（共）
  assert.equal(decodePromoteTail(`规则 ${tail.replace(/｜共=[^｜]+/, '')}`), null)
  // 未知 key
  assert.equal(decodePromoteTail(`规则 ${tail.replace('〕', '｜x=1〕')}`), null)
  // 重复 key
  assert.equal(decodePromoteTail(`规则 ${tail.replace('〕', '｜fp=deadbeefdeadbeef〕')}`), null)
  // 态 非法
  assert.equal(decodePromoteTail(`规则 ${tail.replace('态=active', '态=weird')}`), null)
  // 坏日期（不存在的日历日）
  assert.equal(decodePromoteTail(`规则 ${tail.replace(/见=[^｜]+/, '见=2026-02-30')}`), null)
  // 见 为空
  assert.equal(decodePromoteTail(`规则 ${tail.replace(/见=[^｜]+/, '见=')}`), null)
  // 共 非数字
  assert.equal(decodePromoteTail(`规则 ${tail.replace(/共=[^｜]+/, '共=abc天')}`), null)
  // 证 没有 /
  assert.equal(decodePromoteTail(`规则 ${tail.replace(/证=[^｜]+/, '证=r1t1')}`), null)
  // 收 非法日期
  assert.equal(decodePromoteTail(`规则 ${tail.replace('收=-', '收=2026-13-40')}`), null)
  // 空闭合格
  assert.equal(decodePromoteTail('规则 〔晋 〕'), null)
  assert.equal(decodePromoteTail('规则 〔晋 ｜〕'), null)
})

test('composePromotedText：空规则回落模板（命令/类别/测试名/N 天）；模板不含测试名时省略「测」', () => {
  const withName = decodePromoteTail(composePromotedText('', metaOf()))
  assert.ok(withName)
  assert.ok(withName.rule.includes('门禁 `pnpm test` 反复失败'))
  assert.ok(withName.rule.includes('测「alpha」'))
  assert.ok(withName.rule.includes('类别 test-failed'))
  assert.ok(withName.rule.includes('共 3 天见'))
  assert.ok(withName.rule.includes('修前先复现根因，不得放宽验收命令。'))
  assert.ok(withName.rule.length <= PROMOTE_RULE_MAX_CHARS)

  const noName = decodePromoteTail(composePromotedText('', metaOf({ errorClass: 'assertion', testName: undefined })))
  assert.ok(noName)
  assert.ok(!noName.rule.includes('测「'))
  assert.ok(noName.rule.includes('类别 assertion'))
  assert.ok(noName.rule.includes('共 3 天见'))
})

/* ─────────────────────────────── 账本 §4.1 / §4.4.5 ─────────────────────────────── */

test('账本：常量固定；坏 JSON / 未知 v / 非对象 / 坏候选 → 空账本或过滤，不抛', () => {
  assert.equal(PROMOTE_LEDGER_FILE, '.promote-ledger.json')
  assert.equal(PROMOTE_LEDGER_VERSION, 1)
  assert.equal(PROMOTE_SOURCE, '系统/晋升')
  assert.deepEqual(emptyLedger(), { v: 1, candidates: [] })
  assert.notEqual(emptyLedger(), emptyLedger())

  for (const bad of [null, undefined, '', 'not json', '{', '[]', 'null', '123', '"x"']) {
    assert.deepEqual(parsePromoteLedger(bad as string | null | undefined), emptyLedger())
  }
  assert.deepEqual(parsePromoteLedger('{"v":2,"candidates":[]}'), emptyLedger())
  assert.deepEqual(parsePromoteLedger('{"candidates":[]}'), emptyLedger())
  assert.deepEqual(parsePromoteLedger('{"v":1}'), emptyLedger())
  assert.deepEqual(parsePromoteLedger('{"v":1,"candidates":"x"}'), emptyLedger())

  const mixed = JSON.stringify({
    v: 1,
    candidates: [
      // 有效
      { fingerprint: 'ffffffffffffffff', command: 'pnpm lint', errorClass: 'exit-nonzero', dates: ['2026-12-14'], lastRunId: 'r9', lastTaskId: 't9' },
      // 缺 fingerprint
      { command: 'pnpm lint', errorClass: 'exit-nonzero', dates: ['2026-12-14'], lastRunId: 'r', lastTaskId: 't' },
      // 空 dates
      { fingerprint: 'aaaaaaaaaaaaaaaa', command: 'pnpm lint', errorClass: 'exit-nonzero', dates: [], lastRunId: 'r', lastTaskId: 't' },
      // 全是非法日期
      { fingerprint: 'bbbbbbbbbbbbbbbb', command: 'pnpm lint', errorClass: 'exit-nonzero', dates: ['2026-02-30'], lastRunId: 'r', lastTaskId: 't' },
      // 重复 fingerprint（后者丢弃）
      { fingerprint: 'ffffffffffffffff', command: 'pnpm other', errorClass: 'exit-nonzero', dates: ['2026-12-15'], lastRunId: 'r', lastTaskId: 't' },
      null,
      'x',
    ],
  })
  const parsed = parsePromoteLedger(mixed)
  assert.equal(parsed.candidates.length, 1)
  assert.equal(parsed.candidates[0]!.fingerprint, 'ffffffffffffffff')
  assert.equal(parsed.candidates[0]!.command, 'pnpm lint')

  // 坏候选里的 dates 里夹杂非法日期：合法日期保留（去重升序）
  const partial = parsePromoteLedger(
    JSON.stringify({
      v: 1,
      candidates: [
        { fingerprint: 'cccccccccccccccc', command: 'pnpm lint', errorClass: 'exit-nonzero', dates: ['2026-12-16', 'bad', '2026-12-14', '2026-12-14'], lastRunId: 'r', lastTaskId: 't' },
      ],
    }),
  )
  assert.deepEqual(partial.candidates[0]!.dates, ['2026-12-14', '2026-12-16'])
})

test('账本：serialize 按 fingerprint 升序、dates 升序、字段顺序固定、末尾换行、round-trip 深等', () => {
  const ledger: PromoteLedgerV1 = {
    v: 1,
    candidates: [
      {
        fingerprint: 'ffffffffffffffff',
        command: 'pnpm lint',
        errorClass: 'exit-nonzero',
        dates: ['2026-12-16', '2026-12-14'],
        lastRunId: 'r9',
        lastTaskId: 't9',
        regression: 'pnpm lint',
      },
      {
        fingerprint: '0000000000000001',
        command: 'pnpm test',
        errorClass: 'test-failed',
        testName: 'alpha',
        dates: ['2026-12-15'],
        lastRunId: 'r1',
        lastTaskId: 't1',
      },
    ],
  }
  const text = serializePromoteLedger(ledger)
  assert.ok(text.endsWith('\n'))
  assert.equal(text.endsWith('\n\n'), false)
  const parsed = JSON.parse(text) as { v: number; candidates: Record<string, unknown>[] }
  assert.equal(parsed.v, 1)
  assert.deepEqual(parsed.candidates.map((c) => c.fingerprint), ['0000000000000001', 'ffffffffffffffff'])
  assert.deepEqual(parsed.candidates[1]!.dates, ['2026-12-14', '2026-12-16'])
  // 字段顺序固定（便于 diff）
  const keys = Object.keys(parsed.candidates[0]!)
  assert.deepEqual(keys, ['fingerprint', 'command', 'errorClass', 'testName', 'dates', 'lastRunId', 'lastTaskId'])
  const keysWithRegression = Object.keys(parsed.candidates[1]!)
  assert.deepEqual(keysWithRegression, ['fingerprint', 'command', 'errorClass', 'dates', 'lastRunId', 'lastTaskId', 'regression'])
  // round-trip：serialize → parse → serialize 字节相等
  const round = parsePromoteLedger(text)
  assert.equal(serializePromoteLedger(round), text)
  // 幂等：重复序列化不变
  assert.equal(serializePromoteLedger(parsePromoteLedger(serializePromoteLedger(round))), text)
  // 空账本序列化稳定
  assert.equal(serializePromoteLedger(emptyLedger()), serializePromoteLedger(parsePromoteLedger(serializePromoteLedger(emptyLedger()))))
  assert.equal(serializePromoteLedger(emptyLedger()).endsWith('\n'), true)
})

/* ─────────────────────────────── 观察 §4.4.1 ─────────────────────────────── */

test('runObservationOf：只认 terminated；run 内指纹去重；greens 归一；带出 taskId', () => {
  const run = runAt('r1', D14, [
    failTask('t1'),
    // 同指纹的第二条失败（不同任务 id）→ run 内只记一次
    failTask('t2', '  cd /abs && pnpm run test  '),
    passTask('t3', 'cd /abs && pnpm run test:unit'),
    // 与上一条绿色同归一命令 → 去重
    passTask('t4', 'pnpm test:unit'),
    // 另一类失败
    { id: 't5', status: 'failed', evidence: { command: 'pnpm lint', exitCode: 2, tail: 'error: lint' } },
  ])
  const obs = runObservationOf(run)
  assert.equal(obs.runId, 'r1')
  assert.equal(obs.date, localDateOf(D14))
  assert.equal(obs.date, '2026-12-14')
  assert.equal(obs.failures.length, 2)
  assert.deepEqual(obs.failures[0], { fingerprint: FP_ALPHA, command: 'pnpm test', errorClass: 'test-failed', testName: 'alpha', taskId: 't1' })
  assert.equal(obs.failures[1]!.command, 'pnpm lint')
  assert.equal(obs.failures[1]!.taskId, 't5')
  assert.equal(obs.failures[1]!.errorClass, 'command-failed')
  assert.deepEqual(obs.greens, ['pnpm test:unit'])

  // exitCode null + 超时 tail → 也是一条失败信号
  const timeoutRun = runAt('rt', D15, [
    { id: 'tt', status: 'gate', evidence: { command: 'pnpm test', exitCode: null, tail: 'timed out' } },
  ])
  const timeoutObs = runObservationOf(timeoutRun)
  assert.equal(timeoutObs.failures.length, 1)
  assert.equal(timeoutObs.failures[0]!.errorClass, 'timeout')

  // 非终态 / cancelled：不产出失败与绿色（取消不是失败信号，运行中不提前记账）
  for (const status of ['cancelled', 'dispatching', 'paused'] as const) {
    const other = runObservationOf({ ...run, status })
    assert.equal(other.runId, 'r1')
    assert.equal(other.date, '2026-12-14')
    assert.deepEqual(other.failures, [])
    assert.deepEqual(other.greens, [])
  }
})

test('runObservationOf：非法 run（缺 runId / tasks 空 / evidence 缺字段）→ 空观察不抛', () => {
  const empty = { runId: '', date: null, failures: [], greens: [] }
  assert.deepEqual(runObservationOf(null as never), empty)
  assert.deepEqual(runObservationOf(undefined as never), empty)
  assert.deepEqual(runObservationOf({ runId: '  ', status: 'terminated', finishedAt: D14, tasks: [failTask()] }), empty)
  assert.deepEqual(runObservationOf({ runId: 'r', status: 'terminated', finishedAt: D14, tasks: [] }), empty)
  assert.deepEqual(runObservationOf({ runId: 'r', status: 'terminated', finishedAt: D14, tasks: null as never }), empty)
  // evidence 缺 exitCode → 该任务被忽略，整次观察为空
  const missing = runObservationOf({
    runId: 'r',
    status: 'terminated',
    finishedAt: D14,
    tasks: [{ id: 't', status: 'failed', evidence: { command: 'pnpm test', tail: 'not ok 1 - alpha' } as never }],
  })
  assert.deepEqual(missing.failures, [])
  assert.deepEqual(missing.greens, [])
  // exitCode 0 但命令为空 → 不算绿色
  const blankGreen = runObservationOf({
    runId: 'r',
    status: 'terminated',
    finishedAt: D14,
    tasks: [{ id: 't', status: 'done', evidence: { command: '   ', exitCode: 0, tail: '' } }],
  })
  assert.deepEqual(blankGreen.greens, [])
  // 返回的数组互不共享（改一个不影响另一个）
  const a = runObservationOf(undefined as never)
  const b = runObservationOf(undefined as never)
  assert.notEqual(a.failures, b.failures)
  assert.notEqual(a.greens, b.greens)
})

/* ─────────────────────────────── 迁移 transitionPromote §4.4 ─────────────────────────────── */

test('P2/P5 三振晋升：同一指纹在 3 个不同本地日期各 1 次 → 1 条 project pitfalls P0，ledger 删候选', () => {
  const { t1, t2, t3 } = promoteThreeDays()

  // 第 1 天：仅候选
  assert.equal(t1.entriesChanged, false)
  assert.equal(t1.ledgerChanged, true)
  assert.deepEqual(t1.entries, [])
  assert.deepEqual(t1.events, [{ type: 'candidate', fingerprint: FP_ALPHA, date: '2026-12-14' }])
  assert.equal(t1.ledger.candidates.length, 1)
  assert.deepEqual(
    { ...t1.ledger.candidates[0], dates: undefined },
    { fingerprint: FP_ALPHA, command: 'pnpm test', errorClass: 'test-failed', testName: 'alpha', dates: undefined, lastRunId: 'r1', lastTaskId: 't1' },
  )
  assert.deepEqual(t1.ledger.candidates[0]!.dates, ['2026-12-14'])

  // 第 2 天：仍候选、2 个日期、条目不动
  assert.equal(t2.entriesChanged, false)
  assert.deepEqual(t2.entries, [])
  assert.deepEqual(t2.ledger.candidates[0]!.dates, ['2026-12-14', '2026-12-15'])
  assert.equal(t2.ledger.candidates[0]!.lastRunId, 'r2')
  assert.deepEqual(t2.events, [{ type: 'candidate', fingerprint: FP_ALPHA, date: '2026-12-15' }])

  // 第 3 天：晋升
  assert.equal(t3.entriesChanged, true)
  assert.equal(t3.ledgerChanged, true)
  assert.deepEqual(t3.ledger.candidates, [])
  assert.deepEqual(t3.events, [{ type: 'promoted', fingerprint: FP_ALPHA, date: '2026-12-16', level: 'P0' }])
  assert.equal(t3.entries.length, 1)

  const entry = t3.entries[0]!
  assert.equal(entry.track, 'project')
  assert.equal(entry.file, 'pitfalls.md')
  assert.equal(entry.topic, 'pitfalls')
  assert.equal(entry.level, 'P0')
  assert.equal(entry.source, PROMOTE_SOURCE)
  assert.equal(entry.source, '系统/晋升')
  assert.equal(entry.canonical, true)
  assert.equal(entry.superseded, false)
  assert.equal(entry.revisions, 1)
  assert.equal(entry.at, D16)
  assert.equal(entry.hash, entryHash(entry.text))
  assert.ok(entry.text.length <= 500)
  assert.ok(entry.text.includes('门禁 `pnpm test` 反复失败'))
  assert.ok(entry.text.includes('测「alpha」'))
  assert.ok(entry.text.includes('共 3 天见'))

  const decoded = decodePromoteTail(entry.text)
  assert.ok(decoded)
  assert.deepEqual(decoded.meta, {
    fingerprint: FP_ALPHA,
    errorClass: 'test-failed',
    testName: 'alpha',
    seen: ['2026-12-14', '2026-12-15', '2026-12-16'],
    seenCount: 3,
    runId: 'r3',
    taskId: 't3',
    command: 'pnpm test',
    state: 'active',
  })
  assert.ok(isManagedPromotedEntry(entry))
  assert.deepEqual(promoteMetaOf(entry), decoded)
})

test('晋升条目与 entries.ts 渲染/解析语法兼容（source=系统/晋升 合法，hash/text 往返一致）', () => {
  const { t3 } = promoteThreeDays()
  const entry = t3.entries[0]!
  const fileText = renderEntryFile('pitfalls', t3.entries)
  assert.ok(fileText.includes('[P0] 门禁 `pnpm test` 反复失败'))
  assert.ok(fileText.includes('（来源：系统/晋升 · '))
  const parsed = parseEntryFile(fileText, { track: 'project', file: 'pitfalls.md', now: D16, fallbackAt: D16 })
  assert.equal(parsed.entries.length, 1)
  const back = parsed.entries[0]!
  assert.equal(back.level, 'P0')
  assert.equal(back.topic, 'pitfalls')
  assert.equal(back.source, PROMOTE_SOURCE)
  assert.equal(back.text, entry.text)
  assert.equal(back.hash, entry.hash)
  assert.equal(back.canonical, true)
  assert.deepEqual(decodePromoteTail(back.text), decodePromoteTail(entry.text))
})

test('同日去重：同日多 run 只记 1 个日期；同 run 多任务同指纹只记 1 次；同输入重放不变', () => {
  const a = transitionPromote({ entries: [], ledgerText: null, run: runAt('rA', D14, [failTask('t1')]), now: D14 })
  const b = transitionPromote({
    entries: a.entries,
    ledgerText: serializePromoteLedger(a.ledger),
    run: runAt('rB', D14, [failTask('t2')]),
    now: D14 + 3_600_000,
  })
  assert.deepEqual(b.ledger.candidates[0]!.dates, ['2026-12-14'])
  assert.equal(b.ledger.candidates[0]!.lastRunId, 'rB')
  assert.equal(b.ledger.candidates[0]!.lastTaskId, 't2')
  assert.equal(b.ledgerChanged, true)

  // 同 run 两个任务同指纹（TAP 名相同）+ 一个绿色任务
  const mixed = runAt('rC', D14, [failTask('t1'), failTask('t2'), passTask('t3')])
  const obs = runObservationOf(mixed)
  assert.equal(obs.failures.length, 1)
  assert.equal(obs.failures[0]!.taskId, 't1')
  const c = transitionPromote({ entries: [], ledgerText: null, run: mixed, now: D14 })
  assert.equal(c.ledger.candidates.length, 1)
  assert.deepEqual(c.ledger.candidates[0]!.dates, ['2026-12-14'])
  assert.deepEqual(c.events, [{ type: 'candidate', fingerprint: FP_ALPHA, date: '2026-12-14' }])

  // 同输入重放：ledger / entries / events 全部不变
  const c2 = transitionPromote({
    entries: c.entries,
    ledgerText: serializePromoteLedger(c.ledger),
    run: mixed,
    now: D14 + 60_000,
  })
  assert.equal(c2.entriesChanged, false)
  assert.equal(c2.ledgerChanged, false)
  assert.deepEqual(c2.events, [])
  assert.deepEqual(c2.entries, c.entries)
  assert.deepEqual(c2.ledger, c.ledger)
})

test('幂等：晋升后重放同一 run → entries/ledger 不变、无事件、revisions 不追加', () => {
  const { t3 } = promoteThreeDays()
  const replay = transitionPromote({
    entries: t3.entries,
    ledgerText: serializePromoteLedger(t3.ledger),
    run: runAt('r3', D16, [failTask('t3')]),
    now: D16,
  })
  assert.equal(replay.entriesChanged, false)
  assert.equal(replay.ledgerChanged, false)
  assert.deepEqual(replay.events, [])
  assert.deepEqual(replay.entries, t3.entries)
  assert.deepEqual(replay.ledger, t3.ledger)
  assert.equal(replay.entries[0]!.revisions, 1)
})

test('已达阈值的候选在下一个日期命中 → 直接晋升并清候选（dates≥3 不再等）', () => {
  const seeded: PromoteLedgerV1 = {
    v: 1,
    candidates: [
      {
        fingerprint: FP_ALPHA,
        command: 'pnpm test',
        errorClass: 'test-failed',
        testName: 'alpha',
        dates: ['2026-12-10', '2026-12-11', '2026-12-12'],
        lastRunId: 'r0',
        lastTaskId: 't0',
      },
    ],
  }
  const res = transitionPromote({
    entries: [],
    ledgerText: serializePromoteLedger(seeded),
    run: runAt('r4', D15, [failTask('t4')]),
    now: D15,
  })
  assert.equal(res.entriesChanged, true)
  assert.equal(res.ledgerChanged, true)
  assert.deepEqual(res.ledger.candidates, [])
  assert.deepEqual(res.events, [{ type: 'promoted', fingerprint: FP_ALPHA, date: '2026-12-15', level: 'P0' }])
  const meta = decodePromoteTail(res.entries[0]!.text)!.meta
  // seen 只留最近 4 个；seenCount 是历史去重总数
  assert.deepEqual(meta.seen, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-15'])
  assert.equal(meta.seenCount, 4)
  assert.equal(meta.runId, 'r4')
  assert.equal(meta.taskId, 't4')
  // 同日期再次命中：原地更新、不重复涨 seenCount
  const again = transitionPromote({
    entries: res.entries,
    ledgerText: serializePromoteLedger(res.ledger),
    run: runAt('r4b', D15, [failTask('t4b')]),
    now: D15 + 1000,
  })
  const againMeta = decodePromoteTail(again.entries[0]!.text)!.meta
  assert.equal(againMeta.seenCount, 4)
  assert.deepEqual(againMeta.seen, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-15'])
  assert.equal(again.entries.length, 1)
  assert.equal(again.entries[0]!.revisions, 2)
})

test('P8 原地更新：第 4 天命中已有托管条目 → 同一条目、revisions+1、hash 变、at/source 不变', () => {
  const { t3 } = promoteThreeDays()
  const old = t3.entries[0]!
  const upd = transitionPromote({
    entries: t3.entries,
    ledgerText: serializePromoteLedger(t3.ledger),
    run: runAt('r4', D17, [failTask('t4')]),
    now: D17,
  })
  assert.equal(upd.entriesChanged, true)
  assert.equal(upd.entries.length, 1)
  const e4 = upd.entries[0]!
  assert.equal(e4.at, D16) // at 保持
  assert.equal(e4.source, PROMOTE_SOURCE) // source 保持
  assert.equal(e4.revisions, 2)
  assert.equal(e4.level, 'P0')
  assert.equal(e4.topic, 'pitfalls')
  assert.equal(e4.file, 'pitfalls.md')
  assert.notEqual(e4.hash, old.hash)
  assert.equal(e4.hash, entryHash(e4.text))
  const m4 = decodePromoteTail(e4.text)!.meta
  assert.deepEqual(m4.seen, ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
  assert.equal(m4.seenCount, 4)
  assert.equal(m4.runId, 'r4')
  assert.equal(m4.taskId, 't4')
  assert.equal(m4.state, 'active')
  assert.ok(!('reclaimedAt' in m4))
  assert.deepEqual(upd.events, [{ type: 'updated', fingerprint: FP_ALPHA, date: '2026-12-17', level: 'P0' }])
  assert.deepEqual(upd.ledger.candidates, [])
  assert.equal(upd.ledgerChanged, false)

  // 同日（已在 seen 里）的新证据：seenCount 不涨，证据换成最近一次，revisions+1
  const sameDay = transitionPromote({
    entries: upd.entries,
    ledgerText: serializePromoteLedger(upd.ledger),
    run: runAt('r4b', D17, [failTask('t4b')]),
    now: D17 + 60_000,
  })
  const m4b = decodePromoteTail(sameDay.entries[0]!.text)!.meta
  assert.equal(m4b.seenCount, 4)
  assert.deepEqual(m4b.seen, ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
  assert.equal(m4b.runId, 'r4b')
  assert.equal(m4b.taskId, 't4b')
  assert.equal(sameDay.entries[0]!.revisions, 3)
  assert.deepEqual(sameDay.events, [{ type: 'updated', fingerprint: FP_ALPHA, date: '2026-12-17', level: 'P0' }])

  // 重放 sameDay 的输入：完全不动
  const sameAgain = transitionPromote({
    entries: sameDay.entries,
    ledgerText: serializePromoteLedger(sameDay.ledger),
    run: runAt('r4b', D17, [failTask('t4b')]),
    now: D17 + 60_001,
  })
  assert.equal(sameAgain.entriesChanged, false)
  assert.equal(sameAgain.ledgerChanged, false)
  assert.deepEqual(sameAgain.events, [])
  assert.equal(sameAgain.entries[0]!.revisions, 3)
})

test('第 5 天：seen 只保留最近 4 个、seenCount=5；比窗口更早已计日期不再重复计数', () => {
  const { t3 } = promoteThreeDays()
  const d4 = transitionPromote({
    entries: t3.entries,
    ledgerText: serializePromoteLedger(t3.ledger),
    run: runAt('r4', D17, [failTask('t4')]),
    now: D17,
  })
  const d5 = transitionPromote({
    entries: d4.entries,
    ledgerText: serializePromoteLedger(d4.ledger),
    run: runAt('r5', D18, [failTask('t5')]),
    now: D18,
  })
  const m5 = decodePromoteTail(d5.entries[0]!.text)!.meta
  assert.deepEqual(m5.seen, ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'])
  assert.equal(m5.seenCount, 5)
  assert.equal(d5.entries[0]!.revisions, 3)

  // 一个已被滑出窗口的旧日期再来：无法确认是否计过 → 保守不增加 seenCount，seen 仍是最近 4 个
  const old = transitionPromote({
    entries: d5.entries,
    ledgerText: serializePromoteLedger(d5.ledger),
    run: runAt('r6', D14, [failTask('t6')]),
    now: D14 + 500,
  })
  const m6 = decodePromoteTail(old.entries[0]!.text)!.meta
  assert.equal(m6.seenCount, 5)
  assert.deepEqual(m6.seen, ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'])
  assert.equal(m6.runId, 'r6')
  assert.equal(old.entries[0]!.revisions, 4)
})

test('reclaimed 条目再次命中 → 回到 active / P0、去掉 reclaimedAt、revisions+1、事件 revived', () => {
  const reclaimedMeta: PromoteMeta = { ...metaOf(), state: 'reclaimed', reclaimedAt: '2026-12-16' }
  const reclaimedEntry = entryOf({
    text: composePromotedText('旧规则正文', reclaimedMeta),
    source: PROMOTE_SOURCE,
    level: 'P1',
    revisions: 2,
    at: D15,
  })
  assert.equal(isManagedPromotedEntry(reclaimedEntry), true)

  const rev = transitionPromote({
    entries: [reclaimedEntry],
    ledgerText: null,
    run: runAt('r4', D17, [failTask('t4')]),
    now: D17,
  })
  assert.equal(rev.entriesChanged, true)
  assert.equal(rev.ledgerChanged, false)
  assert.equal(rev.entries.length, 1)
  const re = rev.entries[0]!
  assert.equal(re.level, 'P0')
  assert.equal(re.revisions, 3)
  assert.equal(re.at, D15) // at 不变
  assert.equal(re.source, PROMOTE_SOURCE)
  assert.equal(re.hash, entryHash(re.text))
  const decoded = decodePromoteTail(re.text)!
  assert.equal(decoded.rule, '旧规则正文')
  assert.equal(decoded.meta.state, 'active')
  assert.ok(!('reclaimedAt' in decoded.meta))
  assert.deepEqual(decoded.meta.seen, ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
  assert.equal(decoded.meta.seenCount, 4)
  assert.deepEqual(rev.events, [{ type: 'revived', fingerprint: FP_ALPHA, date: '2026-12-17', level: 'P0' }])

  // 已是 active/P0 的条目再命中是 updated 而不是 revived
  const upd = transitionPromote({
    entries: rev.entries,
    ledgerText: null,
    run: runAt('r5', D18, [failTask('t5')]),
    now: D18,
  })
  assert.deepEqual(upd.events, [{ type: 'updated', fingerprint: FP_ALPHA, date: '2026-12-18', level: 'P0' }])
})

test('孤儿候选清理：条目已存在时删候选（event ledger-dropped）；cancelled run 不计数但清理照样做', () => {
  const managed = entryOf({
    text: composePromotedText('托管规则', metaOf()),
    source: PROMOTE_SOURCE,
    level: 'P0',
  })
  const ledger: PromoteLedgerV1 = {
    v: 1,
    candidates: [
      {
        fingerprint: FP_ALPHA,
        command: 'pnpm test',
        errorClass: 'test-failed',
        testName: 'alpha',
        dates: ['2026-12-14', '2026-12-15', '2026-12-16'],
        lastRunId: 'rx',
        lastTaskId: 'tx',
      },
      {
        fingerprint: 'fedcba9876543210',
        command: 'pnpm lint',
        errorClass: 'exit-nonzero',
        dates: ['2026-12-10'],
        lastRunId: 'ry',
        lastTaskId: 'ty',
      },
    ],
  }
  const cancelledRun: RunObservationInput = {
    runId: 'rc',
    status: 'cancelled',
    finishedAt: D17,
    tasks: [failTask('t1'), passTask('t2', 'pnpm test')],
  }
  const res = transitionPromote({
    entries: [managed],
    ledgerText: serializePromoteLedger(ledger),
    run: cancelledRun,
    now: D17,
  })
  assert.equal(res.entriesChanged, false)
  assert.deepEqual(res.entries, [managed])
  assert.equal(res.ledgerChanged, true)
  assert.deepEqual(res.ledger.candidates.map((c) => c.fingerprint), ['fedcba9876543210'])
  assert.deepEqual(res.events, [{ type: 'ledger-dropped', fingerprint: FP_ALPHA, date: '2026-12-17' }])

  // 取消的 run 即使任务带失败证据也不新增候选
  const freshCancel = transitionPromote({
    entries: [],
    ledgerText: null,
    run: { runId: 'rc2', status: 'cancelled', finishedAt: D17, tasks: [failTask('t1')] },
    now: D17,
  })
  assert.deepEqual(freshCancel.ledger.candidates, [])
  assert.equal(freshCancel.ledgerChanged, false)
  assert.equal(freshCancel.entriesChanged, false)
  assert.deepEqual(freshCancel.events, [])

  // 非终态（dispatching）同理
  const running = transitionPromote({
    entries: [],
    ledgerText: null,
    run: { runId: 'rr', status: 'dispatching', tasks: [failTask('t1'), passTask('t2')] },
    now: D17,
  })
  assert.deepEqual(running.ledger.candidates, [])
  assert.equal(running.entriesChanged, false)
})

test('托管判定：手写 / 非系统晋升来源 / 作废区 / public / 非 canonical / 错文件一律不动', () => {
  const goodMeta = metaOf()
  const goodText = composePromotedText('规则', goodMeta)
  const handwritten = entryOf({ text: '手写 P0 规则', source: '队长', level: 'P0' })
  const sysWithTail = entryOf({ text: goodText, source: '系统', level: 'P0' })
  const publicTail = entryOf({ text: goodText, track: 'public', level: 'P0', source: PROMOTE_SOURCE })
  const supersededTail = entryOf({ text: goodText, superseded: true, source: PROMOTE_SOURCE })
  const nonCanonical = entryOf({ text: goodText, canonical: false, source: PROMOTE_SOURCE })
  const wrongFile = entryOf({
    text: goodText,
    file: 'conventions.md',
    topic: 'conventions',
    source: PROMOTE_SOURCE,
  })
  const truncatedTail = entryOf({ text: `规则 ${encodePromoteTail(goodMeta).slice(0, -1)}`, source: PROMOTE_SOURCE })
  const all = [handwritten, sysWithTail, publicTail, supersededTail, nonCanonical, wrongFile, truncatedTail]
  for (const entry of all) {
    assert.equal(promoteMetaOf(entry), null, `不应识别为托管：${entry.file}/${entry.source}/${entry.track}`)
    assert.equal(isManagedPromotedEntry(entry), false)
  }
  assert.ok(promoteMetaOf(entryOf({ text: goodText, source: PROMOTE_SOURCE })) !== null)

  const snapshot = JSON.stringify(all)
  // 即便失败指纹与尾注里的 fp 完全一致、日期跨 3 天，也不得改动任何非托管条目
  let entries: ParsedEntry[] = all
  let ledgerText: string | null = null
  for (const [runId, finishedAt] of [
    ['r1', D14],
    ['r2', D15],
    ['r3', D16],
  ] as const) {
    const res = transitionPromote({ entries, ledgerText, run: runAt(runId, finishedAt, [failTask('t1')]), now: finishedAt })
    entries = res.entries
    ledgerText = serializePromoteLedger(res.ledger)
    // 非托管条目原样保留（引用与内容都不变）
    for (let index = 0; index < all.length; index += 1) {
      assert.deepEqual(entries[index], all[index])
    }
  }
  assert.equal(JSON.stringify(all), snapshot)
  // 3 天后只追加了 1 条新的托管条目，原 7 条均在
  assert.equal(entries.length, all.length + 1)
  assert.equal(entries[entries.length - 1]!.source, PROMOTE_SOURCE)
  assert.ok(isManagedPromotedEntry(entries[entries.length - 1]!))
})

test('配额满（40 条全是 P0）：第 3 天 quota-deferred——不写入、不删候选；腾出位置后下一日期晋升', () => {
  const full: ParsedEntry[] = Array.from({ length: 40 }, (_, index) =>
    entryOf({ text: `手写 P0 规则 ${index}`, level: 'P0', lineIndex: index, at: D14 + index }),
  )
  const t1 = transitionPromote({ entries: full, ledgerText: null, run: runAt('r1', D14, [failTask('t1')]), now: D14 })
  const t2 = transitionPromote({
    entries: t1.entries,
    ledgerText: serializePromoteLedger(t1.ledger),
    run: runAt('r2', D15, [failTask('t2')]),
    now: D15,
  })
  const t3 = transitionPromote({
    entries: t2.entries,
    ledgerText: serializePromoteLedger(t2.ledger),
    run: runAt('r3', D16, [failTask('t3')]),
    now: D16,
  })
  assert.equal(t3.entriesChanged, false)
  assert.equal(t3.entries.length, 40)
  assert.deepEqual(t3.entries, full)
  assert.equal(t3.ledger.candidates.length, 1)
  assert.deepEqual(t3.ledger.candidates[0]!.dates, ['2026-12-14', '2026-12-15', '2026-12-16'])
  assert.equal(t3.ledgerChanged, true)
  assert.deepEqual(t3.events, [{ type: 'quota-deferred', fingerprint: FP_ALPHA, date: '2026-12-16' }])

  // 同输入重放 quota-deferred：无变化、无事件（幂等）
  const replay = transitionPromote({
    entries: t3.entries,
    ledgerText: serializePromoteLedger(t3.ledger),
    run: runAt('r3', D16, [failTask('t3')]),
    now: D16,
  })
  assert.equal(replay.entriesChanged, false)
  assert.equal(replay.ledgerChanged, false)
  assert.deepEqual(replay.events, [])

  // 腾出一条 P0 的位置：下一个日期再次命中 → 晋升
  const freed = full.slice(1)
  const t4 = transitionPromote({
    entries: freed,
    ledgerText: serializePromoteLedger(t3.ledger),
    run: runAt('r4', D17, [failTask('t4')]),
    now: D17,
  })
  assert.equal(t4.entriesChanged, true)
  assert.equal(t4.ledgerChanged, true)
  assert.equal(t4.entries.length, 40)
  assert.deepEqual(t4.ledger.candidates, [])
  assert.deepEqual(t4.events, [{ type: 'promoted', fingerprint: FP_ALPHA, date: '2026-12-17', level: 'P0' }])
  const created = t4.entries.find((entry) => entry.source === PROMOTE_SOURCE)
  assert.ok(created)
  assert.equal(created.level, 'P0')
  assert.equal(created.topic, 'pitfalls')
  const meta = decodePromoteTail(created.text)!.meta
  assert.deepEqual(meta.seen, ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
  assert.equal(meta.seenCount, 4)
})

test('maxPerFile 覆盖：1 条 P0 + maxPerFile=1 → quota-deferred；放到 2 后下一日期晋升', () => {
  const p0 = entryOf({ text: '手写 P0', level: 'P0' })
  const t1 = transitionPromote({ entries: [p0], ledgerText: null, run: runAt('r1', D14, [failTask('t1')]), now: D14, maxPerFile: 1 })
  const t2 = transitionPromote({
    entries: t1.entries,
    ledgerText: serializePromoteLedger(t1.ledger),
    run: runAt('r2', D15, [failTask('t2')]),
    now: D15,
    maxPerFile: 1,
  })
  const t3 = transitionPromote({
    entries: t2.entries,
    ledgerText: serializePromoteLedger(t2.ledger),
    run: runAt('r3', D16, [failTask('t3')]),
    now: D16,
    maxPerFile: 1,
  })
  assert.equal(t3.entriesChanged, false)
  assert.deepEqual(t3.entries, [p0])
  assert.deepEqual(t3.events, [{ type: 'quota-deferred', fingerprint: FP_ALPHA, date: '2026-12-16' }])
  assert.equal(t3.ledger.candidates.length, 1)

  const t4 = transitionPromote({
    entries: t3.entries,
    ledgerText: serializePromoteLedger(t3.ledger),
    run: runAt('r4', D17, [failTask('t4')]),
    now: D17,
    maxPerFile: 2,
  })
  assert.equal(t4.entriesChanged, true)
  assert.equal(t4.entries.length, 2)
  assert.deepEqual(t4.ledger.candidates, [])
  assert.deepEqual(t4.events, [{ type: 'promoted', fingerprint: FP_ALPHA, date: '2026-12-17', level: 'P0' }])
})

test('配额：非 P0（P2）可被淘汰以容纳晋升 P0（applyMemoryMutation 语义不变）', () => {
  const p2 = entryOf({ text: '旧 P2 规则', level: 'P2', source: '队长', at: D14 })
  const t1 = transitionPromote({ entries: [p2], ledgerText: null, run: runAt('r1', D14, [failTask('t1')]), now: D14, maxPerFile: 1 })
  const t2 = transitionPromote({
    entries: t1.entries,
    ledgerText: serializePromoteLedger(t1.ledger),
    run: runAt('r2', D15, [failTask('t2')]),
    now: D15,
    maxPerFile: 1,
  })
  const t3 = transitionPromote({
    entries: t2.entries,
    ledgerText: serializePromoteLedger(t2.ledger),
    run: runAt('r3', D16, [failTask('t3')]),
    now: D16,
    maxPerFile: 1,
  })
  assert.equal(t3.entriesChanged, true)
  assert.equal(t3.entries.length, 1)
  assert.equal(t3.entries[0]!.level, 'P0')
  assert.equal(t3.entries[0]!.source, PROMOTE_SOURCE)
  assert.equal(t3.entries.some((entry) => entry.text === '旧 P2 规则'), false)
  assert.deepEqual(t3.events, [{ type: 'promoted', fingerprint: FP_ALPHA, date: '2026-12-16', level: 'P0' }])
})

test('P3 配对回归：候选写 regression；托管条目写 regression + 重写尾注/hash + 事件 regression-paired', () => {
  // 候选路径：D15 绿色同命令 → 候选 regression；不同命令不配对；归一后同命令才配对
  const a = transitionPromote({ entries: [], ledgerText: null, run: runAt('r1', D14, [failTask('t1')]), now: D14 })
  const other = transitionPromote({
    entries: a.entries,
    ledgerText: serializePromoteLedger(a.ledger),
    run: runAt('r2', D15, [passTask('t2', 'pnpm lint')]),
    now: D15,
  })
  assert.equal(other.entriesChanged, false)
  assert.equal(other.ledgerChanged, false)
  assert.equal(other.ledger.candidates[0]!.regression, undefined)
  assert.deepEqual(other.events, [])

  const b = transitionPromote({
    entries: a.entries,
    ledgerText: serializePromoteLedger(a.ledger),
    run: runAt('r3', D15, [passTask('t3', 'cd /abs/path && pnpm run test')]),
    now: D15,
  })
  assert.equal(b.entriesChanged, false)
  assert.equal(b.ledgerChanged, true)
  assert.equal(b.ledger.candidates[0]!.regression, 'pnpm test')
  assert.deepEqual(b.events, [])
  // 重放同一绿色 run：候选已配对 → 不变
  const b2 = transitionPromote({
    entries: b.entries,
    ledgerText: serializePromoteLedger(b.ledger),
    run: runAt('r3', D15, [passTask('t3', 'cd /abs/path && pnpm run test')]),
    now: D15,
  })
  assert.equal(b2.ledgerChanged, false)
  assert.deepEqual(b2.events, [])

  // 同一天（D15）再来一次失败：候选日期 2 个、regression 保留
  const fail2 = transitionPromote({
    entries: b.entries,
    ledgerText: serializePromoteLedger(b.ledger),
    run: runAt('r3b', D15, [failTask('t3b')]),
    now: D15 + 60_000,
  })
  assert.deepEqual(fail2.ledger.candidates[0]!.dates, ['2026-12-14', '2026-12-15'])
  assert.equal(fail2.ledger.candidates[0]!.regression, 'pnpm test')

  // 之后第 3 天晋升 → 尾注归=pnpm test（锁定不回收）
  const c = transitionPromote({
    entries: fail2.entries,
    ledgerText: serializePromoteLedger(fail2.ledger),
    run: runAt('r4', D16, [failTask('t4')]),
    now: D16,
  })
  assert.equal(c.entries.length, 1)
  assert.equal(decodePromoteTail(c.entries[0]!.text)!.meta.regression, 'pnpm test')

  // 已带 regression 的托管条目：同命令绿色不重复改写
  const alreadyPaired = transitionPromote({
    entries: c.entries,
    ledgerText: serializePromoteLedger(c.ledger),
    run: runAt('rg0', D17, [passTask('t9', 'cd /x && pnpm run test')]),
    now: D17,
  })
  assert.equal(alreadyPaired.entriesChanged, false)
  assert.equal(alreadyPaired.ledgerChanged, false)
  assert.deepEqual(alreadyPaired.events, [])

  // 托管条目路径：无 regression 的托管条目 + D17 绿色同命令 → 写 regression、revisions+1、hash 重算、事件 regression-paired
  const fresh = entryOf({ text: composePromotedText('无配对规则', metaOf()), source: PROMOTE_SOURCE, at: D14, revisions: 1 })
  const paired = transitionPromote({
    entries: [fresh],
    ledgerText: null,
    run: runAt('rg', D17, [passTask('t9', 'cd /x && pnpm run test')]),
    now: D17,
  })
  assert.equal(paired.entriesChanged, true)
  assert.equal(paired.ledgerChanged, false)
  assert.equal(paired.entries.length, 1)
  const after = paired.entries[0]!
  assert.equal(after.revisions, fresh.revisions + 1)
  assert.equal(after.at, fresh.at)
  assert.equal(after.source, fresh.source)
  assert.equal(after.level, fresh.level)
  assert.equal(after.hash, entryHash(after.text))
  assert.notEqual(after.hash, fresh.hash)
  assert.equal(decodePromoteTail(after.text)!.rule, '无配对规则')
  assert.equal(decodePromoteTail(after.text)!.meta.regression, 'pnpm test')
  assert.deepEqual(paired.events, [{ type: 'regression-paired', fingerprint: FP_ALPHA, date: '2026-12-17' }])

  // 已配对：再次绿色不重复改写
  const pairedAgain = transitionPromote({
    entries: paired.entries,
    ledgerText: null,
    run: runAt('rg', D17, [passTask('t9', 'cd /x && pnpm run test')]),
    now: D17,
  })
  assert.equal(pairedAgain.entriesChanged, false)
  assert.equal(pairedAgain.ledgerChanged, false)
  assert.deepEqual(pairedAgain.events, [])

  // 不同命令的绿色不动托管条目
  const unrelated = transitionPromote({
    entries: [fresh],
    ledgerText: null,
    run: runAt('rq', D17, [passTask('t9', 'pnpm lint')]),
    now: D17,
  })
  assert.equal(unrelated.entriesChanged, false)
  assert.equal(unrelated.ledgerChanged, false)
  assert.deepEqual(unrelated.events, [])
  assert.deepEqual(unrelated.entries, [fresh])
})

test('同一 run 同时有失败与同命令绿色：候选/晋升即带 regression，重放保持幂等', () => {
  const day1Run = runAt('r1', D14, [failTask('t1'), passTask('t2', 'cd /x && pnpm run test')])
  const day1 = transitionPromote({ entries: [], ledgerText: null, run: day1Run, now: D14 })
  assert.equal(day1.ledger.candidates[0]!.regression, 'pnpm test')
  // 重放第 1 天：不变
  const day1Replay = transitionPromote({
    entries: day1.entries,
    ledgerText: serializePromoteLedger(day1.ledger),
    run: day1Run,
    now: D14,
  })
  assert.equal(day1Replay.ledgerChanged, false)
  assert.equal(day1Replay.entriesChanged, false)
  assert.deepEqual(day1Replay.events, [])

  const day2 = transitionPromote({
    entries: day1.entries,
    ledgerText: serializePromoteLedger(day1.ledger),
    run: runAt('r2', D15, [failTask('t2')]),
    now: D15,
  })
  const day3Run = runAt('r3', D16, [failTask('t3'), passTask('t4', 'pnpm test')])
  const day3 = transitionPromote({
    entries: day2.entries,
    ledgerText: serializePromoteLedger(day2.ledger),
    run: day3Run,
    now: D16,
  })
  assert.equal(day3.entriesChanged, true)
  assert.equal(decodePromoteTail(day3.entries[0]!.text)!.meta.regression, 'pnpm test')
  // 重放晋升当天（含绿色同命令）：不能因为步骤 ③ 晚于步骤 ② 而多改一次
  const day3Replay = transitionPromote({
    entries: day3.entries,
    ledgerText: serializePromoteLedger(day3.ledger),
    run: day3Run,
    now: D16,
  })
  assert.equal(day3Replay.entriesChanged, false)
  assert.equal(day3Replay.ledgerChanged, false)
  assert.deepEqual(day3Replay.events, [])
  assert.deepEqual(day3Replay.entries, day3.entries)
})

test('非法入参不抛：transitionPromote(undefined/{}) 返回空；坏 run 不计数；入参 entries 不被修改', () => {
  const bare = transitionPromote(undefined as never)
  assert.deepEqual(bare.entries, [])
  assert.deepEqual(bare.ledger, emptyLedger())
  assert.equal(bare.entriesChanged, false)
  assert.equal(bare.ledgerChanged, false)
  assert.deepEqual(bare.events, [])

  const emptyObj = transitionPromote({} as never)
  assert.deepEqual(emptyObj.events, [])
  assert.equal(emptyObj.entriesChanged, false)
  assert.equal(emptyObj.ledgerChanged, false)

  // 缺 runId
  const badRun = transitionPromote({
    entries: [],
    ledgerText: null,
    run: { runId: '', status: 'terminated', finishedAt: D14, tasks: [failTask()] },
    now: D14,
  })
  assert.equal(badRun.ledgerChanged, false)
  assert.deepEqual(badRun.ledger.candidates, [])
  assert.equal(badRun.entriesChanged, false)
  assert.deepEqual(badRun.events, [])

  // evidence 缺 exitCode
  const badEvidence = transitionPromote({
    entries: [],
    ledgerText: null,
    run: {
      runId: 'r',
      status: 'terminated',
      finishedAt: D14,
      tasks: [{ id: 't', status: 'failed', evidence: { command: 'pnpm test', tail: 'not ok 1 - alpha' } as never }],
    },
    now: D14,
  })
  assert.equal(badEvidence.ledgerChanged, false)
  assert.deepEqual(badEvidence.ledger.candidates, [])
  assert.equal(badEvidence.entriesChanged, false)
  assert.ok(Number.isFinite(badEvidence.ledger.v))

  // 入参 entries 不被修改（晋升成功路径也不改）
  const p2 = entryOf({ text: '旧 P2 规则', level: 'P2' })
  const before = JSON.stringify([p2])
  let ledgerText: string | null = null
  let entries: ParsedEntry[] = [p2]
  for (const [runId, finishedAt] of [
    ['r1', D14],
    ['r2', D15],
    ['r3', D16],
  ] as const) {
    const res = transitionPromote({ entries, ledgerText, run: runAt(runId, finishedAt, [failTask()]), now: finishedAt, maxPerFile: 5 })
    assert.notEqual(res.entries, entries)
    entries = res.entries
    ledgerText = serializePromoteLedger(res.ledger)
  }
  assert.equal(JSON.stringify([p2]), before)
  assert.equal(entries.length, 2)

  // ledgerText 为 undefined 也按 null 处理
  const undefLedger = transitionPromote({
    entries: [],
    ledgerText: undefined as never,
    run: runAt('r1', D14, [failTask()]),
    now: D14,
  })
  assert.equal(undefLedger.ledger.candidates.length, 1)
  // now 非法也能跑（回落当前时刻）
  const badNow = transitionPromote({
    entries: [],
    ledgerText: null,
    run: { runId: 'rn', status: 'terminated', tasks: [failTask()] },
    now: Number.NaN,
  })
  assert.equal(badNow.ledger.candidates.length, 1)
  assert.equal(badNow.ledger.candidates[0]!.dates.length, 1)
})
