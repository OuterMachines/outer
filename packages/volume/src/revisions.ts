import { Effect, Schema } from "effect"
import { type ByteCount } from "#volume/bytes"
import { EntrySchema, sameCandidate, type Entry } from "#volume/catalog"
import type { ChunkStore, ChunkProgress } from "#volume/chunks"
import { invalid, mismatch, missing, stale, VolumeError } from "#volume/error"
import {
  decodeManifest,
  manifestDigest,
  type Manifest,
  type Proof,
} from "#volume/manifest"
import { invalidateCopies, type Writer } from "#volume/writer"

export type Destination = Pick<
  Entry,
  "path" | "expected" | "commitId" | "generation" | "source"
>
type Target = { readonly path: string; readonly revision: string }
type Access = "stage" | "publish"
type Failure = { readonly code: string }
type Stored<Head, E, R> = (entry: Entry) => Effect.Effect<Head, E, R>

export interface RevisionAuthority<
  Head extends Writer,
  Saved,
  E extends Failure,
  R,
> {
  readonly head: Head
  readonly computerId: string
  readonly chunks: ChunkStore
  readonly entries: {
    readonly lookup: (id: string) => Effect.Effect<Entry | undefined, E, R>
    readonly removal: (id: string) => Effect.Effect<Entry | undefined, E, R>
    readonly record: Stored<Head, E, R>
    readonly remove: (
      path: string,
      expected: string,
      id: string,
    ) => Effect.Effect<Head, E, R>
  }
  readonly authorize: (
    action: Access,
    target: Target,
  ) => Effect.Effect<void, E, R>
  readonly reserve: (bytes: ByteCount) => Effect.Effect<void, E, R>
  readonly admitPublication?: (head: Head) => Effect.Effect<void, E, R>
  readonly verifyHead?: Effect.Effect<void, E, R>
  readonly save: (next: Head) => Effect.Effect<Saved, E, R>
}

const conflict = () =>
  new VolumeError({
    code: "conflict",
    message: "The target changed. The candidate is retained for review.",
  })

export function requireWriter(
  head: Writer,
  here: string,
  generation: number,
): Effect.Effect<void, VolumeError> {
  return head.writer === here &&
    head.generation === generation &&
    !head.moves.some((move) => move.state === "switching")
    ? Effect.void
    : Effect.fail(stale())
}

export function publishRevision<
  H extends Writer,
  E extends Failure,
  R,
  SaveFailure,
  SaveServices,
  RetainFailure,
  RetainServices,
>(
  candidate: Entry,
  publication: {
    readonly record: Stored<H, E, R>
    readonly retain: (
      entry: Entry,
    ) => Effect.Effect<void, RetainFailure, RetainServices>
    readonly publish: (
      next: H,
      entry: Entry,
    ) => Effect.Effect<void, SaveFailure, SaveServices>
  },
) {
  return Effect.gen(function* () {
    if (candidate.status !== "accepted") return yield* Effect.fail(invalid())
    const published = { ...candidate, status: "published" } as const
    const updated = yield* Effect.result(publication.record(published))
    if (updated._tag === "Failure") {
      if (updated.failure.code !== "conflict")
        return yield* Effect.fail(updated.failure)
      yield* publication.retain({ ...candidate, status: "conflict" })
      return yield* Effect.fail(conflict())
    }
    const next = updated.success
    yield* publication.publish(
      { ...next, moves: invalidateCopies(next.moves) },
      published,
    )
    return published
  })
}

