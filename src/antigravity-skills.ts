import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { SkillSourceStatus, SkillUsageRow } from './protocol'
import { loadJson, saveJson } from './store'

interface SqliteStatement {
  all(...params: unknown[]): Array<Record<string, unknown>>
}

interface SqliteReadOnlyDb {
  prepare(sql: string): SqliteStatement
  close(): void
}

type SqliteDbConstructor = new (
  dbPath: string,
  options?: { readOnly?: boolean; timeout?: number }
) => SqliteReadOnlyDb

export interface AntigravitySkillAvailability {
  status: 'ok' | 'unavailable' | 'partial'
  reason: string | null
}

export interface AntigravitySkillObservation {
  dedupeKey: string
  sessionId: string
  callId: string
  skill: string
  observedAt: number
  workspaceId: string | null
  worktreePath: string | null
  title: string | null
  workerId: string | null
  parentId: string | null
}

export interface AntigravitySkillBucket {
  skill: string
  sessionId: string
  workspaceId: string | null
  worktreePath: string | null
  title: string | null
  workerId: string | null
  parentId: string | null
  count: number
  lastObservedAt: number
  epoch?: number
}

export interface AntigravitySkillState {
  v: 1
  cutoffMs: number
  cursorRowid: number
  pendingRowids: number[]
  seen: string[]
  buckets: Record<string, AntigravitySkillBucket>
}

export interface AntigravitySkillScanOptions {
  epochFor?: (time: number) => number
  maxRowsPerScan?: number
}

export interface AntigravitySkillScanResult {
  observations: AntigravitySkillObservation[]
  state: AntigravitySkillState
  availability: AntigravitySkillAvailability
  changed: boolean
}

const STATE_VERSION = 1
const MAX_SEEN = 10_000
const MAX_PENDING = 1_000
const MAX_BUCKETS = 2_000
const BATCH_SIZE = 500
const DEFAULT_MAX_ROWS_PER_SCAN = 5_000
const TERMINAL_FAILURE_STATES = new Set(['failed', 'error', 'cancelled', 'canceled', 'aborted'])
const SKILL_PATH_RE = /(?:^|[/\\])skills[/\\]([A-Za-z0-9._-]{1,120})[/\\]SKILL\.md$/
const REQUIRED_JOURNAL_COLS = ['session_id', 'item_id', 'kind', 'lifecycle_state', 'payload_json']

function loadSqliteConstructor(): SqliteDbConstructor | null {
  try {
    const req = createRequire(import.meta.url)
    const sqliteMod = req('node:sqlite') as {
      Database?: SqliteDbConstructor
      DatabaseSync?: SqliteDbConstructor
    }
    return sqliteMod.Database ?? sqliteMod.DatabaseSync ?? null
  } catch {
    return null
  }
}

export function emptyAntigravitySkillState(cutoffMs: number): AntigravitySkillState {
  return {
    v: STATE_VERSION,
    cutoffMs: Number.isFinite(cutoffMs) && cutoffMs >= 0 ? Math.floor(cutoffMs) : 0,
    cursorRowid: 0,
    pendingRowids: [],
    seen: [],
    buckets: Object.create(null)
  }
}

