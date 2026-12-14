import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { Effect, Layer, Stream, Path } from "effect"
import {
  openAuthority,
  matchesVolumeHead,
  type Authority,
  type Head,
  type Snapshot,
} from "#volume/authority"
import { byteCount, type ByteCount } from "#volume/bytes"
import { openCatalog, validPath } from "#volume/catalog"
import { openChunkStore, type VerifiedPiece } from "#volume/chunks"
import {
  invalid,
  isDigest,
  mismatch,
  missing,
  quota,
  stale,
  VolumeError,
} from "#volume/error"
import { type Manifest, type Proof } from "#volume/manifest"
import {
  requireWriter,
  revisionTransactions,
  type Destination,
} from "#volume/revisions"
import { receiveReplica, verifyReplica } from "#volume/replication"
import {
  changeWriter,
  confirmedMove,
  sources,
  planReplica,
  fenceReplica,
} from "#volume/writer"

export type Admission = {
  readonly action:
    | "inspect"
    | "read"
    | "stage"
    | "publish"
    | "replicate"
    | "handover"
  readonly computerId: string
  readonly generation: number
  readonly path?: string
  readonly revision?: string
  readonly peer?: string
}
export type VolumeOptions = {
  readonly root: string
  readonly computerId?: string
  readonly authority?: Authority
  readonly quota?: ByteCount
  readonly authorize?: (input: Admission) => Effect.Effect<void, VolumeError>
}
export interface Source {
  readonly computerId: string
  readonly describe: (revision: string) => Effect.Effect<Manifest, VolumeError>
  readonly fetch: (
    revision: string,
    index: number,
  ) => Effect.Effect<VerifiedPiece, VolumeError>
  readonly fence: (
    operationId: string,
    destination: string,
  ) => Effect.Effect<string, VolumeError>
}
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer)
export const makeVolume = (config: VolumeOptions) =>
  Effect.gen(function* () {
    const { computerId = "local" } = config
    if (!computerId || !config.root) return yield* Effect.fail(invalid())
    const path = yield* Path.Path
    const authority =
      config.authority ??
      (yield* openAuthority(path.join(config.root, "metadata"), computerId))
    const chunks = yield* openChunkStore(path.join(config.root, "objects"))
    const authorize = (
      head: Head,
      action: Admission["action"],
      request: Pick<Admission, "path" | "revision" | "peer"> = {},
    ) =>
      config.authorize?.({
        action,
        computerId,
        generation: head.generation,
        ...request,
      }) ?? Effect.void
    const index = (state: Snapshot) =>
      openCatalog(authority.pages, state.head.index)
    const available = (state: Snapshot) =>
      sources(state.head).includes(computerId)
    const allowed = (bytes: ByteCount) =>
      config.quota === undefined || byteCount(bytes) <= byteCount(config.quota)
        ? Effect.void
        : Effect.fail(quota())
    const save = (
      state: Snapshot,
      next: Head,
      recheck: Effect.Effect<void, VolumeError> = Effect.void,
    ) =>
      Effect.gen(function* () {
        yield* recheck
        const result = yield* Effect.result(authority.save(state.version, next))
        if (result._tag === "Success") return result.success
        if (result.failure.code === "stale") {
          const observed = yield* authority.current
          if (matchesVolumeHead(state.version, next, observed)) {
            yield* recheck
            return observed
          }
        }
        return yield* Effect.fail(result.failure)
      })
    const describe = Effect.gen(function* () {
      const state = yield* authority.current
      yield* authorize(state.head, "inspect")
      return state
    })
    const lookup = (commitId: string) =>
      Effect.gen(function* () {
        const state = yield* describe
        return yield* index(state).lookup(commitId)
      })
    const resolve = (path: string) =>
      Effect.gen(function* () {
        if (!validPath(path)) return yield* Effect.fail(invalid())
        const state = yield* authority.current
        const check = authorize(state.head, "inspect", { path })
        yield* check
        const entry = yield* index(state).resolve(path)
        yield* check
        return entry
      })
    const list = (prefix = "", start = 0, limit = 100, version?: string) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        if (version !== undefined && state.version !== version)
          return yield* Effect.fail(stale())
        const check = authorize(state.head, "inspect", { path: prefix })
        yield* check
        const page = yield* index(state).list(prefix, start, limit)
        yield* check
        return { ...page, version: state.version }
      })
    const revisionsFor = (state: Snapshot) => {
      const catalog = index(state)
      const withIndex = (index: Head["index"]) => ({ ...state.head, index })
      return revisionTransactions<Head, Snapshot, VolumeError, never>({
        head: state.head,
        computerId,
        chunks,
        entries: {
          lookup: catalog.lookup,
          removal: catalog.removal,
          record: (entry) => catalog.record(entry).pipe(Effect.map(withIndex)),
          remove: (path, expected, id) =>
            catalog.remove(path, expected, id).pipe(Effect.map(withIndex)),
        },
        authorize: (action, target) => authorize(state.head, action, target),
        reserve: allowed,
        admitPublication: (next) => allowed(next.index.bytes),
        verifyHead: Effect.gen(function* () {
          if ((yield* authority.current).version !== state.version)
            return yield* Effect.fail(stale())
          return yield* Effect.void
        }),
        save: (next) => save(state, next),
      })
    }
    const revisions = Effect.map(authority.current, revisionsFor)
    const start = (target: Destination, manifest: Manifest) =>
      Effect.gen(function* () {
        return (yield* (yield* revisions).start(target, manifest)).entry
      })
    const progress = (id: string, from = 0) =>
      Effect.gen(function* () {
        return (yield* (yield* revisions).transition(id, {
          action: "progress",
          start: from,
        })).progress
      })
    const put = (id: string, i: number, bytes: Uint8Array, proof?: Proof) =>
      revisions.pipe(Effect.flatMap((tx) => tx.put(id, i, bytes, proof)))
    const cancel = (id: string) =>
      revisions.pipe(Effect.flatMap((tx) => tx.cancel(id)))
    const finish = (id: string, action: "accept" | "commit") =>
      Effect.gen(function* () {
        const { entry, progress } = yield* (yield* revisions).transition(id, {
          action,
        })
        if (progress.missing.length || progress.nextIndex !== undefined)
          return yield* Effect.fail(missing())
        return entry
      })
    const accept = (id: string) => finish(id, "accept")
    const commit = (id: string) => finish(id, "commit")
    const write = <E, R>(
      target: Destination,
      stream: Stream.Stream<Uint8Array, E, R>,
    ) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        if (!validPath(target.path) || !isDigest(target.commitId))
          return yield* Effect.fail(invalid())
        yield* requireWriter(state.head, computerId, target.generation)
        yield* authorize(state.head, "stage", {
          path: target.path,
          revision: target.commitId,
        })
        const captured = yield* chunks.capture(
          target.commitId,
          stream,
          config.quota,
        )
        const receipt = yield* start(target, yield* chunks.manifest(captured))
        if (receipt.status === "receiving") yield* accept(target.commitId)
        return yield* commit(target.commitId)
      })
    const remove = (
      path: string,
      expected: string,
      operationId: string,
      generation: number,
    ) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        return (
          (yield* revisionsFor(state).remove(
            path,
            expected,
            operationId,
            generation,
          )) ?? state
        )
      })
    const published = (revision: string) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        if (!available(state)) return yield* Effect.fail(stale())
        const entry = yield* index(state).lookup(revision)
        if (!entry || entry.status !== "published")
          return yield* Effect.fail(missing())
        const check = Effect.gen(function* () {
          const live = yield* authority.current
          if (!available(live)) return yield* Effect.fail(stale())
          yield* authorize(live.head, "read", { path: entry.path, revision })
          return yield* Effect.void
        })
        yield* check
        return { entry, check }
      })
    const read = (
      revision: string,
      range?: { offset: ByteCount; length: ByteCount },
    ) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { entry, check } = yield* published(revision)
          return chunks.stream(entry, range).pipe(Stream.tap(() => check))
        }),
      )
    const source: Source = {
      computerId,
      describe: (revision) =>
        Effect.gen(function* () {
          const { entry, check } = yield* published(revision)
          const manifest = yield* chunks.manifest(entry)
          yield* check
          return manifest
        }),
      fetch: (revision, i) =>
        Effect.gen(function* () {
          const { entry, check } = yield* published(revision)
          const data = yield* chunks.verified(
            entry,
            yield* chunks.manifest(entry),
            i,
          )
          yield* check
          return data
        }),
      fence: (id, peer) =>
        Effect.gen(function* () {
          const state = yield* authority.current
          const check = authorize(state.head, "handover", { peer })
          yield* check
          const moves = yield* fenceReplica(
            state.head,
            id,
            computerId,
            peer,
            state.head.index.pending,
          )
          if (!moves) return state.version
          return (yield* save(state, { ...state.head, moves }, check)).version
        }),
    }
    const replicate = (id: string, destination: string, generation: number) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        const check = authorize(state.head, "replicate", { peer: destination })
        yield* check
        const catalog = index(state)
        const { move, created } = yield* planReplica(
          state.head,
          id,
          destination,
          computerId,
          generation,
          yield* catalog.replica(id),
        )
        if (!created) return move
        const draft = yield* catalog.compact(
          [...state.head.moves, move],
          generation,
        )
        yield* save(state, { ...state.head, ...draft }, check)
        return move
      })
    const abort = (id: string) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        const { moves, move } = yield* changeWriter(
          state.head,
          id,
          computerId,
          "canceled",
        )
        const check = authorize(state.head, "replicate", {
          peer: move.destination,
        })
        yield* check
        yield* save(state, { ...state.head, moves }, check)
        return move
      })
    const advance = (id: string, peer: Source, limit = 64) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        const check = authorize(state.head, "replicate", {
          peer: peer.computerId,
        })
        yield* check
        yield* allowed(state.head.index.bytes)
        const { progress, moves } = yield* receiveReplica(
          {
            writer: state.head,
            computerId,
            operationId: id,
            version: state.version,
            limit,
            chunks,
            page: index(state).revisions,
            verify: check,
          },
          {
            computerId: peer.computerId,
            describe: (entry) => peer.describe(entry.commitId),
            fetch: (entry, _, i) => peer.fetch(entry.commitId, i),
          },
        )
        if (moves) yield* save(state, { ...state.head, moves }, check)
        return progress
      })
    const promote = (id: string, peer: Source) =>
      Effect.gen(function* () {
        const state = yield* authority.current
        const check = authorize(state.head, "handover", {
          peer: peer.computerId,
        })
        yield* check
        const entry =
          state.head.moves.find((m) => m.operationId === id) ??
          (yield* index(state).replica(id))
        if (
          !entry ||
          entry.source !== peer.computerId ||
          entry.destination !== computerId
        )
          return yield* Effect.fail(mismatch())
        if (entry.state === "confirmed") return entry
        if (
          state.head.index.pending ||
          (entry.state !== "ready" && entry.state !== "switching")
        )
          return yield* Effect.fail(stale())
        yield* verifyReplica(index(state).revisions, chunks)
        yield* check
        const fence = yield* Effect.result(peer.fence(id, computerId))
        if (fence._tag === "Failure" && fence.failure.code !== "stale")
          return yield* Effect.fail(fence.failure)
        const current = yield* authority.current
        const confirmed = confirmedMove(current.head, entry)
        if (confirmed) {
          yield* authorize(current.head, "handover", { peer: peer.computerId })
          return confirmed
        }
        if (
          fence._tag === "Failure" ||
          current.version !== fence.success ||
          current.head.index.root !== state.head.index.root ||
          current.head.index.pending
        )
          return yield* Effect.fail(stale())
        const { moves, move, generation, writer } = yield* changeWriter(
          current.head,
          id,
          computerId,
          "confirmed",
        )
        yield* save(
          current,
          { ...current.head, generation, writer, moves },
          check,
        )
        return move
      })
    return {
      computerId,
      describe,
      lookup,
      resolve,
      list,
      start,
      progress,
      put,
      cancel,
      accept,
      commit,
      write,
      remove,
      read,
      source,
      replicate,
      abort,
      advance,
      promote,
    }
  })
export const openVolume = (options: VolumeOptions) =>
  makeVolume(options).pipe(Effect.provide(platform))
export type Volume = Effect.Success<ReturnType<typeof openVolume>>
