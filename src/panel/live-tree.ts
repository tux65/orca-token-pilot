import type { LiveAgentCard } from '../protocol'

export interface LiveTreeNode {
  card: LiveAgentCard
  isChild: boolean
  standby: boolean
  activeChildren: LiveTreeNode[]
  doneChildren: LiveTreeNode[]
  doneCount: number
}

export interface LiveWorkspaceGroup {
  key: string
  projectName: string | null
  workspaceName: string
  workspacePath: string | null
  activeCount: number
  active: LiveTreeNode[]
  done: LiveTreeNode[]
  doneCount: number
}

/**
 * Groups live main and subagent cards by workspace and partitions each tree level
 * into active items and finished subtrees so completed parents and parent-child
 * groups move into the collapsible Done section.
 */
export function buildLiveWorkspaceGroups(
  agents: LiveAgentCard[],
  subagents: LiveAgentCard[]
): LiveWorkspaceGroup[] {
  const cards = [...agents, ...subagents]
  const subagentKeys = new Set(subagents.map((a) => a.sessionKey))
  const groups = new Map<string, LiveAgentCard[]>()

  for (const card of cards) {
    const key = card.workspacePath || card.workspaceName
    const existing = groups.get(key)
    if (existing) existing.push(card)
    else groups.set(key, [card])
  }

  return [...groups.values()].map((group) => {
    const key = group[0].workspacePath || group[0].workspaceName
    const projectName = group.find((c) => c.projectName)?.projectName ?? null
    const workspaceName = group[0].workspaceName
    const workspacePath = group.find((c) => c.workspacePath)?.workspacePath ?? null
    const activeCount = group.filter((a) => a.state !== 'done').length
    const keys = new Set(group.map((a) => a.sessionKey))
    const childrenByParent = new Map<string, LiveAgentCard[]>()
    const roots: LiveAgentCard[] = []

    for (const card of group) {
      const parentKey = card.parentSessionKey
      if (parentKey && parentKey !== card.sessionKey && keys.has(parentKey)) {
        const siblings = childrenByParent.get(parentKey)
        if (siblings) siblings.push(card)
        else childrenByParent.set(parentKey, [card])
      } else {
        roots.push(card)
      }
    }

    const isStandby = (card: LiveAgentCard): boolean =>
      card.state === 'done' &&
      Boolean(card.isOpen || card.terminalId) &&
      !subagentKeys.has(card.sessionKey) &&
      !card.parentSessionKey

    const hasActiveInTree = (card: LiveAgentCard, seen = new Set<string>()): boolean => {
      if (card.state !== 'done' || isStandby(card)) return true
      if (seen.has(card.sessionKey)) return false
      const next = new Set(seen).add(card.sessionKey)
      return (childrenByParent.get(card.sessionKey) ?? []).some((child) =>
        hasActiveInTree(child, next)
      )
    }

    const countSubtree = (card: LiveAgentCard, seen = new Set<string>()): number => {
      if (seen.has(card.sessionKey)) return 0
      const next = new Set(seen).add(card.sessionKey)
      return (
        1 +
        (childrenByParent.get(card.sessionKey) ?? []).reduce(
          (sum, child) => sum + countSubtree(child, next),
          0
        )
      )
    }

    const buildDoneNode = (
      card: LiveAgentCard,
      seen: Set<string>,
      isNested: boolean
    ): LiveTreeNode => {
      const next = new Set(seen).add(card.sessionKey)
      const children = (childrenByParent.get(card.sessionKey) ?? [])
        .filter((child) => !next.has(child.sessionKey))
        .sort((a, b) => b.updatedAt - a.updatedAt)
      return {
        card,
        isChild: isNested || subagentKeys.has(card.sessionKey),
        standby: false,
        activeChildren: [],
        doneChildren: children.map((child) => buildDoneNode(child, next, true)),
        doneCount: 0
      }
    }

    const buildActiveNode = (
      card: LiveAgentCard,
      seen: Set<string>,
      isNested: boolean
    ): LiveTreeNode => {
      const next = new Set(seen).add(card.sessionKey)
      const children = childrenByParent.get(card.sessionKey) ?? []
      const partitioned = partitionWorkers(children, next, true)
      return {
        card,
        isChild: isNested || subagentKeys.has(card.sessionKey),
        standby: isStandby(card),
        activeChildren: partitioned.active,
        doneChildren: partitioned.done,
        doneCount: partitioned.doneCount
      }
    }

    const partitionWorkers = (
      workers: LiveAgentCard[],
      seen: Set<string>,
      isNested: boolean
    ): { active: LiveTreeNode[]; done: LiveTreeNode[]; doneCount: number } => {
      const unvisited = workers.filter((w) => !seen.has(w.sessionKey))
      const activeCards = unvisited
        .filter((w) => hasActiveInTree(w, seen))
        .sort((a, b) => Number(a.state === 'done') - Number(b.state === 'done'))
      const doneCards = unvisited
        .filter((w) => !hasActiveInTree(w, seen))
        .sort((a, b) => b.updatedAt - a.updatedAt)

      return {
        active: activeCards.map((card) => buildActiveNode(card, seen, isNested)),
        done: doneCards.map((card) => buildDoneNode(card, seen, isNested)),
        doneCount: doneCards.reduce((sum, card) => sum + countSubtree(card, seen), 0)
      }
    }

    const partitioned = partitionWorkers(roots, new Set<string>(), false)
    return {
      key,
      projectName,
      workspaceName,
      workspacePath,
      activeCount,
      active: partitioned.active,
      done: partitioned.done,
      doneCount: partitioned.doneCount
    }
  })
}
