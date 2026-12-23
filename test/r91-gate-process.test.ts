/**
 * r91-t2：门禁执行层（gate.ts）的超时语义。
 *
 * 事故：gateTimeoutMs=180000 的配置下，验收命令 3m20s 正常跑完却被判超时；且旧实现超时只
 * `child.kill('SIGKILL')` 杀 shell，后台脚本成孤儿继续跑并占着 stdout 管道，`close` 迟迟不来，
 * runGate 的 resolve 无界。这里把四条可观察行为锁死：
 *  1. 超时必须终止整棵进程树（不留孤儿）；
 *  2. 超时后 runGate/defaultGateExec 在 timeoutMs+≤1s 左右必有界 resolve（不依赖 close）；
 *  3. 超时与真实非 0 用结构化字段区分（outcome.timedOut / evidence.timeout）；
 *  4. evidence.at 记录的是门禁**结束**时刻，不是开始时刻。
 *
 * 未修代码上这些断言必须先红（红证见回执）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GateEvidence, PlanTask } from '../src/shared/types.ts'
import { defaultGateExec, runGate, type GateExec, type GateOutcome } from '../src/host/gate/gate.ts'

const WINDOWS = process.platform === 'win32'
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 给一个 Promise 加超时上限；正常返回时清掉定时器，避免测试进程被悬空 timer 拖住。 */
async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function makeTask(acceptance = 'pnpm typecheck'): PlanTask {
  return {
    id: 't1',
    title: '实现',
    roleId: 'dev',
    dependsOn: [],
    acceptance,
    status: 'running',
  }
}

function makeDirs(): { cwd: string; artifactsDir: string; cleanup(): void } {
  const cwd = mkdtempSync(join(tmpdir(), 'auto-team-r91-gate-cwd-'))
  const artifactsDir = mkdtempSync(join(tmpdir(), 'auto-team-r91-gate-art-'))
  return {
    cwd,
    artifactsDir,
    cleanup: () => {
      rmSync(cwd, { recursive: true, force: true })
      rmSync(artifactsDir, { recursive: true, force: true })
    },
  }
}

/** 列出命令行里带 marker 的进程（shell 与后台 bash 都会把自己的整条命令行暴露在 ps args 里）。 */
function processesWithMarker(marker: string): string[] {
  let out = ''
  try {
    out = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' })
  } catch {
    return []
  }
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && line.includes(marker))
}

/** 清理红证路径里残留的孤儿（修好后这里应当匹配不到任何进程）。 */
function killOrphans(marker: string): void {
  for (const line of processesWithMarker(marker)) {
    const pid = Number(line.split(/\s+/)[0])
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* 进程已退出 */
    }
  }
  // 兜底：有些 shell 会再 fork 一层，pkill 再扫一遍命令行。
  try {
    execFileSync('pkill', ['-9', '-f', marker], { stdio: 'ignore' })
  } catch {
    /* 没有残留（pkill 退出 1） */
  }
}

async function waitNoMarker(marker: string, timeoutMs = 1500): Promise<string[]> {
  const deadline = Date.now() + timeoutMs
  let left = processesWithMarker(marker)
  while (left.length > 0 && Date.now() < deadline) {
    await sleep(50)
    left = processesWithMarker(marker)
  }
  return left
}

