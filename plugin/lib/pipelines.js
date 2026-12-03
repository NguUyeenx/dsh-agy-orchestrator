// High-leverage orchestration pipelines for @local/dsh-agy-orchestrator v3.0:
//   1. runMapReducePipeline      — bounded parallel Map worker pool + high-tier Reduce synthesis
//   2. runDualVerifyPipeline     — cross-family Builder x Adversarial Auditor (Gemini <-> Claude)
//   3. runIsolatedWorktreePatch  — isolated git worktree code-edit + verification + native DiffResultView data
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

import {
  applyArtifactSpillover,
  runAgyHeadless,
  spawnCollected,
} from './agy-runner.js'
import {
  applyQuotaFailover,
  pickCrossFamilyCounterpart,
} from './autopilot.js'

const MAX_DIFF_FILES_CARD = 12
const MAX_DIFF_FILE_BYTES = 120_000

/**
 * Fan-out Map-Reduce Swarm:
 *   - Map phase: runs up to `concurrency` parallel agy workers over `items[]` (default fast/low tier unless pinned).
 *   - Reduce phase (optional): synthesizes all map results in one high-tier agy turn.
 */
export async function runMapReducePipeline({
  items,
  mapPromptTemplate,
  reducePrompt,
  concurrency = 4,
  mapModel,
  mapModelSource,
  reduceModel,
  reduceModelSource,
  effort,
  workingDirectory,
  addDirs,
  jsonSchema,
  schemaPreset,
  timeout = '0s',
  skipPermissions = true,
  maxInlineChars = 8000,
  artifactDir,
  logPath,
  autoQuotaFallback = true,
  quotaThresholdPercent = 12,
  signal,
  jobHandle,
  knowledgeStore,
  topic,
  runner = runAgyHeadless,
}) {
  const startedAt = Date.now()
  const list = Array.isArray(items) ? items : []
  const poolSize = Math.max(1, Math.min(8, Number(concurrency) || 4))

  const safeMapModel = await applyQuotaFailover({
    model: mapModel,
    modelSource: mapModelSource,
    enabled: autoQuotaFallback,
    thresholdPercent: quotaThresholdPercent,
    signal,
  })

  jobHandle?.updateMeta({
    model: safeMapModel.model,
    modelSource: safeMapModel.modelSource,
    progress: { phase: 'map', completed: 0, total: list.length },
    ...(safeMapModel.failover ? { failover: safeMapModel.failover } : {}),
  })

  const mapResults = new Array(list.length)
  let nextIdx = 0
  let completed = 0

  async function workerLoop() {
    while (true) {
      if (signal?.aborted) return
      const idx = nextIdx++
      if (idx >= list.length) return
      const item = String(list[idx])
      const prompt = mapPromptTemplate
        .replace(/\{\{item\}\}/g, item)
        .replace(/\{\{index\}\}/g, String(idx + 1))

      jobHandle?.handleStreamEvent({
        event: 'note',
        type: 'map_start',
        detail: `[${idx + 1}/${list.length}] ${item}`,
      })

      const res = await runner({
        prompt,
        model: safeMapModel.model,
        modelSource: safeMapModel.modelSource,
        effort,
        addDirs,
        timeout,
        workingDirectory,
        skipPermissions,
        maxInlineChars: 0, // keep full map output for reduce step; spill combined summary later
        artifactDir,
        logPath,
        writeLastResult: false,
        signal,
      })

      mapResults[idx] = {
        index: idx,
        item,
        status: res.status,
        refused: Boolean(res.refused),
        conversationId: res.conversationId,
        durationSeconds: res.durationSeconds,
        usage: res.usage,
        response: res.response,
        ...(res.error ? { error: res.error } : {}),
      }

      completed += 1
      jobHandle?.handleStreamEvent({
        event: 'progress',
        progress: { phase: 'map', completed, total: list.length },
      })
    }
  }

  await Promise.all(Array.from({ length: Math.min(poolSize, Math.max(1, list.length)) }, () => workerLoop()))

  let totalTokens = 0
  let cacheReadTokens = 0
  let refusedCount = 0
  let failedCount = 0
  for (const r of mapResults) {
    if (!r) continue
    if (r.usage) {
      totalTokens += r.usage.totalTokens || 0
      cacheReadTokens += r.usage.cacheReadTokens || 0
    }
    if (r.refused) refusedCount += 1
    if (r.status === 'ERROR' || r.status === 'ABORTED') failedCount += 1
  }

  let synthesis = null
  let reduceRes = null
  let effectiveReduceModel = null

  if (reducePrompt && !signal?.aborted) {
    const safeReduce = await applyQuotaFailover({
      model: reduceModel,
      modelSource: reduceModelSource,
      enabled: autoQuotaFallback,
      thresholdPercent: quotaThresholdPercent,
      signal,
    })
    effectiveReduceModel = safeReduce.model
    jobHandle?.handleStreamEvent({
      event: 'progress',
      progress: { phase: 'reduce', completed: list.length, total: list.length },
    })
    jobHandle?.handleStreamEvent({
      event: 'note',
      type: 'reduce_start',
      detail: `Synthesizing ${list.length} map results with ${safeReduce.model || 'agy-default'}`,
    })

    const mapDigest = mapResults
      .filter(Boolean)
      .map((r) => `### [${r.index + 1}] ${r.item} (${r.status}${r.refused ? ', REFUSED' : ''})\n${r.response || r.error || '(empty)'}`)
      .join('\n\n---\n\n')

    const fullReducePrompt = `${reducePrompt}\n\n## Map Phase Outputs (${list.length} items)\n\n${mapDigest}`
    reduceRes = await runner({
      prompt: fullReducePrompt,
      model: safeReduce.model,
      modelSource: safeReduce.modelSource,
      effort,
      jsonSchema,
      schemaPreset,
      addDirs,
      timeout,
      workingDirectory,
      skipPermissions,
      maxInlineChars,
      artifactDir,
      logPath,
      writeLastResult: true,
      signal,
      onEvent: (ev) => jobHandle?.handleStreamEvent(ev),
    })

    synthesis = reduceRes.response
    if (reduceRes.usage) {
      totalTokens += reduceRes.usage.totalTokens || 0
      cacheReadTokens += reduceRes.usage.cacheReadTokens || 0
    }
    if (reduceRes.refused) refusedCount += 1
  }

  // Compact map items for DSH context (always save full bundle to artifact if large)
  const fullBundleText = [
    synthesis ? `# Reduce Synthesis\n\n${synthesis}\n\n---\n` : '',
    '# Map Results\n',
    ...mapResults.filter(Boolean).map((r) => `## [${r.index + 1}] ${r.item}\n\n${r.response || r.error || ''}`),
  ].join('\n')

  let artifactPath = reduceRes?.artifactPath ?? null
  if (!artifactPath && fullBundleText.length > maxInlineChars && maxInlineChars > 0) {
    const spilled = applyArtifactSpillover({
      response: fullBundleText,
      maxInlineChars,
      artifactDir,
      conversationId: reduceRes?.conversationId || 'map-reduce',
      label: 'map-reduce',
    })
    artifactPath = spilled.artifactPath ?? null
  }

  if (artifactPath && knowledgeStore) {
    knowledgeStore.recordArtifact({
      path: artifactPath,
      workingDirectory,
      topic: topic || 'map-reduce',
      label: `map-reduce (${list.length} items)`,
      model: effectiveReduceModel || safeMapModel.model,
      conversationId: reduceRes?.conversationId ?? null,
      chars: fullBundleText.length,
      preview: synthesis || fullBundleText,
    })
  }

  const wallSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(2))
  return {
    status: signal?.aborted ? 'ABORTED' : (failedCount === list.length && list.length > 0 ? 'ERROR' : 'SUCCESS'),
    aborted: Boolean(signal?.aborted),
    itemCount: list.length,
    succeededCount: list.length - failedCount - refusedCount,
    failedCount,
    refusedCount,
    concurrency: poolSize,
    mapModel: safeMapModel.model || 'agy-default',
    ...(effectiveReduceModel ? { reduceModel: effectiveReduceModel } : {}),
    ...(safeMapModel.failover ? { failover: safeMapModel.failover } : {}),
    totalTokens,
    cacheReadTokens,
    durationSeconds: wallSeconds,
    ...(synthesis !== null ? { synthesis } : {}),
    ...(reduceRes?.conversationId ? { conversationId: reduceRes.conversationId } : {}),
    ...(artifactPath ? { artifactPath } : {}),
    mapResults: mapResults.filter(Boolean).map((r) => ({
      index: r.index,
      item: r.item,
      status: r.status,
      refused: r.refused,
      conversationId: r.conversationId,
      response: typeof r.response === 'string' && r.response.length > 1200 && synthesis
        ? r.response.slice(0, 1200) + '…'
        : r.response,
      ...(r.error ? { error: r.error } : {}),
    })),
  }
}

