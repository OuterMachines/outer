import type { Resolution } from "#holo/adapter"
import { dropBranch, type StartAsked } from "#holo/core/branches"
import { checkoutBranch } from "#holo/core/checkout"
import type { Core, HoloFailure } from "#holo/core/core"
import { type MergeAsked, mergeBranch } from "#holo/core/merging"
import { fetchBranch, pullBranch } from "#holo/core/pulling"
import { refused } from "#holo/core/rules"
import { sealBranch } from "#holo/core/sealing"
import { restoreBranch, saveBranch, versionsOf } from "#holo/core/versions"
import { editFile, removePath, writeFile } from "#holo/core/writes"
import {
  ensureBranch,
  type Resolved,
  resolveSession,
  type Session,
} from "#holo/session"
import {
  mergeText,
  pulledText,
  restoredText,
  savedText,
  versionsText,
  fetchedText,
} from "#holo/tool-text"
import { listAction, readAction, searchAction } from "#holo/tool-read"
import { type FilesInput, versionNumber } from "#holo/tool-schema"
import type { Branch } from "#holo/store/store"
import { Effect, type FileSystem, type Path } from "effect"

type FilesAnswer = {
  readonly text: string
  readonly conflict: boolean
  readonly isError: boolean
  readonly branchId: string | null
  readonly branchName: string | null
}

const resolutionsOf = (input: FilesInput) =>
  new Map<string, Resolution>(
    Object.entries(input.resolve ?? {}).map(([path, side]) => [
      path,
      side === "branch" ? "branch" : "onto",
    ]),
  )

const startOf = (input: FilesInput): StartAsked => {
  if (input.branch !== undefined)
    return {
      kind: "branch",
      branch: input.branch,
      saved: versionNumber(input.version),
    }
  const line = input.options?.line
  if (line !== undefined) return { kind: "line", name: line }
  return { kind: "head" }
}

const needBranch = (
  core: Core,
  session: Session,
  resolved: Resolved,
  start?: StartAsked,
) => ensureBranch(core, session, resolved, start)

const mergeAsked = (
  input: FilesInput,
): Effect.Effect<MergeAsked, HoloFailure> =>
  Effect.gen(function* () {
    const options = input.options ?? {}
    const to = options.to
    if (to !== undefined && to !== "head")
      return yield* refused(
        "options",
        `merge takes {"to": "head"}, not ${JSON.stringify(to)}.`,
      )
    return {
      onto:
        options.line !== undefined
          ? { kind: "line", name: options.line }
          : to === "head"
            ? { kind: "head" }
            : null,
      paths: input.paths ?? null,
      message: options.message ?? null,
      resolutions: resolutionsOf(input),
      preview: input.preview === true,
    } satisfies MergeAsked
  })

const changing = (
  core: Core,
  session: Session,
  resolved: Resolved,
  input: FilesInput,
): Effect.Effect<
  readonly [string, Branch | null, boolean?],
  HoloFailure,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    switch (input.action) {
      case "write": {
        if (input.text === undefined)
          return yield* refused(
            "text",
            "write takes text, the file's whole new text.",
          )
        const branch = yield* needBranch(core, session, resolved)
        const written = yield* writeFile(core, {
          branch,
          path: input.path ?? "",
          bytes: new TextEncoder().encode(input.text),
        })
        return [
          `Wrote ${written.path}, ${String(written.bytes)} bytes, ${written.where === "checkout" ? "in your checkout" : "to your branch"}.`,
          branch,
        ] as const
      }
      case "edit": {
        if (input.old === undefined || input.new === undefined)
          return yield* refused(
            "old",
            "edit takes old, the exact text to replace, and new.",
          )
        const branch = yield* needBranch(core, session, resolved)
        const edited = yield* editFile(core, {
          branch,
          path: input.path ?? "",
          old: input.old,
          new: input.new,
          all: input.all === true,
        })
        return [
          `Changed ${edited.path}${edited.replaced > 1 ? ` in ${String(edited.replaced)} places` : ""}, ${edited.where === "checkout" ? "in your checkout" : "on your branch"}.`,
          branch,
        ] as const
      }
      case "remove": {
        const branch = yield* needBranch(core, session, resolved)
        const removed = yield* removePath(core, {
          branch,
          path: input.path ?? "",
        })
        return [
          `Removed ${removed.path} ${removed.where === "checkout" ? "from your checkout" : "on your branch"}.`,
          branch,
        ] as const
      }
      case "checkout": {
        const start = startOf(input)
        if (resolved.branch !== null && start.kind !== "head")
          return yield* refused(
            "started",
            `Your branch ${resolved.branch.name} has already started; only a new branch starts from another.`,
          )
        const branch = yield* needBranch(core, session, resolved, start)
        const done = yield* checkoutBranch(core, branch, {
          folders: input.folders ?? "all",
          leftOut: input.leaveOut ?? [],
        })
        const warmed =
          done.warmed.length === 0
            ? ""
            : ` ${done.warmed.join(", ")} came prewarmed.`
        return [
          `${done.made ? "Your checkout is at" : "Your checkout, now wider, is at"} ${done.checkout.dir}. Run commands there with your own tools; what you change there is your branch ${branch.name}, and the person's folder does not change.${warmed}`,
          done.branch,
        ] as const
      }
      default:
        return yield* branchActions(core, session, resolved, input)
    }
  })

