// Native Node.js runner for Antigravity CLI (agy) — v3.0 Portable Live Stream Edition.
// Uses `--output-format stream-json` for real-time step/delta streaming, captures
// `conversation_id` immediately from `init`, terminates full process trees on abort,
// supports `--remote-agent`, artifact spillover, and conversation compaction.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const PLUGIN_DIR = resolve(__dirname, '..')

export const EFFORT_LEVELS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max']

export const SCHEMA_PRESETS = {
  're-task': join(PLUGIN_DIR, 'schemas', 're-task.schema.json'),
}

/** Fallback catalog derived from `agy models` (refreshed dynamically at runtime). */
export const KNOWN_MODELS = [
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', family: 'Gemini 4 Neon', quotaGroup: 'gemini', tier: 'xhigh' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', family: 'Gemini 4 Neon', quotaGroup: 'gemini', tier: 'high' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)', family: 'Gemini 4 Neon', quotaGroup: 'gemini', tier: 'medium' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)', family: 'Gemini 4 Neon', quotaGroup: 'gemini', tier: 'low' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)', family: 'Gemini 4 Carbon', quotaGroup: 'gemini', tier: 'high' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)', family: 'Gemini 4 Carbon', quotaGroup: 'gemini', tier: 'medium' },
  { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low)', family: 'Gemini 4 Carbon', quotaGroup: 'gemini', tier: 'low' },
  { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)', family: 'Gemini 4 Hydrogen', quotaGroup: 'gemini', tier: 'xhigh' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)', family: 'Gemini 4 Hydrogen', quotaGroup: 'gemini', tier: 'high' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)', family: 'Gemini 4 Hydrogen', quotaGroup: 'gemini', tier: 'medium' },
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)', family: 'Gemini 4 Hydrogen', quotaGroup: 'gemini', tier: 'low' },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', family: 'Orchestrator', quotaGroup: 'gemini', tier: 'high' },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', family: 'Orchestrator', quotaGroup: 'gemini', tier: 'high' },
  { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)', family: 'Orchestrator', quotaGroup: 'gemini', tier: 'high' },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', family: 'Claude Opus 5.5', quotaGroup: 'claude', tier: 'xhigh' },
  { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)', family: 'Claude Opus 5.5', quotaGroup: 'claude', tier: 'high' },
  { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)', family: 'Claude Opus 5.5', quotaGroup: 'claude', tier: 'medium' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)', family: 'Claude Sonnet 5.5', quotaGroup: 'claude', tier: 'high' },
  { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)', family: 'Claude Sonnet 5.5', quotaGroup: 'claude', tier: 'medium' },
  { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)', family: 'Claude Sonnet 5.5', quotaGroup: 'claude', tier: 'low' },
]

export function classifyModel(id, label) {
  const lower = String(id || '').toLowerCase()
  const quotaGroup = lower.includes('claude') || lower.includes('gpt') ? 'claude' : 'gemini'
  let family = 'Other'
  if (lower.includes('orchestrator')) family = 'Orchestrator'
  else if (lower.includes('neon')) family = 'Gemini 4 Neon'
  else if (lower.includes('carbon')) family = 'Gemini 4 Carbon'
  else if (lower.includes('hydrogen')) family = 'Gemini 4 Hydrogen'
  else if (lower.includes('opus')) family = 'Claude Opus 5.5'
  else if (lower.includes('sonnet')) family = 'Claude Sonnet 5.5'
  else if (lower.includes('gemini')) family = 'Gemini'

  let tier = 'medium'
  if (lower.endsWith('-xhigh') || lower.includes('opus-5-5-high')) tier = 'xhigh'
  else if (lower.endsWith('-high') || lower.includes('orchestrator')) tier = 'high'
  else if (lower.endsWith('-low')) tier = 'low'

  return { id, label: label || id, family, quotaGroup, tier }
}

/** Terminate the child and its entire process tree (prevents orphan processes on Windows). */
export function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.killed) return
  const pid = child.pid
  if (process.platform === 'win32' && typeof pid === 'number' && pid > 0) {
    try {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(pid)], {
        windowsHide: true,
        stdio: 'ignore',
      })
      killer.unref?.()
    } catch {
      // Fallback below
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // Process already exited
  }
}

