import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'
import { createId } from '@shared/factories'
import { stableJson, targetDefinition } from '@shared/targetSync'
import type { Target, TargetVersion, TargetVersionSummary } from '@shared/types'

const MAX_UNTAGGED = 100
const BACKGROUND_BYTES = 4 * 1024 * 1024
const preparing = new Map<string, Promise<void>>()
type Entry = TargetVersionSummary & { signature: string; snapshot?: Target; retired?: string[] }

function summary(item: Entry): TargetVersionSummary {
  const { version_id, version, created_at, label, tagged_at, method, url, name } = item
  return { version_id, version, created_at, label, tagged_at, method, url, name }
}

function entry(item: TargetVersion): Entry {
  const { method, url, name } = item.snapshot
  return { ...item, method, url, name }
}

function snapshotPath(directory: string, id: string): string {
  return path.join(directory, `snapshot-${id}.json`)
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id)
}

function validateEntries(items: Entry[]): void {
  if (!Array.isArray(items)) throw new Error('接口历史索引损坏')
  const ids = new Set<string>()
  for (const item of items) {
    // The snapshot file system may be case-insensitive.
    const id = item?.version_id
    if (!validId(id) || (item.retired !== undefined && (!Array.isArray(item.retired) || !item.retired.every(validId))) ||
        ids.has(id.toLowerCase()) || !Number.isSafeInteger(item.version)) {
      throw new Error('接口历史版本无效或重复，已保留原始文件')
    }
    ids.add(id.toLowerCase())
  }
}

function readLegacy(file: string): Entry[] {
  const { versions } = JSON.parse(fs.readFileSync(file, 'utf8')) as { versions: TargetVersion[] }
  if (!Array.isArray(versions)) throw new Error('接口历史文件损坏')
  validateEntries(versions)
  return versions.map(entry)
}

function writeEntries(directory: string, items: Entry[]): void {
  validateEntries(items)
  const written: string[] = []
  try {
    for (const item of items) {
      if (!item.snapshot) continue
      const file = snapshotPath(directory, item.version_id)
      atomicWrite(file, item.snapshot)
      written.push(file)
    }
    atomicWrite(path.join(directory, 'index.json'), items.map(({ snapshot, ...meta }) => meta))
  } catch (error) {
    for (const file of written) fs.rmSync(file, { force: true })
    throw error
  }
}

function latestSignature(item: Entry): string {
  // A migrated signature may predate the exclusion of runtime fields.
  return item.snapshot ? signature(stableJson(targetDefinition(item.snapshot))) : item.signature
}

export function stageLegacyHistory(legacy: string, stage: string): void {
  const items = readLegacy(legacy)
  if (items.length) items[0].signature = latestSignature(items[0])
  writeEntries(stage, items)
}

function runWorker<T>(file: string, data: { legacy: string; stage?: string }): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(file, { workerData: data })
    let result: T
    worker.once('message', message => { result = message })
    worker.once('error', reject)
    worker.once('exit', code => code === 0 ? resolve(result) : reject(new Error('接口历史处理失败')))
  })
}

function atomicWrite(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
  }
}

function signature(definition: string): string {
  return createHash('sha1').update(definition).digest('hex')
}

/**
 * Keep the single-version case (including bulk imports) in the original file.
 * On the next edit, publish a small index pointing to immutable snapshot files.
 * The project tree and its Git format are independent of this local history.
 */
export class TargetHistory {
  readonly directory: string
  private readonly index: string

  constructor(readonly legacy: string) {
    this.directory = legacy + '.d'
    this.index = path.join(this.directory, 'index.json')
  }

  /** Browsing an old history must not change its format. */
  async listForEditor(workerFile: string): Promise<TargetVersionSummary[]> {
    const active = preparing.get(this.legacy)
    if (active) await active
    const stat = fs.statSync(this.legacy, { throwIfNoEntry: false })
    if (!stat || stat.size < BACKGROUND_BYTES) return this.list()
    let result: TargetVersionSummary[]
    try {
      result = await runWorker<TargetVersionSummary[]>(workerFile, { legacy: this.legacy })
    } catch (error) {
      if (this.unchanged(stat)) throw error
      return this.list()
    }
    return this.unchanged(stat) ? result : this.list()
  }

