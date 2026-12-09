import type { Change, Resolution } from "#holo/adapter"
import { keepCommit } from "#holo/adapters/custody"
import { layStates } from "#holo/core/branches"
import { type Core, now, repositoryOf } from "#holo/core/core"
import { rebaseBranch } from "#holo/core/pulling"
import { branchVersion, recordHead, refreshHead } from "#holo/core/repositories"
import { cleanPath, refused, underPath } from "#holo/core/rules"
import { type BranchState, ownCommits, sealBranch } from "#holo/core/sealing"
import { saveBranch } from "#holo/core/versions"
import { commitTree, custodyGit, treeOf } from "#holo/git"
import { statesAt } from "#holo/adapters/merge-files"
import type { Onto } from "#holo/store/schema"
import type { Branch, Repository, Version } from "#holo/store/store"
import { Effect } from "effect"

export type MergeAsked = {
  readonly onto: Onto | null
  readonly paths: ReadonlyArray<string> | null
  readonly message: string | null
  readonly resolutions: ReadonlyMap<string, Resolution>
  readonly preview: boolean
}

export type Clash = { readonly path: string; readonly reason: string }

export type MergeResult =
  | {
      readonly kind: "merged"
      readonly commit: string
      readonly paths: ReadonlyArray<string>
      readonly said: string
      readonly onto: string
    }
  | {
      readonly kind: "preview"
      readonly paths: ReadonlyArray<string>
      readonly diff: string
      readonly onto: string
    }
  | { readonly kind: "nothing"; readonly onto: string }
  | {
      readonly kind: "conflict"
      readonly paths: ReadonlyArray<Clash>
      readonly onto: string
      readonly person: boolean
    }

const ATTEMPTS = 4

const NO_CLASHES: ReadonlyArray<Clash> = []

const ontoOf = (branch: Branch, asked: Onto | null): Onto => {
  if (asked !== null) return asked
  if (branch.start.kind === "line")
    return { kind: "line", name: branch.start.name }
  if (branch.start.kind === "branch")
    return { kind: "branch", branch: branch.start.branch }
  return { kind: "head" }
}

const shortSha = (sha: string) => sha.slice(0, 12)

const caseClashes = (
  repository: Repository,
  onto: string,
  changes: ReadonlyArray<Change>,
) =>
  Effect.gen(function* () {
    const added = changes.filter(
      (change) => change.base === null && change.next !== null,
    )
    if (added.length === 0) return NO_CLASHES
    const listed = yield* custodyGit(repository.custody, {
      args: ["ls-tree", "-r", "-z", "--name-only", "--full-tree", onto],
    })
    const known = new Map<string, string>()
    const remember = (path: string) => {
      const parts = path.split("/")
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const prefix = parts.slice(0, depth).join("/")
        if (!known.has(prefix.toLowerCase()))
          known.set(prefix.toLowerCase(), prefix)
      }
    }
    for (const path of listed.split("\0")) if (path !== "") remember(path)
    const clashes: Array<Clash> = []
    for (const change of added) {
      const parts = change.path.split("/")
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const prefix = parts.slice(0, depth).join("/")
        const other = known.get(prefix.toLowerCase())
        if (other !== undefined && other !== prefix) {
          clashes.push({
            path: change.path,
            reason: `${other} already exists, and ${prefix} differs from it only in case, which a Mac or Windows folder cannot hold`,
          })
          break
        }
      }
      remember(change.path)
    }
    return clashes
  })

const previewDiff = (repository: Repository, from: string, tree: string) =>
  custodyGit(repository.custody, {
    args: ["diff", "--no-color", "--no-ext-diff", "--no-renames", from, tree],
  }).pipe(Effect.orElseSucceed(() => ""))

