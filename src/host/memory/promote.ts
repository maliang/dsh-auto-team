/**
 * r72 机制① 三振晋升纯逻辑：失败指纹归一 / 尾注 grammar 编解码 / 单次终态迁移。
 *
 * 依赖纪律：本文件只允许 import `node:crypto`、`../../shared/types.ts`、`./entries.ts`（纯）。
 * 禁止 import 宿主 / bridge / adapters / node:fs —— 它是 `node --test` 直接跑的纯模块。
 * 契约见 docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md §4。
 *
 * 边界口径：所有导出函数对坏输入返回空值/空账本/空观察，**从不抛**。
 */

import { createHash } from 'node:crypto'

import { applyMemoryMutation, entryHash, type ParsedEntry } from './entries.ts'
import type { PlanStatus, TaskStatus } from '../../shared/types.ts'

/* ─────────────────────────────── 常量 ─────────────────────────────── */

export const PROMOTE_THRESHOLD_DAYS = 3
/** 合法的条目来源串（entries.ts 的 SOURCE_RE 允许 `a/b`；entries.ts 零改动）。 */
export const PROMOTE_SOURCE = '系统/晋升'
export const PROMOTE_LEDGER_FILE = '.promote-ledger.json'
export const PROMOTE_LEDGER_VERSION = 1
export const PROMOTE_TAIL_MAX_CHARS = 280
/** 500（MEMORY_ENTRY_TEXT_MAX） - 280（尾注上限） - 1（规则与尾注之间的空格）。 */
export const PROMOTE_RULE_MAX_CHARS = 219

const GATE_COMMAND_MAX_CHARS = 200
const TEST_NAME_MAX_CHARS = 120
const PROMOTE_DEFAULT_MAX_PER_FILE = 40
const META_SEEN_MAX = 4

/** TAP / spec 报告里不代表具体用例的汇总词。 */
const SUMMARY_TEST_NAMES = new Set(['tests', 'pass', 'fail', 'canceled', 'skipped', 'todo', 'duration_ms'])

const TAP_FAIL_RE = /^not ok \d+ - (.+?)(?:\s+#\s+\w+)?$/m
const SPEC_FAIL_RE = /^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s?m?s\))?$/m

/* ─────────────────────────────── 类型 ─────────────────────────────── */

export interface FailureSignal {
  fingerprint: string
  command: string
  errorClass: string
  testName?: string
  /** 产生该失败证据的任务 id（`runObservationOf` 填充；用于尾注的「证=runId/taskId」）。 */
  taskId?: string
}

export interface PromoteCandidate {
  fingerprint: string
  command: string
  errorClass: string
  testName?: string
  dates: string[]
  lastRunId: string
  lastTaskId: string
  regression?: string
}

export interface PromoteLedgerV1 {
  v: 1
  candidates: PromoteCandidate[]
}

export interface PromoteMeta {
  fingerprint: string
  errorClass: string
  testName?: string
  /** 最近 ≤4 个不同本地日期，升序。 */
  seen: string[]
  /** 历史不同日期总数。 */
  seenCount: number
  runId: string
  taskId: string
  command: string
  regression?: string
  state: 'active' | 'reclaimed'
  reclaimedAt?: string
}

export interface PromoteEvent {
  // ledger-dropped = 孤儿候选被删（条目已存在或上轮写了一半）；candidate = 候选写入/更新
  type: 'candidate' | 'promoted' | 'quota-deferred' | 'updated' | 'revived' | 'regression-paired' | 'ledger-dropped'
  fingerprint: string
  date?: string
  level?: 'P0' | 'P1'
}

export interface PromoteTransition {
  entries: ParsedEntry[]
  ledger: PromoteLedgerV1
  entriesChanged: boolean
  ledgerChanged: boolean
  events: PromoteEvent[]
}

/** 门禁证据的结构子集（`GateEvidence` 可直接赋值）。 */
export interface EvidenceSubset {
  command: string
  exitCode: number | null
  tail: string
}

export interface RunObservationInput {
  runId: string
  status: PlanStatus
  finishedAt?: number
  tasks: readonly { id: string; status: TaskStatus; evidence?: EvidenceSubset }[]
}

export interface RunObservation {
  runId: string
  date: string | null
  failures: FailureSignal[]
  greens: string[]
}

