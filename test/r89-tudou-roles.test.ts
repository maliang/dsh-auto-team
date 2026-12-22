/**
 * r89-t2 内置角色提示词补 pstack 纪律 + legacy 历史哈希数组化 + schema 4 → 5 升级。
 *
 * 锁住四件事：
 *   1. 只有 architect/dev/qa/docs/reviewer 追加了各自整行纪律句（末尾、恰一次），其余 6 个角色不受污染；
 *   2. LEGACY_BUILTIN_ROLE_HASHES 每字段是非空无重复的 64 位 hex 数组，5 个目标的 prompt 同时保留
 *      2026-11-23 旧哈希与 r89 前哈希，当前内置 prompt 的摘要不在 legacy 数组中；
 *   3. schema=4 老 profile 的旧 prompt 会被 seed() 升到新出厂值并落 schema=5；用户改过/清空过的字段逐字保留；
 *   4. schema=3 第一批旧出厂 prompt 仍能被识别并直接升到最新，且不复活已清空的字段。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BUILTIN_ROLES,
  LEGACY_BUILTIN_ROLE_HASHES,
  isLegacyBuiltinRoleField,
} from '../src/host/roles/builtin.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import type { Role } from '../src/shared/types.ts'

const NOW = 1_700_000_000_000

const NEW_LINES: Record<string, string> = {
  architect: '- 同一约定若需说两次，就落成类型、校验、测试或脚本，不再加提示词；常驻规则只留检查抓不住的判断。',
  dev: '- 修缺陷先复现到首次出错点再改根因；触发状态本身合法就在出错处处理，不靠加守卫、吞错或重试掩盖，同类模式一并修。',
  qa: '- 断言只锁调用方/用户可观察的行为（返回值、错误、状态变化、外部效果），不锁私有辅助函数、内部调用顺序或中间数据；一条「从不发生」配一条「确实发生」。',
  docs: '- 常驻文档只留检查抓不住的硬规则；能从源码、类型或命令验证的不再抄写；历史变更只进 CHANGELOG 按需查，根文件只留一句指针。',
  reviewer: '- 只认真实产物（实跑输出、读回的值、diff）：自述、时间戳、缓存结果和「编译通过」都不算证明；引用数字必须说清它量的是什么、受什么限制。',
}

// r89 前（2026-11-23 优化版）5 个目标角色的 prompt 摘要，登记进 legacy 数组的就是它们。
const PRE_R89_HASHES: Record<string, string> = {
  architect: 'ffd6fd3ee7648bc745ce3b0fac597965e318826285ca8aab789bf3dc0050698b',
  dev: '6ee33268442551bc508fd9fbcc1494f6c886ff25fa371e4fcbc1f29e8843e075',
  qa: '5a0e8817c2500b84107b7c4e1ded84889e522226caf424a2671c879d2ecb44b5',
  docs: '49ee14ee3e7e929e2c64095d8a5a483625d22c90b13209b6888f9137a7e401b9',
  reviewer: '9a5fcdc3c1f7ed97118d49332df0b4a50553ec5b4fd5e685d866ba7aa24b6f9a',
}

// 2026-11-23 之前的第一批 5 个目标角色 prompt 哈希（既有 legacy 数组首项，只增不删）。
const OLDEST_HASHES: Record<string, string> = {
  architect: '7ccd1c88fccf2641f8e58a015ce607b947e9b981d0e6996f1dafa6ffd460697d',
  dev: '9f14fa40a278a7d189b322279f005e1a158b7204e080c62e8bdd4727e0a82a38',
  qa: '0dcb8b2326971875fec423124fcef9746d607ac79ebf3fcd44ef71971c59cef4',
  docs: 'c238dba0ce355d770a5fa8162a33ac984366b5d2c9265c740f451574b15ff5b7',
  reviewer: 'd7fb7f0c58f1f0ed3330b6988124b940438f4f85c5f36352e4996e4703a0d9ad',
}

const UNCHANGED_IDS = ['pm', 'frontend', 'backend', 'designer', 'devops', 'security']

function digest(text: string): string {
  return createHash('sha256').update(text.trim(), 'utf8').digest('hex')
}

/** r89 前的整段旧 prompt：新内置文本去掉末尾追加行即旧出厂文本。 */
function oldPromptOf(id: string): string {
  const role = BUILTIN_ROLES.find((item) => item.id === id)
  assert.ok(role?.prompt, `缺少内置角色 ${id}`)
  const line = NEW_LINES[id]
  assert.equal(role.prompt.endsWith(`\n${line}`), true, `${id} 的 prompt 必须以追加行结尾`)
  const old = role.prompt.slice(0, -(`\n${line}`.length))
  assert.equal(digest(old), PRE_R89_HASHES[id], `${id} 去掉追加行后必须逐字等于 r89 前出厂 prompt`)
  return old
}

