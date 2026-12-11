import {
  Config,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
} from "effect"
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from "node:crypto"
import { parseArgs } from "node:util"
import { capture, confirm, run, succeeded } from "#outer-local-release-build"
import {
  makeStableBranchDefault,
  MIRROR_BETA_BRANCH,
  MIRROR_STABLE_BRANCH,
  mirrorBranchesIssue,
  mirrorTags,
  promotePublicMirror,
  publicMirrorDestination,
  tagPublicMirror,
  trialMirrorDestination,
  updatePublicMirror,
  type MirrorSource,
} from "#outer-public-mirror"
import {
  compileTool,
  describeTarball,
  PackedTarballSchema,
  packTool,
  readToolManifest,
  sha256,
  TOOL_TARGETS,
  type MacExecutable,
  type ToolPackaging,
} from "#outer-tool-packages"

const NOTARY_PROFILE_DEFAULT = "outer-notarization"
const SOURCE_FOLDER = "source.git"
const RELEASE_FOLDER = "release"
const NPM_APPROVAL_MINUTES = 60
const STAGING_NPM = "11.15.0"
const STAGING_NODE = "22.14.0"
const UPLOAD_ATTEMPTS = 6

type Channel = "beta" | "stable"

type Check = {
  readonly name: string
  readonly detail: string
  readonly issue?: string
}

type ReleaseSigning =
  | { readonly kind: "test"; readonly key: KeyObject }
  | {
      readonly kind: "developer-id"
      readonly key: KeyObject
      readonly identity: string
      readonly notaryProfile: string
    }

export const registryArguments = (registry: string | undefined) =>
  registry === undefined ? [] : ["--registry", registry]

