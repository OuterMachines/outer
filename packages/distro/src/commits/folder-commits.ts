import { FOLDER_UPLOAD_KIND_ID } from "@outer/gate/contracts/folder-upload"
import { CONFIG_DRAFT_KIND_FIELD_PREFIX } from "@outer/gate/contracts/config-draft"
import { Duration } from "effect"
import {
  type CommitIdentity,
  FOLDER_COMMITS_SCHEMA_VERSION,
  FolderCommitsPeerRequestSchema,
  type FolderCommitSettings,
  FolderCommitSettingsSchema,
  remoteHost,
} from "@outer/gate/contracts/folder-commits"
import {
  SpaceFolderIdSchema,
  type SpaceFolder,
} from "@outer/gate/contracts/space-folders"
import * as Crypto from "@outer/utils/crypto"
import {
  Cause,
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import {
  type CommitsInFolder,
  NO_COMMITS,
  READ_AGAIN,
} from "#outer/commits/commits-made"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { outerFolderCommitSettings } from "#outer/database/space-folder-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { askComputerService } from "#outer/fleet/computer-services"
import { folderComputerOf } from "#outer/folders/folder-computer"
import { FolderKindRegistry } from "#outer/folders/kind-registry"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { repositoryRemoteFromDescriptor } from "#outer/folders/repository-route-grant-minting"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  loadedPluginCopies,
  type LoadedPlugin,
} from "#outer/plugins/loaded-plugins-service"
import {
  pluginAccountsDeclaration,
  spaceOwnership,
} from "#outer/plugins/plugin-accounts"
import {
  type CommitAccount,
  type FolderCommitAccount,
  folderCommitAccount,
  spaceCommitAccounts,
} from "#outer/plugins/repository-accounts"

const HOLDER_ANSWER_WAIT = Duration.seconds(5)

type HeldCommitSettings =
  | {
      readonly kind: "read"
      readonly settings: FolderCommitSettings | null
      readonly personId: string | null
    }
  | {
      readonly kind: "unread"
      readonly why: string
      readonly permanent?: boolean
    }

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)

const NO_COMMITS_READ: HeldCommitSettings = {
  kind: "read",
  settings: null,
  personId: null,
}

const settingsIn = (input: {
  readonly folder: SpaceFolder
  readonly spaceId: string
  readonly path: string
}) =>
  Effect.gen(function* () {
    if (input.folder.kindId === FOLDER_UPLOAD_KIND_ID) return null
    const answer = yield* (yield* FolderKindRegistry).call({
      kindId: input.folder.kindId,
      spaceId: input.spaceId,
      operation: "inspectFolder",
      payload: {
        kindId: input.folder.kindId,
        folder: {
          grantId: `folder_mount_grant:${yield* (yield* Crypto.Crypto).randomUUIDv4}`,
          mountPath: input.path,
          access: "read_only",
        },
        commits: true,
      },
    })
    return answer.commits ?? null
  })

const withRemoteOf = (
  folder: SpaceFolder,
  settings: FolderCommitSettings | null,
) => {
  const remote = repositoryRemoteFromDescriptor(folder.descriptor)
  const host = remote === null ? null : remoteHost(remote)
  return settings === null || host === null
    ? settings
    : { ...settings, hosts: [...new Set([host, ...settings.hosts])] }
}

const settingsHere = (folder: SpaceFolder, path: string | null) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const read =
      path === null
        ? yield* Effect.scoped(
            fileSystem
              .makeTempDirectoryScoped({ prefix: "outer-commits-" })
              .pipe(
                Effect.flatMap(fileSystem.realPath),
                Effect.flatMap((empty) =>
                  settingsIn({ folder, spaceId: folder.spaceId, path: empty }),
                ),
              ),
          )
        : yield* settingsIn({ folder, spaceId: folder.spaceId, path })
    return withRemoteOf(folder, read)
  })

