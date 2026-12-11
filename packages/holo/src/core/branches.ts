import type { FileState } from "#holo/adapter"
import { statesAt } from "#holo/adapters/merge-files"
import { DIRECTORY_MODE, writeOnDisk } from "#holo/adapters/on-disk"
import {
  type Core,
  type Io,
  now,
  repositoryOf,
  versionOf,
} from "#holo/core/core"
import { branchVersion, refreshHead } from "#holo/core/repositories"
import { checkBranchName, covers, refused } from "#holo/core/rules"
import { sealBranch } from "#holo/core/sealing"
import { readBlobs, treeEntries } from "#holo/git"
import type { Start } from "#holo/store/schema"
import type { Branch, Repository } from "#holo/store/store"
import { Effect, FileSystem } from "effect"

export type StartAsked =
  | { readonly kind: "head" }
  | { readonly kind: "line"; readonly name: string }
  | {
      readonly kind: "branch"
      readonly branch: string
      readonly saved: number | null
    }

export const branchByName = (
  core: Core,
  repository: Repository,
  name: string,
) =>
  core.store
    .branchNamed(repository.id, name)
    .pipe(
      Effect.flatMap((found) =>
        found === undefined
          ? refused(
              "not_found",
              `${repository.path} has no branch named ${name}; holo ls lists them.`,
            )
          : Effect.succeed(found),
      ),
    )

const startVersion = (core: Core, repository: Repository, start: StartAsked) =>
  Effect.gen(function* () {
    if (start.kind === "head") return yield* refreshHead(core, repository)
    if (start.kind === "line") {
      const adapter = yield* core.adapterOf(repository.kind)
      const context = yield* core.contextOf(repository)
      const tip =
        adapter.lines === undefined
          ? null
          : yield* adapter.lines.tip(context, start.name)
      if (tip === null)
        return yield* refused(
          "not_found",
          `${repository.path} has no ${adapter.words.line} named ${start.name}.`,
        )
      return yield* branchVersion(core, repository, {
        commit: tip,
        branch: null,
      })
    }
    const from = yield* branchByName(core, repository, start.branch)
    if (start.saved !== null) {
      const saved = (yield* core.store.savedOf(from.groupId)).find(
        (row) => row.number === start.saved && row.branch === from.id,
      )
      if (saved === undefined)
        return yield* refused(
          "not_found",
          `${from.name} has no version v${String(start.saved)}; holo versions ${from.name} lists them.`,
        )
      return yield* branchVersion(core, repository, {
        commit: saved.commit,
        branch: from.id,
      })
    }
    const state = yield* sealBranch(core, from)
    return yield* branchVersion(core, repository, {
      commit: state.commit,
      branch: from.id,
    })
  })

export const openBranch = (
  core: Core,
  repository: Repository,
  input: {
    readonly name: string
    readonly group?: string | undefined
    readonly start: StartAsked
  },
): Io<Branch> =>
  core.locked(
    repository.id,
    Effect.gen(function* () {
      const name = yield* checkBranchName(input.name)
      if ((yield* core.store.branchNamed(repository.id, name)) !== undefined)
        return yield* refused(
          "exists",
          `${repository.path} already has a branch named ${name}.`,
        )
      const base = yield* startVersion(core, repository, input.start)
      const start: Start =
        input.start.kind === "branch"
          ? {
              kind: "branch",
              branch: (yield* branchByName(
                core,
                repository,
                input.start.branch,
              )).id,
              saved: input.start.saved,
            }
          : input.start
      const id = core.newId("b")
      const branch: Branch = {
        id,
        repository: repository.id,
        groupId: input.group ?? id,
        name,
        base: base.id,
        start,
        checkout: null,
        state: "open",
        createdAt: now(),
      }
      yield* core.store.putBranch(branch)
      yield* core.store.log({
        repository: repository.id,
        branch: id,
        operation: "open",
        detail: { name, start },
      })
      return branch
    }),
  )

export type FileLaid = {
  readonly path: string
  readonly state: FileState | null
}

export const layStates = (
  core: Core,
  branch: Branch,
  input: {
    readonly states: ReadonlyArray<FileLaid>
    readonly basis: string
    readonly bases?: Readonly<Record<string, string>>
    readonly reference?: string
  },
) =>
  Effect.gen(function* () {
    const repository = yield* repositoryOf(core, branch.repository)
    const base = yield* versionOf(core, branch.base)
    const expanded: Array<FileLaid> = []
    for (const laid of input.states) {
      if (laid.state === null || laid.state.mode !== DIRECTORY_MODE) {
        expanded.push(laid)
        continue
      }
      const inside = yield* treeEntries(
        repository.custody,
        laid.state.object,
        [],
        { recursive: true },
      )
      for (const entry of inside)
        expanded.push({
          path: `${laid.path}/${entry.path}`,
          state: { mode: entry.mode, object: entry.object },
        })
    }
    const baseStates = yield* statesAt(
      repository.custody,
      input.reference ?? base.folder,
      expanded.map((laid) => laid.path),
    )
    const blobs = yield* readBlobs(
      repository.custody,
      expanded.flatMap((laid) =>
        laid.state === null ? [] : [laid.state.object],
      ),
    )
    for (const laid of expanded) {
      const found =
        laid.state === null ? undefined : blobs.get(laid.state.object)
      if (laid.state !== null && found === undefined)
        yield* Effect.die(
          new Error(
            `holo's copy of ${repository.path} has no object ${laid.state.object} for ${laid.path}.`,
          ),
        )
      const bytes = found ?? null
      if (branch.checkout !== null && covers(branch.checkout, laid.path)) {
        yield* writeOnDisk(
          branch.checkout.dir,
          laid.path,
          laid.state === null || bytes === null
            ? null
            : { mode: laid.state.mode, bytes },
        )
        continue
      }
      const atBase = baseStates.get(laid.path) ?? null
      const same =
        atBase === null || laid.state === null
          ? atBase === laid.state
          : atBase.object === laid.state.object &&
            atBase.mode === laid.state.mode
      if (same) {
        yield* core.store.removeHeld(branch.id, laid.path)
        continue
      }
      yield* core.store.putHeld({
        branch: branch.id,
        path: laid.path,
        kind: laid.state === null ? "gone" : "file",
        address: bytes === null ? null : yield* core.store.putContent(bytes),
        mode: laid.state?.mode ?? null,
        basis: input.bases?.[laid.path] ?? input.basis,
      })
    }
  })

export const dropBranch = (core: Core, branch: Branch) =>
  core.locked(
    branch.repository,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const repository = yield* repositoryOf(core, branch.repository)
      if (branch.checkout !== null) {
        const adapter = yield* core.adapterOf(repository.kind)
        const context = yield* core.contextOf(repository)
        yield* adapter.release(context, branch.checkout.dir)
        yield* fileSystem
          .remove(branch.checkout.dir, { recursive: true })
          .pipe(Effect.ignore)
      }
      yield* core.store.dropBranch(branch.id)
      yield* core.store.log({
        repository: repository.id,
        branch: branch.id,
        operation: "drop",
        detail: { name: branch.name },
      })
    }),
  )
