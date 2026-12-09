import type { Core } from "#holo/core/core"
import { refused } from "#holo/core/rules"
import { listFiles, readPath, searchFiles, type Shows } from "#holo/core/view"
import type { FilesInput } from "#holo/tool-schema"
import type { Branch, Repository } from "#holo/store/store"
import { Effect } from "effect"

const READ_LINES_MAX = 2000
const LIST_MAX = 2000

const showsWords = {
  working_copy: "from your checkout",
  folder_with_changes: "the repository now, with your branch's changes",
  folder: "the repository as it is now",
} satisfies Record<Shows, string>

const globMatcher = (glob: string | undefined) => {
  if (glob === undefined || glob === "") return () => true
  const pattern = glob.startsWith("/")
    ? glob.slice(1)
    : glob.includes("/")
      ? glob
      : `**/${glob}`
  const matcher = new Bun.Glob(pattern)
  return (path: string) => matcher.match(path)
}

const looksBinary = (bytes: Uint8Array) => bytes.subarray(0, 8000).includes(0)

export const readAction = (
  core: Core,
  input: {
    readonly repository: Repository
    readonly branch: Branch | null
    readonly args: FilesInput
  },
) =>
  Effect.gen(function* () {
    const path = input.args.path ?? ""
    const shown = yield* readPath(core, {
      repository: input.repository,
      branch: input.branch,
      path,
      origin: input.args.origin === true,
    })
    if (shown.kind === "missing")
      return yield* refused(
        "missing",
        `${path === "" ? "The repository" : path} does not exist (${showsWords[shown.shows]}).`,
      )
    if (shown.kind === "folder")
      return [
        `${path === "" ? "/" : `${path}/`} (${showsWords[shown.shows]}):`,
        ...shown.entries,
      ].join("\n")
    if (looksBinary(shown.bytes))
      return `${path} is a binary file of ${String(shown.bytes.length)} bytes (${showsWords[shown.shows]}).`
    const lines = new TextDecoder().decode(shown.bytes).split("\n")
    if (lines.at(-1) === "") lines.pop()
    const offset = Math.max(1, input.args.offset ?? 1)
    const limit = Math.min(
      READ_LINES_MAX,
      Math.max(1, input.args.limit ?? READ_LINES_MAX),
    )
    const picked = lines.slice(offset - 1, offset - 1 + limit)
    const width = String(offset + picked.length).length
    const body = picked
      .map((line, at) => `${String(offset + at).padStart(width, " ")}\t${line}`)
      .join("\n")
    const rest =
      offset - 1 + picked.length < lines.length
        ? `\n(${String(lines.length - (offset - 1 + picked.length))} more lines: read again with offset ${String(offset + picked.length)}.)`
        : ""
    return `${path}, ${showsWords[shown.shows]}, ${String(lines.length)} lines:\n${body}${rest}`
  })

export const listAction = (
  core: Core,
  input: {
    readonly repository: Repository
    readonly branch: Branch | null
    readonly args: FilesInput
  },
) =>
  Effect.gen(function* () {
    const listed = yield* listFiles(core, {
      repository: input.repository,
      branch: input.branch,
      path: input.args.path ?? "",
      origin: input.args.origin === true,
    })
    const matches = globMatcher(input.args.glob)
    const files = listed.files.filter(matches)
    if (files.length === 0) return "No files match."
    const shown = files.slice(0, LIST_MAX)
    const more =
      files.length > shown.length
        ? `\n(${String(files.length - shown.length)} more: name a path or a glob to narrow it.)`
        : ""
    return `${shown.join("\n")}${more}`
  })

export const searchAction = (
  core: Core,
  input: {
    readonly repository: Repository
    readonly branch: Branch | null
    readonly args: FilesInput
  },
) =>
  Effect.gen(function* () {
    const pattern = input.args.pattern
    if (pattern === undefined || pattern === "")
      return yield* refused(
        "pattern",
        "search takes pattern, a regular expression.",
      )
    const found = yield* searchFiles(core, {
      repository: input.repository,
      branch: input.branch,
      path: input.args.path ?? "",
      pattern,
      origin: input.args.origin === true,
    })
    if (found.invalid)
      return yield* refused(
        "pattern",
        `${pattern} is not a regular expression holo can read.`,
      )
    const matches = globMatcher(input.args.glob)
    const lines = found.matches
      .filter((match) => matches(match.path))
      .map((match) => `${match.path}:${String(match.line)}: ${match.text}`)
    if (lines.length === 0) return "Nothing matches."
    return lines.length >= 200
      ? `${lines.join("\n")}\n(Stopped at 200 matches.)`
      : lines.join("\n")
  })
