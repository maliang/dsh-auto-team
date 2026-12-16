/**
 * r71：任务大白话总结的归一化与终态模板（src/shared/plain-summary.ts）。
 *
 * 覆盖：
 *  ① normalizePlainSummary：trim / 空白折叠 / 空串与纯空白 → undefined / 160 字符上限（含省略号）。
 *  ② plainSummaryOf：已有 plainSummary 优先（任何状态都返回归一化结果）；
 *     各终态（done / failed / cancelled / cancelled+upstream / skipped / interrupted）模板非空且含标题；
 *     非终态且无 plainSummary → undefined。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePlainSummary, plainSummaryOf, PLAIN_SUMMARY_MAX_LENGTH } from '../src/shared/plain-summary.ts'
import type { TaskStatus } from '../src/shared/types.ts'

test('normalizePlainSummary：trim + 空白折叠成单空格', () => {
  assert.equal(normalizePlainSummary('  做完了  两件事 \n\t 第三件  '), '做完了 两件事 第三件')
  assert.equal(normalizePlainSummary('a\u3000b\u00a0c'), 'a b c')
})

test('normalizePlainSummary：undefined / 空串 / 纯空白 → undefined', () => {
  assert.equal(normalizePlainSummary(undefined), undefined)
  assert.equal(normalizePlainSummary(''), undefined)
  assert.equal(normalizePlainSummary('   \n\t  '), undefined)
})

test('normalizePlainSummary：恰好 160 字符不截断，161 字符截成 160 且以省略号结尾', () => {
  const exact = '甲'.repeat(PLAIN_SUMMARY_MAX_LENGTH)
  assert.equal(normalizePlainSummary(exact), exact)
  assert.equal(normalizePlainSummary(exact)!.length, 160)

  const over = '甲'.repeat(PLAIN_SUMMARY_MAX_LENGTH) + '乙'
  const normalized = normalizePlainSummary(over)
  assert.equal(normalized, '甲'.repeat(PLAIN_SUMMARY_MAX_LENGTH - 1) + '…')
  assert.equal(normalized.length, 160)
  assert.ok(normalized.endsWith('…'))
})

test('normalizePlainSummary：先折叠空白再判断长度（前导空白不算进上限）', () => {
  const padded = `   ${'乙'.repeat(PLAIN_SUMMARY_MAX_LENGTH)}   `
  assert.equal(normalizePlainSummary(padded), '乙'.repeat(PLAIN_SUMMARY_MAX_LENGTH))
})

test('normalizePlainSummary：截断不劈开代理对（长度仍 ≤160）', () => {
  // 158 个普通字符 + 1 个占 2 个 UTF-16 单元的 emoji + 若干尾巴：切点落在代理对中间时必须整颗丢弃。
  const text = 'a'.repeat(158) + '😀' + 'b'.repeat(10)
  const normalized = normalizePlainSummary(text)!
  assert.ok(normalized.length <= 160)
  assert.ok(normalized.endsWith('…'))
  // 不能出现孤立代理项
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(normalized), false)
})

const TERMINAL_CASES: Array<{ status: TaskStatus; cancelledBy?: string; expected: string }> = [
  { status: 'done', expected: '任务「修登录」已经做完了。' },
  { status: 'failed', expected: '任务「修登录」没有做成，需要人工看一下。' },
  { status: 'cancelled', cancelledBy: 'upstream', expected: '任务「修登录」没有执行，因为前面的任务没做成。' },
  { status: 'cancelled', cancelledBy: 'user', expected: '任务「修登录」被取消了。' },
  { status: 'cancelled', expected: '任务「修登录」被取消了。' },
  { status: 'skipped', expected: '任务「修登录」跳过了，没有执行。' },
  { status: 'interrupted', expected: '任务「修登录」中途断了，没有跑完。' },
]

for (const { status, cancelledBy, expected } of TERMINAL_CASES) {
  test(`plainSummaryOf：${status}${cancelledBy ? `（cancelledBy=${cancelledBy}）` : ''} 模板非空且含标题`, () => {
    const summary = plainSummaryOf({ title: '修登录', status, cancelledBy })
    assert.equal(summary, expected)
    assert.ok(summary && summary.length > 0)
    assert.ok(summary!.includes('修登录'))
  })
}

test('plainSummaryOf：cancelledBy=upstream 只对 cancelled 生效（其它状态仍用各自模板）', () => {
  assert.equal(plainSummaryOf({ title: 'A', status: 'failed', cancelledBy: 'upstream' }), '任务「A」没有做成，需要人工看一下。')
  assert.equal(plainSummaryOf({ title: 'A', status: 'skipped', cancelledBy: 'upstream' }), '任务「A」跳过了，没有执行。')
})

const NON_TERMINAL: TaskStatus[] = ['pending', 'blocked', 'ready', 'running', 'paused', 'gate', 'review', 'rework', 'waiting']

for (const status of NON_TERMINAL) {
  test(`plainSummaryOf：非终态 ${status} 无 plainSummary → undefined`, () => {
    assert.equal(plainSummaryOf({ title: '修登录', status }), undefined)
  })
}

test('plainSummaryOf：已有 plainSummary 优先于一切模板（含终态），并做归一化', () => {
  assert.equal(
    plainSummaryOf({ title: '修登录', status: 'done', plainSummary: '  把登录  修好了\n' }),
    '把登录 修好了',
  )
  assert.equal(
    plainSummaryOf({ title: '修登录', status: 'running', plainSummary: '还在改登录页' }),
    '还在改登录页',
  )
  // 终态即使带 cancelledBy=upstream，已有总结也不被模板覆盖
  assert.equal(
    plainSummaryOf({ title: '修登录', status: 'cancelled', cancelledBy: 'upstream', plainSummary: '用户说先不做' }),
    '用户说先不做',
  )
})

test('plainSummaryOf：已有 plainSummary 为纯空白视同没有，终态回落模板、非终态 undefined', () => {
  assert.equal(plainSummaryOf({ title: '修登录', status: 'done', plainSummary: '   ' }), '任务「修登录」已经做完了。')
  assert.equal(plainSummaryOf({ title: '修登录', status: 'running', plainSummary: '' }), undefined)
})

test('plainSummaryOf：已有超长 plainSummary 截到 160 字符含省略号', () => {
  const summary = plainSummaryOf({ title: 'T', status: 'running', plainSummary: '字'.repeat(200) })
  assert.equal(summary, '字'.repeat(159) + '…')
  assert.equal(summary!.length, 160)
})

test('plainSummaryOf：超长标题的模板同样受 160 字符上限约束且以省略号结尾', () => {
  const summary = plainSummaryOf({ title: '题'.repeat(200), status: 'done' })
  assert.ok(summary)
  assert.equal(summary!.length, 160)
  assert.ok(summary!.endsWith('…'))
})
