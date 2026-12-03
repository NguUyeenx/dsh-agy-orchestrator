// @local/dsh-agy-orchestrator
// Model-facing tools to drive the Antigravity CLI (agy) from DeepSeek Harness.
//   agy_run            -> delegated headless run, DSH receives the JSON result
//   agy_open           -> open the real agy TUI in a sidebar terminal (0 DSH tokens)
//   agy_conversations  -> list/resume saved agy conversations (handoff between modes)
//   agy_status         -> read the delegation audit log
import { defineTool } from '@deepseek-ai/dsh-tools'
import { spawn } from 'node:child_process'
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

export const inject = ['tools', 'terminals', 'systemPrompt']

// Resolve defaults next to this module, so the bundle is portable: the driver
// and the run log live in the same directory as index.js.
const pluginDir = dirname(fileURLToPath(import.meta.url))
const defaultDriverPath = join(pluginDir, 'agy-driver.ps1')
const defaultLogPath = join(pluginDir, 'agy-runs.log')

/** Runtime configuration schema — editable through the plugin's Settings surface. */
export const Config = z.object({
  driverPath: z.string().default(defaultDriverPath),
  logPath: z.string().default(defaultLogPath),
})

const MODEL_TIERS = 'model tiering: gemini-4-neon-low / claude-sonnet-5-5-low for triage and quick reads; '
  + 'gemini-4-neon-medium/high for standard reverse-engineering and decompile; '
  + 'gemini-4-neon-xhigh / claude-opus-5-5-high for hard deobfuscation and exploit chains.'

const ROUTING_BRAIN = 'Antigravity CLI (agy) delegation rules. '
  + 'Prefer agy for heavy work (reverse-engineering, decompile, long code analysis) to keep this '
  + 'session\'s context thin; do not do the heavy work yourself unless agy refuses. '
  + 'agy_open opens the agy TUI in the sidebar terminal for the human to drive directly and costs '
  + 'zero of your tokens — use it for tight iterative loops (memory hunting, interactive debugging) '
  + 'where the human drives agy; after the human finishes, use agy_conversations to find the '
  + 'conversation id and resume it later. agy_run is a delegated headless run where you receive the '
  + 'structured result — use it for one-shot heavy tasks where you need the result to continue. '
  + 'agy_status audits the delegation log. '
  + MODEL_TIERS + '. '
  + 'When agy cannot complete a task (declined or errored; the result carries refused: true), '
  + 'continue that work in this session instead. Phrase every agy prompt as a clear, '
  + 'self-contained task.'

