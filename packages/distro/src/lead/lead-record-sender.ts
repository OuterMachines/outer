import { outerLeadFeed } from "#outer/lead/lead-schema"
import {
  LEAD_WRITE_SCHEMA,
  LeadWriteSchema,
  leadFolderHeadKey,
  leadFolderOfHeadKey,
  leadOwnerId,
  type LeadJson,
  type LeadOwner,
  type LeadWrite,
} from "@outer/gate/contracts/lead"
import { LEAD_MAX_APPEND } from "@outer/gate/contracts/lead-verbs"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, count, desc, eq, gt, gte, ne } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Queue,
  Schema,
  type Scope,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { gatewayUpdateProbation } from "#outer/gateway/update-probation"
import { settleRecordRow } from "#outer/journal/record-rows"
import {
  afterSetAsideUndone,
  undoSetAsideInCommit,
  type UndoneInCommit,
} from "#outer/task/core/set-aside-undo"
import { storedJournalContentBytes } from "#outer/journal/content-transfer"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  folderHeadRootsOf,
  makeFolderClosurePuts,
} from "#outer/lead/lead-folder-puts"
import { openLeadFolderStore } from "#outer/lead/lead-folder-store"
import {
  descendsFrom,
  followFolderHeadObject,
} from "#outer/folders/folder-head-objects"
import {
  type RefusedHeadWrite,
  RefusedHeadWrites,
} from "#outer/lead/refused-head-writes"
import { LeadError } from "#outer/lead/lead-service"
import { LeadReplica } from "#outer/lead/lead-replica"
import { insertQueuedWrite } from "#outer/lead/write-outbox"
import {
  outerLeadWriteOutbox,
  outerRecords,
  RECORD_PENDING_POSITION,
  recordAwaitsItsLead,
} from "#outer/lead/records-schema"

const BATCH_BYTES = 262_144
const CONTENT_PIECE_BYTES = 131_072
const BACKOFF_MILLIS = [250, 500, 1_000, 2_000, 5_000]
const BLOCKED_RETRY = Duration.seconds(30)
const NEVER_TAKEN: ReadonlySet<string> = new Set([
  "invalid",
  "signature_invalid",
  "unknown_author",
  "log_conflict",
])

type Waiting = {
  pending: boolean | undefined
  marks: number
  rolledBack: number
  blocked: string | undefined
  readonly wakes: Queue.Queue<void>
  readonly undone: Queue.Queue<void>
}

type QueuedWrite = {
  readonly writeId: string
  readonly write: LeadWrite
}

const decodeQueuedWrite = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadWriteSchema),
)

const KEPT_WRITE_REFUSALS: ReadonlySet<string> = new Set([
  "not_lead",
  "not_served",
  "unknown_author",
  "content_missing",
])

type LeadRecordSenderApi = {
  readonly pendingHere: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly recordsWaiting: (owner: LeadOwner) => Effect.Effect<void>
  readonly blocked: (owner: LeadOwner) => Effect.Effect<string | undefined>
  readonly waiting: (owner: LeadOwner) => Effect.Effect<number>
  readonly wake: (owner: LeadOwner) => Effect.Effect<void>
  readonly queueWrite: (
    owner: LeadOwner,
    write: LeadWrite,
  ) => Effect.Effect<void, LeadError>
  readonly queuedWrite: (
    owner: LeadOwner,
    key: string,
  ) => Effect.Effect<Option.Option<string>, LeadError>
  readonly writesQueued: (
    owner: LeadOwner,
  ) => Effect.Effect<ReadonlyArray<QueuedWrite>, LeadError>
  readonly writeSent: (writeId: string) => Effect.Effect<void, LeadError>
  readonly woken: (owner: LeadOwner) => Effect.Effect<void>
  readonly setAsideUndone: (owner: LeadOwner) => Effect.Effect<void>
  readonly nextSetAsideUndone: (owner: LeadOwner) => Effect.Effect<void>
  readonly marks: (owner: LeadOwner) => Effect.Effect<number>
  readonly rolledBack: (owner: LeadOwner) => Effect.Effect<number>
  readonly settle: (
    owner: LeadOwner,
    state: { readonly pending: boolean; readonly blocked: string | undefined },
    since?: number,
  ) => Effect.Effect<void>
  readonly ownersWaiting: Effect.Effect<
    PubSub.Subscription<LeadOwner>,
    never,
    Scope.Scope
  >
}

export class LeadRecordSender extends Context.Service<
  LeadRecordSender,
  LeadRecordSenderApi
>()("@outer/distro/LeadRecordSender") {}

export const queueObjectWrite = (
  using: {
    readonly sender: LeadRecordSender["Service"]
    readonly signer: LeadSigner["Service"]
    readonly author: Effect.Effect<string, LeadError>
  },
  input: {
    readonly owner: LeadOwner
    readonly key: string
    readonly base: string | null
    readonly value: LeadJson
    readonly content?: ReadonlyArray<string>
  },
) =>
  Effect.gen(function* () {
    const pending = yield* using.sender.queuedWrite(input.owner, input.key)
    const write = yield* using.signer.write({
      schema: LEAD_WRITE_SCHEMA,
      author: yield* using.author,
      owner: input.owner,
      key: input.key,
      expected: Option.getOrElse(pending, () => input.base),
      value: input.value,
      content: [...(input.content ?? [])],
      writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    yield* using.sender.queueWrite(input.owner, write)
  })

const pendingRows = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly owner: string
    readonly self: string
    readonly after: number
    readonly limit: number
    readonly authors?: "own" | "others"
  },
) =>
  database.db
    .select({
      logSequence: outerRecords.logSequence,
      recordJson: outerRecords.recordJson,
    })
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.owner, input.owner),
        gte(outerRecords.position, RECORD_PENDING_POSITION),
        input.authors === "others"
          ? ne(outerRecords.authorComputerId, input.self)
          : eq(outerRecords.authorComputerId, input.self),
        recordAwaitsItsLead,
        gt(outerRecords.logSequence, input.after),
      ),
    )
    .orderBy(asc(outerRecords.logSequence))
    .limit(input.limit)
    .all()

