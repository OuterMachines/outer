import type { Resolution } from "#holo/adapter"
import { statesAt } from "#holo/adapters/merge-files"
import { moveWorktreeHead } from "#holo/adapters/worktree"
import { branchByName, type FileLaid, layStates } from "#holo/core/branches"
import { type Core, repositoryOf, versionOf } from "#holo/core/core"
import { branchVersion, refreshHead } from "#holo/core/repositories"
import { refused, sparsePatterns } from "#holo/core/rules"
import { type BranchState, sealBranch } from "#holo/core/sealing"
import { treeOf } from "#holo/git"
import type { Branch, Version } from "#holo/store/store"
import { Effect } from "effect"

export type Clash = { readonly path: string; readonly reason: string }

export type Pulled =
  | {
      readonly kind: "pulled"
      readonly from: Version
      readonly to: Version
      readonly paths: ReadonlyArray<string>
    }
  | { readonly kind: "current"; readonly at: Version }
  | { readonly kind: "conflict"; readonly paths: ReadonlyArray<Clash> }

export const rebaseBranch = (
  core: Core,
  input: {
    readonly state: BranchState
    readonly to: Version
    readonly tree: string
  },
) =>
  Effect.gen(function* () {
    const { state, to } = input
    const branch = state.branch
    const custody = state.repository.custody
    const ownHeld = yield* core.store.heldOf(branch.id)
    yield* core.store.setBranchBase(branch.id, to.id)
    yield* core.store.clearHeld(branch.id)
    if (branch.checkout !== null)
      yield* moveWorktreeHead(branch.checkout.dir, {
        to: to.folder,
        patterns: sparsePatterns(branch.checkout),
      })
    const fromState = yield* core.changesOf(state.repository, {
      from: state.commit,
      to: input.tree,
    })
    const fromBase = yield* core.changesOf(state.repository, {
      from: to.folder,
      to: input.tree,
    })
    const paths = [
      ...new Set([
        ...fromState.map((entry) => entry.path),
        ...fromBase.map((entry) => entry.path),
        ...ownHeld.map((row) => row.path),
      ]),
    ]
    const states = yield* statesAt(custody, input.tree, paths)
    const laid: Array<FileLaid> = paths.map((path) => ({
      path,
      state: states.get(path) ?? null,
    }))
    yield* layStates(
      core,
      { ...branch, base: to.id },
      { states: laid, basis: to.id, reference: to.folder },
    )
    return fromState.map((entry) => entry.path)
  })

const pullTarget = (core: Core, branch: Branch) =>
  Effect.gen(function* () {
    const repository = yield* repositoryOf(core, branch.repository)
    const start = branch.start
    if (start.kind === "head")
      return yield* refreshHead(core, repository, { fresh: true })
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
          `${repository.path} no longer has the ${adapter.words.line} ${start.name}.`,
        )
      const base = yield* versionOf(core, branch.base)
      if (base.commit === tip) return base
      return yield* branchVersion(core, repository, {
        commit: tip,
        branch: null,
      })
    }
    const from = yield* core.store.branch(start.branch)
    if (from === undefined || from.state !== "open")
      return yield* refreshHead(core, repository, { fresh: true })
    const sealed = yield* sealBranch(core, from)
    const base = yield* versionOf(core, branch.base)
    if (base.commit === sealed.commit) return base
    return yield* branchVersion(core, repository, {
      commit: sealed.commit,
      branch: from.id,
    })
  })