/**
 * Cross-Family Dual-Model Verification (Builder x Adversarial Auditor, Gemini <-> Claude).
 */
export async function runDualVerifyPipeline({
  prompt,
  auditInstructions,
  builderModel,
  builderModelSource,
  auditorModel,
  effort,
  workingDirectory,
  addDirs,
  timeout = '0s',
  skipPermissions = true,
  maxInlineChars = 8000,
  artifactDir,
  logPath,
  signal,
  jobHandle,
  knowledgeStore,
  topic,
  runner = runAgyHeadless,
}) {
  const startedAt = Date.now()
  const chosenBuilder = builderModel || 'gemini-4-neon-xhigh'
  const chosenAuditor = auditorModel || pickCrossFamilyCounterpart(chosenBuilder)

  jobHandle?.handleStreamEvent({
    event: 'progress',
    progress: { phase: 'builder', completed: 0, total: 2 },
  })
  jobHandle?.handleStreamEvent({
    event: 'note',
    type: 'builder_start',
    detail: `Builder: ${chosenBuilder}`,
  })

  const builderRes = await runner({
    prompt,
    model: chosenBuilder,
    modelSource: builderModelSource || 'verify_builder',
    effort,
    addDirs,
    timeout,
    workingDirectory,
    skipPermissions,
    maxInlineChars: 0,
    artifactDir,
    logPath,
    writeLastResult: false,
    signal,
    onEvent: (ev) => jobHandle?.handleStreamEvent(ev),
  })

  if (signal?.aborted || builderRes.aborted || builderRes.refused || builderRes.status === 'ERROR') {
    return {
      status: builderRes.status,
      aborted: builderRes.aborted,
      verdict: 'BLOCKED',
      builderModel: builderRes.resolvedModel,
      auditorModel: chosenAuditor,
      builderConversationId: builderRes.conversationId,
      builderResponse: builderRes.response,
      refused: builderRes.refused,
      durationSeconds: builderRes.durationSeconds,
      usage: builderRes.usage,
      ...(builderRes.error ? { error: builderRes.error } : {}),
    }
  }

  jobHandle?.handleStreamEvent({
    event: 'progress',
    progress: { phase: 'auditor', completed: 1, total: 2 },
  })
  jobHandle?.handleStreamEvent({
    event: 'note',
    type: 'auditor_start',
    detail: `Adversarial Auditor: ${chosenAuditor}`,
  })

  const auditorPrompt = [
    'You are an independent adversarial technical auditor reviewing another model\'s work.',
    'Verify all concrete claims, file paths, symbol names, offsets, edge cases, and logic directly against the workspace.',
    'Do NOT accept claims at face value. Report exact errors, hallucinations, missing edge cases, or disagreements.',
    auditInstructions ? `Additional audit focus: ${auditInstructions}` : '',
    'End your report with a single final line in this exact format:',
    'VERDICT: PASS | CONCERNS | FAIL',
    '',
    '## Original Task',
    prompt,
    '',
    `## Builder Output (${builderRes.resolvedModel})`,
    builderRes.response || '(empty)',
  ].filter(Boolean).join('\n')

  const auditorRes = await runner({
    prompt: auditorPrompt,
    model: chosenAuditor,
    modelSource: 'verify_auditor',
    effort,
    addDirs,
    timeout,
    workingDirectory,
    skipPermissions,
    maxInlineChars: 0,
    artifactDir,
    logPath,
    writeLastResult: false,
    signal,
    onEvent: (ev) => jobHandle?.handleStreamEvent(ev),
  })

  jobHandle?.handleStreamEvent({
    event: 'progress',
    progress: { phase: 'done', completed: 2, total: 2 },
  })

  const critiqueText = auditorRes.response || ''
  const verdictMatch = critiqueText.match(/VERDICT:\s*(PASS|CONCERNS|FAIL)\b/i)
  const verdict = auditorRes.refused
    ? 'AUDITOR_REFUSED'
    : (verdictMatch ? verdictMatch[1].toUpperCase() : 'CONCERNS')

  const totalTokens = (builderRes.usage?.totalTokens ?? 0) + (auditorRes.usage?.totalTokens ?? 0)
  const cacheReadTokens = (builderRes.usage?.cacheReadTokens ?? 0) + (auditorRes.usage?.cacheReadTokens ?? 0)
  const wallSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(2))

  const combinedReport = `# Dual-Model Verification (${verdict})\n\n`
    + `- Builder: \`${builderRes.resolvedModel}\` (conv: \`${builderRes.conversationId}\`)\n`
    + `- Auditor: \`${auditorRes.resolvedModel}\` (conv: \`${auditorRes.conversationId}\`)\n\n`
    + `## Builder Output\n\n${builderRes.response || ''}\n\n---\n\n`
    + `## Adversarial Audit\n\n${critiqueText}\n`

  let artifactPath = null
  let builderOut = builderRes.response || ''
  let auditorOut = critiqueText
  if (maxInlineChars > 0 && combinedReport.length > maxInlineChars) {
    const spilled = applyArtifactSpillover({
      response: combinedReport,
      maxInlineChars,
      artifactDir,
      conversationId: builderRes.conversationId || 'verify',
      label: 'verify',
    })
    artifactPath = spilled.artifactPath ?? null
    const half = Math.max(800, Math.floor(maxInlineChars / 2))
    if (builderOut.length > half) builderOut = builderOut.slice(0, half) + `\n…[full report in ${artifactPath}]`
    if (auditorOut.length > half) auditorOut = auditorOut.slice(0, half) + `\n…[full report in ${artifactPath}]`
  }

  if (artifactPath && knowledgeStore) {
    knowledgeStore.recordArtifact({
      path: artifactPath,
      workingDirectory,
      topic: topic || 'dual-verify',
      label: `verify:${verdict}`,
      model: `${builderRes.resolvedModel}+${auditorRes.resolvedModel}`,
      conversationId: builderRes.conversationId,
      chars: combinedReport.length,
      preview: critiqueText,
    })
  }

  return {
    status: auditorRes.aborted ? 'ABORTED' : 'SUCCESS',
    verdict,
    builderModel: builderRes.resolvedModel,
    auditorModel: auditorRes.resolvedModel,
    builderConversationId: builderRes.conversationId,
    auditorConversationId: auditorRes.conversationId,
    conversationId: builderRes.conversationId,
    builderResponse: builderOut,
    auditorCritique: auditorOut,
    refused: Boolean(auditorRes.refused),
    totalTokens,
    cacheReadTokens,
    durationSeconds: wallSeconds,
    usage: {
      inputTokens: (builderRes.usage?.inputTokens ?? 0) + (auditorRes.usage?.inputTokens ?? 0),
      outputTokens: (builderRes.usage?.outputTokens ?? 0) + (auditorRes.usage?.outputTokens ?? 0),
      thinkingTokens: (builderRes.usage?.thinkingTokens ?? 0) + (auditorRes.usage?.thinkingTokens ?? 0),
      cacheReadTokens,
      totalTokens,
    },
    ...(artifactPath ? { artifactPath } : {}),
  }
}

