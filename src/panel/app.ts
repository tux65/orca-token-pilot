import type {} from 'orca/frame'
import type { DashboardSnapshot, LiveAgentCard, PeriodSummary, QuotaWindow, TokenBreakdown } from '../protocol'
import { classifyQuotaSeverity } from '../protocol'
import { PROVIDER_LOGO_DATA } from './provider-logos'
import { buildLiveWorkspaceGroups, type LiveTreeNode } from './live-tree'

type Tab = 'live' | 'stats' | 'quotas' | 'skills' | 'settings'
type Period = 'day' | 'week' | 'month'
const root = document.getElementById('app')!
let tab: Tab = 'live'
let period: Period = 'day'
let breakdown: 'agent' | 'model' | 'worktree' = 'agent'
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
  return `<div class="agent ${child ? 'child' : ''} ${standby ? 'standby' : a.state==='done' ? 'is-done' : ''}"><button class="agent-open" data-agent="${esc(a.sessionKey)}" aria-label="Open statistics for ${esc(a.title)}"><div class="agent-line"><span class="agent-name" title="${esc(a.title)}">${stateIcon(a.state, standby)} ${esc(a.title)}</span><span class="agent-speed mono">${a.liveOutRate.toFixed(1)} <span class="tiny muted">tok/s</span> ›</span></div><div class="agent-line"><span class="agent-model" title="${esc(`${a.providerLabel} · ${a.modelLabel} · ${(a.reasoningLevels || []).join(', ')}`)}">${icon(a.agent)} ${text(a.providerLabel)} · ${text(a.modelLabel)} · <b>${text(a.reasoningLevels?.join(', '))}</b></span><span class="agent-cost mono"><span class="gold">${cost(a.tokens)}</span> · ${num(a.tokens.total)}</span></div><div class="agent-line"><span class="agent-path tiny muted" title="${esc(a.workspacePath || '')}">${text(a.projectName)}</span><span class="agent-cache tiny mono">Cache ${cache} · Avg ${a.tps.avgTps.toFixed(1)} tok/s ${samples.length ? `<svg class="agent-spark" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><polyline points="${spark}" fill="none" stroke="var(--accent)" stroke-width="2"/></svg>` : ''}</span></div></button></div>`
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
    return `<details class="group" data-group="${esc(group.key)}" ${closedGroups.has(group.key) ? '' : 'open'}><summary>⌁ ${esc(group.workspaceName)} <span class="muted tiny">· ${group.activeCount} active</span></summary>${group.active.map(renderActiveNode).join('')}${renderDoneSection(group.done, group.doneCount, 'root')}</details>`
  }).join('')
  const unknownList = unknown.map(a=>`<div class="card unknown-agent" style="--row-color:${agentColor(a.agent || '')}"><div class="row"><b>${esc(a.title || a.agent || 'Unknown agent')}</b><span class="tiny muted">${esc(a.state)}</span></div><div class="detail tiny">◈ ${text(a.agent)} · Model — · Effort —</div><div class="detail tiny muted">${text(a.workspacePath?.split('/').filter(Boolean).at(-1))} · Tokens — · Cost —</div></div>`).join('')
  return `<div class="row"><span class="label">Project activity</span><span class="live-indicator"><span>●</span> ${running.length + unknown.filter(a=>a.state!=='done').length} active</span></div><div class="live-overview"><div class="live-hero"><div class="live-hero-main"><span class="live-caption">Live throughput</span><div class="live-rate mono">${running.reduce((n,a)=>n+a.liveOutRate,0).toFixed(1)} <small>tok/s</small></div></div><div class="live-hero-side"><div><span class="live-caption">Active sessions</span><strong class="live-session mono">${running.length + unknown.filter(a=>a.state!=='done').length}</strong></div><div><span class="live-caption">Active tokens</span><strong class="live-tokens mono">${num(activeTokens)}</strong></div></div></div><svg class="live-graph" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Output speed over the last 60 seconds"><defs><linearGradient id="live-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#35d9aa" stop-opacity=".25"/><stop offset="1" stop-color="#35d9aa" stop-opacity="0"/></linearGradient></defs><polygon points="0,40 ${points} 100,40" fill="url(#live-fill)"/><polyline points="${points}" fill="none" stroke="var(--accent)" stroke-width="1.7" vector-effect="non-scaling-stroke"/></svg><div class="row live-foot"><span>Peak <b>${peak===1&&!series.some(Boolean)?'0.0':peak.toFixed(1)}</b> · Avg <b>${avg}</b> tok/s</span><span class="live-cost mono">${activeCostLabel} <small>active cost</small></span></div><div class="token-mix"><span style="width:${mixTotal?100*input/mixTotal:0}%;background:#55b1ff"></span><span style="width:${mixTotal?100*cache/mixTotal:0}%;background:#ac8bff"></span><span style="width:${mixTotal?100*output/mixTotal:0}%;background:#35d9aa"></span></div><div class="row live-mix"><span><i class="mix-dot input-dot"></i>In ${num(input)} &nbsp; <i class="mix-dot cache-dot"></i>Cache ${num(cache)} &nbsp; <i class="mix-dot output-dot"></i>Out ${num(output)}</span><span>${mixTotal?Math.round(cache/mixTotal*100)+'%':'—'}</span></div></div>${unknown.length?'<p class="note tiny">Usage totals exclude unsupported agents.</p>':''}<div class="label" style="margin-top:22px">Active & recent agents</div>${list}${unknownList || (!list ? '<p class="empty">No agents are available for this project.</p>' : '')}`
}
function stats(p: PeriodSummary): string {
  const max = Math.max(1,...p.buckets.map(b=>b.totalTokens))
  const rows = breakdown==='agent' ? p.byAgent.map(a=>({label:a.providerLabel,provider:a.agent,detail:a.topModel,tokens:a.tokens,share:a.sharePercent})) : breakdown==='model' ? (p.byModel || []).map(a=>({label:a.modelLabel,provider:a.agent,detail:a.providerLabel,tokens:a.tokens,share:a.sharePercent})) : (p.byProject || []).map(a=>({label:a.label,provider:'',detail:'Worktree',tokens:a.tokens,share:a.sharePercent}))
  return `<div class="stats-nav" role="group" aria-label="Time period">${(['day','week','month'] as Period[]).map(k=>`<button data-period="${k}" class="${period===k?'active':''}" aria-pressed="${period===k}">${{day:'Today',week:'Week',month:'Month'}[k]}</button>`).join('')}</div><div class="summary"><div class="metric"><small>Total tokens</small><strong class="purple mono">${num(p.tokens.total)}</strong></div><div class="metric"><small>Estimated cost</small><strong class="gold mono">${cost(p.tokens)}</strong></div><div class="metric"><small>Average speed</small><strong class="mono">${p.tps.avgTps.toFixed(1)}</strong><small>tok/s</small></div></div><div class="card"><span class="label">Tokens over time</span><div class="bargraph">${p.buckets.map(b=>`<span title="${esc(b.label)}: ${num(b.totalTokens)}" style="height:${Math.max(1,b.totalTokens/max*100)}%"></span>`).join('')}</div><div class="row tiny muted"><span>${esc(p.buckets[0]?.label || '')}</span><span>${esc(p.buckets.at(-1)?.label || '')}</span></div></div><div class="card"><span class="label">Token mix</span><div class="stats-mix"><i style="flex:${p.tokens.input}"></i><i style="flex:${p.tokens.cacheRead+p.tokens.cacheWrite}"></i><i style="flex:${p.tokens.output+p.tokens.reasoning}"></i></div><div class="detail">Input ${num(p.tokens.input)} · Cache ${num(p.tokens.cacheRead+p.tokens.cacheWrite)} · Output ${num(p.tokens.output+p.tokens.reasoning)}</div></div><div class="stats-breakdown-head"><span class="label">Usage breakdown</span><div class="stats-nav stats-subnav">${(['agent','model','worktree'] as const).map(k=>`<button data-breakdown="${k}" class="${breakdown===k?'active':''}" aria-pressed="${breakdown===k}">${k[0].toUpperCase()+k.slice(1)}</button>`).join('')}</div></div>${rows.filter(a=>a.tokens.total>0).map(a=>`<div class="card stats-provider-row" style="--row-color:${a.provider ? agentColor(a.provider) : 'var(--muted)'}"><div class="row"><b>${a.provider ? icon(a.provider) : '⌁'} ${esc(a.label)}</b><span class="gold mono">${cost(a.tokens)}</span></div><div class="track"><span style="width:${Math.min(100,a.share)}%"></span></div><div class="row tiny muted"><span>${esc(a.detail)}</span><span>${num(a.tokens.total)} · ${a.share.toFixed(0)}%</span></div></div>`).join('') || '<p class="empty">No usage in this period.</p>'}<p class="note tiny">Costs are estimates. * indicates partially unpriced usage.</p>`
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
      return `<div class="agent"><div class="agent-line"><span class="agent-name">${esc(r.title || r.agent)}</span><span class="tiny muted">${r.count} uses</span></div><div class="agent-line"><span class="agent-model">${icon(r.agent)} ${esc(r.agent)}</span></div><div class="agent-line"><span class="agent-path tiny muted">${text(wt + workerText)}</span></div></div>`
    }).join('')}</details>`
  }).join('')
  return `${allSkills ? '<button class="back" data-skills-page="summary">← Skills</button><div class="label">All skills</div>' : '<div class="label">Skills & agents</div>'}<div class="summary"><div class="metric"><small>Unique skills</small><strong class="purple mono">${num(names.length)}</strong></div><div class="metric"><small>Invocations</small><strong class="skill-invocations mono">${num(totalInvocations)}</strong></div></div><p class="note tiny">Worktree and task details are shown when available.</p>${sourceNote}${groups || '<p class="empty">No skill usage observed yet.</p>'}${!allSkills && names.length > 4 ? '<button class="panel-button" data-skills-page="all">View all</button>' : ''}`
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
  return `<div class="label">Panel settings</div>
    <div class="card font-setting"><div class="row"><div><b>Text size</b><div class="tiny muted">Applies to this panel</div></div><div class="font-controls"><button data-font="down" aria-label="Decrease text size" ${fontLevel===0?'disabled':''}>−</button><span>${fontLevel+1} / 3</span><button data-font="up" aria-label="Increase text size" ${fontLevel===2?'disabled':''}>+</button></div></div></div>
    <div class="card"><label class="row"><b>Theme</b><select class="panel-button" data-theme-picker>${themes.map(([id,label]) => `<option value="${id}" ${theme === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label></div>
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
    else if(tab==='stats') body=stats(snapshot.periods.worktree[period])
    else body=''
  }
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const isLiveList = tab === 'live' && !selectedAgentKey
  const prevPositions = isLiveList && !reduceMotion ? collectLiveLayout() : new Map<string, number>()
  root.innerHTML=`<header><strong>Token Pilot</strong><small>◈ ${text(snapshot?.workspace.project)} · Project</small></header><nav aria-label="Dashboard sections">${tabs.map(([id,label])=>`<button data-tab="${id}" class="${tab===id?'active':''}" ${tab===id?'aria-current="page"':''}>${label}</button>`).join('')}</nav><section class="tab-${tab} ${animateTab?'tab-enter':''}">${body}</section>`
  if (prevPositions.size > 0 && isLiveList && !reduceMotion) animateLiveLayout(prevPositions)
  animateTab = false
}
root.addEventListener('toggle', event=>{const el=event.target as HTMLDetailsElement;if(!el.isConnected)return;if(el.dataset.skill){if(el.open)closedSkills.delete(el.dataset.skill);else closedSkills.add(el.dataset.skill)}else if(el.matches('details[data-group]')){const key=el.dataset.group!;if(el.open)closedGroups.delete(key);else closedGroups.add(key)}else if(el.matches('details[data-done]')){const key=el.dataset.done!;if(el.open)openDoneGroups.add(key);else openDoneGroups.delete(key)}else if(el.matches('details[data-subagents]')){const key=el.dataset.subagents!;if(el.open)closedSubagents.delete(key);else closedSubagents.add(key)}},true)
root.addEventListener('click', async event => {const target=event.target as HTMLElement;const tabButton=target.closest<HTMLElement>('[data-tab]');const periodButton=target.closest<HTMLElement>('[data-period]');const breakdownButton=target.closest<HTMLElement>('[data-breakdown]');const agentButton=target.closest<HTMLElement>('[data-agent]');const fontButton=target.closest<HTMLElement>('[data-font]');const summary=target.closest<HTMLElement>('details.group > summary, details.done-group > summary, details.subagent-group > summary');if(summary){const details=summary.parentElement as HTMLDetailsElement;if(details.open&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){event.preventDefault();details.classList.add('closing');window.setTimeout(()=>{if(details.isConnected){details.open=false;details.classList.remove('closing')}},160)}return}if(fontButton){fontLevel=Math.min(2,Math.max(0,fontLevel+(fontButton.dataset.font==='up'?1:-1)));try{localStorage.setItem('token-pilot-font-level',String(fontLevel))}catch{}applyFontSize();render()}else if(tabButton){const next=tabButton.dataset.tab as Tab;animateTab=tab!==next;tab=next;allSkills=false;confirmReset=null;selectedAgentKey=null;detailAgent=null;render()}else if(agentButton){selectedAgentKey=agentButton.dataset.agent!;detailAgent=[...(snapshot?.live.agents || []),...(snapshot?.live.subagents || [])].find(a=>a.sessionKey===selectedAgentKey) || null;render();void pollDetail()}else if(target.closest('[data-back]')){selectedAgentKey=null;detailAgent=null;render()}else if(periodButton){period=periodButton.dataset.period as Period;render()}else if(breakdownButton){breakdown=breakdownButton.dataset.breakdown as typeof breakdown;render()}else if(target.closest('[data-action="refresh"]')){if(quotaRefreshState==='loading')return;if(quotaRefreshTimer)clearTimeout(quotaRefreshTimer);quotaRefreshState='loading';render();try{const result=await window.orca.plugin.request('quotas.refresh',{});if(snapshot)snapshot={...snapshot,quotas:result};quotaRefreshState=result.source==='error'||Boolean(result.lastError)?'error':'success'}catch(e){failure=String(e);quotaRefreshState='error'}render();quotaRefreshTimer=setTimeout(()=>{quotaRefreshState='idle';if(tab==='quotas')render()},3000)}})
root.addEventListener('change', event => {
  const picker = event.target as HTMLSelectElement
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
  if (projectChanged) { closedSkills.clear(); allSkills=false; confirmReset=null; resetMessage=null }
  if (workspaceChanged) { closedGroups.clear(); openDoneGroups.clear(); closedSubagents.clear(); selectedAgentKey=null; detailAgent=null }
  if (projectChanged || workspaceChanged || tab === 'live' || tab === 'stats' || quotasChanged || skillsChanged) render()
}
async function refresh(): Promise<void> {if(refreshing)return;refreshing=true;try{acceptSnapshot(await window.orca.plugin.request('dashboard.get',{forceScan:false,locale:'en'}))}catch(e){failure=String(e);if(!snapshot)render()}finally{refreshing=false}}
window.orca.plugin.on('dashboard.updated', acceptSnapshot)
let detailPolling=false
async function pollDetail():Promise<void>{if(!selectedAgentKey||detailPolling)return;const key=selectedAgentKey;detailPolling=true;try{const result=await window.orca.plugin.request('agent.livePoll',{sessionKey:key});if(selectedAgentKey===key&&result.agent){detailAgent=result.agent;if(tab==='live')render()}}catch{/* Keep the last available snapshot. */}finally{detailPolling=false}}
function applyFontSize(){document.documentElement.style.setProperty('--font-scale',String([1,1.12,1.24][fontLevel]))}
document.documentElement.dataset.theme = theme
applyFontSize();render();void refresh();setInterval(()=>{if(!document.hidden)void refresh()},3000);setInterval(()=>{if(!document.hidden)void pollDetail()},1000)
