import { BunServices } from "@effect/platform-bun"
import type { FolderAdapter, Resolution } from "#holo/adapter"
import { dropBranch, openBranch, type StartAsked } from "#holo/core/branches"
import { checkoutBranch } from "#holo/core/checkout"
import {
  branchOf,
  type Core,
  type IdPrefix,
  type HoloFailure,
  type Hooks,
  BUILT_IN_ADAPTERS,
  makeCore,
  repositoryOf,
} from "#holo/core/core"
import { type MergeAsked, mergeBranch } from "#holo/core/merging"
import { buildPrewarm } from "#holo/core/prewarm"
import { fetchBranch, pullBranch } from "#holo/core/pulling"
import { register, refreshHead } from "#holo/core/repositories"
import { sealBranch } from "#holo/core/sealing"
import { loadInstalled } from "#holo/installed-adapters"
import { listFiles, readPath, searchFiles } from "#holo/core/view"
import {
  restoreBranch,
  type RestoreTo,
  saveBranch,
  versionsOf,
} from "#holo/core/versions"
import { editFile, removePath, writeFile } from "#holo/core/writes"
import { placesOf, preparedPlaces, realBelow, stateRoot } from "#holo/places"
import { openSqliteStore } from "#holo/store/sqlite"
import { CommandRunner, type CommandRunnerApi } from "#holo/command"
import { refused } from "#holo/core/rules"
import type { Branch, HoloStoreApi } from "#holo/store/store"
import { Effect, Exit, type FileSystem, Path, Scope } from "effect"

export {
  type BatchProcess,
  CommandFailed,
  type CommandInput,
  type CommandOutput,
  CommandRunner,
  type CommandRunnerApi,
} from "#holo/command"
export type { Hooks, IdPrefix } from "#holo/core/core"
export { HoloRefused } from "#holo/core/rules"
export {
  type Arrival,
  type Branch,
  type Head,
  type Held,
  HoloStore,
  type HoloStoreApi,
  type Merge,
  type PrewarmBase,
  type Repository,
  type Saved,
  StoreError,
  type Version,
} from "#holo/store/store"
export type { MergeResult } from "#holo/core/merging"

export type ChangeAction =
  | "write"
  | "edit"
  | "remove"
  | "checkout"
  | "merge"
  | "restore"
  | "pull"
  | "fetch"
  | "drop"

export type HoloOptions = {
  readonly root?: string
  readonly adapters?: ReadonlyArray<FolderAdapter>
  readonly store?: HoloStoreApi
  readonly newId?: (prefix: IdPrefix) => string
  readonly runner?: CommandRunnerApi
  readonly prewarm?: boolean
  readonly ownsCustody?: boolean
  readonly prewarmScript?: string
  readonly hooks?: Hooks
  readonly authorize?: (input: {
    readonly action: ChangeAction
    readonly branch: Branch
  }) => Effect.Effect<boolean>
}

type Io<A> = Effect.Effect<A, HoloFailure, FileSystem.FileSystem | Path.Path>

const allowed = (options: HoloOptions, action: ChangeAction, branch: Branch) =>
  options.authorize === undefined
    ? Effect.void
    : options
        .authorize({ action, branch })
        .pipe(
          Effect.flatMap((yes) =>
            yes
              ? Effect.void
              : refused(
                  "not_allowed",
                  `${action} on ${branch.name} is not allowed here.`,
                ),
          ),
        )

