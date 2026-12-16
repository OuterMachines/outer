import {
  LEAD_CHANNEL_WINDOW_BYTES,
  LEAD_CHANNEL_MESSAGE_BYTES,
} from "@outer/gate/contracts/lead-channel"
import { gatewayStandsDown } from "#outer/lead/stand-down"
import type { GatewayUnknownValue } from "@outer/gate"
import {
  LEAD_CONNECTION_CLOSE,
  LEAD_CONNECTION_HELLO_WITHIN_MILLIS,
  LEAD_CONNECTION_MAX_MESSAGE_BYTES,
  LEAD_CONNECTION_PART_CHARACTERS,
  LEAD_CONNECTION_PING_EVERY_MILLIS,
  LEAD_CONNECTION_REQUESTS_AT_ONCE,
  LEAD_CONNECTION_REQUESTS_WAITING,
  LEAD_CONNECTION_SILENT_AFTER_MILLIS,
  LEAD_CONNECTION_WINDOW_BYTES,
  LeadConnectionClientFrameSchema,
  LeadConnectionPutSchema,
  LeadConnectionFrameTypeSchema,
  LeadConnectionTailSchema,
  type LeadConnectionServerFrame,
  type LeadConnectionTail,
  type LeadConnectionTailAnswer,
  type LeadConnectionVerb,
} from "@outer/gate/contracts/lead-connection"
import type { LeadRecord, LeadWrite } from "@outer/gate/contracts/lead"
import { LeadAnyJsonSchema } from "@outer/gate/contracts/lead-clear"
import {
  leadConnectionForOlder,
  leadConnectionFromOlder,
} from "@outer/gate/contracts/lead-connection-wire"
import {
  LEAD_MAX_APPEND,
  LeadAppendSchema,
  LeadBackfillSchema,
  LeadGetSchema,
  LeadOpenSchema,
  LeadReadSchema,
  LeadWatchSchema,
  LeadWriteRequestSchema,
  type LeadHello,
  type LeadHelloAnswer,
  type LeadWatchFrame,
} from "@outer/gate/contracts/lead-verbs"
import type { ComputerAuthContext } from "@outer/gate/contracts/users-auth"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  PubSub,
  Queue,
  Result,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import {
  leadConnectionFramesOf,
  decodeLeadConnectionPart,
  makeLeadConnectionWriter,
  makeLeadConnectionJoin,
} from "#outer/lead/lead-connection-parts"
import * as Base64 from "effect/encoding/Base64"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { LeadCallersHere, LeadRole } from "#outer/lead/lead-ports"
import { LeadMembers } from "#outer/lead/lead-members"
import { LeadChannels } from "#outer/lead/lead-channels"
import { Lead, type LeadError } from "#outer/lead/lead-service"
import { newerCopy } from "#outer/lead/lead-ports"

const REMOVAL_HEARD_FRESH_MS = 1_000
const REMOVAL_HEARD_WITHIN_MS = LEAD_CONNECTION_PING_EVERY_MILLIS + 5_000
const REMOVAL_HEARD_POLL_MS = 100
const REMOVED_STOPS_WITHIN_MS = 45_000
const SOCKET_BULK_BUFFERED_BYTES = 524_288
const SOCKET_WRITABLE_RECHECK = Duration.millis(250)

type Close = { readonly code: number; readonly reason: string }

const SEQ_GROWTH_CHARACTERS = 32

const decodeType = Schema.decodeUnknownOption(LeadConnectionFrameTypeSchema)
const decodeClientFrame = Schema.decodeUnknownOption(
  LeadConnectionClientFrameSchema,
)
const parsed = Schema.decodeUnknownOption(LeadAnyJsonSchema)

const decodeAppend = Schema.decodeUnknownOption(LeadAppendSchema)
const decodeWrite = Schema.decodeUnknownOption(LeadWriteRequestSchema)
const decodeRead = Schema.decodeUnknownOption(LeadReadSchema)
const decodeOpen = Schema.decodeUnknownOption(LeadOpenSchema)
const decodeWatch = Schema.decodeUnknownOption(LeadWatchSchema)
const decodeBackfill = Schema.decodeUnknownOption(LeadBackfillSchema)
const decodePut = Schema.decodeUnknownOption(LeadConnectionPutSchema)
const decodeGet = Schema.decodeUnknownOption(LeadGetSchema)
const TAIL_WRITES_PER_STEP = 64
const decodeTail = Schema.decodeUnknownOption(LeadConnectionTailSchema)

const textBytes = (text: string) => Buffer.byteLength(text, "utf8")
const HELLO_ANSWERED_WITHIN = Duration.seconds(4)

const answeredWithin = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const running = yield* Effect.forkDetach(work)
    const done = yield* Fiber.await(running).pipe(
      Effect.timeoutOption(HELLO_ANSWERED_WITHIN),
    )
    if (Option.isNone(done)) yield* Effect.forkDetach(Fiber.interrupt(running))
    return done
  })

