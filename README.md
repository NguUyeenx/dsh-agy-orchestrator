# dsh-agy-orchestrator

> A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) v3 super-orchestrator
> plugin that drives the [Antigravity CLI](https://antigravity.google) (`agy`) directly from
> DSH — with live `stream-json` telemetry, a compact 3-layer model picker, Auto-Pilot resilience,
> background jobs, Map-Reduce swarm execution, cross-family verification, and isolated Git
> Worktree diff cards.

![version](https://img.shields.io/badge/version-3.0.0-111827)
![platform](https://img.shields.io/badge/platform-Windows-blue)
![license](https://img.shields.io/badge/license-MIT-green)
![dsh](https://img.shields.io/badge/DSH-plugin-7c3aed)
![agy](https://img.shields.io/badge/agy-Antigravity%20CLI-f59e0b)

---

## Why

DSH and `agy` are independent agent runtimes with separate context windows and token pools.
Dumping a 30k-line codebase scan or decompilation report directly into a DSH thread taxes every
subsequent turn.

`dsh-agy-orchestrator` v3 connects both runtimes natively:
- **Zero-overhead Node.js `stream-json` runner** — spawns `agy` directly with live step/tool
  telemetry and automatic spillover of large responses to disk artifacts.
- **Compact 3-layer Model Picker** — select models directly from the DSH session header capsule
  (grouped cleanly into 6 compact family rows with inline tier pills), override per-session or
  globally, or leave on `Auto` for task-based routing.
- **Agy Live Mission Control (Better Sidebar)** — watch running jobs stream thinking/tool calls
  in real time over SSE, kill/steer background runs, inspect Sticky Cache threads, and open saved
  artifacts with one click.
- **Auto-Pilot Resilience** — automatic Sticky Workspace Cache reuse (`topic`), Timeout
  Auto-Resume stitching on `print_timeout`, and Cross-Family Quota Failover (Gemini ↔ Claude)
  when a 5-hour quota bucket runs low (never overriding user-pinned models).
- **Safe Editing & Verification** — isolated Git Worktree patches rendered as native DSH
  `DiffResultView` cards before applying, Map-Reduce parallel swarms, and Gemini × Claude
  cross-family verification.

---

## Architecture

```text
DSH Header Capsule / Better Sidebar ("Agy Live")
   │  HTTP + SSE (/agy-orchestrator/api/*)
   ▼
@local/dsh-agy-orchestrator (index.js)
   ├── model-state.js   ──▶ 3-layer precedence: session_pinned > global_pinned > preferred > auto
   ├── autopilot.js     ──▶ Sticky Workspace Cache, Timeout Auto-Resume, Quota Failover, Artifact Index
   ├── job-manager.js   ──▶ Non-blocking background job registry + SSE event bus
   ├── pipelines.js     ──▶ Map-Reduce Swarm, Dual-Model Verify, Git Worktree Sandbox
   ├── agy-runner.js    ──▶ Native Node.js `agy --output-format stream-json` runner + spillover
   └── Sidebar PTY      ──▶ Interactive `agy` TUI (`agy_open`) for zero-DSH-token sessions
```

---

## Tools (14)

| Tool | Purpose |
|---|---|
| `agy_run` | Run a heavy task headless via native `stream-json`. Supports `topic` Sticky Cache reuse, `conversationId` continuation, `jsonSchema` presets, timeout auto-resume, quota failover, and artifact spillover. |
| `agy_spawn` | Launch a non-blocking background `agy` job and return a `jobId` immediately so the DSH agent can continue working in parallel. |
| `agy_jobs` | List, inspect, `wait`, `kill`, or `steer` live background jobs (sending follow-up turns onto an existing job's conversation). |
| `agy_map_reduce` | Fan out a list of items across a parallel `agy` worker pool (fast tier) and synthesize all results in a final Reduce pass (deep tier). |
| `agy_verify` | Two-stage cross-family verification: a Builder model performs the task, and a different model family (Gemini ↔ Claude) independently audits the result (`PASS` / `ISSUES`). |
| `agy_patch` | Run edits inside a temporary isolated `git worktree`, execute an optional verification command, render a native DSH `DiffResultView` card, and optionally apply the saved `.patch` to the main repository. |
| `agy_artifacts` | Search saved spillover/pipeline artifacts and list or clear Sticky Workspace Cache conversation threads. |
| `agy_batch` | Send multiple prompts sequentially through a single warmed `agy` process over `stream-json` to maximize prompt-cache reuse. |
| `agy_open` | Open the interactive `agy` CLI TUI in DSH's sidebar terminal (optional resume by `conversationId`). Zero DSH tokens after launch. |
| `agy_model` | Inspect or update the active model policy (`auto`, `pinned`, `preferred`), model ID, effort level, and scope (`global` or `session`). |
| `agy_quota` | Check live Antigravity quota buckets (5-hour and weekly percentages for Gemini and Claude families). |
| `agy_conversations` | List recent `agy` conversations sorted newest-first for seamless handoff and continuation. |
| `agy_status` | Read the delegation audit log (`agy-runs.log`) with token counts, durations, statuses, and decline flags. |
| `agy_mcp` | List, add, remove, or probe MCP servers registered with `agy`. |

---

## UI Surfaces

1. **Header Model Capsule (`conversation.session.header.utilities`)**
   - Displays the active model badge, live running job count, and quota indicators.
   - Click to open the compact popover:
     - **Scope toggle**: `Global` (persisted to DSH plugin settings) vs `This chat` (session-only override).
     - **Mode selector**: `Auto`, `Pinned`, `Preferred`.
     - **Compact Model Families**: all model variants grouped by family on single rows with inline tier pills (`low` / `med` / `high` / `xhigh` / `max`), plus custom model ID input and effort override.
     - **Auto-Pilot toggles**: live switches for Quota Failover and Timeout Auto-Resume.
2. **Agy Live Mission Control Tab (`betterSidebar`)**
   - Real-time SSE stream of active and recent jobs (current tool, live step preview, elapsed time, tokens, cache hits, kill button).
   - Quick tabs for Sticky Cache threads and searchable Artifacts.

---

## Requirements

- **Windows** (Node.js 20+, PowerShell 7 `pwsh` recommended for `agy_open` sidebar terminal and standalone `agy-driver.ps1`).
- **DeepSeek Harness (DSH) Desktop** (`0.2.2-rc.5` or compatible).
- **Antigravity CLI (`agy`)** installed on `PATH` and authenticated (`agy -p "hi"` succeeds).
- **Git** on `PATH` (required for `agy_patch` worktree isolation).
- **pnpm** to install the plugin's dependencies.

---

## Quick Start

```powershell
# 1. Install plugin dependencies
cd plugin
pnpm install

# 2. Run the unit & integration test suite
pnpm test

# 3. Install into DeepSeek Harness
#    Use Plugins -> Add plugin and select the `plugin/` directory,
#    or run `plugin_manager install_bundle` pointing at the absolute `plugin/` path.

# 4. Open a new DSH session.
```

---

## Configuration

All paths default to portable locations inside `plugin/` (`agy-runs.log`, `.agy-artifacts/`, `agy-driver.ps1`). No absolute paths need editing after cloning.

Optional overrides in `cordis.patch.yml` or DSH Plugin Settings:

```yaml
- id: agy-orchestrator
  name: '@local/dsh-agy-orchestrator'
  config:
    modelMode: auto             # auto | pinned | preferred
    selectedModel: ''           # e.g. gemini-4-neon-xhigh | claude-opus-5-5-high
    customModel: ''             # arbitrary model ID override
    selectedEffort: auto        # auto | low | medium | high | xhigh | max
    autoQuotaFallback: true     # auto-switch family when 5h quota drops below threshold
    quotaThresholdPct: 12
    autoResumeOnTimeout: true   # auto-continue & stitch on print_timeout
    maxAutoResumes: 2
    maxInlineChars: 8000        # spillover threshold to .agy-artifacts/
    skipPermissions: true       # pass --dangerously-skip-permissions in headless mode
```

### Model Resolution Precedence

1. `session_pinned` — pinned in the current chat via header capsule or `agy_model(scope="session")`
2. `global_pinned` — pinned globally in settings
3. `session_preferred` / `global_preferred` — default unless caller passes an explicit `model`
4. `dsh_auto` / `agy_default` — caller-selected model or `agy` CLI default (eligible for Auto-Pilot Quota Failover)

---

## Usage Examples

```text
# Sticky-cached deep dive (reuses conversation across follow-ups on the same topic)
agy_run: analyze src/parser/ and document all state transitions (topic: "parser-audit")

# Background execution while you keep working in DSH
agy_spawn: run a full dependency and error-handling audit across packages/

# Parallel Map-Reduce over multiple modules
agy_map_reduce: inspect [auth.ts, billing.ts, webhook.ts] and synthesize security findings

# Cross-family double-check (Gemini builds, Claude audits)
agy_verify: trace race conditions in the job queue worker

# Safe worktree refactor with test verification + Diff Card preview
agy_patch: refactor retry backoff to exponential jitter and run `pnpm test`

# Direct interactive TUI in the sidebar (zero DSH tokens)
agy_open: continue refactoring interactively with me
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `authentication required` | Run `agy` once interactively in a terminal to sign in. |
| No sidebar terminal tab on `agy_open` | Confirm `cordis.patch.yml` mounted the terminal plugins and restart DSH. |
| Terminal spawns `cmd.exe` instead of PowerShell | Install PowerShell 7 (`pwsh`) and ensure it is on `PATH`. |
| `agy_patch` reports not a git repository | Run `agy_patch` inside a directory with an initialized `.git` repo and at least one commit. |
| Model picker changes do not appear in another chat | Switch scope from `This chat` to `Global` in the header popover. |

---

## Project Layout

```text
plugin/
├── index.js                     # Plugin entry: Config schema, 14 tools, prompt section, HTTP/SSE wiring
├── client.js                    # Zero-build client UI: Header Model Capsule + "Agy Live" Better Sidebar tab
├── lib/
│   ├── agy-runner.js            # Native Node.js stream-json runner, model/quota discovery, spillover, audit log
│   ├── autopilot.js             # Sticky Workspace Cache, Timeout Auto-Resume, Quota Failover, Artifact Index
│   ├── http-api.js              # Authenticated HTTP endpoints + SSE live telemetry stream
│   ├── job-manager.js           # Background job registry, stream event reducer, kill/wait/steer
│   ├── model-state.js           # 3-layer model & Auto-Pilot state manager + routing prompt builder
│   ├── pipelines.js             # Map-Reduce Swarm, Dual-Model Verify, Git Worktree Sandbox
│   └── presenters.js            # Native DSH tool call/result cards (including DiffResultView)
├── schemas/
│   └── re-task.schema.json      # Structured JSON output preset for binary/code analysis tasks
├── tests/
│   └── orchestrator.test.mjs    # Automated test suite (10 suites)
├── agy-driver.ps1               # Standalone PowerShell bridge (headless, visible window, TUI, batch)
├── cordis.patch.yml             # DSH bundle patch mounting the plugin and sidebar terminal stack
├── locale/en.json               # Plugin display metadata
├── icon.svg
├── package.json
└── pnpm-lock.yaml
README.md
LICENSE
.gitignore
```

---

## License

[MIT](LICENSE)
