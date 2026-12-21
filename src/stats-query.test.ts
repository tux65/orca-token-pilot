import { assert, test } from 'orca/testing'
import type { WorkspaceRuntimeContext } from './aggregator'
import { createEmptySessionState } from './parsers'
import { PricingEngine } from './pricing'
import { buildStatsExport, queryStats } from './stats-query'

const journal = { byNativeId: new Map(), accountHomes: new Map() }
const pricing = new PricingEngine()

function makeRuntime(cutoff?: number): WorkspaceRuntimeContext {
  return {
    focusedId: 'wt-main',
    focusedName: 'main',
    focusedBranch: 'main',
    focusedPath: '/repo/chiton-main',
    knownWorkspaces: [
      { id: 'wt-main', projectId: 'proj-chiton', project: 'chiton', name: 'chiton-main', path: '/repo/chiton-main', branch: 'main' },
      { id: 'wt-feat', projectId: 'proj-chiton', project: 'chiton', name: 'chiton-feat', path: '/repo/chiton-feat', branch: 'feat' },
      { id: 'wt-other', projectId: 'proj-other', project: 'other-app', name: 'other-main', path: '/repo/other-main', branch: 'main' }
    ],
    liveAgents: [],
    botByWorkspacePath: new Map([['/repo/chiton-main', 'pilot-bot']]),
    ...(cutoff !== undefined ? { statsCutoffs: new Map([['proj-chiton', cutoff]]) } : {})
  }
}

function makeSession(opts: {
  id: string
  agent: 'claude' | 'codex' | 'antigravity'
  cwd: string
  turns: Array<{ ts: number; tokens: number; cost?: number }>
  isSubagent?: boolean
  parentSessionId?: string
  model?: string
}) {
  const st = createEmptySessionState(opts.id, opts.agent, `/logs/${opts.id}.jsonl`)
  st.cwd = opts.cwd
  st.isSubagent = Boolean(opts.isSubagent)
  if (opts.parentSessionId) st.parentSessionId = opts.parentSessionId
  st.createdAtMs = opts.turns[0].ts
  st.updatedAtMs = opts.turns[opts.turns.length - 1].ts
  st.lastMtimeMs = st.updatedAtMs
  for (const [i, t] of opts.turns.entries()) {
    st.turnsByKey.set(`t${i}`, {
      turnKey: `t${i}`,
      timestampMs: t.ts,
      input: t.tokens,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: t.tokens,
      durationSec: null,
      tps: null,
      model: opts.model ?? 'gpt-5.2',
      explicitCostUsd: t.cost ?? t.tokens / 1000
    })
  }
  return st
}

test('queryStats builds Project -> Worktree -> Bot / Agent hierarchy with accurate counts', () => {
  const t0 = Date.UTC(2026, 11, 21, 10, 0)
  const sessions = [
    makeSession({ id: 's1', agent: 'claude', cwd: '/repo/chiton-main', turns: [{ ts: t0, tokens: 500 }] }),
    makeSession({ id: 's2', agent: 'codex', cwd: '/repo/chiton-main', turns: [{ ts: t0 + 60_000, tokens: 300 }] }),
    makeSession({ id: 's3', agent: 'codex', cwd: '/repo/chiton-main', turns: [{ ts: t0 + 120_000, tokens: 200 }], isSubagent: true, parentSessionId: 's2' }),
    makeSession({ id: 's4', agent: 'antigravity', cwd: '/repo/chiton-feat', turns: [{ ts: t0 + 180_000, tokens: 400 }] }),
    makeSession({ id: 's5', agent: 'claude', cwd: '/repo/other-main', turns: [{ ts: t0 + 240_000, tokens: 900 }] })
  ]

  const active = queryStats(sessions, journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: t0 - 1000,
    endMs: t0 + 3600_000,
    groupBy: 'hierarchy'
  })

  assert.equal(active.projectCount, 1)
  assert.equal(active.worktreeCount, 2)
  assert.equal(active.sessionCount, 3)
  assert.equal(active.subagentCount, 1)
  assert.equal(active.agentCount, 4)
  assert.equal(active.tokens.total, 1400)
  assert.equal(active.hierarchy[0].projectName, 'chiton')
  assert.equal(active.hierarchy[0].worktrees.length, 2)
  assert.equal(active.hierarchy[0].worktrees[0].botName, 'pilot-bot')
  assert.equal(active.byBot.length, 2)
  assert.equal(active.sessions.length, 4)
  assert.equal(active.sessionsTotal, 4)
  const s1Card = active.sessions.find((s) => s.sessionKey === 'claude:s1')
  assert.ok(s1Card)
  assert.equal(s1Card.projectName, 'chiton')
  assert.equal(s1Card.workspaceName, 'chiton-main')
  assert.equal(s1Card.tokens.total, 500)

  const page1 = queryStats(sessions, journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: t0 - 1000,
    endMs: t0 + 3600_000,
    groupBy: 'agent',
    sessionOffset: 0,
    sessionLimit: 2
  })
  assert.equal(page1.sessionsTotal, 3)
  assert.equal(page1.sessions.filter((s) => !s.isSubagent).length, 2)

  const page2 = queryStats(sessions, journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: t0 - 1000,
    endMs: t0 + 3600_000,
    groupBy: 'agent',
    sessionOffset: 2,
    sessionLimit: 2
  })
  assert.equal(page2.sessionsTotal, 3)
  assert.equal(page2.sessions.filter((s) => !s.isSubagent).length, 1)

  const allProjects = queryStats(sessions, journal, pricing, makeRuntime(), {
    scope: 'all',
    startMs: t0 - 1000,
    endMs: t0 + 3600_000,
    groupBy: 'hierarchy'
  })
  assert.equal(allProjects.projectCount, 2)
  assert.equal(allProjects.tokens.total, 2300)
})

