#!/usr/bin/env node
// r72 真机 smoke：在临时隔离根（HOME=DSH_HOME=<iso>）里克隆 desktop profile，
// 启动第二宿主，验证 dsh-auto-team 已激活、snapshot 可用，最后清理干净。
// 契约见 docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md §7 与
// docs/teamflow/architecture/REAL-HOST-VERIFY.md。
// 只有主 agent 可以执行 --execute；默认/--dry-run 零副作用。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const PORT = 51890
export const PROFILE_NAME = 'r72smoke'
export const SESSION_ID = 'r72-smoke'
export const ISO_PREFIX = 'r72-real-host-'
export const STARTUP_TIMEOUT_MS = 60_000
export const STOP_TIMEOUT_MS = 10_000
export const PORT_RELEASE_TIMEOUT_MS = 2_000
export const POLL_INTERVAL_MS = 200
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const USAGE_HINT = '用法: node scripts/real-host-smoke.mjs [--help] [--dry-run] [--execute]'
const HELP_TEXT = `real-host smoke — 在隔离 profile 上启动第二宿主并验证 dsh-auto-team 已激活

${USAGE_HINT}

模式:
  --help      打印本用法与退出码表，exit 0；不读环境、不写盘、不启动进程
  --dry-run   缺省模式（不带参数等同 --dry-run）：只读校验前置 + 打印步骤清单；exit 0 或 3
  --execute   真实执行开关（唯一真跑开关）：克隆 profile 到临时隔离根，
              HOME=DSH_HOME=<iso>，端口写死 ${PORT}；仅主 agent 运行
  未知参数/位置参数、--execute 与 --dry-run 同给 → exit 2（无副作用）

退出码:
  0  --help 成功 / --dry-run 检查通过 / --execute 全部断言通过且清理完成
  1  宿主已启动但断言失败（日志告警、cookie、snapshot 200/roles）
  2  用法错误（未知参数、--execute 与 --dry-run 同给等）
  3  前置拒绝（宿主不可用、profile 缺失、${PORT} 被占用、隔离根不安全）
  4  宿主启动失败或 60s 内未就绪
  5  收尾残留（进程杀不掉、${PORT} 仍监听、真实 ~/.dsh/auto-team 指纹变化）

输出:
  每个检查一行 [ok]/[FAIL] <name>: <detail>；末行 [r72-smoke] PASS（stdout）
  或 [r72-smoke] FAIL code=<n> <一句话>（stderr）。不打印 cookie/token。
`

// ---------------------------------------------------------------------------
// 纯函数（可单测）
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : []
  if (args.some((a) => a === '--help' || a === '-h')) return { kind: 'help' }
  let execute = false
  let dryRun = false
  for (const a of args) {
    if (a === '--execute') execute = true
    else if (a === '--dry-run') dryRun = true
    else return { kind: 'usage', reason: `unknown argument: ${a}` }
  }
  if (execute && dryRun) return { kind: 'usage', reason: '--execute 与 --dry-run 不能同时给出' }
  return { kind: 'run', mode: execute ? 'execute' : 'dry-run' }
}

// 子进程环境：不继承父进程的 DSH_* 覆盖；HOME 与 DSH_HOME 都必须指向隔离根
// （REAL-HOST-VERIFY §3.1：只设 HOME 仍会解析到真实 ~/.dsh）。
export function buildIsolatedEnv(baseEnv, iso) {
  const env = {}
  for (const [key, value] of Object.entries(baseEnv ?? {})) {
    if (value === undefined) continue
    if (key === 'HOME' || key === 'DSH_HOME' || key === 'ELECTRON_RUN_AS_NODE') continue
    if (key.startsWith('DSH_')) continue
    env[key] = value
  }
  env.HOME = iso
  env.DSH_HOME = iso
  env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

export function extractTokenUrl(text) {
  if (typeof text !== 'string') return null
  const re = new RegExp(`http://(?:127\\.0\\.0\\.1|localhost):${PORT}/\\?token=[A-Za-z0-9._~%+=\\-]+`)
  const m = re.exec(text)
  return m ? m[0] : null
}

function serializeJar(jar) {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory() } catch { return false }
}

function isFile(p) {
  try { return fs.statSync(p).isFile() } catch { return false }
}

function exists(p) {
  try { fs.accessSync(p); return true } catch { return false }
}

