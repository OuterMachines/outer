import { taskRows } from "#outer/execution-core/task-row-schema"
import type { OfflineScope } from "#outer/lead/offline-access"
import { channelRotation } from "#outer/lead/channel-rotation"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  leadConnectionKey,
  LeadConnectionStatementSchema,
  leadOwnerId,
} from "@outer/gate/contracts/lead"
import {
  leadComputerStatusKey,
  LeadComputerStatusValueSchema,
  type LeadComputerGoing,
} from "@outer/gate/contracts/lead-computer-status"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, max } from "drizzle-orm"
import {
  LEAD_PORT_CHANNELS_EACH_WAY,
  type LeadChannelOffer,
} from "@outer/gate/contracts/lead-channel"
import type { LeadOpen } from "@outer/gate/contracts/lead-verbs"
import {
  PEER_ASKED_REPLIES,
  decodePeerMessage,
  encodePeerMessage,
  type PeerWireType,
} from "@outer/gate/contracts/peer-wire"
import {
  PlacesChannelAnswerSchema,
  PlacesChannelPortDecisionSchema,
  type PlacesChannelCallName,
  type PlacesChannelFrame,
  type PlacesChannelOpening,
} from "@outer/gate/contracts/place-peer"
import {
  placeError,
  type PlaceError,
  type PlacePortDialed,
  type PlacePortRefusal,
} from "@outer/services/place"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PubSub,
  Schema,
  Scope,
  Stream,
} from "effect"
import {
  LeadChannelEndpoint,
  type LeadChannel,
  LeadChannelLost,
} from "#outer/lead/lead-channel-end"
import {
  outerLeadFeed,
  outerLeadObjects,
  outerLeadTerms,
} from "#outer/lead/lead-schema"
import { LeadConnections } from "#outer/lead/lead-connections"

export class PlacesChannelFailure extends Data.TaggedError(
  "PlacesChannelFailure",
)<{
  readonly message: string
  readonly reached: "no" | "unknown"
  readonly away?: true
  readonly transient?: true
  readonly slow?: true
  readonly callUnknown?: true
}> {}

type Lane = "calls" | "bulk"

type Answer = {
  readonly body: unknown
}

type Pending = {
  readonly answered: Deferred.Deferred<Answer, PlacesChannelFailure>
  readonly taken: Deferred.Deferred<void>
}

type LinkAsked = {
  readonly noticesOnly?: boolean
  readonly isolated?: boolean
  readonly personId: string
  readonly computerId: string
  readonly offer: LeadChannelOffer
  readonly lane: Lane
}

type Link = {
  readonly channel: LeadChannel
  readonly pending: Map<number, Pending>
  readonly scope: Scope.Closeable
  readonly asked: LinkAsked
  nextId: number
  lastUsed: number
}

type PlacesChannelsApi = {
  readonly direct: (input: LinkAsked) => boolean
  readonly ask: <N extends PlacesChannelCallName>(input: {
    readonly personId: string
    readonly computerId: string
    readonly offer: LeadChannelOffer
    readonly lane: Lane
    readonly name: N
    readonly value: PeerWireType<N>
    readonly within: Duration.Duration
    readonly label?: string
    readonly starts?: boolean
    readonly slowAfterMs?: number
  }) => Effect.Effect<
    PeerWireType<(typeof PEER_ASKED_REPLIES)[N]>,
    PlacesChannelFailure
  >
  readonly dialPort: (input: {
    readonly personId: string
    readonly computerId: string
    readonly spaceId: string
    readonly taskId: string
    readonly placeId: string
    readonly port: number
  }) => Effect.Effect<PlacePortDialed, PlaceError>
  readonly away: (computerId: string) => Effect.Effect<boolean>
  readonly heard: (computerId: string) => Effect.Effect<boolean>
  readonly apart: (computerId: string) => Effect.Effect<Option.Option<string>>
  readonly reachChanged: Stream.Stream<string>
  readonly answering: (computerId: string) => Effect.Effect<void>
}

export class PlacesChannels extends Context.Service<
  PlacesChannels,
  PlacesChannelsApi
>()("@outer/distro/PlacesChannels") {}

const IDLE_AFTER = Duration.seconds(60)
const SLOW_CALL_MILLIS = 5_000
const REJOIN_POLL = Duration.millis(50)
const REJOIN_POLLS = 40