export function revisionTransactions<H extends Writer, S, E extends Failure, R>(
  authority: RevisionAuthority<H, S, E, R>,
) {
  const { head, computerId, entries, chunks, authorize, save } = authority
  const check = (action: Access, entry: Entry) =>
    Effect.gen(function* () {
      yield* authorize(action, { path: entry.path, revision: entry.commitId })
      if (action === "publish" && entry.source)
        yield* authorize(action, entry.source)
      return yield* Effect.void
    })
  const store = (entry: Entry, action: Access) =>
    Effect.gen(function* () {
      const next = yield* entries.record(entry)
      yield* check(action, entry)
      yield* save(next)
      return yield* Effect.void
    })
  const start = (target: Destination, manifest: Manifest) =>
    Effect.gen(function* () {
      const { path, commitId, expected, generation, source } = target
      const grant = authorize("stage", { path, revision: commitId })
      yield* grant
      yield* requireWriter(head, computerId, generation)
      const m = yield* decodeManifest(manifest)
      const fields = {
        commitId,
        path,
        generation,
        expected,
        status: "receiving" as const,
        bytes: m.bytes,
        manifestDigest: manifestDigest(m),
      }
      const entry: Entry = source ? { ...fields, source } : fields
      if (!Schema.is(EntrySchema)(entry) || source?.path === path)
        return yield* Effect.fail(invalid())
      const prior = yield* entries.lookup(commitId)
      if (prior) {
        if (!sameCandidate(prior, entry)) return yield* Effect.fail(mismatch())
        yield* grant
        return { entry: prior, created: false }
      }
      if (yield* entries.removal(commitId))
        return yield* Effect.fail(mismatch())
      yield* authority.reserve(m.bytes)
      yield* grant
      const next = yield* entries.record(entry)
      yield* grant
      yield* chunks.putManifest(entry, m)
      yield* grant
      yield* save(next)
      return { entry, created: true }
    })
  const staged = (id: string, action: Access, generation?: number) =>
    Effect.gen(function* () {
      if (generation !== undefined)
        yield* requireWriter(head, computerId, generation)
      const entry = yield* entries.lookup(id)
      if (!entry) return yield* Effect.fail(missing())
      yield* check(action, entry)
      if (generation !== undefined || entry.status !== "published")
        yield* requireWriter(head, computerId, entry.generation)
      return entry
    })
  const mutable = (entry: Entry) => {
    if (entry.status === "canceled")
      return Effect.fail(
        new VolumeError({
          code: "canceled",
          message: "The upload was canceled.",
        }),
      )
    if (entry.status === "conflict") return Effect.fail(conflict())
    return Effect.void
  }
  const put = (
    id: string,
    index: number,
    data: Uint8Array,
    proof?: Proof,
    generation?: number,
  ) =>
    Effect.gen(function* () {
      const entry = yield* staged(id, "stage", generation)
      yield* mutable(entry)
      if (entry.status !== "receiving") return yield* Effect.fail(mismatch())
      const m = yield* chunks.manifest(entry)
      yield* check("stage", entry)
      const hash = yield* chunks.put(entry, m, index, data, proof)
      yield* check("stage", entry)
      if (authority.verifyHead) yield* authority.verifyHead
      return hash
    })
  const cancel = (id: string, generation?: number) =>
    Effect.gen(function* () {
      const entry = yield* staged(id, "stage", generation)
      if (entry.status === "published") return yield* Effect.fail(mismatch())
      const next = { ...entry, status: "canceled" } as const
      if (entry.status !== "canceled") yield* store(next, "stage")
      yield* check("stage", entry)
      yield* chunks.discard(entry)
      return next
    })
  const transition = (
    id: string,
    command: {
      readonly action: "progress" | "accept" | "commit"
      readonly generation?: number
      readonly start?: number
      readonly batch?: boolean
    },
  ) =>
    Effect.gen(function* () {
      const { action } = command
      const access = action === "commit" ? "publish" : "stage"
      const entry = yield* staged(id, access, command.generation)
      yield* mutable(entry)
      const empty: ChunkProgress = { missing: [] }
      if (entry.status === "published") return { entry, progress: empty }
      const manifest = yield* chunks.manifest(entry)
      const progress =
        action === "progress"
          ? yield* chunks.progress(entry, manifest, command.start)
          : yield* chunks.check(
              entry,
              manifest,
              action === "accept" &&
                entry.status === "receiving" &&
                command.batch
                ? "batch"
                : "complete",
            )
      yield* check(access, entry)
      if (
        action === "progress" ||
        progress.missing.length ||
        progress.nextIndex !== undefined
      )
        return { entry, progress }
      if (action === "accept") {
        if (entry.status === "accepted") return { entry, progress }
        const next = { ...entry, status: "accepted" } as const
        yield* store(next, "stage")
        return { entry: next, progress }
      }
      const published = yield* publishRevision(entry, {
        record: entries.record,
        retain: (retained) => store(retained, "publish"),
        publish: (next) =>
          Effect.gen(function* () {
            if (authority.admitPublication)
              yield* authority.admitPublication(next)
            yield* check("publish", entry)
            yield* save(next)
            return yield* Effect.void
          }),
      })
      return { entry: published, progress }
    })
  const remove = (
    path: string,
    expected: string,
    operationId: string,
    generation: number,
  ) =>
    Effect.gen(function* () {
      const grant = authorize("publish", { path, revision: expected })
      yield* grant
      yield* requireWriter(head, computerId, generation)
      if (yield* entries.lookup(operationId))
        return yield* Effect.fail(mismatch())
      const prior = yield* entries.removal(operationId)
      if (prior) {
        if (prior.path !== path || prior.commitId !== expected)
          return yield* Effect.fail(mismatch())
        return undefined
      }
      const next = yield* entries.remove(path, expected, operationId)
      yield* grant
      return yield* save({ ...next, moves: invalidateCopies(next.moves) })
    })
  return { start, put, cancel, transition, remove }
}