const commitSettingsOfFolderHere = (folderId: string, personId: string) =>
  Effect.gen(function* () {
    const id = yield* decodeFolderId(folderId)
    const path = yield* (yield* SpaceFolderRuntimeService).folderOnThisComputer(
      id,
    )
    const [entry] = yield* (yield* SpaceFolderRepository).folderRecords(
      undefined,
      id,
    )
    if (path === null || entry === undefined)
      return Option.none<FolderCommitSettings | null>()
    const settings = yield* settingsHere(entry.folder, path)
    return Option.some(
      settings === null || (yield* computerOwner) === personId
        ? settings
        : { ...settings, identity: null },
    )
  })

const computerOwner = Effect.gen(function* () {
  const row = yield* (yield* SqliteGatewayDatabase).db
    .select({ personId: outerServerSettings.hostOwnerPersonId })
    .from(outerServerSettings)
    .get()
    .pipe(Effect.orDie)
  return row?.personId ?? null
})

const decodeKeptSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(FolderCommitSettingsSchema),
)

const keepSettings = (
  folderId: string,
  settings: FolderCommitSettings,
  personId: string | null,
) =>
  Effect.gen(function* () {
    const kept = {
      settingsJson: JSON.stringify(settings),
      personId,
      readAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }
    yield* (yield* SqliteGatewayDatabase).db
      .insert(outerFolderCommitSettings)
      .values({ folderId, ...kept })
      .onConflictDoUpdate({
        target: outerFolderCommitSettings.folderId,
        set: kept,
      })
      .run()
      .pipe(Effect.orDie)
  })

const keptSettings = (folderId: string) =>
  Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerFolderCommitSettings)
      .where(eq(outerFolderCommitSettings.folderId, folderId))
      .get()
      .pipe(Effect.orDie)
    const settings = decodeKeptSettings(row?.settingsJson)
    return Option.map(
      settings,
      (held): HeldCommitSettings => ({
        kind: "read",
        settings: held,
        personId: row?.personId ?? null,
      }),
    )
  })

const settingsElsewhere = (input: {
  readonly folder: SpaceFolder
  readonly personId: string
  readonly computerId: string
}) =>
  Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    const name = yield* pairedComputerName(pairings, input.computerId)
    const pairs = (yield* pairings.listActivePairedComputers()).filter(
      (candidate) =>
        candidate.revokedAt === null &&
        candidate.peer.computerId === input.computerId,
    )
    const pair = pairs.find(
      (candidate) => candidate.personId === input.personId,
    )
    const unread = (why: string, permanent = false): HeldCommitSettings => ({
      kind: "unread",
      why: `The name and email set up on ${name} are not known: ${why} Check out again once they can be.`,
      ...(permanent ? { permanent: true } : {}),
    })
    if (pair === undefined)
      return unread("it is not one of your paired computers.", true)
    const reply = yield* askComputerService({
      personId: pair.personId,
      computerId: input.computerId,
      computerName: name,
      service: "folder-commits",
      name: "folder-commits.request",
      value: {
        schemaVersion: FOLDER_COMMITS_SCHEMA_VERSION,
        folderId: input.folder.folderId,
      },
      within: HOLDER_ANSWER_WAIT,
      what: "Reading the folder's commit settings",
      cannot: "report the folder's commit settings",
      changes: false,
    }).pipe(Effect.result)
    if (reply._tag === "Failure") {
      if (reply.failure.older)
        return unread("its Outer is too old to say. Update Outer there.")
      return {
        kind: "unread",
        why: `The name and email set up on ${name} are not known yet: ${reply.failure.message.replace(/[.!?]$/u, "")}${READ_AGAIN}`,
      } satisfies HeldCommitSettings
    }
    if (reply.success.kind === "read") {
      const settings = withRemoteOf(input.folder, reply.success.commits)
      if (settings !== null)
        yield* keepSettings(input.folder.folderId, settings, pair.personId)
      const read: HeldCommitSettings = {
        kind: "read",
        settings,
        personId: pair.personId,
      }
      return read
    }
    return unread(
      reply.success.kind === "not_held"
        ? "it does not hold the folder now."
        : reply.success.message,
      true,
    )
  })