const PORT_DECISION_WITHIN = Duration.seconds(10)
const TAKEN_WITHIN = Duration.seconds(10)
const SLOWEST_BYTES_PER_MILLI = 26
const TAKEN_LATE_MILLIS = 4_000
const OPEN_WITHIN = Duration.seconds(25)
const LEAD_FOR_CALL_WITHIN = Duration.seconds(10)
const STOPPING_BACK_WITHIN_MILLIS = 15_000
const PRESENCE_POLL = Duration.millis(500)
const STOPPING_NOT_AWAY_MILLIS = 90_000
const SLEEP_AWAY_AFTER_MILLIS = 15_000
const GOING_NOTICE_BEFORE_MILLIS = 60_000
const GOING_NOTICE_AFTER_MILLIS = 5_000
const ENDED_AWAY_AFTER_MILLIS = 60_000
const PRESENCE_READ_FOR_MILLIS = 500
const PAIRS_READ_FOR_MILLIS = 5_000

const LANE_STALLED_MILLIS = 10_000
const LANE_STALL_POLL = Duration.millis(250)

type PairsRead = {
  at: number
  pairs: ReadonlyArray<{
    readonly personId: string
    readonly computerId: string
  }>
}

type Stated = {
  readonly state: "connected" | "ended"
  readonly at: number
  readonly revision: number
  readonly term: number | undefined
}

type Going = {
  readonly kind: LeadComputerGoing["kind"]
  readonly at: number | undefined
  readonly term: number | undefined
}

type Presence = {
  readonly stated: Stated | undefined
  readonly going: Going | undefined
}

const goingBeforeEnding = (presence: Presence) => {
  const { going, stated } = presence
  if (
    going === undefined ||
    going.at === undefined ||
    stated === undefined ||
    stated.state !== "ended" ||
    going.term !== stated.term
  )
    return undefined
  return going.at >= stated.at - GOING_NOTICE_BEFORE_MILLIS &&
    going.at <= stated.at + GOING_NOTICE_AFTER_MILLIS
    ? going.kind
    : undefined
}

const withBefore = (callText: string, before: number) =>
  `{"before":${String(before)},${callText.slice(1)}`

const decodeStatement = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadConnectionStatementSchema),
)
const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadComputerStatusValueSchema),
)
const JUDGE_EVERY = Duration.seconds(1)
const ANSWERING_EVERY = Duration.seconds(2)

const PORT_REFUSALS: ReadonlySet<string> = new Set([
  "nothing_listens",
  "timed_out",
  "too_many_connections",
])

const isPortRefusal = (value: string): value is PlacePortRefusal =>
  PORT_REFUSALS.has(value)

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const jsonFrame = (value: PlacesChannelFrame) =>
  encoder.encode(JSON.stringify(value))

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
)
const decodeAnswer = Schema.decodeUnknownOption(PlacesChannelAnswerSchema)
const decodeDecision = Schema.decodeUnknownOption(
  PlacesChannelPortDecisionSchema,
)

const readJson = (frame: Uint8Array) => decodeJson(decoder.decode(frame))

const failureOf = (lost: LeadChannelLost) =>
  lost.reached === "unknown"
    ? new PlacesChannelFailure({
        message: lost.message,
        reached: lost.reached,
        transient: true,
      })
    : new PlacesChannelFailure({
        message: lost.message,
        reached: lost.reached,
      })