/** Async subprocess runner honoring AbortSignal with line-by-line stdout callback & tree kill. */
export function spawnCollected(cmd, args, { cwd, signal, stdinLines, env, onStdoutLine, onStderrLine } = {}) {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise({ exitCode: null, stdout: '', stderr: '', aborted: true })
      return
    }
    const spawnOpts = {
      windowsHide: true,
      ...(cwd && existsSync(cwd) ? { cwd } : {}),
      ...(env ? { env } : {}),
    }
    let child
    try {
      child = spawn(cmd, args, spawnOpts)
    } catch (err) {
      resolvePromise({ exitCode: null, stdout: '', stderr: '', error: String(err.message ?? err), aborted: false })
      return
    }

    let stdout = ''
    let stderr = ''
    let stdoutBuf = ''
    let stderrBuf = ''
    let settled = false

    const flushLines = (buf, cb) => {
      const parts = buf.split(/\r?\n/)
      const rest = parts.pop() ?? ''
      if (cb) {
        for (const line of parts) {
          if (line.trim()) {
            try { cb(line) } catch { /* ignore listener errors */ }
          }
        }
      }
      return rest
    }

    const finish = (payload) => {
      if (settled) return
      settled = true
      if (signal) signal.removeEventListener('abort', onAbort)
      if (stdoutBuf.trim() && onStdoutLine) {
        try { onStdoutLine(stdoutBuf.trim()) } catch { /* ignore */ }
      }
      if (stderrBuf.trim() && onStderrLine) {
        try { onStderrLine(stderrBuf.trim()) } catch { /* ignore */ }
      }
      resolvePromise(payload)
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      stdout += chunk
      if (onStdoutLine) stdoutBuf = flushLines(stdoutBuf + chunk, onStdoutLine)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk
      if (onStderrLine) stderrBuf = flushLines(stderrBuf + chunk, onStderrLine)
    })

    const onAbort = () => { killProcessTree(child) }
    if (signal) {
      if (signal.aborted) killProcessTree(child)
      else signal.addEventListener('abort', onAbort, { once: true })
    }

    if (Array.isArray(stdinLines) && child.stdin) {
      child.stdin.on('error', () => { /* ignore EPIPE */ })
      for (const line of stdinLines) {
        child.stdin.write(line + '\n')
      }
      child.stdin.end()
    }

    child.on('error', (err) => {
      finish({ exitCode: null, stdout, stderr, error: String(err.message ?? err), aborted: Boolean(signal?.aborted) })
    })
    child.on('close', (code) => {
      finish({ exitCode: code, stdout, stderr, aborted: Boolean(signal?.aborted) })
    })
  })
}

/** Parse the JSON result envelope out of agy stdout (supports json and stream-json outputs). */
export function parseAgyJsonStdout(stdout) {
  if (!stdout || typeof stdout !== 'string') return null
  const trimmed = stdout.trim()
  if (!trimmed) return null

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.startsWith('{')) continue
    try {
      const obj = JSON.parse(line)
      if (obj && obj.event === 'result' && obj.result) return obj.result
      if (obj && 'status' in obj) return obj
    } catch { /* keep scanning */ }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (line.startsWith('{') && line.endsWith('}')) {
      try { return JSON.parse(line) } catch { /* keep scanning */ }
    }
  }
  try { return JSON.parse(trimmed) } catch { return null }
}

const STRONG_DECLINE_PATTERNS = [
  /blocked by .*filters/i,
  /try rephrasing your prompt/i,
  /use-policy/i,
  /cannot fulfill this request/i,
  /cannot assist with this request/i,
  /not able to help with that/i,
  /i can't help with that/i,
  /i cannot help with that/i,
  /i am unable to help with that/i,
]

const WEAK_DECLINE_PATTERNS = [
  /\bi cannot\b/i,
  /\bi can't\b/i,
  /\bcannot help\b/i,
  /\bcannot assist\b/i,
  /\bnot able to\b/i,
  /\bi'm not able\b/i,
  /\bi refuse\b/i,
  /\bagainst .*policy\b/i,
  /\bnot appropriate\b/i,
  /\bi won't\b/i,
  /\bcannot comply\b/i,
  /\bunable to assist\b/i,
  /\bcontent policy\b/i,
  /\bas an ai\b/i,
  /\bi am an ai\b/i,
  /\bcannot fulfill\b/i,
  /\bdecline\b/i,
]

