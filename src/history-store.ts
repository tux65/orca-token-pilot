import crypto from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import type { MonthStorageSummary, ScopeMode, StorageInfo } from './protocol'
import type { CachedFileSummary, CachedSkippedEntry, HistoricalCachePayload } from './scanner'
import { loadJson, saveJson } from './store'

type Storage = OrcaWorkerApi['storage']

export const HISTORY_MANIFEST_KEY = 'history.v8.manifest'
export const HISTORY_MONTH_PREFIX = 'history.v8.'
export const HISTORY_V8_VERSION = 8

export interface MonthPartitionMeta extends MonthStorageSummary {
  hash: string
}

export interface MonthlyHistoryManifest {
  v: number
  months: Record<string, MonthPartitionMeta>
  skipped?: Record<string, CachedSkippedEntry>
  observedOrca?: string[]
}

export interface MonthPartitionPayload {
  month: string
  files: Record<string, CachedFileSummary>
}

export function monthKeyForTimestamp(tsMs: number): string {
  const safe = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now()
  return new Date(safe).toISOString().slice(0, 7)
}

export function monthStorageKey(month: string): string {
  return `${HISTORY_MONTH_PREFIX}${month}`
}

function hashPayload(jsonText: string): string {
  return crypto.createHash('sha256').update(jsonText).digest('hex').slice(0, 16)
}

function computeFileSpan(summary: CachedFileSummary): { minTs: number; maxTs: number } {
  let minTs = Number.isFinite(summary.createdAtMs) ? (summary.createdAtMs as number) : summary.updatedAtMs
  let maxTs = summary.updatedAtMs
  for (const t of summary.turns) {
    if (t.ts < minTs) minTs = t.ts
    if (t.ts > maxTs) maxTs = t.ts
  }
  return { minTs, maxTs }
}

function computeMonthMeta(month: string, files: Record<string, CachedFileSummary>): MonthPartitionMeta {
  const payload: MonthPartitionPayload = { month, files }
  const jsonText = JSON.stringify(payload)
  let minTs = Number.POSITIVE_INFINITY
  let maxTs = 0
  let sessionCount = 0
  for (const summary of Object.values(files)) {
    sessionCount++
    const span = computeFileSpan(summary)
    if (span.minTs < minTs) minTs = span.minTs
    if (span.maxTs > maxTs) maxTs = span.maxTs
  }
  if (!Number.isFinite(minTs)) minTs = 0
  return {
    month,
    bytes: Buffer.byteLength(jsonText, 'utf8'),
    sessionCount,
    minTs,
    maxTs,
    hash: hashPayload(jsonText)
  }
}

function asManifest(raw: unknown): MonthlyHistoryManifest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const obj = raw as Record<string, unknown>
  if (obj.v !== HISTORY_V8_VERSION || typeof obj.months !== 'object' || obj.months === null) return null
  return {
    v: HISTORY_V8_VERSION,
    months: { ...(obj.months as Record<string, MonthPartitionMeta>) },
    ...(obj.skipped && typeof obj.skipped === 'object' ? { skipped: obj.skipped as Record<string, CachedSkippedEntry> } : {}),
    ...(Array.isArray(obj.observedOrca) ? { observedOrca: obj.observedOrca.filter((x): x is string => typeof x === 'string') } : {})
  }
}

/**
 * Manages monthly-partitioned historical session storage (`history.v8.YYYY-MM`) backed by
 * `saveJson`/`loadJson` chunking in `src/store.ts`, plus a compact manifest (`history.v8.manifest`).
 */
export class MonthlyHistoryStore {
  private manifest: MonthlyHistoryManifest | null = null

  constructor(private readonly storage: Storage) {}

  async loadManifest(): Promise<MonthlyHistoryManifest> {
    if (this.manifest) return this.manifest
    const parsed = asManifest(await this.storage.get(HISTORY_MANIFEST_KEY))
    this.manifest = parsed ?? { v: HISTORY_V8_VERSION, months: {} }
    return this.manifest
  }

