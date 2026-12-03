import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import * as plugin from '../index.js'
import {
  KNOWN_MODELS,
  applyArtifactSpillover,
  detectAgyRefusal,
  fetchAgyModels,
  fetchAgyUsage,
  listAgyConversations,
  manageAgyMcp,
  parseAgyJsonStdout,
  readAuditLog,
  spawnCollected,
} from '../lib/agy-runner.js'
import {
  applyQuotaFailover,
  createKnowledgeStore,
  pickCrossFamilyCounterpart,
  runWithTimeoutAutoResume,
} from '../lib/autopilot.js'
import { createJobManager } from '../lib/job-manager.js'
import { createModelState, readVolatile } from '../lib/model-state.js'
import {
  applySavedPatch,
  runDualVerifyPipeline,
  runIsolatedWorktreePatch,
  runMapReducePipeline,
} from '../lib/pipelines.js'

const pluginDir = resolve(fileURLToPath(new URL('..', import.meta.url)))

test('Config schemastery schema parses v3 defaults including Auto-Pilot .volatile() refs', () => {
  const parsed = plugin.Config({})
  assert.equal(readVolatile(parsed.modelMode, ''), 'auto')
  assert.equal(readVolatile(parsed.selectedModel, 'x'), '')
  assert.equal(readVolatile(parsed.selectedEffort, ''), 'auto')
  assert.equal(readVolatile(parsed.autoQuotaFallback, false), true)
  assert.equal(readVolatile(parsed.quotaThresholdPct, 0), 12)
  assert.equal(readVolatile(parsed.autoResumeOnTimeout, false), true)
  assert.equal(readVolatile(parsed.maxAutoResumes, 0), 2)
  assert.equal(readVolatile(parsed.skipPermissions, false), true)
  assert.equal(readVolatile(parsed.maxInlineChars, 0), 8000)

  const custom = plugin.Config({
    driverPath: join(tmpdir(), 'agy-driver.ps1'),
    logPath: join(tmpdir(), 'agy-runs.log'),
    modelMode: 'pinned',
    selectedModel: 'gemini-4-neon-xhigh',
  })
  assert.equal(readVolatile(custom.modelMode), 'pinned')
  assert.equal(readVolatile(custom.selectedModel), 'gemini-4-neon-xhigh')
})

test('model-state enforces deterministic 3-layer precedence (session_pinned > global_pinned > preferred > auto)', async () => {
  let stored = {
    modelMode: 'auto',
    selectedModel: '',
    customModel: '',
    selectedEffort: 'auto',
    autoQuotaFallback: true,
    quotaThresholdPct: 12,
    autoResumeOnTimeout: true,
    maxAutoResumes: 2,
    maxInlineChars: 8000,
    skipPermissions: true,
  }
  const settingsFace = {
    get: () => ({ value: { ...stored }, revision: 1 }),
    update: async (patch) => { stored = { ...stored, ...patch } },
  }
  const state = createModelState({
    config: plugin.Config({}),
    getSettingsFace: () => settingsFace,
    defaultLogPath: join(tmpdir(), 'test-agy.log'),
    defaultArtifactDir: join(tmpdir(), 'test-agy-artifacts'),
  })

  let r = state.resolveExecution({ sessionId: 's1', requestedModel: 'gemini-4-neon-low' })
  assert.equal(r.model, 'gemini-4-neon-low')
  assert.equal(r.modelSource, 'dsh_auto')

  await state.setGlobalSelection({ modelMode: 'pinned', selectedModel: 'claude-opus-5-5-high', selectedEffort: 'xhigh' })
  r = state.resolveExecution({ sessionId: 's1', requestedModel: 'gemini-4-neon-low', requestedEffort: 'low' })
  assert.equal(r.model, 'claude-opus-5-5-high')
  assert.equal(r.modelSource, 'global_pinned')
  assert.equal(r.effort, 'xhigh')

  state.setSessionSelection('s1', { modelMode: 'pinned', selectedModel: 'gemini-4-carbon-high', selectedEffort: 'medium' })
  assert.equal(state.resolveExecution({ sessionId: 's1', requestedModel: 'gemini-4-neon-low' }).model, 'gemini-4-carbon-high')
  assert.equal(state.resolveExecution({ sessionId: 's2', requestedModel: 'gemini-4-neon-low' }).model, 'claude-opus-5-5-high')

  state.clearSessionSelection('s1')
  assert.equal(state.resolveExecution({ sessionId: 's1' }).model, 'claude-opus-5-5-high')

  await state.setGlobalSelection({ modelMode: 'pinned', selectedModel: 'gemini-5-future-ultra' })
  assert.equal(stored.customModel, 'gemini-5-future-ultra')
  assert.match(state.buildRoutingPrompt('s1', { activeJobCount: 2 }), /PINNED \(global\) to "gemini-5-future-ultra"/)
  assert.match(state.buildRoutingPrompt('s1', { activeJobCount: 2 }), /live-jobs=2/)
})

