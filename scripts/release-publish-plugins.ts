import { BunRuntime } from "@effect/platform-bun"
import { createHash } from "node:crypto"
import os from "node:os"
import { Config, Duration, Effect, FileSystem, Path, Schema } from "effect"
import {
  PLUGIN_MARKETPLACE_FILE,
  RUNTIME_PACK_PROVISIONS_INDEX,
} from "#outer-hosted-marketplace"
import {
  capture,
  confirm,
  FIRECRACKER_FEED_MANIFEST,
  run,
  succeeded,
} from "#outer-local-release-build"
import {
  catalogImageNames,
  GITHUB_ASSET_REDIRECT_ORIGINS,
  mapPluginPublication,
  type PreviousPublication,
  promotedCatalog,
  publishedPluginsThatDoNotFit,
  VM_IMAGES_NOTICE,
} from "#outer-plugin-publication"
import {
  PLUGIN_BETA_TAG,
  pluginCatalogAddressAt,
  pluginChannelPath,
  readPluginRepository,
  releaseRepositoryAddress,
} from "#outer-release-repository"
import {
  makeStableBranchDefault,
  MIRROR_BETA_BRANCH,
  MIRROR_STABLE_BRANCH,
  PLUGINS_MIRROR_SOURCE,
  promotePublicMirror,
  publicMirrorDestination,
  updatePublicMirror,
} from "#outer-public-mirror"
import { releaseSourceLine } from "#outer-release-publication"
import {
  pluginWorkspaces,
  THIRD_PARTY_NOTICES_FILE_NAME,
  thirdPartyNoticesText,
} from "#outer-third-party-notices"
import * as BunServices from "@outer/utils/bun-services"

const USAGE = [
  "Usage: bun run release:publish:plugins -- beta [options]",
  "       bun run release:publish:plugins -- stable [--to <folder> [--base-url <url>]] [--staging <folder>] [--yes]",
  "  beta                build the plugins and VM runtime packs and publish them for beta apps",
  "  stable              promote the newest beta plugins to stable apps, building nothing",
  "  --to <folder>       write the publication into a folder laid out like the repository's releases instead of uploading",
  "  --base-url <url>    with --to: the address that folder is served at (default: the plugin repository)",
  "  --staging <folder>  where the plugins and VM packs are built (default: OUTER_PUBLIC_PLUGINS_ROOT or ~/.local/share/outer-public-plugins)",
  "  --no-vm             with beta: publish the plugins alone and keep the published VM runtime packs",
  "  --force-vm          with beta: rebuild every VM runtime pack and image",
  "  --exclude <id>      with beta: leave a plugin out of the marketplace (repeatable)",
  "  --resume <tag>      with beta: finish the publication <tag> whose upload stopped, building nothing and uploading only what it lacks",
  "  --yes               upload without asking",
].join("\n")

const VALUE_OPTIONS = new Set([
  "--to",
  "--base-url",
  "--staging",
  "--exclude",
  "--resume",
])
const UPLOAD_ATTEMPTS = 6
const PUBLICATION_TAG = /^plugins-\d{8}-\d{6}$/u
const FLAG_OPTIONS = new Set(["--no-vm", "--force-vm", "--yes"])
const PUBLIC_PLUGINS_FOLDER = "outer-public-plugins"
const FORWARDED_FLAGS = ["--no-vm", "--force-vm"] as const
const PUBLICATION_RECORD = "publication.json"
const PublicationRecord = Schema.fromJsonString(
  Schema.Struct({
    tag: Schema.String,
    sourceCommit: Schema.String,
    snapshot: Schema.optional(Schema.String),
  }),
)
const CHANNEL_DOCUMENTS = [
  PUBLICATION_RECORD,
  THIRD_PARTY_NOTICES_FILE_NAME,
  RUNTIME_PACK_PROVISIONS_INDEX,
  FIRECRACKER_FEED_MANIFEST,
  VM_IMAGES_NOTICE,
] as const

type Channel = "beta" | "stable"

type Options = {
  readonly channel: Channel
  readonly to: string | undefined
  readonly baseUrl: string | undefined
  readonly staging: string | undefined
  readonly resume: string | undefined
  readonly excluded: ReadonlyArray<string>
  readonly flags: ReadonlySet<string>
}

type ChannelPlace = {
  readonly channel: Channel
  readonly catalogAddress: string
  readonly folder: string | undefined
}

type PublishedFile = {
  readonly name: string
  readonly source: string
}

