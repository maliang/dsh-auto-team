/**
 * r66 QA-02：门禁悬空自愈的**真机回归**（t2）。
 *
 * 与 `test/r66-stuck-gate.test.ts`（t1 的纯判定/单步单测）互补：本文件用**真 `RunsStore` + 真 `tick`**
 * 复现 r65 的真实事故现场 —— 回执已经把 `evidence.exitCode = 0` 落进 run、也给下游发了上游直投，
 * 但任务停在 `gate`，下游永远 blocked，计划永远 dispatching，只能靠队长手工 `auto_team_receipt` 救场。
 *
 * 每条断言都钉住一个「改回错误实现就变红」的判据：
 *  - ① tick 里摘掉 `advanceStuckGates` → t1 仍是 gate、下游仍 blocked，本文件第一条直接红；
 *  - ① 去掉 `stuckGateKeyOf` 幂等守卫 → 把状态回灌成 gate 再 tick 会二次收尾（changed=1、盘面被重写）；
 *  - ① 自愈不落盘（只改内存）→ 第二个用例读盘仍是 gate；
 *  - ② rework 必须 +1 attempts 且带退出码/证据尾部；把 `applyReceipt` 换成只改 status 的实现 → 红；
 *  - ③ 陈旧快照（tick 前 load）在自愈后回写必须撞 CAS；把 `expectRev` 守卫删掉 → 终态被抹回 gate；
 *  - ① 连续两次 tick 字节完全一致 → 任何多余的 save（哪怕内容等价）都会红。
 *
 * 全程临时目录、固定 NOW，不依赖网络/当前目录/执行顺序。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GateEvidence, MemberBinding, Plan, PlanTask, TaskReview } from '../src/shared/types.ts'
import {
  RUN_STATE_VERSION,
  RunsStore,
  StaleWriteError,
  type RunState,
  type UsageRecord,
} from '../src/host/store.ts'
import { reworkCardText } from '../src/host/team/dispatch.ts'
import { createMemberWatcher, type HostMember } from '../src/host/team/watcher.ts'

const NOW = 1_800_000_000_000
const SESSION = 'sess-r66-e2e'
const RUN = 'run-r66-e2e'
const MARK = '【门禁悬空】'

function makeTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'gate',
    ...overrides,
  }
}

function evidenceOf(exitCode: number | null, taskId = 't1', tail = ''): GateEvidence {
  return { taskId, command: 'pnpm typecheck', exitCode, tail, artifacts: [], at: NOW - 1_000 }
}

function makePlan(tasks: PlanTask[], overrides: Partial<Plan> = {}): Plan {
  return {
    runId: RUN,
    sessionId: SESSION,
    createdAt: NOW - 60_000,
    status: 'dispatching',
    tasks,
    maxConcurrent: 3,
    ...overrides,
  }
}

function makeState(tasks: PlanTask[], overrides: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: makePlan(tasks),
    plannedAt: NOW - 60_000,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...overrides,
  }
}

function withStore(run: (store: RunsStore, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r66-e2e-'))
  const store = new RunsStore(dir)
  return run(store, dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

/** 盘上 run JSON 的原始字节：幂等判据不做「结构相等」的宽松比较，要的就是一个字节都没动。 */
function bytesOf(dir: string): Buffer {
  const file = readdirSync(dir).find((name) => name.endsWith('.json'))
  assert.ok(file, 'run JSON 必须已经落盘')
  return readFileSync(join(dir, file))
}

function watcherOf(
  store: RunsStore,
  onDispatchTick: () => Promise<void> = async () => {},
  members: HostMember[] = [],
) {
  return createMemberWatcher({
    store,
    listMembers: async () => members,
    now: () => NOW,
    stallMs: 600_000,
    onDispatchTick,
  })
}

function noticeBodies(state: RunState): string[] {
  return state.messages
    .filter((message) => message.body.startsWith(MARK))
    .map((message) => message.body)
}

/* ------------------- ① 真机事故：gate + exit 0 必须自愈，且重放零改动 ------------------- */