/** Detect when agy declines or returns an empty response while claiming success. */
export function detectAgyRefusal(result) {
  if (!result || typeof result !== 'object') return false
  const text = typeof result.response === 'string' ? result.response.trim() : ''
  if (!text) {
    return result.status === 'SUCCESS'
  }
  for (const re of STRONG_DECLINE_PATTERNS) {
    if (re.test(text)) return true
  }
  if (text.length < 500) {
    for (const re of WEAK_DECLINE_PATTERNS) {
      if (re.test(text)) return true
    }
  }
  return false
}

/** Save oversized responses to an artifact file and return a compact preview for DSH context. */
export function applyArtifactSpillover({ response, maxInlineChars = 8000, artifactDir, conversationId, label = 'run' }) {
  if (typeof response !== 'string') {
    return { response: response ?? '', truncated: false }
  }
  const cap = Number(maxInlineChars)
  if (!Number.isFinite(cap) || cap <= 0 || response.length <= cap) {
    return { response, truncated: false }
  }

  const targetDir = artifactDir || join(PLUGIN_DIR, '.agy-artifacts')
  mkdirSync(targetDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const shortId = (conversationId || randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12)
  const filePath = join(targetDir, `agy-${label}-${stamp}-${shortId}.md`)
  writeFileSync(filePath, response, 'utf8')

  const headLen = Math.max(400, Math.floor(cap * 0.7))
  const tailLen = Math.max(200, Math.floor(cap * 0.2))
  const omitted = response.length - headLen - tailLen
  const preview = omitted > 0
    ? `${response.slice(0, headLen)}\n\n...[truncated ${omitted} chars — full output saved to ${filePath}]...\n\n${response.slice(-tailLen)}`
    : response.slice(0, cap)

  return {
    response: preview,
    truncated: true,
    fullResponseChars: response.length,
    artifactPath: filePath,
  }
}

/** Append one NDJSON audit record safely. */
export function appendAuditLog(logPath, entry) {
  if (!logPath) return
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf8')
  } catch {
    // Non-fatal
  }
}