const heldSettings = (
  folder: SpaceFolder,
  personId: string,
  keptIsEnough: boolean,
) =>
  Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const folders = yield* SpaceFolderRepository
    const holder = yield* folderComputerOf({
      folders,
      localComputer: yield* LocalComputerIdentity,
      folderId: folder.folderId,
    })
    if (holder !== null) {
      const kept = yield* keptSettings(folder.folderId)
      if (Option.isSome(kept) && keptIsEnough) return kept.value
      if (Option.isNone(kept) && (yield* settingsHere(folder, null)) === null)
        return NO_COMMITS_READ
      const asked = yield* settingsElsewhere({
        folder,
        personId,
        computerId: holder,
      })
      if (asked.kind === "read") return asked
      if (asked.permanent === true) {
        yield* (yield* SqliteGatewayDatabase).db
          .delete(outerFolderCommitSettings)
          .where(eq(outerFolderCommitSettings.folderId, folder.folderId))
          .run()
          .pipe(Effect.ignore)
        return asked
      }
      return Option.getOrElse(kept, () => asked)
    }
    const read: HeldCommitSettings = {
      kind: "read",
      settings: yield* settingsHere(
        folder,
        yield* runtime.folderOnThisComputer(folder.folderId),
      ),
      personId: yield* computerOwner,
    }
    return read
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "What a Folder's folder says about commits made in it could not be read.",
            { folderId: folder.folderId, cause: Cause.pretty(cause) },
          ).pipe(
            Effect.as<HeldCommitSettings>({
              kind: "unread",
              why: `The name and email set up for the folder could not be read${READ_AGAIN}`,
            }),
          ),
    ),
  )

const hostOfPlugin = (plugin: LoadedPlugin) =>
  Option.getOrUndefined(
    pluginAccountsDeclaration(plugin),
  )?.repositories?.host.toLowerCase()

const draftAccount = (pluginId: string) =>
  `ask the person for one with a card: draft_config with subject plugin_account, action create and target ${pluginId}. Check out again once they have added it.`

const noCommitterSentence = (named: ReadonlyArray<string>, because: string) =>
  `Commits made in ${named.map((name) => `${name}/`).join(" and ")} have no committer. ${because}`

export const noCommitterSentences = (
  folders: ReadonlyArray<{
    readonly folderName: string
    readonly because: string
  }>,
) =>
  [...new Set(folders.map(({ because }) => because))].map((because) =>
    noCommitterSentence(
      folders
        .filter((folder) => folder.because === because)
        .map(({ folderName }) => folderName),
      because,
    ),
  )

const missingBecause = (input: {
  readonly held: HeldCommitSettings
  readonly accounts: ReadonlyArray<CommitAccount>
  readonly matched: CommitAccount | undefined
  readonly withoutFolder?: string
}) =>
  Effect.gen(function* () {
    const account = input.matched ?? input.accounts[0]
    if (account !== undefined) {
      if (account.account !== null)
        return `${account.name} could not say whose commits its account ${account.account} makes${READ_AGAIN}`
      return account.chosenInSpace && account.reason !== null
        ? account.reason
        : `This Space has no ${account.name} account to make them under: ${draftAccount(account.pluginId)}`
    }
    if (input.held.kind === "unread") return input.held.why
    const hosts = input.held.settings?.hosts ?? []
    const installed = yield* loadedPluginCopies
    const plugin =
      installed.find((copy) => hosts.includes(hostOfPlugin(copy) ?? "")) ??
      installed.find((copy) => hostOfPlugin(copy) !== undefined)
    return plugin === undefined
      ? (input.withoutFolder ??
          "No plugin of this Space offers an account to make them under: ask the person to add an account with the name and email for commits to the plugin of the folder's kind, then check out again.")
      : `${plugin.artifact.manifest.displayName} is not on in this Space, so no account of it is there to make them under: turn it on in the Space's rules, and ${draftAccount(plugin.pluginId)}`
  })

