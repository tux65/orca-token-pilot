import { assert, test } from 'orca/testing'
import type { LiveAgentCard } from '../protocol'
import { buildLiveWorkspaceGroups } from './live-tree'

function makeCard(
  sessionKey: string,
  state: LiveAgentCard['state'],
  overrides: Partial<LiveAgentCard> = {}
): LiveAgentCard {
  return {
    id: sessionKey,
    sessionKey,
    parentSessionKey: null,
    terminalId: null,
    agent: 'codex',
    providerLabel: 'OpenAI',
    modelLabel: 'gpt-6.1',
    state,
    title: sessionKey,
    projectName: 'porbeagle',
    workspaceName: 'Feature plugin model effort',
    workspacePath: '/repo/worktree-a',
    updatedAt: 1000,
    tps: { avgTps: 0, peakTps: 0 },
    sparkline: [],
    outSeries: [],
    inSeries: [],
    liveOutRate: 0,
    liveInRate: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
      costUsd: 0,
      costUnavailable: false,
      hasUnpricedCost: false
    },
    ...overrides
  }
}

test('moves finished top-level agents and done orphan subagents into a single Done group', () => {
  const agents = [
    makeCard('main-working', 'working', { updatedAt: 4000 }),
    makeCard('main-waiting', 'waiting', { updatedAt: 3000 }),
    makeCard('main-done-1', 'done', { updatedAt: 2000 }),
    makeCard('main-done-2', 'done', { updatedAt: 1500 })
  ]
  const subagents = [
    makeCard('orphan-done', 'done', {
      parentSessionKey: 'missing-parent',
      updatedAt: 2500
    })
  ]

  const [group] = buildLiveWorkspaceGroups(agents, subagents)
  assert.equal(group.activeCount, 2)
  assert.deepEqual(
    group.active.map((n) => n.card.sessionKey),
    ['main-working', 'main-waiting']
  )
  assert.equal(group.doneCount, 3)
  assert.deepEqual(
    group.done.map((n) => n.card.sessionKey),
    ['orphan-done', 'main-done-1', 'main-done-2']
  )
  assert.equal(group.done[0].isChild, true)
  assert.equal(group.done[1].isChild, false)
})

test('moves completed parent-child tree to Done when parent and all N children finish', () => {
  const agents = [
    makeCard('active-main', 'working', { updatedAt: 5000 }),
    makeCard('parent-done', 'done', { updatedAt: 4000 })
  ]
  const subagents = [
    makeCard('child-1', 'done', { parentSessionKey: 'parent-done', updatedAt: 3900 }),
    makeCard('child-2', 'done', { parentSessionKey: 'parent-done', updatedAt: 3800 }),
    makeCard('grandchild-1', 'done', { parentSessionKey: 'child-1', updatedAt: 3700 })
  ]

  const [group] = buildLiveWorkspaceGroups(agents, subagents)
  assert.equal(group.activeCount, 1)
  assert.deepEqual(
    group.active.map((n) => n.card.sessionKey),
    ['active-main']
  )
  assert.equal(group.doneCount, 4)
  assert.equal(group.done.length, 1)

  const doneParent = group.done[0]
  assert.equal(doneParent.card.sessionKey, 'parent-done')
  assert.equal(doneParent.isChild, false)
  assert.deepEqual(
    doneParent.doneChildren.map((c) => c.card.sessionKey),
    ['child-1', 'child-2']
  )
  assert.equal(doneParent.doneChildren[0].isChild, true)
  assert.deepEqual(
    doneParent.doneChildren[0].doneChildren.map((c) => c.card.sessionKey),
    ['grandchild-1']
  )
  assert.equal(doneParent.doneChildren[0].doneChildren[0].isChild, true)
})

