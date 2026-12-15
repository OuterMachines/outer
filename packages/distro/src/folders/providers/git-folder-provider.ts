import {
  commandNotRunByHost,
  decodeSealedAs,
  digestJson as digest,
  excludeAccountCopyWith,
  excludeUnlandedCopyIn,
  foldingPathsFromGit,
  HOLO_IDENTITY,
  incomingVersionRefs,
  KEPT_CHANGE_SETS,
  lineRefs,
  mergeOwnerCommitInCustody,
  PERSON_SETTINGS_KEPT_MILLIS,
  providerAnswer as gitAnswer,
  providerFailure,
  providerOutcome as gitOutcome,
  settlementStagingRef,
  STRAY_KEPT,
  unlessProviderDidNotRun as unlessGitDidNotRun,
  VERSION_REFS,
  versionRef,
  withHolo,
} from "#outer/folders/providers/provider-common"
import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import { CopySubstrate } from "@outermachines/holo/copy/substrate"
import { outerCopySubstrate } from "#outer/folders/providers/copy-substrate"
import { cloneFiles, cloneTree } from "@outer/services/clone-tree"
import {
  bringIntoCopy,
  checkedCopyRoot,
  CopyTreeRefused,
  removeFromCopy,
} from "@outer/services/folder-kind/copy-tree"
import { checkedCommitFiles } from "@outer/services/folder-kind/commit-files"
import { rowRecordFormat } from "@outermachines/holo/row-merge"
import {
  mergeCommits,
  mergeRows,
  resolvedTree,
  type TreeMerge,
} from "@outermachines/holo/adapters/merge-tree"
import {
  commitFilesOnDisk,
  type GitIdentity,
  releaseVersionsOnDisk,
  copyObjectsAsFetched,
  privateGitRepository,
  exportGitFolder,
  gitReadDirectories,
  gitFolderState,
  RAW_TREE_DIFF_ARGS,
  rawTreeDiff,
  readGitIndex,
  readLooseCommitTree,
  showingLife,
  versionIndexOnDisk,
  versionSealed,
  writeCommitObject,
  writeLooseRef,
} from "@outermachines/holo/copy/git-commit-on-disk"
import {
  commitFilesBlobs,
  commitFilesIdentity,
  commitFilesOver,
} from "#outer/folders/providers/git-commit-files"
import {
  type CopyLens,
  type CopyLensCheck,
  type CopySandbox,
  confinedToCopy,
  inCopyLens,
  leftOutSparsePatterns,
  personCopySettings,
  personExcludesFile,
  personHome,
  placeInTaskCopy,
  readInTaskCopy,
  removedFromTaskCopy,
  sparseCheckoutThroughLens,
  taskCopyGit,
  taskCopyHead,
  transferredIntoCustody,
  type TaskCopyRepository,
  withCopyLens,
  GATEWAY_GIT_FLAGS,
  type TaskCopyRefused,
} from "@outermachines/holo/copy/task-copy-git"
import {
  configuredRemotes,
  folderCommitSettings,
} from "#outer/folders/providers/folder-commits"
import {
  commitIdentityOr,
  LIST_REMOTE_TIPS,
  madeAs,
  pushedCommits,
  remoteTips,
  sealedIds,
  strayCommits,
  strayCommitsMessage,
} from "#outer/folders/providers/own-commits"
import {
  carriedBaseTree,
  fetchedRef,
  namesChangedBetween,
  packedIntoTaskCopy,
  refPlacedInTaskCopy,
} from "@outermachines/holo/copy/task-copy-base"
import {
  CarriedRefsSchema,
  carriedRefUpdates,
  LIST_COPY_REFS,
  refsOnOwnCommits,
} from "@outermachines/holo/copy/copy-refs"
import {
  carriedHistory,
  carriedHistoryHeldBack,
  carriedHistoryScan,
  changedPathList,
  type CarriedHistoryLanding,
  type CarriedHistoryScan,
  heldBackHistory,
  heldBackReason,
  historyBytesLeft,
} from "#outer/folders/providers/carried-history"
import {
  FolderSettlementHeldBackReasonSchema,
  type FolderSettlementHeldBackReason,
  folderRefSegment,
  folderReviewRef,
  folderRegistrationReviewRef,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import {
  checkedOutLine,
  gitAdapter,
  headCommit,
} from "@outermachines/holo/adapters/git"
import {
  looseBranch,
  publishOntoBranch,
  uncommittedPaths,
} from "@outermachines/holo/adapters/branch-publish"
import {
  exportBundle,
  importBundle,
  initBareCustody,
  mirrorInto,
  populateBaseClone,
  refreshBaseClone,
  refreshMirror,
} from "@outermachines/holo/adapters/custody"
import {
  folderStateCommit,
  forgetKeptIndex,
  inKeptIndexTurn,
  refreshedKeptIndex,
} from "@outermachines/holo/adapters/folder-state"
import type { AdapterContext } from "@outermachines/holo/adapter"
import {
  CommandRunner,
  type CommandRunnerApi,
} from "@outermachines/holo/command"
import { runtimePackHoloRunner } from "#outer/folders/providers/holo-runner"
import {
  DEFAULT_RUNTIME_PACK_TIMEOUT_MS,
  executeRuntimePackCommand,
} from "#outer/folders/providers/runtime-pack-runner"
import { RuntimePackCredentialBindingRefSchema } from "@outer/gate/contracts/runtime-packs"
import type {
  ProtocolBoundaryValue,
  ProtocolProviderRuntimeInputWithoutStorage,
  ProtocolProviderRuntimePackEntrypoint,
} from "@outer/services/protocol"

import {
  FOLDER_KIND_METADATA_SCHEMA_VERSION,
  FOLDER_KIND_PROVIDER_PROTOCOL_VERSION,
  FolderKindMetadataSchema,
  type FolderProviderOpaqueValue,
} from "@outer/gate/contracts/folder-kind-provider"
import {
  type CommitIdentity,
  isCommitIdentity,
} from "@outer/gate/contracts/folder-commits"
import {
  FetchExchangeError,
  FOLDER_CHANGED_PATHS_MAX_BYTES,
  FOLDER_LINE_COMMITS_LISTED,
  FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES,
  FOLDER_VERSION_BUNDLE_FILE,
  FolderKindProviderFailureSchema,
  RuntimeFolderKindProviderService,
  type FolderKindProviderFailure,
  type RuntimeFolderKindProviderServiceApi,
  runtimePackSessions,
  settlementSummaryBudget,
  streamRuntimePackCommand,
} from "@outer/services/folder-kind"
import { folderTreeFoldingMessage } from "@outer/services/sandbox"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { CryptoHasher } from "bun"
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"

const GitRemoteSchema = Schema.NonEmptyString.check(
  Schema.makeFilter((value) => {
    try {
      const remote = new URL(value)
      if (remote.protocol !== "https:" && remote.protocol !== "ssh:") {
        return "Git remotes must use https or ssh."
      }
      if (
        remote.password ||
        (remote.protocol === "https:" && remote.username)
      ) {
        return "Git remote credentials must use a host-side credential binding."
      }
      return undefined
    } catch {
      return "Expected a canonical Git remote URL."
    }
  }),
)
const GitBranchSchema = Schema.NonEmptyString.check(
  Schema.isMaxLength(255),
  Schema.makeFilter((value) => {
    const containsForbiddenCharacter = Array.from(value).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return (
        "~^:?*[\\".includes(character) ||
        character.trim() === "" ||
        codePoint < 32 ||
        codePoint === 127
      )
    })
    return value.startsWith("-") ||
      value.startsWith(".") ||
      value.endsWith(".") ||
      value.endsWith("/") ||
      value.endsWith(".lock") ||
      value.includes("//") ||
      value.includes("..") ||
      value.includes("@{") ||
      containsForbiddenCharacter
      ? "Expected a canonical Git branch name."
      : undefined
  }),
)
const GitRemoteDescriptorSchema = Schema.Struct({
  remote: GitRemoteSchema,
  defaultBranch: GitBranchSchema,
})
const GitFolderDescriptorSchema = Schema.Struct({
  folder: Schema.Struct({ branch: GitBranchSchema }),
})
const GitDescriptorSchema = Schema.Union([
  GitRemoteDescriptorSchema,
  GitFolderDescriptorSchema,
]).annotate({ identifier: "GitFolderDescriptor" })
type GitFolderDescriptor = Schema.Schema.Type<typeof GitDescriptorSchema>

const GitFolderProviderSettingsSchema = Schema.Struct({
  tlsCertificateAuthorityFile: Schema.optional(Schema.NonEmptyString),
  transportAuthorization: Schema.optional(
    RuntimePackCredentialBindingRefSchema,
  ),
})

const GitCommitShaSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{40,64}$/u),
)
const GitProviderRefSchema = Schema.Struct({
  kind: Schema.Literal("git_commit"),
  commitSha: GitCommitShaSchema,
  folderCommitSha: Schema.optional(GitCommitShaSchema),
}).annotate({ identifier: "GitProviderRef" })

const platformLayer = Layer.merge(BunFileSystem.layer, BunPath.layer)
type GitCommandCredentialBinding = {
  readonly reference: string
  readonly versionFingerprint: string
}
type GitCommandInput = {
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  readonly stdin?: Uint8Array
  readonly credentialBindings?: ReadonlyArray<GitCommandCredentialBinding>
  readonly env?: Readonly<Record<string, string>>
  readonly maxOutputBytes?: number
  readonly untimed?: boolean
  readonly answeredStatuses?: ReadonlyArray<number>
  readonly sandbox?: CopySandbox
  readonly before?: CopyLensCheck
}
type GitStreamedCommandInput = {
  readonly args: ReadonlyArray<string>
  readonly stdinPath: string | null
  readonly stdoutPath: string
}
type GitCommandFailure = FolderKindProviderFailure | PlatformError | Error
type GitToolchainApi = {
  readonly gitExecutable: string
  readonly execute: (
    input: GitCommandInput,
  ) => Effect.Effect<Buffer, GitCommandFailure>
}
class GitToolchain extends Context.Service<GitToolchain, GitToolchainApi>()(
  "@outer/plugin-git/GitToolchain",
) {}

function gitNotStarted(cause: unknown) {
  const code =
    Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code)
      ? cause.code
      : null
  return providerFailure(
    "provider_failed",
    `The selected-computer-attested Git executable could not be started${code ? ` (${code})` : ""}.`,
  )
}

function gitNotRunByHost(refused: ProtocolBoundaryValue) {
  return commandNotRunByHost("Git", refused)
}

function runGitPlatform<A, E>(
  effect: Effect.Effect<A, E, FileSystem | Path | GitToolchain>,
  toolchain: GitToolchainApi,
) {
  return effect.pipe(
    Effect.provide(
      Layer.merge(
        platformLayer,
        Layer.succeed(GitToolchain, GitToolchain.of(toolchain)),
      ),
    ),
    Effect.mapError((cause) => {
      const decoded = Schema.decodeUnknownOption(
        FolderKindProviderFailureSchema,
      )(cause)
      if (Option.isSome(decoded)) return decoded.value
      return providerFailure(
        "provider_failed",
        Predicate.isError(cause) ? cause.message : String(cause),
      )
    }),
  )
}

function command(input: GitCommandInput) {
  return Effect.scoped(
    Effect.gen(function* () {
      const toolchain = yield* GitToolchain
      if (input.before !== undefined)
        yield* input.before.pipe(
          Effect.mapError((refusal) =>
            providerFailure("provider_failed", refusal.message),
          ),
        )
      const output = yield* toolchain.execute(input)
      if (
        input.maxOutputBytes !== undefined &&
        output.byteLength > input.maxOutputBytes
      ) {
        return yield* Effect.fail(
          providerFailure(
            "provider_failed",
            `Git command output exceeded the ${input.maxOutputBytes}-byte custody limit.`,
          ),
        )
      }
      return output
    }),
  ).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      const existing = Cause.findErrorOption(cause)
      if (Option.isSome(existing)) {
        const decoded = Schema.decodeUnknownOption(
          FolderKindProviderFailureSchema,
        )(existing.value)
        if (Option.isSome(decoded)) return Effect.fail(decoded.value)
      }
      return Effect.fail(gitNotStarted(Cause.squash(cause)))
    }),
  )
}

function excludeAccountCopy(root: string) {
  return excludeAccountCopyWith(root, (args) =>
    textCommand({ cwd: root, args }),
  )
}

function textCommand(input: {
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  readonly stdin?: Uint8Array
  readonly credentialBindings?: ReadonlyArray<GitCommandCredentialBinding>
  readonly env?: Readonly<Record<string, string>>
  readonly untimed?: boolean
  readonly answeredStatuses?: ReadonlyArray<number>
  readonly sandbox?: CopySandbox
  readonly before?: CopyLensCheck
}) {
  return command(input).pipe(
    Effect.map((bytes) => bytes.toString("utf8").trim()),
  )
}

function foldingPaths(input: {
  readonly mirror: string
  readonly canonical: string
  readonly combined: string
  readonly sealed?: SealedDiff
}) {
  return foldingPathsFromGit({
    git: (args) => textCommand({ cwd: input.mirror, args }),
    canonical: input.canonical,
    tree: input.combined,
    added: input.sealed?.added,
    listings: input.sealed?.listings,
  })
}

type PersonIgnoreRead = {
  at: number
  read: Option.Option<string> | undefined
}
const personIgnoreRead: PersonIgnoreRead = { at: 0, read: undefined }

function personSettings(custodyRoot: string) {
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const excludesFile =
      personIgnoreRead.read !== undefined &&
      now - personIgnoreRead.at < PERSON_SETTINGS_KEPT_MILLIS
        ? personIgnoreRead.read
        : yield* personExcludesFile((args) =>
            textCommand({ env: personHome(), args }),
          )
    personIgnoreRead.at =
      personIgnoreRead.read === excludesFile ? personIgnoreRead.at : now
    personIgnoreRead.read = excludesFile
    return yield* personCopySettings({
      custody: custodyRoot,
      excludesFile,
      jujutsuConfig: [],
    })
  })
}

function holoContext(custodyRoot: string): AdapterContext {
  return {
    root: custodyRoot,
    custody: custodyMirror(custodyRoot),
    ownsCustody: false,
    scratch: custodyRoot,
    identity: HOLO_IDENTITY,
  }
}

function custodyMirror(custodyRoot: string) {
  return `${custodyRoot}/mirror.git`
}

function decodeDescriptor(value: unknown) {
  return Schema.decodeUnknownEffect(GitDescriptorSchema, {
    onExcessProperty: "error",
  })(value).pipe(
    Effect.mapError(() =>
      providerFailure(
        "descriptor_invalid",
        "Git Folder descriptor is invalid.",
      ),
    ),
  )
}

const GitMergeOptionsSchema = Schema.Struct({
  message: Schema.optional(Schema.NonEmptyString),
  branch: Schema.optional(Schema.NonEmptyString),
  rebased: Schema.optional(Schema.Literal("true")),
})

const GIT_MERGE_OPTIONS = `A Git folder's merge takes {"${gitAdapter.words.message}": the commit message, "${gitAdapter.words.line}": a branch to put the changes on instead of the folder's own branch, "rebased": "true" to move the folder's branch to a copy whose history was rewritten}.`

function gitMergeOptions(value: unknown) {
  return Schema.decodeUnknownOption(GitMergeOptionsSchema, {
    onExcessProperty: "error",
  })(value ?? {})
}

const GitPullOptionsSchema = Schema.Struct({
  branch: Schema.NonEmptyString,
})

const GIT_PULL_OPTIONS =
  'A Git folder\'s pull takes {"branch": the branch to take changes from}.'

const GIT_HAS_NO_BOOKMARKS =
  'A Git folder has branches, not bookmarks: pull from one with {"branch": <name>}.'

const GIT_LINE_OPTIONS =
  'A Git folder\'s checkout starts from {"branch": the branch to start from}.'

const GIT_DROP_OPTIONS =
  'A Git folder\'s drop takes {"branch": the branch to delete}.'

function gitPullOptions(value: unknown) {
  return Schema.decodeUnknownOption(GitPullOptionsSchema, {
    onExcessProperty: "error",
  })(value)
}

const isGitBranch = Schema.is(GitBranchSchema)

function ownerIdentity(folderPath: string) {
  return Effect.gen(function* () {
    const { identity } = yield* folderCommitSettings({
      remotes: Effect.succeed([]),
      settings: [gitSettingIn(folderPath)],
    })
    if (identity !== null) return identity
    const tip = yield* gitAnswer(
      textCommand({
        cwd: folderPath,
        args: ["log", "-1", "--no-mailmap", "--format=%cn%x00%ce"],
      }),
    )
    const [name = "", email = ""] = Option.getOrElse(tip, () => "").split("\0")
    const committed = { name, email }
    return isCommitIdentity(committed) ? committed : undefined
  })
}

function ownersCommit(
  folderPath: string,
  made: {
    readonly occurredAt: string
    readonly committer?: CommitIdentity | undefined
    readonly author?: CommitIdentity | undefined
  },
) {
  return Effect.gen(function* () {
    const owner =
      made.committer === undefined
        ? yield* ownerIdentity(folderPath)
        : undefined
    return {
      ...commitIdentityOr(GIT_EDIT_COPY_IDENTITY, {
        committer: made.committer ?? owner,
        author: made.author ?? owner,
      }),
      GIT_AUTHOR_DATE: made.occurredAt,
      GIT_COMMITTER_DATE: made.occurredAt,
    }
  })
}

function gitSettingIn(folderPath: string) {
  return (key: string) =>
    gitAnswer(
      textCommand({
        cwd: folderPath,
        env: personHome(),
        args: ["config", "--get", key],
      }),
    )
}

function gitCommitSettings(folderPath: string) {
  return folderCommitSettings({
    remotes: gitAnswer(
      textCommand({
        cwd: folderPath,
        env: personHome(),
        args: ["config", "--get-regexp", "^remote\\..*\\.url$"],
      }),
    ).pipe(
      Effect.map((listed) =>
        configuredRemotes(Option.getOrElse(listed, () => "")),
      ),
    ),
    settings: [gitSettingIn(folderPath)],
  })
}

function folderBranch(descriptor: GitFolderDescriptor) {
  return "folder" in descriptor
    ? Effect.succeed(descriptor.folder.branch)
    : Effect.fail(
        providerFailure(
          "action_unsupported",
          "Only a Git repository in the owner's folder is written into a folder.",
        ),
      )
}

function branchTip(folderPath: string, branch: string) {
  return looseBranch(folderPath, `refs/heads/${branch}`).pipe(
    Effect.flatMap((loose) =>
      Option.isSome(loose)
        ? Effect.succeed(Option.some(loose.value.tip))
        : textCommand({
            cwd: folderPath,
            args: [
              "rev-parse",
              "--verify",
              "--quiet",
              `refs/heads/${branch}^{commit}`,
            ],
          }).pipe(
            Effect.map(Option.some),
            Effect.catch(unlessGitDidNotRun(Option.none<string>())),
          ),
    ),
  )
}

function branchExists(folderPath: string, branch: string) {
  return branchTip(folderPath, branch).pipe(Effect.map(Option.isSome))
}

function checkedOutIn(folderPath: string, branch: string) {
  return textCommand({
    cwd: folderPath,
    args: ["worktree", "list", "--porcelain"],
  }).pipe(
    Effect.map((listed) => {
      const entry = listed
        .split("\n\n")
        .map((worktree) => worktree.split("\n"))
        .find((lines) => lines.includes(`branch refs/heads/${branch}`))
      return entry === undefined
        ? undefined
        : (entry[0] ?? "").replace(/^worktree /u, "")
    }),
  )
}

function lostBranch(folderPath: string, branch: string) {
  return Effect.gen(function* () {
    const listed = (yield* textCommand({
      cwd: folderPath,
      args: ["for-each-ref", "--format=%(refname)", "refs/heads/"],
    }))
      .split("\n")
      .flatMap((ref) =>
        ref.startsWith("refs/heads/") ? [ref.slice("refs/heads/".length)] : [],
      )
    const checkedOut = Option.getOrUndefined(
      yield* gitAnswer(
        textCommand({
          cwd: folderPath,
          args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
        }),
      ),
    )
    const branches = [
      ...listed.filter((name) => name === checkedOut),
      ...listed.filter((name) => name !== checkedOut).sort(),
    ]
    return {
      outcome: "unpinned" as const,
      message: `The ${branch} branch that Outer merges into is gone from the folder, so nothing is merged into it until you choose the branch to merge into.`,
      candidates: branches.map((name) => ({
        label: name,
        descriptor: { folder: { branch: name } },
      })),
    }
  })
}

const GIT_COMMIT_REF_FORMAT_VERSION = "git-commit.v1" as const
const GIT_FOLDER_DESCRIPTOR_SCHEMA_VERSION = "git-folder-descriptor.v1" as const

function pathList(input: GitCommandInput) {
  return command(input).pipe(
    Effect.map((bytes) =>
      bytes
        .toString("utf8")
        .split("\0")
        .filter((entry) => entry.length > 0),
    ),
  )
}

