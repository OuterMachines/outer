import type { GatewayUnknownValue } from "@outer/gate"
import {
  leadConnectionKey,
  leadOwnerId,
  leadTaskOfHolderKey,
  type LeadObject,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LeadConnectionGotSchema,
  type LeadConnectionPut,
  type LeadConnectionVerb,
} from "@outer/gate/contracts/lead-connection"
import {
  LeadAppendAnswerSchema,
  LeadBackfillAnswerSchema,
  LeadOpenAnswerSchema,
  LeadReadAnswerSchema,
  LeadWriteAnswerSchema,
  type LeadAppend,
  type LeadAppendAnswer,
  type LeadBackfillAnswer,
  LeadGetAnswerSchema,
  LeadPutAnswerSchema,
  type LeadGetAnswer,
  type LeadOpen,
  type LeadOpenAnswer,
  type LeadPutAnswer,
  type LeadRead,
  type LeadReadAnswer,
  type LeadWriteAnswer,
} from "@outer/gate/contracts/lead-verbs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Result,
  Schema,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import {
  LeadClients,
  LeadOutcomeUnknown,
  inProcessLeadClientsLayer,
  type LeadPlaced,
  type OwnerLeadClient,
} from "#outer/lead/lead-client"
import type { LeadLink } from "#outer/lead/lead-connection-dial"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadWaitForbidden, PersonWaitsForLead } from "#outer/lead/person-waits"
import { leadFeedMoved } from "#outer/lead/lead-feed-moved"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { LeadRecordSender } from "#outer/lead/lead-record-sender"
import { LeadSettingsHere } from "#outer/lead/lead-ports"
import { LeadReplica } from "#outer/lead/lead-replica"
import { LeadError } from "#outer/lead/lead-service"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { outerRecords } from "#outer/lead/records-schema"
import { and, eq } from "drizzle-orm"

const RECORDS_SENT_EVERY = Duration.millis(250)

const HELD_WITHIN = Duration.seconds(10)
const RESEND_AFTER = Duration.seconds(2)
const PERSON_ANSWERED_WITHIN = Duration.seconds(2)
const RESENDS = 3
const QUEUED_FIRST_WITHIN = Duration.seconds(10)
const QUEUED_FIRST =
  "A write this computer queued earlier for the same object has not reached the lead yet, and a later write never goes ahead of it."

const AWAY =
  "No lead of this owner is in reach of this computer, so it cannot change the owner's feed now."

const decodeAppendAnswer = Schema.decodeUnknownOption(LeadAppendAnswerSchema)
const decodeWriteAnswer = Schema.decodeUnknownOption(LeadWriteAnswerSchema)
const decodeOpenAnswer = Schema.decodeUnknownOption(LeadOpenAnswerSchema)
const decodeReadAnswer = Schema.decodeUnknownOption(LeadReadAnswerSchema)
const decodeBackfillAnswer = Schema.decodeUnknownOption(
  LeadBackfillAnswerSchema,
)
const decodePutAnswer = Schema.decodeUnknownOption(LeadPutAnswerSchema)
const decodeGot = Schema.decodeUnknownOption(LeadConnectionGotSchema)
const decodeGetOther = Schema.decodeUnknownOption(LeadGetAnswerSchema)
const decodeGetAnswer = (
  value: GatewayUnknownValue,
): Option.Option<LeadGetAnswer> => {
  const got = decodeGot(value)
  if (Option.isNone(got)) return decodeGetOther(value)
  return Option.map(
    Result.getSuccess(Base64.decode(got.value.bytes)),
    (bytes): LeadGetAnswer => ({ ...got.value, bytes }),
  )
}

const awayAppend = (
  request: LeadAppend,
  message: string,
): LeadAppendAnswer => ({
  outcome: "appended",
  outcomes: request.records.map((record) => ({
    id: record.id,
    outcome: "refused",
    reason: "not_lead",
    message,
  })),
})

const awayWrite = (message: string): LeadWriteAnswer => ({
  outcome: "refused",
  reason: "not_lead",
  message,
})