const landingCommit = (
  core: Core,
  input: {
    readonly state: BranchState
    readonly onto: string
    readonly tree: string
    readonly message: string
    readonly whole: boolean
    readonly asMade: boolean
  },
) =>
  Effect.gen(function* () {
    const context = yield* core.contextOf(input.state.repository)
    const identity =
      core.hooks.committer === undefined
        ? context.identity
        : ((yield* core.hooks.committer(input.state.branch)) ??
          context.identity)
    if (input.asMade && input.whole) {
      if (input.state.commit === input.state.head) return input.state.head
      if (
        (yield* treeOf(input.state.repository.custody, input.state.head)) ===
        input.tree
      )
        return input.state.head
      return yield* commitTree(input.state.repository.custody, {
        tree: input.tree,
        parents: [input.state.head],
        message: `${input.message}\n`,
        identity,
      })
    }
    return yield* commitTree(input.state.repository.custody, {
      tree: input.tree,
      parents: [input.onto],
      message: `${input.message}\n`,
      identity,
    })
  })

const settle = (
  core: Core,
  input: {
    readonly state: BranchState
    readonly to: Version
    readonly whole: boolean
    readonly landed: ReadonlyArray<string>
  },
) =>
  Effect.gen(function* () {
    if (input.whole) {
      yield* rebaseBranch(core, {
        state: input.state,
        to: input.to,
        tree: yield* treeOf(input.state.repository.custody, input.to.folder),
      })
      return
    }
    for (const row of yield* core.store.heldOf(input.state.branch.id))
      if (input.landed.some((path) => underPath(row.path, path)))
        yield* core.store.removeHeld(input.state.branch.id, row.path)
  })

const mergeOntoCommit = (
  core: Core,
  input: {
    readonly state: BranchState
    readonly changes: ReadonlyArray<Change>
    readonly asked: MergeAsked
    readonly onto: { readonly commit: string; readonly words: string }
    readonly whole: boolean
  },
) =>
  Effect.gen(function* () {
    const { state } = input
    const repository = state.repository
    const adapter = yield* core.adapterOf(repository.kind)
    const context = yield* core.contextOf(repository)
    const own = yield* ownCommits(repository, state)
    const asMade =
      own.length > 0 &&
      state.base.folder === state.base.commit &&
      input.onto.commit === state.base.commit &&
      input.asked.resolutions.size === 0
    const clashes = yield* caseClashes(
      repository,
      input.onto.commit,
      input.changes,
    )
    if (clashes.length > 0)
      return { kind: "conflict", paths: clashes, person: false } as const
    const prepared = yield* adapter.prepareMerge(context, {
      onto: input.onto.commit,
      changes: input.changes,
      resolutions: input.asked.resolutions,
    })
    if (prepared.kind === "conflict")
      return { kind: "conflict", paths: prepared.paths, person: false } as const
    if (prepared.kind === "unsupported")
      return yield* refused("unsupported", prepared.reason)
    if (prepared.merged.length === 0) return { kind: "nothing" } as const
    const message =
      input.asked.message ??
      (own.length === 1 && input.whole
        ? (own[0] ?? state.branch.name)
        : `holo: ${state.branch.name}`)
    const commit = yield* landingCommit(core, {
      state,
      onto: input.onto.commit,
      tree: prepared.tree,
      message,
      whole: input.whole,
      asMade,
    })
    yield* keepCommit(repository.custody, commit)
    return {
      kind: "prepared",
      commit,
      tree: prepared.tree,
      paths: prepared.merged.map((change) => change.path),
    } as const
  })

