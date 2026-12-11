import { BunRuntime } from "@effect/platform-bun"
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto"
import os from "node:os"
import { Config, Effect, FileSystem, Option, Path, Schema } from "effect"
import { getProductVersion } from "#outer-product-version"
import {
  pluginCatalogAddress,
  readPluginRepository,
  readReleaseRepository,
  releaseAssetsAddress,
  releaseRepositoryAddress,
} from "#outer-release-repository"
import {
  PLUGIN_MARKETPLACE_FILE,
  RUNTIME_PACK_PROVISIONS_INDEX,
} from "#outer-hosted-marketplace"
import { publishedPluginsThatDoNotFit } from "#outer-plugin-publication"
import {
  makeStableBranchDefault,
  MIRROR_BETA_BRANCH,
  MIRROR_STABLE_BRANCH,
  OUTER_MIRROR_SOURCE,
  promotePublicMirror,
  publicMirrorDestination,
  trialMirrorDestination,
  updatePublicMirror,
} from "#outer-public-mirror"
import { releaseSourceLine } from "#outer-release-publication"
import {
  type PreparedReleaseNotes,
  preparedReleaseNotes,
  RELEASE_NOTES_FILE,
  releaseBody,
  type ReleasePlace,
  SEAL_COMMIT_PREFIX,
} from "#outer-release-notes"
import {
  buildHostedGateways,
  buildWorkspace,
  capture,
  darwinCodesignIdentity,
  FIRECRACKER_FEED_MANIFEST,
  confirm,
  run,
  runAlongside,
  succeeded,
  verifyPackagedDesktopGateway,
} from "#outer-local-release-build"
import * as BunServices from "@outer/utils/bun-services"
import { signingKeySha256 } from "#outer-place-release"

const USAGE = [
  "Usage: bun run release:publish -- beta [--base <x.y.z>] [--version <x.y.z-beta.n>] [--to <folder>] [--yes] [--work <folder>]",
  "       bun run release:publish -- stable [--from-head [--version <x.y.z>]] [--to <folder>] [--yes] [--work <folder>]",
  "       add --unsigned-test-build with --to <folder> to build with throwaway keys and no notarization",
  "       a beta builds against the beta plugin catalog and a stable against the stable one; --plugin-catalog <url> builds against another",
  "       --mirror <git destination> pushes the source snapshot elsewhere",
  "       --force publishes release-notes.md even when it is the previous release's notes",
].join("\n")
const VALUE_OPTIONS = new Set([
  "--to",
  "--work",
  "--base",
  "--version",
  "--plugin-catalog",
  "--mirror",
])
const FLAG_OPTIONS = new Set([
  "--yes",
  "--unsigned-test-build",
  "--from-head",
  "--force",
])
const PUBLISH_GATEWAY_TARGET_CONCURRENCY = 4
const GATEWAY_TARGETS = [
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-darwin-x64-baseline",
  "bun-linux-arm64",
  "bun-linux-x64",
  "bun-linux-x64-baseline",
]
const PUBLISH_RUNTIME_TARGETS = ["bun-linux-arm64"] as const
const DESKTOP_TARGETS = [
  { platform: "mac", arch: "arm64" },
  { platform: "mac", arch: "x64" },
  { platform: "linux", arch: "arm64" },
  { platform: "linux", arch: "x64" },
] as const
const NATIVE_TARGETS = [
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "linux", arch: "arm64" },
  { platform: "linux", arch: "x64" },
] as const
const ARCHIVE_WITHOUT_MAC_METADATA =
  process.platform === "darwin"
    ? ["--no-xattrs", "--no-mac-metadata"]
    : ["--no-xattrs"]
const DESKTOP_FILE_PATTERN = /\.(?:dmg|zip|AppImage|deb|blockmap|yml)$/u
const MODEL_PRICES_PLUGIN = "capabilities/plugins/model-prices"
const UPDATE_KEY_ITEM = "outer-release-update-signing-key"
const NATIVE_KEY_ITEM = "outer-release-native-signing-key"
const NOTARY_PROFILE_DEFAULT = "outer-notarization"
type Options = {
  readonly channel: "beta" | "stable"
  readonly base: string | undefined
  readonly version: string | undefined
  readonly fromHead: boolean
  readonly to: string | undefined
  readonly work: string | undefined
  readonly yes: boolean
  readonly force: boolean
  readonly unsignedTestBuild: boolean
  readonly pluginCatalog: string | undefined
  readonly mirror: string | undefined
}

type Resolved = {
  readonly version: string
  readonly tag: string
  readonly beta?: string
  readonly sourceCommit?: string
}

type Check = {
  readonly name: string
  readonly detail: string
  readonly issue?: string
  readonly warning?: boolean
}

type ReleaseKeys = {
  readonly update: KeyObject
  readonly native: KeyObject
}

type Notarization =
  | { readonly kind: "profile"; readonly profile: string }
  | { readonly kind: "appleId" }

const parseOptions = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const positional: Array<string> = []
    const values = new Map<string, string>()
    const flags = new Set<string>()
    for (let index = 0; index < argv.length; index += 1) {
      const argument = argv[index]!
      if (argument === "--") continue
      if (VALUE_OPTIONS.has(argument)) {
        const value = argv[index + 1]?.trim()
        if (!value || value.startsWith("--") || values.has(argument))
          return yield* Effect.fail(
            new Error(`${argument} takes one value.\n${USAGE}`),
          )
        values.set(argument, value)
        index += 1
        continue
      }
      if (FLAG_OPTIONS.has(argument)) {
        flags.add(argument)
        continue
      }
      if (argument.startsWith("--"))
        return yield* Effect.fail(
          new Error(`Unknown option ${argument}.\n${USAGE}`),
        )
      positional.push(argument)
    }
    const [channel, ...rest] = positional
    if ((channel !== "beta" && channel !== "stable") || rest.length > 0)
      return yield* Effect.fail(new Error(USAGE))
    const unsignedTestBuild = flags.has("--unsigned-test-build")
    if (unsignedTestBuild && !values.has("--to"))
      return yield* Effect.fail(
        new Error(
          `--unsigned-test-build signs with throwaway keys, so it publishes only into a folder: pass --to <folder>.\n${USAGE}`,
        ),
      )
    if (channel === "stable" && values.has("--base"))
      return yield* Effect.fail(
        new Error(`--base starts a new beta base.\n${USAGE}`),
      )
    if (channel === "beta" && flags.has("--from-head"))
      return yield* Effect.fail(
        new Error(`--from-head is for an emergency stable cut.\n${USAGE}`),
      )
    if (
      channel === "stable" &&
      values.has("--version") &&
      !flags.has("--from-head")
    )
      return yield* Effect.fail(
        new Error(
          `A stable release is the newest public beta's base; --version goes with --from-head.\n${USAGE}`,
        ),
      )
    return {
      channel,
      base: values.get("--base"),
      version: values.get("--version"),
      fromHead: flags.has("--from-head"),
      to: values.get("--to"),
      work: values.get("--work"),
      yes: flags.has("--yes"),
      force: flags.has("--force"),
      unsignedTestBuild,
      pluginCatalog: values.get("--plugin-catalog"),
      mirror: values.get("--mirror"),
    } satisfies Options
  })

const pemText = (stored: string) => {
  const value = stored.trim()
  if (value.startsWith("-----BEGIN")) return value
  if (/^(?:[0-9a-f]{2})+$/u.test(value))
    return Buffer.from(value, "hex").toString("utf8").trim()
  return Buffer.from(value, "base64").toString("utf8").trim()
}

const keychainKey = (
  repoRoot: string,
  service: string,
  keyType: "ed25519" | "rsa",
) =>
  Effect.gen(function* () {
    const result = yield* capture(
      "security",
      ["find-generic-password", "-s", service, "-w"],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
    if (!succeeded(result)) return Option.none<KeyObject>()
    const key = yield* Effect.try({
      try: () => createPrivateKey(pemText(result.stdout)),
      catch: () =>
        new Error(
          `The Keychain item ${service} does not hold a PEM private key.`,
        ),
    })
    if (key.asymmetricKeyType !== keyType)
      return yield* Effect.fail(
        new Error(
          `The Keychain item ${service} holds a ${String(key.asymmetricKeyType)} key, not ${keyType}.`,
        ),
      )
    return Option.some(key)
  })

const publicPem = (key: KeyObject) =>
  createPublicKey(key).export({ type: "spki", format: "pem" }).toString()

const privatePem = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "pem" }).toString()

const spkiBase64 = (key: KeyObject) =>
  createPublicKey(key)
    .export({ type: "spki", format: "der" })
    .toString("base64")

const throwawayKeys = Effect.sync(
  (): ReleaseKeys => ({
    update: generateKeyPairSync("ed25519").privateKey,
    native: generateKeyPairSync("rsa", { modulusLength: 3072 }).privateKey,
  }),
)

