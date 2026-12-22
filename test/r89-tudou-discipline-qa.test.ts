/**
 * r89-t5 独立 QA 守卫（独立夹具，不复用 r89-tudou-roles / r89-prompt-tudou 的夹具与常量）。
 *
 * 覆盖三块交付的验收面：
 *   ① 内置角色提示词 pstack 纪律 + 旧出厂文件升级 + 用户改动保留 + 角色/技能数量不变；
 *   ② 队长常驻提示词两句 pstack 表述 + 恰 9 条 [1..9] + 最小快照 ≤2600；
 *   ③ AGENTS.md ≤16000 字节且无 §5 流水、指针指向 CHANGELOG、§1–§4 与托管块保留；
 *      docs/teamflow/CHANGELOG.md 保留 25 条历史正文（最早条目 + r83 + r88）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BUILTIN_ROLES,
  BUILTIN_SKILLS,
  LEGACY_BUILTIN_ROLE_HASHES,
  isLegacyBuiltinRoleField,
} from '../src/host/roles/builtin.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import type { Bridge } from '../src/host/bridge.ts'
import type { PanelSnapshot } from '../src/shared/types.ts'
import { captainSection, type PromptDeps } from '../src/host/prompt.ts'

const NOW = 1_700_000_000_000
const AGENTS_PATH = fileURLToPath(new URL('../AGENTS.md', import.meta.url))
const CHANGELOG_PATH = fileURLToPath(new URL('../docs/teamflow/CHANGELOG.md', import.meta.url))
const SECTION_MAX = 2600

const ROLE_IDS = [
  'pm', 'architect', 'dev', 'qa', 'docs', 'reviewer',
  'frontend', 'backend', 'designer', 'devops', 'security',
].sort()
const SKILL_IDS = [
  'prd-writing', 'architecture', 'implementation', 'testing', 'docs', 'review',
  'frontend-ui', 'backend-api', 'ui-ux-design', 'devops-release', 'security-audit', 'data-modeling',
].sort()

/** 02-design §3 逐字追加到 5 个目标角色 prompt 末尾的整行纪律句。 */
const NEW_LINES: Record<string, string> = {
  architect: '- 同一约定若需说两次，就落成类型、校验、测试或脚本，不再加提示词；常驻规则只留检查抓不住的判断。',
  dev: '- 修缺陷先复现到首次出错点再改根因；触发状态本身合法就在出错处处理，不靠加守卫、吞错或重试掩盖，同类模式一并修。',
  qa: '- 断言只锁调用方/用户可观察的行为（返回值、错误、状态变化、外部效果），不锁私有辅助函数、内部调用顺序或中间数据；一条「从不发生」配一条「确实发生」。',
  docs: '- 常驻文档只留检查抓不住的硬规则；能从源码、类型或命令验证的不再抄写；历史变更只进 CHANGELOG 按需查，根文件只留一句指针。',
  reviewer: '- 只认真实产物（实跑输出、读回的值、diff）：自述、时间戳、缓存结果和「编译通过」都不算证明；引用数字必须说清它量的是什么、受什么限制。',
}
const UNTOUCHED_IDS = ROLE_IDS.filter((id) => !(id in NEW_LINES))

/** r89 前（2026-11-23 优化版）出厂 prompt 摘要（02-design §3）。 */
const PRE_R89_HASHES: Record<string, string> = {
  architect: 'ffd6fd3ee7648bc745ce3b0fac597965e318826285ca8aab789bf3dc0050698b',
  dev: '6ee33268442551bc508fd9fbcc1494f6c886ff25fa371e4fcbc1f29e8843e075',
  qa: '5a0e8817c2500b84107b7c4e1ded84889e522226caf424a2671c879d2ecb44b5',
  docs: '49ee14ee3e7e929e2c64095d8a5a483625d22c90b13209b6888f9137a7e401b9',
  reviewer: '9a5fcdc3c1f7ed97118d49332df0b4a50553ec5b4fd5e685d866ba7aa24b6f9a',
}
/** 2026-11-23 之前的首批出厂 prompt 摘要（legacy 数组必须保留的首项）。 */
const OLDEST_HASHES: Record<string, string> = {
  architect: '7ccd1c88fccf2641f8e58a015ce607b947e9b981d0e6996f1dafa6ffd460697d',
  dev: '9f14fa40a278a7d189b322279f005e1a158b7204e080c62e8bdd4727e0a82a38',
  qa: '0dcb8b2326971875fec423124fcef9746d607ac79ebf3fcd44ef71971c59cef4',
  docs: 'c238dba0ce355d770a5fa8162a33ac984366b5d2c9265c740f451574b15ff5b7',
  reviewer: 'd7fb7f0c58f1f0ed3330b6988124b940438f4f85c5f36352e4996e4703a0d9ad',
}