export function parseAntigravitySkillState(raw: unknown, fallbackCutoffMs: number): AntigravitySkillState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return emptyAntigravitySkillState(fallbackCutoffMs)
  }
  const obj = raw as Record<string, unknown>
  if (obj.v !== STATE_VERSION) {
    return emptyAntigravitySkillState(fallbackCutoffMs)
  }
  const cutoffMs =
    typeof obj.cutoffMs === 'number' && Number.isFinite(obj.cutoffMs) && obj.cutoffMs >= 0
      ? Math.floor(obj.cutoffMs)
      : Math.floor(fallbackCutoffMs)
  const cursorRowid =
    typeof obj.cursorRowid === 'number' && Number.isFinite(obj.cursorRowid) && obj.cursorRowid >= 0
      ? Math.floor(obj.cursorRowid)
      : 0
  const pendingRowids = Array.isArray(obj.pendingRowids)
    ? obj.pendingRowids
        .filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0)
        .slice(-MAX_PENDING)
    : []
  const seen = Array.isArray(obj.seen)
    ? obj.seen.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(-MAX_SEEN)
    : []
  const buckets: Record<string, AntigravitySkillBucket> = Object.create(null)
  if (obj.buckets && typeof obj.buckets === 'object' && !Array.isArray(obj.buckets)) {
    for (const [k, v] of Object.entries(obj.buckets as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const b = v as Record<string, unknown>
      if (
        typeof b.skill === 'string' &&
        b.skill.length > 0 &&
        typeof b.sessionId === 'string' &&
        b.sessionId.length > 0 &&
        typeof b.count === 'number' &&
        Number.isFinite(b.count) &&
        b.count > 0
      ) {
        buckets[k] = {
          skill: b.skill.slice(0, 120),
          sessionId: b.sessionId.slice(0, 120),
          workspaceId: typeof b.workspaceId === 'string' && b.workspaceId ? b.workspaceId : null,
          worktreePath: typeof b.worktreePath === 'string' && b.worktreePath ? b.worktreePath : null,
          title: typeof b.title === 'string' && b.title ? b.title.slice(0, 120) : null,
          workerId: typeof b.workerId === 'string' && b.workerId ? b.workerId.slice(0, 120) : null,
          parentId: typeof b.parentId === 'string' && b.parentId ? b.parentId.slice(0, 120) : null,
          count: Math.floor(b.count),
          epoch: typeof b.epoch === 'number' && Number.isFinite(b.epoch) ? b.epoch : undefined,
          lastObservedAt:
            typeof b.lastObservedAt === 'number' && Number.isFinite(b.lastObservedAt)
              ? b.lastObservedAt
              : 0
        }
      }
    }
  }
  return { v: STATE_VERSION, cutoffMs, cursorRowid, pendingRowids, seen, buckets }
}

function cloneState(state: AntigravitySkillState): AntigravitySkillState {
  const buckets: Record<string, AntigravitySkillBucket> = Object.create(null)
  for (const [k, v] of Object.entries(state.buckets)) {
    buckets[k] = { ...v }
  }
  return {
    v: STATE_VERSION,
    cutoffMs: state.cutoffMs,
    cursorRowid: state.cursorRowid,
    pendingRowids: [...state.pendingRowids],
    seen: [...state.seen],
    buckets
  }
}

function makeDedupeKey(sessionId: string, callId: string): string {
  return createHash('sha256').update(`${sessionId}\0${callId}`).digest('hex').slice(0, 24)
}

function makeBucketKey(skill: string, sessionId: string, workerId: string | null): string {
  return `${skill}\0${sessionId}\0${workerId ?? ''}`
}

function nonEmptyString(v: unknown, maxLen = 240): string | null {
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  return trimmed ? trimmed.slice(0, maxLen) : null
}

export function extractWorktreePathFromWorkspaceId(workspaceId: string | null): string | null {
  if (!workspaceId) return null
  const sepIdx = workspaceId.indexOf('::')
  const candidate = sepIdx >= 0 ? workspaceId.slice(sepIdx + 2) : workspaceId
  if (candidate.startsWith('/') || /^[A-Za-z]:[/\\]/.test(candidate)) {
    return candidate
  }
  return null
}

function cleanTitle(raw: unknown): string | null {
  const s = nonEmptyString(raw, 120)
  if (!s) return null
  return s.replace(/\s+/g, ' ')
}

function isLockedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /SQLITE_BUSY|database is locked|database table is locked/i.test(msg)
}

interface SessionMeta {
  provider: string | null
  workspaceId: string | null
  title: string | null
  workerId: string | null
  parentId: string | null
}

function parseSessionRecord(recordJson: unknown): SessionMeta | null {
  if (typeof recordJson !== 'string') return null
  try {
    const rec = JSON.parse(recordJson) as Record<string, unknown>
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null
    const location =
      rec.location && typeof rec.location === 'object' && !Array.isArray(rec.location)
        ? (rec.location as Record<string, unknown>)
        : null
    const provTitle =
      rec.providerConversationTitle &&
      typeof rec.providerConversationTitle === 'object' &&
      !Array.isArray(rec.providerConversationTitle)
        ? (rec.providerConversationTitle as Record<string, unknown>)
        : null
    return {
      provider: nonEmptyString(rec.provider, 60)?.toLowerCase() ?? null,
      workspaceId: nonEmptyString(location?.workspaceId, 512),
      title: cleanTitle(rec.conversationName) ?? cleanTitle(provTitle?.title),
      workerId: nonEmptyString(rec.workerId, 120) ?? nonEmptyString(rec.agentId, 120),
      parentId: nonEmptyString(rec.parentSessionId, 120)
    }
  } catch {
    return null
  }
}