const installerNativePublicKey = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const source = yield* fs.readFileString(
      path.join(repoRoot, "scripts", "native-gateway-cli.mjs"),
    )
    return /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/u.exec(
      source,
    )?.[0]
  })

const sameKeyText = (left: string, right: string) =>
  left.replace(/\s+/gu, "") === right.replace(/\s+/gu, "")

const optionalConfig = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Effect.map((value) =>
      Option.filter(
        Option.map(value, (text) => text.trim()),
        (text) => text.length > 0,
      ),
    ),
  )

const toolCheck = (
  repoRoot: string,
  name: string,
  command: string,
  args: ReadonlyArray<string>,
  fix: string,
) =>
  capture(command, args, { cwd: repoRoot, purpose: "artifact_builder" }).pipe(
    Effect.map(
      (result): Check =>
        succeeded(result)
          ? {
              name,
              detail: (result.stdout || result.stderr).trim().split("\n")[0]!,
            }
          : { name, detail: "not available", issue: fix },
    ),
  )

const gitChecks = (input: {
  readonly repoRoot: string
  readonly tag: string | undefined
  readonly testBuild: boolean
  readonly commitsHere: boolean
}) =>
  Effect.gen(function* () {
    const checks: Array<Check> = []
    const git = (args: ReadonlyArray<string>) =>
      capture("git", args, {
        cwd: input.repoRoot,
        purpose: "release_publisher",
      })
    const branchResult = yield* git([
      "symbolic-ref",
      "--quiet",
      "--short",
      "HEAD",
    ])
    const branch = branchResult.stdout.trim()
    if (input.commitsHere)
      checks.push(
        succeeded(branchResult) && branch
          ? { name: "Named branch", detail: branch }
          : {
              name: "Named branch",
              detail: "detached HEAD",
              issue:
                "Check out the branch the seal commit goes on, such as main.",
            },
      )
    const status = yield* git(["status", "--porcelain"])
    if (input.commitsHere)
      checks.push(
        succeeded(status) && status.stdout.trim() === ""
          ? { name: "Clean tree", detail: "no changes" }
          : {
              name: "Clean tree",
              detail: `${status.stdout.trim().split("\n").length} changed paths`,
              issue:
                "Commit or stash every change first; the release builds a commit, and the seal commit holds only the cut.",
            },
      )
    if (input.testBuild) return { checks, branch }
    const remote = yield* git(["ls-remote", "origin", "HEAD"])
    checks.push(
      succeeded(remote)
        ? { name: "Origin reachable", detail: "git ls-remote origin answered" }
        : {
            name: "Origin reachable",
            detail: remote.stderr.trim().split("\n")[0] ?? "no answer",
            issue:
              "Make origin reachable (network, credentials) so the tag can be pushed after publication.",
          },
    )
    if (succeeded(remote) && branch && input.commitsHere) {
      const remoteBranch = yield* git([
        "ls-remote",
        "origin",
        `refs/heads/${branch}`,
      ])
      const remoteHead = remoteBranch.stdout.trim().split(/\s+/u)[0] ?? ""
      const contained =
        remoteHead === ""
          ? true
          : succeeded(
              yield* git(["merge-base", "--is-ancestor", remoteHead, "HEAD"]),
            )
      checks.push(
        contained
          ? {
              name: "Branch up to date",
              detail: `HEAD contains origin/${branch}`,
            }
          : {
              name: "Branch up to date",
              detail: `origin/${branch} is at ${remoteHead.slice(0, 10)}`,
              issue: `Fetch and rebase onto origin/${branch} so the seal commit can be pushed.`,
            },
      )
    }
    if (succeeded(remote) && input.tag !== undefined) {
      const remoteTag = yield* git([
        "ls-remote",
        "--tags",
        "origin",
        `refs/tags/${input.tag}`,
      ])
      const localTag = yield* git([
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/tags/${input.tag}`,
      ])
      checks.push(
        remoteTag.stdout.trim() === "" && !succeeded(localTag)
          ? { name: "Tag free", detail: `${input.tag} is new` }
          : {
              name: "Tag free",
              detail: `${input.tag} already exists`,
              issue: `Choose a version whose tag ${input.tag} is on neither origin nor this checkout.`,
            },
      )
    }
    return { checks, branch }
  })

const publishingChecks = (repoRoot: string, repository: string) =>
  Effect.gen(function* () {
    const checks: Array<Check> = []
    const auth = yield* capture("gh", ["auth", "status"], {
      cwd: repoRoot,
      purpose: "release_publisher",
    })
    const permission = succeeded(auth)
      ? yield* capture(
          "gh",
          [
            "api",
            `repos/${repository}`,
            "--jq",
            "[.permissions.push, .default_branch] | @tsv",
          ],
          { cwd: repoRoot, purpose: "release_publisher" },
        )
      : auth
    const [push, defaultBranch] = permission.stdout.trim().split("\t")
    checks.push(
      !succeeded(auth)
        ? {
            name: "GitHub release repository",
            detail: "gh is not signed in",
            issue:
              "Run gh auth login with an account that can write to the release repository.",
          }
        : !succeeded(permission)
          ? {
              name: "GitHub release repository",
              detail: `${repository} is not readable`,
              issue: `Create ${repository}, or change package.json outerReleaseRepository with bun run configure:public-release-source -- --repository <owner/name>.`,
            }
          : push !== "true"
            ? {
                name: "GitHub release repository",
                detail: `no write access to ${repository}`,
                issue: `Sign gh in as an account with write access to ${repository}.`,
              }
            : {
                name: "GitHub release repository",
                detail: `${repository}, default branch ${defaultBranch}`,
              },
    )
    return checks
  })

const fetchPublished = (address: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch(address, { redirect: "follow" }),
      catch: (cause) =>
        new Error(`${address} could not be reached.`, { cause }),
    })
    if (response.status === 404) return undefined
    if (!response.ok)
      return yield* Effect.fail(
        new Error(`${address} answered HTTP ${response.status}.`),
      )
    return yield* Effect.promise(() => response.text())
  })

const pluginCatalogChecks = (input: {
  readonly repoRoot: string
  readonly catalog: string
  readonly channel: "beta" | "stable"
  readonly publishes: boolean
}) =>
  Effect.gen(function* () {
    const sibling = (name: string) =>
      fetchPublished(new URL(name, input.catalog).href)
    const read = Effect.gen(function* () {
      return yield* publishedPluginsThatDoNotFit({
        repoRoot: input.repoRoot,
        where: input.catalog,
        catalog: yield* sibling(PLUGIN_MARKETPLACE_FILE),
        firecracker: yield* sibling(FIRECRACKER_FEED_MANIFEST),
        runtimePacks: yield* sibling(RUNTIME_PACK_PROVISIONS_INDEX),
      })
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed([
          error instanceof Error ? error.message : String(error),
        ]),
      ),
    )
    const unfit = yield* read
    return {
      name: "Published plugins",
      detail:
        unfit.length === 0 ? `this app fits ${input.catalog}` : unfit.join(" "),
      ...(unfit.length === 0
        ? {}
        : input.publishes
          ? {
              issue:
                input.channel === "beta"
                  ? "Publish the beta plugins for this app first: bun run release:publish:plugins -- beta."
                  : "Promote the beta plugins for this app first: bun run release:publish:plugins -- stable.",
            }
          : { warning: true }),
    } satisfies Check
  })

const mirrorCheck = (input: {
  readonly repoRoot: string
  readonly destination: string
}) =>
  updatePublicMirror({
    repoRoot: input.repoRoot,
    sourceCommit: "HEAD",
    destination: input.destination,
    title: "Preflight",
    push: false,
    source: OUTER_MIRROR_SOURCE,
  }).pipe(
    Effect.map(
      (snapshot) =>
        ({
          name: "Public mirror",
          detail: `${snapshot.included.length} files go to ${input.destination} ${MIRROR_BETA_BRANCH}${snapshot.changed === false ? ", which already holds them" : ""}`,
        }) satisfies Check,
    ),
    Effect.catch((error) =>
      Effect.succeed({
        name: "Public mirror",
        detail: error instanceof Error ? error.message : String(error),
        issue: `Make ${input.destination} reachable with an empty ${MIRROR_BETA_BRANCH} or one the mirror made.`,
      } satisfies Check),
    ),
  )

const stableMirrorCheck = (input: {
  readonly repoRoot: string
  readonly destination: string
}) =>
  promotePublicMirror({
    repoRoot: input.repoRoot,
    destination: input.destination,
    commit: undefined,
    push: false,
  }).pipe(
    Effect.map(
      (promotion) =>
        ({
          name: "Public mirror",
          detail: promotion.changed
            ? `${input.destination} ${MIRROR_STABLE_BRANCH} can fast-forward to its ${MIRROR_BETA_BRANCH}`
            : `${input.destination} ${MIRROR_STABLE_BRANCH} already holds its ${MIRROR_BETA_BRANCH}`,
        }) satisfies Check,
    ),
    Effect.catch((error) =>
      Effect.succeed({
        name: "Public mirror",
        detail: error instanceof Error ? error.message : String(error),
        issue: `Make ${input.destination} ${MIRROR_STABLE_BRANCH} absent or behind its ${MIRROR_BETA_BRANCH}; the mirror only fast-forwards it.`,
      } satisfies Check),
    ),
  )

const betaSnapshotCommit = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly betaTag: string
}) =>
  Effect.gen(function* () {
    const found = yield* capture(
      "gh",
      [
        "api",
        `repos/${input.repository}/commits/${input.betaTag}`,
        "--jq",
        ".sha",
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    const sha = found.stdout.trim()
    if (!succeeded(found) || !/^[0-9a-f]{40}$/u.test(sha))
      return yield* Effect.fail(
        new Error(
          `${input.betaTag} has no commit in ${input.repository}, so the stable release has no snapshot to tag.`,
        ),
      )
    return sha
  })

const signingChecks = (repoRoot: string) =>
  Effect.gen(function* () {
    const checks: Array<Check> = []
    const configuredIdentity = yield* optionalConfig("APPLE_SIGN_IDENTITY")
    const identities = yield* capture(
      "security",
      ["find-identity", "-v", "-p", "codesigning"],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
    const found = /"Developer ID Application: ([^"]+)"/u.exec(
      identities.stdout,
    )?.[1]
    const identity = Option.getOrElse(configuredIdentity, () => found ?? "")
    checks.push(
      identity && identities.stdout.includes(identity)
        ? { name: "Developer ID Application", detail: identity }
        : {
            name: "Developer ID Application",
            detail: "no Developer ID Application identity in the keychain",
            issue:
              "Import the Developer ID Application certificate and its key into the login keychain, or set APPLE_SIGN_IDENTITY to one that is there.",
          },
    )
    const profile = Option.getOrElse(
      yield* optionalConfig("APPLE_KEYCHAIN_PROFILE"),
      () => NOTARY_PROFILE_DEFAULT,
    )
    const appleId = [
      yield* optionalConfig("APPLE_ID"),
      yield* optionalConfig("APPLE_APP_SPECIFIC_PASSWORD"),
      yield* optionalConfig("APPLE_TEAM_ID"),
    ].every(Option.isSome)
    const history = yield* capture(
      "xcrun",
      [
        "notarytool",
        "history",
        "--keychain-profile",
        profile,
        "--output-format",
        "json",
      ],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
    const notarization: Notarization | undefined = succeeded(history)
      ? { kind: "profile", profile }
      : undefined
    checks.push(
      notarization === undefined
        ? {
            name: "Notarization credentials",
            detail: appleId
              ? `no notarytool keychain profile ${profile} (APPLE_APP_SPECIFIC_PASSWORD on argv is not permitted)`
              : `no notarytool keychain profile ${profile}`,
            issue: `Run xcrun notarytool store-credentials ${profile} --apple-id <id> --team-id <team> (or set APPLE_KEYCHAIN_PROFILE to an existing profile).`,
          }
        : {
            name: "Notarization credentials",
            detail: `notarytool keychain profile ${profile}`,
          },
    )
    const update = yield* keychainKey(
      repoRoot,
      UPDATE_KEY_ITEM,
      "ed25519",
    ).pipe(Effect.result)
    checks.push(
      update._tag === "Success" && Option.isSome(update.success)
        ? {
            name: "Update signing key",
            detail: `Keychain item ${UPDATE_KEY_ITEM}`,
          }
        : {
            name: "Update signing key",
            detail:
              update._tag === "Failure"
                ? update.failure.message
                : `no Keychain item ${UPDATE_KEY_ITEM}`,
            issue: `Store the Ed25519 update signing private key: security add-generic-password -U -a outer-release -s ${UPDATE_KEY_ITEM} -w "$(base64 -i update-private.pem)"`,
          },
    )
    const native = yield* keychainKey(repoRoot, NATIVE_KEY_ITEM, "rsa").pipe(
      Effect.result,
    )
    const installerKey = yield* installerNativePublicKey(repoRoot)
    checks.push(
      native._tag === "Failure" || Option.isNone(native.success)
        ? {
            name: "Native package signing key",
            detail:
              native._tag === "Failure"
                ? native.failure.message
                : `no Keychain item ${NATIVE_KEY_ITEM}`,
            issue: `Store the RSA native package signing private key: security add-generic-password -U -a outer-release -s ${NATIVE_KEY_ITEM} -w "$(base64 -i native-private.pem)"`,
          }
        : installerKey === undefined ||
            !sameKeyText(publicPem(native.success.value), installerKey)
          ? {
              name: "Native package signing key",
              detail: "its public key is not the one the installer trusts",
              issue:
                "The key in the Keychain does not match the public key in scripts/native-gateway-cli.mjs and products/docs/public/install.sh; store the right key.",
            }
          : {
              name: "Native package signing key",
              detail: `Keychain item ${NATIVE_KEY_ITEM}, matching the installer`,
            },
    )
    const keys =
      update._tag === "Success" &&
      Option.isSome(update.success) &&
      native._tag === "Success" &&
      Option.isSome(native.success)
        ? { update: update.success.value, native: native.success.value }
        : undefined
    return {
      checks,
      identity,
      notarization,
      keys,
    }
  })

const buildToolChecks = (repoRoot: string) =>
  Effect.gen(function* () {
    const checks: Array<Check> = []
    const daemon = yield* toolCheck(
      repoRoot,
      "Docker daemon",
      "docker",
      ["info", "--format", "{{.ServerVersion}}"],
      "Start Docker Desktop; the Linux native archives are checked in it.",
    )
    checks.push(daemon)
    if (process.platform === "darwin" && process.arch === "arm64")
      checks.push(
        yield* toolCheck(
          repoRoot,
          "Rosetta",
          "arch",
          ["-x86_64", "/usr/bin/true"],
          "Install Rosetta (softwareupdate --install-rosetta) to check the darwin-x64 native archive.",
        ).pipe(
          Effect.map((check) =>
            check.issue === undefined
              ? { ...check, detail: "runs x86_64 programs" }
              : check,
          ),
        ),
      )
    for (const [tool, args] of [
      ["openssl", ["version"]],
      ["zip", ["-v"]],
    ] as const)
      checks.push(
        yield* toolCheck(repoRoot, tool, tool, args, `Install ${tool}.`),
      )
    const versions = yield* capture(
      "bun",
      ["scripts/check-product-version.mjs"],
      {
        cwd: repoRoot,
        purpose: "artifact_builder",
      },
    )
    checks.push(
      succeeded(versions)
        ? { name: "Product versions in sync", detail: getProductVersion() }
        : {
            name: "Product versions in sync",
            detail: versions.stderr.trim().split("\n")[0] ?? "mismatch",
            issue: "Run bun run version:sync and commit it.",
          },
    )
    return checks
  })

const releaseNotesCheck = (input: {
  readonly notes: PreparedReleaseNotes
  readonly force: boolean
  readonly commits: boolean
}): Check => {
  const name = "Release notes"
  const write = `Write this release's notes in ${RELEASE_NOTES_FILE}${input.commits ? " and commit it" : ""}; bun run release:notes lists the changes since ${input.notes.last ?? "the start"}.`
  if (input.notes.problem !== undefined)
    return { name, detail: input.notes.problem, issue: write }
  if (input.notes.repeats)
    return input.force
      ? {
          name,
          detail: `${RELEASE_NOTES_FILE} is ${input.notes.last}'s notes, published again because of --force`,
          issue: write,
          warning: true,
        }
      : {
          name,
          detail: `${RELEASE_NOTES_FILE} is still ${input.notes.last}'s notes`,
          issue: `${write} Pass --force to publish the same notes again.`,
        }
  return {
    name,
    detail: `${RELEASE_NOTES_FILE}, ${input.notes.text?.length.toLocaleString("en-US")} characters${input.notes.last === undefined ? "" : `, new since ${input.notes.last}`}`,
  }
}

const reportChecks = (checks: ReadonlyArray<Check>) =>
  Effect.gen(function* () {
    const lines = checks.map((check) =>
      check.issue === undefined
        ? `  ok       ${check.name}: ${check.detail}`
        : check.warning === true
          ? `  warning  ${check.name}: ${check.detail}`
          : `  MISSING  ${check.name}: ${check.detail}\n           ${check.issue}`,
    )
    yield* Effect.log(`Preflight\n${lines.join("\n")}`)
    const blocking = checks.filter(
      (check) => check.issue !== undefined && check.warning !== true,
    )
    if (blocking.length > 0)
      yield* Effect.fail(
        new Error(
          `Preflight found ${blocking.length} missing prerequisite${blocking.length === 1 ? "" : "s"}; nothing was changed.`,
        ),
      )
  })

const stageChangedFiles = (repoRoot: string) =>
  Effect.gen(function* () {
    const changed = yield* capture(
      "git",
      ["ls-files", "-m", "-o", "-d", "--exclude-standard"],
      { cwd: repoRoot, purpose: "release_publisher" },
    )
    const paths = changed.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
    if (paths.length > 0)
      yield* run("Staging the cut", "git", ["add", "--", ...paths], {
        cwd: repoRoot,
        purpose: "release_publisher",
      })
  })

const sealRelease = (input: {
  readonly repoRoot: string
  readonly tag: string
}) =>
  Effect.gen(function* () {
    yield* run(
      "Sealing the store and the contract",
      "bun",
      ["run", "release:cut"],
      { cwd: input.repoRoot, purpose: "artifact_builder" },
    )
    yield* run(
      "Refreshing model prices from models.dev",
      "bun",
      ["run", "--cwd", MODEL_PRICES_PLUGIN, "refresh:prices"],
      { cwd: input.repoRoot, purpose: "artifact_builder" },
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          `Could not refresh model prices, so the release keeps the prices in the checkout: ${error.message}`,
        ),
      ),
    )
    const changed = yield* capture("git", ["status", "--porcelain"], {
      cwd: input.repoRoot,
      purpose: "release_publisher",
    })
    if (changed.stdout.trim() === "") {
      yield* Effect.log(
        "The store and contract seals and the model prices are current; no seal commit is needed.",
      )
      return false
    }
    yield* stageChangedFiles(input.repoRoot)
    yield* run(
      `Committing the seals and prices for ${input.tag}`,
      "git",
      ["commit", "-m", `${SEAL_COMMIT_PREFIX} ${input.tag}`],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    return true
  }).pipe(
    Effect.tapError(() =>
      Effect.logError(
        [
          "The seal stopped before its commit. The tree was clean before it, so this drops its edits:",
          "  git restore --source=HEAD --staged --worktree :/",
          "  git clean -nd   (then git clean -fd for the files it lists)",
        ].join("\n"),
      ),
    ),
  )

const undoCommands = (baseCommit: string) =>
  [
    "To undo the seal commit on this checkout (nothing was pushed):",
    `  git reset --keep ${baseCommit}`,
  ].join("\n")

const snapshotCommit = (input: {
  readonly repoRoot: string
  readonly indexFile: string
}) =>
  Effect.gen(function* () {
    const git = (args: ReadonlyArray<string>) =>
      capture("git", args, {
        cwd: input.repoRoot,
        purpose: "release_publisher",
        launchDeclaration: { GIT_INDEX_FILE: input.indexFile },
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
      "Unsigned test build of the working tree",
    ])
  })

const ensureCommit = (repoRoot: string, commit: string) =>
  Effect.gen(function* () {
    const present =
      (yield* capture("git", ["cat-file", "-e", `${commit}^{commit}`], {
        cwd: repoRoot,
        purpose: "release_publisher",
      })).status === 0
    if (!present)
      yield* run(
        `Fetching ${commit.slice(0, 10)} from origin`,
        "git",
        ["fetch", "origin", commit],
        { cwd: repoRoot, purpose: "release_publisher" },
      )
  })

const cloneSource = (input: {
  readonly repoRoot: string
  readonly buildRoot: string
  readonly commit: string
  readonly version: string
}) =>
  Effect.gen(function* () {
    yield* run(
      `Checking out ${input.commit.slice(0, 10)} into a temporary clone`,
      "git",
      [
        "clone",
        "--quiet",
        "--shared",
        "--no-checkout",
        input.repoRoot,
        input.buildRoot,
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    yield* run(
      "Checking out the source commit",
      "git",
      ["checkout", "--quiet", "--detach", input.commit],
      { cwd: input.buildRoot, purpose: "release_publisher" },
    )
    yield* run(
      "Installing dependencies for every platform",
      "bun",
      ["install", "--frozen-lockfile", "--os=*", "--cpu=*"],
      { cwd: input.buildRoot, purpose: "artifact_builder" },
    )
    yield* run(
      `Setting the clone's product version to ${input.version} (never committed)`,
      "bun",
      [
        "--conditions=development",
        "./scripts/set-product-version.mjs",
        input.version,
      ],
      { cwd: input.buildRoot, purpose: "artifact_builder" },
    )
  })

const ResolvedSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    tag: Schema.String,
    beta: Schema.optional(Schema.String),
    sourceCommit: Schema.optional(Schema.String),
  }),
)

const resolveRelease = (input: {
  readonly repoRoot: string
  readonly options: Options
  readonly repository: string
  readonly publicKeyFile: string
}) =>
  Effect.gen(function* () {
    const { options } = input
    const args = [
      "--conditions=development",
      "scripts/resolve-release.mjs",
      "--channel",
      options.channel,
      ...(options.to === undefined
        ? ["--repository", input.repository]
        : ["--folder", options.to]),
      "--fallback-base",
      getProductVersion().replace(/-.*$/u, ""),
      ...(options.base === undefined ? [] : ["--base", options.base]),
      ...(options.version === undefined ? [] : ["--version", options.version]),
      ...(options.channel === "stable"
        ? ["--public-key-file", input.publicKeyFile]
        : []),
    ]
    const result = yield* capture("bun", args, {
      cwd: input.repoRoot,
      purpose: "release_publisher",
    })
    if (!succeeded(result))
      return yield* Effect.fail(new Error(result.stderr.trim()))
    return (yield* Schema.decodeUnknownEffect(ResolvedSchema)(
      result.stdout.trim(),
    )) satisfies Resolved
  })

const headCommit = (repoRoot: string) =>
  capture("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    purpose: "release_publisher",
  }).pipe(
    Effect.flatMap((result) =>
      /^[0-9a-f]{40}$/u.test(result.stdout.trim())
        ? Effect.succeed(result.stdout.trim())
        : Effect.fail(new Error("git rev-parse HEAD did not name a commit.")),
    ),
  )

const writeKeyFiles = (keysRoot: string, keys: ReleaseKeys) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = {
      updatePrivate: path.join(keysRoot, "update-private.pem"),
      updatePublic: path.join(keysRoot, "update-public.pem"),
      nativePrivate: path.join(keysRoot, "native-private.pem"),
      nativePublic: path.join(keysRoot, "native-public.pem"),
    }
    yield* fs.writeFileString(files.updatePrivate, privatePem(keys.update), {
      mode: 0o600,
    })
    yield* fs.writeFileString(files.updatePublic, publicPem(keys.update))
    yield* fs.writeFileString(files.nativePrivate, privatePem(keys.native), {
      mode: 0o600,
    })
    yield* fs.writeFileString(files.nativePublic, publicPem(keys.native))
    return files
  })

