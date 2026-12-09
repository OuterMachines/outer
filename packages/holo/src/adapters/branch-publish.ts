import { personGit, personGitExit } from "#holo/git"
import { Effect, FileSystem, Option, Path } from "effect"

const LOOSE_REF = /^[0-9a-f]{40}\n?$/u
const UNCOMMITTED_PATHSPECS = 2000

const listed = (text: string) =>
  text.split("\0").filter((entry) => entry.length > 0)

export const looseBranch = (folder: string, branchRef: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const read = (name: string) =>
      fileSystem
        .readFileString(path.join(folder, ".git", name))
        .pipe(Effect.option)
    const [head, tip] = yield* Effect.all([read("HEAD"), read(branchRef)])
    return Option.isSome(head) &&
      Option.isSome(tip) &&
      LOOSE_REF.test(tip.value)
      ? Option.some({
          tip: tip.value.trim(),
          checkedOut: head.value.trim() === `ref: ${branchRef}`,
        })
      : Option.none()
  })

export const isAncestorIn = (
  folder: string,
  ancestor: string,
  descendant: string,
) =>
  personGitExit(folder, {
    args: ["merge-base", "--is-ancestor", ancestor, descendant],
  }).pipe(Effect.map((output) => output.exitCode === 0))

export const uncommittedPaths = (
  folder: string,
  among: ReadonlyArray<string>,
) =>
  personGit(folder, {
    args: [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      ...(among.length <= UNCOMMITTED_PATHSPECS
        ? ["--", ...among.map((path) => `:(literal)${path}`)]
        : []),
    ],
  }).pipe(
    Effect.map((text) => {
      const entries = listed(text)
      const paths = new Set<string>()
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index] ?? ""
        paths.add(entry.slice(3))
        if (/^[RC]/u.test(entry) || /^.[RC]/u.test(entry)) {
          const previous = entries[index + 1]
          if (previous !== undefined) paths.add(previous)
          index++
        }
      }
      return paths
    }),
  )

const changedBetween = (folder: string, from: string, to: string) =>
  personGit(folder, {
    args: ["diff", "--name-only", "-z", from, to],
  }).pipe(Effect.map(listed))

export type BranchPublished =
  | { readonly outcome: "published"; readonly said: string | undefined }
  | {
      readonly outcome: "conflict"
      readonly paths: ReadonlyArray<string>
      readonly message: string
    }
  | { readonly outcome: "lost" }

export const publishOntoBranch = <E, R>(input: {
  readonly folder: string
  readonly custody: string
  readonly branch: string
  readonly base: string
  readonly target: string
  readonly copied: (tip: string) => Effect.Effect<boolean, E, R>
}) =>
  Effect.gen(function* () {
    const branchRef = `refs/heads/${input.branch}`
    const loose = yield* looseBranch(input.folder, branchRef)
    const refs = Option.isSome(loose)
      ? [branchRef, loose.value.tip, loose.value.checkedOut ? "*" : " "]
      : listed(
          yield* personGit(input.folder, {
            args: [
              "for-each-ref",
              "--format=%(refname)%00%(objectname)%00%(HEAD)%00",
              branchRef,
            ],
          }),
        ).map((field) => field.replace(/^\n/u, ""))
    const at = refs.indexOf(branchRef)
    if (at === -1) return { outcome: "lost" } satisfies BranchPublished
    const tip = refs[at + 1] ?? ""
    const checkedOut = refs[at + 2] === "*"
    if (tip === input.target)
      return { outcome: "published", said: undefined } satisfies BranchPublished
    if (!(yield* input.copied(tip)))
      yield* personGit(input.folder, {
        timeoutMs: null,
        args: [
          "-c",
          "uploadpack.allowAnySHA1InWant=true",
          "fetch",
          "--no-tags",
          "--no-write-fetch-head",
          "--no-auto-maintenance",
          input.custody,
          input.target,
        ],
      })
    if (
      tip !== input.base &&
      !(yield* isAncestorIn(input.folder, tip, input.target))
    ) {
      const merging = yield* changedBetween(
        input.folder,
        input.base,
        input.target,
      )
      const moved = yield* changedBetween(input.folder, input.base, tip)
      return {
        outcome: "conflict",
        paths: merging.filter((path) => moved.includes(path)),
        message: `The ${input.branch} branch has commits the merged version does not include yet; they are recorded and merged before the change is written.`,
      } satisfies BranchPublished
    }
    const branchMoved = `The ${input.branch} branch moved from ${tip.slice(0, 12)} to it`
    if (!checkedOut) {
      yield* personGit(input.folder, {
        args: ["update-ref", branchRef, input.target, tip],
      })
      return {
        outcome: "published",
        said: `${branchMoved}; it is not checked out in ${input.folder}, so no file there changed.`,
      } satisfies BranchPublished
    }
    const checkoutMoved = {
      outcome: "published",
      said: `${branchMoved}, and the checkout of it in ${input.folder} moved with it, keeping uncommitted edits there as they were.`,
    } satisfies BranchPublished
    const fastForward = yield* personGitExit(input.folder, {
      args: ["merge", "--ff-only", input.target],
    })
    if (fastForward.exitCode === 0) return checkoutMoved
    if (!(yield* isAncestorIn(input.folder, tip, input.target))) {
      const kept = yield* personGitExit(input.folder, {
        args: ["reset", "--keep", input.target],
      })
      if (kept.exitCode === 0) return checkoutMoved
    }
    const changed = yield* changedBetween(input.folder, tip, input.target)
    const dirty =
      changed.length === 0
        ? new Set<string>()
        : yield* uncommittedPaths(input.folder, changed)
    const blocked = changed.filter((path) => dirty.has(path))
    return {
      outcome: "conflict",
      paths: blocked.length > 0 ? blocked : changed,
      message:
        blocked.length > 0
          ? "Uncommitted edits in the folder touch files the merge changes; once they are committed or set aside, the change is written."
          : "Git refused to move the checked-out branch to the merged version without touching edits in the folder.",
    } satisfies BranchPublished
  })