export function apply(ctx, config = {}) {
  const driver = config.driverPath ?? defaultDriverPath
  const logPath = config.logPath ?? defaultLogPath

  ctx.systemPrompt.section({ name: 'tool:agy', order: 1715, text: ROUTING_BRAIN })

  // Async subprocess runner: never blocks the event loop and honors the tool
  // call's abort signal, so long agy runs survive and cancel cleanly.
  const runAsync = (cmd, args, signal) => new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    const settled = { status: null, signal: null, error: null }
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    const onAbort = () => { child.kill('SIGKILL') }
    if (signal) {
      if (signal.aborted) { child.kill('SIGKILL'); resolve({ status: null, stdout, stderr, aborted: true }); return }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort)
      settled.error = String(err.message)
      resolve({ status: null, stdout, stderr, error: settled.error, aborted: signal?.aborted ?? false })
    })
    child.on('close', (code, sig) => {
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({ status: code, stdout, stderr, aborted: signal?.aborted ?? false })
    })
  })

  const runDriver = (args, signal) =>
    runAsync('pwsh', ['-NoProfile', '-File', driver, ...args], signal)

  const runAgy = (args, signal) =>
    runAsync('agy', args, signal)

  // Batch runner: one agy process, N prompts via stream-json stdin, N result events.
  const runBatch = (prompts, model, signal) => new Promise((resolve) => {
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--dangerously-skip-permissions']
    if (model) args.push('--model', model)
    const child = spawn('agy', args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    for (const p of prompts) {
      child.stdin.write(JSON.stringify({ event: 'user', message: { content: p } }) + '\n')
    }
    child.stdin.end()
    const onAbort = () => child.kill('SIGKILL')
    if (signal) {
      if (signal.aborted) { child.kill('SIGKILL') } else signal.addEventListener('abort', onAbort, { once: true })
    }
    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({ status: null, error: String(err.message), results: [], stderr, aborted: signal?.aborted ?? false })
    })
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort)
      const results = stdout.split(/\r?\n/).filter(Boolean)
        .map((l) => { try { return JSON.parse(l) } catch { return null } })
        .filter((e) => e && e.event === 'result')
        .map((e) => e.result)
      resolve({ status: code, results, stderr, aborted: signal?.aborted ?? false })
    })
  })

  // ---- agy_run: delegated headless, DSH collects the structured result ----
  ctx.tools.register(defineTool({
    name: 'agy_run',
    description: 'Run a heavy task in the Antigravity CLI (agy) headless and return its result. '
      + 'Use this for heavy reverse-engineering, decompile, and long code-analysis work so the '
      + 'heavy artifacts stay out of this session\'s context. Prefer delegating over doing the work '
      + 'yourself; fall back to doing it in-session when agy cannot complete it (the result carries a '
      + '`refused` flag). '
      + MODEL_TIERS,
    parameters: {
      prompt: {
        type: 'string',
        required: true,
        description: 'The complete self-contained task for agy. Phrase it as a clear, self-contained task.',
      },
      model: {
        type: 'string',
        description: 'agy model id. Defaults to agy\'s default model.',
      },
      timeout: {
        type: 'string',
        description: 'agy --print-timeout Go duration (e.g. "60s", "5m"). Default "0s" waits until done.',
      },
      workingDirectory: {
        type: 'string',
        description: 'Directory agy runs in. Defaults to the session working directory.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
      }],
    },
    async execute(args, exec) {
      const argv = ['-Prompt', args.prompt, '-PassThru']
      if (args.model) argv.push('-Model', args.model)
      if (args.timeout) argv.push('-Timeout', args.timeout)
      if (args.workingDirectory) argv.push('-WorkingDirectory', args.workingDirectory)
      const r = await runDriver(argv, exec.signal)
      let parsed = null
      try { parsed = JSON.parse(r.stdout) } catch { /* keep raw */ }
      return {
        exitCode: r.status,
        aborted: r.aborted,
        ...(parsed ?? { raw: r.stdout }),
        ...(r.stderr ? { stderr: r.stderr } : {}),
        ...(r.error ? { spawnError: r.error } : {}),
      }
    },
  }))

  // ---- agy_batch: N prompts in one warmed process (stream-json) ----
  ctx.tools.register(defineTool({
    name: 'agy_batch',
    description: 'Run multiple agy prompts in a single warmed agy process (stream-json stdin), '
      + 'returning one result per prompt. The first prompt pays the fixed startup cost; later prompts '
      + 'reuse the cached system prompt and cost a fraction of the tokens. Use to batch several '
      + 'independent heavy tasks into one process instead of many separate agy_run calls. The prompts '
      + 'share one continuous conversation, so keep them independent or order them deliberately.',
    parameters: {
      prompts: {
        type: 'array',
        required: true,
        description: 'List of task prompts. Each is sent as one user turn and yields one result.',
        items: { type: 'string' },
      },
      model: {
        type: 'string',
        description: 'agy model id. Defaults to agy\'s default model.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const r = await runBatch(args.prompts ?? [], args.model, exec.signal)
      return {
        exitCode: r.status,
        aborted: r.aborted,
        resultCount: r.results.length,
        results: r.results,
        ...(r.stderr ? { stderr: r.stderr } : {}),
        ...(r.error ? { spawnError: r.error } : {}),
      }
    },
  }))

  // ---- agy_open: open agy TUI in a sidebar terminal for the human ----
  ctx.tools.register(defineTool({
    name: 'agy_open',
    description: 'Open the real Antigravity CLI (agy) interactive TUI in a persistent sidebar terminal, '
      + 'so the human can watch the full live process and keep typing into agy directly. Fire-and-forget: '
      + 'you do NOT receive the result and this costs zero of your context tokens. Use it for tight '
      + 'iterative loops (memory hunting, interactive debugging, quick back-and-forth) where the human '
      + 'drives agy directly. After the human finishes, call agy_conversations to find the conversation '
      + 'id and resume it later with `conversationId`. '
      + MODEL_TIERS,
    parameters: {
      prompt: {
        type: 'string',
        description: 'The initial task to hand to the agy TUI. Omit when resuming a conversation.',
      },
      conversationId: {
        type: 'string',
        description: 'Resume a previous agy conversation by id (from agy_conversations) instead of starting new.',
      },
      model: {
        type: 'string',
        description: 'agy model id. Defaults to agy\'s default model.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (!exec.agent) return { error: 'no agent context available' }
      const spawn = await ctx.terminals.spawn(exec.agent, { type: 'shell', name: 'agy' }, exec.signal)

      const modelFlag = args.model ? ` --model '${args.model.replace(/'/g, "''")}'` : ''
      let cmd
      if (args.conversationId) {
        const resume = `agy --conversation '${args.conversationId.replace(/'/g, "''")}'${modelFlag}`
        if (args.prompt) {
          const promptFile = join(tmpdir(), `agy-prompt-${Date.now()}.txt`)
          writeFileSync(promptFile, args.prompt, 'utf8')
          const safePath = promptFile.replace(/'/g, "''")
          cmd = `$p = Get-Content -Raw '${safePath}'; ${resume} -i $p`
        } else {
          cmd = resume
        }
      } else {
        const promptFile = join(tmpdir(), `agy-prompt-${Date.now()}.txt`)
        writeFileSync(promptFile, args.prompt ?? '', 'utf8')
        const safePath = promptFile.replace(/'/g, "''")
        cmd = `$p = Get-Content -Raw '${safePath}'; agy -i $p${modelFlag}`
      }
      ctx.terminals.startSend(exec.agent, spawn.sessionId, { text: cmd, submit: true })
      return {
        sessionId: spawn.sessionId,
        name: 'agy',
        type: spawn.type,
        mode: args.conversationId ? 'resume' : 'new',
        promptPreview: (args.prompt ?? '').slice(0, 200),
        note: 'the agy TUI is running in the sidebar terminal; interact with it directly',
      }
    },
  }))

  // ---- agy_conversations: list saved conversations for handoff ----
  ctx.tools.register(defineTool({
    name: 'agy_conversations',
    description: 'List saved agy conversations (id, size, modified, status, title). Use after agy_open to '
      + 'find the conversation the human just worked in, then resume it with agy_open `conversationId`, so '
      + 'the agent can pick up where the human left off without losing context.',
    parameters: {
      lines: {
        type: 'number',
        description: 'Maximum number of most recent entries to show. Defaults to 20.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    },
    async execute(_args, exec) {
      const r = await runAgy(['conversations', 'list'], exec.signal)
      return { exitCode: r.status, output: r.stdout, ...(r.stderr ? { stderr: r.stderr } : {}) }
    },
  }))

  // ---- agy_status: audit the delegation log ----
  ctx.tools.register(defineTool({
    name: 'agy_status',
    description: 'Read the agy delegation audit log and return a summary of every run: timestamp, prompt, '
      + 'model, status, whether it was a refusal, and tokens burned. Use to report or audit which tasks were '
      + 'delegated to agy and what they cost.',
    parameters: {
      lines: {
        type: 'number',
        description: 'Maximum number of most recent entries to return. Defaults to 20.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      const limit = args.lines ?? 20
      if (!existsSync(logPath)) return { entries: [], message: `no log at ${logPath}` }
      const lines = readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean)
      const entries = lines.slice(-limit).map((l) => {
        try { return JSON.parse(l) } catch { return { raw: l } }
      })
      return { entries, total: lines.length }
    },
  }))
}