export const npmHolds = (input: {
  readonly repoRoot: string
  readonly name: string
  readonly version: string
  readonly registry?: string
}) =>
  Effect.gen(function* () {
    const viewed = yield* capture(
      "npm",
      [
        "view",
        "--prefer-online",
        `${input.name}@${input.version}`,
        "version",
        ...registryArguments(input.registry),
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (succeeded(viewed)) return viewed.stdout.trim() === input.version
    if (viewed.stderr.includes("E404")) return false
    return yield* Effect.fail(
      new Error(
        `npm could not say whether ${input.name} ${input.version} is published: ${viewed.stderr.trim()}`,
      ),
    )
  })

const StagedVersionsSchema = Schema.Array(
  Schema.Struct({ packageName: Schema.String, version: Schema.String }),
)

const npmStaged = (input: {
  readonly repoRoot: string
  readonly name: string
  readonly version: string
}) =>
  Effect.gen(function* () {
    const listed = yield* capture(
      "npm",
      ["stage", "list", input.name, "--json"],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(listed))
      return yield* Effect.fail(
        new Error(
          `npm could not list the staged versions of ${input.name}: ${listed.stderr.trim()}`,
        ),
      )
    const staged = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(StagedVersionsSchema),
    )(listed.stdout)
    return staged.some(
      (entry) =>
        entry.packageName === input.name && entry.version === input.version,
    )
  })

const releaseNumbers = (text: string) =>
  (/(\d+)\.(\d+)\.(\d+)/u.exec(text)?.slice(1) ?? []).map(Number)

const atLeast = (found: string, floor: string) => {
  const held = releaseNumbers(found)
  const wanted = releaseNumbers(floor)
  if (held.length !== wanted.length) return false
  const differing = wanted.findIndex((part, index) => held[index] !== part)
  return differing === -1 || (held[differing] ?? 0) > (wanted[differing] ?? 0)
}

export const npmStagingCheck = (repoRoot: string) =>
  Effect.gen(function* () {
    const tools = { cwd: repoRoot, purpose: "release_publisher" } as const
    const npm = (yield* capture("npm", ["--version"], tools)).stdout.trim()
    const node = (yield* capture("node", ["--version"], tools)).stdout.trim()
    const detail = `npm ${npm === "" ? "missing" : npm} on Node ${node === "" ? "missing" : node}`
    return atLeast(npm, STAGING_NPM) && atLeast(node, STAGING_NODE)
      ? ({ name: "npm staged publishing", detail } satisfies Check)
      : ({
          name: "npm staged publishing",
          detail,
          issue: `Staging packages needs npm ${STAGING_NPM} or later on Node ${STAGING_NODE} or later: npm install -g npm@11 (npm 12 needs Node 22.22 or later).`,
        } satisfies Check)
  })

const awaitNpm = (input: {
  readonly repoRoot: string
  readonly names: ReadonlyArray<string>
  readonly version: string
  readonly registry?: string
  readonly staging: boolean
  readonly rerun: string
}) =>
  Effect.gen(function* () {
    const deadline = Date.now() + NPM_APPROVAL_MINUTES * 60_000
    let waiting = input.names
    let told = ""
    while (Date.now() < deadline) {
      const unseen: Array<string> = []
      for (const name of waiting)
        if (
          !(yield* npmHolds({
            repoRoot: input.repoRoot,
            name,
            version: input.version,
            ...(input.registry === undefined
              ? {}
              : { registry: input.registry }),
          }))
        )
          unseen.push(name)
      waiting = unseen
      if (waiting.length === 0) return
      const listed = waiting.map((name) => `${name}@${input.version}`)
      if (listed.join() !== told)
        yield* Effect.log(
          told === "" && input.staging
            ? [
                `Approve the ${String(listed.length)} staged versions together on npmjs.com: in your account settings open Staged Packages, add each to the batch, approve it and complete its one 2FA challenge.`,
                `Waiting up to ${String(NPM_APPROVAL_MINUTES)} minutes for npm to show: ${listed.join(", ")}`,
              ].join("\n")
            : `Waiting for npm to show: ${listed.join(", ")}`,
        )
      told = listed.join()
      yield* Effect.sleep("15 seconds")
    }
    yield* Effect.fail(
      new Error(
        `npm does not show ${waiting.map((name) => `${name}@${input.version}`).join(", ")} after ${String(NPM_APPROVAL_MINUTES)} minutes. ${input.staging ? "They stay staged: approve them on npmjs.com, then finish" : "Check them with npm view, then finish"} with ${input.rerun}.`,
      ),
    )
  })

export const publishToNpm = (input: {
  readonly repoRoot: string
  readonly name: string
  readonly version: string
  readonly packages: ReadonlyArray<{
    readonly name: string
    readonly tarball: string
  }>
  readonly distTag?: string
  readonly registry?: string
  readonly rerun: string
}) =>
  Effect.gen(function* () {
    const tools = {
      cwd: input.repoRoot,
      purpose: "release_publisher",
    } as const
    const staging = input.registry === undefined
    const ordered = [
      ...input.packages.filter((entry) => entry.name !== input.name),
      ...input.packages.filter((entry) => entry.name === input.name),
    ]
    const held = (name: string) =>
      npmHolds({
        repoRoot: input.repoRoot,
        name,
        version: input.version,
        ...(input.registry === undefined ? {} : { registry: input.registry }),
      })
    const staged = (name: string) =>
      staging
        ? npmStaged({ repoRoot: input.repoRoot, name, version: input.version })
        : Effect.succeed(false)
    const sent = (name: string) =>
      held(name).pipe(
        Effect.flatMap((published) =>
          published ? Effect.succeed(true) : staged(name),
        ),
      )
    for (const entry of ordered) {
      if (yield* held(entry.name)) {
        yield* Effect.log(`${entry.name}@${input.version} is already on npm.`)
        continue
      }
      if (yield* staged(entry.name)) {
        yield* Effect.log(`${entry.name}@${input.version} is already staged.`)
        continue
      }
      yield* run(
        `${staging ? "Staging" : "Publishing"} ${entry.name}@${input.version} on npm`,
        "npm",
        [
          ...(staging ? ["stage"] : []),
          "publish",
          entry.tarball,
          "--access",
          "public",
          ...(input.distTag === undefined ? [] : ["--tag", input.distTag]),
          ...registryArguments(input.registry),
        ],
        tools,
      ).pipe(
        Effect.catch((failure) =>
          sent(entry.name).pipe(
            Effect.delay("15 seconds"),
            Effect.matchEffect({
              onFailure: (unseen) =>
                Effect.fail(
                  new Error(
                    `${staging ? "npm stage publish" : "npm publish"} ${entry.name}@${input.version} failed: ${failure.message}\nnpm could not tell whether it went anyway: ${unseen.message}`,
                  ),
                ),
              onSuccess: (went) =>
                went
                  ? Effect.log(
                      `${entry.name}@${input.version} reached npm anyway.`,
                    )
                  : Effect.fail(failure),
            }),
          ),
        ),
      )
    }
    yield* awaitNpm({
      repoRoot: input.repoRoot,
      names: ordered.map((entry) => entry.name),
      version: input.version,
      ...(input.registry === undefined ? {} : { registry: input.registry }),
      staging,
      rerun: input.rerun,
    })
  })

export const tagRelease = (input: {
  readonly repoRoot: string
  readonly destination: string
  readonly commit: string
  readonly tag: string
}) =>
  Effect.gen(function* () {
    const listed = yield* capture(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "ls-remote",
        "--tags",
        input.destination,
        `refs/tags/${input.tag}`,
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(listed))
      return yield* Effect.fail(
        new Error(
          `${input.destination} cannot be read: ${listed.stderr.trim()}`,
        ),
      )
    const existing = listed.stdout.trim().split("\t")[0] ?? ""
    if (existing === input.commit) return false
    if (existing !== "")
      return yield* Effect.fail(
        new Error(
          `${input.tag} already names ${existing.slice(0, 10)} in ${input.destination}, not this snapshot ${input.commit.slice(0, 10)}.`,
        ),
      )
    yield* tagPublicMirror(input)
    return true
  })

export const uncommittedInputs = (
  repoRoot: string,
  inputs: ReadonlyArray<string>,
) =>
  capture("git", ["status", "--porcelain", "--", ...inputs], {
    cwd: repoRoot,
    purpose: "artifact_builder",
  }).pipe(
    Effect.flatMap((result) =>
      succeeded(result)
        ? Effect.succeed(result.stdout.trimEnd())
        : Effect.fail(
            new Error(
              `git status failed while checking uncommitted inputs: ${result.stderr.trim()}`,
            ),
          ),
    ),
  )

const signMacExecutables = (input: {
  readonly repoRoot: string
  readonly stage: string
  readonly signing: ReleaseSigning
  readonly notarizeAs: string
  readonly executables: ReadonlyArray<MacExecutable>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const tools = { cwd: input.repoRoot, purpose: "artifact_builder" } as const
    const mac = input.executables.filter(
      (executable) => TOOL_TARGETS[executable.target].os === "darwin",
    )
    for (const executable of mac) {
      yield* run(
        `Signing ${executable.named}`,
        "codesign",
        [
          "--force",
          "--options",
          "runtime",
          ...(executable.entitlements === undefined
            ? []
            : [
                "--entitlements",
                path.resolve(input.repoRoot, executable.entitlements),
              ]),
          "--sign",
          input.signing.kind === "developer-id" ? input.signing.identity : "-",
          ...(input.signing.kind === "developer-id" ? ["--timestamp"] : []),
          executable.file,
        ],
        tools,
      )
      yield* run(
        `Verifying the signature of ${executable.named}`,
        "codesign",
        ["--verify", "--strict", executable.file],
        tools,
      )
    }
    const here = `${process.platform}-${process.arch}`
    const translates =
      here === "darwin-arm64" &&
      succeeded(yield* capture("arch", ["-x86_64", "/usr/bin/true"], tools))
    for (const executable of mac) {
      if (executable.runs === undefined) continue
      if (executable.target === here)
        yield* run(
          `Running the signed ${executable.named}`,
          executable.file,
          executable.runs,
          tools,
        )
      else if (executable.target === "darwin-x64" && translates)
        yield* run(
          `Running the signed ${executable.named} under Rosetta`,
          "arch",
          ["-x86_64", executable.file, ...executable.runs],
          tools,
        )
    }
    if (input.signing.kind !== "developer-id" || mac.length === 0) return
    const folder = path.join(input.stage, "notarize", input.notarizeAs)
    yield* fs.makeDirectory(folder, { recursive: true })
    for (const [index, executable] of mac.entries())
      yield* fs.copyFile(
        executable.file,
        path.join(folder, `${String(index)}-${path.basename(executable.file)}`),
      )
    const archive = path.join(
      input.stage,
      "notarize",
      `${input.notarizeAs}.zip`,
    )
    yield* run(
      "Archiving the Mac executables for notarization",
      "ditto",
      ["-c", "-k", "--keepParent", folder, archive],
      tools,
    )
    const notarizationResult = yield* capture(
      "xcrun",
      [
        "notarytool",
        "submit",
        archive,
        "--keychain-profile",
        input.signing.notaryProfile,
        "--output-format",
        "json",
        "--wait",
      ],
      tools,
    )
    if (!succeeded(notarizationResult)) {
      yield* Effect.fail(
        new Error(
          `Notarizing the Mac executables failed: ${notarizationResult.stderr.trim() || notarizationResult.stdout.trim()}`,
        ),
      )
      return
    }
    const verdict = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(
        Schema.Struct({
          status: Schema.String,
          id: Schema.optional(Schema.String),
        }),
      ),
    )(notarizationResult.stdout).pipe(
      Effect.mapError(
        (cause) =>
          new Error(
            `Could not parse Apple notarytool verdict: ${notarizationResult.stdout.trim()}`,
            { cause },
          ),
      ),
    )
    if (verdict.status !== "Accepted") {
      yield* Effect.fail(
        new Error(
          `Apple notarization was not accepted (status: ${verdict.status}${verdict.id ? `, id: ${verdict.id}; inspect with xcrun notarytool log ${verdict.id} --keychain-profile ${input.signing.notaryProfile}` : ""}).`,
        ),
      )
      return
    }
  })

