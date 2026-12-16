// r72 真机 smoke 脚本测试：全部走 main(argv, deps) + 临时 HOME fixture，
// 不启动真宿主、不连网、不碰真实 ~/.dsh。契约见 01-design.md §7。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scriptPath = path.join(repoRoot, 'scripts', 'real-host-smoke.mjs')

interface SmokeModule {
  main: (argv: string[], deps?: Deps) => Promise<number>
  parseArgs: (argv: string[]) => { kind: string; mode?: string; reason?: string }
  buildIsolatedEnv: (base: Record<string, string | undefined>, iso: string) => Record<string, string>
  extractTokenUrl: (text: string) => string | null
  hostArgs: (profileName: string) => string[]
  PORT: number
  PROFILE_NAME: string
  ISO_PREFIX: string
}
type Deps = Record<string, unknown>

const mod = await import(pathToFileURL(scriptPath).href) as SmokeModule
const { main, parseArgs, buildIsolatedEnv, extractTokenUrl, hostArgs, PORT, PROFILE_NAME, ISO_PREFIX } = mod

const BASE_URL = `http://127.0.0.1:${PORT}`
const TOKEN_PARAM = 'tok' + 'en' + '=' + 'smoke-xyz'
const TOKEN_URL = `${BASE_URL}/?${TOKEN_PARAM}`

interface Logs { out: string[]; err: string[] }
interface Fixture {
  root: string
  home: string
  tmpDir: string
  host: { binary: string; cliJs: string }
  profileDir: string
}
interface SpawnCtx { binary: string; cliJs: string; profileName: string; env: Record<string, string>; cwd: string }
interface PluginAddCtx { binary: string; cliJs: string; iso: string; profileName: string; repoRoot: string; env: Record<string, string>; cloneDir: string }
interface HttpReq { url: string; headers: Record<string, string> }
interface ExecOpts {
  output?: string
  preExited?: boolean
  snapshot?: { statusCode: number; body: string }
  tokenSetsCookie?: boolean
  neverExit?: boolean
  portStaysBusy?: boolean
  pluginAddOk?: boolean
  onKill?: (sig: string) => void
}

function treeDigest(dir: string): string {
  const hash = crypto.createHash('sha256')
  const walk = (rel: string): void => {
    const abs = rel ? path.join(dir, rel) : dir
    const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const childAbs = path.join(dir, childRel)
      if (entry.isDirectory()) {
        hash.update(`D ${childRel}\n`)
        walk(childRel)
      } else if (entry.isSymbolicLink()) {
        hash.update(`L ${childRel} ${fs.readlinkSync(childAbs)}\n`)
      } else {
        hash.update(`F ${childRel} `)
        hash.update(fs.readFileSync(childAbs))
        hash.update('\n')
      }
    }
  }
  walk('')
  return hash.digest('hex')
}

function fingerprintTree(dir: string): string {
  try { fs.statSync(dir) } catch { return 'absent' }
  return `sha256:${treeDigest(dir)}`
}

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r72-smoke-test-'))
  const home = path.join(root, 'home')
  const tmpDir = path.join(root, 'tmp')
  const profileDir = path.join(home, '.dsh', 'profiles', 'desktop')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'cordis.yml'), 'plugins: {}\n')
  fs.writeFileSync(path.join(profileDir, 'package.json'), '{"name":"desktop"}\n')
  fs.mkdirSync(path.join(home, '.dsh', 'auto-team'), { recursive: true })
  fs.writeFileSync(path.join(home, '.dsh', 'auto-team', 'memory.md'), '# memory baseline\n')
  fs.mkdirSync(tmpDir, { recursive: true })
  const binDir = path.join(root, 'bin')
  fs.mkdirSync(binDir, { recursive: true })
  const binary = path.join(binDir, 'DeepSeek Harness')
  const cliJs = path.join(binDir, 'bin.js')
  fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n')
  fs.chmodSync(binary, 0o755)
  fs.writeFileSync(cliJs, '// fake cli\n')
  return { root, home, tmpDir, host: { binary, cliJs }, profileDir }
}

function cleanFixture(fx: Fixture): void {
  fs.rmSync(fx.root, { recursive: true, force: true })
}

