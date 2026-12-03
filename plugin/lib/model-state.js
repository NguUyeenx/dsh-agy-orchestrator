// Unified 3-layer Model Selection & Auto-Pilot State for @local/dsh-agy-orchestrator v3.0.
import { EFFORT_LEVELS, KNOWN_MODELS } from './agy-runner.js'

export const MODEL_MODES = ['auto', 'pinned', 'preferred']

/** Read a DSH schemastery `.volatile()` ref OR plain value safely. */
export function readVolatile(field, fallback) {
  if (field && typeof field === 'object' && typeof field.get === 'function') {
    const val = field.get()
    return val === undefined || val === null ? fallback : val
  }
  return field === undefined || field === null ? fallback : field
}

function cleanStr(val) {
  return typeof val === 'string' ? val.trim() : ''
}

function normalizeMode(val, fallback = 'auto') {
  return MODEL_MODES.includes(val) ? val : fallback
}

function normalizeEffort(val, fallback = 'auto') {
  return EFFORT_LEVELS.includes(val) ? val : fallback
}

export const MODEL_TIERS_GUIDE = [
  'Model tiers (when in auto or preferred mode):',
  '- Fast / triage / Map: gemini-4-neon-low, gemini-4-carbon-low, claude-sonnet-5-5-low',
  '- Standard analysis / code review: gemini-4-neon-medium/high, gemini-4-carbon-high, gemini-4-hydrogen-high, claude-sonnet-5-5-medium/high',
  '- Deep synthesis / Reduce / complex audits: gemini-4-neon-xhigh, gemini-4-hydrogen-xhigh, gemini-pro-orchestrator-neon, claude-opus-5-5-high',
].join('\n')