const withKeyFolder = <A, E, R>(
  use: (keysRoot: string) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* Effect.acquireUseRelease(
      fs
        .makeTempDirectory({ prefix: "outer-release-keys-" })
        .pipe(Effect.tap((folder) => fs.chmod(folder, 0o700))),
      use,
      (folder) =>
        fs.remove(folder, { recursive: true, force: true }).pipe(Effect.orDie),
    )
  })

const buildGateway = (input: {
  readonly repoRoot: string
  readonly work: string
  readonly distribution: string
  readonly releaseRoot: string
  readonly version: string
  readonly tag: string
  readonly channel: string
  readonly sourceCommit: string
  readonly keys: ReleaseKeys
  readonly repository: ReturnType<typeof readReleaseRepository>
  readonly pluginCatalog: string
  readonly identity: string | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const gatewayAssets = path.join(input.distribution, "gateway")
    yield* fs.makeDirectory(gatewayAssets, { recursive: true })
    const hostedRoots = yield* buildHostedGateways({
      repoRoot: input.repoRoot,
      version: input.version,
      workRoot: path.join(input.work, "hosted-gateway"),
      archiveDir: gatewayAssets,
      marketplaceCatalogUrl: input.pluginCatalog,
      placeSigningKeySha256: signingKeySha256(input.keys.native),
      updates: {
        channel: input.channel,
        signingKey: spkiBase64(input.keys.update),
        releaseServer: releaseRepositoryAddress(input.repository),
      },
    })
    yield* run(
      "Writing the hosted release note",
      "bun",
      [
        "--conditions=development",
        "scripts/write-hosted-release-note.ts",
        "--channel",
        input.channel,
        "--version",
        input.version,
        "--archive-dir",
        gatewayAssets,
      ],
      { cwd: input.repoRoot, purpose: "artifact_builder" },
    )
    yield* run(
      `Building the Gateway for ${GATEWAY_TARGETS.join(",")}`,
      "bun",
      [
        "--conditions=development",
        "packages/distro/src/runtime-executable/build-cli.ts",
        "--release-version",
        input.version,
        "--source-revision",
        input.sourceCommit,
        "--output-root",
        input.releaseRoot,
        "--distribution",
        "products/outer/distribution.json",
        "--distribution-root",
        ".",
        "--hosted-marketplace",
        "--marketplace-catalog-url",
        input.pluginCatalog,
        "--release-assets-url",
        releaseAssetsAddress(input.repository, input.tag),
        "--place-signing-key-sha256",
        signingKeySha256(input.keys.native),
        "--hosted-release-roots",
        hostedRoots.join(","),
        "--targets",
        GATEWAY_TARGETS.join(","),
        "--runtime-targets",
        PUBLISH_RUNTIME_TARGETS.join(","),
        "--target-concurrency",
        String(PUBLISH_GATEWAY_TARGET_CONCURRENCY),
        ...(input.identity === undefined
          ? []
          : [
              "--darwin-sign-identity",
              darwinCodesignIdentity(input.identity),
              "--darwin-sign-timestamp",
            ]),
        "--skip-web-build",
      ],
      { cwd: input.repoRoot, purpose: "artifact_builder" },
    )
  })