// ---------------------------------------------------------------------------
// 默认依赖（真实实现）
// ---------------------------------------------------------------------------

function hostCliPresent(cliJs) {
  if (exists(cliJs)) return true
  // CLI 在 app.asar 内时普通 fs 看不到内部路径，退而检查 app.asar 存在
  const idx = cliJs.indexOf(`.asar${path.sep}`)
  if (idx >= 0) return exists(cliJs.slice(0, idx + '.asar'.length))
  return false
}

function defaultResolveHost(d) {
  const env = d.env ?? process.env
  const candidates = [
    env.DSH_HOST_BINARY,
    '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    d.home ? path.join(d.home, 'Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness') : null,
  ].filter(Boolean)
  const binary = candidates.find((p) => isFile(p))
  if (!binary) return null
  let cliJs = env.DSH_CLI_JS
  if (!cliJs) {
    const contentsDir = path.dirname(path.dirname(binary))
    cliJs = path.join(contentsDir, 'Resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  }
  if (!hostCliPresent(cliJs)) return null
  return { binary, cliJs }
}

function defaultConnectPort(port) {
  return new Promise((resolve) => {
    let settled = false
    const done = (occupied) => { if (settled) return; settled = true; socket.destroy(); resolve(occupied) }
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

function defaultHttpRequest(url, headers = {}, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http
    const req = mod.get(url, { headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => {
        const setCookie = res.headers['set-cookie'] ?? []
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          setCookie: Array.isArray(setCookie) ? setCookie : [String(setCookie)],
          body,
        })
      })
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`HTTP timeout after ${timeoutMs}ms`)))
    req.on('error', reject)
  })
}

function defaultCloneProfile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.cpSync(src, dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true })
}