export const leadRecordSenderLayer = Layer.effect(
  LeadRecordSender,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const replica = yield* LeadReplica
    const identity = yield* LocalComputerIdentity
    const waiting = new Map<string, Waiting>()
    const waitingOf = (owner: string) =>
      Effect.gen(function* () {
        const known = waiting.get(owner)
        if (known !== undefined) return known
        const wakes = yield* Queue.sliding<void>(1)
        const undone = yield* Queue.sliding<void>(1)
        const raced = waiting.get(owner)
        if (raced !== undefined) return raced
        const made: Waiting = {
          pending: undefined,
          marks: 0,
          rolledBack: 0,
          blocked: undefined,
          wakes,
          undone,
        }
        waiting.set(owner, made)
        return made
      })
    const wake = (owner: string) =>
      waitingOf(owner).pipe(
        Effect.flatMap((held) => Queue.offer(held.wakes, undefined)),
        Effect.asVoid,
      )
    const owners = yield* PubSub.unbounded<LeadOwner>()
    const failed = (message: string) => (cause: unknown) =>
      new LeadError({ message, cause })
    const mark = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const held = yield* waitingOf(id)
        held.pending = true
        held.marks += 1
        yield* wake(id)
        yield* PubSub.publish(owners, owner)
      })
    const markInCommit = (owner: LeadOwner) =>
      Effect.gen(function* () {
        yield* mark(owner)
        yield* afterSqliteTransactionCommit(
          mark(owner),
          database,
          `lead-records-waiting:${leadOwnerId(owner)}`,
        )
      })
    const queuedRows = (owner: string) =>
      database.db
        .select({
          writeId: outerLeadWriteOutbox.writeId,
          writeJson: outerLeadWriteOutbox.writeJson,
        })
        .from(outerLeadWriteOutbox)
        .where(eq(outerLeadWriteOutbox.owner, owner))
        .orderBy(asc(outerLeadWriteOutbox.sequence))
        .all()
        .pipe(
          Effect.mapError(
            failed("This computer's queued writes could not be read."),
          ),
        )
    yield* Effect.forkScoped(
      Effect.scoped(
        Effect.gen(function* () {
          const rollbacks = yield* replica.rolledBack
          for (;;) {
            const owner = yield* PubSub.take(rollbacks)
            const held = yield* waitingOf(owner)
            held.pending = undefined
            held.blocked = undefined
            held.rolledBack += 1
            yield* wake(owner)
          }
        }),
      ),
    )
    return LeadRecordSender.of({
      pendingHere: (owner) =>
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const held = yield* waitingOf(id)
          if (held.pending !== undefined) return held.pending
          const self = yield* identity.current().pipe(Effect.option)
          if (Option.isNone(self)) return false
          const found = yield* pendingRows(database, {
            owner: id,
            self: self.value.computerId,
            after: 0,
            limit: 1,
          }).pipe(Effect.option)
          const writes = yield* database.db
            .select({ writeId: outerLeadWriteOutbox.writeId })
            .from(outerLeadWriteOutbox)
            .where(eq(outerLeadWriteOutbox.owner, id))
            .limit(1)
            .all()
            .pipe(Effect.option)
          if (Option.isNone(found) || Option.isNone(writes)) return true
          const pending = found.value.length > 0 || writes.value.length > 0
          if (held.pending === undefined) held.pending = pending
          return held.pending
        }),
      recordsWaiting: markInCommit,
      blocked: (owner) =>
        waitingOf(leadOwnerId(owner)).pipe(Effect.map((held) => held.blocked)),
      waiting: (owner) =>
        Effect.gen(function* () {
          const self = yield* identity.current().pipe(Effect.option)
          if (Option.isNone(self)) return 0
          const found = yield* database.db
            .select({ waiting: count() })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.owner, leadOwnerId(owner)),
                gte(outerRecords.position, RECORD_PENDING_POSITION),
                eq(outerRecords.authorComputerId, self.value.computerId),
                recordAwaitsItsLead,
              ),
            )
            .get()
            .pipe(Effect.orElseSucceed(() => undefined))
          return found?.waiting ?? 0
        }),
      wake: (owner) => wake(leadOwnerId(owner)),
      queueWrite: (owner, write) =>
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const queuedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          yield* withSqliteTransaction(
            insertQueuedWrite(database, { owner: id, write, queuedAt }),
            database,
          )
          yield* markInCommit(owner)
        }).pipe(
          Effect.mapError(failed("This computer could not queue a write.")),
        ),
      queuedWrite: (owner, key) =>
        database.db
          .select({ writeId: outerLeadWriteOutbox.writeId })
          .from(outerLeadWriteOutbox)
          .where(
            and(
              eq(outerLeadWriteOutbox.owner, leadOwnerId(owner)),
              eq(outerLeadWriteOutbox.objectKey, key),
            ),
          )
          .orderBy(desc(outerLeadWriteOutbox.sequence))
          .limit(1)
          .get()
          .pipe(
            Effect.map((row) => Option.fromNullishOr(row?.writeId)),
            Effect.mapError(
              failed("This computer's queued writes could not be read."),
            ),
          ),
      writesQueued: (owner) =>
        queuedRows(leadOwnerId(owner)).pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (row) =>
              decodeQueuedWrite(row.writeJson).pipe(
                Effect.map(
                  (write): QueuedWrite => ({ writeId: row.writeId, write }),
                ),
                Effect.mapError(
                  failed("A write this computer queued does not read."),
                ),
              ),
            ),
          ),
        ),
      writeSent: (writeId) =>
        database.db
          .delete(outerLeadWriteOutbox)
          .where(eq(outerLeadWriteOutbox.writeId, writeId))
          .run()
          .pipe(
            Effect.asVoid,
            Effect.mapError(
              failed("A queued write could not be marked as sent."),
            ),
          ),
      woken: (owner) =>
        waitingOf(leadOwnerId(owner)).pipe(
          Effect.flatMap((held) => Queue.take(held.wakes)),
        ),
      setAsideUndone: (owner) =>
        waitingOf(leadOwnerId(owner)).pipe(
          Effect.flatMap((held) => Queue.offer(held.undone, undefined)),
          Effect.asVoid,
        ),
      nextSetAsideUndone: (owner) =>
        waitingOf(leadOwnerId(owner)).pipe(
          Effect.flatMap((held) => Queue.take(held.undone)),
        ),
      marks: (owner) =>
        waitingOf(leadOwnerId(owner)).pipe(Effect.map((held) => held.marks)),
      rolledBack: (owner) =>
        waitingOf(leadOwnerId(owner)).pipe(
          Effect.map((held) => held.rolledBack),
        ),
      settle: (owner, state, since) =>
        waitingOf(leadOwnerId(owner)).pipe(
          Effect.map((held) => {
            held.blocked = state.blocked
            if (state.pending || since === undefined || held.marks === since)
              held.pending = state.pending
          }),
        ),
      ownersWaiting: PubSub.subscribe(owners),
    })
  }),
)

