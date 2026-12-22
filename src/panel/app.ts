import type {} from 'orca/frame'
import type {
  AgentKind,
  DashboardSnapshot,
  LiveAgentCard,
  PeriodSummary,
  QuotaWindow,
  ScopeMode,
  StatsExportContent,
  StatsExportFormat,
  StatsGroupBy,
  StatsQueryResult,
  StatsSessionCard,
  StorageInfo,
  TokenBreakdown
} from '../protocol'
import { classifyQuotaSeverity } from '../protocol'
import { PROVIDER_LOGO_DATA } from './provider-logos'
import { buildLiveWorkspaceGroups, type LiveTreeNode } from './live-tree'

type Tab = 'live' | 'stats' | 'quotas' | 'skills' | 'settings'
type StatsRange = 'day' | 'week' | 'month' | 'custom'
const root = document.getElementById('app')!
let tab: Tab = 'live'
let statsRange: StatsRange = 'day'
let statsScope: ScopeMode = 'worktree'
let statsScopeInitialized = false
let statsGroupBy: StatsGroupBy = 'hierarchy'
let statsFiltersOpen = false
let statsCustomStart = ''
let statsCustomEnd = ''
let filterBot = ''
let filterAgent: AgentKind | '' = ''
let filterModel = ''
let filterProject = ''
let statsResult: StatsQueryResult | null = null
let statsLoading = false
let statsError = ''
let statsQuerySeq = 0
let statsProjQuery = ''
let statsProjShowAll = false
let statsAgentSessions: StatsSessionCard[] = []
let statsAgentTotal = 0
let statsAgentLoadingMore = false
const AGENT_PAGE_SIZE = 25
let agentScrollObserver: IntersectionObserver | null = null

let storageInfo: StorageInfo | null = null
let confirmPrune = false
let pruning = false
let pruneMessage = ''

let exportExpanded = false
let exportRange: 'today' | 'yesterday' | 'last_week' | 'last_month' | 'custom' = 'today'
let exportCustomStart = ''
let exportCustomEnd = ''
let exportScope: 'active' | 'all' | 'select' = 'active'
let exportProjectKey = ''
let exportBotMode: 'all' | 'custom' = 'all'
let exportBotKey = ''
let exportContent: StatsExportContent = 'summary'
let exportFormat: StatsExportFormat = 'csv'
let exportBusy = false
let exportStatus = ''

