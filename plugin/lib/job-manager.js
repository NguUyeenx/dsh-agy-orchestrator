// Live X-Ray Job Manager & Background Execution Engine for @local/dsh-agy-orchestrator v3.0.
// Tracks every foreground and background agy execution in real time, records live
// stream-json step updates, supports process-tree Kill & mid-flight Steer, and
// publishes SSE events to the DSH Mission Control sidebar tab.
import { randomUUID } from 'node:crypto'

const MAX_RETAINED_JOBS = 60
const MAX_STEPS_PER_JOB = 80
const MAX_LIVE_TEXT_CHARS = 4000

function clip(s, n = 120) {
  const one = String(s || '').replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

export function createJobManager() {
  const jobs = new Map()
  const controllers = new Map()
  const completionWaiters = new Map()
  const listeners = new Set()

  function emit(eventName, payload) {
    for (const fn of listeners) {
      try { fn(eventName, payload) } catch { /* never break producer */ }
    }
  }

  function pruneOldJobs() {
    if (jobs.size <= MAX_RETAINED_JOBS) return
    const finished = [...jobs.values()]
      .filter((j) => j.status !== 'running')
      .sort((a, b) => a.startedAtMs - b.startedAtMs)
    while (jobs.size > MAX_RETAINED_JOBS && finished.length > 0) {
      const oldest = finished.shift()
      jobs.delete(oldest.id)
    }
  }

  function toPublicSnapshot(job, { includeSteps = true, includeResult = false } = {}) {
    if (!job) return null
    const now = Date.now()
    const elapsedSeconds = job.endedAtMs
      ? Number(((job.endedAtMs - job.startedAtMs) / 1000).toFixed(1))
      : Number(((now - job.startedAtMs) / 1000).toFixed(1))

    return {
      id: job.id,
      kind: job.kind,
      background: job.background,
      label: job.label,
      promptPreview: job.promptPreview,
      status: job.status,
      sessionId: job.sessionId,
      model: job.model,
      modelSource: job.modelSource,
      effort: job.effort,
      topic: job.topic,
      workingDirectory: job.workingDirectory,
      conversationId: job.conversationId,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      elapsedSeconds,
      usage: job.usage,
      progress: job.progress,
      stepCount: job.steps.length,
      lastStep: job.steps.length > 0 ? job.steps[job.steps.length - 1] : null,
      liveText: job.liveText,
      artifactPath: job.artifactPath,
      refused: job.refused,
      failover: job.failover,
      autoResumedCount: job.autoResumedCount,
      error: job.error,
      ...(includeSteps ? { steps: job.steps } : {}),
      ...(includeResult ? { result: job.result } : {}),
    }
  }

  /** Create and register a live job with a linked AbortController. */
  function createJob({
    kind = 'run',
    background = false,
    label,
    prompt,
    sessionId = null,
    model = null,
    modelSource = null,
    effort = null,
    topic = null,
    workingDirectory = null,
    conversationId = null,
    progress = null,
    parentSignal = null,
  }) {
    const id = `job-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
    const ctrl = new AbortController()
    if (parentSignal) {
      if (parentSignal.aborted) ctrl.abort()
      else parentSignal.addEventListener('abort', () => ctrl.abort(), { once: true })
    }

    const job = {
      id,
      kind,
      background: Boolean(background),
      label: label || clip(prompt, 64) || kind,
      promptPreview: clip(prompt, 220),
      status: 'running',
      sessionId,
      model,
      modelSource,
      effort,
      topic,
      workingDirectory,
      conversationId,
      startedAtMs: Date.now(),
      startedAt: new Date().toISOString(),
      endedAtMs: null,
      endedAt: null,
      usage: null,
      progress,
      steps: [],
      liveText: '',
      artifactPath: null,
      refused: false,
      failover: null,
      autoResumedCount: 0,
      error: null,
      result: null,
    }

    jobs.set(id, job)
    controllers.set(id, ctrl)
    pruneOldJobs()
    emit('job:created', toPublicSnapshot(job, { includeSteps: false }))

    return {
      id,
      signal: ctrl.signal,
      handleStreamEvent: (ev) => recordStreamEvent(id, ev),
      updateMeta: (patch) => updateJob(id, patch),
      complete: (result) => finishJob(id, result),
      fail: (err) => failJob(id, err),
    }
  }

  function recordStreamEvent(jobId, ev) {
    const job = jobs.get(jobId)
    if (!job || !ev || typeof ev !== 'object') return

    if (ev.event === 'init') {
      if (ev.conversation_id) job.conversationId = ev.conversation_id
      if (ev.init?.model) job.model = ev.init.model
      job.steps.push({
        ts: new Date().toISOString(),
        index: -1,
        type: 'init',
        state: 'DONE',
        detail: `${job.model || 'agy'} (${ev.init?.permission_mode || 'default'})`,
      })
    } else if (ev.event === 'step_update' && ev.step_update) {
      const su = ev.step_update
      if (su.conversation_id && !job.conversationId) job.conversationId = su.conversation_id
      if (typeof su.text_delta === 'string' && su.text_delta) {
        job.liveText = (job.liveText + su.text_delta).slice(-MAX_LIVE_TEXT_CHARS)
      }
      if (su.usage && typeof su.usage === 'object') {
        job.usage = {
          inputTokens: Number(su.usage.input_tokens ?? 0),
          outputTokens: Number(su.usage.output_tokens ?? 0),
          thinkingTokens: Number(su.usage.thinking_tokens ?? 0),
          cacheReadTokens: Number(su.usage.cache_read_tokens ?? 0),
          totalTokens: Number(su.usage.total_tokens ?? 0),
        }
      }
      const stepObj = {
        ts: new Date().toISOString(),
        index: su.step_index ?? job.steps.length,
        type: su.step_type || 'step',
        state: su.state || 'RUNNING',
        durationSeconds: su.duration_seconds ?? null,
        detail: su.tool_name
          ? `${su.tool_name}${su.tool_summary ? `: ${su.tool_summary}` : ''}`
          : (su.text_delta ? clip(su.text_delta, 90) : ''),
      }
      // Update existing step_index in place if already tracked, else append
      const existingIdx = job.steps.findIndex((s) => s.index === stepObj.index && s.type === stepObj.type)
      if (existingIdx >= 0) {
        job.steps[existingIdx] = {
          ...job.steps[existingIdx],
          ...stepObj,
          detail: stepObj.detail || job.steps[existingIdx].detail,
        }
      } else {
        job.steps.push(stepObj)
        if (job.steps.length > MAX_STEPS_PER_JOB) job.steps.shift()
      }
    } else if (ev.event === 'progress') {
      job.progress = ev.progress
    } else if (ev.event === 'note') {
      job.steps.push({
        ts: new Date().toISOString(),
        index: job.steps.length,
        type: ev.type || 'note',
        state: 'DONE',
        detail: clip(ev.detail || '', 120),
      })
    }

    emit('job:update', toPublicSnapshot(job, { includeSteps: false }))
  }

  function updateJob(jobId, patch) {
    const job = jobs.get(jobId)
    if (!job || !patch) return
    Object.assign(job, patch)
    emit('job:update', toPublicSnapshot(job, { includeSteps: false }))
  }

  function notifyWaiters(jobId, snapshot) {
    const set = completionWaiters.get(jobId)
    if (!set) return
    for (const resolve of set) {
      try { resolve(snapshot) } catch { /* ignore */ }
    }
    completionWaiters.delete(jobId)
  }

  function finishJob(jobId, result) {
    const job = jobs.get(jobId)
    if (!job) return null
    controllers.delete(jobId)
    job.endedAtMs = Date.now()
    job.endedAt = new Date().toISOString()
    job.result = result ?? null
    if (result && typeof result === 'object') {
      if (result.conversationId) job.conversationId = result.conversationId
      if (result.resolvedModel) job.model = result.resolvedModel
      if (result.modelSource) job.modelSource = result.modelSource
      if (result.usage) job.usage = result.usage
      if (result.artifactPath) job.artifactPath = result.artifactPath
      if (result.failover) job.failover = result.failover
      if (result.autoResumedCount) job.autoResumedCount = result.autoResumedCount
      job.refused = Boolean(result.refused || (result.refusedCount > 0))
      if (result.aborted || result.status === 'ABORTED') job.status = 'aborted'
      else if (job.refused) job.status = 'refused'
      else if (result.status === 'ERROR' || (typeof result.exitCode === 'number' && result.exitCode !== 0 && result.exitCode !== 3)) {
        job.status = 'error'
        job.error = result.error || result.stderr || `exit ${result.exitCode}`
      } else {
        job.status = 'done'
      }
      if (!job.liveText && typeof result.response === 'string') {
        job.liveText = result.response.slice(0, MAX_LIVE_TEXT_CHARS)
      }
    } else {
      job.status = 'done'
    }
    const snap = toPublicSnapshot(job, { includeSteps: true, includeResult: false })
    emit('job:done', snap)
    notifyWaiters(jobId, toPublicSnapshot(job, { includeSteps: true, includeResult: true }))
    return snap
  }

  function failJob(jobId, err) {
    const job = jobs.get(jobId)
    if (!job) return null
    controllers.delete(jobId)
    job.endedAtMs = Date.now()
    job.endedAt = new Date().toISOString()
    job.status = 'error'
    job.error = String(err?.message ?? err)
    const snap = toPublicSnapshot(job, { includeSteps: true, includeResult: false })
    emit('job:done', snap)
    notifyWaiters(jobId, snap)
    return snap
  }

  function killJob(jobId) {
    const ctrl = controllers.get(jobId)
    const job = jobs.get(jobId)
    if (!job) return { ok: false, error: `unknown job "${jobId}"` }
    if (!ctrl || job.status !== 'running') {
      return { ok: false, error: `job "${jobId}" is not running (status: ${job.status})` }
    }
    ctrl.abort()
    job.status = 'aborted'
    emit('job:update', toPublicSnapshot(job, { includeSteps: false }))
    return { ok: true, jobId, status: 'aborting' }
  }

  function getJob(jobId, opts = { includeSteps: true, includeResult: true }) {
    const job = jobs.get(jobId)
    return job ? toPublicSnapshot(job, opts) : null
  }

  function listJobs({ status, limit = 30, includeSteps = false } = {}) {
    let arr = [...jobs.values()].sort((a, b) => b.startedAtMs - a.startedAtMs)
    if (status && status !== 'all') {
      arr = arr.filter((j) => j.status === status)
    }
    const activeCount = [...jobs.values()].filter((j) => j.status === 'running').length
    return {
      activeCount,
      total: jobs.size,
      jobs: arr.slice(0, limit).map((j) => toPublicSnapshot(j, { includeSteps, includeResult: false })),
    }
  }

  function waitForJob(jobId, { timeoutMs = 0, signal } = {}) {
    const job = jobs.get(jobId)
    if (!job) return Promise.resolve(null)
    if (job.status !== 'running') {
      return Promise.resolve(toPublicSnapshot(job, { includeSteps: true, includeResult: true }))
    }
    return new Promise((resolve) => {
      let timer = null
      const done = (snap) => {
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        const set = completionWaiters.get(jobId)
        set?.delete(done)
        resolve(snap)
      }
      const onAbort = () => done(toPublicSnapshot(jobs.get(jobId), { includeSteps: true, includeResult: false }))
      if (signal) {
        if (signal.aborted) { onAbort(); return }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      if (timeoutMs > 0) {
        timer = setTimeout(() => done(toPublicSnapshot(jobs.get(jobId), { includeSteps: true, includeResult: false })), timeoutMs)
      }
      if (!completionWaiters.has(jobId)) completionWaiters.set(jobId, new Set())
      completionWaiters.get(jobId).add(done)
    })
  }

  /** Run an async task detached in background and return its jobId immediately. */
  function spawnBackground(meta, runnerFn) {
    const handle = createJob({ ...meta, background: true })
    Promise.resolve()
      .then(() => runnerFn(handle))
      .then((res) => handle.complete(res))
      .catch((err) => handle.fail(err))
    return getJob(handle.id, { includeSteps: false, includeResult: false })
  }

  function subscribe(fn) {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }

  return {
    createJob,
    spawnBackground,
    killJob,
    getJob,
    listJobs,
    waitForJob,
    subscribe,
  }
}
