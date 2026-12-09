import type {
  AdapterContext,
  AdapterFailure,
  FolderAdapter,
} from "#holo/adapter"
import { gitAdapter } from "#holo/adapters/git"
import { jujutsuAdapter } from "#holo/adapters/jujutsu"
import { type BlobReader, openBlobReader } from "#holo/blob-reader"
import { HoloRefused, newId, refused } from "#holo/core/rules"
import { type DiffEntry, type Identity, personIdentity } from "#holo/git"
import type { Places } from "#holo/places"
import type { RepositoryKind } from "#holo/store/schema"
import type {
  Branch,
  HoloStoreApi,
  Repository,
  StoreError,
  Version,
} from "#holo/store/store"
import { Context, Effect, type FileSystem, type Path } from "effect"
import * as Semaphore from "effect/Semaphore"

export type HoloFailure = HoloRefused | AdapterFailure | StoreError

export type Io<A> = Effect.Effect<
  A,
  HoloFailure,
  FileSystem.FileSystem | Path.Path
>

export type Hooks = {
  readonly onArrival?: (input: {
    readonly from: Branch
    readonly onto: Branch
    readonly paths: ReadonlyArray<string>
  }) => Effect.Effect<void>
  readonly onHeadMoved?: (input: {
    readonly repository: Repository
    readonly version: Version
  }) => Effect.Effect<void>
  readonly committer?: (branch: Branch) => Effect.Effect<Identity | null>
}

type CoreOptions = {
  readonly places: Places
  readonly store: HoloStoreApi
  readonly adapters?: ReadonlyArray<FolderAdapter>
  readonly missing?: ReadonlyMap<string, string>
  readonly unreadable?: string | null
  readonly prewarmScript?: string
  readonly prewarm?: boolean | undefined
  readonly ownsCustody?: boolean | undefined
  readonly newId?: ((prefix: IdPrefix) => string) | undefined
  readonly hooks?: Hooks
}

export type IdPrefix = "a" | "b" | "m" | "p" | "v"

export type Core = {
  readonly places: Places
  readonly store: HoloStoreApi
  readonly adapters: ReadonlyArray<FolderAdapter>
  readonly prewarmScript: string
  readonly prewarm: boolean
  readonly ownsCustody: boolean
  readonly newId: (prefix: IdPrefix) => string
  readonly hooks: Hooks
  readonly adapterOf: (
    kind: RepositoryKind,
  ) => Effect.Effect<FolderAdapter, HoloRefused>
  readonly contextOf: (repository: Repository) => Io<AdapterContext>
  readonly changesOf: (
    repository: Repository,
    input: {
      readonly from: string
      readonly to: string
      readonly paths?: ReadonlyArray<string> | null
    },
  ) => Io<ReadonlyArray<DiffEntry>>
  readonly reader: (repository: Repository) => BlobReader
  readonly locked: <A, E, R>(
    repository: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly captured: Map<
    string,
    { readonly at: number; readonly version: string }
  >
  readonly close: () => void
}

export const BUILT_IN_ADAPTERS: ReadonlyArray<FolderAdapter> = [
  jujutsuAdapter,
  gitAdapter,
]

export const makeCore = (options: CoreOptions): Core => {
  const adapters = options.adapters ?? BUILT_IN_ADAPTERS
  const identities = new Map<string, Identity>()
  const readers = new Map<string, BlobReader>()
  const locks = new Map<string, Semaphore.Semaphore>()
  const adapterOf = (kind: RepositoryKind) => {
    const found = adapters.find((adapter) => adapter.kind === kind)
    if (found !== undefined) return Effect.succeed(found)
    const why = options.missing?.get(kind) ?? options.unreadable ?? undefined
    return refused(
      "adapter_missing",
      `holo has no adapter for ${kind} repositories${why === undefined ? "" : `: ${why.replace(/\.$/u, "")}`}. Install one with holo adapter add <package>.`,
    )
  }
  const contextOf = (repository: Repository) =>
    Effect.gen(function* () {
      const known = identities.get(repository.id)
      const identity = known ?? (yield* personIdentity(repository.path))
      identities.set(repository.id, identity)
      return {
        root: repository.path,
        custody: repository.custody,
        ownsCustody: options.ownsCustody ?? true,
        scratch: options.places.scratch,
        identity,
      }
    })
  return {
    places: options.places,
    store: options.store,
    adapters,
    prewarmScript: options.prewarmScript ?? ".holo/prewarm.sh",
    prewarm: options.prewarm ?? true,
    ownsCustody: options.ownsCustody ?? true,
    newId: options.newId ?? newId,
    hooks: options.hooks ?? {},
    adapterOf,
    contextOf,
    changesOf: (repository, input) =>
      Effect.gen(function* () {
        const adapter = yield* adapterOf(repository.kind)
        const context = yield* contextOf(repository)
        return yield* adapter.changes(context, {
          from: input.from,
          to: input.to,
          paths: input.paths ?? [],
        })
      }),
    reader: (repository) => {
      const known = readers.get(repository.id)
      if (known !== undefined) return known
      const opened = openBlobReader(repository.custody)
      readers.set(repository.id, opened)
      return opened
    },
    locked: (repository, effect) =>
      Effect.gen(function* () {
        const held = yield* HeldLocks
        if (held.has(repository)) return yield* effect
        const lock = locks.get(repository) ?? Semaphore.makeUnsafe(1)
        locks.set(repository, lock)
        return yield* lock.withPermits(1)(
          Effect.provideService(
            effect,
            HeldLocks,
            new Set([...held, repository]),
          ),
        )
      }),
    captured: new Map(),
    close: () => {
      for (const reader of readers.values()) reader.close()
      readers.clear()
    },
  }
}

const HeldLocks = Context.Reference<ReadonlySet<string>>("holo/HeldLocks", {
  defaultValue: () => new Set<string>(),
})

export const now = () => new Date().toISOString()

const need = <A>(value: A | undefined, code: string, message: string) =>
  value === undefined
    ? Effect.fail(new HoloRefused({ code, message }))
    : Effect.succeed(value)

export const repositoryOf = (core: Core, id: string) =>
  core.store
    .repository(id)
    .pipe(
      Effect.flatMap((found) =>
        need(found, "not_found", `holo knows no repository ${id}.`),
      ),
    )

export const versionOf = (core: Core, id: string) =>
  core.store
    .version(id)
    .pipe(
      Effect.flatMap((found) =>
        need(found, "not_found", `holo knows no version ${id}.`),
      ),
    )

export const branchOf = (core: Core, id: string) =>
  core.store
    .branch(id)
    .pipe(
      Effect.flatMap((found) =>
        found === undefined || found.state !== "open"
          ? refused("not_found", `holo knows no open branch ${id}.`)
          : Effect.succeed(found),
      ),
    )
