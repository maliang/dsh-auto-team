/**
 * r89 队长常驻提示词：在规则 2/6/9 末尾补 pstack 判据，不改条数、不加换行、不放宽长度上限。
 *
 * 实测（2026-12-22，最小快照 test/captain.test.ts 同形，会话 sess-1）：captainSection 2050 字符。
 * 独立用例：同时走 `captainSection` 与 `registerCaptainPrompt` 两条真实产出路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { HostContext } from '../src/host/adapters.ts'
import type { Bridge } from '../src/host/bridge.ts'
import type { PanelSnapshot } from '../src/shared/types.ts'
import { captainSection, registerCaptainPrompt, type PromptDeps } from '../src/host/prompt.ts'

const SECTION_MAX = 2600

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

function sectionOf(snapshot: PanelSnapshot = snapshotOf(), sessionId = 'sess-1'): string {
  return captainSection(depsOf(snapshot), sessionId)
}

interface CapturedSection {
  name?: unknown
  order?: unknown
  interpolate?: unknown
  text?: unknown
}

function registeredSectionOf(snapshot: PanelSnapshot = snapshotOf()): { text: string } {
  const captured: CapturedSection[] = []
  const ctx = {
    systemPrompt: {
      section(section: unknown): void {
        captured.push(section as CapturedSection)
      },
    },
    logger: { warn(): void {} },
  } as unknown as HostContext
  registerCaptainPrompt(ctx, depsOf(snapshot), 'sess-1')
  assert.equal(captured.length, 1, 'registerCaptainPrompt 必须恰好注册 1 个段落')
  const section = captured[0]
  assert.equal(typeof section.text, 'function', '宿主拿到的 text 必须是函数')
  return { text: (section.text as () => string)() }
}

/** 规则行：行首「数字 + 点 + 空格」的编号条款，返回 n → 整行。 */
function rulesOf(text: string): { n: number; line: string }[] {
  const out: { n: number; line: string }[] = []
  for (const line of text.split('\n')) {
    const match = /^(\d+)\. /.exec(line)
    if (match) out.push({ n: Number(match[1]), line })
  }
  return out
}

test('r89-tudou-01：规则 2 末尾含「复述目标与问题」与「每张卡都能独立验证」两句，直接相接', () => {
  const text = sectionOf()
  const rules = rulesOf(text)
  const rule2 = rules.find((item) => item.n === 2)?.line ?? ''
  assert.ok(rule2.length > 0, '必须存在第 2 条规则')
  const appended =
    '动手前先用你自己的话复述目标与问题（不对就追问）；多 agent 的前提是每张卡都能独立验证（有可执行验收），否则单 agent。'
  assert.ok(rule2.includes('复述目标与问题'), '规则 2 必须包含「复述目标与问题」')
  assert.ok(rule2.includes('每张卡都能独立验证'), '规则 2 必须包含「每张卡都能独立验证」')
  assert.ok(rule2.includes('有可执行验收'), '规则 2 必须包含「有可执行验收」')
  assert.ok(rule2.endsWith(appended), '规则 2 必须以新增句结尾')
  assert.equal(text.split(appended).length - 1, 1, '新增的规则 2 两句必须恰好出现 1 次')
})

test('r89-tudou-02：规则 6/9 末尾逐字追加设计句（无换行、恰出现一次）', () => {
  const text = sectionOf()
  const rules = rulesOf(text)
  const rule6 = rules.find((item) => item.n === 6)?.line ?? ''
  const rule9 = rules.find((item) => item.n === 9)?.line ?? ''
  const r6 =
    '验收只认真实产物（实跑输出、读回的值、diff），成员自述或「编译通过」不算；断言锁可观察行为，改回错误实现必须变红；返修先定位根因，不靠加守卫或重试掩盖。'
  const r9 =
    '每张卡以可验证状态收尾（未过验收不开始下一张依赖卡）；可强制执行的约定写成测试或校验，不追加提示词。'
  assert.ok(rule6.startsWith('6. **完成必须过门禁**'), '第 6 条必须以「6. **完成必须过门禁**」开头')
  assert.ok(rule6.endsWith(r6), '第 6 条末尾必须逐字追加设计句')
  assert.ok(rule9.startsWith('9. **任务卡要小**'), '第 9 条必须以「9. **任务卡要小**」开头')
  assert.ok(rule9.endsWith(r9), '第 9 条末尾必须逐字追加设计句')
  assert.equal(text.split(r6).length - 1, 1, '规则 6 新增句必须恰好出现 1 次')
  assert.equal(text.split(r9).length - 1, 1, '规则 9 新增句必须恰好出现 1 次')
})

test('r89-tudou-03：规则恰 9 条、编号 [1..9] 连续、总长 ≤2600，既有 r88 判据不回退', () => {
  const text = sectionOf()
  const rules = rulesOf(text)
  assert.equal(rules.length, 9, '规则行必须恰好 9 条')
  assert.deepEqual(
    rules.map((item) => item.n),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    '规则编号必须 1..9 连续',
  )
  assert.ok(text.length <= SECTION_MAX, `段落长度 ${text.length} 超过 ${SECTION_MAX}`)
  assert.ok(text.length > 0, '段落不能为空')

  const rule1 = rules[0].line
  const rule2 = rules[1].line
  const rule9 = rules[8].line
  for (const token of ['小改动', '串行', '强耦合', '`solo`', '单 agent', '`team`', '多 agent', '互不依赖', '写域不重叠', '可并行']) {
    assert.ok(rule1.includes(token), `规则 1 缺少单/多 agent 判据「${token}」`)
  }
  for (const token of ['auto_team_plan', 'allocation', '缺省自动推导', '切卡按变更单元', '≤3 个文件', '软提示', '同角色任务由同一成员续聊', '不为每张卡新建 agent']) {
    assert.ok(rule2.includes(token), `规则 2 缺少「${token}」`)
  }
  for (const token of ['任务卡要小', '切卡按变更单元', '≤3 个文件', '软提示', 'path:line', '>40 步', '超过 60 步']) {
    assert.ok(rule9.includes(token), `规则 9 缺少切卡口径「${token}」`)
  }
})

test('r89-tudou-04：真实注册路径 registerCaptainPrompt 产出的文本与 captainSection 逐字一致', () => {
  const direct = sectionOf()
  const registered = registeredSectionOf()
  assert.equal(registered.text, direct, 'registerCaptainPrompt 注入宿主的文本必须与 captainSection 一致')
  for (const token of ['复述目标与问题', '每张卡都能独立验证', '验收只认真实产物', '每张卡以可验证状态收尾']) {
    assert.ok(registered.text.includes(token), `注册文本缺少新增文案「${token}」`)
  }
  assert.ok(registered.text.length <= SECTION_MAX, `注册文本长度 ${registered.text.length} 超过 ${SECTION_MAX}`)
  assert.deepEqual(
    rulesOf(registered.text).map((item) => item.n),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    '注册文本的规则编号必须 1..9',
  )
})
