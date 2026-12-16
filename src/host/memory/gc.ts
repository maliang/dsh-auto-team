/**
 * r72 机制③ 约束回收纯逻辑（GC）：自动晋升 P0 规则在连续 N 天未复发、且未配对回归测试后
 * 原地降级为 P1（可逆、不删除、不 supersede、不占用/释放配额）。
 *
 * 依赖纪律：本文件只允许 import 纯模块 `./entries.ts` 与 `./promote.ts`
 * （二者均不 import 宿主 / bridge / adapters / node:fs）——它是 `node --test` 直接跑的纯模块。
 * 契约见 docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md §6。
 *
 * 安全默认：手写 / 非晋升来源 / 无尾注 / 坏尾注 / 非 canonical / 已 superseded / 非 active /
 * 已配对回归测试 / 日期非法 / 参数非法 → 一律不动，任何年龄都不动。所有导出函数从不抛。
 */

import { entryHash, type ParsedEntry } from './entries.ts'
import {
  composePromotedText,
  dayDiff,
  isValidPromoteDate,
  localDateOf,
  promoteMetaOf,
  type PromoteMeta,
} from './promote.ts'

/* ─────────────────────────────── 常量与类型 ─────────────────────────────── */

/** 连续未复发天数阈值：最近见到日期与今天（宿主本地日期）的日历天数差 >= 该值才回收。 */
export const GC_IDLE_DAYS = 30

export interface GcReclaimed {
  fingerprint: string
  file: string
  from: 'P0'
  to: 'P1'
  date: string
}

export interface GcResult {
  entries: ParsedEntry[]
  changed: boolean
  reclaimed: GcReclaimed[]
}

export { dayDiff }

/* ─────────────────────────────── 到期判定 ─────────────────────────────── */

/**
 * 纯判定：该托管 meta 在时间 `at` 是否已到期可回收。
 * 任一条件不满足（非 active / 已配对回归 / seen 为空或含非法日期 / at 或 idleDays 非法）→ false。
 * 不读系统时钟：`at` 非法时不回落 Date.now()，避免不可判定时误回收。
 */
export function gcDueAt(meta: PromoteMeta, at: number, idleDays: number = GC_IDLE_DAYS): boolean {
  if (!meta || typeof meta !== 'object') return false
  if (meta.state !== 'active') return false
  // 有配对回归测试 → 永不自动回收（只能人工处理）。
  if (meta.regression !== undefined) return false
  if (typeof idleDays !== 'number' || !Number.isFinite(idleDays) || idleDays < 0) return false
  if (typeof at !== 'number' || !Number.isFinite(at)) return false
  const seen = meta.seen
  if (!Array.isArray(seen) || seen.length === 0) return false
  // 任何日期不可判定 → 不动；取最新日期（正常尾注是升序，取 max 对乱序同样安全）。
  let latest = ''
  for (const raw of seen) {
    if (typeof raw !== 'string' || !isValidPromoteDate(raw)) return false
    if (latest === '' || raw > latest) latest = raw
  }
  const diff = dayDiff(latest, localDateOf(at))
  return Number.isFinite(diff) && diff >= idleDays
}

/* ─────────────────────────────── 批量回收 ─────────────────────────────── */

/**
 * 扫描条目列表，把到期的自动晋升 P0 原地降级为 P1 并写入 `态=reclaimed / 收=<today>` 尾注。
 * - 不修改入参数组或入参条目（返回新数组，仅被回收条目为新对象）；
 * - 不增删条目、不改顺序、不 supersede；
 * - 幂等：已降级的条目不再满足候选条件，重复执行 `changed:false` 且输出不变；
 * - 从不抛：entries 非数组 / opts 非法 → 原样（或空数组）返回、`changed:false`。
 */
export function reclaimDue(
  entries: readonly ParsedEntry[],
  opts: { at: number; idleDays?: number },
): GcResult {
  if (!Array.isArray(entries)) return { entries: [], changed: false, reclaimed: [] }
  const at = opts && typeof opts === 'object' ? opts.at : Number.NaN
  const idleDays = opts && typeof opts === 'object' && opts.idleDays !== undefined ? opts.idleDays : GC_IDLE_DAYS
  const out = entries.slice()
  const reclaimed: GcReclaimed[] = []
  for (let index = 0; index < out.length; index += 1) {
    const entry = out[index]
    if (!entry || typeof entry !== 'object') continue
    if (entry.level !== 'P0') continue
    // 托管谓词（晋升 / GC 共用）：项目轨 pitfalls、canonical、未 superseded、来源=系统/晋升、尾注可解析。
    const managed = promoteMetaOf(entry)
    if (!managed) continue
    if (!gcDueAt(managed.meta, at, idleDays)) continue
    const date = localDateOf(at)
    const nextMeta: PromoteMeta = {
      ...managed.meta,
      state: 'reclaimed',
      reclaimedAt: date,
    }
    const text = composePromotedText(managed.rule, nextMeta)
    const revisions =
      (typeof entry.revisions === 'number' && Number.isFinite(entry.revisions) ? entry.revisions : 0) + 1
    out[index] = {
      ...entry,
      level: 'P1',
      text,
      hash: entryHash(text),
      revisions,
    }
    reclaimed.push({
      fingerprint: nextMeta.fingerprint,
      file: entry.file,
      from: 'P0',
      to: 'P1',
      date,
    })
  }
  return { entries: out, changed: reclaimed.length > 0, reclaimed }
}
