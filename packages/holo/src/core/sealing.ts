import type { Change, FileState } from "#holo/adapter"
import { inScratch, keepCommit } from "#holo/adapters/custody"
import { statesAt } from "#holo/adapters/merge-files"
import { type Core, repositoryOf, versionOf } from "#holo/core/core"
import { underPath } from "#holo/core/rules"
import {
  commitTree,
  custodyGit,
  hashBlob,
  type IndexUpdate,
  treeEntries,
  treeOf,
  writeTreeFrom,
} from "#holo/git"
import type { Branch, Held, Repository, Version } from "#holo/store/store"
import { Effect } from "effect"

export type BranchState = {
  readonly branch: Branch
  readonly repository: Repository
  readonly base: Version
  readonly head: string
  readonly commit: string
  readonly tree: string
  readonly held: ReadonlyArray<Held>
  readonly changes: ReadonlyArray<Change>
  readonly bases: Readonly<Record<string, string>>
}

const heldUpdates = (
  core: Core,
  repository: Repository,
  input: { readonly held: ReadonlyArray<Held>; readonly tree: string },
) =>
  Effect.gen(function* () {
    const updates: Array<IndexUpdate> = []
    const gone = input.held.filter((row) => row.kind === "gone")
    if (gone.length > 0) {
      const files = yield* treeEntries(
        repository.custody,
        input.tree,
        gone.map((row) => row.path),
        { recursive: true },
      )
      for (const file of files)
        updates.push({ path: file.path, mode: null, object: null })
    }
    for (const row of input.held) {
      if (row.kind !== "file" || row.address === null) continue
      const bytes = yield* core.store.content(row.address)
      updates.push({
        path: row.path,
        mode: row.mode ?? "100644",
        object: yield* hashBlob(repository.custody, bytes),
      })
    }
    return updates
  })

export const sealBranch = (core: Core, branch: Branch) =>
  Effect.gen(function* () {
    const repository = yield* repositoryOf(core, branch.repository)
    const adapter = yield* core.adapterOf(repository.kind)
    const context = yield* core.contextOf(repository)
    const base = yield* versionOf(core, branch.base)
    const sealed =
      branch.checkout === null
        ? {
            head: base.folder,
            tree: yield* treeOf(repository.custody, base.folder),
          }
        : yield* adapter.seal(context, branch.checkout.dir)
    const held = yield* core.store.heldOf(branch.id)
    const tree =
      held.length === 0
        ? sealed.tree
        : yield* inScratch(context, "held", (folder) =>
            Effect.gen(function* () {
              const updates = yield* heldUpdates(core, repository, {
                held,
                tree: sealed.tree,
              })
              return yield* writeTreeFrom(repository.custody, {
                start: sealed.tree,
                updates,
                scratchIndex: `${folder}/index`,
              })
            }),
          )
    const commit =
      tree === (yield* treeOf(repository.custody, sealed.head))
        ? sealed.head
        : yield* commitTree(repository.custody, {
            tree,
            parents: [sealed.head],
            message: `holo: ${branch.name}\n`,
            identity: context.identity,
          })
    yield* keepCommit(repository.custody, commit)
    const entries = yield* core.changesOf(repository, {
      from: base.folder,
      to: commit,
    })
    const bases: Record<string, string> = {}
    for (const row of held)
      if (row.basis !== base.id) bases[row.path] = row.basis
    const basisStates = new Map<string, FileState | null>()
    const byBasis = new Map<string, Array<string>>()
    for (const entry of entries) {
      const basis = Object.entries(bases).find(([path]) =>
        underPath(entry.path, path),
      )?.[1]
      if (basis === undefined) continue
      byBasis.set(basis, [...(byBasis.get(basis) ?? []), entry.path])
    }
    for (const [basis, paths] of byBasis) {
      const version = yield* versionOf(core, basis)
      const states = yield* statesAt(repository.custody, version.folder, paths)
      for (const path of paths) basisStates.set(path, states.get(path) ?? null)
    }
    const changes: Array<Change> = entries.map((entry) => ({
      path: entry.path,
      base: basisStates.has(entry.path)
        ? (basisStates.get(entry.path) ?? null)
        : entry.status === "A"
          ? null
          : { mode: entry.oldMode, object: entry.oldObject },
      next:
        entry.status === "D"
          ? null
          : { mode: entry.newMode, object: entry.newObject },
    }))
    return {
      branch,
      repository,
      base,
      head: sealed.head,
      commit,
      tree,
      held,
      changes,
      bases,
    } satisfies BranchState
  })

const NO_COMMITS: ReadonlyArray<string> = []

export const ownCommits = (
  repository: Repository,
  state: { readonly base: Version; readonly head: string },
) =>
  state.head === state.base.folder
    ? Effect.succeed(NO_COMMITS)
    : custodyGit(repository.custody, {
        args: ["log", "--format=%s", `${state.base.folder}..${state.head}`],
      }).pipe(
        Effect.map((text) => text.split("\n").filter((line) => line !== "")),
        Effect.orElseSucceed(() => NO_COMMITS),
      )
