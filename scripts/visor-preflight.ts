import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Path } from "effect"
import { parseArgs } from "node:util"
import { capture, run, succeeded } from "#outer-local-release-build"
import { updatePublicMirror, VISOR_MIRROR_SOURCE } from "#outer-public-mirror"
import { readVisorRepository } from "#outer-release-repository"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: bun run visor:preflight [-- --ref <revision> | --working-tree] [--to <empty folder>] [--snapshot-only] [--scenarios]"

const SCENARIO_ENVIRONMENT_NAMES = [
  "VISOR_SCENARIO_ROOT",
  "VISOR_SCENARIO_BIN",
  "VISOR_SCENARIO_IMAGE_INPUTS",
] as const

const workingTreeCommit = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* fs.makeTempDirectoryScoped({
      prefix: "visor-preflight-index-",
    })
    const git = (args: ReadonlyArray<string>) =>
      capture("git", args, {
        cwd: repoRoot,
        purpose: "release_publisher",
        launchDeclaration: { GIT_INDEX_FILE: path.join(folder, "index") },
      }).pipe(
        Effect.flatMap((result) =>
          succeeded(result)
            ? Effect.succeed(result.stdout.trim())
            : Effect.fail(
                new Error(
                  `git ${args.join(" ")} failed: ${result.stderr.trim()}`,
                ),
              ),
        ),
      )
    yield* git(["read-tree", "HEAD"])
    yield* git(["add", "--all"])
    const tree = yield* git(["write-tree"])
    return yield* git([
      "commit-tree",
      tree,
      "-p",
      "HEAD",
      "-m",
      "visor preflight of the working tree",
    ])
  })

const snapshotFolder = (to: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (to === undefined)
      return yield* fs.makeTempDirectoryScoped({ prefix: "visor-preflight-" })
    const folder = path.resolve(to)
    if (
      (yield* fs.exists(folder)) &&
      (yield* fs.readDirectory(folder)).length > 0
    )
      return yield* Effect.fail(new Error(`${folder} is not empty`))
    yield* fs.makeDirectory(folder, { recursive: true })
    return folder
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const parsed = yield* Effect.try({
    try: () =>
      parseArgs({
        args: process.argv.slice(2).filter((argument) => argument !== "--"),
        options: {
          ref: { type: "string" },
          "working-tree": { type: "boolean" },
          to: { type: "string" },
          scenarios: { type: "boolean" },
          "snapshot-only": { type: "boolean" },
        },
      }),
    catch: (cause) =>
      new Error(
        `${cause instanceof Error ? cause.message : String(cause)}\n${USAGE}`,
      ),
  })
  const workingTree = parsed.values["working-tree"] === true
  if (
    (workingTree && parsed.values.ref !== undefined) ||
    (parsed.values["snapshot-only"] === true && parsed.values.to === undefined)
  )
    return yield* Effect.fail(new Error(USAGE))
  const sourceCommit = workingTree
    ? yield* workingTreeCommit(repoRoot)
    : (parsed.values.ref ?? "HEAD")
  const folder = yield* snapshotFolder(parsed.values.to)
  const repository = readVisorRepository(repoRoot)
  const snapshot = yield* updatePublicMirror({
    repoRoot,
    sourceCommit,
    destination: undefined,
    title: "Preflight",
    push: false,
    source: VISOR_MIRROR_SOURCE,
    writeTo: folder,
  })
  yield* Effect.log(
    `${workingTree ? "The working tree" : sourceCommit}: ${snapshot.included.length} files of ${repository.fullName}'s snapshot are in ${folder} (tree ${snapshot.tree}).`,
  )
  const inSnapshot = (
    title: string,
    command: string,
    args: ReadonlyArray<string>,
    launchDeclaration?: Readonly<Record<string, string>>,
  ) =>
    run(title, command, args, {
      cwd: folder,
      purpose: "artifact_builder",
      ...(launchDeclaration === undefined ? {} : { launchDeclaration }),
    })
  if (parsed.values["snapshot-only"] === true)
    return yield* Effect.log(
      `Copy ${folder} to the host that runs the preflight and run bun install, then bun run preflight${parsed.values.scenarios === true ? " -- --scenarios" : ""}, in it.`,
    )
  yield* inSnapshot("Installing the snapshot's dependencies from npm", "bun", [
    "install",
  ])
  yield* inSnapshot(
    "Checking, typechecking and building the snapshot",
    "bun",
    [
      "run",
      "preflight",
      ...(parsed.values.scenarios === true ? ["--scenarios"] : []),
    ],
    Object.fromEntries(
      SCENARIO_ENVIRONMENT_NAMES.flatMap((name) => {
        const value = process.env[name]
        return value === undefined ? [] : [[name, value] as const]
      }),
    ),
  )
  return yield* Effect.log(
    `The snapshot of ${repository.fullName} builds on its own${parsed.values.scenarios === true ? "" : "; pass --scenarios to run its scenarios too"}.`,
  )
})

BunRuntime.runMain(
  program.pipe(Effect.scoped, Effect.provide(BunServices.layer)),
)