const parseOptions = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const values = new Map<string, string>()
    const excluded: Array<string> = []
    const flags = new Set<string>()
    let channel: Channel | undefined
    for (let index = 0; index < argv.length; index += 1) {
      const argument = argv[index]!
      if (argument === "--") continue
      if (VALUE_OPTIONS.has(argument)) {
        const value = argv[index + 1]?.trim()
        if (
          !value ||
          value.startsWith("--") ||
          (argument !== "--exclude" && values.has(argument))
        )
          return yield* Effect.fail(
            new Error(`${argument} takes one value.\n${USAGE}`),
          )
        if (argument === "--exclude") excluded.push(value)
        else values.set(argument, value)
        index += 1
        continue
      }
      if (FLAG_OPTIONS.has(argument)) {
        flags.add(argument)
        continue
      }
      if ((argument === "beta" || argument === "stable") && !channel) {
        channel = argument
        continue
      }
      return yield* Effect.fail(
        new Error(`Unknown argument ${argument}.\n${USAGE}`),
      )
    }
    if (channel === undefined)
      return yield* Effect.fail(
        new Error(`Name the channel to publish: beta or stable.\n${USAGE}`),
      )
    if (values.has("--base-url") && !values.has("--to"))
      return yield* Effect.fail(
        new Error(`--base-url names where a --to folder is served.\n${USAGE}`),
      )
    if (flags.has("--no-vm") && flags.has("--force-vm"))
      return yield* Effect.fail(
        new Error(`--no-vm and --force-vm contradict each other.\n${USAGE}`),
      )
    if (
      channel === "stable" &&
      (excluded.length > 0 || FORWARDED_FLAGS.some((flag) => flags.has(flag)))
    )
      return yield* Effect.fail(
        new Error(
          `--no-vm, --force-vm and --exclude shape a beta build; stable promotes what beta published.\n${USAGE}`,
        ),
      )
    const resume = values.get("--resume")
    if (
      resume !== undefined &&
      (channel !== "beta" ||
        values.has("--to") ||
        excluded.length > 0 ||
        flags.has("--force-vm"))
    )
      return yield* Effect.fail(
        new Error(
          `--resume finishes an upload to the plugin repository: it goes with beta, and without --to, --force-vm or --exclude, which shape a build it does not make.\n${USAGE}`,
        ),
      )
    if (resume !== undefined && !PUBLICATION_TAG.test(resume))
      return yield* Effect.fail(
        new Error(
          `${resume} is not a publication's tag, such as plugins-20261204-205410.\n${USAGE}`,
        ),
      )
    return {
      channel,
      to: values.get("--to"),
      baseUrl: values.get("--base-url"),
      staging: values.get("--staging"),
      resume,
      excluded,
      flags,
    } satisfies Options
  })

const stagingRoot = (named: string | undefined) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    if (named !== undefined) return path.resolve(named)
    const configured = yield* Config.String("OUTER_PUBLIC_PLUGINS_ROOT").pipe(
      Config.option,
    )
    if (configured._tag === "Some" && configured.value.trim())
      return path.resolve(configured.value.trim())
    return path.join(os.homedir(), ".local", "share", PUBLIC_PLUGINS_FOLDER)
  })

const publicationTag = () =>
  `plugins-${new Date()
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace("T", "-")
    .slice(0, 15)}`

const channelPlace = (input: {
  readonly base: string
  readonly to: string | undefined
  readonly channel: Channel
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return {
      channel: input.channel,
      catalogAddress: pluginCatalogAddressAt(input.base, input.channel),
      folder:
        input.to === undefined
          ? undefined
          : path.join(input.to, ...pluginChannelPath(input.channel).split("/")),
    } satisfies ChannelPlace
  })

const fetchFrom = (address: string) =>
  Effect.tryPromise({
    try: () => fetch(address, { redirect: "follow" }),
    catch: (cause) => new Error(`${address} could not be reached.`, { cause }),
  })

const readFrom = (place: ChannelPlace, name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (place.folder !== undefined) {
      const file = path.join(place.folder, name)
      return (yield* fs.exists(file))
        ? yield* fs.readFileString(file)
        : undefined
    }
    const address = new URL(name, place.catalogAddress).href
    const response = yield* fetchFrom(address)
    if (response.status === 404) return undefined
    if (!response.ok)
      return yield* Effect.fail(
        new Error(`${address} answered HTTP ${response.status}.`),
      )
    return yield* Effect.promise(() => response.text())
  })

const copyFrom = (place: ChannelPlace, name: string, target: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (place.folder !== undefined) {
      const held = path.join(place.folder, name)
      if (!(yield* fs.exists(held))) return false
      yield* fs.copyFile(held, target)
      return true
    }
    const address = new URL(name, place.catalogAddress).href
    const response = yield* fetchFrom(address)
    if (response.status === 404) return false
    if (!response.ok)
      return yield* Effect.fail(
        new Error(`${address} answered HTTP ${response.status}.`),
      )
    yield* fs.writeFile(
      target,
      new Uint8Array(yield* Effect.promise(() => response.arrayBuffer())),
    )
    return true
  })