function digest(text: string): string {
  return createHash('sha256').update(text.trim(), 'utf8').digest('hex')
}

function roleById(id: string): (typeof BUILTIN_ROLES)[number] {
  const role = BUILTIN_ROLES.find((item) => item.id === id)
  assert.ok(role, `内置角色缺少 ${id}`)
  return role
}

/** 从当前出厂 prompt 去掉末尾追加行，还原 r89 前的整段旧 prompt。 */
function oldPromptOf(id: string): string {
  const role = roleById(id)
  const suffix = `\n${NEW_LINES[id]}`
  assert.ok(role.prompt && role.prompt.endsWith(suffix), `${id} 的 prompt 必须以追加行结尾`)
  return role.prompt.slice(0, -suffix.length)
}

function withIsolatedRoleRepo(fn: (dir: string, repo: ReturnType<typeof createRoleRepo>) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'auto-team-r89-qa-'))
  try {
    const dir = join(root, 'roles')
    mkdirSync(dir, { recursive: true })
    const repo = createRoleRepo({ dir, skillsDir: join(root, 'skills'), now: () => NOW })
    fn(dir, repo)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function writeRoleFile(dir: string, role: Record<string, unknown>): void {
  writeFileSync(join(dir, `${String(role.id)}.json`), `${JSON.stringify(role, null, 2)}\n`, 'utf8')
}

function readRoleFile(dir: string, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as Record<string, unknown>
}

function baseRoleFile(id: string): Record<string, unknown> {
  const role = roleById(id)
  return {
    id,
    name: role.name,
    duty: role.duty,
    skillIds: [...role.skillIds],
    builtin: true,
    updatedAt: 7,
    prompt: oldPromptOf(id),
  }
}

test('r89-qa-01 内置角色恰 11 个、内置技能恰 12 个，清单不变', () => {
  assert.deepEqual(BUILTIN_ROLES.map((role) => role.id).sort(), ROLE_IDS, '内置角色清单必须保持 11 个不变')
  assert.deepEqual(BUILTIN_SKILLS.map((skill) => skill.id).sort(), SKILL_IDS, '内置技能清单必须保持 12 个不变')
})

test('r89-qa-02 5 个目标角色 prompt 以整行 pstack 纪律结尾且恰出现 1 次，另 6 个不被污染', () => {
  for (const [id, line] of Object.entries(NEW_LINES)) {
    const prompt = roleById(id).prompt ?? ''
    assert.equal(prompt.includes('\n'), true, `${id} 必须保留多行 prompt`)
    assert.equal(prompt.split(line).length - 1, 1, `${id} 的追加纪律行必须恰好出现 1 次`)
    assert.equal(prompt.endsWith(line), true, `${id} 的追加纪律行必须在 prompt 末尾`)
    // pstack 纪律要点（按角色，取自 02-design 的追加句本体之外的既有语义）
    for (const other of Object.values(NEW_LINES)) {
      if (other !== line) assert.equal(prompt.includes(other), false, `${id} 不得混入其它角色的追加纪律行`)
    }
  }
  for (const id of UNTOUCHED_IDS) {
    const prompt = roleById(id).prompt ?? ''
    for (const [targetId, line] of Object.entries(NEW_LINES)) {
      assert.equal(prompt.includes(line), false, `${id} 是不动角色，不得含 ${targetId} 的追加纪律行`)
    }
  }
})

test('r89-qa-03 5 个目标角色旧出厂 prompt 摘要与既有最老摘要都在 legacy 数组，当前摘要不在', () => {
  assert.deepEqual(
    Object.keys(LEGACY_BUILTIN_ROLE_HASHES).sort(),
    ROLE_IDS,
    'LEGACY_BUILTIN_ROLE_HASHES 必须覆盖全部 11 个内置角色',
  )
  for (const id of ROLE_IDS) {
    const entry = LEGACY_BUILTIN_ROLE_HASHES[id]
    assert.ok(entry, `legacy 表缺少 ${id}`)
    for (const field of ['duty', 'prompt'] as const) {
      const list = entry[field]
      assert.equal(Array.isArray(list), true, `${id}.${field} 必须是数组`)
      assert.ok(list.length >= 1, `${id}.${field} 不得为空`)
      for (const hash of list) assert.match(hash, /^[0-9a-f]{64}$/, `${id}.${field} 必须是 64 位小写 hex`)
      assert.equal(new Set(list).size, list.length, `${id}.${field} 不得有重复摘要`)
    }
    assert.equal(
      entry.prompt.includes(digest(roleById(id).prompt ?? '')),
      false,
      `${id} 当前出厂 prompt 的摘要不得登记在 legacy 数组（否则升级会把新文案当旧版）`,
    )
  }
  for (const [id, expected] of Object.entries(PRE_R89_HASHES)) {
    const oldPrompt = oldPromptOf(id)
    assert.equal(digest(oldPrompt), expected, `${id} 去掉追加行后的旧 prompt 摘要必须等于 r89 前出厂摘要`)
    assert.equal(
      isLegacyBuiltinRoleField(id, 'prompt', expected),
      true,
      `${id} 旧出厂 prompt 摘要必须命中 isLegacyBuiltinRoleField`,
    )
    assert.equal(
      LEGACY_BUILTIN_ROLE_HASHES[id].prompt.includes(OLDEST_HASHES[id]),
      true,
      `${id} 既有最老 prompt 摘要不得从 legacy 数组丢失`,
    )
    assert.equal(
      isLegacyBuiltinRoleField(id, 'prompt', OLDEST_HASHES[id]),
      true,
      `${id} 最老出厂 prompt 摘要必须仍可命中`,
    )
  }
  assert.equal(isLegacyBuiltinRoleField('dev', 'prompt', 'not-a-hash'), false)
  assert.equal(isLegacyBuiltinRoleField('no-such-role', 'prompt', PRE_R89_HASHES.dev), false)
})

test('r89-qa-04 schema=4 的未改过旧出厂角色文件经 seed() 升级到新 prompt 并落 schema=5', () => {
  withIsolatedRoleRepo((dir, repo) => {
    for (const id of Object.keys(NEW_LINES)) writeRoleFile(dir, baseRoleFile(id))
    writeFileSync(join(dir, '.seeded'), JSON.stringify({ schema: 4, at: 1 }), 'utf8')

    repo.seed()

    for (const role of BUILTIN_ROLES) {
      const onDisk = readRoleFile(dir, role.id)
      assert.equal(onDisk.prompt, role.prompt, `${role.id} 升级后 prompt 必须等于新出厂值`)
      assert.equal(onDisk.duty, role.duty, `${role.id} duty 不得被误改`)
    }
    for (const id of Object.keys(NEW_LINES)) {
      assert.equal(readRoleFile(dir, id).updatedAt, NOW, `${id} 真正升级后 updatedAt 必须刷新`)
    }
    assert.equal(JSON.parse(readFileSync(join(dir, '.seeded'), 'utf8')).schema, 5, '迁移完成必须落 schema=5')
  })
})

test('r89-qa-05 用户改过/清空的字段逐字保留，未改过的旧出厂字段仍升级', () => {
  withIsolatedRoleRepo((dir, repo) => {
    // dev：prompt 与 duty 都被用户改过 → 都不得被覆盖。
    writeRoleFile(dir, { ...baseRoleFile('dev'), prompt: '我的自定义开发要求', duty: '我的自定义职责', updatedAt: 2 })
    // qa：仍是未改过的旧出厂 prompt → 应升级。
    writeRoleFile(dir, { ...baseRoleFile('qa'), updatedAt: 2 })
    // docs：用户清空过 prompt（盘上无 prompt 键）→ 不得复活。
    const docs = baseRoleFile('docs')
    delete docs.prompt
    docs.updatedAt = 2
    writeRoleFile(dir, docs)
    // reviewer：prompt 未改、duty 被用户改过 → prompt 升级、duty 保留。
    writeRoleFile(dir, { ...baseRoleFile('reviewer'), duty: '只看边界与失败路径', updatedAt: 2 })
    writeFileSync(join(dir, '.seeded'), JSON.stringify({ schema: 4, at: 1 }), 'utf8')

    repo.seed()

    assert.equal(readRoleFile(dir, 'dev').prompt, '我的自定义开发要求', '用户改过的 prompt 不得被覆盖')
    assert.equal(readRoleFile(dir, 'dev').duty, '我的自定义职责', '用户改过的 duty 不得被覆盖')
    assert.equal(readRoleFile(dir, 'qa').prompt, roleById('qa').prompt, '未改过的旧 qa prompt 必须升级')
    assert.equal(readRoleFile(dir, 'docs').prompt, undefined, '用户清空的 prompt 不得被复活')
    assert.equal(readRoleFile(dir, 'docs').duty, roleById('docs').duty, '未改过的 docs duty 仍应在升级中更新')
    assert.equal(readRoleFile(dir, 'reviewer').prompt, roleById('reviewer').prompt, '未改过的 reviewer prompt 必须升级')
    assert.equal(readRoleFile(dir, 'reviewer').duty, '只看边界与失败路径', '用户改过的 reviewer duty 必须逐字保留')
    assert.equal(JSON.parse(readFileSync(join(dir, '.seeded'), 'utf8')).schema, 5)
  })
})

function minimalSnapshot(): PanelSnapshot {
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
  } as unknown as PanelSnapshot
}

