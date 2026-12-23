/**
 * 质量门禁：把任务的 `acceptance` 命令真正跑一遍，落全量日志、裁剪尾部证据（AC-19）。
 *
 * 两个必须守住的点：
 *  1. **绝不能同步执行**：旧实现用 `spawnSync`，最长阻塞事件循环 300s —— 面板轮询停摆，
 *     前面 AC-18 的 5 秒预算直接不成立。这里改成纯 Promise + 子进程，宿主线程始终可响应。
 *  2. **内存只留尾部**：全量输出流式写 `${artifactsDir}/${taskId}.log`，内存里只保留末尾
 *     GATE_TAIL_CHARS（4000）字符作为证据；一个跑完整测试套件的门禁能输出几十 MB。
 *
 * `exec` 是注入点：超时、SIGKILL、非零退出、启动失败这些分支不必真跑 shell 就能单测，
 * 否则「超时分支」只能靠等 5 分钟或伪造系统时间。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GateEvidence, PlanTask } from '../../shared/types.ts'
import { GATE_FLUSH_TIMEOUT_MS, GATE_TAIL_CHARS, GATE_TIMEOUT_MS } from '../config.ts'
import { ACCEPTANCE_TEMPLATE_BLOCK } from '../plan/acceptance.ts'

export interface GateOutcome {
  ok: boolean
  /**
   * r91：本次门禁是否因**超时**被宿主强制终止。不是「命令返回非 0」，也不是成员失败；
   * 缺省按 false 处理（旧的注入 exec / 调用方可以不给）。
   */
  timedOut?: boolean
  evidence: GateEvidence
}

export interface GateDeps {
  cwd: string
  artifactsDir: string
  /**
   * 证据时间戳。允许直接给数字（固定时钟），也允许给取时函数（bridge 传的是
   * `deps.now ?? (() => Date.now())`）。r91 起 runGate 在门禁**结束**后采样，
   * 函数时钟拿到的才是结束时刻；数字按固定时钟原样返回（既有测试兼容）。
   */
  now?: number | (() => number)
  timeoutMs?: number
  /** 注入执行器（缺省真跑 shell）；返回 null 退出码表示超时/被信号杀，超时必须显式带 timedOut。 */
  exec?: GateExec
}

/** 执行一条验收命令的结果。退出码 null = 超时或被信号杀；timedOut=true 才表示确知是超时。 */
export interface GateExecResult {
  code: number | null
  tail: string
  /**
   * r91：是否因超时被强制终止。缺省/undefined = 非超时（真实非 0、外部信号、启动失败等），
   * 上层不得仅凭 code===null 就判成超时。
   */
  timedOut?: boolean
}

/** 执行一条验收命令：退出码 + 尾部文本 + 是否超时。退出码 null = 超时或被信号杀。 */
export type GateExec = (
  command: string,
  opts: { cwd: string; timeoutMs: number; logPath: string },
) => Promise<GateExecResult>

/**
 * 空验收命令的**原始**文案（祖先版本逐字保留）。
 *
 * 单独抽出来是为了让「旧句逐字在最前」这一条成为结构事实：AC-7 要求旧句原文在前、
 * 可直接抄的模板随后，两者拼成的才是证据尾部。
 */
export const EMPTY_ACCEPTANCE_SENTENCE = '该任务没有验收命令，需要人工确认后放行'

/**
 * 空验收时的完整证据尾部：旧句**逐字在最前**，随后追加三条可执行模板（AC-4/AC-7）。
 *
 * 模板原文只有 `ACCEPTANCE_TEMPLATE_BLOCK` 一份来源（工具提示、拒绝文案、门禁三处共用），
 * 这里只做拼接 —— 复制第二份就会让「逐字断言」在第一次改模板时互相打架。
 */
export const EMPTY_ACCEPTANCE_TAIL = `${EMPTY_ACCEPTANCE_SENTENCE}\n${ACCEPTANCE_TEMPLATE_BLOCK}`

