import type { AdapterFailure } from "@outermachines/holo/adapter"
import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import {
  type FolderKindProviderFailure,
  FolderKindProviderFailureSchema,
} from "@outer/services/folder-kind"
import type { ProtocolBoundaryValue } from "@outer/services/protocol"
import { unlandedCopyExcluded } from "@outermachines/holo/copy/task-copy-git"
import { foldingFolderPaths } from "@outer/services/sandbox"
import { CryptoHasher } from "bun"
import { Effect, Exit, Option, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"

export const HOLO_IDENTITY = {
  name: "Outer",
  email: "outer@localhost",
} as const

export const PERSON_SETTINGS_KEPT_MILLIS = 5 * 60 * 1000
export const VERSION_REFS = "refs/outer/versions/*"
export const KEPT_CHANGE_SETS = 32
export const STRAY_KEPT = 64

export const decodeSealedAs = Schema.decodeUnknownOption(
  Schema.Struct({ sealedAs: Schema.String }),
)

const decodeProviderFailure = Schema.decodeUnknownSync(
  FolderKindProviderFailureSchema,
)
export const decodeProviderFailureOption = Schema.decodeUnknownOption(
  FolderKindProviderFailureSchema,
)

export function providerFailure(
  code: FolderKindProviderFailure["code"],
  message: string,
  retryable = false,
): FolderKindProviderFailure {
  return decodeProviderFailure({
    _tag: "FolderKindProviderFailure",
    code,
    message,
    retryable,
  })
}

export function hostRefusalCode(refused: ProtocolBoundaryValue): string | null {
  const direct = Predicate.hasProperty(refused, "data") ? refused.data : null
  if (Predicate.hasProperty(direct, "code") && Predicate.isString(direct.code))
    return direct.code
  const refusal = Predicate.hasProperty(refused, "cause") ? refused.cause : null
  const data = Predicate.hasProperty(refusal, "data") ? refusal.data : null
  return Predicate.hasProperty(data, "code") && Predicate.isString(data.code)
    ? data.code
    : null
}

export function commandNotRunByHost(
  toolName: string,
  refused: ProtocolBoundaryValue,
): FolderKindProviderFailure {
  return providerFailure(
    "provider_failed",
    Predicate.isError(refused) && refused.message.trim()
      ? refused.message
      : `The host did not run the ${toolName} runtime-pack command.`,
    hostRefusalCode(refused) === "spawn_failed",
  )
}

export function unlessProviderDidNotRun<A>(answer: A) {
  return <E>(refusal: E): Effect.Effect<A, E> =>
    Option.exists(
      decodeProviderFailureOption(refusal),
      (failed) => failed.retryable,
    )
      ? Effect.fail(refusal)
      : Effect.succeed(answer)
}

export function providerAnswer<A, E, R>(asked: Effect.Effect<A, E, R>) {
  return asked.pipe(
    Effect.map(Option.some),
    Effect.catch(unlessProviderDidNotRun(Option.none<A>())),
  )
}

export function providerOutcome<A, E, R>(asked: Effect.Effect<A, E, R>) {
  return asked.pipe(
    Effect.map((value): Exit.Exit<A, E> => Exit.succeed(value)),
    Effect.catch((refusal) =>
      unlessProviderDidNotRun<Exit.Exit<A, E>>(Exit.fail(refusal))(refusal),
    ),
  )
}

export function withHolo<A, R>(
  effect: Effect.Effect<
    A,
    AdapterFailure | FolderKindProviderFailure | PlatformError,
    R
  >,
) {
  return effect.pipe(
    Effect.mapError((cause) =>
      Predicate.isTagged(cause, "FolderKindProviderFailure")
        ? cause
        : providerFailure(
            "provider_failed",
            cause.message,
            Predicate.isTagged(cause, "CommandFailed") && cause.exitCode === -1,
          ),
    ),
  )
}

export function settlementStagingRef(preparationId: string): string {
  return `refs/outer/prepared/${preparationId.replaceAll(":", "-")}`
}

export function versionRef(versionId: string): string {
  return `refs/outer/versions/${versionId.replace(/[^A-Za-z0-9._-]/gu, "-")}`
}

export function incomingVersionRefs(versionId: string): string {
  return `refs/outer/incoming/${versionId.replace(/[^A-Za-z0-9._-]/gu, "-")}/`
}

export function lineRefs(name: string): string {
  return `refs/outer/lines/${new CryptoHasher("sha256")
    .update(name)
    .digest("hex")
    .slice(0, 24)}/`
}

export function digestJson(value: ProtocolBoundaryValue) {
  return Effect.sync(
    () =>
      `sha256:${new CryptoHasher("sha256")
        .update(JSON.stringify(value))
        .digest("hex")}`,
  )
}

export function excludeUnlandedCopyIn(file: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const held = (yield* fileSystem.exists(file))
      ? yield* fileSystem.readFileString(file)
      : ""
    const lines = held.split("\n")
    const missing = unlandedCopyExcluded(ACCOUNT_COPY_DIRECTORY).filter(
      (excluded) => !lines.includes(excluded),
    )
    if (missing.length === 0) return
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
    yield* fileSystem.writeFileString(
      file,
      `${held}${held === "" || held.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`,
    )
  })
}