const mergeIntoBranch = (
  core: Core,
  input: {
    readonly state: BranchState
    readonly changes: ReadonlyArray<Change>
    readonly asked: MergeAsked
    readonly into: Branch
    readonly whole: boolean
  },
) =>
  Effect.gen(function* () {
    const { state, into } = input
    const repository = state.repository
    const adapter = yield* core.adapterOf(repository.kind)
    const context = yield* core.contextOf(repository)
    const target = yield* sealBranch(core, into)
    const prepared = yield* adapter.prepareMerge(context, {
      onto: target.commit,
      changes: input.changes,
      resolutions: input.asked.resolutions,
    })
    const ontoWords = `branch ${into.name}`
    if (prepared.kind === "conflict")
      return {
        kind: "conflict",
        paths: prepared.paths,
        onto: ontoWords,
        person: false,
      } satisfies MergeResult
    if (prepared.kind === "unsupported")
      return yield* refused("unsupported", prepared.reason)
    const paths = prepared.merged.map((change) => change.path)
    if (paths.length === 0)
      return { kind: "nothing", onto: ontoWords } satisfies MergeResult
    if (input.asked.preview)
      return {
        kind: "preview",
        paths,
        diff: yield* previewDiff(repository, target.commit, prepared.tree),
        onto: ontoWords,
      } satisfies MergeResult
    const states = yield* statesAt(repository.custody, prepared.tree, paths)
    yield* layStates(core, into, {
      states: paths.map((path) => ({ path, state: states.get(path) ?? null })),
      basis: into.base,
      reference: target.head,
    })
    yield* saveBranch(core, into, {
      reason: "merge",
      note: `${state.branch.name} merged in`,
      onlyIfChanged: true,
    })
    yield* core.store.putArrival({
      id: core.newId("a"),
      fromBranch: state.branch.id,
      ontoBranch: into.id,
      paths,
      createdAt: now(),
    })
    if (core.hooks.onArrival !== undefined)
      yield* core.hooks.onArrival({ from: state.branch, onto: into, paths })
    const after = yield* sealBranch(core, into)
    const to = yield* branchVersion(core, repository, {
      commit: after.commit,
      branch: into.id,
    })
    yield* settle(core, { state, to, whole: input.whole, landed: paths })
    return {
      kind: "merged",
      commit: after.commit,
      paths,
      said: `They landed on holo branch ${into.name}${into.checkout === null ? "" : `, in its checkout at ${into.checkout.dir}`}.`,
      onto: ontoWords,
    } satisfies MergeResult
  })