test('Auto-Pilot: quota failover, timeout auto-resume, Sticky Cache, and Artifact Knowledge Index', async () => {
  const lowGeminiUsage = async () => ({
    ok: true,
    groups: [
      { key: 'gemini', fiveHourPercent: 5, weeklyPercent: 80 },
      { key: 'claude', fiveHourPercent: 95, weeklyPercent: 100 },
    ],
  })
  const fo = await applyQuotaFailover({
    model: 'gemini-4-neon-xhigh',
    modelSource: 'dsh_auto',
    enabled: true,
    thresholdPercent: 12,
    usageFetcher: lowGeminiUsage,
  })
  assert.equal(fo.model, 'claude-opus-5-5-high')
  assert.equal(fo.modelSource, 'quota_failover')
  assert.ok(fo.failover)

  // Pinned model is never overridden by quota failover
  const pinnedStay = await applyQuotaFailover({
    model: 'gemini-4-neon-xhigh',
    modelSource: 'global_pinned',
    enabled: true,
    thresholdPercent: 12,
    usageFetcher: lowGeminiUsage,
  })
  assert.equal(pinnedStay.model, 'gemini-4-neon-xhigh')
  assert.equal(pinnedStay.failover, null)

  assert.equal(pickCrossFamilyCounterpart('gemini-4-neon-xhigh'), 'claude-opus-5-5-high')
  assert.equal(pickCrossFamilyCounterpart('claude-opus-5-5-high'), 'gemini-4-neon-xhigh')

  // Timeout auto-resume stitches partial outputs across resumes
  const calls = []
  const stitched = await runWithTimeoutAutoResume(async ({ attempt, conversationIdOverride }) => {
    calls.push({ attempt, conversationIdOverride })
    if (attempt === 0) {
      return {
        status: 'ERROR',
        finishedReason: 'print_timeout',
        exitCode: 3,
        conversationId: 'conv-resume-1',
        response: 'PART 1',
        durationSeconds: 30,
        usage: { inputTokens: 1000, outputTokens: 200, thinkingTokens: 50, cacheReadTokens: 0, totalTokens: 1200 },
      }
    }
    return {
      status: 'SUCCESS',
      finishedReason: null,
      exitCode: 0,
      conversationId: 'conv-resume-1',
      response: 'PART 2',
      durationSeconds: 12,
      usage: { inputTokens: 1200, outputTokens: 150, thinkingTokens: 20, cacheReadTokens: 1000, totalTokens: 1350 },
    }
  }, { maxResumes: 2, enabled: true })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].conversationIdOverride, 'conv-resume-1')
  assert.equal(stitched.autoResumedCount, 1)
  assert.equal(stitched.response, 'PART 1\n\nPART 2')
  assert.equal(stitched.usage.totalTokens, 2550)
  assert.equal(stitched.usage.cacheReadTokens, 1000)

  // Sticky Cache + Artifact Index persistence
  const tmpDir = mkdtempSync(join(tmpdir(), 'agy-knowledge-test-'))
  const sampleWorkspace = join(tmpDir, 'sample-repo')
  try {
    const store = createKnowledgeStore({ getArtifactDir: () => tmpDir })
    store.recordSticky({
      workingDirectory: sampleWorkspace,
      topic: 'Auth Audit',
      conversationId: 'conv-sticky-99',
      model: 'gemini-4-neon-high',
      usage: { totalTokens: 50000, cacheReadTokens: 25000 },
    })
    const hit = store.lookupSticky(`${sampleWorkspace}/`, 'auth audit')
    assert.equal(hit.conversationId, 'conv-sticky-99')
    assert.equal(hit.turns, 1)

    store.recordArtifact({
      path: join(tmpDir, 'report.md'),
      workingDirectory: sampleWorkspace,
      topic: 'Auth Audit',
      label: 'run',
      model: 'gemini-4-neon-high',
      conversationId: 'conv-sticky-99',
      chars: 12000,
      preview: 'Session token verification and middleware flow analysis',
    })
    const found = store.searchArtifacts({ query: 'middleware flow' })
    assert.equal(found.length, 1)
    assert.equal(found[0].topic, 'auth-audit')
    assert.equal(store.deleteSticky({ workingDirectory: sampleWorkspace, topic: 'auth-audit' }), true)
    assert.equal(store.lookupSticky(sampleWorkspace, 'auth-audit'), null)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Live Job Manager tracks stream-json events, pub/sub, kill, and background wait', async () => {
  const jm = createJobManager()
  const events = []
  const unsub = jm.subscribe((ev, data) => events.push({ ev, id: data.id, status: data.status }))

  const bg = jm.spawnBackground(
    { kind: 'spawn', label: 'bg task', prompt: 'hello' },
    async (handle) => {
      handle.handleStreamEvent({ event: 'init', conversation_id: 'conv-live-1', init: { model: 'gemini-4-neon-low', permission_mode: 'always-proceed' } })
      handle.handleStreamEvent({ event: 'step_update', step_update: { step_index: 2, step_type: 'agent_response', state: 'DONE', text_delta: 'DONE_TEXT', usage: { total_tokens: 1234, cache_read_tokens: 500 } } })
      return { status: 'SUCCESS', conversationId: 'conv-live-1', response: 'DONE_TEXT', usage: { totalTokens: 1234, cacheReadTokens: 500 } }
    },
  )
  assert.ok(bg.id.startsWith('job-'))

  const done = await jm.waitForJob(bg.id, { timeoutMs: 2000 })
  assert.equal(done.status, 'done')
  assert.equal(done.conversationId, 'conv-live-1')
  assert.equal(done.liveText, 'DONE_TEXT')
  assert.ok(events.some((e) => e.ev === 'job:created'))
  assert.ok(events.some((e) => e.ev === 'job:done'))
  unsub()
})

