// @local/dsh-agy-orchestrator v3.0 — Portable DeepSeek Harness Plugin for Antigravity CLI (agy)
import { defineTool } from '@deepseek-ai/dsh-tools'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'

import {
  EFFORT_LEVELS,
  KNOWN_MODELS,
  PLUGIN_DIR,
  SCHEMA_PRESETS,
  compactAgyConversation,
  fetchAgyModels,
  fetchAgyUsage,
  listAgyConversations,
  manageAgyMcp,
  readAuditLog,
  resolvePluginRelativePath,
  runAgyBatch,
  runAgyHeadless,
} from './lib/agy-runner.js'
import {
  applyQuotaFailover,
  createKnowledgeStore,
  runWithTimeoutAutoResume,
} from './lib/autopilot.js'
import { createJobManager } from './lib/job-manager.js'
import { createModelState } from './lib/model-state.js'
import {
  applySavedPatch,
  runDualVerifyPipeline,
  runIsolatedWorktreePatch,
  runMapReducePipeline,
} from './lib/pipelines.js'
import {
  agyArtifactsPresenters,
  agyBatchPresenters,
  agyConversationsPresenters,
  agyJobsPresenters,
  agyMapReducePresenters,
  agyMcpPresenters,
  agyModelPresenters,
  agyOpenPresenters,
  agyPatchPresenters,
  agyQuotaPresenters,
  agyRunPresenters,
  agySpawnPresenters,
  agyStatusPresenters,
  agyVerifyPresenters,
} from './lib/presenters.js'
import { registerAgyHttpApi } from './lib/http-api.js'

export const name = '@local/dsh-agy-orchestrator'
export const inject = ['tools', 'terminals', 'systemPrompt']

// Portable defaults resolved relative to this plugin directory (no hardcoded user paths).
const DEFAULT_LOG_PATH = join(PLUGIN_DIR, 'agy-runs.log')
const DEFAULT_ARTIFACT_DIR = join(PLUGIN_DIR, '.agy-artifacts')
const DEFAULT_DRIVER_PATH = join(PLUGIN_DIR, 'agy-driver.ps1')

const MODEL_UNION = z.union([
  z.const('').description('Auto / agy CLI default'),
  ...KNOWN_MODELS.map((m) => z.const(m.id).description(`${m.label} [${m.quotaGroup}]`)),
])

const EFFORT_UNION = z.union(
  EFFORT_LEVELS.map((e) => z.const(e).description(e === 'auto' ? 'Auto (model default)' : `Reasoning effort: ${e}`)),
)

/**
 * Runtime configuration schema — `.volatile()` fields apply instantaneously via
 * DSH's `loader/volatile-update` without restarting or remounting the plugin.
 */
export const Config = z.object({
  modelMode: z.union([
    z.const('auto').description('Auto — DSH selects the agy model per task difficulty'),
    z.const('pinned').description('Pinned — force every agy call to use your selected model'),
    z.const('preferred').description('Preferred — use your selected model by default, allow DSH override when needed'),
  ]).default('auto').description('How agy models are chosen across all agy tools').volatile(),

  selectedModel: MODEL_UNION
    .default('')
    .description('Model selected for Pinned / Preferred mode (synced with header dropdown)')
    .volatile(),

  customModel: z.string()
    .default('')
    .description('Optional custom agy model ID (overrides dropdown above when non-empty)')
    .volatile(),

  selectedEffort: EFFORT_UNION
    .default('auto')
    .description('Optional --effort reasoning override for agy CLI sessions')
    .volatile(),

  autoQuotaFallback: z.boolean()
    .default(true)
    .description('Auto-pilot: automatically switch Gemini <-> Claude bucket when 5h quota drops below threshold (ignored when Pinned)')
    .volatile(),

  quotaThresholdPct: z.number().step(1).min(1).max(80)
    .default(12)
    .description('5-hour quota % threshold triggering automatic cross-bucket failover')
    .volatile(),

  autoResumeOnTimeout: z.boolean()
    .default(true)
    .description('Auto-pilot: continue via --conversation when a turn hits print_timeout')
    .volatile(),

  maxAutoResumes: z.number().step(1).min(0).max(5)
    .default(2)
    .description('Maximum automatic timeout-resume attempts per agy_run call')
    .volatile(),

  skipPermissions: z.boolean()
    .default(true)
    .description('Pass --dangerously-skip-permissions for unattended headless runs')
    .volatile(),

  maxInlineChars: z.number().step(500).min(0)
    .default(8000)
    .description('Max response chars returned inline before spilling full output to .agy-artifacts (0 disables)')
    .volatile(),

  logPath: z.string()
    .default(DEFAULT_LOG_PATH)
    .description('Path to the NDJSON delegation audit log')
    .volatile(),

  artifactDir: z.string()
    .default(DEFAULT_ARTIFACT_DIR)
    .description('Directory for spilled artifacts, Sticky Cache index, and worktree patches')
    .volatile(),

  driverPath: z.string()
    .default(DEFAULT_DRIVER_PATH)
    .description('Optional standalone PowerShell driver path (plugin runs agy directly via Node.js)')
    .volatile(),
})

function ownEntryId(ctx) {
  let fallback
  try {
    for (const entry of ctx.loader.entries()) {
      const id = entry.options?.id
      if (entry.options?.name !== name || typeof id !== 'string' || !id) continue
      if (entry.fiber === ctx.fiber) return id
      if (entry.disabled !== true && fallback === undefined) fallback = id
    }
  } catch {
    return undefined
  }
  return fallback
}

function resolveSessionCwd(ctx, sessionId) {
  if (!sessionId) return undefined
  try {
    const sessions = ctx.get?.('sessions')
    const session = sessions?.get?.(sessionId)
    if (!session) return undefined
    const wd = ctx.get?.('workingDirectory')?.get?.(session) ?? session.header?.cwd
    return typeof wd === 'string' && wd.trim() ? wd : undefined
  } catch {
    return undefined
  }
}

