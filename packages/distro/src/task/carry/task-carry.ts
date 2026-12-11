import {
  LEAD_WRITE_SCHEMA,
  LeadFeedEntrySchema,
  LeadTaskHolderSchema,
  leadOwnerId,
  leadTaskHolderKey,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  leadTaskCarryKey,
  TASK_CARRY_MANIFEST_SCHEMA,
  TASK_CARRY_PIECE_BYTES,
  TASK_CARRY_PIECES_SCHEMA,
  TASK_CARRY_SCHEMA,
  TASK_CARRY_SESSION_FOLDER,
  type TaskCarry,
  type TaskCarryManifest,
  TaskCarryManifestSchema,
  type TaskCarryPiece,
  TaskCarrySchema,
  type TaskCarryStayed,
} from "@outer/gate/contracts/task-carry"
import type { TaskCopyCarried } from "@outer/gate/contracts/harness-session-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  executionAttempts,
  executionInputs,
} from "#outer/execution-core/schema"
import { TaskPlaces } from "#outer/execution-host/task-places-service"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import {
  carryFileOf,
  readJson,
  writeAtomically,
} from "#outer/fleet/carry-files"
import {
  folderNamesOf,
  keepCarryPendingNote,
  keepStayedNote,
} from "#outer/fleet/carry-left-behind"
import { platform } from "#outer/fleet/harness-carry-platform"
import {
  carryBlobsFolderOf,
  heldSessionIsNewer,
  keepCarriedBusy,
  keepCarriedHere,
  sessionFolderHere,
  sessionForCarry,
  sessionsText,
  storedValueRows,
} from "#outer/fleet/harness-session-carry"
import {
  branchesToCarry,
  forgetCarriedCopies,
} from "#outer/fleet/task-branch-carry"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadContent } from "#outer/lead/lead-content"
import { LeadContentChannels } from "#outer/lead/lead-content-channels"
import { outerLeadFeed, outerLeadObjects } from "#outer/lead/lead-schema"
import {
  outerRecords,
  recordEntryValuePath,
  recordJsonValue,
} from "#outer/lead/records-schema"
import { TaskHolders } from "#outer/lead/task-holders"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { taskAttemptedKind } from "#outer/task/persistence/task-stream"
import {
  CarryContentError,
  CarryOutOfTime,
  getCarryBytes,
  inTime,
  putCarryBytes,
  storeHostedCarryBytes,
} from "#outer/task/carry/carry-content"
import {
  heldInFolderStore,
  importCarriedFile,
  putCopiesToCarry,
} from "#outer/task/carry/carry-copies"
import {
  associatedOf,
  carryAddressOf,
  newCarryKey,
  openCarryKey,
  openPiece,
  ownersComputerKeys,
  ownersComputers,
  type PieceKeys,
  pieceKeysOf,
  plainDigestOf,
  sealCarryKey,
  sealPiece,
  sealPieceFor,
  sealedPieceSize,
} from "#outer/task/carry/carry-seal"
import {
  digestOfPieces,
  pieceRanges,
  piecesOfBytes,
  streamPieces,
} from "#outer/task/carry/carry-stream"
import {
  makeCarryUpkeep,
  UNNAMED_CARRY_KEPT_MS,
} from "#outer/task/carry/carry-upkeep"

const TAKEN_FILE = "carry-taken.json"
const STATE_FILE = "carry-state.json"
const KEY_FILE = "task-key.json"
const TAKE_UP_WITHIN_MS = 120_000
const WRITE_RESERVE_MS = 150
const READ_BYTES_PER_MS = 100_000
const REMOTE_PUT_BYTES_PER_MS = 20_000
const LOCAL_PUT_BYTES_PER_MS = 150_000
const REMEMBERED_TASKS = 4096
const RECENT_PUTS_MS = 30 * 60_000
const HOLDER_HISTORY = 16
const MISSED_WRITE_WITHIN_MS = 2_000
const MISSED_RESERVE_MS = 400
const SYNCS_BEFORE_CARRY_MS = 20_000
const BUSY_PLACES_MAX = 256
const REST_TRIES_BEFORE_RELEASE = 5
const REST_GIVE_UP_AFTER_MS = 10 * 60_000
const REST_GIVE_UP_LONGEST_MS = 45 * 60_000
const ENDED_PAIRING_KEPT_MS = 3 * 24 * 60 * 60_000
const TRIES_FILE = "carry-tries.json"
const MISSED_AWAY_WHY =
  "it could not be left at the lead before that computer went away"
const MISSED_REST_WHY =
  "it did not reach the lead in any of the tries that computer made while the Task rested there, so it released the Task without it"

const PieceStateSchema = Schema.Struct({
  address: Schema.String,
  digest: Schema.String,
  size: Schema.Number,
})
const PiecedStateSchema = Schema.Struct({
  size: Schema.Number,
  digest: Schema.String,
  pieces: Schema.Array(PieceStateSchema),
})
const StateSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    key: Schema.String,
    manifestDigest: Schema.String,
    storedAt: Schema.optional(Schema.String),
    contentDigest: Schema.optional(Schema.String),
    recipients: Schema.Array(Schema.String),
    recipientKeys: Schema.optional(
      Schema.Array(
        Schema.Struct({ computer: Schema.String, key: Schema.String }),
      ),
    ),
    files: Schema.Record(
      Schema.String,
      Schema.Struct({
        ...PiecedStateSchema.fields,
        source: Schema.NullOr(
          Schema.Struct({ size: Schema.Number, mtimeMs: Schema.Number }),
        ),
      }),
    ),
    values: Schema.Record(Schema.String, PiecedStateSchema),
    entries: Schema.Record(Schema.String, PiecedStateSchema),
  }),
)
type CarryState = typeof StateSchema.Type

const contentDigestOf = (manifest: TaskCarryManifest) =>
  plainDigestOf(textBytes(canonicalJson({ ...manifest, busy: null })))
type Pieced = typeof PiecedStateSchema.Type
type FileState = CarryState["files"][string]

const TakenSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.NullOr(Schema.String),
    told: Schema.NullOr(Schema.String),
  }),
)
const KeySchema = Schema.fromJsonString(Schema.Struct({ key: Schema.String }))
const TriesSchema = Schema.fromJsonString(
  Schema.Struct({
    claim: Schema.String,
    count: Schema.Number,
    firstAt: Schema.NullOr(Schema.Number),
    progressAt: Schema.NullOr(Schema.Number),
    gaveUp: Schema.Boolean,
  }),
)
const decodeCarry = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskCarrySchema),
)
const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TaskCarryManifestSchema),
)
const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadFeedEntrySchema),
)
const decodeHolder = Schema.decodeUnknownOption(LeadTaskHolderSchema)

export class CarryTakeUpError extends Data.TaggedError("CarryTakeUpError")<{
  readonly message: string
}> {}

type CarryReport =
  | { readonly kind: "nothing" }
  | {
      readonly kind: "carried"
      readonly bytes: number
      readonly ms: number
      readonly stayed: TaskCarryStayed
    }
  | {
      readonly kind: "failed"
      readonly why: string
      readonly final: boolean
      readonly turned?: true
    }

type TaskCarryApi = {
  readonly beforeRelease: (input: {
    readonly owner: LeadOwner
    readonly taskId: string
    readonly until: number
    readonly going: "rest" | "away"
    readonly keeps?: boolean
  }) => Effect.Effect<CarryReport>
  readonly takeUp: (taskId: string) => Effect.Effect<void>
}

export class TaskCarryService extends Context.Service<
  TaskCarryService,
  TaskCarryApi
>()("@outer/distro/TaskCarry") {}

type StayedSoFar = Types.Mutable<TaskCarryStayed>

type SeenManifest = { manifest: TaskCarryManifest | null }

type Stamped =
  | { readonly kind: "stamped"; readonly version: string | null }
  | { readonly kind: "missing" }
  | { readonly kind: "failed" }

type PriorHolder = {
  readonly version: string
  readonly computer: string
  readonly released: boolean
}

const personOf = (owner: LeadOwner) =>
  owner.kind === "context_identity" ? owner.contextIdentityId : null

const outOfTime = (cause: Cause.Cause<unknown>) =>
  Cause.squash(cause) instanceof CarryOutOfTime

const whyOf = (cause: Cause.Cause<unknown>) => {
  const failure = Cause.squash(cause)
  if (failure instanceof CarryOutOfTime)
    return "it would not reach the lead in the time the release had"
  return failure instanceof Error ? failure.message : String(failure)
}

const passing = (cause: Cause.Cause<unknown>) => {
  const failure = Cause.squash(cause)
  return (
    failure instanceof CarryContentError || failure instanceof CarryOutOfTime
  )
}

const remember = <V>(map: Map<string, V>, key: string, value: V) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > REMEMBERED_TASKS) {
    const oldest = map.keys().next()
    if (oldest.done !== true) map.delete(oldest.value)
  }
}

const textBytes = (text: string) => new TextEncoder().encode(text)
const recipientKeysOf = (
  recipients: ReadonlyArray<{
    readonly computer: string
    readonly key: string
  }>,
) =>
  recipients
    .map((recipient) => ({
      computer: recipient.computer,
      key: plainDigestOf(textBytes(recipient.key)),
    }))
    .toSorted((left, right) => left.computer.localeCompare(right.computer))

const piecedOf = (part: Pieced): Pieced => ({
  size: part.size,
  digest: part.digest,
  pieces: part.pieces,
})

const statedPieces = (state: CarryState) => [
  ...Object.values(state.files),
  ...Object.values(state.values),
  ...Object.values(state.entries),
]