function baseDeps(fx: Fixture, logs: Logs, over: Deps = {}): Deps {
  return {
    env: { ...process.env, HOME: fx.home },
    home: fx.home,
    tmpDir: fx.tmpDir,
    repoRoot,
    resolveHost: () => fx.host,
    connectPort: async () => false,
    cloneProfile: async (src: string, dest: string) => { fs.cpSync(src, dest, { recursive: true }) },
    pluginAdd: async () => ({ ok: true, detail: 'fake' }),
    spawnHost: () => { throw new Error('spawnHost must not be called in this test') },
    removeDir: async (dir: string) => { fs.rmSync(dir, { recursive: true, force: true }) },
    fingerprint: async (dir: string) => fingerprintTree(dir),
    stdout: (line: string) => { logs.out.push(line) },
    stderr: (line: string) => { logs.err.push(line) },
    ...over,
  }
}

function makeExecHarness(fx: Fixture, opts: ExecOpts = {}) {
  const clock = { t: 0 }
  const logs: Logs = { out: [], err: [] }
  const spawned: SpawnCtx[] = []
  const pluginAdds: PluginAddCtx[] = []
  const cloneHadCordis: boolean[] = []
  const requests: HttpReq[] = []
  const state = {
    running: false,
    portBusy: false,
    exited: null as null | { code: number | null; signal: string | null },
    killed: [] as string[],
    output: opts.output ?? `listening at ${TOKEN_URL}\n`,
  }
  if (opts.preExited) state.exited = { code: 1, signal: null }

  const handle = {
    pid: 4242,
    output: () => state.output,
    exitInfo: () => state.exited,
    kill: (sig: string) => {
      state.killed.push(sig)
      opts.onKill?.(sig)
      if (opts.neverExit) return
      if (!state.exited) {
        state.exited = { code: null, signal: sig }
        state.running = false
        if (!opts.portStaysBusy) state.portBusy = false
      }
    },
  }

  const httpRequest = async (url: string, headers: Record<string, string> = {}) => {
    requests.push({ url, headers })
    if (url === TOKEN_URL) {
      return opts.tokenSetsCookie === false
        ? { statusCode: 303, headers: { location: '/' }, setCookie: [], body: '' }
        : { statusCode: 303, headers: { location: '/' }, setCookie: ['sid=smoke-cookie; Path=/; HttpOnly'], body: '' }
    }
    if (url === `${BASE_URL}/`) return { statusCode: 200, headers: {}, setCookie: [], body: '<html></html>' }
    if (url.startsWith(`${BASE_URL}/api/auto-team/snapshot`)) {
      const snap = opts.snapshot ?? { statusCode: 200, body: JSON.stringify({ roles: [], tasks: [] }) }
      return { statusCode: snap.statusCode, headers: {}, setCookie: [], body: snap.body }
    }
    return { statusCode: 404, headers: {}, setCookie: [], body: '' }
  }

  const deps: Deps = {
    env: {
      ...process.env,
      HOME: fx.home,
      DSH_HOME: '/should/never/be/used',
      DSH_PROFILE: 'inherited-should-be-stripped',
      ELECTRON_RUN_AS_NODE: '0',
    },
    home: fx.home,
    tmpDir: fx.tmpDir,
    repoRoot,
    stdout: (line: string) => { logs.out.push(line) },
    stderr: (line: string) => { logs.err.push(line) },
    resolveHost: () => fx.host,
    connectPort: async () => state.portBusy,
    httpRequest,
    cloneProfile: async (src: string, dest: string) => { fs.cpSync(src, dest, { recursive: true }) },
    pluginAdd: async (ctx: PluginAddCtx) => {
      pluginAdds.push(ctx)
      cloneHadCordis.push(fs.existsSync(path.join(ctx.cloneDir, 'cordis.yml')))
      return { ok: opts.pluginAddOk !== false, detail: opts.pluginAddOk === false ? 'fake plugin add failed' : 'fake plugin add ok' }
    },
    spawnHost: (ctx: SpawnCtx) => {
      spawned.push(ctx)
      state.running = !opts.preExited
      state.portBusy = !opts.preExited
      return handle
    },
    removeDir: async (dir: string) => { fs.rmSync(dir, { recursive: true, force: true }) },
    fingerprint: async (dir: string) => fingerprintTree(dir),
    now: () => clock.t,
    sleep: async (ms: number) => { clock.t += ms },
  }
  return { deps, clock, logs, spawned, pluginAdds, cloneHadCordis, requests, state, handle }
}