export type ToolPublishing = {
  readonly packaging: ToolPackaging
  readonly script: string
  readonly signingKeyItem: string
  readonly releaseInputs: ReadonlyArray<string>
  readonly releaseHoldsTarballs: boolean
  readonly mirrorSource: MirrorSource
  readonly readRepository: (root: string) => { readonly fullName: string }
}

const usage = (script: string) =>
  [
    `Usage: bun run ${script} -- beta|stable [--to <empty folder> [--mirror <bare repository>] [--unsigned-test-build]] [--version <version>] [--resume <version>] [--yes]`,
    "       --to writes the publication into a folder and uploads nothing; the source snapshot goes to <folder>/source.git unless --mirror names another",
    "       --mirror names a local bare repository, as a path or a file:// URL, for a trial; it takes no other destination",
    "       --unsigned-test-build, with --to, signs with a throwaway key and an ad-hoc code signature and does not notarize",
    "       without it, even with --to, the Mac executables are signed with Developer ID and sent to Apple's notary service",
    "       --resume <version> finishes a publication that stopped, from the folder its first run kept",
    "       before building it asks whether to go on when the run sends anything out: the Mac executables to Apple's notary service, the snapshot to a repository other than <folder>/source.git, or the release and the npm packages; --yes answers yes",
  ].join("\n")

const parseOptions = (script: string, argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const USAGE = usage(script)
    const parsed = yield* Effect.try({
      try: () =>
        parseArgs({
          args: argv.filter((argument) => argument !== "--"),
          allowPositionals: true,
          options: {
            to: { type: "string" },
            mirror: { type: "string" },
            version: { type: "string" },
            resume: { type: "string" },
            "unsigned-test-build": { type: "boolean" },
            yes: { type: "boolean" },
          },
        }),
      catch: (cause) =>
        new Error(
          `${cause instanceof Error ? cause.message : String(cause)}\n${USAGE}`,
        ),
    })
    const [channel, ...rest] = parsed.positionals
    if ((channel !== "beta" && channel !== "stable") || rest.length > 0)
      return yield* Effect.fail(new Error(USAGE))
    const unsignedTestBuild = parsed.values["unsigned-test-build"] === true
    if (unsignedTestBuild && parsed.values.to === undefined)
      return yield* Effect.fail(
        new Error(
          `--unsigned-test-build signs with a throwaway key, so it publishes only into a folder: pass --to <folder>.\n${USAGE}`,
        ),
      )
    const { to, mirror, resume } = parsed.values
    if (mirror !== undefined && to === undefined)
      return yield* Effect.fail(
        new Error(
          `--mirror takes the snapshot of a trial publication, so it needs --to <folder>; a publication without --to goes to the public repository.\n${USAGE}`,
        ),
      )
    if (
      resume !== undefined &&
      (to !== undefined ||
        unsignedTestBuild ||
        parsed.values.version !== undefined)
    )
      return yield* Effect.fail(
        new Error(
          `--resume finishes a publication its first run kept; it takes no --to, --unsigned-test-build or --version.\n${USAGE}`,
        ),
      )
    const version = parsed.values.version ?? resume
    if (
      version !== undefined &&
      !(
        channel === "beta" ? /^\d+\.\d+\.\d+-beta\.\d+$/u : /^\d+\.\d+\.\d+$/u
      ).test(version)
    )
      return yield* Effect.fail(
        new Error(
          `--version ${version} is not a ${channel} version (${channel === "beta" ? "x.y.z-beta.n" : "x.y.z"}).`,
        ),
      )
    return {
      channel: channel satisfies Channel,
      to,
      mirror,
      resume,
      version,
      unsignedTestBuild,
      yes: parsed.values.yes === true,
    }
  })

const pemText = (value: string) => {
  const text = value.trim()
  if (text.startsWith("-----BEGIN")) return text
  return Buffer.from(text, "base64").toString("utf8").trim()
}

const publicPem = (key: KeyObject) =>
  createPublicKey(key).export({ type: "spki", format: "pem" }).toString()

const sameKey = (left: string, right: string) => {
  try {
    const leftKey = createPublicKey(left)
    const rightKey = createPublicKey(right)
    if (
      leftKey.asymmetricKeyType !== "ed25519" ||
      rightKey.asymmetricKeyType !== "ed25519"
    ) {
      return false
    }
    return leftKey
      .export({ type: "spki", format: "der" })
      .equals(rightKey.export({ type: "spki", format: "der" }))
  } catch {
    return false
  }
}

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

type Names = {
  readonly command: string
  readonly keyItem: string
  readonly pinnedKey: string
  readonly keyFile: string
  readonly publications: string
}