/**
 * Git Worktree Sandbox Patching:
 *   - Creates an isolated detached git worktree so parallel agy editors never touch the main repo
 *   - Runs agy inside the worktree + optional verification command (tests/build)
 *   - Collects unified diff + DSH native `FileDiff[]` (`{ path, oldText, newText }`)
 *   - Saves a `.patch` file and optionally auto-applies or cleans up the worktree
 */
export async function runIsolatedWorktreePatch({
  prompt,
  model,
  modelSource,
  effort,
  workingDirectory,
  verifyCommand,
  autoApply = false,
  keepWorktree = false,
  timeout = '0s',
  skipPermissions = true,
  artifactDir,
  logPath,
  signal,
  jobHandle,
  knowledgeStore,
  runner = runAgyHeadless,
}) {
  if (!workingDirectory || !existsSync(workingDirectory)) {
    return { status: 'ERROR', error: 'workingDirectory must point to an existing git repository' }
  }

  const topProc = await spawnCollected('git', ['rev-parse', '--show-toplevel'], { cwd: workingDirectory, signal })
  if (topProc.exitCode !== 0 || !topProc.stdout.trim()) {
    return { status: 'ERROR', error: `not a git repository: ${workingDirectory} (${topProc.stderr.trim()})` }
  }
  const repoRoot = resolve(topProc.stdout.trim())

  const wtId = `agy-wt-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
  const wtDir = join(tmpdir(), wtId)

  const addProc = await spawnCollected('git', ['worktree', 'add', '--detach', wtDir, 'HEAD'], { cwd: repoRoot, signal })
  if (addProc.exitCode !== 0) {
    return { status: 'ERROR', error: `git worktree add failed: ${addProc.stderr.trim() || addProc.stdout.trim()}` }
  }

  const startedAt = Date.now()
  let patchPath = null
  let agyRes = null
  let verifyResult = null
  let changedFiles = []
  let fileDiffs = []
  let unifiedDiff = ''
  let applied = false
  let applyError = null

  try {
    jobHandle?.handleStreamEvent({
      event: 'note',
      type: 'worktree',
      detail: `Isolated worktree ready: ${wtDir}`,
    })

    agyRes = await runner({
      prompt,
      model,
      modelSource,
      effort,
      timeout,
      workingDirectory: wtDir,
      skipPermissions,
      maxInlineChars: 4000,
      artifactDir,
      logPath,
      writeLastResult: false,
      signal,
      onEvent: (ev) => jobHandle?.handleStreamEvent(ev),
    })

    if (verifyCommand && !signal?.aborted && !agyRes.aborted && !agyRes.refused) {
      jobHandle?.handleStreamEvent({
        event: 'note',
        type: 'verify',
        detail: `Running verify: ${verifyCommand}`,
      })
      const shellCmd = process.platform === 'win32' ? 'pwsh' : 'sh'
      const shellArgs = process.platform === 'win32'
        ? ['-NoProfile', '-Command', verifyCommand]
        : ['-c', verifyCommand]
      const vProc = await spawnCollected(shellCmd, shellArgs, { cwd: wtDir, signal })
      verifyResult = {
        command: verifyCommand,
        passed: vProc.exitCode === 0,
        exitCode: vProc.exitCode,
        output: (vProc.stdout + (vProc.stderr ? '\n' + vProc.stderr : '')).trim().slice(0, 4000),
      }
    }

    // Stage intent-to-add for untracked files so `git diff` captures new files too!
    const statusProc = await spawnCollected('git', ['status', '--porcelain'], { cwd: wtDir, signal })
    const statusLines = statusProc.stdout.split(/\r?\n/).filter((l) => l.length >= 4)
    const untracked = []
    for (const line of statusLines) {
      const code = line.slice(0, 2)
      const relPath = line.slice(3).trim().replace(/^"|"$/g, '')
      if (!relPath) continue
      changedFiles.push({ status: code.trim() || 'M', path: relPath })
      if (code === '??') untracked.push(relPath)
    }
    if (untracked.length > 0) {
      await spawnCollected('git', ['add', '-N', '--', ...untracked], { cwd: wtDir, signal })
    }

    const diffProc = await spawnCollected('git', ['diff', '--binary', 'HEAD'], { cwd: wtDir, signal })
    unifiedDiff = diffProc.stdout

    // Build native DSH FileDiff[] (`{ path, oldText, newText }`) for DiffResultView cards
    for (const entry of changedFiles.slice(0, MAX_DIFF_FILES_CARD)) {
      const absNew = join(wtDir, entry.path)
      let oldText = null
      if (entry.status !== '??' && entry.status !== 'A') {
        const showProc = await spawnCollected('git', ['show', `HEAD:${entry.path}`], { cwd: wtDir, signal })
        if (showProc.exitCode === 0 && showProc.stdout.length <= MAX_DIFF_FILE_BYTES) {
          oldText = showProc.stdout
        }
      }
      let newText = ''
      if (existsSync(absNew)) {
        try {
          const raw = readFileSync(absNew, 'utf8')
          newText = raw.length <= MAX_DIFF_FILE_BYTES ? raw : raw.slice(0, MAX_DIFF_FILE_BYTES) + '\n…[truncated]'
        } catch {
          newText = '[binary or unreadable file]'
        }
      }
      fileDiffs.push({ path: entry.path, oldText, newText })
    }

    if (unifiedDiff.trim()) {
      const targetDir = artifactDir || join(repoRoot, '.agy-artifacts')
      mkdirSync(targetDir, { recursive: true })
      patchPath = join(targetDir, `${wtId}.patch`)
      writeFileSync(patchPath, unifiedDiff, 'utf8')
      knowledgeStore?.recordArtifact({
        path: patchPath,
        workingDirectory: repoRoot,
        topic: 'worktree-patch',
        label: `patch (${changedFiles.length} files)`,
        model: agyRes.resolvedModel,
        conversationId: agyRes.conversationId,
        chars: unifiedDiff.length,
        preview: changedFiles.map((f) => `${f.status} ${f.path}`).join(', '),
      })
    }

    if (autoApply && patchPath && (!verifyResult || verifyResult.passed)) {
      const applyRes = await applySavedPatch({ patchPath, workingDirectory: repoRoot, signal })
      applied = applyRes.applied
      applyError = applyRes.error ?? null
    }
  } finally {
    if (!keepWorktree) {
      await spawnCollected('git', ['worktree', 'remove', '--force', wtDir], { cwd: repoRoot })
      if (existsSync(wtDir)) {
        try { rmSync(wtDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }
  }

  return {
    status: agyRes?.status ?? 'ERROR',
    aborted: Boolean(agyRes?.aborted),
    refused: Boolean(agyRes?.refused),
    repoRoot,
    resolvedModel: agyRes?.resolvedModel ?? (model || 'agy-default'),
    modelSource: agyRes?.modelSource ?? modelSource,
    conversationId: agyRes?.conversationId ?? null,
    response: agyRes?.response ?? '',
    changedFileCount: changedFiles.length,
    changedFiles,
    diffs: fileDiffs,
    ...(patchPath ? { patchPath } : {}),
    ...(keepWorktree ? { worktreePath: wtDir } : {}),
    ...(verifyResult ? { verification: verifyResult } : {}),
    applied,
    ...(applyError ? { applyError } : {}),
    durationSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    usage: agyRes?.usage ?? null,
  }
}

/** Apply a previously generated unified `.patch` file to the target repository. */
export async function applySavedPatch({ patchPath, workingDirectory, checkOnly = false, signal }) {
  if (!patchPath || !existsSync(patchPath)) {
    return { applied: false, error: `patch file not found: ${patchPath}` }
  }
  const checkProc = await spawnCollected('git', ['apply', '--check', patchPath], { cwd: workingDirectory, signal })
  if (checkProc.exitCode !== 0) {
    return {
      applied: false,
      checkPassed: false,
      error: `git apply --check failed: ${checkProc.stderr.trim() || checkProc.stdout.trim()}`,
    }
  }
  if (checkOnly) return { applied: false, checkPassed: true, patchPath }

  const applyProc = await spawnCollected('git', ['apply', patchPath], { cwd: workingDirectory, signal })
  return {
    applied: applyProc.exitCode === 0,
    checkPassed: true,
    patchPath,
    ...(applyProc.exitCode !== 0 ? { error: applyProc.stderr.trim() || applyProc.stdout.trim() } : {}),
  }
}
