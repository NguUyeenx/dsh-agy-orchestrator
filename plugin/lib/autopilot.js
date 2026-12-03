// Auto-Pilot Reliability & Knowledge Engine for @local/dsh-agy-orchestrator v3.0:
//   1. Sticky Workspace Threads — maps (workingDirectory, topic) -> warm conversationId for 80-90% prompt-cache hits
//   2. Auto-Quota Failover — switches Gemini <-> Claude bucket automatically when 5h quota drops below threshold (unless pinned)
//   3. Timeout Auto-Resume — stitches interrupted turns via `--conversation <id>` instead of throwing away burned tokens
//   4. Artifact Knowledge Index — indexes saved reports in `.agy-artifacts/index.json` for instant search & reuse
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { classifyModel, fetchAgyUsage } from './agy-runner.js'

const GEMINI_BY_TIER = {
  low: 'gemini-4-neon-low',
  medium: 'gemini-4-neon-medium',
  high: 'gemini-4-neon-high',
  xhigh: 'gemini-4-neon-xhigh',
}

const CLAUDE_BY_TIER = {
  low: 'claude-sonnet-5-5-low',
  medium: 'claude-sonnet-5-5-medium',
  high: 'claude-sonnet-5-5-high',
  xhigh: 'claude-opus-5-5-high',
}

function normPathKey(p) {
  return String(p || 'global').trim().replace(/[\\/]+$/, '').toLowerCase()
}

function normTopic(t) {
  return String(t || '').trim().toLowerCase().replace(/\s+/g, '-')
}

function loadJsonFile(filePath, fallback) {
  if (!filePath || !existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function saveJsonFile(filePath, data) {
  if (!filePath) return
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
  } catch {
    // Non-fatal persistence error
  }
}

/**
 * Select a quota-safe model when Auto-Quota Failover is enabled.
 * Respects user pins unconditionally (`session_pinned` / `global_pinned` are never overridden).
 */
export async function applyQuotaFailover({
  model,
  modelSource,
  enabled = true,
  thresholdPercent = 12,
  signal,
  usageFetcher = fetchAgyUsage,
}) {
  if (!enabled || modelSource === 'session_pinned' || modelSource === 'global_pinned') {
    return { model, modelSource, failover: null }
  }

  let usage
  try {
    usage = await usageFetcher({ signal })
  } catch {
    return { model, modelSource, failover: null }
  }
  if (!usage?.ok || !Array.isArray(usage.groups)) {
    return { model, modelSource, failover: null }
  }

  const gemini = usage.groups.find((g) => g.key === 'gemini')
  const claude = usage.groups.find((g) => g.key === 'claude')
  if (!gemini || !claude) return { model, modelSource, failover: null }

  const g5 = gemini.fiveHourPercent ?? 100
  const gw = gemini.weeklyPercent ?? 100
  const c5 = claude.fiveHourPercent ?? 100
  const cw = claude.weeklyPercent ?? 100

  const info = model ? classifyModel(model) : { quotaGroup: 'gemini', tier: 'high' }
  const tier = info.tier || 'high'

  if (info.quotaGroup === 'gemini' && (g5 < thresholdPercent || gw < Math.max(5, thresholdPercent / 2)) && c5 >= 25 && cw >= 10) {
    const fallbackModel = CLAUDE_BY_TIER[tier] || CLAUDE_BY_TIER.high
    return {
      model: fallbackModel,
      modelSource: 'quota_failover',
      failover: {
        from: model || 'gemini-default',
        to: fallbackModel,
        reason: `Gemini quota low (5h ${g5}%, wk ${gw}%) -> routed to Claude (5h ${c5}%)`,
      },
    }
  }

  if (info.quotaGroup === 'claude' && (c5 < thresholdPercent || cw < Math.max(5, thresholdPercent / 2)) && g5 >= 25 && gw >= 10) {
    const fallbackModel = GEMINI_BY_TIER[tier] || GEMINI_BY_TIER.high
    return {
      model: fallbackModel,
      modelSource: 'quota_failover',
      failover: {
        from: model || 'claude-default',
        to: fallbackModel,
        reason: `Claude quota low (5h ${c5}%, wk ${cw}%) -> routed to Gemini (5h ${g5}%)`,
      },
    }
  }

  return { model, modelSource, failover: null }
}

/**
 * Pick a cross-family counterpart model for Dual-Model Verification (Gemini <-> Claude).
 */
export function pickCrossFamilyCounterpart(builderModel) {
  const info = classifyModel(builderModel || 'gemini-4-neon-high')
  if (info.quotaGroup === 'gemini') {
    return info.tier === 'xhigh' ? 'claude-opus-5-5-high' : 'claude-sonnet-5-5-high'
  }
  return info.tier === 'xhigh' ? 'gemini-4-neon-xhigh' : 'gemini-4-neon-high'
}

/**
 * Create the persistent Sticky Workspace Cache + Artifact Knowledge Index store.
 */
export function createKnowledgeStore({ getArtifactDir }) {
  const stickyPath = () => join(getArtifactDir(), 'sticky-threads.json')
  const indexPath = () => join(getArtifactDir(), 'index.json')

  function readStickyMap() {
    const raw = loadJsonFile(stickyPath(), {})
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  }

  function writeStickyMap(map) {
    saveJsonFile(stickyPath(), map)
  }

  function makeStickyKey(workingDirectory, topic) {
    return `${normPathKey(workingDirectory)}::${normTopic(topic)}`
  }

  function lookupSticky(workingDirectory, topic) {
    if (!topic || !String(topic).trim()) return null
    const map = readStickyMap()
    return map[makeStickyKey(workingDirectory, topic)] ?? null
  }

  function recordSticky({ workingDirectory, topic, conversationId, model, usage }) {
    if (!topic || !String(topic).trim() || !conversationId) return null
    const map = readStickyMap()
    const key = makeStickyKey(workingDirectory, topic)
    const prev = map[key]
    const now = new Date().toISOString()
    const entry = {
      key,
      topic: normTopic(topic),
      workingDirectory: workingDirectory || '',
      conversationId,
      model: model || prev?.model || '',
      turns: (prev?.turns ?? 0) + 1,
      totalTokens: (prev?.totalTokens ?? 0) + (usage?.totalTokens ?? 0),
      cacheReadTokens: (prev?.cacheReadTokens ?? 0) + (usage?.cacheReadTokens ?? 0),
      createdAt: prev?.createdAt ?? now,
      lastUsedAt: now,
    }
    map[key] = entry
    writeStickyMap(map)
    return entry
  }

  function listSticky(workingDirectory) {
    const map = readStickyMap()
    const all = Object.values(map)
    const filtered = workingDirectory
      ? all.filter((e) => normPathKey(e.workingDirectory) === normPathKey(workingDirectory))
      : all
    return filtered.sort((a, b) => String(b.lastUsedAt || '').localeCompare(String(a.lastUsedAt || '')))
  }

  function deleteSticky({ key, workingDirectory, topic } = {}) {
    const map = readStickyMap()
    const targetKey = key || (topic ? makeStickyKey(workingDirectory, topic) : null)
    if (!targetKey || !Object.hasOwn(map, targetKey)) return false
    delete map[targetKey]
    writeStickyMap(map)
    return true
  }

  function readArtifactIndex() {
    const raw = loadJsonFile(indexPath(), [])
    return Array.isArray(raw) ? raw : []
  }

  function recordArtifact({ path, workingDirectory, topic, label, model, conversationId, chars, preview }) {
    if (!path) return null
    const list = readArtifactIndex().filter((a) => a.path !== path)
    const summary = String(preview || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260)
    const entry = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      path,
      workingDirectory: workingDirectory || '',
      topic: topic ? normTopic(topic) : '',
      label: label || 'run',
      model: model || '',
      conversationId: conversationId || null,
      chars: Number(chars || 0),
      summary,
      createdAt: new Date().toISOString(),
    }
    list.unshift(entry)
    // Keep most recent 200 artifacts in index
    saveJsonFile(indexPath(), list.slice(0, 200))
    return entry
  }

  function searchArtifacts({ query, workingDirectory, topic, limit = 15 } = {}) {
    let list = readArtifactIndex()
    if (workingDirectory) {
      const nk = normPathKey(workingDirectory)
      list = list.filter((a) => !a.workingDirectory || normPathKey(a.workingDirectory) === nk)
    }
    if (topic) {
      const nt = normTopic(topic)
      list = list.filter((a) => a.topic === nt)
    }
    if (query && String(query).trim()) {
      const terms = String(query).trim().toLowerCase().split(/\s+/)
      list = list.filter((a) => {
        const hay = `${a.topic} ${a.label} ${a.summary} ${a.path} ${a.model}`.toLowerCase()
        return terms.every((t) => hay.includes(t))
      })
    }
    return list.slice(0, Math.max(1, Number(limit) || 15))
  }

  return {
    lookupSticky,
    recordSticky,
    listSticky,
    deleteSticky,
    recordArtifact,
    searchArtifacts,
  }
}