test('r91：超时终止整棵进程树，后台孙进程不留孤儿', { skip: WINDOWS }, async () => {
  const dirs = makeDirs()
  const marker = `R91_ORPHAN_${process.pid}_${Date.now()}`
  const command = `bash -c 'sleep 20; echo ${marker}' & sleep 20`
  const logPath = join(dirs.artifactsDir, 'orphan.log')
  let pending: Promise<{ code: number | null; tail: string; timedOut?: boolean }> | null = null
  try {
    const started = Date.now()
    pending = defaultGateExec(command, { cwd: dirs.cwd, timeoutMs: 300, logPath })
    const raced = await withDeadline(pending, 3000)
    const elapsed = Date.now() - started
    assert.notEqual(
      raced,
      null,
      `超时后执行器必须有限 resolve（${elapsed}ms 仍未返回；旧实现只杀 shell，孤儿占着 stdout 导致 close 不来）`,
    )
    assert.equal(raced!.code, null, '超时返回的退出码必须是 null，不能是 0')
    assert.equal(raced!.timedOut, true, '超时必须显式标记 timedOut=true，供上层区分超时与真实非 0')

    const leftovers = await waitNoMarker(marker)
    if (leftovers.length > 0) killOrphans(marker)
    assert.deepEqual(leftovers, [], `超时后进程树内仍有残留进程：\n${leftovers.join('\n')}`)
  } finally {
    killOrphans(marker)
    if (pending) await pending.catch(() => {})
    dirs.cleanup()
  }
})

test('r91：超时后 defaultGateExec 在 timeoutMs+≤1s 左右有界 resolve（不再等 close）', { skip: WINDOWS }, async () => {
  const dirs = makeDirs()
  const marker = `R91_BOUNDED_${process.pid}_${Date.now()}`
  // 复合命令：shell 会 fork 一个 sleep 子进程并等它；旧实现只杀 shell，sleep 继承 stdout 管道。
  const command = `echo start; sleep 20; echo ${marker}`
  const logPath = join(dirs.artifactsDir, 'bounded.log')
  const timeoutMs = 250
  let pending: Promise<{ code: number | null; tail: string; timedOut?: boolean }> | null = null
  try {
    const started = Date.now()
    pending = defaultGateExec(command, { cwd: dirs.cwd, timeoutMs, logPath })
    const raced = await withDeadline(pending, 4000)
    const elapsed = Date.now() - started
    assert.notEqual(
      raced,
      null,
      `门禁超时后必须在 timeoutMs+1s 内 resolve，实际等了 ${elapsed}ms 仍未返回（旧实现无界等待 close）`,
    )
    assert.ok(
      elapsed <= timeoutMs + 1000 + 300,
      `超时 resolve 应在 timeoutMs+1s（含调度余量）内：timeoutMs=${timeoutMs}, 实际 ${elapsed}ms`,
    )
    assert.equal(raced!.code, null)
    assert.equal(raced!.timedOut, true)
    assert.match(raced!.tail, /超时/, '超时说明必须出现在证据尾部')
  } finally {
    killOrphans(marker)
    if (pending) await pending.catch(() => {})
    dirs.cleanup()
  }
})

test('r91：runGate 结构化区分「超时被杀」与真实非 0 / 外部信号（不误标）', async () => {
  const dirs = makeDirs()
  try {
    const timedOutExec: GateExec = async () => ({
      code: null,
      tail: '超时（50ms）已强制终止进程树',
      timedOut: true,
    })
    const timedOut = await runGate(makeTask(), {
      cwd: dirs.cwd,
      artifactsDir: dirs.artifactsDir,
      now: 1_700_000_000_000,
      exec: timedOutExec,
    })
    assert.equal(timedOut.ok, false, '超时绝不能判为通过')
    assert.equal(timedOut.timedOut, true, 'outcome.timedOut 必须为 true')
    assert.equal(timedOut.evidence.exitCode, null)
    const evidence: GateEvidence = timedOut.evidence
    assert.equal(evidence.timeout, true, 'evidence.timeout 必须为 true（超时标记）')

    const nonZeroExec: GateExec = async () => ({ code: 2, tail: '2 tests failed' })
    const nonZero = await runGate(makeTask(), {
      cwd: dirs.cwd,
      artifactsDir: dirs.artifactsDir,
      now: 1_700_000_000_000,
      exec: nonZeroExec,
    })
    assert.equal(nonZero.ok, false)
    assert.equal(nonZero.evidence.exitCode, 2)
    assert.notEqual(nonZero.timedOut, true, '真实非 0 不得被标成超时')
    assert.equal(nonZero.evidence.timeout, undefined, '真实非 0 的 evidence 不得带 timeout 标记')

    const signalExec: GateExec = async () => ({ code: null, tail: 'killed by SIGTERM' })
    const signal = await runGate(makeTask(), {
      cwd: dirs.cwd,
      artifactsDir: dirs.artifactsDir,
      now: 1_700_000_000_000,
      exec: signalExec,
    })
    assert.equal(signal.ok, false)
    assert.notEqual(signal.timedOut, true, '仅 code=null 不足以断言超时（也可能是外部信号）')
    assert.equal(signal.evidence.timeout, undefined, '没有超时标记的 code=null 不得被标成 timeout')
  } finally {
    dirs.cleanup()
  }
})