export function defaultAntigravityDbPath(orcaAppDirs: readonly string[]): string | null {
  for (const dir of orcaAppDirs) {
    const candidate = path.join(dir, 'agent-session-domain.db')
    if (fs.existsSync(candidate)) return candidate
  }
  return orcaAppDirs.length > 0 ? path.join(orcaAppDirs[0], 'agent-session-domain.db') : null
}

/**
 * Scans Orca's `agent-session-domain.db` strictly read-only for completed Antigravity
 * `read_file` tool calls targeting `skills/<name>/SKILL.md` observed at or after `state.cutoffMs`.
 * Returns a fresh state without mutating the input `state`.
 */
export function scanAntigravitySkills(
  databasePath: string | null,
  inputState: AntigravitySkillState | null,
  now = Date.now(),
  options?: AntigravitySkillScanOptions
): AntigravitySkillScanResult {
  const baseState = inputState ? cloneState(inputState) : emptyAntigravitySkillState(now)
  const initialized = inputState === null
  const maxRowsPerScan = Math.max(1, options?.maxRowsPerScan ?? DEFAULT_MAX_ROWS_PER_SCAN)

  if (!databasePath || !fs.existsSync(databasePath)) {
    return {
      observations: [],
      state: baseState,
      availability: { status: 'unavailable', reason: 'database_missing' },
      changed: initialized
    }
  }

  const Database = loadSqliteConstructor()
  if (!Database) {
    return {
      observations: [],
      state: baseState,
      availability: { status: 'unavailable', reason: 'sqlite_unavailable' },
      changed: initialized
    }
  }

  let db: SqliteReadOnlyDb | null = null
  try {
    db = new Database(databasePath, { readOnly: true, timeout: 1000 })
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => String(r.name ?? ''))
    )
    if (!tables.has('journal_items')) {
      return {
        observations: [],
        state: baseState,
        availability: { status: 'unavailable', reason: 'schema_mismatch' },
        changed: initialized
      }
    }

    const journalCols = new Set(
      db
        .prepare('PRAGMA table_info(journal_items)')
        .all()
        .map((r) => String(r.name ?? ''))
    )
    if (!REQUIRED_JOURNAL_COLS.every((col) => journalCols.has(col))) {
      return {
        observations: [],
        state: baseState,
        availability: { status: 'unavailable', reason: 'schema_mismatch' },
        changed: initialized
      }
    }

    const selectProducerAgent = journalCols.has('producer_agent_id')
      ? 'producer_agent_id'
      : 'NULL AS producer_agent_id'
    const selectProducerParent = journalCols.has('producer_parent_ref')
      ? 'producer_parent_ref'
      : 'NULL AS producer_parent_ref'

    interface CandidateRow {
      sessionId: string
      itemId: string
      callId: string
      skill: string
      observedAt: number
      producerAgentId: string | null
      producerParentRef: string | null
    }

    type EvalResult =
      | { status: 'ignore' }
      | { status: 'malformed' }
      | { status: 'pending'; rowid: number }
      | { status: 'completed'; candidate: CandidateRow }

    const evaluateRow = (row: Record<string, unknown>): EvalResult => {
      const rowid = Number(row.rowid ?? 0)
      const sessionId = nonEmptyString(row.session_id, 120)
      const itemId = nonEmptyString(row.item_id, 512)
      const payloadStr = typeof row.payload_json === 'string' ? row.payload_json : null
      if (!sessionId || !itemId || !payloadStr || !Number.isInteger(rowid) || rowid <= 0) {
        return { status: 'ignore' }
      }

      let payload: Record<string, unknown>
      try {
        const parsed = JSON.parse(payloadStr)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { status: 'malformed' }
        }
        payload = parsed as Record<string, unknown>
      } catch {
        return { status: 'malformed' }
      }

      const observedAt =
        typeof payload.observedAt === 'number' && Number.isFinite(payload.observedAt)
          ? payload.observedAt
          : NaN
      if (Number.isFinite(observedAt) && observedAt < baseState.cutoffMs) {
        return { status: 'ignore' }
      }

      const body =
        payload.body && typeof payload.body === 'object' && !Array.isArray(payload.body)
          ? (payload.body as Record<string, unknown>)
          : null
      if (!body) return { status: 'ignore' }
      if (body.kind !== undefined && body.kind !== 'tool-call') return { status: 'ignore' }
      if (body.name !== 'read_file') return { status: 'ignore' }

      const input =
        body.input && typeof body.input === 'object' && !Array.isArray(body.input)
          ? (body.input as Record<string, unknown>)
          : null
      const filePath = nonEmptyString(input?.file_path, 1024)
      if (!filePath) return { status: 'ignore' }
      const match = SKILL_PATH_RE.exec(filePath)
      if (!match) return { status: 'ignore' }

      const rowLifecycle = nonEmptyString(row.lifecycle_state, 40)?.toLowerCase() ?? null
      const bodyState = nonEmptyString(body.state, 40)?.toLowerCase() ?? null
      if (
        (rowLifecycle && TERMINAL_FAILURE_STATES.has(rowLifecycle)) ||
        (bodyState && TERMINAL_FAILURE_STATES.has(bodyState))
      ) {
        return { status: 'ignore' }
      }

      const isCompleted =
        (rowLifecycle === 'completed' || bodyState === 'completed') &&
        (!rowLifecycle || rowLifecycle === 'completed') &&
        (!bodyState || bodyState === 'completed')
      if (!isCompleted) {
        return { status: 'pending', rowid }
      }

      if (!Number.isFinite(observedAt)) return { status: 'ignore' }

      const callId = nonEmptyString(body.callId, 240) ?? itemId
      return {
        status: 'completed',
        candidate: {
          sessionId,
          itemId,
          callId,
          skill: match[1],
          observedAt,
          producerAgentId: nonEmptyString(row.producer_agent_id, 120),
          producerParentRef: nonEmptyString(row.producer_parent_ref, 120)
        }
      }
    }

    const candidates: CandidateRow[] = []
    let partialReason: string | null = null
    let changed = initialized

    // Detect DB replacement / VACUUM shrinkage where max rowid fell below our durable cursor.
    const maxRowidRow = db.prepare('SELECT MAX(rowid) AS max_rowid FROM journal_items').all()[0]
    const maxRowid = Number(maxRowidRow?.max_rowid ?? 0)
    if (Number.isFinite(maxRowid) && maxRowid < baseState.cursorRowid) {
      baseState.cursorRowid = 0
      baseState.pendingRowids = []
      changed = true
    }

    const pendingSet = new Set(baseState.pendingRowids)
    const pendingBefore = baseState.pendingRowids.length

    // 1. Re-check previously observed in-flight/pending read_file SKILL.md calls.
    if (baseState.pendingRowids.length > 0) {
      const existingPending = [...baseState.pendingRowids]
      for (let i = 0; i < existingPending.length; i += 200) {
        const chunk = existingPending.slice(i, i + 200)
        const placeholders = chunk.map(() => '?').join(',')
        const rows = db
          .prepare(
            `SELECT rowid, session_id, item_id, lifecycle_state,
                    ${selectProducerAgent}, ${selectProducerParent}, payload_json
             FROM journal_items
             WHERE rowid IN (${placeholders})`
          )
          .all(...chunk)
        const foundRowids = new Set<number>()
        for (const row of rows) {
          const rid = Number(row.rowid ?? 0)
          foundRowids.add(rid)
          const evaluated = evaluateRow(row)
          if (evaluated.status === 'completed') {
            candidates.push(evaluated.candidate)
            pendingSet.delete(rid)
          } else if (evaluated.status === 'pending') {
            // Still in flight
          } else {
            if (evaluated.status === 'malformed') partialReason ??= 'malformed_rows'
            pendingSet.delete(rid)
          }
        }
        for (const rid of chunk) {
          if (!foundRowids.has(rid)) pendingSet.delete(rid)
        }
      }
    }

    // 2. Bounded forward scan from durable cursorRowid.
    const stmt = db.prepare(`
      SELECT rowid, session_id, item_id, lifecycle_state,
             ${selectProducerAgent}, ${selectProducerParent}, payload_json
      FROM journal_items
      WHERE rowid > ?
        AND kind = 'tool-call'
        AND json_extract(payload_json, '$.body.name') = 'read_file'
        AND json_extract(payload_json, '$.body.input') LIKE '%SKILL.md%'
      ORDER BY rowid ASC
      LIMIT ?
    `)

    let lastRowid = baseState.cursorRowid
    let scannedRows = 0

    while (scannedRows < maxRowsPerScan) {
      const limit = Math.min(BATCH_SIZE, maxRowsPerScan - scannedRows)
      const rows = stmt.all(lastRowid, limit)
      if (rows.length === 0) break
      scannedRows += rows.length
      lastRowid = Number(rows[rows.length - 1].rowid ?? lastRowid)

      for (const row of rows) {
        const evaluated = evaluateRow(row)
        if (evaluated.status === 'completed') {
          candidates.push(evaluated.candidate)
        } else if (evaluated.status === 'pending') {
          pendingSet.add(evaluated.rowid)
        } else if (evaluated.status === 'malformed') {
          partialReason ??= 'malformed_rows'
        }
      }

      if (rows.length < limit) break
      if (scannedRows >= maxRowsPerScan) {
        partialReason ??= 'scan_limit_reached'
      }
    }

    if (lastRowid > baseState.cursorRowid) {
      baseState.cursorRowid = lastRowid
      changed = true
    }

    const nextPending = [...pendingSet].slice(-MAX_PENDING)
    if (
      nextPending.length !== pendingBefore ||
      nextPending.some((rid, idx) => rid !== baseState.pendingRowids[idx])
    ) {
      baseState.pendingRowids = nextPending
      changed = true
    }

    const sessionIds = [...new Set(candidates.map((c) => c.sessionId))]
    const sessionMetaById = new Map<string, SessionMeta>()
    const chatWorkspaceById = new Map<string, string>()

    if (sessionIds.length > 0 && tables.has('agent_session_records')) {
      const hasRecordJson = db
        .prepare('PRAGMA table_info(agent_session_records)')
        .all()
        .some((r) => String(r.name ?? '') === 'record_json')
      if (hasRecordJson) {
        for (let i = 0; i < sessionIds.length; i += 200) {
          const chunk = sessionIds.slice(i, i + 200)
          const placeholders = chunk.map(() => '?').join(',')
          const metaRows = db
            .prepare(
              `SELECT session_id, record_json FROM agent_session_records WHERE session_id IN (${placeholders})`
            )
            .all(...chunk)
          for (const mr of metaRows) {
            const sid = nonEmptyString(mr.session_id, 120)
            if (!sid) continue
            const parsed = parseSessionRecord(mr.record_json)
            if (parsed) sessionMetaById.set(sid, parsed)
          }
        }
      }
    }

    if (sessionIds.length > 0 && tables.has('journal_chat_state')) {
      const chatCols = new Set(
        db
          .prepare('PRAGMA table_info(journal_chat_state)')
          .all()
          .map((r) => String(r.name ?? ''))
      )
      if (chatCols.has('session_id') && chatCols.has('workspace_id')) {
        for (let i = 0; i < sessionIds.length; i += 200) {
          const chunk = sessionIds.slice(i, i + 200)
          const placeholders = chunk.map(() => '?').join(',')
          const chatRows = db
            .prepare(
              `SELECT session_id, workspace_id FROM journal_chat_state WHERE session_id IN (${placeholders})`
            )
            .all(...chunk)
          for (const cr of chatRows) {
            const sid = nonEmptyString(cr.session_id, 120)
            const wid = nonEmptyString(cr.workspace_id, 512)
            if (sid && wid) chatWorkspaceById.set(sid, wid)
          }
        }
      }
    }

    const seenSet = new Set(baseState.seen)
    const newObservations: AntigravitySkillObservation[] = []

    for (const c of candidates) {
      const meta = sessionMetaById.get(c.sessionId)
      if (meta?.provider && meta.provider !== 'antigravity') continue
      if (!meta?.provider && !c.itemId.includes(':antigravity:')) continue

      const dedupeKey = makeDedupeKey(c.sessionId, c.callId)
      if (seenSet.has(dedupeKey)) continue

      seenSet.add(dedupeKey)
      baseState.seen.push(dedupeKey)
      if (baseState.seen.length > MAX_SEEN) {
        const dropped = baseState.seen.shift()
        if (dropped) seenSet.delete(dropped)
      }

      const workspaceId = meta?.workspaceId ?? chatWorkspaceById.get(c.sessionId) ?? null
      const worktreePath = extractWorktreePathFromWorkspaceId(workspaceId)
      const workerId = c.producerAgentId ?? meta?.workerId ?? null
      const parentId = c.producerParentRef ?? meta?.parentId ?? null
      const title = meta?.title ?? null

      const obs: AntigravitySkillObservation = {
        dedupeKey,
        sessionId: c.sessionId,
        callId: c.callId,
        skill: c.skill,
        observedAt: c.observedAt,
        workspaceId,
        worktreePath,
        title,
        workerId,
        parentId
      }
      newObservations.push(obs)

      const epoch = options?.epochFor?.(c.observedAt) ?? 0
      const key = makeBucketKey(c.skill, c.sessionId, workerId)
      const bKey = epoch ? `${epoch}:${key}` : key
      const existing = baseState.buckets[bKey]
      if (existing) {
        existing.count += 1
        if (c.observedAt > existing.lastObservedAt) existing.lastObservedAt = c.observedAt
        if (!existing.workspaceId && workspaceId) existing.workspaceId = workspaceId
        if (!existing.worktreePath && worktreePath) existing.worktreePath = worktreePath
        if (!existing.title && title) existing.title = title
        if (!existing.parentId && parentId) existing.parentId = parentId
      } else {
        if (Object.keys(baseState.buckets).length >= MAX_BUCKETS) {
          const oldestKey = Object.keys(baseState.buckets).sort(
            (a, b) => baseState.buckets[a].lastObservedAt - baseState.buckets[b].lastObservedAt
          )[0]
          if (oldestKey) delete baseState.buckets[oldestKey]
        }
        baseState.buckets[bKey] = {
          skill: c.skill,
          sessionId: c.sessionId,
          workspaceId,
          worktreePath,
          title,
          workerId,
          parentId,
          count: 1,
          epoch,
          lastObservedAt: c.observedAt
        }
      }
      changed = true
    }

    return {
      observations: newObservations,
      state: baseState,
      availability: partialReason
        ? { status: 'partial', reason: partialReason }
        : { status: 'ok', reason: null },
      changed
    }
  } catch (err) {
    return {
      observations: [],
      state: baseState,
      availability: {
        status: 'unavailable',
        reason: isLockedError(err) ? 'database_locked' : 'database_error'
      },
      changed: initialized
    }
  } finally {
    try {
      db?.close()
    } catch {
      // Ignore close error
    }
  }
}