function defaultPluginAdd({ binary, cliJs, profileName, repoRoot, env, cloneDir }) {
  const res = spawnSync(binary, [cliJs, 'plugin', '--profile', profileName, 'add', `file:${repoRoot}`], {
    cwd: cloneDir,
    env,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (res.error) return { ok: false, detail: `plugin add 失败: ${res.error.message}` }
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim()
  const tail = output.split('\n').slice(-6).join(' | ')
  if (res.status !== 0) return { ok: false, detail: `plugin add exit=${res.status}: ${tail}` }
  return { ok: true, detail: `plugin --profile ${profileName} add file:${repoRoot}` }
}

export function hostArgs(profileName = PROFILE_NAME) {
  return ['--profile', profileName, '--no-open', '--port', String(PORT)]
}

function defaultSpawnHost({ binary, cliJs, profileName, env, cwd }) {
  const child = spawn(binary, [cliJs, ...hostArgs(profileName)], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  let exited = null
  const push = (chunk) => {
    output += chunk
    if (output.length > 2_000_000) output = output.slice(-1_000_000)
  }
  if (child.stdout) { child.stdout.setEncoding('utf8'); child.stdout.on('data', push) }
  if (child.stderr) { child.stderr.setEncoding('utf8'); child.stderr.on('data', push) }
  child.on('exit', (code, signal) => { exited = { code, signal } })
  child.on('error', (err) => {
    push(`\n[spawn error] ${err.message}\n`)
    if (!exited) exited = { code: null, signal: null, error: err.message }
  })
  return {
    pid: child.pid ?? null,
    output: () => output,
    exitInfo: () => {
      if (exited) return exited
      if (child.exitCode !== null || child.signalCode !== null) return { code: child.exitCode, signal: child.signalCode }
      return null
    },
    kill: (signal) => { try { child.kill(signal) } catch { /* 进程已退出视为已释放 */ } },
  }
}

function defaultRemoveDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
}

// 只读递归 sha256 指纹：文件内容/相对路径/符号链接目标；目录不存在记 absent
function defaultFingerprint(dir) {
  let st
  try { st = fs.statSync(dir) } catch { return 'absent' }
  if (!st.isDirectory()) return 'not-a-directory'
  const hash = crypto.createHash('sha256')
  const walk = (rel) => {
    const abs = rel ? path.join(dir, rel) : dir
    const entries = fs.readdirSync(abs, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name
      const childAbs = path.join(dir, childRel)
      if (entry.isDirectory()) { hash.update(`d ${childRel}\n`); walk(childRel) }
      else if (entry.isSymbolicLink()) { hash.update(`l ${childRel} -> ${fs.readlinkSync(childAbs)}\n`) }
      else if (entry.isFile()) { hash.update(`f ${childRel} `); hash.update(fs.readFileSync(childAbs)); hash.update('\n') }
    }
  }
  walk('')
  return `sha256:${hash.digest('hex')}`
}

function makeDefaults() {
  return {
    env: process.env,
    repoRoot: REPO_ROOT,
    home: null,
    tmpDir: null,
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    resolveHost: defaultResolveHost,
    connectPort: defaultConnectPort,
    httpRequest: defaultHttpRequest,
    cloneProfile: async (src, dest) => defaultCloneProfile(src, dest),
    pluginAdd: async (ctx) => defaultPluginAdd(ctx),
    spawnHost: defaultSpawnHost,
    removeDir: async (dir) => defaultRemoveDir(dir),
    fingerprint: async (dir) => defaultFingerprint(dir),
  }
}

// ---------------------------------------------------------------------------
// 前置校验（只读）
// ---------------------------------------------------------------------------

async function preflight(d) {
  const results = []
  const push = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail })

  const nodeMajor = Number(process.versions.node.split('.')[0])
  push('node', nodeMajor >= 22, `v${process.versions.node}（需要 >=22）`)

  let host = null
  try { host = d.resolveHost(d) } catch { host = null }
  push('host', Boolean(host), host ? `${host.binary} + ${host.cliJs}` : '找不到 DeepSeek Harness 应用 / dsh CLI（bin.js）')

  const profileDir = path.join(d.home, '.dsh', 'profiles', 'desktop')
  push('profile', isDir(profileDir), profileDir)

  const repoOk = isDir(path.join(d.repoRoot, 'src'))
    && isFile(path.join(d.repoRoot, 'docs', 'teamflow', 'architecture', 'REAL-HOST-VERIFY.md'))
  push('repo', repoOk, d.repoRoot)

  let portBusy = true
  try { portBusy = await d.connectPort(PORT) } catch { portBusy = true }
  push(`port ${PORT}`, !portBusy, portBusy ? `127.0.0.1:${PORT} 已被占用` : `127.0.0.1:${PORT} 空闲（只读探测）`)

  let tmpOk = false
  try {
    tmpOk = isDir(d.tmpDir) && fs.realpathSync(d.tmpDir) !== fs.realpathSync(d.home)
  } catch { tmpOk = false }
  push('tmpdir', tmpOk, d.tmpDir)

  return { results, ok: results.every((r) => r.ok), host, profileDir }
}

function printSteps(d) {
  d.stdout(`[would] 1. 前置校验: ~/.dsh/profiles/desktop 存在、端口 ${PORT} 空闲、宿主可用；隔离根尚未创建`)
  d.stdout(`[would] 2. 克隆 profile: cp -a ~/.dsh/profiles/desktop <iso>/profiles/${PROFILE_NAME}（--execute 时）`)
  d.stdout('[would] 3. 隔离环境: mkdtemp <tmpDir>/r72-real-host-XXXXXX；子进程 HOME=<iso> 且 DSH_HOME=<iso>，不碰真实 ~/.dsh')
  d.stdout(`[would] 4. 安装当前仓库: 宿主 CLI plugin --profile ${PROFILE_NAME} add file:<repo>（只写 <iso> 内）`)
  d.stdout('[would] 5. 指纹基线: 只读 sha256 记录真实 ~/.dsh/auto-team（不存在记 absent）')
  d.stdout(`[would] 6. 启动宿主: ELECTRON_RUN_AS_NODE=1 <host> <cli.js> --profile ${PROFILE_NAME} --no-open --port ${PORT}（cwd=<iso>）`)
  d.stdout('[would] 7. 就绪: 从 stdout/stderr 收集带 token 的 URL（超时 60s）；用 token URL 换 cookie')
  d.stdout(`[would] 8. 断言: 启动日志无 "entry did not activate"/"without inject"；带 cookie GET http://127.0.0.1:${PORT}/api/auto-team/snapshot?sessionId=${SESSION_ID} 返回 200 且 JSON 含 roles`)
  d.stdout(`[would] 9. 收尾: SIGTERM 后 10s 仍未退出则 SIGKILL；确认端口 ${PORT} 释放、真实 ~/.dsh/auto-team 指纹不变；rm -rf <iso>`)
}