const SENT_WRITES_KEPT = 4096

export const routedLeadClientsLayer = Layer.effect(
  LeadClients,
  Effect.gen(function* () {
    const local = yield* LeadClients
    const connections = yield* LeadConnections
    const replica = yield* LeadReplica
    const sender = yield* LeadRecordSender
    const database = yield* SqliteGatewayDatabase
    const settings = yield* Effect.serviceOption(LeadSettingsHere)
    const moved = yield* leadFeedMoved(database)
    const computer = local.computer
    const sentWrites = new Map<string, Map<string, LeadObject>>()
    const sentOf = (owner: LeadOwner) => {
      const id = leadOwnerId(owner)
      const known = sentWrites.get(id)
      if (known !== undefined) return known
      const made = new Map<string, LeadObject>()
      sentWrites.set(id, made)
      return made
    }
    const noteSent = (owner: LeadOwner, object: LeadObject) => {
      const sent = sentOf(owner)
      const known = sent.get(object.key)
      if (known === undefined && sent.size >= SENT_WRITES_KEPT) {
        const oldest = sent.keys().next()
        if (oldest.done !== true) sent.delete(oldest.value)
      }
      if (known === undefined || (known.revision ?? 0) < (object.revision ?? 0))
        sent.set(object.key, object)
    }
    yield* Effect.forkScoped(
      Effect.scoped(
        Effect.gen(function* () {
          const rollbacks = yield* replica.rolledBack
          for (;;) sentWrites.delete(yield* PubSub.take(rollbacks))
        }),
      ),
    )
    const withSent = (
      owner: LeadOwner,
      request: LeadRead,
      answer: LeadReadAnswer,
    ): LeadReadAnswer => {
      const sent = sentWrites.get(leadOwnerId(owner))
      if (answer.outcome !== "read" || sent === undefined || sent.size === 0)
        return answer
      const objects = answer.objects.map((object) => {
        const newer = sent.get(object.key)
        if (newer === undefined) return object
        if ((object.revision ?? 0) >= (newer.revision ?? 0)) {
          sent.delete(object.key)
          return object
        }
        return newer
      })
      if (!("prefix" in request)) return { ...answer, objects }
      const listed = new Set(objects.map((object) => object.key))
      const added = [...sent.values()].filter(
        (object) =>
          object.key.startsWith(request.prefix) && !listed.has(object.key),
      )
      return { ...answer, objects: [...objects, ...added] }
    }
    const copyHolds = (owner: LeadOwner, writeId: string) =>
      database.db
        .select({ revision: outerLeadFeed.revision })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, leadOwnerId(owner)),
            eq(outerLeadFeed.itemId, writeId),
          ),
        )
        .get()
        .pipe(
          Effect.map((row) => row !== undefined),
          Effect.orElseSucceed(() => false),
        )
    const heldAtLeast = (owner: LeadOwner, link: LeadLink, revision: number) =>
      Effect.scoped(
        Effect.gen(function* () {
          const signals = yield* PubSub.subscribe(moved)
          for (;;) {
            const held = yield* replica.held(owner)
            if (held.revision >= revision) return
            yield* PubSub.take(signals)
          }
        }),
      ).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
        Effect.raceFirst(Effect.as(Deferred.await(link.closed), false)),
        Effect.timeoutOption(HELD_WITHIN),
        Effect.flatMap((held) =>
          Option.getOrElse(held, () => false)
            ? Effect.void
            : Effect.logWarning(
                "This computer's copy of the feed did not reach a revision the lead answered, so a read here may not show it yet.",
                { owner: leadOwnerId(owner), revision },
              ),
        ),
      )
    const behindQueued = (owner: LeadOwner, key: string) =>
      Effect.gen(function* () {
        for (;;) {
          if (Option.isNone(yield* sender.queuedWrite(owner, key))) return
          yield* sender.wake(owner)
          yield* Effect.sleep(RECORDS_SENT_EVERY)
        }
      }).pipe(
        Effect.timeoutOption(QUEUED_FIRST_WITHIN),
        Effect.map(Option.isSome),
      )
    const remote = <A>(
      owner: LeadOwner,
      verb: LeadConnectionVerb,
      payload: GatewayUnknownValue,
      decode: (value: GatewayUnknownValue) => Option.Option<A>,
      away: (message: string) => A,
      revisionOf: (answer: A) => number,
      legacy?: {
        readonly address: LeadOpen["address"]
        readonly use: LeadOpen["use"]
      } | null,
    ) =>
      Effect.gen(function* () {
        const link = yield* connections.linkOf(owner)
        if (Option.isNone(link)) return away(AWAY)
        const older = link.value.welcome.protocol < 6
        if (older && legacy === null)
          return away("This channel needs a protocol 6 lead.")
        const answered = yield* link.value
          .request(verb, older && legacy ? legacy : payload)
          .pipe(Effect.result)
        if (answered._tag === "Failure") {
          const failure = answered.failure
          if (failure._tag === "LeadLinkClosed")
            return away(
              `The connection to the lead closed before this computer sent the ${verb}: ${failure.message}`,
            )
          if (failure._tag === "LeadLinkOutcomeUnknown")
            return yield* new LeadOutcomeUnknown({
              message: `${failure.message} Send the same signed ${verb} again, or read again.`,
            })
          return yield* new LeadError({
            message: `The lead answered the ${verb} with ${failure.code}: ${failure.message}`,
          })
        }
        const answer = decode(answered.success.payload)
        if (Option.isNone(answer))
          return yield* new LeadError({
            message: `The lead's answer to ${verb} does not read.`,
          })
        const revision = revisionOf(answer.value)
        const inTransaction = Option.isSome(yield* SqliteTransactionContext)
        if (revision > 0 && !inTransaction)
          yield* heldAtLeast(owner, link.value, revision)
        return answer.value
      })
    return LeadClients.of({
      computer,
      of: (owner) => {
        const here = local.of(owner)
        const leading = connections.leads(owner)
        const inProcess = Effect.gen(function* () {
          return (yield* leading) && !(yield* sender.pendingHere(owner))
        })
        const ownerClient: OwnerLeadClient = {
          owner,
          inProcess,
          lead: Effect.gen(function* () {
            if (yield* leading)
              return yield* computer.pipe(Effect.orElseSucceed(() => null))
            return yield* connections.followed(owner)
          }),
          keepsFiles: Effect.gen(function* () {
            if (yield* leading) return yield* here.keepsFiles
            const followed = yield* connections.followed(owner)
            if (followed !== null && Option.isSome(settings)) {
              const recorded = yield* settings.value.policyOf(owner, followed)
              if (Option.isSome(recorded)) return recorded.value.keepsFiles
            }
            const link = yield* connections.linkOf(owner)
            return Option.isSome(link)
              ? (link.value.welcome.keeps?.files ?? true)
              : true
          }),
          place: (records) =>
            Effect.gen(function* () {
              const placed = (yield* inProcess)
                ? yield* here.place(records)
                : records.map((): LeadPlaced => ({ outcome: "waiting" }))
              if (placed.some((one) => one.outcome === "waiting"))
                yield* sender.recordsWaiting(owner)
              return placed
            }),
          append: (request) =>
            Effect.gen(function* () {
              if (yield* leading) return yield* here.append(request)
              return yield* remote(
                owner,
                "append",
                request,
                decodeAppendAnswer,
                (message) => awayAppend(request, message),
                () => 0,
              )
            }),
          writeQueued: (request) =>
            Effect.gen(function* () {
              if (yield* leading) return yield* here.write(request)
              return yield* remote(
                owner,
                "write",
                request,
                decodeWriteAnswer,
                awayWrite,
                () => 0,
              )
            }),
          write: (request) =>
            Effect.gen(function* () {
              const takingTask =
                request.write.body.value !== null &&
                leadTaskOfHolderKey(request.write.body.key) !== undefined
              const mayWait =
                Option.isNone(yield* SqliteTransactionContext) &&
                !(yield* LeadWaitForbidden)
              const personWaits = yield* PersonWaitsForLead
              if (personWaits) yield* connections.leadNow(owner)
              if (mayWait)
                yield* personWaits
                  ? connections.reached(owner)
                  : connections.settled(owner)
              if (yield* leading) {
                const local = yield* here.write(request)
                if (
                  local.outcome !== "refused" ||
                  local.reason !== "not_lead" ||
                  local.follows === undefined
                )
                  return local
                if (!mayWait) {
                  if (takingTask) return local
                  yield* sender.queueWrite(owner, request.write)
                  const queued: LeadWriteAnswer = {
                    outcome: "written",
                    revision: 0,
                    version: request.write.id,
                  }
                  return queued
                }
                yield* connections.following(owner, local.follows)
                if (yield* leading) return yield* here.write(request)
              }
              if (Option.isSome(yield* SqliteTransactionContext)) {
                if (
                  takingTask ||
                  (Option.isNone(yield* connections.linkOf(owner)) &&
                    !(yield* connections.movingOn(owner)))
                )
                  return awayWrite(AWAY)
                yield* sender.queueWrite(owner, request.write)
                const queued: LeadWriteAnswer = {
                  outcome: "written",
                  revision: 0,
                  version: request.write.id,
                }
                return queued
              }
              if (!(yield* behindQueued(owner, request.write.body.key)))
                return awayWrite(QUEUED_FIRST)
              const sent = (
                left: number,
              ): Effect.Effect<
                LeadWriteAnswer,
                LeadError | LeadOutcomeUnknown
              > =>
                answeredSoon(
                  remote(
                    owner,
                    "write",
                    request,
                    decodeWriteAnswer,
                    awayWrite,
                    (written) =>
                      written.outcome === "written" ? written.revision : 0,
                  ),
                ).pipe(
                  Effect.catchTag("LeadOutcomeUnknown", (unknown) =>
                    left <= 0
                      ? Effect.fail(unknown)
                      : connections.linkOf(owner).pipe(
                          Effect.flatMap((link) =>
                            Option.isSome(link)
                              ? Effect.sleep(RESEND_AFTER)
                              : Effect.void,
                          ),
                          Effect.andThen(sent(left - 1)),
                        ),
                  ),
                )
              const answeredSoon = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
                personWaits && mayWait
                  ? Effect.raceFirst(
                      effect,
                      Effect.sleep(PERSON_ANSWERED_WITHIN).pipe(
                        Effect.andThen(connections.leadAnswers(owner)),
                        Effect.andThen(Effect.never),
                      ),
                    )
                  : effect
              const first = yield* sent(RESENDS)
              const answer =
                mayWait &&
                first.outcome === "refused" &&
                first.reason === "not_lead"
                  ? yield* (
                      first.follows !== undefined
                        ? connections.following(owner, first.follows)
                        : personWaits
                          ? connections
                              .leadNow(owner)
                              .pipe(Effect.andThen(connections.reached(owner)))
                          : connections.settled(owner)
                    ).pipe(
                      Effect.andThen(leading),
                      Effect.flatMap((leadsNow) =>
                        leadsNow ? here.write(request) : sent(RESENDS),
                      ),
                    )
                  : first
              if (
                answer.outcome === "written" &&
                !(yield* leading) &&
                !(yield* copyHolds(owner, request.write.id))
              )
                yield* sender.queueWrite(owner, request.write)
              if (answer.outcome === "written")
                noteSent(owner, {
                  key: request.write.body.key,
                  value: request.write.body.value,
                  version: answer.version,
                  revision: answer.revision,
                })
              else if (answer.current !== undefined)
                noteSent(owner, answer.current)
              return answer
            }),
          writeAfterRecords: ({ subject, request }) =>
            Effect.gen(function* () {
              for (;;) {
                const waiting = yield* database.db
                  .select({ recordId: outerRecords.recordId })
                  .from(outerRecords)
                  .where(
                    and(
                      eq(outerRecords.owner, leadOwnerId(owner)),
                      eq(outerRecords.recordRef, subject),
                      eq(outerRecords.state, "pending"),
                    ),
                  )
                  .limit(1)
                  .get()
                  .pipe(Effect.orElseSucceed(() => undefined))
                if (waiting === undefined) break
                yield* sender.wake(owner)
                yield* Effect.sleep(RECORDS_SENT_EVERY)
              }
              return yield* ownerClient.write(request)
            }),
          read: (request, freshness) =>
            Effect.gen(function* () {
              const link =
                freshness === "currentIfConnected" && request.at === undefined
                  ? yield* connections.linkOf(owner)
                  : Option.none()
              if (Option.isNone(link))
                return withSent(owner, request, yield* here.read(request))
              const head = yield* remote<LeadReadAnswer | null>(
                owner,
                "read",
                { keys: [leadConnectionKey(yield* computer)] },
                decodeReadAnswer,
                () => null,
                (answer) => (answer?.outcome === "read" ? answer.revision : 0),
              ).pipe(
                Effect.catchTag("LeadOutcomeUnknown", (error) =>
                  Effect.fail(new LeadError({ message: error.message })),
                ),
              )
              if (head === null) return yield* new LeadError({ message: AWAY })
              if (head.outcome !== "read") return head
              const answer = yield* here.read(request)
              const current = yield* connections.linkOf(owner)
              if (
                Option.isNone(current) ||
                current.value !== link.value ||
                (answer.outcome === "read" && answer.revision < head.revision)
              )
                return yield* new LeadError({
                  message:
                    "This computer has not caught up with the current lead.",
                })
              return withSent(owner, request, answer)
            }),
          watch: here.watch,
          backfill: (request) =>
            Effect.gen(function* () {
              if (yield* leading) return yield* here.backfill(request)
              return yield* remote(
                owner,
                "backfill",
                request,
                decodeBackfillAnswer,
                (message): LeadBackfillAnswer => ({
                  outcome: "refused",
                  reason: "not_lead",
                  message,
                }),
                () => 0,
              ).pipe(
                Effect.catchTag(
                  "LeadOutcomeUnknown",
                  (unknown): Effect.Effect<LeadBackfillAnswer> =>
                    Effect.succeed({
                      outcome: "refused",
                      reason: "not_lead",
                      message: unknown.message,
                    }),
                ),
              )
            }),
          open: (request) =>
            Effect.gen(function* () {
              if (yield* leading) return yield* here.open(request)
              return yield* remote(
                owner,
                "open",
                request,
                decodeOpenAnswer,
                (message): LeadOpenAnswer => ({
                  outcome: "refused",
                  reason: "not_lead",
                  message,
                }),
                () => 0,
                request.relay || request.reverse || request.direct === "only"
                  ? null
                  : { address: request.address, use: request.use },
              ).pipe(
                Effect.catchTag(
                  "LeadOutcomeUnknown",
                  (unknown): Effect.Effect<LeadOpenAnswer> =>
                    Effect.succeed({
                      outcome: "refused",
                      reason: "not_lead",
                      message: unknown.message,
                    }),
                ),
              )
            }),
          put: (request) =>
            Effect.gen(function* () {
              if (yield* leading) return yield* here.put(request)
              const wire: LeadConnectionPut = {
                address: request.address,
                size: request.size,
                offset: request.offset,
                bytes: Base64.encode(request.bytes),
                ...(request.for === undefined ? {} : { for: request.for }),
              }
              return yield* remote(
                owner,
                "put",
                wire,
                decodePutAnswer,
                (message): LeadPutAnswer => ({
                  outcome: "refused",
                  reason: "not_lead",
                  message,
                }),
                () => 0,
              )
            }),
          get: (request) =>
            Effect.gen(function* () {
              if (yield* leading) return yield* here.get(request)
              return yield* remote(
                owner,
                "get",
                request,
                decodeGetAnswer,
                (message): LeadGetAnswer => ({ outcome: "missing", message }),
                () => 0,
              )
            }),
        }
        return ownerClient
      },
    })
  }),
).pipe(Layer.provide(inProcessLeadClientsLayer))
