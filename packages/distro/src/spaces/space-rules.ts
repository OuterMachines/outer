import {
  managedPlaceDenialOf,
  managesSettingsFile,
  overlayManagedSettings,
  withStoredManagedValues,
} from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { managedRulesRefusal } from "#outer/spaces/space-managed-writes"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  type PlaceDeclaration,
  placeFolderModeRefusal,
} from "@outer/gate/contracts/place"
import type { ExecutionConfinementClass } from "@outer/gate/contracts/execution-host"
import { runsAsItsOwner } from "@outer/gate/contracts/space-places"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import {
  decodeSpaceRules,
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_PATH,
  type SpaceRules,
  SpaceRulesSchema,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import {
  SpaceFolderError,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  admittedInSpace,
  retryOnAdmission,
} from "#outer/journal/records-admitted"
import { and, eq } from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
} from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { spaceStanding } from "#outer/spaces/space-standing"
import {
  SqliteTransactionContext,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { offeredPlaceReports } from "#outer/execution-host/offered-places"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import type { SpaceRulesChangeAuthor } from "@outer/gate/contracts/journal-command-kinds"
import { SeatHandoff } from "#outer/fleet/seat-handoff"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRulesForward } from "#outer/spaces/space-rules-forward"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  FolderHeadSeat,
  type FolderHeadSeatInput,
} from "#outer/folders/folder-head-seat"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  manifestAddressOf,
  type SpaceFolderFileChange,
} from "#outer/folders/space-folder-files"
import {
  readRulesSpace,
  readSpaceRulesView,
  SpaceRulesError,
  SpaceRulesErrorCodeSchema,
  spaceRulesFailure,
  type SpaceRulesPin,
  type SpaceRulesRevision,
  type SpaceRulesView,
} from "#outer/spaces/space-rules-read"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { gatewayPortRefusal } from "#outer/egress/gateway-own-api-route"
import {
  foreignComputerPortsMessage,
  foreignWideningMessage,
  foreignWidenings,
} from "#outer/spaces/space-place-permissions"
import {
  changesOnlyOwnPlaces,
  refusedComputerPorts,
  spacePermissionWidenings,
} from "#outer/spaces/space-permission-widenings"

export {
  SpaceRulesError,
  type SpaceRulesPin,
  type SpaceRulesView,
} from "#outer/spaces/space-rules-read"
import * as Crypto from "@outer/utils/crypto"

const failure = spaceRulesFailure

const refusalCodeOf = (code: string): SpaceRulesError["code"] =>
  Option.getOrElse(
    Schema.decodeUnknownOption(SpaceRulesErrorCodeSchema)(code),
    () => "seat_unavailable" as const,
  )

export type SpaceRulesAuthor =
  | {
      readonly kind: "person"
      readonly contextIdentityId: string
    }
  | {
      readonly kind: "reviewer"
      readonly taskId: string
      readonly contextIdentityId: string
    }
  | { readonly kind: "system" }

export type OfferedPlaceDeclaration = Pick<
  PlaceDeclaration,
  "placeId" | "folders"
> & { readonly confinement: ExecutionConfinementClass }

type SpaceRulesChange = {
  readonly spaceId: string
  readonly author: SpaceRulesAuthor
  readonly text: string
  readonly instructions?: string | null
  readonly files?: ReadonlyArray<SpaceFolderFileChange>
  readonly base?: { readonly digest: string | null }
  readonly taskId?: string | null
  readonly operationId?: string
  readonly offeredPlaces?: ReadonlyArray<OfferedPlaceDeclaration>
  readonly staged?: StagedSpaceRulesFiles
  readonly seatHereOnly?: boolean
  readonly expectedVersionId?: string
}

export type StagedSpaceRulesFiles = {
  readonly folderVersionId: string
  readonly files: ReadonlyArray<SpaceFolderFileChange>
  readonly root: string
}

export function spaceRulesFiles(
  input: Pick<SpaceRulesChange, "text" | "instructions" | "files">,
): ReadonlyArray<SpaceFolderFileChange> {
  return [
    { path: SPACE_RULES_PATH, content: input.text },
    ...(input.instructions === undefined
      ? []
      : [{ path: SPACE_INSTRUCTIONS_PATH, content: input.instructions }]),
    ...(input.files ?? []).filter(
      (file) =>
        file.path !== SPACE_RULES_PATH && file.path !== SPACE_INSTRUCTIONS_PATH,
    ),
  ]
}