  /** Prepare an old file off the main thread. No checked write spans an await. */
  async prepareLargeHistory(workerFile: string, stillCurrent?: () => boolean): Promise<void> {
    const active = preparing.get(this.legacy)
    if (active) return active
    const before = fs.statSync(this.legacy, { throwIfNoEntry: false })
    if (!before || before.size < BACKGROUND_BYTES || fs.existsSync(this.directory)) return
    if (stillCurrent && !stillCurrent()) return
    const work = this.convert(before, workerFile).finally(() => preparing.delete(this.legacy))
    preparing.set(this.legacy, work)
    return work
  }

  private unchanged(before: fs.Stats): boolean {
    const now = fs.statSync(this.legacy, { throwIfNoEntry: false })
    return !!now && now.ino === before.ino && now.size === before.size &&
      now.ctimeMs === before.ctimeMs && now.mtimeMs === before.mtimeMs
  }

  private async convert(before: fs.Stats, workerFile: string): Promise<void> {
    const stage = fs.mkdtempSync(this.legacy + '.stage-')
    try {
      try {
        await runWorker<void>(workerFile, { legacy: this.legacy, stage })
      } catch (error) {
        // A concurrent write or deletion can retire the source before the worker opens it.
        if (!this.unchanged(before)) return
        throw error
      }
      // MCP, transfer or deletion may have won the race. Only the main process
      // publishes a staged directory, and only for the exact file it started with.
      if (!this.unchanged(before) || fs.existsSync(this.directory)) return
      fs.renameSync(stage, this.directory)
      fs.unlinkSync(this.legacy)
    } finally {
      fs.rmSync(stage, { recursive: true, force: true })
    }
  }

  private read(): Entry[] {
    const indexed = fs.existsSync(this.index)
      ? JSON.parse(fs.readFileSync(this.index, 'utf8')) as Entry[]
      : []
    validateEntries(indexed)
    if (!fs.existsSync(this.legacy)) {
      if (!indexed.length && fs.existsSync(this.directory) && !fs.existsSync(this.index)) {
        throw new Error('接口历史索引缺失，已保留快照文件')
      }
      return indexed
    }

    // An interrupted conversion may leave both files. Also accept new saves
    // made by an older client after switching back to that client.
    const known = new Set(indexed.map(v => v.version_id))
    const legacy = readLegacy(this.legacy)
    // Old clients prepend versions. After an interrupted cleanup, the tail
    // behind the first shared version may contain already expired snapshots.
    const overlap = legacy.findIndex(item => known.has(item.version_id))
    const added = overlap < 0 ? legacy : legacy.slice(0, overlap)
    if (!indexed.length) return added
    // Old builds restart numbering at 1 when they cannot see the split history.
    let max = indexed.reduce((n, item) => Math.max(n, item.version), 0)
    for (let i = added.length - 1; i >= 0; i--) {
      const item = added[i]
      max = Math.max(max + 1, item.version)
      item.version = max
      item.snapshot!.version = max
    }
    return [...added, ...indexed]
  }

  private load(item: Entry): TargetVersion {
    const { version_id, version, created_at, label, tagged_at, signature } = item
    const snapshot = item.snapshot ?? JSON.parse(fs.readFileSync(snapshotPath(this.directory, version_id), 'utf8')) as Target
    return { version_id, version, created_at, ...(label ? { label, tagged_at } : {}), signature, snapshot }
  }

  list(): TargetVersionSummary[] {
    return this.read().map(summary)
  }

  get(id: string): TargetVersion | null {
    const found = this.read().find(v => v.version_id === id)
    return found ? this.load(found) : null
  }

  all(): TargetVersion[] {
    return this.read().map(item => this.load(item))
  }