function folderMatchesIndex(input: {
  readonly folder: string
  readonly before: ReadonlyMap<string, string | null>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const indexFile = path.join(input.folder, ".git", "index")
    const indexStat = yield* fileSystem.stat(indexFile)
    const indexAt = Option.getOrUndefined(indexStat.mtime)?.getTime()
    const read = readGitIndex(
      yield* fileSystem.readFile(indexFile),
      new Set(input.before.keys()),
    )
    if (read === null || read.unmerged || indexAt === undefined) return false
    const matched = yield* Effect.forEach(
      input.before,
      ([relative, before]) =>
        Effect.tryPromise(() =>
          Bun.file(path.join(input.folder, relative)).stat(),
        ).pipe(
          Effect.option,
          Effect.map((stat) => {
            const entry = read.entries.get(relative)
            if (before === null)
              return entry === undefined && Option.isNone(stat)
            return (
              entry !== undefined &&
              Option.isSome(stat) &&
              entry.oid === before &&
              entry.size === stat.value.size &&
              entry.mtimeMs === Math.floor(stat.value.mtimeMs) &&
              entry.ctimeMs === Math.floor(stat.value.ctimeMs) &&
              entry.mtimeMs < indexAt
            )
          }),
        ),
      { concurrency: 8 },
    )
    return matched.every(Boolean)
  }).pipe(Effect.orElseSucceed(() => false))
}

const ownerMergeRef = "refs/outer/owner-folder-merge"

function isAncestor(input: {
  readonly git: ReadonlyArray<string>
  readonly ancestor: string
  readonly descendant: string
}) {
  return command({
    args: [
      ...input.git,
      "merge-base",
      "--is-ancestor",
      input.ancestor,
      input.descendant,
    ],
  }).pipe(Effect.as(true), Effect.catch(unlessGitDidNotRun(false)))
}

function mergeOwnerCommit(input: {
  readonly mirror: string
  readonly custodyRoot: string
  readonly head: string
  readonly owners: string
  readonly occurredAt: string
  readonly identity: GitIdentity
}) {
  return mergeOwnerCommitInCustody({
    repoDir: input.mirror,
    custodyRoot: input.custodyRoot,
    head: input.head,
    owners: input.owners,
    targetRef: ownerMergeRef,
    env: {
      ...input.identity,
      GIT_AUTHOR_DATE: input.occurredAt,
      GIT_COMMITTER_DATE: input.occurredAt,
    },
    runGit: (options) => textCommand(options),
    listPaths: (cwd, args) => pathList({ cwd, args }),
  }).pipe(Effect.map(({ commit, kept }) => ({ commitSha: commit, kept })))
}

function decodeProviderRef(value: unknown) {
  return Schema.decodeUnknownEffect(GitProviderRefSchema, {
    onExcessProperty: "error",
  })(value).pipe(
    Effect.mapError(() =>
      providerFailure("version_incompatible", "Git provider ref is invalid."),
    ),
  )
}

const isCommitSha = Schema.is(GitCommitShaSchema)

function ownChangeStart(input: {
  readonly mirror: string
  readonly version: SpaceFolderVersionRef
  readonly otherwise: string
}) {
  return Effect.gen(function* () {
    const parent = input.version.providerAttestation.details["parent"]
    if (!isCommitSha(parent) || parent === input.otherwise)
      return input.otherwise
    if (
      Option.isSome(
        yield* readLooseCommitTree(`${input.mirror}/objects`, parent),
      )
    )
      return parent
    const held = yield* gitAnswer(
      textCommand({
        args: [
          "--git-dir",
          input.mirror,
          "cat-file",
          "-e",
          `${parent}^{commit}`,
        ],
      }),
    )
    return Option.isSome(held) ? parent : input.otherwise
  })
}

function treeOfCommit(mirror: string, commit: string) {
  return Effect.gen(function* () {
    const loose = yield* readLooseCommitTree(`${mirror}/objects`, commit)
    if (Option.isSome(loose)) return loose.value
    return yield* textCommand({
      args: ["--git-dir", mirror, "rev-parse", `${commit}^{tree}`],
    })
  })
}

const ABSENT_OBJECT = /^0+$/u

type GitDiffEntry = {
  readonly path: string
  readonly status: "added" | "modified" | "deleted"
  readonly typeChanged: boolean
  readonly beforeObject: string | null
  readonly afterObject: string | null
}

function inGitPlace<
  I extends {
    readonly args: ReadonlyArray<string>
    readonly cwd?: string
    readonly env?: Readonly<Record<string, string>>
  },
>(place: { readonly cwd: string; readonly lens?: CopyLens }, command: I): I {
  return place.lens === undefined
    ? { ...command, cwd: place.cwd }
    : inCopyLens(place.lens, command, { workTree: true })
}

function gitDiffEntries(input: {
  readonly cwd: string
  readonly lens?: CopyLens
  readonly revisions: ReadonlyArray<string>
}) {
  return textCommand(
    inGitPlace(input, {
      args: [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=all",
        "--no-renames",
        "--raw",
        "--no-abbrev",
        "-z",
        ...input.revisions,
        "--",
      ],
    }),
  ).pipe(
    Effect.map((output) => {
      const fields = output.split("\0").filter(Boolean)
      const entries: Array<GitDiffEntry> = []
      for (let index = 0; index + 1 < fields.length; index += 2) {
        const [, , beforeObject, afterObject, status] =
          fields[index]!.split(" ")
        const path = fields[index + 1]!
        const letter = status?.slice(0, 1)
        entries.push({
          path,
          status:
            letter === "A" ? "added" : letter === "D" ? "deleted" : "modified",
          typeChanged: letter === "T",
          beforeObject:
            beforeObject === undefined || ABSENT_OBJECT.test(beforeObject)
              ? null
              : beforeObject,
          afterObject:
            afterObject === undefined || ABSENT_OBJECT.test(afterObject)
              ? null
              : afterObject,
        })
      }
      return entries
    }),
  )
}

function gitBlobSizes(
  place: { readonly cwd: string; readonly lens?: CopyLens },
  objects: ReadonlyArray<string | null>,
) {
  const asked = [...new Set(objects.filter((object) => object !== null))]
  if (asked.length === 0) return Effect.succeed(new Map<string, number>())
  return textCommand(
    inGitPlace(place, {
      args: ["cat-file", "--batch-check"],
      stdin: Buffer.from(`${asked.join("\n")}\n`),
    }),
  ).pipe(
    Effect.map((output) => {
      const sizes = new Map<string, number>()
      for (const line of output.split("\n")) {
        const [object, type, size] = line.split(" ")
        const value = Number.parseInt(size ?? "", 10)
        if (
          object !== undefined &&
          type === "blob" &&
          Number.isSafeInteger(value)
        )
          sizes.set(object, value)
      }
      return sizes
    }),
    Effect.catch(unlessGitDidNotRun(new Map<string, number>())),
  )
}

function gitDiffSections(input: {
  readonly cwd: string
  readonly lens?: CopyLens
  readonly revisions: ReadonlyArray<string>
  readonly entries: ReadonlyArray<GitDiffEntry>
  readonly whole: boolean
}) {
  return Effect.gen(function* () {
    if (input.entries.length === 0)
      return { byPath: new Map<string, string>(), whole: "" }
    const patch = yield* textCommand(
      inGitPlace(input, {
        args: [
          "--literal-pathspecs",
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--ignore-submodules=all",
          "--no-renames",
          "--no-color",
          ...input.revisions,
          "--",
          ...(input.whole ? [] : input.entries.map((entry) => entry.path)),
        ],
      }),
    )
    const sections: Array<Array<string>> = []
    for (const line of patch.split("\n")) {
      if (line.startsWith("diff --git ") || sections.length === 0)
        sections.push([line])
      else sections.at(-1)!.push(line)
    }
    const expected = input.entries.reduce(
      (count, entry) => count + (entry.typeChanged ? 2 : 1),
      0,
    )
    const byPath = new Map<string, string>()
    if (sections.length !== expected) return { byPath, whole: patch }
    let next = 0
    for (const entry of input.entries) {
      const taken = sections.slice(next, next + (entry.typeChanged ? 2 : 1))
      next += taken.length
      byPath.set(entry.path, taken.flat().join("\n").trim())
    }
    return { byPath, whole: patch }
  })
}

function workingTreeEntrySize(cwd: string, relativePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const target = path.join(cwd, relativePath)
    const link = yield* fileSystem.readLink(target).pipe(Effect.option)
    if (Option.isSome(link)) return Buffer.byteLength(link.value)
    const info = yield* fileSystem.stat(target)
    return info.type === "File" ? Number(info.size) : null
  }).pipe(Effect.orElseSucceed(() => null))
}

function renderedTextDiffs(input: {
  readonly paths: ReadonlyArray<string>
  readonly unifiedDiffs: ReadonlyMap<string, string>
  readonly budget: ReturnType<typeof settlementSummaryBudget>
}) {
  return input.paths.map((path) => {
    const unifiedDiff = input.unifiedDiffs.get(path)
    const rendered = {
      path,
      disposition: "rendered" as const,
      beforeText: null,
      afterText: null,
      unifiedDiff: unifiedDiff ?? "",
      fullDiffArtifactId: null,
    }
    if (unifiedDiff === undefined)
      return {
        path,
        disposition: "failed" as const,
        beforeText: null,
        afterText: null,
        unifiedDiff: null,
        fullDiffArtifactId: null,
      }
    if (input.budget.admits(rendered)) return rendered
    return {
      path,
      disposition: "oversized" as const,
      beforeText: null,
      afterText: null,
      unifiedDiff: null,
      fullDiffArtifactId: null,
      ...(unifiedDiff !== undefined &&
      Buffer.byteLength(unifiedDiff) <= FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES
        ? { fullDiffContent: unifiedDiff }
        : {}),
    }
  })
}

const changeSets = new Map<
  string,
  Effect.Success<ReturnType<typeof computedGitChangeSet>>
>()

type ChangeSetHistory =
  | {
      readonly kind: "carried"
      readonly head: string
      readonly from: string | null
      readonly landsAs: CarriedHistoryLanding
    }
  | {
      readonly kind: "held_back"
      readonly commitCount: number
      readonly earlierOnlyCount: number | null
      readonly reason: FolderSettlementHeldBackReason
    }

function changeSetKey(input: {
  readonly before: string
  readonly after: string
  readonly maxPaths: number
  readonly maxBytes: number
  readonly history?: ChangeSetHistory
}) {
  return `${input.before}..${input.after}:${input.maxPaths}:${input.maxBytes}:${JSON.stringify(input.history ?? null)}`
}

const HistoryCountSchema = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

const SealHistoryDetailsSchema = Schema.Union([
  Schema.Struct({
    history: Schema.Literal("one_commit"),
    heldBackCommits: HistoryCountSchema,
    heldBackPaths: Schema.optional(HistoryCountSchema),
    heldBackReason: Schema.optional(FolderSettlementHeldBackReasonSchema),
  }),
  Schema.Struct({ historyOf: Schema.String, historyFrom: Schema.String }),
  Schema.Struct({ rewritten: Schema.String, parent: Schema.String }),
  Schema.Struct({ carried: Schema.Literal(true), parent: Schema.String }),
])

type GitHistoryDetails = {
  history?: "one_commit"
  heldBackCommits?: string
  heldBackPaths?: string
  heldBackReason?: FolderSettlementHeldBackReason
  historyOf?: string
  historyFrom?: string
}

type GitLandingDetails = {
  line?: string
  note?: string
}

type GitSealDetails = GitHistoryDetails &
  Partial<GitCopyHeadDetails> & {
    commitSha: string
    parent: string
    sealedAs?: string
    stray?: string
    rewritten?: string
  }

type GitCopyHeadDetails = {
  head: string
  branch?: string
  refs?: string
}

const GitCopyHeadDetailsSchema = Schema.Struct({
  parent: GitCommitShaSchema,
  head: Schema.optionalKey(GitCommitShaSchema),
  branch: Schema.optionalKey(GitBranchSchema),
  ...CarriedRefsSchema.fields,
})
const decodeCopyHeadDetails = Schema.decodeUnknownOption(
  GitCopyHeadDetailsSchema,
)

function copyHeadDetails(input: {
  readonly copy: TaskCopyRepository
  readonly lens: CopyLens
  readonly base: string
  readonly moved: boolean
}) {
  return Effect.gen(function* () {
    const { copy, lens } = input
    const details: GitCopyHeadDetails = { head: yield* taskCopyHead(copy) }
    const branch = /^ref: refs\/heads\/(.+)$/u.exec(
      yield* copyHeadText(copy),
    )?.[1]
    if (branch !== undefined && isGitBranch(branch)) details.branch = branch
    if (!input.moved) return details
    const refs = yield* refsOnOwnCommits({
      git: (args, stdin) => textCommand(inCopyLens(lens, { args, stdin })),
      listed: yield* textCommand(
        confinedToCopy(copy, {
          args: [
            "-c",
            "core.hooksPath=/dev/null",
            "--git-dir",
            copy.gitDir,
            ...LIST_COPY_REFS,
          ],
        }),
      ),
      heads: [details.head],
      excluded: [input.base],
    }).pipe(Effect.catch(unlessGitDidNotRun(undefined)))
    if (refs !== undefined) details.refs = refs
    return details
  })
}

function heldBackDetailsOf(
  held: {
    readonly scan: CarriedHistoryScan
    readonly reason: FolderSettlementHeldBackReason | null
  },
  details: GitHistoryDetails,
) {
  const { scan } = held
  details.history = "one_commit"
  details.heldBackCommits = String(scan.commitCount)
  details.heldBackReason = held.reason ?? heldBackReason(scan)
  if (scan.earlierOnlyCount !== null)
    details.heldBackPaths = String(scan.earlierOnlyCount)
}

function sealCarries(
  details: SpaceFolderVersionRef["providerAttestation"]["details"],
) {
  const read = Schema.decodeUnknownOption(SealHistoryDetailsSchema)(details)
  if (Option.isNone(read)) return { carried: false, rewritten: undefined }
  const seal = read.value
  return {
    carried: "carried" in seal || "historyOf" in seal,
    rewritten:
      "rewritten" in seal && !("history" in seal) ? seal.rewritten : undefined,
  }
}

function singleCommitOn(mirror: string, commit: string, start: string) {
  return textCommand({
    args: [
      "--no-replace-objects",
      "--git-dir",
      mirror,
      "rev-list",
      "--count",
      commit,
      "--not",
      start,
    ],
  }).pipe(Effect.map((count) => count === "1"))
}

function mergedHistoryDetails(input: {
  readonly proposal: SpaceFolderVersionRef["providerAttestation"]["details"]
  readonly proposalCommit: string
  readonly landed: string
  readonly rebased: boolean
}): GitHistoryDetails {
  const read = Schema.decodeUnknownOption(SealHistoryDetailsSchema)(
    input.proposal,
  )
  if (Option.isNone(read)) return {}
  const seal = read.value
  if ("history" in seal) {
    const details: GitHistoryDetails = {
      history: "one_commit",
      heldBackCommits: String(seal.heldBackCommits),
    }
    if (seal.heldBackPaths !== undefined)
      details.heldBackPaths = String(seal.heldBackPaths)
    if (seal.heldBackReason !== undefined)
      details.heldBackReason = seal.heldBackReason
    return details
  }
  if ("historyOf" in seal)
    return { historyOf: input.proposalCommit, historyFrom: seal.historyFrom }
  if ("rewritten" in seal)
    return input.rebased && input.landed === seal.rewritten
      ? { historyOf: seal.rewritten, historyFrom: seal.parent }
      : {}
  return { historyOf: input.proposalCommit, historyFrom: seal.parent }
}

function changeSetHistory(
  version: SpaceFolderVersionRef,
  after: string,
): ChangeSetHistory | undefined {
  const details = Schema.decodeUnknownOption(SealHistoryDetailsSchema)(
    version.providerAttestation.details,
  )
  if (Option.isNone(details)) return undefined
  const read = details.value
  if ("history" in read)
    return {
      kind: "held_back",
      commitCount: read.heldBackCommits,
      earlierOnlyCount: read.heldBackPaths ?? null,
      reason: read.heldBackReason ?? "too_big",
    }
  if ("historyOf" in read)
    return {
      kind: "carried",
      head: read.historyOf,
      from: read.historyFrom,
      landsAs: "commits",
    }
  if ("rewritten" in read)
    return {
      kind: "carried",
      head: read.rewritten,
      from: null,
      landsAs: "commits_if_rebased",
    }
  return { kind: "carried", head: after, from: null, landsAs: "commits" }
}

function mirrorGit(mirror: string) {
  return (args: ReadonlyArray<string>, stdin?: Uint8Array) =>
    textCommand({
      cwd: mirror,
      args,
      ...(stdin === undefined ? {} : { stdin }),
    })
}

function gitHistoryOf(input: {
  readonly cwd: string
  readonly before: string
  readonly after: string
  readonly maxBytes: number
  readonly fullBytesLeft: number
  readonly history?: ChangeSetHistory
}) {
  return Effect.gen(function* () {
    const asked = input.history
    if (asked === undefined) return undefined
    if (asked.kind === "held_back") return heldBackHistory(asked)
    const git = mirrorGit(input.cwd)
    const from = asked.from ?? input.before
    const scan = yield* carriedHistoryScan({
      git,
      heads: [asked.head],
      excluded: [...new Set([from, input.before])],
      base: from,
      final: asked.head,
    })
    const landing =
      asked.from === null || asked.head === input.after
        ? undefined
        : {
            commit: input.after,
            subject: yield* git([
              "--no-replace-objects",
              "log",
              "-1",
              "--format=%s",
              input.after,
            ]),
          }
    return yield* carriedHistory({
      git,
      scan,
      base: from,
      landsAs: asked.landsAs,
      maxBytes: Math.floor(input.maxBytes / 2),
      fullBytesLeft: input.fullBytesLeft,
      ...(landing === undefined ? {} : { landing }),
    })
  })
}

function gitChangeSet(input: {
  readonly cwd: string
  readonly before: string
  readonly after: string
  readonly maxPaths: number
  readonly maxBytes: number
  readonly sameAs?: { readonly before: string; readonly after: string }
  readonly history?: ChangeSetHistory
  readonly custody?: string
}) {
  return Effect.gen(function* () {
    const key = changeSetKey(input)
    const known =
      changeSets.get(key) ??
      (input.sameAs === undefined
        ? undefined
        : changeSets.get(changeSetKey({ ...input, ...input.sameAs })))
    if (known !== undefined) return known
    const computed = yield* computedGitChangeSet(input)
    changeSets.set(key, computed)
    for (const [oldest] of changeSets) {
      if (changeSets.size <= KEPT_CHANGE_SETS) break
      changeSets.delete(oldest)
    }
    return computed
  })
}

function computedGitChangeSet(input: {
  readonly cwd: string
  readonly before: string
  readonly after: string
  readonly maxPaths: number
  readonly maxBytes: number
  readonly history?: ChangeSetHistory
  readonly custody?: string
}) {
  return Effect.gen(function* () {
    const revisions = [input.before, input.after]
    const discovered = yield* gitDiffEntries({ cwd: input.cwd, revisions })
    const bounded = discovered.slice(0, input.maxPaths)
    const whole = discovered.length === bounded.length
    const [sizes, sections] = yield* Effect.all(
      [
        gitBlobSizes(
          input,
          bounded.flatMap((entry) => [entry.beforeObject, entry.afterObject]),
        ),
        gitDiffSections({
          cwd: input.cwd,
          revisions,
          entries: bounded,
          whole,
        }).pipe(
          Effect.catch(() =>
            Effect.forEach(
              bounded,
              (entry) =>
                gitDiffSections({
                  cwd: input.cwd,
                  revisions,
                  entries: [entry],
                  whole: false,
                }).pipe(
                  Effect.map((read) => [...read.byPath]),
                  Effect.catch(() => Effect.succeed([])),
                ),
              { concurrency: 4 },
            ).pipe(
              Effect.map((read) => ({
                byPath: new Map(read.flat()),
                whole: null,
              })),
            ),
          ),
        ),
      ],
      { concurrency: 2 },
    )
    const changes = bounded.map((entry) => ({
      path: entry.path,
      status: entry.status,
      previousByteLength:
        entry.status === "added" || entry.beforeObject === null
          ? null
          : (sizes.get(entry.beforeObject) ?? null),
      nextByteLength:
        entry.status === "deleted" || entry.afterObject === null
          ? null
          : (sizes.get(entry.afterObject) ?? null),
    }))
    const textDiffs = renderedTextDiffs({
      paths: bounded.map((entry) => entry.path),
      unifiedDiffs: sections.byPath,
      budget: settlementSummaryBudget({ changes, maxBytes: input.maxBytes }),
    })
    const truncated =
      !whole || textDiffs.some((diff) => diff.disposition === "oversized")
    const unboundedFullDiffContent = !truncated
      ? null
      : whole
        ? sections.whole
        : yield* textCommand({
            cwd: input.cwd,
            args: ["diff", "--no-ext-diff", "--no-color", ...revisions],
          }).pipe(Effect.catch(() => Effect.succeed(null)))
    const changeSet = {
      changes,
      textDiffs,
      truncated,
      fullDiffArtifactId: null,
      fullDiffContent:
        unboundedFullDiffContent !== null &&
        Buffer.byteLength(unboundedFullDiffContent) <=
          FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES
          ? unboundedFullDiffContent
          : null,
      ...(yield* changedPathList({
        paths: discovered,
        listed: bounded.length,
        custody: input.custody,
        key: `${input.before}..${input.after}`,
      })),
    }
    const history = yield* gitHistoryOf({
      ...input,
      fullBytesLeft: historyBytesLeft(changeSet),
    })
    return history === undefined ? changeSet : { ...changeSet, history }
  })
}

