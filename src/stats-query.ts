import {
  emptyTokenBreakdown,
  isSameOrChildWorktreePath,
  normalizeFsPath,
  prepareStatsSessions,
  type EnrichedSession,
  type WorkspaceRuntimeContext
} from './aggregator'
import type { JournalIndex } from './journal'
import type { SessionTranscriptState } from './parsers'
import type { PricingEngine } from './pricing'
import {
  applyCostAvailabilityFlags,
  type AgentHierarchyNode,
  type AgentKind,
  type AgentSummaryRow,
  type BotSummaryRow,
  type ModelSummaryRow,
  type ProjectHierarchyNode,
  type StatsExportInput,
  type StatsFilterOptions,
  type StatsFilterSet,
  type StatsQueryInput,
  type StatsQueryResult,
  type StatsSessionCard,
  type TimeBucket,
  type TokenBreakdown,
  type WorktreeHierarchyNode
} from './protocol'

const EXPORT_CHUNK_MAX_BYTES = 180 * 1024

interface FilteredTurn {
  ts: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
  costUsd: number
  costUnavailable: boolean
  model: string
  durationSec: number | null
  tps: number | null
}

interface SessionSlice {
  session: EnrichedSession
  projectKey: string
  projectLabel: string
  worktreeKey: string
  workspaceName: string
  botKey: string
  botName: string | null
  turns: FilteredTurn[]
  tokens: TokenBreakdown
  hasPriced: boolean
  hasUnpriced: boolean
}

function addTokens(
  target: TokenBreakdown,
  src: {
    input: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
    total: number
    costUsd: number
  }
): void {
  target.input += src.input
  target.output += src.output
  target.reasoning += src.reasoning
  target.cacheRead += src.cacheRead
  target.cacheWrite += src.cacheWrite
  target.total += src.total
  target.costUsd += src.costUsd
}

function sessionKeysFor(s: EnrichedSession): {
  projectLabel: string
  projectKey: string
  worktreeKey: string
  botName: string | null
  botKey: string
} {
  const projectLabel = s.projectName || s.workspaceName || 'Global'
  const projectKey = projectLabel.toLowerCase()
  const worktreeKey = (s.workspacePath || `${projectKey}::${s.workspaceName}`).toLowerCase()
  const botName = s.botName?.trim() || null
  const botKey = botName ? botName.toLowerCase() : '__manual__'
  return { projectLabel, projectKey, worktreeKey, botName, botKey }
}

function buildAdaptiveBuckets(startMs: number, endMs: number): TimeBucket[] {
  const safeEnd = Math.max(startMs + 1, endMs)
  const span = safeEnd - startMs
  const buckets: TimeBucket[] = []

  if (span <= 48 * 3600_000) {
    const startHour = new Date(startMs)
    startHour.setMinutes(0, 0, 0)
    let cursor = startHour.getTime()
    while (cursor < safeEnd) {
      const next = cursor + 3600_000
      const d = new Date(cursor)
      buckets.push({
        key: d.toISOString().slice(0, 13),
        label: `${String(d.getHours()).padStart(2, '0')}:00`,
        startMs: cursor,
        endMs: next,
        totalTokens: 0,
        costUsd: 0,
        byAgent: { claude: 0, codex: 0, antigravity: 0, gemini: 0 }
      })
      cursor = next
    }
    return buckets
  }

  if (span <= 31 * 86_400_000) {
    const startDay = new Date(startMs)
    startDay.setHours(0, 0, 0, 0)
    let cursor = startDay.getTime()
    while (cursor < safeEnd) {
      const d = new Date(cursor)
      const nextDay = new Date(d)
      nextDay.setDate(nextDay.getDate() + 1)
      const next = nextDay.getTime()
      buckets.push({
        key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        startMs: cursor,
        endMs: next,
        totalTokens: 0,
        costUsd: 0,
        byAgent: { claude: 0, codex: 0, antigravity: 0, gemini: 0 }
      })
      cursor = next
    }
    return buckets
  }

  if (span <= 180 * 86_400_000) {
    const startDay = new Date(startMs)
    startDay.setHours(0, 0, 0, 0)
    let cursor = startDay.getTime()
    while (cursor < safeEnd) {
      const next = cursor + 7 * 86_400_000
      const d = new Date(cursor)
      buckets.push({
        key: d.toISOString().slice(0, 10),
        label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        startMs: cursor,
        endMs: next,
        totalTokens: 0,
        costUsd: 0,
        byAgent: { claude: 0, codex: 0, antigravity: 0, gemini: 0 }
      })
      cursor = next
    }
    return buckets
  }

  const cursorDate = new Date(startMs)
  cursorDate.setDate(1)
  cursorDate.setHours(0, 0, 0, 0)
  while (cursorDate.getTime() < safeEnd) {
    const start = cursorDate.getTime()
    const nextDate = new Date(cursorDate)
    nextDate.setMonth(nextDate.getMonth() + 1)
    const next = nextDate.getTime()
    buckets.push({
      key: `${cursorDate.getFullYear()}-${String(cursorDate.getMonth() + 1).padStart(2, '0')}`,
      label: cursorDate.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
      startMs: start,
      endMs: next,
      totalTokens: 0,
      costUsd: 0,
      byAgent: { claude: 0, codex: 0, antigravity: 0, gemini: 0 }
    })
    cursorDate.setMonth(cursorDate.getMonth() + 1)
  }
  return buckets
}