const api = (core: Core, options: HoloOptions) => {
  const branch = (id: string) => branchOf(core, id)
  const lockedBranch = <A>(id: string, use: (found: Branch) => Io<A>): Io<A> =>
    Effect.gen(function* () {
      const initial = yield* branch(id)
      return yield* core.locked(
        initial.repository,
        branch(id).pipe(Effect.flatMap(use)),
      )
    })
  const changing = <A>(
    id: string,
    action: ChangeAction,
    use: (found: Branch) => Io<A>,
  ): Io<A> =>
    Effect.gen(function* () {
      const initial = yield* branch(id)
      yield* allowed(options, action, initial)
      return yield* core.locked(
        initial.repository,
        branch(id).pipe(Effect.flatMap(use)),
      )
    })
  return {
    register: (dir: string) => register(core, dir),
    head: (repository: string) =>
      repositoryOf(core, repository).pipe(
        Effect.flatMap((found) => refreshHead(core, found)),
      ),
    capture: (repository: string) =>
      repositoryOf(core, repository).pipe(
        Effect.flatMap((found) => refreshHead(core, found, { fresh: true })),
      ),
    open: (
      repository: string,
      input: {
        readonly name: string
        readonly group?: string
        readonly start?: StartAsked
      },
    ) =>
      repositoryOf(core, repository).pipe(
        Effect.flatMap((found) =>
          openBranch(core, found, {
            name: input.name,
            group: input.group,
            start: input.start ?? { kind: "head" },
          }),
        ),
      ),
    branches: (repository: string) => core.store.branchList(repository),
    held: (id: string) => core.store.heldOf(id),
    noteRead: (id: string, path: string, version: string) =>
      core.store.noteRead({ branch: id, path, version }),
    read: (input: {
      readonly repository: string
      readonly branch: string | null
      readonly path: string
      readonly origin?: boolean
    }) =>
      Effect.gen(function* () {
        const repository = yield* repositoryOf(core, input.repository)
        const found = input.branch === null ? null : yield* branch(input.branch)
        return yield* readPath(core, {
          repository,
          branch: found,
          path: input.path,
          origin: input.origin === true,
        })
      }),
    list: (input: {
      readonly repository: string
      readonly branch: string | null
      readonly path: string
      readonly origin?: boolean
    }) =>
      Effect.gen(function* () {
        const repository = yield* repositoryOf(core, input.repository)
        const found = input.branch === null ? null : yield* branch(input.branch)
        return yield* listFiles(core, {
          repository,
          branch: found,
          path: input.path,
          origin: input.origin === true,
        })
      }),
    search: (input: {
      readonly repository: string
      readonly branch: string | null
      readonly path: string
      readonly pattern: string
      readonly origin?: boolean
    }) =>
      Effect.gen(function* () {
        const repository = yield* repositoryOf(core, input.repository)
        const found = input.branch === null ? null : yield* branch(input.branch)
        return yield* searchFiles(core, {
          repository,
          branch: found,
          path: input.path,
          pattern: input.pattern,
          origin: input.origin === true,
        })
      }),
    write: (id: string, path: string, bytes: Uint8Array) =>
      changing(id, "write", (found) =>
        writeFile(core, { branch: found, path, bytes }),
      ),
    edit: (
      id: string,
      input: {
        readonly path: string
        readonly old: string
        readonly new: string
        readonly all?: boolean
      },
    ) =>
      changing(id, "edit", (found) =>
        editFile(core, {
          branch: found,
          path: input.path,
          old: input.old,
          new: input.new,
          all: input.all === true,
        }),
      ),
    remove: (id: string, path: string) =>
      changing(id, "remove", (found) =>
        removePath(core, { branch: found, path }),
      ),
    checkout: (
      id: string,
      input: {
        readonly folders: "all" | ReadonlyArray<string>
        readonly leftOut?: ReadonlyArray<string>
        readonly dir?: string
      },
    ) =>
      changing(id, "checkout", (found) =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          if (input.dir !== undefined && !path.isAbsolute(input.dir))
            return yield* refused(
              "checkout_dir",
              `A checkout directory must be an absolute path, not ${JSON.stringify(input.dir)}.`,
            )
          return yield* checkoutBranch(core, found, {
            folders: input.folders,
            leftOut: input.leftOut ?? [],
            dir: input.dir,
          })
        }),
      ),
    seal: (id: string) => lockedBranch(id, (found) => sealBranch(core, found)),
    save: (
      id: string,
      input: { readonly note?: string; readonly turn?: boolean } = {},
    ) =>
      lockedBranch(id, (found) =>
        saveBranch(core, found, {
          reason: input.turn === true ? "turn" : "saved",
          note: input.note,
          onlyIfChanged: input.turn === true,
        }),
      ),
    versions: (id: string) =>
      branch(id).pipe(Effect.flatMap((found) => versionsOf(core, found))),
    restore: (
      id: string,
      input: { readonly to: RestoreTo; readonly paths?: ReadonlyArray<string> },
    ) =>
      changing(id, "restore", (found) =>
        restoreBranch(core, found, {
          to: input.to,
          paths: input.paths ?? null,
        }),
      ),
    pull: (
      id: string,
      resolutions: ReadonlyMap<string, Resolution> = new Map(),
    ) =>
      changing(id, "pull", (found) => pullBranch(core, found, { resolutions })),
    fetch: (
      id: string,
      input: {
        readonly from: string
        readonly saved?: number
        readonly resolutions?: ReadonlyMap<string, Resolution>
      },
    ) =>
      changing(id, "fetch", (found) =>
        fetchBranch(core, found, {
          from: input.from,
          saved: input.saved ?? null,
          resolutions: input.resolutions ?? new Map(),
        }),
      ),
    prepare: (id: string, asked: Omit<MergeAsked, "preview">) =>
      lockedBranch(id, (found) =>
        mergeBranch(core, found, { ...asked, preview: true }),
      ),
    merge: (id: string, asked: Omit<MergeAsked, "preview">) =>
      changing(id, "merge", (found) =>
        mergeBranch(core, found, { ...asked, preview: false }),
      ),
    drop: (id: string) =>
      changing(id, "drop", (found) => dropBranch(core, found)),
    prewarm: (repository: string) =>
      repositoryOf(core, repository).pipe(
        Effect.flatMap((found) => buildPrewarm(core, found)),
      ),
  }
}

