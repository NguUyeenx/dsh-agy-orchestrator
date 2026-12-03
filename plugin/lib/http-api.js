// Fenced Host HTTP + Live SSE API for DSH Desktop Header Picker & Mission Control Sidebar Tab.
// Route prefix: /agy-orchestrator/api/<method>
//   GET  /agy-orchestrator/api/stream           -> live SSE feed of job snapshots/step_updates
//   POST /agy-orchestrator/api/state            -> model config, live models, quota, activeJobCount
//   POST /agy-orchestrator/api/set              -> update global Settings (.volatile) or per-session override
//   POST /agy-orchestrator/api/refresh          -> force-refresh live models & quota
//   POST /agy-orchestrator/api/jobs             -> list live/recent jobs or fetch one job with full steps
//   POST /agy-orchestrator/api/job.kill         -> kill a running job + full process tree
//   POST /agy-orchestrator/api/job.steer        -> steer/follow-up on a job's conversationId
//   POST /agy-orchestrator/api/sticky.list      -> list Sticky Workspace Cache threads
//   POST /agy-orchestrator/api/sticky.clear     -> remove a sticky thread mapping
//   POST /agy-orchestrator/api/sticky.compact   -> run `agy conversations compact` on a thread
//   POST /agy-orchestrator/api/artifacts.search -> search `.agy-artifacts/index.json`
import { EFFORT_LEVELS, compactAgyConversation, fetchAgyModels, fetchAgyUsage } from './agy-runner.js'
import { MODEL_MODES } from './model-state.js'

const MAX_BODY_BYTES = 64 * 1024

function writeJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0
    const chunks = []
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) { resolve({}); return }
      try { resolve(JSON.parse(raw)) }
      catch { reject(new Error('invalid JSON body')) }
    })
    req.on('error', reject)
  })
}