export const pullBranch = (
  core: Core,
  branch: Branch,
  input: { readonly resolutions: ReadonlyMap<string, Resolution> },
) =>
  core.locked(
    branch.repository,
    Effect.gen(function* () {
      const to = yield* pullTarget(core, branch)
      const from = yield* versionOf(core, branch.base)
      if (to.id === branch.base || to.folder === from.folder)
        return { kind: "current", at: from } satisfies Pulled
      const state = yield* sealBranch(core, branch)
      const adapter = yield* core.adapterOf(state.repository.kind)
      const context = yield* core.contextOf(state.repository)
      const prepared = yield* adapter.prepareMerge(context, {
        onto: to.folder,
        changes: state.changes,
        resolutions: input.resolutions,
      })
      if (prepared.kind === "conflict")
        return { kind: "conflict", paths: prepared.paths } satisfies Pulled
      if (prepared.kind === "unsupported")
        return yield* refused("unsupported", prepared.reason)
      const paths = yield* rebaseBranch(core, {
        state,
        to,
        tree: prepared.tree,
      })
      yield* core.store.log({
        repository: branch.repository,
        branch: branch.id,
        operation: "pull",
        detail: { from: from.id, to: to.id, paths: paths.length },
      })
      return { kind: "pulled", from, to, paths } satisfies Pulled
    }),
  )

export type Fetched =
  | { readonly kind: "fetched"; readonly paths: ReadonlyArray<string> }
  | { readonly kind: "nothing" }
  | { readonly kind: "conflict"; readonly paths: ReadonlyArray<Clash> }

export const fetchBranch = (
  core: Core,
  branch: Branch,
  input: {
    readonly from: string
    readonly saved: number | null
    readonly resolutions: ReadonlyMap<string, Resolution>
  },
) =>
  core.locked(
    branch.repository,
    Effect.gen(function* () {
      const repository = yield* repositoryOf(core, branch.repository)
      const other = yield* branchByName(core, repository, input.from)
      if (other.id === branch.id)
        return yield* refused(
          "same_branch",
          "fetch brings in another branch, not your own.",
        )
      const otherState = yield* sealBranch(core, other)
      let fromBase = (yield* versionOf(core, other.base)).folder
      let commit = otherState.commit
      if (input.saved !== null) {
        const saved = (yield* core.store.savedOf(other.groupId)).find(
          (row) => row.branch === other.id && row.number === input.saved,
        )
        if (saved === undefined)
          return yield* refused(
            "not_found",
            `${other.name} has no version v${String(input.saved)}.`,
          )
        commit = saved.commit
        fromBase = (yield* versionOf(core, saved.base)).folder
      }
      const custody = repository.custody
      const entries = yield* core.changesOf(repository, {
        from: fromBase,
        to: commit,
      })
      if (entries.length === 0) return { kind: "nothing" } satisfies Fetched
      const changes = entries.map((entry) => ({
        path: entry.path,
        base:
          entry.status === "A"
            ? null
            : { mode: entry.oldMode, object: entry.oldObject },
        next:
          entry.status === "D"
            ? null
            : { mode: entry.newMode, object: entry.newObject },
      }))
      const state = yield* sealBranch(core, branch)
      const adapter = yield* core.adapterOf(repository.kind)
      const context = yield* core.contextOf(repository)
      const prepared = yield* adapter.prepareMerge(context, {
        onto: state.commit,
        changes,
        resolutions: input.resolutions,
      })
      if (prepared.kind === "conflict")
        return { kind: "conflict", paths: prepared.paths } satisfies Fetched
      if (prepared.kind === "unsupported")
        return yield* refused("unsupported", prepared.reason)
      if (prepared.tree === (yield* treeOf(custody, state.commit)))
        return { kind: "nothing" } satisfies Fetched
      const states = yield* statesAt(
        custody,
        prepared.tree,
        prepared.merged.map((change) => change.path),
      )
      yield* layStates(core, branch, {
        states: prepared.merged.map((change) => ({
          path: change.path,
          state: states.get(change.path) ?? null,
        })),
        basis: branch.base,
        reference: state.head,
      })
      yield* core.store.log({
        repository: repository.id,
        branch: branch.id,
        operation: "fetch",
        detail: { from: other.id, paths: prepared.merged.length },
      })
      return {
        kind: "fetched",
        paths: prepared.merged.map((change) => change.path),
      } satisfies Fetched
    }),
  )
