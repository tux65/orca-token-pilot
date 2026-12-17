import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  AntigravitySkillTracker,
  buildAntigravitySkillRows,
  emptyAntigravitySkillState,
  parseAntigravitySkillState,
  scanAntigravitySkills
} from './antigravity-skills'

interface TestDb {
  exec(sql: string): void
  prepare(sql: string): { run(...params: unknown[]): void }
  close(): void
}

function openWritableTestDb(dbPath: string): TestDb {
  const req = createRequire(import.meta.url)
  const sqliteMod = req('node:sqlite') as {
    DatabaseSync: new (path: string, opts?: { timeout?: number }) => TestDb
  }
  return new sqliteMod.DatabaseSync(dbPath, { timeout: 100 })
}

function createSchema(db: TestDb): void {
  db.exec(`
    CREATE TABLE agent_session_records (
      session_id TEXT PRIMARY KEY,
      record_json TEXT NOT NULL
    );
    CREATE TABLE journal_chat_state (
      session_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL
    );
    CREATE TABLE journal_items (
      session_id TEXT NOT NULL,
      epoch TEXT NOT NULL,
      item_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      sequence INTEGER NOT NULL,
      lifecycle_state TEXT,
      producer_agent_id TEXT,
      producer_parent_ref TEXT,
      kind TEXT,
      payload_json TEXT NOT NULL,
      PRIMARY KEY(session_id, epoch, item_id)
    );
  `)
}

function insertSession(
  db: TestDb,
  sessionId: string,
  provider: string,
  workspaceId: string | null,
  title: string | null
): void {
  db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
    sessionId,
    JSON.stringify({
      schemaVersion: 2,
      sessionId,
      provider,
      conversationName: title,
      location: workspaceId ? { workspaceId } : undefined
    })
  )
  if (workspaceId) {
    db.prepare('INSERT INTO journal_chat_state (session_id, workspace_id) VALUES (?, ?)').run(
      sessionId,
      workspaceId
    )
  }
}