test('queryStats applies Date+Time filtering and adaptive bucket granularity', () => {
  const dayStart = new Date(2026, 11, 21, 0, 0).getTime()
  const h10 = new Date(2026, 11, 21, 10, 30).getTime()
  const h15 = new Date(2026, 11, 21, 15, 30).getTime()
  const sessions = [
    makeSession({
      id: 's1',
      agent: 'claude',
      cwd: '/repo/chiton-main',
      turns: [
        { ts: h10, tokens: 100 },
        { ts: h15, tokens: 250 }
      ]
    })
  ]

  const morningOnly = queryStats(sessions, journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: dayStart + 9 * 3600_000,
    endMs: dayStart + 12 * 3600_000,
    groupBy: 'hierarchy'
  })
  assert.equal(morningOnly.tokens.total, 100)
  assert.equal(morningOnly.buckets.length, 3)

  const multiDay = queryStats(sessions, journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: dayStart - 9 * 86_400_000,
    endMs: dayStart + 86_400_000,
    groupBy: 'hierarchy'
  })
  assert.equal(multiDay.buckets.length, 10)
})

test('statsCutoffs filters turns before reset in both queryStats and buildStatsExport', () => {
  const cutoff = new Date(2026, 11, 21, 12, 0).getTime()
  const sessions = [
    makeSession({
      id: 's1',
      agent: 'codex',
      cwd: '/repo/chiton-main',
      turns: [
        { ts: cutoff - 60_000, tokens: 500, cost: 0.5 },
        { ts: cutoff + 60_000, tokens: 150, cost: 0.15 }
      ]
    })
  ]

  const res = queryStats(sessions, journal, pricing, makeRuntime(cutoff), {
    scope: 'worktree',
    startMs: cutoff - 3600_000,
    endMs: cutoff + 3600_000,
    groupBy: 'hierarchy'
  })
  assert.equal(res.tokens.total, 150)
  assert.equal(res.tokens.costUsd, 0.15)

  const exp = buildStatsExport(sessions, journal, pricing, makeRuntime(cutoff), {
    scope: 'worktree',
    startMs: cutoff - 3600_000,
    endMs: cutoff + 3600_000,
    content: 'sessions',
    format: 'csv'
  })
  assert.ok(exp.content.includes(',150,'))
  assert.ok(!exp.content.includes(',500,'))
})

test('buildStatsExport formats csv, json, markdown and chunks payloads over 180 KiB', () => {
  const t0 = Date.UTC(2026, 11, 21, 10, 0)
  const sessions = Array.from({ length: 1600 }, (_, i) =>
    makeSession({
      id: `session-${i}-${'x'.repeat(60)}`,
      agent: 'claude',
      cwd: '/repo/chiton-main',
      turns: [{ ts: t0 + i * 1000, tokens: 100 }]
    })
  )

  const largeCsv = buildStatsExport(sessions, journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: t0 - 1000,
    endMs: t0 + 3600_000,
    content: 'sessions',
    format: 'csv'
  })
  assert.ok(largeCsv.chunks.length > 1)
  assert.equal(largeCsv.chunks.join(''), largeCsv.content)

  const jsonExp = buildStatsExport(sessions.slice(0, 2), journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: t0 - 1000,
    endMs: t0 + 3600_000,
    content: 'summary',
    format: 'json'
  })
  const parsed = JSON.parse(jsonExp.content) as { tokens: { total: number } }
  assert.equal(parsed.tokens.total, 200)

  const mdExp = buildStatsExport(sessions.slice(0, 2), journal, pricing, makeRuntime(), {
    scope: 'worktree',
    startMs: t0 - 1000,
    endMs: t0 + 3600_000,
    content: 'summary',
    format: 'markdown'
  })
  assert.ok(mdExp.content.includes('# Token Pilot Report'))
})