const proofExpiry = (
  expiresAt: string | null | undefined,
  fallback: number,
) => {
  const at =
    expiresAt === null || expiresAt === undefined ? NaN : Date.parse(expiresAt)
  return Number.isFinite(at) ? at : fallback
}

const OPENS_AT_ONCE = 16
const LEAD_REMOVED_MESSAGE =
  "The person's members removed this computer, so this lead serves it nothing for them."

export const refuseRemovedConnection = (input: {
  readonly computer: string
  readonly personId: string
  readonly send: (text: string) => Effect.Effect<void>
  readonly close: (close: Close) => Effect.Effect<void>
  readonly frames: Queue.Queue<string>
  readonly inbound: { bytes: number }
}) =>
  Effect.gen(function* () {
    const connections = yield* LeadRole
    const first = yield* Queue.take(input.frames).pipe(
      Effect.timeoutOption(
        Duration.millis(LEAD_CONNECTION_HELLO_WITHIN_MILLIS),
      ),
    )
    if (Option.isNone(first))
      return yield* input.close(LEAD_CONNECTION_CLOSE.protocol)
    input.inbound.bytes -= textBytes(first.value)
    const opened = Option.flatMap(parsed(first.value), decodeClientFrame)
    if (Option.isNone(opened) || opened.value.type !== "hello")
      return yield* input.close(LEAD_CONNECTION_CLOSE.protocol)
    const owner = opened.value.hello.owner
    const theirs =
      owner.kind === "context_identity" &&
      owner.contextIdentityId === input.personId
    const welcome: LeadConnectionServerFrame = {
      type: "welcome",
      answer: theirs
        ? {
            outcome: "refused",
            reason: "removed",
            message: LEAD_REMOVED_MESSAGE,
          }
        : {
            outcome: "refused",
            reason: "not_served",
            message: `${input.computer} proved itself for another person than the owner whose feed it asked for.`,
          },
      limits: {
        maxMessageBytes: LEAD_CONNECTION_MAX_MESSAGE_BYTES,
        windowBytes: LEAD_CONNECTION_WINDOW_BYTES,
        requestsWaiting: LEAD_CONNECTION_REQUESTS_WAITING,
      },
    }
    for (const piece of leadConnectionFramesOf(JSON.stringify(welcome)))
      yield* input.send(piece)
    if (!theirs) return yield* input.close(LEAD_CONNECTION_CLOSE.refused)
    yield* Effect.logInfo(
      "A computer the person's members removed dialled this lead; it was told it was removed.",
      { code: "lead_removed_computer_told", computer: input.computer },
    )
    if (yield* connections.leads(owner))
      yield* connections.toldRemoved(owner, input.computer)
    return yield* input.close(LEAD_CONNECTION_CLOSE.removed)
  })