const OUTSIDE_COPIES = "Commits made outside this Task's copies of its Folders"

const NO_COMMIT_ACCOUNTS =
  "No plugin on in this Space offers an account with a name and email for commits: ask the person to turn on the plugin of their repositories' kind and add one."

const committerElsewhere = (spaceId: string) =>
  Effect.gen(function* () {
    const offering = (yield* loadedPluginCopies).find(
      (copy) =>
        copy.places.some((place) => place.spaceId === spaceId) &&
        Option.exists(pluginAccountsDeclaration(copy), (declared) =>
          declared.kinds.some((kind) => kind.commitIdentity === true),
        ),
    )
    const because =
      offering === undefined
        ? yield* missingBecause({
            held: NO_COMMITS_READ,
            accounts: yield* spaceCommitAccounts(spaceId),
            matched: undefined,
            withoutFolder: NO_COMMIT_ACCOUNTS,
          })
        : `${offering.artifact.manifest.displayName} has no account in this Space with the name and email to make them under: ${draftAccount(offering.pluginId)}`
    return `${OUTSIDE_COPIES} have no committer. ${because}`
  })

const noAccountOfFolderPlugin = (input: {
  readonly account: FolderCommitAccount
  readonly prefill: CommitIdentity | null
}) =>
  `${input.account.name} has no account in this Space with the name and email to make them under: ask the person for one with a card: draft_config with subject plugin_account, action create and target ${input.account.pluginId}${
    input.prefill === null
      ? ""
      : `, with values ${JSON.stringify({
          [`${CONFIG_DRAFT_KIND_FIELD_PREFIX}name`]: input.prefill.name,
          [`${CONFIG_DRAFT_KIND_FIELD_PREFIX}email`]: input.prefill.email,
        })} from their own settings`
  }. Check out again once they have added it.`

const UNREAD_COMMITS = `Whose commits are made there could not be read${READ_AGAIN}`

const unreadCommits = (named: string | undefined): CommitsInFolder => ({
  ...NO_COMMITS,
  missing: noCommitterSentence([named ?? "the folder"], UNREAD_COMMITS),
  missingBecause: UNREAD_COMMITS,
})

type FolderAsked = {
  readonly spaceId: string
  readonly folderId: string
  readonly personId: string | null
  readonly named?: string
  readonly keptIsEnough?: true
}

const resolved = (input: FolderAsked) =>
  Effect.gen(function* () {
    const id = yield* decodeFolderId(input.folderId)
    const [entry] = yield* (yield* SpaceFolderRepository).folderRecords(
      undefined,
      id,
    )
    if (entry === undefined) return NO_COMMITS
    const { folder } = entry
    const { owner } = yield* spaceOwnership(input.spaceId)
    const personId = input.personId ?? owner.personId
    const held = yield* heldSettings(
      folder,
      personId ?? "",
      input.keptIsEnough === true,
    )
    if (held.kind === "read" && held.settings === null) return NO_COMMITS
    const accounts = yield* spaceCommitAccounts(input.spaceId)
    const hosts = held.kind === "read" ? (held.settings?.hosts ?? []) : []
    const matched = hosts
      .map((host) => accounts.find((account) => account.host === host))
      .find((account) => account !== undefined)
    const remote = matched === undefined ? null : yield* matched.identity
    const kindPlugin = (yield* (yield* FolderKindRegistry).resolve(
      folder.kindId,
    )).source
    const ownAccount =
      "pluginId" in kindPlugin
        ? yield* folderCommitAccount({
            spaceId: input.spaceId,
            pluginId: kindPlugin.pluginId,
            personId,
          })
        : null
    const own =
      ownAccount === null
        ? Option.none<CommitIdentity>()
        : yield* ownAccount.identity
    const configured =
      held.kind === "read" &&
      owner.personId !== null &&
      personId === owner.personId &&
      held.personId === owner.personId
        ? Option.fromNullishOr(held.settings?.identity)
        : Option.none<CommitIdentity>()
    const fromAccount = [
      ...(remote === null ? [] : Option.toArray(remote)),
      ...Option.toArray(own),
    ]
    const given = [...fromAccount, ...Option.toArray(configured)]
    const committer = given[0]
    if (committer !== undefined) {
      const made: CommitsInFolder = {
        committer,
        from: fromAccount.length > 0 ? "account" : "computer",
        author: (matched?.outerIsAuthor ?? true) ? "outer" : "committer",
        given,
        missing: null,
        missingBecause: null,
      }
      return made
    }
    const because =
      held.kind === "unread"
        ? held.why
        : matched !== undefined
          ? yield* missingBecause({ held, accounts, matched })
          : ownAccount !== null
            ? noAccountOfFolderPlugin({
                account: ownAccount,
                prefill:
                  held.kind === "read" && held.personId === personId
                    ? (held.settings?.identity ?? null)
                    : null,
              })
            : yield* missingBecause({ held, accounts, matched })
    const none: CommitsInFolder = {
      committer: null,
      from: null,
      author: (matched?.outerIsAuthor ?? true) ? "outer" : "committer",
      given: [],
      missing: noCommitterSentence(
        [input.named ?? folder.displayName],
        because,
      ),
      missingBecause: because,
    }
    return none
  })