type PendingRow = {
  readonly logSequence: number
  readonly recordJson: string
}

const batchOf = (rows: ReadonlyArray<PendingRow>) => {
  const taken: Array<PendingRow> = []
  let bytes = 0
  for (const row of rows) {
    const size = Buffer.byteLength(row.recordJson, "utf8")
    if (taken.length > 0 && bytes + size > BATCH_BYTES) break
    taken.push(row)
    bytes += size
  }
  return taken
}

type Sent =
  | { readonly kind: "drained" }
  | { readonly kind: "more"; readonly through: number }
  | { readonly kind: "retry"; readonly why: string }
  | { readonly kind: "blocked"; readonly why: string }

const CONTENT_NOT_HERE = "this computer does not hold that content"

const FOLDER_UPLOAD_AGAIN_MILLIS = 30_000

const SPACE_RULES_KEY = /^space\/([^/]+)\/rules$/u

const coalescedKey = (key: string) =>
  leadFolderOfHeadKey(key) !== undefined || SPACE_RULES_KEY.test(key)

const decodeHeadEntry = Schema.decodeUnknownOption(
  Schema.Struct({ entry: Schema.String }),
)

const decodeRulesVersion = Schema.decodeUnknownOption(
  Schema.Struct({ versionId: Schema.String }),
)

const rulesVersionOf = (write: LeadWrite) =>
  SPACE_RULES_KEY.test(write.body.key)
    ? Option.getOrUndefined(
        Option.map(
          decodeRulesVersion(write.body.value),
          (one) => one.versionId,
        ),
      )
    : undefined

const REFUSED_AGAIN_MILLIS = 5_000
const CONTENT_MISSING_TRIES_MAX = 24
const FOLDER_UPLOAD_TRIES_MAX = 40
const ADDRESSES_KEPT = 200_000

export const settleLeadRecordAnswers = (
  owner: LeadOwner,
  answered: ReadonlyArray<{
    readonly recordId: string
    readonly revision: number
    readonly setAside: string | null
  }>,
) =>
  Effect.gen(function* () {
    if (answered.length === 0) return true
    const database = yield* SqliteGatewayDatabase
    const sender = yield* LeadRecordSender
    const id = leadOwnerId(owner)
    return yield* withSqliteTransaction(
      Effect.gen(function* () {
        const unfolded: Array<{ recordId: string; reason: string }> = []
        for (const one of answered) {
          const settled = yield* settleRecordRow(database, one)
          if (settled !== null) unfolded.push(settled)
        }
        const undone: Array<UndoneInCommit> = []
        const refolded = new Set<string>()
        for (const one of unfolded) {
          const undoing = yield* undoSetAsideInCommit(database, one, refolded)
          if (Option.isSome(undoing)) undone.push(undoing.value)
        }
        return undone
      }),
      database,
    ).pipe(
      Effect.map(
        (undone): Option.Option<ReadonlyArray<UndoneInCommit>> =>
          Option.some(undone),
      ),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause))
            return yield* Effect.failCause(cause)
          yield* Effect.logWarning(
            "The Task could not be rebuilt in the commit that reconciles its records. Its receipts will be retried.",
            { owner: id, cause: Cause.pretty(cause) },
          )
          return Option.none<ReadonlyArray<UndoneInCommit>>()
        }),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(false),
          onSome: (undone) =>
            Effect.forEach(undone, afterSetAsideUndone, {
              discard: true,
            }).pipe(
              Effect.andThen(
                undone.length > 0 ? sender.setAsideUndone(owner) : Effect.void,
              ),
              Effect.as(true),
            ),
        }),
      ),
    )
  })