function insertToolCall(
  db: TestDb,
  opts: {
    sessionId: string
    epoch?: string
    itemId: string
    revision?: number
    sequence?: number
    lifecycleState: string
    bodyState?: string
    kind?: string
    toolName?: string
    callId?: string
    filePath?: string
    observedAt: number
    producerAgentId?: string | null
    producerParentRef?: string | null
  }
): void {
  const payload = {
    itemId: opts.itemId,
    revision: opts.revision ?? 1,
    observedAt: opts.observedAt,
    body: {
      kind: opts.kind ?? 'tool-call',
      callId: opts.callId ?? opts.itemId,
      name: opts.toolName ?? 'read_file',
      state: opts.bodyState ?? opts.lifecycleState,
      input: opts.filePath ? { file_path: opts.filePath } : { command: 'ls' }
    }
  }
  db.prepare(
    `INSERT INTO journal_items (
      session_id, epoch, item_id, ordinal, revision, sequence,
      lifecycle_state, producer_agent_id, producer_parent_ref, kind, payload_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    opts.sessionId,
    opts.epoch ?? 'ep1',
    opts.itemId,
    1,
    opts.revision ?? 1,
    opts.sequence ?? 1,
    opts.lifecycleState,
    opts.producerAgentId ?? null,
    opts.producerParentRef ?? null,
    opts.kind ?? 'tool-call',
    JSON.stringify(payload)
  )
}

test('filters late Antigravity calls by reset epoch while keeping another worktree visible', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-skill-reset-'))
  const dbPath = join(dir, 'agent-session-domain.db')
  try {
    const db = openWritableTestDb(dbPath)
    try {
      createSchema(db)
      const cutoff = 1_700_000_000_000
      insertSession(db, 'first', 'antigravity', 'first-wt', null)
      insertSession(db, 'second', 'antigravity', 'second-wt', null)
      for (const [sessionId, callId, observedAt] of [
        ['first', 'new', cutoff + 1],
        ['first', 'late', cutoff - 1],
        ['second', 'other-project', cutoff - 1]
      ] as const) {
        insertToolCall(db, {
          sessionId, callId, observedAt, itemId: `legacy:antigravity:${sessionId}:${callId}`,
          lifecycleState: 'completed', filePath: '/demo/skills/review/SKILL.md'
        })
      }
      const result = scanAntigravitySkills(dbPath, emptyAntigravitySkillState(cutoff - 10), cutoff + 2, {
        epochFor: time => time >= cutoff ? cutoff : 0
      })
      const restored = parseAntigravitySkillState(JSON.parse(JSON.stringify(result.state)), cutoff)
      const rows = buildAntigravitySkillRows(restored, [], new Map(), (workspaceId, epoch) =>
        workspaceId !== 'first-wt' || epoch >= cutoff
      )
      assert.equal(rows.find(row => row.workspaceId === 'first-wt')?.count, 1)
      assert.equal(rows.find(row => row.workspaceId === 'second-wt')?.count, 1)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('counts only completed Antigravity read_file SKILL.md calls at or after cutoff', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-skills-'))
  const dbPath = join(dir, 'agent-session-domain.db')
  try {
    const db = openWritableTestDb(dbPath)
    createSchema(db)
    const cutoff = 1_700_000_000_000
    insertSession(db, 's-agy', 'antigravity', 'ws-1::/tmp/repo/wt-a', 'Skill Check')
    insertSession(db, 's-codex', 'codex', 'ws-1::/tmp/repo/wt-a', 'Codex Run')

    // Pre-cutoff call: ignored
    insertToolCall(db, {
      sessionId: 's-agy',
      itemId: 'legacy:antigravity:s-agy:c0',
      lifecycleState: 'completed',
      callId: 'c0',
      filePath: '/Users/example/.gemini/skills/old-skill/SKILL.md',
      observedAt: cutoff - 1
    })
    // Post-cutoff valid completed read_file SKILL.md
    insertToolCall(db, {
      sessionId: 's-agy',
      itemId: 'legacy:antigravity:s-agy:c1',
      lifecycleState: 'completed',
      callId: 'c1',
      filePath: '/Users/example/.gemini/skills/using-superpowers/SKILL.md',
      observedAt: cutoff + 100
    })
    // Failed / running calls: ignored
    insertToolCall(db, {
      sessionId: 's-agy',
      itemId: 'legacy:antigravity:s-agy:c2',
      lifecycleState: 'failed',
      callId: 'c2',
      filePath: '/Users/example/.gemini/skills/failed-skill/SKILL.md',
      observedAt: cutoff + 200
    })
    insertToolCall(db, {
      sessionId: 's-agy',
      itemId: 'legacy:antigravity:s-agy:c3',
      lifecycleState: 'running',
      callId: 'c3',
      filePath: '/Users/example/.gemini/skills/running-skill/SKILL.md',
      observedAt: cutoff + 300
    })
    // Non-SKILL.md read_file: ignored
    insertToolCall(db, {
      sessionId: 's-agy',
      itemId: 'legacy:antigravity:s-agy:c4',
      lifecycleState: 'completed',
      callId: 'c4',
      filePath: '/tmp/repo/wt-a/README.md',
      observedAt: cutoff + 400
    })
    // Message mentioning SKILL.md: ignored
    db.prepare(
      `INSERT INTO journal_items (
        session_id, epoch, item_id, ordinal, revision, sequence,
        lifecycle_state, kind, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      's-agy',
      'ep1',
      'msg-1',
      2,
      1,
      2,
      'completed',
      'message',
      JSON.stringify({
        observedAt: cutoff + 500,
        body: { kind: 'message', name: 'read_file', input: { file_path: '/x/skills/prose/SKILL.md' } }
      })
    )
    // Codex session call: ignored (never double-count Codex)
    insertToolCall(db, {
      sessionId: 's-codex',
      itemId: 'orca:codex-item:1',
      lifecycleState: 'completed',
      callId: 'c-codex',
      filePath: '/Users/example/.codex/skills/codex-skill/SKILL.md',
      observedAt: cutoff + 600
    })
    db.close()

    const res = scanAntigravitySkills(dbPath, emptyAntigravitySkillState(cutoff), cutoff + 1000)
    assert.equal(res.availability.status, 'ok')
    assert.equal(res.observations.length, 1)
    assert.equal(res.observations[0].skill, 'using-superpowers')
    assert.equal(res.observations[0].worktreePath, '/tmp/repo/wt-a')
    assert.equal(res.observations[0].title, 'Skill Check')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pending call completing later counts once; repeated revisions and restarts do not duplicate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-skills-rev-'))
  const dbPath = join(dir, 'agent-session-domain.db')
  try {
    const db = openWritableTestDb(dbPath)
    createSchema(db)
    const cutoff = 1_700_000_000_000
    insertSession(db, 's1', 'antigravity', 'ws-1::/tmp/wt', 'Task 1')

    // Initially running
    insertToolCall(db, {
      sessionId: 's1',
      itemId: 'legacy:antigravity:s1:c1',
      revision: 1,
      lifecycleState: 'running',
      callId: 'call_abc',
      filePath: '/x/skills/alpha/SKILL.md',
      observedAt: cutoff + 10
    })

    const scan1 = scanAntigravitySkills(dbPath, emptyAntigravitySkillState(cutoff), cutoff + 20)
    assert.equal(scan1.observations.length, 0)

    // Updated in place to completed (revision 2)
    db.prepare(
      `UPDATE journal_items SET revision = 2, lifecycle_state = 'completed', payload_json = ? WHERE item_id = ?`
    ).run(
      JSON.stringify({
        itemId: 'legacy:antigravity:s1:c1',
        revision: 2,
        observedAt: cutoff + 15,
        body: {
          kind: 'tool-call',
          callId: 'call_abc',
          name: 'read_file',
          state: 'completed',
          input: { file_path: '/x/skills/alpha/SKILL.md' }
        }
      }),
      'legacy:antigravity:s1:c1'
    )

    const scan2 = scanAntigravitySkills(dbPath, scan1.state, cutoff + 30)
    assert.equal(scan2.observations.length, 1)
    assert.equal(scan2.observations[0].skill, 'alpha')

    // Revision 3 / restart replay with same callId in another epoch: must not duplicate
    insertToolCall(db, {
      sessionId: 's1',
      epoch: 'ep2',
      itemId: 'legacy:antigravity:s1:c1-replayed',
      revision: 3,
      lifecycleState: 'completed',
      callId: 'call_abc',
      filePath: '/x/skills/alpha/SKILL.md',
      observedAt: cutoff + 25
    })
    db.close()

    const reloaded = parseAntigravitySkillState(JSON.parse(JSON.stringify(scan2.state)), cutoff)
    const scan3 = scanAntigravitySkills(dbPath, reloaded, cutoff + 40)
    assert.equal(scan3.observations.length, 0)
    const buckets = Object.values(scan3.state.buckets)
    assert.equal(buckets.length, 1)
    assert.equal(buckets[0].count, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('distinct workers sharing a worktree do not merge identities', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-skills-workers-'))
  const dbPath = join(dir, 'agent-session-domain.db')
  try {
    const db = openWritableTestDb(dbPath)
    createSchema(db)
    const cutoff = 1_700_000_000_000
    insertSession(db, 's-w1', 'antigravity', 'ws-shared::/tmp/shared-wt', 'Worker One')
    insertSession(db, 's-w2', 'antigravity', 'ws-shared::/tmp/shared-wt', 'Worker Two')

    insertToolCall(db, {
      sessionId: 's-w1',
      itemId: 'legacy:antigravity:s-w1:c1',
      lifecycleState: 'completed',
      callId: 'c1',
      filePath: '/x/skills/shared-skill/SKILL.md',
      observedAt: cutoff + 10,
      producerAgentId: 'agent-1',
      producerParentRef: 'parent-main'
    })
    insertToolCall(db, {
      sessionId: 's-w2',
      itemId: 'legacy:antigravity:s-w2:c1',
      lifecycleState: 'completed',
      callId: 'c1',
      filePath: '/x/skills/shared-skill/SKILL.md',
      observedAt: cutoff + 20,
      producerAgentId: 'agent-2',
      producerParentRef: null
    })
    db.close()

    const res = scanAntigravitySkills(dbPath, emptyAntigravitySkillState(cutoff), cutoff + 30)
    assert.equal(res.observations.length, 2)
    const buckets = Object.values(res.state.buckets)
    assert.equal(buckets.length, 2)
    assert.deepEqual(
      buckets.map((b) => ({ sessionId: b.sessionId, workerId: b.workerId, parentId: b.parentId })),
      [
        { sessionId: 's-w1', workerId: 'agent-1', parentId: 'parent-main' },
        { sessionId: 's-w2', workerId: 'agent-2', parentId: null }
      ]
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('handles missing database, schema mismatch, and locked database with retry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-skills-err-'))
  const missingPath = join(dir, 'missing.db')
  const schemaPath = join(dir, 'bad-schema.db')
  const lockedPath = join(dir, 'locked.db')
  try {
    const cutoff = 1_700_000_000_000
    const missingRes = scanAntigravitySkills(missingPath, emptyAntigravitySkillState(cutoff), cutoff)
    assert.equal(missingRes.availability.status, 'unavailable')
    assert.equal(missingRes.availability.reason, 'database_missing')

    const badDb = openWritableTestDb(schemaPath)
    badDb.exec('CREATE TABLE journal_items (session_id TEXT, kind TEXT);')
    badDb.close()
    const schemaRes = scanAntigravitySkills(schemaPath, emptyAntigravitySkillState(cutoff), cutoff)
    assert.equal(schemaRes.availability.status, 'unavailable')
    assert.equal(schemaRes.availability.reason, 'schema_mismatch')

    const lockWriter = openWritableTestDb(lockedPath)
    createSchema(lockWriter)
    insertSession(lockWriter, 's1', 'antigravity', 'ws-1::/tmp/wt', 'Locked Task')
    insertToolCall(lockWriter, {
      sessionId: 's1',
      itemId: 'legacy:antigravity:s1:c1',
      lifecycleState: 'completed',
      callId: 'c1',
      filePath: '/x/skills/retry-skill/SKILL.md',
      observedAt: cutoff + 50
    })
    lockWriter.exec('BEGIN EXCLUSIVE;')

    const initialState = emptyAntigravitySkillState(cutoff)
    const lockedRes = scanAntigravitySkills(lockedPath, initialState, cutoff + 60)
    assert.equal(lockedRes.availability.status, 'unavailable')
    assert.equal(lockedRes.availability.reason, 'database_locked')
    assert.equal(lockedRes.observations.length, 0)

    lockWriter.exec('COMMIT;')
    lockWriter.close()

    const retryRes = scanAntigravitySkills(lockedPath, lockedRes.state, cutoff + 70)
    assert.equal(retryRes.availability.status, 'ok')
    assert.equal(retryRes.observations.length, 1)
    assert.equal(retryRes.observations[0].skill, 'retry-skill')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tracker retries after storage failure without advancing cursor and respects disabled state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-tracker-'))
  const dbPath = join(dir, 'agent-session-domain.db')
  try {
    const db = openWritableTestDb(dbPath)
    createSchema(db)
    const cutoff = 1_700_000_000_000
    insertSession(db, 's1', 'antigravity', 'ws-1::/tmp/wt-1', 'Alpha Task')
    insertToolCall(db, {
      sessionId: 's1',
      itemId: 'legacy:antigravity:s1:c1',
      lifecycleState: 'completed',
      callId: 'c1',
      filePath: '/x/skills/alpha/SKILL.md',
      observedAt: cutoff + 50,
      producerAgentId: 'worker-1'
    })
    db.close()

    const store = new Map<string, unknown>()
    let failWrites = true
    const storage = {
      async get(key: string) {
        return store.get(key) as never
      },
      async set(key: string, value: unknown) {
        if (failWrites) throw new Error('disk full')
        store.set(key, value)
      },
      async delete(key: string) {
        store.delete(key)
      }
    } as unknown as OrcaWorkerApi['storage']

    const tracker = new AntigravitySkillTracker(storage)
    await tracker.init(cutoff)
    // Storage failed during init and first scan: must not lose the observation
    await tracker.scan(dbPath, false, cutoff + 100)
    assert.equal(tracker.getRows(false, [], new Map()).length, 0)

    // Storage recovers: retry persists and exposes the observation once
    failWrites = false
    await tracker.scan(dbPath, false, cutoff + 200)
    const rows = tracker.getRows(
      false,
      [{ id: 'ws-1::/tmp/wt-1', name: 'wt-1', path: '/tmp/wt-1' }],
      new Map()
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0].name, 'alpha')
    assert.equal(rows[0].count, 1)
    assert.equal(rows[0].worktree, 'wt-1')
    assert.equal(rows[0].worker, 'worker-1')
    assert.equal(tracker.getSourceStatus(false).status, 'ok')

    // Disabled state hides rows and reports disabled without scanning
    assert.equal(tracker.getRows(true, [], new Map()).length, 0)
    assert.equal(tracker.getSourceStatus(true).status, 'disabled')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildAntigravitySkillRows preserves distinct same-worktree workers and missing metadata', () => {
  const state = emptyAntigravitySkillState(1_700_000_000_000)
  state.buckets['k1'] = {
    skill: 'plan',
    sessionId: 's1',
    workspaceId: 'ws-1::/tmp/wt',
    worktreePath: '/tmp/wt',
    title: null,
    workerId: 'w1',
    parentId: 'p1',
    count: 2,
    lastObservedAt: 1_700_000_000_100
  }
  state.buckets['k2'] = {
    skill: 'plan',
    sessionId: 's2',
    workspaceId: 'ws-1::/tmp/wt',
    worktreePath: '/tmp/wt',
    title: null,
    workerId: null,
    parentId: null,
    count: 1,
    lastObservedAt: 1_700_000_000_200
  }
  state.buckets['k3'] = {
    skill: 'plan',
    sessionId: 's3',
    workspaceId: null,
    worktreePath: null,
    title: null,
    workerId: null,
    parentId: null,
    count: 1,
    lastObservedAt: 1_700_000_000_300
  }

  const rows = buildAntigravitySkillRows(
    state,
    [{ id: 'ws-1::/tmp/wt', name: 'wt', path: '/tmp/wt' }],
    new Map([['s1', { sessionId: 's1', title: 'Parented Worker' }]])
  )
  assert.equal(rows.length, 3)
  assert.deepEqual(
    rows.map((r) => ({
      sessionId: r.sessionId,
      worktree: r.worktree,
      title: r.title,
      worker: r.worker,
      parentSessionId: r.parentSessionId,
      count: r.count
    })),
    [
      { sessionId: 's1', worktree: 'wt', title: 'Parented Worker', worker: 'w1', parentSessionId: 'p1', count: 2 },
      { sessionId: 's2', worktree: 'wt', title: null, worker: null, parentSessionId: null, count: 1 },
      { sessionId: 's3', worktree: null, title: null, worker: null, parentSessionId: null, count: 1 }
    ]
  )
})

test('bounded scans make forward progress past 5000+ rows without starvation or replay double-counting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-skills-scale-'))
  const dbPath = join(dir, 'agent-session-domain.db')
  try {
    const db = openWritableTestDb(dbPath)
    createSchema(db)
    const cutoff = 1_700_000_000_000
    insertSession(db, 's-bulk', 'antigravity', 'ws-1::/tmp/wt-bulk', 'Bulk Task')

    const insertStmt = db.prepare(
      `INSERT INTO journal_items (
        session_id, epoch, item_id, ordinal, revision, sequence,
        lifecycle_state, kind, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )

    // Insert 5,005 pre-cutoff/completed rows + 2 post-cutoff rows at the tail
    // (Total 5,007 matching rows > default MAX_ROWS_PER_SCAN = 5,000)
    db.exec('BEGIN;')
    for (let i = 1; i <= 5005; i++) {
      insertStmt.run(
        's-bulk',
        'ep1',
        `legacy:antigravity:s-bulk:old-${i}`,
        i,
        1,
        i,
        'completed',
        'tool-call',
        JSON.stringify({
          itemId: `legacy:antigravity:s-bulk:old-${i}`,
          revision: 1,
          observedAt: cutoff - 1000,
          body: {
            kind: 'tool-call',
            callId: `old-${i}`,
            name: 'read_file',
            state: 'completed',
            input: { file_path: '/x/skills/old-skill/SKILL.md' }
          }
        })
      )
    }
    for (let j = 1; j <= 2; j++) {
      insertStmt.run(
        's-bulk',
        'ep1',
        `legacy:antigravity:s-bulk:new-${j}`,
        5005 + j,
        1,
        5005 + j,
        'completed',
        'tool-call',
        JSON.stringify({
          itemId: `legacy:antigravity:s-bulk:new-${j}`,
          revision: 1,
          observedAt: cutoff + j * 10,
          body: {
            kind: 'tool-call',
            callId: `new-${j}`,
            name: 'read_file',
            state: 'completed',
            input: { file_path: '/x/skills/tail-skill/SKILL.md' }
          }
        })
      )
    }
    db.exec('COMMIT;')
    db.close()

    // Scan 1 hits 5,000 row budget and advances cursorRowid
    const scan1 = scanAntigravitySkills(dbPath, emptyAntigravitySkillState(cutoff), cutoff + 100)
    assert.equal(scan1.availability.status, 'partial')
    assert.equal(scan1.availability.reason, 'scan_limit_reached')
    assert.equal(scan1.state.cursorRowid, 5000)
    assert.equal(scan1.observations.length, 0)

    // Scan 2 resumes from cursorRowid=5000 and reaches the tail rows
    const scan2 = scanAntigravitySkills(dbPath, scan1.state, cutoff + 200)
    assert.equal(scan2.availability.status, 'ok')
    assert.equal(scan2.state.cursorRowid, 5007)
    assert.equal(scan2.observations.length, 2)
    assert.equal(scan2.observations[0].skill, 'tail-skill')

    // Even if `seen` is cleared/evicted, Scan 3 does NOT replay rows <= cursorRowid
    const evictedState = { ...scan2.state, seen: [] }
    const scan3 = scanAntigravitySkills(dbPath, evictedState, cutoff + 300)
    assert.equal(scan3.availability.status, 'ok')
    assert.equal(scan3.observations.length, 0)
    assert.equal(Object.values(scan3.state.buckets)[0].count, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pending call tracked in pendingRowids completes after cursor moves past it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-skills-pending-cursor-'))
  const dbPath = join(dir, 'agent-session-domain.db')
  try {
    const db = openWritableTestDb(dbPath)
    createSchema(db)
    const cutoff = 1_700_000_000_000
    insertSession(db, 's1', 'antigravity', 'ws-1::/tmp/wt', 'Pending Cursor')

    insertToolCall(db, {
      sessionId: 's1',
      itemId: 'legacy:antigravity:s1:p1',
      revision: 1,
      lifecycleState: 'running',
      callId: 'p1',
      filePath: '/x/skills/delayed-skill/SKILL.md',
      observedAt: cutoff + 10
    })
    insertToolCall(db, {
      sessionId: 's1',
      itemId: 'legacy:antigravity:s1:c2',
      revision: 1,
      lifecycleState: 'completed',
      callId: 'c2',
      filePath: '/x/skills/immediate-skill/SKILL.md',
      observedAt: cutoff + 20
    })

    const scan1 = scanAntigravitySkills(dbPath, emptyAntigravitySkillState(cutoff), cutoff + 30)
    assert.equal(scan1.observations.length, 1)
    assert.equal(scan1.observations[0].skill, 'immediate-skill')
    assert.equal(scan1.state.cursorRowid, 2)
    assert.deepEqual(scan1.state.pendingRowids, [1])

    // Update rowid 1 to completed; cursorRowid is already 2
    db.prepare(
      `UPDATE journal_items SET revision = 2, lifecycle_state = 'completed', payload_json = ? WHERE item_id = ?`
    ).run(
      JSON.stringify({
        itemId: 'legacy:antigravity:s1:p1',
        revision: 2,
        observedAt: cutoff + 15,
        body: {
          kind: 'tool-call',
          callId: 'p1',
          name: 'read_file',
          state: 'completed',
          input: { file_path: '/x/skills/delayed-skill/SKILL.md' }
        }
      }),
      'legacy:antigravity:s1:p1'
    )
    db.close()

    const scan2 = scanAntigravitySkills(dbPath, scan1.state, cutoff + 40)
    assert.equal(scan2.observations.length, 1)
    assert.equal(scan2.observations[0].skill, 'delayed-skill')
    assert.deepEqual(scan2.state.pendingRowids, [])

    // Subsequent scan does not duplicate either call
    const scan3 = scanAntigravitySkills(dbPath, scan2.state, cutoff + 50)
    assert.equal(scan3.observations.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