export type SpaceRulesApi = {
  readonly managedPolicies: Pick<
    Context.Service.Shape<typeof ManagedPolicy>,
    "forGateway" | "forSpaceId" | "forSpaceOwner"
  >
  readonly current: (
    spaceId: string,
  ) => Effect.Effect<SpaceRulesView, SpaceRulesError>
  readonly at: (input: {
    readonly spaceId: string
    readonly pin: SpaceRulesPin
  }) => Effect.Effect<SpaceRulesView, SpaceRulesError>
  readonly forTask: (input: {
    readonly spaceId: string
    readonly pin: SpaceRulesPin | undefined
    readonly standing: boolean
  }) => Effect.Effect<SpaceRulesView, SpaceRulesError>
}

export class SpaceRulesForwardPending extends Data.TaggedClass(
  "SpaceRulesForwardPending",
)<{
  readonly holder: string
  readonly versionId: string | null
}> {}

export class SpaceRulesPrepared extends Data.TaggedClass("SpaceRulesPrepared")<{
  readonly change: SpaceRulesChange & {
    readonly offeredPlaces: ReadonlyArray<OfferedPlaceDeclaration>
  }
  readonly folderVersionId: string
  readonly files: ReadonlyArray<SpaceFolderFileChange>
  readonly root: string
}> {}