type SealedDiff = {
  readonly paths: ReadonlyArray<string>
  readonly before: ReadonlyMap<string, string | null>
  readonly added: ReadonlyArray<string>
  readonly objects: ReadonlyArray<string>
  readonly listings?: ReadonlyMap<string, ReadonlyArray<string>>
}

const sealedDiffs = new Map<string, SealedDiff>()

function rememberSealedDiff(key: string, diff: SealedDiff) {
  sealedDiffs.set(key, diff)
  for (const [oldest] of sealedDiffs) {
    if (sealedDiffs.size <= KEPT_CHANGE_SETS) break
    sealedDiffs.delete(oldest)
  }
  return diff
}

function sealedDiff(
  mirror: string,
  before: string,
  after: string,
  tree: string | null,
) {
  return textCommand({
    args: ["--git-dir", mirror, ...RAW_TREE_DIFF_ARGS, before, after],
  }).pipe(
    Effect.map((output) => {
      const read = rawTreeDiff(output)
      return rememberSealedDiff(`${before}..${after}`, {
        ...read,
        objects: tree === null ? [] : [after, tree, ...read.objects],
      })
    }),
  )
}

function gitLiveChangeSet(input: {
  readonly cwd: string
  readonly lens: CopyLens
  readonly before: string
  readonly maxPaths: number
  readonly maxBytes: number
}) {
  return Effect.gen(function* () {
    const tracked = yield* gitDiffEntries({
      ...input,
      revisions: [input.before],
    })
    const untracked = yield* textCommand(
      inGitPlace(input, {
        args: ["ls-files", "--others", "--exclude-standard", "-z"],
      }),
    )
    const sizes = yield* gitBlobSizes(
      input,
      tracked.map((entry) => entry.beforeObject),
    )
    const changes = yield* Effect.forEach(
      [
        ...tracked,
        ...untracked
          .split("\0")
          .filter(Boolean)
          .map((path) => ({
            path,
            status: "added" as const,
            typeChanged: false,
            beforeObject: null,
            afterObject: null,
          })),
      ],
      (entry) =>
        (entry.status === "deleted"
          ? Effect.succeed(null)
          : workingTreeEntrySize(input.cwd, entry.path)
        ).pipe(
          Effect.map((nextByteLength) => ({
            path: entry.path,
            status: entry.status,
            previousByteLength:
              entry.status === "added" || entry.beforeObject === null
                ? null
                : (sizes.get(entry.beforeObject) ?? null),
            nextByteLength,
          })),
        ),
      { concurrency: 8 },
    )
    const boundedChanges = changes.slice(0, input.maxPaths)
    const boundedPaths = new Set(boundedChanges.map((change) => change.path))
    const diffed = tracked.filter(
      (entry) => entry.status !== "added" && boundedPaths.has(entry.path),
    )
    const sections = yield* gitDiffSections({
      ...input,
      revisions: [input.before],
      entries: diffed,
      whole: diffed.length === tracked.length,
    })
    const textDiffs = renderedTextDiffs({
      paths: diffed.map((entry) => entry.path),
      unifiedDiffs: sections.byPath,
      budget: settlementSummaryBudget({
        changes: boundedChanges,
        maxBytes: input.maxBytes,
      }),
    }).map((diff) =>
      diff.disposition === "rendered"
        ? diff
        : {
            path: diff.path,
            disposition: diff.disposition,
            beforeText: null,
            afterText: null,
            unifiedDiff: null,
            fullDiffArtifactId: null,
          },
    )
    return {
      changes: boundedChanges,
      textDiffs,
      truncated:
        changes.length > boundedChanges.length ||
        textDiffs.some((diff) => diff.disposition === "oversized"),
      fullDiffArtifactId: null,
    } as const
  })
}

type GitReadViewInput = Parameters<
  RuntimeFolderKindProviderServiceApi["readView"]
>[0]
type GitEditCopyInput = Parameters<
  RuntimeFolderKindProviderServiceApi["editCopy"]
>[0]

const GIT_EDIT_COPY_IDENTITY = {
  GIT_AUTHOR_NAME: "Outer",
  GIT_AUTHOR_EMAIL: "receipts@outer.local",
  GIT_COMMITTER_NAME: "Outer",
  GIT_COMMITTER_EMAIL: "receipts@outer.local",
}

const NO_FILTER_ATTRIBUTES = "* -filter\n"

const FOLDER_STATE_MESSAGE = "The folder as its disk shows it"
const FOLDER_STATE_INDEX = "folder-state.index"
const KEPT_INDEX_WHOLE = ["-c", "core.splitIndex=false"] as const

function keptIndexOf(custody: string) {
  return `${custody}/${FOLDER_STATE_INDEX}`
}

function ownerFolderState(input: {
  readonly folder: string
  readonly custody: string
  readonly head: string
}) {
  const asPerson = gitFolderState({ git: textCommand, folder: input.folder })
  const keptIndex = keptIndexOf(input.custody)
  return inKeptIndexTurn(
    keptIndex,
    Effect.gen(function* () {
      const staged = yield* textCommand({
        cwd: input.folder,
        args: [
          "--no-optional-locks",
          "diff-index",
          "--cached",
          "--name-only",
          input.head,
          "--",
        ],
      })
      if (staged !== "") return yield* asPerson
      return yield* refreshedKeptIndex({
        folder: input.folder,
        keptIndex,
        commit: input.head,
      }).pipe(
        Effect.flatMap((env) =>
          gitFolderState({
            git: (asked) =>
              textCommand({
                ...asked,
                env: { ...asked.env, ...env },
                args: [...KEPT_INDEX_WHOLE, ...asked.args],
              }),
            folder: input.folder,
          }),
        ),
        Effect.catch(() =>
          forgetKeptIndex(keptIndex).pipe(Effect.andThen(asPerson)),
        ),
      )
    }),
  )
}

function ownerCheckout(input: GitReadViewInput) {
  return Effect.gen(function* () {
    const branch = yield* folderBranch(
      yield* decodeDescriptor(input.context.descriptor),
    )
    if (input.folder === undefined)
      return yield* Effect.fail(
        providerFailure(
          "action_unsupported",
          "A Git repository is read where it is only from the owner's folder on this computer.",
        ),
      )
    return { folder: input.folder.mountPath, branch }
  })
}

function versionOnDisk(input: Pick<GitReadViewInput, "custody" | "version">) {
  return Effect.gen(function* () {
    const path = yield* Path
    const { commitSha, folderCommitSha } = yield* decodeProviderRef(
      input.version.providerRef,
    )
    return yield* commitFilesOnDisk({
      git: textCommand,
      gitDir: custodyMirror(input.custody.mountPath),
      commit: folderCommitSha ?? commitSha,
      versions: path.join(input.custody.mountPath, "versions"),
    })
  })
}

function readViewToClone(
  input: Pick<GitReadViewInput, "custody" | "version">,
  indexAt: string,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const shown = yield* versionOnDisk(input)
    const index = versionIndexOnDisk(shown)
    if ((yield* versionSealed(shown)) || !(yield* fileSystem.exists(index)))
      return undefined
    if ((yield* cloneFiles([{ from: index, to: indexAt }])) === "cloned")
      return shown
    yield* fileSystem.remove(indexAt, { force: true })
    return undefined
  })
}

function gitReadView(input: GitReadViewInput) {
  return Effect.gen(function* () {
    if (input.folder === undefined)
      return {
        path: yield* versionOnDisk(input),
        sharedReadPaths: [],
        sharedWritePaths: [],
      }
    const fs = yield* FileSystem
    const { folder: folderPath } = yield* ownerCheckout(input)
    const root = yield* fs.realPath(folderPath)
    const gitDir = yield* textCommand({
      cwd: folderPath,
      args: ["rev-parse", "--absolute-git-dir"],
    })
    return {
      path: folderPath,
      sharedReadPaths: (yield* gitReadDirectories({
        git: textCommand,
        gitDir,
      })).filter(
        (directory) => directory !== root && !directory.startsWith(`${root}/`),
      ),
      sharedWritePaths: [],
    }
  })
}

function editBaseRef(target: string) {
  return `refs/outer/edit-bases/${new CryptoHasher("sha256")
    .update(target)
    .digest("hex")
    .slice(0, 24)}`
}

function leftOutPathspecs(leaveOut: ReadonlyArray<string>) {
  return leaveOut.length === 0
    ? []
    : ["--", ...leaveOut.map((path) => `:(exclude,top,literal)${path}`)]
}

function stagedWorkingState(input: {
  readonly folder: string
  readonly ownerIndex: string
  readonly index: string
  readonly leaveOut: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    if (yield* fileSystem.exists(input.ownerIndex))
      yield* fileSystem.copyFile(input.ownerIndex, input.index)
    const env = { GIT_INDEX_FILE: input.index }
    yield* textCommand({
      cwd: input.folder,
      env,
      args: ["add", "--all", ...leftOutPathspecs(input.leaveOut)],
    })
    return yield* textCommand({
      cwd: input.folder,
      env,
      args: ["write-tree"],
    })
  })
}

function folderStateOverMerge(input: {
  readonly mirror: string
  readonly canonical: {
    readonly commitSha: string
    readonly folderCommitSha?: string | undefined
  }
  readonly merged: string
  readonly occurredAt: string
}) {
  return Effect.gen(function* () {
    const folderPath = input.canonical.folderCommitSha
    if (folderPath === undefined) return undefined
    if (input.merged === input.canonical.commitSha) return folderPath
    const changedFrom = (commit: string) =>
      pathList({
        args: [
          "--git-dir",
          input.mirror,
          "diff",
          "--name-only",
          "--no-renames",
          "-z",
          input.canonical.commitSha,
          commit,
        ],
      })
    const [edited, merging, combined] = yield* Effect.all(
      [
        gitOutcome(changedFrom(folderPath)),
        gitOutcome(changedFrom(input.merged)),
        gitOutcome(
          withHolo(
            mergeCommits(input.mirror, {
              start: input.canonical.commitSha,
              ours: input.merged,
              theirs: folderPath,
            }),
          ),
        ),
      ],
      { concurrency: 3 },
    )
    if (
      Exit.isFailure(edited) ||
      Exit.isFailure(merging) ||
      Exit.isFailure(combined) ||
      !combined.value.clean
    )
      return undefined
    const editedPaths = new Set(edited.value)
    if (merging.value.some((path) => editedPaths.has(path))) return undefined
    const tree = combined.value.tree
    if (tree === (yield* treeOfCommit(input.mirror, input.merged)))
      return undefined
    return yield* writeCommitObject({
      objects: `${input.mirror}/objects`,
      tree,
      parents: [input.merged],
      identity: GIT_EDIT_COPY_IDENTITY,
      message: FOLDER_STATE_MESSAGE,
      at: new Date(input.occurredAt),
      zone: "+0000",
    })
  })
}

function treeOnPinnedBranch(input: {
  readonly folder: string
  readonly branch: string
  readonly head: string
  readonly pinned: string
  readonly tree: string
}) {
  return Effect.gen(function* () {
    if (input.head === input.pinned) return input.tree
    const carried = yield* textCommand({
      cwd: input.folder,
      env: GIT_EDIT_COPY_IDENTITY,
      args: [
        "commit-tree",
        input.tree,
        "-p",
        input.head,
        "-m",
        "The owner's folder as it is now",
      ],
    })
    const merged = yield* gitOutcome(
      textCommand({
        cwd: input.folder,
        args: [
          "merge-tree",
          "--write-tree",
          "--no-messages",
          `--merge-base=${input.head}`,
          input.pinned,
          carried,
        ],
      }),
    )
    if (Exit.isFailure(merged))
      return yield* Effect.fail(
        providerFailure(
          "materialization_failed",
          `The changes in the owner's folder do not apply to the ${input.branch} branch, so no edit copy was made.`,
        ),
      )
    return merged.value.split("\n")[0]!.trim()
  })
}

function ownerLocation(checkout: {
  readonly folder: string
  readonly branch: string
}) {
  return textCommand({
    cwd: checkout.folder,
    args: [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--git-path",
      "index",
      "HEAD^{commit}",
      "HEAD^{tree}",
      "--symbolic-full-name",
      "HEAD",
    ],
  }).pipe(
    Effect.map((text) => {
      const [common = "", index = "", head = "", headTree = "", headRef = ""] =
        text.split("\n")
      return { ...checkout, common, index, head, headTree, headRef }
    }),
  )
}

function commitIntoRepository(input: {
  readonly repository: string
  readonly from: string
  readonly commit: string
}) {
  return gitAnswer(
    textCommand({
      cwd: input.repository,
      args: ["cat-file", "-e", `${input.commit}^{commit}`],
    }),
  ).pipe(
    Effect.flatMap((held) =>
      Option.isSome(held)
        ? Effect.void
        : textCommand({
            untimed: true,
            cwd: input.repository,
            args: [
              "-c",
              "uploadpack.allowAnySHA1InWant=true",
              "fetch",
              "--quiet",
              "--no-tags",
              "--no-write-fetch-head",
              input.from,
              input.commit,
            ],
          }).pipe(Effect.asVoid),
    ),
  )
}

function applyContextRemotes(
  gitDir: string,
  remotes:
    | ReadonlyArray<{ readonly name: string; readonly url: string }>
    | undefined,
) {
  if (remotes === undefined || remotes.length === 0) return Effect.void
  return Effect.forEach(
    remotes,
    (remote) =>
      textCommand({
        args: [
          "--git-dir",
          gitDir,
          "config",
          "--",
          `remote.${remote.name}.url`,
          remote.url,
        ],
      }).pipe(
        Effect.andThen(
          textCommand({
            args: [
              "--git-dir",
              gitDir,
              "config",
              "--",
              `remote.${remote.name}.fetch`,
              `+refs/heads/*:refs/remotes/${remote.name}/*`,
            ],
          }),
        ),
      ),
    { discard: true },
  )
}

function gitEditCopy(input: GitEditCopyInput) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const staging = input.staging.mountPath
    const target = input.target.mountPath
    const owner =
      input.folder === undefined
        ? undefined
        : yield* ownerLocation(yield* ownerCheckout(input))
    const source = owner?.common ?? custodyMirror(input.custody.mountPath)
    const versionRef = yield* decodeProviderRef(input.version.providerRef)
    const head = owner?.head ?? versionRef.commitSha
    const startsAtVersion = input.startsAtVersion === true
    const folderShown =
      owner === undefined || startsAtVersion
        ? versionRef.folderCommitSha
        : undefined
    const onBranch =
      owner === undefined || startsAtVersion
        ? ""
        : owner.headRef === `refs/heads/${owner.branch}`
          ? owner.head
          : yield* textCommand({
              cwd: owner.folder,
              args: [
                "rev-parse",
                "--verify",
                "--quiet",
                `refs/heads/${owner.branch}^{commit}`,
              ],
            }).pipe(Effect.catch(unlessGitDidNotRun("")))
    const pinned = startsAtVersion
      ? versionRef.commitSha
      : onBranch === ""
        ? head
        : onBranch
    for (const place of [staging, target])
      yield* fileSystem.remove(place, { recursive: true, force: true })
    const folderState =
      owner === undefined
        ? undefined
        : yield* ownerFolderState({
            folder: owner.folder,
            custody: input.custody.mountPath,
            head: owner.head,
          })
    const leftOut = input.leftOutOfCheckout ?? []
    const shownOnDisk =
      owner === undefined ? yield* readViewToClone(input, target) : undefined
    if (shownOnDisk !== undefined)
      yield* showingLife(textCommand, cloneTree(shownOnDisk, staging, leftOut))
    else if (owner === undefined || folderState === undefined)
      yield* fileSystem.makeDirectory(staging, { recursive: true })
    else
      yield* showingLife(
        textCommand,
        cloneTree(owner.folder, staging, [
          ".git",
          ".jj",
          ...folderState.leftOut,
          ...leftOut,
        ]),
      )
    const gitDir = yield* privateGitRepository({
      git: textCommand,
      source,
      gitDir: path.join(staging, ".git"),
      hostedRemotesOnly: owner === undefined,
    })
    if (owner === undefined)
      yield* applyContextRemotes(gitDir, input.context.remotes)
    yield* fileSystem.writeFileString(
      path.join(gitDir, "config"),
      "[core]\n\tbare = false\n\tcheckStat = minimal\n\ttrustctime = false\n",
      { flag: "a" },
    )
    yield* excludeUnlandedCopyIn(path.join(gitDir, "info", "exclude"))
    const noFilters = path.join(gitDir, "info", "attributes")
    yield* fileSystem.writeFileString(noFilters, NO_FILTER_ATTRIBUTES)
    if (owner !== undefined && startsAtVersion)
      yield* Effect.forEach(
        folderShown === undefined ? [pinned] : [pinned, folderShown],
        (commit) =>
          commitIntoRepository({
            repository: staging,
            from: custodyMirror(input.custody.mountPath),
            commit,
          }),
        { discard: true },
      )
    yield* fileSystem.writeFileString(path.join(gitDir, "HEAD"), `${pinned}\n`)
    if (shownOnDisk !== undefined) {
      const index = path.join(gitDir, "index")
      yield* fileSystem.rename(target, index)
      const now = new Date()
      yield* fileSystem.utimes(index, now, now)
    }
    const pinnedTree =
      owner !== undefined && pinned === head
        ? owner.headTree
        : yield* textCommand({
            cwd: staging,
            args: ["rev-parse", `${pinned}^{tree}`],
          })
    const folderIsHead =
      folderState?.clean === true &&
      pinned === head &&
      folderShown === undefined
    if (
      owner !== undefined &&
      folderIsHead &&
      (yield* fileSystem.exists(owner.index))
    )
      yield* fileSystem.copyFile(owner.index, path.join(gitDir, "index"))
    const ownerTree =
      owner === undefined
        ? undefined
        : folderIsHead
          ? owner.headTree
          : yield* stagedWorkingState({
              folder: staging,
              ownerIndex: owner.index,
              index: path.join(gitDir, "index"),
              leaveOut: leftOut,
            })
    const tree =
      folderShown !== undefined
        ? yield* textCommand({
            cwd: staging,
            args: ["rev-parse", `${folderShown}^{tree}`],
          })
        : owner === undefined || ownerTree === undefined || startsAtVersion
          ? pinnedTree
          : yield* treeOnPinnedBranch({
              folder: staging,
              branch: owner.branch,
              head,
              pinned,
              tree: ownerTree,
            })
    const base =
      tree === pinnedTree
        ? pinned
        : folderShown !== undefined
          ? folderShown
          : yield* textCommand({
              cwd: staging,
              env: commitIdentityOr(GIT_EDIT_COPY_IDENTITY, {
                committer: input.committer,
                author: input.committer,
              }),
              args: [
                "commit-tree",
                tree,
                "-p",
                pinned,
                "-m",
                "Uncommitted changes in the owner's folder",
              ],
            })
    if (ownerTree === undefined && shownOnDisk === undefined)
      yield* textCommand({
        cwd: staging,
        args: ["read-tree", "-u", "--reset", tree],
      })
    else if (ownerTree !== undefined && ownerTree !== tree)
      yield* textCommand({
        cwd: staging,
        args: ["read-tree", "-u", "-m", ownerTree, tree],
      })
    if (owner === undefined ? tree !== pinnedTree : !folderIsHead)
      yield* textCommand({ cwd: staging, args: ["reset", "--quiet"] })
    const mirror = custodyMirror(input.custody.mountPath)
    const mirrorHolds = yield* gitAnswer(
      textCommand({
        args: ["--git-dir", mirror, "cat-file", "-e", `${base}^{commit}`],
      }),
    )
    if (Option.isSome(mirrorHolds))
      yield* writeLooseRef(mirror, editBaseRef(target), base)
    else
      yield* textCommand({
        untimed: true,
        cwd: staging,
        args: [
          "-c",
          "core.hooksPath=/dev/null",
          "push",
          "--quiet",
          "--no-verify",
          mirror,
          `+${base}:${editBaseRef(target)}`,
        ],
      })
    if (leftOut.length > 0)
      yield* sparseCheckoutWithout({ copy: staging, leftOut })
    yield* fileSystem.remove(noFilters)
    yield* fileSystem.rename(staging, target)
    return {
      path: target,
      baseVersion: { kind: "git_commit", commitSha: base },
      leftOutOfCheckout: leftOut,
    }
  })
}

function sparseCheckoutWithout(input: {
  readonly copy: string
  readonly leftOut: ReadonlyArray<string>
}) {
  return input.leftOut.length === 0
    ? textCommand({
        cwd: input.copy,
        args: ["sparse-checkout", "disable"],
      })
    : textCommand({
        cwd: input.copy,
        args: [
          "sparse-checkout",
          "set",
          "--no-cone",
          ...leftOutSparsePatterns(input.leftOut),
        ],
      })
}

function markLeftOut(lens: CopyLens, leftOut: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (leftOut.length === 0) return
    const listed = yield* textCommand(
      inCopyLens(
        lens,
        {
          args: [
            "--literal-pathspecs",
            "ls-files",
            "-z",
            "--",
            ...leftOut.map((folderPath) => `${folderPath}/`),
          ],
        },
        { workTree: true },
      ),
    )
    if (listed === "") return
    yield* textCommand(
      inCopyLens(
        lens,
        {
          args: ["update-index", "--skip-worktree", "-z", "--stdin"],
          stdin: Buffer.from(`${listed}\0`),
        },
        { workTree: true },
      ),
    )
  })
}

