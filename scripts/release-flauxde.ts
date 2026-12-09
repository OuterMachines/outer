import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Path } from "effect"
import { parseArgs } from "node:util"
import { capture, confirm } from "#outer-local-release-build"
import {
  FLAUXDE_MIRROR_SOURCE,
  makeStableBranchDefault,
  promotePublicMirror,
  publicMirrorDestination,
  trialMirrorDestination,
  updatePublicMirror,
} from "#outer-public-mirror"
import { readFlauxdeRepository } from "#outer-release-repository"
import {
  FLAUXDE_PACKAGING,
  FLAUXDE_RELEASE_INPUTS,
} from "#outer-standalone-tools"
import {
  chooseToolTargets,
  compileTool,
  describeTarball,
  packTool,
  readToolManifest,
  writeJson,
} from "#outer-tool-packages"
import {
  npmHolds,
  npmStagingCheck,
  publishToNpm,
  registryArguments,
  tagRelease,
  uncommittedInputs,
} from "#outer-tool-publication"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: bun run release:flauxde -- --to <empty folder> [--targets darwin-arm64,linux-x64] [--publish [--yes] [--registry <url>] [--mirror <bare repository>]]"

const options = Effect.gen(function* () {
  const parsed = yield* Effect.try({
    try: () =>
      parseArgs({
        args: process.argv.slice(2).filter((argument) => argument !== "--"),
        options: {
          to: { type: "string" },
          targets: { type: "string" },
          publish: { type: "boolean" },
          yes: { type: "boolean" },
          registry: { type: "string" },
          mirror: { type: "string" },
        },
      }),
    catch: (cause) =>
      new Error(
        `${cause instanceof Error ? cause.message : String(cause)}\n${USAGE}`,
      ),
  })
  const to = parsed.values.to
  if (to === undefined) return yield* Effect.fail(new Error(USAGE))
  const targets = yield* chooseToolTargets(
    FLAUXDE_PACKAGING.targets,
    parsed.values.targets,
  )
  const publish = parsed.values.publish === true
  const publishing = {
    yes: parsed.values.yes === true,
    registry: parsed.values.registry,
    mirror: parsed.values.mirror,
  }
  if (
    !publish &&
    (publishing.yes ||
      publishing.registry !== undefined ||
      publishing.mirror !== undefined)
  )
    return yield* Effect.fail(
      new Error(`--yes, --registry and --mirror go with --publish.\n${USAGE}`),
    )
  if (publish && parsed.values.targets !== undefined)
    return yield* Effect.fail(
      new Error(
        "--publish builds every target, since the main package names them all; leave --targets out.",
      ),
    )
  return { to, targets, publish, publishing }
})

type Publishing = {
  readonly yes: boolean
  readonly registry: string | undefined
  readonly mirror: string | undefined
}

type Publication = {
  readonly head: string
  readonly user: string
  readonly onNpm: ReadonlySet<string>
}

const releaser = (repoRoot: string) =>
  ({ cwd: repoRoot, purpose: "release_publisher" }) as const

const registryOf = (publishing: Publishing) =>
  publishing.registry === undefined ? {} : { registry: publishing.registry }

const preflight = (input: {
  readonly repoRoot: string
  readonly name: string
  readonly version: string
  readonly packageNames: ReadonlyArray<string>
  readonly publishing: Publishing
}) =>
  Effect.gen(function* () {
    const changed = yield* uncommittedInputs(
      input.repoRoot,
      FLAUXDE_RELEASE_INPUTS,
    )
    if (changed !== "")
      return yield* Effect.fail(
        new Error(
          `Commit these first, since the repository snapshot is made from HEAD:\n${changed}`,
        ),
      )
    const head = (yield* capture(
      "git",
      ["rev-parse", "HEAD"],
      releaser(input.repoRoot),
    )).stdout.trim()
    const user = yield* capture(
      "npm",
      ["whoami", ...registryArguments(input.publishing.registry)],
      releaser(input.repoRoot),
    )
    if (user.status !== 0)
      return yield* Effect.fail(
        new Error("npm has no login here: run npm login, then publish again."),
      )
    if (input.publishing.registry === undefined) {
      const staging = yield* npmStagingCheck(input.repoRoot)
      if (staging.issue !== undefined)
        return yield* Effect.fail(
          new Error(`${staging.detail}. ${staging.issue}`),
        )
    }
    const published = new Set<string>()
    for (const name of input.packageNames)
      if (
        yield* npmHolds({
          repoRoot: input.repoRoot,
          name,
          version: input.version,
          ...registryOf(input.publishing),
        })
      )
        published.add(name)
    if (published.has(input.name))
      return yield* Effect.fail(
        new Error(
          `${input.name} ${input.version} is already on npm; raise the version in packages/flauxde/package.json.`,
        ),
      )
    return {
      head,
      user: user.stdout.trim(),
      onNpm: published,
    } satisfies Publication
  })