function buildDeclineNote(resolvedModel) {
  return `agy could not complete this request (model: ${resolvedModel}). Clarify or narrow the scope, or handle this step directly in the current session.`
}

const renderJson = (_args, value) => [{
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}]

export function apply(ctx, config = {}) {
  let settingsFace

  ctx.inject(['settings'], (sctx) => {
    const ns = ownEntryId(ctx)
    if (!ns) return
    const viewOf = () => {
      const desc = sctx.settings.describe({ redactSecrets: true }).find((c) => c.ns === ns)
      return desc ? { value: desc.value, revision: desc.revision } : { value: undefined, revision: undefined }
    }
    settingsFace = {
      get: viewOf,
      update: async (patch) => {
        const { revision } = viewOf()
        await sctx.settings.update(ns, patch, revision)
        return viewOf()
      },
    }
  })

  const modelState = createModelState({
    config,
    getSettingsFace: () => settingsFace,
    defaultLogPath: DEFAULT_LOG_PATH,
    defaultArtifactDir: DEFAULT_ARTIFACT_DIR,
  })

  const getArtifactDir = () => resolvePluginRelativePath(modelState.getGlobalSettings().artifactDir, DEFAULT_ARTIFACT_DIR)
  const getLogPath = () => resolvePluginRelativePath(modelState.getGlobalSettings().logPath, DEFAULT_LOG_PATH)

  const knowledgeStore = createKnowledgeStore({ getArtifactDir })
  const jobManager = createJobManager()

  async function executeSmartRun({
    prompt,
    model,
    effort,
    mode,
    agent,
    conversationId,
    continueLast = false,
    topic,
    jsonSchema,
    schemaPreset,
    addDirs,
    remoteAgent = false,
    project,
    timeout = '0s',
    workingDirectory,
    maxInlineChars,
    skipPermissions,
    sessionId,
    signal,
    jobHandle,
  }) {
    const globalCfg = modelState.getGlobalSettings()
    const resolved = modelState.resolveExecution({
      sessionId,
      requestedModel: model,
      requestedEffort: effort,
    })

    const quotaSafe = await applyQuotaFailover({
      model: resolved.model,
      modelSource: resolved.modelSource,
      enabled: globalCfg.autoQuotaFallback,
      thresholdPercent: globalCfg.quotaThresholdPct,
      signal,
    })

    const cwd = workingDirectory || resolveSessionCwd(ctx, sessionId)
    let effectiveConvId = conversationId
    let stickyHit = false
    if (!effectiveConvId && !continueLast && topic) {
      const existing = knowledgeStore.lookupSticky(cwd, topic)
      if (existing?.conversationId) {
        effectiveConvId = existing.conversationId
        stickyHit = true
      }
    }

    const activeJob = jobHandle ?? jobManager.createJob({
      kind: 'run',
      background: false,
      label: topic ? `[${topic}] ${prompt.slice(0, 48)}` : prompt.slice(0, 64),
      prompt,
      sessionId,
      model: quotaSafe.model,
      modelSource: quotaSafe.modelSource,
      effort: resolved.effort,
      topic: topic || null,
      workingDirectory: cwd || null,
      conversationId: effectiveConvId || null,
      parentSignal: signal,
    })

    if (quotaSafe.failover) {
      activeJob.updateMeta({ failover: quotaSafe.failover })
      activeJob.handleStreamEvent({ event: 'note', type: 'failover', detail: quotaSafe.failover.reason })
    }
    if (stickyHit) {
      activeJob.handleStreamEvent({ event: 'note', type: 'sticky_cache', detail: `Reusing warm thread "${topic}" (${effectiveConvId.slice(0, 8)})` })
    }

    const logPath = getLogPath()
    const artifactDir = getArtifactDir()

    try {
      const res = await runWithTimeoutAutoResume(
        ({ conversationIdOverride, promptOverride }) => runAgyHeadless({
          prompt: promptOverride ?? prompt,
          model: quotaSafe.model,
          modelSource: quotaSafe.modelSource,
          effort: resolved.effort,
          mode,
          agent,
          conversationId: conversationIdOverride ?? effectiveConvId,
          continueLast: conversationIdOverride ? false : continueLast,
          jsonSchema,
          schemaPreset,
          addDirs,
          remoteAgent,
          project,
          timeout,
          workingDirectory: cwd,
          skipPermissions: skipPermissions ?? globalCfg.skipPermissions,
          maxInlineChars: maxInlineChars ?? globalCfg.maxInlineChars,
          artifactDir,
          logPath,
          signal: activeJob.signal,
          onEvent: (ev) => activeJob.handleStreamEvent(ev),
        }),
        {
          enabled: globalCfg.autoResumeOnTimeout,
          maxResumes: globalCfg.maxAutoResumes,
          signal: activeJob.signal,
          onResume: ({ attempt, conversationId: cid }) => {
            activeJob.handleStreamEvent({
              event: 'note',
              type: 'auto_resume',
              detail: `Timeout auto-resume #${attempt} on ${cid.slice(0, 8)}`,
            })
          },
        },
      )

      const enriched = {
        ...res,
        jobId: activeJob.id,
        ...(topic ? { topic, stickyHit } : {}),
        ...(quotaSafe.failover ? { failover: quotaSafe.failover } : {}),
      }

      if (topic && enriched.conversationId && !enriched.aborted) {
        knowledgeStore.recordSticky({
          workingDirectory: cwd,
          topic,
          conversationId: enriched.conversationId,
          model: enriched.resolvedModel,
          usage: enriched.usage,
        })
      }
      if (enriched.artifactPath) {
        knowledgeStore.recordArtifact({
          path: enriched.artifactPath,
          workingDirectory: cwd,
          topic: topic || '',
          label: 'run',
          model: enriched.resolvedModel,
          conversationId: enriched.conversationId,
          chars: enriched.fullResponseChars || 0,
          preview: enriched.response,
        })
      }

      if (!jobHandle) activeJob.complete(enriched)
      return enriched
    } catch (err) {
      if (!jobHandle) activeJob.fail(err)
      throw err
    }
  }

  async function steerJob({ jobId, message, abortCurrent = true }) {
    const target = jobManager.getJob(jobId, { includeSteps: false, includeResult: false })
    if (!target) throw new Error(`unknown job "${jobId}"`)
    if (!target.conversationId) {
      throw new Error(`job "${jobId}" has no conversationId yet (wait ~1s for agy init event)`)
    }
    if (abortCurrent && target.status === 'running') {
      jobManager.killJob(jobId)
    }
    const spawned = jobManager.spawnBackground(
      {
        kind: 'run',
        label: `steer → ${target.label.slice(0, 44)}`,
        prompt: message,
        sessionId: target.sessionId,
        model: target.model,
        modelSource: target.modelSource,
        effort: target.effort,
        topic: target.topic,
        workingDirectory: target.workingDirectory,
        conversationId: target.conversationId,
      },
      (handle) => executeSmartRun({
        prompt: message,
        model: target.model,
        effort: target.effort,
        conversationId: target.conversationId,
        topic: target.topic,
        workingDirectory: target.workingDirectory,
        sessionId: target.sessionId,
        jobHandle: handle,
      }),
    )
    return { steeredFrom: jobId, conversationId: target.conversationId, newJob: spawned }
  }

  ctx.inject(['webServer', 'connection'], (wctx) => {
    registerAgyHttpApi(wctx, { modelState, jobManager, knowledgeStore, steerJob })
  })

  ctx.systemPrompt.section({
    name: 'tool:agy',
    order: 1715,
    text: ({ scope } = {}) => modelState.buildRoutingPrompt(scope?.id, {
      activeJobCount: jobManager.listJobs({ status: 'running', limit: 1 }).activeCount,
    }),
  })

  // 1. agy_run
  ctx.tools.register(defineTool({
    name: 'agy_run',
    description: 'Run a heavy task in Antigravity CLI (agy) headless with live X-Ray streaming, parallel fan-out safety, '
      + 'Sticky Workspace Cache (`topic`), conversation continuation (`conversationId`), timeout auto-resume, '
      + 'cross-bucket quota failover, structured output (`schemaPreset` / `jsonSchema`), `remoteAgent` offload, and artifact spillover.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Self-contained technical task prompt for agy.' },
      model: { type: 'string', description: 'Optional agy model ID (ignored when user pinned a model).' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort (auto|low|medium|high|xhigh|max).' },
      topic: { type: 'string', description: 'Sticky Workspace Cache topic name (e.g. "codebase-audit"). Automatically reuses warm conversationId across turns in the same workspace.' },
      conversationId: { type: 'string', description: 'Explicit agy conversation ID to continue.' },
      continueLast: { type: 'boolean', description: 'Continue the most recent agy conversation (--continue).' },
      mode: { type: 'string', enum: ['plan', 'accept-edits'], description: 'Optional agy execution mode.' },
      agent: { type: 'string', description: 'Optional specialized agy agent name.' },
      schemaPreset: { type: 'string', enum: Object.keys(SCHEMA_PRESETS), description: 'Built-in JSON schema preset ("re-task").' },
      jsonSchema: { type: 'string', description: 'Custom JSON schema string or .json file path.' },
      addDirs: { type: 'array', items: { type: 'string' }, description: 'Extra directories attached via --add-dir.' },
      remoteAgent: { type: 'boolean', description: 'Offload execution to remote Antigravity agent (--remote-agent).' },
      project: { type: 'string', description: 'Optional remote or local agy --project name/ID.' },
      timeout: { type: 'string', description: 'agy --print-timeout Go duration (e.g. "60s", "5m"). Default "0s".' },
      workingDirectory: { type: 'string', description: 'Working directory. Defaults to current DSH session workspace.' },
      maxInlineChars: { type: 'number', description: 'Override inline response char limit before spilling full output to .agy-artifacts.' },
      skipPermissions: { type: 'boolean', description: 'Override --dangerously-skip-permissions.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agyRunPresenters.presentationMeta,
    },
    isConcurrencySafe: () => true,
    presentCall: agyRunPresenters.presentCall,
    presentResult: agyRunPresenters.presentResult,
    async execute(args, exec) {
      const res = await executeSmartRun({
        ...args,
        sessionId: exec.agent?.id,
        signal: exec.signal,
      })
      if (res.refused) {
        res.note = buildDeclineNote(res.resolvedModel)
      }
      return res
    },
  }))

  // 2. agy_spawn
  ctx.tools.register(defineTool({
    name: 'agy_spawn',
    description: 'Launch a long-running agy task asynchronously in the background and return its `jobId` immediately '
      + 'so this DSH conversation stays responsive. Monitor live steps in the "Agy Live" sidebar tab or manage with `agy_jobs`.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Self-contained technical task prompt.' },
      label: { type: 'string', description: 'Short display title shown in Mission Control.' },
      model: { type: 'string', description: 'Optional agy model ID (ignored when user pinned a model).' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort.' },
      topic: { type: 'string', description: 'Optional Sticky Workspace Cache topic.' },
      conversationId: { type: 'string', description: 'Optional conversation ID to continue.' },
      schemaPreset: { type: 'string', enum: Object.keys(SCHEMA_PRESETS), description: 'Optional JSON schema preset.' },
      jsonSchema: { type: 'string', description: 'Optional JSON schema string or path.' },
      addDirs: { type: 'array', items: { type: 'string' }, description: 'Extra directories via --add-dir.' },
      remoteAgent: { type: 'boolean', description: 'Offload to --remote-agent.' },
      timeout: { type: 'string', description: 'Optional --print-timeout.' },
      workingDirectory: { type: 'string', description: 'Working directory (defaults to session cwd).' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agySpawnPresenters.presentationMeta,
    },
    isConcurrencySafe: () => true,
    presentCall: agySpawnPresenters.presentCall,
    presentResult: agySpawnPresenters.presentResult,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      const cwd = args.workingDirectory || resolveSessionCwd(ctx, sessionId)
      const resolved = modelState.resolveExecution({
        sessionId,
        requestedModel: args.model,
        requestedEffort: args.effort,
      })
      const job = jobManager.spawnBackground(
        {
          kind: 'spawn',
          label: args.label || args.prompt.slice(0, 64),
          prompt: args.prompt,
          sessionId,
          model: resolved.model,
          modelSource: resolved.modelSource,
          effort: resolved.effort,
          topic: args.topic || null,
          workingDirectory: cwd || null,
          conversationId: args.conversationId || null,
        },
        (handle) => executeSmartRun({
          ...args,
          workingDirectory: cwd,
          sessionId,
          jobHandle: handle,
        }),
      )
      return {
        ...job,
        jobId: job.id,
        note: 'Job is running in the background. Use `agy_jobs` (get/wait/kill/steer) or open the "Agy Live" sidebar tab to monitor.',
      }
    },
  }))

  // 3. agy_jobs
  ctx.tools.register(defineTool({
    name: 'agy_jobs',
    description: 'Manage live and background agy jobs: `list`, `get`, `wait`, `kill`, or `steer` with follow-up instructions on the same conversationId.',
    parameters: {
      action: { type: 'string', enum: ['list', 'get', 'wait', 'kill', 'steer'], description: 'Operation to perform (default "list").' },
      jobId: { type: 'string', description: 'Target job ID (required for get/wait/kill/steer).' },
      status: { type: 'string', enum: ['all', 'running', 'done', 'refused', 'error', 'aborted'], description: 'Filter for list.' },
      message: { type: 'string', description: 'Steering/follow-up instruction (required for steer).' },
      abortCurrent: { type: 'boolean', description: 'When steering a still-running job, abort current turn before continuing (default true).' },
      timeoutMs: { type: 'number', description: 'Optional max wait time in milliseconds for action="wait".' },
      limit: { type: 'number', description: 'Max jobs returned for list (default 20).' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
    isConcurrencySafe: (args) => ['list', 'get', 'wait'].includes(args.action ?? 'list'),
    presentCall: agyJobsPresenters.presentCall,
    async execute(args, exec) {
      const action = args.action ?? 'list'
      if (action === 'list') {
        return jobManager.listJobs({ status: args.status ?? 'all', limit: args.limit ?? 20, includeSteps: false })
      }
      if (!args.jobId) return { error: `jobId is required for action="${action}"` }
      if (action === 'get') {
        const job = jobManager.getJob(args.jobId, { includeSteps: true, includeResult: true })
        return job ?? { error: `unknown job "${args.jobId}"` }
      }
      if (action === 'wait') {
        const snap = await jobManager.waitForJob(args.jobId, { timeoutMs: args.timeoutMs ?? 0, signal: exec.signal })
        return snap ?? { error: `unknown job "${args.jobId}"` }
      }
      if (action === 'kill') {
        return jobManager.killJob(args.jobId)
      }
      if (action === 'steer') {
        if (!args.message) return { error: 'message is required for action="steer"' }
        return steerJob({ jobId: args.jobId, message: args.message, abortCurrent: args.abortCurrent !== false })
      }
      return { error: `unsupported action "${action}"` }
    },
  }))

  // 4. agy_map_reduce
  ctx.tools.register(defineTool({
    name: 'agy_map_reduce',
    description: 'Fan-out a list of targets (`items`: files, modules, functions) across a bounded parallel Map worker pool '
      + 'and optionally synthesize all findings in one high-tier Reduce turn.',
    parameters: {
      items: { type: 'array', required: true, items: { type: 'string' }, description: 'List of targets substituted into {{item}} in mapPromptTemplate.' },
      mapPromptTemplate: { type: 'string', required: true, description: 'Prompt template run per item; supports {{item}} and {{index}} placeholders.' },
      reducePrompt: { type: 'string', description: 'Optional synthesis prompt run once over all map outputs.' },
      concurrency: { type: 'number', description: 'Parallel worker pool size (1–8, default 4).' },
      mapModel: { type: 'string', description: 'Model for Map phase (defaults to gemini-4-neon-low in auto mode; overridden if user pinned).' },
      reduceModel: { type: 'string', description: 'Model for Reduce phase (defaults to gemini-4-neon-xhigh in auto mode; overridden if user pinned).' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort.' },
      topic: { type: 'string', description: 'Optional topic tag for Artifact Index.' },
      schemaPreset: { type: 'string', enum: Object.keys(SCHEMA_PRESETS), description: 'Optional JSON schema preset for Reduce output.' },
      jsonSchema: { type: 'string', description: 'Optional JSON schema string or path for Reduce output.' },
      addDirs: { type: 'array', items: { type: 'string' }, description: 'Extra directories via --add-dir.' },
      timeout: { type: 'string', description: 'Per-worker --print-timeout (default "0s").' },
      workingDirectory: { type: 'string', description: 'Working directory (defaults to session cwd).' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agyMapReducePresenters.presentationMeta,
    },
    isConcurrencySafe: () => true,
    presentCall: agyMapReducePresenters.presentCall,
    presentResult: agyMapReducePresenters.presentResult,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      const globalCfg = modelState.getGlobalSettings()
      const cwd = args.workingDirectory || resolveSessionCwd(ctx, sessionId)
      const mapResolved = modelState.resolveExecution({
        sessionId,
        requestedModel: args.mapModel || 'gemini-4-neon-low',
        requestedEffort: args.effort,
      })
      const reduceResolved = modelState.resolveExecution({
        sessionId,
        requestedModel: args.reduceModel || 'gemini-4-neon-xhigh',
        requestedEffort: args.effort,
      })

      const job = jobManager.createJob({
        kind: 'map_reduce',
        label: `map-reduce (${(args.items || []).length} items)`,
        prompt: args.mapPromptTemplate,
        sessionId,
        model: mapResolved.model,
        modelSource: mapResolved.modelSource,
        effort: mapResolved.effort,
        topic: args.topic || null,
        workingDirectory: cwd || null,
        progress: { phase: 'map', completed: 0, total: (args.items || []).length },
        parentSignal: exec.signal,
      })

      try {
        const res = await runMapReducePipeline({
          items: args.items,
          mapPromptTemplate: args.mapPromptTemplate,
          reducePrompt: args.reducePrompt,
          concurrency: args.concurrency ?? 4,
          mapModel: mapResolved.model,
          mapModelSource: mapResolved.modelSource,
          reduceModel: reduceResolved.model,
          reduceModelSource: reduceResolved.modelSource,
          effort: mapResolved.effort,
          workingDirectory: cwd,
          addDirs: args.addDirs,
          jsonSchema: args.jsonSchema,
          schemaPreset: args.schemaPreset,
          timeout: args.timeout ?? '0s',
          skipPermissions: globalCfg.skipPermissions,
          maxInlineChars: globalCfg.maxInlineChars,
          artifactDir: getArtifactDir(),
          logPath: getLogPath(),
          autoQuotaFallback: globalCfg.autoQuotaFallback,
          quotaThresholdPercent: globalCfg.quotaThresholdPct,
          signal: job.signal,
          jobHandle: job,
          knowledgeStore,
          topic: args.topic,
        })
        job.complete(res)
        return { ...res, jobId: job.id }
      } catch (err) {
        job.fail(err)
        throw err
      }
    },
  }))

  // 5. agy_verify
  ctx.tools.register(defineTool({
    name: 'agy_verify',
    description: 'Run a 2-stage Cross-Family Verification pipeline: Stage 1 (Builder) executes the task, '
      + 'then Stage 2 (Independent Auditor from the opposite model family — Gemini <-> Claude) checks claims and logic '
      + 'against the workspace and emits VERDICT: PASS | CONCERNS | FAIL.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Technical task for the Builder stage.' },
      auditInstructions: { type: 'string', description: 'Optional extra focus areas for the Auditor.' },
      builderModel: { type: 'string', description: 'Builder model ID (defaults to active pin/preference or gemini-4-neon-xhigh).' },
      auditorModel: { type: 'string', description: 'Auditor model ID (defaults automatically to cross-family counterpart).' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort.' },
      topic: { type: 'string', description: 'Optional topic tag for Artifact Index.' },
      addDirs: { type: 'array', items: { type: 'string' }, description: 'Extra directories via --add-dir.' },
      timeout: { type: 'string', description: 'Per-stage --print-timeout (default "0s").' },
      workingDirectory: { type: 'string', description: 'Working directory (defaults to session cwd).' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agyVerifyPresenters.presentationMeta,
    },
    isConcurrencySafe: () => true,
    presentCall: agyVerifyPresenters.presentCall,
    presentResult: agyVerifyPresenters.presentResult,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      const globalCfg = modelState.getGlobalSettings()
      const cwd = args.workingDirectory || resolveSessionCwd(ctx, sessionId)
      const builderResolved = modelState.resolveExecution({
        sessionId,
        requestedModel: args.builderModel || 'gemini-4-neon-xhigh',
        requestedEffort: args.effort,
      })

      const job = jobManager.createJob({
        kind: 'verify',
        label: `verify — ${args.prompt.slice(0, 50)}`,
        prompt: args.prompt,
        sessionId,
        model: builderResolved.model,
        modelSource: builderResolved.modelSource,
        effort: builderResolved.effort,
        topic: args.topic || null,
        workingDirectory: cwd || null,
        progress: { phase: 'builder', completed: 0, total: 2 },
        parentSignal: exec.signal,
      })

      try {
        const res = await runDualVerifyPipeline({
          prompt: args.prompt,
          auditInstructions: args.auditInstructions,
          builderModel: builderResolved.model,
          builderModelSource: builderResolved.modelSource,
          auditorModel: args.auditorModel,
          effort: builderResolved.effort,
          workingDirectory: cwd,
          addDirs: args.addDirs,
          timeout: args.timeout ?? '0s',
          skipPermissions: globalCfg.skipPermissions,
          maxInlineChars: globalCfg.maxInlineChars,
          artifactDir: getArtifactDir(),
          logPath: getLogPath(),
          signal: job.signal,
          jobHandle: job,
          knowledgeStore,
          topic: args.topic,
        })
        job.complete(res)
        return { ...res, jobId: job.id }
      } catch (err) {
        job.fail(err)
        throw err
      }
    },
  }))

  // 6. agy_patch
  ctx.tools.register(defineTool({
    name: 'agy_patch',
    description: 'Run agy code-editing safely inside an isolated temporary `git worktree`, optionally run a test/build '
      + 'verification command, save a `.patch` artifact, and render changes as a native DSH Diff Card (`DiffResultView`). '
      + 'Set `action: "apply"` with `patchPath` to apply a reviewed patch.',
    parameters: {
      action: { type: 'string', enum: ['run', 'apply', 'check'], description: 'run: edit in isolated worktree & preview diff (default); apply: apply saved .patch; check: dry-run git apply --check.' },
      prompt: { type: 'string', description: 'Code-editing task prompt (required when action="run").' },
      patchPath: { type: 'string', description: 'Path to saved .patch file (required for action="apply" or "check").' },
      verifyCommand: { type: 'string', description: 'Optional test/build command executed inside the isolated worktree.' },
      autoApply: { type: 'boolean', description: 'Automatically apply the patch to the main repo if verification passes (default false).' },
      keepWorktree: { type: 'boolean', description: 'Keep the temporary worktree directory on disk for inspection (default false).' },
      model: { type: 'string', description: 'Optional agy model ID (ignored when user pinned a model).' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort.' },
      timeout: { type: 'string', description: 'Optional --print-timeout.' },
      workingDirectory: { type: 'string', description: 'Target git repository path (defaults to session cwd).' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agyPatchPresenters.presentationMeta,
    },
    isConcurrencySafe: (args) => (args.action ?? 'run') === 'run' && args.autoApply !== true,
    presentCall: agyPatchPresenters.presentCall,
    presentResult: agyPatchPresenters.presentResult,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      const cwd = args.workingDirectory || resolveSessionCwd(ctx, sessionId)
      const action = args.action ?? 'run'

      if (action === 'apply' || action === 'check') {
        return applySavedPatch({
          patchPath: args.patchPath,
          workingDirectory: cwd,
          checkOnly: action === 'check',
          signal: exec.signal,
        })
      }

      if (!args.prompt) return { status: 'ERROR', error: 'prompt is required for action="run"' }
      const globalCfg = modelState.getGlobalSettings()
      const resolved = modelState.resolveExecution({
        sessionId,
        requestedModel: args.model,
        requestedEffort: args.effort,
      })

      const job = jobManager.createJob({
        kind: 'patch',
        label: `patch — ${args.prompt.slice(0, 50)}`,
        prompt: args.prompt,
        sessionId,
        model: resolved.model,
        modelSource: resolved.modelSource,
        effort: resolved.effort,
        workingDirectory: cwd || null,
        parentSignal: exec.signal,
      })

      try {
        const res = await runIsolatedWorktreePatch({
          prompt: args.prompt,
          model: resolved.model,
          modelSource: resolved.modelSource,
          effort: resolved.effort,
          workingDirectory: cwd,
          verifyCommand: args.verifyCommand,
          autoApply: Boolean(args.autoApply),
          keepWorktree: Boolean(args.keepWorktree),
          timeout: args.timeout ?? '0s',
          skipPermissions: globalCfg.skipPermissions,
          artifactDir: getArtifactDir(),
          logPath: getLogPath(),
          signal: job.signal,
          jobHandle: job,
          knowledgeStore,
        })
        job.complete(res)
        return { ...res, jobId: job.id }
      } catch (err) {
        job.fail(err)
        throw err
      }
    },
  }))

  // 7. agy_artifacts
  ctx.tools.register(defineTool({
    name: 'agy_artifacts',
    description: 'Search/read previously saved `.agy-artifacts/` outputs and manage or compact Sticky Workspace Cache threads.',
    parameters: {
      action: { type: 'string', enum: ['search', 'read', 'sticky_list', 'sticky_clear', 'compact'], description: 'Operation to perform (default "search").' },
      query: { type: 'string', description: 'Keyword search over indexed artifacts.' },
      path: { type: 'string', description: 'Artifact file path (for action="read").' },
      topic: { type: 'string', description: 'Filter by topic or target topic for sticky_clear.' },
      conversationId: { type: 'string', description: 'Conversation ID to compact (for action="compact").' },
      workingDirectory: { type: 'string', description: 'Optional workspace filter.' },
      maxChars: { type: 'number', description: 'Max chars returned when action="read" (default 8000).' },
      limit: { type: 'number', description: 'Max search results (default 15).' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
    isConcurrencySafe: (args) => ['search', 'read', 'sticky_list'].includes(args.action ?? 'search'),
    presentCall: agyArtifactsPresenters.presentCall,
    async execute(args, exec) {
      const action = args.action ?? 'search'
      const cwd = args.workingDirectory || resolveSessionCwd(ctx, exec.agent?.id)
      if (action === 'search') {
        const artifacts = knowledgeStore.searchArtifacts({
          query: args.query,
          workingDirectory: args.workingDirectory,
          topic: args.topic,
          limit: args.limit ?? 15,
        })
        return { count: artifacts.length, artifacts }
      }
      if (action === 'read') {
        if (!args.path || !existsSync(args.path)) return { error: `artifact not found: ${args.path}` }
        const text = readFileSync(args.path, 'utf8')
        const cap = args.maxChars ?? 8000
        return {
          path: args.path,
          totalChars: text.length,
          truncated: cap > 0 && text.length > cap,
          content: cap > 0 && text.length > cap ? text.slice(0, cap) + '\n…[truncated]' : text,
        }
      }
      if (action === 'sticky_list') {
        const threads = knowledgeStore.listSticky(args.workingDirectory)
        return { count: threads.length, threads }
      }
      if (action === 'sticky_clear') {
        const removed = knowledgeStore.deleteSticky({ workingDirectory: cwd, topic: args.topic })
        return { removed, topic: args.topic }
      }
      if (action === 'compact') {
        return compactAgyConversation(args.conversationId, exec.signal)
      }
      return { error: `unsupported action "${action}"` }
    },
  }))

  // 8. agy_batch
  ctx.tools.register(defineTool({
    name: 'agy_batch',
    description: 'Run multiple prompts sequentially in a single warmed agy process (stream-json), reusing '
      + 'the cached system prompt after turn 1, with live Mission Control visibility, spillover, and audit logging.',
    parameters: {
      prompts: { type: 'array', required: true, items: { type: 'string' }, description: 'Ordered list of prompts.' },
      model: { type: 'string', description: 'Optional agy model ID (ignored when user pinned a model).' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort.' },
      conversationId: { type: 'string', description: 'Optional existing agy conversation ID.' },
      schemaPreset: { type: 'string', enum: Object.keys(SCHEMA_PRESETS), description: 'Optional JSON schema preset.' },
      jsonSchema: { type: 'string', description: 'Optional JSON schema string or path.' },
      addDirs: { type: 'array', items: { type: 'string' }, description: 'Extra directories via --add-dir.' },
      timeout: { type: 'string', description: 'agy --print-timeout Go duration. Default "0s".' },
      workingDirectory: { type: 'string', description: 'Working directory (defaults to session cwd).' },
      maxInlineChars: { type: 'number', description: 'Override inline response char cap per turn.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agyBatchPresenters.presentationMeta,
    },
    isConcurrencySafe: () => true,
    presentCall: agyBatchPresenters.presentCall,
    presentResult: agyBatchPresenters.presentResult,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      const globalCfg = modelState.getGlobalSettings()
      const resolved = modelState.resolveExecution({
        sessionId,
        requestedModel: args.model,
        requestedEffort: args.effort,
      })
      const quotaSafe = await applyQuotaFailover({
        model: resolved.model,
        modelSource: resolved.modelSource,
        enabled: globalCfg.autoQuotaFallback,
        thresholdPercent: globalCfg.quotaThresholdPct,
        signal: exec.signal,
      })
      const cwd = args.workingDirectory || resolveSessionCwd(ctx, sessionId)
      const list = args.prompts ?? []
      let doneTurns = 0

      const job = jobManager.createJob({
        kind: 'batch',
        label: `batch (${list.length} turns)`,
        prompt: list[0] || '',
        sessionId,
        model: quotaSafe.model,
        modelSource: quotaSafe.modelSource,
        effort: resolved.effort,
        workingDirectory: cwd || null,
        conversationId: args.conversationId || null,
        progress: { phase: 'batch', completed: 0, total: list.length },
        parentSignal: exec.signal,
      })

      try {
        const res = await runAgyBatch({
          prompts: list,
          model: quotaSafe.model,
          modelSource: quotaSafe.modelSource,
          effort: resolved.effort,
          conversationId: args.conversationId,
          jsonSchema: args.jsonSchema,
          schemaPreset: args.schemaPreset,
          addDirs: args.addDirs,
          timeout: args.timeout ?? '0s',
          workingDirectory: cwd,
          skipPermissions: globalCfg.skipPermissions,
          maxInlineChars: args.maxInlineChars ?? globalCfg.maxInlineChars,
          artifactDir: getArtifactDir(),
          logPath: getLogPath(),
          signal: job.signal,
          onEvent: (ev) => {
            job.handleStreamEvent(ev)
            if (ev.event === 'result') {
              doneTurns += 1
              job.handleStreamEvent({ event: 'progress', progress: { phase: 'batch', completed: doneTurns, total: list.length } })
            }
          },
        })
        if (res.refusedCount > 0) {
          res.note = buildDeclineNote(res.resolvedModel)
        }
        job.complete(res)
        return { ...res, jobId: job.id }
      } catch (err) {
        job.fail(err)
        throw err
      }
    },
  }))

  // 9. agy_open
  ctx.tools.register(defineTool({
    name: 'agy_open',
    description: 'Open the Antigravity CLI (agy) interactive TUI in a persistent DSH sidebar terminal '
      + 'for direct interaction (0 DSH tokens after launch). Honors active model pin/preference.',
    parameters: {
      prompt: { type: 'string', description: 'Optional initial task message sent to the TUI.' },
      conversationId: { type: 'string', description: 'Resume a previous agy conversation by ID.' },
      model: { type: 'string', description: 'Optional agy model ID (ignored when user pinned a model).' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort.' },
      workingDirectory: { type: 'string', description: 'Working directory (defaults to session cwd).' },
      skipPermissions: { type: 'boolean', description: 'Pass --dangerously-skip-permissions.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agyOpenPresenters.presentationMeta,
    },
    presentCall: agyOpenPresenters.presentCall,
    presentResult: agyOpenPresenters.presentResult,
    async execute(args, exec) {
      if (!exec.agent) return { error: 'no agent context available' }
      const sessionId = exec.agent.id
      const globalCfg = modelState.getGlobalSettings()
      const resolved = modelState.resolveExecution({
        sessionId,
        requestedModel: args.model,
        requestedEffort: args.effort,
      })
      const cwd = args.workingDirectory || resolveSessionCwd(ctx, sessionId)
      const skipPerms = args.skipPermissions ?? globalCfg.skipPermissions

      const spawned = await ctx.terminals.spawn(exec.agent, { type: 'shell', name: 'agy' }, exec.signal)
      const esc = (s) => String(s).replace(/'/g, "''")

      const flags = []
      if (resolved.model) flags.push(`--model '${esc(resolved.model)}'`)
      if (resolved.effort && resolved.effort !== 'auto') flags.push(`--effort '${esc(resolved.effort)}'`)
      if (skipPerms) flags.push('--dangerously-skip-permissions')
      const flagStr = flags.length > 0 ? ' ' + flags.join(' ') : ''

      const parts = []
      if (cwd) parts.push(`Set-Location -LiteralPath '${esc(cwd)}'`)

      const baseCmd = args.conversationId
        ? `agy --conversation '${esc(args.conversationId)}'${flagStr}`
        : `agy${flagStr}`

      if (args.prompt && args.prompt.trim()) {
        const promptFile = join(tmpdir(), `agy-tui-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`)
        writeFileSync(promptFile, args.prompt, 'utf8')
        const safePath = esc(promptFile)
        parts.push(`$p = Get-Content -Raw -LiteralPath '${safePath}'; Remove-Item -LiteralPath '${safePath}' -ErrorAction SilentlyContinue; ${baseCmd} -i $p`)
      } else {
        parts.push(baseCmd)
      }

      ctx.terminals.startSend(exec.agent, spawned.sessionId, { text: parts.join('; '), submit: true })
      return {
        sessionId: spawned.sessionId,
        name: 'agy',
        type: spawned.type,
        mode: args.conversationId ? 'resume' : 'new',
        resolvedModel: resolved.model || 'agy-default',
        modelSource: resolved.modelSource,
        ...(resolved.effort ? { resolvedEffort: resolved.effort } : {}),
        ...(cwd ? { workingDirectory: cwd } : {}),
        promptPreview: (args.prompt ?? '').slice(0, 200),
        note: 'agy TUI is running in the sidebar terminal; interact with it directly',
      }
    },
  }))

  // 10. agy_model
  ctx.tools.register(defineTool({
    name: 'agy_model',
    description: 'Inspect available agy models or switch/pin the active agy model and effort '
      + 'for the current chat session or globally (synced live with DSH Settings & header dropdown).',
    parameters: {
      action: { type: 'string', enum: ['get', 'list', 'set', 'reset'], description: 'Operation to perform (default "get").' },
      scope: { type: 'string', enum: ['session', 'global'], description: 'Target scope (default "session").' },
      mode: { type: 'string', enum: ['auto', 'pinned', 'preferred'], description: 'Model selection mode.' },
      model: { type: 'string', description: 'agy model ID.' },
      effort: { type: 'string', enum: EFFORT_LEVELS, description: 'Optional reasoning effort.' },
      includeQuota: { type: 'boolean', description: 'Include live quota snapshot.' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
    isConcurrencySafe: (args) => (args.action ?? 'get') === 'get' || args.action === 'list',
    presentCall: agyModelPresenters.presentCall,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      const action = args.action ?? 'get'
      const scope = args.scope ?? (sessionId ? 'session' : 'global')

      if (action === 'list') {
        const [modelsRes, quotaRes] = await Promise.all([
          fetchAgyModels({ signal: exec.signal, forceRefresh: true }),
          args.includeQuota !== false ? fetchAgyUsage({ signal: exec.signal }) : Promise.resolve(null),
        ])
        return {
          active: modelState.getEffectiveConfig(sessionId),
          modelCount: modelsRes.models.length,
          source: modelsRes.source,
          models: modelsRes.models,
          ...(quotaRes ? { quota: quotaRes } : {}),
        }
      }

      if (action === 'set') {
        const nextMode = args.mode ?? (args.model ? 'pinned' : undefined)
        if (scope === 'session' && sessionId) {
          const entry = modelState.setSessionSelection(sessionId, {
            modelMode: nextMode,
            selectedModel: args.model,
            selectedEffort: args.effort,
          })
          return { updated: 'session', sessionId, override: entry, effective: modelState.getEffectiveConfig(sessionId) }
        }
        const saved = await modelState.setGlobalSelection({
          modelMode: nextMode,
          selectedModel: args.model,
          selectedEffort: args.effort,
        })
        return {
          updated: 'global',
          persistedToSettings: saved.persisted,
          ...(saved.persistError ? { persistError: saved.persistError } : {}),
          effective: modelState.getEffectiveConfig(sessionId),
        }
      }

      if (action === 'reset') {
        if (scope === 'session' && sessionId) {
          const cleared = modelState.clearSessionSelection(sessionId)
          return { reset: 'session', cleared, effective: modelState.getEffectiveConfig(sessionId) }
        }
        const saved = await modelState.setGlobalSelection({ modelMode: 'auto', selectedEffort: 'auto' })
        if (sessionId) modelState.clearSessionSelection(sessionId)
        return { reset: 'global', persistedToSettings: saved.persisted, effective: modelState.getEffectiveConfig(sessionId) }
      }

      const quotaRes = args.includeQuota ? await fetchAgyUsage({ signal: exec.signal }) : null
      return { effective: modelState.getEffectiveConfig(sessionId), ...(quotaRes ? { quota: quotaRes } : {}) }
    },
  }))

  // 11. agy_quota
  ctx.tools.register(defineTool({
    name: 'agy_quota',
    description: 'Check live Antigravity quota (`agy usage --json`) for Gemini and Claude/GPT buckets with routing recommendations.',
    parameters: {
      forceRefresh: { type: 'boolean', description: 'Skip 30-second cache and fetch live quota.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderJson,
      presentationMeta: agyQuotaPresenters.presentationMeta,
    },
    isConcurrencySafe: () => true,
    presentCall: agyQuotaPresenters.presentCall,
    presentResult: agyQuotaPresenters.presentResult,
    async execute(args, exec) {
      return fetchAgyUsage({ signal: exec.signal, forceRefresh: Boolean(args.forceRefresh) })
    },
  }))

  // 12. agy_conversations
  ctx.tools.register(defineTool({
    name: 'agy_conversations',
    description: 'List saved agy conversations as structured JSON (sorted newest-first by default when sort="age").',
    parameters: {
      lines: { type: 'number', description: 'Max conversations to return (0 for all, default 20).' },
      sort: { type: 'string', enum: ['age', 'size'], description: 'Sort order ("age" newest-first or "size").' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
    isConcurrencySafe: () => true,
    presentCall: agyConversationsPresenters.presentCall,
    async execute(args, exec) {
      return listAgyConversations({ limit: args.lines ?? 20, sort: args.sort ?? 'age', signal: exec.signal })
    },
  }))

  // 13. agy_status
  ctx.tools.register(defineTool({
    name: 'agy_status',
    description: 'Read the agy delegation audit log with aggregated token, cache-read, decline, and per-model counts.',
    parameters: {
      lines: { type: 'number', description: 'Max most recent entries to return (default 20).' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
    isConcurrencySafe: () => true,
    presentCall: agyStatusPresenters.presentCall,
    async execute(args) {
      return readAuditLog(getLogPath(), args.lines ?? 20)
    },
  }))

  // 14. agy_mcp
  ctx.tools.register(defineTool({
    name: 'agy_mcp',
    description: 'List, add, remove, enable, disable, or probe MCP servers configured in agy.',
    parameters: {
      action: { type: 'string', enum: ['list', 'add', 'remove', 'enable', 'disable', 'probe'], description: 'Action (default "list").' },
      name: { type: 'string', description: 'MCP server name.' },
      endpoint: { type: 'string', description: 'MCP endpoint URL (required for add/probe).' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
    isConcurrencySafe: (args) => ['list', 'probe'].includes(args.action ?? 'list'),
    presentCall: agyMcpPresenters.presentCall,
    async execute(args, exec) {
      return manageAgyMcp({ action: args.action ?? 'list', name: args.name, endpoint: args.endpoint, signal: exec.signal })
    },
  }))
}
