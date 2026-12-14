import { Effect, Schema } from "effect"
import { ByteCountSchema, byteCount, wireByteCount } from "#volume/bytes"
import {
  digestSchema,
  invalid,
  mismatch,
  missing,
  stale,
  VolumeError,
} from "#volume/error"
import type { ProofStore } from "#volume/manifest"
import { ReplicaSchema, type Replica } from "#volume/writer"
import { openTree } from "#volume/tree"

const path = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.makeFilter((name) => validPath(name)),
)
const generation = Schema.Int.check(Schema.isGreaterThan(0))
export const EntrySchema = Schema.Struct({
  commitId: digestSchema,
  path,
  generation,
  expected: Schema.NullOr(digestSchema),
  source: Schema.optionalKey(Schema.Struct({ path, revision: digestSchema })),
  removedBy: Schema.optionalKey(digestSchema),
  bytes: ByteCountSchema,
  manifestDigest: digestSchema,
  status: Schema.Literals([
    "receiving",
    "accepted",
    "published",
    "conflict",
    "canceled",
  ]),
})
export type Entry = typeof EntrySchema.Type
export const CatalogIndexSchema = Schema.Struct({
  root: Schema.NullOr(digestSchema),
  bytes: ByteCountSchema,
  pending: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type CatalogIndex = typeof CatalogIndexSchema.Type
export const emptyIndex: CatalogIndex = { root: null, bytes: 0, pending: 0 }
const directory = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("file"),
    path,
    bytes: ByteCountSchema,
    revision: digestSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("directory"),
    path,
    children: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
])
type Child = typeof directory.Type
const entryOf = Schema.decodeUnknownEffect(Schema.fromJsonString(EntrySchema), {
  onExcessProperty: "error",
})
const childOf = Schema.decodeUnknownEffect(Schema.fromJsonString(directory), {
  onExcessProperty: "error",
})
const moveOf = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ReplicaSchema),
  { onExcessProperty: "error" },
)
const history = "move\0"
const revision = "revision\0"
const removed = "removed\0"
const visible = "visible\0"
const fold = (text: string) => text.normalize("NFC").toLowerCase()
const folded = (name: string) => "folded\0" + fold(name)
const parent = (name: string) =>
  name.slice(0, Math.max(0, name.lastIndexOf("/")))
const listing = (prefix: string) => visible + prefix + "\0"
const childKey = (name: string) =>
  listing(parent(name)) + name.slice(name.lastIndexOf("/") + 1)
export function validPath(name: string) {
  return (
    name.length <= 4096 &&
    name === name.normalize("NFC") &&
    !/[\\:\u0000-\u001f]/u.test(name) &&
    name
      .split("/")
      .every(
        (segment) =>
          segment !== "" &&
          !/[. ]$/u.test(segment) &&
          ![".git", ".jj"].includes(fold(segment)),
      )
  )
}
const unsettled = (entry: Entry | undefined) =>
  entry && entry.status !== "published" && entry.status !== "canceled" ? 1 : 0
const conflict = () =>
  new VolumeError({
    code: "conflict",
    message: "The target has changed. The candidate is retained for review.",
  })
export function sameCandidate(a: Entry, b: Entry) {
  return (
    a.commitId === b.commitId &&
    a.path === b.path &&
    a.generation === b.generation &&
    a.expected === b.expected &&
    a.bytes === b.bytes &&
    a.manifestDigest === b.manifestDigest &&
    a.source?.path === b.source?.path &&
    a.source?.revision === b.source?.revision
  )
}