const attemptMerge = (core: Core, branch: Branch, asked: MergeAsked) =>
  Effect.gen(function* () {
    const state = yield* sealBranch(core, branch)
    const repository = state.repository
    const named =
      asked.paths === null
        ? null
        : yield* Effect.forEach(asked.paths, (path) => cleanPath(path))
    const whole = named === null || named.includes("")
    const changes = whole
      ? state.changes
      : state.changes.filter((change) =>
          named.some((path) => underPath(change.path, path)),
        )
    const onto = ontoOf(branch, asked.onto)
    if (onto.kind === "branch") {
      const into = yield* core.store.branch(onto.branch)
      if (into === undefined || into.state !== "open")
        return yield* refused(
          "not_found",
          `The branch ${branch.name} started from is gone; merge it to the head instead.`,
        )
      if (changes.length === 0)
        return {
          kind: "nothing",
          onto: `branch ${into.name}`,
        } satisfies MergeResult
      return yield* mergeIntoBranch(core, {
        state,
        changes,
        asked,
        into,
        whole,
      })
    }
    const adapter = yield* core.adapterOf(repository.kind)
    const context = yield* core.contextOf(repository)
    const head = yield* refreshHead(core, repository, { fresh: true })
    const current = yield* repositoryOf(core, repository.id)
    const line =
      onto.kind === "line" && onto.name !== current.line ? onto.name : null
    const tip =
      line === null
        ? head.commit
        : adapter.lines === undefined
          ? null
          : yield* adapter.lines.tip(context, line)
    if (tip === null)
      return yield* refused(
        "not_found",
        `${repository.path} has no ${adapter.words.line} named ${line ?? ""}.`,
      )
    const ontoWords =
      line === null
        ? current.line === null
          ? `the checkout in ${repository.path}`
          : `${current.line} in ${repository.path}`
        : `${adapter.words.line} ${line}`
    if (changes.length === 0)
      return { kind: "nothing", onto: ontoWords } satisfies MergeResult
    const made = yield* mergeOntoCommit(core, {
      state,
      changes,
      asked,
      onto: { commit: tip, words: ontoWords },
      whole,
    })
    if (made.kind === "conflict")
      return {
        kind: "conflict",
        paths: made.paths,
        onto: ontoWords,
        person: false,
      } satisfies MergeResult
    if (made.kind === "nothing")
      return { kind: "nothing", onto: ontoWords } satisfies MergeResult
    if (line !== null) {
      if (asked.preview)
        return {
          kind: "preview",
          paths: made.paths,
          diff: yield* previewDiff(repository, tip, made.tree),
          onto: ontoWords,
        } satisfies MergeResult
      const advanced = yield* adapter.advance(context, {
        line,
        expected: tip,
        next: made.commit,
      })
      if (advanced === "moved") return "moved" as const
      if (advanced === "checked_out")
        return yield* refused(
          "checked_out_elsewhere",
          `${adapter.words.line} ${line} is checked out in another folder of ${repository.path}, so holo does not move it from here: merge from that folder, or switch it off ${line} first.`,
        )
      const to = yield* branchVersion(core, repository, {
        commit: made.commit,
        branch: null,
      })
      if (whole && branch.start.kind === "line")
        yield* settle(core, { state, to, whole, landed: made.paths })
      else yield* settle(core, { state, to, whole: false, landed: made.paths })
      return {
        kind: "merged",
        commit: made.commit,
        paths: made.paths,
        said: `They landed on the ${adapter.words.line} ${line}, which moved from ${shortSha(tip)} to ${shortSha(made.commit)}; ${repository.path} was not touched.`,
        onto: ontoWords,
      } satisfies MergeResult
    }
    const published = yield* adapter.publish(context, {
      expected: tip,
      next: made.commit,
      dryRun: asked.preview,
    })
    if (published.kind === "moved") return "moved" as const
    if (published.kind === "clash")
      return {
        kind: "conflict",
        paths: published.paths,
        onto: ontoWords,
        person: true,
      } satisfies MergeResult
    if (published.kind === "clean")
      return {
        kind: "preview",
        paths: made.paths,
        diff: yield* previewDiff(repository, tip, made.tree),
        onto: ontoWords,
      } satisfies MergeResult
    const captured = yield* refreshHead(core, repository, { fresh: true })
    const to =
      captured.commit === made.commit
        ? captured
        : yield* recordHead(core, repository, {
            commit: made.commit,
            folder: captured.folder,
            madeBy: "merge",
            branch: branch.id,
          })
    yield* settle(core, { state, to, whole, landed: made.paths })
    return {
      kind: "merged",
      commit: made.commit,
      paths: made.paths,
      said: published.said,
      onto: ontoWords,
    } satisfies MergeResult
  })

export const mergeBranch = (core: Core, branch: Branch, asked: MergeAsked) =>
  core.locked(
    branch.repository,
    Effect.gen(function* () {
      if (!asked.preview)
        yield* saveBranch(core, branch, {
          reason: "merge",
          note: "before merge",
          onlyIfChanged: true,
        })
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        const current = yield* core.store.branch(branch.id)
        if (current === undefined || current.state !== "open")
          return yield* refused("not_found", `${branch.name} was dropped.`)
        const result = yield* attemptMerge(core, current, asked)
        if (result === "moved") continue
        if (!asked.preview)
          yield* core.store.putMerge({
            id: core.newId("m"),
            branch: branch.id,
            repository: branch.repository,
            onto: ontoOf(current, asked.onto),
            state: result.kind === "merged" ? "committed" : "refused",
            expectedHead: null,
            newVersion: null,
            answer:
              result.kind === "merged"
                ? { kind: "merged", commit: result.commit, paths: result.paths }
                : result.kind === "conflict"
                  ? {
                      kind: "conflict",
                      paths: result.paths.map((clash) => clash.path),
                    }
                  : { kind: "refused", reason: result.kind },
            createdAt: now(),
          })
        return result
      }
      return yield* refused(
        "moved",
        "The repository kept moving while holo merged; try again.",
      )
    }),
  )
