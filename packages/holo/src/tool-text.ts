import type { Core } from "#holo/core/core"
import type { MergeResult } from "#holo/core/merging"
import type { Fetched, Pulled } from "#holo/core/pulling"
import type { Restored, SaveAnswer } from "#holo/core/versions"
import type { Branch, Saved } from "#holo/store/store"
import { Effect, FileSystem, Path } from "effect"

const DIFF_LINES_SHOWN = 300

const short = (sha: string) => sha.slice(0, 12)

const listed = (paths: ReadonlyArray<string>) =>
  paths.length <= 60
    ? paths.join("\n")
    : `${paths.slice(0, 60).join("\n")}\n(and ${String(paths.length - 60)} more)`

const NAMES_SHOWN = 5

export const fewNames = (names: ReadonlyArray<string>) =>
  names.length <= NAMES_SHOWN
    ? names.join(", ")
    : `${names.slice(0, NAMES_SHOWN).join(", ")} and ${String(names.length - NAMES_SHOWN)} more`

const clashLines = (
  paths: ReadonlyArray<{ readonly path: string; readonly reason: string }>,
) => paths.map((clash) => `${clash.path}: ${clash.reason}`).join("\n")

export const mergeText = (core: Core, branch: Branch, result: MergeResult) =>
  Effect.gen(function* () {
    if (result.kind === "nothing")
      return `${branch.name} has nothing to merge onto ${result.onto}.`
    if (result.kind === "merged")
      return `Merged ${branch.name} onto ${result.onto}: commit ${result.commit}, ${String(result.paths.length)} files. ${result.said}\n${listed(result.paths)}`
    if (result.kind === "conflict")
      return result.person
        ? `Nothing landed: uncommitted edits in ${result.onto} clash with ${branch.name}'s changes.\n${clashLines(result.paths)}\nCommit or set those edits aside and merge again, or leave those files out with paths.`
        : `Nothing landed: these files changed both on ${branch.name} and on ${result.onto}, and the changes clash.\n${clashLines(result.paths)}\nSettle each with resolve ("branch" keeps ${branch.name}'s file, "folder" keeps the other side's), or pull, fix them on the branch, and merge again.`
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const lines = result.diff.split("\n")
    const folder = path.join(core.places.runs, branch.id)
    yield* fileSystem
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.orDie)
    const file = path.join(folder, "merge-preview.diff")
    yield* fileSystem.writeFileString(file, result.diff).pipe(Effect.orDie)
    const shown =
      lines.length > DIFF_LINES_SHOWN
        ? `${lines.slice(0, DIFF_LINES_SHOWN).join("\n")}\n(${String(lines.length - DIFF_LINES_SHOWN)} more lines in ${file})`
        : result.diff
    return `Merging ${branch.name} now would land ${String(result.paths.length)} files onto ${result.onto} cleanly; nothing landed.\n${listed(result.paths)}\n\n${shown}`
  })

export const pulledText = (branch: Branch, pulled: Pulled) => {
  if (pulled.kind === "current")
    return `${branch.name} already starts from the latest state (${short(pulled.at.commit)}).`
  if (pulled.kind === "conflict")
    return `Nothing changed: these files changed both on ${branch.name} and since it started, and the changes clash.\n${clashLines(pulled.paths)}\nPull again with resolve naming every one ("branch" keeps yours, "folder" takes theirs).`
  return `${branch.name} now starts from ${short(pulled.to.commit)}, with its changes laid over it${pulled.paths.length === 0 ? "" : `; ${String(pulled.paths.length)} files changed under it`}.`
}

export const fetchedText = (from: string, fetched: Fetched) => {
  if (fetched.kind === "nothing")
    return `${from} has nothing your branch does not already hold.`
  if (fetched.kind === "conflict")
    return `Nothing changed: ${from}'s changes clash with yours.\n${clashLines(fetched.paths)}\nFetch again with resolve naming every one.`
  return `Brought ${String(fetched.paths.length)} files from ${from} into your branch:\n${listed(fetched.paths)}`
}

const versionName = (saved: Saved) => `v${String(saved.number)}`

export const savedText = (answer: SaveAnswer) =>
  answer.kind === "saved"
    ? `Saved ${answer.state.branch.name} as ${versionName(answer.saved)}, ${String(answer.saved.changed.length)} changed files.`
    : answer.last === null
      ? `${answer.state.branch.name} has no changes to save.`
      : `${answer.state.branch.name} has not changed since ${versionName(answer.last)}.`

export const restoredText = (branch: Branch, restored: Restored) => {
  const to = restored.to === "base" ? "its base" : `v${String(restored.to)}`
  const undo =
    restored.before.kind === "saved"
      ? restored.before.saved
      : restored.before.last
  const undoText =
    undo === null
      ? ""
      : ` What it held before is ${versionName(undo)}: restore to ${versionName(undo)} undoes this.`
  return `${branch.name} went back to ${to}, ${String(restored.paths.length)} paths.${undoText}`
}

export const versionsText = (branch: Branch, rows: ReadonlyArray<Saved>) =>
  rows.length === 0
    ? `${branch.name} has no versions yet.`
    : [
        `${branch.name}'s versions:`,
        ...rows.map(
          (row) =>
            `${versionName(row)}  ${row.reason.padEnd(9, " ")} ${row.createdAt.slice(0, 19).replace("T", " ")}  ${String(row.changed.length)} files${row.note === null ? "" : `  ${row.note}`}`,
        ),
      ].join("\n")
