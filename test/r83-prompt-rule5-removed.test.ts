/**
 * r83 QA 独立验收：队长提示词删除原第 5 条「派发前提醒」并重排为 1–9。
 *
 * 独立用例（不复用实现方 test/captain.test.ts 的夹具与断言）：
 *  - 真实产出取两条路径：`captainSection` 直接产出 + `registerCaptainPrompt` 注册进
 *    `ctx.systemPrompt.section` 后的 `text()`（宿主实际拿到的文本）。
 *    `src/host/prompt.ts` 没有 `buildSection` 导出；生产路径是这两个导出。
 *  - 旧文案 token 按片段拼接，避免判据自身制造全仓残留假命中。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HostContext } from '../src/host/adapters.ts'
import type { Bridge } from '../src/host/bridge.ts'
import type { PanelSnapshot } from '../src/shared/types.ts'
import {
  captainSection,
  registerCaptainPrompt,
  type PromptDeps,
} from '../src/host/prompt.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SECTION_MAX = 2600

/** 原第 5 条「派发前提醒」的整句特征片段（运行时拼接，文件内不写字面量）。 */
const LEGACY_TOKENS: readonly string[] = [
  ['派发', '前提醒'].join(''),
  ['任务可在任务卡', '展开后暂停'].join(''),
  ['max', 'Concurrent'].join(''),
  ['面板「', '计划」页'].join(''),
  ['取消后成员', '数为 0'].join(''),
  ['角色与默认模型在', '设置页调整'].join(''),
  ['超出的会排队', '等前置任务过门禁'].join(''),
  ['派发后同一时刻', '在跑的任务数受'].join(''),
]

/** 只读 captainSection 会读的三类字段，其余保持最小快照形状。 */
function snapshotOf(overrides: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    enabled: true,
    tasks: [],
    members: [],
    messages: [],
    routeAudits: [],
    concurrency: { limit: 3, running: 0, source: 'default' },
    memory: { injectedChars: 0, budget: 4000, truncated: false, files: [] },
    roles: [],
    activity: [],
    ...overrides,
  } as PanelSnapshot
}

function depsOf(snapshot: PanelSnapshot): PromptDeps {
  return { bridge: { snapshot: () => snapshot } as unknown as Bridge }
}

/** 真实产出路径 ①：与生产同一函数 `captainSection`。 */
function sectionOf(snapshot: PanelSnapshot = snapshotOf(), sessionId = 'r83q-session'): string {
  return captainSection(depsOf(snapshot), sessionId)
}

interface CapturedSection {
  name?: unknown
  order?: unknown
  interpolate?: unknown
  text?: unknown
}

/** 真实产出路径 ②：走 `registerCaptainPrompt` → 宿主 `systemPrompt.section` → `text()`。 */
function registeredSectionOf(
  snapshot: PanelSnapshot = snapshotOf(),
  sessionId = 'r83q-session',
): { text: string; captured: CapturedSection } {
  const captured: CapturedSection[] = []
  const ctx = {
    systemPrompt: {
      section(section: unknown): void {
        captured.push(section as CapturedSection)
      },
    },
    logger: { warn(): void {} },
  } as unknown as HostContext
  registerCaptainPrompt(ctx, depsOf(snapshot), sessionId)
  assert.equal(captured.length, 1, 'registerCaptainPrompt 必须恰好注册 1 个段落')
  const section = captured[0]
  assert.equal(section.name, 'auto-team', '段落名必须是 auto-team')
  assert.equal(section.order, 900, '段落 order 必须是 900')
  assert.equal(section.interpolate, false, '必须显式关闭宿主 {{ }} 插值')
  assert.equal(typeof section.text, 'function', '宿主拿到的 text 必须是函数')
  return { text: (section.text as () => string)(), captured: section }
}

/** 规则行：行首「数字 + 点 + 空格」的编号条款。 */
function numberedRulesOf(text: string): { n: number; line: string }[] {
  const out: { n: number; line: string }[] = []
  for (const line of text.split('\n')) {
    const match = /^(\d+)\. /.exec(line)
    if (match) out.push({ n: Number(match[1]), line })
  }
  return out
}

/* ------------------------------------------------------------ QA-R83-01 旧文案清零 */