const previousPublication = (places: ReadonlyArray<ChannelPlace>) =>
  Effect.gen(function* () {
    for (const place of places) {
      const catalog = yield* readFrom(place, PLUGIN_MARKETPLACE_FILE)
      if (catalog === undefined) continue
      return {
        place,
        previous: {
          catalogAddress: place.catalogAddress,
          catalog,
          runtimePacks: yield* readFrom(place, RUNTIME_PACK_PROVISIONS_INDEX),
          firecracker: yield* readFrom(place, FIRECRACKER_FEED_MANIFEST),
        } satisfies PreviousPublication,
      }
    }
    return undefined
  })

const fetchMissingImages = (input: {
  readonly names: ReadonlyArray<string>
  readonly place: ChannelPlace | undefined
  readonly pluginsFolder: string
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    for (const name of input.names) {
      const found =
        input.place !== undefined &&
        (yield* copyFrom(
          input.place,
          name,
          path.join(input.pluginsFolder, name),
        ))
      if (!found)
        return yield* Effect.fail(
          new Error(`The published catalog lists ${name}, which is gone.`),
        )
    }
    return input.names.length
  })

const gigabytes = (bytes: number) => (bytes / 1_000_000_000).toFixed(2)

const repositoryChecks = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly builds: boolean
  readonly buildsVms: boolean
}) =>
  Effect.gen(function* () {
    const issues: Array<string> = []
    const gh = (args: ReadonlyArray<string>) =>
      capture("gh", args, {
        cwd: input.repoRoot,
        purpose: "release_publisher",
      })
    if (input.builds) {
      const status = yield* capture("git", ["status", "--porcelain"], {
        cwd: input.repoRoot,
        purpose: "release_publisher",
      })
      if (!succeeded(status) || status.stdout.trim() !== "")
        issues.push(
          "Commit or stash the working tree first: a publication names the commit it was built from.",
        )
    }
    if (!succeeded(yield* gh(["auth", "status"])))
      issues.push(
        `Run gh auth login with an account that can write to ${input.repository}.`,
      )
    const repository = yield* gh([
      "api",
      `repos/${input.repository}`,
      "--jq",
      "[.permissions.push, .default_branch] | @tsv",
    ])
    const [push, branch] = repository.stdout.trim().split("\t")
    if (!succeeded(repository))
      issues.push(
        `Create ${input.repository} with one commit on its default branch, or change package.json outerPluginRepository with bun run configure:public-release-source -- --plugin-repository <owner/name>.`,
      )
    else if (push !== "true")
      issues.push(
        `Sign gh in as an account with write access to ${input.repository}.`,
      )
    else if (
      !branch ||
      !succeeded(
        yield* gh(["api", `repos/${input.repository}/commits/${branch}`]),
      )
    )
      issues.push(
        `Push one commit to ${input.repository}'s default branch; a publication's tag is made from it.`,
      )
    if (
      input.buildsVms &&
      !succeeded(
        yield* capture("docker", ["info"], {
          cwd: input.repoRoot,
          purpose: "artifact_builder",
        }),
      )
    )
      issues.push(
        "Start Docker: the VM guest images are built in it. Pass --no-vm to publish the plugins alone.",
      )
    if (issues.length > 0)
      return yield* Effect.fail(
        new Error(
          [`Nothing was published to ${input.repository}:`, ...issues].join(
            "\n",
          ),
        ),
      )
    return branch ?? ""
  })

const replaceFolder = (folder: string, files: ReadonlyArray<PublishedFile>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.remove(folder, { recursive: true, force: true })
    yield* fs.makeDirectory(folder, { recursive: true })
    for (const file of files)
      yield* fs.copyFile(file.source, path.join(folder, file.name))
    return folder
  })

const markLatest = (to: string, tag: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const latest = path.join(to, "releases", "latest")
    yield* fs.makeDirectory(latest, { recursive: true })
    const link = path.join(latest, "download")
    yield* fs.remove(link, { force: true })
    yield* fs.symlink(path.join("..", "download", tag), link)
  })

const uploadWithRetry = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly tag: string
  readonly file: string
}) =>
  Effect.gen(function* () {
    for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
      const result = yield* capture(
        "gh",
        [
          "release",
          "upload",
          input.tag,
          input.file,
          "--repo",
          input.repository,
          "--clobber",
        ],
        { cwd: input.repoRoot, purpose: "release_publisher" },
      )
      if (succeeded(result)) return input.file
      if (attempt === UPLOAD_ATTEMPTS) break
      const wait = 10 * 2 ** (attempt - 1)
      yield* Effect.logWarning(
        `Uploading ${input.file} failed (attempt ${attempt} of ${UPLOAD_ATTEMPTS}), trying again in ${wait} s: ${result.stderr.trim()}`,
      )
      yield* Effect.sleep(Duration.seconds(wait))
    }
    return yield* Effect.fail(
      new Error(
        `${input.file} could not be uploaded in ${UPLOAD_ATTEMPTS} attempts.`,
      ),
    )
  })

