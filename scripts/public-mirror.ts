import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Path } from "effect"
import { parseArgs } from "node:util"
import {
  CRYO_MIRROR_SOURCE,
  FLAUXDE_MIRROR_SOURCE,
  HOLO_MIRROR_SOURCE,
  MIRROR_BETA_BRANCH,
  OUTER_MIRROR_SOURCE,
  PLUGINS_MIRROR_SOURCE,
  publicMirrorDestination,
  TERMINALS_MIRROR_SOURCE,
  updatePublicMirror,
  VISOR_MIRROR_SOURCE,
  VOLUME_MIRROR_SOURCE,
} from "#outer-public-mirror"
import {
  readCryoRepository,
  readFlauxdeRepository,
  readHoloRepository,
  readPluginRepository,
  readReleaseRepository,
  readTerminalsRepository,
  readVisorRepository,
  readVolumeRepository,
} from "#outer-release-repository"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: bun run mirror:preview [-- --plugins | --flauxde | --terminals | --holo | --cryo | --visor | --volume] [--list] [--ref <revision>] [--compare] [--to <empty folder>]"

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const parsed = yield* Effect.try({
    try: () =>
      parseArgs({
        args: process.argv.slice(2).filter((argument) => argument !== "--"),
        options: {
          list: { type: "boolean" },
          compare: { type: "boolean" },
          ref: { type: "string" },
          plugins: { type: "boolean" },
          flauxde: { type: "boolean" },
          terminals: { type: "boolean" },
          holo: { type: "boolean" },
          cryo: { type: "boolean" },
          visor: { type: "boolean" },
          volume: { type: "boolean" },
          to: { type: "string" },
        },
      }),
    catch: (cause) =>
      new Error(
        `${cause instanceof Error ? cause.message : String(cause)}\n${USAGE}`,
      ),
  })
  const ref = parsed.values.ref ?? "HEAD"
  const writeTo = parsed.values.to
  if (
    writeTo !== undefined &&
    (yield* fs.exists(writeTo)) &&
    (yield* fs.readDirectory(writeTo)).length > 0
  )
    yield* Effect.fail(new Error(`${writeTo} is not empty`))
  const plugins = parsed.values.plugins === true
  const flauxde = parsed.values.flauxde === true
  const terminals = parsed.values.terminals === true
  const holo = parsed.values.holo === true
  const cryo = parsed.values.cryo === true
  const visor = parsed.values.visor === true
  const volume = parsed.values.volume === true
  const compare = parsed.values.compare === true
  if (
    [plugins, flauxde, terminals, holo, cryo, visor, volume].filter(Boolean)
      .length > 1
  )
    yield* Effect.fail(new Error(USAGE))
  const source = volume
    ? VOLUME_MIRROR_SOURCE
    : visor
      ? VISOR_MIRROR_SOURCE
      : cryo
        ? CRYO_MIRROR_SOURCE
        : flauxde
          ? FLAUXDE_MIRROR_SOURCE
          : terminals
            ? TERMINALS_MIRROR_SOURCE
            : holo
              ? HOLO_MIRROR_SOURCE
              : plugins
                ? PLUGINS_MIRROR_SOURCE
                : OUTER_MIRROR_SOURCE
  const repository = volume
    ? readVolumeRepository(repoRoot)
    : visor
      ? readVisorRepository(repoRoot)
      : cryo
        ? readCryoRepository(repoRoot)
        : flauxde
          ? readFlauxdeRepository(repoRoot)
          : terminals
            ? readTerminalsRepository(repoRoot)
            : holo
              ? readHoloRepository(repoRoot)
              : plugins
                ? readPluginRepository(repoRoot)
                : readReleaseRepository(repoRoot)
  const destination = compare ? publicMirrorDestination(repository) : undefined
  const snapshot = yield* updatePublicMirror({
    repoRoot,
    sourceCommit: ref,
    destination,
    title: "Preview",
    push: false,
    source,
    writeTo,
  })
  if (parsed.values.list === true) {
    for (const name of snapshot.included) console.log(`include ${name}`)
    for (const name of snapshot.rewritten) console.log(`rewrite ${name}`)
    for (const name of snapshot.excluded) console.log(`exclude ${name}`)
  }
  console.log(
    `${ref}: ${snapshot.included.length} files go public in ${repository.fullName}, ${snapshot.excluded.length} are left out by ${source.ignoreFile} (tree ${snapshot.tree}).`,
  )
  if (writeTo !== undefined)
    console.log(`The snapshot is written to ${path.resolve(writeTo)}.`)
  if (destination !== undefined)
    console.log(
      snapshot.changed === false
        ? `${repository.fullName} ${MIRROR_BETA_BRANCH} already holds this snapshot (${snapshot.commit}).`
        : `The next beta would add a snapshot to ${repository.fullName} ${MIRROR_BETA_BRANCH}.`,
    )
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
