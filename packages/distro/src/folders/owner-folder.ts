import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import {
  OwnerPrincipalRefSchema,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  decodeSpaceFolderVersion,
  SPACE_FOLDER_VERSION_SCHEMA_VERSION,
  SpaceFolderError,
  SpaceFolderMentionHandleSchema,
  SpaceFolderReceiptIdSchema,
  SpaceFolderSpaceIdSchema,
  type FolderCaptureSource,
  type SpaceFolder,
  type SpaceFolderRegistrationInput,
  type SpaceFolderVersionId,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { GatewayRequestAuth } from "@outer/gate/contracts/users-auth"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  CaptureFolderResponseSchema,
  InspectFolderResponseSchema,
  PublishFolderResponseSchema,
  ReadFolderEditsResponseSchema,
} from "@outer/services/folder-kind"
import { eq, isNotNull } from "drizzle-orm"
import {
  Clock,
  Deferred,
  Effect,
  Predicate,
  Schedule,
  Schema,
  type Scope,
} from "effect"
import * as Semaphore from "effect/Semaphore"
import { type CommitsInFolder, commitsMade } from "#outer/commits/commits-made"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"
import type {
  FolderKindProviderCall,
  FolderKindRegistryApi,
} from "#outer/folders/kind-registry"
import type {
  SpaceFolderRepositoryApi,
  SpaceFolderRole,
} from "#outer/folders/repository"
import { apartFromFinalizing } from "#outer/folders/folder-head-changes"
import { folderStreamAuthor } from "#outer/folders/folder-stream"
import type {
  OwnerFolderPin,
  FolderUnpinned,
} from "#outer/folders/owner-folder-pin"
import type { FileSystem } from "effect/FileSystem"
import { SealPace } from "#outer/folders/managed-tree-seal"

const SCAN_FILE_READS = 4
const ASKED_FILE_READS = Number.MAX_SAFE_INTEGER
const CATCH_UP_RETRY = Schedule.spaced("500 millis")
const CATCH_UP_RETRIES = 50

const catchingUp = (cause: SpaceFolderError) =>
  cause.code === "folder_writer_unavailable" &&
  Predicate.hasProperty(cause.cause, "code") &&
  cause.cause.code === "catching_up"

const keptHeldSpaces = tableReadFamily<{
  readonly workingDirectory: string | null
  readonly ownerKind: string
  readonly ownerId: string
} | null>(256)

export type OwnerFolderSync =
  | "not_held"
  | "published"
  | "conflict"
  | "imported"
  | "current"
  | "unpinned"
  | "missing"

type MountGrant = {
  readonly grantId: string
  readonly mountPath: string
  readonly access: "read_only" | "read_write"
}

function folderError(
  message: string,
  folderId?: SpaceFolder["folderId"],
  cause?: unknown,
) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    folderId,
    cause,
  })
}

function folderHandle(folderPath: string) {
  const base = folderPath
    .replace(/[/\\]+$/u, "")
    .split(/[/\\]/u)
    .at(-1)
    ?.toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .slice(0, 64)
  return Schema.decodeUnknownSync(SpaceFolderMentionHandleSchema)(
    base && base !== "folder" ? base : "project",
  )
}

function folderName(folderPath: string) {
  return (
    folderPath
      .replace(/[/\\]+$/u, "")
      .split(/[/\\]/u)
      .at(-1) || "Folder"
  )
}

const OWNER_FOLDER_RETRY_FIRST = "2 seconds"
const OWNER_FOLDER_RETRIES = 5