const uploadAll = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly tag: string
  readonly files: ReadonlyArray<PublishedFile>
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    for (const file of input.files)
      if (path.basename(file.source) !== file.name)
        return yield* Effect.fail(
          new Error(
            `${file.source} would be uploaded as ${path.basename(file.source)}, not ${file.name}, the name the catalog gives it; nothing more was uploaded.`,
          ),
        )
    for (const [index, file] of input.files.entries()) {
      yield* Effect.log(
        `Uploading ${index + 1} of ${input.files.length} to ${input.tag}: ${file.name}`,
      )
      yield* uploadWithRetry({
        repoRoot: input.repoRoot,
        repository: input.repository,
        tag: input.tag,
        file: file.source,
      })
    }
    return input.files.length
  })

const releaseExists = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly tag: string
}) =>
  capture(
    "gh",
    [
      "release",
      "view",
      input.tag,
      "--repo",
      input.repository,
      "--json",
      "tagName",
    ],
    { cwd: input.repoRoot, purpose: "release_publisher" },
  ).pipe(Effect.map(succeeded))

const releaseAssets = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly tag: string
}) =>
  Effect.gen(function* () {
    const listed = yield* capture(
      "gh",
      [
        "release",
        "view",
        input.tag,
        "--repo",
        input.repository,
        "--json",
        "isDraft,assets",
        "--jq",
        '"draft\\t\\(.isDraft)", (.assets[] | [.name, .size, .state, (.digest // "")] | @tsv)',
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(listed)) return undefined
    const assets = new Map<
      string,
      { readonly size: number; readonly digest: string }
    >()
    let draft = false
    for (const line of listed.stdout.split("\n")) {
      const [name, size, state, digest = ""] = line.trim().split("\t")
      if (name === "draft") draft = size === "true"
      else if (name && state === "uploaded")
        assets.set(name, { size: Number(size), digest })
    }
    return { draft, assets }
  })

const pruneReleaseAssets = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly tag: string
  readonly keep: ReadonlySet<string>
}) =>
  Effect.gen(function* () {
    const listed = yield* capture(
      "gh",
      [
        "release",
        "view",
        input.tag,
        "--repo",
        input.repository,
        "--json",
        "assets",
        "--jq",
        ".assets[].name",
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(listed))
      return yield* Effect.fail(
        new Error(
          `The files of ${input.tag} could not be listed: ${listed.stderr.trim()}`,
        ),
      )
    let removed = 0
    for (const line of listed.stdout.split("\n")) {
      const name = line.trim()
      if (!name || input.keep.has(name)) continue
      removed += 1
      yield* run(
        `Removing ${name}, which this publication does not name, from ${input.tag}`,
        "gh",
        [
          "release",
          "delete-asset",
          input.tag,
          name,
          "--repo",
          input.repository,
          "--yes",
        ],
        { cwd: input.repoRoot, purpose: "release_publisher" },
      )
    }
    return removed
  })

const catalogLast = (files: ReadonlyArray<PublishedFile>) => [
  ...files.filter((file) => file.name !== PLUGIN_MARKETPLACE_FILE),
  ...files.filter((file) => file.name === PLUGIN_MARKETPLACE_FILE),
]

const publishBeta = (input: {
  readonly repoRoot: string
  readonly options: Options
  readonly repositoryName: string
  readonly base: string
  readonly to: string | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const startedAt = Date.now()
    const { repoRoot, options, repositoryName, base, to } = input
    const beta = yield* channelPlace({ base, to, channel: "beta" })
    const stable = yield* channelPlace({ base, to, channel: "stable" })
    const buildsVms =
      process.platform === "darwin" && !options.flags.has("--no-vm")
    const resuming = options.resume !== undefined
    const tag = options.resume ?? publicationTag()
    const assetsBase = `${base}/releases/download/${tag}/`
    const staging = yield* stagingRoot(options.staging)
    if (to === undefined)
      yield* repositoryChecks({
        repoRoot,
        repository: repositoryName,
        builds: true,
        buildsVms: buildsVms && !resuming,
      })
    const sourceCommit = (yield* capture("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      purpose: "release_publisher",
    })).stdout.trim()
    const mirrorDestination = publicMirrorDestination({
      fullName: repositoryName,
    })
    if (to === undefined)
      yield* updatePublicMirror({
        repoRoot,
        sourceCommit,
        destination: mirrorDestination,
        title: "Preflight",
        push: false,
        source: PLUGINS_MIRROR_SOURCE,
      })

    const found = yield* previousPublication([beta, stable])
    const previous: PreviousPublication = found?.previous ?? {
      catalogAddress: beta.catalogAddress,
      catalog: undefined,
      runtimePacks: undefined,
      firecracker: undefined,
    }
    yield* Effect.log(
      resuming
        ? `Resuming ${tag} from what ${staging} holds, building nothing`
        : found === undefined
          ? `Publishing the first beta plugins of ${repositoryName} as ${tag}`
          : `Publishing beta plugins over the catalog at ${found.place.catalogAddress} as ${tag}`,
    )
    const pluginsFolder = path.join(staging, "plugins")
    yield* fs.makeDirectory(pluginsFolder, { recursive: true })
    const stagedCommitFile = path.join(staging, ".source-commit")
    if (resuming) {
      if (!(yield* fs.exists(stagedCommitFile))) {
        return yield* Effect.fail(
          new Error(
            `${staging} has no recorded source commit for --resume ${tag}; rebuild instead.`,
          ),
        )
      }
      const stagedCommit = (yield* fs.readFileString(stagedCommitFile)).trim()
      if (stagedCommit !== sourceCommit) {
        return yield* Effect.fail(
          new Error(
            `--resume ${tag} cannot proceed: HEAD is ${sourceCommit}, but ${staging} was built from ${stagedCommit}. Check out ${stagedCommit} first.`,
          ),
        )
      }
    }
    if (!resuming) {
      const stagedCatalog = path.join(pluginsFolder, PLUGIN_MARKETPLACE_FILE)
      if (previous.catalog === undefined)
        yield* fs.remove(stagedCatalog, { force: true })
      else yield* fs.writeFileString(stagedCatalog, previous.catalog)
      yield* run(
        `Building the plugins${buildsVms ? " and VM runtime packs" : ""} in ${staging}`,
        "bun",
        [
          "--conditions=development",
          "scripts/release-local-plugins.ts",
          "--root",
          staging,
          ...FORWARDED_FLAGS.filter((flag) => options.flags.has(flag)),
          ...options.excluded.flatMap((id) => ["--exclude", id]),
        ],
        { cwd: repoRoot, purpose: "artifact_builder" },
      )
      yield* fs.writeFileString(stagedCommitFile, `${sourceCommit}\n`)
    }

    const thirdPartyNotices = yield* Effect.try({
      try: () =>
        thirdPartyNoticesText({
          repoRoot,
          workspaces: pluginWorkspaces(repoRoot),
          title: "Third-party software in Outer's plugins",
          withoutRuntime: true,
        }),
      catch: (cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
    })
    const map = () =>
      mapPluginPublication({
        stagingRoot: staging,
        previous,
        stagedPacks: buildsVms,
        thirdPartyNotices,
        assetsBase,
        redirectOrigins: to === undefined ? GITHUB_ASSET_REDIRECT_ORIGINS : [],
      })
    const first = yield* map()
    if (first.missingImages.length > 0)
      yield* fetchMissingImages({
        names: first.missingImages,
        place: found?.place,
        pluginsFolder,
      })
    const publication = first.missingImages.length > 0 ? yield* map() : first
    if (publication.missingImages.length > 0)
      return yield* Effect.fail(
        new Error(
          `The catalog lists images nothing holds: ${publication.missingImages.join(", ")}.`,
        ),
      )

    const document = (name: string) =>
      publication.documents.find((entry) => entry.name === name)?.text
    const catalogText = document(PLUGIN_MARKETPLACE_FILE)
    if (catalogText === undefined)
      return yield* Effect.fail(
        new Error(
          "The build made no plugin catalog, so nothing was published.",
        ),
      )
    const unfit = yield* publishedPluginsThatDoNotFit({
      repoRoot,
      where: "this publication",
      catalog: catalogText,
      firecracker: document(FIRECRACKER_FEED_MANIFEST),
      runtimePacks: document(RUNTIME_PACK_PROVISIONS_INDEX),
    })
    if (unfit.length > 0)
      return yield* Effect.fail(
        new Error(["Nothing was published:", ...unfit].join("\n")),
      )

    const documentsRoot = path.join(staging, ".publication", tag)
    yield* fs.remove(documentsRoot, { recursive: true, force: true })
    yield* fs.makeDirectory(documentsRoot, { recursive: true })
    for (const entry of publication.documents)
      yield* fs.writeFileString(
        path.join(documentsRoot, entry.name),
        entry.text,
      )
    const documents = publication.documents.map((entry) => ({
      name: entry.name,
      source: path.join(documentsRoot, entry.name),
    }))
    const images = (yield* catalogImageNames(catalogText)).map((name) => ({
      name,
      source: path.join(pluginsFolder, name),
    }))
    for (const blob of publication.blobs)
      yield* fs.symlink(blob.source, path.join(documentsRoot, blob.name))
    const dated = catalogLast([
      ...publication.blobs.map((blob) => ({
        name: blob.name,
        source: path.join(documentsRoot, blob.name),
      })),
      ...documents,
    ])
    const channelFiles = catalogLast([...images, ...documents])
    const withRecord = (snapshot: string | undefined) =>
      Effect.gen(function* () {
        const source = path.join(documentsRoot, PUBLICATION_RECORD)
        yield* fs.writeFileString(
          source,
          `${JSON.stringify({ tag, sourceCommit, snapshot })}\n`,
        )
        return catalogLast([
          ...channelFiles,
          { name: PUBLICATION_RECORD, source },
        ])
      })

    const newBytes = publication.blobs.reduce(
      (sum, blob) => sum + blob.bytes,
      0,
    )
    const summary = `${tag} for beta apps: ${publication.blobs.length} new file${publication.blobs.length === 1 ? "" : "s"} (${gigabytes(newBytes)} GB), ${publication.reused} VM pack file${publication.reused === 1 ? "" : "s"} already published, and ${publication.documents.map((entry) => entry.name).join(", ")}; built from ${sourceCommit}.`

    if (to !== undefined) {
      yield* replaceFolder(path.join(to, "releases", "download", tag), dated)
      const folder = yield* replaceFolder(
        path.join(to, ...pluginChannelPath("beta").split("/")),
        yield* withRecord(undefined),
      )
      yield* Effect.log(
        `Wrote ${summary} Beta apps read ${beta.catalogAddress}, served from ${folder}.`,
      )
      return summary
    }

    const held = resuming
      ? yield* releaseAssets({ repoRoot, repository: repositoryName, tag })
      : undefined
    if (resuming && held === undefined)
      return yield* Effect.fail(
        new Error(
          `${repositoryName} has no release ${tag} to resume; publish anew with bun run release:publish:plugins -- beta.`,
        ),
      )
    if (resuming && held !== undefined && !held.draft)
      return yield* Effect.fail(
        new Error(
          `${repositoryName} release ${tag} is already published; --resume only finishes a draft release.`,
        ),
      )
    const documentNames = new Set(documents.map((file) => file.name))
    const pending: Array<PublishedFile> = []
    for (const file of dated) {
      const uploaded = held?.assets.get(file.name)
      const localSize = Number((yield* fs.stat(file.source)).size)
      let matches = false
      if (
        !documentNames.has(file.name) &&
        uploaded !== undefined &&
        uploaded.size === localSize
      ) {
        if (uploaded.digest.startsWith("sha256:")) {
          const localDigest = `sha256:${createHash("sha256")
            .update(yield* fs.readFile(file.source))
            .digest("hex")}`
          matches = uploaded.digest === localDigest
        }
      }
      if (!matches) pending.push(file)
    }
    const resumeHint = `The release ${tag} keeps every file that went up. Finish it with: bun run release:publish:plugins -- beta --resume ${tag}${options.flags.has("--no-vm") ? " --no-vm" : ""}`
    const withResumeHint = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError(
          (error) =>
            new Error(
              `${error instanceof Error ? error.message : String(error)}\n${resumeHint}`,
            ),
        ),
      )

    if (!options.flags.has("--yes"))
      yield* confirm(
        `Ready to publish ${summary}${resuming ? ` ${dated.length - pending.length} of its ${dated.length} files are already uploaded.` : ""}`,
      )
    const sourceLine = releaseSourceLine(sourceCommit)
    const mirrored = yield* updatePublicMirror({
      repoRoot,
      sourceCommit,
      destination: mirrorDestination,
      title: `Outer plugins ${tag}`,
      push: true,
      source: PLUGINS_MIRROR_SOURCE,
    })
    const snapshot = mirrored.commit
    if (snapshot === undefined)
      return yield* Effect.fail(
        new Error(`${mirrorDestination} took no source snapshot.`),
      )
    yield* Effect.log(
      mirrored.changed
        ? `Pushed the plugins' source ${snapshot} (${mirrored.included.length} files) to ${mirrorDestination} ${MIRROR_BETA_BRANCH}.`
        : `${mirrorDestination} ${MIRROR_BETA_BRANCH} already holds the plugins' source as ${snapshot}.`,
    )
    const betaFiles = yield* withRecord(snapshot)
    if (!resuming)
      yield* run(
        `Creating the draft release ${tag} in ${repositoryName}`,
        "gh",
        [
          "release",
          "create",
          tag,
          "--repo",
          repositoryName,
          "--draft",
          "--prerelease",
          "--target",
          snapshot,
          "--title",
          `Outer plugins ${tag.slice("plugins-".length)} (beta)`,
          "--notes",
          `The plugin marketplace and VM runtime packs Outer's beta apps read, until it is promoted to stable apps.\n\n${sourceLine}`,
        ],
        { cwd: repoRoot, purpose: "release_publisher" },
      )
    yield* withResumeHint(
      uploadAll({
        repoRoot,
        repository: repositoryName,
        tag,
        files: pending,
      }),
    )
    if (resuming)
      yield* pruneReleaseAssets({
        repoRoot,
        repository: repositoryName,
        tag,
        keep: new Set(dated.map((file) => file.name)),
      })
    if (held?.draft !== false)
      yield* run(
        `Publishing ${tag} as beta plugins`,
        "gh",
        [
          "release",
          "edit",
          tag,
          "--repo",
          repositoryName,
          "--draft=false",
          "--prerelease",
          "--latest=false",
        ],
        { cwd: repoRoot, purpose: "release_publisher" },
      )
    const betaNotes = `The plugin catalog Outer's beta apps read, at ${beta.catalogAddress}. It is ${tag}'s catalog, and that release holds the files it names.\n\n${sourceLine}`
    if (
      !(yield* releaseExists({
        repoRoot,
        repository: repositoryName,
        tag: PLUGIN_BETA_TAG,
      }))
    )
      yield* run(
        `Creating the release ${PLUGIN_BETA_TAG} that beta apps read`,
        "gh",
        [
          "release",
          "create",
          PLUGIN_BETA_TAG,
          "--repo",
          repositoryName,
          "--prerelease",
          "--latest=false",
          "--target",
          snapshot,
          "--title",
          "Outer plugins (beta)",
          "--notes",
          betaNotes,
        ],
        { cwd: repoRoot, purpose: "release_publisher" },
      )
    yield* withResumeHint(
      uploadAll({
        repoRoot,
        repository: repositoryName,
        tag: PLUGIN_BETA_TAG,
        files: betaFiles,
      }),
    )
    yield* pruneReleaseAssets({
      repoRoot,
      repository: repositoryName,
      tag: PLUGIN_BETA_TAG,
      keep: new Set(betaFiles.map((file) => file.name)),
    })
    yield* run(
      `Naming ${tag} on ${PLUGIN_BETA_TAG}`,
      "gh",
      [
        "release",
        "edit",
        PLUGIN_BETA_TAG,
        "--repo",
        repositoryName,
        "--notes",
        betaNotes,
      ],
      { cwd: repoRoot, purpose: "release_publisher" },
    )
    yield* Effect.log(
      `Published ${summary} Beta apps read it at ${beta.catalogAddress}. ${Math.round((Date.now() - startedAt) / 1000)} s.`,
    )
    return summary
  })

