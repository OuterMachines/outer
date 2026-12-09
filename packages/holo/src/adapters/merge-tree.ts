import { CommandFailed } from "#holo/command"
import { custodyGit, custodyGitExit, hashBlob } from "#holo/git"
import { mergeRowBytes, ROW_MERGE_BYTES_MAX } from "#holo/row-merge"
import { Effect, FileSystem, Option, Path } from "effect"

export type TreeMerge = {
  readonly tree: string
  readonly clean: boolean
  readonly conflicted: ReadonlyArray<string>
}

export const mergeCommits = (
  custody: string,
  input: {
    readonly start?: string | undefined
    readonly ours: string
    readonly theirs: string
  },
) =>
  custodyGitExit(custody, {
    args: [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "-z",
      ...(input.start === undefined ? [] : [`--merge-base=${input.start}`]),
      input.ours,
      input.theirs,
    ],
  }).pipe(
    Effect.flatMap((output) => {
      if (output.exitCode !== 0 && output.exitCode !== 1)
        return Effect.fail(
          new CommandFailed({
            message: `git merge-tree failed (${String(output.exitCode)}): ${output.stderr.trim()}`,
            command: ["git", "merge-tree"],
            exitCode: output.exitCode,
            stderr: output.stderr,
            stdout: "",
          }),
        )
      const [tree = "", ...fields] = new TextDecoder()
        .decode(output.stdout)
        .replace(/\n$/u, "")
        .split("\0")
      const end = fields.indexOf("")
      return Effect.succeed({
        tree,
        clean: output.exitCode === 0,
        conflicted: [...new Set(fields.slice(0, Math.max(0, end)))],
      } satisfies TreeMerge)
    }),
  )

export type RowMerged = { readonly path: string; readonly blob: string }

export const mergeRows = (
  custody: string,
  input: {
    readonly path: string
    readonly start: string
    readonly ours: string
    readonly theirs: string
  },
) =>
  Effect.gen(function* () {
    const blob = (revision: string) =>
      custodyGitExit(custody, {
        args: ["cat-file", "blob", `${revision}:${input.path}`],
        maxOutputBytes: ROW_MERGE_BYTES_MAX,
      }).pipe(
        Effect.map((output) =>
          output.exitCode === 0 ? Option.some(output.stdout) : Option.none(),
        ),
      )
    const [base, ours, theirs] = yield* Effect.all([
      blob(input.start),
      blob(input.ours),
      blob(input.theirs),
    ])
    if (Option.isNone(ours) || Option.isNone(theirs)) return []
    const merged = mergeRowBytes({
      path: input.path,
      base: Option.getOrNull(base),
      ours: ours.value,
      theirs: theirs.value,
    })
    if (merged.kind !== "merged") return []
    return [{ path: input.path, blob: yield* hashBlob(custody, merged.bytes) }]
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<RowMerged> => []))

export type Resolution = {
  readonly path: string
  readonly take: "proposal" | "canonical"
}

const sideEntries = (
  custody: string,
  revision: string,
  paths: ReadonlyArray<string>,
) =>
  paths.length === 0
    ? Effect.succeed(new Map<string, string>())
    : custodyGit(custody, {
        args: [
          "--literal-pathspecs",
          "ls-tree",
          "-r",
          "-z",
          "--full-tree",
          revision,
          "--",
          ...paths,
        ],
      }).pipe(
        Effect.map(
          (output) =>
            new Map(
              output
                .split("\0")
                .filter(Boolean)
                .map((line) => {
                  const tab = line.indexOf("\t")
                  const [mode, , object] = line.slice(0, tab).split(" ")
                  return [line.slice(tab + 1), `${mode} ${object}`]
                }),
            ),
        ),
      )

export const resolvedTree = (
  custody: string,
  input: {
    readonly scratch: string
    readonly mergedTree: string
    readonly resolutions: ReadonlyArray<Resolution>
    readonly proposal: string
    readonly canonical: string
    readonly combined: ReadonlyArray<RowMerged>
  },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        directory: input.scratch,
        prefix: "integration-",
      })
      const env = { GIT_INDEX_FILE: path.join(directory, "index") }
      yield* custodyGit(custody, { env, args: ["read-tree", input.mergedTree] })
      const taken = (side: Resolution["take"]) =>
        input.resolutions
          .filter((resolution) => resolution.take === side)
          .map((resolution) => resolution.path)
      const proposalEntries = yield* sideEntries(custody, input.proposal, [
        ...taken("proposal"),
        ...input.combined.map((combined) => combined.path),
      ])
      const canonicalEntries = yield* sideEntries(
        custody,
        input.canonical,
        taken("canonical"),
      )
      const records = input.resolutions.map((resolution) => {
        const entry = (
          resolution.take === "proposal" ? proposalEntries : canonicalEntries
        ).get(resolution.path)
        return `${entry ?? `0 ${"0".repeat(40)}`}\t${resolution.path}\0`
      })
      for (const combined of input.combined) {
        const mode =
          proposalEntries.get(combined.path)?.split(" ")[0] ?? "100644"
        records.push(`${mode} ${combined.blob}\t${combined.path}\0`)
      }
      yield* custodyGit(custody, {
        env,
        args: ["update-index", "-z", "--index-info"],
        stdin: records.join(""),
      })
      return yield* custodyGit(custody, { env, args: ["write-tree"] })
    }),
  )