const archiveGatewayRelease = (input: {
  readonly repoRoot: string
  readonly distribution: string
  readonly releaseRoot: string
  readonly version: string
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const gatewayAssets = path.join(input.distribution, "gateway")
    yield* runAlongside(
      "Archiving the Gateway release",
      "tar",
      [
        ...ARCHIVE_WITHOUT_MAC_METADATA,
        "--owner=0",
        "--group=0",
        "--numeric-owner",
        "-C",
        input.releaseRoot,
        "-czf",
        path.join(gatewayAssets, `outer-gateway-${input.version}.tar.gz`),
        ".",
      ],
      {
        cwd: input.repoRoot,
        purpose: "artifact_builder",
        label: "gateway-tar",
      },
    )
  })

const buildPlaceArchives = (input: {
  readonly repoRoot: string
  readonly distribution: string
  readonly releaseRoot: string
}) =>
  Effect.forEach(
    NATIVE_TARGETS,
    ({ platform, arch }) =>
      runAlongside(
        `Building the place package for ${platform}-${arch}`,
        "bun",
        [
          "--conditions=development",
          "scripts/build-place-archive.mjs",
          "--release-root",
          input.releaseRoot,
          "--platform",
          platform,
          "--arch",
          arch,
          "--output-dir",
          `${input.distribution}/native/${platform}-${arch}`,
        ],
        {
          cwd: input.repoRoot,
          purpose: "artifact_builder",
          label: `place-${platform}-${arch}`,
        },
      ),
    { concurrency: "unbounded", discard: true },
  )