type GitWidenEditCopyInput = Parameters<
  NonNullable<RuntimeFolderKindProviderServiceApi["widenEditCopy"]>
>[0]

function gitWidenEditCopy(input: GitWidenEditCopyInput) {
  return Effect.gen(function* () {
    const copy = input.copy.mountPath
    const mirror = custodyMirror(input.custody.mountPath)
    const base = yield* decodeProviderRef(
      input.baseVersion ?? input.version.providerRef,
    )
    const leftOut = input.leftOutOfCheckout ?? []
    const refusedHere = (cause: CopyTreeRefused) =>
      providerFailure("materialization_failed", cause.message)
    const heldAside = input.heldAside?.mountPath
    if (heldAside === undefined)
      return yield* Effect.fail(
        providerFailure(
          "materialization_failed",
          "No folder to hold folders aside in was granted, so nothing was brought into the Task's copy.",
        ),
      )
    for (const folderPath of input.folders) {
      const kind = yield* gitAnswer(
        textCommand({
          args: [
            "--git-dir",
            mirror,
            "cat-file",
            "-t",
            `${base.commitSha}:${folderPath}`,
          ],
        }),
      )
      const placed =
        Option.getOrElse(kind, () => "") === "tree"
          ? bringIntoCopy({
              heldAside,
              copyRoot: copy,
              taskFolder: input.taskFolder,
              copyId: input.copyId,
              folder: folderPath,
              fill: (staged) =>
                exportGitFolder({
                  git: textCommand,
                  gitDir: mirror,
                  commit: base.commitSha,
                  folderPath,
                  leftOut,
                  staged,
                }),
            })
          : removeFromCopy({
              heldAside,
              copyRoot: copy,
              taskFolder: input.taskFolder,
              copyId: input.copyId,
              folder: folderPath,
            })
      yield* placed.pipe(
        Effect.catchTag("CopyTreeRefused", (cause) =>
          Effect.fail(refusedHere(cause)),
        ),
      )
    }
    const copyAt = yield* checkedCopyRoot({
      heldAside,
      copyRoot: copy,
      taskFolder: input.taskFolder,
    })
    if (copyAt === null)
      return yield* Effect.fail(
        providerFailure(
          "materialization_failed",
          `The Task's copy is not at ${copy} as Outer made it, or a part of that path is a link, so its sparse checkout was not changed.`,
        ),
      )
    const repository = yield* taskCopyGit(copyAt)
    yield* withCopyLens(
      {
        copy: repository,
        custody: input.custody.mountPath,
        index: true,
      },
      (lens) =>
        sparseCheckoutThroughLens({
          copy: repository,
          lens,
          leftOut,
          run: (args) =>
            textCommand(inCopyLens(lens, { args }, { workTree: true })),
        }),
    )
    return { widened: true }
  })
}

type GitReleaseReadViewsInput = Parameters<
  NonNullable<RuntimeFolderKindProviderServiceApi["releaseReadViews"]>
>[0]

function gitReleaseReadViews(input: GitReleaseReadViewsInput) {
  return Effect.gen(function* () {
    const path = yield* Path
    return yield* releaseVersionsOnDisk({
      versions: path.join(input.custody.mountPath, "versions"),
      held: input.held,
    })
  })
}

type GitReleaseEditCopyInput = Parameters<
  NonNullable<RuntimeFolderKindProviderServiceApi["releaseEditCopy"]>
>[0]

function gitReleaseEditCopy(input: GitReleaseEditCopyInput) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem.remove(input.target.mountPath, {
      recursive: true,
      force: true,
    })
    yield* gitAnswer(
      textCommand({
        args: [
          "--git-dir",
          custodyMirror(input.custody.mountPath),
          "update-ref",
          "-d",
          editBaseRef(input.target.mountPath),
        ],
      }),
    )
    return { released: true }
  })
}

type GitResumeEditCopyInput = Parameters<
  NonNullable<RuntimeFolderKindProviderServiceApi["resumeEditCopy"]>
>[0]

function gitResumeEditCopy(input: GitResumeEditCopyInput) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const staging = input.staging.mountPath
    const target = input.target.mountPath
    const mirror = custodyMirror(input.custody.mountPath)
    const sealed = (yield* decodeProviderRef(input.sealed.providerRef))
      .commitSha
    const version = yield* decodeProviderRef(input.base.providerRef)
    const details = decodeCopyHeadDetails(
      input.sealed.providerAttestation.details,
    )
    if (Option.isNone(details))
      return {
        outcome: "unsupported" as const,
        message:
          "The sealed version does not say which commit its copy was based on.",
      }
    const base = details.value.parent
    const held = (commit: string) =>
      gitAnswer(
        textCommand({
          args: ["--git-dir", mirror, "cat-file", "-e", `${commit}^{commit}`],
        }),
      ).pipe(Effect.map(Option.isSome))
    const head =
      details.value.head !== undefined && (yield* held(details.value.head))
        ? details.value.head
        : version.commitSha
    for (const commit of [base, sealed, head])
      if (!(yield* held(commit)))
        return {
          outcome: "unsupported" as const,
          message: `This computer does not hold commit ${commit} of the Task's copy.`,
        }
    for (const place of [staging, target])
      yield* fileSystem.remove(place, { recursive: true, force: true })
    const leftOut = input.leftOutOfCheckout ?? []
    const shownOnDisk = yield* readViewToClone(
      { custody: input.custody, version: input.base },
      target,
    )
    if (shownOnDisk === undefined)
      yield* fileSystem.makeDirectory(staging, { recursive: true })
    else
      yield* showingLife(textCommand, cloneTree(shownOnDisk, staging, leftOut))
    const gitDir = yield* privateGitRepository({
      git: textCommand,
      source: mirror,
      gitDir: path.join(staging, ".git"),
      hostedRemotesOnly: true,
    })
    yield* applyContextRemotes(gitDir, input.context.remotes)
    yield* fileSystem.writeFileString(
      path.join(gitDir, "config"),
      "[core]\n\tbare = false\n\tcheckStat = minimal\n\ttrustctime = false\n",
      { flag: "a" },
    )
    yield* excludeUnlandedCopyIn(path.join(gitDir, "info", "exclude"))
    const noFilters = path.join(gitDir, "info", "attributes")
    yield* fileSystem.writeFileString(noFilters, NO_FILTER_ATTRIBUTES)
    yield* fileSystem.writeFileString(path.join(gitDir, "HEAD"), `${head}\n`)
    if (shownOnDisk === undefined)
      yield* textCommand({
        cwd: staging,
        args: ["read-tree", "-u", "--reset", sealed],
      })
    else {
      const index = path.join(gitDir, "index")
      yield* fileSystem.rename(target, index)
      const now = new Date(yield* Clock.currentTimeMillis)
      yield* fileSystem.utimes(index, now, now)
      if (leftOut.length > 0)
        yield* sparseCheckoutWithout({ copy: staging, leftOut })
      yield* textCommand({
        cwd: staging,
        args: [
          "read-tree",
          "-u",
          "-m",
          version.folderCommitSha ?? version.commitSha,
          sealed,
        ],
      })
    }
    yield* textCommand({ cwd: staging, args: ["reset", "--quiet"] })
    yield* writeLooseRef(mirror, editBaseRef(target), base)
    if (leftOut.length > 0)
      yield* sparseCheckoutWithout({ copy: staging, leftOut })
    for (const { commit, ref } of carriedRefUpdates(details.value.refs))
      if (yield* held(commit))
        yield* textCommand({ cwd: staging, args: ["update-ref", ref, commit] })
    const branch = details.value.branch
    if (branch !== undefined)
      yield* textCommand({
        cwd: staging,
        args: ["update-ref", `refs/heads/${branch}`, head],
      }).pipe(
        Effect.andThen(
          textCommand({
            cwd: staging,
            args: ["symbolic-ref", "HEAD", `refs/heads/${branch}`],
          }),
        ),
      )
    yield* fileSystem.remove(noFilters)
    yield* fileSystem.rename(staging, target)
    return {
      outcome: "made" as const,
      path: target,
      baseVersion: { kind: "git_commit", commitSha: base },
      leftOutOfCheckout: leftOut,
    }
  })
}

type GitRebaseEditCopyInput = Parameters<
  NonNullable<RuntimeFolderKindProviderServiceApi["rebaseEditCopy"]>
>[0]

function copyHeadText(copy: TaskCopyRepository) {
  return readInTaskCopy(copy, "HEAD").pipe(
    Effect.map((bytes) =>
      Option.match(bytes, {
        onNone: () => "",
        onSome: (held) => new TextDecoder().decode(held).trim(),
      }),
    ),
  )
}

function copyHeadPlace(copy: TaskCopyRepository) {
  return copyHeadText(copy).pipe(
    Effect.map((text) => /^ref: (refs\/heads\/.+)$/u.exec(text)?.[1] ?? "HEAD"),
  )
}

const OWN_GIT_COMMITS =
  "The copy holds commits of its own on an older version of the folder."

function gitCopyStanding(input: {
  readonly copy: TaskCopyRepository
  readonly custody: string
  readonly base: string
  readonly target: string
}) {
  return Effect.gen(function* () {
    const head = yield* taskCopyHead(input.copy)
    if (head === input.base) return "movable" as const
    return yield* withCopyLens(
      {
        copy: input.copy,
        custody: input.custody,
        stores: [`${custodyMirror(input.custody)}/objects`],
      },
      (lens) =>
        Effect.gen(function* () {
          const reaches = (ancestor: string, descendant: string) =>
            ancestor === descendant
              ? Effect.succeed(true)
              : command(
                  inCopyLens(lens, {
                    args: ["merge-base", "--is-ancestor", ancestor, descendant],
                  }),
                ).pipe(Effect.as(true), Effect.catch(unlessGitDidNotRun(false)))
          if (yield* reaches(head, input.base)) return "movable" as const
          const sits =
            (yield* reaches(input.target, head)) &&
            (input.target === input.base ||
              !(yield* reaches(input.target, input.base)))
          if (sits) return "holds" as const
          return (yield* reaches(head, input.target))
            ? ("movable" as const)
            : ("own_commits" as const)
        }),
    )
  })
}

function gitMovedBase(input: {
  readonly custody: string
  readonly from: {
    readonly commitSha: string
    readonly folderCommitSha?: string | undefined
  }
  readonly target: {
    readonly commitSha: string
    readonly folderCommitSha?: string | undefined
  }
  readonly base: string
}) {
  return Effect.gen(function* () {
    const mirror = custodyMirror(input.custody)
    const shown = input.target.folderCommitSha ?? input.target.commitSha
    const tree = yield* carriedBaseTree({
      git: textCommand,
      gitBytes: (args) => command({ args }),
      gitDir: mirror,
      scratch: input.custody,
      from: input.from.folderCommitSha ?? input.from.commitSha,
      to: shown,
      base: input.base,
    })
    return tree === (yield* treeOfCommit(mirror, shown))
      ? shown
      : yield* textCommand({
          env: GIT_EDIT_COPY_IDENTITY,
          args: [
            "--git-dir",
            mirror,
            "commit-tree",
            tree,
            "-p",
            input.target.commitSha,
            "-m",
            "Uncommitted changes in the owner's folder",
          ],
        })
  })
}

function gitRebaseEditCopy(input: GitRebaseEditCopyInput) {
  return Effect.gen(function* () {
    const copy = yield* taskCopyGit(input.copy.mountPath)
    const fileSystem = yield* FileSystem
    const custody = input.custody.mountPath
    const mirror = custodyMirror(custody)
    const base = yield* decodeProviderRef(input.baseVersion)
    const target = yield* decodeProviderRef(input.version.providerRef)
    const basedOn = (commitSha: string) => ({
      kind: "git_commit" as const,
      commitSha,
    })
    const standing = yield* gitCopyStanding({
      copy,
      custody,
      base: base.commitSha,
      target: target.commitSha,
    })
    if (standing === "own_commits")
      return input.probe === true
        ? { outcome: "own_commits" as const, message: OWN_GIT_COMMITS }
        : { outcome: "kept" as const, message: OWN_GIT_COMMITS }
    if (standing === "holds") {
      if (input.probe !== true)
        yield* writeLooseRef(
          mirror,
          editBaseRef(input.copy.mountPath),
          target.commitSha,
        )
      return input.probe === true
        ? {
            outcome: "rebased" as const,
            baseVersion: basedOn(target.commitSha),
            holds: true,
          }
        : {
            outcome: "rebased" as const,
            baseVersion: basedOn(target.commitSha),
          }
    }
    const headAt = yield* copyHeadPlace(copy)
    const head = yield* taskCopyHead(copy)
    if (input.probe === true)
      return {
        outcome: "rebased" as const,
        baseVersion: basedOn(target.folderCommitSha ?? target.commitSha),
        replaces: [headAt, "index"].map((file) => `${copy.gitPath}/${file}`),
      }
    const moved = yield* gitMovedBase({
      custody,
      from: yield* decodeProviderRef(input.base.providerRef),
      target,
      base: base.commitSha,
    })
    yield* withCopyLens({ copy, custody }, (lens) =>
      Effect.gen(function* () {
        const absent = yield* Effect.filter(
          [...new Set([moved, target.commitSha])],
          (commit) =>
            gitAnswer(
              textCommand(
                inCopyLens(lens, {
                  args: ["cat-file", "-e", `${commit}^{commit}`],
                }),
              ),
            ).pipe(Effect.map(Option.isNone)),
        )
        if (absent.length > 0)
          yield* packedIntoTaskCopy({
            copy,
            lens,
            gitDir: mirror,
            want: absent,
            have: [base.commitSha],
            git: textCommand,
          })
      }),
    )
    yield* placeInTaskCopy(
      copy,
      headAt,
      new TextEncoder().encode(`${target.commitSha}\n`),
    )
    yield* withCopyLens(
      { copy, custody, stores: [`${mirror}/objects`], index: true },
      (lens) =>
        gitAnswer(
          textCommand(
            inCopyLens(lens, {
              args: ["read-tree", "-i", "-m", head, target.commitSha],
            }),
          ),
        ).pipe(
          Effect.flatMap((carried) =>
            Option.isSome(carried)
              ? Effect.void
              : textCommand(
                  inCopyLens(lens, { args: ["read-tree", target.commitSha] }),
                ),
          ),
          Effect.andThen(markLeftOut(lens, input.leftOutOfCheckout ?? [])),
          Effect.andThen(fileSystem.readFile(lens.index)),
          Effect.flatMap((index) => placeInTaskCopy(copy, "index", index)),
        ),
    )
    yield* writeLooseRef(mirror, editBaseRef(input.copy.mountPath), moved)
    return { outcome: "rebased" as const, baseVersion: basedOn(moved) }
  })
}

function gitFetchIntoCopy(input: {
  readonly copyPath: string
  readonly custody: string
  readonly base: string
  readonly commit: string
  readonly name: string
}) {
  return Effect.gen(function* () {
    const copy = yield* taskCopyGit(input.copyPath)
    const mirror = custodyMirror(input.custody)
    yield* withCopyLens({ copy, custody: input.custody }, (lens) =>
      gitAnswer(
        textCommand(
          inCopyLens(lens, {
            args: ["cat-file", "-e", `${input.commit}^{commit}`],
          }),
        ),
      ).pipe(
        Effect.flatMap((held) =>
          Option.isSome(held)
            ? Effect.void
            : packedIntoTaskCopy({
                copy,
                lens,
                gitDir: mirror,
                want: [input.commit],
                have: [input.base],
                git: textCommand,
              }),
        ),
      ),
    )
    yield* refPlacedInTaskCopy({
      copy,
      ref: fetchedRef(input.name),
      commit: input.commit,
    })
    const forkedAt = yield* gitAnswer(
      textCommand({
        args: ["--git-dir", mirror, "merge-base", input.base, input.commit],
      }),
    )
    return {
      outcome: "fetched" as const,
      revision: input.commit,
      named: `outer/${input.name}`,
      paths: Option.isNone(forkedAt)
        ? []
        : yield* namesChangedBetween({
            git: textCommand,
            gitDir: mirror,
            from: forkedAt.value,
            to: input.commit,
          }),
    }
  })
}

type GitResetEditCopyInput = Parameters<
  NonNullable<RuntimeFolderKindProviderServiceApi["resetEditCopy"]>
>[0]

function copyHeadCommit(copy: TaskCopyRepository) {
  return taskCopyHead(copy).pipe(Effect.orElseSucceed(() => ""))
}

const HALF_DONE_IN_GIT = [
  "AUTO_MERGE",
  "BISECT_LOG",
  "BISECT_START",
  "CHERRY_PICK_HEAD",
  "MERGE_HEAD",
  "MERGE_MODE",
  "MERGE_MSG",
  "REBASE_HEAD",
  "REVERT_HEAD",
  "SQUASH_MSG",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
]

function gitResetEditCopy(input: GitResetEditCopyInput) {
  return Effect.gen(function* () {
    const copy = yield* taskCopyGit(input.copy.mountPath)
    const fileSystem = yield* FileSystem
    const custody = input.custody.mountPath
    const mirror = custodyMirror(custody)
    const base = (yield* decodeProviderRef(input.baseVersion)).commitSha
    const index = yield* withCopyLens(
      { copy, custody, stores: [`${mirror}/objects`] },
      (lens) =>
        Effect.gen(function* () {
          const held = yield* gitAnswer(
            textCommand(
              inCopyLens(lens, {
                args: ["cat-file", "-e", `${base}^{commit}`],
              }),
            ),
          )
          if (Option.isNone(held))
            yield* packedIntoTaskCopy({
              copy,
              lens,
              gitDir: mirror,
              want: [base],
              have: [base],
              git: textCommand,
            })
          yield* textCommand(inCopyLens(lens, { args: ["read-tree", base] }))
          yield* markLeftOut(lens, input.leftOutOfCheckout ?? [])
          return yield* fileSystem.readFile(lens.index)
        }),
    )
    yield* removedFromTaskCopy(copy, HALF_DONE_IN_GIT)
    yield* placeInTaskCopy(copy, "HEAD", new TextEncoder().encode(`${base}\n`))
    yield* placeInTaskCopy(copy, "index", index)
    return { reset: true }
  })
}

type GitSealInput = Parameters<RuntimeFolderKindProviderServiceApi["seal"]>[0]

const COMMIT_AGAIN =
  "Check out again with task_files checkout so your shell commits under it, then commit them again, such as with git rebase --exec 'git commit --amend --no-edit --allow-empty --reset-author' onto the commit your working copy was made from, and merge again."

type SealedCommitters = {
  readonly sealedAs: string
  readonly stray?: string
}

function sealedAs(
  input: Pick<GitSealInput, "committer" | "author">,
): SealedCommitters | Record<string, never> {
  const made = madeAs(input)
  return made === undefined ? {} : { sealedAs: made }
}

const decodeCommitters = Schema.decodeUnknownOption(
  Schema.Struct({
    sealedAs: Schema.String,
    stray: Schema.optionalKey(Schema.String),
  }),
)

function committersOfSeal(
  version: SpaceFolderVersionRef,
): SealedCommitters | Record<string, never> {
  return Option.getOrElse(
    decodeCommitters(version.providerAttestation.details),
    () => ({}),
  )
}

function sealedCommitters(sealed: {
  readonly copy: TaskCopyRepository
  readonly lens: CopyLens
  readonly mirror: string
  readonly head: string
  readonly ownHead: string
  readonly base: string
  readonly input: Pick<GitSealInput, "committer" | "author" | "committers">
}) {
  return Effect.gen(function* () {
    const { input, lens, mirror } = sealed
    const under = sealedAs(input)
    if (input.committers === undefined) return under
    const listed = yield* gitAnswer(
      textCommand(
        confinedToCopy(sealed.copy, {
          args: [
            "-c",
            "core.hooksPath=/dev/null",
            "--git-dir",
            sealed.copy.gitDir,
            ...LIST_REMOTE_TIPS,
          ],
        }),
      ),
    )
    const pushed = yield* pushedCommits({
      git: (args, stdin) =>
        textCommand(
          inCopyLens(lens, {
            args,
            ...(stdin === undefined ? {} : { stdin }),
          }),
        ),
      heads: [sealed.ownHead],
      excluded: [sealed.base],
      remotes: remoteTips(Option.getOrElse(listed, () => "")),
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const stray = yield* strayCommits({
      git: mirrorGit(mirror),
      heads: [sealed.head],
      excluded: [sealed.base, ...pushed],
      committers: input.committers,
    })
    return stray.length === 0
      ? under
      : {
          ...under,
          stray: stray
            .slice(-STRAY_KEPT)
            .map(({ commit }) => commit)
            .join(" "),
        }
  })
}

function strayLanding(landing: {
  readonly mirror: string
  readonly head: string
  readonly excluded: ReadonlyArray<string>
  readonly details: SpaceFolderVersionRef["providerAttestation"]["details"]
  readonly integration: Parameters<
    NonNullable<RuntimeFolderKindProviderServiceApi["prepareIntegration"]>
  >[0]
}) {
  return Effect.gen(function* () {
    const { committer, committers } = landing.integration
    if (committer === undefined || committers === undefined) return undefined
    const checked = Option.isSome(decodeSealedAs(landing.details))
    const kept = new Set(sealedIds(landing.details).stray)
    if (checked && kept.size === 0) return undefined
    const stray = (yield* strayCommits({
      git: mirrorGit(landing.mirror),
      heads: [landing.head],
      excluded: landing.excluded,
      committers,
    })).filter(({ commit }) => !checked || kept.has(commit))
    return stray.length === 0
      ? undefined
      : strayCommitsMessage({ stray, committer, again: COMMIT_AGAIN })
  })
}

function sealedRef(commitSha: string) {
  return `refs/outer/sealed/${commitSha}`
}

function copyIndexScratch<A, E, R>(
  lens: CopyLens,
  indexBytes: Option.Option<Uint8Array>,
  use: (index: string) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    return yield* Effect.acquireUseRelease(
      fileSystem.makeTempDirectory({
        directory: lens.gitDir,
        prefix: "index-",
      }),
      (scratch) =>
        Effect.gen(function* () {
          const index = path.join(scratch, "index")
          if (Option.isSome(indexBytes))
            yield* fileSystem.writeFile(index, indexBytes.value)
          return yield* use(index)
        }),
      (scratch) =>
        fileSystem.remove(scratch, { recursive: true }).pipe(Effect.ignore),
    )
  })
}