/** 跑门禁：全量日志落盘，只把尾部带回内存。 */
export async function runGate(task: PlanTask, deps: GateDeps): Promise<GateOutcome> {
  // r91：证据时间戳是门禁**结束**时刻（不是开始）。数字 = 固定时钟；函数在结束时采样。
  const fixedNow = typeof deps.now === 'function' ? undefined : deps.now
  const clock = typeof deps.now === 'function' ? deps.now : (): number => fixedNow ?? Date.now()
  const command = (task.acceptance ?? '').trim()

  if (command === '') {
    return {
      ok: false,
      timedOut: false,
      evidence: { taskId: task.id, command, exitCode: -1, tail: EMPTY_ACCEPTANCE_TAIL, artifacts: [], at: clock() },
    }
  }

  const timeoutMs = deps.timeoutMs ?? GATE_TIMEOUT_MS
  const exec = deps.exec ?? defaultGateExec
  const logPath = join(deps.artifactsDir, `${safeFileName(task.id)}.log`)

  try {
    mkdirSync(deps.artifactsDir, { recursive: true })
  } catch {
    /* 目录已存在或被并发创建，交给下面的写日志兜底 */
  }

  let result: GateExecResult
  try {
    result = await exec(command, { cwd: deps.cwd, timeoutMs, logPath })
  } catch (error) {
    result = { code: null, tail: `验收命令执行失败：${error instanceof Error ? error.message : String(error)}` }
  }

  // 注入了假 exec 的测试可能没写日志：补一份最小日志，产物路径不能指向空气。
  if (!existsSync(logPath)) {
    try {
      writeFileSync(logPath, `# task: ${task.id}\n# command: ${command}\n# exit: ${result.code ?? 'unknown'}\n\n${result.tail}\n`, 'utf8')
    } catch {
      /* 落日志失败不影响证据结论 */
    }
  }

  // r91：只有执行器显式报告超时才打标记；真实非 0 / 外部信号 / 启动失败都不带 timeout 键。
  const timedOut = result.timedOut === true

  return {
    ok: result.code === 0,
    timedOut,
    evidence: {
      taskId: task.id,
      command,
      exitCode: result.code,
      ...(timedOut ? { timeout: true as const } : {}),
      tail: tailOf(result.tail, GATE_TAIL_CHARS),
      artifacts: [logPath],
      at: clock(),
    },
  }
}

/**
 * 缺省执行器：`spawn(command,{shell:true})` + 超时整棵进程树 SIGKILL。
 * 全量输出流进 logPath，内存只滚动保留尾部，避免大输出把宿主内存打爆。
 *
 * r91：shell 以 detached=true 起成独立进程组；超时用 `process.kill(-pid, 'SIGKILL')` 清掉整组，
 * 然后主动 destroy stdio 并**立即收口**（不等 `close`）——孤儿持有管道时 `close` 可能永远不来，
 * 这正是旧实现「3 分钟门禁超时后卡 12 秒仍不返回」的根因。Windows 无进程组，改走 taskkill /T /F。
 */