const branchActions = (
  core: Core,
  session: Session,
  resolved: Resolved,
  input: FilesInput,
): Effect.Effect<
  readonly [string, Branch | null, boolean?],
  HoloFailure,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    if (input.action === "versions" && input.branch !== undefined) {
      const other = yield* core.store.branchNamed(
        resolved.repository.id,
        input.branch,
      )
      if (other === undefined)
        return yield* refused(
          "not_found",
          `There is no branch named ${input.branch}.`,
        )
      return [
        versionsText(other, yield* versionsOf(core, other)),
        resolved.branch,
      ] as const
    }
    const branch = resolved.branch
    if (branch === null)
      return yield* refused(
        "no_branch",
        `You have no branch yet: write a file or check out, and ${input.action} works on what you change.`,
      )
    switch (input.action) {
      case "sync": {
        const state = yield* sealBranch(core, branch)
        const paths = state.changes.map((change) => change.path)
        return [
          paths.length === 0
            ? `Your branch ${branch.name} has no changes.`
            : `Your branch ${branch.name} has ${String(paths.length)} changed files:\n${paths.slice(0, 100).join("\n")}`,
          branch,
        ] as const
      }
      case "pull": {
        const pulled = yield* pullBranch(core, branch, {
          resolutions: resolutionsOf(input),
        })
        return [
          pulledText(branch, pulled),
          branch,
          pulled.kind === "conflict",
        ] as const
      }
      case "fetch": {
        if (input.branch === undefined)
          return yield* refused(
            "branch",
            "fetch takes branch, the branch whose changes to bring in.",
          )
        return [
          fetchedText(
            input.branch,
            yield* fetchBranch(core, branch, {
              from: input.branch,
              saved: versionNumber(input.version),
              resolutions: resolutionsOf(input),
            }),
          ),
          branch,
        ] as const
      }
      case "merge": {
        const result = yield* mergeBranch(
          core,
          branch,
          yield* mergeAsked(input),
        )
        const text = yield* mergeText(core, branch, result)
        return [text, branch, result.kind === "conflict"] as const
      }
      case "restore": {
        const to = input.to === "base" ? "base" : versionNumber(input.to)
        if (to === null)
          return yield* refused(
            "to",
            'restore takes to: "base" or a version such as "v3".',
          )
        const done = yield* restoreBranch(core, branch, {
          to,
          paths: input.paths ?? null,
        })
        return [restoredText(branch, done), branch] as const
      }
      case "save":
        return [
          savedText(
            yield* saveBranch(core, branch, {
              reason: "saved",
              note: input.note,
              onlyIfChanged: false,
            }),
          ),
          branch,
        ] as const
      case "versions":
        return [
          versionsText(branch, yield* versionsOf(core, branch)),
          branch,
        ] as const
      case "drop":
        yield* dropBranch(core, branch)
        return [
          `Dropped ${branch.name}: its changes, versions and checkout are gone.`,
          null,
        ] as const
      default:
        return yield* refused("action", `files has no action ${input.action}.`)
    }
  })

export const runFiles = (core: Core, session: Session, input: FilesInput) =>
  Effect.gen(function* () {
    const resolved = yield* resolveSession(core, session)
    if (
      input.action === "read" ||
      input.action === "list" ||
      input.action === "search"
    ) {
      const view = {
        repository: resolved.repository,
        branch: resolved.branch,
        args: input,
      }
      const text =
        input.action === "read"
          ? yield* readAction(core, view)
          : input.action === "list"
            ? yield* listAction(core, view)
            : yield* searchAction(core, view)
      return [text, resolved.branch] as const
    }
    return yield* core.locked(
      resolved.repository.id,
      resolveSession(core, session).pipe(
        Effect.flatMap((fresh) => changing(core, session, fresh, input)),
      ),
    )
  }).pipe(
    Effect.map(
      ([text, branch, conflict]): FilesAnswer => ({
        text,
        conflict: conflict === true,
        isError: false,
        branchId: branch?.id ?? null,
        branchName: branch?.name ?? null,
      }),
    ),
  )