export function registerAgyHttpApi(ctx, { modelState, jobManager, knowledgeStore, steerJob }) {
  const admitted = (verdict) => !(verdict !== null && typeof verdict === 'object' && 'rejection' in verdict)

  let admitThroughProvider
  try {
    ctx.inject(['connection.authentication'], (providerCtx) => {
      const connection = providerCtx.connection
      if (typeof connection?.admit === 'function') {
        admitThroughProvider = (req) => admitted(connection.admit.call(connection, req))
      }
    })
  } catch {
    // Optional nested service on newer DSH builds
  }

  const fence = (req) => {
    const connection = ctx.connection
    if (typeof connection?.requestRejection === 'function') {
      return connection.requestRejection.call(connection, req) === undefined
    }
    if (admitThroughProvider) return admitThroughProvider(req)
    if (typeof connection?.admit === 'function') {
      return admitted(connection.admit.call(connection, req))
    }
    return false
  }

  async function buildStatePayload({ sessionId, refresh = false } = {}) {
    const [modelsRes, quotaRes] = await Promise.all([
      fetchAgyModels({ forceRefresh: Boolean(refresh) }),
      fetchAgyUsage({ forceRefresh: Boolean(refresh) }),
    ])
    const effective = modelState.getEffectiveConfig(sessionId)
    const jobsSummary = jobManager.listJobs({ limit: 15, includeSteps: false })
    return {
      effective,
      global: effective.global,
      sessionOverride: effective.sessionOverride,
      models: modelsRes.models,
      modelsSource: modelsRes.source,
      quota: quotaRes,
      modes: MODEL_MODES,
      effortLevels: EFFORT_LEVELS,
      activeJobCount: jobsSummary.activeCount,
    }
  }

  const handlers = {
    async state(body) {
      const sessionId = typeof body?.sessionId === 'string' && body.sessionId ? body.sessionId : undefined
      return buildStatePayload({ sessionId, refresh: Boolean(body?.refresh) })
    },

    async set(body) {
      const scope = body?.scope === 'session' ? 'session' : 'global'
      const sessionId = typeof body?.sessionId === 'string' && body.sessionId ? body.sessionId : undefined

      if (body?.clearSession === true && sessionId) {
        modelState.clearSessionSelection(sessionId)
        return {
          updated: 'session_cleared',
          ...(await buildStatePayload({ sessionId, refresh: false })),
        }
      }

      if (scope === 'session' && sessionId) {
        modelState.setSessionSelection(sessionId, {
          modelMode: body?.modelMode,
          selectedModel: body?.selectedModel,
          selectedEffort: body?.selectedEffort,
        })
        return {
          updated: 'session',
          ...(await buildStatePayload({ sessionId, refresh: false })),
        }
      }

      const saved = await modelState.setGlobalSelection({
        modelMode: body?.modelMode,
        selectedModel: body?.selectedModel,
        customModel: body?.customModel,
        selectedEffort: body?.selectedEffort,
        autoQuotaFallback: body?.autoQuotaFallback,
        autoResumeOnTimeout: body?.autoResumeOnTimeout,
      })
      return {
        updated: 'global',
        persisted: saved.persisted,
        ...(saved.persistError ? { persistError: saved.persistError } : {}),
        ...(await buildStatePayload({ sessionId, refresh: false })),
      }
    },

    async refresh(body) {
      const sessionId = typeof body?.sessionId === 'string' && body.sessionId ? body.sessionId : undefined
      return buildStatePayload({ sessionId, refresh: true })
    },

    async jobs(body) {
      if (body?.jobId) {
        const job = jobManager.getJob(String(body.jobId), { includeSteps: true, includeResult: Boolean(body.includeResult) })
        return { job }
      }
      return jobManager.listJobs({
        status: body?.status || 'all',
        limit: Number(body?.limit) || 30,
        includeSteps: Boolean(body?.includeSteps),
      })
    },

    async 'job.kill'(body) {
      if (!body?.jobId) throw new Error('jobId is required')
      return jobManager.killJob(String(body.jobId))
    },

    async 'job.steer'(body) {
      if (!body?.jobId || !body?.message) throw new Error('jobId and message are required')
      if (typeof steerJob !== 'function') throw new Error('steer is unavailable')
      return steerJob({
        jobId: String(body.jobId),
        message: String(body.message),
        abortCurrent: body.abortCurrent !== false,
      })
    },

    async 'sticky.list'(body) {
      return { threads: knowledgeStore.listSticky(body?.workingDirectory) }
    },

    async 'sticky.clear'(body) {
      const removed = knowledgeStore.deleteSticky({
        key: body?.key,
        workingDirectory: body?.workingDirectory,
        topic: body?.topic,
      })
      return { removed, threads: knowledgeStore.listSticky(body?.workingDirectory) }
    },

    async 'sticky.compact'(body) {
      if (!body?.conversationId) throw new Error('conversationId is required')
      return compactAgyConversation(String(body.conversationId))
    },

    async 'artifacts.search'(body) {
      return {
        artifacts: knowledgeStore.searchArtifacts({
          query: body?.query,
          workingDirectory: body?.workingDirectory,
          topic: body?.topic,
          limit: Number(body?.limit) || 25,
        }),
      }
    },
  }

  function handleSseStream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    const send = (event, data) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      } catch {
        // Socket closed
      }
    }
    send('snapshot', jobManager.listJobs({ limit: 30, includeSteps: true }))
    const unsubscribe = jobManager.subscribe((eventName, payload) => {
      send(eventName, payload)
    })
    const ping = setInterval(() => {
      try { res.write(': ping\n\n') } catch { /* ignore */ }
    }, 25_000)
    const cleanup = () => {
      clearInterval(ping)
      unsubscribe()
    }
    req.once('close', cleanup)
    res.once('close', cleanup)
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/agy-orchestrator/api',
    handler: async (req, res) => {
      if (!fence(req)) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const method = pathname.startsWith('/agy-orchestrator/api/')
        ? pathname.slice('/agy-orchestrator/api/'.length)
        : ''

      if (req.method === 'GET' && method === 'stream') {
        handleSseStream(req, res)
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } })
        return
      }
      if (!method || method.includes('/') || !Object.hasOwn(handlers, method)) {
        writeJson(res, 404, { ok: false, error: { code: 'not-found', message: `unknown method "${method}"` } })
        return
      }
      try {
        const body = await readJsonBody(req)
        const data = await handlers[method](body)
        writeJson(res, 200, { ok: true, data })
      } catch (err) {
        writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: String(err?.message ?? err) } })
      }
    },
  }), 'dsh-agy-orchestrator: http + sse api')
}