test('keeps active parent in working list with active children and per-parent Done children', () => {
  const agents = [makeCard('parent-waiting', 'waiting', { updatedAt: 5000 })]
  const subagents = [
    makeCard('child-working', 'working', { parentSessionKey: 'parent-waiting', updatedAt: 4900 }),
    makeCard('child-done-1', 'done', { parentSessionKey: 'parent-waiting', updatedAt: 4800 }),
    makeCard('child-done-2', 'done', { parentSessionKey: 'parent-waiting', updatedAt: 4700 }),
    makeCard('grandchild-done', 'done', { parentSessionKey: 'child-done-1', updatedAt: 4600 })
  ]

  const [group] = buildLiveWorkspaceGroups(agents, subagents)
  assert.equal(group.activeCount, 2)
  assert.equal(group.doneCount, 0)
  assert.equal(group.done.length, 0)
  assert.equal(group.active.length, 1)

  const parentNode = group.active[0]
  assert.deepEqual(
    parentNode.activeChildren.map((c) => c.card.sessionKey),
    ['child-working']
  )
  assert.equal(parentNode.doneCount, 3)
  assert.deepEqual(
    parentNode.doneChildren.map((c) => c.card.sessionKey),
    ['child-done-1', 'child-done-2']
  )
  assert.deepEqual(
    parentNode.doneChildren[0].doneChildren.map((c) => c.card.sessionKey),
    ['grandchild-done']
  )
})

test('keeps parent in active list while a descendant is still active', () => {
  const agents = [makeCard('parent-done-state', 'done', { updatedAt: 4000 })]
  const subagents = [
    makeCard('child-still-working', 'working', {
      parentSessionKey: 'parent-done-state',
      updatedAt: 4100
    }),
    makeCard('child-finished', 'done', {
      parentSessionKey: 'parent-done-state',
      updatedAt: 3900
    })
  ]

  const [group] = buildLiveWorkspaceGroups(agents, subagents)
  assert.equal(group.activeCount, 1)
  assert.equal(group.done.length, 0)
  assert.equal(group.active.length, 1)
  assert.equal(group.active[0].card.sessionKey, 'parent-done-state')
  assert.deepEqual(
    group.active[0].activeChildren.map((c) => c.card.sessionKey),
    ['child-still-working']
  )
  assert.deepEqual(
    group.active[0].doneChildren.map((c) => c.card.sessionKey),
    ['child-finished']
  )
})

test('handles cross-worktree subagents as roots in their own workspace group', () => {
  const agents = [
    makeCard('parent-a', 'done', {
      workspaceName: 'Worktree A',
      workspacePath: '/repo/a'
    })
  ]
  const subagents = [
    makeCard('child-b', 'done', {
      parentSessionKey: 'parent-a',
      workspaceName: 'Worktree B',
      workspacePath: '/repo/b'
    })
  ]

  const groups = buildLiveWorkspaceGroups(agents, subagents)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].doneCount, 1)
  assert.equal(groups[0].done[0].card.sessionKey, 'parent-a')
  assert.equal(groups[1].doneCount, 1)
  assert.equal(groups[1].done[0].card.sessionKey, 'child-b')
  assert.equal(groups[1].done[0].isChild, true)
})

test('keeps open top-level done agent in active list as standby while moving closed and subagent done cards to Done', () => {
  const agents = [
    makeCard('main-working', 'working', { updatedAt: 4000, terminalId: 'term-working', isOpen: true }),
    makeCard('main-standby', 'done', { updatedAt: 3500, terminalId: null, isOpen: true }),
    makeCard('main-closed', 'done', { updatedAt: 3000, terminalId: null, isOpen: false })
  ]
  const subagents = [
    makeCard('sub-done-open', 'done', {
      parentSessionKey: 'main-standby',
      terminalId: 'term-sub',
      updatedAt: 3200
    })
  ]

  const [group] = buildLiveWorkspaceGroups(agents, subagents)
  assert.equal(group.activeCount, 1)
  assert.deepEqual(
    group.active.map((n) => [n.card.sessionKey, n.standby]),
    [
      ['main-working', false],
      ['main-standby', true]
    ]
  )
  assert.equal(group.active[1].doneChildren[0].card.sessionKey, 'sub-done-open')
  assert.equal(group.active[1].doneChildren[0].standby, false)
  assert.deepEqual(
    group.done.map((n) => n.card.sessionKey),
    ['main-closed']
  )
})