export interface SkillRowWorkspaceMeta {
  id: string
  name: string
  path: string
}

export interface SkillRowSessionMeta {
  sessionId: string
  title?: string | null
  workspaceId?: string | null
}

/**
 * Converts persisted Antigravity skill buckets into `SkillUsageRow` entries using
 * verified Orca workspace/session metadata. Never merges distinct sessions/workers
 * that happen to share a worktree, and never infers identity from cwd.
 */
export function buildAntigravitySkillRows(
  state: AntigravitySkillState,
  workspaces: readonly SkillRowWorkspaceMeta[],
  sessionsById: ReadonlyMap<string, SkillRowSessionMeta>,
  include?: (workspaceId: string, epoch: number) => boolean
): SkillUsageRow[] {
  const byId = new Map(workspaces.map((w) => [w.id, w]))
  const byPath = new Map(workspaces.map((w) => [w.path, w]))
  const rows = new Map<string, SkillUsageRow>()

  for (const bucket of Object.values(state.buckets)) {
    const ws =
      (bucket.workspaceId ? byId.get(bucket.workspaceId) : undefined) ??
      (bucket.worktreePath ? byPath.get(bucket.worktreePath) : undefined)
    const sessionMeta = sessionsById.get(bucket.sessionId)
    const wsFromSession =
      !ws && sessionMeta?.workspaceId ? byId.get(sessionMeta.workspaceId) : undefined
    const resolvedWs = ws ?? wsFromSession
    const worktree =
      resolvedWs?.name ?? (bucket.worktreePath ? path.basename(bucket.worktreePath) : null)

    const workspaceId = resolvedWs?.id ?? bucket.workspaceId ?? sessionMeta?.workspaceId ?? ''
    if (include && !include(workspaceId, bucket.epoch ?? 0)) continue
    const key = makeBucketKey(bucket.skill, bucket.sessionId, bucket.workerId)
    const previous = rows.get(key)
    if (previous) {
      previous.count += bucket.count
      continue
    }
    rows.set(key, {
      name: bucket.skill,
      agent: 'antigravity',
      workspaceId,
      count: bucket.count,
      worktree,
      title: bucket.title ?? sessionMeta?.title ?? null,
      sessionId: bucket.sessionId,
      worker: bucket.workerId ?? null,
      parentSessionId: bucket.parentId ?? null
    })
  }

  return [...rows.values()]
}