const namesOf = (tool: ToolPublishing): Names => ({
  command: tool.packaging.command,
  keyItem: tool.signingKeyItem,
  pinnedKey: `${tool.packaging.source}/release-signing-key.pem`,
  keyFile: `${tool.packaging.command}-signing-key.pem`,
  publications: `.cache/outer/${tool.packaging.command}-publications`,
})

const keychainSigningKey = (repoRoot: string, names: Names) =>
  Effect.gen(function* () {
    const result = yield* capture(
      "security",
      ["find-generic-password", "-s", names.keyItem, "-w"],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
    if (!succeeded(result)) return Option.none<KeyObject>()
    const key = yield* Effect.try({
      try: () => createPrivateKey(pemText(result.stdout)),
      catch: () =>
        new Error(
          `The Keychain item ${names.keyItem} does not hold a PEM private key.`,
        ),
    })
    return key.asymmetricKeyType === "ed25519"
      ? Option.some(key)
      : yield* Effect.fail(
          new Error(
            `The Keychain item ${names.keyItem} holds a ${String(key.asymmetricKeyType)} key, not ed25519.`,
          ),
        )
  })

const toolCheck = (
  repoRoot: string,
  name: string,
  command: string,
  args: ReadonlyArray<string>,
  issue: string,
) =>
  capture(command, args, { cwd: repoRoot, purpose: "artifact_builder" }).pipe(
    Effect.map(
      (result): Check =>
        succeeded(result)
          ? { name, detail: result.stdout.trim().split("\n")[0] ?? "" }
          : { name, detail: result.stderr.trim().split("\n")[0] ?? "", issue },
    ),
  )

const signingChecks = (repoRoot: string, names: Names) =>
  Effect.gen(function* () {
    const identities = yield* capture(
      "security",
      ["find-identity", "-v", "-p", "codesigning"],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
    const developerIdMatches = succeeded(identities)
      ? [
          ...identities.stdout.matchAll(
            /^\s*\d+\)\s+([0-9A-F]{40})\s+"(Developer ID Application: [^"]+)"/gmu,
          ),
        ].map((match) => ({
          fingerprint: match[1]!,
          name: match[2]!,
        }))
      : []
    const identity = Option.getOrElse(
      yield* optionalConfig("APPLE_SIGN_IDENTITY"),
      () => developerIdMatches[0]?.name ?? "",
    )
    const matchedDeveloperId =
      identity !== "" &&
      developerIdMatches.some(
        (entry) =>
          entry.name === identity ||
          entry.fingerprint.toUpperCase() === identity.toUpperCase(),
      )
    const notaryProfile = Option.getOrElse(
      yield* optionalConfig("APPLE_KEYCHAIN_PROFILE"),
      () => NOTARY_PROFILE_DEFAULT,
    )
    const history = yield* capture(
      "xcrun",
      [
        "notarytool",
        "history",
        "--keychain-profile",
        notaryProfile,
        "--output-format",
        "json",
      ],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const key = yield* keychainSigningKey(repoRoot, names).pipe(Effect.result)
    const pinned = yield* fs
      .readFileString(path.join(repoRoot, names.pinnedKey))
      .pipe(Effect.option)
    const held =
      key._tag === "Success" && Option.isSome(key.success)
        ? publicPem(key.success.value)
        : undefined
    const checks: Array<Check> = [
      matchedDeveloperId
        ? { name: "Developer ID Application", detail: identity }
        : {
            name: "Developer ID Application",
            detail: "no Developer ID Application identity in the keychain",
            issue:
              "Import the Developer ID Application certificate and its key into the login keychain, or set APPLE_SIGN_IDENTITY to one that is there.",
          },
      succeeded(history)
        ? {
            name: "Notarization credentials",
            detail: `notarytool keychain profile ${notaryProfile}`,
          }
        : {
            name: "Notarization credentials",
            detail: `no notarytool keychain profile ${notaryProfile}`,
            issue: `Run xcrun notarytool store-credentials ${notaryProfile} --apple-id <id> --team-id <team> (or set APPLE_KEYCHAIN_PROFILE to an existing profile).`,
          },
      key._tag === "Success" && Option.isSome(key.success)
        ? {
            name: "Manifest signing key",
            detail: `Keychain item ${names.keyItem}`,
          }
        : {
            name: "Manifest signing key",
            detail:
              key._tag === "Failure"
                ? key.failure.message
                : `no Keychain item ${names.keyItem}`,
            issue: `Store an Ed25519 private key for ${names.command} manifests: security add-generic-password -U -a outer-release -s ${names.keyItem} -w "$(base64 -i ${names.command}-private.pem)"`,
          },
      held !== undefined && Option.isSome(pinned) && sameKey(pinned.value, held)
        ? { name: "Pinned public key", detail: names.pinnedKey }
        : {
            name: "Pinned public key",
            detail: Option.isNone(pinned)
              ? `no ${names.pinnedKey}`
              : `${names.pinnedKey} is not the Keychain key's public half`,
            issue: `Commit the signing key's public half as ${names.pinnedKey} (openssl pkey -in ${names.command}-private.pem -pubout), so the repository names the key that signs its manifests.`,
          },
    ]
    const signing: ReleaseSigning | undefined =
      checks.every((check) => check.issue === undefined) &&
      key._tag === "Success" &&
      Option.isSome(key.success)
        ? {
            kind: "developer-id",
            key: key.success.value,
            identity,
            notaryProfile,
          }
        : undefined
    return { checks, signing }
  })

const publishingChecks = (repoRoot: string, repository: string) =>
  Effect.all([
    toolCheck(
      repoRoot,
      "GitHub",
      "gh",
      [
        "repo",
        "view",
        repository,
        "--json",
        "nameWithOwner",
        "--jq",
        ".nameWithOwner",
      ],
      `Create ${repository} on GitHub and sign gh in with access to it.`,
    ),
    toolCheck(
      repoRoot,
      "npm",
      "npm",
      ["whoami"],
      "Sign npm in (npm login) with an account that may publish to @outermachines.",
    ),
    npmStagingCheck(repoRoot),
  ])