export function excludeAccountCopyWith<E, R>(
  root: string,
  revParseGitPath: (args: ReadonlyArray<string>) => Effect.Effect<string, E, R>,
) {
  return Effect.gen(function* () {
    const path = yield* Path
    yield* excludeUnlandedCopyIn(
      path.resolve(
        root,
        yield* revParseGitPath(["rev-parse", "--git-path", "info/exclude"]),
      ),
    )
  })
}

export function foldingPathsFromGit<E, R>(input: {
  readonly git: (args: ReadonlyArray<string>) => Effect.Effect<string, E, R>
  readonly canonical: string
  readonly tree: string
  readonly added?: ReadonlyArray<string>
  readonly listings?: ReadonlyMap<string, ReadonlyArray<string>>
}) {
  return Effect.gen(function* () {
    const listed = (args: ReadonlyArray<string>) =>
      input
        .git(args)
        .pipe(
          Effect.map((output) =>
            output.split("\0").filter((entry) => entry !== ""),
          ),
        )
    const added = new Set(
      input.added ??
        (yield* listed([
          "diff-tree",
          "-r",
          "-t",
          "-z",
          "--name-only",
          "--diff-filter=A",
          input.canonical,
          input.tree,
        ])),
    )
    const parentOf = (entry: string) => entry.split("/").slice(0, -1).join("/")
    const parents = new Set([...added].map(parentOf))
    const missingParents = [...parents].filter(
      (parent) => !input.listings?.has(parent),
    )
    const nested = missingParents.filter((parent) => parent !== "")
    const fetchedListings = [
      ...(missingParents.includes("")
        ? yield* listed(["ls-tree", "-z", "--name-only", input.tree])
        : []),
      ...(nested.length === 0
        ? []
        : yield* listed([
            "ls-tree",
            "-z",
            "--name-only",
            input.tree,
            "--",
            ...nested.map((parent) => `${parent}/`),
          ])),
    ]
    const byParent = new Map<string, Array<string>>()
    for (const parent of parents) {
      const cached = input.listings?.get(parent)
      if (cached !== undefined) byParent.set(parent, [...cached])
    }
    for (const entry of fetchedListings) {
      const parent = parentOf(entry)
      if (!parents.has(parent)) continue
      const listing = byParent.get(parent) ?? []
      listing.push(entry)
      byParent.set(parent, listing)
    }
    const paths: Array<string> = []
    for (const listing of byParent.values())
      paths.push(...foldingFolderPaths(listing, (entry) => added.has(entry)))
    return paths.sort()
  })
}

export function mergeOwnerCommitInCustody<E, R>(input: {
  readonly repoDir: string
  readonly custodyRoot: string
  readonly head: string
  readonly owners: string
  readonly targetRef: string
  readonly env: Readonly<Record<string, string>>
  readonly runGit: (options: {
    readonly cwd?: string
    readonly env?: Readonly<Record<string, string>>
    readonly untimed?: boolean
    readonly args: ReadonlyArray<string>
  }) => Effect.Effect<string, E, R>
  readonly listPaths: (
    cwd: string,
    args: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, E, R>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return yield* Effect.acquireUseRelease(
      fileSystem.makeTempDirectory({
        directory: input.custodyRoot,
        prefix: "owner-folder-",
      }),
      (root) =>
        Effect.gen(function* () {
          yield* input.runGit({
            untimed: true,
            args: ["clone", "--no-checkout", input.repoDir, root],
          })
          yield* input.runGit({
            untimed: true,
            cwd: root,
            args: ["checkout", "--detach", input.head],
          })
          const merged = yield* providerOutcome(
            input.runGit({
              cwd: root,
              env: input.env,
              args: [
                "-c",
                "core.hooksPath=/dev/null",
                "merge",
                "--no-commit",
                "--no-ff",
                "--allow-unrelated-histories",
                input.owners,
              ],
            }),
          )
          const kept = Exit.isFailure(merged)
            ? yield* input.listPaths(root, [
                "diff",
                "--name-only",
                "--diff-filter=U",
                "-z",
              ])
            : []
          if (Exit.isFailure(merged) && kept.length === 0)
            return yield* Effect.failCause(merged.cause)
          for (const entry of kept) {
            const inOwners = yield* input.listPaths(root, [
              "ls-tree",
              "-z",
              "--name-only",
              input.owners,
              "--",
              entry,
            ])
            yield* input.runGit({
              cwd: root,
              args:
                inOwners.length > 0
                  ? ["checkout", input.owners, "--", entry]
                  : ["rm", "-q", "-f", "--", entry],
            })
          }
          const tree = yield* input.runGit({ cwd: root, args: ["write-tree"] })
          const commit = yield* input.runGit({
            cwd: root,
            env: input.env,
            args: [
              "commit-tree",
              tree,
              "-p",
              input.head,
              "-p",
              input.owners,
              "-m",
              "Merge the owner's folder",
            ],
          })
          yield* input.runGit({
            untimed: true,
            cwd: root,
            args: [
              "push",
              "--quiet",
              input.repoDir,
              `+${commit}:${input.targetRef}`,
            ],
          })
          return { commit, kept }
        }),
      (root) =>
        fileSystem.remove(root, { recursive: true }).pipe(Effect.ignore),
    )
  })
}