export function openCatalog(
  store: ProofStore,
  index: CatalogIndex = emptyIndex,
) {
  const tree = openTree(store)
  const view = (changes: Map<string, string | null>) => {
    const raw = (key: string) =>
      changes.has(key)
        ? Effect.succeed(changes.get(key) ?? undefined)
        : tree.get(index.root, key)
    const lookup = (commitId: string) =>
      Effect.gen(function* () {
        const value = yield* raw(revision + commitId)
        if (value === undefined) return undefined
        const entry = yield* entryOf(value).pipe(
          Effect.mapError(() => mismatch()),
        )
        if (entry.commitId !== commitId) return yield* Effect.fail(mismatch())
        return entry
      })
    const child = (name: string) =>
      Effect.gen(function* () {
        const value = yield* raw(childKey(name))
        if (value === undefined) return undefined
        const row = yield* childOf(value).pipe(
          Effect.mapError(() => mismatch()),
        )
        if (row.path !== name) return yield* Effect.fail(mismatch())
        return row
      })
    const resolve = (name: string) =>
      Effect.gen(function* () {
        const item = yield* child(name)
        if (!item || item.kind !== "file") return undefined
        const entry = yield* lookup(item.revision)
        if (
          !entry ||
          entry.status !== "published" ||
          entry.removedBy !== undefined ||
          entry.path !== name ||
          entry.bytes !== item.bytes
        )
          return yield* Effect.fail(mismatch())
        return entry
      })
    const removal = (id: string) =>
      Effect.gen(function* () {
        const ref = yield* raw(removed + id)
        if (ref === undefined) return undefined
        const entry = yield* lookup(ref)
        if (!entry || entry.removedBy !== id)
          return yield* Effect.fail(mismatch())
        return entry
      })
    const put = (row: Child) => {
      changes.set(folded(row.path), row.path)
      changes.set(childKey(row.path), JSON.stringify(row))
    }
    const erase = (name: string) => {
      changes.set(childKey(name), null)
      changes.set(folded(name), null)
    }
    const unlink = (entry: Entry) =>
      Effect.gen(function* () {
        erase(entry.path)
        for (let at = parent(entry.path); at; at = parent(at)) {
          const dir = yield* child(at)
          if (!dir || dir.kind !== "directory" || !dir.children)
            return yield* Effect.fail(mismatch())
          if (dir.children > 1) {
            put({ ...dir, children: dir.children - 1 })
            break
          }
          erase(at)
        }
        return yield* Effect.void
      })
    const insert = (entry: Entry) =>
      Effect.gen(function* () {
        const segments = entry.path.split("/")
        let at = ""
        let previous: Extract<Child, { kind: "directory" }> | undefined
        for (const [i, part] of segments.entries()) {
          at = at ? at + "/" + part : part
          const key = yield* raw(folded(at))
          const end = i === segments.length - 1
          if (key !== undefined) {
            if (key !== at || end) return yield* Effect.fail(conflict())
            const dir = yield* child(at)
            if (!dir || dir.kind !== "directory")
              return yield* Effect.fail(conflict())
            previous = dir
          } else {
            if (previous) put({ ...previous, children: previous.children + 1 })
            if (end) {
              put({
                kind: "file",
                path: entry.path,
                bytes: entry.bytes,
                revision: entry.commitId,
              })
            } else {
              previous = { kind: "directory", path: at, children: 0 }
              put(previous)
            }
          }
        }
        return yield* Effect.void
      })
    const save = (bytes: bigint, pending: number) =>
      Effect.gen(function* () {
        if (bytes < 0n || pending < 0 || !Number.isSafeInteger(pending))
          return yield* Effect.fail(mismatch())
        const root = yield* tree.write(index.root, changes)
        return {
          root,
          pending,
          bytes: wireByteCount(bytes),
        } satisfies CatalogIndex
      })
    return { lookup, child, resolve, removal, unlink, insert, save }
  }
  const { lookup, child, resolve, removal } = view(new Map())
  const list = (prefix: string, start: number, limit: number) =>
    Effect.gen(function* () {
      if (prefix) {
        if (!validPath(prefix)) return yield* Effect.fail(invalid())
        if ((yield* child(prefix))?.kind !== "directory")
          return yield* Effect.fail(missing())
      }
      const { rows, total } = yield* tree.pageOf(
        index.root,
        listing(prefix),
        start,
        limit,
      )
      const entries = yield* Effect.forEach(rows, ([key, value]) =>
        Effect.gen(function* () {
          const item = yield* childOf(value).pipe(
            Effect.mapError(() => mismatch()),
          )
          if (childKey(item.path) !== key) return yield* Effect.fail(mismatch())
          if (item.kind === "file")
            return { path: item.path, kind: item.kind, bytes: item.bytes }
          return { path: item.path, kind: item.kind }
        }),
      )
      return { entries, total }
    })
  const revisions = (start: number, limit: number) =>
    Effect.gen(function* () {
      const { rows, total } = yield* tree.pageOf(
        index.root,
        revision,
        start,
        limit,
      )
      const entries = yield* Effect.forEach(rows, ([key, value]) =>
        Effect.gen(function* () {
          const entry = yield* entryOf(value).pipe(
            Effect.mapError(() => mismatch()),
          )
          if (revision + entry.commitId !== key)
            return yield* Effect.fail(mismatch())
          return entry
        }),
      )
      return { entries, total }
    })
  const importEntries = (entries: readonly Entry[]) =>
    Effect.gen(function* () {
      if (index.root !== null || index.pending || byteCount(index.bytes) !== 0n)
        return yield* Effect.fail(stale())
      const changes = new Map<string, string | null>()
      const draft = view(changes)
      const heads = new Map<string, Entry>()
      let pending = 0,
        bytes = 0n
      for (const entry of entries) {
        if (
          !Schema.is(EntrySchema)(entry) ||
          changes.has(revision + entry.commitId)
        )
          return yield* Effect.fail(mismatch())
        changes.set(revision + entry.commitId, JSON.stringify(entry))
        pending += unsettled(entry)
        if (entry.status === "published") {
          if (entry.removedBy) {
            changes.set(removed + entry.removedBy, entry.commitId)
            heads.delete(entry.path)
          } else heads.set(entry.path, entry)
        }
      }
      for (const entry of heads.values()) {
        yield* draft.insert(entry)
        bytes += byteCount(entry.bytes)
      }
      return yield* draft.save(bytes, pending)
    })
  const record = (entry: Entry) =>
    Effect.gen(function* () {
      if (
        !Schema.is(EntrySchema)(entry) ||
        entry.removedBy !== undefined ||
        entry.source?.path === entry.path
      )
        return yield* Effect.fail(invalid())
      const changes = new Map<string, string | null>()
      const draft = view(changes)
      const previous = yield* lookup(entry.commitId)
      if (previous) {
        if (!sameCandidate(entry, previous))
          return yield* Effect.fail(mismatch())
        if (previous.status === entry.status) return index
        if (
          previous.status === "published" ||
          previous.status === "canceled" ||
          (previous.status === "conflict" && entry.status !== "canceled") ||
          (previous.status === "receiving" &&
            entry.status !== "accepted" &&
            entry.status !== "canceled") ||
          (previous.status === "accepted" && entry.status === "receiving")
        )
          return yield* Effect.fail(stale())
      } else if (
        (entry.status !== "receiving" &&
          entry.status !== "published" &&
          entry.status !== "canceled") ||
        (yield* removal(entry.commitId))
      )
        return yield* Effect.fail(mismatch())
      let bytes = byteCount(index.bytes)
      if (entry.status === "published") {
        const target = yield* resolve(entry.path)
        if ((target?.commitId ?? null) !== entry.expected)
          return yield* Effect.fail(conflict())
        if (entry.source) {
          const source = yield* resolve(entry.source.path)
          if (!source || source.commitId !== entry.source.revision)
            return yield* Effect.fail(conflict())
          yield* draft.unlink(source)
          bytes -= byteCount(source.bytes)
          changes.set(
            revision + source.commitId,
            JSON.stringify({ ...source, removedBy: entry.commitId }),
          )
          changes.set(removed + entry.commitId, source.commitId)
        }
        if (target) {
          yield* draft.unlink(target)
          bytes -= byteCount(target.bytes)
        }
        yield* draft.insert(entry)
        bytes += byteCount(entry.bytes)
      }
      changes.set(revision + entry.commitId, JSON.stringify(entry))
      return yield* draft.save(
        bytes,
        index.pending + unsettled(entry) - unsettled(previous),
      )
    })
  const remove = (name: string, expected: string, operationId: string) =>
    Effect.gen(function* () {
      if (!validPath(name) || !Schema.is(digestSchema)(operationId))
        return yield* Effect.fail(invalid())
      if (yield* lookup(operationId)) return yield* Effect.fail(mismatch())
      const past = yield* removal(operationId)
      if (past) {
        if (past.path !== name || past.commitId !== expected)
          return yield* Effect.fail(mismatch())
        return index
      }
      const current = yield* resolve(name)
      if (!current || current.commitId !== expected)
        return yield* Effect.fail(stale())
      const changes = new Map<string, string | null>()
      const draft = view(changes)
      yield* draft.unlink(current)
      changes.set(
        revision + current.commitId,
        JSON.stringify({ ...current, removedBy: operationId }),
      )
      changes.set(removed + operationId, current.commitId)
      return yield* draft.save(
        byteCount(index.bytes) - byteCount(current.bytes),
        index.pending,
      )
    })
  const replica = (id: string) =>
    Effect.gen(function* () {
      const text = yield* tree.get(index.root, history + id)
      if (text === undefined) return undefined
      const item = yield* moveOf(text).pipe(Effect.mapError(() => mismatch()))
      if (item.operationId !== id) return yield* Effect.fail(mismatch())
      return item
    })
  const compact = (moves: readonly Replica[], generation: number) =>
    Effect.gen(function* () {
      const changes = new Map<string, string | null>()
      const keep = moves.filter((item, i) => {
        const obsolete =
          item.generation !== generation ||
          item.state === "confirmed" ||
          item.state === "canceled"
        if (!obsolete || i >= moves.length - 16) return true
        changes.set(history + item.operationId, JSON.stringify(item))
        return false
      })
      const root = yield* tree.write(index.root, changes)
      return { index: { ...index, root }, moves: keep }
    })
  return {
    index,
    lookup,
    removal,
    resolve,
    list,
    revisions,
    importEntries,
    record,
    remove,
    replica,
    compact,
  }
}