  async hasManifest(): Promise<boolean> {
    const raw = await this.storage.get(HISTORY_MANIFEST_KEY)
    return asManifest(raw) !== null
  }

  /**
   * Persists only the monthly partitions whose content hash changed, then updates the manifest.
   * Untouched past months are never re-serialized or rewritten.
   */
  async persistDirtyMonths(
    filesByPath: Record<string, CachedFileSummary>,
    observedOrca: string[],
    skipped?: Record<string, CachedSkippedEntry>
  ): Promise<void> {
    const current = await this.loadManifest()
    const grouped = new Map<string, Record<string, CachedFileSummary>>()

    for (const [filePath, summary] of Object.entries(filesByPath)) {
      const month = monthKeyForTimestamp(summary.updatedAtMs)
      let bucket = grouped.get(month)
      if (!bucket) {
        bucket = {}
        grouped.set(month, bucket)
      }
      bucket[filePath] = summary
    }

    const nextMonths: Record<string, MonthPartitionMeta> = { ...current.months }
    let manifestDirty = false

    for (const [month, files] of grouped.entries()) {
      const meta = computeMonthMeta(month, files)
      const prevMeta = current.months[month]
      if (!prevMeta || prevMeta.hash !== meta.hash) {
        await saveJson(this.storage, monthStorageKey(month), { month, files } satisfies MonthPartitionPayload)
        nextMonths[month] = meta
        manifestDirty = true
      }
    }

    // Remove months that no longer contain any sessions (e.g. provider disabled)
    for (const existingMonth of Object.keys(current.months)) {
      if (!grouped.has(existingMonth)) {
        await deleteChunkedKey(this.storage, monthStorageKey(existingMonth))
        delete nextMonths[existingMonth]
        manifestDirty = true
      }
    }

    const prevObs = JSON.stringify(current.observedOrca ?? [])
    const nextObs = JSON.stringify(observedOrca)
    if (prevObs !== nextObs) manifestDirty = true

    const prevSkip = JSON.stringify(current.skipped ?? {})
    const nextSkip = JSON.stringify(skipped ?? {})
    if (prevSkip !== nextSkip) manifestDirty = true

    if (!manifestDirty && Object.keys(current.months).length > 0) return

    const nextManifest: MonthlyHistoryManifest = {
      v: HISTORY_V8_VERSION,
      months: nextMonths,
      ...(skipped && Object.keys(skipped).length > 0 ? { skipped } : {}),
      ...(observedOrca.length > 0 ? { observedOrca } : {})
    }
    await this.storage.set(HISTORY_MANIFEST_KEY, nextManifest)
    this.manifest = nextManifest
  }

  /**
   * Loads all monthly partitions whose `[minTs, maxTs]` overlaps `[startMs, endMs]`.
   * Passing `null` for both bounds loads every archived month.
   */
  async loadAllForRange(startMs: number | null, endMs: number | null): Promise<HistoricalCachePayload> {
    const manifest = await this.loadManifest()
    const files: Record<string, CachedFileSummary> = {}

    for (const meta of Object.values(manifest.months)) {
      if (startMs !== null && meta.maxTs > 0 && meta.maxTs < startMs) continue
      if (endMs !== null && meta.minTs > 0 && meta.minTs > endMs) continue
      const raw = (await loadJson(this.storage, monthStorageKey(meta.month))) as MonthPartitionPayload | null
      if (raw && typeof raw.files === 'object' && raw.files !== null) {
        Object.assign(files, raw.files)
      }
    }

    return {
      files,
      ...(manifest.skipped ? { skipped: manifest.skipped } : {}),
      ...(manifest.observedOrca ? { observedOrca: manifest.observedOrca } : {})
    }
  }