export const ANTIGRAVITY_SKILL_STORAGE_KEY = 'antigravitySkills.v1'

/**
 * Coordinates cutoff initialization, incremental read-only DB scanning, and atomic
 * plugin-storage persistence without advancing durable state when persistence fails.
 */
export class AntigravitySkillTracker {
  private readonly storage: OrcaWorkerApi['storage']
  private readonly storageKey: string
  private state: AntigravitySkillState | null = null
  private persisted = false
  private running = false
  private availability: AntigravitySkillAvailability = {
    status: 'unavailable',
    reason: 'not_scanned'
  }

  constructor(
    storage: OrcaWorkerApi['storage'],
    storageKey = ANTIGRAVITY_SKILL_STORAGE_KEY
  ) {
    this.storage = storage
    this.storageKey = storageKey
  }

  async init(now = Date.now()): Promise<void> {
    try {
      const saved = await loadJson(this.storage, this.storageKey)
      if (saved) {
        this.state = parseAntigravitySkillState(saved, now)
        this.persisted = true
        return
      }
    } catch {
      // Fall through to initialize fresh cutoff
    }
    const initial = emptyAntigravitySkillState(now)
    this.state = initial
    try {
      await saveJson(this.storage, this.storageKey, initial)
      this.persisted = true
    } catch {
      this.persisted = false
    }
  }