type FolderCommitsApi = {
  readonly forFolder: (input: FolderAsked) => Effect.Effect<CommitsInFolder>
  readonly missingElsewhere: (spaceId: string) => Effect.Effect<string>
  readonly settingsHere: (
    folderId: string,
    personId: string,
  ) => Effect.Effect<
    Option.Option<FolderCommitSettings | null>,
    { readonly message: string }
  >
}

export class FolderCommits extends Context.Service<
  FolderCommits,
  FolderCommitsApi
>()("@outer/distro/FolderCommits") {}

export const folderCommitsLayer = Layer.effect(
  FolderCommits,
  Effect.gen(function* () {
    const services = yield* Effect.context<
      | Effect.Services<ReturnType<typeof resolved>>
      | Effect.Services<ReturnType<typeof commitSettingsOfFolderHere>>
      | Effect.Services<ReturnType<typeof committerElsewhere>>
    >()
    return FolderCommits.of({
      forFolder: (input) =>
        resolved(input).pipe(
          Effect.provide(services),
          Effect.tapCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning(
                  "Whose commits are made in a Folder could not be read.",
                  { ...input, cause: Cause.pretty(cause) },
                ),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.succeed(unreadCommits(input.named)),
          ),
        ),
      missingElsewhere: (spaceId) =>
        committerElsewhere(spaceId).pipe(
          Effect.provide(services),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.succeed(`${OUTSIDE_COPIES} have no committer.`),
          ),
        ),
      settingsHere: (folderId, personId) =>
        commitSettingsOfFolderHere(folderId, personId).pipe(
          Effect.provide(services),
        ),
    })
  }),
)

export const answerFolderCommits = (input: {
  readonly personId: string
  readonly folderId: typeof FolderCommitsPeerRequestSchema.Type.folderId
}) =>
  Effect.gen(function* () {
    const owner = yield* (yield* SpaceFolderRepository).ownerForFolder(
      input.folderId,
    )
    if (
      owner.kind !== "context_identity" ||
      owner.contextIdentityId !== input.personId
    )
      return {
        kind: "refused",
        message:
          "Only another computer of the person who owns this folder reads it.",
      } as const
    const commits = yield* (yield* FolderCommits).settingsHere(
      input.folderId,
      input.personId,
    )
    return Option.isNone(commits)
      ? ({ kind: "not_held" } as const)
      : ({ kind: "read", commits: commits.value } as const)
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "What a folder says about commits made in it was not read for the computer that asked.",
        { folderId: input.folderId, cause },
      ).pipe(
        Effect.as({
          kind: "refused",
          message: "This computer could not read the folder.",
        } as const),
      ),
    ),
  )
