# dsh-agy-orchestrator

> A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that drives the
> [Antigravity CLI](https://antigravity.google) (`agy`) from the agent — so heavy work runs in
> `agy` while the DSH session stays thin on tokens.

![platform](https://img.shields.io/badge/platform-Windows-blue)
![license](https://img.shields.io/badge/license-MIT-green)
![dsh](https://img.shields.io/badge/DSH-plugin-7c3aed)
![agy](https://img.shields.io/badge/agy-Antigravity%20CLI-f59e0b)

---

## Why

DSH and `agy` are two different agent runtimes with two different token budgets.
The expensive part of a session is **context**: a 30k-line disassembly dumped into the
DSH thread costs tokens on every following turn.

This plugin moves that work to `agy`, which:
- runs the heavy, multi-step tasks (reverse engineering, decompile, long code analysis)
  and returns only a structured result;
- can hand the **real interactive TUI** to a human in a sidebar terminal for
  zero DSH tokens;
- batches several tasks in one warmed process so later prompts reuse the cached
  system prompt (a fraction of the tokens).

A routing brain (a `systemPrompt` section) teaches the agent which mode to pick, when to
when to fall back, and how to model-tier the work.

## Features

| Tool | What it does | DSH tokens |
|---|---|---|
| `agy_run` | Run one heavy task headless and return its JSON result. Carries a `refused: true` flag when `agy` declines or errors. | per call |
| `agy_batch` | Run N prompts in one warmed `agy` process over `stream-json`. The first prompt pays the fixed startup cost; later prompts hit the cache. | low after first |
| `agy_open` | Open the real `agy` TUI in a **sidebar terminal** for the human to drive directly. Supports resuming a conversation. | **zero** |
| `agy_conversations` | List saved `agy` conversations, so a direct session can be picked up again by the agent. | ~0 |
| `agy_status` | Read the delegation audit log (timestamp, model, status, tokens, refused). | ~0 |

Plus:
- **Sidebar terminal** — `agy_open` spawns a PTY through DSH's terminal stack; the TUI
  renders in the DSH sidebar and accepts keystrokes.
- **Portable bundle** — `driverPath` / `logPath` resolve next to `index.js`; no absolute
  paths to edit after copying.
- **Config schema** — `driverPath` and `logPath` are editable from the plugin's Settings
  surface.

## Requirements

- **Windows** — the driver is PowerShell; the sidebar terminal prefers `pwsh`.
- **DSH desktop** — the bundle mounts `dsh-terminal`, `dsh-terminal-panel` and
  `dsh-client-ui-sidebar-terminal`, which ship with DSH.
- **Antigravity CLI (`agy`)** installed and authenticated:
  run `agy` once interactively, then confirm `agy -p "hi"` prints a response.
- **Node + pnpm** — to install the plugin's own dependencies.

## Quick start

```powershell
# 1. Install the plugin's dependencies
cd plugin
pnpm install

# 2. Install the bundle into DSH — either ask the agent to run
#    plugin_manager install_bundle with the absolute `plugin` directory as target,
#    or use Plugins → Add plugin and pick the `plugin` folder.

# 3. Open a new DSH session.
```

A new session loads the five tools and gains an interactive terminal tab in the sidebar.

## Usage

The agent picks the tool. You can also force one with a prefix.

```text
# natural — the agent routes heavy work to agy
decompile this dll and explain the algorithm
```

```text
# delegated one-shot
agy_run: document the combat state machine of the client sources

# direct TUI (zero DSH tokens)
agy_open: inspect memory and map the entity layout with me

# batch several independent prompts through one warmed process
agy_batch: [task A, task B, task C]
```

### Delegated vs direct

| | `agy_run` | `agy_open` |
|---|---|---|
| who assigns | the agent | the agent sends one prompt, then **you** type |
| progress visible | no | **yes, live in the sidebar** |
| who gets the result | the agent (to continue) | you (in the TUI) |
| DSH tokens | per call | **zero** after launch |

## How it works

```text
DSH agent ──agy_run──────▶ agy headless (JSON)  ──▶ result back to the agent
          ──agy_open─────▶ sidebar PTY + agy TUI ──▶ human drives agy directly
          ──agy_batch────▶ one agy process (stream-json) ──▶ N results
                               │
                               ▼
                    agy-conversations / agy_status (handoff + audit)
```

The routing brain (a `systemPrompt` section) encodes the policy:

- prefer `agy` for heavy work; do it in-session only when `agy` cannot complete it;
- `agy_open` for tight iterative loops (where the human drives), `agy_run` for
  one-shot tasks that need the result;
- when agy declines or errors (`refused: true`), continue that work in-session;
- model tiering: low for triage, medium/high for standard RE, xhigh for hard
  deobfuscation.

## Configuration

`driverPath` and `logPath` default to files next to `index.js`, so a fresh copy works
unedited. Override them in the plugin row's config:

```yaml
- id: agy-orchestrator
  name: '@local/dsh-agy-orchestrator'
  config:
    driverPath: 'C:\path\to\agy-driver.ps1'
    logPath: 'C:\path\to\agy-runs.log'
```

`cordis.patch.yml` also mounts the terminal stack and sets
`preferredShells: [pwsh, powershell]` so `agy_open` gets a PowerShell shell (the
TUI command uses PowerShell syntax).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `authentication required` | Run `agy` once interactively to authenticate. |
| `no PTY backend registered` / no sidebar tab | The terminal rows didn't load — check `cordis.patch.yml`, restart DSH. |
| Terminal opens `cmd.exe` and the command fails | `preferredShells` didn't resolve pwsh; ensure `pwsh` is on PATH. |
| Long task cut short | Prefer `agy_open` for long interactive runs; `agy_run` is best for bounded tasks. |
| Decline false positives | Only unambiguous decline messages are flagged; tune patterns in `agy-driver.ps1`. |

## Project layout

```text
plugin/
├── index.js            # five agy tools + routing brain + config schema
├── package.json        # bundle manifest + dependencies
├── cordis.patch.yml    # mounts the plugin and the terminal stack
├── agy-driver.ps1      # headless/JSON bridge, decline detection, audit log
├── icon.svg
├── locale/en.json
└── pnpm-lock.yaml
README.md
LICENSE
.gitignore
```

## License

[MIT](LICENSE)