let snapshot: DashboardSnapshot | null = null
let failure = ''
let refreshing = false
type QuotaDisplay = 'used' | 'remaining'
let quotaDisplay: QuotaDisplay = 'used'
try {
  if (localStorage.getItem('token-pilot-quota-display') === 'remaining') quotaDisplay = 'remaining'
} catch {}
let quotaRefreshState: 'idle' | 'loading' | 'success' | 'error' = 'idle'
let quotaRefreshTimer: ReturnType<typeof setTimeout> | null = null
let selectedAgentKey: string | null = null
let detailAgent: LiveAgentCard | null = null
let animateTab = false
type Theme = 'orca' | 'dark' | 'light'
const themes: [Theme, string][] = [['orca', 'Orca'], ['dark', 'Dark'], ['light', 'Light']]
let theme: Theme = 'orca'
let allSkills = false
type ResetKind = 'skills' | 'stats'
let confirmReset: ResetKind | null = null
let resetting: ResetKind | null = null
let resetMessage: { kind: ResetKind; text: string } | null = null
let fontLevel = 0
try {
  const savedTheme = localStorage.getItem('token-pilot-theme')
  theme = themes.find(([id]) => id === savedTheme)?.[0] ?? 'orca'
} catch {}
try { fontLevel = Math.min(2, Math.max(0, Number(localStorage.getItem('token-pilot-font-level') ?? localStorage.getItem('agent-observatory-font-level')) || 0)) } catch {}
const closedSkills = new Set<string>()
const closedGroups = new Set<string>()
const openDoneGroups = new Set<string>()
const closedSubagents = new Set<string>()
const esc = (x: unknown) => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const num = (n: number) => Intl.NumberFormat('en', {notation:'compact', maximumFractionDigits:1}).format(n || 0)
const cost = (t: TokenBreakdown) => t.costUnavailable ? '—' : `$${t.costUsd.toFixed(t.costUsd < 1 ? 3 : 2)}${t.hasUnpricedCost ? '*' : ''}`
const icon = (name: string) => {
  const key = ({codex:'openai',claude:'anthropic',gemini:'google',antigravity:'antigravity'} as Record<string,string>)[name.toLowerCase()]
  const logo = PROVIDER_LOGO_DATA[key]
  return logo ? `<span class="provider-icon" aria-hidden="true" style="mask-image:url('${logo}');-webkit-mask-image:url('${logo}')"></span>` : '◈'
}
const BRANCH_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"/></svg>'
const WORKTREE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5 3.25a2.25 2.25 0 1 1 3 2.122V7h2a1.5 1.5 0 0 0 1.5-1.5v-.128a2.25 2.25 0 1 1 1.5 0V5.5A3 3 0 0 1 10 8.5H8v2.128a2.25 2.25 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 5 3.25Zm1.5 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm5 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm-5 9.5a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/></svg>'
const branchBadge = (branch: string | null | undefined): string => {
  const b = branch?.trim()
  return b ? `<span class="branch-tag" title="${esc(b)}">${BRANCH_SVG}<span class="branch-name">${esc(b)}</span></span>` : ''
}
const worktreeDirName = (workspacePath: string | null | undefined, fallback: string): string => {
  const cleaned = workspacePath?.trim().replace(/[\\/]+$/, '')
  if (!cleaned) return fallback
  const parts = cleaned.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) || fallback
}
const worktreeHoverBadge = (projectName: string | null | undefined, workspaceName: string, workspacePath?: string | null): string => {
  const wt = worktreeDirName(workspacePath, workspaceName)
  return `<span class="wt-badge" tabindex="0" data-wt-project="${esc(projectName || '—')}" data-wt-name="${esc(wt)}" aria-label="Project: ${esc(projectName || '—')} · Worktree: ${esc(wt)}">${WORKTREE_SVG}</span>`
}
const text = (value: string | null | undefined) => esc(value || 'Unavailable')
function agentColor(agent: string): string {
  const key = agent.trim().toLowerCase()
  const known: Record<string,string> = {codex:'#10b981',claude:'#f97316',antigravity:'#a855f7',gemini:'#38bdf8'}
  if (known[key]) return known[key]
  const palette = ['#d478a7','#748fe0','#d3a154','#7ebd8a','#ad83cf','#66b9ba']
  let hash = 0
  for (const char of key) hash = (Math.imul(hash,31)+char.charCodeAt(0)) >>> 0
  return palette[hash % palette.length]
}
function stateIcon(state: LiveAgentCard['state'], standby = false): string {const key=standby?'standby':state;const label=key[0].toUpperCase()+key.slice(1);return `<span class="agent-state state-${key}" role="img" aria-label="${label}" title="${label}">${state==='done'&&!standby?'✓':'●'}</span>`}
function agent(a: LiveAgentCard, child = false, standby = false): string {
  const cacheBase = a.tokens.input + a.tokens.cacheRead + a.tokens.cacheWrite
  const cache = cacheBase ? `${Math.round(a.tokens.cacheRead / cacheBase * 100)}%` : '—'
  const samples = a.sparkline || []
  const max = Math.max(1,...samples)
  const spark = samples.map((v,i)=>`${samples.length>1 ? i*100/(samples.length-1) : 0},${20-v*18/max}`).join(' ')
  return `<div class="agent ${child ? 'child' : ''} ${standby ? 'standby' : a.state==='done' ? 'is-done' : ''}"><button class="agent-open" data-agent="${esc(a.sessionKey)}" aria-label="Open statistics for ${esc(a.title)}"><div class="agent-line"><span class="agent-name" title="${esc(a.title)}">${stateIcon(a.state, standby)} ${esc(a.title)}</span><span class="agent-speed mono">${a.liveOutRate.toFixed(1)} <span class="tiny muted">tok/s</span> ›</span></div><div class="agent-line"><span class="agent-model" title="${esc(`${a.providerLabel} · ${a.modelLabel} · ${(a.reasoningLevels || []).join(', ')}`)}">${icon(a.agent)} ${text(a.providerLabel)} · ${text(a.modelLabel)} · <b>${text(a.reasoningLevels?.join(', '))}</b></span><span class="agent-cost mono"><span class="gold">${cost(a.tokens)}</span> · ${num(a.tokens.total)}</span></div><div class="agent-line"><span class="agent-path tiny muted" title="${esc(a.branch || '')}">${branchBadge(a.branch)}</span><span class="agent-cache tiny mono">Cache ${cache} · Avg ${a.tps.avgTps.toFixed(1)} tok/s ${samples.length ? `<svg class="agent-spark" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><polyline points="${spark}" fill="none" stroke="var(--accent)" stroke-width="2"/></svg>` : ''}</span></div></button></div>`
}
function detail(a: LiveAgentCard): string {
  const cacheBase=a.tokens.input+a.tokens.cacheRead+a.tokens.cacheWrite
  const cache=cacheBase?`${Math.round(a.tokens.cacheRead/cacheBase*100)}%`:'—'
  const wave=(values:number[],color:string)=>{const max=Math.max(1,...values);const points=values.map((v,i)=>`${values.length>1?i*100/(values.length-1):0},${40-v*36/max}`).join(' ');return `<svg class="detail-wave" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Last 60 seconds"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1" vector-effect="non-scaling-stroke"/></svg>`}
  return `<button class="back" data-back>← Live</button><div class="detail-header"><div class="tiny muted">${icon(a.agent)} ${text(a.providerLabel)} · ${text(a.modelLabel)} · ${text(a.reasoningLevels?.join(', '))}</div><h2>${esc(a.title)}</h2><div class="tiny muted">${text(a.projectName)} / ${text(a.workspaceName)}</div></div><div class="detail-stats"><div><small>Cost</small><b class="gold">${cost(a.tokens)}</b></div><div><small>Peak</small><b>${a.tps.peakTps.toFixed(1)} tok/s</b></div><div><small>Cache hit</small><b>${cache}</b></div><div><small>Output</small><b>${num(a.tokens.output+a.tokens.reasoning)}</b></div><div><small>Input</small><b>${num(a.tokens.input+a.tokens.cacheWrite)}</b></div><div><small>Cache</small><b>${num(a.tokens.cacheRead)}</b></div></div><div class="card"><div class="row"><b>Output stream</b><span class="green mono">${a.liveOutRate.toFixed(1)} tok/s</span></div><p class="tiny muted">Average ${a.tps.avgTps.toFixed(1)} tok/s · Last 60 seconds</p>${wave(a.outSeries || [],'var(--accent)')}</div><div class="card"><div class="row"><b>Input stream</b><span class="purple mono">${a.liveInRate.toFixed(1)} tok/s</span></div><p class="tiny muted">Last 60 seconds</p>${wave(a.inSeries || [],'var(--purple)')}</div><p class="note tiny">Cost is estimated. * indicates partially unpriced usage.</p>`
}
function live(s: DashboardSnapshot): string {
  const cards = [...s.live.agents, ...s.live.subagents]
  const unknown = s.live.unknownAgents || []
  const running = cards.filter(a => a.state !== 'done')
  const activeTokens = running.reduce((n,a)=>n+a.tokens.total,0)
  const activeCost = running.reduce((n,a)=>n+a.tokens.costUsd,0)
  const priced = running.some(a=>a.tokens.total>0&&!a.tokens.costUnavailable)
  const unpriced = running.some(a=>a.tokens.costUnavailable||a.tokens.hasUnpricedCost)
  const activeCostLabel = unpriced&&!priced ? '—' : `$${activeCost.toFixed(activeCost<1?3:2)}${unpriced?'*':''}`
  const averages = running.filter(a=>a.tps.avgTps>0)
  const avg = averages.length ? (averages.reduce((n,a)=>n+a.tps.avgTps,0)/averages.length).toFixed(1) : '—'
  const series = Array.from({length:60}, (_,i) => running.reduce((n,a)=>n+(a.outSeries?.[i] || 0),0))
  const peak = Math.max(1,...series)
  const points = series.map((value,i)=>`${i * 100 / 59},${40 - value * 36 / peak}`).join(' ')
  const input = running.reduce((n,a)=>n+a.tokens.input,0)
  const cache = running.reduce((n,a)=>n+a.tokens.cacheRead+a.tokens.cacheWrite,0)
  const output = running.reduce((n,a)=>n+a.tokens.output+a.tokens.reasoning,0)
  const mixTotal = input+cache+output
  const list = buildLiveWorkspaceGroups(s.live.agents, s.live.subagents).map(group => {
    const renderSubagentDetails = (key: string, count: number, content: string): string =>
      `<details class="subagent-group" data-subagents="${esc(key)}" ${closedSubagents.has(key) ? '' : 'open'}><summary class="subagent-heading">Subagents <span class="muted tiny">(${count})</span></summary>${content}</details>`
    const renderDoneNode = (node: LiveTreeNode): string => {
      const children = node.doneChildren.map(renderDoneNode).join('')
      const subagents = children ? renderSubagentDetails(`${group.key}:done:${node.card.sessionKey}`, node.doneCount || node.doneChildren.length, children) : ''
      return agent(node.card, node.isChild) + subagents
    }
    const renderDoneSection = (nodes: LiveTreeNode[], count: number, scope: string): string => {
      if (!nodes.length) return ''
      const doneKey = `${group.key}:${scope}`
      return `<details class="done-group" data-done="${esc(doneKey)}" ${openDoneGroups.has(doneKey) ? 'open' : ''}><summary>Done (${count})</summary>${nodes.map(renderDoneNode).join('')}</details>`
    }
    const renderSubagentSection = (node: LiveTreeNode): string => {
      const hasChildren = node.activeChildren.length > 0 || node.doneChildren.length > 0
      if (!hasChildren) return ''
      const childCount = node.activeChildren.length + node.doneCount
      const content = `${node.activeChildren.map(renderActiveNode).join('')}${node.doneChildren.map(renderDoneNode).join('')}`
      return renderSubagentDetails(`${group.key}:active:${node.card.sessionKey}`, childCount, content)
    }
    const renderActiveNode = (node: LiveTreeNode): string =>
      agent(node.card, node.isChild, node.standby) + renderSubagentSection(node)
    const collectGroupCost = (nodes: LiveTreeNode[]): { costUsd: number; priced: boolean; unpriced: boolean } => {
      let costUsd = 0, priced = false, unpriced = false
      const visit = (n: LiveTreeNode) => {
        const t = n.card.tokens
        costUsd += t.costUsd
        if (t.total > 0 && !t.costUnavailable) priced = true
        if (t.costUnavailable || t.hasUnpricedCost) unpriced = true
        n.activeChildren.forEach(visit)
        n.doneChildren.forEach(visit)
      }
      nodes.forEach(visit)
      return { costUsd, priced, unpriced }
    }
    const aCost = collectGroupCost(group.active)
    const dCost = collectGroupCost(group.done)
    const gCostUsd = aCost.costUsd + dCost.costUsd
    const gPriced = aCost.priced || dCost.priced
    const gUnpriced = aCost.unpriced || dCost.unpriced
    const gCostLabel = gUnpriced && !gPriced ? '—' : `$${gCostUsd.toFixed(gCostUsd < 1 ? 3 : 2)}${gUnpriced ? '*' : ''}`
    return `<details class="group" data-group="${esc(group.key)}" ${closedGroups.has(group.key) ? '' : 'open'}><summary><span>⌁ ${esc(group.workspaceName)} <span class="muted tiny">· ${group.activeCount} active</span></span><span class="summary-right">${worktreeHoverBadge(group.projectName, group.workspaceName, group.workspacePath)}<span class="gold mono">${gCostLabel}</span></span></summary>${group.active.map(renderActiveNode).join('')}${renderDoneSection(group.done, group.doneCount, 'root')}</details>`
  }).join('')
  const unknownList = unknown.map(a=>`<div class="card unknown-agent" style="--row-color:${agentColor(a.agent || '')}"><div class="row"><b>${esc(a.title || a.agent || 'Unknown agent')}</b><span class="tiny muted">${esc(a.state)}</span></div><div class="detail tiny">◈ ${text(a.agent)} · Model — · Effort —</div><div class="detail tiny muted">${text(a.workspacePath?.split('/').filter(Boolean).at(-1))} · Tokens — · Cost —</div></div>`).join('')
  return `<div class="row"><span class="label">Project activity</span><span class="live-indicator"><span>●</span> ${running.length + unknown.filter(a=>a.state!=='done').length} active</span></div><div class="live-overview"><div class="live-hero"><div class="live-hero-main"><span class="live-caption">Live throughput</span><div class="live-rate mono">${running.reduce((n,a)=>n+a.liveOutRate,0).toFixed(1)} <small>tok/s</small></div></div><div class="live-hero-side"><div><span class="live-caption">Active sessions</span><strong class="live-session mono">${running.length + unknown.filter(a=>a.state!=='done').length}</strong></div><div><span class="live-caption">Active tokens</span><strong class="live-tokens mono">${num(activeTokens)}</strong></div></div></div><svg class="live-graph" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Output speed over the last 60 seconds"><defs><linearGradient id="live-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#35d9aa" stop-opacity=".25"/><stop offset="1" stop-color="#35d9aa" stop-opacity="0"/></linearGradient></defs><polygon points="0,40 ${points} 100,40" fill="url(#live-fill)"/><polyline points="${points}" fill="none" stroke="var(--accent)" stroke-width="1.7" vector-effect="non-scaling-stroke"/></svg><div class="row live-foot"><span>Peak <b>${peak===1&&!series.some(Boolean)?'0.0':peak.toFixed(1)}</b> · Avg <b>${avg}</b> tok/s</span><span class="live-cost mono">${activeCostLabel} <small>active cost</small></span></div><div class="token-mix"><span style="width:${mixTotal?100*input/mixTotal:0}%;background:#55b1ff"></span><span style="width:${mixTotal?100*cache/mixTotal:0}%;background:#ac8bff"></span><span style="width:${mixTotal?100*output/mixTotal:0}%;background:#35d9aa"></span></div><div class="row live-mix"><span><i class="mix-dot input-dot"></i>In ${num(input)} &nbsp; <i class="mix-dot cache-dot"></i>Cache ${num(cache)} &nbsp; <i class="mix-dot output-dot"></i>Out ${num(output)}</span><span>${mixTotal?Math.round(cache/mixTotal*100)+'%':'—'}</span></div></div>${unknown.length?'<p class="note tiny">Usage totals exclude unsupported agents.</p>':''}<div class="label" style="margin-top:22px">Active & recent agents</div>${list}${unknownList || (!list ? '<p class="empty">No agents are available for this project.</p>' : '')}`
}
const fmtBytes = (b: number) => b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / (1024 * 1024)).toFixed(2)} MB`
const toDatetimeLocal = (ms: number) => {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function statsRangeBounds(range: StatsRange): { startMs: number | null; endMs: number | null } {
  const now = Date.now()
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  if (range === 'day') return { startMs: today.getTime(), endMs: now + 1 }
  if (range === 'week') {
    const start = new Date(today)
    start.setDate(start.getDate() - 6)
    return { startMs: start.getTime(), endMs: now + 1 }
  }
  if (range === 'month') {
    const start = new Date(today)
    start.setDate(start.getDate() - 29)
    return { startMs: start.getTime(), endMs: now + 1 }
  }
  const s = statsCustomStart ? Date.parse(statsCustomStart) : NaN
  const e = statsCustomEnd ? Date.parse(statsCustomEnd) : NaN
  return {
    startMs: Number.isFinite(s) ? s : today.getTime(),
    endMs: Number.isFinite(e) ? e : now + 1
  }
}
function exportRangeBounds(): { startMs: number | null; endMs: number | null } {
  const now = Date.now()
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  if (exportRange === 'today') return { startMs: today.getTime(), endMs: now + 1 }
  if (exportRange === 'yesterday') {
    const y = new Date(today)
    y.setDate(y.getDate() - 1)
    return { startMs: y.getTime(), endMs: today.getTime() }
  }
  if (exportRange === 'last_week') {
    const s = new Date(today)
    s.setDate(s.getDate() - 6)
    return { startMs: s.getTime(), endMs: now + 1 }
  }
  if (exportRange === 'last_month') {
    const s = new Date(today)
    s.setDate(s.getDate() - 29)
    return { startMs: s.getTime(), endMs: now + 1 }
  }
  const s = exportCustomStart ? Date.parse(exportCustomStart) : NaN
  const e = exportCustomEnd ? Date.parse(exportCustomEnd) : NaN
  return { startMs: Number.isFinite(s) ? s : null, endMs: Number.isFinite(e) ? e : null }
}
async function loadStorageInfo(): Promise<void> {
  try {
    storageInfo = await window.orca.plugin.request('storage.info', {})
    if (!statsScopeInitialized && storageInfo) {
      const saved = localStorage.getItem('token-pilot-default-scope')
      statsScope = saved === 'all' || saved === 'worktree' ? saved : storageInfo.defaultStatsScope
      statsScopeInitialized = true
    }
    if (tab === 'settings') render()
  } catch {}
}
async function refreshStats(): Promise<void> {
  const seq = ++statsQuerySeq
  statsLoading = true
  statsError = ''
  if (tab === 'stats' && !statsResult) render()
  try {
    const { startMs, endMs } = statsRangeBounds(statsRange)
    const filters = {
      ...(filterBot ? { botKeys: [filterBot] } : {}),
      ...(filterAgent ? { agents: [filterAgent] } : {}),
      ...(filterModel ? { models: [filterModel] } : {}),
      ...(statsScope === 'all' && filterProject ? { projectKeys: [filterProject] } : {})
    }
    const res = await window.orca.plugin.request('stats.query', {
      scope: statsScope,
      projectId: snapshot?.workspace.projectId ?? null,
      startMs,
      endMs,
      groupBy: statsGroupBy,
      filters,
      ...(statsGroupBy === 'agent' ? { sessionOffset: 0, sessionLimit: AGENT_PAGE_SIZE } : {})
    })
    if (seq !== statsQuerySeq) return
    statsResult = res
    statsAgentSessions = res.sessions ?? []
    statsAgentTotal = res.sessionsTotal ?? statsAgentSessions.filter(c => !c.parentSessionKey).length
    statsError = ''
  } catch (e) {
    if (seq === statsQuerySeq) statsError = String(e)
  } finally {
    if (seq === statsQuerySeq) {
      statsLoading = false
      if (tab === 'stats') render()
    }
  }
}
async function loadMoreAgentSessions(): Promise<void> {
  if (statsAgentLoadingMore || !statsResult) return
  const currentKeys = new Set(statsAgentSessions.map(c => c.sessionKey))
  const currentRoots = statsAgentSessions.filter(c => !c.parentSessionKey || c.parentSessionKey === c.sessionKey || !currentKeys.has(c.parentSessionKey)).length
  if (currentRoots >= statsAgentTotal) return
  const seq = statsQuerySeq
  statsAgentLoadingMore = true
  if (tab === 'stats') render()
  try {
    const { startMs, endMs } = statsRangeBounds(statsRange)
    const filters = {
      ...(filterBot ? { botKeys: [filterBot] } : {}),
      ...(filterAgent ? { agents: [filterAgent] } : {}),
      ...(filterModel ? { models: [filterModel] } : {}),
      ...(statsScope === 'all' && filterProject ? { projectKeys: [filterProject] } : {})
    }
    const res = await window.orca.plugin.request('stats.query', {
      scope: statsScope,
      projectId: snapshot?.workspace.projectId ?? null,
      startMs,
      endMs,
      groupBy: 'agent',
      filters,
      sessionOffset: currentRoots,
      sessionLimit: AGENT_PAGE_SIZE
    })
    if (seq !== statsQuerySeq) return
    const existing = new Set(statsAgentSessions.map(c => c.sessionKey))
    for (const c of res.sessions ?? []) {
      if (!existing.has(c.sessionKey)) {
        statsAgentSessions.push(c)
        existing.add(c.sessionKey)
      }
    }
    statsAgentTotal = res.sessionsTotal ?? statsAgentTotal
  } catch {} finally {
    statsAgentLoadingMore = false
    if (tab === 'stats') render()
  }
}
function formatShortTime(ms: number): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
function renderStatsSessionCard(
  c: StatsSessionCard,
  subByParent: Map<string, StatsSessionCard[]>,
  opts: { showProject: boolean; standalone?: boolean; isChild?: boolean }
): string {
  const children = subByParent.get(c.sessionKey) ?? []
  const effort = c.reasoningLevels.length ? ` · <b>${esc(c.reasoningLevels.join(', '))}</b>` : ''
  const cacheText = c.cacheHitPercent !== null ? `Cache ${c.cacheHitPercent}%` : 'Cache —'
  const subHtml = children.length
    ? `<details class="subagent-group"><summary class="subagent-heading">Subagents <span class="muted tiny">(${children.length})</span></summary>${children.map(ch => renderStatsSessionCard(ch, subByParent, { showProject: false, isChild: true })).join('')}</details>`
    : ''
  const leftFooter = opts.showProject
    ? `${esc(c.projectName)} / ${esc(c.workspaceName)}${c.branch ? ` · ${branchBadge(c.branch)}` : ''}`
    : branchBadge(c.branch)
  return `<div class="agent ${opts.standalone ? 'standalone' : ''} ${opts.isChild ? 'child' : ''}">
    <div class="agent-line"><span class="agent-name" title="${esc(c.title)}"><span class="agent-state state-done">✓</span> ${esc(c.title)}</span><span class="agent-cost gold mono">${cost(c.tokens)}</span></div>
    <div class="agent-line"><span class="agent-model">${icon(c.agent)} ${esc(c.providerLabel)} · ${esc(c.modelLabel)}${effort}</span><span class="agent-speed mono">${num(c.tokens.total)}</span></div>
    <div class="agent-line"><span class="agent-path tiny muted">${leftFooter}</span><span class="agent-cache tiny mono">${cacheText} · ${formatShortTime(c.updatedAt)}</span></div>
    ${subHtml}
  </div>`
}
function stats(s: DashboardSnapshot): string {
  const r = statsResult
  const fallback: PeriodSummary | undefined = statsScope === 'all' ? s.periods.all.day : s.periods.worktree.day
  const tokens = r?.tokens ?? fallback?.tokens ?? { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0 }
  const buckets = r?.buckets ?? fallback?.buckets ?? []
  const max = Math.max(1, ...buckets.map(b => b.totalTokens))
  const avail = r?.availableFilters ?? { projects: [], worktrees: [], bots: [], agents: [], models: [] }

  const barHtml = buckets.map((b, idx) => {
    const detailParts = (['claude', 'codex', 'antigravity', 'gemini'] as const)
      .filter(k => (b.byAgent?.[k] || 0) > 0)
      .map(k => `${k[0].toUpperCase() + k.slice(1)} ${num(b.byAgent[k])}`)
      .join(' · ')
    const tipCost = b.costUnavailable ? '—' : `$${b.costUsd.toFixed(b.costUsd < 1 ? 3 : 2)}`
    return `<span data-bar-idx="${idx}" data-tip-label="${esc(b.label)}" data-tip-cost="${esc(tipCost)}" data-tip-detail="${esc(`${num(b.totalTokens)} tokens${detailParts ? ` · ${detailParts}` : ''}`)}" style="height:${Math.max(1, b.totalTokens / max * 100)}%"></span>`
  }).join('')

  let breakdownHtml = ''
  if (statsLoading && !r) {
    breakdownHtml = '<p class="empty">Loading statistics…</p>'
  } else if (statsError && !r) {
    breakdownHtml = `<p class="empty">Unable to load stats: ${esc(statsError)}</p>`
  } else if (r) {
    const allCards = r.sessions ?? []
    const cardKeys = new Set(allCards.map(c => c.sessionKey))
    const subByParent = new Map<string, StatsSessionCard[]>()
    const rootCards: StatsSessionCard[] = []
    for (const c of allCards) {
      if (c.parentSessionKey && c.parentSessionKey !== c.sessionKey && cardKeys.has(c.parentSessionKey)) {
        const list = subByParent.get(c.parentSessionKey)
        if (list) list.push(c)
        else subByParent.set(c.parentSessionKey, [c])
      } else {
        rootCards.push(c)
      }
    }

    if (statsGroupBy === 'hierarchy') {
      const wtGroups = r.hierarchy.flatMap(p =>
        p.worktrees.map(w => ({
          key: w.worktreeKey,
          projectName: p.projectName,
          workspaceName: w.workspaceName,
          workspacePath: w.workspacePath,
          label: w.workspaceName,
          botName: w.botName,
          agentCount: w.agentCount,
          tokens: w.tokens,
          cards: rootCards.filter(c => c.worktreeKey === w.worktreeKey)
        }))
      )
      const q = statsProjQuery.trim().toLowerCase()
      const filteredGroups = q
        ? wtGroups.filter(g => g.label.toLowerCase().includes(q) || g.projectName.toLowerCase().includes(q) || (g.botName ?? '').toLowerCase().includes(q))
        : wtGroups
      const visibleGroups = statsProjShowAll || q ? filteredGroups : filteredGroups.slice(0, 5)
      const searchBox = wtGroups.length > 4
        ? `<input class="search-input" type="search" data-proj-search placeholder="Filter ${wtGroups.length} worktrees…" value="${esc(statsProjQuery)}">`
        : ''
      const showMoreBtn = !statsProjShowAll && !q && filteredGroups.length > 5
        ? `<button class="show-more-btn" data-proj-more>Show all ${filteredGroups.length} (+${filteredGroups.length - 5} more)</button>`
        : ''
      breakdownHtml = searchBox + (visibleGroups.map((g, idx) => {
        const headCards = g.cards.slice(0, 3)
        const tailCards = g.cards.slice(3)
        const botTag = g.botName ? ` · 🤖 ${esc(g.botName)}` : ''
        return `<details class="group" ${idx === 0 ? 'open' : ''}>
          <summary><span>⌁ <b>${esc(g.label)}</b> <span class="tiny muted">${botTag} · ${g.agentCount} agents</span></span><span class="summary-right">${worktreeHoverBadge(g.projectName, g.workspaceName, g.workspacePath)}<span class="gold mono">${cost(g.tokens)}</span></span></summary>
          ${headCards.map(c => renderStatsSessionCard(c, subByParent, { showProject: false })).join('')}
          ${tailCards.length ? `<details class="done-group"><summary>More (${tailCards.length})</summary>${tailCards.map(c => renderStatsSessionCard(c, subByParent, { showProject: false })).join('')}</details>` : ''}
        </details>`
      }).join('') || '<p class="empty">No usage in this range.</p>') + showMoreBtn
    } else if (statsGroupBy === 'bot') {
      const realBots = r.byBot.filter(b => !b.isManual)
      breakdownHtml = realBots.map((b, idx) => {
        const botWorktrees = r.hierarchy.flatMap(p => p.worktrees.filter(w => w.botKey === b.botKey))
        const wtNames = [...new Set(botWorktrees.map(w => w.workspaceName))]
        const totalAgents = botWorktrees.reduce((sum, w) => sum + w.agentCount, 0)
        const providerTotals = new Map<AgentKind, { label: string; costUsd: number }>()
        for (const w of botWorktrees) {
          for (const a of w.agents) {
            const prev = providerTotals.get(a.agent)
            if (prev) prev.costUsd += a.tokens.costUsd
            else providerTotals.set(a.agent, { label: a.providerLabel, costUsd: a.tokens.costUsd })
          }
        }
        const chips = Array.from(providerTotals.entries()).map(([ag, info]) =>
          `<span class="chip"><i class="mix-dot" style="background:${agentColor(ag)}"></i>${esc(info.label)} · $${info.costUsd.toFixed(info.costUsd < 1 ? 3 : 2)}</span>`
        ).join('')
        return `<details class="group" ${idx === 0 ? 'open' : ''} style="--provider-color:#35d9aa">
          <summary>
            <span><span class="bot-icon">🤖</span><b>${esc(b.label)}</b> <span class="tiny muted">· ${wtNames.length} wt · ${totalAgents} agents</span></span>
            <span class="gold mono">${cost(b.tokens)}</span>
          </summary>
          <div class="agent">
            <div class="row tiny muted"><span>Share of total usage</span><span class="mono">${b.sharePercent.toFixed(0)}% · ${num(b.tokens.total)}</span></div>
            <div class="quota-track"><span style="width:${Math.min(100, b.sharePercent)}%"></span></div>
            <div class="row tiny muted"><span>⌁ ${esc(wtNames.join(', '))}</span><span>${b.sessionCount} sessions</span></div>
            ${chips ? `<div class="row" style="margin-top:7px;justify-content:flex-start;flex-wrap:wrap;gap:6px">${chips}</div>` : ''}
          </div>
        </details>`
      }).join('') || '<p class="empty">No Orca bot usage in this range.</p>'
    } else if (statsGroupBy === 'agent') {
      const feedCards = statsAgentSessions.length > 0 ? statsAgentSessions : allCards
      const feedKeys = new Set(feedCards.map(c => c.sessionKey))
      const feedSubs = new Map<string, StatsSessionCard[]>()
      const feedRoots: StatsSessionCard[] = []
      for (const c of feedCards) {
        if (c.parentSessionKey && c.parentSessionKey !== c.sessionKey && feedKeys.has(c.parentSessionKey)) {
          const list = feedSubs.get(c.parentSessionKey)
          if (list) list.push(c)
          else feedSubs.set(c.parentSessionKey, [c])
        } else {
          feedRoots.push(c)
        }
      }
      const totalRoots = statsAgentTotal || feedRoots.length
      const hasMore = feedRoots.length < totalRoots
      const sentinelHtml = hasMore
        ? `<div class="agent-sentinel" data-agent-sentinel><button class="show-more-btn" style="margin-top:0" data-agent-more ${statsAgentLoadingMore ? 'disabled' : ''}>${statsAgentLoadingMore ? 'Loading…' : `Load more (${feedRoots.length} / ${totalRoots})`}</button></div>`
        : ''
      breakdownHtml = feedRoots.length
        ? `<div class="agent-scroll-box" data-agent-scroll>${feedRoots.map(c => renderStatsSessionCard(c, feedSubs, { showProject: true })).join('')}${sentinelHtml}</div>`
        : '<p class="empty">No usage in this range.</p>'
    } else {
      type ModelFamilyGroup = {
        key: string
        label: string
        agent: AgentKind
        color: string
        totalTokens: number
        costUsd: number
        costUnavailable: boolean
        hasUnpriced: boolean
        sharePercent: number
        models: Array<{ modelLabel: string; totalTokens: number; costUsd: number; costUnavailable?: boolean }>
      }
      const familyFor = (agent: AgentKind, modelLabel: string): { key: string; label: string; color: string } => {
        const m = modelLabel.toLowerCase()
        if (m.includes('gemini')) return { key: 'gemini', label: 'Gemini', color: '#38bdf8' }
        if (m.includes('claude') || m.includes('opus') || m.includes('sonnet') || m.includes('haiku')) {
          return { key: 'claude', label: 'Claude', color: '#f97316' }
        }
        if (m.includes('gpt') || m.includes('codex') || /^o[134]/.test(m)) {
          return { key: 'codex', label: 'Codex', color: '#10b981' }
        }
        if (agent === 'antigravity') return { key: 'antigravity', label: 'Antigravity', color: '#a855f7' }
        return { key: agent, label: agent[0].toUpperCase() + agent.slice(1), color: agentColor(agent) }
      }
      const families = new Map<string, ModelFamilyGroup>()
      for (const m of r.byModel) {
        if (m.tokens.total <= 0) continue
        const fam = familyFor(m.agent, m.modelLabel)
        let grp = families.get(fam.key)
        if (!grp) {
          grp = {
            key: fam.key,
            label: fam.label,
            agent: m.agent,
            color: fam.color,
            totalTokens: 0,
            costUsd: 0,
            costUnavailable: true,
            hasUnpriced: false,
            sharePercent: 0,
            models: []
          }
          families.set(fam.key, grp)
        }
        grp.totalTokens += m.tokens.total
        grp.costUsd += m.tokens.costUsd
        if (!m.tokens.costUnavailable) grp.costUnavailable = false
        if (m.tokens.costUnavailable || m.tokens.hasUnpricedCost) grp.hasUnpriced = true
        grp.sharePercent += m.sharePercent
        grp.models.push({
          modelLabel: m.modelLabel,
          totalTokens: m.tokens.total,
          costUsd: m.tokens.costUsd,
          costUnavailable: m.tokens.costUnavailable
        })
      }
      const sortedFamilies = Array.from(families.values()).sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens)
      breakdownHtml = sortedFamilies.map(fam => {
        const famCost = fam.costUnavailable ? '—' : `$${fam.costUsd.toFixed(fam.costUsd < 1 ? 3 : 2)}${fam.hasUnpriced ? '*' : ''}`
        return `<div class="quota-model-card" style="--provider-color:${fam.color}">
          <div class="row"><b>${icon(fam.agent)} ${esc(fam.label)}</b><span class="quota-pill mono">${fam.sharePercent.toFixed(0)}%</span></div>
          <div class="row" style="margin-top:8px"><span class="tiny muted">${num(fam.totalTokens)} tokens</span><strong class="gold mono">${famCost}</strong></div>
          <div class="quota-track"><span style="width:${Math.min(100, fam.sharePercent)}%"></span></div>
          ${fam.models.map(m => `<div class="model-subrow"><span class="muted">${esc(m.modelLabel)}</span><span class="mono">${num(m.totalTokens)} · <span class="gold">${m.costUnavailable ? '—' : `$${m.costUsd.toFixed(m.costUsd < 1 ? 3 : 2)}`}</span></span></div>`).join('')}
        </div>`
      }).join('') || '<p class="empty">No usage in this range.</p>'
    }
  }

  return `
    <div class="minimal-bar">
      <div class="text-tabs" role="group" aria-label="Scope">
        <button data-scope="worktree" class="${statsScope === 'worktree' ? 'active' : ''}">Active Project</button>
        <button data-scope="all" class="${statsScope === 'all' ? 'active' : ''}">All Projects</button>
      </div>
      <div class="text-tabs" role="group" aria-label="Time period">
        ${(['day', 'week', 'month', 'custom'] as StatsRange[]).map(k => `<button data-period="${k}" class="${statsRange === k ? 'active' : ''}">${{ day: 'Today', week: 'Week', month: 'Month', custom: 'Custom' }[k]}</button>`).join('')}
        <button class="filter-toggle ${statsFiltersOpen ? 'active' : ''}" data-toggle-filters>Filters ${statsFiltersOpen ? '▴' : '▾'}</button>
      </div>
    </div>
    ${statsRange === 'custom' ? `
      <div class="custom-range">
        <div><label>Start</label><input type="datetime-local" data-stats-start value="${esc(statsCustomStart || toDatetimeLocal(Date.now() - 86_400_000))}"></div>
        <div><label>End</label><input type="datetime-local" data-stats-end value="${esc(statsCustomEnd || toDatetimeLocal(Date.now()))}"></div>
      </div>
    ` : ''}
    ${statsFiltersOpen ? `
      <div class="minimal-filters">
        ${statsScope === 'all' ? `<select data-filter="project"><option value="">Project: All</option>${avail.projects.map(p => `<option value="${esc(p.key)}" ${filterProject === p.key ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select>` : ''}
        <select data-filter="bot"><option value="">Bot: All</option>${avail.bots.map(b => `<option value="${esc(b.key)}" ${filterBot === b.key ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select>
        <select data-filter="agent"><option value="">Agent: All</option>${avail.agents.map(a => `<option value="${esc(a)}" ${filterAgent === a ? 'selected' : ''}>${esc(a[0].toUpperCase() + a.slice(1))}</option>`).join('')}</select>
        <select data-filter="model"><option value="">Model: All</option>${avail.models.map(m => `<option value="${esc(m)}" ${filterModel === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
      </div>
    ` : ''}
    <div class="summary">
      <div class="metric"><small>Total tokens</small><strong class="purple mono">${num(tokens.total)}</strong></div>
      <div class="metric"><small>Estimated cost</small><strong class="gold mono">${cost(tokens)}</strong></div>
      <div class="metric"><small>Agents / Sessions</small><strong class="mono">${r ? `${r.agentCount} / ${r.sessionCount}` : '—'}</strong></div>
    </div>
    <div class="card">
      <div class="row"><span class="label">Tokens over time</span><span class="tiny muted">Hover bars</span></div>
      <div class="bargraph-wrap">
        <div class="floating-tip" id="statsFloatingTip" hidden>
          <div class="row"><b id="tipLabel"></b><span class="gold mono" id="tipCost"></span></div>
          <div class="muted" id="tipDetail" style="margin-top:2px"></div>
        </div>
        <div class="bargraph" data-stats-bars>${barHtml}</div>
      </div>
      <div class="row tiny muted"><span>${esc(buckets[0]?.label || '')}</span><span>${esc(buckets.at(-1)?.label || '')}</span></div>
    </div>
    <div class="card">
      <span class="label">Token mix</span>
      <div class="stats-mix"><i style="flex:${tokens.input}"></i><i style="flex:${tokens.cacheRead + tokens.cacheWrite}"></i><i style="flex:${tokens.output + tokens.reasoning}"></i></div>
      <div class="mix-legend">
        <span><i class="mix-dot input-dot"></i>Input <b class="mono">${num(tokens.input)}</b></span>
        <span><i class="mix-dot cache-dot"></i>Cache <b class="mono">${num(tokens.cacheRead + tokens.cacheWrite)}</b></span>
        <span><i class="mix-dot output-dot"></i>Output <b class="mono">${num(tokens.output + tokens.reasoning)}</b></span>
      </div>
    </div>
    <div class="minimal-bar" style="margin-top:14px;border-bottom:0;margin-bottom:0">
      <span class="label">Breakdown</span>
      <div class="text-tabs" role="group" aria-label="Group by">
        ${(['hierarchy', 'bot', 'agent', 'model'] as StatsGroupBy[]).map(g => `<button data-groupby="${g}" class="${statsGroupBy === g ? 'active' : ''}">${{ hierarchy: 'Project', bot: 'Bot', agent: 'Agent', model: 'Model' }[g]}</button>`).join('')}
      </div>
    </div>
    ${breakdownHtml}
    <p class="note tiny">Costs are estimates. * indicates partially unpriced usage.</p>`
}
function windowView(label: string, window: QuotaWindow | null, alertPercent?: number): string {
  const used = window ? Math.round(Math.max(0, Math.min(100, window.usedPercent))) : null
  const display = used === null ? null : quotaDisplay === 'remaining' ? 100 - used : used
  const severity = window ? classifyQuotaSeverity(window.usedPercent, alertPercent) : 'unavailable'
  const reset = window?.resetDescription || (window?.resetsAt ? new Date(window.resetsAt).toLocaleString() : null)
  return `<div class="quota-window quota-${severity}">
    <div class="row"><span class="quota-window-title">${esc(label)}</span><strong class="quota-value mono">${display === null ? '—' : `${display}%`}</strong></div>
    <div class="track"><span style="width:${display ?? 0}%"></span></div>
    <span class="tiny muted">${text(reset)}</span>
  </div>`
}
function quotas(s: DashboardSnapshot): string {
  const q = s.quotas
  const refreshLabel = { idle: 'Refresh', loading: 'Refreshing', success: 'Updated', error: 'Retry' }[quotaRefreshState]
  const windows = (session: QuotaWindow | null, weekly: QuotaWindow | null) =>
    `<div class="row">${windowView('5-hour window', session, q?.alertPercent)}${windowView('Weekly', weekly, q?.alertPercent)}</div>`
  return `<div class="row quota-heading">
    <span class="label">Connected accounts</span>
    <div class="quota-controls">
      <select class="quota-display" data-quota-display aria-label="Quota display">
        <option value="used" ${quotaDisplay === 'used' ? 'selected' : ''}>Used</option>
        <option value="remaining" ${quotaDisplay === 'remaining' ? 'selected' : ''}>Remaining</option>
      </select>
      <button class="refresh refresh-${quotaRefreshState}" data-action="refresh" ${quotaRefreshState === 'loading' ? 'disabled' : ''} aria-live="polite">
        <span class="refresh-icon">${quotaRefreshState === 'success' ? '✓' : '↻'}</span> ${refreshLabel}
      </button>
    </div>
  </div>${q?.providers.map(p => `<div class="card quota-provider quota-${esc(p.provider)}">
    <div class="row"><b>${icon(p.provider)} ${esc(p.label)}</b><span class="tiny muted">${esc(p.status)}</span></div>
    <p class="tiny muted">${text(p.accountEmail)} · ${text(p.authKind)}</p>
    ${p.pools.length ? p.pools.map(pool => `<p class="label">${esc(pool.label)}</p>${windows(pool.session, pool.weekly)}`).join('')
      : windows(p.session, p.weekly)}
  </div>`).join('') || '<p class="empty">Quota information is unavailable.</p>'}`
}
function skillsView(s: DashboardSnapshot): string {
  const rows = s.skillUsage ?? []
  const names = [...new Set(rows.map(r => r.name))].sort()
  const totalInvocations = rows.reduce((n, r) => n + r.count, 0)
  const agSource = s.skillSources?.find(src => src.agent === 'antigravity')
  const sourceNote = agSource?.status === 'unavailable'
    ? `<p class="note tiny">Antigravity skill tracking is unavailable (${esc(agSource.reason || 'source unavailable')}).</p>`
    : agSource?.status === 'partial'
      ? `<p class="note tiny">Antigravity skill tracking has partial coverage (${esc(agSource.reason || 'partial data')}).</p>`
      : ''
  const groups = (allSkills ? names : names.slice(0, 4)).map(name => {
    const matches = rows.filter(r => r.name === name)
    const total = matches.reduce((n,r)=>n+r.count,0)
    return `<details class="group" data-skill="${esc(name)}" ${closedSkills.has(name) ? '' : 'open'}><summary><span class="purple skill-name">◇ ${esc(name)}</span><span class="skill-use-count"><strong class="mono">${total}</strong> <small>${total === 1 ? 'use' : 'uses'}</small></span></summary>${matches.map(r => {
      const wt = r.worktree || 'Worktree unavailable'
      const workerText = r.agent === 'antigravity'
        ? ` · ${r.worker ? `Worker ${r.worker}` : 'Worker unavailable'}${r.parentSessionId ? ` · Parent ${r.parentSessionId}` : ''}`
        : ''
      return `<div class="agent"><div class="agent-line"><span class="agent-name">${esc(r.title || r.agent)}</span></div><div class="agent-line"><span class="agent-model">${icon(r.agent)} ${esc(r.agent)}</span></div><div class="agent-line"><span class="agent-path tiny muted">${text(wt + workerText)}</span></div></div>`
    }).join('')}</details>`
  }).join('')
  const skillTotals = names.map(name => ({
    name,
    total: rows.filter(r => r.name === name).reduce((n, r) => n + r.count, 0)
  })).sort((a, b) => b.total - a.total)
  const topSkillMax = Math.max(1, skillTotals[0]?.total ?? 1)
  const intensityChart = skillTotals.length ? `<div class="card"><div class="row"><span class="label">Skill usage intensity</span><span class="tiny muted">${num(totalInvocations)} total</span></div>${skillTotals.slice(0, 6).map(item => `<div class="skill-chart-row"><div class="row tiny"><b>◇ ${esc(item.name)}</b><span class="mono">${item.total} (${totalInvocations ? Math.round(item.total / totalInvocations * 100) : 0}%)</span></div><div class="skill-track"><span style="width:${Math.max(4, item.total / topSkillMax * 100)}%"></span></div></div>`).join('')}</div>` : ''
  return `${allSkills ? '<button class="back" data-skills-page="summary">← Skills</button><div class="label">All skills</div>' : '<div class="label">Skills & agents</div>'}<div class="summary"><div class="metric"><small>Unique skills</small><strong class="purple mono">${num(names.length)}</strong></div><div class="metric"><small>Invocations</small><strong class="skill-invocations mono">${num(totalInvocations)}</strong></div></div>${intensityChart}<p class="note tiny">Worktree &amp; task details</p>${sourceNote}${groups || '<p class="empty">No skill usage observed yet.</p>'}${!allSkills && names.length > 4 ? '<button class="panel-button" data-skills-page="all">View all</button>' : ''}`
}
function settingsResetCard(kind: ResetKind): string {
  const skill = kind === 'skills'
  const title = skill ? 'Skill usage' : 'Project statistics'
  const action = skill ? 'Reset' : 'Reset Stats'
  const label = skill ? 'Reset skill usage' : 'Reset Stats'
  const description = skill ? 'entire skill list and all invocation counters' : 'token, cost, and session statistics'
  const future = skill ? 'Only new invocations will count after the reset.' : 'Only new usage will count after the reset.'
  const confirming = confirmReset === kind
  return `<div class="card">
    <div class="row"><b>${title}</b><button class="panel-button" data-reset-kind="${kind}" data-reset-action="show" ${!snapshot?.workspace.projectId || confirmReset || resetting ? 'disabled' : ''}>${action}</button></div>
    ${confirming ? `<p class="note">Clear the ${description} for <b>${esc(snapshot?.workspace.project)}</b>? ${future}</p>
      <div class="font-controls"><button class="panel-button" data-reset-kind="${kind}" data-reset-action="confirm">${label}</button><button class="panel-button" data-reset-kind="${kind}" data-reset-action="cancel">Cancel</button></div>` : ''}
    <div role="status">${resetting === kind || resetMessage?.kind === kind
      ? `<p class="note tiny">${resetting === kind ? 'Resetting…' : esc(resetMessage?.text)}</p>` : ''}</div>
  </div>`
}
function settingsView(): string {
  const savedDefaultScope = (() => { try { return localStorage.getItem('token-pilot-default-scope') } catch { return null } })()
  const activeDefaultScope = savedDefaultScope === 'all' || savedDefaultScope === 'worktree' ? savedDefaultScope : (storageInfo?.defaultStatsScope ?? 'worktree')
  const availProjects = statsResult?.availableFilters.projects ?? []
  const availBots = statsResult?.availableFilters.bots ?? []
  return `<div class="label">Panel settings</div>
    <div class="card font-setting"><div class="row"><div><b>Text size</b><div class="tiny muted">Applies to this panel</div></div><div class="font-controls"><button data-font="down" aria-label="Decrease text size" ${fontLevel===0?'disabled':''}>−</button><span>${fontLevel+1} / 3</span><button data-font="up" aria-label="Increase text size" ${fontLevel===2?'disabled':''}>+</button></div></div></div>
    <div class="card"><label class="row"><b>Theme</b><select class="panel-button" data-theme-picker>${themes.map(([id,label]) => `<option value="${id}" ${theme === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label></div>
    <div class="card"><label class="row"><div><b>Default Stats scope</b><div class="tiny muted">Used when opening Stats</div></div><select class="panel-button" data-default-scope><option value="worktree" ${activeDefaultScope === 'worktree' ? 'selected' : ''}>Active Project</option><option value="all" ${activeDefaultScope === 'all' ? 'selected' : ''}>All Projects</option></select></label></div>
    <div class="card">
      <div class="row"><div><b>Data storage</b><div class="tiny muted">${storageInfo ? `${fmtBytes(storageInfo.totalBytes)} used · ${storageInfo.sessionCount} sessions · ${storageInfo.monthCount} months` : 'Loading…'}</div></div><button class="panel-button" data-prune-action="${confirmPrune ? 'cancel' : 'show'}" ${pruning || !storageInfo?.monthCount ? 'disabled' : ''}>Prune &gt;6m</button></div>
      ${confirmPrune ? `<p class="note">Delete archived months older than 6 months? Active project stats from the last 6 months stay intact.</p><div class="font-controls"><button class="panel-button" data-prune-action="confirm">Confirm prune</button><button class="panel-button" data-prune-action="cancel">Cancel</button></div>` : ''}
      ${pruneMessage ? `<p class="note tiny">${esc(pruneMessage)}</p>` : ''}
    </div>
    <div class="card">
      <div class="row"><div><b>Export usage data</b><div class="tiny muted">CSV · JSON · Markdown</div></div><button class="panel-button" data-export-toggle>${exportExpanded ? 'Close' : 'Export'}</button></div>
      ${exportExpanded ? `<div class="export-body">
        <div class="field-row"><span class="tiny muted">Range</span><select data-export-field="range"><option value="today" ${exportRange==='today'?'selected':''}>Today</option><option value="yesterday" ${exportRange==='yesterday'?'selected':''}>Yesterday</option><option value="last_week" ${exportRange==='last_week'?'selected':''}>Last Week</option><option value="last_month" ${exportRange==='last_month'?'selected':''}>Last Month</option><option value="custom" ${exportRange==='custom'?'selected':''}>Custom</option></select></div>
        ${exportRange === 'custom' ? `<div class="custom-range" style="border-bottom:0;padding:4px 0"><div><label>From</label><input type="datetime-local" data-export-start value="${esc(exportCustomStart || toDatetimeLocal(Date.now() - 7 * 86_400_000))}"></div><div><label>To</label><input type="datetime-local" data-export-end value="${esc(exportCustomEnd || toDatetimeLocal(Date.now()))}"></div></div>` : ''}
        <div class="field-row"><span class="tiny muted">Scope</span><select data-export-field="scope"><option value="active" ${exportScope==='active'?'selected':''}>Active project</option><option value="all" ${exportScope==='all'?'selected':''}>All projects</option><option value="select" ${exportScope==='select'?'selected':''}>Select project…</option></select></div>
        ${exportScope === 'select' ? `<div class="field-row"><span class="tiny muted">Project</span><select data-export-field="project">${availProjects.map(p => `<option value="${esc(p.key)}" ${exportProjectKey === p.key ? 'selected' : ''}>${esc(p.label)}</option>`).join('') || `<option value="">${esc(snapshot?.workspace.project || 'Current')}</option>`}</select></div>` : ''}
        <div class="field-row"><span class="tiny muted">Bot</span><select data-export-field="botMode"><option value="all" ${exportBotMode==='all'?'selected':''}>All bots</option><option value="custom" ${exportBotMode==='custom'?'selected':''}>Custom…</option></select></div>
        ${exportBotMode === 'custom' ? `<div class="field-row"><span class="tiny muted">Select bot</span><select data-export-field="botKey">${availBots.map(b => `<option value="${esc(b.key)}" ${exportBotKey === b.key ? 'selected' : ''}>${esc(b.label)}</option>`).join('') || '<option value="__manual__">Manual workspace</option>'}</select></div>` : ''}
        <div class="field-row"><span class="tiny muted">Content &amp; Format</span><div class="font-controls"><select class="panel-button" data-export-field="content"><option value="summary" ${exportContent==='summary'?'selected':''}>Summary</option><option value="sessions" ${exportContent==='sessions'?'selected':''}>Sessions</option></select><select class="panel-button" data-export-field="format"><option value="csv" ${exportFormat==='csv'?'selected':''}>CSV</option><option value="json" ${exportFormat==='json'?'selected':''}>JSON</option><option value="markdown" ${exportFormat==='markdown'?'selected':''}>Markdown</option></select></div></div>
        <div class="row" style="margin-top:10px"><button class="panel-button" data-export-run="copy" ${exportBusy?'disabled':''}>Copy</button><button class="panel-button" data-export-run="download" ${exportBusy?'disabled':''}>${exportBusy ? 'Exporting…' : 'Download'}</button></div>
        ${exportStatus ? `<p class="note tiny">${esc(exportStatus)}</p>` : ''}
      </div>` : ''}
    </div>
    ${settingsResetCard('stats')}
    ${settingsResetCard('skills')}`
}
function collectLiveLayout(): Map<string, number> {
  const positions = new Map<string, number>()
  root.querySelectorAll<HTMLElement>('.agent-open[data-agent]').forEach(btn => {
    const card = btn.closest<HTMLElement>('.agent') ?? btn
    const key = btn.dataset.agent
    const rect = card.getBoundingClientRect()
    if (key && rect.height > 0) positions.set(`agent:${key}`, rect.top)
  })
  root.querySelectorAll<HTMLElement>('details[data-done] > summary').forEach(summary => {
    const key = summary.parentElement?.dataset.done
    const rect = summary.getBoundingClientRect()
    if (key && rect.height > 0) positions.set(`done:${key}`, rect.top)
  })
  root.querySelectorAll<HTMLElement>('details[data-group] > summary').forEach(summary => {
    const key = summary.parentElement?.dataset.group
    const rect = summary.getBoundingClientRect()
    if (key && rect.height > 0) positions.set(`group:${key}`, rect.top)
  })
  root.querySelectorAll<HTMLElement>('details[data-subagents] > summary').forEach(summary => {
    const key = summary.parentElement?.dataset.subagents
    const rect = summary.getBoundingClientRect()
    if (key && rect.height > 0) positions.set(`subagents:${key}`, rect.top)
  })
  return positions
}

function animateLiveLayout(prev: Map<string, number>): void {
  const easing = 'cubic-bezier(0.22, 1, 0.36, 1)'
  const flip = (el: HTMLElement, key: string, allowEnter = false) => {
    const rect = el.getBoundingClientRect()
    if (rect.height <= 0) return
    const prevTop = prev.get(key)
    if (prevTop === undefined) {
      if (!allowEnter) return
      el.animate(
        [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 380, delay: 60, fill: 'backwards', easing },
      )
      return
    }
    const deltaY = prevTop - rect.top
    if (Math.abs(deltaY) <= 1) return
    el.style.position = 'relative'
    el.style.zIndex = deltaY > 0 ? '3' : '2'
    const anim = el.animate(
      [{ transform: `translateY(${deltaY}px)` }, { transform: 'translateY(0)' }],
      { duration: 460, delay: 60, fill: 'backwards', easing },
    )
    anim.onfinish = () => {
      el.style.position = ''
      el.style.zIndex = ''
    }
  }
  root.querySelectorAll<HTMLElement>('.agent-open[data-agent]').forEach(btn => {
    const card = btn.closest<HTMLElement>('.agent') ?? btn
    const key = btn.dataset.agent
    if (key) flip(card, `agent:${key}`, !card.closest('details.done-group'))
  })
  root.querySelectorAll<HTMLElement>('details[data-done] > summary').forEach(summary => {
    const key = summary.parentElement?.dataset.done
    if (key) flip(summary, `done:${key}`)
  })
  root.querySelectorAll<HTMLElement>('details[data-group] > summary').forEach(summary => {
    const key = summary.parentElement?.dataset.group
    if (key) flip(summary, `group:${key}`)
  })
  root.querySelectorAll<HTMLElement>('details[data-subagents] > summary').forEach(summary => {
    const key = summary.parentElement?.dataset.subagents
    if (key) flip(summary, `subagents:${key}`)
  })
}

function render(): void {
  const tabs: [Tab,string][] = [['live','Live'],['stats','Stats'],['quotas','Quotas'],['skills','Skills'],['settings','Settings']]
  let body = '<p class="empty">Loading…</p>'
  if(tab==='settings') body=settingsView()
  else if(failure&&!snapshot) body=`<p class="empty">Unable to load data: ${esc(failure)}</p>`
  else if (snapshot) {
    if(tab==='quotas') body=quotas(snapshot)
    else if(tab==='skills') body=skillsView(snapshot)
    else if(!snapshot.workspace.project) body='<p class="empty">Select a project to see its agents and usage.</p>'
    else if(tab==='live') body=selectedAgentKey ? (detailAgent ? detail(detailAgent) : '<p class="empty">Agent details are unavailable.</p>') : live(snapshot)
    else if(tab==='stats') body=stats(snapshot)
    else body=''
  }
  const prevAgentScroll = root.querySelector<HTMLElement>('[data-agent-scroll]')?.scrollTop ?? 0
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const isLiveList = tab === 'live' && !selectedAgentKey
  const prevPositions = isLiveList && !reduceMotion ? collectLiveLayout() : new Map<string, number>()
  root.innerHTML=`<header><strong>Token Pilot</strong><small>◈ ${text(snapshot?.workspace.project)} · Project</small></header><nav aria-label="Dashboard sections">${tabs.map(([id,label])=>`<button data-tab="${id}" class="${tab===id?'active':''}" ${tab===id?'aria-current="page"':''}>${label}</button>`).join('')}</nav><section class="tab-${tab} ${animateTab?'tab-enter':''}">${body}</section>`
  if (prevPositions.size > 0 && isLiveList && !reduceMotion) animateLiveLayout(prevPositions)
  animateTab = false
  if (agentScrollObserver) { agentScrollObserver.disconnect(); agentScrollObserver = null }
  if (tab === 'stats' && statsGroupBy === 'agent') {
    const scrollBox = root.querySelector<HTMLElement>('[data-agent-scroll]')
    if (scrollBox && prevAgentScroll > 0) scrollBox.scrollTop = prevAgentScroll
    const sentinel = root.querySelector<HTMLElement>('[data-agent-sentinel]')
    if (scrollBox && sentinel && 'IntersectionObserver' in window) {
      agentScrollObserver = new IntersectionObserver((entries) => {
        if (entries.some(e => e.isIntersecting)) void loadMoreAgentSessions()
      }, { root: scrollBox, threshold: 0.1 })
      agentScrollObserver.observe(sentinel)
    }
  }
}
root.addEventListener('toggle', event=>{const el=event.target as HTMLDetailsElement;if(!el.isConnected)return;if(el.dataset.skill){if(el.open)closedSkills.delete(el.dataset.skill);else closedSkills.add(el.dataset.skill)}else if(el.matches('details[data-group]')){const key=el.dataset.group!;if(el.open)closedGroups.delete(key);else closedGroups.add(key)}else if(el.matches('details[data-done]')){const key=el.dataset.done!;if(el.open)openDoneGroups.add(key);else openDoneGroups.delete(key)}else if(el.matches('details[data-subagents]')){const key=el.dataset.subagents!;if(el.open)closedSubagents.delete(key);else closedSubagents.add(key)}},true)
const wtPopover = document.createElement('div')
wtPopover.className = 'wt-popover'
wtPopover.hidden = true
document.body.appendChild(wtPopover)

root.addEventListener('mouseover', event => {
  const wtBadge = (event.target as HTMLElement).closest<HTMLElement>('.wt-badge[data-wt-name]')
  if (wtBadge) {
    const rect = wtBadge.getBoundingClientRect()
    wtPopover.innerHTML = `Project: <b>${esc(wtBadge.dataset.wtProject || '—')}</b> · Worktree: <b>${esc(wtBadge.dataset.wtName || '')}</b>`
    const topPos = rect.top < 36 ? rect.bottom + 6 : rect.top - 28
    wtPopover.style.top = `${Math.max(4, topPos)}px`
    wtPopover.style.right = `${Math.max(4, window.innerWidth - rect.right)}px`
    wtPopover.hidden = false
    return
  }
  const bar = (event.target as HTMLElement).closest<HTMLElement>('[data-stats-bars] > span[data-bar-idx]')
  if (!bar) return
  const tip = document.getElementById('statsFloatingTip')
  const tipLabel = document.getElementById('tipLabel')
  const tipCost = document.getElementById('tipCost')
  const tipDetail = document.getElementById('tipDetail')
  if (!tip || !tipLabel || !tipCost || !tipDetail) return
  tipLabel.textContent = bar.dataset.tipLabel || ''
  tipCost.textContent = bar.dataset.tipCost || ''
  tipDetail.textContent = bar.dataset.tipDetail || ''
  tip.hidden = false
})
root.addEventListener('mouseout', event => {
  const wtBadge = (event.target as HTMLElement).closest('.wt-badge[data-wt-name]')
  const related = event.relatedTarget as HTMLElement | null
  if (wtBadge && (!related || !wtBadge.contains(related))) {
    wtPopover.hidden = true
  }
  const bars = (event.target as HTMLElement).closest('[data-stats-bars]')
  if (bars && (!related || !bars.contains(related))) {
    const tip = document.getElementById('statsFloatingTip')
    if (tip) tip.hidden = true
  }
})
root.addEventListener('click', async event => {
  const target = event.target as HTMLElement
  const tabButton = target.closest<HTMLElement>('[data-tab]')
  const scopeButton = target.closest<HTMLElement>('[data-scope]')
  const periodButton = target.closest<HTMLElement>('[data-period]')
  const groupButton = target.closest<HTMLElement>('[data-groupby]')
  const agentButton = target.closest<HTMLElement>('[data-agent]')
  const fontButton = target.closest<HTMLElement>('[data-font]')
  const summary = target.closest<HTMLElement>('details.group > summary, details.done-group > summary, details.subagent-group > summary')
  if (summary) {
    const details = summary.parentElement as HTMLDetailsElement
    if (details.open && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      event.preventDefault()
      details.classList.add('closing')
      window.setTimeout(() => { if (details.isConnected) { details.open = false; details.classList.remove('closing') } }, 160)
    }
    return
  }
  if (fontButton) {
    fontLevel = Math.min(2, Math.max(0, fontLevel + (fontButton.dataset.font === 'up' ? 1 : -1)))
    try { localStorage.setItem('token-pilot-font-level', String(fontLevel)) } catch {}
    applyFontSize(); render()
  } else if (tabButton) {
    const next = tabButton.dataset.tab as Tab
    animateTab = tab !== next; tab = next; allSkills = false; confirmReset = null; confirmPrune = false; selectedAgentKey = null; detailAgent = null
    render()
    if (next === 'stats') void refreshStats()
    if (next === 'settings') void loadStorageInfo()
  } else if (agentButton) {
    selectedAgentKey = agentButton.dataset.agent!
    detailAgent = [...(snapshot?.live.agents || []), ...(snapshot?.live.subagents || [])].find(a => a.sessionKey === selectedAgentKey) || null
    render(); void pollDetail()
  } else if (target.closest('[data-back]')) {
    selectedAgentKey = null; detailAgent = null; render()
  } else if (scopeButton) {
    const nextScope = scopeButton.dataset.scope as ScopeMode
    if (nextScope !== statsScope) {
      statsScope = nextScope
      filterProject = ''
      render(); void refreshStats()
    }
  } else if (target.closest('[data-toggle-filters]')) {
    statsFiltersOpen = !statsFiltersOpen; render()
  } else if (periodButton) {
    statsRange = periodButton.dataset.period as StatsRange
    render(); void refreshStats()
  } else if (groupButton) {
    statsGroupBy = groupButton.dataset.groupby as StatsGroupBy
    statsProjShowAll = false
    render(); void refreshStats()
  } else if (target.closest('[data-proj-more]')) {
    statsProjShowAll = true; render()
  } else if (target.closest('[data-agent-more]')) {
    void loadMoreAgentSessions()
  } else if (target.closest('[data-export-toggle]')) {
    exportExpanded = !exportExpanded; exportStatus = ''; render()
    if (exportExpanded && !statsResult) void refreshStats()
  } else if (target.closest('[data-export-run]')) {
    const mode = target.closest<HTMLElement>('[data-export-run]')?.dataset.exportRun
    if (!mode || exportBusy) return
    exportBusy = true; exportStatus = ''; render()
    try {
      const { startMs, endMs } = exportRangeBounds()
      const scope: ScopeMode = exportScope === 'all' || exportScope === 'select' ? 'all' : 'worktree'
      const selectedProj = exportProjectKey || root.querySelector<HTMLSelectElement>('[data-export-field="project"]')?.value || ''
      const selectedBot = exportBotKey || root.querySelector<HTMLSelectElement>('[data-export-field="botKey"]')?.value || ''
      const filters = {
        ...(exportScope === 'select' && selectedProj ? { projectKeys: [selectedProj] } : {}),
        ...(exportBotMode === 'custom' && selectedBot ? { botKeys: [selectedBot] } : {})
      }
      const first = await window.orca.plugin.request('stats.export', {
        scope,
        projectId: snapshot?.workspace.projectId ?? null,
        startMs,
        endMs,
        filters,
        content: exportContent,
        format: exportFormat
      })
      let fullData = first.data
      if (first.totalChunks > 1 && first.exportId) {
        for (let i = 1; i < first.totalChunks; i++) {
          const chunk = await window.orca.plugin.request('stats.exportChunk', { exportId: first.exportId, chunkIndex: i })
          fullData += chunk.data
        }
      }
      if (mode === 'copy') {
        await navigator.clipboard.writeText(fullData)
        exportStatus = `Copied ${fullData.length.toLocaleString()} chars.`
      } else {
        const blob = new Blob([fullData], { type: first.mimeType })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = first.filename
        document.body.appendChild(a)
        a.click()
        a.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        exportStatus = `Downloaded ${first.filename}.`
      }
    } catch (e) {
      exportStatus = `Export failed: ${String(e)}`
    } finally {
      exportBusy = false; render()
    }
  } else if (target.closest('[data-prune-action]')) {
    const action = target.closest<HTMLElement>('[data-prune-action]')?.dataset.pruneAction
    if (action === 'show') { confirmPrune = true; pruneMessage = ''; render() }
    else if (action === 'cancel') { confirmPrune = false; render() }
    else if (action === 'confirm' && !pruning) {
      confirmPrune = false; pruning = true; render()
      try {
        storageInfo = await window.orca.plugin.request('storage.prune', { olderThanMonths: 6 })
        pruneMessage = 'Older months pruned.'
      } catch {
        pruneMessage = 'Could not prune storage.'
      } finally { pruning = false; render() }
    }
  } else if (target.closest('[data-action="refresh"]')) {
    if (quotaRefreshState === 'loading') return
    if (quotaRefreshTimer) clearTimeout(quotaRefreshTimer)
    quotaRefreshState = 'loading'; render()
    try {
      const result = await window.orca.plugin.request('quotas.refresh', {})
      if (snapshot) snapshot = { ...snapshot, quotas: result }
      quotaRefreshState = result.source === 'error' || Boolean(result.lastError) ? 'error' : 'success'
    } catch (e) { failure = String(e); quotaRefreshState = 'error' }
    render(); quotaRefreshTimer = setTimeout(() => { quotaRefreshState = 'idle'; if (tab === 'quotas') render() }, 3000)
  }
})
root.addEventListener('input', event => {
  const target = event.target as HTMLInputElement
  if (target.matches('[data-proj-search]')) {
    const pos = target.selectionStart ?? target.value.length
    statsProjQuery = target.value
    render()
    const next = root.querySelector<HTMLInputElement>('[data-proj-search]')
    if (next) {
      next.focus()
      next.setSelectionRange(pos, pos)
    }
  }
})
root.addEventListener('change', event => {
  const picker = event.target as HTMLSelectElement | HTMLInputElement
  if (picker.matches('[data-stats-start]')) { statsCustomStart = picker.value; void refreshStats(); return }
  if (picker.matches('[data-stats-end]')) { statsCustomEnd = picker.value; void refreshStats(); return }
  if (picker.matches('[data-filter]')) {
    const key = picker.dataset.filter
    if (key === 'bot') filterBot = picker.value
    else if (key === 'agent') filterAgent = picker.value as AgentKind | ''
    else if (key === 'model') filterModel = picker.value
    else if (key === 'project') filterProject = picker.value
    void refreshStats()
    return
  }
  if (picker.matches('[data-default-scope]')) {
    const val = picker.value === 'all' ? 'all' : 'worktree'
    try { localStorage.setItem('token-pilot-default-scope', val) } catch {}
    statsScope = val
    return
  }
  if (picker.matches('[data-export-start]')) { exportCustomStart = picker.value; return }
  if (picker.matches('[data-export-end]')) { exportCustomEnd = picker.value; return }
  if (picker.matches('[data-export-field]')) {
    const f = picker.dataset.exportField
    if (f === 'range') { exportRange = picker.value as typeof exportRange; render() }
    else if (f === 'scope') {
      exportScope = picker.value as typeof exportScope
      if (exportScope === 'select' && !exportProjectKey) {
        exportProjectKey = statsResult?.availableFilters.projects[0]?.key ?? ''
      }
      render()
    }
    else if (f === 'project') exportProjectKey = picker.value
    else if (f === 'botMode') {
      exportBotMode = picker.value as typeof exportBotMode
      if (exportBotMode === 'custom' && !exportBotKey) {
        exportBotKey = statsResult?.availableFilters.bots[0]?.key ?? ''
      }
      render()
    }
    else if (f === 'botKey') exportBotKey = picker.value
    else if (f === 'content') exportContent = picker.value as StatsExportContent
    else if (f === 'format') exportFormat = picker.value as StatsExportFormat
    return
  }
  if (picker.matches('[data-quota-display]')) {
    if (picker.value !== 'used' && picker.value !== 'remaining') return
    quotaDisplay = picker.value
    try { localStorage.setItem('token-pilot-quota-display', quotaDisplay) } catch {}
    render()
    root.querySelector<HTMLSelectElement>('[data-quota-display]')?.focus()
    return
  }
  if (!picker.matches('[data-theme-picker]')) return
  const next = themes.find(([id]) => id === picker.value)?.[0]
  if (!next) return
  theme = next
  document.documentElement.dataset.theme = theme
  try { localStorage.setItem('token-pilot-theme', theme) } catch {}
})
root.addEventListener('click', async event => {
  const target = event.target as HTMLElement
  const page = target.closest<HTMLElement>('[data-skills-page]')?.dataset.skillsPage
  if (page) {
    allSkills = page === 'all'
    animateTab = true
    render()
    root.querySelector<HTMLElement>('[data-skills-page]')?.focus()
    return
  }
  const button = target.closest<HTMLElement>('[data-reset-action]')
  const kind = button?.dataset.resetKind
  const action = button?.dataset.resetAction
  const projectId = snapshot?.workspace.projectId
  if ((kind !== 'skills' && kind !== 'stats') || !projectId || resetting) return
  if (action === 'confirm' && confirmReset === kind) {
    confirmReset = null
    resetting = kind
    selectedAgentKey = null
    detailAgent = null
    render()
    const label = kind === 'skills' ? 'Skill usage' : 'Project statistics'
    try {
      const request = kind === 'skills' ? 'skills.reset' : 'stats.reset'
      acceptSnapshot(await window.orca.plugin.request(request, { projectId }))
      if (snapshot?.workspace.projectId === projectId) {
        if (kind === 'skills') closedSkills.clear()
        resetMessage = { kind, text: `${label} reset.` }
      }
    } catch {
      if (snapshot?.workspace.projectId === projectId) {
        resetMessage = { kind, text: `Could not reset ${label.toLowerCase()}. Try again.` }
      }
    } finally { resetting = null }
  } else {
    confirmReset = action === 'show' ? kind : null
    resetMessage = null
  }
  render()
  root.querySelector<HTMLElement>(`[data-reset-kind="${kind}"][data-reset-action="${confirmReset ? 'cancel' : 'show'}"]`)?.focus()
})
function acceptSnapshot(next: DashboardSnapshot): void {
  if (snapshot && next.generatedAt < snapshot.generatedAt) return
  const projectChanged = snapshot?.workspace.projectId !== next.workspace.projectId
  const workspaceChanged = snapshot?.workspace.id !== next.workspace.id
  const quotasChanged = tab === 'quotas' && (!snapshot || quotas(snapshot) !== quotas(next))
  const skillsChanged = tab === 'skills' && (
    JSON.stringify(snapshot?.skillUsage) !== JSON.stringify(next.skillUsage) ||
    JSON.stringify(snapshot?.skillSources) !== JSON.stringify(next.skillSources)
  )
  snapshot = next
  failure = ''
  if (projectChanged) { closedSkills.clear(); allSkills=false; confirmReset=null; resetMessage=null; if (tab === 'stats') void refreshStats() }
  if (workspaceChanged) { closedGroups.clear(); openDoneGroups.clear(); closedSubagents.clear(); selectedAgentKey=null; detailAgent=null }
  if (projectChanged || workspaceChanged || tab === 'live' || quotasChanged || skillsChanged) render()
}
async function refresh(): Promise<void> {if(refreshing)return;refreshing=true;try{acceptSnapshot(await window.orca.plugin.request('dashboard.get',{forceScan:false,locale:'en'}))}catch(e){failure=String(e);if(!snapshot)render()}finally{refreshing=false}}
window.orca.plugin.on('dashboard.updated', acceptSnapshot)
let detailPolling=false
async function pollDetail():Promise<void>{if(!selectedAgentKey||detailPolling)return;const key=selectedAgentKey;detailPolling=true;try{const result=await window.orca.plugin.request('agent.livePoll',{sessionKey:key});if(selectedAgentKey===key&&result.agent){detailAgent=result.agent;if(tab==='live')render()}}catch{/* Keep the last available snapshot. */}finally{detailPolling=false}}
function applyFontSize(){document.documentElement.style.setProperty('--font-scale',String([1,1.12,1.24][fontLevel]))}
document.documentElement.dataset.theme = theme
applyFontSize();render();void refresh();void loadStorageInfo();setInterval(()=>{if(!document.hidden)void refresh()},3000);setInterval(()=>{if(!document.hidden)void pollDetail()},1000)