test('r66-e2e① 事故复现：t1 gate+exit0 → done、下游 blocked→pending、自愈补推派发', async () => {
  await withStore(async (store, dir) => {
    const binding: MemberBinding = {
      taskId: 't1',
      roleId: 'dev',
      memberId: 'm-alive',
      name: 'dev-t1',
      spawnedAt: NOW - 10_000,
    }
    store.save(
      makeState(
        [
          makeTask('t1', { evidence: evidenceOf(0, 't1', 'tsc exit 0') }),
          // 真机现场：t6 依赖 t3，t3 永远停在 gate ⇒ t6 永远 blocked。
          makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
        ],
        { bindings: [binding] },
      ),
    )

    let dispatchCalls = 0
    const watcher = watcherOf(
      store,
      async () => {
        dispatchCalls += 1
      },
      // 回灌重放那一步必须有一个**活着**的成员：否则存活对账会把 gate 判成 interrupted
      // （那是 reconcileMembers 的既有语义，与本卡的幂等判据无关）。
      [{ id: 'm-alive', name: 'dev-t1', status: 'alive' }],
    )

    const changed = await watcher.tick()
    assert.equal(changed, 1, '自愈必须计入本拍变更（否则 dispatchAfterHeal 不触发）')
    assert.equal(dispatchCalls, 2, '开头一次 + 自愈后补推一次')

    const healed = store.load(RUN)
    assert.ok(healed, 'run 必须还在盘上')
    assert.equal(healed.plan.tasks[0]?.status, 'done', '证据已落盘却停在 gate 的任务必须被兜底收尾')
    assert.equal(healed.plan.tasks[1]?.status, 'pending', '下游必须从 blocked 变 pending（t6 永远 blocked 的现场）')
    assert.deepEqual(noticeBodies(healed), [`${MARK}t1 已有 exit 0 证据，自动收尾为 done`])

    // 第二次 tick：没有人再推进 ⇒ 零改动、盘面字节不变。
    const before = bytesOf(dir)
    const second = await watcher.tick()
    assert.equal(second, 0, '重放必须零改动')
    assert.deepEqual(bytesOf(dir), before, '零改动的 tick 不许重写盘面')
    assert.equal(dispatchCalls, 3, '无自愈时只该有开头那一次派发')

    // r90 迁移：状态被人为/旧快照回灌成 gate，但 evidence 与活动账本还在。
    // 旧实现凭 `messageId === stuckGateKeyOf(task)` 跳过 → 任务永远停在 gate；现在必须真的收尾，
    // 且同一 attempts 的活动账本不得重复写、attempts 不得被偷扣。真正收口之后下一拍才零改动。
    const replay = store.load(RUN)
    assert.ok(replay)
    store.save({
      ...replay,
      plan: {
        ...replay.plan,
        tasks: replay.plan.tasks.map((task) => (task.id === 't1' ? { ...task, status: 'gate' as const } : task)),
      },
    })
    const replayed = await watcher.tick()
    assert.equal(replayed, 1, '任务仍在 gate 时必须重新推进，不能凭账本键存在就跳过')
    const afterReplay = store.load(RUN)
    assert.ok(afterReplay)
    assert.equal(afterReplay.plan.tasks[0]?.status, 'done', '重放必须把任务带离 gate 落 done')
    assert.equal(afterReplay.plan.tasks[0]?.attempts ?? 0, 0, 'done 收尾不得偷扣返工次数')
    assert.deepEqual(noticeBodies(afterReplay), [`${MARK}t1 已有 exit 0 证据，自动收尾为 done`], '活动账本不得重复写')
    const bytesAfterReplay = bytesOf(dir)
    assert.equal(await watcher.tick(), 0, '真正收口后的下一拍必须零改动')
    assert.deepEqual(bytesOf(dir), bytesAfterReplay, '零改动的 tick 不许产生任何写盘')
  })
})