const nextVersion = (input: {
  readonly repoRoot: string
  readonly destination: string
  readonly emptyDestination?: boolean
  readonly channel: Channel
  readonly base: string
  readonly named: string | undefined
  readonly manifestFile: string
}) =>
  Effect.gen(function* () {
    const tags = new Set(
      input.emptyDestination
        ? []
        : yield* mirrorTags({
            repoRoot: input.repoRoot,
            destination: input.destination,
          }),
    )
    const base = input.named?.replace(/-.*$/u, "") ?? input.base
    if (input.channel === "beta" && tags.has(`v${base}`))
      return yield* Effect.fail(
        new Error(
          `${base} is already released as stable; raise the version in ${input.manifestFile} before the next beta.`,
        ),
      )
    const betas = [...tags].flatMap((tag) => {
      const number = new RegExp(
        `^v${base.replaceAll(".", "\\.")}-beta\\.(\\d+)$`,
        "u",
      ).exec(tag)?.[1]
      return number === undefined ? [] : [Number(number)]
    })
    const version =
      input.named ??
      (input.channel === "beta"
        ? `${base}-beta.${Math.max(0, ...betas) + 1}`
        : base)
    return tags.has(`v${version}`)
      ? yield* Effect.fail(
          new Error(
            `${input.destination} already has the tag v${version}; raise the version in ${input.manifestFile} or pass --version.`,
          ),
        )
      : version
  })

const GitHubReleaseViewSchema = Schema.fromJsonString(
  Schema.Struct({
    isDraft: Schema.Boolean,
    isPrerelease: Schema.Boolean,
    targetCommitish: Schema.String,
    assets: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
)

type ReleaseView =
  | { readonly state: "absent" }
  | {
      readonly state: "draft" | "published"
      readonly isPrerelease: boolean
      readonly targetCommitish: string
      readonly assets: ReadonlyArray<string>
    }

const releaseState = (repoRoot: string, repository: string, tag: string) =>
  capture(
    "gh",
    [
      "release",
      "view",
      tag,
      "--repo",
      repository,
      "--json",
      "isDraft,isPrerelease,targetCommitish,assets",
    ],
    { cwd: repoRoot, purpose: "release_publisher" },
  ).pipe(
    Effect.flatMap((result) => {
      if (succeeded(result))
        return Schema.decodeUnknownEffect(GitHubReleaseViewSchema)(
          result.stdout,
        ).pipe(
          Effect.map(
            (parsed): ReleaseView => ({
              state: parsed.isDraft ? "draft" : "published",
              isPrerelease: parsed.isPrerelease,
              targetCommitish: parsed.targetCommitish,
              assets: parsed.assets.map((entry) => entry.name),
            }),
          ),
        )
      return /release not found/iu.test(result.stderr)
        ? Effect.succeed<ReleaseView>({ state: "absent" })
        : Effect.fail(
            new Error(
              `Could not tell whether ${repository} has the release ${tag}: ${result.stderr.trim()}`,
            ),
          )
    }),
  )

const ReleaseFileSchema = Schema.Struct({
  file: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)),
  bytes: Schema.Number,
  sha256: Schema.String,
})

const PublicationSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  channel: Schema.Literals(["beta", "stable"]),
  npmTag: Schema.String,
  tag: Schema.String,
  repository: Schema.String,
  online: Schema.Boolean,
  destination: Schema.String,
  sourceCommit: Schema.String,
  snapshotCommit: Schema.String,
  signed: Schema.String,
  tarballs: Schema.Array(PackedTarballSchema),
  releaseFiles: Schema.Array(ReleaseFileSchema),
})

type Publication = typeof PublicationSchema.Type

const manifestFile = (names: Names, folder: string, version: string) =>
  Path.Path.pipe(
    Effect.map((path) => path.join(folder, `${names.command}-${version}.json`)),
  )