export const taskCarryLayer = Layer.effect(
  TaskCarryService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const signer = yield* LeadSigner
    const holders = yield* TaskHolders
    const identity = yield* LocalComputerIdentity
    const pairings = yield* OuterComputerPairingRepository
    const connections = yield* LeadConnections
    const context = yield* Effect.context<
      | Effect.Services<ReturnType<typeof ownersComputerKeys>>
      | Effect.Services<ReturnType<typeof ownersComputers>>
      | LeadClients
      | LeadContentChannels
      | SqliteGatewayDatabase
    >()
    const clients = yield* LeadClients
    const leadStorage = (owner: LeadOwner) =>
      clients
        .of(owner)
        .lead.pipe(
          Effect.map((lead) => (lead === null ? undefined : `lead:${lead}`)),
        )
    const stillStoredAt = (owner: LeadOwner, storedAt: string) =>
      storedAt.startsWith("lead:")
        ? leadStorage(owner).pipe(Effect.map((current) => current === storedAt))
        : Effect.succeed(true)
    const contentHere = yield* Effect.serviceOption(LeadContent)
    const upkeep = Option.map(contentHere, (content) =>
      makeCarryUpkeep({ database, content, connections }),
    )
    const upkeepScope = yield* Effect.scope
    const letGoReplaced = (owner: LeadOwner, taskId: string) =>
      Option.isNone(upkeep)
        ? Effect.void
        : upkeep.value
            .upkeepOf(leadOwnerId(owner), Option.some(taskId))
            .pipe(Effect.ignore, Effect.forkIn(upkeepScope), Effect.asVoid)
    const owners = new Map<string, LeadOwner>()
    const spaces = new Map<string, string>()
    const checked = new Map<string, string>()
    const putRates = new Map<string, number>()
    const carrying = new Map<string, number>()
    const recentPuts = new Map<
      string,
      {
        readonly at: number
        readonly storedAt: string
        readonly key: string
        readonly addresses: Map<
          string,
          { readonly address: string; readonly at: number }
        >
      }
    >()
    const here = identity
      .current()
      .pipe(Effect.map((found) => found.computerId))
    const ownerOfTask = (taskId: string) =>
      Effect.gen(function* () {
        const known = owners.get(taskId)
        if (known !== undefined) return Option.some(known)
        const place = yield* readTaskSpaceId({ taskId })
        if (place === undefined) return Option.none<LeadOwner>()
        const space = yield* readSpaceIdentity(database, place.spaceId)
        if (space === undefined) return Option.none<LeadOwner>()
        const owner: LeadOwner = spaceOwnerPrincipalOf(space)
        remember(owners, taskId, owner)
        remember(spaces, taskId, place.spaceId)
        return Option.some(owner)
      }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    const spaceOfTask = (taskId: string) =>
      Effect.gen(function* () {
        const known = spaces.get(taskId)
        if (known !== undefined) return Option.some(known)
        const place = yield* readTaskSpaceId({ taskId })
        if (place === undefined) return Option.none<string>()
        remember(spaces, taskId, place.spaceId)
        return Option.some(place.spaceId)
      }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    const carryRow = (owner: LeadOwner, taskId: string) =>
      database.db
        .select({
          valueJson: outerLeadObjects.valueJson,
          version: outerLeadObjects.version,
          revision: outerLeadObjects.revision,
        })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, leadOwnerId(owner)),
            eq(outerLeadObjects.key, leadTaskCarryKey(taskId)),
          ),
        )
        .get()
    const priorHolders = (
      owner: LeadOwner,
      taskId: string,
      mine: string | null,
    ) =>
      Effect.gen(function* () {
        const rows = yield* database.db
          .select({ entryJson: outerLeadFeed.entryJson })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, leadOwnerId(owner)),
              eq(outerLeadFeed.objectKey, leadTaskHolderKey(taskId)),
            ),
          )
          .orderBy(desc(outerLeadFeed.revision))
          .limit(HOLDER_HISTORY)
          .all()
        const priors: Array<PriorHolder> = []
        let passed = mine === null
        let released = false
        for (const row of rows) {
          const entry = decodeEntry(row.entryJson)
          if (Option.isNone(entry) || entry.value.item.kind !== "write")
            continue
          const write = entry.value.item.write
          if (!passed) {
            passed = write.id === mine
            continue
          }
          const holder = decodeHolder(write.body.value)
          if (Option.isNone(holder)) {
            released = true
            continue
          }
          priors.push({
            version: write.id,
            computer: holder.value.computer,
            released,
          })
          released = false
        }
        return priors
      })
    const ranUnder = (input: {
      readonly taskId: string
      readonly claim: string
      readonly after: number | null
    }) =>
      Effect.gen(function* () {
        const spaceId = yield* spaceOfTask(input.taskId)
        if (Option.isNone(spaceId)) return true
        const attemptId = recordJsonValue(
          outerRecords.recordJson,
          recordEntryValuePath("$.attemptId"),
        )
        const started = yield* database.db
          .select({ attemptId })
          .from(outerRecords)
          .leftJoin(
            executionAttempts,
            eq(executionAttempts.attemptId, attemptId),
          )
          .where(
            and(
              eq(outerRecords.scopeKind, "space"),
              eq(outerRecords.scopeIdentityId, spaceId.value),
              eq(outerRecords.recordFamily, taskAttemptedKind.group),
              eq(outerRecords.recordRef, input.taskId),
              inArray(outerRecords.recordSchemaVersion, [
                ...taskAttemptedKind.recordSchemaVersions,
              ]),
              eq(outerRecords.claim, input.claim),
              ne(outerRecords.state, "set_aside"),
              input.after === null
                ? undefined
                : or(
                    isNull(outerRecords.revision),
                    gt(outerRecords.revision, input.after),
                  ),
              eq(sql`typeof(${attemptId})`, "text"),
              or(
                isNull(executionAttempts.outcome),
                ne(executionAttempts.outcome, "could-not-start"),
              ),
            ),
          )
          .limit(1)
          .all()
        return started.length > 0
      })
    const priorThatRan = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly claim: string
      readonly carry: Option.Option<TaskCarry>
    }) =>
      Effect.gen(function* () {
        for (const prior of yield* priorHolders(
          input.owner,
          input.taskId,
          input.claim,
        )) {
          const left = Option.isSome(
            Option.filter(
              input.carry,
              (carry) =>
                carry.claim === prior.version ||
                carry.missed?.claim === prior.version,
            ),
          )
          if (
            left ||
            (yield* ranUnder({
              taskId: input.taskId,
              claim: prior.version,
              after: null,
            }))
          )
            return Option.some(prior)
        }
        return Option.none<PriorHolder>()
      })
    const olderOf = (input: {
      readonly taskId: string
      readonly carry: Option.Option<TaskCarry>
      readonly carryRevision: number | null
      readonly prior: Option.Option<PriorHolder>
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(input.prior))
          return Option.none<{
            readonly computer: string
            readonly why: string
          }>()
        const prior = input.prior.value
        const missed = Option.flatMap(input.carry, (carry) =>
          Option.fromNullishOr(carry.missed),
        )
        if (Option.isSome(missed) && missed.value.claim === prior.version)
          return Option.some({
            computer: missed.value.from,
            why: missed.value.why,
          })
        const covering = Option.isSome(
          Option.filter(
            input.carry,
            (carry) =>
              carry.claim === prior.version && carry.from === prior.computer,
          ),
        )
        const ran = yield* ranUnder({
          taskId: input.taskId,
          claim: prior.version,
          after: covering ? input.carryRevision : null,
        })
        if (!ran) return Option.none()
        return Option.some({
          computer: prior.computer,
          why: covering
            ? prior.released
              ? "that computer released the Task before what its last turn there did reached the lead"
              : "that computer went away before what its last turn there did reached the lead"
            : prior.released
              ? "that computer released the Task without leaving anything newer at the lead"
              : "that computer went away without releasing the Task",
        })
      })
    const takenOf = (taskId: string) =>
      Effect.gen(function* () {
        return Option.getOrElse(
          yield* readJson(yield* carryFileOf(taskId, TAKEN_FILE), TakenSchema),
          () => ({ version: null, told: null }),
        )
      })
    const keepTaken = (
      taskId: string,
      taken: { readonly version: string | null; readonly told: string | null },
    ) =>
      Effect.gen(function* () {
        yield* writeAtomically(
          yield* carryFileOf(taskId, TAKEN_FILE),
          JSON.stringify(taken),
        )
      })
    const keepTaskKey = (taskId: string, key: Uint8Array) =>
      Effect.gen(function* () {
        yield* writeAtomically(
          yield* carryFileOf(taskId, KEY_FILE),
          JSON.stringify({ key: Buffer.from(key).toString("base64url") }),
        )
      })
    const taskKeyOf = (taskId: string) =>
      Effect.gen(function* () {
        const kept = yield* readJson(
          yield* carryFileOf(taskId, KEY_FILE),
          KeySchema,
        )
        if (Option.isSome(kept))
          return Uint8Array.from(Buffer.from(kept.value.key, "base64url"))
        const fresh = yield* newCarryKey
        yield* keepTaskKey(taskId, fresh)
        return fresh
      })
    const stateOf = (taskId: string) =>
      Effect.gen(function* () {
        return yield* readJson(
          yield* carryFileOf(taskId, STATE_FILE),
          StateSchema,
        )
      })
    const forgetHeld = (taskId: string) =>
      Effect.gen(function* () {
        recentPuts.delete(taskId)
        yield* (yield* FileSystem.FileSystem).remove(
          yield* carryFileOf(taskId, STATE_FILE),
          { force: true },
        )
        yield* Effect.logInfo(
          "The lead does not hold everything this computer believed it held for a Task's carry, so its next carry puts again what it names.",
          { code: "task_carry_held_forgotten", taskId },
        )
      })
    const otherComputers = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const personId = personOf(owner)
        if (personId === null) return []
        const pairs = yield* pairings.listActivePairedComputers({ personId })
        return pairs.flatMap((pair) =>
          pair.status === "active" && pair.revokedAt === null
            ? [pair.peer.computerId]
            : [],
        )
      })
    const hasAnotherComputer = (owner: LeadOwner) =>
      otherComputers(owner).pipe(Effect.map((others) => others.length > 0))
    const hadAnotherComputer = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const personId = personOf(owner)
        if (personId === null) return false
        const now = yield* Clock.currentTimeMillis
        return (yield* pairings.listPairedComputers({ personId })).some(
          (pair) =>
            (pair.status === "active" && pair.revokedAt === null) ||
            Date.parse(pair.revokedAt ?? pair.updatedAt) +
              ENDED_PAIRING_KEPT_MS >
              now,
        )
      })
    const keepState = (taskId: string, state: CarryState) =>
      Effect.gen(function* () {
        yield* writeAtomically(
          yield* carryFileOf(taskId, STATE_FILE),
          JSON.stringify(state),
        )
      })
    const stampClaim = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly computer: string
      readonly claim: string
      readonly writeBy: number
      readonly asOf: number
      readonly current:
        | {
            readonly valueJson: string
            readonly version: string
            readonly revision: number
          }
        | undefined
      readonly names: Option.Option<{
        readonly manifest: NonNullable<TaskCarry["manifest"]>
        readonly pieces: NonNullable<TaskCarry["pieces"]>
        readonly keys: ReturnType<typeof sealCarryKey>
      }>
    }) =>
      Effect.gen(function* () {
        const standing =
          input.current === undefined
            ? Option.none<TaskCarry>()
            : decodeCarry(input.current.valueJson)
        if (
          Option.isSome(standing) &&
          standing.value.from === input.computer &&
          standing.value.claim === input.claim &&
          standing.value.missed === undefined &&
          (Option.isSome(input.names) || standing.value.manifest === null) &&
          !(yield* ranUnder({
            taskId: input.taskId,
            claim: input.claim,
            after: input.current?.revision ?? null,
          }))
        )
          return {
            kind: "stamped",
            version: input.current?.version ?? null,
          } satisfies Stamped
        const writtenAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const value: TaskCarry = {
          schema: TASK_CARRY_SCHEMA,
          from: input.computer,
          claim: input.claim,
          writtenAt: new Date(input.asOf).toISOString(),
          keys: Option.isSome(input.names) ? yield* input.names.value.keys : [],
          manifest: Option.match(input.names, {
            onNone: () => null,
            onSome: (names) => names.manifest,
          }),
          pieces: Option.match(input.names, {
            onNone: () => null,
            onSome: (names) => names.pieces,
          }),
        }
        const write = yield* signer.write({
          schema: LEAD_WRITE_SCHEMA,
          author: input.computer,
          owner: input.owner,
          key: leadTaskCarryKey(input.taskId),
          expected: input.current?.version ?? null,
          value,
          content: [value.manifest, value.pieces].flatMap((ref) =>
            ref === null ? [] : [ref.address],
          ),
          writtenAt,
        })
        const left = input.writeBy - (yield* Clock.currentTimeMillis)
        const answered = yield* clients
          .of(input.owner)
          .write({ write })
          .pipe(Effect.timeoutOption(Math.max(1, left)))
        if (Option.isNone(answered)) return { kind: "failed" } satisfies Stamped
        if (answered.value.outcome !== "written") {
          if (answered.value.reason !== "content_missing")
            return { kind: "failed" } satisfies Stamped
          yield* forgetHeld(input.taskId)
          return { kind: "missing" } satisfies Stamped
        }
        yield* Effect.logInfo(
          "Nothing a Task needs to go on changed under this computer's claim, so it left its claim on the carry the lead holds, which tells the Task's next holder it goes on from the newest state.",
          {
            code: "task_carry_claim_left",
            taskId: input.taskId,
            names: Option.isSome(input.names),
          },
        )
        return {
          kind: "stamped",
          version: answered.value.version,
        } satisfies Stamped
      }).pipe(Effect.orElseSucceed((): Stamped => ({ kind: "failed" })))
    const stampedReport = (
      input: { readonly going: "rest" | "away" },
      stamped: Stamped,
    ): CarryReport =>
      stamped.kind === "stamped"
        ? { kind: "nothing" }
        : stamped.kind === "missing"
          ? {
              kind: "failed",
              why: "the lead does not hold what the Task's carry names, so this computer puts it again",
              final: false,
            }
          : input.going === "away"
            ? { kind: "nothing" }
            : {
                kind: "failed",
                why: "the lead did not take this computer's claim on the Task's carry in the time the release had",
                final: false,
              }
    const tellMissed = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly computer: string
      readonly claim: string
      readonly until: number
      readonly why: string
    }) =>
      Effect.gen(function* () {
        const current = yield* carryRow(input.owner, input.taskId)
        const standing =
          current === undefined
            ? Option.none<TaskCarry>()
            : decodeCarry(current.valueJson)
        const writtenAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const missed = {
          from: input.computer,
          claim: input.claim,
          why: input.why,
        }
        const value: TaskCarry = Option.isSome(standing)
          ? { ...standing.value, missed }
          : {
              schema: TASK_CARRY_SCHEMA,
              from: input.computer,
              claim: input.claim,
              writtenAt,
              keys: [],
              manifest: null,
              pieces: null,
              missed,
            }
        const writeMissed = (marked: TaskCarry) =>
          Effect.gen(function* () {
            const write = yield* signer.write({
              schema: LEAD_WRITE_SCHEMA,
              author: input.computer,
              owner: input.owner,
              key: leadTaskCarryKey(input.taskId),
              expected: current?.version ?? null,
              value: marked,
              content: [marked.manifest, marked.pieces].flatMap((ref) =>
                ref === null ? [] : [ref.address],
              ),
              writtenAt,
            })
            return yield* clients.of(input.owner).write({ write })
          })
        let answer = yield* writeMissed(value)
        let named = value.manifest !== null || value.pieces !== null
        if (
          answer.outcome === "refused" &&
          answer.reason === "content_missing" &&
          named
        ) {
          named = false
          yield* forgetHeld(input.taskId)
          answer = yield* writeMissed({
            ...value,
            keys: [],
            manifest: null,
            pieces: null,
          })
        }
        yield* Effect.logInfo(
          "This computer could not leave what a Task needs to go on at the lead before going away, so it told the Task's next holder what stayed here.",
          {
            code: "task_carry_missed",
            taskId: input.taskId,
            written: answer.outcome === "written",
            names: named,
          },
        )
      }).pipe(
        (told) =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) =>
              told.pipe(Effect.timeoutOption(Math.max(0, input.until - now))),
            ),
          ),
        Effect.ignore,
      )
    const turnsOf = (taskId: string) =>
      Effect.gen(function* () {
        const latest = yield* database.db
          .select({
            number: executionAttempts.number,
            outcome: executionAttempts.outcome,
          })
          .from(executionAttempts)
          .where(eq(executionAttempts.taskId, taskId))
          .orderBy(desc(executionAttempts.number))
          .limit(1)
          .get()
        const queued = yield* database.db
          .select({ ref: executionInputs.ref })
          .from(executionInputs)
          .where(
            and(
              eq(executionInputs.taskId, taskId),
              eq(executionInputs.state, "queued"),
            ),
          )
          .limit(1)
          .all()
        return {
          latest: latest?.number ?? 0,
          live: latest !== undefined && latest.outcome === null,
          queued: queued.length > 0,
        }
      })
    const carryNow = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly until: number
      readonly going: "rest" | "away"
      readonly keeps?: boolean
      readonly computer: string
      readonly claim: string
      readonly lenient: boolean
      readonly progress: { put: number; lacking: boolean }
    }) =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { computer } = input
        const turnsBefore =
          input.going === "rest" ? yield* turnsOf(input.taskId) : undefined
        const anotherTurn = Effect.gen(function* () {
          if (turnsBefore === undefined) return false
          const turns = yield* turnsOf(input.taskId)
          return (
            turns.live || turns.queued || turns.latest !== turnsBefore.latest
          )
        })
        const startedAnother = {
          kind: "failed",
          why: "the Task started another turn while its carry was being put, so the carry it had would be older than that turn",
          final: false,
          turned: true,
        } satisfies CarryReport
        const session = yield* sessionForCarry({
          taskId: input.taskId,
          computerId: computer,
        })
        const values = yield* storedValueRows(input.taskId)
        const places = yield* Effect.serviceOption(TaskPlaces)
        if (Option.isSome(places)) {
          const settled = yield* places.value
            .syncsSettled(input.taskId)
            .pipe(
              Effect.timeoutOption(
                Math.max(
                  0,
                  Math.min(
                    SYNCS_BEFORE_CARRY_MS,
                    input.until - WRITE_RESERVE_MS - startedAt,
                  ),
                ),
              ),
            )
          if (Option.isNone(settled))
            yield* Effect.logWarning(
              "A Task's last changes in a place were still coming back when it was carried, so they may stay on this computer.",
              { code: "task_carry_place_syncs_pending", taskId: input.taskId },
            )
        }
        const checkedOut = Option.isNone(places)
          ? []
          : yield* places.value.checkedOutPlaces(input.taskId)
        const busyHere = Option.isNone(places)
          ? undefined
          : yield* places.value.busyPlaces(input.taskId)
        const busy: TaskCarryManifest["busy"] =
          busyHere === undefined
            ? null
            : busyHere.places.length > BUSY_PLACES_MAX
              ? {
                  places: [],
                  unknownOn: [
                    ...new Set([
                      ...busyHere.unknownOn,
                      ...busyHere.places.map((key) =>
                        key.slice(key.lastIndexOf("@") + 1),
                      ),
                    ]),
                  ].slice(0, BUSY_PLACES_MAX),
                }
              : {
                  places: [...busyHere.places].toSorted(),
                  unknownOn: [...busyHere.unknownOn]
                    .toSorted()
                    .slice(0, BUSY_PLACES_MAX),
                }
        const branches = yield* branchesToCarry({ taskId: input.taskId })
        if (
          session.kind === "none" &&
          Option.isSome(values) &&
          values.value.length === 0 &&
          checkedOut.length === 0 &&
          (busy === null ||
            (busy.places.length === 0 && busy.unknownOn.length === 0)) &&
          branches.carried.length === 0 &&
          branches.staying.length === 0
        )
          return stampedReport(
            input,
            yield* stampClaim({
              ...input,
              writeBy: input.until,
              asOf: startedAt,
              current: yield* carryRow(input.owner, input.taskId),
              names: Option.none(),
            }),
          )
        const ownerId = leadOwnerId(input.owner)
        const keepsFiles = yield* clients.of(input.owner).keepsFiles
        const putRate =
          putRates.get(ownerId) ??
          (!keepsFiles || (yield* clients.of(input.owner).inProcess)
            ? LOCAL_PUT_BYTES_PER_MS
            : REMOTE_PUT_BYTES_PER_MS)
        const carriedFor = yield* stateOf(input.taskId)
        const recipients = yield* ownersComputerKeys(personOf(input.owner))
        const sealable = new Map(
          recipientKeysOf(recipients).map((held) => [held.computer, held.key]),
        )
        const members = yield* ownersComputers(personOf(input.owner))
        const left = Option.isNone(carriedFor)
          ? []
          : carriedFor.value.recipientKeys === undefined
            ? carriedFor.value.recipients.filter(
                (computer) => !members.has(computer),
              )
            : carriedFor.value.recipientKeys.flatMap((held) => {
                return !members.has(held.computer) ||
                  sealable.get(held.computer) !== held.key
                  ? [held.computer]
                  : []
              })
        if (
          left.length > 0 &&
          Option.isSome(carriedFor) &&
          carriedFor.value.key === plainDigestOf(yield* taskKeyOf(input.taskId))
        ) {
          yield* keepTaskKey(input.taskId, yield* newCarryKey)
          yield* Effect.logInfo(
            "A computer the Task's carry was sealed to is no longer one of its owner's computers, or its key changed, so the Task's key is replaced and the carry is put again under the new key.",
            { code: "task_carry_key_replaced", taskId: input.taskId, left },
          )
        }
        const key = yield* taskKeyOf(input.taskId)
        const keyDigest = plainDigestOf(key)
        const keys: PieceKeys = pieceKeysOf(key)
        const associated = associatedOf(input.taskId)
        const current = yield* carryRow(input.owner, input.taskId)
        const kept = yield* stateOf(input.taskId)
        const storedAt = keepsFiles ? yield* leadStorage(input.owner) : computer
        const previous =
          Option.isSome(kept) &&
          storedAt !== undefined &&
          kept.value.storedAt === storedAt &&
          current !== undefined &&
          kept.value.version === current.version &&
          kept.value.key === keyDigest
            ? kept.value
            : undefined
        const known = new Map<string, string>()
        if (previous !== undefined)
          for (const part of statedPieces(previous))
            for (const piece of part.pieces)
              known.set(piece.digest, piece.address)
        const last = recentPuts.get(input.taskId)
        const recent = last?.storedAt === storedAt ? last : undefined
        if (
          recent !== undefined &&
          recent.key === keyDigest &&
          recent.at + RECENT_PUTS_MS > startedAt
        )
          for (const [digest, put] of recent.addresses)
            if (put.at + UNNAMED_CARRY_KEPT_MS > input.until)
              known.set(digest, put.address)
        const putNow = new Map<string, string>()
        const putAtOf = new Map<string, number>()
        const writeBy =
          input.until - (input.going === "away" ? MISSED_RESERVE_MS : 0)
        const until = writeBy - WRITE_RESERVE_MS
        const stayed: StayedSoFar = {
          session: session.kind === "too_large",
          values: Option.isNone(values),
          checkouts: false,
          folders: [],
          why:
            session.kind === "too_large" || Option.isNone(values)
              ? "it is more than a carry takes"
              : null,
        }
        let ranOut = false
        let sent = 0
        let read = 0
        let reused = 0
        let fresh = 0
        let putMs = 0
        const pieceOf = (bytes: Uint8Array) =>
          Effect.gen(function* () {
            const digest = plainDigestOf(bytes)
            const earlier = known.get(digest) ?? putNow.get(digest)
            if (earlier !== undefined) {
              reused += 1
              return { address: earlier, digest, size: bytes.byteLength }
            }
            input.progress.lacking = true
            if (input.lenient)
              return yield* new CarryOutOfTime({
                message:
                  "The carry was given up, so it puts no piece the lead does not hold yet.",
              })
            yield* inTime(until)
            const sealed = yield* sealPieceFor(keys, bytes, associated)
            const address = carryAddressOf(sealed)
            const putAt = yield* Clock.currentTimeMillis
            sent += keepsFiles
              ? yield* putCarryBytes({
                  owner: input.owner,
                  taskId: input.taskId,
                  address,
                  bytes: sealed,
                  until,
                })
              : yield* storeHostedCarryBytes({
                  owner: input.owner,
                  address,
                  bytes: sealed,
                })
            putMs += (yield* Clock.currentTimeMillis) - putAt
            putNow.set(digest, address)
            putAtOf.set(digest, putAt)
            fresh += 1
            input.progress.put += 1
            return { address, digest, size: bytes.byteLength }
          })
        const fits = (readBytes: number, newBytes: number) =>
          Effect.gen(function* () {
            if (input.going === "rest") return true
            const left = until - (yield* Clock.currentTimeMillis)
            const shared = putRate / Math.max(1, carrying.get(ownerId) ?? 1)
            return readBytes / READ_BYTES_PER_MS + newBytes / shared <= left
          })
        const partFailed = (cause: Cause.Cause<unknown>) => {
          ranOut ||= outOfTime(cause)
          stayed.why ??= whyOf(cause)
        }
        let sessionPart: TaskCarryManifest["session"] = null
        const fileState: Record<string, FileState> = {}
        if (session.kind === "held" || session.kind === "pending") {
          const items =
            session.kind === "held"
              ? yield* Effect.forEach(session.files, (file) =>
                  Effect.gen(function* () {
                    const info = yield* fileSystem.stat(file.full)
                    const source = {
                      size: Number(info.size),
                      mtimeMs: Option.match(info.mtime, {
                        onNone: () => -1,
                        onSome: (at) => at.getTime(),
                      }),
                    }
                    const before = previous?.files[file.path]
                    return {
                      path: file.path,
                      full: file.full,
                      size: source.size,
                      source: Option.some(source),
                      swap: sessionsText(file.path)
                        ? Option.some({
                            from: session.folder,
                            to: TASK_CARRY_SESSION_FOLDER,
                          })
                        : Option.none(),
                      before,
                      reuse:
                        before !== undefined &&
                        before.source !== null &&
                        source.mtimeMs >= 0 &&
                        before.source.size === source.size &&
                        before.source.mtimeMs === source.mtimeMs,
                    }
                  }),
                )
              : session.session.files.map((file) => {
                  const before = previous?.files[file.path]
                  return {
                    path: file.path,
                    full: path.join(session.blobs, file.contentDigest),
                    size: file.byteLength,
                    source: Option.none<{
                      readonly size: number
                      readonly mtimeMs: number
                    }>(),
                    swap: Option.none<{
                      readonly from: string
                      readonly to: string
                    }>(),
                    before,
                    reuse:
                      before !== undefined &&
                      before.digest === file.contentDigest,
                  }
                })
          const toRead = items.filter((item) => !item.reuse)
          const readBytes = toRead.reduce((sum, item) => sum + item.size, 0)
          const newBytes = toRead.reduce(
            (sum, item) =>
              sum +
              (item.before === undefined
                ? item.size
                : Math.min(
                    item.size,
                    Math.max(0, item.size - item.before.size) +
                      TASK_CARRY_PIECE_BYTES,
                  )),
            0,
          )
          if (!(yield* fits(readBytes, newBytes))) {
            stayed.session = true
            ranOut = true
            stayed.why ??=
              "the harness session would not reach the lead in the time the release had"
          } else {
            const carried = yield* Effect.forEach(items, (item) =>
              Effect.gen(function* () {
                if (item.reuse && item.before !== undefined) {
                  reused += item.before.pieces.length
                  fileState[item.path] = item.before
                  return { path: item.path, ...piecedOf(item.before) }
                }
                const pieces: Array<TaskCarryPiece> = []
                const streamed = yield* streamPieces({
                  file: item.full,
                  swap: item.swap,
                  onPiece: (bytes) =>
                    pieceOf(bytes).pipe(
                      Effect.map((piece) => {
                        read += bytes.byteLength
                        pieces.push(piece)
                      }),
                    ),
                })
                const part = {
                  size: streamed.size,
                  digest: digestOfPieces(pieces),
                  pieces,
                }
                fileState[item.path] = {
                  ...part,
                  source: Option.getOrNull(item.source),
                }
                return { path: item.path, ...part }
              }),
            ).pipe(Effect.exit)
            if (carried._tag === "Success")
              sessionPart = {
                executorId:
                  session.kind === "held"
                    ? session.executorId
                    : session.session.executorId,
                attempts:
                  session.kind === "held"
                    ? session.attempts
                    : session.session.attempts,
                folder: TASK_CARRY_SESSION_FOLDER,
                files: carried.value,
              }
            else {
              stayed.session = true
              partFailed(carried.cause)
            }
          }
        }
        const valueParts: Array<TaskCarryManifest["values"][number]> = []
        const valueState: Record<string, Pieced> = {}
        if (Option.isSome(values) && values.value.length > 0) {
          const rows = values.value.map((row) => {
            const digest = plainDigestOf(textBytes(row.valueJson))
            const before = previous?.values[row.key]
            return {
              row,
              size: Buffer.byteLength(row.valueJson, "utf8"),
              digest,
              before: before?.digest === digest ? before : undefined,
            }
          })
          const changed = rows.reduce(
            (sum, row) => (row.before === undefined ? sum + row.size : sum),
            0,
          )
          if (!(yield* fits(changed, changed))) {
            stayed.values = true
            ranOut = true
            stayed.why ??=
              "the stored values would not reach the lead in the time the release had"
          } else {
            const carried = yield* Effect.forEach(rows, (row) =>
              Effect.gen(function* () {
                const part =
                  row.before === undefined
                    ? {
                        size: row.size,
                        digest: row.digest,
                        pieces: yield* Effect.forEach(
                          piecesOfBytes(textBytes(row.row.valueJson)),
                          pieceOf,
                        ),
                      }
                    : piecedOf(row.before)
                valueState[row.row.key] = part
                return {
                  key: row.row.key,
                  attemptId: row.row.attemptId,
                  storedAt: row.row.storedAt,
                  ...part,
                }
              }),
            ).pipe(Effect.exit)
            if (carried._tag === "Success") valueParts.push(...carried.value)
            else {
              stayed.values = true
              partFailed(carried.cause)
            }
          }
        }
        const copies = yield* putCopiesToCarry({
          owner: input.owner,
          taskId: input.taskId,
          until: input.lenient
            ? Math.min(until, startedAt + Math.max(0, until - startedAt) / 2)
            : until,
          branches,
        })
        input.progress.put += copies.put
        if (copies.put > 0 || copies.stayed.length > 0)
          input.progress.lacking = true
        const entryParts: Array<TaskCarryManifest["entries"][number]> = []
        const entryState: Record<string, Pieced> = {}
        const entriesCarried = yield* Effect.forEach(copies.files, (file) =>
          Effect.gen(function* () {
            const before = previous?.entries[file.digest]
            const part =
              before === undefined
                ? {
                    size: file.size,
                    digest: file.digest,
                    pieces: yield* Effect.forEach(
                      pieceRanges(file.size),
                      (range) =>
                        file
                          .read(range.offset, range.length)
                          .pipe(Effect.flatMap(pieceOf)),
                    ),
                  }
                : piecedOf(before)
            entryState[file.digest] = part
            return part
          }),
        ).pipe(Effect.exit)
        const carriedCopies: Array<TaskCopyCarried> = []
        const entriesStayed: Array<string> = []
        if (entriesCarried._tag === "Success") {
          entryParts.push(...entriesCarried.value)
          carriedCopies.push(...copies.copies)
        } else {
          partFailed(entriesCarried.cause)
          for (const copy of copies.copies)
            if (copy.entries.some((entry) => entry.kind === "file"))
              entriesStayed.push(copy.folderId)
            else carriedCopies.push(copy)
        }
        const entryNames = yield* folderNamesOf(entriesStayed)
        stayed.folders = [
          ...copies.stayed,
          ...entriesStayed.map(
            (folderId) => entryNames.get(folderId) ?? folderId,
          ),
        ]
        stayed.why ??= copies.why
        stayed.checkouts = checkedOut.length > 0 && stayed.folders.length > 0
        const checkouts = stayed.checkouts ? [] : [...checkedOut].toSorted()
        if (
          fresh > 0 &&
          storedAt !== undefined &&
          (yield* stillStoredAt(input.owner, storedAt))
        )
          remember(recentPuts, input.taskId, {
            at: startedAt,
            storedAt,
            key: keyDigest,
            addresses: new Map([
              ...(recent?.key === keyDigest ? recent.addresses : []),
              ...[...putNow].map(
                ([digest, address]) =>
                  [
                    digest,
                    { address, at: putAtOf.get(digest) ?? startedAt },
                  ] as const,
              ),
            ]),
          })
        if (input.going === "rest" && ranOut && !input.lenient)
          return {
            kind: "failed",
            why: stayed.why ?? "the carry ran out of time",
            final: false,
          } satisfies CarryReport
        const recipientIds = recipients
          .map((recipient) => recipient.computer)
          .toSorted()
        const manifest: TaskCarryManifest = {
          schema: TASK_CARRY_MANIFEST_SCHEMA,
          session: sessionPart,
          values: valueParts,
          copies: carriedCopies,
          entries: entryParts,
          roots: copies.roots,
          checkouts,
          busy,
          recipients: recipientIds,
          stayed,
        }
        const manifestText = canonicalJson(manifest)
        const manifestDigest = plainDigestOf(textBytes(manifestText))
        const contentDigest = contentDigestOf(manifest)
        if (
          previous === undefined ||
          (previous.contentDigest === undefined
            ? previous.manifestDigest !== manifestDigest
            : previous.contentDigest !== contentDigest)
        )
          input.progress.lacking = true
        if (
          previous !== undefined &&
          previous.manifestDigest === manifestDigest &&
          canonicalJson(previous.recipients) === canonicalJson(recipientIds)
        ) {
          yield* Effect.logInfo(
            input.keeps === true
              ? "Nothing a Task needs to go on changed since the carry the lead holds for it, so nothing was put at this quiet point; this computer keeps the Task."
              : "Nothing a Task needs to go on changed since the carry the lead holds for it, so nothing was put before its release.",
            {
              code: "task_carry_unchanged",
              taskId: input.taskId,
              read,
              piecesKept: reused,
            },
          )
          const standing =
            current === undefined
              ? Option.none<TaskCarry>()
              : decodeCarry(current.valueJson)
          const named = Option.flatMap(standing, (carry) =>
            carry.manifest === null || carry.pieces === null
              ? Option.none()
              : Option.some({ manifest: carry.manifest, pieces: carry.pieces }),
          )
          if (Option.isSome(named)) {
            if (yield* anotherTurn) return startedAnother
            const stamped = yield* stampClaim({
              ...input,
              writeBy,
              asOf: startedAt,
              current,
              names: Option.some({
                ...named.value,
                keys: sealCarryKey({
                  key,
                  taskId: input.taskId,
                  from: computer,
                  packs: [
                    named.value.manifest.address,
                    named.value.pieces.address,
                  ],
                  recipients,
                }),
              }),
            })
            if (
              stamped.kind === "stamped" &&
              stamped.version !== null &&
              stamped.version !== previous.version
            )
              yield* keepState(input.taskId, {
                ...previous,
                version: stamped.version,
              })
            return stampedReport(input, stamped)
          }
        }
        const pieceAddresses = [
          ...new Set([
            ...[
              ...(sessionPart?.files ?? []),
              ...valueParts,
              ...entryParts,
            ].flatMap((part) => part.pieces.map((piece) => piece.address)),
            ...copies.roots,
          ]),
        ]
        const sealedManifest = yield* sealPiece(
          keys.seal,
          textBytes(manifestText),
          associated,
        )
        const manifestAddress = carryAddressOf(sealedManifest)
        const listBytes = textBytes(
          canonicalJson({
            schema: TASK_CARRY_PIECES_SCHEMA,
            task: input.taskId,
            pieces: pieceAddresses,
          }),
        )
        const listAddress = carryAddressOf(listBytes)
        sent += keepsFiles
          ? yield* putCarryBytes({
              owner: input.owner,
              taskId: input.taskId,
              address: manifestAddress,
              bytes: sealedManifest,
              until: writeBy,
            })
          : yield* storeHostedCarryBytes({
              owner: input.owner,
              address: manifestAddress,
              bytes: sealedManifest,
            })
        sent += keepsFiles
          ? yield* putCarryBytes({
              owner: input.owner,
              taskId: input.taskId,
              address: listAddress,
              bytes: listBytes,
              until: writeBy,
            })
          : yield* storeHostedCarryBytes({
              owner: input.owner,
              address: listAddress,
              bytes: listBytes,
            })
        const writtenAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const value: TaskCarry = {
          schema: TASK_CARRY_SCHEMA,
          from: computer,
          claim: input.claim,
          writtenAt: new Date(startedAt).toISOString(),
          keys: yield* sealCarryKey({
            key,
            taskId: input.taskId,
            from: computer,
            packs: [manifestAddress, listAddress],
            recipients,
          }),
          manifest: {
            address: manifestAddress,
            size: sealedManifest.byteLength,
          },
          pieces: { address: listAddress, size: listBytes.byteLength },
        }
        const writeAgainst = (expected: string | null) =>
          Effect.gen(function* () {
            const write = yield* signer.write({
              schema: LEAD_WRITE_SCHEMA,
              author: computer,
              owner: input.owner,
              key: leadTaskCarryKey(input.taskId),
              expected,
              value,
              content: [manifestAddress, listAddress],
              writtenAt,
            })
            const left = writeBy - (yield* Clock.currentTimeMillis)
            const answered = yield* clients
              .of(input.owner)
              .write({ write })
              .pipe(Effect.timeoutOption(Math.max(1, left)))
            if (Option.isNone(answered))
              return yield* new CarryOutOfTime({
                message:
                  "The time the carry had ran out before the lead answered its write.",
              })
            return answered.value
          })
        if (yield* anotherTurn) return startedAnother
        let answer = yield* writeAgainst(current?.version ?? null)
        if (
          answer.outcome === "refused" &&
          answer.reason === "version_moved" &&
          answer.current !== undefined
        ) {
          const moved = answer.current
          const standing = decodeCarry(JSON.stringify(moved.value))
          const mine = Option.match(standing, {
            onNone: () => moved.value === null,
            onSome: (carry) =>
              carry.from === computer && carry.claim === input.claim,
          })
          if (!mine)
            return {
              kind: "failed",
              why: "another computer's carry of the Task reached the lead first, and this computer has not taken it up",
              final: false,
            } satisfies CarryReport
          answer = yield* writeAgainst(moved.version)
        }
        if (answer.outcome !== "written") {
          if (answer.reason === "content_missing")
            yield* forgetHeld(input.taskId)
          return {
            kind: "failed",
            why: `the lead refused the Task's carry: ${answer.reason}`,
            final: false,
          } satisfies CarryReport
        }
        yield* keepState(input.taskId, {
          version: answer.version,
          ...(storedAt !== undefined &&
          (yield* stillStoredAt(input.owner, storedAt))
            ? { storedAt }
            : {}),
          key: keyDigest,
          manifestDigest,
          contentDigest,
          recipients: recipientIds,
          recipientKeys: recipientKeysOf(recipients),
          files: fileState,
          values: valueState,
          entries: entryState,
        })
        recentPuts.delete(input.taskId)
        if (sent > TASK_CARRY_PIECE_BYTES && putMs > 0)
          putRates.set(ownerId, Math.max(1, sent / putMs))
        yield* forgetCarriedCopies(input.taskId)
        yield* letGoReplaced(input.owner, input.taskId)
        const ms = (yield* Clock.currentTimeMillis) - startedAt
        yield* Effect.logInfo(
          input.keeps === true
            ? "This computer put what changed in what a Task needs to go on at the lead at a quiet point, and keeps the Task."
            : "This computer put what changed in what a Task needs to go on at the lead before releasing it.",
          {
            code: "task_carried",
            taskId: input.taskId,
            ms,
            bytes: sent,
            read,
            piecesNew: fresh,
            piecesKept: reused,
            files: sessionPart?.files.length ?? 0,
            values: valueParts.length,
            copies: carriedCopies.length,
            checkouts: checkouts.length,
            stayed: {
              session: stayed.session,
              values: stayed.values,
              checkouts: stayed.checkouts,
              folders: stayed.folders.length,
            },
          },
        )
        return {
          kind: "carried",
          bytes: sent,
          ms,
          stayed,
        } satisfies CarryReport
      })
    const beforeRelease: TaskCarryApi["beforeRelease"] = (input) =>
      platform(
        Effect.gen(function* () {
          const computer = yield* here
          const claim = yield* holders.holder({
            owner: input.owner,
            taskId: input.taskId,
          })
          if (Option.isNone(claim) || claim.value.computer !== computer)
            return {
              kind: "failed",
              why: "this computer does not hold the Task",
              final: true,
            } satisfies CarryReport
          if (!(yield* hasAnotherComputer(input.owner)))
            return { kind: "nothing" } satisfies CarryReport
          const ran = yield* Effect.cached(
            ranUnder({
              taskId: input.taskId,
              claim: claim.value.version,
              after: null,
            }),
          )
          const leadReached = Effect.gen(function* () {
            if (yield* connections.leads(input.owner)) return true
            return Option.isSome(yield* connections.linkOf(input.owner))
          })
          if (input.going === "rest" && !(yield* leadReached))
            return {
              kind: "failed",
              why: "this computer has not reached its lead yet",
              final: false,
            } satisfies CarryReport
          const unread = Effect.gen(function* () {
            const row = yield* carryRow(input.owner, input.taskId)
            if (row === undefined) return false
            const standing = decodeCarry(row.valueJson)
            if (
              Option.isNone(standing) ||
              standing.value.from === computer ||
              standing.value.manifest === null
            )
              return false
            return (yield* takenOf(input.taskId)).version !== row.version
          })
          if (input.going === "rest" && (yield* unread) && (yield* ran))
            yield* takeUpFor(input.taskId, input.until - WRITE_RESERVE_MS)
          const triesFile = yield* carryFileOf(input.taskId, TRIES_FILE)
          const tried = Option.filter(
            yield* readJson(triesFile, TriesSchema),
            (kept) => kept.claim === claim.value.version,
          )
          const tries = Option.match(tried, {
            onNone: () => ({
              count: 0,
              firstAt: null,
              progressAt: null,
              gaveUp: false,
            }),
            onSome: (kept) => kept,
          })
          const startedAt = yield* Clock.currentTimeMillis
          const lenient =
            input.going === "rest" &&
            (tries.gaveUp ||
              tries.count >= REST_TRIES_BEFORE_RELEASE ||
              (tries.progressAt !== null &&
                startedAt - tries.progressAt >= REST_GIVE_UP_AFTER_MS) ||
              (tries.firstAt !== null &&
                startedAt - tries.firstAt >= REST_GIVE_UP_LONGEST_MS))
          const progress = { put: 0, lacking: false }
          const keepTries = (next: {
            readonly count: number
            readonly firstAt: number | null
            readonly progressAt: number | null
            readonly gaveUp: boolean
          }) =>
            writeAtomically(
              triesFile,
              JSON.stringify({ claim: claim.value.version, ...next }),
            )
          const carried: CarryReport = (yield* unread)
            ? (yield* ran)
              ? {
                  kind: "failed",
                  why: "another computer's carry of the Task has not been taken up here, and a carry from this computer would replace it unread",
                  final: false,
                }
              : yield* Effect.logInfo(
                  "Nothing ran under this computer's claim on a Task, so it leaves the carry another computer put for it as it is, unread here, for the Task's next holder.",
                  { code: "task_carry_claim_not_left", taskId: input.taskId },
                ).pipe(Effect.as({ kind: "nothing" } satisfies CarryReport))
            : yield* Effect.acquireUseRelease(
                Effect.sync(() => {
                  const ownerId = leadOwnerId(input.owner)
                  carrying.set(ownerId, (carrying.get(ownerId) ?? 0) + 1)
                  return ownerId
                }),
                () =>
                  carryNow({
                    ...input,
                    computer,
                    claim: claim.value.version,
                    lenient,
                    progress,
                  }),
                (ownerId) =>
                  Effect.sync(() => {
                    const left = (carrying.get(ownerId) ?? 1) - 1
                    if (left > 0) carrying.set(ownerId, left)
                    else carrying.delete(ownerId)
                  }),
              ).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning(
                        input.keeps === true
                          ? "What a Task needs to go on could not be put at the lead at a quiet point; this computer keeps the Task and tries again after a wait."
                          : "What a Task needs to go on could not be put at the lead before its release.",
                        {
                          code: "task_carry_failed",
                          taskId: input.taskId,
                          cause,
                        },
                      ).pipe(
                        Effect.as({
                          kind: "failed",
                          why: whyOf(cause),
                          final: false,
                        } satisfies CarryReport),
                      ),
                ),
              )
          if (carried.kind !== "failed") {
            if (Option.isSome(tried))
              yield* (yield* FileSystem.FileSystem).remove(triesFile, {
                force: true,
              })
            if (lenient)
              yield* Effect.logWarning(
                input.keeps === true
                  ? "A Task's carry at a quiet point stopped getting closer to the lead, so this computer left at the lead what was already there and named the rest as staying here; it keeps the Task and tries afresh at its next quiet point."
                  : "A Task's carry at rest stopped getting closer to the lead, so this computer left at the lead what was already there, named the rest as staying here, and releases the Task.",
                {
                  code: "task_rest_carry_given_up",
                  taskId: input.taskId,
                  tries: tries.count,
                  sinceFirstMs:
                    tries.firstAt === null ? 0 : startedAt - tries.firstAt,
                  written: carried.kind,
                },
              )
            return carried
          }
          if (carried.turned === true) return carried
          if (input.going === "rest" && !lenient) {
            const progressed = progress.put > 0
            yield* keepTries({
              count: progressed
                ? 0
                : tries.count + ((yield* leadReached) ? 1 : 0),
              firstAt: tries.firstAt ?? startedAt,
              progressAt: progressed
                ? startedAt
                : (tries.progressAt ?? startedAt),
              gaveUp: false,
            })
            return carried
          }
          const missedHere = Effect.gen(function* () {
            const row = yield* carryRow(input.owner, input.taskId)
            return Option.isSome(
              Option.filter(
                row === undefined
                  ? Option.none<TaskCarry>()
                  : decodeCarry(row.valueJson),
                (carry) => carry.missed?.from === computer,
              ),
            )
          })
          if (progress.lacking || (yield* ran) || (yield* missedHere))
            yield* tellMissed({
              owner: input.owner,
              taskId: input.taskId,
              computer,
              claim: claim.value.version,
              until:
                input.going === "away"
                  ? input.until
                  : (yield* Clock.currentTimeMillis) + MISSED_WRITE_WITHIN_MS,
              why: input.going === "away" ? MISSED_AWAY_WHY : MISSED_REST_WHY,
            })
          else
            yield* Effect.logInfo(
              "Nothing ran under this computer's claim on a Task and it holds nothing the lead lacks, so its carry that did not reach the lead leaves no mark: the Task's next holder goes on from the carry the lead holds.",
              { code: "task_carry_missed_not_marked", taskId: input.taskId },
            )
          if (input.going === "rest") {
            if (input.keeps === true)
              yield* (yield* FileSystem.FileSystem).remove(triesFile, {
                force: true,
              })
            else
              yield* keepTries({
                count: tries.count + 1,
                firstAt: tries.firstAt ?? startedAt,
                progressAt: tries.progressAt ?? startedAt,
                gaveUp: true,
              })
            yield* Effect.logWarning(
              input.keeps === true
                ? "A Task's carry at a quiet point stopped getting closer to the lead, so this computer marked its carry missed for any computer that takes the Task over; it keeps the Task and tries afresh at its next quiet point."
                : "A Task's carry at rest stopped getting closer to the lead, so this computer releases the Task anyway and marks its carry missed for the computer that takes it next.",
              {
                code: "task_rest_carry_given_up",
                taskId: input.taskId,
                tries: tries.count + 1,
                sinceFirstMs:
                  tries.firstAt === null ? 0 : startedAt - tries.firstAt,
                why: carried.why,
              },
            )
          }
          return { ...carried, final: true } satisfies CarryReport
        }),
      ).pipe(
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                input.keeps === true
                  ? "What a Task needs to go on could not be put at the lead at a quiet point; this computer keeps the Task and tries again after a wait."
                  : "What a Task needs to go on could not be put at the lead before its release.",
                { code: "task_carry_failed", taskId: input.taskId, cause },
              ).pipe(
                Effect.as({
                  kind: "failed",
                  why: whyOf(cause),
                  final: false,
                } satisfies CarryReport),
              ),
        ),
      )
    const takeUpNow = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly carry: TaskCarry
      readonly manifest: NonNullable<TaskCarry["manifest"]>
      readonly pieces: NonNullable<TaskCarry["pieces"]>
      readonly version: string
      readonly claim: string
      readonly older: Option.Option<{
        readonly computer: string
        readonly why: string
      }>
      readonly until: number
      readonly seen: SeenManifest
    }) =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis
        const { until } = input
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { carry } = input
        const fromName = yield* pairedComputerName(pairings, carry.from)
        const blobs = yield* carryBlobsFolderOf(input.taskId)
        yield* fileSystem.makeDirectory(blobs, { recursive: true })
        const key = yield* openCarryKey({
          keys: carry.keys,
          taskId: input.taskId,
          from: carry.from,
          packs: [input.manifest.address, input.pieces.address],
        })
        const keys = pieceKeysOf(key)
        const associated = associatedOf(input.taskId)
        const keepsFiles = yield* clients.of(input.owner).keepsFiles
        const sources = [carry.from, ...(yield* otherComputers(input.owner))]
        let storedAt = keepsFiles ? yield* leadStorage(input.owner) : undefined
        const readCarry = (address: string, size: number) => {
          const wanted = { owner: input.owner, address, size, until }
          const outsideLead = getCarryBytes({
            ...wanted,
            sources,
            localUploads: Option.getOrUndefined(contentHere),
          }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                storedAt = undefined
              }),
            ),
          )
          const lead = getCarryBytes(wanted)
          return keepsFiles
            ? lead.pipe(Effect.catchTag("CarryContentGone", () => outsideLead))
            : outsideLead.pipe(Effect.catchTag("CarryContentError", () => lead))
        }
        let got = 0
        let local = 0
        const fetched = (piece: TaskCarryPiece) =>
          Effect.gen(function* () {
            const sealed = yield* readCarry(
              piece.address,
              sealedPieceSize(piece.size),
            )
            if (carryAddressOf(sealed) !== piece.address)
              return yield* new CarryTakeUpError({
                message: "A piece of the Task's carry arrived changed.",
              })
            const plain = yield* openPiece(keys.seal, sealed, associated)
            if (plainDigestOf(plain) !== piece.digest)
              return yield* new CarryTakeUpError({
                message: "A piece of the Task's carry opened to other bytes.",
              })
            got += sealed.byteLength
            return plain
          })
        const sealedManifest = yield* readCarry(
          input.manifest.address,
          input.manifest.size,
        )
        if (carryAddressOf(sealedManifest) !== input.manifest.address)
          return yield* new CarryTakeUpError({
            message: "The Task's carry manifest arrived changed.",
          })
        got += sealedManifest.byteLength
        const manifest = yield* decodeManifest(
          new TextDecoder().decode(
            yield* openPiece(keys.seal, sealedManifest, associated),
          ),
        )
        input.seen.manifest = manifest
        const manifestDigest = plainDigestOf(textBytes(canonicalJson(manifest)))
        const sameManifest = Option.filter(
          yield* stateOf(input.taskId),
          (state) =>
            state.manifestDigest === manifestDigest &&
            state.key === plainDigestOf(key),
        )
        const heldHere = Option.isSome(sameManifest)
          ? (yield* stillHeldHere(input.taskId, sameManifest.value))
            ? sameManifest
            : yield* Effect.logInfo(
                "What this computer last carried or took up for a Task changed on disk since, so it takes the carry up again.",
                { code: "task_carry_held_here_changed", taskId: input.taskId },
              ).pipe(Effect.as(Option.none<CarryState>()))
          : sameManifest
        if (Option.isSome(heldHere)) {
          yield* keepState(input.taskId, {
            ...heldHere.value,
            version: input.version,
          })
          yield* keepCarriedBusy({
            taskId: input.taskId,
            fromComputerId: carry.from,
            hereComputerId: yield* here,
            places: manifest.busy === null ? undefined : manifest.busy.places,
            unknownOn: [
              ...(manifest.busy?.unknownOn ?? []),
              ...(Option.isSome(input.older)
                ? [input.older.value.computer]
                : []),
            ],
          })
          if (Option.isSome(input.older))
            yield* keepStayedNote({
              taskId: input.taskId,
              fromComputer: yield* pairedComputerName(pairings, yield* here),
              session: false,
              values: false,
              checkouts: false,
              folders: [],
              older: {
                computer: yield* pairedComputerName(
                  pairings,
                  input.older.value.computer,
                ),
                why: input.older.value.why,
                goesOnFrom: "this computer",
              },
            })
          yield* keepTaken(input.taskId, {
            version: input.version,
            told: input.claim,
          })
          yield* Effect.logInfo(
            "What another computer left for a Task to go on is what this computer already holds, so it took nothing up.",
            {
              code: "task_carry_held_here",
              taskId: input.taskId,
              from: carry.from,
              ms: (yield* Clock.currentTimeMillis) - startedAt,
              bytes: got,
              older: Option.isSome(input.older),
            },
          )
          return got
        }
        const sessionNewerHere =
          manifest.session !== null &&
          (yield* heldSessionIsNewer({
            taskId: input.taskId,
            executorId: manifest.session.executorId,
            computerId: yield* here,
            offered: manifest.session.attempts,
          }).pipe(Effect.provideService(SqliteGatewayDatabase, database)))
        const sessionWanted = sessionNewerHere ? null : manifest.session
        yield* cleanStaging(
          input.taskId,
          new Set(
            (sessionWanted?.files ?? []).map((file) => `${file.digest}.part`),
          ),
        )
        const localDir = yield* sessionFolderHere(input.taskId)
        let resumed = 0
        for (const file of sessionWanted?.files ?? []) {
          const target = path.join(blobs, file.digest)
          if (yield* fileSystem.exists(target)) continue
          const partial = `${target}.part`
          let resumeAt = 0
          if (yield* fileSystem.exists(partial))
            yield* streamPieces({
              file: partial,
              swap: Option.none(),
              onPiece: (bytes, index) =>
                Effect.sync(() => {
                  const wanted = file.pieces[index]
                  if (
                    index === resumeAt &&
                    wanted !== undefined &&
                    wanted.size === bytes.byteLength &&
                    wanted.digest === plainDigestOf(bytes)
                  )
                    resumeAt = index + 1
                }),
            })
          const kept = file.pieces
            .slice(0, resumeAt)
            .reduce((sum, piece) => sum + piece.size, 0)
          resumed += kept
          const mine = Option.map(localDir, (folder) =>
            path.join(folder, file.path),
          )
          let length = kept
          yield* Effect.scoped(
            Effect.gen(function* () {
              const out = yield* fileSystem.open(partial, {
                flag: resumeAt > 0 ? "r+" : "w",
              })
              if (resumeAt > 0) {
                yield* out.truncate(kept)
                yield* out.seek(BigInt(kept), "start")
              }
              const emit = (bytes: Uint8Array) =>
                Effect.gen(function* () {
                  length += bytes.byteLength
                  yield* out.writeAll(bytes)
                })
              let written = 0
              if (Option.isSome(mine) && (yield* fileSystem.exists(mine.value)))
                yield* streamPieces({
                  file: mine.value,
                  swap:
                    sessionsText(file.path) && Option.isSome(localDir)
                      ? Option.some({
                          from: localDir.value,
                          to: TASK_CARRY_SESSION_FOLDER,
                        })
                      : Option.none(),
                  onPiece: (bytes, index) =>
                    Effect.gen(function* () {
                      const wanted = file.pieces[index]
                      if (wanted === undefined) return
                      written = index + 1
                      if (index < resumeAt) return
                      if (plainDigestOf(bytes) === wanted.digest) {
                        local += bytes.byteLength
                        yield* emit(bytes)
                      } else yield* emit(yield* fetched(wanted))
                    }),
                })
              for (const wanted of file.pieces.slice(
                Math.max(written, resumeAt),
              ))
                yield* emit(yield* fetched(wanted))
            }),
          )
          if (
            length !== file.size ||
            digestOfPieces(file.pieces) !== file.digest
          )
            return yield* new CarryTakeUpError({
              message: "A file of the Task's carry was put together wrong.",
            })
          yield* fileSystem.rename(partial, target)
        }
        const localDigests = new Map(
          Option.match(
            yield* storedValueRows(input.taskId).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
            ),
            {
              onNone: () => [],
              onSome: (rows) =>
                rows.map((row) => [
                  row.key,
                  plainDigestOf(textBytes(row.valueJson)),
                ]),
            },
          ),
        )
        const values: Array<{
          readonly key: string
          readonly attemptId: string
          readonly storedAt: string
          readonly valueJson: string
        }> = []
        for (const value of manifest.values) {
          if (localDigests.get(value.key) === value.digest) continue
          const decoder = new TextDecoder()
          const chunks: Array<string> = []
          for (const piece of value.pieces)
            chunks.push(decoder.decode(yield* fetched(piece), { stream: true }))
          chunks.push(decoder.decode())
          values.push({
            key: value.key,
            attemptId: value.attemptId,
            storedAt: value.storedAt,
            valueJson: chunks.join(""),
          })
        }
        for (const entry of manifest.entries) {
          if (yield* heldInFolderStore(entry.digest)) continue
          yield* importCarriedFile({
            digest: entry.digest,
            folder: blobs,
            pieces: (write) =>
              Effect.forEach(
                entry.pieces,
                (piece) => fetched(piece).pipe(Effect.flatMap(write)),
                { discard: true },
              ),
          })
        }
        yield* keepTaskKey(input.taskId, key)
        yield* keepCarriedHere({
          taskId: input.taskId,
          fromComputer: carry.from,
          session:
            sessionWanted === null
              ? undefined
              : {
                  executorId: sessionWanted.executorId,
                  attempts: sessionWanted.attempts,
                  folder: sessionWanted.folder,
                  files: sessionWanted.files.map((file) => ({
                    path: file.path,
                    contentDigest: file.digest,
                    byteLength: file.size,
                  })),
                },
          sessionNewerHere,
          values,
          copies: manifest.copies,
          leftBehind: manifest.stayed.folders,
          checkouts: manifest.checkouts,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
        yield* keepCarriedBusy({
          taskId: input.taskId,
          fromComputerId: carry.from,
          hereComputerId: yield* here,
          places: manifest.busy === null ? undefined : manifest.busy.places,
          unknownOn: [
            ...(manifest.busy?.unknownOn ?? []),
            ...(Option.isSome(input.older) ? [input.older.value.computer] : []),
          ],
        })
        yield* keepStayedNote({
          taskId: input.taskId,
          fromComputer: fromName,
          session: manifest.stayed.session,
          values: manifest.stayed.values,
          checkouts: manifest.stayed.checkouts,
          folders: manifest.stayed.folders,
          older: Option.isNone(input.older)
            ? null
            : {
                computer: yield* pairedComputerName(
                  pairings,
                  input.older.value.computer,
                ),
                why: input.older.value.why,
                goesOnFrom: fromName,
              },
        })
        yield* keepState(input.taskId, {
          version: input.version,
          ...(storedAt !== undefined &&
          (yield* stillStoredAt(input.owner, storedAt))
            ? { storedAt }
            : {}),
          key: plainDigestOf(key),
          manifestDigest,
          contentDigest: contentDigestOf(manifest),
          recipients: manifest.recipients,
          recipientKeys: recipientKeysOf(
            (yield* ownersComputerKeys(personOf(input.owner))).filter(
              (recipient) => manifest.recipients.includes(recipient.computer),
            ),
          ),
          files: Object.fromEntries(
            (sessionWanted?.files ?? []).map((file) => [
              file.path,
              { ...piecedOf(file), source: null },
            ]),
          ),
          values: Object.fromEntries(
            manifest.values.map((value) => [value.key, piecedOf(value)]),
          ),
          entries: Object.fromEntries(
            manifest.entries.map((entry) => [entry.digest, piecedOf(entry)]),
          ),
        })
        yield* keepTaken(input.taskId, {
          version: input.version,
          told: input.claim,
        })
        yield* Effect.logInfo(
          "This computer took up what another computer put for a Task to go on before the Task's next turn here.",
          {
            code: "task_carry_taken_up",
            taskId: input.taskId,
            from: carry.from,
            ms: (yield* Clock.currentTimeMillis) - startedAt,
            bytes: got,
            localBytes: local,
            resumedBytes: resumed,
            files: sessionWanted?.files.length ?? 0,
            sessionNewerHere,
            values: manifest.values.length,
            copies: manifest.copies.length,
            checkouts: manifest.checkouts.length,
            older: Option.isSome(input.older),
            stayed: {
              session: manifest.stayed.session,
              values: manifest.stayed.values,
              folders: manifest.stayed.folders.length,
            },
          },
        )
        return got
      })
    const cleanStaging = (taskId: string, keep: ReadonlySet<string>) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const blobs = yield* carryBlobsFolderOf(taskId)
        if (!(yield* fileSystem.exists(blobs))) return
        for (const name of yield* fileSystem.readDirectory(blobs))
          if (
            (name.endsWith(".part") && !keep.has(name)) ||
            name.endsWith(".entry")
          )
            yield* fileSystem.remove(path.join(blobs, name), { force: true })
      }).pipe(Effect.ignore)
    const takeUpLocks = new Map<
      string,
      { readonly lock: Semaphore.Semaphore; users: number }
    >()
    const oneTakeUpAt = <A, E, R>(
      taskId: string,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const held = takeUpLocks.get(taskId) ?? {
            lock: Semaphore.makeUnsafe(1),
            users: 0,
          }
          held.users += 1
          takeUpLocks.set(taskId, held)
          return held
        }),
        (held) => Semaphore.withPermit(held.lock, effect),
        (held) =>
          Effect.sync(() => {
            held.users -= 1
            if (held.users === 0 && takeUpLocks.get(taskId) === held)
              takeUpLocks.delete(taskId)
          }),
      )
    const stillHeldHere = (taskId: string, state: CarryState) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const files = Object.entries(state.files)
        if (files.length === 0) return true
        const folder = yield* sessionFolderHere(taskId)
        const blobs = yield* carryBlobsFolderOf(taskId)
        for (const [relative, file] of files) {
          const local = Option.isNone(folder)
            ? Option.none<FileSystem.File.Info>()
            : yield* fileSystem
                .stat(path.join(folder.value, relative))
                .pipe(Effect.option)
          if (file.source === null) {
            if (Option.isSome(local)) continue
            if (yield* fileSystem.exists(path.join(blobs, file.digest)))
              continue
            return false
          }
          if (Option.isNone(local)) return false
          const mtimeMs = Option.match(local.value.mtime, {
            onNone: () => -1,
            onSome: (at) => at.getTime(),
          })
          if (
            Number(local.value.size) !== file.source.size ||
            mtimeMs !== file.source.mtimeMs
          )
            return false
        }
        return true
      }).pipe(Effect.orElseSucceed(() => false))
    const goneOnWithout = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly claim: string
      readonly computer: string
      readonly why: "feed" | "fetch"
    }) =>
      Effect.gen(function* () {
        const told = yield* takenOf(input.taskId)
        if (told.told === input.claim) return false
        const from =
          input.why === "feed"
            ? null
            : yield* Effect.gen(function* () {
                const prior = Option.fromNullishOr(
                  (yield* priorHolders(
                    input.owner,
                    input.taskId,
                    input.claim,
                  ))[0],
                )
                if (Option.isSome(prior)) return prior.value.computer
                const known = yield* carryRow(input.owner, input.taskId)
                return Option.match(
                  known === undefined
                    ? Option.none<TaskCarry>()
                    : decodeCarry(known.valueJson),
                  { onNone: () => null, onSome: (carry) => carry.from },
                )
              })
        const others =
          from !== null && from !== input.computer
            ? [from]
            : yield* otherComputers(input.owner)
        yield* keepCarryPendingNote({
          taskId: input.taskId,
          fromComputer: yield* pairedComputerName(
            pairings,
            others.length === 1 ? (others[0] ?? null) : null,
          ),
          why: input.why,
        })
        yield* keepCarriedBusy({
          taskId: input.taskId,
          fromComputerId: others[0] ?? input.computer,
          hereComputerId: input.computer,
          places: [],
          unknownOn: others,
        })
        yield* keepTaken(input.taskId, {
          version: told.version,
          told: input.claim,
        })
        return true
      })
    const takeUpUnder = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly claim: string
      readonly computer: string
      readonly until: number
    }) =>
      Effect.gen(function* () {
        const { taskId, computer } = input
        const owner = input.owner
        if (
          !(yield* clients.of(owner).inProcess) &&
          !(yield* holders.copyReached({ owner, taskId }))
        ) {
          if (
            yield* goneOnWithout({
              owner,
              taskId,
              claim: input.claim,
              computer,
              why: "feed",
            })
          )
            yield* Effect.logWarning(
              "This computer's copy of the feed had not reached its claim of a Task, so what was carried for the Task is taken up at its next turn, and the Task is told this turn goes on without it.",
              { code: "task_carry_copy_behind", taskId },
            )
          return
        }
        const row = yield* carryRow(owner, taskId)
        const carry =
          row === undefined
            ? Option.none<TaskCarry>()
            : decodeCarry(row.valueJson)
        const taken = yield* takenOf(taskId)
        const prior = Option.filter(
          yield* priorThatRan({ owner, taskId, claim: input.claim, carry }),
          (holder) => holder.computer !== computer,
        )
        const older = Option.isNone(prior)
          ? Option.none<{
              readonly computer: string
              readonly why: string
            }>()
          : yield* olderOf({
              taskId,
              carry,
              carryRevision: row?.revision ?? null,
              prior,
            })
        const pending =
          row !== undefined &&
          Option.isSome(carry) &&
          carry.value.from !== computer &&
          carry.value.manifest !== null &&
          carry.value.pieces !== null &&
          taken.version !== row.version
            ? Option.some({
                version: row.version,
                carry: carry.value,
                manifest: carry.value.manifest,
                pieces: carry.value.pieces,
              })
            : Option.none()
        if (Option.isSome(pending)) {
          const seen: SeenManifest = { manifest: null }
          const outcome = yield* takeUpNow({
            owner,
            taskId,
            ...pending.value,
            claim: input.claim,
            older,
            until: input.until,
            seen,
          }).pipe(Effect.exit)
          const fromName = yield* pairedComputerName(
            pairings,
            pending.value.carry.from,
          )
          const busyWithout = keepCarriedBusy({
            taskId,
            fromComputerId: pending.value.carry.from,
            hereComputerId: computer,
            places:
              seen.manifest === null || seen.manifest.busy === null
                ? undefined
                : seen.manifest.busy.places,
            unknownOn: [
              ...(seen.manifest?.busy?.unknownOn ?? []),
              ...(Option.isSome(older) ? [older.value.computer] : []),
            ],
          })
          if (outcome._tag === "Failure") {
            if (Cause.hasInterruptsOnly(outcome.cause)) {
              yield* Effect.interrupt
              return
            }
            yield* busyWithout
            if (passing(outcome.cause)) {
              if (taken.told !== input.claim) {
                yield* keepCarryPendingNote({
                  taskId,
                  fromComputer: fromName,
                  why: "fetch",
                })
                yield* keepTaken(taskId, {
                  version: taken.version,
                  told: input.claim,
                })
              }
              yield* Effect.logWarning(
                "What was carried for a Task could not be fetched yet; this computer keeps what it fetched, tries again at the Task's next turn, and told the Task this turn goes on without it.",
                {
                  code: "task_carry_take_up_later",
                  taskId,
                  cause: outcome.cause,
                },
              )
              return
            }
            yield* cleanStaging(taskId, new Set())
            yield* keepStayedNote({
              taskId,
              fromComputer: fromName,
              session: true,
              values: seen.manifest !== null && seen.manifest.values.length > 0,
              checkouts: false,
              folders: [],
              older: Option.isNone(older)
                ? null
                : {
                    computer: yield* pairedComputerName(
                      pairings,
                      older.value.computer,
                    ),
                    why: older.value.why,
                    goesOnFrom: "this computer",
                  },
            })
            yield* keepTaken(taskId, {
              version: pending.value.version,
              told: input.claim,
            })
            yield* Effect.logWarning(
              "What another computer put for a Task to go on could not be opened here; the Task goes on from Outer's record of it.",
              { code: "task_carry_unopened", taskId, cause: outcome.cause },
            )
          } else {
            yield* cleanStaging(taskId, new Set())
            yield* letGoReplaced(owner, taskId)
          }
        } else if (Option.isSome(older) && taken.told !== input.claim) {
          yield* keepStayedNote({
            taskId,
            fromComputer: yield* pairedComputerName(pairings, computer),
            session: false,
            values: false,
            checkouts: false,
            folders: [],
            older: {
              computer: yield* pairedComputerName(
                pairings,
                older.value.computer,
              ),
              why: older.value.why,
              goesOnFrom: "this computer",
            },
          })
          yield* keepCarriedBusy({
            taskId,
            fromComputerId: older.value.computer,
            hereComputerId: computer,
            places: [],
            unknownOn: [older.value.computer],
          })
          yield* keepTaken(taskId, {
            version: taken.version,
            told: input.claim,
          })
        }
        remember(checked, taskId, input.claim)
      })
    const takeUpFor = (taskId: string, until: number) =>
      platform(
        oneTakeUpAt(
          taskId,
          Effect.gen(function* () {
            const owner = yield* ownerOfTask(taskId)
            if (Option.isNone(owner)) return
            const claim = yield* holders.holder({ owner: owner.value, taskId })
            if (Option.isNone(claim)) return
            if (checked.get(taskId) === claim.value.version) return
            const computer = yield* here
            if (claim.value.computer !== computer) return
            if (!(yield* hadAnotherComputer(owner.value))) {
              remember(checked, taskId, claim.value.version)
              return
            }
            const under = {
              owner: owner.value,
              taskId,
              claim: claim.value.version,
              computer,
            }
            yield* takeUpUnder({ ...under, until }).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause)
                  : goneOnWithout({ ...under, why: "fetch" }).pipe(
                      Effect.ignore,
                      Effect.andThen(
                        Effect.logWarning(
                          "This computer could not take up what was put for a Task to go on; the Task was told this turn goes on without it, and it tries again at the Task's next turn.",
                          { code: "task_carry_take_up_failed", taskId, cause },
                        ),
                      ),
                    ),
              ),
            )
          }),
        ),
      ).pipe(
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not take up what was put for a Task to go on; it tries again at the Task's next turn.",
                { code: "task_carry_take_up_failed", taskId, cause },
              ),
        ),
      )
    const takeUp: TaskCarryApi["takeUp"] = (taskId) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => takeUpFor(taskId, now + TAKE_UP_WITHIN_MS)),
      )
    return TaskCarryService.of({ beforeRelease, takeUp })
  }),
)