test('r66-e2e① 唯一任务自愈后计划收口（terminated + finishedAt），再 tick 字节不变', async () => {
  await withStore(async (store, dir) => {
    store.save(makeState([makeTask('t1', { evidence: evidenceOf(0) })]))

    const watcher = watcherOf(store)
    assert.equal(await watcher.tick(), 1)

    const healed = store.load(RUN)
    assert.ok(healed)
    assert.equal(healed.plan.tasks[0]?.status, 'done')
    assert.equal(healed.plan.status, 'terminated', '全部结清后计划必须能收口（不再永远 dispatching）')
    assert.equal(typeof healed.finishedAt, 'number', '收口必须与结束时刻同一次落盘')

    const before = bytesOf(dir)
    assert.equal(await watcher.tick(), 0)
    assert.deepEqual(bytesOf(dir), before)
  })
})

test('r66-e2e① reviewPolicy=code + src 写域 → review，下游继续 blocked', async () => {
  await withStore(async (store) => {
    store.save(
      makeState([
        makeTask('t1', {
          evidence: evidenceOf(0),
          writeScopes: ['src/host/team/watcher.ts'],
        }),
        makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
      ]),
    )
    const watcher = createMemberWatcher({
      store,
      listMembers: async () => [],
      now: () => NOW,
      stallMs: 600_000,
      reviewPolicy: 'code',
    })

    assert.equal(await watcher.tick(), 1)
    const healed = store.load(RUN)
    assert.ok(healed)
    assert.equal(healed.plan.tasks[0]?.status, 'review', '与正常回执同一口径：src 改动先转人工验收')
    assert.equal(healed.plan.tasks[0]?.review?.by, 'gate')
    assert.match(healed.plan.tasks[0]?.review?.reasons?.[0] ?? '', /退出码 0/)
    // review 不是终态：写域继续占着、下游继续 blocked（与 applyReceipt 的既有语义一致）。
    assert.equal(healed.plan.tasks[1]?.status, 'blocked')
    assert.deepEqual(noticeBodies(healed), [`${MARK}t1 已有 exit 0 证据，自动收尾为 review（待人工验收）`])
  })
})

/* -------------------------- ② 失败分支：exit 1 → rework + 证据 -------------------------- */

test('r66-e2e② exit 1 → rework、attempts+1、证据消息恰一条（含退出码与尾部）', async () => {
  await withStore(async (store) => {
    const tail = "src/host/x.ts(12,3): error TS2304: Cannot find name 'foo'"
    store.save(makeState([makeTask('t1', { evidence: evidenceOf(1, 't1', tail) })]))

    const watcher = watcherOf(store)
    assert.equal(await watcher.tick(), 1)

    const healed = store.load(RUN)
    assert.ok(healed)
    const task = healed.plan.tasks[0]
    assert.equal(task?.status, 'rework', 'exit 1 必须走 fail 分支（不许当 complete）')
    assert.equal(task?.attempts, 1, '返工必须 +1 attempts')
    assert.equal(task?.evidence?.exitCode, 1)

    const reworkMessages = healed.messages.filter(
      (message) => message.from === 'member' && message.taskId === 't1' && message.body.includes('返工第 1/'),
    )
    assert.equal(reworkMessages.length, 1, '返工消息必须恰好一条（applyReceipt 是唯一写点）')
    assert.match(reworkMessages[0]?.body ?? '', /证据：exit=1/)
    assert.ok(reworkMessages[0]?.body.includes(tail), '返工消息必须带证据尾部，成员才知道改哪里')
    assert.deepEqual(noticeBodies(healed), [`${MARK}t1 已有 exit 1 证据，自动收尾为 rework`])

    // 返工卡由既有派发路径生成（本文件不另写投递）：卡片正文必须带退出码与证据尾部。
    const card = reworkCardText(task!, 3)
    assert.match(card, /退出码：1/)
    assert.ok(card.includes(tail), '返工卡必须带证据尾部')

    // 再 tick：不许重复返工（attempts 不许涨、返工消息不许变两条）。
    await watcher.tick()
    const after = store.load(RUN)
    assert.ok(after)
    assert.equal(after.plan.tasks[0]?.attempts, 1, '重放不许二次扣返工次数')
    assert.equal(
      after.messages.filter((message) => message.body.includes('返工第 1/')).length,
      1,
      '重放不许追加第二条返工消息',
    )
  })
})