const readPublication = (
  names: Names,
  folder: string,
  version: string,
  expectedPublicKeyPem?: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = yield* manifestFile(names, folder, version)
    const bytes = yield* fs.readFile(file)
    const signature = Buffer.from(
      (yield* fs.readFileString(`${file}.sig`)).trim(),
      "base64",
    )
    const keyText = yield* fs.readFileString(path.join(folder, names.keyFile))
    if (
      expectedPublicKeyPem !== undefined &&
      !sameKey(expectedPublicKeyPem, keyText)
    ) {
      return yield* Effect.fail(
        new Error(
          `${folder}'s manifest is signed by a key that is not ${names.pinnedKey}.`,
        ),
      )
    }
    const verified = yield* Effect.try({
      try: () => {
        const publicKey = createPublicKey(keyText)
        return (
          publicKey.asymmetricKeyType === "ed25519" &&
          signature.byteLength === 64 &&
          verify(null, bytes, publicKey, signature)
        )
      },
      catch: (cause) =>
        new Error(
          `${path.join(folder, names.keyFile)} cannot verify ${file}.sig: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    })
    if (!verified)
      return yield* Effect.fail(new Error(`${file}.sig does not verify.`))
    const publication = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(PublicationSchema),
    )(new TextDecoder().decode(bytes))
    for (const entry of publication.tarballs) {
      const held = sha256(
        yield* fs.readFile(path.join(folder, "npm", entry.file)),
      )
      if (held !== entry.sha256)
        return yield* Effect.fail(
          new Error(
            `${entry.file} in ${folder} is not the tarball the manifest names.`,
          ),
        )
    }
    const releaseFiles: Array<string> = []
    for (const entry of publication.releaseFiles) {
      const file = path.join(folder, RELEASE_FOLDER, entry.file)
      if (sha256(yield* fs.readFile(file)) !== entry.sha256)
        return yield* Effect.fail(
          new Error(`${file} is not the release file the manifest names.`),
        )
      releaseFiles.push(file)
    }
    return {
      publication,
      manifest: [file, `${file}.sig`, path.join(folder, names.keyFile)],
      releaseFiles,
      npmFolder: path.join(folder, "npm"),
    }
  })

const writeSignedManifest = (input: {
  readonly names: Names
  readonly folder: string
  readonly publication: Publication
  readonly key: KeyObject
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = yield* manifestFile(
      input.names,
      input.folder,
      input.publication.version,
    )
    const bytes = new TextEncoder().encode(
      `${JSON.stringify(input.publication, null, 2)}\n`,
    )
    yield* fs.writeFileString(
      path.join(input.folder, input.names.keyFile),
      publicPem(input.key),
    )
    yield* fs.writeFileString(
      `${file}.sig`,
      `${sign(null, bytes, input.key).toString("base64")}\n`,
    )
    yield* fs.writeFile(`${file}.part`, bytes)
    yield* fs.rename(`${file}.part`, file)
    return yield* readPublication(
      input.names,
      input.folder,
      input.publication.version,
    )
  })

const uploadReleaseAsset = (input: {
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
      if (succeeded(result)) return
      if (attempt === UPLOAD_ATTEMPTS)
        yield* Effect.fail(
          new Error(
            `Uploading ${input.file} to ${input.tag} failed in ${UPLOAD_ATTEMPTS} attempts: ${result.stderr.trim()}`,
          ),
        )
      const wait = 10 * 2 ** (attempt - 1)
      yield* Effect.logWarning(
        `Uploading ${input.file} to ${input.tag} failed (attempt ${attempt} of ${UPLOAD_ATTEMPTS}), trying again in ${wait} s: ${result.stderr.trim()}`,
      )
      yield* Effect.sleep(Duration.seconds(wait))
    }
  })

const finishOnline = (input: {
  readonly repoRoot: string
  readonly command: string
  readonly script: string
  readonly releaseHoldsTarballs: boolean
  readonly publication: Publication
  readonly manifest: ReadonlyArray<string>
  readonly releaseFiles: ReadonlyArray<string>
  readonly npmFolder: string
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const { publication } = input
    const tools = {
      cwd: input.repoRoot,
      purpose: "release_publisher",
    } as const
    const assets = [
      ...input.manifest,
      ...input.releaseFiles,
      ...(input.releaseHoldsTarballs
        ? publication.tarballs.map((entry) =>
            path.join(input.npmFolder, entry.file),
          )
        : []),
    ]
    const existing = yield* releaseState(
      input.repoRoot,
      publication.repository,
      publication.tag,
    )
    const state = existing.state
    if (existing.state !== "absent") {
      if (existing.targetCommitish !== publication.snapshotCommit) {
        yield* Effect.fail(
          new Error(
            `Existing release ${publication.tag} in ${publication.repository} targets ${existing.targetCommitish}, not snapshot ${publication.snapshotCommit}.`,
          ),
        )
      }
      const expectedPrerelease = publication.channel === "beta"
      if (existing.isPrerelease !== expectedPrerelease) {
        yield* Effect.fail(
          new Error(
            `Existing release ${publication.tag} in ${publication.repository} has isPrerelease=${String(existing.isPrerelease)}, expected ${String(expectedPrerelease)}.`,
          ),
        )
      }
      if (existing.state === "draft") {
        const allowedNames = new Set(
          assets.map((asset) => path.basename(asset)),
        )
        const unexpected = existing.assets.filter(
          (name) => !allowedNames.has(name),
        )
        if (unexpected.length > 0) {
          yield* Effect.fail(
            new Error(
              `Existing draft release ${publication.tag} holds unexpected assets: ${unexpected.join(", ")}.`,
            ),
          )
        }
      }
    }
    if (state === "absent")
      yield* run(
        `Making the draft release ${publication.tag} in ${publication.repository}`,
        "gh",
        [
          "release",
          "create",
          publication.tag,
          "--repo",
          publication.repository,
          "--draft",
          "--target",
          publication.snapshotCommit,
          "--title",
          `${input.command} ${publication.version}`,
          "--notes",
          `npm install -g ${publication.name}@${publication.version}`,
          ...(publication.channel === "beta" ? ["--prerelease"] : []),
        ],
        tools,
      )
    if (state !== "published")
      for (const [index, asset] of assets.entries()) {
        yield* Effect.log(
          `Uploading ${index + 1} of ${assets.length} to ${publication.tag}: ${path.basename(asset)}`,
        )
        yield* uploadReleaseAsset({
          repoRoot: input.repoRoot,
          repository: publication.repository,
          tag: publication.tag,
          file: asset,
        })
      }
    yield* publishToNpm({
      repoRoot: input.repoRoot,
      name: publication.name,
      version: publication.version,
      distTag: publication.npmTag,
      packages: publication.tarballs.map((entry) => ({
        name: entry.package,
        tarball: path.join(input.npmFolder, entry.file),
      })),
      rerun: `bun run ${input.script} -- ${publication.channel} --resume ${publication.version}`,
    })
    if (publication.channel === "stable") {
      const betaTag = yield* capture(
        "npm",
        ["view", "--prefer-online", publication.name, "dist-tags.beta"],
        tools,
      )
      if (
        !(succeeded(betaTag) && betaTag.stdout.trim() === publication.version)
      )
        yield* run(
          `Pointing the npm tag beta of ${publication.name} at ${publication.version}`,
          "npm",
          [
            "dist-tag",
            "add",
            `${publication.name}@${publication.version}`,
            "beta",
          ],
          tools,
        )
    }
    if (state !== "published")
      yield* run(
        `Publishing the release ${publication.tag}, which makes its tag`,
        "gh",
        [
          "release",
          "edit",
          publication.tag,
          "--repo",
          publication.repository,
          "--draft=false",
          ...(publication.channel === "beta" ? ["--prerelease"] : ["--latest"]),
        ],
        tools,
      )
    if (publication.channel === "stable") {
      yield* promotePublicMirror({
        repoRoot: input.repoRoot,
        destination: publicMirrorDestination({
          fullName: publication.repository,
        }),
        commit: publication.snapshotCommit,
        push: true,
      })
      yield* makeStableBranchDefault({
        repoRoot: input.repoRoot,
        repository: publication.repository,
      })
    }
    yield* Effect.log(
      `Published ${publication.name} ${publication.version} to npm (${publication.npmTag}) and https://github.com/${publication.repository}/releases/tag/${publication.tag}.`,
    )
  })

const listReleaseFiles = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (!(yield* fs.exists(folder))) return []
    const files: Array<typeof ReleaseFileSchema.Type> = []
    for (const file of (yield* fs.readDirectory(folder)).toSorted()) {
      const bytes = yield* fs.readFile(path.join(folder, file))
      files.push({ file, bytes: bytes.byteLength, sha256: sha256(bytes) })
    }
    return files
  })

