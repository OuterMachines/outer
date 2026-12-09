import type { FileState } from "#holo/adapter"
import { statesAt } from "#holo/adapters/merge-files"
import { moveWorktreeHead } from "#holo/adapters/worktree"
import { type FileLaid, layStates } from "#holo/core/branches"
import { type Core, now, versionOf } from "#holo/core/core"
import { cleanPath, refused, sparsePatterns, underPath } from "#holo/core/rules"
import { type BranchState, sealBranch } from "#holo/core/sealing"
import { treeOf } from "#holo/git"
import type { SavedReason } from "#holo/store/schema"
import type { Branch, Saved } from "#holo/store/store"
import { Effect } from "effect"

export type SaveAnswer =
  | {
      readonly kind: "saved"
      readonly saved: Saved
      readonly state: BranchState
    }
  | {
      readonly kind: "unchanged"
      readonly last: Saved | null
      readonly state: BranchState
    }

const lastSaved = (core: Core, branch: Branch) =>
  core.store
    .savedOf(branch.groupId)
    .pipe(
      Effect.map(
        (rows) => rows.filter((row) => row.branch === branch.id).at(-1) ?? null,
      ),
    )

export const saveBranch = (
  core: Core,
  branch: Branch,
  input: {
    readonly reason: SavedReason
    readonly note?: string | undefined
    readonly onlyIfChanged: boolean
  },
) =>
  core.locked(
    branch.repository,
    Effect.gen(function* () {
      const state = yield* sealBranch(core, branch)
      const last = yield* lastSaved(core, branch)
      if (input.onlyIfChanged) {
        const unchanged =
          last === null
            ? state.changes.length === 0
            : last.base === branch.base &&
              (yield* treeOf(state.repository.custody, last.commit)) ===
                state.tree
        if (unchanged)
          return { kind: "unchanged", last, state } satisfies SaveAnswer
      }
      const row: Saved = {
        groupId: branch.groupId,
        number: yield* core.store.nextSavedNumber(branch.groupId),
        branch: branch.id,
        commit: state.commit,
        head: state.head,
        base: branch.base,
        bases: { ...state.bases },
        changed: state.changes.map((change) => change.path),
        reason: input.reason,
        note: input.note ?? null,
        createdAt: now(),
      }
      yield* core.store.putSaved(row)
      yield* core.store.log({
        repository: branch.repository,
        branch: branch.id,
        operation: "save",
        detail: {
          number: row.number,
          reason: row.reason,
          changed: row.changed.length,
        },
      })
      return { kind: "saved", saved: row, state } satisfies SaveAnswer
    }),
  )

export const versionsOf = (core: Core, branch: Branch) =>
  core.store
    .savedOf(branch.groupId)
    .pipe(Effect.map((rows) => rows.filter((row) => row.branch === branch.id)))

const statesFor = (
  custody: string,
  commit: string,
  paths: ReadonlyArray<string>,
) => statesAt(custody, commit, paths)

export type RestoreTo = "base" | number

export type Restored = {
  readonly before: SaveAnswer
  readonly to: RestoreTo
  readonly paths: ReadonlyArray<string>
}

export const restoreBranch = (
  core: Core,
  branch: Branch,
  input: {
    readonly to: RestoreTo
    readonly paths: ReadonlyArray<string> | null
  },
) =>
  core.locked(
    branch.repository,
    Effect.gen(function* () {
      const named =
        input.paths === null
          ? null
          : yield* Effect.forEach(input.paths, (path) => cleanPath(path))
      const target =
        input.to === "base"
          ? null
          : (yield* versionsOf(core, branch)).find(
              (row) => row.number === input.to,
            )
      if (target === undefined)
        return yield* refused(
          "not_found",
          `${branch.name} has no version v${String(input.to)}; holo versions ${branch.name} lists them.`,
        )
      const before = yield* saveBranch(core, branch, {
        reason: "restore",
        note: `before restore to ${input.to === "base" ? "base" : `v${String(input.to)}`}`,
        onlyIfChanged: true,
      })
      const state = before.state
      const custody = state.repository.custody
      const whole = named === null || named.includes("")
      if (whole) {
        const nextBase = target === null ? branch.base : target.base
        const baseVersion = yield* versionOf(core, nextBase)
        const head = target === null ? baseVersion.folder : target.head
        const commit = target === null ? baseVersion.folder : target.commit
        const moved: Branch = { ...branch, base: nextBase }
        if (nextBase !== branch.base)
          yield* core.store.setBranchBase(branch.id, nextBase)
        const changed = yield* core.changesOf(state.repository, {
          from: state.commit,
          to: commit,
        })
        const ownHeld = yield* core.store.heldOf(branch.id)
        yield* core.store.clearHeld(branch.id)
        if (branch.checkout !== null)
          yield* moveWorktreeHead(branch.checkout.dir, {
            to: head,
            patterns: sparsePatterns(branch.checkout),
          })
        const fromHead = yield* core.changesOf(state.repository, {
          from: head,
          to: commit,
        })
        const paths = [
          ...new Set([
            ...changed.map((entry) => entry.path),
            ...fromHead.map((entry) => entry.path),
            ...ownHeld.map((row) => row.path),
          ]),
        ]
        const states = yield* statesFor(custody, commit, paths)
        const laid: Array<FileLaid> = paths.map((path) => ({
          path,
          state: states.get(path) ?? null,
        }))
        yield* layStates(core, moved, {
          states: laid,
          basis: nextBase,
          bases: target?.bases ?? {},
          reference: head,
        })
        return { before, to: input.to, paths } satisfies Restored
      }
      const baseVersion = yield* versionOf(core, branch.base)
      const scope = named
      const fromState = yield* core.changesOf(state.repository, {
        from: state.commit,
        to: target === null ? baseVersion.folder : target.commit,
        paths: scope,
      })
      const toBase = yield* core.changesOf(state.repository, {
        from: state.commit,
        to: baseVersion.folder,
        paths: scope,
      })
      const paths = [
        ...new Set([...fromState, ...toBase].map((entry) => entry.path)),
      ]
      const changedThen = (path: string) =>
        target !== null &&
        target.changed.some(
          (changed) => underPath(path, changed) || changed === path,
        )
      const thenStates =
        target === null
          ? new Map<string, FileState>()
          : yield* statesFor(custody, target.commit, paths)
      const baseStates = yield* statesFor(custody, baseVersion.folder, paths)
      const laid: Array<FileLaid> = paths.map((path) => ({
        path,
        state: changedThen(path)
          ? (thenStates.get(path) ?? null)
          : (baseStates.get(path) ?? null),
      }))
      const bases: Record<string, string> = {}
      if (target !== null)
        for (const path of paths)
          if (changedThen(path)) bases[path] = target.bases[path] ?? target.base
      yield* layStates(core, branch, {
        states: laid,
        basis: branch.base,
        bases,
        reference: state.head,
      })
      return { before, to: input.to, paths } satisfies Restored
    }),
  )