function finish(d, code, message) {
  if (code === 0) {
    d.stdout('[r72-smoke] PASS')
    return 0
  }
  d.stderr(`[r72-smoke] FAIL code=${code} ${message}`)
  return code
}

async function dryRun(d) {
  d.stdout('mode: dry-run (no side effects)')
  const pf = await preflight(d)
  for (const r of pf.results) d.stdout(`[${r.ok ? 'ok' : 'FAIL'}] ${r.name}: ${r.detail}`)
  printSteps(d)
  d.stdout('[would] 真实执行必须显式加 --execute（仅主 agent）；--dry-run 不写盘、不启动进程、不发 HTTP 请求。')
  if (!pf.ok) {
    const missing = pf.results.filter((r) => !r.ok).map((r) => r.name).join(', ')
    return finish(d, 3, `dry-run 前置缺失: ${missing}`)
  }
  return finish(d, 0)
}

// ---------------------------------------------------------------------------
// 真实执行
// ---------------------------------------------------------------------------

function safeIsoDir(iso, tmpDir, realHome) {
  try {
    const realIso = fs.realpathSync(iso)
    const realTmp = fs.realpathSync(tmpDir)
    if (!path.basename(realIso).startsWith(ISO_PREFIX)) return false
    const rel = path.relative(realTmp, realIso)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false
    const isoIntoHome = path.relative(realHome, realIso)
    if (isoIntoHome === '' || (!isoIntoHome.startsWith('..') && !path.isAbsolute(isoIntoHome))) return false
    const homeIntoIso = path.relative(realIso, realHome)
    if (homeIntoIso === '' || (!homeIntoIso.startsWith('..') && !path.isAbsolute(homeIntoIso))) return false
    return true
  } catch { return false }
}

async function waitForReady(d, handle) {
  const startedAt = d.now()
  let tokenUrl = null
  for (;;) {
    tokenUrl = extractTokenUrl(handle.output())
    if (tokenUrl) {
      const listening = await d.connectPort(PORT)
      if (listening) return { ok: true, tokenUrl }
    }
    const exit = handle.exitInfo()
    if (exit) {
      const tail = handle.output().trim().split('\n').slice(-8).join(' | ')
      return { ok: false, reason: `宿主在就绪前退出 (code=${exit.code}, signal=${exit.signal})${tail ? `: ${tail}` : ''}` }
    }
    if (d.now() - startedAt >= STARTUP_TIMEOUT_MS) {
      return { ok: false, reason: `宿主 60s 内未就绪（${tokenUrl ? '端口未监听' : '未出现带 token 的 URL'}）` }
    }
    await d.sleep(POLL_INTERVAL_MS)
  }
}