function withRepo(fn: (repo: ReturnType<typeof createRoleRepo>, dir: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'auto-team-r89-'))
  try {
    const dir = join(root, 'roles')
    mkdirSync(dir, { recursive: true })
    fn(createRoleRepo({ dir, skillsDir: join(root, 'skills'), now: () => NOW }), dir)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function writeRole(dir: string, role: Record<string, unknown>): void {
  writeFileSync(join(dir, `${String(role.id)}.json`), `${JSON.stringify(role, null, 2)}\n`, 'utf8')
}

function readRole(dir: string, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as Record<string, unknown>
}

test('r89-role-01 只有 5 个目标角色在 prompt 末尾追加各自整行纪律句，恰一次', () => {
  assert.equal(BUILTIN_ROLES.length, 11, '不新增角色、不改数量')
  for (const [id, line] of Object.entries(NEW_LINES)) {
    const role = BUILTIN_ROLES.find((item) => item.id === id)
    assert.ok(role?.prompt, `缺少内置角色 ${id}`)
    assert.equal(role.prompt.split(line).length - 1, 1, `${id} 的追加行必须恰好出现一次`)
    assert.equal(role.prompt.endsWith(line), true, `${id} 的追加行必须在 prompt 末尾`)
    assert.equal(line.includes('\n'), false, `${id} 的追加行不得含换行`)
  }
})

test('r89-role-02 6 个不动角色的 prompt 不含任何新增纪律句（不被误改）', () => {
  for (const id of UNCHANGED_IDS) {
    const role = BUILTIN_ROLES.find((item) => item.id === id)
    assert.ok(role?.prompt, `缺少内置角色 ${id}`)
    for (const [targetId, line] of Object.entries(NEW_LINES)) {
      assert.equal(role.prompt.includes(line), false, `${id} 不得含 ${targetId} 的追加行`)
    }
  }
})

test('r89-role-03 LEGACY_BUILTIN_ROLE_HASHES：每字段非空数组、合法 64 位 hex、无重复，旧哈希并存', () => {
  assert.deepEqual(
    Object.keys(LEGACY_BUILTIN_ROLE_HASHES).sort(),
    BUILTIN_ROLES.map((role) => role.id).sort(),
    'legacy 表键集合必须与内置角色集合一致',
  )
  for (const [id, entry] of Object.entries(LEGACY_BUILTIN_ROLE_HASHES)) {
    for (const field of ['duty', 'prompt'] as const) {
      const list = entry[field]
      assert.equal(Array.isArray(list), true, `${id}.${field} 必须是数组`)
      assert.ok(list.length >= 1, `${id}.${field} 不得为空`)
      for (const hash of list) assert.match(hash, /^[0-9a-f]{64}$/, `${id}.${field} 必须是小写 64 位 hex`)
      assert.equal(new Set(list).size, list.length, `${id}.${field} 内不得重复`)
    }
  }
  for (const id of Object.keys(NEW_LINES)) {
    const entry = LEGACY_BUILTIN_ROLE_HASHES[id]
    assert.ok(entry, `缺少 ${id}`)
    assert.equal(entry.prompt.includes(PRE_R89_HASHES[id]), true, `${id} 必须登记 r89 前 prompt 哈希`)
    assert.equal(entry.prompt.includes(OLDEST_HASHES[id]), true, `${id} 不得丢掉既有旧 prompt 哈希`)
    assert.equal(entry.prompt.length, 2, `${id} 的 prompt 旧哈希应恰两条`)
  }
})

test('r89-role-04 当前内置 prompt 的摘要不得登记进任何 legacy 数组（防误覆盖同名文本）', () => {
  for (const role of BUILTIN_ROLES) {
    const entry = LEGACY_BUILTIN_ROLE_HASHES[role.id]
    assert.ok(entry, `缺少 ${role.id}`)
    assert.equal(entry.prompt.includes(digest(role.prompt ?? '')), false, `${role.id} 当前 prompt 不得出现在 legacy prompt 数组`)
  }
})

test('r89-role-05 isLegacyBuiltinRoleField：命中旧哈希为真，未知/当前摘要/乱码为假', () => {
  for (const id of Object.keys(NEW_LINES)) {
    assert.equal(isLegacyBuiltinRoleField(id, 'prompt', PRE_R89_HASHES[id]), true, `${id} r89 前哈希必须命中`)
    assert.equal(isLegacyBuiltinRoleField(id, 'prompt', OLDEST_HASHES[id]), true, `${id} 既有旧哈希必须命中`)
    const current = BUILTIN_ROLES.find((role) => role.id === id)?.prompt ?? ''
    assert.equal(isLegacyBuiltinRoleField(id, 'prompt', digest(current)), false, `${id} 当前 prompt 摘要不得命中`)
  }
  assert.equal(isLegacyBuiltinRoleField('no-such-role', 'prompt', PRE_R89_HASHES.dev), false)
  assert.equal(isLegacyBuiltinRoleField('dev', 'prompt', ''), false)
  assert.equal(isLegacyBuiltinRoleField('dev', 'prompt', 'deadbeef'), false)
})

test('r89-role-06 seed()：schema=4 的老 profile 把 5 个未改过的旧 prompt 升到新内置并落 schema=5', () => {
  withRepo((repo, dir) => {
    for (const id of Object.keys(NEW_LINES)) {
      const role = BUILTIN_ROLES.find((item) => item.id === id)
      assert.ok(role)
      writeRole(dir, {
        id,
        name: role.name,
        duty: role.duty,
        skillIds: [...role.skillIds],
        builtin: true,
        updatedAt: 1,
        prompt: oldPromptOf(id),
      })
    }
    writeFileSync(join(dir, '.seeded'), JSON.stringify({ schema: 4, at: 1 }), 'utf8')

    repo.seed()

    for (const id of Object.keys(NEW_LINES)) {
      const expected = BUILTIN_ROLES.find((item) => item.id === id)
      assert.ok(expected)
      const onDisk = readRole(dir, id)
      assert.equal(onDisk.prompt, expected.prompt, `${id} 旧出厂 prompt 必须升级到最新内置`)
      assert.equal(onDisk.duty, expected.duty, `${id} duty 保持出厂值`)
      assert.equal(onDisk.updatedAt, NOW, `${id} 升级后 updatedAt 必须刷新`)
    }
    assert.equal(JSON.parse(readFileSync(join(dir, '.seeded'), 'utf8')).schema, 5, '迁移完成必须落 schema=5')
  })
})

test('r89-role-07 seed()：schema=4 下用户改过的 prompt 与清空的字段逐字保留，其余仍升级', () => {
  withRepo((repo, dir) => {
    const builtin = (id: string): Role => {
      const role = BUILTIN_ROLES.find((item) => item.id === id)
      assert.ok(role)
      return role
    }
    // dev：prompt 被用户改过（与任何 legacy 哈希都不等），duty 仍是出厂值。
    writeRole(dir, {
      id: 'dev',
      name: builtin('dev').name,
      duty: builtin('dev').duty,
      skillIds: [...builtin('dev').skillIds],
      builtin: true,
      updatedAt: 2,
      prompt: '我的自定义开发要求',
    })
    // qa：仍是 r89 前出厂 prompt，应被升级。
    writeRole(dir, {
      id: 'qa',
      name: builtin('qa').name,
      duty: builtin('qa').duty,
      skillIds: [...builtin('qa').skillIds],
      builtin: true,
      updatedAt: 2,
      prompt: oldPromptOf('qa'),
    })
    // docs：用户清空过 prompt（文件里没有 prompt 键），不得复活。
    writeRole(dir, {
      id: 'docs',
      name: builtin('docs').name,
      duty: builtin('docs').duty,
      skillIds: [...builtin('docs').skillIds],
      builtin: true,
      updatedAt: 2,
    })
    writeFileSync(join(dir, '.seeded'), JSON.stringify({ schema: 4, at: 1 }), 'utf8')

    repo.seed()

    assert.equal(readRole(dir, 'dev').prompt, '我的自定义开发要求', '用户改过的 prompt 不得被覆盖')
    assert.equal(readRole(dir, 'qa').prompt, builtin('qa').prompt, '未改过的旧 prompt 仍需升级')
    assert.equal(readRole(dir, 'docs').prompt, undefined, '用户清空的 prompt 不得被复活')
    assert.equal(JSON.parse(readFileSync(join(dir, '.seeded'), 'utf8')).schema, 5)
  })
})

test('r89-role-08 回归：schema=3 第一批旧 pm prompt 升到最新内置，自定义保留、清空 duty 不复活', () => {
  withRepo((repo, dir) => {
    const oldPmPrompt = [
      '你负责把一句话需求变成可判定的合同：',
      '- 需求转写必须忠实：保留用户原话的要点与约束，不要替用户发明技术方案。',
      '- 每条验收标准都必须能落到一条命令或一段结构断言上；写不出验证方式的需求，先问清楚再落笔。',
      '- 验收标准必须可判定：禁止「体验良好」「尽量优化」这类给不出红绿的表述。',
      '- 明确写出「不做」与「范围外」清单，防止下游自行扩大范围。',
    ].join('\n')
    assert.equal(digest(oldPmPrompt), LEGACY_BUILTIN_ROLE_HASHES.pm?.prompt[0], '夹具必须是第一批旧出厂 pm prompt')
    writeRole(dir, {
      id: 'pm',
      name: '产品经理',
      duty: '澄清需求、拆解目标、定义验收标准与范围外事项',
      skillIds: ['prd-writing'],
      builtin: true,
      updatedAt: 1,
      prompt: oldPmPrompt,
    })
    writeRole(dir, {
      id: 'qa',
      name: 'QA 测试工程师',
      skillIds: ['testing', 'review'],
      builtin: true,
      updatedAt: 2,
      prompt: '我的自定义 QA 要求',
    })
    writeFileSync(join(dir, '.seeded'), JSON.stringify({ schema: 3, at: 1 }), 'utf8')

    repo.seed()

    const pm = BUILTIN_ROLES.find((role) => role.id === 'pm')
    assert.ok(pm)
    assert.equal(readRole(dir, 'pm').prompt, pm.prompt, '第一批旧 pm prompt 需升级到最新内置')
    assert.equal(readRole(dir, 'pm').duty, pm.duty)
    assert.equal(readRole(dir, 'qa').prompt, '我的自定义 QA 要求', '用户改过的 prompt 逐字保留')
    assert.equal(readRole(dir, 'qa').duty, undefined, '用户清空的 duty 不得被 backfill 复活')
    assert.equal(JSON.parse(readFileSync(join(dir, '.seeded'), 'utf8')).schema, 5)
  })
})