type SpaceRulesWriterApi = {
  readonly change: (
    input: SpaceRulesChange,
  ) => Effect.Effect<SpaceRulesView, SpaceRulesError>
  readonly holdSeat: (input: {
    readonly spaceId: string
    readonly text: string
    readonly offeredPlaces?: ReadonlyArray<OfferedPlaceDeclaration>
  }) => Effect.Effect<void, SpaceRulesError>
  readonly managedPlaceDenial: (
    spaceId: string,
  ) => Effect.Effect<ReturnType<typeof managedPlaceDenialOf>>
  readonly offeredPlaces: (
    rules: SpaceRules,
  ) => Effect.Effect<ReadonlyArray<OfferedPlaceDeclaration>>
  readonly prepare: (
    input: SpaceRulesChange,
  ) => Effect.Effect<
    SpaceRulesView | SpaceRulesForwardPending | SpaceRulesPrepared,
    SpaceRulesError
  >
  readonly commitPrepared: (
    prepared: SpaceRulesPrepared,
  ) => Effect.Effect<SpaceRulesView, SpaceRulesError>
  readonly writing: <A, E, R>(
    write: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | SpaceRulesError, R>
}

export class SpaceRulesStore extends Context.Service<
  SpaceRulesStore,
  SpaceRulesApi
>()("@outer/distro/SpaceRulesStore") {}

export class SpaceRulesWriter extends Context.Service<
  SpaceRulesWriter,
  SpaceRulesWriterApi
>()("@outer/distro/SpaceRulesWriter") {}

function journalAuthor(
  author: SpaceRulesAuthor,
  owner: OwnerPrincipalRef,
): JournalAuthorInput {
  switch (author.kind) {
    case "person":
      return {
        kind: "person",
        person: {
          kind: "context_identity",
          contextIdentityId: author.contextIdentityId,
        },
      }
    case "reviewer":
      return { kind: "runtime", for: personRef(author.contextIdentityId) }
    case "system":
      return { kind: "runtime", for: owner }
  }
  return author satisfies never
}

const decodeManagedRules = Schema.decodeUnknownEffect(SpaceRulesSchema)
const HAND_OVER_ARRIVES_WITHIN = "30 seconds"

const makeSpaceRulesStore = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const runtime = yield* SpaceFolderRuntimeService
  const folders = yield* SpaceFolderRepository
  const heads = yield* FolderHeadSeat
  const handoff = yield* SeatHandoff
  const forwarder = yield* SpaceRulesForward
  const pairings = yield* OuterComputerPairingRepository
  const facts = yield* FleetFactRepository
  const crypto = yield* Crypto.Crypto
  const places = yield* PlaceRegistry
  const identities = yield* ContextIdentityPersistenceRepository
  const localComputer = yield* LocalComputerIdentity
  const managedPolicies = yield* ManagedPolicy
  const { db } = database

  const storage = (message: string) => (cause: unknown) =>
    cause instanceof SpaceRulesError
      ? cause
      : failure("storage_failed", message, cause)

  const space = (spaceId: string) => readRulesSpace(database, spaceId)

  const view = (input: {
    readonly spaceId: string
    readonly versionId: string | null
    readonly mainVersionId: string | null | undefined
  }) =>
    readSpaceRulesView({ database, ...input }).pipe(
      Effect.flatMap((found) =>
        Effect.gen(function* () {
          const { policy } = yield* managedPolicies.forSpaceId(found.spaceId)
          return policy === null || !managesSettingsFile(policy, "space.json")
            ? found
            : {
                ...found,
                rules: yield* decodeManagedRules(
                  overlayManagedSettings({
                    file: "space.json",
                    value: found.rules,
                    policy,
                  }),
                ).pipe(
                  Effect.mapError((cause) =>
                    failure(
                      "rules_invalid",
                      `Space ${found.spaceId}'s rules cannot hold what its managed policy sets: ${cause.message}`,
                      cause,
                    ),
                  ),
                ),
              }
        }),
      ),
    )

  const headRevision = (spaceId: string) =>
    db
      .select({
        folderId: outerSpaceFolders.folderId,
        versionId: outerSpaceFolderVersions.versionId,
        digest: outerSpaceFolderVersions.rulesDigest,
        revision: outerSpaceFolderVersions.rulesRevision,
        committedAt: outerSpaceFolderVersions.createdAt,
      })
      .from(outerSpaceFolders)
      .innerJoin(
        outerSpaceFolderHeads,
        eq(outerSpaceFolderHeads.folderId, outerSpaceFolders.folderId),
      )
      .innerJoin(
        outerSpaceFolderVersions,
        eq(outerSpaceFolderVersions.versionId, outerSpaceFolderHeads.versionId),
      )
      .where(
        and(
          eq(outerSpaceFolders.spaceId, spaceId),
          eq(outerSpaceFolders.role, "space_folder"),
          eq(outerSpaceFolders.status, "active"),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(storage("The Space folder head could not be read.")),
        Effect.flatMap((row) =>
          row === undefined
            ? Effect.fail(
                failure("rules_missing", `Space ${spaceId} has no folder.`),
              )
            : Effect.succeed({
                spaceId,
                folderId: row.folderId,
                versionId: row.versionId,
                digest: row.digest,
                revision: row.revision ?? 0,
                committedAt: row.committedAt,
              } satisfies SpaceRulesRevision),
        ),
      )

  const current: SpaceRulesApi["current"] = (spaceId) =>
    view({ spaceId, versionId: null, mainVersionId: undefined })

  const at: SpaceRulesApi["at"] = (input) =>
    view({
      spaceId: input.spaceId,
      versionId: input.pin.versionId,
      mainVersionId: input.pin.mainVersionId,
    })

  const mayChangeDirectly = (
    owner: OwnerPrincipalRef,
    author: SpaceRulesAuthor,
    spaceId: string,
  ) =>
    Effect.gen(function* () {
      if (author.kind !== "person") return true
      if (
        ownerPrincipalRefsEqual(owner, {
          kind: "context_identity",
          contextIdentityId: author.contextIdentityId,
        })
      )
        return true
      const standing = yield* spaceStanding(database, {
        spaceId,
        contextIdentityId: author.contextIdentityId,
      }).pipe(
        Effect.mapError(
          storage("The Space's administrators could not be read."),
        ),
      )
      return standing?.administers === true
    })

  const forwardedAuthor = (
    change: SpaceRulesChange,
    owner: OwnerPrincipalRef,
  ): SpaceRulesChangeAuthor | null => {
    if (owner.kind !== "context_identity" || change.taskId) return null
    if (change.author.kind === "system") return { kind: "system" }
    return change.author.kind === "person" &&
      change.author.contextIdentityId === owner.contextIdentityId
      ? { kind: "person", contextIdentityId: owner.contextIdentityId }
      : null
  }

  const forwardToSeatHolder = (
    seat: FolderHeadSeatInput,
    change: SpaceRulesChange,
  ) =>
    Effect.gen(function* () {
      const author = forwardedAuthor(change, seat.ownerPrincipal)
      if (author === null) return null
      const current = yield* Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          resolveCurrentTaskFleetSeatDecision(facts, {
            taskId: seat.folderId,
            objectFamily: "folder",
            scope: journalSpaceScope(seat.spaceId),
            at: new Date(now).toISOString(),
            inspectLifecycle: true,
          }),
        ),
        Effect.result,
      )
      if (Result.isFailure(current)) return null
      const parked = current.success.seat.status === "parked"
      const holder = parked
        ? current.success.seat.parkedFor?.computerId
        : current.success.seat.holderComputer.computerId
      if (
        holder === undefined ||
        !(yield* pairings
          .listActivePairedComputers()
          .pipe(
            Effect.mapError(
              storage("This computer's paired computers could not be read."),
            ),
          )).some(
          (pair) =>
            pair.status === "active" &&
            pair.revokedAt === null &&
            pair.peer.computerId === holder,
        )
      )
        return null
      const decided = yield* forwarder
        .forward({
          spaceId: seat.spaceId,
          owner: seat.ownerPrincipal,
          holder,
          author,
          text: change.text,
          instructions:
            change.instructions === undefined
              ? null
              : { content: change.instructions },
          files: change.files ?? [],
          base: change.base ?? null,
          baseVersionId: (yield* headRevision(seat.spaceId)).versionId,
        })
        .pipe(
          Effect.mapError((cause) =>
            failure("seat_unavailable", cause.message, cause),
          ),
        )
      if (Option.isNone(decided))
        return new SpaceRulesForwardPending({ holder, versionId: null })
      if (decided.value.kind === "refused")
        return yield* Effect.fail(
          failure(refusalCodeOf(decided.value.code), decided.value.message),
        )
      const versionId = decided.value.versionId
      return yield* retryOnAdmission({
        database,
        attempt: at_({ spaceId: seat.spaceId, versionId }),
        while: () => true,
        wakes: admittedInSpace(seat.spaceId),
        within: HAND_OVER_ARRIVES_WITHIN,
      }).pipe(
        Effect.orElseSucceed(
          () => new SpaceRulesForwardPending({ holder, versionId }),
        ),
      )
    })

  const holdFolderHead = (
    seat: FolderHeadSeatInput,
    change: SpaceRulesChange | null,
    seatHereOnly: boolean,
  ) =>
    Effect.gen(function* () {
      const take = heads
        .take(seat)
        .pipe(Effect.provideService(Crypto.Crypto, crypto))
      const first = yield* Effect.result(take)
      if (Result.isSuccess(first)) return null
      const refusal = first.failure
      if (
        refusal.code !== "seat_unavailable" &&
        refusal.code !== "recovery_not_safe"
      )
        return yield* Effect.fail(
          failure("seat_unavailable", refusal.message, refusal),
        )
      if (seatHereOnly)
        return yield* Effect.fail(
          failure(
            "seat_unavailable",
            `${refusal.message} The seat is held elsewhere, and a change another computer forwarded here commits only where it was sent.`,
            refusal,
          ),
        )
      if (Option.isSome(yield* SqliteTransactionContext))
        return yield* Effect.fail(
          failure(
            "seat_unavailable",
            `${refusal.message} The seat is held elsewhere, and a hand-off is never asked from inside a write transaction.`,
            refusal,
          ),
        )
      if (change !== null) {
        const forwarded = yield* forwardToSeatHolder(seat, change)
        if (forwarded !== null) return forwarded
      }
      const asked = yield* Ref.make<string | null>(null)
      const handedOff = yield* Ref.make(false)
      const ask = Effect.gen(function* () {
        const answer = yield* handoff.request(
          {
            family: "folder",
            objectId: seat.folderId,
            spaceId: seat.spaceId,
            ownerPrincipal: seat.ownerPrincipal,
          },
          yield* Ref.get(asked),
        )
        if (answer.commandId !== null) yield* Ref.set(asked, answer.commandId)
        yield* Ref.set(
          handedOff,
          Option.exists(
            answer.decided,
            (decided) => decided.kind === "handed_off",
          ),
        )
      }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError((cause) =>
          failure(
            cause.code === "seat_changed"
              ? "handoff_pending"
              : refusal.code === "recovery_not_safe"
                ? "recovery_not_safe"
                : "seat_unavailable",
            `${cause.message} ${refusal.message}`,
            cause,
          ),
        ),
      )
      yield* retryOnAdmission({
        database,
        attempt: Effect.gen(function* () {
          if (!(yield* Ref.get(handedOff))) yield* ask
          return yield* take.pipe(
            Effect.mapError((cause) =>
              failure(
                "handoff_pending",
                "The requested Folder head hand-off has not reached this computer yet.",
                cause,
              ),
            ),
          )
        }),
        while: (cause) => cause.code === "handoff_pending",
        wakes: (admitted) =>
          admitted.scopeKind !== "space" ||
          admitted.scopeIdentityId === seat.spaceId,
        within: HAND_OVER_ARRIVES_WITHIN,
      }).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning(
            "A requested Folder head hand-off could not be taken.",
            {
              spaceId: seat.spaceId,
              folderId: seat.folderId,
              cause,
            },
          ),
        ),
      )
      return null
    })

  const folderOf = (spaceId: string) =>
    folders
      .spaceFolder(Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId))
      .pipe(
        Effect.mapError(storage("The Space folder could not be read.")),
        Effect.flatMap((folderPath) =>
          folderPath === null
            ? Effect.fail(
                failure("rules_missing", `Space ${spaceId} has no folder.`),
              )
            : Effect.succeed(folderPath),
        ),
      )

  const decodedRules = (text: string) =>
    decodeSpaceRules(text).pipe(
      Effect.mapError((cause) =>
        failure(
          "rules_invalid",
          `The proposed ${SPACE_RULES_PATH} is not valid: ${String(cause)}`,
          cause,
        ),
      ),
    )

  const attachedPlaces = (rules: SpaceRules) =>
    new Set(
      (rules.places?.attached ?? []).map((attachment) => attachment.placeId),
    )

  const placesOffered = (
    rules: SpaceRules,
    given: ReadonlyArray<OfferedPlaceDeclaration> | undefined,
  ) =>
    given !== undefined || attachedPlaces(rules).size === 0
      ? Effect.succeed(given ?? [])
      : offeredPlaceReports(places).pipe(
          Effect.map((reports) =>
            reports.map(({ declared, confinement }) => ({
              placeId: declared.placeId,
              folders: declared.folders,
              confinement,
            })),
          ),
        )

  const refuseAttachedOwn = (
    rules: SpaceRules,
    offered: ReadonlyArray<OfferedPlaceDeclaration>,
  ) => {
    const attached = attachedPlaces(rules)
    const own = offered.find(
      (declared) => runsAsItsOwner(declared) && attached.has(declared.placeId),
    )
    return own === undefined
      ? Effect.void
      : Effect.fail(
          failure(
            "rules_invalid",
            `The ${own.placeId} place runs as the person it belongs to; only that person attaches it, with their own entry, and ${SPACE_RULES_PATH} never attaches it.`,
          ),
        )
  }

  const refuseUndeclaredFolders = (
    spaceId: string,
    rules: SpaceRules,
    offered: ReadonlyArray<OfferedPlaceDeclaration>,
  ) =>
    Effect.gen(function* () {
      const undeclared = (rules.places?.attached ?? []).flatMap(
        (attachment) => {
          const mode = attachment.folders
          if (mode === undefined) return []
          const messages = offered
            .filter((candidate) => candidate.placeId === attachment.placeId)
            .map((candidate) =>
              placeFolderModeRefusal({
                placeId: attachment.placeId,
                folders: candidate.folders,
                mode,
              }),
            )
          const first = messages[0]
          return first !== undefined &&
            messages.every((message) => message !== undefined)
            ? [{ attachment, message: first }]
            : []
        },
      )
      if (undeclared.length === 0) return yield* Effect.void
      const stored = yield* current(spaceId).pipe(
        Effect.map((view) => view.file.places?.attached ?? []),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed([]),
        ),
      )
      const newlySet = undeclared.find(
        ({ attachment }) =>
          !stored.some(
            (kept) =>
              kept.placeId === attachment.placeId &&
              kept.computer === attachment.computer &&
              kept.folders === attachment.folders,
          ),
      )
      if (newlySet !== undefined)
        return yield* Effect.fail(failure("rules_invalid", newlySet.message))
      return yield* Effect.void
    })

  const proposedRules = (
    spaceId: string,
    text: string,
    given: ReadonlyArray<OfferedPlaceDeclaration> | undefined,
  ) =>
    Effect.gen(function* () {
      const rules = yield* decodedRules(text)
      const offered = yield* placesOffered(rules, given)
      yield* refuseAttachedOwn(rules, offered)
      yield* refuseUndeclaredFolders(spaceId, rules, offered)
      return offered
    })

  const holdSeat: SpaceRulesWriterApi["holdSeat"] = (input) =>
    Effect.gen(function* () {
      const found = yield* space(input.spaceId)
      const folderPath = yield* folderOf(input.spaceId)
      yield* proposedRules(input.spaceId, input.text, input.offeredPlaces)
      yield* holdFolderHead(
        {
          spaceId: input.spaceId,
          ownerPrincipal: found.owner,
          folderId: folderPath.folderId,
        },
        null,
        false,
      )
    })

  const permissionReaders = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      | SqliteGatewayDatabase
      | ContextIdentityPersistenceRepository
      | LocalComputerIdentity
      | PlaceRegistry
      | OuterComputerPairingRepository
    >,
  ) =>
    effect.pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.provideService(OuterComputerPairingRepository, pairings),
      Effect.provideService(ContextIdentityPersistenceRepository, identities),
      Effect.provideService(LocalComputerIdentity, localComputer),
      Effect.provideService(PlaceRegistry, places),
      Effect.mapError(
        storage("The owners of the Space's places could not be read."),
      ),
    )

  const mayChange = (
    found: { readonly owner: OwnerPrincipalRef },
    input: SpaceRulesChange,
    baseVersionId: string | null,
  ) =>
    Effect.gen(function* () {
      if (yield* mayChangeDirectly(found.owner, input.author, input.spaceId))
        return yield* Effect.void
      if (input.author.kind === "person") {
        const person = {
          kind: "context_identity" as const,
          contextIdentityId: input.author.contextIdentityId,
        }
        const rules = yield* decodedRules(input.text)
        if (
          yield* permissionReaders(
            changesOnlyOwnPlaces({
              spaceId: input.spaceId,
              rules,
              person,
              files: [
                ...(input.files ?? []),
                ...(input.instructions === undefined
                  ? []
                  : [{ path: SPACE_INSTRUCTIONS_PATH }]),
              ],
              baseVersionId,
            }),
          )
        )
          return yield* Effect.void
        const foreign = foreignWidenings({
          widened: yield* permissionReaders(
            spacePermissionWidenings({
              spaceId: input.spaceId,
              rules,
              baseVersionId,
            }),
          ),
          actor: person,
        })
        if (foreign.length > 0)
          return yield* Effect.fail(
            failure("place_owner_required", foreignWideningMessage(foreign)),
          )
      }
      return yield* Effect.fail(
        failure(
          "not_authorized",
          "Only the Space owner or a current collective admin changes its rules directly; a member changes only the permissions of their own places.",
        ),
      )
    })

  const actingPerson = (author: SpaceRulesAuthor, owner: OwnerPrincipalRef) =>
    Effect.gen(function* () {
      switch (author.kind) {
        case "person":
          return {
            kind: "context_identity" as const,
            contextIdentityId: author.contextIdentityId,
          }
        case "reviewer":
          return personRef(author.contextIdentityId)
        case "system":
          return owner.kind === "context_identity" ? owner : null
      }
      return author satisfies never
    })

  const refuseForeignWidening = (input: {
    readonly spaceId: string
    readonly owner: OwnerPrincipalRef
    readonly author: SpaceRulesAuthor
    readonly baseVersionId: string
    readonly text: string
  }) =>
    Effect.gen(function* () {
      const rules = yield* decodedRules(input.text)
      const actor = yield* actingPerson(input.author, input.owner)
      const computers = yield* permissionReaders(
        refusedComputerPorts({
          spaceId: input.spaceId,
          rules,
          baseVersionId: input.baseVersionId,
          actor,
        }),
      )
      const gatewayPort = computers.gateway[0]
      if (gatewayPort !== undefined)
        return yield* Effect.fail(
          failure("rules_invalid", gatewayPortRefusal(gatewayPort)),
        )
      const clash = computers.clashing[0]
      if (clash !== undefined)
        return yield* Effect.fail(
          failure(
            "rules_invalid",
            `${clash.name} is the name of your computer ${clash.computer}, so ${clash.name}.outer already reaches that computer; choose another service name.`,
          ),
        )
      if (computers.foreign.length > 0)
        return yield* Effect.fail(
          failure(
            "place_owner_required",
            foreignComputerPortsMessage(computers.foreign),
          ),
        )
      const widened = yield* permissionReaders(
        spacePermissionWidenings({
          spaceId: input.spaceId,
          rules,
          baseVersionId: input.baseVersionId,
        }),
      )
      if (widened.length === 0) return yield* Effect.void
      const foreign = foreignWidenings({ widened, actor })
      if (foreign.length > 0)
        return yield* Effect.fail(
          failure("place_owner_required", foreignWideningMessage(foreign)),
        )
      return yield* Effect.void
    })

  const managedRulesInput = <
    Input extends { readonly spaceId: string; readonly text: string },
  >(
    input: Input,
  ) =>
    Effect.gen(function* () {
      const { policy } = yield* managedPolicies.forSpaceId(input.spaceId)
      if (policy === null) return input
      const rules = yield* decodedRules(input.text)
      const before = yield* readSpaceRulesView({
        database,
        spaceId: input.spaceId,
        versionId: null,
        mainVersionId: undefined,
      }).pipe(
        Effect.map((held): SpaceRules | null => held.file),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed(null),
        ),
      )
      const refusal = managedRulesRefusal({ policy, before, after: rules })
      if (refusal !== undefined)
        return yield* Effect.fail(failure("managed_policy", refusal))
      const kept =
        before === null
          ? null
          : withStoredManagedValues({
              file: "space.json",
              value: rules,
              before,
              policy,
            })
      return kept === null
        ? input
        : {
            ...input,
            text: spaceRulesText(
              yield* decodeManagedRules(kept.tree).pipe(
                Effect.mapError((cause) =>
                  failure("rules_invalid", cause.message),
                ),
              ),
            ),
          }
    })

  const prepare: SpaceRulesWriterApi["prepare"] = (asked) =>
    Effect.gen(function* () {
      const found = yield* space(asked.spaceId)
      const input = yield* managedRulesInput(asked)
      yield* mayChange(found, input, null)
      const offeredPlaces = yield* proposedRules(
        input.spaceId,
        input.text,
        input.offeredPlaces,
      )
      const folderPath = yield* folderOf(input.spaceId)
      const forwarded = yield* holdFolderHead(
        {
          spaceId: input.spaceId,
          ownerPrincipal: found.owner,
          folderId: folderPath.folderId,
        },
        input,
        input.seatHereOnly === true,
      )
      if (forwarded !== null) return forwarded
      const current = yield* folders
        .head(found.owner, folderPath.folderId)
        .pipe(Effect.mapError(storage("The Space folder head is unreadable.")))
      if (
        input.expectedVersionId !== undefined &&
        current.ref.versionId !== input.expectedVersionId
      )
        return yield* Effect.fail(
          failure(
            "base_changed",
            `The Space folder moved from version ${input.expectedVersionId}, which this change was prepared against, to ${current.ref.versionId}.`,
          ),
        )
      const address = manifestAddressOf(current)
      if (Option.isSome(address))
        yield* runtime
          .ensureManifestContent({
            spaceId: input.spaceId,
            folderId: folderPath.folderId,
            manifestAddress: address.value,
            preferPairId: null,
          })
          .pipe(
            Effect.mapError(
              storage(
                "The Space folder's current content could not be brought to this computer.",
              ),
            ),
          )
      const files = spaceRulesFiles(input)
      return new SpaceRulesPrepared({
        change: { ...input, offeredPlaces },
        folderVersionId: current.ref.versionId,
        files,
        root:
          input.staged?.folderVersionId === current.ref.versionId &&
          JSON.stringify(input.staged.files) === JSON.stringify(files)
            ? input.staged.root
            : yield* runtime
                .stageSpaceFolderFiles({
                  folderId: folderPath.folderId,
                  base: current.ref.providerRef,
                  files,
                })
                .pipe(
                  Effect.mapError((cause) =>
                    failure(
                      "storage_failed",
                      "The rules change could not be written to the Space folder.",
                      cause,
                    ),
                  ),
                ),
      })
    })

  const writingContent = <A, E, R>(
    write: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | SpaceRulesError, R> =>
    runtime
      .writingContent(write)
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? failure(
                "storage_failed",
                "The Space folder's content could not be written yet.",
                cause,
              )
            : cause,
        ),
      )

  const change: SpaceRulesWriterApi["change"] = (input) =>
    writingContent(
      Effect.gen(function* () {
        const prepared = yield* prepare(input)
        if (prepared instanceof SpaceRulesForwardPending)
          return yield* Effect.fail(
            failure(
              "handoff_pending",
              prepared.versionId === null
                ? `The rules change is queued for computer ${prepared.holder}, which holds this Space's rules, and commits there when it answers.`
                : `Computer ${prepared.holder}, which holds this Space's rules, committed the change as version ${prepared.versionId}; it reaches this computer on the next sync.`,
            ),
          )
        if (prepared instanceof SpaceRulesPrepared)
          return yield* commitPrepared(prepared)
        return prepared
      }),
    )

  const commitPrepared: SpaceRulesWriterApi["commitPrepared"] = (prepared) =>
    Effect.gen(function* () {
      const input = prepared.change
      const found = yield* space(input.spaceId)
      const revision = yield* headRevision(input.spaceId)
      if (
        (input.base !== undefined && input.base.digest !== revision.digest) ||
        revision.versionId !== prepared.folderVersionId
      )
        return yield* Effect.fail(
          failure(
            "base_changed",
            `The rules of Space ${found.slug} changed while this change was prepared.`,
          ),
        )
      yield* mayChange(found, input, prepared.folderVersionId)
      yield* proposedRules(input.spaceId, input.text, input.offeredPlaces)
      yield* refuseForeignWidening({
        spaceId: input.spaceId,
        owner: found.owner,
        author: input.author,
        baseVersionId: prepared.folderVersionId,
        text: input.text,
      })
      const folderPath = yield* folderOf(input.spaceId)
      yield* holdFolderHead(
        {
          spaceId: input.spaceId,
          ownerPrincipal: found.owner,
          folderId: folderPath.folderId,
        },
        null,
        input.seatHereOnly === true,
      )
      return yield* withSqliteTransaction(
        Effect.gen(function* () {
          const before = yield* headRevision(input.spaceId)
          if (input.base !== undefined && input.base.digest !== before.digest)
            return yield* Effect.fail(
              failure(
                "base_changed",
                `The rules of Space ${found.slug} changed after this change was proposed.`,
              ),
            )
          const head = yield* folders
            .head(found.owner, folderPath.folderId)
            .pipe(
              Effect.mapError(storage("The Space folder head is unreadable.")),
            )
          if (
            head.ref.versionId !== before.versionId ||
            head.ref.versionId !== prepared.folderVersionId
          )
            return yield* Effect.fail(
              failure(
                "base_changed",
                `The folder of Space ${found.slug} moved while this change was prepared.`,
              ),
            )
          if (Option.getOrNull(manifestAddressOf(head)) === prepared.root)
            return yield* at_({
              spaceId: input.spaceId,
              versionId: head.ref.versionId,
            })
          const operationId =
            input.operationId ??
            `space-rules:${yield* durableIdentityDigest(
              "outer.space-rules-change.v1",
              [
                input.spaceId,
                before.versionId,
                input.text,
                input.instructions === undefined
                  ? ""
                  : `instructions:${input.instructions ?? ""}`,
                ...(input.files ?? []).flatMap((file) => [
                  file.path,
                  file.content ?? "",
                ]),
              ],
            ).pipe(
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.mapError(
                storage("The rules change could not be identified."),
              ),
            )}`
          const at = new Date(yield* Clock.currentTimeMillis).toISOString()
          const committed = yield* runtime
            .commitStagedSpaceFolderFiles({
              folder: folderPath,
              head,
              root: prepared.root,
              files: prepared.files,
              operationId,
              taskId:
                input.taskId ??
                (input.author.kind === "reviewer" ? input.author.taskId : null),
              author: journalAuthor(input.author, found.owner),
              at,
            })
            .pipe(
              Effect.mapError((cause) =>
                cause.code === "folder_head_conflict"
                  ? failure(
                      "base_changed",
                      `The folder of Space ${found.slug} moved while this change committed.`,
                      cause,
                    )
                  : failure(
                      "storage_failed",
                      "The rules change could not be committed to the Space folder.",
                      cause,
                    ),
              ),
            )
          return yield* at_({
            spaceId: input.spaceId,
            versionId: committed.ref.versionId,
          })
        }),
        database,
      ).pipe(Effect.tap(() => wakeWaitingAttempts(["owner"])))
    })

  const at_ = (input: {
    readonly spaceId: string
    readonly versionId: string
  }) =>
    view({
      spaceId: input.spaceId,
      versionId: input.versionId,
      mainVersionId: undefined,
    })

  return {
    store: SpaceRulesStore.of({
      managedPolicies,
      current,
      at,
      forTask: (input) => {
        const pin = taskRulesPin({
          rules: input.pin,
          standing: input.standing,
        })
        return pin === undefined
          ? current(input.spaceId)
          : at({ spaceId: input.spaceId, pin })
      },
    }),
    writer: SpaceRulesWriter.of({
      change,
      holdSeat,
      managedPlaceDenial: (spaceId) =>
        managedPolicies
          .forSpaceId(spaceId)
          .pipe(Effect.map(({ policy }) => managedPlaceDenialOf(policy))),
      offeredPlaces: (rules) => placesOffered(rules, undefined),
      prepare,
      writing: writingContent,
      commitPrepared,
    }),
  }
})