const findApp = (outputDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const entry of yield* fs.readDirectory(outputDir)) {
      const candidate = path.join(outputDir, entry, "Outer.app")
      if (entry.startsWith("mac") && (yield* fs.exists(candidate)))
        return candidate
    }
    return yield* Effect.fail(new Error(`${outputDir} holds no Outer.app.`))
  })

const realFolder = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const missing: Array<string> = []
    let existing = path.resolve(folder)
    while (!(yield* fs.exists(existing))) {
      missing.unshift(path.basename(existing))
      existing = path.dirname(existing)
    }
    return path.join(yield* fs.realPath(existing), ...missing)
  })

const validateExplicitWorkFolder = (folder: string, repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const resolved = path.resolve(folder)
    const home = path.resolve(os.homedir())
    const realRepo = yield* fs.realPath(repoRoot)
    const isUnsafeAncestor = (candidate: string) => {
      if (candidate === path.parse(candidate).root) return true
      if (candidate === home || candidate === realRepo) return true
      const relToRepo = path.relative(candidate, realRepo)
      return (
        relToRepo === "" ||
        (!relToRepo.startsWith("..") && !path.isAbsolute(relToRepo))
      )
    }
    if (isUnsafeAncestor(resolved)) {
      return yield* Effect.fail(
        new Error(`Refusing unsafe --work directory: ${resolved}`),
      )
    }
    const linkTarget = yield* fs.readLink(resolved).pipe(Effect.option)
    if (Option.isSome(linkTarget)) {
      return yield* Effect.fail(
        new Error(`Refusing symlink --work directory: ${resolved}`),
      )
    }
    if (yield* fs.exists(resolved)) {
      const stat = yield* fs.stat(resolved)
      if (stat.type !== "Directory") {
        return yield* Effect.fail(
          new Error(`--work ${resolved} exists and is not a directory.`),
        )
      }
      if ((yield* fs.readDirectory(resolved)).length > 0) {
        return yield* Effect.fail(
          new Error(
            `--work ${resolved} is not empty; pass an empty or new directory.`,
          ),
        )
      }
    }
    const real = yield* realFolder(resolved)
    if (isUnsafeAncestor(real)) {
      return yield* Effect.fail(
        new Error(`Refusing unsafe resolved --work directory: ${real}`),
      )
    }
    return real
  })

const notarytoolCredentials = (notarization: Notarization) => {
  if (notarization.kind !== "profile") {
    throw new Error(
      "Notarization requires a notarytool keychain profile; passing passwords via argv is not allowed.",
    )
  }
  return ["--keychain-profile", notarization.profile]
}

const notarizeDiskImage = (input: {
  readonly repoRoot: string
  readonly outputDir: string
  readonly dmg: string
  readonly identity: string
  readonly notarization: Notarization
  readonly label?: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(input.outputDir, input.dmg)
    const tools = {
      cwd: input.repoRoot,
      purpose: "artifact_builder",
      label: input.label,
    } as const
    yield* runAlongside(
      `Signing ${input.dmg}`,
      "codesign",
      [
        "--force",
        "--sign",
        darwinCodesignIdentity(input.identity),
        "--timestamp",
        file,
      ],
      tools,
    )
    yield* runAlongside(
      `Notarizing ${input.dmg}`,
      "xcrun",
      [
        "notarytool",
        "submit",
        file,
        ...notarytoolCredentials(input.notarization),
        "--wait",
      ],
      tools,
    )
    yield* runAlongside(
      `Stapling the notarization ticket to ${input.dmg}`,
      "xcrun",
      ["stapler", "staple", file],
      tools,
    )
    const bytes = yield* fs.readFile(file)
    const sha512 = createHash("sha512").update(bytes).digest("base64")
    for (const name of yield* fs.readDirectory(input.outputDir)) {
      if (!name.endsWith("-mac.yml")) continue
      const manifest = path.join(input.outputDir, name)
      const text = yield* fs.readFileString(manifest)
      const named = input.dmg.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
      const entry = new RegExp(
        String.raw`(- url: ${named}\n\s+sha512: )\S+(\n\s+size: )\d+`,
        "u",
      )
      if (!entry.test(text)) continue
      yield* fs.writeFileString(
        manifest,
        text.replace(entry, `$1${sha512}$2${bytes.byteLength}`),
      )
    }
    yield* fs.remove(path.join(input.outputDir, `${input.dmg}.blockmap`), {
      force: true,
    })
  })