export type HoloApi = ReturnType<typeof api>

export const startHolo = (
  options: HoloOptions = {},
): Effect.Effect<
  HoloApi,
  HoloFailure | Error,
  FileSystem.FileSystem | Path.Path | Scope.Scope
> =>
  Effect.gen(function* () {
    const root =
      options.root === undefined
        ? yield* stateRoot
        : yield* realBelow(options.root)
    const given = options.adapters ?? []
    const known = [...given, ...BUILT_IN_ADAPTERS]
    const twice = known.find(
      (adapter, at) =>
        known.findIndex((other) => other.kind === adapter.kind) !== at,
    )
    if (twice !== undefined)
      return yield* refused(
        "adapter_kind_taken",
        `Two adapters call themselves ${twice.kind}; give each its own kind.`,
      )
    const places = yield* preparedPlaces(yield* placesOf(root))
    const installed = yield* loadInstalled(places)
    const adapters = [
      ...given,
      ...installed.adapters.filter(
        (adapter) => !given.some((other) => other.kind === adapter.kind),
      ),
      ...BUILT_IN_ADAPTERS,
    ]
    const store = options.store ?? (yield* openSqliteStore(places))
    const core = makeCore({
      places,
      store,
      adapters,
      missing: installed.missing,
      unreadable: installed.unreadable,
      prewarmScript: options.prewarmScript,
      prewarm: options.prewarm,
      ownsCustody: options.ownsCustody,
      newId: options.newId,
      hooks: options.hooks,
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => core.close()))
    return api(core, options)
  })

const promised =
  (
    run: <A, E>(
      effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
    ) => Promise<A>,
  ) =>
  <
    Args extends ReadonlyArray<
      string | number | boolean | object | null | undefined
    >,
    A,
    E,
  >(
    method: (
      ...args: Args
    ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  ) =>
  (...args: Args) =>
    run(method(...args))

export const createHolo = async (options: HoloOptions = {}) => {
  const scope = Scope.makeUnsafe()
  const run = <A, E>(
    effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  ) =>
    Effect.runPromise(
      effect.pipe(
        options.runner === undefined
          ? (same) => same
          : Effect.provideService(CommandRunner, options.runner),
        Effect.provide(BunServices.layer),
      ),
    )
  const holo = await run(startHolo(options).pipe(Scope.provide(scope)))
  const wrap = promised(run)
  return {
    register: wrap(holo.register),
    head: wrap(holo.head),
    capture: wrap(holo.capture),
    open: wrap(holo.open),
    branches: wrap(holo.branches),
    held: wrap(holo.held),
    noteRead: wrap(holo.noteRead),
    read: wrap(holo.read),
    list: wrap(holo.list),
    search: wrap(holo.search),
    write: wrap(holo.write),
    edit: wrap(holo.edit),
    remove: wrap(holo.remove),
    checkout: wrap(holo.checkout),
    seal: wrap(holo.seal),
    save: wrap(holo.save),
    versions: wrap(holo.versions),
    restore: wrap(holo.restore),
    pull: wrap(holo.pull),
    fetch: wrap(holo.fetch),
    prepare: wrap(holo.prepare),
    merge: wrap(holo.merge),
    drop: wrap(holo.drop),
    prewarm: wrap(holo.prewarm),
    close: () => run(Scope.close(scope, Exit.void)),
  }
}

export type Holo = Awaited<ReturnType<typeof createHolo>>