function copyWorkingTree(input: {
  readonly lens: CopyLens
  readonly indexBytes: Option.Option<Uint8Array>
  readonly leaveOut: ReadonlyArray<string>
}) {
  return copyIndexScratch(input.lens, input.indexBytes, (index) =>
    Effect.gen(function* () {
      const env = { GIT_INDEX_FILE: index }
      yield* addedInLens(input.lens, env, input.leaveOut)
      return yield* textCommand(
        inCopyLens(input.lens, { env, args: ["write-tree"] }),
      )
    }),
  )
}

function ignoredInLens(lens: CopyLens, folders: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (folders.length === 0) return
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* fileSystem.writeFileString(
      path.join(lens.gitDir, "info", "exclude"),
      `\n${folders.map((folderPath) => `/${folderPath.replace(/[\\*?[\] ]/gu, "\\$&")}`).join("\n")}\n`,
      { flag: "a" },
    )
  })
}

function addedInLens(
  lens: CopyLens,
  env: Readonly<Record<string, string>>,
  leaveOut: ReadonlyArray<string>,
  writes: ReadonlyArray<string> = [],
) {
  return Effect.gen(function* () {
    const entries = (yield* textCommand(
      inCopyLens(
        lens,
        { env, args: ["ls-files", "--stage", "-z"] },
        { workTree: true, writes },
      ),
    ))
      .split("\0")
      .filter((entry) => entry !== "")
    const indexed = entries.map((entry) => entry.slice(entry.indexOf("\t") + 1))
    const gitlinks = entries
      .filter((entry) => entry.startsWith("160000 "))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1))
    const holdsIndexed = (folderPath: string) =>
      indexed.some(
        (entryPath) =>
          entryPath === folderPath || entryPath.startsWith(`${folderPath}/`),
      )
    yield* ignoredInLens(
      lens,
      leaveOut.filter((folderPath) => !holdsIndexed(folderPath)),
    )
    return yield* textCommand(
      inCopyLens(
        lens,
        {
          env,
          args: [
            "add",
            "--all",
            ...leftOutPathspecs([
              ...leaveOut.filter(holdsIndexed),
              ...gitlinks,
            ]),
          ],
        },
        { workTree: true, writes },
      ),
    )
  })
}

function sealedCommit(input: {
  readonly lens: CopyLens
  readonly indexBytes: Option.Option<Uint8Array>
  readonly head: string
  readonly leaveOut: ReadonlyArray<string>
  readonly title: string
  readonly identity: GitIdentity
}) {
  return Effect.gen(function* () {
    const tree = yield* copyWorkingTree(input)
    const sealed = yield* textCommand(
      inCopyLens(input.lens, {
        env: input.identity,
        args: ["commit-tree", tree, "-p", input.head, "-m", input.title],
      }),
    )
    return { tree, sealed }
  })
}

function copyHistory(input: {
  readonly copy: TaskCopyRepository
  readonly lens: CopyLens
  readonly base: string
}) {
  return Effect.gen(function* () {
    const head = yield* taskCopyHead(input.copy)
    if (head === input.base) return { kind: "unmoved" as const }
    const between = (ancestor: string, descendant: string) =>
      command(
        inCopyLens(input.lens, {
          args: ["merge-base", "--is-ancestor", ancestor, descendant],
        }),
      ).pipe(Effect.as(true), Effect.catch(unlessGitDidNotRun(false)))
    if (yield* between(input.base, head))
      return { kind: "carried" as const, head }
    if (yield* between(head, input.base)) return { kind: "unmoved" as const }
    return { kind: "rewritten" as const, head }
  })
}

function commitOnHistory(input: {
  readonly lens: CopyLens
  readonly indexBytes: Option.Option<Uint8Array>
  readonly head: string
  readonly leaveOut: ReadonlyArray<string>
  readonly title: string
  readonly identity: GitIdentity
}) {
  return Effect.gen(function* () {
    const tree = yield* copyWorkingTree(input)
    const headTree = yield* textCommand(
      inCopyLens(input.lens, { args: ["rev-parse", `${input.head}^{tree}`] }),
    )
    const commit =
      tree === headTree
        ? input.head
        : yield* textCommand(
            inCopyLens(input.lens, {
              env: input.identity,
              args: ["commit-tree", tree, "-p", input.head, "-m", input.title],
            }),
          )
    return commit
  })
}

function sealAnswer(input: {
  readonly commit: string
  readonly details: Readonly<Record<string, string | boolean>>
  readonly paths: ReadonlyArray<string>
  readonly maxPaths: number
}) {
  return Effect.gen(function* () {
    const providerRef = Schema.decodeUnknownSync(GitProviderRefSchema)({
      kind: "git_commit",
      commitSha: input.commit,
    })
    const providerRefDigest = yield* digest(providerRef)
    return {
      changed: input.paths.length > 0,
      version: {
        providerRef,
        providerRefDigest,
        attestation: {
          complete: true,
          conflictFree: true,
          writableContentAccountedFor: true,
          providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
          digest: providerRefDigest,
          details: input.details,
        },
      },
      changeSet: null,
      ...(input.paths.length <= input.maxPaths ? { paths: input.paths } : {}),
    }
  })
}

function leftOutKept(input: {
  readonly mirror: string
  readonly base: string
  readonly sealed: string
  readonly leftOut: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const objectOf = (commit: string, folderPath: string) =>
      gitAnswer(
        textCommand({
          args: [
            "--git-dir",
            input.mirror,
            "rev-parse",
            "--verify",
            "--quiet",
            `${commit}:${folderPath}`,
          ],
        }),
      ).pipe(Effect.map(Option.getOrElse(() => "")))
    const changed: Array<string> = []
    for (const folderPath of input.leftOut)
      if (
        (yield* objectOf(input.sealed, folderPath)) !==
        (yield* objectOf(input.base, folderPath))
      )
        changed.push(folderPath)
    if (changed.length > 0)
      return yield* Effect.fail(
        providerFailure(
          "settlement_conflict",
          `The copy changes ${changed.join(", ")}, which its checkout left out, so it is not sealed: a commit made in the copy removed or changed ${changed.length === 1 ? "that folder" : "those folders"} without having ${changed.length === 1 ? "it" : "them"}. Bring ${changed.length === 1 ? "it" : "them"} in with task_files checkout first, or undo that commit.`,
        ),
      )
    return changed
  })
}

function gitSeal(input: GitSealInput) {
  return Effect.gen(function* () {
    const copy = yield* taskCopyGit(input.copy.mountPath)
    const mirror = custodyMirror(input.custody.mountPath)
    const base = yield* decodeProviderRef(input.baseVersion)
    const indexBytes = yield* readInTaskCopy(copy, "index")
    const copyIndex = Option.isSome(indexBytes)
      ? readGitIndex(indexBytes.value, new Set())
      : null
    if (copyIndex?.unmerged === true)
      return yield* Effect.fail(
        providerFailure(
          "settlement_conflict",
          "The edit copy holds unresolved index conflicts, so it cannot be sealed.",
        ),
      )
    const person = yield* personSettings(input.custody.mountPath)
    return yield* withCopyLens(
      { copy, custody: input.custody.mountPath, person },
      (lens) =>
        Effect.gen(function* () {
          const sealing = {
            lens,
            indexBytes,
            head: base.commitSha,
            leaveOut: [...input.leaveOut, ...(input.leftOutOfCheckout ?? [])],
            title: input.title,
            identity: commitIdentityOr(GIT_EDIT_COPY_IDENTITY, input),
          }
          const committed = (head: string) =>
            sealedCommitters({
              copy,
              lens,
              mirror,
              head,
              ownHead: history.kind === "unmoved" ? head : history.head,
              base: base.commitSha,
              input,
            })
          const intoMirror = (commit: string) =>
            transferredIntoCustody({
              lens,
              custody: mirror,
              scratch: input.custody.mountPath,
              commits: [commit],
              held: [base.commitSha],
              git: (asked) => textCommand(asked),
            }).pipe(
              Effect.catchTag("TaskCopyRefused", (refusal) =>
                Effect.fail(
                  providerFailure("settlement_conflict", refusal.message),
                ),
              ),
            )
          const kept = (commit: string) =>
            leftOutKept({
              mirror,
              base: base.commitSha,
              sealed: commit,
              leftOut: input.leftOutOfCheckout ?? [],
            })
          const history = yield* copyHistory({
            copy,
            lens,
            base: base.commitSha,
          })
          const headDetails = yield* copyHeadDetails({
            copy,
            lens,
            base: base.commitSha,
            moved: history.kind !== "unmoved",
          })
          const scanned = (head: string) =>
            Effect.gen(function* () {
              const scan = yield* carriedHistoryScan({
                git: mirrorGit(mirror),
                heads: [head],
                excluded: [base.commitSha],
                base: base.commitSha,
                final: head,
                leftOut: sealing.leaveOut,
              })
              const reason = yield* carriedHistoryHeldBack({
                git: mirrorGit(mirror),
                scan,
                base: base.commitSha,
              })
              return { scan, reason }
            })
          const carriedScan =
            history.kind === "carried"
              ? yield* Effect.gen(function* () {
                  const commit = yield* commitOnHistory({
                    ...sealing,
                    head: history.head,
                  })
                  yield* intoMirror(commit)
                  yield* kept(commit)
                  return { commit, ...(yield* scanned(commit)) }
                })
              : undefined
          if (carriedScan !== undefined && carriedScan.reason === null) {
            const { commit } = carriedScan
            const descends = yield* gitAnswer(
              textCommand({
                args: [
                  "--no-replace-objects",
                  "--git-dir",
                  mirror,
                  "merge-base",
                  "--is-ancestor",
                  base.commitSha,
                  commit,
                ],
              }),
            )
            if (Option.isNone(descends))
              return yield* Effect.fail(
                providerFailure(
                  "settlement_conflict",
                  "The copy's history does not hold the commit it was made from once its objects are checked against their names, so it is not sealed.",
                ),
              )
            yield* writeLooseRef(mirror, sealedRef(commit), commit)
            const changes = yield* sealedDiff(
              mirror,
              base.commitSha,
              commit,
              null,
            )
            return yield* sealAnswer({
              commit,
              details: {
                commitSha: commit,
                parent: base.commitSha,
                carried: true,
                ...(yield* committed(commit)),
                ...headDetails,
              },
              paths: changes.paths,
              maxPaths: input.maxPaths,
            })
          }
          const rewrittenHead =
            history.kind === "rewritten"
              ? yield* commitOnHistory({ ...sealing, head: history.head })
              : undefined
          if (rewrittenHead !== undefined) {
            yield* intoMirror(rewrittenHead)
            yield* kept(rewrittenHead)
          }
          const heldBack =
            carriedScan !== undefined
              ? carriedScan
              : rewrittenHead === undefined
                ? undefined
                : yield* scanned(rewrittenHead).pipe(
                    Effect.map((held) =>
                      held.reason === null ? undefined : held,
                    ),
                  )
          const rewritten = heldBack === undefined ? rewrittenHead : undefined
          const { sealed, tree } = yield* sealedCommit(sealing)
          yield* intoMirror(sealed)
          yield* kept(sealed)
          if (rewritten !== undefined)
            yield* writeLooseRef(mirror, sealedRef(rewritten), rewritten)
          if (heldBack !== undefined)
            yield* writeLooseRef(
              mirror,
              sealedRef(headDetails.head),
              headDetails.head,
            )
          yield* writeLooseRef(mirror, sealedRef(sealed), sealed)
          const changes = yield* sealedDiff(
            mirror,
            base.commitSha,
            sealed,
            tree,
          )
          const details: GitSealDetails = {
            commitSha: sealed,
            parent: base.commitSha,
            ...(rewritten === undefined
              ? sealedAs(input)
              : yield* committed(rewritten)),
            ...headDetails,
          }
          if (rewritten !== undefined) details.rewritten = rewritten
          if (heldBack !== undefined) heldBackDetailsOf(heldBack, details)
          return yield* sealAnswer({
            commit: sealed,
            details,
            paths: changes.paths,
            maxPaths: input.maxPaths,
          })
        }),
    )
  })
}

type GitCommitFilesInput = Parameters<
  NonNullable<RuntimeFolderKindProviderServiceApi["commitFiles"]>
>[0]

function sealedStart(input: GitCommitFilesInput) {
  return Effect.gen(function* () {
    const committed = (value: FolderProviderOpaqueValue) =>
      decodeProviderRef(value).pipe(
        Effect.map((ref) => ref.folderCommitSha ?? ref.commitSha),
      )
    const parent = yield* committed(
      input.parentBaseVersion ?? input.parent.providerRef,
    )
    if (input.base.versionId === input.parent.versionId)
      return {
        base: parent,
        start: parent,
        carried: false,
        rewritten: undefined,
        details: {},
      }
    const details = input.base.providerAttestation.details
    const history = sealCarries(details)
    return {
      base: yield* committed(input.base.providerRef),
      start: yield* ownChangeStart({
        mirror: custodyMirror(input.custody.mountPath),
        version: input.base,
        otherwise: parent,
      }),
      carried: history.carried,
      rewritten: history.rewritten,
      details: Option.getOrElse(
        Schema.decodeUnknownOption(HeldBackDetailsSchema)(details),
        () => ({}),
      ),
    }
  })
}

const HeldBackDetailsSchema = Schema.Struct({
  history: Schema.Literal("one_commit"),
  heldBackCommits: Schema.String,
  heldBackPaths: Schema.optionalKey(Schema.String),
  heldBackReason: Schema.optionalKey(FolderSettlementHeldBackReasonSchema),
})

function gitCommitFiles(input: GitCommitFilesInput) {
  return Effect.gen(function* () {
    const mirror = custodyMirror(input.custody.mountPath)
    const files = yield* checkedCommitFiles({
      changes: input.changes.mountPath,
      written: input.written,
      removed: input.removed,
      versionControl: "anywhere",
    })
    const place = { git: textCommand, gitBytes: command, gitDir: mirror }
    const over = yield* sealedStart(input)
    const committing = {
      written: yield* commitFilesBlobs(place, {
        base: over.base,
        changes: input.changes.mountPath,
        written: files.written,
        removed: files.removed,
        attributes: true,
      }),
      removed: files.removed,
      identity: commitFilesIdentity(GIT_EDIT_COPY_IDENTITY, input),
      title: input.title,
    }
    const { commit, tree } = yield* commitFilesOver(place, {
      ...committing,
      base: over.base,
      parents: [over.carried ? over.base : over.start],
    })
    const details: GitSealDetails = {
      ...over.details,
      commitSha: commit,
      parent: over.start,
      ...(over.carried || over.rewritten !== undefined
        ? committersOfSeal(input.base)
        : sealedAs(input)),
    }
    if (input.base.versionId !== input.parent.versionId) {
      const copyHead = decodeCopyHeadDetails(
        input.base.providerAttestation.details,
      )
      if (Option.isSome(copyHead)) {
        const { head, branch, refs } = copyHead.value
        if (head !== undefined) details.head = head
        if (branch !== undefined) details.branch = branch
        if (refs !== undefined) details.refs = refs
      }
    }
    if (over.rewritten !== undefined) {
      const rewritten = yield* commitFilesOver(place, {
        ...committing,
        base: over.rewritten,
        parents: [over.rewritten],
      })
      yield* writeLooseRef(
        mirror,
        sealedRef(rewritten.commit),
        rewritten.commit,
      )
      details.rewritten = rewritten.commit
    }
    yield* writeLooseRef(mirror, sealedRef(commit), commit)
    const changes = yield* sealedDiff(
      mirror,
      over.start,
      commit,
      over.carried ? null : tree,
    )
    return yield* sealAnswer({
      commit,
      details: over.carried ? { ...details, carried: true } : details,
      paths: changes.paths,
      maxPaths: input.maxPaths,
    })
  }).pipe(
    Effect.catchTag("CommitFilesRefused", (refusal) =>
      Effect.fail(providerFailure("settlement_conflict", refusal.message)),
    ),
  )
}