const buildDesktop = (input: {
  readonly repoRoot: string
  readonly work: string
  readonly distribution: string
  readonly releaseRoot: string
  readonly version: string
  readonly identity: string | undefined
  readonly notarization: Notarization | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* runAlongside(
      "Building the desktop app's main process",
      "bun",
      ["run", "--cwd", "products/desktop", "build"],
      { cwd: input.repoRoot, purpose: "desktop_builder", label: "desktop" },
    )
    yield* Effect.forEach(
      DESKTOP_TARGETS,
      ({ platform, arch }) =>
        Effect.gen(function* () {
          const signed = platform === "mac" && input.identity !== undefined
          const outputDir = path.join(input.work, `desktop-${platform}-${arch}`)
          const label = `desktop-${platform}-${arch}`
          yield* runAlongside(
            `Packaging the desktop app for ${platform}-${arch}${platform === "linux" ? "" : signed ? ", signed and notarized" : ", unsigned"}`,
            "bun",
            [
              "run",
              "--cwd",
              "products/desktop",
              "artifact",
              "--",
              "--platform",
              platform,
              "--arch",
              arch,
              "--version",
              input.version,
              ...(signed ? ["--signed"] : []),
              "--skip-build",
              "--output-dir",
              outputDir,
            ],
            {
              cwd: input.repoRoot,
              purpose: "desktop_builder",
              label,
              launchDeclaration: {
                OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: input.releaseRoot,
                OUTER_DESKTOP_LINUX_TARGETS:
                  platform === "linux" ? "AppImage,deb" : undefined,
                APPLE_SIGN_IDENTITY: signed ? input.identity : undefined,
                APPLE_KEYCHAIN_PROFILE:
                  signed && input.notarization?.kind === "profile"
                    ? input.notarization.profile
                    : undefined,
                APPLE_ID:
                  signed && input.notarization?.kind === "appleId"
                    ? process.env.APPLE_ID
                    : undefined,
                APPLE_APP_SPECIFIC_PASSWORD:
                  signed && input.notarization?.kind === "appleId"
                    ? process.env.APPLE_APP_SPECIFIC_PASSWORD
                    : undefined,
                APPLE_TEAM_ID:
                  signed && input.notarization?.kind === "appleId"
                    ? process.env.APPLE_TEAM_ID
                    : undefined,
              },
            },
          )
          yield* verifyPackagedDesktopGateway({
            repoRoot: input.repoRoot,
            outputDir,
            platform,
            arch,
            version: input.version,
            signed,
            requiredRuntimeTargets:
              platform === "mac" && arch === "arm64"
                ? PUBLISH_RUNTIME_TARGETS
                : undefined,
            label,
          })
          if (signed) {
            const app = yield* findApp(outputDir)
            yield* runAlongside(
              `Verifying the ${platform}-${arch} code signature`,
              "codesign",
              ["--verify", "--deep", "--strict", "--verbose=2", app],
              { cwd: input.repoRoot, purpose: "artifact_builder", label },
            )
            yield* runAlongside(
              `Assessing the ${platform}-${arch} app with Gatekeeper`,
              "spctl",
              ["--assess", "--type", "execute", "--verbose=2", app],
              { cwd: input.repoRoot, purpose: "artifact_builder", label },
            )
            const dmgs = (yield* fs.readDirectory(outputDir)).filter((name) =>
              name.endsWith(".dmg"),
            )
            for (const dmg of dmgs) {
              if (
                input.identity !== undefined &&
                input.notarization !== undefined
              )
                yield* notarizeDiskImage({
                  repoRoot: input.repoRoot,
                  outputDir,
                  dmg,
                  identity: input.identity,
                  notarization: input.notarization,
                  label,
                })
              yield* runAlongside(
                `Validating the notarization ticket of ${dmg}`,
                "xcrun",
                ["stapler", "validate", path.join(outputDir, dmg)],
                { cwd: input.repoRoot, purpose: "artifact_builder", label },
              )
            }
          }
          const files = (yield* fs.readDirectory(outputDir)).filter(
            (name) =>
              DESKTOP_FILE_PATTERN.test(name) && !name.startsWith("builder-"),
          )
          const handoff = path.join(
            input.distribution,
            "desktop",
            platform,
            arch,
          )
          yield* fs.makeDirectory(handoff, { recursive: true })
          for (const name of files) {
            const published =
              platform === "mac" && arch === "x64" && name.endsWith("-mac.yml")
                ? name.replace(/\.yml$/u, "-x64.yml")
                : name
            yield* fs.copyFile(
              path.join(outputDir, name),
              path.join(handoff, published),
            )
          }
        }),
      { concurrency: "unbounded", discard: true },
    )
  })

const buildNativeArchives = (input: {
  readonly repoRoot: string
  readonly distribution: string
  readonly releaseRoot: string
  readonly identity: string | undefined
}) =>
  Effect.forEach(
    NATIVE_TARGETS,
    ({ platform, arch }) =>
      runAlongside(
        `Building the native archive for ${platform}-${arch}`,
        "bun",
        [
          "--conditions=development",
          "scripts/build-native-gateway-archive.mjs",
          "--release-root",
          input.releaseRoot,
          "--platform",
          platform,
          "--arch",
          arch,
          ...(platform === "darwin" && input.identity !== undefined
            ? [
                "--darwin-sign-identity",
                darwinCodesignIdentity(input.identity),
                "--darwin-sign-timestamp",
              ]
            : []),
          "--output-dir",
          `${input.distribution}/native/${platform}-${arch}`,
        ],
        {
          cwd: input.repoRoot,
          purpose: "artifact_builder",
          label: `native-${platform}-${arch}`,
        },
      ),
    { concurrency: "unbounded", discard: true },
  )

const listFiles = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries = yield* fs.readDirectory(root, { recursive: true })
    const files: Array<string> = []
    for (const entry of entries.sort()) {
      const file = path.join(root, entry)
      if ((yield* fs.stat(file)).type === "File") files.push(file)
    }
    return files
  })

const gateRelease = (input: {
  readonly repoRoot: string
  readonly handoff: string
  readonly distribution: string
  readonly releaseRoot: string
  readonly channel: string
  readonly version: string
  readonly tag: string
  readonly sourceCommit: string
  readonly keyFiles: {
    readonly updatePrivate: string
    readonly updatePublic: string
    readonly nativePrivate: string
    readonly nativePublic: string
  }
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const desktop = path.join(input.distribution, "desktop", "mac")
    const armManifest = path.join(desktop, "arm64", `${input.channel}-mac.yml`)
    const x64Manifest = path.join(
      desktop,
      "x64",
      `${input.channel}-mac-x64.yml`,
    )
    for (const manifest of [armManifest, x64Manifest])
      if (!(yield* fs.exists(manifest)))
        yield* Effect.fail(new Error(`${manifest} was not built.`))
    yield* run(
      "Merging the mac updater manifests",
      "bun",
      [
        "scripts/merge-desktop-update-manifests.mjs",
        "--platform",
        "mac",
        armManifest,
        x64Manifest,
      ],
      { cwd: input.repoRoot, purpose: "artifact_builder" },
    )
    yield* fs.remove(x64Manifest)
    const nativeRoot = path.join(input.distribution, "native")
    yield* fs.copyFile(
      input.keyFiles.nativePublic,
      path.join(nativeRoot, "native-signing-public.pem"),
    )
    yield* fs.copyFile(
      path.join(input.repoRoot, "products", "docs", "public", "install.sh"),
      path.join(nativeRoot, "install.sh"),
    )
    const signed = (yield* listFiles(nativeRoot)).filter(
      (file) => file.endsWith(".tar.gz") || file.endsWith(".manifest.json"),
    )
    for (const file of signed) {
      yield* run(
        `Signing ${path.basename(file)}`,
        "openssl",
        [
          "dgst",
          "-sha256",
          "-sign",
          input.keyFiles.nativePrivate,
          "-out",
          `${file}.sig`,
          file,
        ],
        { cwd: input.repoRoot, purpose: "artifact_builder" },
      )
      yield* run(
        `Verifying ${path.basename(file)}.sig`,
        "openssl",
        [
          "dgst",
          "-sha256",
          "-verify",
          input.keyFiles.nativePublic,
          "-signature",
          `${file}.sig`,
          file,
        ],
        { cwd: input.repoRoot, purpose: "artifact_builder" },
      )
    }
    yield* run(
      "Assembling the signed release manifest",
      "bun",
      [
        "scripts/assemble-outer-release.mjs",
        "--asset-root",
        input.distribution,
        "--release-root",
        input.releaseRoot,
        "--source-commit",
        input.sourceCommit,
        "--version",
        input.version,
        "--tag",
        input.tag,
        "--private-key-file",
        input.keyFiles.updatePrivate,
        "--public-key-file",
        input.keyFiles.updatePublic,
      ],
      { cwd: input.repoRoot, purpose: "artifact_builder" },
    )
    yield* run(
      "Verifying the signed release manifest",
      "bun",
      [
        "scripts/assemble-outer-release.mjs",
        "--verify",
        "--asset-root",
        input.distribution,
        "--release-root",
        input.releaseRoot,
        "--public-key-file",
        input.keyFiles.updatePublic,
      ],
      { cwd: input.repoRoot, purpose: "artifact_builder" },
    )
  })

const flatAssets = (distribution: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const files = yield* listFiles(distribution)
    const byName = new Map<string, string>()
    for (const file of files) {
      const name = path.basename(file)
      if (byName.has(name))
        return yield* Effect.fail(
          new Error(
            `Two release assets are named ${name}: ${byName.get(name)} and ${file}.`,
          ),
        )
      byName.set(name, file)
    }
    return byName
  })

const ATOM_ENTRY = /<entry>[\s\S]*?<\/entry>/gu