export const placesChannelsLayer = Layer.effect(
  PlacesChannels,
  Effect.gen(function* () {
    const endpoint = yield* LeadChannelEndpoint
    const connections = yield* LeadConnections
    const database = yield* SqliteGatewayDatabase
    const pairings = yield* OuterComputerPairingRepository
    const scope = yield* Effect.scope
    const links = new Map<string, Link>()
    const retired = new Set<Link>()
    const opening = new Map<
      string,
      Deferred.Deferred<Link, PlacesChannelFailure>
    >()
    const gaps = new Map<string, string>()
    const portsOpen = new Map<string, number>()
    const changes = yield* PubSub.unbounded<string>()
    const keyOf = (input: LinkAsked) =>
      `${input.personId}|${input.computerId}|${input.offer}|${input.lane}${input.isolated ? (input.noticesOnly ? "|notices" : "|offline") : ""}`
    const direct = (input: LinkAsked) =>
      links.get(keyOf(input))?.channel.snapshot().transport === "direct"
    const improve = channelRotation(endpoint, links, retired, scope)
    const forget = (key: string, link: Link, why: PlacesChannelFailure) =>
      Effect.gen(function* () {
        if (links.get(key) === link) links.delete(key)
        retired.delete(link)
        const waiting = [...link.pending.values()]
        link.pending.clear()
        yield* Effect.forEach(
          waiting,
          (entry) => Deferred.fail(entry.answered, why),
          { discard: true },
        )
        yield* Scope.close(link.scope, Exit.void)
      })
    const readAnswers = (key: string, link: Link) =>
      Effect.gen(function* () {
        while (true) {
          const frame = yield* link.channel.receive
          if (frame === null)
            return yield* forget(
              key,
              link,
              new PlacesChannelFailure({
                message: `${link.channel.peer} ended the channel`,
                reached: "unknown",
                transient: true,
              }),
            )
          const answer = Option.flatMap(readJson(frame), decodeAnswer)
          if (Option.isNone(answer)) continue
          const entry = link.pending.get(answer.value.id)
          if (entry === undefined) continue
          yield* Deferred.succeed(entry.taken, undefined)
          if ("taken" in answer.value) continue
          link.pending.delete(answer.value.id)
          const waiting = entry.answered
          if ("failed" in answer.value) {
            const failure = answer.value.failed
            yield* Deferred.fail(
              waiting,
              failure.reason === "failed"
                ? new PlacesChannelFailure({
                    message: failure.message,
                    reached: "unknown",
                  })
                : new PlacesChannelFailure({
                    message: failure.message,
                    reached: "no",
                    callUnknown: true,
                  }),
            )
          } else yield* Deferred.succeed(waiting, { body: answer.value.body })
        }
      }).pipe(
        Effect.catch((lost) => forget(key, link, failureOf(lost))),
        Effect.catchCause(() =>
          forget(
            key,
            link,
            new PlacesChannelFailure({
              message: `the channel to ${link.channel.peer} ended`,
              reached: "unknown",
              transient: true,
            }),
          ),
        ),
      )
    const openWithin = (
      input: {
        readonly personId: string
        readonly computerId: string
        readonly offer: LeadChannelOffer
        readonly use: LeadOpen["use"]
        readonly noticesOnly?: boolean
      },
      into: Scope.Scope,
      directOnly = false,
    ) =>
      endpoint
        .open(
          personRef(input.personId),
          { computer: input.computerId, offer: input.offer },
          input.use,
          directOnly,
          input.noticesOnly,
        )
        .pipe(
          Scope.provide(into),
          Effect.timeoutOption(OPEN_WITHIN),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new LeadChannelLost({
                    message: `no channel to ${input.computerId} was joined within ${Duration.format(OPEN_WITHIN)}`,
                    reached: "unknown",
                  }),
                ),
              onSome: Effect.succeed,
            }),
          ),
        )
    const openLink = (input: LinkAsked, key: string, directOnly = false) =>
      Effect.gen(function* () {
        const linkScope = yield* Scope.fork(scope)
        return yield* Effect.gen(function* () {
          const channel = yield* openWithin(
            { ...input, use: "calls" },
            linkScope,
            directOnly,
          ).pipe(
            Effect.tapError((lost) =>
              lost.gap === true
                ? Effect.sync(() => {
                    gaps.set(input.computerId, lost.message)
                  })
                : Effect.void,
            ),
            Effect.mapError(failureOf),
          )
          gaps.delete(input.computerId)
          yield* channel
            .send(
              jsonFrame({
                lane: "calls",
                ahead: Math.round(channel.peerAhead),
              } satisfies PlacesChannelOpening),
            )
            .pipe(Effect.mapError(failureOf))
          const link: Link = {
            channel,
            pending: new Map(),
            scope: linkScope,
            asked: {
              personId: input.personId,
              computerId: input.computerId,
              offer: input.offer,
              lane: input.lane,
              isolated: input.isolated,
              noticesOnly: input.noticesOnly,
            },
            nextId: 1,
            lastUsed: yield* Clock.currentTimeMillis,
          }
          yield* Effect.forkIn(readAnswers(key, link), linkScope)
          return link
        }).pipe(Effect.onError(() => Scope.close(linkScope, Exit.void)))
      })
    const linkFor = (
      input: LinkAsked,
    ): Effect.Effect<Link, PlacesChannelFailure> =>
      Effect.gen(function* () {
        const key = keyOf(input)
        const held = links.get(key)
        if (held !== undefined && !held.channel.joined())
          yield* Effect.sleep(REJOIN_POLL).pipe(
            Effect.repeat({
              until: () => held.channel.joined(),
              times: REJOIN_POLLS,
            }),
          )
        if (held !== undefined && held.channel.joined()) {
          yield* improve(key, held, openLink(input, key, true))
          held.lastUsed = yield* Clock.currentTimeMillis
          return held
        }
        const already = opening.get(key)
        if (already !== undefined) return yield* Deferred.await(already)
        const made = yield* Deferred.make<Link, PlacesChannelFailure>()
        opening.set(key, made)
        yield* openLink(input, key).pipe(
          Effect.onExit((opened) =>
            Effect.gen(function* () {
              if (opening.get(key) === made) opening.delete(key)
              if (Exit.isSuccess(opened)) {
                const before = links.get(key)
                if (before !== undefined && before !== opened.value)
                  retired.add(before)
                links.set(key, opened.value)
              }
              yield* Deferred.done(made, opened)
            }),
          ),
          Effect.ignore,
          Effect.forkIn(scope),
        )
        return yield* Deferred.await(made)
      })
    const ask: PlacesChannelsApi["ask"] = (input) =>
      Effect.gen(function* () {
        const began = yield* Clock.currentTimeMillis
        const answered = yield* asked(input).pipe(
          Effect.catchTag("PlacesChannelFailure", (failure) =>
            failure.reached === "no" && failure.away !== true
              ? Effect.flatMap(away(input.computerId), (isAway) =>
                  Effect.fail(
                    isAway
                      ? new PlacesChannelFailure({
                          message: failure.message,
                          reached: failure.reached,
                          away: true,
                          transient: true,
                        })
                      : failure,
                  ),
                )
              : Effect.fail(failure),
          ),
          Effect.exit,
        )
        const waited = (yield* Clock.currentTimeMillis) - began
        const slowAfterMs = input.slowAfterMs ?? SLOW_CALL_MILLIS
        if (Exit.isFailure(answered) || waited > slowAfterMs)
          yield* Effect.logInfo(
            Exit.isFailure(answered)
              ? "A call through a channel failed."
              : "A call through a channel took long.",
            {
              computerId: input.computerId,
              offer: input.offer,
              lane: input.lane,
              name: input.name,
              label: input.label,
              waitedMs: waited,
              failure: Exit.isFailure(answered)
                ? Cause.pretty(answered.cause).slice(0, 300)
                : undefined,
            },
          )
        return yield* answered
      })
    const cannotReachLead = (computerId: string) =>
      new PlacesChannelFailure({
        message: `This computer cannot reach its lead now, so it did not ask ${computerId}`,
        reached: "no",
        transient: true,
      })
    const saidItWent = (computerId: string, going: LeadComputerGoing["kind"]) =>
      new PlacesChannelFailure({
        message: `${computerId} said it was ${going === "sleep" ? "going to sleep" : "stopping"} and holds no connection to its lead now, so nothing was sent`,
        reached: "no",
        transient: true,
      })
    const goingNow = (personId: string, computerId: string) =>
      Effect.gen(function* () {
        const owner = personRef(personId)
        const standing = yield* connections.standingOf(owner)
        if (
          standing.state !== "leading" &&
          !(standing.state === "following" && standing.caughtUp)
        )
          return undefined
        if (
          standing.state === "leading" &&
          (yield* connections.present(owner)).some(
            (present) => present.computer === computerId,
          )
        )
          return undefined
        const presence = yield* presenceOf(
          leadOwnerId(owner),
          computerId,
          standing.state === "leading",
        )
        return presence.stated?.state === "connected"
          ? undefined
          : goingBeforeEnding(presence)
      })
    const backWithin = (personId: string, computerId: string, millis: number) =>
      Effect.gen(function* () {
        const until = (yield* Clock.currentTimeMillis) + millis
        while ((yield* Clock.currentTimeMillis) < until) {
          yield* Effect.sleep(PRESENCE_POLL)
          if ((yield* goingNow(personId, computerId)) !== "stopping")
            return true
        }
        return false
      })
    const placeTask = Schema.is(
      Schema.Struct({
        taskId: Schema.NonEmptyString,
        placeId: Schema.NonEmptyString,
      }),
    )
    const allowsTask = (
      policy: OfflineScope,
      personId: string,
      value: PeerWireType<PlacesChannelCallName>,
    ) =>
      Effect.gen(function* () {
        if (!placeTask(value)) return false
        const placeId = value.placeId
        const task = yield* database.db
          .select({ space: taskRows.spaceId })
          .from(taskRows)
          .where(
            and(
              eq(taskRows.taskId, value.taskId),
              eq(taskRows.personId, personId),
            ),
          )
          .get()
        return (
          task !== undefined &&
          policy.spaces.some(
            (space) =>
              space.spaceId === task.space && space.placeIds.includes(placeId),
          )
        )
      }).pipe(Effect.orElseSucceed(() => false))
    const asked: PlacesChannelsApi["ask"] = (input) =>
      Effect.gen(function* () {
        const began = yield* Clock.currentTimeMillis
        const owner = personRef(input.personId)
        const isolated =
          input.offer === "places" &&
          !(yield* connections.leads(owner)) &&
          Option.isNone(yield* connections.linkOf(owner))
        const marked = {
          ...input,
          isolated,
          noticesOnly: isolated && input.name === "place-notice.request",
        }
        const reached =
          isolated || direct(input)
            ? "reached"
            : yield* connections.leadWithin(
                personRef(input.personId),
                Duration.min(LEAD_FOR_CALL_WITHIN, input.within),
              )
        if (reached !== "reached")
          return yield* cannotReachLead(input.computerId)
        const going = yield* goingNow(input.personId, input.computerId)
        if (going === "sleep" && input.starts === true)
          return yield* saidItWent(input.computerId, going)
        if (going === "stopping") {
          if (input.offer === "places")
            return yield* saidItWent(input.computerId, going)
          const left =
            Duration.toMillis(input.within) -
            ((yield* Clock.currentTimeMillis) - began)
          const back = yield* backWithin(
            input.personId,
            input.computerId,
            Math.min(STOPPING_BACK_WITHIN_MILLIS, left),
          )
          if (!back) return yield* saidItWent(input.computerId, going)
        }
        const takenWithin = Duration.min(TAKEN_WITHIN, input.within)
        const found = yield* linkFor(marked).pipe(
          Effect.timeoutOption(takenWithin),
        )
        if (Option.isNone(found))
          return yield* new PlacesChannelFailure({
            message: `no channel to ${input.computerId} opened within ${Duration.format(takenWithin)}`,
            reached: "no",
            transient: true,
          })
        const link = found.value
        const offline = link.channel.offline
        if (
          !(yield* link.channel.mayStart) ||
          (offline &&
            (input.offer !== "places" ||
              (!offline.noticesOnly &&
                !(yield* allowsTask(offline, input.personId, input.value))) ||
              offline.noticesOnly !==
                (input.name === "place-notice.request"))) ||
          (!offline &&
            placeTask(input.value) &&
            "offlineBirth" in input.value &&
            input.value.offlineBirth !== undefined)
        )
          return yield* new PlacesChannelFailure({
            message:
              "A current permission is required to start work on this computer.",
            reached: "no",
          })
        const body = yield* encodePeerMessage(input.name)(
          input.value,
          link.channel.protocol,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new PlacesChannelFailure({
                message: `the call could not be written: ${cause.message}`,
                reached: "no",
              }),
          ),
        )
        const id = link.nextId
        link.nextId += 1
        link.lastUsed = yield* Clock.currentTimeMillis
        const entry: Pending = {
          answered: yield* Deferred.make<Answer, PlacesChannelFailure>(),
          taken: yield* Deferred.make<void>(),
        }
        link.pending.set(id, entry)
        const answer = yield* Effect.gen(function* () {
          const callText = JSON.stringify({ id, name: input.name, body })
          const callBytes = Buffer.byteLength(callText, "utf8")
          const stamped = yield* Deferred.make<{
            readonly before: number
            readonly waitFor: number
          }>()
          const sending = yield* Effect.forkIn(
            link.channel
              .sendStamped((heldAt, ahead) =>
                Effect.gen(function* () {
                  const waitFor = Math.min(
                    Duration.toMillis(input.within),
                    Math.max(
                      Duration.toMillis(takenWithin),
                      (ahead + callBytes) / SLOWEST_BYTES_PER_MILLI,
                    ),
                  )
                  const before = Math.ceil(heldAt + waitFor)
                  yield* Deferred.succeed(stamped, { before, waitFor })
                  return encoder.encode(withBefore(callText, before))
                }),
              )
              .pipe(Effect.mapError(failureOf)),
            link.scope,
          )
          return yield* Effect.gen(function* () {
            const laneStalled = Effect.gen(function* () {
              let seen = link.channel.progress().acked
              let since = yield* Clock.currentTimeMillis
              for (;;) {
                yield* Effect.sleep(LANE_STALL_POLL)
                const now = yield* Clock.currentTimeMillis
                const progress = link.channel.progress()
                if (progress.acked !== seen || progress.unacked === 0) {
                  seen = progress.acked
                  since = now
                } else if (now - since >= LANE_STALLED_MILLIS)
                  return now - since
              }
            })
            const left = yield* Effect.raceFirst(
              Effect.raceFirst(
                Deferred.await(stamped),
                Fiber.join(sending).pipe(Effect.andThen(Effect.never)),
              ).pipe(Effect.map(Option.some)),
              laneStalled.pipe(Effect.as(Option.none())),
            ).pipe(
              Effect.timeoutOption(input.within),
              Effect.map(Option.flatten),
            )
            if (Option.isNone(left)) {
              yield* Fiber.interrupt(sending)
              const went = yield* Deferred.poll(stamped)
              if (
                Option.isNone(went) ||
                !Exit.isSuccess(yield* Fiber.await(sending))
              )
                return yield* new PlacesChannelFailure({
                  message: `the call to ${input.computerId} could not leave this computer: the calls ahead of it on its channel had no answer for ${LANE_STALLED_MILLIS / 1000} s`,
                  reached: "no",
                  transient: true,
                })
            }
            const { before, waitFor } = Option.isSome(left)
              ? left.value
              : yield* Deferred.await(stamped)
            const taken = yield* Fiber.join(sending).pipe(
              Effect.andThen(Deferred.await(entry.taken)),
              Effect.timeoutOption(
                Duration.millis(
                  Math.max(
                    0,
                    before +
                      TAKEN_LATE_MILLIS -
                      (yield* Clock.currentTimeMillis),
                  ),
                ),
              ),
            )
            if (Option.isNone(taken))
              return yield* new PlacesChannelFailure({
                message: `${input.computerId} did not take the call within ${Duration.format(Duration.millis(waitFor + TAKEN_LATE_MILLIS))}`,
                reached: "unknown",
                slow: true,
              })
            return yield* Deferred.await(entry.answered).pipe(
              Effect.timeoutOption(input.within),
            )
          }).pipe(Effect.ensuring(Fiber.interrupt(sending)))
        }).pipe(Effect.ensuring(Effect.sync(() => link.pending.delete(id))))
        link.lastUsed = yield* Clock.currentTimeMillis
        if (Option.isNone(answer))
          return yield* new PlacesChannelFailure({
            message: `${input.computerId} did not answer within ${Duration.format(input.within)}`,
            reached: "unknown",
            slow: true,
          })
        const replyName = PEER_ASKED_REPLIES[input.name]
        return yield* decodePeerMessage(replyName)(
          answer.value.body,
          link.channel.protocol,
        ).pipe(
          Effect.mapError(
            () =>
              new PlacesChannelFailure({
                message: `${input.computerId}'s answer does not read here`,
                reached: "unknown",
              }),
          ),
        )
      })
    const sweep = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const link of Array.from(retired)) {
        if (link.pending.size > 0) continue
        retired.delete(link)
        yield* Scope.close(link.scope, Exit.void).pipe(Effect.forkIn(scope))
      }
      for (const [key, link] of Array.from(links.entries())) {
        if (now - link.lastUsed < Duration.toMillis(IDLE_AFTER))
          yield* improve(key, link, openLink(link.asked, key, true))
        if (
          link.pending.size > 0 ||
          now - link.lastUsed < Duration.toMillis(IDLE_AFTER)
        )
          continue
        links.delete(key)
        yield* link.channel.end.pipe(
          Effect.ignore,
          Effect.andThen(
            Deferred.await(link.channel.closed).pipe(
              Effect.ignore,
              Effect.timeoutOption(Duration.seconds(5)),
            ),
          ),
          Effect.andThen(Scope.close(link.scope, Exit.void)),
          Effect.forkIn(scope),
        )
      }
    })
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.sleep(Duration.seconds(10)).pipe(Effect.andThen(sweep)),
      ),
    )
    const takePortSlot = (computerId: string) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const portScope = yield* Scope.fork(scope)
          portsOpen.set(computerId, (portsOpen.get(computerId) ?? 0) + 1)
          const counted = { held: true }
          const release = Effect.sync(() => {
            if (!counted.held) return
            counted.held = false
            portsOpen.set(
              computerId,
              Math.max(0, (portsOpen.get(computerId) ?? 1) - 1),
            )
          })
          return { portScope, release }
        }),
      )
    const dialPort: PlacesChannelsApi["dialPort"] = (input) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const total = [...portsOpen.values()].reduce(
            (sum, count) => sum + count,
            0,
          )
          if (total >= LEAD_PORT_CHANNELS_EACH_WAY)
            return {
              kind: "refused",
              refusal: "too_many_connections",
            } as const
          const { portScope, release } = yield* takePortSlot(input.computerId)
          return yield* restore(dialPortIn(input, portScope, release)).pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit) && exit.value.kind === "open"
                ? Effect.void
                : Scope.close(portScope, Exit.void).pipe(
                    Effect.andThen(release),
                  ),
            ),
          )
        }),
      )
    const dialPortIn = (
      input: Parameters<PlacesChannelsApi["dialPort"]>[0],
      portScope: Scope.Closeable,
      release: Effect.Effect<void>,
    ): ReturnType<PlacesChannelsApi["dialPort"]> =>
      Effect.gen(function* () {
        const failed = (message: string) =>
          placeError({ code: "transport_failed", message })
        const channel = yield* openWithin(
          {
            personId: input.personId,
            computerId: input.computerId,
            offer: "places",
            use: "port",
          },
          portScope,
        ).pipe(Effect.mapError((lost) => failed(lost.message)))
        yield* Scope.addFinalizer(
          portScope,
          Deferred.await(channel.closed).pipe(
            Effect.ignore,
            Effect.ensuring(release),
            Effect.forkIn(scope),
            Effect.asVoid,
          ),
        )
        yield* channel
          .send(
            jsonFrame({
              lane: "port",
              spaceId: input.spaceId,
              taskId: input.taskId,
              placeId: input.placeId,
              port: input.port,
            } satisfies PlacesChannelOpening),
          )
          .pipe(Effect.mapError((lost) => failed(lost.message)))
        const decided = yield* channel.receive.pipe(
          Effect.timeoutOption(PORT_DECISION_WITHIN),
          Effect.mapError((lost) => failed(lost.message)),
        )
        const decision = Option.flatMap(
          Option.flatMap(decided, Option.fromNullOr),
          (frame) => Option.flatMap(readJson(frame), decodeDecision),
        )
        if (Option.isNone(decision))
          return yield* failed(
            `${input.computerId} did not say whether the port opens.`,
          )
        if ("refused" in decision.value) {
          const message = decision.value.refused.message
          if (isPortRefusal(message))
            return { kind: "refused", refusal: message } as const
          return yield* failed(message)
        }
        const finished = { heard: false }
        return {
          kind: "open",
          connection: {
            write: (bytes) =>
              channel
                .send(bytes)
                .pipe(Effect.mapError((lost) => failed(lost.message))),
            end: channel.end.pipe(
              Effect.mapError((lost) => failed(lost.message)),
            ),
            read: channel.receive.pipe(
              Effect.tap((bytes) =>
                Effect.sync(() => {
                  if (bytes === null) finished.heard = true
                }),
              ),
              Effect.mapError((lost) => failed(lost.message)),
            ),
            close: Effect.gen(function* () {
              if (!finished.heard) yield* channel.abort.pipe(Effect.ignore)
              yield* Scope.close(portScope, Exit.void)
            }),
          },
        } as const
      })
    const pairsRead: PairsRead = {
      at: Number.NEGATIVE_INFINITY,
      pairs: [],
    }
    const activePairs = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now - pairsRead.at < PAIRS_READ_FOR_MILLIS) return pairsRead.pairs
      const pairs = yield* pairings
        .listActivePairedComputers()
        .pipe(Effect.orElseSucceed(() => []))
      pairsRead.at = now
      pairsRead.pairs = pairs
        .filter((pair) => pair.status === "active" && pair.revokedAt === null)
        .map((pair) => ({
          personId: pair.personId,
          computerId: pair.peer.computerId,
        }))
      return pairsRead.pairs
    })
    const unstated = new Map<string, number>()
    const presentAt = new Map<string, number>()
    const endedRead = new Map<
      string,
      { readonly revision: number; readonly at: number }
    >()
    const presenceRead = new Map<
      string,
      { readonly presence: Presence; readonly at: number }
    >()
    const presenceOf = (owner: string, computerId: string, fresh = false) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const key = `${owner}|${computerId}`
        const known = presenceRead.get(key)
        if (
          !fresh &&
          known !== undefined &&
          now - known.at < PRESENCE_READ_FOR_MILLIS
        )
          return known.presence
        const rows = yield* database.db
          .select({
            key: outerLeadObjects.key,
            valueJson: outerLeadObjects.valueJson,
            revision: outerLeadObjects.revision,
            at: outerLeadFeed.at,
            term: outerLeadFeed.term,
          })
          .from(outerLeadObjects)
          .leftJoin(
            outerLeadFeed,
            and(
              eq(outerLeadFeed.owner, outerLeadObjects.owner),
              eq(outerLeadFeed.revision, outerLeadObjects.revision),
            ),
          )
          .where(
            and(
              eq(outerLeadObjects.owner, owner),
              inArray(outerLeadObjects.key, [
                leadConnectionKey(computerId),
                leadComputerStatusKey(computerId),
              ]),
            ),
          )
          .all()
          .pipe(Effect.orElseSucceed(() => []))
        const terms = yield* database.db
          .select({ term: max(outerLeadTerms.term) })
          .from(outerLeadTerms)
          .where(eq(outerLeadTerms.owner, owner))
          .all()
          .pipe(Effect.orElseSucceed(() => []))
        const current = terms[0]?.term ?? undefined
        const statementRow = rows.find(
          (row) => row.key === leadConnectionKey(computerId),
        )
        const statusRow = rows.find(
          (row) => row.key === leadComputerStatusKey(computerId),
        )
        const statement =
          statementRow === undefined
            ? Option.none()
            : decodeStatement(statementRow.valueJson)
        const status =
          statusRow === undefined
            ? Option.none()
            : decodeStatus(statusRow.valueJson)
        const statedTerm = statementRow?.term ?? undefined
        const presence: Presence = {
          stated:
            statementRow === undefined ||
            Option.isNone(statement) ||
            (statedTerm !== undefined &&
              current !== undefined &&
              statedTerm !== current)
              ? undefined
              : {
                  state: statement.value.state,
                  at: Date.parse(statement.value.at),
                  revision: statementRow.revision,
                  term: statedTerm,
                },
          going:
            statusRow === undefined ||
            Option.isNone(status) ||
            status.value.going === undefined
              ? undefined
              : {
                  kind: status.value.going.kind,
                  at:
                    statusRow.at === null
                      ? undefined
                      : Date.parse(statusRow.at),
                  term: statusRow.term ?? undefined,
                },
        }
        presenceRead.set(key, { presence, at: now })
        return presence
      })
    const firstRead = (key: string, revision: number, now: number) => {
      const known = endedRead.get(key)
      if (known !== undefined && known.revision === revision) return known.at
      endedRead.set(key, { revision, at: now })
      return now
    }
    const judged = (computerId: string) =>
      Effect.gen(function* () {
        const pair = (yield* activePairs).find(
          (candidate) => candidate.computerId === computerId,
        )
        if (pair === undefined) return { away: false, heard: false }
        const owner = personRef(pair.personId)
        const standing = yield* connections.standingOf(owner)
        if (
          standing.state !== "leading" &&
          !(standing.state === "following" && standing.caughtUp)
        )
          return { away: false, heard: false }
        if (standing.lead === computerId) return { away: false, heard: true }
        const ownerId = leadOwnerId(owner)
        const key = `${ownerId}|${computerId}`
        const now = yield* Clock.currentTimeMillis
        if (
          standing.state === "leading" &&
          (yield* connections.present(owner)).some(
            (present) => present.computer === computerId,
          )
        ) {
          unstated.delete(key)
          presentAt.set(key, now)
          return { away: false, heard: true }
        }
        const presence = yield* presenceOf(ownerId, computerId)
        if (
          presence.stated?.state === "connected" &&
          standing.state !== "leading"
        ) {
          unstated.delete(key)
          return { away: false, heard: true }
        }
        const stated =
          presence.stated?.state === "ended" ? presence.stated : undefined
        const firstMissing = unstated.get(key)
        if (stated === undefined && firstMissing === undefined)
          unstated.set(key, now)
        if (stated !== undefined) unstated.delete(key)
        const ended =
          stated === undefined
            ? Math.min(firstMissing ?? now, standing.since)
            : standing.state === "leading"
              ? Math.min(stated.at, now)
              : firstRead(key, stated.revision, now)
        const endedAt =
          standing.state === "leading"
            ? Math.max(ended, presentAt.get(key) ?? Number.NEGATIVE_INFINITY)
            : ended
        const endedFor = now - endedAt
        const going = goingBeforeEnding(presence)
        return {
          away:
            going === undefined
              ? endedFor >= ENDED_AWAY_AFTER_MILLIS
              : going === "sleep"
                ? endedFor >= SLEEP_AWAY_AFTER_MILLIS
                : endedFor >= STOPPING_NOT_AWAY_MILLIS,
          heard: false,
        }
      })
    const away: PlacesChannelsApi["away"] = (computerId) =>
      Effect.map(judged(computerId), (said) => said.away)
    const heard: PlacesChannelsApi["heard"] = (computerId) =>
      Effect.map(judged(computerId), (said) => said.heard)
    const lastJudged = new Map<string, string>()
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* () {
          yield* Effect.sleep(JUDGE_EVERY)
          for (const pair of yield* activePairs) {
            const said = yield* judged(pair.computerId)
            const now = `${said.away}|${said.heard}`
            const before = lastJudged.get(pair.computerId)
            lastJudged.set(pair.computerId, now)
            if (before !== undefined && before !== now)
              yield* PubSub.publish(changes, pair.computerId)
          }
        }),
      ),
    )
    const reachChanged = Stream.unwrap(
      Effect.map(PubSub.subscribe(changes), (here) =>
        Stream.fromSubscription(here),
      ),
    )
    const answering: PlacesChannelsApi["answering"] = (computerId) =>
      Effect.gen(function* () {
        while (!(yield* heard(computerId))) yield* Effect.sleep(ANSWERING_EVERY)
      })
    return PlacesChannels.of({
      direct,
      ask,
      dialPort,
      away,
      heard,
      apart: (computerId) =>
        Effect.succeed(Option.fromUndefinedOr(gaps.get(computerId))),
      reachChanged,
      answering,
    })
  }),
)