function makeGitFolderProvider(options: {
  readonly digestCrypto: Crypto.Crypto
  readonly gitExecutable: string
  readonly executeCommand: (
    input: GitCommandInput,
  ) => Effect.Effect<Buffer, GitCommandFailure>
  readonly holoRunner: CommandRunnerApi
  readonly streamCommand?: (
    input: GitStreamedCommandInput,
  ) => Effect.Effect<
    { readonly byteLength: number },
    FetchExchangeError,
    FileSystem | Path
  >
  readonly resolveRegistrationRemote?: (remote: string) => string

  readonly tlsCertificateAuthorityFile?: string
  readonly transportAuthorization?: GitCommandCredentialBinding
}): RuntimeFolderKindProviderServiceApi {
  if (typeof options.executeCommand !== "function") {
    throw new Error("Git Folder provider requires a governed command executor.")
  }
  const gitExecutable = options.gitExecutable.trim()
  if (!gitExecutable) {
    throw new Error(
      "Git Folder provider requires the selected-computer-attested git executable.",
    )
  }
  const runPlatform = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      FileSystem | Path | GitToolchain | Crypto.Crypto | CopySubstrate
    >,
  ) =>
    runGitPlatform(
      effect.pipe(
        Effect.provideService(Crypto.Crypto, options.digestCrypto),
        Effect.provideService(CommandRunner, options.holoRunner),
        Effect.provideService(CopySubstrate, outerCopySubstrate),
      ),
      {
        gitExecutable,
        execute: options.executeCommand,
      },
    )
  const layOutLine = (line: {
    readonly custody: string
    readonly fork: string
    readonly tip: string
    readonly forkTree: string
    readonly tipTree: string
  }) => {
    const context = holoContext(line.custody)
    const onDisk = (mode: string) => mode !== "000000" && mode !== "160000"
    return withHolo(
      Effect.gen(function* () {
        const changed = yield* gitAdapter.changes(context, {
          from: line.fork,
          to: line.tip,
          paths: [],
        })
        yield* gitAdapter.materialize(context, {
          commit: line.fork,
          dir: line.forkTree,
          paths: changed
            .filter((entry) => onDisk(entry.oldMode))
            .map((entry) => entry.path),
        })
        yield* gitAdapter.materialize(context, {
          commit: line.tip,
          dir: line.tipTree,
          paths: changed
            .filter((entry) => onDisk(entry.newMode))
            .map((entry) => entry.path),
        })
      }),
    )
  }
  const streamed = (input: GitStreamedCommandInput) =>
    options.streamCommand === undefined
      ? Effect.fail(
          providerFailure(
            "provider_failed",
            "Git fetch exchanges require a streamed command executor.",
          ),
        )
      : options
          .streamCommand(input)
          .pipe(
            Effect.mapError((refused) =>
              refused.code === "command_not_run"
                ? gitNotRunByHost(refused.cause)
                : providerFailure(
                    refused.code === "storage_insufficient"
                      ? "storage_insufficient"
                      : "provider_failed",
                    refused.message,
                  ),
            ),
          )
  const transportCredentialBindings = options.transportAuthorization
    ? [options.transportAuthorization]
    : []
  const transportTrustRefusal = options?.tlsCertificateAuthorityFile
    ? providerFailure(
        "provider_failed",
        "tlsCertificateAuthorityFile names host trust material; the Git provider cannot supply GIT_SSL_CAINFO to its runtime-pack child. Remove the setting until host custody delivers transport trust roots.",
      )
    : undefined
  const validateDescriptor: RuntimeFolderKindProviderServiceApi["validateDescriptor"] =
    (input) =>
      decodeDescriptor(input.descriptor).pipe(
        Effect.map((normalizedDescriptor) => ({
          normalizedDescriptor,
          providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
          boundaryRequirementFloor: null,
        })),
      )

  const prepareRegistration: RuntimeFolderKindProviderServiceApi["prepareRegistration"] =
    (input) =>
      runPlatform(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          const descriptor = yield* decodeDescriptor(input.context.descriptor)
          const mirror = custodyMirror(input.custody.mountPath)
          if (!(yield* fileSystem.exists(input.custody.mountPath))) {
            yield* fileSystem.makeDirectory(input.custody.mountPath, {
              recursive: true,
            })
          }
          if ("folder" in descriptor && !input.folder) {
            return yield* Effect.fail(
              providerFailure(
                "descriptor_invalid",
                "A Git repository in the owner's folder registers only with that folder on this computer.",
              ),
            )
          }
          const source =
            "folder" in descriptor
              ? input.folder!.mountPath
              : (options?.resolveRegistrationRemote?.(descriptor.remote) ??
                descriptor.remote)
          const branch =
            "folder" in descriptor
              ? descriptor.folder.branch
              : descriptor.defaultBranch
          if (transportTrustRefusal && !("folder" in descriptor)) {
            return yield* Effect.fail(transportTrustRefusal)
          }
          const relayed = (input.remoteRelays ?? []).flatMap((relay) => [
            "-c",
            `url.${relay.url}.insteadOf=${relay.origin}`,
          ])
          const mirrorOptions = {
            settings: relayed,
            credentials:
              "folder" in descriptor ? undefined : transportCredentialBindings,
            copying:
              "folder" in descriptor
                ? ("local_then_copied" as const)
                : ("remote" as const),
            ownsConfig: false,
          }
          if (!(yield* fileSystem.exists(mirror))) {
            yield* withHolo(mirrorInto(mirror, source, mirrorOptions))
          } else {
            yield* withHolo(refreshMirror(mirror, mirrorOptions))
          }
          const commitSha = yield* textCommand({
            args: ["--git-dir", mirror, "rev-parse", `refs/heads/${branch}`],
          })
          const providerRef = Schema.decodeUnknownSync(GitProviderRefSchema)({
            kind: "git_commit",
            commitSha,
          })
          const providerRefDigest = yield* digest(providerRef)
          const preparationId = `git-registration:${crypto.randomUUID()}`
          yield* textCommand({
            args: [
              "--git-dir",
              mirror,
              "update-ref",
              settlementStagingRef(preparationId),
              commitSha,
            ],
          })
          return {
            preparationId,
            baseline: {
              providerRef,
              providerRefDigest,
              attestation: {
                complete: true,
                conflictFree: true,
                writableContentAccountedFor: true,
                providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
                digest: providerRefDigest,
                details: { defaultBranch: branch },
              },
            },
          }
        }),
      )

  const finalizeRegistration: RuntimeFolderKindProviderServiceApi["finalizeRegistration"] =
    (input) =>
      runPlatform(
        Effect.gen(function* () {
          const mirror = custodyMirror(input.custody.mountPath)
          const reviewRef = folderRegistrationReviewRef(
            input.context.folderId,
            input.versionId,
          )
          const finalized = yield* gitAnswer(
            textCommand({
              args: ["--git-dir", mirror, "rev-parse", "--verify", reviewRef],
            }),
          )
          const commitSha =
            finalized._tag === "Some"
              ? finalized.value
              : yield* textCommand({
                  args: [
                    "--git-dir",
                    mirror,
                    "rev-parse",
                    settlementStagingRef(input.preparationId),
                  ],
                })
          yield* textCommand({
            args: ["--git-dir", mirror, "update-ref", reviewRef, commitSha],
          })
          yield* textCommand({
            args: [
              "--git-dir",
              mirror,
              "update-ref",
              "-d",
              settlementStagingRef(input.preparationId),
            ],
          })
          return { finalized: true }
        }),
      )

  const populateBase: RuntimeFolderKindProviderServiceApi["populateBase"] = (
    input,
  ) =>
    runPlatform(
      Effect.gen(function* () {
        const ref = yield* decodeProviderRef(input.providerRef)
        yield* withHolo(
          populateBaseClone({
            custody: custodyMirror(input.custody.mountPath),
            target: input.target.mountPath,
            commit: ref.commitSha,
            beforeCheckout: excludeAccountCopy(input.target.mountPath),
          }),
        )
        const contentFingerprint = yield* digest(ref)
        return {
          populated: true,
          contentFingerprint,
        }
      }),
    )

  const refreshBase: RuntimeFolderKindProviderServiceApi["refreshBase"] = (
    input,
  ) =>
    runPlatform(
      Effect.gen(function* () {
        const ref = yield* decodeProviderRef(input.toProviderRef)
        if (input.sealed)
          return { populated: false, contentFingerprint: yield* digest(ref) }
        yield* excludeAccountCopy(input.target.mountPath)
        yield* withHolo(
          refreshBaseClone({
            custody: custodyMirror(input.custody.mountPath),
            target: input.target.mountPath,
            commit: ref.commitSha,
          }),
        )
        return {
          populated: true,
          contentFingerprint: yield* digest(ref),
        }
      }),
    )

  const prepareIntegration: NonNullable<
    RuntimeFolderKindProviderServiceApi["prepareIntegration"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const options = gitMergeOptions(input.options)
        if (Option.isNone(options))
          return { outcome: "unsupported" as const, message: GIT_MERGE_OPTIONS }
        const branch = options.value.branch
        const descriptor = yield* decodeDescriptor(input.context.descriptor)
        if (branch !== undefined) {
          if (!("folder" in descriptor) || descriptor.folder.branch !== branch)
            return {
              outcome: "unsupported" as const,
              message: `Putting the changes on the ${branch} branch needs the folder's repository on this computer.`,
            }
        }
        const original = yield* decodeProviderRef(input.original.providerRef)
        const proposal = yield* decodeProviderRef(input.proposal.providerRef)
        const canonical = yield* decodeProviderRef(input.canonical.providerRef)
        const env = {
          ...commitIdentityOr(GIT_EDIT_COPY_IDENTITY, input),
          GIT_AUTHOR_DATE: input.occurredAt,
          GIT_COMMITTER_DATE: input.occurredAt,
        }
        const mirror = custodyMirror(input.custody.mountPath)
        const unchangedFolder = canonical.commitSha === original.commitSha
        const details = input.proposal.providerAttestation.details
        const held = sealCarries(details)
        const seal =
          held.carried &&
          input.startedElsewhere === true &&
          !(yield* isAncestor({
            git: ["--git-dir", mirror],
            ancestor: original.commitSha,
            descendant: canonical.commitSha,
          }))
            ? { ...held, carried: false }
            : held
        const rewritten = seal.rewritten
        if (options.value.rebased !== undefined && !unchangedFolder)
          return {
            outcome: "unsupported" as const,
            message:
              "The folder's branch moved since this copy was made and the copy's commits do not sit on its current commit, so the rebase was not landed. Bring that commit into the copy with task_files pull, rebase onto it, and merge again.",
          }
        const ownLanding =
          options.value.rebased !== undefined && rewritten !== undefined
            ? rewritten
            : seal.carried
              ? proposal.commitSha
              : undefined
        const strayed =
          ownLanding === undefined
            ? undefined
            : yield* strayLanding({
                mirror,
                head: ownLanding,
                excluded: [original.commitSha, canonical.commitSha],
                details,
                integration: input,
              })
        if (strayed !== undefined)
          return { outcome: "unsupported" as const, message: strayed }
        const asSealed =
          input.committer === undefined ||
          Option.contains(
            Option.map(decodeSealedAs(details), (read) => read.sealedAs),
            madeAs(input) ?? "",
          )
        const start = yield* ownChangeStart({
          mirror,
          version: input.proposal,
          otherwise: original.commitSha,
        })
        const straight = canonical.commitSha === start
        const carriesHead =
          seal.carried && details["head"] === proposal.commitSha
        const descendsFromCanonical =
          straight ||
          (seal.carried &&
            details["parent"] === start &&
            (yield* isAncestor({
              git: ["--git-dir", mirror],
              ancestor: start,
              descendant: canonical.commitSha,
            })) &&
            (yield* isAncestor({
              git: ["--git-dir", mirror],
              ancestor: canonical.commitSha,
              descendant: proposal.commitSha,
            })))
        const merge: TreeMerge = descendsFromCanonical
          ? {
              tree: `${proposal.commitSha}^{tree}`,
              clean: true,
              conflicted: [],
            }
          : yield* withHolo(
              mergeCommits(mirror, {
                start,
                ours: canonical.commitSha,
                theirs: proposal.commitSha,
              }),
            )
        const { tree: mergedTree, conflicted } = merge
        const resolutions = input.resolutions ?? []
        const combinedRows = (yield* Effect.forEach(
          conflicted.filter(
            (path) =>
              rowRecordFormat(path) !== null &&
              !resolutions.some((resolution) => resolution.path === path),
          ),
          (path) =>
            withHolo(
              mergeRows(mirror, {
                path,
                start,
                ours: proposal.commitSha,
                theirs: canonical.commitSha,
              }),
            ),
        )).flat()
        const unresolved = conflicted.filter(
          (path) =>
            !resolutions.some((resolution) => resolution.path === path) &&
            !combinedRows.some((combined) => combined.path === path),
        )
        if (unresolved.length > 0)
          return {
            outcome: "content_conflict" as const,
            paths: unresolved.slice(0, input.maxPaths),
            message:
              "Git could not combine the exact original, proposal, and canonical trees.",
          }
        const combinedTree =
          conflicted.length === 0
            ? mergedTree
            : yield* withHolo(
                resolvedTree(mirror, {
                  scratch: input.custody.mountPath,
                  mergedTree,
                  resolutions: resolutions.filter((resolution) =>
                    conflicted.includes(resolution.path),
                  ),
                  proposal: proposal.commitSha,
                  canonical: canonical.commitSha,
                  combined: combinedRows,
                }),
              )
        const folding = yield* foldingPaths({
          mirror,
          canonical: canonical.commitSha,
          combined: combinedTree,
          ...(unchangedFolder && conflicted.length === 0
            ? {
                sealed: sealedDiffs.get(`${start}..${proposal.commitSha}`),
              }
            : {}),
        })
        if (folding.length > 0)
          return {
            outcome: "unsupported" as const,
            message: folderTreeFoldingMessage(folding),
          }
        const plain =
          conflicted.length === 0 &&
          options.value.message === undefined &&
          (branch === undefined ||
            ("folder" in descriptor && descriptor.folder.branch === branch))
        const alreadyHolds =
          !straight &&
          combinedTree === (yield* treeOfCommit(mirror, canonical.commitSha))
        const landsRewritten =
          options.value.rebased !== undefined && rewritten !== undefined
        const committedHistoryOnly =
          !landsRewritten &&
          !alreadyHolds &&
          conflicted.length === 0 &&
          descendsFromCanonical &&
          carriesHead &&
          details["parent"] === start
        const carriedTip = isCommitSha(details["head"])
          ? details["head"]
          : undefined
        const replaceSealCommit =
          !landsRewritten &&
          !alreadyHolds &&
          !committedHistoryOnly &&
          options.value.message !== undefined &&
          conflicted.length === 0 &&
          descendsFromCanonical &&
          seal.carried &&
          carriedTip !== undefined &&
          (yield* singleCommitOn(mirror, proposal.commitSha, carriedTip)) &&
          (yield* isAncestor({
            git: ["--git-dir", mirror],
            ancestor: canonical.commitSha,
            descendant: carriedTip,
          }))
        const fastForward =
          committedHistoryOnly ||
          (plain &&
            descendsFromCanonical &&
            details["parent"] === start &&
            (seal.carried ||
              (asSealed &&
                (yield* singleCommitOn(mirror, proposal.commitSha, start)))))
        const note =
          landsRewritten && options.value.message !== undefined
            ? "The rebased commits landed as they were made, so the message was not used."
            : alreadyHolds && !landsRewritten
              ? `Nothing landed: the folder already holds everything these changes hold.${options.value.message === undefined ? "" : " The message was not used."}`
              : committedHistoryOnly && options.value.message !== undefined
                ? "The commits landed as they were made, so the message was not used."
                : undefined
        const parentCommit =
          replaceSealCommit && carriedTip !== undefined
            ? carriedTip
            : canonical.commitSha
        const commitSha = landsRewritten
          ? rewritten
          : alreadyHolds
            ? canonical.commitSha
            : fastForward
              ? proposal.commitSha
              : yield* textCommand({
                  cwd: mirror,
                  env,
                  args: [
                    "commit-tree",
                    combinedTree,
                    "-p",
                    parentCommit,
                    ...(!replaceSealCommit && seal.carried
                      ? ["-p", proposal.commitSha]
                      : []),
                    "-m",
                    options.value.message ??
                      ((straight && !asSealed) ||
                      (unchangedFolder && start !== original.commitSha) ||
                      !seal.carried
                        ? yield* textCommand({
                            cwd: mirror,
                            args: [
                              "log",
                              "-1",
                              "--format=%B",
                              proposal.commitSha,
                            ],
                          })
                        : `Integrate ${input.operationId}`),
                  ],
                })
        const landing: GitLandingDetails = {}
        if ("folder" in descriptor && (landsRewritten || !alreadyHolds))
          landing.line = `the ${descriptor.folder.branch} branch`
        if (note !== undefined) landing.note = note
        const preparationId = `git-integration:${input.operationId}:${input.context.folderId}`
        yield* writeLooseRef(
          mirror,
          settlementStagingRef(preparationId),
          commitSha,
        )
        const folderCommitSha = yield* folderStateOverMerge({
          mirror,
          canonical,
          merged: commitSha,
          occurredAt: input.occurredAt,
        })
        const providerRef = Schema.decodeUnknownSync(GitProviderRefSchema)({
          kind: "git_commit",
          commitSha,
          ...(folderCommitSha === undefined ? {} : { folderCommitSha }),
        })
        const providerRefDigest = yield* digest(providerRef)
        return {
          outcome: "prepared" as const,
          preparationId,
          version: {
            providerRef,
            providerRefDigest,
            attestation: {
              complete: true,
              conflictFree: true,
              writableContentAccountedFor: true,
              providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
              digest: providerRefDigest,
              details: {
                commitSha,
                revision: commitSha,
                original: original.commitSha,
                proposal: proposal.commitSha,
                canonical: canonical.commitSha,
                ...landing,
                ...mergedHistoryDetails({
                  proposal: details,
                  proposalCommit: replaceSealCommit
                    ? commitSha
                    : proposal.commitSha,
                  landed: commitSha,
                  rebased: options.value.rebased !== undefined,
                }),
              },
            },
          },
          changeSet: null,
          proposedReviewRef: folderReviewRef(
            input.context.folderId,
            input.taskRef.taskId,
          ),
        }
      }),
    )

  const finalizeSettlement: RuntimeFolderKindProviderServiceApi["finalizeSettlement"] =
    (input) =>
      runPlatform(
        Effect.gen(function* () {
          const ref = yield* decodeProviderRef(input.providerRef)
          const mirror = custodyMirror(input.custody.mountPath)
          const reviewRef = input.reviewRef
          const expectedReviewRef = folderReviewRef(
            input.context.folderId,
            input.taskRef.taskId,
          )
          if (reviewRef !== expectedReviewRef) {
            return yield* Effect.fail(
              providerFailure(
                "settlement_failed",
                "Git settlement finalization requires the exact deterministic Folder and Task review ref.",
              ),
            )
          }
          yield* textCommand({
            args: ["--git-dir", mirror, "update-ref", "--stdin"],
            stdin: Buffer.from(
              [
                `update ${versionRef(input.versionId)} ${ref.folderCommitSha ?? ref.commitSha}`,
                `update ${reviewRef} ${ref.commitSha}`,
                `delete ${settlementStagingRef(input.preparationId)}`,
                "",
              ].join("\n"),
            ),
          })
          return { finalized: true, reviewRef }
        }),
      )

  const recoverSettlement: RuntimeFolderKindProviderServiceApi["recoverSettlement"] =
    (input) =>
      runPlatform(
        Effect.gen(function* () {
          const mirror = custodyMirror(input.custody.mountPath)
          const preparedRef = settlementStagingRef(input.preparationId)
          const finalizedRef = versionRef(input.versionId)
          const finalized = yield* gitAnswer(
            textCommand({
              args: [
                "--git-dir",
                mirror,
                "rev-parse",
                "--verify",
                finalizedRef,
              ],
            }),
          )
          const reviewed =
            finalized._tag === "Some" && input.reviewRef !== null
              ? yield* gitAnswer(
                  textCommand({
                    args: [
                      "--git-dir",
                      mirror,
                      "rev-parse",
                      "--verify",
                      input.reviewRef,
                    ],
                  }),
                )
              : Option.none<string>()
          const commitSha = Option.isSome(reviewed)
            ? reviewed.value
            : finalized._tag === "Some"
              ? finalized.value
              : yield* textCommand({
                  args: ["--git-dir", mirror, "rev-parse", preparedRef],
                })
          if (finalized._tag === "None")
            yield* textCommand({
              args: [
                "--git-dir",
                mirror,
                "update-ref",
                finalizedRef,
                commitSha,
              ],
            })
          const reviewRef = input.reviewRef
          const expectedReviewRef = folderReviewRef(
            input.context.folderId,
            input.taskRef.taskId,
          )
          if (reviewRef !== expectedReviewRef) {
            return yield* Effect.fail(
              providerFailure(
                "settlement_failed",
                "Git settlement recovery requires the exact deterministic Folder and Task review ref.",
              ),
            )
          }
          yield* textCommand({
            args: ["--git-dir", mirror, "update-ref", reviewRef, commitSha],
          })
          yield* textCommand({
            args: ["--git-dir", mirror, "update-ref", "-d", preparedRef],
          })
          return { finalized: true, reviewRef }
        }),
      )

  const computeLiveDiff: RuntimeFolderKindProviderServiceApi["computeLiveDiff"] =
    (input) =>
      runPlatform(
        Effect.gen(function* () {
          const base = yield* decodeProviderRef(input.baseProviderRef)
          const copy = yield* taskCopyGit(
            input.settlementInput.workspace.mountPath,
          )
          const mirror = custodyMirror(input.custody.mountPath)
          return {
            changeSet: yield* withCopyLens(
              {
                copy,
                custody: input.custody.mountPath,
                stores: [`${mirror}/objects`],
                index: true,
              },
              (lens) =>
                gitLiveChangeSet({
                  cwd: copy.root,
                  lens,
                  before: base.commitSha,
                  maxPaths: input.maxPaths,
                  maxBytes: input.maxBytes,
                }),
            ),
          }
        }),
      )

  const serveFetch: RuntimeFolderKindProviderServiceApi["serveFetch"] = (
    input,
  ) =>
    runPlatform(
      Effect.gen(function* () {
        const expectedPrefix = `refs/heads/outer/review/${folderRefSegment(input.context.folderId)}/`
        if (
          input.allowedReviewRefs.some(
            (ref) =>
              !ref.startsWith(expectedPrefix) ||
              ref.includes("*") ||
              ref.length === expectedPrefix.length,
          )
        ) {
          return yield* Effect.fail(
            providerFailure(
              "provider_failed",
              "Git fetch authorization did not contain the expected Folder review namespace.",
            ),
          )
        }
        const served = yield* streamed({
          args: [
            "-c",
            "transfer.hideRefs=refs/",
            ...input.allowedReviewRefs.flatMap((ref) => [
              "-c",
              `transfer.hideRefs=!${ref}`,
            ]),
            "-c",
            "uploadpack.allowTipSHA1InWant=false",
            "-c",
            "uploadpack.allowReachableSHA1InWant=false",
            "-c",
            "uploadpack.allowAnySHA1InWant=false",
            "upload-pack",
            "--stateless-rpc",
            ...(input.operation === "advertise" ? ["--advertise-refs"] : []),
            custodyMirror(input.custody.mountPath),
          ],
          stdinPath: input.request?.mountPath ?? null,
          stdoutPath: input.response.mountPath,
        })
        return {
          contentType:
            input.operation === "advertise"
              ? "application/x-git-upload-pack-advertisement"
              : "application/x-git-upload-pack-result",
          byteLength: served.byteLength,
        }
      }),
    )

  const inspectFolder: NonNullable<
    RuntimeFolderKindProviderServiceApi["inspectFolder"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const folderPath = input.folder.mountPath
        if (input.commits === true)
          return {
            descriptor: null,
            commits: yield* gitCommitSettings(folderPath),
          }
        const fileSystem = yield* FileSystem
        if (!(yield* fileSystem.exists(`${folderPath}/.git`)))
          return { descriptor: null }
        yield* textCommand({
          cwd: folderPath,
          args: ["rev-parse", "--git-dir"],
        }).pipe(
          Effect.mapError((cause) =>
            providerFailure(
              "descriptor_invalid",
              `The folder holds .git, but Git cannot open it as a repository: ${cause.message}`,
              true,
            ),
          ),
        )
        const branch = yield* withHolo(checkedOutLine(folderPath))
        if (branch !== null) return { descriptor: { folder: { branch } } }
        const detached =
          (yield* withHolo(headCommit(folderPath)).pipe(
            Effect.catch(unlessGitDidNotRun(null)),
          )) !== null
        return yield* Effect.fail(
          providerFailure(
            "descriptor_invalid",
            detached
              ? "The Git repository in the folder has a detached HEAD; check out the branch Outer should merge into."
              : "Git could not read which branch the folder has checked out.",
            true,
          ),
        )
      }),
    )

  const committedVersion = (
    commitSha: string,
    folderCommitSha: string | undefined,
  ) =>
    Effect.gen(function* () {
      const providerRef = Schema.decodeUnknownSync(GitProviderRefSchema)({
        kind: "git_commit",
        commitSha,
        ...(folderCommitSha === undefined ? {} : { folderCommitSha }),
      })
      const providerRefDigest = yield* digest(providerRef)
      return {
        providerRef,
        providerRefDigest,
        attestation: {
          complete: true,
          conflictFree: true,
          writableContentAccountedFor: true,
          providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
          digest: providerRefDigest,
          details: { commitSha },
        },
      }
    })

  const capturedBranch = (input: {
    readonly folder: string
    readonly branch: string
    readonly folderTip: string
    readonly mirror: string
    readonly custody: string
    readonly head: string
    readonly synced: string
    readonly occurredAt: string
    readonly committer?: CommitIdentity | undefined
    readonly author?: CommitIdentity | undefined
  }) =>
    Effect.gen(function* () {
      const { head, synced, mirror } = input
      if (input.folderTip === head || input.folderTip === synced)
        return Option.none<{ commitSha: string; kept: Array<string> }>()
      yield* textCommand({
        untimed: true,
        args: [
          "--git-dir",
          mirror,
          "fetch",
          "--no-tags",
          input.folder,
          `+refs/heads/${input.branch}:refs/outer/owner-folder`,
        ],
      })
      const tip = yield* textCommand({
        args: [
          "--git-dir",
          mirror,
          "rev-parse",
          "--verify",
          "refs/outer/owner-folder^{commit}",
        ],
      })
      if (tip === head || tip === synced) return Option.none()
      if (
        synced !== head &&
        (yield* isAncestor({
          git: ["--git-dir", mirror],
          ancestor: tip,
          descendant: head,
        }))
      )
        return Option.none()
      return Option.some(
        synced === head
          ? { commitSha: tip, kept: [] }
          : yield* mergeOwnerCommit({
              mirror,
              custodyRoot: input.custody,
              head,
              owners: tip,
              occurredAt: input.occurredAt,
              identity: yield* ownersCommit(input.folder, input),
            }),
      )
    })

  const captureFolder: NonNullable<
    RuntimeFolderKindProviderServiceApi["captureFolder"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const branch = yield* folderBranch(
          yield* decodeDescriptor(input.context.descriptor),
        )
        const loose = yield* looseBranch(
          input.folder.mountPath,
          `refs/heads/${branch}`,
        )
        const folderTip = Option.isSome(loose)
          ? Option.some(loose.value.tip)
          : yield* branchTip(input.folder.mountPath, branch)
        if (Option.isNone(folderTip))
          return yield* lostBranch(input.folder.mountPath, branch)
        const mirror = custodyMirror(input.custody.mountPath)
        const base = yield* decodeProviderRef(input.baseVersionRef.providerRef)
        const written =
          input.folderVersionRef.versionId === input.baseVersionRef.versionId
        const moved = yield* capturedBranch({
          folder: input.folder.mountPath,
          branch,
          folderTip: folderTip.value,
          mirror,
          custody: input.custody.mountPath,
          head: base.commitSha,
          synced: (yield* decodeProviderRef(input.folderVersionRef.providerRef))
            .commitSha,
          occurredAt: input.occurredAt,
          committer: input.committer,
          author: input.author,
        })
        const commitSha = Option.isSome(moved)
          ? moved.value.commitSha
          : base.commitSha
        const recorded = Option.isSome(moved) ? undefined : base.folderCommitSha
        const folderCommitSha =
          written && (input.paths === undefined || input.paths.length === 0)
            ? yield* withHolo(
                folderStateCommit({
                  folder: input.folder.mountPath,
                  custody: mirror,
                  scratch: input.custody.mountPath,
                  keptIndex: keptIndexOf(input.custody.mountPath),
                  commit: commitSha,
                  recorded,
                  checkedOut:
                    Option.isSome(loose) && loose.value.checkedOut
                      ? folderTip.value
                      : undefined,
                  message: FOLDER_STATE_MESSAGE,
                  identity: ownersCommit(input.folder.mountPath, {
                    occurredAt: input.occurredAt,
                  }),
                  anchor: () => "refs/outer/folder-state",
                }),
              )
            : recorded
        if (Option.isNone(moved) && folderCommitSha === base.folderCommitSha)
          return { outcome: "unchanged" as const }
        yield* textCommand({
          args: [
            "--git-dir",
            mirror,
            "update-ref",
            versionRef(input.nextVersionId),
            folderCommitSha ?? commitSha,
          ],
        })
        yield* textCommand({
          args: [
            "--git-dir",
            mirror,
            "update-ref",
            folderRegistrationReviewRef(
              input.context.folderId,
              input.nextVersionId,
            ),
            commitSha,
          ],
        })
        return {
          outcome: "captured" as const,
          version: yield* committedVersion(commitSha, folderCommitSha),
          keptFromFolder: Option.isSome(moved) ? moved.value.kept : [],
        }
      }),
    )

  const publishFolder: NonNullable<
    RuntimeFolderKindProviderServiceApi["publishFolder"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const branch = yield* folderBranch(
          yield* decodeDescriptor(input.context.descriptor),
        )
        const folderPath = input.folder.mountPath
        const mirror = custodyMirror(input.custody.mountPath)
        const target = (yield* decodeProviderRef(input.target.providerRef))
          .commitSha
        const published = yield* withHolo(
          publishOntoBranch({
            folder: folderPath,
            custody: mirror,
            branch,
            base: (yield* decodeProviderRef(input.base.providerRef)).commitSha,
            target,
            copied: (tip) => {
              const sealedOnTip = sealedDiffs.get(`${tip}..${target}`)
              return sealedOnTip === undefined ||
                sealedOnTip.objects.length === 0
                ? Effect.succeed(false)
                : copyObjectsAsFetched({
                    from: `${mirror}/objects`,
                    to: `${folderPath}/.git/objects`,
                    objects: sealedOnTip.objects,
                  }).pipe(Effect.orElseSucceed(() => false))
            },
          }),
        )
        if (published.outcome === "lost")
          return yield* lostBranch(folderPath, branch)
        if (published.outcome === "conflict") return published
        return published.said === undefined
          ? { outcome: "published" as const }
          : { outcome: "published" as const, said: published.said }
      }),
    )

  const readChangeSet: NonNullable<
    RuntimeFolderKindProviderServiceApi["readChangeSet"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const after = (yield* decodeProviderRef(input.after.providerRef))
          .commitSha
        const history =
          input.history === false
            ? undefined
            : changeSetHistory(input.after, after)
        return {
          changeSet: yield* gitChangeSet({
            cwd: custodyMirror(input.custody.mountPath),
            before: (yield* decodeProviderRef(input.before.providerRef))
              .commitSha,
            after,
            maxPaths: input.maxPaths,
            maxBytes: input.maxBytes,
            custody: input.custody.mountPath,
            ...(history === undefined ? {} : { history }),
          }),
        }
      }),
    )

  const listChangedPaths: NonNullable<
    RuntimeFolderKindProviderServiceApi["listChangedPaths"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const from = (yield* decodeProviderRef(
          input.beforeBaseVersion ?? input.before.providerRef,
        )).commitSha
        const to = (yield* decodeProviderRef(input.after.providerRef)).commitSha
        const changed = yield* withHolo(
          gitAdapter.changes(holoContext(input.custody.mountPath), {
            from,
            to,
            paths: [],
          }),
        )
        const paths = changed.map((entry) => entry.path)
        const size = paths.reduce(
          (sum, name) => sum + Buffer.byteLength(name) + 1,
          0,
        )
        if (size > FOLDER_CHANGED_PATHS_MAX_BYTES)
          return {
            outcome: "unsupported" as const,
            message: `The names of the paths changed between the two versions take ${size} bytes, more than the ${FOLDER_CHANGED_PATHS_MAX_BYTES} Outer reads at once.`,
          }
        return { outcome: "listed" as const, paths }
      }),
    )

  const checkMergeOptions: NonNullable<
    RuntimeFolderKindProviderServiceApi["checkMergeOptions"]
  > = (input) =>
    Effect.succeed({
      takes: Option.isSome(gitMergeOptions(input.options)),
      message: GIT_MERGE_OPTIONS,
    })

  const layOutCopyChanges: NonNullable<
    RuntimeFolderKindProviderServiceApi["layOutCopyChanges"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const mirror = custodyMirror(input.custody.mountPath)
        const base = (yield* decodeProviderRef(input.baseVersion)).commitSha
        if (!(yield* holdsCommit(mirror, base)))
          return {
            outcome: "unsupported" as const,
            message:
              "The commit your working copy was taken from is gone from the folder's custody, so what your working copy changed since cannot be read.",
          }
        const tip = (yield* decodeProviderRef(input.version.providerRef))
          .commitSha
        yield* layOutLine({
          custody: input.custody.mountPath,
          fork: base,
          tip,
          forkTree: input.before.mountPath,
          tipTree: input.after.mountPath,
        })
        return {
          outcome: "laid_out" as const,
          ownCommits:
            (yield* copyHeadCommit(
              yield* taskCopyGit(input.copy.mountPath),
            )) !== base,
        }
      }),
    )

  const readFolderEdits: NonNullable<
    RuntimeFolderKindProviderServiceApi["readFolderEdits"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const folderPath = input.folder.mountPath
        const branchRef = `refs/heads/${yield* folderBranch(
          yield* decodeDescriptor(input.context.descriptor),
        )}`
        const loose = yield* looseBranch(folderPath, branchRef)
        const checkedOut = Option.isSome(loose)
          ? loose.value.checkedOut
          : Option.contains(
              yield* gitAnswer(
                textCommand({
                  cwd: folderPath,
                  args: ["symbolic-ref", "--quiet", "HEAD"],
                }),
              ),
              branchRef,
            )
        if (!checkedOut) return { paths: [] }
        const mirror = custodyMirror(input.custody.mountPath)
        const after = (yield* decodeProviderRef(input.after.providerRef))
          .commitSha
        const head = (yield* decodeProviderRef(input.before.providerRef))
          .commitSha
        const before = yield* ownChangeStart({
          mirror,
          version: input.after,
          otherwise: head,
        })
        const sealedOnBefore = sealedDiffs.get(`${before}..${after}`)
        if (
          sealedOnBefore !== undefined &&
          before === head &&
          (yield* folderMatchesIndex({
            folder: folderPath,
            before: sealedOnBefore.before,
          }))
        )
          return { paths: [] }
        const changed =
          sealedOnBefore?.paths ??
          (yield* pathList({
            args: [
              "--git-dir",
              mirror,
              "diff",
              "--name-only",
              "--no-renames",
              "-z",
              before,
              after,
            ],
          }))
        if (changed.length === 0) return { paths: [] }
        const dirty = yield* withHolo(uncommittedPaths(folderPath, changed))
        return { paths: changed.filter((path) => dirty.has(path)) }
      }),
    )

  const holdsCommit = (mirror: string, commitSha: string) =>
    textCommand({
      args: ["--git-dir", mirror, "cat-file", "-e", `${commitSha}^{commit}`],
    }).pipe(Effect.as(true), Effect.catch(unlessGitDidNotRun(false)))

  const mergeOnto: NonNullable<
    RuntimeFolderKindProviderServiceApi["mergeOnto"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const options = gitMergeOptions(input.options)
        if (Option.isNone(options))
          return { outcome: "unsupported" as const, message: GIT_MERGE_OPTIONS }
        const branch = options.value.branch
        const pinned = yield* folderBranch(
          yield* decodeDescriptor(input.context.descriptor),
        )
        if (branch === undefined || branch === pinned)
          return { outcome: "not_onto" as const }
        const folderPath = input.folder.mountPath
        const named =
          isGitBranch(branch) &&
          (yield* textCommand({
            cwd: folderPath,
            args: ["check-ref-format", "--branch", branch],
          }).pipe(Effect.as(true), Effect.catch(unlessGitDidNotRun(false))))
        if (!named)
          return {
            outcome: "unsupported" as const,
            message: `${branch} is not a Git branch name.`,
          }
        const checkedOut = yield* checkedOutIn(folderPath, branch)
        if (checkedOut !== undefined)
          return {
            outcome: "unsupported" as const,
            message: `The ${branch} branch is checked out in ${checkedOut}, so the changes are not put on it; name another branch.`,
          }
        const tip = yield* gitAnswer(
          textCommand({
            cwd: folderPath,
            args: ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`],
          }),
        )
        if (Option.isNone(tip) && input.onlyExisting === true)
          return { outcome: "gone" as const, onto: branch }
        const from = Option.isSome(tip) ? branch : pinned
        if (!(yield* branchExists(folderPath, from)))
          return {
            outcome: "unsupported" as const,
            message: `The ${pinned} branch that Outer merges into is gone from the folder, so no branch is made from it.`,
          }
        const mirror = custodyMirror(input.custody.mountPath)
        const ontoRef = `refs/outer/merge-onto/${yield* (yield* Crypto.Crypto).randomUUIDv4}`
        return yield* Effect.gen(function* () {
          yield* textCommand({
            untimed: true,
            args: [
              "--git-dir",
              mirror,
              "fetch",
              "--no-tags",
              folderPath,
              `+refs/heads/${from}:${ontoRef}`,
            ],
          })
          const base = yield* textCommand({
            args: [
              "--git-dir",
              mirror,
              "rev-parse",
              "--verify",
              `${ontoRef}^{commit}`,
            ],
          })
          const original = (yield* decodeProviderRef(
            input.original.providerRef,
          )).commitSha
          const proposal = (yield* decodeProviderRef(
            input.proposal.providerRef,
          )).commitSha
          const copyStart = yield* ownChangeStart({
            mirror,
            version: input.proposal,
            otherwise: original,
          })
          const landedBefore =
            input.landedBefore === undefined ||
            Option.isNone(tip) ||
            !(yield* isAncestor({
              git: ["--git-dir", mirror],
              ancestor: input.landedBefore.revision,
              descendant: base,
            }))
              ? undefined
              : (yield* decodeProviderRef(
                  input.landedBefore.version.providerRef,
                )).commitSha
          const start =
            landedBefore !== undefined &&
            (yield* holdsCommit(mirror, landedBefore))
              ? landedBefore
              : copyStart
          const carries =
            sealCarries(input.proposal.providerAttestation.details).carried &&
            (yield* isAncestor({
              git: ["--git-dir", mirror],
              ancestor: copyStart,
              descendant: base,
            }))
          const straight = carries && start === base
          const merged = yield* gitOutcome(
            withHolo(
              mergeCommits(mirror, { start, ours: base, theirs: proposal }),
            ).pipe(
              Effect.flatMap((merge) =>
                merge.clean
                  ? Effect.succeed(merge.tree)
                  : Effect.fail(
                      providerFailure(
                        "provider_failed",
                        `The changes clash with the ${branch} branch.`,
                      ),
                    ),
              ),
            ),
          )
          if (Exit.isFailure(merged)) {
            const changed = yield* pathList({
              args: [
                "--git-dir",
                mirror,
                "diff",
                "--name-only",
                "-z",
                start,
                proposal,
              ],
            })
            const moved = yield* pathList({
              args: [
                "--git-dir",
                mirror,
                "diff",
                "--name-only",
                "-z",
                start,
                base,
              ],
            })
            const paths = changed.filter((path) => moved.includes(path))
            if (paths.length === 0) return yield* Effect.failCause(merged.cause)
            return {
              outcome: "content_conflict" as const,
              onto: branch,
              paths: paths.slice(0, input.maxPaths),
              message: `The changes clash with the ${branch} branch, so it was not changed.`,
            }
          }
          const tree = merged.value
          const baseTree = yield* textCommand({
            args: ["--git-dir", mirror, "rev-parse", `${base}^{tree}`],
          })
          if (input.preview === true)
            return {
              outcome: "merged" as const,
              onto: branch,
              revision: base,
              paths: (yield* pathList({
                args: [
                  "--git-dir",
                  mirror,
                  "diff",
                  "--name-only",
                  "-z",
                  baseTree,
                  tree,
                ],
              })).slice(0, input.maxPaths),
            }
          const revision =
            tree === baseTree
              ? base
              : straight && options.value.message === undefined
                ? proposal
                : yield* textCommand({
                    env: yield* ownersCommit(folderPath, input),
                    args: [
                      "--git-dir",
                      mirror,
                      "commit-tree",
                      tree,
                      "-p",
                      base,
                      ...(carries ? ["-p", proposal] : []),
                      "-m",
                      options.value.message ??
                        `Changes from Task ${input.taskRef.taskId}`,
                    ],
                  })
          yield* textCommand({
            untimed: true,
            cwd: folderPath,
            args: [
              "-c",
              "uploadpack.allowAnySHA1InWant=true",
              "fetch",
              "--no-tags",
              "--no-write-fetch-head",
              mirror,
              revision,
            ],
          })
          yield* textCommand({
            cwd: folderPath,
            args: [
              "update-ref",
              `refs/heads/${branch}`,
              revision,
              Option.getOrElse(tip, () => ""),
            ],
          })
          const paths = yield* pathList({
            args: [
              "--git-dir",
              mirror,
              "diff",
              "--name-only",
              "-z",
              base,
              revision,
            ],
          })
          return {
            outcome: "merged" as const,
            onto: branch,
            revision,
            paths: paths.slice(0, input.maxPaths),
            said: `${Option.match(tip, {
              onNone: () => `The ${branch} branch was made at it`,
              onSome: (was) =>
                `The ${branch} branch moved from ${was.slice(0, 12)} to it`,
            })}; it is not checked out in ${folderPath}, so no file there changed.`,
          }
        }).pipe(
          Effect.ensuring(
            textCommand({
              args: ["--git-dir", mirror, "update-ref", "-d", ontoRef],
            }).pipe(Effect.ignore),
          ),
        )
      }),
    )

  const withOwnerBranch = <
    A,
    E extends FolderKindProviderFailure | PlatformError | TaskCopyRefused,
  >(
    input: {
      readonly options: unknown
      readonly folder: string
      readonly custody: string
    },
    use: (line: {
      readonly branch: string
      readonly mirror: string
      readonly revision: string
    }) => Effect.Effect<
      A | { readonly outcome: "unsupported"; readonly message: string },
      E,
      FileSystem | Path | GitToolchain | Crypto.Crypto | CopySubstrate
    >,
  ) =>
    Effect.gen(function* () {
      const options = gitPullOptions(input.options)
      if (Option.isNone(options))
        return {
          outcome: "unsupported" as const,
          message: Predicate.hasProperty(input.options, "bookmark")
            ? GIT_HAS_NO_BOOKMARKS
            : GIT_PULL_OPTIONS,
        }
      const branch = options.value.branch
      const named =
        isGitBranch(branch) &&
        (yield* textCommand({
          cwd: input.folder,
          args: ["check-ref-format", "--branch", branch],
        }).pipe(Effect.as(true), Effect.catch(unlessGitDidNotRun(false))))
      if (!named)
        return {
          outcome: "unsupported" as const,
          message: `${branch} is not a Git branch name.`,
        }
      const listed = yield* gitAnswer(
        textCommand({
          cwd: input.folder,
          args: [
            "rev-parse",
            "--verify",
            "--quiet",
            `refs/heads/${branch}^{commit}`,
          ],
        }),
      )
      if (Option.isNone(listed))
        return {
          outcome: "unsupported" as const,
          message: `The folder's repository has no branch named ${branch}.`,
        }
      const mirror = custodyMirror(input.custody)
      const lineRef = `refs/outer/pull-line/${yield* (yield* Crypto.Crypto).randomUUIDv4}`
      return yield* Effect.gen(function* () {
        yield* textCommand({
          untimed: true,
          args: [
            "--git-dir",
            mirror,
            "fetch",
            "--no-tags",
            "--no-write-fetch-head",
            input.folder,
            `+refs/heads/${branch}:${lineRef}`,
          ],
        })
        const revision = yield* textCommand({
          args: [
            "--git-dir",
            mirror,
            "rev-parse",
            "--verify",
            `${lineRef}^{commit}`,
          ],
        })
        return yield* use({ branch, mirror, revision })
      }).pipe(
        Effect.ensuring(
          textCommand({
            args: ["--git-dir", mirror, "update-ref", "-d", lineRef],
          }).pipe(Effect.ignore),
        ),
      )
    })
  const pullLineChanges: NonNullable<
    RuntimeFolderKindProviderServiceApi["pullLineChanges"]
  > = (input) =>
    runPlatform(
      withOwnerBranch(
        {
          options: input.options,
          folder: input.folder.mountPath,
          custody: input.custody.mountPath,
        },
        ({ branch, mirror, revision }) =>
          Effect.gen(function* () {
            const base = (yield* decodeProviderRef(input.baseVersion)).commitSha
            if (!(yield* holdsCommit(mirror, base)))
              return {
                outcome: "unsupported" as const,
                message: `The commit your working copy was taken from is gone from the folder's custody, so where the ${branch} branch forked from it cannot be found.`,
              }
            const forkedAt = yield* gitAnswer(
              textCommand({
                args: ["--git-dir", mirror, "merge-base", base, revision],
              }),
            )
            if (Option.isNone(forkedAt))
              return {
                outcome: "unsupported" as const,
                message: `The ${branch} branch shares no history with the version your working copy was taken from.`,
              }
            yield* layOutLine({
              custody: input.custody.mountPath,
              fork: forkedAt.value,
              tip: revision,
              forkTree: input.fork.mountPath,
              tipTree: input.tip.mountPath,
            })
            return {
              outcome: "laid_out" as const,
              revision,
              forkedAt: forkedAt.value,
            }
          }),
      ),
    )

  const fetchIntoCopy: NonNullable<
    RuntimeFolderKindProviderServiceApi["fetchIntoCopy"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const base = (yield* decodeProviderRef(input.baseVersion)).commitSha
        const fetched = (commit: string) =>
          gitFetchIntoCopy({
            copyPath: input.copy.mountPath,
            custody: input.custody.mountPath,
            base,
            commit,
            name: input.name,
          })
        if (input.version !== undefined)
          return yield* fetched(
            (yield* decodeProviderRef(input.version.providerRef)).commitSha,
          )
        if (input.folder === undefined)
          return {
            outcome: "unsupported" as const,
            message:
              "The folder's repository is not on this computer, so no branch of it can be fetched here.",
          }
        return yield* withOwnerBranch(
          {
            options: input.options,
            folder: input.folder.mountPath,
            custody: input.custody.mountPath,
          },
          ({ revision }) => fetched(revision),
        )
      }),
    )

  const clearRefs = (mirror: string, prefix: string) =>
    Effect.gen(function* () {
      const refs = (yield* textCommand({
        args: [
          "--git-dir",
          mirror,
          "for-each-ref",
          "--format=%(refname)",
          prefix,
        ],
      }))
        .split("\n")
        .filter((ref) => ref.length > 0)
      yield* Effect.forEach(
        refs,
        (ref) =>
          textCommand({ args: ["--git-dir", mirror, "update-ref", "-d", ref] }),
        { discard: true },
      )
    })

  const askedBranch = (
    folderPath: string,
    asked: FolderProviderOpaqueValue,
    otherwise: string,
  ) =>
    Effect.gen(function* () {
      const options = gitPullOptions(asked)
      if (Option.isNone(options))
        return {
          refused: {
            outcome: "unsupported" as const,
            message: Predicate.hasProperty(asked, "bookmark")
              ? GIT_HAS_NO_BOOKMARKS
              : otherwise,
          },
        }
      const branch = options.value.branch
      const named =
        isGitBranch(branch) &&
        (yield* textCommand({
          cwd: folderPath,
          args: ["check-ref-format", "--branch", branch],
        }).pipe(Effect.as(true), Effect.catch(unlessGitDidNotRun(false))))
      if (!named)
        return {
          refused: {
            outcome: "unsupported" as const,
            message: `${branch} is not a Git branch name.`,
          },
        }
      const tip = yield* gitAnswer(
        textCommand({
          cwd: folderPath,
          args: [
            "rev-parse",
            "--verify",
            "--quiet",
            `refs/heads/${branch}^{commit}`,
          ],
        }),
      )
      return Option.isNone(tip)
        ? {
            refused: {
              outcome: "missing" as const,
              message: `The folder's repository has no branch named ${branch}.`,
            },
          }
        : { branch, tip: tip.value }
    })

  const inMirrorFromFolder = <A, E, R>(
    input: {
      readonly mirror: string
      readonly folder: string
      readonly branches: ReadonlyArray<string>
    },
    use: (commits: ReadonlyArray<string>) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const read = `refs/outer/line-read/${yield* (yield* Crypto.Crypto).randomUUIDv4}`
      const refs = input.branches.map((_, index) => `${read}/${index}`)
      return yield* Effect.gen(function* () {
        yield* textCommand({
          untimed: true,
          args: [
            "--git-dir",
            input.mirror,
            "fetch",
            "--no-tags",
            "--no-write-fetch-head",
            input.folder,
            ...input.branches.map(
              (branch, index) => `+refs/heads/${branch}:${refs[index]}`,
            ),
          ],
        })
        const commits = (yield* textCommand({
          args: [
            "--git-dir",
            input.mirror,
            "rev-parse",
            ...refs.map((ref) => `${ref}^{commit}`),
          ],
        })).split("\n")
        return yield* use(commits)
      }).pipe(
        Effect.ensuring(
          textCommand({
            args: ["--git-dir", input.mirror, "update-ref", "--stdin"],
            stdin: Buffer.from(refs.map((ref) => `delete ${ref}\n`).join("")),
          }).pipe(Effect.ignore),
        ),
      )
    })

  const readLineVersion: NonNullable<
    RuntimeFolderKindProviderServiceApi["readLineVersion"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const folderPath = input.folder.mountPath
        const asked = yield* askedBranch(
          folderPath,
          input.options,
          GIT_LINE_OPTIONS,
        )
        if (asked.refused !== undefined) return asked.refused
        const ownLine =
          asked.branch ===
          (yield* folderBranch(
            yield* decodeDescriptor(input.context.descriptor),
          ))
        const mirror = custodyMirror(input.custody.mountPath)
        return yield* inMirrorFromFolder(
          { mirror, folder: folderPath, branches: [asked.branch] },
          ([commitSha = asked.tip]) =>
            Effect.gen(function* () {
              yield* writeLooseRef(
                mirror,
                `${lineRefs(asked.branch)}${commitSha}`,
                commitSha,
              )
              const providerRef = Schema.decodeUnknownSync(
                GitProviderRefSchema,
              )({ kind: "git_commit", commitSha })
              const providerRefDigest = yield* digest(providerRef)
              return {
                outcome: "read" as const,
                revision: commitSha,
                ownLine,
                version: {
                  providerRef,
                  providerRefDigest,
                  attestation: {
                    complete: true,
                    conflictFree: true,
                    writableContentAccountedFor: true,
                    providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
                    digest: providerRefDigest,
                    details: { commitSha },
                  },
                },
              }
            }),
        )
      }),
    )

  const deleteLine: NonNullable<
    RuntimeFolderKindProviderServiceApi["deleteLine"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const folderPath = input.folder.mountPath
        const asked = yield* askedBranch(
          folderPath,
          input.options,
          GIT_DROP_OPTIONS,
        )
        if (asked.refused !== undefined) return asked.refused
        const { branch } = asked
        const pinned = yield* folderBranch(
          yield* decodeDescriptor(input.context.descriptor),
        )
        if (branch === pinned)
          return {
            outcome: "unsupported" as const,
            message: `The ${branch} branch is the folder's own, the one Outer merges into, so it is not deleted.`,
          }
        const checkedOut = yield* checkedOutIn(folderPath, branch)
        if (checkedOut !== undefined)
          return {
            outcome: "unsupported" as const,
            message: `The ${branch} branch is checked out in ${checkedOut}, so it is not deleted.`,
          }
        const mirror = custodyMirror(input.custody.mountPath)
        const held = yield* inMirrorFromFolder(
          { mirror, folder: folderPath, branches: [branch, pinned] },
          ([tip = asked.tip, own = ""]) =>
            Effect.gen(function* () {
              const inMirror = ["--git-dir", mirror]
              const merged = (yield* isAncestor({
                git: inMirror,
                ancestor: tip,
                descendant: own,
              }))
                ? true
                : Option.contains(
                    Option.flatMap(
                      yield* gitAnswer(
                        withHolo(
                          mergeCommits(mirror, { ours: own, theirs: tip }),
                        ),
                      ),
                      (merge) =>
                        merge.clean ? Option.some(merge.tree) : Option.none(),
                    ),
                    yield* treeOfCommit(mirror, own),
                  )
              const commits = merged
                ? []
                : (yield* textCommand({
                    args: [
                      ...inMirror,
                      "log",
                      "--format=%h %s",
                      `${own}..${tip}`,
                    ],
                  })).split("\n")
              return { tip, merged, commits }
            }),
        )
        if (input.confirmed !== null && input.confirmed !== held.tip)
          return {
            outcome: "moved" as const,
            message: `The ${branch} branch moved since its person was asked about it, so it was not deleted.`,
          }
        if (!held.merged && input.confirmed === null)
          return {
            outcome: "unmerged" as const,
            revision: held.tip,
            into: `the ${pinned} branch`,
            commitCount: held.commits.length,
            commits: held.commits.slice(0, FOLDER_LINE_COMMITS_LISTED),
          }
        const deleted = yield* gitOutcome(
          textCommand({
            cwd: folderPath,
            args: [
              "update-ref",
              "--no-deref",
              "-d",
              `refs/heads/${branch}`,
              held.tip,
            ],
          }),
        )
        if (Exit.isFailure(deleted))
          return {
            outcome: "moved" as const,
            message: `The ${branch} branch moved while it was being deleted, so it was left where it is now.`,
          }
        yield* gitAnswer(
          textCommand({
            cwd: folderPath,
            args: ["config", "--local", "--remove-section", `branch.${branch}`],
          }),
        )
        yield* clearRefs(mirror, lineRefs(branch))
        return { outcome: "deleted" as const, revision: held.tip }
      }),
    )

  const copyHeadOf = (version: SpaceFolderVersionRef) =>
    Option.getOrUndefined(
      decodeCopyHeadDetails(version.providerAttestation.details),
    )?.head
  const copyHeadBeside = (mirror: string, version: SpaceFolderVersionRef) =>
    Effect.gen(function* () {
      const commit = copyHeadOf(version)
      return commit !== undefined && (yield* holdsCommit(mirror, commit))
        ? { commit, ref: versionRef(`${version.versionId}-head`) }
        : undefined
    })

  const exportVersion: NonNullable<
    RuntimeFolderKindProviderServiceApi["exportVersion"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const mirror = custodyMirror(input.custody.mountPath)
        const version = yield* decodeProviderRef(input.version.providerRef)
        const target = version.folderCommitSha ?? version.commitSha
        const held =
          input.held === null
            ? null
            : yield* decodeProviderRef(input.held.providerRef)
        const ref = versionRef(input.version.versionId)
        yield* textCommand({
          args: ["--git-dir", mirror, "update-ref", ref, target],
        })
        const head = yield* copyHeadBeside(mirror, input.version)
        if (head !== undefined)
          yield* textCommand({
            args: ["--git-dir", mirror, "update-ref", head.ref, head.commit],
          })
        yield* withHolo(
          exportBundle({
            custody: mirror,
            outputFile: `${input.output.mountPath}/${FOLDER_VERSION_BUNDLE_FILE}`,
            refs: [ref, ...(head === undefined ? [] : [head.ref])],
            exclude:
              held === null
                ? []
                : [held.folderCommitSha ?? held.commitSha, held.commitSha],
          }),
        )
        return { outcome: "exported" as const }
      }),
    )

  const importVersion: NonNullable<
    RuntimeFolderKindProviderServiceApi["importVersion"]
  > = (input) =>
    runPlatform(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem
        const mirror = custodyMirror(input.custody.mountPath)
        const version = yield* decodeProviderRef(input.version.providerRef)
        const target = version.folderCommitSha ?? version.commitSha
        const exists = yield* fileSystem.exists(mirror)
        const ref = versionRef(input.version.versionId)
        const holdRefs = Effect.forEach(
          [
            ref,
            ...(copyHeadOf(input.version) === undefined
              ? [
                  folderRegistrationReviewRef(
                    input.context.folderId,
                    input.version.versionId,
                  ),
                ]
              : []),
          ],
          (held) =>
            textCommand({
              args: ["--git-dir", mirror, "update-ref", held, target],
            }),
          { discard: true },
        ).pipe(Effect.as({ outcome: "held" as const }))
        if (exists && (yield* holdsCommit(mirror, target))) {
          yield* applyContextRemotes(mirror, input.context.remotes)
          return yield* holdRefs
        }
        const bundle = input.bundle
        if (bundle === null) return { outcome: "missing" as const }
        if (!exists) {
          yield* withHolo(initBareCustody(mirror))
        }
        yield* applyContextRemotes(mirror, input.context.remotes)
        const incoming = incomingVersionRefs(input.version.versionId)
        yield* clearRefs(mirror, incoming)
        const carried = yield* Effect.gen(function* () {
          yield* withHolo(
            importBundle({
              custody: mirror,
              bundleFile: `${bundle.mountPath}/${FOLDER_VERSION_BUNDLE_FILE}`,
              refspec: `+${VERSION_REFS}:${incoming}*`,
            }),
          )
          const found = yield* holdsCommit(mirror, target)
          const head = copyHeadOf(input.version)
          if (head !== undefined && (yield* holdsCommit(mirror, head)))
            yield* writeLooseRef(mirror, sealedRef(head), head)
          return found
        }).pipe(
          Effect.ensuring(clearRefs(mirror, incoming).pipe(Effect.ignore)),
        )
        if (!carried)
          return yield* Effect.fail(
            providerFailure(
              "provider_failed",
              "The version bundle did not carry the version's commit.",
            ),
          )
        return yield* holdRefs
      }),
    )

  return RuntimeFolderKindProviderService.of({
    serviceId: "@outer/services/folder-kind/RuntimeFolderKindProviderService",
    validateDescriptor,
    readView: (input) => runPlatform(gitReadView(input)),
    editCopy: (input) => runPlatform(gitEditCopy(input)),
    releaseEditCopy: (input) => runPlatform(gitReleaseEditCopy(input)),
    resumeEditCopy: (input) => runPlatform(gitResumeEditCopy(input)),
    rebaseEditCopy: (input) => runPlatform(gitRebaseEditCopy(input)),
    resetEditCopy: (input) => runPlatform(gitResetEditCopy(input)),
    widenEditCopy: (input) => runPlatform(gitWidenEditCopy(input)),
    releaseReadViews: (input) => runPlatform(gitReleaseReadViews(input)),
    seal: (input) => runPlatform(gitSeal(input)),
    commitFiles: (input) => runPlatform(gitCommitFiles(input)),
    inspectFolder,
    exportVersion,
    importVersion,
    captureFolder,
    publishFolder,
    readChangeSet,
    listChangedPaths,
    checkMergeOptions,
    layOutCopyChanges,
    readFolderEdits,
    mergeOnto,
    pullLineChanges,
    readLineVersion,
    deleteLine,
    fetchIntoCopy,
    prepareRegistration,
    finalizeRegistration,
    populateBase,
    refreshBase,
    prepareIntegration,
    finalizeSettlement,
    recoverSettlement,
    computeLiveDiff,

    serveFetch,
    releaseStaging: (input) =>
      runPlatform(
        textCommand({
          args: [
            "--git-dir",
            custodyMirror(input.staging.mountPath),
            "update-ref",
            "-d",
            settlementStagingRef(input.preparationId),
          ],
        }).pipe(Effect.as({ released: true })),
      ),
  })
}