const writeFolderPublication = (input: {
  readonly to: string
  readonly distribution: string
  readonly version: string
  readonly tag: string
  readonly sourceCommit: string
  readonly notes: string
  readonly repository: ReturnType<typeof readReleaseRepository>
  readonly channel: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const assets = yield* flatAssets(input.distribution)
    const download = path.join(input.to, "releases", "download", input.tag)
    yield* fs.remove(download, { recursive: true, force: true })
    yield* fs.makeDirectory(download, { recursive: true })
    for (const [name, file] of assets)
      yield* fs.copyFile(file, path.join(download, name))
    const page = path.join(input.to, "releases", "tag", `${input.tag}.md`)
    yield* fs.makeDirectory(path.dirname(page), { recursive: true })
    yield* fs.writeFileString(
      page,
      `${releaseBody(input.notes, input.sourceCommit)}\n`,
    )
    const atomFile = path.join(input.to, "releases.atom")
    const earlier = (yield* fs.exists(atomFile))
      ? [...(yield* fs.readFileString(atomFile)).matchAll(ATOM_ENTRY)]
          .map((match) => match[0])
          .filter((entry) => !entry.includes(`releases/tag/${input.tag}"`))
      : []
    const updated = new Date().toISOString()
    const entry = [
      "<entry>",
      `    <id>tag:outer-release-folder:${input.tag}</id>`,
      `    <updated>${updated}</updated>`,
      `    <link rel="alternate" type="text/html" href="releases/tag/${input.tag}"/>`,
      `    <title>Outer ${input.version}</title>`,
      `    <content type="text">${releaseSourceLine(input.sourceCommit)}</content>`,
      "  </entry>",
    ].join("\n")
    const feed = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-US">',
      `  <id>tag:outer-release-folder:${input.repository.fullName}</id>`,
      '  <link type="text/html" rel="alternate" href="releases"/>',
      '  <link type="application/atom+xml" rel="self" href="releases.atom"/>',
      `  <title>Release notes from ${input.repository.name}</title>`,
      `  <updated>${updated}</updated>`,
      ...[entry, ...earlier].map((text) => `  ${text}`),
      "</feed>",
      "",
    ].join("\n")
    yield* fs.writeFileString(atomFile, feed)
    if (input.channel === "latest") {
      const latest = path.join(input.to, "releases", "latest")
      yield* fs.makeDirectory(latest, { recursive: true })
      const link = path.join(latest, "download")
      yield* fs.remove(link, { force: true })
      yield* fs.symlink(path.join("..", "download", input.tag), link)
    }
    return { download, atomFile, page, count: assets.size }
  })

const DraftSchema = Schema.fromJsonString(
  Schema.Struct({
    isDraft: Schema.Boolean,
    tagName: Schema.String,
    targetCommitish: Schema.String,
    body: Schema.String,
  }),
)

const ensureDraft = (input: {
  readonly repoRoot: string
  readonly repository: string
  readonly tag: string
  readonly version: string
  readonly sourceCommit: string
  readonly target: string
  readonly notes: string
}) =>
  Effect.gen(function* () {
    const gh = (args: ReadonlyArray<string>) =>
      capture("gh", args, { cwd: input.repoRoot, purpose: "release_publisher" })
    const target = input.target
    const body = releaseBody(input.notes, input.sourceCommit)
    const existing = yield* gh([
      "release",
      "view",
      input.tag,
      "--repo",
      input.repository,
      "--json",
      "isDraft,tagName,targetCommitish,body",
    ])
    if (succeeded(existing)) {
      const draft = yield* Schema.decodeUnknownEffect(DraftSchema)(
        existing.stdout,
      )
      if (
        !draft.isDraft ||
        draft.tagName !== input.tag ||
        draft.targetCommitish !== target ||
        !draft.body
          .split(/\r?\n/u)
          .includes(releaseSourceLine(input.sourceCommit))
      )
        yield* Effect.fail(
          new Error(
            `${input.repository} already has a release ${input.tag} that is not this source's draft.`,
          ),
        )
      if (draft.body.replace(/\r\n/gu, "\n").trim() !== body)
        yield* run(
          `Writing the release notes into the draft ${input.tag}`,
          "gh",
          [
            "release",
            "edit",
            input.tag,
            "--repo",
            input.repository,
            "--notes",
            body,
          ],
          { cwd: input.repoRoot, purpose: "release_publisher" },
        )
      return
    }
    yield* run(
      `Creating the draft release ${input.tag} in ${input.repository}`,
      "gh",
      [
        "release",
        "create",
        input.tag,
        "--repo",
        input.repository,
        "--draft",
        "--target",
        target,
        "--title",
        `Outer ${input.version}`,
        "--notes",
        body,
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
  })

const timed = <A, E, R>(
  label: string,
  timings: Array<string>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const startedAt = Date.now()
    const result = yield* effect
    timings.push(`${label} ${Math.round((Date.now() - startedAt) / 1000)} s`)
    return result
  })

const totalBytes = (distribution: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    let total = 0n
    for (const file of yield* listFiles(distribution))
      total += (yield* fs.stat(file)).size
    return total
  })