const destinationOf = (repoRoot: string, publishing: Publishing) =>
  publishing.mirror ?? publicMirrorDestination(readFlauxdeRepository(repoRoot))

const askToPublish = (input: {
  readonly repoRoot: string
  readonly version: string
  readonly publication: Publication
  readonly publishing: Publishing
  readonly packageNames: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const { publication, publishing } = input
    const summary = [
      `flauxde ${input.version}, from ${publication.head.slice(0, 10)}, built and then published:`,
      `  ${destinationOf(input.repoRoot, publishing)}: the snapshot to beta and main, tagged v${input.version}`,
      `  ${publishing.registry ?? "the npm registry, staged for you to approve together on npmjs.com with one 2FA challenge"}, as ${publication.user}: ${input.packageNames
        .filter((name) => !publication.onNpm.has(name))
        .join(", ")}`,
      ...[...publication.onNpm].map((name) => `  already on npm: ${name}`),
    ].join("\n")
    if (publishing.yes) yield* Effect.log(summary)
    else yield* confirm(summary)
  })

const publishRelease = (input: {
  readonly repoRoot: string
  readonly name: string
  readonly version: string
  readonly publication: Publication
  readonly publishing: Publishing
  readonly packages: ReadonlyArray<{
    readonly name: string
    readonly tarball: string
  }>
}) =>
  Effect.gen(function* () {
    const { repoRoot, version, publication, publishing } = input
    const destination = destinationOf(repoRoot, publishing)
    const tag = `v${version}`
    const registry = publishing.registry ?? "the npm registry"
    const snapshot = yield* updatePublicMirror({
      repoRoot,
      sourceCommit: publication.head,
      destination,
      title: `flauxde ${version}`,
      push: true,
      source: FLAUXDE_MIRROR_SOURCE,
    })
    const commit = snapshot.commit
    if (commit === undefined)
      return yield* Effect.fail(
        new Error(`The snapshot was not pushed to ${destination}.`),
      )
    yield* promotePublicMirror({ repoRoot, destination, commit, push: true })
    if (publishing.mirror === undefined)
      yield* makeStableBranchDefault({
        repoRoot,
        repository: readFlauxdeRepository(repoRoot).fullName,
      })
    const tagged = yield* tagRelease({ repoRoot, destination, commit, tag })
    yield* Effect.log(
      `${destination}: beta and main at ${commit.slice(0, 10)}, ${tagged ? "tagged" : "already tagged"} ${tag}.`,
    )
    yield* publishToNpm({
      repoRoot,
      name: input.name,
      version,
      packages: input.packages,
      ...registryOf(publishing),
      rerun:
        "the same release:flauxde --publish command, into an empty --to folder",
    })
    yield* Effect.log(
      `${input.name} ${version} is on ${registry}. The snapshot is on ${destination}.`,
    )
    return { commit, tag }
  })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const { to: named, targets, publish, publishing: asked } = yield* options
  const publishing = {
    ...asked,
    mirror:
      asked.mirror === undefined
        ? undefined
        : yield* trialMirrorDestination({
            repoRoot,
            destination: asked.mirror,
          }),
  }
  const to = path.resolve(named)
  if ((yield* fs.exists(to)) && (yield* fs.readDirectory(to)).length > 0)
    yield* Effect.fail(new Error(`${to} is not empty`))
  const manifest = yield* readToolManifest(FLAUXDE_PACKAGING)
  const packageNames = [
    ...targets.map((target) => `${manifest.name}-${target}`),
    manifest.name,
  ]
  const publication = publish
    ? yield* preflight({
        repoRoot,
        name: manifest.name,
        version: manifest.version,
        packageNames,
        publishing,
      })
    : undefined
  if (publication !== undefined)
    yield* askToPublish({
      repoRoot,
      version: manifest.version,
      publication,
      publishing,
      packageNames,
    })
  const stage = yield* fs.makeTempDirectoryScoped({
    prefix: "flauxde-release-",
  })
  const packed = path.join(to, "npm")
  const binaries = yield* compileTool(
    FLAUXDE_PACKAGING,
    targets,
    path.join(stage, "bin"),
  )
  const { tarballs } = yield* packTool(FLAUXDE_PACKAGING, {
    binaries,
    stage: path.join(stage, "packages"),
    packed,
  })
  yield* writeJson(path.join(to, `flauxde-${manifest.version}.json`), {
    name: manifest.name,
    version: manifest.version,
    tarballs,
  })
  for (const entry of tarballs) yield* Effect.log(describeTarball(entry))
  if (publication === undefined)
    return yield* Effect.log(
      `flauxde ${manifest.version} is packed in ${packed}; nothing was published.`,
    )
  return yield* publishRelease({
    repoRoot,
    name: manifest.name,
    version: manifest.version,
    publication,
    publishing,
    packages: tarballs.map((entry) => ({
      name: entry.package,
      tarball: path.join(packed, entry.file),
    })),
  })
})

BunRuntime.runMain(
  Effect.scoped(program).pipe(Effect.provide(BunServices.layer)),
)