export function taskRulesPin(task: {
  readonly rules?: SpaceRulesPin | undefined
  readonly standing?: boolean | undefined
}): SpaceRulesPin | undefined {
  return task.standing === true ? undefined : task.rules
}

export const spaceRulesStoreLayer = Layer.effectContext(
  makeSpaceRulesStore.pipe(
    Effect.map(({ store, writer }) =>
      Context.make(SpaceRulesStore, store).pipe(
        Context.add(SpaceRulesWriter, writer),
      ),
    ),
  ),
)

export function spaceRulesForSpace(spaceId: string) {
  return Effect.gen(function* () {
    return yield* (yield* SpaceRulesStore).current(spaceId).pipe(
      Effect.map((view): SpaceRulesView | null => view),
      Effect.catchIf(
        (cause) => cause.code === "rules_missing",
        () => Effect.succeed(null),
      ),
    )
  })
}

export function listSpaceRules(spaces: ReadonlyArray<{ readonly id: string }>) {
  return Effect.gen(function* () {
    const store = yield* SpaceRulesStore
    return (yield* Effect.forEach(spaces, (space) =>
      store.current(space.id).pipe(
        Effect.map((view) => [view]),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed([]),
        ),
      ),
    )).flat()
  })
}

export function currentSpaceRulesPin(store: SpaceRulesApi, spaceId: string) {
  return store.current(spaceId).pipe(
    Effect.map((view): SpaceRulesPin | undefined => view.pin),
    Effect.catchIf(
      (cause) => cause.code === "rules_missing",
      () => Effect.succeed(undefined),
    ),
  )
}

export function spaceRulesForTask(task: {
  readonly spaceRef: { readonly spaceId: string }
  readonly rules?: SpaceRulesPin | undefined
  readonly standing?: boolean | undefined
}) {
  return SpaceRulesStore.use((store) =>
    store.forTask({
      spaceId: task.spaceRef.spaceId,
      pin: task.rules,
      standing: task.standing === true,
    }),
  ).pipe(
    Effect.map((view): SpaceRulesView | null => view),
    Effect.catchIf(
      (cause) => cause.code === "rules_missing",
      () => Effect.succeed(null),
    ),
  )
}