const testKeys = (to: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = path.join(to, ".unsigned-test-keys")
    const updateFile = path.join(folder, "update-private.pem")
    const nativeFile = path.join(folder, "native-private.pem")
    if ((yield* fs.exists(updateFile)) && (yield* fs.exists(nativeFile)))
      return {
        update: createPrivateKey(yield* fs.readFileString(updateFile)),
        native: createPrivateKey(yield* fs.readFileString(nativeFile)),
      } satisfies ReleaseKeys
    const keys = yield* throwawayKeys
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
    yield* fs.writeFileString(updateFile, privatePem(keys.update), {
      mode: 0o600,
    })
    yield* fs.writeFileString(nativeFile, privatePem(keys.native), {
      mode: 0o600,
    })
    return keys
  })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const startedAt = Date.now()
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const parsed = yield* parseOptions(process.argv.slice(2))
  const to = parsed.to === undefined ? undefined : path.resolve(parsed.to)
  const options = { ...parsed, to }
  const testBuild = options.unsignedTestBuild
  const promotes = options.channel === "stable" && !options.fromHead
  const commitsHere = !testBuild && !promotes
  const repository = readReleaseRepository(repoRoot)
  const pluginCatalog =
    options.pluginCatalog ??
    pluginCatalogAddress(readPluginRepository(repoRoot), options.channel)
  const mirrorDestination =
    options.mirror !== undefined
      ? yield* trialMirrorDestination({
          repoRoot,
          destination: options.mirror,
        })
      : to === undefined
        ? publicMirrorDestination(repository)
        : undefined
  const releasePage = (tag: string) =>
    `${releaseRepositoryAddress(repository)}/releases/tag/${tag}`
  const releasePlace: ReleasePlace =
    to === undefined
      ? { kind: "repository", fullName: repository.fullName, releasePage }
      : { kind: "folder", folder: to }
  if (options.fromHead)
    yield* Effect.logWarning(
      "--from-head cuts a stable release from this checkout's commit instead of the newest public beta's; use it only in an emergency.",
    )

  const checks: Array<Check> = []
  if (to === undefined)
    checks.push(...(yield* publishingChecks(repoRoot, repository.fullName)))
  checks.push(
    yield* pluginCatalogChecks({
      repoRoot,
      catalog: pluginCatalog,
      channel: options.channel,
      publishes: to === undefined,
    }),
  )
  if (mirrorDestination !== undefined)
    checks.push(
      promotes
        ? yield* stableMirrorCheck({ repoRoot, destination: mirrorDestination })
        : yield* mirrorCheck({ repoRoot, destination: mirrorDestination }),
    )
  checks.push(...(yield* buildToolChecks(repoRoot)))
  const signing = testBuild ? undefined : yield* signingChecks(repoRoot)
  if (signing !== undefined) checks.push(...signing.checks)
  const keys =
    to !== undefined && testBuild ? yield* testKeys(to) : signing?.keys

  yield* withKeyFolder((keysRoot) =>
    Effect.gen(function* () {
      const publicKeyFile =
        keys === undefined
          ? undefined
          : (yield* writeKeyFiles(keysRoot, keys)).updatePublic
      const resolved =
        options.channel === "stable" && publicKeyFile === undefined
          ? undefined
          : yield* resolveRelease({
              repoRoot,
              options,
              repository: repository.fullName,
              publicKeyFile: publicKeyFile ?? "",
            }).pipe(
              Effect.catch((error) =>
                Effect.succeed(
                  error instanceof Error ? error.message : String(error),
                ),
              ),
            )
      if (typeof resolved === "string" || resolved === undefined)
        checks.push({
          name: "Release version",
          detail:
            resolved ??
            "the update signing key is needed to read the beta's signed manifest",
          issue:
            options.channel === "beta"
              ? "Pass --version <x.y.z-beta.n> or --base <x.y.z> to choose the beta."
              : "Publish a beta first, or pass --from-head --version <x.y.z> for an emergency stable cut.",
        })
      else
        checks.push({
          name: "Release version",
          detail: `${resolved.tag}${resolved.beta === undefined ? "" : `, promoting ${resolved.beta} at ${resolved.sourceCommit?.slice(0, 10)}`}`,
        })
      const notes = yield* preparedReleaseNotes({
        repoRoot,
        place: releasePlace,
        tag: typeof resolved === "object" ? resolved.tag : undefined,
      })
      checks.push(
        releaseNotesCheck({
          notes,
          force: options.force,
          commits: commitsHere,
        }),
      )
      const git = yield* gitChecks({
        repoRoot,
        tag: typeof resolved === "object" ? resolved.tag : undefined,
        testBuild,
        commitsHere,
      })
      checks.unshift(...git.checks)
      yield* reportChecks(checks)
      const ready = yield* typeof resolved === "object" &&
      keys !== undefined &&
      notes.text !== undefined
        ? Effect.succeed({
            release: resolved,
            releaseKeys: keys,
            notesText: notes.text,
          })
        : Effect.fail(new Error("Preflight did not pass."))
      const { release, releaseKeys, notesText } = ready
      const { version, tag } = release
      const channel = options.channel === "beta" ? "beta" : "latest"
      const work =
        options.work !== undefined
          ? yield* validateExplicitWorkFolder(options.work, repoRoot)
          : yield* fs.realPath(
              yield* fs.makeTempDirectoryScoped({
                prefix: `outer-release-${tag}-`,
              }),
            )
      yield* Effect.log(
        `${testBuild ? "Unsigned test build of" : "Releasing"} Outer ${version} (${tag}, ${channel}) for ${releaseRepositoryAddress(repository)}${to === undefined ? "" : ` into ${to}`}`,
      )

      const baseCommit = yield* headCommit(repoRoot)
      const sealed = commitsHere ? yield* sealRelease({ repoRoot, tag }) : false
      const sourceCommit = promotes
        ? release.sourceCommit!
        : testBuild
          ? yield* snapshotCommit({
              repoRoot,
              indexFile: path.join(keysRoot, "snapshot-index"),
            })
          : yield* headCommit(repoRoot)
      if (promotes) yield* ensureCommit(repoRoot, sourceCommit)
      const buildRoot = path.join(work, "source")
      const handoff = path.join(work, "release-handoff")
      const distribution = path.join(handoff, "distribution")
      const releaseRoot = path.join(handoff, "release-root")
      const timings: Array<string> = []
      const keyFiles = yield* writeKeyFiles(keysRoot, releaseKeys)

      const built = Effect.gen(function* () {
        yield* fs.makeDirectory(distribution, { recursive: true })
        yield* timed(
          "source",
          timings,
          cloneSource({ repoRoot, buildRoot, commit: sourceCommit, version }),
        )
        yield* timed("workspace", timings, buildWorkspace(buildRoot))
        yield* timed(
          "gateway",
          timings,
          buildGateway({
            repoRoot: buildRoot,
            work,
            distribution,
            releaseRoot,
            version,
            tag,
            channel,
            sourceCommit,
            keys: releaseKeys,
            repository,
            pluginCatalog,
            identity: signing?.identity,
          }),
        )
        yield* Effect.all(
          [
            timed(
              "gateway-tar",
              timings,
              archiveGatewayRelease({
                repoRoot: buildRoot,
                distribution,
                releaseRoot,
                version,
              }),
            ),
            timed(
              "desktop",
              timings,
              buildDesktop({
                repoRoot: buildRoot,
                work,
                distribution,
                releaseRoot,
                version,
                identity: signing?.identity,
                notarization: signing?.notarization,
              }),
            ),
            timed(
              "native",
              timings,
              buildNativeArchives({
                repoRoot: buildRoot,
                distribution,
                releaseRoot,
                identity: signing?.identity,
              }),
            ),
            timed(
              "place",
              timings,
              buildPlaceArchives({
                repoRoot: buildRoot,
                distribution,
                releaseRoot,
              }),
            ),
          ],
          { concurrency: "unbounded", discard: true },
        )
        yield* timed(
          "gate",
          timings,
          gateRelease({
            repoRoot: buildRoot,
            handoff,
            distribution,
            releaseRoot,
            channel,
            version,
            tag,
            sourceCommit,
            keyFiles,
          }),
        )
        const bytes = yield* totalBytes(distribution)
        const assets = yield* flatAssets(distribution)
        const summary = [
          `Built and verified ${tag} from ${sourceCommit} in ${handoff}:`,
          `  ${assets.size} assets, ${(Number(bytes) / 1024 ** 3).toFixed(2)} GB`,
          `  ${channel === "beta" ? "beta, marked pre-release" : "stable, marked latest"}${release.beta === undefined ? "" : `, promoting ${release.beta}`}`,
          `  release repository ${repository.fullName}, plugins from ${pluginCatalog}`,
          `  release notes from ${RELEASE_NOTES_FILE}, ${notesText.length.toLocaleString("en-US")} characters${notes.repeats ? `, ${notes.last}'s again (--force)` : ""}`,
          promotes
            ? `  tagged on ${release.beta}'s source snapshot, which ${mirrorDestination ?? publicMirrorDestination(repository)} ${MIRROR_STABLE_BRANCH} fast-forwards to`
            : mirrorDestination === undefined
              ? "  no source snapshot (pass --mirror to push one)"
              : `  source snapshot to ${mirrorDestination} ${MIRROR_BETA_BRANCH}${channel === "latest" ? `, which ${MIRROR_STABLE_BRANCH} fast-forwards to` : ""}`,
          `  timings: ${timings.join(", ")}`,
        ].join("\n")
        const snapshot = (destination: string) =>
          updatePublicMirror({
            repoRoot,
            sourceCommit,
            destination,
            title: `Outer ${version}`,
            push: true,
            source: OUTER_MIRROR_SOURCE,
          }).pipe(
            Effect.flatMap((update) =>
              update.commit === undefined
                ? Effect.fail(new Error(`${destination} took no snapshot.`))
                : Effect.succeed({ ...update, commit: update.commit }),
            ),
            Effect.tap((update) =>
              Effect.log(
                update.changed
                  ? `Pushed the source snapshot ${update.commit} (${update.included.length} files) to ${destination} ${MIRROR_BETA_BRANCH}.`
                  : `${destination} ${MIRROR_BETA_BRANCH} already holds this source as ${update.commit}.`,
              ),
            ),
          )
        if (to !== undefined) {
          if (mirrorDestination !== undefined && !promotes && !options.yes) {
            yield* confirm(
              `Push the source snapshot for ${tag} to trial mirror ${mirrorDestination} and write the release into ${to}?`,
            )
          }
          const mirrored =
            mirrorDestination === undefined || promotes
              ? undefined
              : yield* snapshot(mirrorDestination)
          const folder = yield* writeFolderPublication({
            to,
            distribution,
            version,
            tag,
            sourceCommit,
            notes: notesText,
            repository,
            channel,
          })
          yield* Effect.log(
            [
              summary,
              `Wrote ${folder.count} assets to ${folder.download}, its release page to ${folder.page}, and listed ${tag} in ${folder.atomFile}.`,
              mirrored === undefined
                ? "Nothing was uploaded or pushed."
                : `Nothing was uploaded; the source snapshot went to ${mirrorDestination} only.`,
              ...(sealed ? [undoCommands(baseCommit)] : []),
            ].join("\n"),
          )
          return
        }
        if (!options.yes) yield* confirm(summary)
        const target = promotes
          ? yield* betaSnapshotCommit({
              repoRoot,
              repository: repository.fullName,
              betaTag: release.beta!,
            })
          : (yield* snapshot(
              mirrorDestination ?? publicMirrorDestination(repository),
            )).commit
        yield* ensureDraft({
          repoRoot,
          repository: repository.fullName,
          tag,
          version,
          sourceCommit,
          target,
          notes: notesText,
        })
        yield* run(
          `Publishing ${tag} to ${repository.fullName}`,
          "bun",
          [
            "--conditions=development",
            "scripts/publish-outer-release.mjs",
            "--asset-root",
            distribution,
            "--release-root",
            releaseRoot,
            "--public-key-file",
            keyFiles.updatePublic,
            "--channel",
            channel,
            "--repository",
            repository.fullName,
            "--target",
            target,
          ],
          { cwd: repoRoot, purpose: "release_publisher" },
        )
        if (channel === "latest") {
          const destination =
            mirrorDestination ?? publicMirrorDestination(repository)
          const promotion = yield* promotePublicMirror({
            repoRoot,
            destination,
            commit: target,
            push: true,
          })
          yield* Effect.log(
            promotion.changed
              ? `Moved ${destination} ${MIRROR_STABLE_BRANCH} to ${target}, ${tag}'s source.`
              : `${destination} ${MIRROR_STABLE_BRANCH} already holds ${tag}'s source.`,
          )
          if (options.mirror === undefined)
            yield* makeStableBranchDefault({
              repoRoot,
              repository: repository.fullName,
            })
        }
        if (sealed)
          yield* run(
            `Pushing ${git.branch} to origin`,
            "git",
            ["push", "origin", git.branch],
            { cwd: repoRoot, purpose: "release_publisher" },
          ).pipe(
            Effect.tapError(() =>
              Effect.logError(
                `${tag} is public and its tag is on origin, but ${git.branch} did not push. Push it yourself: git push origin ${git.branch}`,
              ),
            ),
          )
        yield* fs.remove(work, { recursive: true, force: true })
        yield* Effect.log(
          `Published ${tag}: ${releasePage(tag)} in ${Math.round((Date.now() - startedAt) / 1000)} s.`,
        )
      })
      yield* built.pipe(
        Effect.tapError(() =>
          sealed
            ? Effect.logError(
                `The release stopped after its seal commit; nothing was pushed unless the log above says so.\n${undoCommands(baseCommit)}`,
              )
            : Effect.void,
        ),
      )
    }),
  )
})

BunRuntime.runMain(
  Effect.scoped(program).pipe(Effect.provide(BunServices.layer)),
)
