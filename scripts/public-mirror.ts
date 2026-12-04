import { BunRuntime } from "@effect/platform-bun"
import { Effect, Path } from "effect"
import {
  MIRROR_BETA_BRANCH,
  OUTER_MIRROR_SOURCE,
  PLUGINS_MIRROR_SOURCE,
  publicMirrorDestination,
  updatePublicMirror,
} from "#outer-public-mirror"
import {
  readPluginRepository,
  readReleaseRepository,
} from "#outer-release-repository"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: bun run mirror:preview [-- --plugins] [--list] [--ref <revision>] [--compare]"

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const args = process.argv.slice(2).filter((argument) => argument !== "--")
  const refIndex = args.indexOf("--ref")
  const named = refIndex === -1 ? "HEAD" : args[refIndex + 1]
  const known = new Set(["--list", "--compare", "--ref", "--plugins"])
  const ref = yield* named === undefined ||
  named.startsWith("--") ||
  args.some(
    (argument, index) =>
      argument.startsWith("--") &&
      !known.has(argument) &&
      index !== refIndex + 1,
  )
    ? Effect.fail(new Error(USAGE))
    : Effect.succeed(named)
  const plugins = args.includes("--plugins")
  const source = plugins ? PLUGINS_MIRROR_SOURCE : OUTER_MIRROR_SOURCE
  const repository = plugins
    ? readPluginRepository(repoRoot)
    : readReleaseRepository(repoRoot)
  const destination = args.includes("--compare")
    ? publicMirrorDestination(repository)
    : undefined
  const snapshot = yield* updatePublicMirror({
    repoRoot,
    sourceCommit: ref,
    destination,
    title: "Preview",
    push: false,
    source,
  })
  if (args.includes("--list")) {
    for (const name of snapshot.included) console.log(`include ${name}`)
    for (const name of snapshot.excluded) console.log(`exclude ${name}`)
  }
  console.log(
    `${ref}: ${snapshot.included.length} files go public in ${repository.fullName}, ${snapshot.excluded.length} are left out by ${source.ignoreFile} (tree ${snapshot.tree}).`,
  )
  if (destination !== undefined)
    console.log(
      snapshot.changed === false
        ? `${repository.fullName} ${MIRROR_BETA_BRANCH} already holds this snapshot (${snapshot.commit}).`
        : `The next beta would add a snapshot to ${repository.fullName} ${MIRROR_BETA_BRANCH}.`,
    )
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
