import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import type { LiveAgentCard } from './protocol'

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] }; close(): void }
type DbConstructor = new (file: string, options: { readOnly: boolean; timeout: number }) => Db

/** Match Orca dispatch session identities to the provider identities used by live cards. */
export function readOrchestrationParents(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const orch = path.join(dir, 'orchestration.db')
  const sessions = path.join(dir, 'agent-session-domain.db')
  if (!fs.existsSync(orch) || !fs.existsSync(sessions)) return out
  let db: Db | undefined
  let sessionDb: Db | undefined
  try {
    const Database = (createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: DbConstructor }).DatabaseSync
    db = new Database(orch, { readOnly: true, timeout: 100 })
    sessionDb = new Database(sessions, { readOnly: true, timeout: 100 })
    const edges = db.prepare(`SELECT assignee_orca_session_id AS child, creator_orca_session_id AS parent FROM dispatch_contexts WHERE assignee_orca_session_id IS NOT NULL AND creator_orca_session_id IS NOT NULL ORDER BY created_at DESC LIMIT 2000`).all()
    const ids = [...new Set(edges.flatMap(row => [row.child, row.parent]).filter((id): id is string => typeof id === 'string' && id.length > 0))]
    const lookup = new Map<string, string>()
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200)
      const rows = sessionDb.prepare(`SELECT session_id, record_json FROM agent_session_records WHERE session_id IN (${chunk.map(() => '?').join(',')})`).all(...chunk)
      for (const row of rows) {
        if (typeof row.session_id !== 'string' || typeof row.record_json !== 'string') continue
        try {
          const record = JSON.parse(row.record_json)
          const chain = Array.isArray(record.providerHandleChain) ? record.providerHandleChain : []
          const handle = chain.at(-1)?.handle
          const agent = typeof record.provider === 'string' ? record.provider.toLowerCase() : ''
          const id = handle?.nativeId ?? handle?.threadId ?? handle?.sessionId
          if (['codex', 'claude', 'antigravity', 'gemini'].includes(agent) && typeof id === 'string' && id) lookup.set(row.session_id, `${agent}:${id}`)
        } catch { /* Ignore malformed session metadata. */ }
      }
    }
    for (const edge of edges) {
      if (typeof edge.child !== 'string' || typeof edge.parent !== 'string') continue
      const child = lookup.get(edge.child), parent = lookup.get(edge.parent)
      if (child && parent && child !== parent && !out.has(child)) out.set(child, parent)
    }
  } catch { return new Map() }
  finally { try { db?.close() } catch {} try { sessionDb?.close() } catch {} }
  return out
}

/** Apply only provable, acyclic links between cards in the same workspace. */
export function applyOrchestrationParents(cards: LiveAgentCard[], links: ReadonlyMap<string, string>): void {
  const byKey = new Map(cards.map(card => [card.sessionKey, card]))
  for (const card of cards) {
    const parentKey = links.get(card.sessionKey)
    if (card.parentSessionKey || !parentKey) continue
    const parent = byKey.get(parentKey)
    if (!parent || !card.workspacePath || card.workspacePath !== parent.workspacePath) continue
    let cursor: LiveAgentCard | undefined = parent
    const seen = new Set([card.sessionKey])
    while (cursor && !seen.has(cursor.sessionKey)) {
      seen.add(cursor.sessionKey)
      cursor = cursor.parentSessionKey ? byKey.get(cursor.parentSessionKey) : undefined
    }
    if (!cursor) card.parentSessionKey = parentKey
  }
}