  /**
   * One-time upgrade from legacy `historicalSessions.v7` to monthly `v8` partitions.
   * Only removes the legacy key after `history.v8.manifest` is persisted.
   */
  async migrateFromV7(legacyKey: string): Promise<boolean> {
    if (await this.hasManifest()) return false
    const legacy = (await this.storage.get(legacyKey)) as HistoricalCachePayload | undefined
    if (!legacy || typeof legacy !== 'object' || typeof legacy.files !== 'object' || legacy.files === null) {
      return false
    }
    await this.persistDirtyMonths(legacy.files, legacy.observedOrca ?? [], legacy.skipped)
    await this.storage.delete(legacyKey)
    return true
  }

  /**
   * Verifies each month in `history.v8.manifest` against its stored chunked partition and
   * repairs any mismatched metadata without discarding intact months.
   */
  async verifyAndHealManifest(): Promise<boolean> {
    const manifest = await this.loadManifest()
    let repaired = false
    const nextMonths: Record<string, MonthPartitionMeta> = {}

    for (const [month, meta] of Object.entries(manifest.months)) {
      const raw = (await loadJson(this.storage, monthStorageKey(month))) as MonthPartitionPayload | null
      if (!raw || typeof raw.files !== 'object' || raw.files === null) {
        repaired = true
        continue
      }
      const actual = computeMonthMeta(month, raw.files)
      if (
        actual.hash !== meta.hash ||
        actual.sessionCount !== meta.sessionCount ||
        actual.minTs !== meta.minTs ||
        actual.maxTs !== meta.maxTs
      ) {
        nextMonths[month] = actual
        repaired = true
      } else {
        nextMonths[month] = meta
      }
    }

    if (repaired) {
      const healed: MonthlyHistoryManifest = { ...manifest, months: nextMonths }
      await this.storage.set(HISTORY_MANIFEST_KEY, healed)
      this.manifest = healed
    }
    return repaired
  }

  async getStorageInfo(defaultStatsScope: ScopeMode, skillHistoryBytes: number): Promise<StorageInfo> {
    const manifest = await this.loadManifest()
    const months: MonthStorageSummary[] = Object.values(manifest.months)
      .map(({ month, bytes, sessionCount, minTs, maxTs }) => ({ month, bytes, sessionCount, minTs, maxTs }))
      .sort((a, b) => b.month.localeCompare(a.month))
    const historyBytes = months.reduce((sum, m) => sum + m.bytes, 0)
    const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), 'utf8')
    const sessionCount = months.reduce((sum, m) => sum + m.sessionCount, 0)
    return {
      totalBytes: historyBytes + manifestBytes + Math.max(0, skillHistoryBytes),
      historyBytes,
      manifestBytes,
      skillHistoryBytes: Math.max(0, skillHistoryBytes),
      sessionCount,
      monthCount: months.length,
      months,
      defaultStatsScope
    }
  }

  /**
   * Deletes monthly partitions strictly older than `cutoffMonth` (`YYYY-MM`).
   * Cleans up all chunk keys + generation pointer for removed months.
   */
  async pruneMonthsBefore(
    cutoffMonth: string,
    defaultStatsScope: ScopeMode,
    skillHistoryBytes: number
  ): Promise<StorageInfo> {
    const manifest = await this.loadManifest()
    const nextMonths: Record<string, MonthPartitionMeta> = {}

    for (const [month, meta] of Object.entries(manifest.months)) {
      if (month < cutoffMonth) {
        await deleteChunkedKey(this.storage, monthStorageKey(month))
      } else {
        nextMonths[month] = meta
      }
    }

    const updated: MonthlyHistoryManifest = { ...manifest, months: nextMonths }
    await this.storage.set(HISTORY_MANIFEST_KEY, updated)
    this.manifest = updated
    return this.getStorageInfo(defaultStatsScope, skillHistoryBytes)
  }
}

async function deleteChunkedKey(storage: Storage, key: string): Promise<void> {
  const ptr = (await storage.get(`${key}.p`)) as { gen?: number; n?: number } | undefined
  if (ptr && Number.isInteger(ptr.gen) && Number.isInteger(ptr.n)) {
    for (let i = 0; i < (ptr.n as number); i++) {
      await storage.delete(`${key}.${ptr.gen}.${i}`)
    }
  }
  await storage.delete(`${key}.p`)
}