  async scan(
    databasePath: string | null,
    disabled: boolean,
    now = Date.now(),
    epochFor?: (time: number) => number
  ): Promise<void> {
    if (disabled || this.running) return
    this.running = true
    try {
      if (!this.state) await this.init(now)
      const current = this.state ?? emptyAntigravitySkillState(now)
      const res = scanAntigravitySkills(databasePath, current, now, { epochFor })
      this.availability = res.availability
      if (res.changed || !this.persisted) {
        await saveJson(this.storage, this.storageKey, res.state)
        this.state = res.state
        this.persisted = true
      }
    } catch {
      // Do not advance durable state (`this.state` / `this.persisted`) when persistence fails.
      if (this.availability.status === 'ok') {
        this.availability = { status: 'partial', reason: 'storage_error' }
      }
    } finally {
      this.running = false
    }
  }

  getRows(
    disabled: boolean,
    workspaces: readonly SkillRowWorkspaceMeta[],
    sessionsById: ReadonlyMap<string, SkillRowSessionMeta>,
    include?: (workspaceId: string, epoch: number) => boolean
  ): SkillUsageRow[] {
    if (disabled || !this.state) return []
    return buildAntigravitySkillRows(this.state, workspaces, sessionsById, include)
  }

  getSourceStatus(disabled: boolean): SkillSourceStatus {
    if (disabled) {
      return { agent: 'antigravity', status: 'disabled', reason: 'disabled_in_settings' }
    }
    return {
      agent: 'antigravity',
      status: this.availability.status,
      reason: this.availability.reason
    }
  }
}

