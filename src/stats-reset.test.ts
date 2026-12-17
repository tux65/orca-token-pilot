import { assert, test } from 'orca/testing'
import { buildDashboardSnapshot, pollSingleLiveAgent, type WorkspaceRuntimeContext } from './aggregator'
import { createEmptySessionState } from './parsers'
import { PricingEngine } from './pricing'
import { TranscriptScanner } from './scanner'

const journal = { byNativeId: new Map(), accountHomes: new Map() }
const pricing = new PricingEngine()

function runtimeFor(cutoff: number): WorkspaceRuntimeContext {
  return {
    focusedId: 'primary',
    focusedName: 'primary',
    focusedBranch: null,
    focusedPath: '/demo/primary',
    knownWorkspaces: [
      { id: 'primary', projectId: 'first', project: 'First', name: 'primary', path: '/demo/primary', branch: null },
      { id: 'sibling', projectId: 'first', project: 'First', name: 'sibling', path: '/demo/sibling', branch: null },
      { id: 'other', projectId: 'second', project: 'Second', name: 'other', path: '/demo/other', branch: null }
    ],
    liveAgents: [],
    statsCutoffs: new Map([['first', cutoff]])
  }
}

function session(id: string, cwd: string, time: number, inputs: [number, number]) {
  const state = createEmptySessionState(id, 'codex', `/demo/transcripts/${id}.jsonl`)
  state.cwd = cwd
  state.createdAtMs = time - 100
  state.updatedAtMs = time + 100
  state.lastMtimeMs = state.updatedAtMs
  for (const [index, input] of inputs.entries()) {
    if (!input) continue
    const turnKey = String(index)
    state.turnsByKey.set(turnKey, {
      turnKey, timestampMs: index === 0 ? time - 100 : time + 100,
      input, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: input,
      durationSec: null, tps: null, model: 'gpt-5.2', explicitCostUsd: input / 100
    })
  }
  return state
}

test('project reset filters usage across worktrees and preserves other projects and live agent state', () => {
  const cutoff = new Date(2026, 11, 17, 12).getTime()
  const runtime = runtimeFor(cutoff)
  const primary = session('active', '/demo/primary', cutoff, [100, 25])
  primary.lastEventState = 'working'
  const sibling = session('sibling', '/demo/sibling', cutoff, [200, 0])
  const other = session('other', '/demo/other', cutoff, [80, 0])
  const sessions = [primary, sibling, other]
  const now = cutoff + 1000
  const snapshot = buildDashboardSnapshot(sessions, journal, pricing, runtime, now)

  for (const period of ['day', 'week', 'month'] as const) {
    const stats = snapshot.periods.worktree[period]
    assert.equal(stats.tokens.total, 25)
    assert.equal(stats.tokens.costUsd, 0.25)
    assert.deepEqual(stats.byProject?.map(row => row.sessionCount), [1])
    assert.equal(snapshot.periods.all[period].tokens.total, 105)
  }
  const live = pollSingleLiveAgent('codex:active', sessions, journal, pricing, runtime, now)
  assert.equal(live?.state, 'working')
  assert.equal(live?.tokens.total, 25)
  assert.equal(primary.turnsByKey.size, 2)
})

test('historical cache compaction keeps the reset boundary within the same day', () => {
  const archiveDate = new Date()
  archiveDate.setDate(archiveDate.getDate() - 10)
  archiveDate.setHours(12, 0, 0, 0)
  const cutoff = archiveDate.getTime()
  const path = '/demo/transcripts/archived.jsonl'
  const scanner = new TranscriptScanner()
  scanner.hydrateHistoricalCache({ files: {
    [path]: {
      sessionId: 'archived', agent: 'codex', sizeBytes: 100,
      mtimeMs: cutoff + 100, updatedAtMs: cutoff + 100, cwd: '/demo/primary',
      turns: [
        { k: 'before', ts: cutoff - 100, in: 100, out: 0, tot: 100 },
        { k: 'after', ts: cutoff + 100, in: 25, out: 0, tot: 25 }
      ]
    }
  } })
  scanner.markHistoricalCacheDirty()
  const payload = scanner.consumeHistoricalCacheSnapshot(Date.now(), [cutoff])
  const restored = new TranscriptScanner()
  restored.hydrateHistoricalCache(payload)
  const snapshot = buildDashboardSnapshot(restored.getSessions(), journal, pricing, runtimeFor(cutoff))
  assert.equal(snapshot.periods.worktree.month.tokens.total, 25)
})