// ---------------------------------------------------------------------------

test('S1 --help: exit 0，含用法与退出码表，不触碰环境/不写盘/不启动进程', async () => {
  const fx = makeFixture()
  try {
    const logs: Logs = { out: [], err: [] }
    let touched = 0
    const before = treeDigest(fx.root)
    const deps: Deps = {
      stdout: (line: string) => { logs.out.push(line) },
      stderr: (line: string) => { logs.err.push(line) },
      resolveHost: () => { touched++; return null },
      connectPort: async () => { touched++; return false },
      spawnHost: () => { touched++; throw new Error('no spawn in --help') },
    }
    assert.equal(await main(['--help'], deps), 0)
    const out = logs.out.join('\n')
    assert.ok(out.includes('--help') && out.includes('--dry-run') && out.includes('--execute'))
    assert.ok(out.includes('退出码'))
    for (const code of ['0', '1', '2', '3', '4', '5']) {
      assert.ok(new RegExp(`^  ${code}  `, 'm').test(out), `退出码表缺 ${code}`)
    }
    assert.equal(touched, 0, '--help 不应调用任何环境/进程依赖')
    assert.equal(logs.err.length, 0)
    assert.equal(treeDigest(fx.root), before, '--help 改动了 fixture')

    const child = spawnSync(process.execPath, [scriptPath, '--help'], { encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
    assert.ok(child.stdout.includes('--execute'))
    assert.ok(child.stdout.includes('退出码'))
  } finally { cleanFixture(fx) }
})

test('S2 缺省与 --dry-run: exit 0，含步骤清单必需字面量，fixture 前后完全一致', async () => {
  const fx = makeFixture()
  try {
    const envHomeBefore = process.env.HOME
    for (const argv of [[], ['--dry-run']]) {
      const logs: Logs = { out: [], err: [] }
      let spawnCalls = 0
      let pluginCalls = 0
      const before = treeDigest(fx.root)
      const deps = baseDeps(fx, logs, {
        spawnHost: () => { spawnCalls++; throw new Error('must not spawn') },
        pluginAdd: async () => { pluginCalls++; return { ok: true, detail: 'x' } },
      })
      assert.equal(await main(argv, deps), 0, `argv=${argv.join(' ')}`)
      const out = logs.out.join('\n')
      assert.match(out, /^mode: dry-run \(no side effects\)$/m)
      for (const lit of ['51890', 'HOME', 'DSH_HOME', '克隆', 'profile', '--execute', '~/.dsh']) {
        assert.ok(out.includes(lit), `dry-run 输出缺 ${lit}`)
      }
      assert.ok(out.includes('[ok]'), '缺少 [ok] 行')
      assert.ok(out.includes('[would]'), '缺少 [would] 行')
      const stepLines = logs.out.filter((line) => /^\[would\] \d+\. /.test(line))
      assert.ok(stepLines.length >= 5, `编号步骤不足: ${stepLines.length}`)
      assert.equal(spawnCalls, 0)
      assert.equal(pluginCalls, 0)
      assert.equal(logs.err.length, 0)
      assert.equal(treeDigest(fx.root), before, 'dry-run 改动了 fixture')
      assert.deepEqual(fs.readdirSync(fx.tmpDir), [], 'dry-run 创建了隔离根')
      assert.equal(process.env.HOME, envHomeBefore, 'dry-run 改写了父进程 HOME')
    }
  } finally { cleanFixture(fx) }
})

test('S3 dry-run 前置缺失（profile / 端口占用 / 宿主不可用）→ exit 3，未 spawn', async () => {
  const cases: { name: string; setup?: (fx: Fixture) => void; over?: () => Deps; key: string }[] = [
    { name: 'profile-missing', setup: (fx) => fs.rmSync(fx.profileDir, { recursive: true, force: true }), key: 'profile' },
    { name: 'port-busy', over: () => ({ connectPort: async () => true }), key: 'port 51890' },
    { name: 'host-missing', over: () => ({ resolveHost: () => null }), key: 'host' },
  ]
  for (const c of cases) {
    const fx = makeFixture()
    try {
      c.setup?.(fx)
      const logs: Logs = { out: [], err: [] }
      let spawnCalls = 0
      const before = treeDigest(fx.root)
      const deps = baseDeps(fx, logs, {
        ...(c.over ? c.over() : {}),
        spawnHost: () => { spawnCalls++; throw new Error('no spawn in dry-run') },
      })
      assert.equal(await main(['--dry-run'], deps), 3, c.name)
      const out = logs.out.join('\n')
      assert.ok(out.includes('mode: dry-run (no side effects)'), c.name)
      assert.ok(out.split('\n').some((line) => line.startsWith('[FAIL] ') && line.includes(c.key)), `${c.name}: 缺 [FAIL] ${c.key}\n${out}`)
      assert.ok(logs.err.join('\n').includes('code=3'), c.name)
      assert.equal(spawnCalls, 0, c.name)
      assert.equal(treeDigest(fx.root), before, `${c.name}: 改动了 fixture`)
    } finally { cleanFixture(fx) }
  }
})

test('S4 用法错误（未知参数 / --execute+--dry-run / 覆盖端口参数）→ exit 2，零副作用', async () => {
  const fx = makeFixture()
  try {
    for (const argv of [['--bogus'], ['--execute', '--dry-run'], ['--port', '1234'], ['positional']]) {
      const logs: Logs = { out: [], err: [] }
      let calls = 0
      const before = treeDigest(fx.root)
      const deps: Deps = {
        stdout: (line: string) => { logs.out.push(line) },
        stderr: (line: string) => { logs.err.push(line) },
        env: { ...process.env, HOME: fx.home },
        home: fx.home,
        tmpDir: fx.tmpDir,
        repoRoot,
        resolveHost: () => { calls++; return null },
        connectPort: async () => { calls++; return false },
        spawnHost: () => { calls++; throw new Error('no spawn on usage error') },
      }
      assert.equal(await main(argv, deps), 2, `argv=${argv.join(' ')}`)
      assert.equal(calls, 0, `argv=${argv.join(' ')} 不应触碰环境`)
      assert.equal(logs.out.length, 0)
      const err = logs.err.join('\n')
      assert.ok(err.includes('code=2'), err)
      assert.ok(err.includes('用法'), err)
      assert.equal(treeDigest(fx.root), before)
    }
    const execChild = spawnSync(process.execPath, [scriptPath, '--execute', '--dry-run'], { encoding: 'utf8' })
    assert.equal(execChild.status, 2, execChild.stderr)
    assert.ok(execChild.stderr.includes('code=2'))
  } finally { cleanFixture(fx) }
})

test('S5 纯函数：隔离 env 双写 HOME/DSH_HOME 且剥掉继承 DSH_*，host 参数写死', () => {
  const env = buildIsolatedEnv(
    { HOME: '/real/home', DSH_HOME: '/real/dsh', DSH_PROFILE: 'x', DSH_FOO: 'y', ELECTRON_RUN_AS_NODE: '0', PATH: '/usr/bin', EMPTY: undefined },
    '/tmp/iso',
  )
  assert.equal(env.HOME, '/tmp/iso')
  assert.equal(env.DSH_HOME, '/tmp/iso')
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(env.PATH, '/usr/bin')
  assert.equal('DSH_PROFILE' in env, false)
  assert.equal('DSH_FOO' in env, false)
  assert.equal('EMPTY' in env, false)

  assert.equal(extractTokenUrl('open http://127.0.0.1:51890/?token=abc-123 now'), `${BASE_URL}/?token=abc-123`)
  assert.equal(extractTokenUrl('http://127.0.0.1:51890/?token='), null)
  assert.equal(extractTokenUrl('no url'), null)
  assert.equal(extractTokenUrl('http://127.0.0.1:9999/?token=abc'), null)
  assert.equal(extractTokenUrl('open http://localhost:51890/?token=xyz-9 ...'), 'http://localhost:51890/?token=xyz-9')

  assert.deepEqual(hostArgs(PROFILE_NAME), ['--profile', PROFILE_NAME, '--no-open', '--port', '51890'])
  assert.equal(PORT, 51890)
  assert.deepEqual(parseArgs(['--execute']), { kind: 'run', mode: 'execute' })
  assert.deepEqual(parseArgs(['--dry-run', '--execute']), { kind: 'usage', reason: '--execute 与 --dry-run 不能同时给出' })
  assert.deepEqual(parseArgs(['--dry-run']), { kind: 'run', mode: 'dry-run' })
  assert.deepEqual(parseArgs(['--help']), { kind: 'help' })
})

test('S6 --execute 前置拒绝（profile 缺失 / 端口占用 / 宿主缺失）→ exit 3，未建隔离根、未 spawn', async () => {
  const cases: { name: string; setup?: (fx: Fixture) => void; over?: () => Deps }[] = [
    { name: 'profile-missing', setup: (fx) => fs.rmSync(fx.profileDir, { recursive: true, force: true }) },
    { name: 'port-busy', over: () => ({ connectPort: async () => true }) },
    { name: 'host-missing', over: () => ({ resolveHost: () => null }) },
  ]
  for (const c of cases) {
    const fx = makeFixture()
    try {
      c.setup?.(fx)
      const logs: Logs = { out: [], err: [] }
      let spawnCalls = 0
      let addCalls = 0
      const beforeHome = treeDigest(fx.home)
      const beforeTmp = fs.readdirSync(fx.tmpDir)
      const deps = baseDeps(fx, logs, {
        ...(c.over ? c.over() : {}),
        spawnHost: () => { spawnCalls++; throw new Error('no spawn') },
        pluginAdd: async () => { addCalls++; return { ok: true, detail: 'x' } },
      })
      assert.equal(await main(['--execute'], deps), 3, c.name)
      assert.equal(spawnCalls, 0, c.name)
      assert.equal(addCalls, 0, c.name)
      assert.deepEqual(fs.readdirSync(fx.tmpDir), beforeTmp, `${c.name}: 创建了隔离根`)
      assert.equal(treeDigest(fx.home), beforeHome, `${c.name}: 改了真实 HOME`)
      assert.ok(logs.err.join('\n').includes('code=3'), c.name)
    } finally { cleanFixture(fx) }
  }
})

test('S7 --execute 成功路径: 克隆 profile、隔离 env、cookie、snapshot 200+roles、清理干净', async () => {
  const fx = makeFixture()
  try {
    const h = makeExecHarness(fx)
    const envHomeBefore = process.env.HOME
    const memBefore = treeDigest(path.join(fx.home, '.dsh', 'auto-team'))
    const code = await main(['--execute'], h.deps)
    const out = h.logs.out.join('\n')
    assert.equal(code, 0, h.logs.err.join('\n'))

    assert.equal(h.spawned.length, 1)
    const sp = h.spawned[0]
    const iso = sp.cwd
    assert.ok(iso.startsWith(fx.tmpDir + path.sep), `iso 应在 tmpDir 下: ${iso}`)
    assert.ok(path.basename(iso).startsWith(ISO_PREFIX), `iso basename: ${path.basename(iso)}`)
    assert.equal(sp.env.HOME, iso)
    assert.equal(sp.env.DSH_HOME, iso)
    assert.equal(sp.env.ELECTRON_RUN_AS_NODE, '1')
    assert.equal('DSH_PROFILE' in sp.env, false, '父进程 DSH_* 覆盖不应继承')
    assert.equal('DSH_HOME' in sp.env && sp.env.DSH_HOME === iso, true)
    assert.equal(sp.profileName, PROFILE_NAME)
    assert.equal(sp.binary, fx.host.binary)
    assert.equal(sp.cliJs, fx.host.cliJs)

    assert.equal(h.pluginAdds.length, 1)
    const add = h.pluginAdds[0]
    assert.equal(add.env.HOME, iso)
    assert.equal(add.env.DSH_HOME, iso)
    assert.equal(add.repoRoot, repoRoot)
    assert.equal(add.cloneDir, path.join(iso, 'profiles', PROFILE_NAME))
    assert.deepEqual(h.cloneHadCordis, [true], '克隆应发生在 plugin add 之前')

    const snapReq = h.requests.find((r) => r.url.startsWith(`${BASE_URL}/api/auto-team/snapshot`))
    assert.ok(snapReq, '未请求 snapshot')
    assert.ok(snapReq.url.includes('sessionId='), 'snapshot 缺 sessionId')
    assert.ok((snapReq.headers.Cookie ?? '').includes('sid=smoke-cookie'), 'snapshot 未携带 cookie')
    const tokenReq = h.requests.find((r) => r.url === TOKEN_URL)
    assert.ok(tokenReq, '未用 token URL 换 cookie')

    assert.equal(h.state.killed[0], 'SIGTERM')
    assert.equal(fs.existsSync(iso), false, '隔离根未删除')
    assert.equal(treeDigest(path.join(fx.home, '.dsh', 'auto-team')), memBefore, '真实 auto-team 数据被改动')
    assert.equal(process.env.HOME, envHomeBefore, '父进程 HOME 被改写')
    assert.equal(h.logs.out[h.logs.out.length - 1], '[r72-smoke] PASS')
    assert.ok(out.includes('[ok] snapshot: HTTP 200 且响应 JSON 含 roles'))
    assert.ok(out.includes('[ok] activation:'))
    assert.ok(out.includes('[ok] cleanup: 隔离根已删除'))
    assert.equal(h.logs.err.length, 0)
  } finally { cleanFixture(fx) }
})

test('S8 断言失败（日志告警 / snapshot 非 200 / 缺 roles / 无 cookie）→ exit 1 且已清理', async () => {
  const cases: { name: string; opts: ExecOpts; expectOut: string }[] = [
    {
      name: 'entry-not-activated',
      opts: { output: `listening at ${TOKEN_URL}\ndsh: warning: 1 entry did not activate\n` },
      expectOut: '[FAIL] activation',
    },
    { name: 'without-inject', opts: { output: `listening at ${TOKEN_URL}\ncannot get property "webServer" without inject\n` }, expectOut: '[FAIL] inject' },
    { name: 'snapshot-500', opts: { snapshot: { statusCode: 500, body: 'oops' } }, expectOut: '[FAIL] snapshot: 期望 HTTP 200，实际 500' },
    { name: 'snapshot-no-roles', opts: { snapshot: { statusCode: 200, body: JSON.stringify({ tasks: [] }) } }, expectOut: '[FAIL] snapshot: 响应 JSON 缺少 roles' },
    { name: 'no-cookie', opts: { tokenSetsCookie: false }, expectOut: '[FAIL] cookie' },
  ]
  for (const c of cases) {
    const fx = makeFixture()
    try {
      const h = makeExecHarness(fx, c.opts)
      const code = await main(['--execute'], h.deps)
      const out = h.logs.out.join('\n')
      assert.equal(code, 1, `${c.name}: ${h.logs.err.join('\n')}`)
      assert.ok(out.includes(c.expectOut), `${c.name}: 缺少 ${c.expectOut}\n${out}`)
      assert.ok(h.logs.err.join('\n').includes('code=1'), c.name)
      const iso = h.spawned[0]?.cwd
      assert.ok(iso !== undefined && !fs.existsSync(iso), `${c.name}: 隔离根未清理`)
      assert.equal(h.state.killed[0], 'SIGTERM', c.name)
    } finally { cleanFixture(fx) }
  }
})

test('S9 宿主启动失败/60s 未就绪 → exit 4 且已清理', async () => {
  const cases: { name: string; opts?: ExecOpts; expectErr: string }[] = [
    { name: 'no-token-timeout', opts: { output: 'booting, no url yet\n' }, expectErr: '宿主 60s 内未就绪' },
    { name: 'exited-before-ready', opts: { preExited: true, output: 'fatal: boom\n' }, expectErr: '宿主在就绪前退出' },
    { name: 'plugin-add-failed', opts: { pluginAddOk: false }, expectErr: '安装当前仓库到克隆 profile 失败' },
  ]
  for (const c of cases) {
    const fx = makeFixture()
    try {
      const h = makeExecHarness(fx, c.opts)
      const code = await main(['--execute'], h.deps)
      assert.equal(code, 4, `${c.name}: ${h.logs.err.join('\n')}`)
      assert.ok(h.logs.err.join('\n').includes('code=4'), c.name)
      assert.ok(h.logs.err.join('\n').includes(c.expectErr), `${c.name}: stderr 缺 ${c.expectErr}\n${h.logs.err.join('\n')}`)
      const iso = h.spawned[0]?.cwd
      if (iso) assert.equal(fs.existsSync(iso), false, `${c.name}: 隔离根未清理`)
      if (c.name === 'plugin-add-failed') assert.equal(h.spawned.length, 0, c.name)
      if (c.name === 'no-token-timeout') assert.ok(h.clock.t >= 60_000, `未等满 60s: ${h.clock.t}`)
    } finally { cleanFixture(fx) }
  }
})

test('S10 收尾残留（杀不掉 / 端口不释放 / 真实记忆指纹变化）→ exit 5', async () => {
  // a) SIGKILL 后仍存活（端口也被占）
  {
    const fx = makeFixture()
    try {
      const h = makeExecHarness(fx, { neverExit: true })
      const code = await main(['--execute'], h.deps)
      const err = h.logs.err.join('\n')
      assert.equal(code, 5, err)
      assert.ok(err.includes('code=5') && err.includes('仍存活'), err)
      assert.deepEqual(h.state.killed, ['SIGTERM', 'SIGKILL'])
      assert.equal(fs.existsSync(h.spawned[0].cwd), false, '隔离根未清理')
    } finally { cleanFixture(fx) }
  }
  // b) 进程退出但端口仍监听
  {
    const fx = makeFixture()
    try {
      const h = makeExecHarness(fx, { portStaysBusy: true })
      const code = await main(['--execute'], h.deps)
      const err = h.logs.err.join('\n')
      assert.equal(code, 5, err)
      assert.ok(err.includes(`端口 ${PORT} 仍在监听`), err)
    } finally { cleanFixture(fx) }
  }
  // c) 宿主被 kill 时改了真实 auto-team 数据 → 指纹变化
  {
    const fx = makeFixture()
    try {
      const h = makeExecHarness(fx, {
        onKill: (sig) => {
          if (sig === 'SIGTERM') fs.writeFileSync(path.join(fx.home, '.dsh', 'auto-team', 'leak.md'), 'changed\n')
        },
      })
      const code = await main(['--execute'], h.deps)
      const err = h.logs.err.join('\n')
      assert.equal(code, 5, err)
      assert.ok(err.includes('真实 ~/.dsh/auto-team 指纹发生变化'), err)
    } finally { cleanFixture(fx) }
  }
})

test('S10b pluginAdd 抛异常 / token 交换抛异常 均不静默成功', async () => {
  // pluginAdd 抛错 → 4
  {
    const fx = makeFixture()
    try {
      const h = makeExecHarness(fx)
      h.deps.pluginAdd = async () => { throw new Error('cli exploded') }
      const code = await main(['--execute'], h.deps)
      assert.equal(code, 4, h.logs.err.join('\n'))
      assert.ok(h.logs.err.join('\n').includes('cli exploded'))
      assert.equal(h.spawned.length, 0)
    } finally { cleanFixture(fx) }
  }
  // token 交换抛错 → 1（宿主已启动但断言失败）
  {
    const fx = makeFixture()
    try {
      const h = makeExecHarness(fx)
      const okRequest = h.deps.httpRequest as (url: string, headers?: Record<string, string>) => Promise<unknown>
      h.deps.httpRequest = async (url: string, headers?: Record<string, string>) => {
        if (url === TOKEN_URL) throw new Error('token exchange refused')
        return okRequest(url, headers)
      }
      const code = await main(['--execute'], h.deps)
      assert.equal(code, 1, h.logs.err.join('\n'))
      assert.ok(h.logs.out.join('\n').includes('[FAIL] cookie: token 交换失败: token exchange refused'))
    } finally { cleanFixture(fx) }
  }
})

test('S11 package.json scripts：smoke = 安全缺省 dry-run，smoke:real 含 --execute', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  assert.equal(pkg.scripts?.smoke, 'node scripts/real-host-smoke.mjs --dry-run')
  assert.ok((pkg.scripts?.['smoke:real'] ?? '').includes('--execute'))
  assert.ok((pkg.scripts?.['smoke:real'] ?? '').includes('scripts/real-host-smoke.mjs'))
})