export function defaultGateExec(
  command: string,
  opts: { cwd: string; timeoutMs: number; logPath: string },
): Promise<GateExecResult> {
  return new Promise((resolve) => {
    let tail = ''
    let timedOut = false
    let settled = false
    let stream: ReturnType<typeof createWriteStream> | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    try {
      stream = createWriteStream(opts.logPath, { flags: 'w', encoding: 'utf8' })
      stream.on('error', () => {
        stream = null
      })
      stream.write(`# command: ${command}\n\n`)
    } catch {
      stream = null
    }

    const timeoutNote = `超时（${opts.timeoutMs}ms）已强制终止整个进程树`
    const finish = (code: number | null, note?: string, fromTimeout = false): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      const suffix = note ? `\n# ${note}` : ''
      const text = note ? `${note}\n${tail}` : tail
      const target = stream
      stream = null

      // 必须等写流真正 close 再 resolve：`end()` 只是把数据交给内核，立刻返回会让调用方
      // （回执/证据抽屉）读到空文件或半截日志，看起来像「验收命令没有输出」。
      // 单独跑测试看不出来，整套并行跑时这个竞态必现 —— 所以这里等事件，不等时间。
      // r91：最多等 GATE_FLUSH_TIMEOUT_MS(1s)，即便磁盘写流卡住，runGate 也在 timeoutMs+1s 内有界返回。
      let done = false
      const settle = (): void => {
        if (done) return
        done = true
        resolve({ code, tail: text, timedOut: fromTimeout })
      }
      if (!target) {
        settle()
        return
      }
      const guard = setTimeout(settle, GATE_FLUSH_TIMEOUT_MS)
      const flushed = (): void => {
        clearTimeout(guard)
        settle()
      }
      target.once('close', flushed)
      target.once('error', flushed)
      try {
        target.end(`\n# exit: ${code === null ? 'timeout-or-signal' : code}${suffix}\n`)
      } catch {
        flushed()
      }
    }

    let child: ChildProcess
    try {
      child = spawn(command, {
        cwd: opts.cwd,
        shell: true,
        // r91：POSIX 上 detached 让 shell 成为新进程组组长（pgid === pid），超时才能一次清掉
        // shell + 验收脚本 + 孙进程。Windows 没有进程组/负 pid 信号：改走 taskkill /T /F。
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      // spawn 同步抛（参数非法等）：与异步 'error' 一样收口成失败结果，不让 runGate 悬着。
      finish(null, `启动失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }

    const sink = (chunk: string): void => {
      tail = (tail + chunk).slice(-GATE_TAIL_CHARS)
      try {
        stream?.write(chunk)
      } catch {
        /* 磁盘写失败不拦证据 */
      }
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => sink(chunk))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => sink(chunk))

    timer = setTimeout(() => {
      timedOut = true
      killGateProcessTree(child)
      // 主动释放 stdio：后台孙进程若还占着管道，'close' 永远不来；超时收口不能依赖它。
      destroyChildStreams(child)
      finish(null, timeoutNote, true)
    }, opts.timeoutMs)

    child.on('error', (error: Error) => {
      finish(null, `启动失败：${error.message}`)
    })
    child.on('close', (code: number | null) => {
      if (timedOut) {
        finish(null, timeoutNote, true)
        return
      }
      finish(code)
    })
  })
}

/**
 * 超时强制终止整棵进程树。
 *
 * - POSIX：defaultGateExec 以 detached=true spawn，shell 自己是进程组组长（pgid === pid），
 *   `process.kill(-pid, 'SIGKILL')` 一次清掉整组。失败的边界：进程组已不存在、或子孙进程自行
 *   setsid/detached 逃出本组（这类守护进程任何平台都无法靠进程组清掉）。
 * - Windows 边界：没有 POSIX 进程组，也没有「负 pid」信号；用 `taskkill /pid <pid> /T /F`
 *   尽力终止整棵进程树（需要权限；进程已退出或权限不足时会失败），随后 child.kill 兜底。
 *   可能残留自行脱离进程树的孙进程，且是否成功取决于系统权限与 taskkill 是否可用。
 */
function killGateProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      /* taskkill 不可用：退回下面的单进程 kill */
    }
    try {
      child.kill('SIGKILL')
    } catch {
      /* 进程已退出 */
    }
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // 进程组已不存在（shell 先退出）或组信号失败：退回直接杀 shell（至少不再制造新孤儿）。
    try {
      child.kill('SIGKILL')
    } catch {
      /* 进程已退出 */
    }
  }
}

/** r91：超时后主动 destroy 子进程 stdio，避免孤儿持有管道让 'close' 永远不来。 */
function destroyChildStreams(child: ChildProcess): void {
  for (const s of [child.stdin, child.stdout, child.stderr]) {
    try {
      s?.destroy()
    } catch {
      /* 流已关闭 */
    }
  }
}

/** 只保留尾部 limit 字符，并显式标注前面省略了多少（AC-19 要求「不能假装是全量」）。 */
export function tailOf(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `…（前 ${text.length - limit} 字符已省略，全文见产物文件）\n${text.slice(-limit)}`
}

function safeFileName(taskId: string): string {
  const cleaned = taskId.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned === '' ? 'gate' : cleaned.slice(0, 40)
}