export const serveLeadConnection = (input: {
  readonly auth: ComputerAuthContext
  readonly send: (text: string) => Effect.Effect<void>
  readonly close: (close: Close) => Effect.Effect<void>
  readonly backpressure?: {
    readonly buffered: () => number
    readonly writable: Effect.Effect<void>
    readonly dropped: () => boolean
  }
  readonly frames: Queue.Queue<string>
  readonly inbound: { bytes: number }
  readonly ended: Deferred.Deferred<void>
  readonly endedWith: { readonly code: number | null }
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const lead = yield* Lead
      const connections = yield* LeadRole
      const members = yield* LeadMembers
      const callers = yield* LeadCallersHere
      const changes = yield* PubSub.subscribe(
        yield* recordsChangedHubOf(yield* SqliteGatewayDatabase),
      )
      const { auth } = input
      const noteHeard = callers.heard(auth.computerPairId)
      const notLeading = (said: LeadHello) =>
        Effect.gen(function* () {
          const follows = yield* connections.followsNow(said.owner)
          const held = yield* connections.heldCursor(said.owner)
          if (
            follows === null &&
            Option.isSome(held) &&
            newerCopy(held.value, said.heard)
          )
            yield* connections.wakeOwner(said.owner)
          const copy = {
            ...Option.match(held, {
              onNone: () => ({}),
              onSome: (cursor) => ({ held: cursor }),
            }),
            ...((yield* connections.standingOf(said.owner)).storeStuck ||
            (yield* connections.asleep)
              ? { cannotLead: true }
              : {}),
          }
          return follows === null
            ? ({
                outcome: "refused",
                reason: "not_lead",
                message:
                  "This computer does not lead that owner's feed and follows no lead now.",
                ...copy,
              } satisfies LeadHelloAnswer)
            : ({
                outcome: "refused",
                reason: "not_lead",
                message: `This computer does not lead that owner's feed; it follows ${follows}.`,
                follows,
                ...copy,
              } satisfies LeadHelloAnswer)
        })
      const closeWith = (close: Close) =>
        input
          .close(close)
          .pipe(Effect.andThen(Deferred.succeed(input.ended, undefined)))
      const removal = { handled: Option.none<Deferred.Deferred<void>>() }
      const first = yield* Queue.take(input.frames).pipe(
        Effect.timeoutOption(
          Duration.millis(LEAD_CONNECTION_HELLO_WITHIN_MILLIS),
        ),
      )
      if (Option.isNone(first))
        return yield* closeWith(LEAD_CONNECTION_CLOSE.protocol)
      input.inbound.bytes -= textBytes(first.value)
      const opened = Option.flatMap(parsed(first.value), decodeClientFrame)
      if (Option.isNone(opened) || opened.value.type !== "hello")
        return yield* closeWith(LEAD_CONNECTION_CLOSE.protocol)
      const hello = opened.value.hello
      const session = { computer: auth.computerId, owner: hello.owner }
      yield* noteHeard
      yield* connections.heardHello(
        hello.owner,
        auth.computerId,
        hello.heard.revision,
        hello.declinesHandOff === true,
      )
      const served = members.keyOf(session).pipe(Effect.map(Option.isSome))
      const provedFor =
        hello.owner.kind !== "context_identity" ||
        hello.owner.contextIdentityId === auth.personId
      const removed =
        provedFor &&
        (yield* members.removed({
          computer: auth.computerId,
          owner: hello.owner,
        }))
      if (hello.displaces === true) {
        if (provedFor && !removed && hello.owner.kind === "context_identity")
          yield* connections.heardDisplaces(
            hello.owner,
            auth.computerId,
            hello.heard,
            hello.terms ?? [],
          )
        else
          yield* Effect.logInfo(
            "A computer said it took the lead from this computer without a hand-off, but it is not one of the owner's own computers here, so this computer goes on as before.",
            {
              code: "displaces_not_owners",
              computer: auth.computerId,
              removed,
            },
          )
      }
      const answered: LeadHelloAnswer = !(yield* connections.leads(hello.owner))
        ? yield* notLeading(hello)
        : !provedFor
          ? {
              outcome: "refused",
              reason: "not_served",
              message: `${auth.computerId} proved itself for another person than the owner whose feed it asked for.`,
            }
          : removed
            ? {
                outcome: "refused",
                reason: "removed",
                message: LEAD_REMOVED_MESSAGE,
              }
            : yield* answeredWithin(lead.hello(session, hello)).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () =>
                      Effect.logWarning(
                        "The lead's store did not take a computer's hello in time, so the hello is answered as not taken and what it began is rolled back once the store frees.",
                        {
                          code: "lead_hello_store_late",
                          computer: auth.computerId,
                          withinMs: Duration.toMillis(HELLO_ANSWERED_WITHIN),
                        },
                      ).pipe(
                        Effect.as<LeadHelloAnswer>({
                          outcome: "refused",
                          reason: "invalid",
                          message:
                            "The lead's store could not take the hello in time.",
                        }),
                      ),
                    onSome: (exit) => exit,
                  }),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "The lead could not answer a computer's hello.",
                    {
                      computer: auth.computerId,
                      cause: Cause.pretty(cause),
                    },
                  ).pipe(
                    Effect.as<LeadHelloAnswer>({
                      outcome: "refused",
                      reason: "invalid",
                      message: "The lead could not answer the hello just now.",
                    }),
                  ),
                ),
              )
      if (
        answered.outcome === "welcome" ||
        answered.reason === "protocol_unsupported"
      )
        yield* connections.heardLeadProtocol(
          auth.computerId,
          answered.outcome === "welcome" ? null : hello.protocol,
        )
      const provisional =
        answered.outcome === "welcome" &&
        (yield* connections.provisional(hello.owner))
      if (provisional) yield* connections.wakeOwner(hello.owner)
      const answer: LeadHelloAnswer =
        provisional && answered.outcome === "welcome"
          ? { ...answered, provisional: true }
          : answered
      const accounting = {
        written: 0,
        acked: 0,
        seq: 0,
        waiting: 0,
        opening: 0,
        heardAt: yield* Clock.currentTimeMillis,
        proofUntil: proofExpiry(auth.expiresAt, 0),
        watching: false,
      }
      const credit = { signal: yield* Deferred.make<void>() }
      const credited = Effect.gen(function* () {
        const was = credit.signal
        credit.signal = yield* Deferred.make<void>()
        yield* Deferred.succeed(was, undefined)
      })
      const roomInWindow = (bytes: number, share: number) =>
        Effect.gen(function* () {
          for (;;) {
            const signal = credit.signal
            if (
              accounting.written <= accounting.acked ||
              accounting.written - accounting.acked + bytes <= share
            )
              return
            yield* Effect.raceFirst(
              Deferred.await(signal),
              Deferred.await(input.ended),
            )
            if (yield* Deferred.isDone(input.ended)) return
          }
        })
      const roomInSocket = (bytes: number) =>
        Effect.gen(function* () {
          const backpressure = input.backpressure
          if (backpressure === undefined) return
          for (;;) {
            if (backpressure.dropped()) return
            const buffered = backpressure.buffered()
            if (
              buffered === 0 ||
              buffered + bytes <= SOCKET_BULK_BUFFERED_BYTES
            )
              return
            yield* Effect.raceFirst(
              backpressure.writable,
              Deferred.await(input.ended),
            ).pipe(Effect.timeoutOption(SOCKET_WRITABLE_RECHECK))
            if (yield* Deferred.isDone(input.ended)) return
          }
        })
      const writer = yield* makeLeadConnectionWriter({
        send: (piece) =>
          Effect.gen(function* () {
            if (input.backpressure?.dropped() === true) {
              yield* closeWith({
                code: 1011,
                reason: "transport backpressure dropped a frame",
              })
              return
            }
            accounting.written += textBytes(piece)
            yield* input.send(piece)
            if (input.backpressure?.dropped() === true) {
              yield* Effect.logWarning(
                "The lead closed a computer's connection after the WebSocket transport dropped an outbound frame under backpressure.",
                {
                  code: "lead_connection_transport_dropped",
                  computer: auth.computerId,
                  buffered: input.backpressure.buffered(),
                },
              )
              yield* closeWith({
                code: 1011,
                reason: "transport backpressure dropped a frame",
              })
            }
          }),
        room: (bytes) =>
          roomInWindow(
            bytes,
            Math.floor(LEAD_CONNECTION_WINDOW_BYTES / 2),
          ).pipe(Effect.andThen(roomInSocket(bytes))),
      })
      const sendNow = writer.urgent
      const followed =
        answer.outcome === "refused" &&
        answer.reason === "not_lead" &&
        answer.follows !== undefined &&
        hello.owner.kind === "context_identity"
          ? yield* callers.followed({
              personId: hello.owner.contextIdentityId,
              computer: answer.follows,
            })
          : Option.none()
      const limits = {
        maxMessageBytes: LEAD_CONNECTION_MAX_MESSAGE_BYTES,
        windowBytes: LEAD_CONNECTION_WINDOW_BYTES,
        requestsWaiting: LEAD_CONNECTION_REQUESTS_WAITING,
      }
      const welcome: LeadConnectionServerFrame = Option.isNone(followed)
        ? { type: "welcome", answer, limits }
        : { type: "welcome", answer, followed: followed.value, limits }
      yield* sendNow(JSON.stringify(welcome))
      if (answer.outcome === "refused" && answer.reason === "removed") {
        yield* connections.toldRemoved(hello.owner, auth.computerId)
        return yield* closeWith(LEAD_CONNECTION_CLOSE.removed)
      }
      if (answer.outcome !== "welcome")
        return yield* closeWith(LEAD_CONNECTION_CLOSE.refused)
      const agreed = answer.protocol
      const tailSession = { ...session, partedAt: answer.shared.revision }
      yield* connections.serving(
        hello.owner,
        auth.computerId,
        closeWith(LEAD_CONNECTION_CLOSE.stopping),
      )
      if (!(yield* connections.leads(hello.owner)))
        return yield* closeWith(LEAD_CONNECTION_CLOSE.stopping)
      yield* (yield* LeadChannels).listen(
        hello.owner,
        auth.computerId,
        agreed >= 7
          ? hello.direct
          : agreed === 6 && hello.direct
            ? {
                version: hello.direct.version,
                dial: hello.direct.dial,
                listen: hello.direct.listen,
                ...(hello.direct.stream
                  ? {
                      stream: {
                        receiveWindowBytes:
                          hello.direct.stream.receiveWindowBytes ??
                          LEAD_CHANNEL_WINDOW_BYTES,
                        maxMessageBytes:
                          hello.direct.stream.maxMessageBytes ??
                          LEAD_CHANNEL_MESSAGE_BYTES,
                      },
                    }
                  : {}),
              }
            : undefined,
        (invite) =>
          sendNow(
            JSON.stringify({
              type: "channel",
              invite,
            } satisfies LeadConnectionServerFrame),
          ).pipe(Effect.as(true)),
      )
      yield* Effect.logInfo("A computer connected to this lead.", {
        computer: auth.computerId,
        heard: hello.heard.revision,
        shared: answer.shared.revision,
        revision: answer.revision,
        protocol: agreed,
      })
      const respond = (
        id: string,
        seq: number,
        verb: LeadConnectionVerb,
        payload: GatewayUnknownValue,
      ) => {
        const frame: LeadConnectionServerFrame = {
          type: "response",
          id,
          seq,
          payload: leadConnectionForOlder(verb, "response", agreed, payload),
        }
        const text = JSON.stringify(frame)
        return textBytes(text) > LEAD_CONNECTION_MAX_MESSAGE_BYTES
          ? sendNow(
              JSON.stringify({
                type: "response",
                id,
                seq,
                error: {
                  code: "too_large",
                  message: `The answer is larger than ${LEAD_CONNECTION_MAX_MESSAGE_BYTES} bytes; ask for less at once.`,
                },
              } satisfies LeadConnectionServerFrame),
            )
          : verb === "get" || verb === "backfill"
            ? writer.bulk(text)
            : sendNow(text)
      }
      const refuse = (
        id: string,
        seq: number,
        code: "invalid" | "conflict" | "failed",
        message: string,
      ) =>
        sendNow(
          JSON.stringify({
            type: "response",
            id,
            seq,
            error: { code, message },
          } satisfies LeadConnectionServerFrame),
        )
      const sendEvent = (id: string, frame: LeadWatchFrame) =>
        Effect.gen(function* () {
          const payload = leadConnectionForOlder(
            "watch",
            "response",
            agreed,
            frame,
          )
          const sized = JSON.stringify({
            type: "event",
            seq: accounting.seq + 1,
            payload: { type: "watch", id, frame: payload },
          })
          const bytes = textBytes(sized)
          if (bytes > LEAD_CONNECTION_MAX_MESSAGE_BYTES)
            return yield* closeWith(LEAD_CONNECTION_CLOSE.tooLarge)
          yield* roomInWindow(bytes, LEAD_CONNECTION_WINDOW_BYTES)
          return yield* writer.urgentFrom(
            Effect.sync(() => {
              accounting.seq += 1
              return JSON.stringify({
                type: "event",
                seq: accounting.seq,
                payload: { type: "watch", id, frame: payload },
              })
            }),
            sized.length + SEQ_GROWTH_CHARACTERS >
              LEAD_CONNECTION_PART_CHARACTERS,
          )
        })
      const watchFrom = (id: string, request: typeof LeadWatchSchema.Type) =>
        Stream.runForEach(lead.watch(session, request), (frame) =>
          sendEvent(id, frame).pipe(
            Effect.andThen(
              frame.kind === "caught_up"
                ? connections.servedLevel(
                    hello.owner,
                    auth.computerId,
                    frame.revision,
                  )
                : Effect.void,
            ),
          ),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              accounting.watching = false
            }),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "The lead could not stream its feed to a computer.",
                  {
                    computer: auth.computerId,
                    cause: Cause.pretty(cause),
                  },
                ).pipe(
                  Effect.andThen(
                    closeWith({ code: 1011, reason: "lead failed" }),
                  ),
                ),
          ),
        )
      const running = yield* Semaphore.make(LEAD_CONNECTION_REQUESTS_AT_ONCE)
      const tailDatabase = yield* SqliteGatewayDatabase
      const keepTailContent = (
        contents: ReadonlyArray<{
          readonly address: string
          readonly bytes: string
        }>,
      ) =>
        lead.keepContent(
          session,
          contents.flatMap((one) =>
            Option.toArray(
              Option.map(
                Result.getSuccess(Base64.decode(one.bytes)),
                (bytes) => ({
                  address: one.address,
                  bytes,
                }),
              ),
            ),
          ),
        )
      const takeTail = (
        asked: LeadConnectionTail,
      ): Effect.Effect<LeadConnectionTailAnswer, LeadError> =>
        asked.kind === "lacks"
          ? lead.tailLacks(session, asked).pipe(
              Effect.map(
                (lacks): LeadConnectionTailAnswer => ({
                  kind: "lacks",
                  entries: [...lacks.entries],
                  content: [...lacks.content],
                }),
              ),
            )
          : takeTailItems(asked)
      const takeTailItems = (
        asked: Extract<LeadConnectionTail, { readonly kind: "take" }>,
      ) =>
        Effect.gen(function* () {
          if (asked.contents !== undefined && asked.contents.length > 0)
            yield* keepTailContent(asked.contents)
          const results: Array<
            Extract<
              LeadConnectionTailAnswer,
              { readonly kind: "taken" }
            >["results"][number]
          > = []
          let records: Array<LeadRecord> = []
          const flush = Effect.gen(function* () {
            const sending = records
            records = []
            for (let at = 0; at < sending.length; at += LEAD_MAX_APPEND) {
              const answer = yield* lead.append(
                session,
                {
                  records: sending.slice(at, at + LEAD_MAX_APPEND),
                },
                "tail_replay",
              )
              if (answer.outcome !== "appended")
                return Option.some({
                  reason: answer.reason,
                  message: answer.message,
                })
              for (const outcome of answer.outcomes)
                results.push({ kind: "record", outcome })
            }
            return Option.none<{ reason: string; message: string }>()
          })
          let writes: Array<LeadWrite> = []
          const flushWrites = Effect.gen(function* () {
            const sending = writes
            writes = []
            for (let at = 0; at < sending.length; at += TAIL_WRITES_PER_STEP) {
              const answers = yield* withSqliteTransaction(
                Effect.forEach(
                  sending.slice(at, at + TAIL_WRITES_PER_STEP),
                  (write) => lead.write(tailSession, { write }),
                ),
                tailDatabase,
              )
              for (const answer of answers) {
                results.push({ kind: "write", answer })
                if (
                  answer.outcome === "refused" &&
                  answer.reason === "not_lead"
                )
                  return Option.some({
                    reason: answer.reason,
                    message: answer.message,
                  })
              }
            }
            return Option.none<{ reason: string; message: string }>()
          })
          for (const item of asked.items) {
            const before =
              item.kind === "record"
                ? writes.length > 0
                  ? yield* flushWrites
                  : Option.none<{ reason: string; message: string }>()
                : records.length > 0
                  ? yield* flush
                  : Option.none<{ reason: string; message: string }>()
            if (Option.isSome(before))
              return {
                kind: "taken" as const,
                results,
                stopped: before.value,
              }
            if (item.kind === "record") records.push(item.record)
            else writes.push(item.write)
          }
          const stopped = records.length > 0 ? yield* flush : yield* flushWrites
          const answer: LeadConnectionTailAnswer = Option.isSome(stopped)
            ? { kind: "taken", results, stopped: stopped.value }
            : { kind: "taken", results }
          return answer
        })
      const answerRequest = (
        id: string,
        seq: number,
        verb: LeadConnectionVerb,
        raw: GatewayUnknownValue,
      ) =>
        Effect.gen(function* () {
          const payload = leadConnectionFromOlder(verb, "request", agreed, raw)
          if (verb === "watch") {
            const asked = decodeWatch(payload)
            if (Option.isNone(asked))
              return yield* refuse(
                id,
                seq,
                "invalid",
                "The watch request does not decode.",
              )
            if (accounting.watching)
              return yield* refuse(
                id,
                seq,
                "conflict",
                "This connection already holds a watch.",
              )
            accounting.watching = true
            yield* respond(id, seq, verb, null)
            return yield* Effect.asVoid(
              Effect.forkScoped(watchFrom(id, asked.value)),
            )
          }
          const answered: Option.Option<
            Effect.Effect<GatewayUnknownValue, LeadError>
          > =
            verb === "append"
              ? decodeAppend(payload).pipe(
                  Option.map((asked) => lead.append(session, asked)),
                )
              : verb === "write"
                ? decodeWrite(payload).pipe(
                    Option.map((asked) => lead.write(session, asked)),
                  )
                : verb === "put"
                  ? decodePut(payload).pipe(
                      Option.flatMap((asked) =>
                        Option.map(
                          Result.getSuccess(Base64.decode(asked.bytes)),
                          (bytes) => lead.put(session, { ...asked, bytes }),
                        ),
                      ),
                    )
                  : verb === "get"
                    ? decodeGet(payload).pipe(
                        Option.map((asked) =>
                          lead.get(session, asked).pipe(
                            Effect.map(
                              (got): GatewayUnknownValue =>
                                got.outcome === "content"
                                  ? {
                                      ...got,
                                      bytes: Base64.encode(got.bytes),
                                    }
                                  : got,
                            ),
                          ),
                        ),
                      )
                    : verb === "tail"
                      ? decodeTail(payload).pipe(Option.map(takeTail))
                      : verb === "backfill"
                        ? decodeBackfill(payload).pipe(
                            Option.map((asked) =>
                              lead.backfill(session, asked),
                            ),
                          )
                        : verb === "open"
                          ? decodeOpen(payload).pipe(
                              Option.filter(
                                (asked) =>
                                  (agreed >= 6 &&
                                    hello.direct?.version === 1) ||
                                  (!asked.relay &&
                                    !asked.reverse &&
                                    asked.direct !== "only"),
                              ),
                              Option.map((asked) =>
                                lead.open(
                                  session,
                                  agreed >= 6 && hello.direct?.version === 1
                                    ? asked
                                    : {
                                        address: asked.address,
                                        use: asked.use,
                                      },
                                ),
                              ),
                            )
                          : decodeRead(payload).pipe(
                              Option.map((asked) => lead.read(session, asked)),
                            )
          if (Option.isNone(answered))
            return yield* refuse(
              id,
              seq,
              "invalid",
              `The ${verb} request does not decode.`,
            )
          const result = yield* answered.value.pipe(Effect.result)
          if (result._tag === "Failure")
            return yield* refuse(id, seq, "failed", result.failure.message)
          return yield* respond(id, seq, verb, result.success)
        }).pipe(
          running.withPermits(1),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning("The lead failed a computer's request.", {
                  computer: auth.computerId,
                  verb,
                  cause: Cause.pretty(cause),
                }).pipe(
                  Effect.andThen(
                    refuse(
                      id,
                      seq,
                      "failed",
                      "The lead failed this request; send it again.",
                    ),
                  ),
                ),
          ),
        )
      const stillServed = Effect.gen(function* () {
        return (
          (yield* callers.stillPaired({
            computerPairId: auth.computerPairId,
            computerId: auth.computerId,
          })) && (yield* served)
        )
      })
      const join = makeLeadConnectionJoin()
      const waitingByVerb = new Map<string, number>()
      const reader = Effect.forever(
        Effect.gen(function* () {
          const received = yield* Queue.take(input.frames)
          input.inbound.bytes -= textBytes(received)
          accounting.heardAt = yield* Clock.currentTimeMillis
          yield* noteHeard
          const heard = parsed(received)
          if (Option.isNone(heard))
            return yield* closeWith(LEAD_CONNECTION_CLOSE.protocol)
          const joined = join(received, decodeLeadConnectionPart(heard.value))
          if (joined.kind === "too_large")
            return yield* closeWith(LEAD_CONNECTION_CLOSE.tooLarge)
          if (joined.kind === "part") return yield* Effect.void
          const { text, bytes } = joined
          const raw = text === received ? heard : parsed(text)
          const type = Option.flatMap(raw, decodeType)
          if (Option.isNone(raw) || Option.isNone(type))
            return yield* closeWith(LEAD_CONNECTION_CLOSE.protocol)
          if (
            !["request", "ack", "ping", "proof", "hello"].includes(
              type.value.type,
            )
          )
            return yield* Effect.void
          const frame = decodeClientFrame(raw.value)
          if (
            Option.isNone(frame) ||
            frame.value.type === "hello" ||
            frame.value.type === "part"
          )
            return yield* closeWith(LEAD_CONNECTION_CLOSE.protocol)
          const held = frame.value
          if (held.type === "ping")
            return yield* writer.alone(
              JSON.stringify({
                type: "pong",
              } satisfies LeadConnectionServerFrame),
            )
          if (held.type === "ack") {
            if (held.received > accounting.written)
              return yield* closeWith(LEAD_CONNECTION_CLOSE.protocol)
            accounting.acked = Math.max(accounting.acked, held.received)
            return yield* credited
          }
          if (held.type === "proof") {
            const renewed = yield* callers.renewed(
              held.authorization.replace(/^Bearer\s+/u, "").trim(),
            )
            if (
              Option.isNone(renewed) ||
              renewed.value.computerPairId !== auth.computerPairId ||
              renewed.value.computerId !== auth.computerId ||
              !(yield* stillServed)
            )
              return yield* closeWith(LEAD_CONNECTION_CLOSE.proof)
            accounting.proofUntil = proofExpiry(
              renewed.value.expiresAt,
              accounting.proofUntil,
            )
            return yield* Effect.void
          }
          const counted = held.verb !== "open"
          if (
            counted &&
            accounting.waiting >= LEAD_CONNECTION_REQUESTS_WAITING
          ) {
            yield* Effect.logWarning(
              "The lead closes a computer's connection: too many of its requests wait.",
              {
                code: "lead_connection_backlog",
                computer: auth.computerId,
                waiting: Object.fromEntries(waitingByVerb),
              },
            )
            return yield* closeWith(LEAD_CONNECTION_CLOSE.backlog)
          }
          const seq = accounting.seq
          if (!counted && accounting.opening >= OPENS_AT_ONCE)
            return yield* Effect.forkScoped(
              respond(held.id, seq, held.verb, {
                outcome: "refused",
                reason: "too_many",
                message: `This computer asked its lead for more than ${OPENS_AT_ONCE} channels at once; ask again when one has opened.`,
              }),
            )
          if (counted) accounting.waiting += 1
          else accounting.opening += 1
          waitingByVerb.set(held.verb, (waitingByVerb.get(held.verb) ?? 0) + 1)
          input.inbound.bytes += bytes
          return yield* Effect.forkScoped(
            answerRequest(held.id, seq, held.verb, held.payload).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (counted) accounting.waiting -= 1
                  else accounting.opening -= 1
                  waitingByVerb.set(
                    held.verb,
                    (waitingByVerb.get(held.verb) ?? 1) - 1,
                  )
                  input.inbound.bytes -= bytes
                }),
              ),
            ),
          )
        }),
      )
      const heardSince = (since: number) =>
        Effect.gen(function* () {
          const until =
            (yield* Clock.currentTimeMillis) + REMOVAL_HEARD_WITHIN_MS
          while (accounting.heardAt < since) {
            if ((yield* Clock.currentTimeMillis) >= until) return false
            yield* Effect.sleep(Duration.millis(REMOVAL_HEARD_POLL_MS))
          }
          return true
        })
      const membership = Effect.forever(
        Effect.gen(function* () {
          const batch = yield* PubSub.take(changes)
          if (!batch.some((change) => change.scope === "computers"))
            return yield* Effect.void
          if (yield* stillServed) return yield* Effect.void
          if (
            yield* members.removed({
              computer: auth.computerId,
              owner: hello.owner,
            })
          ) {
            const noticed = yield* Clock.currentTimeMillis
            const heard = yield* heardSince(noticed - REMOVAL_HEARD_FRESH_MS)
            if (!heard) {
              yield* Effect.logInfo(
                "The person's members removed a computer connected to this lead that it has not heard from since, so its connection ends without counting it told; the lead notes the removal instead.",
                {
                  code: "lead_removed_computer_unheard",
                  computer: auth.computerId,
                  silentMs:
                    (yield* Clock.currentTimeMillis) - accounting.heardAt,
                },
              )
              return yield* closeWith(LEAD_CONNECTION_CLOSE.removed)
            }
            const handled = yield* Deferred.make<void>()
            removal.handled = Option.some(handled)
            yield* Effect.logInfo(
              "The person's members removed a computer connected to this lead; the lead waits for it to stop its work before it counts it told, so nothing it held runs elsewhere while it still runs here.",
              {
                code: "lead_removed_computer_asked",
                computer: auth.computerId,
              },
            )
            const ended = yield* Deferred.await(input.ended).pipe(
              Effect.timeoutOption(Duration.millis(REMOVED_STOPS_WITHIN_MS)),
            )
            const stopped =
              Option.isSome(ended) &&
              input.endedWith.code === LEAD_CONNECTION_CLOSE.stopped.code
            if (stopped || Option.isNone(ended))
              yield* connections.toldRemoved(hello.owner, auth.computerId)
            yield* Effect.logInfo(
              stopped
                ? "A removed computer said it stopped its work, so the lead counts it told and the Tasks it held move on."
                : Option.isSome(ended)
                  ? "A removed computer's connection ended without its saying it stopped, so the lead notes its removal instead; the Tasks it held move on after the grace."
                  : "A removed computer did not say it stopped its work within the bound, so its connection ends, telling it so, and the lead counts it told.",
              {
                code: stopped
                  ? "lead_removed_computer_stopped"
                  : Option.isSome(ended)
                    ? "lead_removed_computer_ended"
                    : "lead_removed_computer_told",
                computer: auth.computerId,
                waitedMs: (yield* Clock.currentTimeMillis) - noticed,
                closedWith: input.endedWith.code,
              },
            )
            yield* Deferred.succeed(handled, undefined)
            if (Option.isNone(ended))
              return yield* closeWith(LEAD_CONNECTION_CLOSE.removed)
            return yield* Effect.void
          }
          yield* Effect.logInfo(
            "A computer connected to this lead is no longer one of the owner's computers; its connection ends.",
            { computer: auth.computerId },
          )
          return yield* closeWith(LEAD_CONNECTION_CLOSE.proof)
        }),
      )
      yield* gatewayStandsDown.pipe(
        Effect.andThen(closeWith(LEAD_CONNECTION_CLOSE.stopping)),
        Effect.forkScoped,
      )
      const heartbeat = Effect.forever(
        Effect.sleep(Duration.millis(LEAD_CONNECTION_PING_EVERY_MILLIS)).pipe(
          Effect.andThen(
            writer.alone(
              JSON.stringify({
                type: "pong",
              } satisfies LeadConnectionServerFrame),
            ),
          ),
        ),
      )
      const watchdog = Effect.forever(
        Effect.gen(function* () {
          yield* Effect.sleep(Duration.seconds(5))
          const now = yield* Clock.currentTimeMillis
          if (now - accounting.heardAt > LEAD_CONNECTION_SILENT_AFTER_MILLIS)
            return yield* closeWith(LEAD_CONNECTION_CLOSE.silent)
          if (accounting.proofUntil > 0 && now >= accounting.proofUntil)
            return yield* closeWith(LEAD_CONNECTION_CLOSE.proof)
          return yield* Effect.void
        }),
      )
      yield* Effect.raceFirst(
        Effect.all([reader, membership, watchdog, heartbeat], {
          concurrency: "unbounded",
          discard: true,
        }),
        Deferred.await(input.ended).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              Option.match(removal.handled, {
                onNone: () => Effect.void,
                onSome: Deferred.await,
              }),
            ),
          ),
        ),
      )
      return yield* Effect.logInfo(
        "A computer's connection to this lead ended.",
        {
          computer: auth.computerId,
        },
      )
    }),
  )
