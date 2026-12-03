// Pure, replay-safe DSH tool presenters (`presentCall`, `presentResult`, `presentationMeta`)
// Instrument-grade copy: quiet, sentence-case, tabular-friendly, zero emoji or decorative glyphs.

function clip(text, max = 68) {
  if (typeof text !== 'string') return ''
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? oneLine.slice(0, max - 1) + '…' : oneLine
}

function fmtTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function fmtDur(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return null
  if (sec >= 60) {
    const m = Math.floor(sec / 60)
    const s = Math.round(sec % 60)
    return `${m}m ${s}s`
  }
  return `${sec.toFixed(1)}s`
}

function shortSource(src) {
  switch (src) {
    case 'session_pinned': return 'pinned, chat'
    case 'global_pinned': return 'pinned'
    case 'session_preferred': return 'preferred, chat'
    case 'global_preferred': return 'preferred'
    case 'quota_failover': return 'failover'
    case 'dsh_auto': return 'auto'
    case 'dsh_override': return 'override'
    case 'agy_default': return 'default'
    default: return src || ''
  }
}

export const agyRunPresenters = {
  presentationMeta(_args, value) {
    return {
      status: value.status ?? null,
      refused: Boolean(value.refused),
      resolvedModel: value.resolvedModel ?? null,
      modelSource: value.modelSource ?? null,
      resolvedEffort: value.resolvedEffort ?? null,
      durationSeconds: value.durationSeconds ?? null,
      totalTokens: value.usage?.totalTokens ?? null,
      cacheReadTokens: value.usage?.cacheReadTokens ?? null,
      conversationId: value.conversationId ?? null,
      topic: value.topic ?? null,
      stickyHit: Boolean(value.stickyHit),
      autoResumedCount: value.autoResumedCount ?? 0,
      failover: value.failover ?? null,
      truncated: Boolean(value.truncated),
      artifactPath: value.artifactPath ?? null,
      fullResponseChars: value.fullResponseChars ?? null,
      responsePreview: typeof value.response === 'string' ? value.response.slice(0, 1200) : '',
    }
  },

  presentCall(args) {
    const tags = []
    if (args.model) tags.push(args.model)
    if (args.effort && args.effort !== 'auto') tags.push(`effort ${args.effort}`)
    if (args.topic) tags.push(`topic ${args.topic}`)
    else if (args.conversationId) tags.push(`resume ${String(args.conversationId).slice(0, 8)}`)
    else if (args.continueLast) tags.push('continue')
    if (args.remoteAgent) tags.push('remote')
    const suffix = tags.length > 0 ? ` (${tags.join(', ')})` : ''
    return {
      card: 'generic',
      kind: 'execute',
      title: `agy${suffix} — ${clip(args.prompt, 60) || 'Run'}`,
      rawInput: {
        ...(args.model ? { model: args.model } : {}),
        ...(args.effort ? { effort: args.effort } : {}),
        ...(args.topic ? { topic: args.topic } : {}),
        ...(args.conversationId ? { conversationId: args.conversationId } : {}),
        ...(args.schemaPreset ? { schemaPreset: args.schemaPreset } : {}),
        ...(args.workingDirectory ? { cwd: args.workingDirectory } : {}),
      },
    }
  },

  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta) return undefined
    const stateLabel = result.isError || meta.status === 'ERROR'
      ? 'Error'
      : meta.status === 'ABORTED'
        ? 'Stopped'
        : meta.refused
          ? 'Refused'
          : 'Done'

    const bits = [`agy · ${stateLabel}`]
    if (meta.resolvedModel) {
      const src = shortSource(meta.modelSource)
      bits.push(src ? `${meta.resolvedModel} (${src})` : meta.resolvedModel)
    }
    if (meta.stickyHit && meta.topic) bits.push(`cache ${meta.topic}`)
    if (meta.autoResumedCount > 0) bits.push(`resumed ${meta.autoResumedCount}x`)
    const dur = fmtDur(meta.durationSeconds)
    if (dur) bits.push(dur)
    const tok = fmtTokens(meta.totalTokens)
    if (tok) {
      const cache = fmtTokens(meta.cacheReadTokens)
      bits.push(cache ? `${tok} tok, ${cache} cache` : `${tok} tok`)
    }

    const lines = []
    if (meta.conversationId) lines.push(`Conversation \`${meta.conversationId}\``)
    if (meta.failover?.reason) lines.push(`Quota failover: ${meta.failover.reason}`)
    if (meta.artifactPath) {
      lines.push(`Full output (${meta.fullResponseChars} chars) saved to \`${meta.artifactPath}\``)
    }
    if (meta.responsePreview) lines.push('', meta.responsePreview)

    return {
      card: 'generic',
      title: bits.join(' · '),
      content: lines.length > 0 ? [{ type: 'text', text: lines.join('\n') }] : undefined,
    }
  },
}