test('Pipelines: Map-Reduce Swarm and Cross-Family Dual-Model Verification', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'agy-pipe-test-'))
  try {
    const store = createKnowledgeStore({ getArtifactDir: () => tmpDir })
    const jm = createJobManager()
    const job = jm.createJob({ kind: 'map_reduce', label: 'mr test', prompt: 'scan' })

    const seen = []
    const mockRunner = async ({ prompt, model }) => {
      seen.push({ model, prompt })
      if (prompt.includes('## Map Phase Outputs')) {
        return { status: 'SUCCESS', conversationId: 'conv-red', resolvedModel: model, response: 'SYNTHESIS_OK', durationSeconds: 1.1, usage: { totalTokens: 500, cacheReadTokens: 0 } }
      }
      return { status: 'SUCCESS', conversationId: `conv-${seen.length}`, resolvedModel: model, response: `MAP_OUT:${prompt}`, durationSeconds: 0.4, usage: { totalTokens: 200, cacheReadTokens: 0 } }
    }

    const mr = await runMapReducePipeline({
      items: ['a.js', 'b.js', 'c.js', 'd.js'],
      mapPromptTemplate: 'Inspect {{index}}: {{item}}',
      reducePrompt: 'Combine all findings.',
      concurrency: 2,
      mapModel: 'gemini-4-neon-low',
      mapModelSource: 'dsh_auto',
      reduceModel: 'gemini-4-neon-xhigh',
      reduceModelSource: 'dsh_auto',
      autoQuotaFallback: false,
      artifactDir: tmpDir,
      jobHandle: job,
      knowledgeStore: store,
      runner: mockRunner,
    })
    assert.equal(mr.itemCount, 4)
    assert.equal(mr.succeededCount, 4)
    assert.equal(mr.synthesis, 'SYNTHESIS_OK')
    assert.equal(mr.totalTokens, 1300)

    // Cross-family verification
    const verifyCalls = []
    const vr = await runDualVerifyPipeline({
      prompt: 'Document src/parser.ts state transitions',
      builderModel: 'gemini-4-neon-xhigh',
      artifactDir: tmpDir,
      knowledgeStore: store,
      runner: async ({ model }) => {
        verifyCalls.push(model)
        if (verifyCalls.length === 1) {
          return { status: 'SUCCESS', conversationId: 'conv-b', resolvedModel: model, response: 'Builder findings', durationSeconds: 2, usage: { totalTokens: 1000, cacheReadTokens: 0 } }
        }
        return { status: 'SUCCESS', conversationId: 'conv-a', resolvedModel: model, response: 'Checked all lines.\nVERDICT: PASS', durationSeconds: 1.5, usage: { totalTokens: 800, cacheReadTokens: 0 } }
      },
    })
    assert.deepEqual(verifyCalls, ['gemini-4-neon-xhigh', 'claude-opus-5-5-high'])
    assert.equal(vr.verdict, 'PASS')
    assert.equal(vr.totalTokens, 1800)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Git Worktree Sandbox isolates edits, runs verification, builds DiffResultView data, and applies cleanly', async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'agy-wt-repo-'))
  const artDir = mkdtempSync(join(tmpdir(), 'agy-wt-art-'))
  try {
    await spawnCollected('git', ['init'], { cwd: repoDir })
    await spawnCollected('git', ['config', 'user.email', 'test@local'], { cwd: repoDir })
    await spawnCollected('git', ['config', 'user.name', 'Test'], { cwd: repoDir })
    writeFileSync(join(repoDir, 'hello.txt'), 'line1\n', 'utf8')
    await spawnCollected('git', ['add', '.'], { cwd: repoDir })
    await spawnCollected('git', ['commit', '-m', 'init'], { cwd: repoDir })

    const res = await runIsolatedWorktreePatch({
      prompt: 'Edit hello.txt and create new.txt',
      model: 'gemini-4-neon-high',
      workingDirectory: repoDir,
      verifyCommand: 'node -e "process.exit(0)"',
      autoApply: false,
      artifactDir: artDir,
      runner: async ({ workingDirectory }) => {
        writeFileSync(join(workingDirectory, 'hello.txt'), 'line1\nline2-from-worktree\n', 'utf8')
        writeFileSync(join(workingDirectory, 'new.txt'), 'brand new file\n', 'utf8')
        return { status: 'SUCCESS', conversationId: 'conv-wt', resolvedModel: 'gemini-4-neon-high', response: 'Applied edits', durationSeconds: 1, usage: { totalTokens: 500, cacheReadTokens: 0 } }
      },
    })

    // Main repo remains untouched in preview mode
    assert.equal(readFileSync(join(repoDir, 'hello.txt'), 'utf8'), 'line1\n')
    assert.equal(existsSync(join(repoDir, 'new.txt')), false)

    // Verification passed, diff & patch captured
    assert.equal(res.status, 'SUCCESS')
    assert.equal(res.verification.passed, true)
    assert.equal(res.changedFileCount, 2)
    assert.equal(res.diffs.length, 2)
    assert.ok(res.patchPath && existsSync(res.patchPath))

    // Apply saved patch cleanly to main repo (normalize CRLF for Windows core.autocrlf)
    const applied = await applySavedPatch({ patchPath: res.patchPath, workingDirectory: repoDir })
    assert.equal(applied.applied, true)
    assert.equal(readFileSync(join(repoDir, 'hello.txt'), 'utf8').replace(/\r\n/g, '\n'), 'line1\nline2-from-worktree\n')
    assert.equal(readFileSync(join(repoDir, 'new.txt'), 'utf8').replace(/\r\n/g, '\n'), 'brand new file\n')
  } finally {
    rmSync(repoDir, { recursive: true, force: true })
    rmSync(artDir, { recursive: true, force: true })
  }
})