test('r91：evidence.at 记录门禁结束时刻，不是开始时刻', async () => {
  const dirs = makeDirs()
  try {
    const started = Date.now()
    const slowExec: GateExec = async () => {
      await sleep(160)
      return { code: 0, tail: 'ok' }
    }
    const outcome = await runGate(makeTask(), {
      cwd: dirs.cwd,
      artifactsDir: dirs.artifactsDir,
      now: () => Date.now(),
      exec: slowExec,
    })
    const ended = Date.now()
    assert.equal(outcome.ok, true)
    assert.ok(
      outcome.evidence.at >= started + 120,
      `evidence.at 应是门禁结束时刻（旧实现取的是开始时刻）：started=${started}, at=${outcome.evidence.at}, ended=${ended}`,
    )
    assert.ok(outcome.evidence.at <= ended + 20, `evidence.at 不应晚于返回时刻：at=${outcome.evidence.at}, ended=${ended}`)
  } finally {
    dirs.cleanup()
  }
})

test('r91：runGate + 真执行器超时 → timeout 标记、结束时刻、有限时间返回', { skip: WINDOWS }, async () => {
  const dirs = makeDirs()
  const marker = `R91_E2E_${process.pid}_${Date.now()}`
  const acceptance = `bash -c 'sleep 20; echo ${marker}' & sleep 20`
  const timeoutMs = 250
  let pending: Promise<GateOutcome> | null = null
  try {
    const started = Date.now()
    pending = runGate(makeTask(acceptance), {
      cwd: dirs.cwd,
      artifactsDir: dirs.artifactsDir,
      timeoutMs,
      now: () => Date.now(),
    })
    const raced = await withDeadline(pending, 4000)
    const elapsed = Date.now() - started
    assert.notEqual(raced, null, `runGate 超时后必须有限时间 resolve，实际等了 ${elapsed}ms`)
    assert.ok(elapsed <= timeoutMs + 1000 + 300, `runGate 超时 resolve 应在 timeoutMs+1s 左右，实际 ${elapsed}ms`)
    assert.equal(raced!.ok, false)
    assert.equal(raced!.timedOut, true)
    assert.equal(raced!.evidence.timeout, true)
    assert.equal(raced!.evidence.exitCode, null)
    assert.ok(
      raced!.evidence.at >= started + 150,
      `超时证据的 at 应是结束时刻而不是开始时刻（started=${started}, at=${raced!.evidence.at}）`,
    )
  } finally {
    killOrphans(marker)
    if (pending) await pending.catch(() => {})
    dirs.cleanup()
  }
})

test('r91：真实非 0 命令的 defaultGateExec 照旧返回退出码与 timedOut=false', { skip: WINDOWS }, async () => {
  const dirs = makeDirs()
  try {
    const result = await defaultGateExec(`echo boom; exit 7`, {
      cwd: dirs.cwd,
      timeoutMs: 5000,
      logPath: join(dirs.artifactsDir, 'nonzero.log'),
    })
    assert.equal(result.code, 7)
    assert.equal(result.timedOut, false, '正常退出（即使非 0）不能被标成超时')
    assert.match(result.tail, /boom/)
  } finally {
    dirs.cleanup()
  }
})