export const GitFolderKindMetadata = Schema.decodeUnknownSync(
  FolderKindMetadataSchema,
)({
  schemaVersion: FOLDER_KIND_METADATA_SCHEMA_VERSION,
  kindId: "outer.vcs.git",

  family: "materializable_file_tree",
  displayName: "Git repository",
  description: "A Git repository held in mirror custody.",
  icon: "git-branch",
  descriptorSchemaVersion: GIT_FOLDER_DESCRIPTOR_SCHEMA_VERSION,
  readableDescriptorSchemaVersions: [GIT_FOLDER_DESCRIPTOR_SCHEMA_VERSION],
  credentialPolicy: "optional",
  defaultAccess: "read_write",
  writerPolicy: "optimistic_cas",
  registrationFields: [
    {
      field: "remote",
      label: "Remote URL",
      description: "HTTPS or SSH Git remote.",
      control: "url",
      required: true,
      defaultValue: null,
      options: [],
    },
    {
      field: "defaultBranch",
      label: "Default branch",
      description: null,
      control: "text",
      required: true,
      defaultValue: "main",
      options: [],
    },
  ],

  supportsLiveDiff: true,
  supportsFetch: true,

  workspaceObservation: { folderStatePathPrefixes: [".git"] },
  requiredRuntimePacks: ["outer.git"],
  ownerFolder: { precedence: 1 },
  providerId: "git-folder-kind",
  providerProtocolVersion: FOLDER_KIND_PROVIDER_PROTOCOL_VERSION,
  providerArtifactFingerprint: `sha256:${"1".repeat(64)}`,
  providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
  readableProviderRefFormatVersions: [GIT_COMMIT_REF_FORMAT_VERSION],
  trustRequirement: "product_signed_first_party",
})