export function createModelState({ config = {}, getSettingsFace, defaultLogPath, defaultArtifactDir }) {
  let localGlobalPatch = null
  const sessionOverrides = new Map()

  function readSettingsRecord() {
    const face = typeof getSettingsFace === 'function' ? getSettingsFace() : undefined
    let liveFromService = null
    try {
      const snap = face?.get?.()
      if (snap && snap.value && typeof snap.value === 'object') {
        liveFromService = snap.value
      }
    } catch {
      // Fallback to volatile config references
    }

    const pick = (key, fallback) => {
      if (localGlobalPatch && Object.hasOwn(localGlobalPatch, key)) {
        return localGlobalPatch[key]
      }
      if (liveFromService && Object.hasOwn(liveFromService, key) && liveFromService[key] !== undefined) {
        return liveFromService[key]
      }
      return readVolatile(config[key], fallback)
    }

    const modelMode = normalizeMode(pick('modelMode', 'auto'), 'auto')
    const selectedModel = cleanStr(pick('selectedModel', ''))
    const customModel = cleanStr(pick('customModel', ''))
    const effectiveModel = customModel || selectedModel
    const selectedEffort = normalizeEffort(pick('selectedEffort', 'auto'), 'auto')
    const maxInlineChars = Number(pick('maxInlineChars', 8000))
    const skipPermissions = pick('skipPermissions', true) !== false
    const autoQuotaFallback = pick('autoQuotaFallback', true) !== false
    const quotaThresholdPct = Number(pick('quotaThresholdPct', 12))
    const autoResumeOnTimeout = pick('autoResumeOnTimeout', true) !== false
    const maxAutoResumes = Number(pick('maxAutoResumes', 2))
    const logPath = cleanStr(pick('logPath', defaultLogPath)) || defaultLogPath
    const artifactDir = cleanStr(pick('artifactDir', defaultArtifactDir)) || defaultArtifactDir

    return {
      modelMode,
      selectedModel,
      customModel,
      effectiveModel,
      selectedEffort,
      maxInlineChars: Number.isFinite(maxInlineChars) && maxInlineChars >= 0 ? maxInlineChars : 8000,
      skipPermissions,
      autoQuotaFallback,
      quotaThresholdPct: Number.isFinite(quotaThresholdPct) ? Math.max(1, Math.min(80, quotaThresholdPct)) : 12,
      autoResumeOnTimeout,
      maxAutoResumes: Number.isFinite(maxAutoResumes) ? Math.max(0, Math.min(5, Math.floor(maxAutoResumes))) : 2,
      logPath,
      artifactDir,
    }
  }

  function getGlobalSettings() {
    return readSettingsRecord()
  }

  function getSessionOverride(sessionId) {
    if (!sessionId) return null
    return sessionOverrides.get(sessionId) ?? null
  }

  function getEffectiveConfig(sessionId) {
    const global = readSettingsRecord()
    const sess = getSessionOverride(sessionId)
    if (sess) {
      return {
        scope: 'session',
        sessionId,
        modelMode: sess.modelMode,
        selectedModel: sess.selectedModel,
        selectedEffort: sess.selectedEffort,
        sessionOverride: sess,
        global,
      }
    }
    return {
      scope: 'global',
      sessionId: sessionId ?? null,
      modelMode: global.modelMode,
      selectedModel: global.effectiveModel,
      selectedEffort: global.selectedEffort,
      sessionOverride: null,
      global,
    }
  }

  async function setGlobalSelection({ modelMode, selectedModel, customModel, selectedEffort, autoQuotaFallback, autoResumeOnTimeout } = {}) {
    const current = readSettingsRecord()
    const patch = {}
    if (modelMode !== undefined) patch.modelMode = normalizeMode(modelMode, current.modelMode)
    if (selectedEffort !== undefined) patch.selectedEffort = normalizeEffort(selectedEffort, current.selectedEffort)
    if (typeof autoQuotaFallback === 'boolean') patch.autoQuotaFallback = autoQuotaFallback
    if (typeof autoResumeOnTimeout === 'boolean') patch.autoResumeOnTimeout = autoResumeOnTimeout

    if (selectedModel !== undefined) {
      const m = cleanStr(selectedModel)
      const isKnown = m === '' || KNOWN_MODELS.some((k) => k.id === m)
      if (isKnown) {
        patch.selectedModel = m
        patch.customModel = ''
      } else {
        patch.selectedModel = ''
        patch.customModel = m
      }
    }
    if (customModel !== undefined) {
      patch.customModel = cleanStr(customModel)
    }

    localGlobalPatch = { ...(localGlobalPatch ?? {}), ...patch }

    let persisted = false
    let persistError = null
    const face = typeof getSettingsFace === 'function' ? getSettingsFace() : undefined
    if (face?.update) {
      try {
        await face.update(patch)
        localGlobalPatch = null
        persisted = true
      } catch (err) {
        persistError = String(err.message ?? err)
      }
    }

    return {
      persisted,
      ...(persistError ? { persistError } : {}),
      global: readSettingsRecord(),
    }
  }

  function setSessionSelection(sessionId, { modelMode, selectedModel, selectedEffort } = {}) {
    if (!sessionId) throw new Error('sessionId is required for session-scoped model override')
    const base = getEffectiveConfig(sessionId)
    const entry = {
      modelMode: modelMode !== undefined ? normalizeMode(modelMode, base.modelMode) : base.modelMode,
      selectedModel: selectedModel !== undefined ? cleanStr(selectedModel) : base.selectedModel,
      selectedEffort: selectedEffort !== undefined ? normalizeEffort(selectedEffort, base.selectedEffort) : base.selectedEffort,
      updatedAt: new Date().toISOString(),
    }
    sessionOverrides.set(sessionId, entry)
    return entry
  }

  function clearSessionSelection(sessionId) {
    if (!sessionId) return false
    return sessionOverrides.delete(sessionId)
  }

  function resolveExecution({ sessionId, requestedModel, requestedEffort } = {}) {
    const eff = getEffectiveConfig(sessionId)
    const reqModel = cleanStr(requestedModel)
    const reqEffort = cleanStr(requestedEffort)

    let resolvedModel
    let modelSource

    if (eff.modelMode === 'pinned' && eff.selectedModel) {
      resolvedModel = eff.selectedModel
      modelSource = eff.scope === 'session' ? 'session_pinned' : 'global_pinned'
    } else if (eff.modelMode === 'preferred' && eff.selectedModel) {
      if (reqModel) {
        resolvedModel = reqModel
        modelSource = 'dsh_override'
      } else {
        resolvedModel = eff.selectedModel
        modelSource = eff.scope === 'session' ? 'session_preferred' : 'global_preferred'
      }
    } else {
      if (reqModel) {
        resolvedModel = reqModel
        modelSource = 'dsh_auto'
      } else {
        resolvedModel = undefined
        modelSource = 'agy_default'
      }
    }

    let resolvedEffort
    let effortSource = 'default'
    if (eff.modelMode === 'pinned' && eff.selectedEffort && eff.selectedEffort !== 'auto') {
      resolvedEffort = eff.selectedEffort
      effortSource = eff.scope === 'session' ? 'session_pinned' : 'global_pinned'
    } else if (reqEffort && reqEffort !== 'auto' && EFFORT_LEVELS.includes(reqEffort)) {
      resolvedEffort = reqEffort
      effortSource = 'caller'
    } else if (eff.selectedEffort && eff.selectedEffort !== 'auto') {
      resolvedEffort = eff.selectedEffort
      effortSource = eff.scope === 'session' ? 'session_preferred' : 'global_preferred'
    }

    return {
      model: resolvedModel,
      modelSource,
      effort: resolvedEffort,
      effortSource,
      effectiveConfig: eff,
    }
  }

  /** Concise, neutral tool-usage guide injected into the active session. */
  function buildRoutingPrompt(sessionId, { activeJobCount = 0 } = {}) {
    const eff = getEffectiveConfig(sessionId)
    const g = eff.global
    let policyLine
    if (eff.modelMode === 'pinned' && eff.selectedModel) {
      policyLine = `Active agy model policy: PINNED (${eff.scope}) to "${eff.selectedModel}"`
        + (eff.selectedEffort !== 'auto' ? ` (effort="${eff.selectedEffort}")` : '')
        + '. Omit `model` unless the user asks to change it via `agy_model`.'
    } else if (eff.modelMode === 'preferred' && eff.selectedModel) {
      policyLine = `Active agy model policy: PREFERRED (${eff.scope}) "${eff.selectedModel}"`
        + (eff.selectedEffort !== 'auto' ? ` (effort="${eff.selectedEffort}")` : '')
        + '. Omit `model` by default; override only when a different tier is required.'
    } else {
      policyLine = 'Active agy model policy: AUTO (select an agy model matching task complexity).'
    }

    const flags = [
      g.autoQuotaFallback ? `quota-failover(<${g.quotaThresholdPct}%)` : null,
      g.autoResumeOnTimeout ? `timeout-resume(max=${g.maxAutoResumes})` : null,
      activeJobCount > 0 ? `live-jobs=${activeJobCount}` : null,
    ].filter(Boolean).join(', ')

    return [
      'Antigravity CLI (agy) tools are available for heavy, context-intensive work (large codebase analysis, multi-file reviews, refactoring, decompilation).',
      policyLine,
      flags ? `Auto-pilot: ${flags}.` : '',
      MODEL_TIERS_GUIDE,
      'Tools: `agy_run` (headless, parallel-safe, supports `topic` sticky cache & `conversationId`), `agy_spawn`/`agy_jobs` (non-blocking background jobs, kill & steer), `agy_map_reduce` (parallel map pool + reduce synthesis), `agy_verify` (cross-family verification), `agy_patch` (isolated git worktree diff preview & apply), `agy_artifacts` (saved artifact index & cache threads), `agy_batch` (warm multi-turn stream-json), `agy_open` (interactive sidebar TUI), `agy_model`, `agy_quota`, `agy_conversations`, `agy_status`, `agy_mcp`.',
      'If agy cannot complete a request (`refused: true`), narrow the scope or handle that step directly in this session.',
    ].filter(Boolean).join('\n')
  }

  return {
    getGlobalSettings,
    getSessionOverride,
    getEffectiveConfig,
    setGlobalSelection,
    setSessionSelection,
    clearSessionSelection,
    resolveExecution,
    buildRoutingPrompt,
  }
}