  private splitLegacy(items: Entry[]): void {
    if (!fs.existsSync(this.legacy)) return
    // Retire the source with an equivalent index before adding or pruning a version.
    if (items.some(item => item.snapshot)) {
      items[0].signature = latestSignature(items[0])
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      writeEntries(this.directory, items)
      for (const item of items) delete item.snapshot
    }
    fs.rmSync(this.legacy)
  }

  record(target: Target, definition: string, saveDefinition: () => void): void {
    const items = this.read()
    const newest = items[0]
    const hash = signature(definition)
    if (newest && latestSignature(newest) === hash) {
      target.version = newest.version
      if (items.length > 1) this.splitLegacy(items)
      saveDefinition()
      return
    }
    target.version = items.reduce((max, item) => Math.max(max, item.version), 0) + 1
    const next = {
      version_id: createId('v'), version: target.version, created_at: new Date().toISOString(),
      signature: hash, snapshot: target
    }
    if (!items.length) {
      fs.mkdirSync(path.dirname(this.legacy), { recursive: true, mode: 0o700 })
      atomicWrite(this.legacy, { target_id: target.target_id, versions: [next] })
      try { saveDefinition() } catch (error) {
        fs.rmSync(this.legacy, { force: true })
        throw error
      }
      return
    }
    this.splitLegacy(items)
    const kept = [entry(next)]
    const retired = new Set<string>()
    let untagged = 1
    for (const item of items) {
      for (const id of item.retired ?? []) {
        if (fs.existsSync(snapshotPath(this.directory, id))) retired.add(id)
      }
      if (item.label || ++untagged <= MAX_UNTAGGED) kept.push(item.retired ? { ...item, retired: undefined } : item)
      else retired.add(item.version_id)
    }
    // Record only known retirements. A locked snapshot is retried on a later
    // save, even after restart, without sweeping unrelated files.
    if (retired.size) {
      const active = new Set(kept.map(item => item.version_id.toLowerCase()))
      kept[0].retired = [...retired].filter(id => !active.has(id.toLowerCase()))
    }
    writeEntries(this.directory, kept)
    try { saveDefinition() } catch (error) {
      writeEntries(this.directory, items)
      fs.rmSync(snapshotPath(this.directory, next.version_id), { force: true })
      throw error
    }
    for (const id of kept[0].retired ?? []) {
      try { fs.rmSync(snapshotPath(this.directory, id), { force: true }) } catch { continue }
    }
  }

  tag(id: string, label: string): TargetVersionSummary {
    const items = this.read()
    const found = items.find(item => item.version_id === id)
    if (!found) throw new Error('版本不存在')
    this.splitLegacy(items)
    const clean = String(label ?? '').trim().slice(0, 60)
    if (clean) {
      found.label = clean
      found.tagged_at = new Date().toISOString()
    } else {
      delete found.label
      delete found.tagged_at
    }
    writeEntries(this.directory, items)
    return summary(found)
  }

  /** Both forms live under localRoot. Rename moves even very large histories without parsing them. */
  transfer(destination: TargetHistory, mode: 'move' | 'copy', newId: string, undo: Array<() => void>): void {
    for (const key of ['legacy', 'directory'] as const) {
      const from = this[key], to = destination[key]
      if (fs.existsSync(to)) throw new Error('目标项目已存在该接口的本地历史')
      if (!fs.existsSync(from)) continue
      fs.mkdirSync(path.dirname(to), { recursive: true })
      if (mode === 'move') {
        fs.renameSync(from, to)
        undo.push(() => fs.renameSync(to, from))
      } else {
        undo.push(() => fs.rmSync(to, { recursive: true, force: true }))
        if (key === 'legacy') {
          const content = fs.readFileSync(from, 'utf8')
          try {
            atomicWrite(to, { ...JSON.parse(content), target_id: newId })
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error
            fs.writeFileSync(to, content, { mode: 0o600 })
          }
        } else {
          fs.cpSync(from, to, { recursive: true })
        }
      }
    }
  }

  remove(): void {
    fs.rmSync(this.legacy, { force: true })
    fs.rmSync(this.directory, { recursive: true, force: true })
  }
}
