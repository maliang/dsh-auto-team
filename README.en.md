# dsh-auto-team

[简体中文](./README.md) · [English](./README.en.md)

Turn the current DeepSeek Harness session into a team lead: the goal becomes a **dependency-aware task graph**, roles **dispatch in parallel** to resumable sub-agents, every completion must pass a **quality gate**, and the whole run stays visible and editable from the composer switch and the right-side panel.

Current version `dsh-auto-team@0.3.18` (`package.json`), compatible with Node `^24.22.3 || >=26.13.1` and DSH `>=0.3.0-rc.2 <0.4.0`; the client runtime requires React 19 (peer `^19.3.1`, supplied by the host); the plugin is confirmed active with its tools available on host `0.3.0-rc.2`.

## Features

1. **Multiple tasks + dependency graph**: one goal becomes a task graph with `dependsOn`; `maxConcurrent` (default 3, configurable 1..8, clamped by the host limit) caps how many run at once; a downstream task only leaves `blocked` after its upstream passed the gate and became `done`; a flow node jumps straight into the member session that runs it (`onJump` in `src/client/views/FlowCanvas.tsx` → `uiWorkspace.openSession`, and when there is no member or the session is unreachable the reason is stated, never swallowed).
2. **Automatic team assembly**: the lead reads the goal and picks a `roleId` per task from 11 built-in roles (product / architecture / full-stack / frontend / backend / design / QA / docs / review / DevOps / security audit); a missing role is never guessed — dispatch is skipped with `ROLE_UNAVAILABLE`; write scopes (`writeScopes`) are mutually exclusive, so a conflicting task moves to `waiting` with "who it waits for and on which path" spelled out and **holds no concurrency slot**; role cards show role / task / duration.
3. **Per-sub-agent models**: a role can bind `model{provider,model,reasoningEffort}`; when undeclared it follows the session default; an unresolvable model blocks dispatch (`MODEL_UNRESOLVABLE`) instead of silently falling back to the lead model; before reusing an idle member the host compares the role's target route with **that member's real session route**, and creates a new member (plus a message) when they differ (the reuse gate in `src/host/team/dispatch.ts`).
4. **Gate = evidence**: `auto_team_receipt` is the only entry to the gate — it really runs the acceptance command and records the exit code plus the **last 4000 characters** of output (the full log lands in `<workspace>/.auto-team/artifacts/<taskId>.log`); a failure turns into `rework` with the evidence sent back to the same member and downstream tasks stay `blocked`. On pass, the acceptance policy (`reviewPolicy`, default `code`) either moves the task straight to `done` or turns it into `review` (awaiting acceptance: the write scope stays held and downstream stays `blocked`); only `auto_team_review` moving it to `done` completes it, and a rejection returns it to `rework`.
5. **Observable panel**: run / task / member all carry duration and tokens (cache hits, output, call count, hit rate = `cacheRead / (input + cacheRead)`); when the source reports nothing the cell reads "not available" — no zeros, no estimates; stalls have three states `none` / `quiet` / `unreported`, only `quiet` (progress signals exist but stopped) is flagged, `unreported` says "insufficient evidence"; a member that ends its turn without a receipt is recorded as `silentFinish`, the task row shows "awaiting receipt", and the lead is notified exactly once.
6. **Team memory + member self-service**: memory is two tracks of md (public + project); entries carry P0/P1/P2, `supersede` replaces older entries, and injection respects a character budget (default 4000 — what does not fit stays out of the context and remains reachable by its `mem://` id); a member can read its own task and submit its own receipt from its own sub-session, while passing someone else's `taskId` returns `FORBIDDEN`.

## 30-second tour

All commands run at the repo root; copy this line first (it lands on the repo root from any subdirectory):

```bash
export REPO="$(git rev-parse --show-toplevel)" && cd "$REPO"
```

