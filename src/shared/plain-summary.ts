/**
 * r71：任务「大白话总结」的唯一归一化与模板源（host / client 共用，纯函数，无宿主依赖）。
 *
 * 纪律：
 *  1. `normalizePlainSummary` 是唯一归一入口：trim、空白折叠为单空格、空串 → undefined、
 *     最长 160 字符（超出时截到 159 字符 + `…`，总数含省略号 ≤160）。
 *  2. `plainSummaryOf` 优先返回任务已有的 `plainSummary`（归一化后非空）；
 *     没有时只有终态（done / failed / cancelled / skipped / interrupted）给模板，非终态 → undefined。
 */
import type { TaskStatus } from './types.ts'

/** 总结的最大长度（含省略号）。 */
export const PLAIN_SUMMARY_MAX_LENGTH = 160

const ELLIPSIS = '…'

/**
 * 归一化任务大白话总结：trim、折叠空白为单空格、空串 → undefined、超长截断加省略号。
 */
export function normalizePlainSummary(text?: string): string | undefined {
  if (typeof text !== 'string') return undefined
  const collapsed = text.trim().replace(/\s+/g, ' ')
  if (collapsed.length === 0) return undefined
  if (collapsed.length <= PLAIN_SUMMARY_MAX_LENGTH) return collapsed
  // 留一个字符给省略号；切点若落在代理对中间，少切一个字符，避免产生孤立代理项。
  let cut = PLAIN_SUMMARY_MAX_LENGTH - ELLIPSIS.length
  const lastCode = collapsed.charCodeAt(cut - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut -= 1
  return `${collapsed.slice(0, cut)}${ELLIPSIS}`
}

/**
 * 取任务的用户可读总结：已有 `plainSummary` 归一化后非空则直接返回；
 * 否则仅在终态给模板，非终态（含 paused / review / rework 等）返回 undefined。
 */
export function plainSummaryOf(task: {
  title: string
  status: TaskStatus
  plainSummary?: string
  cancelReason?: string
  cancelledBy?: string
}): string | undefined {
  const existing = normalizePlainSummary(task.plainSummary)
  if (existing !== undefined) return existing

  let template: string
  switch (task.status) {
    case 'done':
      template = `任务「${task.title}」已经做完了。`
      break
    case 'failed':
      template = `任务「${task.title}」没有做成，需要人工看一下。`
      break
    case 'cancelled':
      template = task.cancelledBy === 'upstream'
        ? `任务「${task.title}」没有执行，因为前面的任务没做成。`
        : `任务「${task.title}」被取消了。`
      break
    case 'skipped':
      template = `任务「${task.title}」跳过了，没有执行。`
      break
    case 'interrupted':
      template = `任务「${task.title}」中途断了，没有跑完。`
      break
    default:
      // 非终态（pending / blocked / ready / running / paused / gate / review / rework / waiting）不给模板。
      return undefined
  }
  return normalizePlainSummary(template)
}