export const agySpawnPresenters = {
  presentationMeta(_args, value) {
    return {
      jobId: value.id ?? value.jobId ?? null,
      model: value.model ?? null,
      topic: value.topic ?? null,
    }
  },
  presentCall(args) {
    return {
      card: 'generic',
      kind: 'execute',
      title: `agy background — ${clip(args.label || args.prompt, 56)}`,
    }
  },
  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta?.jobId) return undefined
    return {
      card: 'generic',
      title: `agy background · ${meta.jobId}${meta.model ? ` · ${meta.model}` : ''}`,
    }
  },
}

export const agyJobsPresenters = {
  presentCall(args) {
    const act = args.action || 'list'
    return {
      card: 'generic',
      kind: act === 'kill' || act === 'steer' ? 'execute' : 'read',
      title: `agy jobs · ${act}${args.jobId ? ` ${args.jobId}` : ''}`,
    }
  },
}

export const agyMapReducePresenters = {
  presentationMeta(_args, value) {
    return {
      itemCount: value.itemCount ?? 0,
      succeededCount: value.succeededCount ?? 0,
      failedCount: value.failedCount ?? 0,
      refusedCount: value.refusedCount ?? 0,
      concurrency: value.concurrency ?? 1,
      mapModel: value.mapModel ?? null,
      reduceModel: value.reduceModel ?? null,
      totalTokens: value.totalTokens ?? 0,
      cacheReadTokens: value.cacheReadTokens ?? 0,
      durationSeconds: value.durationSeconds ?? null,
      artifactPath: value.artifactPath ?? null,
    }
  },
  presentCall(args) {
    const n = Array.isArray(args.items) ? args.items.length : 0
    const conc = args.concurrency ?? 4
    return {
      card: 'generic',
      kind: 'execute',
      title: `agy map-reduce · ${n} items, ${conc} workers${args.reducePrompt ? ', with reduce' : ''}`,
      rawInput: {
        items: n,
        concurrency: conc,
        ...(args.mapModel ? { mapModel: args.mapModel } : {}),
        ...(args.reduceModel ? { reduceModel: args.reduceModel } : {}),
      },
    }
  },
  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta) return undefined
    const bits = [
      `agy map-reduce · ${meta.succeededCount}/${meta.itemCount} done`,
      meta.reduceModel ? `${meta.mapModel} / ${meta.reduceModel}` : meta.mapModel,
      fmtDur(meta.durationSeconds),
      fmtTokens(meta.totalTokens) ? `${fmtTokens(meta.totalTokens)} tok` : null,
    ].filter(Boolean)
    return { card: 'generic', title: bits.join(' · ') }
  },
}

export const agyVerifyPresenters = {
  presentationMeta(_args, value) {
    return {
      verdict: value.verdict ?? 'Unknown',
      builderModel: value.builderModel ?? null,
      auditorModel: value.auditorModel ?? null,
      durationSeconds: value.durationSeconds ?? null,
      totalTokens: value.totalTokens ?? null,
      artifactPath: value.artifactPath ?? null,
    }
  },
  presentCall(args) {
    const pair = [args.builderModel || 'auto', args.auditorModel || 'cross-family'].join(' / ')
    return {
      card: 'generic',
      kind: 'execute',
      title: `agy verify (${pair}) — ${clip(args.prompt, 52)}`,
    }
  },
  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta) return undefined
    const v = String(meta.verdict || 'Unknown')
    const verdictLabel = v.charAt(0).toUpperCase() + v.slice(1).toLowerCase()
    const bits = [
      `agy verify · ${verdictLabel}`,
      `${meta.builderModel || 'auto'} / ${meta.auditorModel || 'cross-family'}`,
      fmtDur(meta.durationSeconds),
      fmtTokens(meta.totalTokens) ? `${fmtTokens(meta.totalTokens)} tok` : null,
    ].filter(Boolean)
    return { card: 'generic', title: bits.join(' · ') }
  },
}

export const agyPatchPresenters = {
  presentationMeta(_args, value) {
    return {
      status: value.status ?? null,
      applied: Boolean(value.applied),
      changedFileCount: value.changedFileCount ?? 0,
      resolvedModel: value.resolvedModel ?? null,
      verification: value.verification ? { passed: value.verification.passed, command: value.verification.command } : null,
      patchPath: value.patchPath ?? null,
      diffs: Array.isArray(value.diffs) ? value.diffs : [],
    }
  },
  presentCall(args) {
    if (args.action === 'apply') {
      return { card: 'generic', kind: 'edit', title: `agy patch apply — ${clip(args.patchPath, 54)}` }
    }
    return {
      card: 'generic',
      kind: 'edit',
      title: `agy worktree patch — ${clip(args.prompt, 54)}`,
    }
  },
  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta) return undefined
    const vLabel = meta.verification
      ? (meta.verification.passed ? ' · tests passed' : ' · tests failed')
      : ''
    const appLabel = meta.applied ? ' · applied' : ' · preview'
    const title = `agy patch · ${meta.changedFileCount} files${vLabel}${appLabel}`
    if (Array.isArray(meta.diffs) && meta.diffs.length > 0) {
      return {
        card: 'diff',
        title,
        diffs: meta.diffs,
      }
    }
    return { card: 'generic', title }
  },
}

