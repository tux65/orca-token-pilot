import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { MonthlyHistoryStore, monthKeyForTimestamp } from './history-store'
import type { CachedFileSummary } from './scanner'

type Storage = OrcaWorkerApi['storage']

function createMemoryStorage(options?: { failKey?: string }): {
  storage: Storage
  writes: string[]
  data: Map<string, unknown>
} {
  const data = new Map<string, unknown>()
  const writes: string[] = []
  const storage: Storage = {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return data.get(key) as T | undefined
    },
    async set(key: string, value: unknown): Promise<void> {
      if (options?.failKey && key.startsWith(options.failKey)) {
        throw new Error(`Injected write failure for ${key}`)
      }
      writes.push(key)
      data.set(key, JSON.parse(JSON.stringify(value)))
    },
    async delete(key: string): Promise<void> {
      data.delete(key)
    }
  } as Storage
  return { storage, writes, data }
}

function makeSummary(id: string, startMs: number, endMs: number, tokens = 100): CachedFileSummary {
  return {
    sessionId: id,
    agent: 'codex',
    sizeBytes: 256,
    mtimeMs: endMs,
    createdAtMs: startMs,
    updatedAtMs: endMs,
    cwd: '/demo/worktree',
    turns: [
      { k: 't1', ts: startMs, in: tokens, out: 0, tot: tokens },
      { k: 't2', ts: endMs, in: tokens, out: 0, tot: tokens }
    ]
  }
}

test('persistDirtyMonths writes only dirty month partitions and skips untouched past months', async () => {
  const { storage, writes } = createMemoryStorage()
  const store = new MonthlyHistoryStore(storage)
  const nov = Date.UTC(2026, 10, 15, 12, 0)
  const dec = Date.UTC(2026, 11, 20, 12, 0)

  await store.persistDirtyMonths(
    {
      '/a/nov.jsonl': makeSummary('nov1', nov, nov),
      '/a/dec.jsonl': makeSummary('dec1', dec, dec)
    },
    []
  )
  writes.length = 0

  // Update only December; November must not be rewritten.
  await store.persistDirtyMonths(
    {
      '/a/nov.jsonl': makeSummary('nov1', nov, nov),
      '/a/dec.jsonl': makeSummary('dec1', dec, dec + 60_000, 200)
    },
    ['codex:dec1']
  )

  assert.ok(writes.some((k) => k.startsWith('history.v8.2026-12.')))
  assert.ok(!writes.some((k) => k.startsWith('history.v8.2026-11.')))
  assert.ok(writes.includes('history.v8.manifest'))
})

test('loadAllForRange loads overlapping months including cross-month sessions', async () => {
  const { storage } = createMemoryStorage()
  const store = new MonthlyHistoryStore(storage)
  const novEnd = Date.UTC(2026, 10, 30, 23, 45)
  const decStart = Date.UTC(2026, 11, 1, 0, 30)
  const octMid = Date.UTC(2026, 9, 10, 12, 0)

  await store.persistDirtyMonths(
    {
      '/a/oct.jsonl': makeSummary('oct1', octMid, octMid),
      '/a/cross.jsonl': makeSummary('cross1', novEnd, decStart)
    },
    []
  )

  const loaded = await store.loadAllForRange(Date.UTC(2026, 10, 30, 0, 0), Date.UTC(2026, 10, 30, 23, 59))
  assert.ok('/a/cross.jsonl' in loaded.files)
  assert.ok(!('/a/oct.jsonl' in loaded.files))
})

test('migrateFromV7 keeps legacy v7 intact if manifest write fails', async () => {
  const { storage, data } = createMemoryStorage({ failKey: 'history.v8.manifest' })
  const nov = Date.UTC(2026, 10, 15, 12, 0)
  data.set('historicalSessions.v7', {
    files: { '/a/nov.jsonl': makeSummary('nov1', nov, nov) }
  })

  const store = new MonthlyHistoryStore(storage)
  await assert.rejects(() => store.migrateFromV7('historicalSessions.v7'))
  assert.ok(data.has('historicalSessions.v7'))
})

test('verifyAndHealManifest repairs mismatched month metadata on startup', async () => {
  const { storage, data } = createMemoryStorage()
  const store = new MonthlyHistoryStore(storage)
  const dec = Date.UTC(2026, 11, 20, 12, 0)

  await store.persistDirtyMonths({ '/a/dec.jsonl': makeSummary('dec1', dec, dec) }, [])
  // Corrupt manifest sessionCount for 2026-12
  const manifest = data.get('history.v8.manifest') as {
    months: Record<string, { sessionCount: number }>
  }
  manifest.months[monthKeyForTimestamp(dec)].sessionCount = 99
  data.set('history.v8.manifest', manifest)

  const healedStore = new MonthlyHistoryStore(storage)
  const healed = await healedStore.verifyAndHealManifest()
  assert.equal(healed, true)
  const info = await healedStore.getStorageInfo('worktree', 0)
  assert.equal(info.sessionCount, 1)
  assert.equal(info.monthCount, 1)
})

test('getStorageInfo sums bytes accurately and pruneMonthsBefore removes older months', async () => {
  const { storage } = createMemoryStorage()
  const store = new MonthlyHistoryStore(storage)
  const jan = Date.UTC(2026, 0, 15, 12, 0)
  const dec = Date.UTC(2026, 11, 20, 12, 0)

  await store.persistDirtyMonths(
    {
      '/a/jan.jsonl': makeSummary('jan1', jan, jan),
      '/a/dec.jsonl': makeSummary('dec1', dec, dec)
    },
    []
  )

  const before = await store.getStorageInfo('worktree', 512)
  assert.equal(before.monthCount, 2)
  assert.equal(before.sessionCount, 2)
  assert.equal(before.skillHistoryBytes, 512)
  assert.ok(before.totalBytes > before.historyBytes)

  const after = await store.pruneMonthsBefore('2026-06', 'worktree', 512)
  assert.equal(after.monthCount, 1)
  assert.equal(after.sessionCount, 1)
  assert.equal(after.months[0].month, '2026-12')
})

test('persistDirtyMonths removes month partitions when all sessions in that month are gone', async () => {
  const { storage } = createMemoryStorage()
  const store = new MonthlyHistoryStore(storage)
  const jan = Date.UTC(2026, 0, 15, 12, 0)
  const dec = Date.UTC(2026, 11, 20, 12, 0)

  await store.persistDirtyMonths(
    {
      '/a/jan.jsonl': makeSummary('jan1', jan, jan),
      '/a/dec.jsonl': makeSummary('dec1', dec, dec)
    },
    []
  )
  // Re-persist with only December (e.g. January's provider was disabled)
  await store.persistDirtyMonths(
    {
      '/a/dec.jsonl': makeSummary('dec1', dec, dec)
    },
    []
  )

  const info = await store.getStorageInfo('worktree', 0)
  assert.equal(info.monthCount, 1)
  assert.equal(info.months[0].month, '2026-12')
})