const promoteStable = (input: {
  readonly repoRoot: string
  readonly options: Options
  readonly repositoryName: string
  readonly base: string
  readonly to: string | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const startedAt = Date.now()
    const { repoRoot, options, repositoryName, base, to } = input
    const beta = yield* channelPlace({ base, to, channel: "beta" })
    const stable = yield* channelPlace({ base, to, channel: "stable" })
    const tag = publicationTag()
    if (to === undefined)
      yield* repositoryChecks({
        repoRoot,
        repository: repositoryName,
        builds: false,
        buildsVms: false,
      })
    const mirrorDestination = publicMirrorDestination({
      fullName: repositoryName,
    })
    const recordText = yield* readFrom(beta, PUBLICATION_RECORD)
    const record =
      recordText === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(PublicationRecord)(recordText)
    const snapshot = record?.snapshot
    if (to === undefined && snapshot === undefined)
      return yield* Effect.fail(
        new Error(
          `The beta plugins at ${beta.catalogAddress} name no source snapshot, so ${mirrorDestination} ${MIRROR_STABLE_BRANCH} has nothing to move to. Publish them again first: bun run release:publish:plugins -- beta.`,
        ),
      )
    const betaCatalog = yield* readFrom(beta, PLUGIN_MARKETPLACE_FILE)
    if (betaCatalog === undefined)
      return yield* Effect.fail(
        new Error(
          `No beta plugins are published at ${beta.catalogAddress}, so there is nothing to promote. Publish them first: bun run release:publish:plugins -- beta.`,
        ),
      )
    const promotion = yield* promotedCatalog({
      beta: betaCatalog,
      stable: yield* readFrom(stable, PLUGIN_MARKETPLACE_FILE),
    })

    const work = path.join(
      yield* stagingRoot(options.staging),
      ".promotion",
      tag,
    )
    yield* fs.remove(work, { recursive: true, force: true })
    yield* fs.makeDirectory(work, { recursive: true })
    const images: Array<PublishedFile> = []
    for (const name of yield* catalogImageNames(promotion.text)) {
      const source = path.join(work, name)
      const held =
        (yield* copyFrom(beta, name, source)) ||
        (yield* copyFrom(stable, name, source))
      if (!held)
        return yield* Effect.fail(
          new Error(
            `The promoted catalog shows ${name}, which neither the beta nor the stable plugins hold.`,
          ),
        )
      images.push({ name, source })
    }
    const documents: Array<PublishedFile> = []
    for (const name of CHANNEL_DOCUMENTS) {
      const text =
        (yield* readFrom(beta, name)) ?? (yield* readFrom(stable, name))
      if (text === undefined) continue
      const source = path.join(work, name)
      yield* fs.writeFileString(source, text)
      documents.push({ name, source })
    }
    const catalogFile = path.join(work, PLUGIN_MARKETPLACE_FILE)
    yield* fs.writeFileString(catalogFile, promotion.text)
    const files = [
      ...images,
      ...documents,
      { name: PLUGIN_MARKETPLACE_FILE, source: catalogFile },
    ]
    const revision = promotion.binding.gatewayContractRevision
    const summary = `${tag} for stable apps: ${promotion.promoted} plugin build${promotion.promoted === 1 ? "" : "s"} for Gateway contract revision ${revision} promoted from ${beta.catalogAddress}, ${promotion.kept} kept for apps on the previous stable contract, ${images.length} image${images.length === 1 ? "" : "s"}, and ${[...documents.map((file) => file.name), PLUGIN_MARKETPLACE_FILE].join(", ")}.`

    if (to !== undefined) {
      const folder = yield* replaceFolder(
        path.join(to, "releases", "download", tag),
        files,
      )
      yield* markLatest(to, tag)
      yield* Effect.log(
        `Wrote ${summary} Stable apps read ${stable.catalogAddress}, served from ${folder}.`,
      )
      return summary
    }

    if (snapshot === undefined)
      return yield* Effect.fail(
        new Error(`The beta plugins name no source snapshot.`),
      )
    yield* promotePublicMirror({
      repoRoot,
      destination: mirrorDestination,
      commit: snapshot,
      push: false,
    })
    if (!options.flags.has("--yes"))
      yield* confirm(
        `Ready to promote ${summary} ${mirrorDestination} ${MIRROR_STABLE_BRANCH} fast-forwards to the beta's source, ${snapshot}.`,
      )
    yield* run(
      `Creating the draft release ${tag} in ${repositoryName}`,
      "gh",
      [
        "release",
        "create",
        tag,
        "--repo",
        repositoryName,
        "--draft",
        "--target",
        snapshot,
        "--title",
        `Outer plugins ${tag.slice("plugins-".length)}`,
        "--notes",
        `The plugin marketplace and VM runtime packs Outer's stable apps read, promoted from the beta plugins for Gateway contract revision ${revision}. The plugins and VM runtime packs it names stay in the beta releases they were published in.`,
      ],
      { cwd: repoRoot, purpose: "release_publisher" },
    )
    yield* uploadAll({ repoRoot, repository: repositoryName, tag, files })
    yield* run(
      `Publishing ${tag} as the latest plugins`,
      "gh",
      [
        "release",
        "edit",
        tag,
        "--repo",
        repositoryName,
        "--draft=false",
        "--latest",
      ],
      { cwd: repoRoot, purpose: "release_publisher" },
    )
    const promotedSource = yield* promotePublicMirror({
      repoRoot,
      destination: mirrorDestination,
      commit: snapshot,
      push: true,
    })
    yield* Effect.log(
      promotedSource.changed
        ? `Moved ${mirrorDestination} ${MIRROR_STABLE_BRANCH} to ${snapshot}, the promoted plugins' source.`
        : `${mirrorDestination} ${MIRROR_STABLE_BRANCH} already holds the promoted plugins' source.`,
    )
    yield* makeStableBranchDefault({ repoRoot, repository: repositoryName })
    yield* Effect.log(
      `Promoted ${summary} Stable apps read it at ${stable.catalogAddress}. ${Math.round((Date.now() - startedAt) / 1000)} s.`,
    )
    return summary
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const options = yield* parseOptions(process.argv.slice(2))
  const repository = readPluginRepository(repoRoot)
  const base = (
    options.baseUrl ?? releaseRepositoryAddress(repository)
  ).replace(/\/+$/u, "")
  const to = options.to === undefined ? undefined : path.resolve(options.to)
  const publish = options.channel === "beta" ? publishBeta : promoteStable
  yield* publish({
    repoRoot,
    options,
    repositoryName: repository.fullName,
    base,
    to,
  })
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
