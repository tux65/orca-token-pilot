import { test, assert } from 'orca/testing'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readOrchestrationParents, applyOrchestrationParents } from './orchestration-parents'
import type { LiveAgentCard } from './protocol'

test('links cross-provider Orca worker to its actual coordinator', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-parent-'))
  try {
    const db = new DatabaseSync(join(dir, 'orchestration.db'))
    db.exec('CREATE TABLE dispatch_contexts (assignee_orca_session_id TEXT, creator_orca_session_id TEXT, created_at TEXT)')
    db.prepare('INSERT INTO dispatch_contexts VALUES (?, ?, ?)').run('worker', 'parent', '2026-01-01')
    db.close()
    const sessions = new DatabaseSync(join(dir, 'agent-session-domain.db'))
    sessions.exec('CREATE TABLE agent_session_records (session_id TEXT, record_json TEXT)')
    const insert = sessions.prepare('INSERT INTO agent_session_records VALUES (?, ?)')
    insert.run('worker', JSON.stringify({ provider: 'antigravity', providerHandleChain: [{ handle: { nativeId: 'native-worker' } }] }))
    insert.run('parent', JSON.stringify({ provider: 'codex', providerHandleChain: [{ handle: { threadId: 'native-parent' } }] }))
    sessions.close()
    const links = readOrchestrationParents(dir)
    assert.equal(links.get('antigravity:native-worker'), 'codex:native-parent')
    const parent = { sessionKey: 'codex:native-parent', workspacePath: '/work', parentSessionKey: null } as LiveAgentCard
    const worker = { sessionKey: 'antigravity:native-worker', workspacePath: '/work', parentSessionKey: null } as LiveAgentCard
    applyOrchestrationParents([worker, parent], links)
    assert.equal(worker.parentSessionKey, parent.sessionKey)
    const unrelated = { ...worker, workspacePath: '/other', parentSessionKey: null } as LiveAgentCard
    applyOrchestrationParents([unrelated, parent], links)
    assert.equal(unrelated.parentSessionKey, null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