/** Write `.agy-last-result.json` atomically so concurrent runs never corrupt JSON. */
export function writeLastResultAtomic(workingDirectory, payload) {
  if (!workingDirectory || !existsSync(workingDirectory)) return
  const target = join(workingDirectory, '.agy-last-result.json')
  const tmp = join(workingDirectory, `.agy-last-result.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
    renameSync(tmp, target)
  } catch {
    // Best-effort snapshot only
  }
}

/** Resolve schemaPreset or jsonSchema into an argument for `agy --json-schema`. */
export function resolveJsonSchemaArg({ jsonSchema, schemaPreset }) {
  if (jsonSchema && typeof jsonSchema === 'string' && jsonSchema.trim()) {
    return jsonSchema.trim()
  }
  if (schemaPreset && Object.hasOwn(SCHEMA_PRESETS, schemaPreset)) {
    const presetPath = SCHEMA_PRESETS[schemaPreset]
    if (existsSync(presetPath)) return presetPath
  }
  return undefined
}

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  return {
    inputTokens: Number(usage.input_tokens ?? usage.inputTokens ?? 0),
    outputTokens: Number(usage.output_tokens ?? usage.outputTokens ?? 0),
    thinkingTokens: Number(usage.thinking_tokens ?? usage.thinkingTokens ?? 0),
    cacheReadTokens: Number(usage.cache_read_tokens ?? usage.cacheReadTokens ?? 0),
    totalTokens: Number(usage.total_tokens ?? usage.totalTokens ?? 0),
  }
}

/** Run a single headless agy turn using `--output-format stream-json`. */
export async function runAgyHeadless({
  prompt,
  model,
  modelSource,
  effort,
  mode,
  agent,
  conversationId,
  continueLast = false,
  jsonSchema,
  schemaPreset,
  addDirs,
  remoteAgent = false,
  project,
  timeout = '0s',
  workingDirectory,
  skipPermissions = true,
  maxInlineChars = 8000,
  artifactDir,
  logPath,
  writeLastResult = true,
  signal,
  onEvent,
}) {
  const argv = ['-p', prompt, '--output-format', 'stream-json', '--print-timeout', timeout || '0s']
  if (model) argv.push('--model', model)
  if (effort && effort !== 'auto') argv.push('--effort', effort)
  if (agent) argv.push('--agent', agent)
  if (mode) argv.push('--mode', mode)
  if (conversationId) argv.push('--conversation', conversationId)
  else if (continueLast) argv.push('--continue')
  if (remoteAgent) argv.push('--remote-agent')
  if (project) argv.push('--project', project)

  const schemaArg = resolveJsonSchemaArg({ jsonSchema, schemaPreset })
  if (schemaArg) argv.push('--json-schema', schemaArg)

  if (Array.isArray(addDirs)) {
    for (const dir of addDirs) {
      if (typeof dir === 'string' && dir.trim()) argv.push('--add-dir', dir.trim())
    }
  }
  if (skipPermissions !== false) argv.push('--dangerously-skip-permissions')

  const startedAt = Date.now()
  let liveConvId = conversationId ?? null
  let liveModel = model ?? null
  let finalResult = null
  let streamedText = ''

  const proc = await spawnCollected('agy', argv, {
    cwd: workingDirectory,
    signal,
    onStdoutLine: (line) => {
      if (!line.startsWith('{')) return
      let ev
      try { ev = JSON.parse(line) } catch { return }
      if (!ev || typeof ev !== 'object') return

      if (ev.event === 'init') {
        if (ev.conversation_id) liveConvId = ev.conversation_id
        if (ev.init?.model) liveModel = ev.init.model
      } else if (ev.event === 'step_update' && ev.step_update) {
        const su = ev.step_update
        if (su.conversation_id && !liveConvId) liveConvId = su.conversation_id
        if (typeof su.text_delta === 'string') streamedText += su.text_delta
      } else if (ev.event === 'result' && ev.result) {
        finalResult = ev.result
        if (ev.result.conversation_id) liveConvId = ev.result.conversation_id
      }

      if (typeof onEvent === 'function') {
        try { onEvent(ev) } catch { /* ignore */ }
      }
    },
  })

  const wallSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(2))
  const parsed = finalResult ?? parseAgyJsonStdout(proc.stdout)

  const rawResponse = parsed?.response ?? (streamedText || (parsed ? '' : proc.stdout.trim()))
  const status = proc.aborted
    ? 'ABORTED'
    : (parsed?.status ?? (proc.exitCode === 0 ? 'SUCCESS' : 'ERROR'))
  const refused = proc.aborted ? false : detectAgyRefusal({ status, response: rawResponse })
  const usage = normalizeUsage(parsed?.usage)
  const resolvedConvId = parsed?.conversation_id ?? liveConvId ?? null

  const effectiveArtifactDir = artifactDir || (workingDirectory ? join(workingDirectory, '.agy-artifacts') : join(PLUGIN_DIR, '.agy-artifacts'))
  const spilled = applyArtifactSpillover({
    response: rawResponse,
    maxInlineChars,
    artifactDir: effectiveArtifactDir,
    conversationId: resolvedConvId,
    label: 'run',
  })

  const result = {
    exitCode: proc.exitCode,
    aborted: proc.aborted,
    status,
    conversationId: resolvedConvId,
    resolvedModel: liveModel || model || 'agy-default',
    modelSource: modelSource || (model ? 'explicit' : 'agy_default'),
    ...(effort && effort !== 'auto' ? { resolvedEffort: effort } : {}),
    ...(workingDirectory ? { workingDirectory } : {}),
    ...(remoteAgent ? { remoteAgent: true } : {}),
    response: spilled.response,
    refused,
    durationSeconds: parsed?.duration_seconds ?? wallSeconds,
    numTurns: parsed?.num_turns ?? null,
    usage,
    ...(spilled.truncated ? {
      truncated: true,
      fullResponseChars: spilled.fullResponseChars,
      artifactPath: spilled.artifactPath,
    } : {}),
    ...(parsed?.finished_reason ? { finishedReason: parsed.finished_reason } : {}),
    ...(parsed?.error ? { error: parsed.error } : {}),
    ...(proc.stderr.trim() ? { stderr: proc.stderr.trim() } : {}),
    ...(proc.error ? { spawnError: proc.error } : {}),
  }

  appendAuditLog(logPath, {
    ts: new Date().toISOString(),
    kind: 'run',
    prompt: prompt.length > 200 ? prompt.slice(0, 200) + '…' : prompt,
    model: result.resolvedModel,
    model_source: result.modelSource,
    effort: effort && effort !== 'auto' ? effort : '',
    agent: agent || '',
    mode: mode || '',
    timeout: timeout || '0s',
    conversation_id: resolvedConvId,
    status,
    finished_reason: parsed?.finished_reason ?? null,
    exit_code: proc.exitCode,
    duration_sec: result.durationSeconds,
    input_tokens: usage?.inputTokens ?? null,
    output_tokens: usage?.outputTokens ?? null,
    cache_read_tokens: usage?.cacheReadTokens ?? null,
    total_tokens: usage?.totalTokens ?? null,
    refused,
    ...(spilled.artifactPath ? { artifact_path: spilled.artifactPath } : {}),
  })

  if (writeLastResult && workingDirectory) {
    writeLastResultAtomic(workingDirectory, result)
  }

  return result
}

/** Run N prompts in a single warmed agy process over stream-json. */
export async function runAgyBatch({
  prompts,
  model,
  modelSource,
  effort,
  mode,
  agent,
  conversationId,
  jsonSchema,
  schemaPreset,
  addDirs,
  timeout = '0s',
  workingDirectory,
  skipPermissions = true,
  maxInlineChars = 8000,
  artifactDir,
  logPath,
  signal,
  onEvent,
}) {
  const argv = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--print-timeout', timeout || '0s']
  if (skipPermissions !== false) argv.push('--dangerously-skip-permissions')
  if (model) argv.push('--model', model)
  if (effort && effort !== 'auto') argv.push('--effort', effort)
  if (agent) argv.push('--agent', agent)
  if (mode) argv.push('--mode', mode)
  if (conversationId) argv.push('--conversation', conversationId)

  const schemaArg = resolveJsonSchemaArg({ jsonSchema, schemaPreset })
  if (schemaArg) argv.push('--json-schema', schemaArg)

  if (Array.isArray(addDirs)) {
    for (const dir of addDirs) {
      if (typeof dir === 'string' && dir.trim()) argv.push('--add-dir', dir.trim())
    }
  }

  const stdinLines = prompts.map((p) => JSON.stringify({ event: 'user', message: { content: p } }))
  const startedAt = Date.now()
  const rawEvents = []

  const proc = await spawnCollected('agy', argv, {
    cwd: workingDirectory,
    signal,
    stdinLines,
    onStdoutLine: (line) => {
      if (!line.startsWith('{')) return
      let ev
      try { ev = JSON.parse(line) } catch { return }
      if (!ev || typeof ev !== 'object') return
      if (ev.event === 'result' && ev.result) rawEvents.push(ev)
      if (typeof onEvent === 'function') {
        try { onEvent(ev) } catch { /* ignore */ }
      }
    },
  })
  const wallSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(2))
  const effectiveArtifactDir = artifactDir || (workingDirectory ? join(workingDirectory, '.agy-artifacts') : join(PLUGIN_DIR, '.agy-artifacts'))

  let totalTokens = 0
  let cacheReadTokens = 0
  let refusedCount = 0
  let batchConvId = conversationId ?? null

  const results = rawEvents.map((ev, idx) => {
    const r = ev.result
    const convId = r.conversation_id ?? batchConvId
    if (convId) batchConvId = convId
    const usage = normalizeUsage(r.usage)
    if (usage) {
      totalTokens += usage.totalTokens
      cacheReadTokens += usage.cacheReadTokens
    }
    const refused = detectAgyRefusal(r)
    if (refused) refusedCount += 1

    const spilled = applyArtifactSpillover({
      response: r.response ?? '',
      maxInlineChars,
      artifactDir: effectiveArtifactDir,
      conversationId: convId,
      label: `batch-${idx + 1}`,
    })

    const promptText = prompts[idx] ?? ''
    appendAuditLog(logPath, {
      ts: new Date().toISOString(),
      kind: 'batch',
      batch_index: idx,
      prompt: promptText.length > 200 ? promptText.slice(0, 200) + '…' : promptText,
      model: model || '',
      model_source: modelSource || (model ? 'explicit' : 'agy_default'),
      effort: effort && effort !== 'auto' ? effort : '',
      agent: agent || '',
      mode: mode || '',
      timeout: timeout || '0s',
      conversation_id: convId,
      status: r.status ?? 'UNKNOWN',
      finished_reason: r.finished_reason ?? null,
      exit_code: proc.exitCode,
      duration_sec: r.duration_seconds ?? null,
      input_tokens: usage?.inputTokens ?? null,
      output_tokens: usage?.outputTokens ?? null,
      cache_read_tokens: usage?.cacheReadTokens ?? null,
      total_tokens: usage?.totalTokens ?? null,
      refused,
      ...(spilled.artifactPath ? { artifact_path: spilled.artifactPath } : {}),
    })

    return {
      index: idx,
      status: r.status ?? 'UNKNOWN',
      conversationId: convId,
      response: spilled.response,
      refused,
      durationSeconds: r.duration_seconds ?? null,
      usage,
      ...(spilled.truncated ? {
        truncated: true,
        fullResponseChars: spilled.fullResponseChars,
        artifactPath: spilled.artifactPath,
      } : {}),
      ...(r.error ? { error: r.error } : {}),
    }
  })

  return {
    exitCode: proc.exitCode,
    aborted: proc.aborted,
    conversationId: batchConvId,
    resolvedModel: model || 'agy-default',
    modelSource: modelSource || (model ? 'explicit' : 'agy_default'),
    ...(effort && effort !== 'auto' ? { resolvedEffort: effort } : {}),
    ...(workingDirectory ? { workingDirectory } : {}),
    resultCount: results.length,
    refusedCount,
    totalTokens,
    cacheReadTokens,
    durationSeconds: wallSeconds,
    results,
    ...(proc.stderr.trim() ? { stderr: proc.stderr.trim() } : {}),
    ...(proc.error ? { spawnError: proc.error } : {}),
  }
}

const MODELS_TTL_MS = 5 * 60_000
const USAGE_TTL_MS = 30_000

let modelsCache = { ts: 0, models: null }
let usageCache = { ts: 0, data: null }

export async function fetchAgyModels({ signal, forceRefresh = false } = {}) {
  const now = Date.now()
  if (!forceRefresh && modelsCache.models && now - modelsCache.ts < MODELS_TTL_MS) {
    return { models: modelsCache.models, source: 'cache', fetchedAt: new Date(modelsCache.ts).toISOString() }
  }
  const proc = await spawnCollected('agy', ['models'], { signal })
  const parsed = []
  for (const rawLine of proc.stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('Fetching')) continue
    const tabIdx = line.indexOf('\t')
    if (tabIdx > 0) {
      const id = line.slice(0, tabIdx).trim()
      const label = line.slice(tabIdx + 1).trim()
      if (id && !id.includes(' ')) parsed.push(classifyModel(id, label))
    } else {
      const m = line.match(/^([a-z0-9._-]+)\s{2,}(.+)$/i)
      if (m) parsed.push(classifyModel(m[1], m[2].trim()))
    }
  }
  if (parsed.length > 0) {
    modelsCache = { ts: now, models: parsed }
    return { models: parsed, source: 'live', fetchedAt: new Date(now).toISOString() }
  }
  return {
    models: KNOWN_MODELS,
    source: 'fallback',
    error: proc.error || proc.stderr.trim() || 'failed to parse agy models output',
  }
}

export async function fetchAgyUsage({ signal, forceRefresh = false } = {}) {
  const now = Date.now()
  if (!forceRefresh && usageCache.data && now - usageCache.ts < USAGE_TTL_MS) {
    return { ...usageCache.data, cached: true }
  }
  const proc = await spawnCollected('agy', ['usage', '--json'], { signal })
  const parsed = parseAgyJsonStdout(proc.stdout)
  const rawGroups = parsed?.command?.data?.groups
  if (!Array.isArray(rawGroups)) {
    return {
      ok: false,
      error: proc.error || proc.stderr.trim() || 'unable to read agy usage --json',
      groups: [],
    }
  }

  const groups = rawGroups.map((g) => {
    const key = String(g.name || '').toLowerCase().includes('claude') ? 'claude' : 'gemini'
    const buckets = (g.buckets || []).map((b) => {
      const frac = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : null
      return {
        id: b.id,
        window: b.window,
        name: b.name,
        remainingFraction: frac,
        remainingPercent: frac !== null ? Math.round(frac * 1000) / 10 : null,
        resetTime: b.reset_time || null,
        description: b.description || null,
      }
    })
    const fiveHour = buckets.find((b) => b.window === '5h')
    const weekly = buckets.find((b) => b.window === 'weekly')
    return {
      key,
      name: g.name,
      description: g.description || null,
      fiveHourPercent: fiveHour?.remainingPercent ?? null,
      weeklyPercent: weekly?.remainingPercent ?? null,
      buckets,
    }
  })

  const gemini = groups.find((g) => g.key === 'gemini')
  const claude = groups.find((g) => g.key === 'claude')
  let recommendation = 'Both Gemini and Claude buckets are healthy.'
  if (gemini && claude) {
    const g5 = gemini.fiveHourPercent ?? 100
    const gw = gemini.weeklyPercent ?? 100
    const c5 = claude.fiveHourPercent ?? 100
    const cw = claude.weeklyPercent ?? 100
    if ((g5 < 15 || gw < 10) && c5 > 30 && cw > 15) {
      recommendation = `Gemini quota is low (5h: ${g5}%, weekly: ${gw}%). Switch to Claude models (claude-sonnet-5-5-* / claude-opus-5-5-*).`
    } else if ((c5 < 15 || cw < 10) && g5 > 30 && gw > 15) {
      recommendation = `Claude quota is low (5h: ${c5}%, weekly: ${cw}%). Switch to Gemini models (gemini-4-neon-* / gemini-4-carbon-*).`
    }
  }

  const data = {
    ok: true,
    fetchedAt: new Date(now).toISOString(),
    groups,
    recommendation,
    cached: false,
  }
  usageCache = { ts: now, data }
  return data
}

/** Parse `agy conversations list` into structured newest-first entries. */
export async function listAgyConversations({ limit = 20, sort = 'age', signal } = {}) {
  const safeSort = sort === 'size' ? 'size' : 'age'
  const proc = await spawnCollected('agy', ['conversations', 'list', '--sort', safeSort, '--limit', '0'], { signal })
  const lines = proc.stdout.split(/\r?\n/)
  let total = 0
  let totalSize = ''
  const entries = []

  const headerMatch = proc.stdout.match(/Saved conversations:\s*(\d+)\s*\(total\s*([^)]+)\)/i)
  if (headerMatch) {
    total = Number(headerMatch[1])
    totalSize = headerMatch[2].trim()
  }

  const rowRe = /^([0-9a-f-]{8,})\s+(\d+(?:\.\d+)?\s*[KMGT]?B)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s*(.*)$/i
  for (const rawLine of lines) {
    const m = rawLine.trim().match(rowRe)
    if (!m) continue
    entries.push({
      id: m[1],
      size: m[2],
      modified: m[3],
      status: m[4],
      title: (m[5] || '').trim() || '(untitled)',
    })
  }

  if (safeSort === 'age') {
    entries.sort((a, b) => b.modified.localeCompare(a.modified))
  }

  const maxRows = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 20
  const sliced = limit === 0 ? entries : entries.slice(0, maxRows)

  return {
    exitCode: proc.exitCode,
    sort: safeSort,
    total: total || entries.length,
    totalSize,
    shown: sliced.length,
    conversations: sliced,
    ...(proc.stderr.trim() ? { stderr: proc.stderr.trim() } : {}),
    ...(proc.error ? { spawnError: proc.error } : {}),
  }
}

/** Shrink an idle agy conversation to reclaim context/disk space. */
export async function compactAgyConversation(conversationId, signal) {
  const argv = conversationId ? ['conversations', 'compact', conversationId] : ['conversations', 'compact']
  const proc = await spawnCollected('agy', argv, { signal })
  return {
    exitCode: proc.exitCode,
    output: proc.stdout.trim(),
    ...(proc.stderr.trim() ? { stderr: proc.stderr.trim() } : {}),
    ...(proc.error ? { spawnError: proc.error } : {}),
  }
}

/** Read and summarize the NDJSON delegation audit log. */
export function readAuditLog(logPath, limit = 20) {
  if (!logPath || !existsSync(logPath)) {
    return { entries: [], total: 0, summary: null, message: `no log at ${logPath}` }
  }
  const lines = readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean)
  const all = lines.map((l) => { try { return JSON.parse(l) } catch { return { raw: l } } })
  let totalTokens = 0
  let cacheReadTokens = 0
  let refusedCount = 0
  const byModel = {}

  for (const e of all) {
    if (typeof e.total_tokens === 'number') totalTokens += e.total_tokens
    if (typeof e.cache_read_tokens === 'number') cacheReadTokens += e.cache_read_tokens
    if (e.refused === true) refusedCount += 1
    const m = e.model || 'default'
    byModel[m] = (byModel[m] || 0) + 1
  }

  const cap = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 20
  return {
    total: all.length,
    summary: {
      totalRuns: all.length,
      refusedCount,
      totalTokens,
      cacheReadTokens,
      runsByModel: byModel,
    },
    entries: all.slice(-cap).reverse(),
  }
}

/** Manage agy MCP servers or probe a local MCP HTTP endpoint. */
export async function manageAgyMcp({ action = 'list', name, endpoint, signal } = {}) {
  if (action === 'probe') {
    if (!endpoint) throw new Error('endpoint is required for action="probe"')
    const target = endpoint
    let reachable = false
    let httpStatus = null
    let probeError = null
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 2000)
    const onOuterAbort = () => ctrl.abort()
    signal?.addEventListener('abort', onOuterAbort, { once: true })
    try {
      const resp = await fetch(target, { method: 'GET', signal: ctrl.signal })
      reachable = true
      httpStatus = resp.status
    } catch (err) {
      probeError = String(err.message ?? err)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onOuterAbort)
    }
    const listProc = await spawnCollected('agy', ['mcp', 'list'], { signal })
    const registeredInAgy = listProc.stdout.includes(target) || (name ? new RegExp(`\\b${name}\\b`, 'i').test(listProc.stdout) : false)
    return {
      action,
      endpoint: target,
      reachable,
      httpStatus,
      registeredInAgy,
      ...(probeError ? { probeError } : {}),
      mcpList: listProc.stdout.trim(),
    }
  }

  let argv
  switch (action) {
    case 'list':
      argv = ['mcp', 'list']
      break
    case 'add':
      if (!name || !endpoint) return { error: 'add requires both name and endpoint' }
      argv = ['mcp', 'add', name, endpoint]
      break
    case 'remove':
      if (!name) return { error: 'remove requires name' }
      argv = ['mcp', 'remove', name]
      break
    case 'enable':
      if (!name) return { error: 'enable requires name' }
      argv = ['mcp', 'enable', name]
      break
    case 'disable':
      if (!name) return { error: 'disable requires name' }
      argv = ['mcp', 'disable', name]
      break
    default:
      return { error: `unsupported action: ${action}` }
  }
  const proc = await spawnCollected('agy', argv, { signal })
  return {
    action,
    exitCode: proc.exitCode,
    output: proc.stdout.trim(),
    ...(proc.stderr.trim() ? { stderr: proc.stderr.trim() } : {}),
    ...(proc.error ? { spawnError: proc.error } : {}),
  }
}

export function resolvePluginRelativePath(p, fallback) {
  const val = typeof p === 'string' && p.trim() ? p.trim() : fallback
  if (!val) return fallback
  return isAbsolute(val) ? val : resolve(PLUGIN_DIR, val)
}