function captainDeps(snapshot: PanelSnapshot): PromptDeps {
  return { bridge: { snapshot: () => snapshot } as unknown as Bridge }
}

test('r89-qa-06 最小快照 captainSection：含两句 pstack 表述、规则恰 9 条 [1..9]、长度 ≤2600', () => {
  const snapshot = minimalSnapshot()
  const text = captainSection(captainDeps(snapshot), 'qa-minimal-snapshot')
  const ruleLines = text.split('\n').map((line) => /^(\d+)\.\s/.exec(line)).filter((m): m is RegExpExecArray => m !== null)
  assert.equal(ruleLines.length, 9, `规则行必须恰 9 条，实际 ${ruleLines.length}`)
  const numbers = ruleLines.map((m) => Number(m[1]))
  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7, 8, 9], '规则编号必须恰为 [1..9] 连续')
  const rule2 = text.split('\n').find((line) => line.startsWith('2. ')) ?? ''
  const appended =
    '动手前先用你自己的话复述目标与问题（不对就追问）；多 agent 的前提是每张卡都能独立验证（有可执行验收），否则单 agent。'
  assert.ok(rule2.includes('复述目标与问题'), '规则 2 必须含「复述目标与问题」表述')
  assert.ok(rule2.includes('多 agent 的前提'), '规则 2 必须含「多 agent 的前提」表述')
  assert.ok(rule2.includes('每张卡都能独立验证'), '规则 2 必须含「每张卡都能独立验证」表述')
  assert.ok(rule2.includes('有可执行验收'), '规则 2 必须含「有可执行验收」判据')
  for (const phrase of ['动手前先用你自己的话复述目标与问题', '复述目标与问题（不对就追问）', '多 agent 的前提', '每张卡都能独立验证', '否则单 agent']) {
    assert.ok(rule2.includes(phrase), `规则 2 缺少 pstack 表述「${phrase}」`)
  }
  assert.ok(rule2.indexOf('复述目标与问题') < rule2.indexOf('每张卡都能独立验证'), '复述在前、多 agent 前提在后')
  assert.equal(rule2.split(appended).length - 1, 1, '规则 2 末尾 pstack 整句必须恰出现 1 次')
  assert.ok(rule2.endsWith(appended), '规则 2 必须以 pstack 整句结尾')
  assert.ok(text.length > 0, 'captainSection 不得为空')
  assert.ok(text.length <= SECTION_MAX, `最小快照 captainSection 长度 ${text.length} 必须 ≤ ${SECTION_MAX}`)
})