export function makeOwnerFolders(deps: {
  readonly computerId: string
  readonly background: Scope.Scope
  readonly repository: SpaceFolderRepositoryApi
  readonly kindsInSpace: (
    spaceId: string,
  ) => ReturnType<FolderKindRegistryApi["list"]>
  readonly database: SqliteGatewayDatabaseService
  readonly fileSystem: FileSystem
  readonly callProvider: (
    call: FolderKindProviderCall,
  ) => Effect.Effect<GatewayJsonValue, SpaceFolderError>
  readonly writingContent: <A, E, R>(
    write: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | SpaceFolderError, R>
  readonly custodyPath: (folder: SpaceFolder) => string
  readonly mountGrant: (
    path: string,
    access: "read_only" | "read_write",
  ) => MountGrant
  readonly providerContext: (folder: SpaceFolder) => GatewayJsonValue
  readonly register: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRegistrationInput,
    options: { readonly role: SpaceFolderRole; readonly folder: string },
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly versionId: () => SpaceFolderVersionId
  readonly ownerCommits: (folder: SpaceFolder) => Effect.Effect<CommitsInFolder>
  readonly holdFolderHead: (
    folderId: SpaceFolder["folderId"],
  ) => Effect.Effect<void, SpaceFolderError>
  readonly pin: (
    folder: SpaceFolder,
  ) => Effect.Effect<OwnerFolderPin, SpaceFolderError>
  readonly askPin: (input: {
    readonly folder: SpaceFolder
    readonly pin: OwnerFolderPin
    readonly unpinned: FolderUnpinned
  }) => Effect.Effect<boolean, SpaceFolderError>
  readonly closePin: (
    folder: SpaceFolder,
    pin: OwnerFolderPin,
  ) => Effect.Effect<void, SpaceFolderError>
}) {
  const { repository } = deps
  const gates = makeKeyedPermits()
  const folderWaits = new Map<
    string,
    { readonly reason: string; readonly told: Map<string, string> }
  >()
  const releasedWaits = new Map<string, string>()
  const publishedSaid = new Map<
    string,
    { readonly versionId: string; readonly said: string }
  >()
  const scanPaces = new Map<string, Semaphore.Semaphore>()
  const askedFolders = new Set<string>()
  const asked = (folderId: string) =>
    Effect.suspend(() => {
      askedFolders.add(folderId)
      return scanPaces.get(folderId)?.resize(ASKED_FILE_READS) ?? Effect.void
    })
  const scanPaceOf = (folderId: string) => {
    if (askedFolders.has(folderId)) return null
    const pace = Semaphore.makeUnsafe(SCAN_FILE_READS)
    scanPaces.set(folderId, pace)
    return pace
  }
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString()),
  )

  const heldSpace = (spaceId: string) =>
    keptHeldSpaces(deps.database)
      .read(
        spaceId,
        "",
        deps.database.db
          .select({
            workingDirectory: outerUserSpaces.workingDirectory,
            ownerKind: outerUserSpaces.ownerPrincipalKind,
            ownerId: outerUserSpaces.ownerPrincipalId,
          })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, spaceId))
          .get()
          .pipe(Effect.map((row) => row ?? null)),
      )
      .pipe(
        Effect.map((row) => {
          const folderPath = row?.workingDirectory?.trim()
          return row === null || !folderPath
            ? null
            : {
                folder: folderPath,
                owner: Schema.decodeUnknownSync(OwnerPrincipalRefSchema)(
                  row.ownerKind === "collective"
                    ? { kind: "collective", collectiveContextId: row.ownerId }
                    : {
                        kind: "context_identity",
                        contextIdentityId: row.ownerId,
                      },
                ),
              }
        }),
        Effect.mapError((cause) =>
          folderError(
            "The Space's folder on this computer is unreadable.",
            undefined,
            cause,
          ),
        ),
      )

  const chooseKind = (spaceId: string, folderPath: string) =>
    Effect.gen(function* () {
      const kinds = (yield* deps.kindsInSpace(spaceId))
        .filter(
          (entry) =>
            entry.availability.kind === "available" &&
            entry.metadata.ownerFolder !== undefined,
        )
        .sort(
          (left, right) =>
            (right.metadata.ownerFolder?.precedence ?? 0) -
            (left.metadata.ownerFolder?.precedence ?? 0),
        )
      for (const entry of kinds) {
        const inspected = yield* deps
          .callProvider({
            kindId: entry.metadata.kindId,
            spaceId,
            operation: "inspectFolder",
            payload: {
              kindId: entry.metadata.kindId,
              folder: deps.mountGrant(folderPath, "read_only"),
            },
          })
          .pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(InspectFolderResponseSchema),
            ),
            Effect.map((response) => response.descriptor),
            Effect.mapError((cause) =>
              folderError(
                `The ${entry.metadata.displayName} kind could not read the Space's folder, so the folder is not registered yet: ${cause.message}`,
                undefined,
                cause,
              ),
            ),
          )
        if (inspected !== null) return { entry, descriptor: inspected }
      }
      return yield* Effect.fail(
        folderError(
          "No installed Folder kind can hold this folder yet; it is registered once one can.",
        ),
      )
    })

  const heldFolder = (input: {
    readonly folder: SpaceFolder
    readonly source?: FolderCaptureSource
  }) =>
    Effect.gen(function* () {
      if (input.source === undefined)
        return yield* heldSpace(input.folder.spaceId)
      if (input.source.computerId !== deps.computerId) return null
      return {
        folder: input.source.path,
        owner: yield* repository.ownerForFolder(input.folder.folderId),
      }
    })

  const registrations = new Map<
    string,
    Deferred.Deferred<SpaceFolder, SpaceFolderError>
  >()
  const registeredOnce = (
    actor: OwnerPrincipalRef,
    input: { readonly spaceId: string; readonly folder: string },
  ) =>
    Effect.gen(function* () {
      const key = `${input.spaceId}\u0000${input.folder}`
      const registered = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const running = registrations.get(key)
          if (running !== undefined) return running
          const made = yield* Deferred.make<SpaceFolder, SpaceFolderError>()
          registrations.set(key, made)
          yield* registeringOwnerFolder(actor, input).pipe(
            Effect.exit,
            Effect.flatMap((exit) => Deferred.done(made, exit)),
            Effect.onInterrupt(() => Deferred.interrupt(made)),
            Effect.ensuring(Effect.sync(() => registrations.delete(key))),
            Effect.forkIn(deps.background),
          )
          return made
        }),
      )
      return yield* Deferred.await(registered)
    })

  const retryingOwnerFolders = new Set<string>()
  const registerHeldFolderAgain = (spaceId: string) =>
    Effect.gen(function* () {
      const held = yield* heldSpace(spaceId)
      if (held === null) return
      yield* registeredOnce(held.owner, { spaceId, folder: held.folder })
    })
  const retryOwnerFolder = (spaceId: string) =>
    Effect.suspend(() => {
      if (retryingOwnerFolders.has(spaceId)) return Effect.void
      retryingOwnerFolders.add(spaceId)
      return registerHeldFolderAgain(spaceId).pipe(
        Effect.delay(OWNER_FOLDER_RETRY_FIRST),
        Effect.retry({
          schedule: Schedule.exponential(OWNER_FOLDER_RETRY_FIRST),
          times: OWNER_FOLDER_RETRIES - 1,
        }),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The Space's folder could not be registered; it is tried again when the Space's folder is set again or a plugin comes on",
            { spaceId, message: cause.message },
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => retryingOwnerFolders.delete(spaceId)),
        ),
        Effect.forkIn(deps.background),
        Effect.asVoid,
      )
    })
  const registerOwnerFolder = (
    actor: OwnerPrincipalRef,
    input: { readonly spaceId: string; readonly folder: string },
  ) =>
    registeredOnce(actor, input).pipe(
      Effect.tapError(() => retryOwnerFolder(input.spaceId)),
    )

  const asOwnerPerson =
    (owner: OwnerPrincipalRef) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      owner.kind === "context_identity"
        ? effect.pipe(
            Effect.provideService(GatewayRequestAuth, {
              auth: {
                personId: owner.contextIdentityId,
                tokenId: null,
                authPrincipal: "runtime",
                tokenPrefix: "rt",
              },
            }),
          )
        : effect

  const registerWaitingFolder = (spaceId: string) =>
    Effect.gen(function* () {
      const held = yield* heldSpace(spaceId)
      if (held === null) return
      const waiting =
        (yield* repository.ownerFolder(
          Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
        )) === null
      if (!waiting) return
      const folder = yield* registeredOnce(held.owner, {
        spaceId,
        folder: held.folder,
      }).pipe(asOwnerPerson(held.owner))
      yield* Effect.logInfo(
        "The Space's folder is registered now that a plugin that can hold it is on",
        { spaceId, kindId: folder.kindId },
      )
    }).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "The Space's folder still waits for a plugin that can hold it",
          { spaceId, message: cause.message },
        ),
      ),
    )

  const registerWaitingFolders = deps.database.db
    .select({ spaceId: outerUserSpaces.id })
    .from(outerUserSpaces)
    .where(isNotNull(outerUserSpaces.workingDirectory))
    .all()
    .pipe(
      Effect.flatMap((spaces) =>
        Effect.forEach(
          spaces,
          (space) => registerWaitingFolder(space.spaceId),
          { discard: true },
        ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning(
          "The Spaces whose folders wait to be registered could not be read",
          { cause },
        ),
      ),
    )

  const registeringOwnerFolder = (
    actor: OwnerPrincipalRef,
    input: { readonly spaceId: string; readonly folder: string },
  ) =>
    gates.withPermit(
      `register:${input.spaceId}`,
      Effect.gen(function* () {
        const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
          input.spaceId,
        )
        const existing = yield* repository.ownerFolder(spaceId)
        if (existing !== null) return existing
        yield* deps.fileSystem
          .makeDirectory(input.folder, { recursive: true })
          .pipe(
            Effect.mapError((cause) =>
              folderError(
                "The Space's folder could not be created.",
                undefined,
                cause,
              ),
            ),
          )
        const chosen = yield* chooseKind(spaceId, input.folder)
        const folder = yield* deps.register(
          actor,
          {
            spaceId,
            displayName: folderName(input.folder),
            mentionHandle: folderHandle(input.folder),
            boundaryRequirement: null,
            family: chosen.entry.metadata.family,
            kindId: chosen.entry.metadata.kindId,
            descriptorSchemaVersion:
              chosen.entry.metadata.descriptorSchemaVersion,
            descriptor: chosen.descriptor,
            credentialBinding: null,
          },
          { role: "owner_folder", folder: input.folder },
        )
        yield* repository.ensureSpaceFolderRegistration(actor, folder)
        return folder
      }),
    )

  const retireOwnerFolder = (
    actor: OwnerPrincipalRef,
    input: { readonly spaceId: string; readonly reason: string },
  ) =>
    Effect.gen(function* () {
      const existing = yield* repository.ownerFolder(
        Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(input.spaceId),
      )
      if (existing === null) return
      yield* repository.retireOwnerFolder(actor, {
        folderId: existing.folderId,
        expectedGeneration: existing.generation,
        reason: input.reason,
      })
    })

  const unpinnedFolder = (input: {
    readonly folder: SpaceFolder
    readonly pin: OwnerFolderPin
    readonly unpinned: FolderUnpinned
  }) =>
    deps.askPin(input).pipe(
      Effect.tap((asked) =>
        Effect.logWarning(
          "The owner's folder takes no merges until its person chooses where they go",
          {
            folderId: input.folder.folderId,
            asked,
            message: input.unpinned.message,
          },
        ),
      ),
      Effect.as("unpinned" as const),
    )

  const pinned = (folder: SpaceFolder) =>
    deps.pin(folder).pipe(
      Effect.map((pin) => ({
        pin,
        folder: { ...folder, descriptor: pin.descriptor },
      })),
    )

  const publish = (
    actor: OwnerPrincipalRef,
    folder: SpaceFolder,
    folderPath: string,
  ) =>
    Effect.gen(function* () {
      const head = yield* repository.head(actor, folder.folderId)
      const syncedId = yield* repository.folderSyncedVersionId(folder.folderId)
      if (head.ref.versionId === syncedId)
        return { outcome: "current" as const, pinConfirmed: false }
      const base = yield* repository.getVersion(actor, syncedId)
      const published = yield* deps
        .callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "publishFolder",
          payload: {
            context: deps.providerContext(folder),
            custody: deps.mountGrant(deps.custodyPath(folder), "read_only"),
            folder: deps.mountGrant(folderPath, "read_write"),
            operationId: `owner-folder-publish:${head.ref.versionId}`,
            base: base.ref,
            target: head.ref,
          },
        })
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(PublishFolderResponseSchema),
          ),
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : folderError(
                  "The merge into the owner's folder failed.",
                  folder.folderId,
                  cause,
                ),
          ),
        )
      if (published.outcome === "unpinned") return published
      if (published.outcome === "published" && published.said !== undefined)
        publishedSaid.set(folder.folderId, {
          versionId: head.ref.versionId,
          said: published.said,
        })
      else publishedSaid.delete(folder.folderId)
      yield* repository.recordFolderSync(actor, {
        folderId: folder.folderId,
        versionId: head.ref.versionId,
        outcome: published.outcome,
        paths: published.outcome === "conflict" ? published.paths : [],
      })
      const waiting = folderWaits.get(folder.folderId)
      if (published.outcome === "conflict") {
        folderWaits.set(folder.folderId, {
          reason: `${published.message} The files are ${published.paths.join(", ")} in ${folderPath}.`,
          told: waiting?.told ?? new Map(),
        })
        yield* Effect.logWarning("The owner's folder conflicts with a merge", {
          folderId: folder.folderId,
          versionId: head.ref.versionId,
          paths: published.paths,
          message: published.message,
        })
      } else {
        for (const [taskId, reason] of waiting?.told ?? [])
          releasedWaits.set(taskId, reason)
        folderWaits.delete(folder.folderId)
        yield* repository.head(actor, folder.folderId).pipe(
          Effect.andThen(
            gates.withPermit(
              folder.folderId,
              capture(actor, folder, folderPath, {
                paths: [],
                preview: false,
              }),
            ),
          ),
          apartFromFinalizing,
          Effect.withSpan("owner_folder.capture_written"),
          Effect.catch((cause) =>
            Effect.logWarning(
              "The owner's folder as its disk shows it after a merge is recorded on its next capture",
              { folderId: folder.folderId, message: cause.message },
            ),
          ),
          Effect.forkIn(deps.background),
        )
      }
      return { outcome: published.outcome, pinConfirmed: true }
    })

  const capture = (
    actor: OwnerPrincipalRef,
    folder: SpaceFolder,
    folderPath: string,
    merge?: {
      readonly paths: ReadonlyArray<string> | undefined
      readonly preview: boolean
    },
  ) =>
    deps.writingContent(
      Effect.gen(function* () {
        const head = yield* repository.head(actor, folder.folderId)
        const syncedId = yield* repository.folderSyncedVersionId(
          folder.folderId,
        )
        const synced =
          syncedId === head.ref.versionId
            ? head
            : yield* repository.getVersion(actor, syncedId)
        const versionId = deps.versionId()
        const settlementReceiptId = Schema.decodeUnknownSync(
          SpaceFolderReceiptIdSchema,
        )(`receipt:owner-folder:${versionId}`)
        const at = yield* now
        const made =
          syncedId === head.ref.versionId
            ? undefined
            : commitsMade(yield* deps.ownerCommits(folder))
        const asked = {
          context: deps.providerContext(folder),
          custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
          folder: deps.mountGrant(folderPath, "read_only"),
          baseVersionRef: head.ref,
          folderVersionRef: synced.ref,
          nextVersionId: versionId,
          nextOrdinal: head.ref.ordinal + 1,
          folderGeneration: folder.generation,
          settlementReceiptId,
          occurredAt: at,
          beforeMerge: merge !== undefined && !merge.preview,
        }
        const committed =
          made === undefined
            ? asked
            : { ...asked, committer: made.committer, author: made.author }
        const captured = yield* deps
          .callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "captureFolder",
            payload:
              merge?.paths === undefined
                ? committed
                : { ...committed, paths: merge.paths },
          })
          .pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(CaptureFolderResponseSchema),
            ),
            Effect.mapError((cause) =>
              cause instanceof SpaceFolderError
                ? cause
                : folderError(
                    "The owner's folder could not be recorded.",
                    folder.folderId,
                    cause,
                  ),
            ),
          )
        if (captured.outcome === "unpinned") return captured
        if (captured.outcome === "unchanged")
          return { outcome: "current" as const, pinConfirmed: true }
        if (
          captured.version.attestation.providerRefFormatVersion !==
            folder.providerRefFormatVersion ||
          !captured.version.attestation.complete
        )
          return yield* Effect.fail(
            folderError(
              "The Folder provider did not attest a complete capture of the owner's folder.",
              folder.folderId,
            ),
          )
        const version = decodeSpaceFolderVersion({
          schemaVersion: SPACE_FOLDER_VERSION_SCHEMA_VERSION,
          ref: {
            ...head.ref,
            versionId,
            ordinal: head.ref.ordinal + 1,
            providerRef: captured.version.providerRef,
            providerRefDigest: captured.version.providerRefDigest,
            providerAttestation: captured.version.attestation,
          },
          parentVersionRef: head.ref,
          producerTaskRef: null,
          settlementReceiptId,
          restoredFromVersionRef: null,
          state: "available",
          createdAt: at,
        })
        const commit = repository.commitSpaceFolderVersion({
          folder: folder,
          version,
          expectedVersionId: head.ref.versionId,
          operationId: `owner-folder-capture:${versionId}`,
          taskId: null,
          author: folderStreamAuthor(actor),
          rules: null,
        })
        yield* commit.pipe(
          Effect.retry({
            schedule: CATCH_UP_RETRY,
            times: CATCH_UP_RETRIES,
            while: catchingUp,
          }),
          Effect.catchIf(
            (cause) => cause.code === "folder_writer_unavailable",
            () =>
              deps.holdFolderHead(folder.folderId).pipe(Effect.andThen(commit)),
          ),
        )
        if (synced.ref.versionId === head.ref.versionId)
          yield* repository.recordFolderSync(actor, {
            folderId: folder.folderId,
            versionId,
            outcome: "imported",
            paths: [],
          })
        else if (captured.keptFromFolder.length > 0) {
          yield* repository.recordFolderSync(actor, {
            folderId: folder.folderId,
            versionId: head.ref.versionId,
            outcome: "conflict",
            paths: captured.keptFromFolder,
          })
          yield* Effect.logWarning(
            "The owner's folder edited what a merge changed; the folder's edit is kept",
            {
              folderId: folder.folderId,
              versionId: head.ref.versionId,
              paths: captured.keptFromFolder,
            },
          )
        }
        return { outcome: "imported" as const, pinConfirmed: true }
      }),
    )

  const reconcile = (
    actor: OwnerPrincipalRef,
    folder: SpaceFolder,
    folderPath: string,
  ) =>
    Effect.gen(function* () {
      const captured = yield* capture(actor, folder, folderPath).pipe(
        Effect.withSpan("owner_folder.capture"),
      )
      if (captured.outcome === "unpinned") return captured
      const published = yield* publish(actor, folder, folderPath).pipe(
        Effect.withSpan("owner_folder.publish"),
      )
      return published.outcome === "conflict" ||
        published.outcome === "unpinned"
        ? published
        : captured.outcome === "imported" || published.outcome === "current"
          ? captured
          : published
    })

  const publishOrReconcile = (
    actor: OwnerPrincipalRef,
    folder: SpaceFolder,
    folderPath: string,
  ) =>
    publish(actor, folder, folderPath).pipe(
      Effect.flatMap((published) =>
        published.outcome === "conflict"
          ? reconcile(actor, folder, folderPath)
          : Effect.succeed(published),
      ),
    )

  const syncFolder = (
    actor: OwnerPrincipalRef,
    registered: SpaceFolder,
    folderPath: string,
    operation: typeof reconcile,
  ) =>
    gates
      .withPermit(
        registered.folderId,
        Effect.gen(function* () {
          const { pin, folder } = yield* pinned(registered)
          const result = yield* operation(actor, folder, folderPath)
          return { pin, folder, result }
        }),
      )
      .pipe(
        Effect.flatMap(({ pin, folder, result }) =>
          result.outcome === "unpinned"
            ? unpinnedFolder({ folder, pin, unpinned: result })
            : result.pinConfirmed
              ? deps.closePin(folder, pin).pipe(Effect.as(result.outcome))
              : Effect.succeed(result.outcome),
        ),
      )

  const syncOwnerFolder = (spaceId: string) =>
    Effect.gen(function* () {
      const held = yield* heldSpace(spaceId)
      if (held === null) return "not_held" satisfies OwnerFolderSync
      const { folder: folderPath, owner: actor } = held
      const existing = yield* repository.ownerFolder(
        Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
      )
      if (existing === null) {
        yield* registerOwnerFolder(actor, { spaceId, folder: folderPath })
        return "imported" satisfies OwnerFolderSync
      }
      yield* asked(existing.folderId)
      return yield* syncFolder(actor, existing, folderPath, reconcile)
    })

  const syncFolderById = (folderId: string) =>
    Effect.gen(function* () {
      yield* asked(folderId)
      const [entry] = yield* repository.folderRecords(undefined, folderId)
      if (entry === undefined) return "not_held" satisfies OwnerFolderSync
      const held = yield* heldFolder(entry)
      if (held === null) return "not_held" satisfies OwnerFolderSync
      return yield* syncFolder(held.owner, entry.folder, held.folder, reconcile)
    })

  const captureHeld = (
    folderId: string,
    merge?: {
      readonly paths: ReadonlyArray<string> | undefined
      readonly preview: boolean
    },
  ) =>
    Effect.gen(function* () {
      const [entry] = yield* repository.folderRecords(undefined, folderId)
      if (entry === undefined) return "not_held" satisfies OwnerFolderSync
      const held = yield* heldFolder(entry)
      if (held === null) return "not_held" satisfies OwnerFolderSync
      if (
        !(yield* deps.fileSystem
          .exists(held.folder)
          .pipe(Effect.orElseSucceed(() => false)))
      )
        return "missing" satisfies OwnerFolderSync
      return yield* syncFolder(
        held.owner,
        entry.folder,
        held.folder,
        (actor, folder, folderPath) =>
          capture(actor, folder, folderPath, merge).pipe(
            Effect.withSpan("owner_folder.capture"),
          ),
      )
    })

  const captureBeforeMerge = (
    folderId: string,
    paths: ReadonlyArray<string> | undefined,
    preview: boolean,
  ) =>
    asked(folderId).pipe(
      Effect.andThen(captureHeld(folderId, { paths, preview })),
    )

  const captureForAskingComputer = (folderId: string) =>
    asked(folderId).pipe(Effect.andThen(captureHeld(folderId)))

  const captureHeldFolders = repository.folderRecords().pipe(
    Effect.flatMap((entries) =>
      Effect.forEach(
        entries,
        (entry) =>
          Effect.suspend(() =>
            captureHeld(entry.folder.folderId).pipe(
              Effect.provideService(
                SealPace,
                scanPaceOf(entry.folder.folderId),
              ),
            ),
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => scanPaces.delete(entry.folder.folderId)),
            ),
            Effect.withSpan("owner_folder.first_capture"),
            Effect.catch((cause) =>
              Effect.logWarning(
                "The owner's folder is first captured when a Task asks for it",
                {
                  folderId: entry.folder.folderId,
                  message: cause.message,
                },
              ),
            ),
          ),
        { discard: true },
      ),
    ),
    Effect.catch((cause) =>
      Effect.logWarning(
        "The owners' folders are first captured when a Task asks for them",
        { message: cause.message },
      ),
    ),
  )

  const uncommittedEdits = (input: {
    readonly before: SpaceFolderVersionRef
    readonly after: SpaceFolderVersionRef
  }) =>
    Effect.gen(function* () {
      const [entry] = yield* repository.folderRecords(
        undefined,
        input.before.folderId,
      )
      if (entry === undefined) return []
      const held = yield* heldFolder(entry)
      if (held === null) return []
      const { folder } = entry
      const answer = yield* deps
        .callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "readFolderEdits",
          payload: {
            context: deps.providerContext(folder),
            custody: deps.mountGrant(deps.custodyPath(folder), "read_only"),
            folder: deps.mountGrant(held.folder, "read_only"),
            before: input.before,
            after: input.after,
          },
        })
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(ReadFolderEditsResponseSchema),
          ),
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : folderError(
                  "The owner's folder could not be read before the merge.",
                  folder.folderId,
                  cause,
                ),
          ),
        )
      return answer.paths
    })

  const publishTo = (entry: {
    readonly folder: SpaceFolder
    readonly source?: FolderCaptureSource
  }) =>
    Effect.gen(function* () {
      const { folder } = entry
      const held = yield* heldFolder(entry)
      if (held === null) return "not_held" satisfies OwnerFolderSync
      return yield* syncFolder(
        held.owner,
        folder,
        held.folder,
        publishOrReconcile,
      )
    })

  const publishOwnerFolder = (folderId: string) =>
    Effect.gen(function* () {
      const [entry] = yield* repository.folderRecords(undefined, folderId)
      if (entry === undefined) return "not_held" satisfies OwnerFolderSync
      yield* asked(folderId)
      return yield* publishTo(entry)
    })

  const publishOwnerFolders = Effect.gen(function* () {
    for (const entry of yield* repository.folderRecords())
      yield* publishTo(entry).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("The owner's folder merge will be retried", {
            folderId: entry.folder.folderId,
            message: cause.message,
            cause: cause.cause,
          }),
        ),
      )
  })

  const folderOnThisComputer = (folderId: string) =>
    Effect.gen(function* () {
      const [entry] = yield* repository.folderRecords(undefined, folderId)
      if (entry === undefined) return null
      return (yield* heldFolder(entry))?.folder ?? null
    })

  const foldersNotOnDisk = repository.folderRecords().pipe(
    Effect.flatMap((entries) =>
      Effect.forEach(entries, (entry) =>
        heldFolder(entry).pipe(
          Effect.flatMap((held) =>
            held === null
              ? Effect.succeed(true)
              : deps.fileSystem
                  .exists(held.folder)
                  .pipe(Effect.orElseSucceed(() => true)),
          ),
          Effect.map((onDisk) => (onDisk ? [] : [entry.folder.folderId])),
        ),
      ),
    ),
    Effect.map((missing) => missing.flat()),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

  const ownerFolderQuestion = (folder: SpaceFolder) =>
    deps.pin(folder).pipe(Effect.map((pin) => pin.pending))

  return {
    registerOwnerFolder,
    registerWaitingFolders,
    retireOwnerFolder,
    syncOwnerFolder,
    syncFolderById,
    captureBeforeMerge,
    captureForAskingComputer,
    captureHeldFolders,
    uncommittedEdits,
    folderOnThisComputer,
    foldersNotOnDisk,
    ownerFolderQuestion,
    publishOwnerFolder,
    publishOwnerFolders,
    folderPublished: (folderId: string, versionId: string) => {
      const published = publishedSaid.get(folderId)
      return published?.versionId === versionId ? published.said : null
    },
    folderWait: (folderId: string, taskId: string) => {
      const waiting = folderWaits.get(folderId)
      if (waiting === undefined) return null
      waiting.told.set(taskId, waiting.reason)
      releasedWaits.delete(taskId)
      return waiting.reason
    },
    takeReleasedFolderWaits: () => {
      const released = [...releasedWaits]
      releasedWaits.clear()
      return released.map(([taskId, reason]) => ({ taskId, reason }))
    },
  }
}
