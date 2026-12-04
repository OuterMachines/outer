import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import { taskCopyEntry } from "#services/sandbox/task-copy-entry"
import { Data, Effect } from "effect"

export class CommitFilesRefused extends Data.TaggedError("CommitFilesRefused")<{
  readonly message: string
}> {}

export function commitFilesRefused(message: string) {
  return new CommitFilesRefused({ message })
}

const IGNORED_BY_A_MAC_DISK = /[‌-‏‪-‮⁪-⁯﻿]/gu

const VERSION_CONTROL_FOLDERS: ReadonlySet<string> = new Set([
  ".git",
  "git~1",
  ".jj",
])

function namesVersionControl(segment: string) {
  return VERSION_CONTROL_FOLDERS.has(
    segment
      .replace(IGNORED_BY_A_MAC_DISK, "")
      .toLowerCase()
      .replace(/:.*$/su, "")
      .replace(/[ .]+$/u, ""),
  )
}

function underAccountCopy(path: string) {
  const folded = path.replace(IGNORED_BY_A_MAC_DISK, "").toLowerCase()
  return (
    folded === ACCOUNT_COPY_DIRECTORY ||
    folded.startsWith(`${ACCOUNT_COPY_DIRECTORY}/`)
  )
}

function ancestorsOf(path: string) {
  return path
    .split("/")
    .slice(0, -1)
    .map((_, index, segments) => segments.slice(0, index + 1).join("/"))
}

export function commitPathRefusal(
  path: string,
  versionControl: "anywhere" | "at_the_root",
) {
  const segments = path.split("/")
  if (
    path.includes("\0") ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  )
    return `${path} is not a path inside the Folder, so it is not committed.`
  if (
    (versionControl === "anywhere" ? segments : segments.slice(0, 1)).some(
      namesVersionControl,
    )
  )
    return `${path} is version control's own data, which is never part of a commit.`
  return underAccountCopy(path)
    ? `${path} is inside the Task's copy of the person's account files, which never lands in a Folder.`
    : undefined
}

export function checkedCommitFiles(input: {
  readonly changes: string
  readonly written: ReadonlyArray<{
    readonly path: string
    readonly executable: boolean
  }>
  readonly removed: ReadonlyArray<string>
  readonly versionControl: "anywhere" | "at_the_root"
}) {
  return Effect.gen(function* () {
    const written = new Set(input.written.map((file) => file.path))
    for (const path of [...written, ...input.removed]) {
      const refusal = commitPathRefusal(path, input.versionControl)
      if (refusal !== undefined) return yield* commitFilesRefused(refusal)
    }
    if (written.size !== input.written.length)
      return yield* commitFilesRefused(
        "A file to commit is named twice, so nothing is committed.",
      )
    for (const path of written) {
      const inside = ancestorsOf(path).find((ancestor) => written.has(ancestor))
      if (inside !== undefined)
        return yield* commitFilesRefused(
          `${inside} is both a file and a folder holding ${path}, so nothing is committed.`,
        )
    }
    yield* Effect.forEach(
      written,
      (path) =>
        taskCopyEntry({ root: input.changes, relative: path }).pipe(
          Effect.mapError((cause) => commitFilesRefused(cause.message)),
          Effect.flatMap((entry) =>
            entry.state === "file"
              ? Effect.void
              : Effect.fail(
                  commitFilesRefused(
                    `${path} is not a plain file among the files to commit, so nothing is committed.`,
                  ),
                ),
          ),
        ),
      { discard: true },
    )
    return {
      written: input.written,
      removed: [...new Set(input.removed)].filter((path) => !written.has(path)),
    }
  })
}