async function exchangeToken(d, tokenUrl) {
  const jar = new Map()
  let url = tokenUrl
  let last = null
  for (let hop = 0; hop < 5; hop++) {
    const headers = {}
    const cookie = serializeJar(jar)
    if (cookie) headers.Cookie = cookie
    const res = await d.httpRequest(url, headers)
    last = res
    for (const raw of res.setCookie ?? []) {
      const pair = String(raw).split(';')[0]
      const eq = pair.indexOf('=')
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
    const location = res.headers?.location
    if (res.statusCode >= 300 && res.statusCode < 400 && location) {
      url = new URL(location, url).toString()
      continue
    }
    break
  }
  return { jar, last }
}

async function runAssertions(d, handle) {
  const failures = []
  const ok = (name, detail) => d.stdout(`[ok] ${name}: ${detail}`)
  const fail = (name, detail) => { failures.push(`${name}: ${detail}`); d.stdout(`[FAIL] ${name}: ${detail}`) }
  const log = handle.output()

  const activation = /dsh: warning: \d+ entry did not activate/.exec(log)
  if (activation) fail('activation', `启动日志出现告警: ${activation[0]}`)
  else ok('activation', '启动日志无 "entry did not activate" 告警')

  const inject = /cannot get property ["'][^"']+["'] without inject/.exec(log)
  if (inject) fail('inject', `启动日志出现: ${inject[0]}`)
  else ok('inject', '启动日志无 "cannot get property ... without inject"')

  const tokenUrl = extractTokenUrl(log)
  let cookieHeader = ''
  let exchangeOk = false
  try {
    const { jar, last } = await exchangeToken(d, tokenUrl)
    cookieHeader = serializeJar(jar)
    if (!cookieHeader) fail('cookie', `token 交换后未取得 cookie（HTTP ${last?.statusCode}）`)
    else if (!last || last.statusCode >= 400) fail('cookie', `token 交换最终响应 HTTP ${last?.statusCode}`)
    else { exchangeOk = true; ok('cookie', `token 交换成功，取得 ${jar.size} 个 cookie`) }
  } catch (err) {
    fail('cookie', `token 交换失败: ${err.message}`)
  }

  if (exchangeOk) {
    const snapshotUrl = `http://127.0.0.1:${PORT}/api/auto-team/snapshot?sessionId=${encodeURIComponent(SESSION_ID)}`
    try {
      const res = await d.httpRequest(snapshotUrl, { Cookie: cookieHeader })
      if (res.statusCode !== 200) {
        fail('snapshot', `期望 HTTP 200，实际 ${res.statusCode}`)
      } else {
        let json
        let parseError = null
        try { json = JSON.parse(res.body) } catch (err) { parseError = err }
        if (parseError) fail('snapshot', `HTTP 200 但响应不是 JSON: ${parseError.message}`)
        else if (!json || typeof json !== 'object' || !Object.prototype.hasOwnProperty.call(json, 'roles')) fail('snapshot', '响应 JSON 缺少 roles 字段')
        else ok('snapshot', 'HTTP 200 且响应 JSON 含 roles')
      }
    } catch (err) {
      fail('snapshot', `请求失败: ${err.message}`)
    }
  }
  return failures
}

async function cleanup(d, { handle, iso, realHome, tmpDir, beforeFp }) {
  const residual = []
  if (handle) {
    if (!handle.exitInfo()) {
      try { handle.kill('SIGTERM') } catch { /* 继续等待退出 */ }
      const stopDeadline = d.now() + STOP_TIMEOUT_MS
      while (!handle.exitInfo() && d.now() < stopDeadline) await d.sleep(POLL_INTERVAL_MS)
      if (!handle.exitInfo()) {
        try { handle.kill('SIGKILL') } catch { /* 继续等待退出 */ }
        const killDeadline = d.now() + 2_000
        while (!handle.exitInfo() && d.now() < killDeadline) await d.sleep(POLL_INTERVAL_MS)
      }
    }
    if (!handle.exitInfo()) residual.push(`宿主进程 pid=${handle.pid ?? '?'} 在 SIGKILL 后仍存活`)
    else d.stdout(`[ok] cleanup: 宿主进程已退出 (code=${handle.exitInfo().code}, signal=${handle.exitInfo().signal})`)

    let busy = true
    try { busy = await d.connectPort(PORT) } catch { busy = true }
    const releaseDeadline = d.now() + PORT_RELEASE_TIMEOUT_MS
    while (busy && d.now() < releaseDeadline) {
      await d.sleep(POLL_INTERVAL_MS)
      try { busy = await d.connectPort(PORT) } catch { busy = true }
    }
    if (busy) residual.push(`端口 ${PORT} 仍在监听`)
    else d.stdout(`[ok] cleanup: 端口 ${PORT} 已释放`)
  }

  if (beforeFp !== null && beforeFp !== undefined) {
    let afterFp = null
    try { afterFp = await d.fingerprint(path.join(realHome, '.dsh', 'auto-team')) } catch (err) { residual.push(`无法重算真实记忆指纹: ${err.message}`) }
    if (afterFp !== null) {
      if (afterFp !== beforeFp) residual.push('真实 ~/.dsh/auto-team 指纹发生变化')
      else d.stdout('[ok] cleanup: 真实 ~/.dsh/auto-team 指纹未变')
    }
  }

  if (iso) {
    if (!safeIsoDir(iso, tmpDir, realHome)) {
      residual.push(`隔离根路径不安全，拒绝删除: ${iso}`)
    } else {
      try { await d.removeDir(iso) } catch (err) { residual.push(`删除隔离根失败: ${err.message}`) }
      if (fs.existsSync(iso)) residual.push(`隔离根仍存在: ${iso}`)
      else d.stdout('[ok] cleanup: 隔离根已删除')
    }
  }
  return residual
}

async function execute(d) {
  const pf = await preflight(d)
  for (const r of pf.results) d.stdout(`[${r.ok ? 'ok' : 'FAIL'}] ${r.name}: ${r.detail}`)
  if (!pf.ok) {
    return finish(d, 3, `前置拒绝: ${pf.results.filter((r) => !r.ok).map((r) => r.name).join(', ')}`)
  }
  const host = pf.host
  const realHome = d.home
  let iso = null
  let handle = null
  let code = 0
  let message = ''
  let beforeFp = null
  const setFail = (c, m) => { if (code === 0) { code = c; message = m } }

  try {
    iso = fs.mkdtempSync(path.join(d.tmpDir, ISO_PREFIX))
    const isoEnv = buildIsolatedEnv(d.env, iso)
    d.stdout(`[step] 隔离根: ${iso}（HOME=DSH_HOME=<iso>）`)

    try { beforeFp = await d.fingerprint(path.join(realHome, '.dsh', 'auto-team')) } catch (err) { setFail(3, `无法计算真实记忆指纹: ${err.message}`) }

    const cloneDir = path.join(iso, 'profiles', PROFILE_NAME)
    if (code === 0) {
      try {
        await d.cloneProfile(pf.profileDir, cloneDir)
        d.stdout(`[ok] clone profile: ${pf.profileDir} → ${cloneDir}`)
      } catch (err) { setFail(4, `克隆 profile 失败: ${err.message}`) }
    }
    if (code === 0) {
      let res = null
      try {
        res = await d.pluginAdd({ binary: host.binary, cliJs: host.cliJs, iso, profileName: PROFILE_NAME, repoRoot: d.repoRoot, env: isoEnv, cloneDir })
      } catch (err) { res = { ok: false, detail: err.message } }
      if (!res || !res.ok) setFail(4, `安装当前仓库到克隆 profile 失败: ${res?.detail ?? 'unknown'}`)
      else d.stdout(`[ok] plugin add: ${res.detail}`)
    }
    if (code === 0) {
      try {
        handle = d.spawnHost({ binary: host.binary, cliJs: host.cliJs, profileName: PROFILE_NAME, env: isoEnv, cwd: iso })
        d.stdout(`[step] 启动隔离宿主 pid=${handle.pid ?? '?'}（cwd=<iso>，HOME=DSH_HOME=<iso>）`)
      } catch (err) { setFail(4, `启动宿主失败: ${err.message}`) }
    }
    if (code === 0) {
      const ready = await waitForReady(d, handle)
      if (!ready.ok) setFail(4, ready.reason)
      else d.stdout(`[ok] ready: 已收集 token URL，端口 ${PORT} 可连接`)
    }
    if (code === 0) {
      const failures = await runAssertions(d, handle)
      if (failures.length) setFail(1, `断言失败: ${failures[0]}`)
    }
  } catch (err) {
    setFail(4, `执行异常: ${err.message}`)
  }

  let residual = []
  try {
    residual = await cleanup(d, { handle, iso, realHome, tmpDir: d.tmpDir, beforeFp })
  } catch (err) {
    residual = [`清理异常: ${err.message}`]
  }
  if (residual.length) {
    for (const r of residual) d.stderr(`[FAIL] cleanup: ${r}`)
    code = 5
    message = `收尾残留: ${residual[0]}`
  }
  return finish(d, code, message)
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

export async function main(argv = [], deps = {}) {
  const d = { ...makeDefaults(), ...deps }
  if (!deps.home) d.home = path.resolve(d.env?.HOME ?? os.homedir())
  if (!deps.tmpDir) d.tmpDir = os.tmpdir()

  const parsed = parseArgs(argv)
  if (parsed.kind === 'help') {
    d.stdout(HELP_TEXT.replace(/\n$/, ''))
    return 0
  }
  if (parsed.kind === 'usage') {
    d.stderr(USAGE_HINT)
    return finish(d, 2, parsed.reason)
  }
  if (parsed.mode === 'execute') return execute(d)
  return dryRun(d)
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null
if (entry === import.meta.url) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  }).catch((err) => {
    process.stderr.write(`[r72-smoke] FAIL code=1 unexpected: ${err?.stack ?? err}\n`)
    process.exitCode = 1
  })
}