function collectSlices(
  rawSessions: SessionTranscriptState[],
  journal: JournalIndex,
  pricing: PricingEngine,
  runtime: WorkspaceRuntimeContext,
  scope: 'worktree' | 'all',
  projectId: string | null | undefined,
  startMs: number | null,
  endMs: number | null
): {
  slices: SessionSlice[]
  availableFilters: StatsFilterOptions
} {
  const prepared = prepareStatsSessions(rawSessions, journal, pricing, runtime)
  let scopedSessions = prepared.enrichedAll
  if (scope === 'worktree') {
    if (projectId && projectId !== prepared.focusedProjectId) {
      const targetPaths = prepared.knownWorkspaces
        .filter((w) => w.projectId === projectId)
        .map((w) => normalizeFsPath(w.path))
        .filter((p): p is string => !!p)
      scopedSessions = prepared.enrichedAll.filter((s) =>
        targetPaths.some((p) => isSameOrChildWorktreePath(s.workspacePath, p))
      )
    } else {
      scopedSessions = prepared.projectSessions
    }
  }

  const projectOpts = new Map<string, string>()
  const worktreeOpts = new Map<string, string>()
  const botOpts = new Map<string, string>()
  const agentOpts = new Set<AgentKind>()
  const modelOpts = new Set<string>()
  const slices: SessionSlice[] = []

  for (const s of scopedSessions) {
    const keys = sessionKeysFor(s)
    const turns: FilteredTurn[] = []
    const tokens = emptyTokenBreakdown()
    let hasPriced = false
    let hasUnpriced = false

    for (const turn of s.usageTurns.values()) {
      if (startMs !== null && turn.timestampMs < startMs) continue
      if (endMs !== null && turn.timestampMs > endMs) continue
      const model = turn.model || s.modelLabel
      const est = pricing.estimateCost(
        s.state.agent,
        model,
        {
          input: turn.input,
          output: turn.output,
          reasoning: turn.reasoning,
          cacheRead: turn.cacheRead,
          cacheWrite: turn.cacheWrite
        },
        turn.explicitCostUsd
      )
      turns.push({
        ts: turn.timestampMs,
        input: turn.input,
        output: turn.output,
        reasoning: turn.reasoning,
        cacheRead: turn.cacheRead,
        cacheWrite: turn.cacheWrite,
        total: turn.total,
        costUsd: est.costUsd,
        costUnavailable: est.costUnavailable,
        model,
        durationSec: turn.durationSec,
        tps: turn.tps
      })
      addTokens(tokens, {
        input: turn.input,
        output: turn.output,
        reasoning: turn.reasoning,
        cacheRead: turn.cacheRead,
        cacheWrite: turn.cacheWrite,
        total: turn.total,
        costUsd: est.costUsd
      })
      if (est.costUnavailable) hasUnpriced = true
      else if (turn.total > 0) hasPriced = true
      modelOpts.add(model)
    }

    if (turns.length === 0 || tokens.total === 0) continue
    tokens.costUsd = +tokens.costUsd.toFixed(6)
    applyCostAvailabilityFlags(tokens, hasPriced, hasUnpriced)

    projectOpts.set(keys.projectKey, keys.projectLabel)
    worktreeOpts.set(keys.worktreeKey, `${keys.projectLabel} / ${s.workspaceName}`)
    botOpts.set(keys.botKey, keys.botName ?? 'Manual workspace')
    agentOpts.add(s.state.agent)

    slices.push({
      session: s,
      projectKey: keys.projectKey,
      projectLabel: keys.projectLabel,
      worktreeKey: keys.worktreeKey,
      workspaceName: s.workspaceName,
      botKey: keys.botKey,
      botName: keys.botName,
      turns,
      tokens,
      hasPriced,
      hasUnpriced
    })
  }

  return {
    slices,
    availableFilters: {
      projects: Array.from(projectOpts.entries()).map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)),
      worktrees: Array.from(worktreeOpts.entries()).map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)),
      bots: Array.from(botOpts.entries()).map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)),
      agents: Array.from(agentOpts).sort(),
      models: Array.from(modelOpts).sort()
    }
  }
}