/**
 * Wrap a single headless execution with automatic resume on `print_timeout` (exitCode 3 / finishedReason print_timeout).
 * Reuses the captured `conversationId` so burned context is never wasted.
 */
export async function runWithTimeoutAutoResume(runOnceFn, {
  maxResumes = 2,
  enabled = true,
  signal,
  onResume,
} = {}) {
  const first = await runOnceFn({ attempt: 0, conversationIdOverride: undefined, promptOverride: undefined })
  if (!enabled || maxResumes <= 0) return first

  let current = first
  let resumes = 0
  let totalDuration = Number(first.durationSeconds || 0)
  const parts = [first.response || '']
  const totalUsage = first.usage ? { ...first.usage } : null

  while (
    resumes < maxResumes
    && !signal?.aborted
    && !current.aborted
    && !current.refused
    && current.conversationId
    && (current.finishedReason === 'print_timeout' || current.exitCode === 3)
  ) {
    resumes += 1
    if (typeof onResume === 'function') {
      try { onResume({ attempt: resumes, conversationId: current.conversationId }) } catch { /* ignore */ }
    }
    const next = await runOnceFn({
      attempt: resumes,
      conversationIdOverride: current.conversationId,
      promptOverride: 'The previous turn hit print_timeout. Continue directly from where you stopped and finish the remaining output without repeating earlier sections.',
    })
    totalDuration += Number(next.durationSeconds || 0)
    if (next.response) parts.push(next.response)
    if (next.usage && totalUsage) {
      totalUsage.inputTokens += next.usage.inputTokens
      totalUsage.outputTokens += next.usage.outputTokens
      totalUsage.thinkingTokens += next.usage.thinkingTokens
      totalUsage.cacheReadTokens += next.usage.cacheReadTokens
      totalUsage.totalTokens += next.usage.totalTokens
    }
    current = next
  }

  if (resumes === 0) return first

  return {
    ...current,
    response: parts.filter(Boolean).join('\n\n'),
    durationSeconds: Number(totalDuration.toFixed(2)),
    usage: totalUsage ?? current.usage,
    autoResumedCount: resumes,
  }
}