function gitRuntimePack(
  context: Pick<ProtocolProviderRuntimeInputWithoutStorage, "runtimePacks">,
) {
  const executable = context.runtimePacks?.["outer.git"]
  if (
    !executable ||
    executable.packId !== "outer.git" ||
    executable.entrypoint !== "git" ||
    !executable.grantRef.trim()
  ) {
    throw new Error(
      "Git Folders require the selected-computer outer.git runtime-pack grant.",
    )
  }
  return executable
}

function gitRuntimePackControl(
  context: Pick<ProtocolProviderRuntimeInputWithoutStorage, "hostControl">,
) {
  const control = context.hostControl?.runtimePack
  if (!control)
    throw new Error("Git Folders require runtime-pack host control.")
  return control
}

function runtimePackGitCommand(input: {
  readonly context: Pick<
    ProtocolProviderRuntimeInputWithoutStorage,
    "hostControl"
  >
  readonly pack: ProtocolProviderRuntimePackEntrypoint
  readonly command: GitCommandInput
}) {
  const runtimePackControl = input.context.hostControl?.runtimePack
  if (!runtimePackControl) {
    return Effect.fail(
      new Error("Git Folders require runtime-pack host control."),
    )
  }
  const { command } = input
  return executeRuntimePackCommand({
    control: runtimePackControl,
    platformLayer,
    request: {
      grantRef: input.pack.grantRef,
      label: "Git",
      args: [...GATEWAY_GIT_FLAGS, ...command.args],
      workingDirectory: command.cwd,
      environment: { ...command.env },
      credentialBindings: command.credentialBindings,
      sandbox: command.sandbox,
      stdin: command.stdin,
      timeoutMs: command.untimed ? null : DEFAULT_RUNTIME_PACK_TIMEOUT_MS,
      maxOutputBytes: command.maxOutputBytes,
    },
  }).pipe(
    Effect.mapError((refusal) =>
      refusal.code === "confinement_unavailable"
        ? providerFailure(
            "provider_failed",
            `Outer runs Git on a Task's copy only inside a sandbox, and this computer cannot make one, so the copy was not read, sealed or merged. ${refusal.message} Install bubblewrap at /usr/bin/bwrap, then try again.`,
          )
        : providerFailure(
            "provider_failed",
            refusal.message,
            refusal.code === "spawn_failed",
          ),
    ),
    Effect.flatMap((result) => runtimePackGitResult({ command, result })),
  )
}

function runtimePackGitResult(input: {
  readonly command: GitCommandInput
  readonly result: {
    readonly status: number | null
    readonly timedOut: boolean
    readonly stdout: Buffer
    readonly stderr: string
  }
}) {
  const { result } = input
  return !result.timedOut &&
    (result.status === 0 ||
      (result.status !== null &&
        (input.command.answeredStatuses ?? []).includes(result.status)))
    ? Effect.succeed(result.stdout)
    : Effect.fail(
        providerFailure(
          "provider_failed",
          result.stderr.trim() || "Git runtime-pack command failed.",
          result.status === null || result.timedOut,
        ),
      )
}

function runtimePackGitStream(input: {
  readonly context: Pick<
    ProtocolProviderRuntimeInputWithoutStorage,
    "hostControl"
  >
  readonly pack: ProtocolProviderRuntimePackEntrypoint
  readonly command: GitStreamedCommandInput
}) {
  const sessions = runtimePackSessions(input.context.hostControl?.runtimePack)
  return sessions === null
    ? Effect.fail(
        new FetchExchangeError({
          code: "command_not_run",
          message: "Git Folders require runtime-pack host sessions.",
        }),
      )
    : streamRuntimePackCommand({
        sessions,
        command: {
          grantRef: input.pack.grantRef,
          args: [...GATEWAY_GIT_FLAGS, ...input.command.args],
          environment: {},
        },
        stdinPath: input.command.stdinPath,
        stdoutPath: input.command.stdoutPath,
      })
}

export function checkGitMergeOptions(options: GatewayJsonValue | undefined) {
  return {
    takes: Option.isSome(gitMergeOptions(options)),
    message: GIT_MERGE_OPTIONS,
  }
}

export function validateGitFolderDescriptor(descriptor: GatewayJsonValue) {
  return decodeDescriptor(descriptor).pipe(
    Effect.map((normalizedDescriptor) => ({
      normalizedDescriptor,
      providerRefFormatVersion: GIT_COMMIT_REF_FORMAT_VERSION,
      boundaryRequirementFloor: null,
    })),
  )
}

export function createGitFolderProvider(
  context: Pick<
    ProtocolProviderRuntimeInputWithoutStorage,
    "runtimePacks" | "hostControl"
  > & {
    readonly config?: unknown
    readonly userSettings?: unknown
  },
) {
  return Effect.gen(function* () {
    const digestCrypto = yield* Crypto.Crypto
    const settings = Schema.decodeUnknownSync(GitFolderProviderSettingsSchema)(
      context.config ?? context.userSettings ?? {},
    )
    return makeGitFolderProvider({
      digestCrypto,
      gitExecutable: "runtime-pack-grant:outer.git:git",
      executeCommand: (command) =>
        runtimePackGitCommand({
          context,
          pack: gitRuntimePack(context),
          command,
        }),
      holoRunner: runtimePackHoloRunner({
        control: gitRuntimePackControl(context),
        grantRef: gitRuntimePack(context).grantRef,
        platformLayer: Layer.merge(BunFileSystem.layer, BunPath.layer),
      }),
      streamCommand: (command) =>
        runtimePackGitStream({
          context,
          pack: gitRuntimePack(context),
          command,
        }),
      tlsCertificateAuthorityFile: settings.tlsCertificateAuthorityFile,
      transportAuthorization: settings.transportAuthorization,
    })
  }).pipe(Effect.provide(NodeCrypto.layer))
}