test('QA-R83-01：真实段落不含旧「派发前提醒」整条及任何特征片段', () => {
  for (const snapshot of [snapshotOf({ enabled: true }), snapshotOf({ enabled: false })]) {
    for (const [label, text] of [
      ['captainSection', sectionOf(snapshot)],
      ['registerCaptainPrompt', registeredSectionOf(snapshot).text],
    ] as const) {
      for (const token of LEGACY_TOKENS) {
        assert.equal(
          text.includes(token),
          false,
          `${label}（enabled=${String(snapshot.enabled)}）不得残留已删除规则文案：${token}`,
        )
      }
    }
  }
})

/* ------------------------------------------------------------ QA-R83-02 编号连续 */

test('QA-R83-02：规则行恰 9 条，编号严格为 1..9，无缺号/无重号/无第 10 条', () => {
  for (const [label, text] of [
    ['captainSection', sectionOf()],
    ['registerCaptainPrompt', registeredSectionOf().text],
  ] as const) {
    const rules = numberedRulesOf(text)
    const numbers = rules.map((rule) => rule.n)
    assert.equal(rules.length, 9, `${label} 规则行数量应为 9，实际 ${rules.length}`)
    assert.deepEqual(
      numbers,
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
      `${label} 规则编号必须 1..9 连续无缺/无重/无 10，实际 [${numbers.join(', ')}]`,
    )
    assert.equal(new Set(numbers).size, 9, `${label} 规则编号不得重复`)
    assert.equal(numbers.includes(10), false, `${label} 不得残留第 10 条编号`)
    assert.equal(/^10\. /m.test(text), false, `${label} 不得残留 10. 开头的规则行`)
    assert.equal(/^0\. /m.test(text), false, `${label} 不得出现 0. 开头的规则行`)
  }
})

/* ------------------------------------------------------------ QA-R83-03 重排落位 */

test('QA-R83-03：重排落位正确——第 5 条成员续聊、第 9 条任务卡要小，6–8 条各归其位', () => {
  const rules = numberedRulesOf(sectionOf())
  assert.equal(rules.length, 9, '规则行数量必须为 9')
  const lineOf = (n: number): string => {
    const hit = rules.find((rule) => rule.n === n)
    assert.ok(hit, `缺少第 ${n} 条规则`)
    return hit.line
  }

  // 第 1–4 条保持原顺序与原判定。
  for (const [n, token] of [
    [1, '先判性质'],
    [2, '开关打开 + 改代码'],
    [3, '不组队'],
    [4, '必须带 plan 返回的 runId'],
  ] as const) {
    assert.ok(lineOf(n).includes(token), `第 ${n} 条应包含「${token}」，实际：${lineOf(n).slice(0, 60)}`)
  }

  // 原第 6–10 条重排为第 5–9 条。
  const moved: readonly (readonly [number, readonly string[], readonly string[]])[] = [
    [5, ['成员是**可续聊**', 'auto_team_message', '同一 memberId'], ['5. 成员是**可续聊**的独立 Agent']],
    [6, ['**完成必须过门禁**', 'auto_team_receipt', '转 rework'], ['6. **完成必须过门禁**']],
    [7, ['团队记忆分公共与项目两轨', 'auto_team_memory', '都是 md'], ['7. 团队记忆分公共与项目两轨']],
    [
      8,
      ['面板（输入框内「自动团队」选项 + 右栏面板）是用户的可视入口与唯一状态来源', '你的结论要与面板显示一致'],
      ['8. 面板（输入框内「自动团队」选项 + 右栏面板）'],
    ],
    [9, ['**任务卡要小**', '≤3 个文件', '预计 >40 步就拆成两张卡', '超过 60 步'], ['9. **任务卡要小**']],
  ]
  for (const [n, tokens, prefixes] of moved) {
    const line = lineOf(n)
    for (const prefix of prefixes) {
      assert.ok(
        line.startsWith(prefix),
        `第 ${n} 条必须以「${prefix}」开头（重排落位），实际：${line.slice(0, 80)}`,
      )
    }
    for (const token of tokens) {
      assert.ok(line.includes(token), `第 ${n} 条缺少「${token}」：${line.slice(0, 80)}`)
    }
  }
})

/* ------------------------------------------------------------ QA-R83-04 长度与必要条款 */