/* ─────────────────────────────── 小工具 ─────────────────────────────── */

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 严格 `YYYY-MM-DD` 且是真实存在的日历日（拒 2026-02-30 / 2026-13-01）。 */
export function isValidPromoteDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const parts = value.split('-').map(Number)
  const year = parts[0] as number
  const month = parts[1] as number
  const day = parts[2] as number
  const utc = new Date(Date.UTC(year, month - 1, day))
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
}

/** 两个 `YYYY-MM-DD` 的日历天数差（UTC 解析，DST 安全）；非法日期返回 NaN。 */
export function dayDiff(fromDate: string, toDate: string): number {
  if (!isValidPromoteDate(fromDate) || !isValidPromoteDate(toDate)) return Number.NaN
  const toUtc = (value: string): number => {
    const parts = value.split('-').map(Number)
    return Date.UTC(parts[0] as number, (parts[1] as number) - 1, parts[2] as number)
  }
  return Math.round((toUtc(toDate) - toUtc(fromDate)) / 86_400_000)
}

/** 宿主本地时区 `YYYY-MM-DD`；非法时间回落到当前时刻。 */
export function localDateOf(at: number): string {
  const date = new Date(Number.isFinite(at) ? at : Date.now())
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 去换行、把尾注分隔符 `｜` `〕` `〔` 换成空格、折叠空白、trim。 */
function cleanField(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[｜〕〔]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 清洗 + 硬截断到 `max` 字符（不追加省略号）。 */
function clipField(raw: unknown, max: number): string {
  const clean = cleanField(raw)
  return clean.length > max ? clean.slice(0, max) : clean
}

/** 合法日期去重升序；`maxTail` 给定则只保留最近的 maxTail 个。 */
function cleanDates(raw: unknown, maxTail?: number): string[] {
  if (!Array.isArray(raw)) return []
  const unique = new Set<string>()
  for (const item of raw) {
    if (typeof item === 'string') {
      const value = item.trim()
      if (isValidPromoteDate(value)) unique.add(value)
    }
  }
  const sorted = [...unique].sort()
  return maxTail !== undefined && sorted.length > maxTail ? sorted.slice(-maxTail) : sorted
}

/* ─────────────────────────────── 失败指纹（§4.2） ─────────────────────────────── */

/**
 * 门禁命令归一（按序）：
 * 1. NFKC + trim；2. 去行首 `cd … &&` 前缀；3. `pnpm run <script>` → `pnpm <script>`；
 * 4. 折叠空白、trim、去末尾 `;` / `&&`；5. 硬截 200 字符（不追加 `…` 标记）。
 */
export function normalizeGateCommand(raw: string): string {
  let out = String(raw ?? '').normalize('NFKC').trim()
  if (out === '') return ''
  out = out.replace(/^(?:cd\s+[^&|;]+?&&\s*)+/, '')
  out = out.replace(/\bpnpm\s+run\s+([^\s;&|]+)/g, 'pnpm $1')
  out = out.replace(/\s+/g, ' ').trim()
  for (;;) {
    const next = out.replace(/(?:&&|;)\s*$/, '').trim()
    if (next === out) break
    out = next
  }
  if (out.length > GATE_COMMAND_MAX_CHARS) out = out.slice(0, GATE_COMMAND_MAX_CHARS).trimEnd()
  return out
}

function pickTestName(tail: string): string | undefined {
  const pick = (pattern: RegExp): string | undefined => {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
    for (const match of tail.matchAll(global)) {
      const name = (match[1] ?? '').trim()
      if (name === '') continue
      if (SUMMARY_TEST_NAMES.has(name.toLowerCase())) continue
      return name.length > TEST_NAME_MAX_CHARS ? name.slice(0, TEST_NAME_MAX_CHARS) : name
    }
    return undefined
  }
  // 先 TAP 后 spec：同一份 tail 里 TAP 失败用例优先。
  return pick(TAP_FAIL_RE) ?? pick(SPEC_FAIL_RE)
}

/**
 * 归一失败信号：`exitCode === 0` → null；命令归一后为空 → null；
 * `exitCode` 既不是 0 数字也不是 null（缺字段/NaN）→ null（非法证据不算失败）。
 */
export function failureSignalOf(ev: { command: string; exitCode: number | null; tail: string }): FailureSignal | null {
  if (!ev || typeof ev !== 'object') return null
  const exitCode = ev.exitCode
  if (exitCode === 0) return null
  if (exitCode !== null && (typeof exitCode !== 'number' || !Number.isFinite(exitCode))) return null
  const command = normalizeGateCommand(typeof ev.command === 'string' ? ev.command : '')
  if (command === '') return null
  const tail = typeof ev.tail === 'string' ? ev.tail : ''
  const testName = pickTestName(tail)
  let errorClass: string
  if (testName !== undefined) errorClass = 'test-failed'
  else if (exitCode === null && /timed?\s?out|超时/i.test(tail)) errorClass = 'timeout'
  else if (exitCode === null) errorClass = 'signal'
  else if (/AssertionError|Assertion failed|expected .* received/i.test(tail)) errorClass = 'assertion'
  else if (/(TypeError|ReferenceError|SyntaxError|RangeError)\b/.test(tail)) errorClass = 'exception'
  else if (/ENOENT|command not found|No such file or directory/i.test(tail)) errorClass = 'env-missing'
  else if (/(?:^|\W)(?:FAIL|failed|error)(?:\W|$)/i.test(tail)) errorClass = 'command-failed'
  else errorClass = 'exit-nonzero'
  const signal: FailureSignal = { fingerprint: '', command, errorClass }
  if (testName !== undefined) signal.testName = testName
  signal.fingerprint = fingerprintOf(signal)
  return signal
}

/** sha256('r72:v1\n' + normalizedCommand + '\n' + errorClass + '\n' + (testName ?? '')).slice(0, 16)。 */
export function fingerprintOf(s: Pick<FailureSignal, 'command' | 'errorClass' | 'testName'>): string {
  const command = normalizeGateCommand(typeof s?.command === 'string' ? s.command : '')
  const errorClass = typeof s?.errorClass === 'string' ? s.errorClass : ''
  const testName = typeof s?.testName === 'string' ? s.testName : ''
  return createHash('sha256').update(`r72:v1\n${command}\n${errorClass}\n${testName}`).digest('hex').slice(0, 16)
}

/* ─────────────────────────────── 尾注 grammar（§4.3） ─────────────────────────────── */

const TAIL_PREFIX = '〔晋 '
const TAIL_KEYS = new Set(['fp', '类', '测', '见', '共', '证', '命令', '归', '态', '收'])

/**
 * 编码条目正文尾注：`〔晋 fp=…｜类=…｜[测=…｜]见=…｜共=N天｜证=runId/taskId｜命令=…｜归=…｜态=…｜收=…〕`。
 * 固定字段顺序；值清洗 + 逐字段截断；产出 ≤ 280 字符。
 */
export function encodePromoteTail(meta: PromoteMeta): string {
  const m: Partial<PromoteMeta> = meta && typeof meta === 'object' ? meta : {}
  const fingerprint = clipField(m.fingerprint, 16)
  const errorClass = clipField(m.errorClass, 16)
  const testName = clipField(m.testName, 32)
  const seen = cleanDates(m.seen, META_SEEN_MAX)
  const seenRaw = Number(m.seenCount)
  const seenCount = Math.max(
    seen.length,
    Number.isFinite(seenRaw) ? Math.min(Math.max(0, Math.floor(seenRaw)), 99_999) : seen.length,
  )
  const runId = clipField(m.runId, 16)
  const taskId = clipField(m.taskId, 12)
  const command = clipField(m.command, 48)
  const regression = clipField(m.regression, 32) || '无'
  const state = m.state === 'reclaimed' ? 'reclaimed' : 'active'
  const reclaimedRaw = typeof m.reclaimedAt === 'string' ? m.reclaimedAt.trim() : ''
  const reclaimedAt = state === 'reclaimed' && isValidPromoteDate(reclaimedRaw) ? reclaimedRaw : '-'
  const fields = [
    `fp=${fingerprint}`,
    `类=${errorClass}`,
    ...(testName === '' ? [] : [`测=${testName}`]),
    `见=${seen.join(',')}`,
    `共=${seenCount}天`,
    `证=${runId}/${taskId}`,
    `命令=${command}`,
    `归=${regression}`,
    `态=${state}`,
    `收=${reclaimedAt}`,
  ]
  const tail = `${TAIL_PREFIX}${fields.join('｜')}〕`
  // 理论上界 276 ≤ 280；兜底（不应触发）：保尾截断并修复闭合格，绝不产出截断尾注。
  if (tail.length > PROMOTE_TAIL_MAX_CHARS) {
    return `${tail.slice(0, PROMOTE_TAIL_MAX_CHARS - 1)}〕`
  }
  return tail
}

/**
 * 解析条目正文尾注：从右端反向找 `〔晋 `，必须以 `〕` 结尾，字段 key 全部可识别且无重复。
 * 任何不合法（旧条目、手写、被截断、缺字段、坏日期）都返回 null —— 调用方一律当未托管。
 */
export function decodePromoteTail(text: string): { rule: string; meta: PromoteMeta } | null {
  if (typeof text !== 'string') return null
  const trimmed = text.trimEnd()
  if (!trimmed.endsWith('〕')) return null
  const start = trimmed.lastIndexOf(TAIL_PREFIX)
  if (start < 0) return null
  const tail = trimmed.slice(start)
  if (tail.indexOf('〕') !== tail.length - 1) return null
  const inner = tail.slice(TAIL_PREFIX.length, -1)
  if (inner === '') return null
  const fields = new Map<string, string>()
  for (const part of inner.split('｜')) {
    const eq = part.indexOf('=')
    if (eq <= 0) return null
    const key = part.slice(0, eq)
    if (!TAIL_KEYS.has(key) || fields.has(key)) return null
    fields.set(key, part.slice(eq + 1))
  }
  for (const required of ['fp', '类', '见', '共', '证', '命令', '归', '态', '收']) {
    if (!fields.has(required)) return null
  }
  const fingerprint = fields.get('fp') ?? ''
  const errorClass = fields.get('类') ?? ''
  const command = fields.get('命令') ?? ''
  if (fingerprint === '' || errorClass === '' || command === '') return null
  const seen = cleanDates((fields.get('见') ?? '').split(','), META_SEEN_MAX)
  if (seen.length === 0) return null
  const countMatch = /^(\d{1,6})天$/.exec(fields.get('共') ?? '')
  if (!countMatch) return null
  const seenCount = Math.max(Number(countMatch[1]), seen.length)
  const evidence = fields.get('证') ?? ''
  const slash = evidence.indexOf('/')
  if (slash < 0) return null
  const runId = evidence.slice(0, slash)
  const taskId = evidence.slice(slash + 1)
  if (runId === '' || taskId === '') return null
  const stateRaw = fields.get('态') ?? ''
  if (stateRaw !== 'active' && stateRaw !== 'reclaimed') return null
  const state: PromoteMeta['state'] = stateRaw
  const reclaimedRaw = fields.get('收') ?? '-'
  if (reclaimedRaw !== '-' && !isValidPromoteDate(reclaimedRaw)) return null
  const regressionRaw = fields.get('归') ?? '无'
  const rule = trimmed.slice(0, start).trimEnd()
  const meta: PromoteMeta = {
    fingerprint,
    errorClass,
    seen,
    seenCount,
    runId,
    taskId,
    command,
    state,
  }
  const testName = fields.get('测')
  if (testName !== undefined && testName !== '') meta.testName = testName
  if (regressionRaw !== '' && regressionRaw !== '无') meta.regression = regressionRaw
  if (state === 'reclaimed' && reclaimedRaw !== '-') meta.reclaimedAt = reclaimedRaw
  return { rule, meta }
}

/** 由 meta 生成规则正文（≤ 219 字符模板；实际模板最坏 < 150 字符）。 */
export function promotedRuleOf(meta: PromoteMeta): string {
  const command = clipField(meta?.command, 48) || '-'
  const errorClass = clipField(meta?.errorClass, 16) || '-'
  const testName = clipField(meta?.testName, 32)
  const seenRaw = Number(meta?.seenCount)
  const fallbackDays = Array.isArray(meta?.seen) ? Math.max(1, cleanDates(meta.seen).length) : 1
  const days = Number.isFinite(seenRaw) && seenRaw >= 1 ? Math.floor(seenRaw) : fallbackDays
  const detail = testName === '' ? `类别 ${errorClass}` : `测「${testName}」· 类别 ${errorClass}`
  return `门禁 \`${command}\` 反复失败（${detail}），共 ${days} 天见。修前先复现根因，不得放宽验收命令。`
}

/**
 * 规则正文 + 尾注 = 条目 text。规则清洗（去换行、折叠空白）并截到 219 字符；
 * 规则为空时回落到模板。总能保证 `text.length <= 500`。
 */
export function composePromotedText(rule: string, meta: PromoteMeta): string {
  let body = typeof rule === 'string' ? rule.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() : ''
  if (body === '') body = promotedRuleOf(meta)
  if (body.length > PROMOTE_RULE_MAX_CHARS) body = body.slice(0, PROMOTE_RULE_MAX_CHARS)
  return `${body} ${encodePromoteTail(meta)}`
}

/* ─────────────────────────────── 托管判定（晋升 / GC 共用） ─────────────────────────────── */

/**
 * 托管 = 项目轨 pitfalls.md、canonical、未 superseded、source === 系统/晋升、尾注可解析。
 * 手写 / 非晋升来源 / 无尾注 / 坏尾注 / 作废区 / 非 canonical 旧条目 → null（一律不动）。
 */
export function promoteMetaOf(entry: ParsedEntry): { rule: string; meta: PromoteMeta } | null {
  if (!entry || typeof entry !== 'object') return null
  if (entry.track !== 'project' || entry.file !== 'pitfalls.md') return null
  if (entry.canonical !== true) return null
  if (entry.superseded === true) return null
  if (entry.source !== PROMOTE_SOURCE) return null
  if (typeof entry.text !== 'string') return null
  return decodePromoteTail(entry.text)
}

export function isManagedPromotedEntry(entry: ParsedEntry): boolean {
  return promoteMetaOf(entry) !== null
}

/* ─────────────────────────────── 账本（§4.1 / §4.4.5） ─────────────────────────────── */

export function emptyLedger(): PromoteLedgerV1 {
  return { v: PROMOTE_LEDGER_VERSION, candidates: [] }
}

function candidateOf(raw: unknown): PromoteCandidate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const fingerprint = typeof r.fingerprint === 'string' ? r.fingerprint.trim() : ''
  if (fingerprint === '' || fingerprint.length > 64 || /\s/.test(fingerprint)) return null
  const command = clipField(r.command, GATE_COMMAND_MAX_CHARS)
  if (command === '') return null
  const errorClass = clipField(r.errorClass, 16)
  if (errorClass === '') return null
  const dates = cleanDates(r.dates)
  if (dates.length === 0) return null
  const candidate: PromoteCandidate = {
    fingerprint,
    command,
    errorClass,
    dates,
    lastRunId: clipField(r.lastRunId, 128),
    lastTaskId: clipField(r.lastTaskId, 128),
  }
  const testName = clipField(r.testName, TEST_NAME_MAX_CHARS)
  if (testName !== '') candidate.testName = testName
  const regression = clipField(r.regression, 200)
  if (regression !== '') candidate.regression = regression
  return candidate
}

/** 解析账本文本：坏 JSON / 未知 `v` / 非对象 → `emptyLedger()`；坏候选被丢弃；不抛。 */
export function parsePromoteLedger(text: string | null | undefined): PromoteLedgerV1 {
  let parsed: unknown
  try {
    parsed = JSON.parse(String(text ?? ''))
  } catch {
    return emptyLedger()
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyLedger()
  const obj = parsed as Record<string, unknown>
  if (obj.v !== PROMOTE_LEDGER_VERSION || !Array.isArray(obj.candidates)) return emptyLedger()
  const seen = new Set<string>()
  const candidates: PromoteCandidate[] = []
  for (const raw of obj.candidates) {
    const candidate = candidateOf(raw)
    if (!candidate || seen.has(candidate.fingerprint)) continue
    seen.add(candidate.fingerprint)
    candidates.push(candidate)
  }
  candidates.sort(compareFingerprint)
  return { v: PROMOTE_LEDGER_VERSION, candidates }
}

function compareFingerprint(a: { fingerprint: string }, b: { fingerprint: string }): number {
  return a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0
}

/** 稳定序列化：`v:1`、候选按 fingerprint 升序、dates 升序、字段顺序固定、末尾换行。 */
export function serializePromoteLedger(ledger: PromoteLedgerV1): string {
  const source = ledger && Array.isArray(ledger.candidates) ? ledger.candidates : []
  const seen = new Set<string>()
  const ordered: PromoteCandidate[] = []
  for (const raw of source) {
    const candidate = candidateOf(raw)
    if (!candidate || seen.has(candidate.fingerprint)) continue
    seen.add(candidate.fingerprint)
    ordered.push(candidate)
  }
  ordered.sort(compareFingerprint)
  const candidates = ordered.map((candidate) => {
    const out: Record<string, unknown> = {
      fingerprint: candidate.fingerprint,
      command: candidate.command,
      errorClass: candidate.errorClass,
    }
    if (candidate.testName !== undefined) out.testName = candidate.testName
    out.dates = candidate.dates
    out.lastRunId = candidate.lastRunId
    out.lastTaskId = candidate.lastTaskId
    if (candidate.regression !== undefined) out.regression = candidate.regression
    return out
  })
  return `${JSON.stringify({ v: PROMOTE_LEDGER_VERSION, candidates }, null, 2)}\n`
}

function cloneCandidate(candidate: PromoteCandidate): PromoteCandidate {
  const copy: PromoteCandidate = {
    fingerprint: candidate.fingerprint,
    command: candidate.command,
    errorClass: candidate.errorClass,
    dates: [...candidate.dates],
    lastRunId: candidate.lastRunId,
    lastTaskId: candidate.lastTaskId,
  }
  if (candidate.testName !== undefined) copy.testName = candidate.testName
  if (candidate.regression !== undefined) copy.regression = candidate.regression
  return copy
}

function sameCandidate(a: PromoteCandidate, b: PromoteCandidate): boolean {
  return (
    a.fingerprint === b.fingerprint &&
    a.command === b.command &&
    a.errorClass === b.errorClass &&
    (a.testName ?? '') === (b.testName ?? '') &&
    (a.regression ?? '') === (b.regression ?? '') &&
    a.lastRunId === b.lastRunId &&
    a.lastTaskId === b.lastTaskId &&
    a.dates.length === b.dates.length &&
    a.dates.every((date, index) => date === b.dates[index])
  )
}

/* ─────────────────────────────── 观察（§4.4.1） ─────────────────────────────── */

const EMPTY_OBSERVATION: RunObservation = { runId: '', date: null, failures: [], greens: [] }

/**
 * 终态 run 的窄观察：只有 `terminated` 才产出失败信号与绿色命令。
 * 失败信号按指纹在 run 内去重（同 run 多任务同指纹只记一次）；`cancelled`/`running` → 空。
 */
export function runObservationOf(run: RunObservationInput): RunObservation {
  if (!run || typeof run !== 'object') return { ...EMPTY_OBSERVATION, failures: [], greens: [] }
  const runId = typeof run.runId === 'string' ? run.runId.trim() : ''
  if (runId === '') return { ...EMPTY_OBSERVATION, failures: [], greens: [] }
  if (!Array.isArray(run.tasks) || run.tasks.length === 0) return { ...EMPTY_OBSERVATION, failures: [], greens: [] }
  const date = localDateOf(Number(run.finishedAt))
  if (run.status !== 'terminated') return { runId, date, failures: [], greens: [] }
  const failures: FailureSignal[] = []
  const greens: string[] = []
  const seenFp = new Set<string>()
  const seenGreen = new Set<string>()
  for (const task of run.tasks) {
    if (!task || typeof task !== 'object') continue
    const evidence = task.evidence
    if (!evidence || typeof evidence !== 'object') continue
    const exitCode = evidence.exitCode
    if (exitCode !== null && typeof exitCode !== 'number') continue
    if (typeof exitCode === 'number' && !Number.isFinite(exitCode)) continue
    const rawCommand = typeof evidence.command === 'string' ? evidence.command : ''
    if (exitCode === 0) {
      const green = normalizeGateCommand(rawCommand)
      if (green !== '' && !seenGreen.has(green)) {
        seenGreen.add(green)
        greens.push(green)
      }
      continue
    }
    const signal = failureSignalOf({
      command: rawCommand,
      exitCode,
      tail: typeof evidence.tail === 'string' ? evidence.tail : '',
    })
    if (!signal || seenFp.has(signal.fingerprint)) continue
    seenFp.add(signal.fingerprint)
    failures.push({ ...signal, taskId: typeof task.id === 'string' ? task.id : '' })
  }
  return { runId, date, failures, greens }
}

/* ─────────────────────────────── 单次终态迁移（§4.4） ─────────────────────────────── */

function mergeSeenIntoMeta(oldSeen: string[], oldCount: number, date: string): { seen: string[]; count: number } {
  const seen = cleanDates(oldSeen, META_SEEN_MAX)
  const count = Number.isFinite(oldCount) ? Math.max(Math.floor(oldCount), seen.length) : seen.length
  if (seen.includes(date)) return { seen, count }
  // 比窗口最旧日期还旧的「新」日期无法确认历史上是否已计过 —— 保守不增加 seenCount。
  const grew = seen.length === 0 || date > (seen[0] as string)
  const merged = [...seen, date].sort().slice(-META_SEEN_MAX)
  return { seen: merged, count: Math.max(grew ? count + 1 : count, merged.length) }
}

/**
 * 单次终态迁移（纯）：不改入参，按固定顺序执行
 * ① 观察 → ② 清孤儿候选 → ③ 配对回归 → ④ 失败信号（候选 / 晋升 / 配额延迟 / 原地更新 / 复活）。
 * 幂等：同一 run 重放时 entries / ledger 序列化不变，`entriesChanged === false && ledgerChanged === false`。
 */
export function transitionPromote(args: {
  entries: readonly ParsedEntry[]
  ledgerText: string | null
  run: RunObservationInput
  now: number
  maxPerFile?: number
}): PromoteTransition {
  const safe = args && typeof args === 'object' ? args : ({} as typeof args)
  const now = Number.isFinite(safe.now) ? safe.now : Date.now()
  let entries: ParsedEntry[] = Array.isArray(safe.entries) ? [...safe.entries] : []
  const parsedLedger = parsePromoteLedger(safe.ledgerText ?? null)
  const beforeLedger = serializePromoteLedger(parsedLedger)
  let candidates: PromoteCandidate[] = parsedLedger.candidates.map(cloneCandidate)
  let entriesChanged = false
  const events: PromoteEvent[] = []
  const obs = runObservationOf(safe.run)
  const maxPerFile =
    typeof safe.maxPerFile === 'number' && Number.isFinite(safe.maxPerFile) && safe.maxPerFile > 0
      ? Math.floor(safe.maxPerFile)
      : PROMOTE_DEFAULT_MAX_PER_FILE

  const managedAt = (index: number): { rule: string; meta: PromoteMeta } | null => promoteMetaOf(entries[index] as ParsedEntry)

  // ① 清孤儿候选：ledger 里有、但托管条目已经存在同指纹（上轮条目写成、ledger 没写成）→ 删候选。
  {
    const managedFp = new Set<string>()
    for (const entry of entries) {
      const decoded = promoteMetaOf(entry)
      if (decoded) managedFp.add(decoded.meta.fingerprint)
    }
    const kept: PromoteCandidate[] = []
    for (const candidate of candidates) {
      if (managedFp.has(candidate.fingerprint)) {
        const event: PromoteEvent = { type: 'ledger-dropped', fingerprint: candidate.fingerprint }
        if (obs.date !== null) event.date = obs.date
        events.push(event)
      } else {
        kept.push(candidate)
      }
    }
    candidates = kept
  }

  // ② 配对回归：成功命令 → 候选写 regression；托管条目 command 相同且未配对 → 写 regression（锁定不回收）。
  if (obs.date !== null) {
    for (const green of obs.greens) {
      for (const candidate of candidates) {
        if (candidate.command === green && candidate.regression === undefined) candidate.regression = green
      }
      for (let index = 0; index < entries.length; index += 1) {
        const decoded = managedAt(index)
        if (!decoded) continue
        if (decoded.meta.command !== green || decoded.meta.regression !== undefined) continue
        const nextMeta: PromoteMeta = { ...decoded.meta, regression: green }
        const nextText = composePromotedText(decoded.rule, nextMeta)
        const oldEntry = entries[index] as ParsedEntry
        if (nextText === oldEntry.text && entryHash(nextText) === oldEntry.hash) continue
        entries[index] = {
          ...oldEntry,
          text: nextText,
          hash: entryHash(nextText),
          revisions: oldEntry.revisions + 1,
        }
        entriesChanged = true
        events.push({ type: 'regression-paired', fingerprint: decoded.meta.fingerprint, date: obs.date })
      }
    }
  }

  // ③ 失败信号：每个指纹一次。
  if (obs.date !== null) {
    const date = obs.date
    for (const failure of obs.failures) {
      // 已有托管条目（任意 state）→ 原地更新 / 复活。
      let managedIndex = -1
      let managed: { rule: string; meta: PromoteMeta } | null = null
      for (let index = 0; index < entries.length; index += 1) {
        const decoded = managedAt(index)
        if (decoded && decoded.meta.fingerprint === failure.fingerprint) {
          managedIndex = index
          managed = decoded
          break
        }
      }
      if (managedIndex >= 0 && managed) {
        const oldEntry = entries[managedIndex] as ParsedEntry
        const oldMeta = managed.meta
        const merged = mergeSeenIntoMeta(oldMeta.seen, oldMeta.seenCount, date)
        const nextMeta: PromoteMeta = {
          fingerprint: oldMeta.fingerprint,
          errorClass: failure.errorClass,
          seen: merged.seen,
          seenCount: merged.count,
          runId: obs.runId,
          taskId: failure.taskId !== undefined && failure.taskId !== '' ? failure.taskId : oldMeta.taskId,
          command: failure.command,
          state: 'active',
        }
        const testName = failure.testName ?? oldMeta.testName
        if (testName !== undefined) nextMeta.testName = testName
        if (oldMeta.regression !== undefined) nextMeta.regression = oldMeta.regression
        const nextText = composePromotedText(managed.rule, nextMeta)
        const revived = oldMeta.state === 'reclaimed' || oldEntry.level !== 'P0'
        if (nextText === oldEntry.text && oldEntry.level === 'P0' && !revived) continue
        entries[managedIndex] = {
          ...oldEntry,
          level: 'P0',
          text: nextText,
          hash: entryHash(nextText),
          revisions: oldEntry.revisions + 1,
        }
        entriesChanged = true
        events.push({ type: revived ? 'revived' : 'updated', fingerprint: failure.fingerprint, date, level: 'P0' })
        continue
      }

      // 否则写 ledger 候选（已有候选则合并）。
      const existing = candidates.find((candidate) => candidate.fingerprint === failure.fingerprint)
      const dates = cleanDates([...(existing?.dates ?? []), date])
      const candidate: PromoteCandidate = {
        fingerprint: failure.fingerprint,
        command: failure.command,
        errorClass: failure.errorClass,
        dates,
        lastRunId: obs.runId,
        lastTaskId: failure.taskId !== undefined && failure.taskId !== '' ? failure.taskId : (existing?.lastTaskId ?? ''),
      }
      const testName = failure.testName ?? existing?.testName
      if (testName !== undefined) candidate.testName = testName
      if (existing?.regression !== undefined) candidate.regression = existing.regression
      // 同一 run 里该命令也有绿色证据 → 晋升 / 候选时即配对 regression（保证重放幂等）。
      if (obs.greens.includes(candidate.command)) candidate.regression = candidate.command

      const replaceCandidate = (): boolean => {
        const index = candidates.findIndex((item) => item.fingerprint === candidate.fingerprint)
        if (index < 0) {
          candidates.push(candidate)
          return true
        }
        if (sameCandidate(candidates[index] as PromoteCandidate, candidate)) return false
        candidates[index] = candidate
        return true
      }

      if (dates.length >= PROMOTE_THRESHOLD_DAYS) {
        const pairedRegression = candidate.regression
        const meta: PromoteMeta = {
          fingerprint: candidate.fingerprint,
          errorClass: candidate.errorClass,
          seen: dates.slice(-META_SEEN_MAX),
          seenCount: dates.length,
          runId: obs.runId,
          taskId: candidate.lastTaskId,
          command: candidate.command,
          state: 'active',
        }
        if (candidate.testName !== undefined) meta.testName = candidate.testName
        if (pairedRegression !== undefined) meta.regression = pairedRegression
        const draftText = composePromotedText(promotedRuleOf(meta), meta)
        const draftAt = Number.isFinite(safe.run?.finishedAt) ? (safe.run.finishedAt as number) : now
        const outcome = applyMemoryMutation(
          entries,
          {
            track: 'project',
            text: draftText,
            level: 'P0',
            topic: 'pitfalls',
            source: PROMOTE_SOURCE,
            at: draftAt,
          },
          { maxPerFile },
        )
        if (outcome.ok) {
          entries = outcome.entries
          candidates = candidates.filter((item) => item.fingerprint !== failure.fingerprint)
          entriesChanged = true
          events.push({ type: 'promoted', fingerprint: failure.fingerprint, date, level: 'P0' })
          continue
        }
        if (outcome.code === 'MEMORY_QUOTA_FULL') {
          // 不写入、不删候选、不抛；后续新日期再次尝试。
          const changed = replaceCandidate()
          if (changed) events.push({ type: 'quota-deferred', fingerprint: failure.fingerprint, date })
          continue
        }
        // 其余 ok:false（BAD_TEXT / BAD_TOPIC 等）→ 候选保留、无事件，留给下次命中重试。
        replaceCandidate()
        continue
      }

      const changed = replaceCandidate()
      if (changed) events.push({ type: 'candidate', fingerprint: failure.fingerprint, date })
    }
  }

  candidates.sort(compareFingerprint)
  const ledger: PromoteLedgerV1 = { v: PROMOTE_LEDGER_VERSION, candidates: candidates.map(cloneCandidate) }
  const afterLedger = serializePromoteLedger(ledger)
  return {
    entries,
    ledger,
    entriesChanged,
    ledgerChanged: afterLedger !== beforeLedger,
    events,
  }
}