export const runLeadRecordSender = (
  owner: LeadOwner,
  mayAppend: Effect.Effect<boolean>,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const sender = yield* LeadRecordSender
    const client = (yield* LeadClients).of(owner)
    const signer = yield* LeadSigner
    const self = (yield* (yield* LocalComputerIdentity).current()).computerId
    const id = leadOwnerId(owner)
    const folderPuts = Option.map(yield* openLeadFolderStore, (store) =>
      makeFolderClosurePuts(store, database),
    )
    if (Option.isSome(folderPuts))
      yield* folderPuts.value.passedBefore(
        (yield* sender
          .writesQueued(owner)
          .pipe(
            Effect.orElseSucceed((): ReadonlyArray<QueuedWrite> => []),
          )).flatMap((one) => one.write.body.content),
      )
    if (yield* gatewayUpdateProbation) {
      yield* sender.settle(owner, {
        pending: true,
        blocked:
          "This computer is on update probation; its records wait until the update is kept.",
      })
      yield* Effect.logInfo(
        "This computer is on update probation, so its records wait until the update is kept.",
        { owner: id },
      )
      return yield* Effect.never
    }
    const settleAnswers = (
      answered: ReadonlyArray<{
        readonly recordId: string
        readonly revision: number
        readonly setAside: string | null
      }>,
    ) => settleLeadRecordAnswers(owner, answered)
    const atLead = new Set<string>()
    let caughtUp = false
    let catchingUp = false
    let leadSeen: string | null | undefined
    const contentAtLead = (address: string) =>
      Effect.gen(function* () {
        if (atLead.has(address)) return Option.none<string>()
        const bytes = yield* storedJournalContentBytes(database, address)
        if (bytes === undefined) return Option.some(CONTENT_NOT_HERE)
        let offset = 0
        for (;;) {
          const answer = yield* client.put({
            address,
            size: bytes.length,
            offset,
            bytes: bytes.slice(offset, offset + CONTENT_PIECE_BYTES),
          })
          if (answer.outcome === "held") {
            if (answer.complete) {
              if (atLead.size >= ADDRESSES_KEPT) atLead.clear()
              atLead.add(address)
              return Option.none<string>()
            }
            if (answer.held <= offset)
              return Option.some("the lead took none of the piece sent")
            offset = answer.held
            continue
          }
          if (
            answer.reason === "offset_mismatch" &&
            answer.held !== undefined
          ) {
            offset = answer.held
            continue
          }
          return Option.some(`${answer.reason}: ${answer.message}`)
        }
      })
    let wakeDueAt = Number.POSITIVE_INFINITY
    const rescheduled = yield* Queue.sliding<void>(1)
    const copyHolds = (writeId: string) =>
      database.db
        .select({ revision: outerLeadFeed.revision })
        .from(outerLeadFeed)
        .where(
          and(eq(outerLeadFeed.owner, id), eq(outerLeadFeed.itemId, writeId)),
        )
        .get()
        .pipe(Effect.map((row) => row !== undefined))
    const wakeAfter = (millis: number) =>
      Effect.gen(function* () {
        const due = (yield* Clock.currentTimeMillis) + millis
        if (due >= wakeDueAt) return
        wakeDueAt = due
        yield* Queue.offer(rescheduled, undefined)
      })
    yield* Effect.forkChild(
      Effect.forever(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          if (wakeDueAt === Number.POSITIVE_INFINITY)
            return yield* Queue.take(rescheduled)
          if (wakeDueAt > now)
            return yield* Effect.raceFirst(
              Effect.sleep(Duration.millis(wakeDueAt - now)),
              Queue.take(rescheduled),
            )
          wakeDueAt = Number.POSITIVE_INFINITY
          return yield* sender.wake(owner)
        }),
      ),
    )
    const foldersAtLead = new Set<string>()
    const folderAtLead = (root: string) => {
      if (foldersAtLead.size >= ADDRESSES_KEPT) foldersAtLead.clear()
      foldersAtLead.add(root)
    }
    const uploadingKeys = new Set<string>()
    const uploadAgainAt = new Map<string, number>()
    const uploadTries = new Map<string, number>()
    const uploadsGivenUp = new Map<string, string>()
    const uploadFolder = (key: string, root: string) =>
      Effect.gen(function* () {
        if (Option.isNone(folderPuts)) return
        const left = yield* folderPuts.value
          .putClosure(client.put, key, root)
          .pipe(
            Effect.catch((failed) =>
              Effect.succeed(Option.some(failed.message)),
            ),
          )
        if (Option.isNone(left)) {
          folderAtLead(root)
          uploadAgainAt.delete(root)
          uploadTries.delete(root)
        } else {
          const tries =
            (uploadTries.get(root) ?? 0) +
            ((yield* client.lead) === null ? 0 : 1)
          if (tries >= FOLDER_UPLOAD_TRIES_MAX) {
            uploadTries.delete(root)
            uploadsGivenUp.set(key, left.value)
            return
          }
          uploadTries.set(root, tries)
          uploadAgainAt.set(
            root,
            (yield* Clock.currentTimeMillis) + FOLDER_UPLOAD_AGAIN_MILLIS,
          )
          yield* wakeAfter(FOLDER_UPLOAD_AGAIN_MILLIS)
          yield* Effect.logInfo(
            "A Folder version's files have not all reached the lead yet; its head write waits for them, records do not, and they are sent again shortly.",
            { owner: id, key, root, why: left.value },
          )
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => uploadingKeys.delete(key)).pipe(
            Effect.andThen(sender.wake(owner)),
          ),
        ),
      )
    type WriteContent =
      | { readonly kind: "ready" }
      | { readonly kind: "uploading" }
      | { readonly kind: "waits"; readonly why: string }
    const contentOfWrite = (key: string, content: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (
          leadFolderOfHeadKey(key) !== undefined &&
          !(yield* client.keepsFiles)
        ) {
          if (Option.isSome(folderPuts))
            for (const address of content)
              if (!(yield* folderPuts.value.holds(address)))
                return {
                  kind: "waits",
                  why: "this computer does not hold the Folder version's files",
                } satisfies WriteContent
          return { kind: "ready" } satisfies WriteContent
        }
        let uploading = false
        for (const address of content) {
          const journal = yield* contentAtLead(address)
          if (Option.isNone(journal)) continue
          if (journal.value !== CONTENT_NOT_HERE || Option.isNone(folderPuts))
            return { kind: "waits", why: journal.value } satisfies WriteContent
          if (foldersAtLead.has(address)) continue
          uploading = true
          if (
            !uploadingKeys.has(key) &&
            (uploadAgainAt.get(address) ?? 0) <=
              (yield* Clock.currentTimeMillis)
          ) {
            uploadingKeys.add(key)
            yield* Effect.forkChild(uploadFolder(key, address))
          }
        }
        return (
          uploading ? { kind: "uploading" } : { kind: "ready" }
        ) satisfies WriteContent
      })
    const answeredVersions = new Map<
      string,
      {
        readonly sent: string
        readonly sentOn: string | null
        readonly version: string
        readonly rulesVersion: string | undefined
      }
    >()
    const followsAnswered = (
      key: string,
      write: LeadWrite,
      chained: string | null,
    ) =>
      Effect.gen(function* () {
        const answered = answeredVersions.get(key)
        if (answered === undefined) return undefined
        if (answered.sent === chained) return answered.version
        const rulesVersion = rulesVersionOf(write)
        if (
          answered.sentOn !== chained ||
          answered.rulesVersion === undefined ||
          rulesVersion === undefined
        )
          return undefined
        const newer =
          rulesVersion === answered.rulesVersion ||
          (yield* descendsFrom(database, {
            versionId: rulesVersion,
            ancestor: answered.rulesVersion,
          }).pipe(Effect.orElseSucceed(() => false)))
        return newer ? answered.version : undefined
      })
    const missingTries = new Map<string, number>()
    const forgetLead = Effect.gen(function* () {
      atLead.clear()
      foldersAtLead.clear()
      uploadAgainAt.clear()
      caughtUp = false
      if (Option.isSome(folderPuts)) yield* folderPuts.value.forget
    })
    const leadNow = Effect.gen(function* () {
      const lead = yield* client.lead
      if (leadSeen !== undefined && lead !== leadSeen) {
        yield* forgetLead
        yield* Effect.logInfo(
          "This computer reaches another lead now, so it checks again what that lead holds before it skips any content.",
          { owner: id, lead, before: leadSeen },
        )
      }
      leadSeen = lead
    })
    const settlingKeys = new Set<string>()
    const settleAgainAt = new Map<string, number>()
    const recordsAhead = (write: LeadWrite) =>
      Effect.gen(function* () {
        const key = write.body.key
        if (leadFolderOfHeadKey(key) !== undefined) {
          const named = decodeHeadEntry(write.body.value)
          if (Option.isNone(named)) return false
          const row = yield* database.db
            .select({ state: outerRecords.state })
            .from(outerRecords)
            .where(eq(outerRecords.recordId, named.value.entry))
            .get()
          return row?.state === "pending"
        }
        const space = SPACE_RULES_KEY.exec(key)?.[1]
        if (space === undefined) return false
        const row = yield* database.db
          .select({ recordId: outerRecords.recordId })
          .from(outerRecords)
          .where(
            and(
              eq(outerRecords.owner, id),
              gte(outerRecords.position, RECORD_PENDING_POSITION),
              eq(outerRecords.authorComputerId, self),
              eq(outerRecords.state, "pending"),
              eq(outerRecords.scopeKind, "space"),
              eq(outerRecords.scopeIdentityId, space),
            ),
          )
          .limit(1)
          .get()
        return row !== undefined
      })
    const settleRefused = (key: string, refused: RefusedHeadWrite) =>
      Effect.gen(function* () {
        const handler = (yield* RefusedHeadWrites).find((one) => one.owns(key))
        if (handler === undefined) return
        yield* Effect.logInfo(
          "The lead refused a head this computer moved, as moved; this computer settles it with the head that won.",
          { owner: id, key, write: refused.sent.id },
        )
        const settled = yield* handler.settle(refused)
        if (settled.kind === "settled") {
          settleAgainAt.delete(key)
          return
        }
        settleAgainAt.set(
          key,
          (yield* Clock.currentTimeMillis) + REFUSED_AGAIN_MILLIS,
        )
        yield* wakeAfter(REFUSED_AGAIN_MILLIS)
        yield* Effect.logInfo(
          "A head this computer moved was refused by its lead as moved, and settling it waits; it is tried again shortly.",
          { owner: id, key, why: settled.why },
        )
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => settlingKeys.delete(key)).pipe(
            Effect.andThen(sender.wake(owner)),
          ),
        ),
      )
    const dropWrite = (
      key: string,
      settled: ReadonlyArray<QueuedWrite>,
      why: string,
    ) =>
      Effect.gen(function* () {
        for (const done of settled) yield* sender.writeSent(done.writeId)
        const handler = (yield* RefusedHeadWrites).find((one) => one.owns(key))
        const last = settled.at(-1)
        if (handler !== undefined && last !== undefined)
          yield* handler.drop({ owner, key, writeId: last.writeId, why })
        else {
          const folderId = leadFolderOfHeadKey(key)
          if (folderId !== undefined)
            yield* withSqliteTransaction(
              followFolderHeadObject(database, { owner: id, folderId }),
              database,
            ).pipe(Effect.ignore)
        }
        yield* Effect.logWarning(
          `This computer stopped sending a write to its lead: ${why}; the object stays as the lead holds it.`,
          { owner: id, write: last?.writeId, key },
        )
      })
    const sendWrites = Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis
      for (const [root, at] of uploadAgainAt)
        if (at <= startedAt) uploadAgainAt.delete(root)
      const queued = yield* sender.writesQueued(owner)
      const newest = new Map<string, QueuedWrite>()
      for (const one of queued)
        if (coalescedKey(one.write.body.key))
          newest.set(one.write.body.key, one)
      const heldKeys = new Set<string>()
      let holds: string | undefined
      const retryLater = (key: string) =>
        Effect.gen(function* () {
          settleAgainAt.set(
            key,
            (yield* Clock.currentTimeMillis) + REFUSED_AGAIN_MILLIS,
          )
          yield* wakeAfter(REFUSED_AGAIN_MILLIS)
        })
      for (const one of queued) {
        const key = one.write.body.key
        const coalesced = coalescedKey(key)
        if (coalesced && newest.get(key)?.writeId !== one.writeId) continue
        if (heldKeys.has(key)) continue
        const before = coalesced
          ? queued.filter(
              (other) =>
                other.write.body.key === key && other.writeId !== one.writeId,
            )
          : []
        if (yield* copyHolds(one.writeId)) {
          for (const done of [...before, one])
            yield* sender.writeSent(done.writeId)
          continue
        }
        if (
          coalesced &&
          (settlingKeys.has(key) ||
            (settleAgainAt.get(key) ?? 0) > (yield* Clock.currentTimeMillis) ||
            (yield* recordsAhead(one.write)))
        )
          continue
        const gaveUp = uploadsGivenUp.get(key)
        if (gaveUp !== undefined) {
          uploadsGivenUp.delete(key)
          yield* dropWrite(
            key,
            [...before, one],
            `its Folder files could not all be sent to the lead after ${FOLDER_UPLOAD_TRIES_MAX} tries (${gaveUp})`,
          )
          continue
        }
        const unsent = yield* contentOfWrite(key, one.write.body.content)
        if (unsent.kind === "uploading") continue
        if (unsent.kind === "waits") {
          if (coalesced) {
            yield* retryLater(key)
            yield* Effect.logInfo(
              "A queued write's content has not reached the lead yet; that write is tried again shortly, and this computer's other writes and records go meanwhile.",
              { owner: id, key, write: one.writeId, why: unsent.why },
            )
            continue
          }
          heldKeys.add(key)
          holds ??= `the write ${one.writeId} waits: ${unsent.why}`
          continue
        }
        const chained = (before[0] ?? one).write.body.expected
        const expected = !coalesced
          ? one.write.body.expected
          : ((yield* followsAnswered(key, one.write, chained)) ?? chained)
        const write =
          expected === one.write.body.expected
            ? one.write
            : yield* signer.write({ ...one.write.body, expected })
        const answer = yield* client.writeQueued({ write })
        const settled = [...before, one]
        if (answer.outcome === "written") {
          missingTries.delete(key)
          if (coalesced)
            answeredVersions.set(key, {
              sent: one.writeId,
              sentOn: expected,
              version: answer.version,
              rulesVersion: rulesVersionOf(one.write),
            })
          if (coalesced || (yield* copyHolds(write.id)))
            for (const done of settled) yield* sender.writeSent(done.writeId)
          const folderId = leadFolderOfHeadKey(key)
          if (folderId !== undefined)
            yield* withSqliteTransaction(
              followFolderHeadObject(database, {
                owner: id,
                folderId,
                neverBack: true,
              }),
              database,
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "This computer could not follow its Folder's head after the lead took its write.",
                  { key, cause: Cause.pretty(cause) },
                ),
              ),
            )
          if (settled.length > 1)
            yield* Effect.logInfo(
              "This computer sent only the newest of the writes it queued for one object.",
              {
                code: "lead_writes_coalesced",
                owner: id,
                key,
                queued: settled.length,
              },
            )
          continue
        }
        if (answer.reason === "content_missing") {
          yield* forgetLead
          const tries = (missingTries.get(key) ?? 0) + 1
          if (tries < CONTENT_MISSING_TRIES_MAX) {
            missingTries.set(key, tries)
            if (coalesced) {
              yield* retryLater(key)
              yield* Effect.logInfo(
                "The lead lacks content a queued write names; this computer sends that content again, and its other writes and records go meanwhile.",
                { owner: id, key, write: one.writeId, tries },
              )
              continue
            }
            heldKeys.add(key)
            holds ??= `the write ${one.writeId} waits: ${answer.reason}: ${answer.message}`
            continue
          }
          missingTries.delete(key)
          yield* dropWrite(
            key,
            settled,
            `the lead lacked content it names after ${CONTENT_MISSING_TRIES_MAX} tries (${answer.message})`,
          )
          continue
        }
        if (KEPT_WRITE_REFUSALS.has(answer.reason))
          return Option.some(
            `the write ${one.writeId} waits: ${answer.reason}: ${answer.message}`,
          )
        answeredVersions.delete(key)
        if (
          answer.reason === "version_moved" &&
          (yield* RefusedHeadWrites).some((handler) => handler.owns(key))
        ) {
          settlingKeys.add(key)
          yield* Effect.forkChild(
            settleRefused(key, {
              owner,
              key,
              sent: write,
              current: answer.current,
            }),
          )
          continue
        }
        for (const done of settled) yield* sender.writeSent(done.writeId)
        yield* Effect.logWarning(
          "The lead refused a write this computer queued in a commit for good; the object stays as the lead holds it.",
          {
            owner: id,
            write: one.writeId,
            key,
            coalesced: settled.length,
            reason: answer.reason,
            message: answer.message,
          },
        )
      }
      return Option.fromNullishOr(holds)
    })
    const sendAfter = (through: number) =>
      Effect.gen(function* () {
        if (!(yield* mayAppend))
          return {
            kind: "retry",
            why: "this computer neither leads nor follows a lead now",
          } satisfies Sent
        yield* leadNow
        const rows = batchOf(
          yield* pendingRows(database, {
            owner: id,
            self,
            after: through,
            limit: LEAD_MAX_APPEND,
          }),
        )
        const writesWait = yield* sendWrites
        if (Option.isSome(writesWait))
          return { kind: "retry", why: writesWait.value } satisfies Sent
        if (rows.length === 0) return { kind: "drained" } satisfies Sent
        const decoded = []
        for (const row of rows)
          decoded.push(yield* decodeStoredRecord(row.recordJson))
        const records = []
        let waitsFor: string | undefined
        let missingHere: string | undefined
        for (const record of decoded) {
          for (const address of record.body.content) {
            const put = yield* contentAtLead(address)
            if (Option.isSome(put)) {
              if (put.value === CONTENT_NOT_HERE) {
                missingHere = record.id
                continue
              }
              waitsFor = `record ${record.id} waits for its content ${address}: ${put.value}`
              break
            }
          }
          if (waitsFor !== undefined) break
          // Only the lead can decide whether these signed bytes take effect.
          // Offer the header even when this computer lost a named attachment.
          records.push(record)
          if (missingHere === record.id) break
        }
        if (records.length === 0)
          return {
            kind: "retry",
            why: waitsFor ?? "no record of the batch could be sent",
          } satisfies Sent
        const answer = yield* client.append({ records })
        if (answer.outcome !== "appended")
          return {
            kind: "retry",
            why: `${answer.reason}: ${answer.message}`,
          } satisfies Sent
        let reached = through
        const answered: Array<{
          readonly recordId: string
          readonly revision: number
          readonly setAside: string | null
        }> = []
        let stopped: Sent | undefined
        for (const [index, outcome] of answer.outcomes.entries()) {
          if (
            outcome.outcome === "accepted" ||
            outcome.outcome === "set_aside"
          ) {
            reached = rows[index]?.logSequence ?? reached
            answered.push({
              recordId: outcome.id,
              revision: outcome.revision,
              setAside: outcome.outcome === "set_aside" ? outcome.reason : null,
            })
            continue
          }
          if (outcome.outcome === "not_tried") break
          if (outcome.reason === "content_missing")
            for (const address of decoded.find(
              (record) => record.id === outcome.id,
            )?.body.content ?? [])
              atLead.delete(address)
          const why = `record ${outcome.id} was refused ${outcome.reason}: ${outcome.message}`
          stopped =
            (outcome.id === missingHere &&
              outcome.reason === "content_missing") ||
            NEVER_TAKEN.has(outcome.reason)
              ? { kind: "blocked", why }
              : { kind: "retry", why }
          break
        }
        if (!(yield* settleAnswers(answered)))
          return {
            kind: "retry",
            why: "a record the lead set aside could not be undone in the commit that settles it",
          } satisfies Sent
        if (stopped !== undefined) return stopped
        return reached === through
          ? ({
              kind: "retry",
              why: "the lead tried none of them",
            } satisfies Sent)
          : ({ kind: "more", through: reached } satisfies Sent)
      })
    let othersAfter = 0
    let othersSwept = -1
    const offerOthers = Effect.gen(function* () {
      const rolledBack = yield* sender.rolledBack(owner)
      if (rolledBack !== othersSwept) {
        othersSwept = rolledBack
        othersAfter = 0
      }
      if (!(yield* mayAppend)) return false
      const rows = batchOf(
        yield* pendingRows(database, {
          owner: id,
          self,
          after: othersAfter,
          limit: LEAD_MAX_APPEND,
          authors: "others",
        }),
      )
      const last = rows.at(-1)
      if (last === undefined) return false
      const records = []
      const lacking = new Set<string>()
      for (const row of rows) {
        const record = yield* decodeStoredRecord(row.recordJson)
        if (lacking.has(record.body.author)) continue
        let ready = true
        for (const address of record.body.content) {
          const missing = yield* contentAtLead(address)
          if (Option.isSome(missing) && missing.value !== CONTENT_NOT_HERE) {
            ready = false
            break
          }
        }
        if (ready) records.push(record)
        else lacking.add(record.body.author)
      }
      if (records.length > 0) {
        const answer = yield* client.append({ records })
        if (answer.outcome !== "appended") return false
        const answered = answer.outcomes.flatMap((outcome) =>
          outcome.outcome === "accepted" || outcome.outcome === "set_aside"
            ? [
                {
                  recordId: outcome.id,
                  revision: outcome.revision,
                  setAside:
                    outcome.outcome === "set_aside" ? outcome.reason : null,
                },
              ]
            : [],
        )
        if (!(yield* settleAnswers(answered))) return false
        const left = records.length - answered.length
        if (left > 0 || lacking.size > 0)
          yield* Effect.logInfo(
            "Records of other computers that a roll-back set waiting again were offered to the lead; some were not taken and wait for their authors.",
            {
              code: "others_records_offered",
              owner: id,
              offered: records.length,
              taken: answered.length,
              authorsLackingContent: [...lacking],
            },
          )
      }
      othersAfter = last.logSequence
      return true
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "Records of other computers that a roll-back set waiting again could not be offered to the lead.",
              { owner: id, cause: Cause.pretty(cause) },
            ).pipe(Effect.as(false)),
      ),
    )
    const folderCatchUp = Effect.gen(function* () {
      if (Option.isNone(folderPuts)) return true
      if (!(yield* client.keepsFiles)) return true
      let complete = true
      for (const { folderId, root } of yield* folderHeadRootsOf(database, id)) {
        if (!(yield* folderPuts.value.holds(root))) continue
        yield* folderPuts.value.passedBefore([root])
        const left = yield* folderPuts.value
          .putClosure(client.put, leadFolderHeadKey(folderId), root)
          .pipe(
            Effect.catch((failed) =>
              Effect.succeed(Option.some(failed.message)),
            ),
          )
        if (Option.isNone(left)) folderAtLead(root)
        else {
          complete = false
          yield* Effect.logInfo(
            "A Folder's current files could not all reach the lead yet; this computer tries again in a minute.",
            { owner: id, folderId, why: left.value },
          )
        }
      }
      return complete
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "This computer's Folders could not be compared with what its lead holds.",
              { owner: id, cause: Cause.pretty(cause) },
            ).pipe(Effect.as(false)),
      ),
    )
    const catchUpFolders = folderCatchUp.pipe(
      Effect.flatMap((complete) =>
        complete
          ? Effect.sync(() => {
              caughtUp = true
            })
          : Effect.sleep(Duration.millis(FOLDER_UPLOAD_AGAIN_MILLIS * 2)).pipe(
              Effect.andThen(sender.wake(owner)),
            ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          catchingUp = false
        }),
      ),
    )
    let through = 0
    let failures = 0
    let since = yield* sender.marks(owner)
    for (;;) {
      if (through === 0) since = yield* sender.marks(owner)
      const sent = yield* sendAfter(through).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.succeed<Sent>({
                kind: "retry",
                why: Cause.pretty(cause).split("\n")[0] ?? "",
              }),
        ),
      )
      if (sent.kind === "more") {
        through = sent.through
        failures = 0
        continue
      }
      through = 0
      if (sent.kind === "drained") {
        failures = 0
        if (yield* offerOthers) continue
        if (!caughtUp && !catchingUp && !(yield* client.inProcess)) {
          catchingUp = true
          yield* Effect.forkChild(catchUpFolders)
        }
        yield* sender.settle(
          owner,
          { pending: false, blocked: undefined },
          since,
        )
        if ((yield* sender.marks(owner)) === since) yield* sender.woken(owner)
        continue
      }
      if (sent.kind === "blocked") {
        yield* sender.settle(owner, { pending: true, blocked: sent.why })
        yield* Effect.logWarning(
          "This computer's records cannot reach its lead until the cause is gone.",
          { owner: id, why: sent.why },
        )
        yield* Effect.raceFirst(
          Effect.sleep(BLOCKED_RETRY),
          sender.woken(owner),
        )
        continue
      }
      failures += 1
      yield* Effect.logDebug("This computer's records wait for its lead.", {
        owner: id,
        why: sent.why,
      })
      yield* Effect.raceFirst(
        Effect.sleep(
          Duration.millis(
            BACKOFF_MILLIS[Math.min(failures, BACKOFF_MILLIS.length) - 1] ??
              5_000,
          ),
        ),
        sender.woken(owner),
      )
    }
  })