const reportChecks = (checks: ReadonlyArray<Check>) =>
  Effect.gen(function* () {
    for (const check of checks)
      yield* Effect.log(
        `${check.issue === undefined ? "ok" : "missing"}  ${check.name}: ${check.detail}${check.issue === undefined ? "" : `\n      ${check.issue}`}`,
      )
    if (checks.some((check) => check.issue !== undefined))
      yield* Effect.fail(
        new Error("Nothing was built or sent: fix what is missing above."),
      )
  })

const resumePublication = (input: {
  readonly tool: ToolPublishing
  readonly names: Names
  readonly repoRoot: string
  readonly version: string
  readonly channel: Channel
  readonly yes: boolean
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const folder = path.join(
      input.repoRoot,
      input.names.publications,
      input.version,
    )
    if (
      !(yield* (yield* FileSystem.FileSystem).exists(
        yield* manifestFile(input.names, folder, input.version),
      ))
    )
      yield* Effect.fail(
        new Error(
          `${folder} holds no signed publication of ${input.version}; --resume finishes only a run that signed its manifest.`,
        ),
      )
    const fs = yield* FileSystem.FileSystem
    const pinned = yield* fs
      .readFileString(path.join(input.repoRoot, input.names.pinnedKey))
      .pipe(Effect.option)
    if (Option.isNone(pinned)) {
      yield* Effect.fail(
        new Error(
          `There is no ${input.names.pinnedKey}, so the key that signed ${folder}'s manifest cannot be checked.`,
        ),
      )
      return
    }
    const kept = yield* readPublication(
      input.names,
      folder,
      input.version,
      pinned.value,
    )
    const repository = input.tool.readRepository(input.repoRoot).fullName
    const manifest = yield* readToolManifest(input.tool.packaging)
    const held = kept.publication
    const compared: ReadonlyArray<
      readonly [string, string | boolean, string | boolean]
    > = [
      ["name", held.name, manifest.name],
      ["version", held.version, input.version],
      ["channel", held.channel, input.channel],
      ["npmTag", held.npmTag, input.channel === "beta" ? "beta" : "latest"],
      ["tag", held.tag, `v${input.version}`],
      ["repository", held.repository, repository],
      ["online", held.online, true],
      [
        "destination",
        held.destination,
        publicMirrorDestination({ fullName: repository }),
      ],
    ]
    const differing = compared.flatMap(([field, found, wanted]) =>
      found === wanted
        ? []
        : [
            `${field} is ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`,
          ],
    )
    if (differing.length > 0)
      yield* Effect.fail(
        new Error(
          `${folder}'s manifest is not a public publication of ${manifest.name} ${input.version} on ${input.channel}: ${differing.join("; ")}. --resume finishes only a run that was publishing it.`,
        ),
      )
    if (kept.publication.signed !== "developer-id")
      yield* Effect.fail(
        new Error(
          `${folder} holds a publication signed ${kept.publication.signed}, not with Developer ID and the release key; only those are published.`,
        ),
      )
    yield* reportChecks(yield* publishingChecks(input.repoRoot, repository))
    if (!input.yes)
      yield* confirm(
        `Finish ${kept.publication.name} ${input.version} from ${folder}: the draft release ${kept.publication.tag} and whichever packages npm does not hold yet, staged for you to approve together on npmjs.com.`,
      )
    yield* finishOnline({
      repoRoot: input.repoRoot,
      command: input.tool.packaging.command,
      script: input.tool.script,
      releaseHoldsTarballs: input.tool.releaseHoldsTarballs,
      ...kept,
    })
  })