function matchesFilters(slice: SessionSlice, filters?: StatsFilterSet): boolean {
  if (!filters) return true
  if (filters.projectKeys?.length && !filters.projectKeys.includes(slice.projectKey)) return false
  if (filters.worktreeKeys?.length && !filters.worktreeKeys.includes(slice.worktreeKey)) return false
  if (filters.botKeys?.length && !filters.botKeys.includes(slice.botKey)) return false
  if (filters.agents?.length && !filters.agents.includes(slice.session.state.agent)) return false
  if (filters.models?.length && !slice.turns.some((t) => filters.models!.includes(t.model))) return false
  return true
}

export function queryStats(
  rawSessions: SessionTranscriptState[],
  journal: JournalIndex,
  pricing: PricingEngine,
  runtime: WorkspaceRuntimeContext,
  input: StatsQueryInput,
  now = Date.now()
): StatsQueryResult {
  const { slices: allSlices, availableFilters } = collectSlices(
    rawSessions,
    journal,
    pricing,
    runtime,
    input.scope,
    input.projectId,
    input.startMs,
    input.endMs
  )
  const slices = allSlices.filter((s) => matchesFilters(s, input.filters))

  const totalTokens = emptyTokenBreakdown()
  let totalHasPriced = false
  let totalHasUnpriced = false
  let totalGenOut = 0
  let totalDurSec = 0
  let peakTps = 0
  let minTs = Number.POSITIVE_INFINITY
  let maxTs = 0
  let sessionCount = 0
  let subagentCount = 0

  for (const sl of slices) {
    if (sl.session.isSubagent) subagentCount++
    else sessionCount++
    addTokens(totalTokens, sl.tokens)
    if (sl.hasPriced) totalHasPriced = true
    if (sl.hasUnpriced) totalHasUnpriced = true
    for (const t of sl.turns) {
      if (t.ts < minTs) minTs = t.ts
      if (t.ts > maxTs) maxTs = t.ts
      if (t.tps !== null && t.durationSec !== null && t.tps > 0) {
        totalGenOut += t.output + t.reasoning
        totalDurSec += t.durationSec
        if (t.tps > peakTps) peakTps = t.tps
      }
    }
  }
  totalTokens.costUsd = +totalTokens.costUsd.toFixed(6)
  applyCostAvailabilityFlags(totalTokens, totalHasPriced, totalHasUnpriced)
  const avgTps = totalDurSec > 0 ? +(totalGenOut / totalDurSec).toFixed(1) : 0

  const bucketStart = input.startMs ?? (Number.isFinite(minTs) ? minTs : now - 86_400_000)
  const bucketEnd = input.endMs ?? (maxTs > bucketStart ? maxTs + 1 : now)
  const buckets = buildAdaptiveBuckets(bucketStart, bucketEnd)
  const bucketFlags = buckets.map(() => ({ hasPriced: false, hasUnpriced: false }))

  const projMap = new Map<
    string,
    {
      projectName: string
      tokens: TokenBreakdown
      hasPriced: boolean
      hasUnpriced: boolean
      sessionCount: number
      subagentCount: number
      worktrees: Map<
        string,
        {
          workspaceName: string
          workspacePath: string | null
          botName: string | null
          botKey: string
          tokens: TokenBreakdown
          hasPriced: boolean
          hasUnpriced: boolean
          sessionCount: number
          subagentCount: number
          agents: Map<
            string,
            {
              agent: AgentKind
              providerLabel: string
              modelLabel: string
              tokens: TokenBreakdown
              hasPriced: boolean
              hasUnpriced: boolean
              sessionCount: number
              subagentCount: number
            }
          >
        }
      >
    }
  >()

  const botMap = new Map<string, { label: string; isManual: boolean; tokens: TokenBreakdown; hasPriced: boolean; hasUnpriced: boolean; sessions: number }>()
  const agentMap = new Map<AgentKind, { providerLabel: string; tokens: TokenBreakdown; hasPriced: boolean; hasUnpriced: boolean; topModel: string; topModelTokens: number }>()
  const modelMap = new Map<string, { modelLabel: string; providerLabel: string; agent: AgentKind; tokens: TokenBreakdown; hasPriced: boolean; hasUnpriced: boolean }>()

  for (const sl of slices) {
    const ag = sl.session.state.agent
    const isSub = sl.session.isSubagent

    for (const t of sl.turns) {
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i]
        if (t.ts >= b.startMs && t.ts < b.endMs) {
          b.totalTokens += t.total
          b.costUsd = +(b.costUsd + t.costUsd).toFixed(6)
          b.byAgent[ag] += t.total
          if (t.costUnavailable) bucketFlags[i].hasUnpriced = true
          else if (t.total > 0) bucketFlags[i].hasPriced = true
          break
        }
      }

      const mKey = `${ag}::${t.model.toLowerCase()}`
      let mEntry = modelMap.get(mKey)
      if (!mEntry) {
        mEntry = { modelLabel: t.model, providerLabel: sl.session.providerLabel, agent: ag, tokens: emptyTokenBreakdown(), hasPriced: false, hasUnpriced: false }
        modelMap.set(mKey, mEntry)
      }
      addTokens(mEntry.tokens, t)
      if (t.costUnavailable) mEntry.hasUnpriced = true
      else if (t.total > 0) mEntry.hasPriced = true
    }

    // Hierarchy: Project -> Worktree -> Agent
    let pEntry = projMap.get(sl.projectKey)
    if (!pEntry) {
      pEntry = { projectName: sl.projectLabel, tokens: emptyTokenBreakdown(), hasPriced: false, hasUnpriced: false, sessionCount: 0, subagentCount: 0, worktrees: new Map() }
      projMap.set(sl.projectKey, pEntry)
    }
    addTokens(pEntry.tokens, sl.tokens)
    if (sl.hasPriced) pEntry.hasPriced = true
    if (sl.hasUnpriced) pEntry.hasUnpriced = true
    if (isSub) pEntry.subagentCount++
    else pEntry.sessionCount++

    let wEntry = pEntry.worktrees.get(sl.worktreeKey)
    if (!wEntry) {
      wEntry = { workspaceName: sl.workspaceName, workspacePath: sl.session.workspacePath, botName: sl.botName, botKey: sl.botKey, tokens: emptyTokenBreakdown(), hasPriced: false, hasUnpriced: false, sessionCount: 0, subagentCount: 0, agents: new Map() }
      pEntry.worktrees.set(sl.worktreeKey, wEntry)
    }
    addTokens(wEntry.tokens, sl.tokens)
    if (sl.hasPriced) wEntry.hasPriced = true
    if (sl.hasUnpriced) wEntry.hasUnpriced = true
    if (isSub) wEntry.subagentCount++
    else wEntry.sessionCount++

    const aNodeKey = `${ag}::${sl.session.modelLabel}`
    let aNode = wEntry.agents.get(aNodeKey)
    if (!aNode) {
      aNode = { agent: ag, providerLabel: sl.session.providerLabel, modelLabel: sl.session.modelLabel, tokens: emptyTokenBreakdown(), hasPriced: false, hasUnpriced: false, sessionCount: 0, subagentCount: 0 }
      wEntry.agents.set(aNodeKey, aNode)
    }
    addTokens(aNode.tokens, sl.tokens)
    if (sl.hasPriced) aNode.hasPriced = true
    if (sl.hasUnpriced) aNode.hasUnpriced = true
    if (isSub) aNode.subagentCount++
    else aNode.sessionCount++

    // Bot pivot
    let bEntry = botMap.get(sl.botKey)
    if (!bEntry) {
      bEntry = { label: sl.botName ?? 'Manual workspace', isManual: !sl.botName, tokens: emptyTokenBreakdown(), hasPriced: false, hasUnpriced: false, sessions: 0 }
      botMap.set(sl.botKey, bEntry)
    }
    addTokens(bEntry.tokens, sl.tokens)
    if (sl.hasPriced) bEntry.hasPriced = true
    if (sl.hasUnpriced) bEntry.hasUnpriced = true
    bEntry.sessions++

    // Agent pivot
    let agEntry = agentMap.get(ag)
    if (!agEntry) {
      agEntry = { providerLabel: sl.session.providerLabel, tokens: emptyTokenBreakdown(), hasPriced: false, hasUnpriced: false, topModel: sl.session.modelLabel, topModelTokens: 0 }
      agentMap.set(ag, agEntry)
    }
    addTokens(agEntry.tokens, sl.tokens)
    if (sl.hasPriced) agEntry.hasPriced = true
    if (sl.hasUnpriced) agEntry.hasUnpriced = true
    if (sl.tokens.total > agEntry.topModelTokens) {
      agEntry.topModelTokens = sl.tokens.total
      agEntry.topModel = sl.session.modelLabel
    }
  }

  for (let i = 0; i < buckets.length; i++) {
    applyCostAvailabilityFlags(buckets[i], bucketFlags[i].hasPriced, bucketFlags[i].hasUnpriced)
  }

  const shareOf = (t: number) => (totalTokens.total > 0 ? +((t / totalTokens.total) * 100).toFixed(1) : 0)

  const hierarchy: ProjectHierarchyNode[] = Array.from(projMap.entries())
    .map(([projectKey, p]) => {
      p.tokens.costUsd = +p.tokens.costUsd.toFixed(6)
      applyCostAvailabilityFlags(p.tokens, p.hasPriced, p.hasUnpriced)
      const worktrees: WorktreeHierarchyNode[] = Array.from(p.worktrees.entries())
        .map(([worktreeKey, w]) => {
          w.tokens.costUsd = +w.tokens.costUsd.toFixed(6)
          applyCostAvailabilityFlags(w.tokens, w.hasPriced, w.hasUnpriced)
          const agents: AgentHierarchyNode[] = Array.from(w.agents.values())
            .map((a) => {
              a.tokens.costUsd = +a.tokens.costUsd.toFixed(6)
              applyCostAvailabilityFlags(a.tokens, a.hasPriced, a.hasUnpriced)
              return {
                agent: a.agent,
                providerLabel: a.providerLabel,
                modelLabel: a.modelLabel,
                sessionCount: a.sessionCount,
                subagentCount: a.subagentCount,
                agentCount: a.sessionCount + a.subagentCount,
                tokens: a.tokens,
                sharePercent: shareOf(a.tokens.total)
              }
            })
            .sort((a, b) => b.tokens.costUsd - a.tokens.costUsd || b.tokens.total - a.tokens.total)
          return {
            worktreeKey,
            workspaceName: w.workspaceName,
            workspacePath: w.workspacePath,
            botName: w.botName,
            botKey: w.botKey,
            sessionCount: w.sessionCount,
            subagentCount: w.subagentCount,
            agentCount: w.sessionCount + w.subagentCount,
            tokens: w.tokens,
            sharePercent: shareOf(w.tokens.total),
            agents
          }
        })
        .sort((a, b) => b.tokens.costUsd - a.tokens.costUsd || b.tokens.total - a.tokens.total)

      return {
        projectKey,
        projectName: p.projectName,
        worktreeCount: worktrees.length,
        sessionCount: p.sessionCount,
        subagentCount: p.subagentCount,
        agentCount: p.sessionCount + p.subagentCount,
        tokens: p.tokens,
        sharePercent: shareOf(p.tokens.total),
        worktrees
      }
    })
    .sort((a, b) => b.tokens.costUsd - a.tokens.costUsd || b.tokens.total - a.tokens.total)

  const byBot: BotSummaryRow[] = Array.from(botMap.entries())
    .map(([botKey, b]) => {
      b.tokens.costUsd = +b.tokens.costUsd.toFixed(6)
      applyCostAvailabilityFlags(b.tokens, b.hasPriced, b.hasUnpriced)
      return {
        botKey,
        label: b.label,
        isManual: b.isManual,
        sharePercent: shareOf(b.tokens.total),
        tokens: b.tokens,
        sessionCount: b.sessions
      }
    })
    .sort((a, b) => b.tokens.costUsd - a.tokens.costUsd || b.tokens.total - a.tokens.total)

  const byAgent: AgentSummaryRow[] = Array.from(agentMap.entries())
    .map(([agent, a]) => {
      a.tokens.costUsd = +a.tokens.costUsd.toFixed(6)
      applyCostAvailabilityFlags(a.tokens, a.hasPriced, a.hasUnpriced)
      return {
        agent,
        providerLabel: a.providerLabel,
        sharePercent: shareOf(a.tokens.total),
        tokens: a.tokens,
        tps: { liveTps: avgTps, avgTps, peakTps: +peakTps.toFixed(1) },
        topModel: a.topModel
      }
    })
    .sort((a, b) => b.tokens.costUsd - a.tokens.costUsd || b.tokens.total - a.tokens.total)

  const byModel: ModelSummaryRow[] = Array.from(modelMap.values())
    .map((m) => {
      m.tokens.costUsd = +m.tokens.costUsd.toFixed(6)
      applyCostAvailabilityFlags(m.tokens, m.hasPriced, m.hasUnpriced)
      return {
        modelLabel: m.modelLabel,
        providerLabel: m.providerLabel,
        agent: m.agent,
        sharePercent: shareOf(m.tokens.total),
        tokens: m.tokens,
        tps: { liveTps: avgTps, avgTps, peakTps: +peakTps.toFixed(1) }
      }
    })
    .sort((a, b) => b.tokens.costUsd - a.tokens.costUsd || b.tokens.total - a.tokens.total)

  const worktreeCount = hierarchy.reduce((sum, p) => sum + p.worktreeCount, 0)

  const allCards: StatsSessionCard[] = slices
    .map((sl) => {
      const ag = sl.session.state.agent
      const rawParent = sl.session.state.parentSessionId?.trim() || ''
      const parentSessionKey = rawParent ? (rawParent.includes(':') ? rawParent : `${ag}:${rawParent}`) : null
      const cacheBase = sl.tokens.input + sl.tokens.cacheRead + sl.tokens.cacheWrite
      const lastTurnTs = sl.turns[sl.turns.length - 1]?.ts ?? sl.session.state.updatedAtMs
      return {
        sessionKey: `${ag}:${sl.session.state.sessionId}`,
        parentSessionKey,
        agent: ag,
        providerLabel: sl.session.providerLabel,
        modelLabel: sl.session.modelLabel,
        reasoningLevels: sl.session.reasoningLevels ?? [],
        title: sl.session.title,
        projectName: sl.projectLabel,
        workspaceName: sl.workspaceName,
        worktreeKey: sl.worktreeKey,
        branch: sl.session.branch ?? null,
        botName: sl.botName,
        botKey: sl.botKey,
        isSubagent: sl.session.isSubagent,
        updatedAt: lastTurnTs || sl.session.state.updatedAtMs,
        cacheHitPercent: cacheBase > 0 ? Math.round((sl.tokens.cacheRead / cacheBase) * 100) : null,
        tokens: sl.tokens
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || b.tokens.costUsd - a.tokens.costUsd)

  const isPaged = input.sessionOffset !== undefined || input.sessionLimit !== undefined
  let sessionsOut: StatsSessionCard[]
  let sessionsTotal: number
  if (isPaged) {
    const allKeys = new Set(allCards.map((c) => c.sessionKey))
    const roots = allCards.filter((c) => !c.parentSessionKey || c.parentSessionKey === c.sessionKey || !allKeys.has(c.parentSessionKey))
    sessionsTotal = roots.length
    const offset = Math.max(0, Math.floor(input.sessionOffset ?? 0))
    const limit = Math.max(1, Math.min(200, Math.floor(input.sessionLimit ?? 25)))
    const pagedRoots = roots.slice(offset, offset + limit)
    const pagedRootKeys = new Set(pagedRoots.map((r) => r.sessionKey))
    const attachedSubs = allCards.filter((c) => c.parentSessionKey && pagedRootKeys.has(c.parentSessionKey))
    sessionsOut = [...pagedRoots, ...attachedSubs]
  } else {
    sessionsTotal = allCards.length
    sessionsOut = allCards.slice(0, 200)
  }

  return {
    generatedAt: now,
    scope: input.scope,
    startMs: input.startMs,
    endMs: input.endMs,
    groupBy: input.groupBy,
    tokens: totalTokens,
    tps: { liveTps: avgTps, avgTps, peakTps: +peakTps.toFixed(1) },
    projectCount: hierarchy.length,
    worktreeCount,
    sessionCount,
    subagentCount,
    agentCount: sessionCount + subagentCount,
    buckets,
    hierarchy,
    sessions: sessionsOut,
    sessionsTotal,
    byBot,
    byAgent,
    byModel,
    availableFilters
  }
}

function csvCell(v: unknown): string {
  const s = String(v ?? '')
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function splitExportChunks(text: string, maxBytes = EXPORT_CHUNK_MAX_BYTES): string[] {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return [text]
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxBytes)
    while (end > start && Buffer.byteLength(text.slice(start, end), 'utf8') > maxBytes) {
      end -= Math.max(1, Math.floor((end - start) / 4))
    }
    if (end < text.length) {
      const last = text.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end -= 1
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}

export function buildStatsExport(
  rawSessions: SessionTranscriptState[],
  journal: JournalIndex,
  pricing: PricingEngine,
  runtime: WorkspaceRuntimeContext,
  input: StatsExportInput,
  now = Date.now()
): { filename: string; mimeType: string; content: string; chunks: string[] } {
  const dateTag = new Date(now).toISOString().slice(0, 10)
  const ext = input.format === 'markdown' ? 'md' : input.format
  const mimeType =
    input.format === 'csv'
      ? 'text/csv;charset=utf-8'
      : input.format === 'json'
        ? 'application/json;charset=utf-8'
        : 'text/markdown;charset=utf-8'
  const filename = `token-pilot-${input.content}-${dateTag}.${ext}`

  let content = ''
  if (input.content === 'summary') {
    const summary = queryStats(
      rawSessions,
      journal,
      pricing,
      runtime,
      {
        scope: input.scope,
        projectId: input.projectId,
        startMs: input.startMs,
        endMs: input.endMs,
        groupBy: 'hierarchy',
        filters: input.filters
      },
      now
    )
    if (input.format === 'json') {
      content = JSON.stringify(summary, null, 2)
    } else if (input.format === 'csv') {
      const lines = ['project,worktree,bot,agent,model,sessions,subagents,total_tokens,cost_usd']
      for (const p of summary.hierarchy) {
        for (const w of p.worktrees) {
          for (const a of w.agents) {
            lines.push(
              [
                p.projectName,
                w.workspaceName,
                w.botName ?? 'Manual workspace',
                a.providerLabel,
                a.modelLabel,
                a.sessionCount,
                a.subagentCount,
                a.tokens.total,
                a.tokens.costUnavailable ? '' : a.tokens.costUsd.toFixed(6)
              ]
                .map(csvCell)
                .join(',')
            )
          }
        }
      }
      content = lines.join('\n')
    } else {
      const lines = [
        '# Token Pilot Report',
        '',
        `- **Scope:** ${summary.scope === 'all' ? 'All Projects' : 'Active Project'}`,
        `- **Totals:** ${summary.tokens.total.toLocaleString('en-US')} tokens · $${summary.tokens.costUsd.toFixed(2)} · ${summary.agentCount} agents (${summary.sessionCount} sessions, ${summary.subagentCount} subagents)`,
        '',
        '| Project | Worktree | Bot | Agents | Tokens | Cost (USD) |',
        '| --- | --- | --- | ---: | ---: | ---: |'
      ]
      for (const p of summary.hierarchy) {
        for (const w of p.worktrees) {
          lines.push(
            `| ${p.projectName} | ${w.workspaceName} | ${w.botName ?? 'Manual workspace'} | ${w.agentCount} | ${w.tokens.total.toLocaleString('en-US')} | ${w.tokens.costUnavailable ? '—' : `$${w.tokens.costUsd.toFixed(2)}`} |`
          )
        }
      }
      content = lines.join('\n')
    }
  } else {
    const { slices: allSlices } = collectSlices(
      rawSessions,
      journal,
      pricing,
      runtime,
      input.scope,
      input.projectId,
      input.startMs,
      input.endMs
    )
    const slices = allSlices.filter((s) => matchesFilters(s, input.filters))
    const rows = slices.map((sl) => ({
      sessionId: sl.session.state.sessionId,
      createdAt: new Date(sl.session.state.createdAtMs || sl.turns[0].ts).toISOString(),
      updatedAt: new Date(sl.session.state.updatedAtMs || sl.turns[sl.turns.length - 1].ts).toISOString(),
      project: sl.projectLabel,
      worktree: sl.workspaceName,
      bot: sl.botName ?? 'Manual workspace',
      agent: sl.session.providerLabel,
      model: sl.session.modelLabel,
      isSubagent: sl.session.isSubagent,
      input: sl.tokens.input,
      output: sl.tokens.output,
      reasoning: sl.tokens.reasoning,
      cacheRead: sl.tokens.cacheRead,
      cacheWrite: sl.tokens.cacheWrite,
      totalTokens: sl.tokens.total,
      costUsd: sl.tokens.costUnavailable ? null : sl.tokens.costUsd,
      costStatus: sl.tokens.costUnavailable ? 'unavailable' : sl.tokens.hasUnpricedCost ? 'partial' : 'complete'
    }))

    if (input.format === 'json') {
      content = JSON.stringify({ generatedAt: now, sessions: rows }, null, 2)
    } else if (input.format === 'csv') {
      const header =
        'session_id,created_at,updated_at,project,worktree,bot,agent,model,is_subagent,input,output,reasoning,cache_read,cache_write,total_tokens,cost_usd,cost_status'
      const body = rows.map((r) =>
        [
          r.sessionId,
          r.createdAt,
          r.updatedAt,
          r.project,
          r.worktree,
          r.bot,
          r.agent,
          r.model,
          r.isSubagent,
          r.input,
          r.output,
          r.reasoning,
          r.cacheRead,
          r.cacheWrite,
          r.totalTokens,
          r.costUsd === null ? '' : r.costUsd.toFixed(6),
          r.costStatus
        ]
          .map(csvCell)
          .join(',')
      )
      content = [header, ...body].join('\n')
    } else {
      const lines = [
        '# Token Pilot Sessions Export',
        '',
        '| Updated | Project | Worktree | Bot | Agent | Model | Tokens | Cost |',
        '| --- | --- | --- | --- | --- | --- | ---: | ---: |'
      ]
      for (const r of rows) {
        lines.push(
          `| ${r.updatedAt.slice(0, 16).replace('T', ' ')} | ${r.project} | ${r.worktree} | ${r.bot} | ${r.agent} | ${r.model} | ${r.totalTokens.toLocaleString('en-US')} | ${r.costUsd === null ? '—' : `$${r.costUsd.toFixed(2)}`} |`
        )
      }
      content = lines.join('\n')
    }
  }

  return {
    filename,
    mimeType,
    content,
    chunks: splitExportChunks(content)
  }
}