test('QA-R83-04：段落总长 ≤2600，且启用开关/派发/门禁/记忆/状态来源等必要条款保留', () => {
  const text = sectionOf()
  assert.ok(
    text.length > 0 && text.length <= SECTION_MAX,
    `段落长度 ${text.length} 必须在 (0, ${SECTION_MAX}] 内`,
  )

  const required: readonly (readonly [string, readonly string[]])[] = [
    ['启用开关', ['按会话启用', '输入框工具条里的「自动团队」选项', '开关没开时', '会直接返回「未启用」', 'auto_team_*']],
    ['派发', ['auto_team_plan', 'auto_team_dispatch', '必须带 plan 返回的 runId', '派发后立即结束本轮']],
    ['门禁', ['**完成必须过门禁**', 'auto_team_receipt', '转 rework']],
    ['记忆', ['团队记忆分公共与项目两轨', 'auto_team_memory']],
    ['状态来源', ['是用户的可视入口与唯一状态来源', '你的结论要与面板显示一致']],
    ['硬约束', ['不亲自干细活', '只做三件事', '不要同步等长任务']],
  ]
  for (const [group, tokens] of required) {
    for (const token of tokens) {
      assert.ok(text.includes(token), `必要条款（${group}）不得因删/重排丢失：缺少「${token}」`)
    }
  }
})

/* ------------------------------------------------------------ QA-R83-05 注册链路一致 */

test('QA-R83-05：注册进宿主的段落文本与 captainSection 逐字一致且同样满足新编号契约', () => {
  const snapshot = snapshotOf()
  const direct = sectionOf(snapshot)
  const registered = registeredSectionOf(snapshot)
  assert.equal(registered.text, direct, 'registerCaptainPrompt 注入宿主的文本必须与 captainSection 一致')
  assert.ok(registered.text.length <= SECTION_MAX, `注册文本长度 ${registered.text.length} 超过 ${SECTION_MAX}`)
  const numbers = numberedRulesOf(registered.text).map((rule) => rule.n)
  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7, 8, 9], '注册文本的规则编号必须 1..9')
  for (const token of LEGACY_TOKENS) {
    assert.equal(registered.text.includes(token), false, `注册文本不得含旧文案：${token}`)
  }
  // 段落是函数（按次组装），缓存 TTL 内再次取值必须仍是同一份文本。
  const again = (registered.captured.text as () => string)()
  assert.equal(again, direct, '段落 text() 重复取值必须稳定返回同一份重排后的文本')
})

/* ------------------------------------------------------------ QA-R83-06 构建产物 */

test('QA-R83-06：lib/index.js 已带入重排后规则且旧提醒片段清零；lib/client.js 不含旧提醒文案', () => {
  const index = readFileSync(join(ROOT, 'lib/index.js'), 'utf8')
  const client = readFileSync(join(ROOT, 'lib/client.js'), 'utf8')

  // lib/index.js 必须反映新编号与新落位（缺失即说明未随源码重建）。
  for (const token of [
    '5. 成员是**可续聊**的独立 Agent',
    '6. **完成必须过门禁**',
    '7. 团队记忆分公共与项目两轨',
    '8. 面板（输入框内「自动团队」选项 + 右栏面板）是用户的可视入口与唯一状态来源',
    '9. **任务卡要小**（派发前自查）',
  ]) {
    assert.ok(index.includes(token), `lib/index.js 未带入重排后的提示词：缺少「${token}」`)
  }
  assert.equal(index.includes('10. **任务卡要小**'), false, 'lib/index.js 不得残留旧编号 10. 的规则')
  assert.equal(index.includes('11. **任务卡要小**'), false, 'lib/index.js 不得出现编号 11')

  // 产物中只核对「旧提醒」独有的句子片段：
  //  - maxConcurrent 在其它模块是合法标识符；
  //  - 「面板「计划」页」在 src/host/store.ts:907 的无关 JSDoc 注释里仍合法存在（bundle 亦然）。
  // 这两个 token 的「提示词段落内清零」已由 QA-R83-01 覆盖。
  const bundleLegacyTokens = LEGACY_TOKENS.filter(
    (token) => token !== 'maxConcurrent' && token !== '面板「计划」页',
  )
  for (const [label, bundle] of [
    ['lib/index.js', index],
    ['lib/client.js', client],
  ] as const) {
    for (const token of bundleLegacyTokens) {
      assert.equal(bundle.includes(token), false, `${label} 不得残留旧提醒文案：${token}`)
    }
    assert.equal(bundle.includes('10. **任务卡要小**'), false, `${label} 不得残留旧第 10 条规则`)
  }
})