export const agyArtifactsPresenters = {
  presentCall(args) {
    const act = args.action || 'search'
    return {
      card: 'generic',
      kind: act === 'search' || act === 'read' || act === 'sticky_list' ? 'read' : 'execute',
      title: `agy artifacts · ${act}${args.query ? ` (${clip(args.query, 38)})` : ''}`,
    }
  },
}

export const agyBatchPresenters = {
  presentationMeta(_args, value) {
    return {
      resultCount: value.resultCount ?? 0,
      refusedCount: value.refusedCount ?? 0,
      resolvedModel: value.resolvedModel ?? null,
      modelSource: value.modelSource ?? null,
      durationSeconds: value.durationSeconds ?? null,
      totalTokens: value.totalTokens ?? 0,
      cacheReadTokens: value.cacheReadTokens ?? 0,
      conversationId: value.conversationId ?? null,
    }
  },
  presentCall(args) {
    const n = Array.isArray(args.prompts) ? args.prompts.length : 0
    const modelTag = args.model ? ` (${args.model})` : ''
    return {
      card: 'generic',
      kind: 'execute',
      title: `agy batch · ${n} turns${modelTag}`,
      rawInput: {
        turns: n,
        ...(args.model ? { model: args.model } : {}),
        ...(args.workingDirectory ? { cwd: args.workingDirectory } : {}),
      },
    }
  },
  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta) return undefined
    const refusedNote = meta.refusedCount > 0 ? ` · ${meta.refusedCount} refused` : ''
    const bits = [
      `agy batch · ${meta.resultCount} results${refusedNote}`,
      meta.resolvedModel || null,
      fmtDur(meta.durationSeconds),
      fmtTokens(meta.totalTokens) ? `${fmtTokens(meta.totalTokens)} tok` : null,
    ].filter(Boolean)
    return { card: 'generic', title: bits.join(' · ') }
  },
}

export const agyOpenPresenters = {
  presentationMeta(_args, value) {
    return {
      mode: value.mode ?? 'new',
      resolvedModel: value.resolvedModel ?? null,
      modelSource: value.modelSource ?? null,
      sessionId: value.sessionId ?? null,
      workingDirectory: value.workingDirectory ?? null,
    }
  },
  presentCall(args) {
    const action = args.conversationId
      ? `resume ${String(args.conversationId).slice(0, 8)}`
      : clip(args.prompt, 54) || 'Interactive TUI'
    return { card: 'generic', kind: 'execute', title: `agy TUI — ${action}` }
  },
  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta) return undefined
    const bits = [
      `agy TUI · ${meta.mode}`,
      meta.resolvedModel || null,
      meta.modelSource ? shortSource(meta.modelSource) : null,
    ].filter(Boolean)
    return { card: 'generic', title: bits.join(' · ') }
  },
}

export const agyModelPresenters = {
  presentCall(args) {
    const act = args.action || 'get'
    if (act === 'set') {
      return {
        card: 'generic',
        kind: 'other',
        title: `agy model · ${args.mode || 'pinned'}${args.model ? ` (${args.model})` : ''}`,
      }
    }
    return { card: 'generic', kind: 'read', title: `agy model · ${act}` }
  },
}

export const agyQuotaPresenters = {
  presentCall() {
    return { card: 'generic', kind: 'read', title: 'agy quota' }
  },
  presentationMeta(_args, value) {
    return {
      ok: Boolean(value.ok),
      groups: Array.isArray(value.groups)
        ? value.groups.map((g) => ({
            key: g.key,
            fiveHourPercent: g.fiveHourPercent,
            weeklyPercent: g.weeklyPercent,
          }))
        : [],
      recommendation: value.recommendation ?? null,
    }
  },
  presentResult(_args, result) {
    const meta = result?.meta && typeof result.meta === 'object' ? result.meta : null
    if (!meta || !meta.ok) return undefined
    const pills = meta.groups.map((g) => `${g.key} 5h ${g.fiveHourPercent ?? '?'}%, wk ${g.weeklyPercent ?? '?'}%`)
    return { card: 'generic', title: `agy quota · ${pills.join(' · ')}` }
  },
}

export const agyConversationsPresenters = {
  presentCall(args) {
    return {
      card: 'generic',
      kind: 'read',
      title: `agy conversations · top ${args.lines ?? 20} by ${args.sort ?? 'age'}`,
    }
  },
}

export const agyStatusPresenters = {
  presentCall(args) {
    return {
      card: 'generic',
      kind: 'read',
      title: `agy audit log · last ${args.lines ?? 20}`,
    }
  },
}

export const agyMcpPresenters = {
  presentCall(args) {
    return {
      card: 'generic',
      kind: args.action === 'list' || args.action === 'probe' ? 'read' : 'execute',
      title: `agy mcp · ${args.action || 'list'}${args.name ? ` ${args.name}` : ''}`,
    }
  },
}