test('r89-qa-07 AGENTS.md ≤16000 字节、无 §5 与日期流水、含 CHANGELOG 指针、§1–§4 与托管块保留', () => {
  const raw = readFileSync(AGENTS_PATH, 'utf8')
  const bytes = Buffer.byteLength(raw, 'utf8')
  assert.ok(bytes <= 16000, `AGENTS.md 必须 ≤16000 字节，实际 ${bytes}`)
  assert.equal(/^##\s*5[.、\s]/m.test(raw), false, 'AGENTS.md 不得再保留 §5 标题')
  assert.equal(/^- 20\d\d-\d\d-\d\d：/m.test(raw), false, 'AGENTS.md 不得再含 CHANGELOG 日期流水条目')
  assert.ok(raw.includes('docs/teamflow/CHANGELOG.md'), 'AGENTS.md 必须含指向 docs/teamflow/CHANGELOG.md 的指针')
  assert.ok(
    /变更记录[^\n]*docs\/teamflow\/CHANGELOG\.md/.test(raw) || raw.includes('历史变更按需查阅'),
    '§2 文档索引必须保留指向 CHANGELOG 的索引行',
  )
  assert.equal(existsSync(CHANGELOG_PATH), true, 'docs/teamflow/CHANGELOG.md 必须真实存在')

  const headings = [
    '## 1. 产品是什么',
    '## 2. 文档索引（按职责）',
    '## 3. 团队角色与标准流程',
    '## 4. 工程约定',
  ]
  let lastIndex = -1
  for (const heading of headings) {
    const at = raw.indexOf(heading)
    assert.ok(at > lastIndex, `AGENTS.md 必须保留 ${heading} 且位于前一节之后`)
    lastIndex = at
  }
  // §1–§4 正文非空：取每个标题到下一节标题之间的片段，要求有正文字符。
  for (let i = 0; i < headings.length; i++) {
    const start = raw.indexOf(headings[i]) + headings[i].length
    const end = i + 1 < headings.length ? raw.indexOf(headings[i + 1]) : raw.indexOf('<!-- teamflow:begin -->')
    const body = raw.slice(start, end).trim()
    assert.ok(body.length > 0, `${headings[i]} 正文不得为空`)
  }
  // 宿主/团队协作托管块必须保留且含关键职责行。
  const begin = raw.indexOf('<!-- teamflow:begin -->')
  const end = raw.indexOf('<!-- teamflow:end -->')
  assert.ok(begin >= 0 && end > begin, 'AGENTS.md 必须保留 teamflow 托管块 begin/end 标记')
  const block = raw.slice(begin, end)
  assert.ok(block.includes('TeamFlow 托管区'), '托管块必须保留 TeamFlow 托管区标题')
  assert.ok(block.includes('docs/teamflow/'), '托管块必须保留团队文档根说明')
  assert.ok(block.includes('logs/teamflow/'), '托管块必须保留运行日志说明')
  assert.equal(raw.includes('R88 计划分配模型 solo / team'), false, 'AGENTS.md 不得回抄 r88 CHANGELOG 正文')
})

test('r89-qa-08 docs/teamflow/CHANGELOG.md 保留 25 条历史正文（最早 + r83 + r88 逐字且有序）', () => {
  const raw = readFileSync(CHANGELOG_PATH, 'utf8')
  assert.ok(raw.startsWith('# 变更记录（CHANGELOG）'), 'CHANGELOG.md 必须以变更记录标题开头')
  const entries = raw.split('\n').filter((line) => /^- \d{4}-\d{2}-\d{2}：/.test(line))
  assert.ok(entries.length >= 25, `CHANGELOG.md 必须保留至少 25 条历史日期流水，实际 ${entries.length}`)
  const legacyDigest = createHash('sha256').update(entries.slice(0, 25).join('\n') + '\n', 'utf8').digest('hex')
  assert.equal(legacyDigest, '569d4e3873074ddafd73884b3671f380be9b8a14048b21ceb3ce8704171aaa28', '前 25 条历史流水必须逐字同序迁出（黄金摘要不符）')
  assert.equal(entries[0], '- 2026-10-30：创建本文件（TeamFlow 脚手架）。', '最早条目必须逐字保留')
  const r83At = raw.indexOf('- 2026-12-18：R83 删除队长常驻提示词第 5 条并重排规则')
  const r88At = raw.indexOf('- 2026-12-22：R88 计划分配模型 solo / team')
  assert.ok(r83At > 0, 'CHANGELOG.md 必须含 r83 条目的完整正文')
  assert.ok(r88At > r83At, 'CHANGELOG.md 必须含 r88 条目正文且位于 r83 之后')
  const r83Line = raw.split('\n').find((line) => line.startsWith('- 2026-12-18：R83 删除队长常驻提示词第 5 条并重排规则')) ?? ''
  const r88Line = raw.split('\n').find((line) => line.startsWith('- 2026-12-22：R88 计划分配模型 solo / team')) ?? ''
  assert.ok(r83Line.includes('src/host/prompt.ts:57'), 'r83 条目正文必须保留其证据行号')
  assert.ok(r88Line.includes('src/host/plan/allocation.ts'), 'r88 条目正文必须保留其新增模块说明')
  assert.ok(raw.indexOf('2026-10-30：创建本文件') < r83At, '最早条目必须位于 r83 之前（顺序未打乱）')
})