/* ----------------------- ③ 并发窗口：陈旧快照不许抹掉自愈终态 ----------------------- */

test('r66-e2e③ tick 前的陈旧快照回写必须撞 CAS；以盘上真值重放后终态与 usage 都存活', async () => {
  await withStore(async (store) => {
    const review: TaskReview = {
      verdict: 'pass',
      at: NOW - 5_000,
      by: 'captain',
      reasons: ['人工验收：接口保持兼容'],
    }
    store.save(
      makeState([
        makeTask('t1', { evidence: evidenceOf(0) }),
        makeTask('t2', { status: 'review', review }),
      ]),
    )

    // 锁外 load 的陈旧快照 = review/usage 投影的输入（bridge.refreshUsage 同款窗口）。
    const stale = store.load(RUN)
    assert.ok(stale)
    const staleRev = stale.rev

    const watcher = watcherOf(store)
    assert.equal(await watcher.tick(), 1)
    const healed = store.load(RUN)
    assert.ok(healed)
    assert.equal(healed.plan.tasks[0]?.status, 'done')
    assert.ok((healed.rev ?? 0) > (staleRev ?? 0), '自愈必须推进 rev，陈旧写盘才有可判据')

    const usage: UsageRecord = {
      attribution: 'per-member',
      byMember: {},
      byTask: { t2: { input: 30, output: 12, total: 42, calls: 2 } },
      total: { input: 30, output: 12, total: 42, calls: 2 },
      updatedAt: NOW,
    }
    const projected: RunState = {
      ...stale,
      usage,
      plan: {
        ...stale.plan,
        tasks: stale.plan.tasks.map((task) =>
          task.id === 't2'
            ? { ...task, review: { ...review, reasons: [...review.reasons, '人工补充：并发窗口重放'] } }
            : task,
        ),
      },
    }

    // 后写的旧快照（t1 那一份还是 gate）：必须被 CAS 拒绝，而不是把已 done 的终态抹回中间态。
    assert.throws(
      () => store.save(projected, { expectRev: staleRev }),
      (error: unknown) => {
        assert.ok(error instanceof StaleWriteError, '陈旧写盘必须抛 StaleWriteError')
        assert.equal(error.code, 'STALE_WRITE')
        return true
      },
      '锁外 load→save 的窗口必须由 expectRev 兜住（删掉守卫这里会静默覆盖）',
    )
    // 被拒绝后盘上终态必须原样存活。
    const afterReject = store.load(RUN)
    assert.ok(afterReject)
    assert.equal(afterReject.plan.tasks[0]?.status, 'done', '被拒的陈旧写盘不许碰到自愈终态')
    assert.equal(afterReject.usage, undefined, '被拒的写盘不许留下半份 usage')

    // 标准重试：以盘上真值为基座重放同一投影 —— review/usage 与自愈终态两边都存活。
    const fresh = store.load(RUN)
    assert.ok(fresh)
    const retried: RunState = {
      ...fresh,
      usage,
      plan: {
        ...fresh.plan,
        tasks: fresh.plan.tasks.map((task) =>
          task.id === 't2'
            ? { ...task, review: { ...review, reasons: [...review.reasons, '人工补充：并发窗口重放'] } }
            : task,
        ),
      },
    }
    store.save(retried, { expectRev: fresh.rev })

    const final = store.load(RUN)
    assert.ok(final)
    assert.equal(final.plan.tasks[0]?.status, 'done', '重放不许把自愈终态抹回 gate')
    assert.equal(final.plan.tasks[1]?.status, 'review')
    assert.match(final.plan.tasks[1]?.review?.reasons?.join('|') ?? '', /并发窗口重放/)
    assert.equal(final.usage?.total?.total, 42, 'usage 投影必须落盘')
  })
})