Prerequisites: Node satisfies `^24.22.3 || >=26.13.1` (CI pins `v24.22.3`, the `0.3.0-rc.2` host embeds Node `24.22.3`; the dev terminal's `v26.11.1` is below the `>=26.13.1` floor, so `pnpm` warns `Unsupported engine`); DSH host `>=0.3.0-rc.2 <0.4.0`; the client's React 19 (`^19.3.1`) is supplied by the host. Run `node -v` first to check (if it does not satisfy the range, step 2's `pnpm install` / `pnpm build` prints `WARN Unsupported engine`).

1. **Install** (this machine uses profile `desktop`; `dsh` is not on PATH):

```bash
cd "$REPO" && pnpm install
cd "$REPO" && pnpm build
cd ~/.dsh/profiles/desktop
pnpm add "file:$REPO"
grep -n '"dsh-auto-team"' package.json
```

If `grep` shows only 1 line (no `dsh.profile.bundles` entry), add `"dsh-auto-team"` to that array by hand, then restart.

**Upgrade (local profile)**: after `pnpm build`, hard-linking only `lib/` into the profile does **not** update the `dsh-auto-team/package.json` version inside the profile (it stays `0.3.17`); you must re-`add`/re-`install`. The DSH-bundled pnpm on this machine is `11.28.5` (while `pnpm --version` on PATH is `10.34.7`); from the profile directory run `pnpm remove dsh-auto-team && pnpm add "file:$REPO"` (set `$REPO` to the repo root per "30-second tour" first); then `grep -n '"version"' node_modules/dsh-auto-team/package.json` should show `0.3.18` — restart the host and refresh the GUI; the always-on prompt is fixed when a session is created / the host loads, so reload the host and open a new session to get the new wording (existing sessions do not refresh).

2. **Turn it on**: restart the host and refresh the GUI. The "auto team" capsule on the **left** of the composer is the per-session master switch, off by default; it is live only when all four are present — capsule, session-header button, right-side tab, settings section. Miss one and the install is incomplete.

3. **Dispatch the first task and accept it**: tell the lead the goal (e.g. "split this requirement into tasks and dispatch the team"). The lead calls `auto_team_plan`, every task needs a `roleId` and an **executable** `acceptance` (a blank one rejects the whole batch), and a saved plan **auto-dispatches**; after a member reports back, the lead session with the switch on (or that member) submits a receipt, `auto_team_receipt` actually runs the gate, and on `exit 0` the acceptance policy either moves the task straight to `done` or to `review` (awaiting acceptance, downstream stays `blocked`), after which only `auto_team_review` passing makes it `done` and a rejection returns it to `rework`.

Rollback is three commands (the last line should print `0`):

```bash
cd ~/.dsh/profiles/desktop
pnpm remove dsh-auto-team
grep -c '"dsh-auto-team"' package.json
```

## How one requirement runs

| Step | What happens | What you can see / change |
| --- | --- | --- |
| Split | The lead calls `auto_team_plan` to build tasks with `dependsOn`, each with a `roleId` + `acceptance`; blank acceptances, missing dependencies or cycles reject the whole batch | Expand a task on the Tasks page to cancel / skip / change its acceptance (irreversible actions ask for confirmation); cancelling drops the member count to 0 |
| Dispatch | Ready tasks are taken in dependency order, at most `maxConcurrent`; write-scope conflicts queue as `waiting`; `auto_team_dispatch` only confirms idempotently (no `runId` is rejected outright) | Task status: `pending` / `blocked` / `ready` / `waiting` / `running` / `gate` / `review` / `rework` / `done`, plus `paused` (frozen), `interrupted` (member interrupted, resumable), `failed`, `cancelled` and `skipped` |
| Work | Members are resumable sub-agents reached directly with `auto_team_message`; idle members may be reused, and a different route creates a new member | Click a member card or a flow node to open that member's session |
| Receipt | A member or the lead calls `auto_team_receipt`, which really runs acceptance and records the exit code and output tail; a failure turns into `rework`, the evidence goes back to the same member, downstream stays `blocked`, and the per-task rework cap defaults to 3 (configurable 1..10); on `exit 0` the acceptance policy (`reviewPolicy`, default `code`) either moves the task straight to `done` or to `review` (awaiting acceptance: the write scope stays held and downstream stays `blocked`) | Gate conclusion and command on the task row, full log in artifacts, "rework" / "awaiting acceptance" badge with evidence, no auto-retry past the cap |
| Manual acceptance | A reviewer (never the original author) calls `auto_team_review` on a `review` task: `pass` → `done`; `fail` + reasons → `rework`, with each required fix sent back to the original member | "Awaiting acceptance" badge; the write scope stays held and downstream stays `blocked` until it passes |
| Requirement changed | Pass `revise: true` to stay in the same run (without it a new run is created); `auto_team_add_tasks` appends, and cancelled tasks keep their downstream `blocked` | The "requirement updated" capsule at the top of the panel |

## Capabilities

| Capability | Entry point | Notes |
| --- | --- | --- |
| Enable / disable (per session, default off) | Capsule on the left of the composer | `conversation.input.left`; when off every tool answers "not enabled" |
| Right-side panel (tasks / history / memory) | "Auto team" tab in the right sidebar | keyed slot: `sidebar.right.pane.tab` + `.title`, and it must also register into `sidebarRightTabs`; the Tasks page bottom lists write-scope holds and the lead's own edits |
| Project library / memory | Left sidebar section + full-page main area; panel "Memory" (project track), "Global" (public track) | Falls back to an inline library if the main-area registration fails; two-track md, also via `auto_team_memory` |
| Settings / roles / skills | "Auto team" settings section | 6 base parameters + step-reminder threshold + acceptance policy (`reviewPolicy`: `code` default = only tasks whose write scopes touch `src/` go to manual acceptance; `all` = all tasks; `off` = none, a passing gate means `done`); 11 built-in roles + 12 skills, editable but not deletable (built-in skills can be restored); user-created roles and user skills are deletable |
| Lead tools (9) | Callable in any session with the switch on | `plan` → `dispatch` form the backbone; `add_tasks` / `status` / `message` / `receipt` (the only entry to the gate) / `review` (acceptance verdict) / `memory` / `role` complete the set; when disabled all of them return the same "auto team is not enabled…" message |

## Team self-evolution

Three mechanisms let team memory harden and retire on its own; they only touch auto-promoted managed entries — hand-written memory and legacy entries stay untouched.

- **Three-strike promotion**: a failure fingerprint (normalized gate command + error class + failing test name) is promoted to a project-track `pitfalls.md` **P0** (`source` = `系统/晋升`) only after it hits on **≥3 distinct local dates**; several hits on one date or across tasks of one run count as one date. Before promotion the candidate lives in the project memory directory's `.promote-ledger.json` (a dot-file: not injected, no share of the 40-entry file quota); once promoted, another hit updates the entry in place; when all 40 entries are P0 the transition records `quota-deferred`, keeps the candidate and evicts no P0.
- **`requireRedProof` red-green gate**: when a task item carries `requireRedProof: true` (only strict `true` counts), a receipt closing it as `done`/`review` must include a **red proof** `redProof: { command, exitCode, tail, at }` — a new test run against the unfixed code, where `exitCode` is a non-zero number (`0`, `null` and timeouts do not count), `tail` is the failure output, and `at` is a millisecond timestamp no more than 5 minutes ahead of now. Missing or invalid → `rework` with the reason (exhausted attempts → `failed`), even when the gate itself exits `0`; a valid proof is stored on the task, visible in snapshots/panel, and reusable for a later close. Limitation: the host checks shape and time only and **does not re-run the red-proof command**, so it cannot prove the failing test really ran.
- **Automatic constraint reclamation**: an auto-promoted P0 (`source` = `系统/晋升`, parseable tail, still `active`) whose latest hit is **≥30 calendar days** ago is downgraded in place to **P1 / reclaimed** while a run's terminal memory (`terminated`/`cancelled`) is sunk — not deleted, no tombstone, no quota released; it stays injectable, searchable and manually upgradable. Entries with paired regression evidence (the same normalized command passed later) are **never** reclaimed; hand-written, non-promoted, tail-less, non-canonical or superseded entries are untouched. A later failure of the same fingerprint returns the entry to P0/active; there is no timer.
- **Real-host smoke**: from the repo root run `node scripts/real-host-smoke.mjs --dry-run` for a read-only preflight (no writes, no process, no HTTP; exit 0 on pass, 3 when a prerequisite is missing); the real run `node scripts/real-host-smoke.mjs --execute` is **lead / main agent only**: it clones the desktop profile into a temporary isolated root with both `HOME` and `DSH_HOME` pointing at that root (never the real `~/.dsh`), hard-codes port 51890, asserts the boot log has no `did not activate`/`without inject` warning and that a cookie-authenticated `GET /api/auto-team/snapshot?sessionId=r72-smoke` returns 200 with `roles`, then cleans up and confirms the real `~/.dsh/auto-team` fingerprint is unchanged. Parameters and the exit-code table: the "smoke 脚本" section of [REAL-HOST-VERIFY.md](docs/teamflow/architecture/REAL-HOST-VERIFY.md).

## Screenshots

Four screenshots from a real host (macOS desktop, 1728×1084; the tasks page and dependency graph come from a 5-task / 5-member run on 2026-11-10):

![Panel overview: conversation plus the right-side panel (left navigation cropped)](docs/images/panel-overview.png)
Panel overview: the conversation area plus the right-side "auto team" panel, left navigation cropped.

![Tasks page: progress, role member cards, gate conclusions](docs/images/panel-tasks.png)
Tasks page: run header (`plan 5 · members 5 · concurrency 0/3`), usage block, member cards grouped by role (role / task / duration), completion ring and per-task gate conclusions.

![Dependency graph: solid = done, dashed = unfinished](docs/images/panel-flow.png)
Dependency graph: every node carries its tokens and duration (unavailable reads "not available", never 0), and clicking a node opens the member session that runs it.

![The auto-team switch at the bottom-left of the composer](docs/images/entry.png)
Entry point: the capsule at the bottom-left of the composer, enabled per session; while off no member is ever created.

Source files of all four images: [panel overview](docs/images/panel-overview.png), [tasks page](docs/images/panel-tasks.png), [dependency graph](docs/images/panel-flow.png), [composer switch](docs/images/entry.png).

## Compatibility and version support

| Component | Required / verified | Evidence |
| --- | --- | --- |
| Node.js | `^24.22.3 || >=26.13.1` (declared); CI pins `v24.22.3`, the `0.3.0-rc.2` host embeds Node `24.22.3`; the dev terminal's `v26.11.1` is below the declared range (`pnpm` warns `Unsupported engine`) | `package.json` `engines.node`; `node -v` |
| DSH host | `>=0.3.0-rc.2 <0.4.0` (declared); on `0.3.0-rc.2` (macOS desktop) the plugin is confirmed active with `auto_team_*` tools available | `package.json` `engines.dsh`; `CFBundleShortVersionString` |
| React (client runtime) | peer `^19.3.1`, supplied by the host (`lib/client.js` does not bundle React); `devDependencies` use `react` / `@types/react` 19.3.x for type checking | `package.json` `peerDependencies.react` / `devDependencies` |
| Member API boundary | **since 0.2.2-rc.2** member capabilities live in `subagents`; the old `agentTeams` only keeps task-book methods | `HostSubagents` in `src/host/adapters.ts` |

**Honest boundary**: on `0.3.0-rc.2` only plugin activation and tool availability are confirmed; panel rendering (React 19) and `subagents` spawn / resume / interrupt have no real-host regression yet, only unit tests and source checks against the host. `engines.dsh` is a declared range, not a per-version verification; 0.2.x hosts are out of support.

```bash
node -v
node -e "const p=require('./package.json');console.log(p.version,p.engines.node,p.engines.dsh)"
```

License: MIT (see [LICENSE](LICENSE))

## Where data lands

| Path | Contents |
| --- | --- |
| `~/.dsh/auto-team/runs/` | Run state: plan, tasks, member bindings, gate evidence, `termination` |
| `~/.dsh/auto-team/sessions.json`, `settings.json` | Per-session switch; 6 base parameters (concurrency, memory budget, stall threshold, rework cap, gate timeout, lead model) + step-reminder threshold (0 = off) |
| `~/.dsh/auto-team/roles/<id>.json`, `skills/<id>.md` | Roles and skills (seeded on first start; built-in roles and built-in skills are editable but not deletable, and built-in skills can be restored; user-created roles and user skills are deletable) |
| `~/.dsh/auto-team/memory/public/`, `<workspace>/.auto-team/memory/` | Public (cross-project) and project memory; the project `workspace` is resolved from the real run project and reports `degraded/degradeReason` when it cannot be resolved |
| `<session workspace>/.auto-team/artifacts/<taskId>.log` | Full gate log (relative paths inside acceptance commands are usable) |

Panel endpoints `GET/POST /api/auto-team/*` now go through the host's own admission first: an untrusted Host/Origin gets `403` and an unauthenticated peer gets `401`, and neither reaches the handlers. On hosts without `connection.requestRejection` the plugin degrades to the old behaviour (no check) and logs a single warning — this matches the host's own `/api/*` policy instead of adding a separate auth layer.

Inspect what landed, and clean up historical data (backfill is idempotent; curation starts as a dry run):

```bash
ls ~/.dsh/auto-team/
ls ~/.dsh/auto-team/runs/ | tail -5
ls .auto-team/memory/
node src/host/memory/backfill-cli.ts --dry-run
node src/host/memory/curate-cli.ts --track project --dir "$(pwd)/.auto-team/memory" --dry-run
```

## Troubleshooting

The three most common cases only; the rest are in [ARCHITECTURE.md](docs/teamflow/architecture/ARCHITECTURE.md) §9 and [memory.md](docs/teamflow/memory.md).

| Symptom | Real cause | Fix |
| --- | --- | --- |
| Every tool answers "not enabled" | Tools identify the session via `exec.agent.id`, the panel records the switch on the real session | Flip the switch in the **same session**; never fall back to `'current'` |
| Build is green but the right-side tab never appears | A keyed slot without `key`, or the tab was not registered into `sidebarRightTabs` | Both keys and `register({id})` must match; rerun `pnpm test` after the fix |
| Every panel request is `HTTP 404` | `webServer` is not active yet at `apply` time | This repo registers in two stages (try once + `ctx.inject(['webServer'])`); in DevTools `GET /api/auto-team/snapshot?sessionId=…` should be 200 and include `roles` |

```bash
grep -rn 'sidebarRightTabs' src/client/slots.ts
grep -rn 'ctx.get' src/host/adapters.ts | wc -l
node --test test/r29-packaging.test.ts
```

## Known limitations

- **A member session can only see / submit its own task**, and member self-service is also gated by the switch: when the lead session that owns the run is off, `status` and `receipt` both answer "not enabled".
- **Configured concurrency may be clamped by the host**: setting 6 may still run 3; the setting is a request, and the snapshot carries requested / clamped markers.
- **The left sidebar section and full-page project library are not verified on a real host (U2)**: a failed registration falls back to the inline panel library, so the right panel is unaffected; the four screenshots only cover the right panel and the composer entry.
- **Pause only stops dispatch, receipts, and stall detection**: running members keep writing files; interrupt that member in the panel to stop it immediately; a saved plan auto-dispatches with no "review first" switch, so pause before confirming if you want to review.
- **Usage on old runs may stay "not available" forever**: those runs ended on older builds and their sessions are gone; the memory page token count carries `≈` because it is estimated from characters (about "chars / 2"), not provider-reported.

## Development and verification (must be green before committing)

```bash
cd "$REPO" && pnpm typecheck
cd "$REPO" && pnpm test
cd "$REPO" && pnpm build
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
npm pack --dry-run --cache /tmp/npm-pack-cache
```

Reproduce the whole chain in one line:

```bash
export REPO="$(git rev-parse --show-toplevel)" && cd "$REPO" && pnpm typecheck && pnpm test && pnpm build && node --input-type=module -e "await import('./lib/index.js')" && node --input-type=module -e "await import('./lib/client.js')" && npm pack --dry-run --cache /tmp/npm-pack-cache
```

- Baseline (measured 2026-12-23 on this machine, Node `v26.11.1`): `pnpm test` exits 0 with **2424 pass / 0 fail / 2 skipped / 1 todo** (2427 tests in total; the skips are the two optional real-host hooks `R24_REAL_RUN` and `R65_REAL_RUN`, which do not run by default and need no data from the local disk; the single todo is the known leftover QA-DEF-02 — an already-`done` task whose acceptance is edited still waits for the re-run gate while holding the run lock); `npm pack --dry-run` lists 9 files (`package.json`, `LICENSE`, both READMEs, `cordis.patch.yml`, both `lib/` bundles, `locale/en.json`, `locale/zh.json`), with `LICENSE` included automatically by npm.
- Do not bypass: `lib/` must be committed (it is the `pnpm add file:` install source); local imports carry the `.ts` extension; host and client never import each other and only talk over `GET/POST /api/auto-team`; host service access is concentrated in `src/host/adapters.ts`.

## Documentation

| What you need | Where |
| --- | --- |
| Architecture, module contracts, data flow, build / test / CI, unfinished list | [ARCHITECTURE.md](docs/teamflow/architecture/ARCHITECTURE.md) |
| Host events, UI slots, real-host verification | [HOST-EVENTS.md](docs/teamflow/architecture/HOST-EVENTS.md), [UI-SLOTS.md](docs/teamflow/architecture/UI-SLOTS.md), [REAL-HOST-VERIFY.md](docs/teamflow/architecture/REAL-HOST-VERIFY.md) |
| Revising one requirement: merge, cancel, stopping states | [r21 merge & replan](docs/teamflow/2026-11-10-r21-merge-replan/QA-REPORT.md) |
| Team conventions and pitfalls | [memory.md](docs/teamflow/memory.md) |
| Per-requirement task folders (newest first = iteration history) | [docs/teamflow/](docs/teamflow/) |
| Collaboration rules and doc index | [AGENTS.md](AGENTS.md) |
