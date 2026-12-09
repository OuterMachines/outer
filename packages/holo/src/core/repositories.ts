import type { Detected } from "#holo/adapter"
import { guardCustody } from "#holo/adapters/custody"
import { jjVersionAtLeast } from "#holo/adapters/jujutsu"
import {
  BUILT_IN_ADAPTERS,
  type Core,
  type Io,
  now,
  versionOf,
} from "#holo/core/core"
import { refused } from "#holo/core/rules"
import { gitVersionAtLeast } from "#holo/git"
import type { Repository, Version } from "#holo/store/store"
import { createHash } from "node:crypto"
import { Effect, FileSystem, Path } from "effect"

const CAPTURE_REUSE_MS = 1500

const detectRepository = (core: Core, dir: string) =>
  Effect.gen(function* () {
    for (const adapter of core.adapters) {
      const found = BUILT_IN_ADAPTERS.includes(adapter)
        ? yield* adapter.detect(dir)
        : yield* adapter
            .detect(dir)
            .pipe(Effect.orElseSucceed((): Detected | null => null))
      if (found !== null) return found
    }
    return yield* refused(
      "not_a_repository",
      `${dir} is not inside a Git or Jujutsu repository.`,
    )
  })

export const register = (core: Core, dir: string): Io<Repository> =>
  Effect.gen(function* () {
    if (!(yield* gitVersionAtLeast(2, 38)))
      return yield* refused(
        "old_git",
        "holo needs git 2.38 or later: update git and run it again.",
      )
    const found = yield* detectRepository(core, dir)
    if (found.kind === "jujutsu" && !(yield* jjVersionAtLeast(0, 33)))
      return yield* refused(
        "old_jj",
        "holo needs jj 0.33 or later for a Jujutsu repository: update jj and run it again.",
      )
    return yield* core.locked(
      `register:${found.root}`,
      registerFound(core, found),
    )
  })

const registerFound = (core: Core, found: Detected): Io<Repository> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fileSystem = yield* FileSystem.FileSystem
    const known = yield* core.store.repositoryAt(found.root)
    if (known !== undefined) return known
    const id = `r_${createHash("sha256").update(found.root).digest("hex").slice(0, 16)}`
    const custody = path.join(core.places.custody, `${id}.git`)
    yield* fileSystem.remove(custody, { recursive: true }).pipe(Effect.ignore)
    const repository: Repository = {
      id,
      path: found.root,
      kind: found.kind,
      custody,
      line: null,
      prewarmScript: core.prewarmScript,
      createdAt: now(),
    }
    const adapter = yield* core.adapterOf(found.kind)
    const context = yield* core.contextOf(repository)
    const attached = yield* adapter.attach(context)
    const captured = yield* adapter.capture(context)
    const version: Version = {
      id: core.newId("v"),
      repository: id,
      commit: captured.commit,
      folder: captured.folder,
      ordinal: 1,
      parent: null,
      madeBy: "register",
      branch: null,
      createdAt: now(),
    }
    yield* core.store.transaction(
      Effect.gen(function* () {
        yield* core.store.putRepository({ ...repository, line: attached.line })
        yield* core.store.putVersion(version)
        yield* core.store.startHead(id, version.id)
        yield* core.store.log({
          repository: id,
          branch: null,
          operation: "register",
          detail: { path: found.root, kind: found.kind },
        })
      }),
    )
    core.captured.set(id, { at: Date.now(), version: version.id })
    return { ...repository, line: attached.line }
  })

export const repositoryFor = (core: Core, dir: string) =>
  Effect.gen(function* () {
    const found = yield* detectRepository(core, dir)
    const known = yield* core.store.repositoryAt(found.root)
    return known ?? (yield* register(core, dir))
  })

const headVersion = (core: Core, repository: Repository) =>
  Effect.gen(function* () {
    const head = yield* core.store.head(repository.id)
    if (head === undefined)
      return yield* refused("not_found", `${repository.path} has no head.`)
    return { head, version: yield* versionOf(core, head.version) }
  })

export const recordHead = (
  core: Core,
  repository: Repository,
  input: {
    readonly commit: string
    readonly folder: string
    readonly madeBy: "capture" | "merge"
    readonly branch: string | null
  },
) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { head, version } = yield* headVersion(core, repository)
      if (version.commit === input.commit && version.folder === input.folder)
        return version
      const next: Version = {
        id: core.newId("v"),
        repository: repository.id,
        commit: input.commit,
        folder: input.folder,
        ordinal: head.generation + 1,
        parent: version.id,
        madeBy: input.madeBy,
        branch: input.branch,
        createdAt: now(),
      }
      const moved = yield* core.store.transaction(
        Effect.gen(function* () {
          yield* core.store.putVersion(next)
          const done = yield* core.store.moveHead({
            repository: repository.id,
            expected: head.version,
            next: next.id,
          })
          if (done)
            yield* core.store.log({
              repository: repository.id,
              branch: input.branch,
              operation: "head",
              detail: {
                version: next.id,
                commit: input.commit,
                madeBy: input.madeBy,
              },
            })
          return done
        }),
      )
      if (moved) {
        core.captured.set(repository.id, { at: Date.now(), version: next.id })
        if (core.hooks.onHeadMoved !== undefined)
          yield* core.hooks.onHeadMoved({ repository, version: next })
        return next
      }
    }
    return yield* refused(
      "moved",
      `${repository.path}'s head kept moving while holo recorded it; try again.`,
    )
  })

export const refreshHead = (
  core: Core,
  repository: Repository,
  options: { readonly fresh?: boolean } = {},
) =>
  Effect.gen(function* () {
    const recent = core.captured.get(repository.id)
    if (
      options.fresh !== true &&
      recent !== undefined &&
      Date.now() - recent.at < CAPTURE_REUSE_MS
    ) {
      const { version } = yield* headVersion(core, repository)
      if (version.id === recent.version) return version
    }
    yield* guardCustody({
      custody: repository.custody,
      ownsCustody: core.ownsCustody,
    })
    const adapter = yield* core.adapterOf(repository.kind)
    const context = yield* core.contextOf(repository)
    const captured = yield* adapter.capture(context)
    if (captured.line !== repository.line)
      yield* core.store.putRepository({ ...repository, line: captured.line })
    const version = yield* recordHead(core, repository, {
      commit: captured.commit,
      folder: captured.folder,
      madeBy: "capture",
      branch: null,
    })
    core.captured.set(repository.id, { at: Date.now(), version: version.id })
    return version
  })

export const branchVersion = (
  core: Core,
  repository: Repository,
  input: { readonly commit: string; readonly branch: string | null },
) =>
  Effect.gen(function* () {
    const version: Version = {
      id: core.newId("v"),
      repository: repository.id,
      commit: input.commit,
      folder: input.commit,
      ordinal: 0,
      parent: null,
      madeBy: "branch",
      branch: input.branch,
      createdAt: now(),
    }
    yield* core.store.putVersion(version)
    return version
  })