const publication = (tool: ToolPublishing) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = namesOf(tool)
    const repoRoot = path.resolve(import.meta.dirname, "..", "..")
    const options = yield* parseOptions(tool.script, process.argv.slice(2))
    if (options.resume !== undefined) {
      yield* resumePublication({
        tool,
        names,
        repoRoot,
        version: options.resume,
        channel: options.channel,
        yes: options.yes,
      })
      return
    }
    const to = options.to === undefined ? undefined : path.resolve(options.to)
    if (
      to !== undefined &&
      (yield* fs.exists(to)) &&
      (yield* fs.readDirectory(to)).length > 0
    )
      yield* Effect.fail(new Error(`${to} is not empty.`))
    const repository = tool.readRepository(repoRoot)
    const manifest = yield* readToolManifest(tool.packaging)
    const headResult = yield* capture("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      purpose: "artifact_builder",
    })
    if (!succeeded(headResult)) {
      yield* Effect.fail(
        new Error(`git rev-parse HEAD failed: ${headResult.stderr.trim()}`),
      )
      return
    }
    const sourceCommit = headResult.stdout.trim()
    const online = to === undefined
    const mirror =
      options.mirror === undefined
        ? undefined
        : yield* trialMirrorDestination({
            repoRoot,
            destination: options.mirror,
          })
    const destination =
      mirror ??
      (online
        ? publicMirrorDestination(repository)
        : path.join(to, SOURCE_FOLDER))
    const localMirror = !online && mirror === undefined

    const checks: Array<Check> = []
    const changed = yield* uncommittedInputs(repoRoot, tool.releaseInputs)
    if (!options.unsignedTestBuild && changed !== "")
      checks.push({
        name: "Source",
        detail: `uncommitted changes:\n${changed}`,
        issue: `Commit them first: a release builds ${sourceCommit.slice(0, 10)} as it is.`,
      })
    const signed = options.unsignedTestBuild
      ? undefined
      : yield* signingChecks(repoRoot, names)
    checks.push(...(signed?.checks ?? []))
    if (online)
      checks.push(...(yield* publishingChecks(repoRoot, repository.fullName)))
    if (!localMirror) {
      const mirrorIssue = yield* mirrorBranchesIssue({
        repoRoot,
        destination,
        promotes: options.channel === "stable",
      }).pipe(
        Effect.catch((cause) =>
          Effect.succeed(
            `${destination} cannot be read: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
        ),
      )
      checks.push(
        mirrorIssue === undefined
          ? { name: "Snapshot repository", detail: destination }
          : {
              name: "Snapshot repository",
              detail: destination,
              issue: mirrorIssue,
            },
      )
    }
    yield* reportChecks(checks)
    const version = yield* nextVersion({
      repoRoot,
      destination,
      emptyDestination: localMirror,
      channel: options.channel,
      base: manifest.version.replace(/-.*$/u, ""),
      named: options.version,
      manifestFile: `${tool.packaging.source}/package.json`,
    })
    const tag = `v${version}`
    const kept = path.join(repoRoot, names.publications, version)
    if (online) {
      const signedBefore = yield* fs.exists(
        yield* manifestFile(names, kept, version),
      )
      if (
        signedBefore ||
        (yield* releaseState(repoRoot, repository.fullName, tag)).state !==
          "absent" ||
        (yield* npmHolds({ repoRoot, name: manifest.name, version }))
      )
        yield* Effect.fail(
          new Error(
            `${version} was begun before: finish it with --resume ${version}, or pass another --version.`,
          ),
        )
      if (yield* fs.exists(kept))
        yield* Effect.fail(
          new Error(
            `${kept} holds a run that stopped before it signed its manifest, so nothing reached npm or a release; its snapshot may already be on ${MIRROR_BETA_BRANCH}, which the next run reuses. Remove ${kept} and run again.`,
          ),
        )
    }
    const signing: ReleaseSigning =
      signed?.signing ??
      ({
        kind: "test",
        key: generateKeyPairSync("ed25519").privateKey,
      } as const)
    const npmTag = options.channel === "beta" ? "beta" : "latest"
    const folder = to ?? kept
    const releaseFolder = path.join(folder, RELEASE_FOLDER)
    const plan = [
      `${manifest.name} ${version} (${options.channel}, npm tag ${npmTag}) from ${sourceCommit}, into ${folder}:`,
      ...(changed === ""
        ? []
        : [
            `  built from the working tree, whose changes the source snapshot of ${sourceCommit.slice(0, 10)} does not hold:\n${changed}`,
          ]),
      signing.kind === "developer-id"
        ? `  Mac executables signed by ${signing.identity} and sent to Apple's notary service (keychain profile ${signing.notaryProfile})`
        : "  Mac executables signed ad hoc, not notarized",
      `  source snapshot to ${destination} ${MIRROR_BETA_BRANCH}, ${online ? `released as ${tag}` : `tagged ${tag}`}${options.channel === "stable" ? `, which ${MIRROR_STABLE_BRANCH} fast-forwards to` : ""}`,
      online
        ? `  then the release ${tag} in ${repository.fullName} and the npm packages, staged with the tag ${npmTag} for you to approve together on npmjs.com with one 2FA challenge${options.channel === "stable" ? `, then ${manifest.name}'s tag beta, with one more` : ""}`
        : "  no release and no npm packages: nothing is uploaded",
    ].join("\n")
    if ((signing.kind === "developer-id" || !localMirror) && !options.yes)
      yield* confirm(plan)
    yield* fs.makeDirectory(folder, { recursive: true })
    if (localMirror)
      yield* run(
        `Making the snapshot repository ${destination}`,
        "git",
        ["init", "--quiet", "--bare", destination],
        { cwd: repoRoot, purpose: "release_publisher" },
      )

    const stage = yield* fs.makeTempDirectoryScoped({
      prefix: `${tool.packaging.command}-publish-`,
    })
    const binaries = yield* compileTool(
      tool.packaging,
      tool.packaging.targets,
      path.join(stage, "bin"),
      version,
    )
    const { tarballs } = yield* packTool(tool.packaging, {
      binaries,
      stage: path.join(stage, "packages"),
      packed: path.join(folder, "npm"),
      releaseVersion: version,
      release: {
        repository: repository.fullName,
        tag,
        folder: releaseFolder,
      },
      sign: (executables) =>
        signMacExecutables({
          repoRoot,
          stage,
          signing,
          notarizeAs: `${tool.packaging.command}-mac`,
          executables,
        }),
    })
    const releaseFiles = yield* listReleaseFiles(releaseFolder)

    const summary = [
      `Built ${manifest.name} ${version} (${options.channel}, npm tag ${npmTag}) from ${sourceCommit} into ${folder}:`,
      ...tarballs.map((entry) => `  ${describeTarball(entry)}`),
      ...releaseFiles.map(
        (entry) =>
          `  ${RELEASE_FOLDER}/${entry.file}: ${(entry.bytes / 1_048_576).toFixed(1)} MiB, sha256 ${entry.sha256}`,
      ),
      `  Mac executables ${signing.kind === "developer-id" ? `signed by ${signing.identity} and notarized` : "signed ad hoc, not notarized"}`,
    ].join("\n")
    yield* Effect.log(summary)

    const snapshot = yield* updatePublicMirror({
      repoRoot,
      sourceCommit,
      destination,
      title: `${tool.packaging.command} ${version}`,
      push: true,
      source: tool.mirrorSource,
    })
    const snapshotCommit =
      snapshot.commit ??
      (yield* Effect.fail(new Error(`${destination} took no snapshot.`)))
    const written = yield* writeSignedManifest({
      names,
      folder,
      key: signing.key,
      publication: {
        name: manifest.name,
        version,
        channel: options.channel,
        npmTag,
        tag,
        repository: repository.fullName,
        online,
        destination,
        sourceCommit,
        snapshotCommit,
        signed: signing.kind,
        tarballs,
        releaseFiles,
      },
    })

    if (online) {
      yield* finishOnline({
        repoRoot,
        command: tool.packaging.command,
        script: tool.script,
        releaseHoldsTarballs: tool.releaseHoldsTarballs,
        ...written,
      })
      return
    }
    yield* tagRelease({
      repoRoot,
      destination,
      commit: snapshotCommit,
      tag,
    })
    if (options.channel === "stable")
      yield* promotePublicMirror({
        repoRoot,
        destination,
        commit: snapshotCommit,
        push: true,
      })
    yield* Effect.log(
      [
        `Wrote ${String(tarballs.length)} npm packages to ${written.npmFolder} and the signed manifest ${written.manifest[0] ?? ""}; the snapshot ${snapshotCommit} is tagged ${tag} in ${destination}.`,
        `${
          localMirror
            ? "Nothing was uploaded or published."
            : `Nothing was uploaded or published; the snapshot and its tag went to ${destination} only.`
        }${signing.kind === "developer-id" ? " Apple's notary service received the Mac executables to notarize them, and its timestamp service their signatures." : ""}`,
      ].join("\n"),
    )
  })

export const publishTool = (tool: ToolPublishing) =>
  Effect.scoped(publication(tool))