test('agy-runner parsing (json + stream-json), decline detection, and spillover', () => {
  const fromStream = parseAgyJsonStdout('{"event":"init","conversation_id":"abc"}\n{"event":"result","result":{"status":"SUCCESS","conversation_id":"abc","response":"ok"}}\n')
  assert.equal(fromStream.conversation_id, 'abc')
  assert.equal(fromStream.status, 'SUCCESS')

  assert.equal(detectAgyRefusal({ status: 'SUCCESS', response: '' }), true)
  assert.equal(detectAgyRefusal({ status: 'SUCCESS', response: 'Request blocked by content filters. Try rephrasing your prompt.' }), true)
  const longAnalysis = 'Detailed static analysis report:\n' + 'x'.repeat(600) + '\nI cannot determine whether this branch is reachable statically.'
  assert.equal(detectAgyRefusal({ status: 'SUCCESS', response: longAnalysis }), false)

  const tempDir = mkdtempSync(join(tmpdir(), 'agy-spill-test-'))
  try {
    const huge = 'HEADER\n' + 'A'.repeat(2000) + '\nFOOTER'
    const spilled = applyArtifactSpillover({ response: huge, maxInlineChars: 600, artifactDir: tempDir, conversationId: 'conv-1234', label: 'unit' })
    assert.equal(spilled.truncated, true)
    assert.equal(readFileSync(spilled.artifactPath, 'utf8'), huge)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('live agy CLI discovery: models, quota, newest-first conversations, and mcp list', async () => {
  const modelsRes = await fetchAgyModels({ forceRefresh: true })
  assert.equal(modelsRes.source, 'live')
  assert.ok(modelsRes.models.length >= 10)

  const usageRes = await fetchAgyUsage({ forceRefresh: true })
  assert.equal(usageRes.ok, true)
  assert.ok(usageRes.groups.some((g) => g.key === 'gemini'))
  assert.ok(usageRes.groups.some((g) => g.key === 'claude'))

  const convs = await listAgyConversations({ limit: 5, sort: 'age' })
  assert.equal(convs.exitCode, 0)
  if (convs.conversations.length >= 2) {
    assert.ok(convs.conversations[0].modified >= convs.conversations[1].modified)
  }

  const mcp = await manageAgyMcp({ action: 'list' })
  assert.equal(mcp.exitCode, 0)
})

test('full plugin v3 apply() registers all 14 tools, DiffResultView card, HTTP + SSE routes', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'agy-plugin-apply-'))
  const sampleLog = join(tmpDir, 'agy-runs.log')
  writeFileSync(sampleLog, '{"ts":"2026-01-01T00:00:00Z","status":"SUCCESS","total_tokens":100}\n', 'utf8')

  try {
    const registeredTools = new Map()
    const promptSections = []
    const terminalWrites = []
    let registeredRoute = null
    let allowConnection = true

    const mockSettings = {
      value: { modelMode: 'auto', selectedModel: '', customModel: '', selectedEffort: 'auto' },
      revision: 1,
    }

    const mockCtx = {
      fiber: { id: 'fiber-v3' },
      loader: {
        entries: () => [{ options: { id: 'agy-orchestrator', name: '@local/dsh-agy-orchestrator' }, fiber: mockCtx.fiber, disabled: false }],
      },
      tools: {
        register: (def) => { registeredTools.set(def.name, def); return () => registeredTools.delete(def.name) },
      },
      terminals: {
        spawn: async (_agent, opts) => ({ sessionId: 'term-1', type: opts.type }),
        startSend: (_agent, sid, payload) => { terminalWrites.push({ sid, payload }) },
      },
      systemPrompt: {
        section: (sec) => { promptSections.push(sec); return () => {} },
      },
      sessions: {
        get: (id) => id === 'chat-42' ? { header: { cwd: tmpDir } } : undefined,
      },
      get(key) { return this[key] },
      effect(fn) { return fn() },
      settings: {
        describe: () => [{ ns: 'agy-orchestrator', value: { ...mockSettings.value }, revision: mockSettings.revision }],
        update: async (_ns, patch) => {
          mockSettings.value = { ...mockSettings.value, ...patch }
          mockSettings.revision += 1
        },
      },
      connection: {
        admit: () => allowConnection ? {} : { rejection: { status: 403 } },
      },
      webServer: {
        register: (route) => { registeredRoute = route; return () => { registeredRoute = null } },
      },
      inject(deps, cb) {
        if (deps.includes('connection.authentication')) return
        cb(this)
      },
    }

    plugin.apply(mockCtx, plugin.Config({ logPath: sampleLog, artifactDir: join(tmpDir, 'artifacts') }))

    const expectedTools = [
      'agy_run', 'agy_spawn', 'agy_jobs', 'agy_map_reduce', 'agy_verify', 'agy_patch', 'agy_artifacts',
      'agy_batch', 'agy_open', 'agy_model', 'agy_quota', 'agy_conversations', 'agy_status', 'agy_mcp',
    ]
    for (const t of expectedTools) {
      assert.ok(registeredTools.has(t), `missing v3 tool ${t}`)
    }

    // Verify agy_patch presenter returns native DSH DiffResultView card when diffs exist
    const patchTool = registeredTools.get('agy_patch')
    const diffView = patchTool.presentResult(
      { action: 'run', prompt: 'fix bug' },
      {
        isError: false,
        content: [],
        meta: {
          changedFileCount: 1,
          applied: false,
          verification: { passed: true, command: 'npm test' },
          diffs: [{ path: 'a.js', oldText: 'old', newText: 'new' }],
        },
      },
    )
    assert.equal(diffView.card, 'diff')
    assert.equal(diffView.diffs.length, 1)

    // Exercise HTTP POST endpoints + SSE GET /stream
    const invokeRoute = async (method, path, body) => {
      const req = new EventEmitter()
      req.method = method
      req.url = path
      let statusCode = 0
      let headers = {}
      let responseBody = ''
      const res = new EventEmitter()
      res.writeHead = (code, h) => { statusCode = code; headers = h || {} }
      res.write = (chunk) => { responseBody += chunk ?? '' }
      res.end = (chunk) => { responseBody += chunk ?? '' }
      const p = registeredRoute.handler(req, res)
      if (method === 'GET') {
        req.emit('close')
        await p
        return { statusCode, headers, raw: responseBody }
      }
      if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'))
      req.emit('end')
      await p
      return { statusCode, headers, json: JSON.parse(responseBody) }
    }

    const sse = await invokeRoute('GET', '/agy-orchestrator/api/stream')
    assert.equal(sse.statusCode, 200)
    assert.match(sse.headers['Content-Type'], /text\/event-stream/)
    assert.match(sse.raw, /event: snapshot/)

    const jobsRes = await invokeRoute('POST', '/agy-orchestrator/api/jobs', {})
    assert.equal(jobsRes.statusCode, 200)
    assert.equal(jobsRes.json.ok, true)

    const stickyRes = await invokeRoute('POST', '/agy-orchestrator/api/sticky.list', {})
    assert.equal(stickyRes.statusCode, 200)
    assert.equal(stickyRes.json.ok, true)

    const artRes = await invokeRoute('POST', '/agy-orchestrator/api/artifacts.search', { query: '' })
    assert.equal(artRes.statusCode, 200)
    assert.equal(artRes.json.ok, true)

    allowConnection = false
    const denied = await invokeRoute('POST', '/agy-orchestrator/api/state', {})
    assert.equal(denied.statusCode, 403)

    const audit = readAuditLog(sampleLog, 5)
    assert.equal(audit.total, 1)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('client.js v3 registers both Header Capsule and Better Sidebar "Agy Live" Mission Control tab', async () => {
  const clientCode = readFileSync(join(pluginDir, 'client.js'), 'utf8')
  let loadedModule = null
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { loadedModule = entry } } },
    URL,
  }
  vm.runInNewContext(clientCode, sandbox)
  assert.equal(loadedModule.id, '@local/dsh-agy-orchestrator')

  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
  }
  const mod = loadedModule.factory((id) => {
    if (id === 'react') return fakeReact
    throw new Error(`unexpected require(${id})`)
  })

  const registeredSlots = []
  const registeredTabs = []
  const openedTabs = []
  const mockClientCtx = {
    effect(fn) { return fn() },
    slots: {
      inject(_name, fn) { return fn() },
      register(meta, Component) { registeredSlots.push({ meta, Component }); return () => {} },
    },
    betterSidebar: {
      registerTab(desc) { registeredTabs.push(desc); return () => {} },
      openTab(seed, scope) { openedTabs.push({ seed, scope }) },
    },
    inject(deps, cb) {
      if (deps.includes('betterSidebar')) cb(this)
    },
  }

  mod.apply(mockClientCtx)

  assert.equal(registeredSlots.length, 1)
  assert.equal(registeredSlots[0].meta.name, 'conversation.session.header.utilities')

  assert.equal(registeredTabs.length, 1)
  assert.equal(registeredTabs[0].id, 'agy-mission-control')
  assert.equal(registeredTabs[0].title, 'Agy Live')

  // Render smoke tests for both Header Capsule and Mission Control tab
  const slotProps = registeredSlots[0].meta.inject('sess-99')
  assert.equal(slotProps.hasMissionControl(), true)
  slotProps.openMissionControl('sess-99')
  assert.equal(openedTabs.length, 1)
  assert.equal(openedTabs[0].seed.type, 'agy-mission-control')

  const headerTree = registeredSlots[0].Component(slotProps)
  assert.equal(headerTree.props.className, 'agy-wrap')

  // Verify open popover collapses all 20 KNOWN_MODELS into 6 compact family rows (+ 1 Auto row = 7)
  let openIdx = 0
  const openStates = [
    { activeCount: 0, jobs: [] },
    true,
    {
      effective: { scope: 'global', modelMode: 'pinned', selectedModel: 'gemini-4-neon-xhigh', selectedEffort: 'auto' },
      global: { modelMode: 'pinned', effectiveModel: 'gemini-4-neon-xhigh', selectedEffort: 'auto', autoQuotaFallback: true, autoResumeOnTimeout: true },
      models: KNOWN_MODELS,
      quota: { ok: true, groups: [] },
    },
    'global', '', -1, false, '', { top: 44, right: 16 },
  ]
  const openReact = {
    Fragment: Symbol('F'),
    createElement: (t, p, ...c) => (typeof t === 'function' ? t({ ...(p || {}), children: c }) : { t, p, c }),
    useState: (init) => [openIdx < openStates.length ? openStates[openIdx++] : (typeof init === 'function' ? init() : init), () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
  }
  const openMod = loadedModule.factory(() => openReact)
  let openSlot
  openMod.apply({
    effect: (fn) => fn(),
    slots: { inject: (_n, fn) => fn(), register: (m, C) => { openSlot = { m, C }; return () => {} } },
    inject: () => {},
  })
  const popJson = JSON.stringify(openSlot.C(openSlot.m.inject('sess-99')))
  const modelRows = (popJson.match(/agy-model-row/g) || []).length
  const variantBtns = (popJson.match(/agy-variant-btn/g) || []).length
  assert.equal(modelRows, 7, `expected 1 Auto + 6 family rows, got ${modelRows}`)
  assert.ok(variantBtns >= 18, `expected inline variant pills for all model tiers, got ${variantBtns}`)

  const mcTree = registeredTabs[0].component({ onOpenFile: () => {} })
  assert.equal(mcTree.props.className, 'agy-mc')

  // UI craft guards: zero uppercase tracked headers, zero emojis, strict transform-only progress bars
  assert.equal(/text-transform\s*:\s*uppercase/i.test(clientCode), false, 'no uppercase tracked labels')
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(clientCode), false, 'no emoji icons in UI')
  assert.equal(/transition:\s*width/i.test(clientCode), false, 'animate scaleX, never width')
})
