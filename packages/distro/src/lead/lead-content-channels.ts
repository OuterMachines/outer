import { channelRotation } from "#outer/lead/channel-rotation"
import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import {
  LEAD_CONTENT_DATA_BYTES,
  LEAD_CONTENT_REQUESTS_AT_ONCE,
  LEAD_CONTENT_WINDOW_BYTES,
  type LeadContentAnswer,
  type LeadContentFor,
  type LeadContentRefusal,
  type LeadContentRequest,
} from "@outer/gate/contracts/lead-content-channel"
import { LEAD_MAX_CHUNK_BYTES } from "@outer/gate/contracts/lead-verbs"
import {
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
  Queue,
  Schedule,
  Scope,
  Semaphore,
  type Types,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  LeadChannelEndpoint,
  type LeadChannel,
  type LeadChannelLost,
} from "#outer/lead/lead-channel-end"
import { LeadConnections } from "#outer/lead/lead-connections"
import {
  decodeLeadContentAnswer,
  leadContentDataFrame,
  leadContentEndFrame,
  leadContentMoreFrame,
  leadContentRequestFrame,
  readLeadContentFrame,
} from "#outer/lead/lead-content-frames"
import {
  getLeadPieces,
  LEAD_CONTENT_ANSWER_WITHIN,
  LEAD_CONTENT_DATA_WITHIN,
  LeadContentCutShort,
  putLeadPieces,
} from "#outer/lead/lead-content-pieces"
import {
  leadContentSender,
  type LeadContentSender,
} from "#outer/lead/lead-content-sender"
import { Lead, LeadError } from "#outer/lead/lead-service"

export class LeadContentChannelFailure extends Data.TaggedError(
  "LeadContentChannelFailure",
)<{
  readonly message: string
  readonly reached: "no" | "unknown"
}> {}

type LeadContentPutAnswer =
  | {
      readonly outcome: "held"
      readonly held: number
      readonly complete: boolean
      readonly sent: number
    }
  | {
      readonly outcome: "refused"
      readonly reason: LeadContentRefusal
      readonly message: string
      readonly held?: number
    }

type LeadContentGetAnswer =
  | {
      readonly outcome: "content"
      readonly size: number
      readonly offset: number
      readonly received: number
    }
  | {
      readonly outcome: "refused"
      readonly reason: LeadContentRefusal
      readonly message: string
    }

type PutInput<E> = {
  readonly address: string
  readonly size: number
  readonly offset?: number
  readonly read: (
    offset: number,
    length: number,
  ) => Effect.Effect<Uint8Array, E>
  readonly for?: LeadContentFor
}

type GetInput<E> = {
  readonly folderId?: string
  readonly address: string
  readonly offset: number
  readonly length?: number
  readonly sources?: ReadonlyArray<string>
  readonly directOnly?: boolean
  readonly sized?: (size: number) => Effect.Effect<void, E>
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, E>
}

type LeadContentChannelsApi = {
  readonly offlineSources: (
    owner: LeadOwner,
    folderId: string,
  ) => Effect.Effect<readonly string[] | undefined>
  readonly put: <E>(
    owner: LeadOwner,
    input: PutInput<E>,
  ) => Effect.Effect<LeadContentPutAnswer, LeadContentChannelFailure | E>
  readonly probe: (
    owner: LeadOwner,
    input: { readonly address: string; readonly size: number },
  ) => Effect.Effect<LeadContentPutAnswer, LeadContentChannelFailure>
  readonly get: <E>(
    owner: LeadOwner,
    input: GetInput<E>,
  ) => Effect.Effect<
    LeadContentGetAnswer,
    LeadContentChannelFailure | LeadContentCutShort | E
  >
}

export class LeadContentChannels extends Context.Service<
  LeadContentChannels,
  LeadContentChannelsApi
>()("@outer/distro/LeadContentChannels") {}

type Getting = {
  readonly kind: "get"
  readonly answered: Deferred.Deferred<
    LeadContentAnswer,
    LeadContentChannelFailure
  >
  readonly data: Queue.Queue<Uint8Array | null | LeadContentChannelFailure>
  credited: number
  received: number
}

type Putting = {
  readonly kind: "put"
  readonly answered: Deferred.Deferred<
    LeadContentAnswer,
    LeadContentChannelFailure
  >
  credited: number
  wake: Deferred.Deferred<void> | undefined
}

type Pending = Getting | Putting

type Link = {
  readonly key: string
  readonly owner: string
  readonly computer: string
  readonly channel: LeadChannel
  readonly sender: LeadContentSender
  readonly pending: Map<number, Pending>
  readonly scope: Scope.Closeable
  readonly slots: Semaphore.Semaphore
  readonly gone: Deferred.Deferred<void>
  nextId: number
  lastUsed: number
  heard: number
}

const IDLE_AFTER_MILLIS = 60_000
const SWEEP_EVERY = Duration.seconds(15)
const OPEN_WITHIN = Duration.seconds(25)
const PEER_OPEN_WITHIN = Duration.seconds(5)
const RESUME_WITHIN_MILLIS = 60_000
const PEER_RESUME_WITHIN_MILLIS = 500
const RESUME_POLL = Duration.millis(100)
const PROGRESS_POLL = Duration.seconds(1)
const RESENDS_WITHOUT_PROGRESS = 4
const KEEP_BACKOFF_MILLIS = [250, 500, 1_000, 2_000, 5_000]

const failureOfLost = (lost: LeadChannelLost) =>
  new LeadContentChannelFailure({
    message: lost.message,
    reached: lost.reached,
  })

const failureOfLead = (error: LeadError) =>
  new LeadContentChannelFailure({ message: error.message, reached: "unknown" })

const putAnswerOf = (
  answer: LeadContentAnswer,
  sent: number,
): LeadContentPutAnswer => {
  if (answer.outcome === "held")
    return {
      outcome: "held",
      held: answer.held,
      complete: answer.complete,
      sent,
    }
  if (answer.outcome === "refused")
    return {
      outcome: "refused",
      reason: answer.reason,
      message: answer.message,
      ...(answer.held === undefined ? {} : { held: answer.held }),
    }
  return {
    outcome: "refused",
    reason: "invalid",
    message: "The host answered a put with content.",
  }
}

const probeAnswerOf = (answer: LeadContentPutAnswer): LeadContentPutAnswer =>
  answer.outcome === "refused" &&
  answer.reason === "offset_mismatch" &&
  answer.held !== undefined
    ? { outcome: "held", held: answer.held, complete: false, sent: 0 }
    : answer

const moveTo = (answer: LeadContentPutAnswer, offset: number) =>
  answer.outcome === "refused" &&
  answer.reason === "offset_mismatch" &&
  answer.held !== undefined &&
  answer.held !== offset
    ? Option.some(answer.held)
    : Option.none<number>()

const converge = <E>(
  from: number,
  putFrom: (offset: number) => Effect.Effect<LeadContentPutAnswer, E>,
) =>
  Effect.gen(function* () {
    let offset = from
    let furthest = from
    let still = 0
    let sent = 0
    while (true) {
      const answer = yield* putFrom(offset)
      if (answer.outcome === "held") sent += answer.sent
      const next = moveTo(answer, offset)
      if (Option.isNone(next))
        return answer.outcome === "held" ? { ...answer, sent } : answer
      if (next.value > furthest) {
        furthest = next.value
        still = 0
      } else still += 1
      if (still > RESENDS_WITHOUT_PROGRESS) return answer
      offset = next.value
    }
  })

const stillMoving = (link: Link, what: string, within: Duration.Duration) =>
  Effect.gen(function* () {
    const limit = Duration.toMillis(within)
    let acknowledged = link.channel.acknowledged()
    let since = yield* Clock.currentTimeMillis
    while (true) {
      yield* Effect.sleep(PROGRESS_POLL)
      const now = yield* Clock.currentTimeMillis
      const moved = link.channel.acknowledged()
      if (moved !== acknowledged) {
        acknowledged = moved
        since = now
      }
      since = Math.max(since, link.heard)
      if (now - since >= limit)
        return yield* new LeadContentChannelFailure({
          message: `${what}, and the content channel to ${link.channel.peer} moved nothing for ${Duration.format(within)}`,
          reached: "unknown",
        })
    }
  })

export const leadContentChannelsLayer = Layer.effect(
  LeadContentChannels,
  Effect.gen(function* () {
    const endpoint = yield* LeadChannelEndpoint
    const connections = yield* LeadConnections
    const identity = yield* LocalComputerIdentity
    const lead = yield* Lead
    const scope = yield* Effect.scope
    const links = new Map<string, Link>()
    const retired = new Set<Link>()
    const improve = channelRotation(endpoint, links, retired, scope)
    const kept = new Map<
      string,
      { readonly lead: string; readonly fiber: Fiber.Fiber<void> }
    >()
    const opening = new Map<
      string,
      Deferred.Deferred<Link, LeadContentChannelFailure>
    >()
    const self = identity.current().pipe(
      Effect.map((found) => found.computerId),
      Effect.mapError(
        () =>
          new LeadContentChannelFailure({
            message: "This computer's identity could not be read.",
            reached: "no",
          }),
      ),
    )
    const forget = (link: Link, why: LeadContentChannelFailure) =>
      Effect.gen(function* () {
        retired.delete(link)
        if (links.get(link.key) === link) links.delete(link.key)
        const waiting = [...link.pending.values()]
        link.pending.clear()
        for (const entry of waiting) {
          yield* Deferred.fail(entry.answered, why)
          if (entry.kind === "get") yield* Queue.offer(entry.data, why)
        }
        yield* Deferred.succeed(link.gone, undefined)
        yield* Scope.close(link.scope, Exit.void)
      })
    const queued = (link: Link, offered: Effect.Effect<boolean>) =>
      Effect.flatMap(offered, (taken) =>
        taken
          ? Effect.void
          : Effect.fail(
              new LeadContentChannelFailure({
                message: `the content channel to ${link.channel.peer} ended`,
                reached: "unknown",
              }),
            ),
      )
    const control = (link: Link, frame: Uint8Array) =>
      queued(link, link.sender.control(frame))
    const data = (link: Link, frame: Uint8Array) =>
      queued(link, link.sender.data(frame))
    const request = (link: Link, value: LeadContentRequest) =>
      leadContentRequestFrame(value, link.channel.protocol).pipe(
        Effect.mapError(
          () =>
            new LeadContentChannelFailure({
              message: "A content request could not be encoded.",
              reached: "no",
            }),
        ),
        Effect.flatMap((frame) => control(link, frame)),
      )
    const watched = <A, E>(
      link: Link,
      effect: Effect.Effect<A, E>,
      what: string,
      within: Duration.Duration,
    ) => Effect.raceFirst(effect, stillMoving(link, what, within))
    const refuseGet = (
      link: Link,
      id: number,
      entry: Getting,
      message: string,
    ) =>
      Effect.gen(function* () {
        link.pending.delete(id)
        yield* Queue.offer(
          entry.data,
          new LeadContentChannelFailure({ message, reached: "unknown" }),
        )
        yield* request(link, { id, cancel: true }).pipe(Effect.ignore)
      })
    const readFrames = (link: Link) =>
      Effect.gen(function* () {
        while (true) {
          const frame = yield* link.channel.receive
          if (frame === null)
            return yield* forget(
              link,
              new LeadContentChannelFailure({
                message: `${link.channel.peer} ended the content channel`,
                reached: "unknown",
              }),
            )
          link.heard = yield* Clock.currentTimeMillis
          const read = readLeadContentFrame(frame)
          if (Option.isNone(read)) continue
          if (read.value.kind === "more") {
            const entry = link.pending.get(read.value.id)
            if (entry?.kind !== "put") continue
            entry.credited += read.value.bytes
            const waiting = entry.wake
            entry.wake = undefined
            if (waiting !== undefined)
              yield* Deferred.succeed(waiting, undefined)
            continue
          }
          if (read.value.kind === "data") {
            const entry = link.pending.get(read.value.id)
            if (entry?.kind !== "get") continue
            const bytes = read.value.bytes
            if (bytes.byteLength > LEAD_CONTENT_DATA_BYTES) {
              yield* refuseGet(
                link,
                read.value.id,
                entry,
                `${link.channel.peer} sent a data frame larger than ${LEAD_CONTENT_DATA_BYTES} bytes`,
              )
              continue
            }
            if (entry.received + bytes.byteLength > entry.credited) {
              yield* refuseGet(
                link,
                read.value.id,
                entry,
                `${link.channel.peer} sent more of a get than this computer had taken room for`,
              )
              continue
            }
            entry.received += bytes.byteLength
            yield* Queue.offer(entry.data, bytes)
            continue
          }
          if (read.value.kind === "end") {
            const entry = link.pending.get(read.value.id)
            if (entry === undefined) continue
            link.pending.delete(read.value.id)
            if (entry.kind === "get") yield* Queue.offer(entry.data, null)
            continue
          }
          const answer = yield* decodeLeadContentAnswer(
            read.value.value,
            link.channel.protocol,
          ).pipe(Effect.option)
          if (Option.isNone(answer)) continue
          const entry = link.pending.get(answer.value.id)
          if (entry === undefined) continue
          if (yield* Deferred.isDone(entry.answered)) {
            link.pending.delete(answer.value.id)
            if (entry.kind === "get")
              yield* Queue.offer(
                entry.data,
                new LeadContentChannelFailure({
                  message:
                    answer.value.outcome === "refused"
                      ? answer.value.message
                      : "The host answered twice.",
                  reached: "unknown",
                }),
              )
            continue
          }
          yield* Deferred.succeed(entry.answered, answer.value)
          if (entry.kind === "put" || answer.value.outcome !== "content")
            link.pending.delete(answer.value.id)
        }
      }).pipe(
        Effect.catch((lost) => forget(link, failureOfLost(lost))),
        Effect.catchCause(() =>
          forget(
            link,
            new LeadContentChannelFailure({
              message: `the content channel to ${link.channel.peer} ended`,
              reached: "unknown",
            }),
          ),
        ),
      )
    const openLink = (
      owner: LeadOwner,
      computer: string,
      key: string,
      openWithin: Duration.Duration = OPEN_WITHIN,
      directOnly = false,
    ) =>
      Effect.gen(function* () {
        const linkScope = yield* Scope.fork(scope)
        const channel = yield* endpoint
          .open(owner, { computer, offer: "content" }, "calls", directOnly)
          .pipe(
            Scope.provide(linkScope),
            Effect.mapError(failureOfLost),
            Effect.timeoutOption(openWithin),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    new LeadContentChannelFailure({
                      message: `no content channel to ${computer} was joined within ${Duration.format(openWithin)}`,
                      reached: "unknown",
                    }),
                  ),
                onSome: Effect.succeed,
              }),
            ),
            Effect.tapError(() => Scope.close(linkScope, Exit.void)),
          )
        const now = yield* Clock.currentTimeMillis
        const link: Link = {
          key,
          owner: leadOwnerId(owner),
          computer,
          channel,
          sender: yield* leadContentSender(channel).pipe(
            Scope.provide(linkScope),
          ),
          pending: new Map(),
          scope: linkScope,
          slots: yield* Semaphore.make(LEAD_CONTENT_REQUESTS_AT_ONCE),
          gone: yield* Deferred.make<void>(),
          nextId: 1,
          lastUsed: now,
          heard: now,
        }
        yield* Effect.forkIn(readFrames(link), linkScope)
        yield* Effect.forkIn(
          Deferred.await(link.sender.stopped).pipe(
            Effect.catch((lost) => forget(link, failureOfLost(lost))),
          ),
          linkScope,
        )
        return link
      })
    const usable = (link: Link, waitMillis: number = RESUME_WITHIN_MILLIS) =>
      Effect.gen(function* () {
        const until = (yield* Clock.currentTimeMillis) + waitMillis
        while (true) {
          if (
            (yield* Deferred.isDone(link.gone)) ||
            (yield* Deferred.isDone(link.channel.closed))
          )
            return false
          if (link.channel.joined()) return true
          if ((yield* Clock.currentTimeMillis) >= until) return false
          yield* Effect.sleep(RESUME_POLL)
        }
      })
    const linkTo = (
      owner: LeadOwner,
      computer: string,
      options?: { readonly peer?: boolean; readonly directOnly?: boolean },
    ) =>
      Effect.gen(function* () {
        const isolated =
          options?.peer &&
          !(yield* connections.leads(owner)) &&
          Option.isNone(yield* connections.linkOf(owner))
        const key = `${leadOwnerId(owner)}|${computer}${isolated ? "|offline" : ""}`
        const waitMillis = options?.peer
          ? PEER_RESUME_WITHIN_MILLIS
          : RESUME_WITHIN_MILLIS
        const openWithin = options?.directOnly
          ? Duration.millis(750)
          : options?.peer
            ? PEER_OPEN_WITHIN
            : OPEN_WITHIN
        const held = links.get(key)
        if (held !== undefined && (yield* usable(held, waitMillis))) {
          if (options?.peer)
            yield* improve(
              key,
              held,
              openLink(owner, computer, key, Duration.seconds(2), true),
            )
          if (
            options?.directOnly &&
            held.channel.snapshot().transport !== "direct"
          )
            return yield* new LeadContentChannelFailure({
              message: "No direct route",
              reached: "no",
            })
          held.lastUsed = yield* Clock.currentTimeMillis
          return held
        }
        const already = opening.get(key)
        if (already !== undefined) {
          if (!options?.directOnly) return yield* Deferred.await(already)
          const ready = yield* Deferred.await(already).pipe(
            Effect.timeoutOption(openWithin),
          )
          if (
            Option.isSome(ready) &&
            ready.value.channel.snapshot().transport === "direct"
          )
            return ready.value
          return yield* new LeadContentChannelFailure({
            message: "No direct route",
            reached: "no",
          })
        }
        const made = yield* Deferred.make<Link, LeadContentChannelFailure>()
        opening.set(key, made)
        yield* openLink(
          owner,
          computer,
          key,
          openWithin,
          options?.directOnly,
        ).pipe(
          Effect.exit,
          Effect.flatMap((opened) =>
            Effect.gen(function* () {
              opening.delete(key)
              if (Exit.isSuccess(opened)) {
                const before = links.get(key)
                links.set(key, opened.value)
                if (before !== undefined && before !== opened.value)
                  retired.add(before)
              }
              yield* Deferred.done(made, opened)
            }),
          ),
          Effect.forkIn(scope),
        )
        return yield* Deferred.await(made)
      })
    const linkFor = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const standing = yield* connections.standingOf(owner)
        const followed =
          standing.state === "following"
            ? standing.lead
            : (kept.get(leadOwnerId(owner))?.lead ?? standing.lead)
        if (followed === null)
          return yield* new LeadContentChannelFailure({
            message: "This computer cannot reach its lead now.",
            reached: "no",
          })
        return yield* linkTo(owner, followed)
      })
    const enter = (link: Link, kind: Pending["kind"]) =>
      Effect.gen(function* () {
        const id = link.nextId
        link.nextId = link.nextId >= 4_294_967_295 ? 1 : link.nextId + 1
        link.lastUsed = yield* Clock.currentTimeMillis
        const answered = yield* Deferred.make<
          LeadContentAnswer,
          LeadContentChannelFailure
        >()
        const entry: Pending =
          kind === "get"
            ? {
                kind,
                answered,
                data: yield* Queue.unbounded<
                  Uint8Array | null | LeadContentChannelFailure
                >(),
                credited: LEAD_CONTENT_WINDOW_BYTES,
                received: 0,
              }
            : { kind, answered, credited: 0, wake: undefined }
        link.pending.set(id, entry)
        return { id, entry }
      })
    const leave = (link: Link, id: number, entry: Pending, done: boolean) =>
      Effect.gen(function* () {
        const still = link.pending.get(id) === entry
        if (still) link.pending.delete(id)
        if (entry.kind === "get") yield* Queue.shutdown(entry.data)
        if (!done && still)
          yield* request(link, { id, cancel: true }).pipe(Effect.ignore)
        link.lastUsed = yield* Clock.currentTimeMillis
        yield* link.slots.release(1)
      })
    const creditFor = (link: Link, entry: Putting, used: number) =>
      Effect.gen(function* () {
        while (entry.credited <= used) {
          if (yield* Deferred.isDone(entry.answered)) return 0
          const waiting = yield* Deferred.make<void>()
          entry.wake = waiting
          if (entry.credited > used) break
          yield* watched(
            link,
            Effect.raceFirst(
              Deferred.await(waiting),
              Effect.asVoid(Deferred.await(entry.answered)),
            ),
            `${link.channel.peer} gave no room for more of a put`,
            LEAD_CONTENT_DATA_WITHIN,
          )
        }
        return entry.credited - used
      })
    const putOnce = <E>(link: Link, input: PutInput<E>, offset: number) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* restore(link.slots.take(1))
          const { id, entry } = yield* enter(link, "put")
          return yield* restore(
            Effect.gen(function* () {
              if (entry.kind !== "put")
                return yield* new LeadContentChannelFailure({
                  message: "A put was entered as a get.",
                  reached: "no",
                })
              yield* request(link, {
                id,
                put: {
                  address: input.address,
                  size: input.size,
                  offset,
                  ...(input.for === undefined ? {} : { for: input.for }),
                },
              })
              let at = offset
              while (at < input.size) {
                const room = yield* creditFor(link, entry, at - offset)
                if (room === 0) break
                const bytes = yield* input.read(
                  at,
                  Math.min(LEAD_CONTENT_DATA_BYTES, room, input.size - at),
                )
                if (bytes.byteLength === 0)
                  return yield* new LeadContentChannelFailure({
                    message: `this computer read no bytes of ${input.address} at ${at}`,
                    reached: "no",
                  })
                yield* data(link, leadContentDataFrame(id, bytes))
                at += bytes.byteLength
              }
              yield* data(link, leadContentEndFrame(id))
              const answer = yield* watched(
                link,
                Deferred.await(entry.answered),
                `${link.channel.peer} did not answer a put`,
                LEAD_CONTENT_ANSWER_WITHIN,
              )
              return putAnswerOf(answer, at - offset)
            }),
          ).pipe(
            Effect.onExit((exit) =>
              leave(link, id, entry, Exit.isSuccess(exit)),
            ),
          )
        }),
      )
    const putHere = <E>(owner: LeadOwner, input: PutInput<E>, offset: number) =>
      Effect.gen(function* () {
        const session = { computer: yield* self, owner }
        return yield* putLeadPieces({
          session,
          address: input.address,
          size: input.size,
          offset,
          ...(input.for === undefined ? {} : { for: input.for }),
          take: (at, length) =>
            input.read(at, Math.min(length, LEAD_MAX_CHUNK_BYTES)),
        }).pipe(
          Effect.map(({ answer, sent }) =>
            answer.outcome === "held"
              ? ({ ...answer, sent } satisfies LeadContentPutAnswer)
              : (answer satisfies LeadContentPutAnswer),
          ),
          Effect.mapError((error) =>
            error instanceof LeadError ? failureOfLead(error) : error,
          ),
          Effect.provideService(Lead, lead),
        )
      })
    const putFrom = <E>(owner: LeadOwner, input: PutInput<E>, offset: number) =>
      Effect.flatMap(connections.leads(owner), (leading) =>
        leading
          ? putHere(owner, input, offset)
          : Effect.flatMap(linkFor(owner), (link) =>
              putOnce(link, input, offset),
            ),
      )
    const getHere = <E>(owner: LeadOwner, input: GetInput<E>) =>
      Effect.gen(function* () {
        const session = { computer: yield* self, owner }
        const got = yield* getLeadPieces({
          session,
          address: input.address,
          offset: input.offset,
          ...(input.length === undefined ? {} : { length: input.length }),
          first: (size) =>
            input.sized === undefined ? Effect.void : input.sized(size),
          each: input.write,
        }).pipe(
          Effect.mapError((error) =>
            error instanceof LeadError ? failureOfLead(error) : error,
          ),
          Effect.provideService(Lead, lead),
        )
        const answer: LeadContentGetAnswer =
          got.outcome === "refused"
            ? got
            : {
                outcome: "content",
                size: got.size,
                offset: input.offset,
                received: got.received,
              }
        return answer
      })
    const getFromLink = <E>(link: Link, input: GetInput<E>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (
            !(yield* link.channel.mayStart) ||
            (link.channel.offline &&
              !link.channel.offline.spaces.some((s) =>
                s.folderIds.some((f) => f === input.folderId),
              ))
          )
            return yield* new LeadContentChannelFailure({
              message:
                "This computer needs current permission for the requested Folder.",
              reached: "no",
            })
          yield* restore(link.slots.take(1))
          const { id, entry } = yield* enter(link, "get")
          return yield* restore(
            Effect.gen(function* () {
              if (entry.kind !== "get")
                return yield* new LeadContentChannelFailure({
                  message: "A get was entered as a put.",
                  reached: "no",
                })
              const get: Types.Mutable<
                Extract<LeadContentRequest, { readonly get: unknown }>["get"]
              > = { address: input.address, offset: input.offset }
              if (link.channel.offline && input.folderId)
                get.folderId = input.folderId
              if (input.length !== undefined) get.length = input.length
              yield* request(link, { id, get })
              const first = yield* watched(
                link,
                Deferred.await(entry.answered),
                `${link.channel.peer} did not answer a get`,
                LEAD_CONTENT_ANSWER_WITHIN,
              )
              if (first.outcome === "refused")
                return {
                  outcome: "refused",
                  reason: first.reason,
                  message: first.message,
                } satisfies LeadContentGetAnswer
              if (first.outcome !== "content")
                return yield* new LeadContentChannelFailure({
                  message: "The host answered a get with a put's answer.",
                  reached: "unknown",
                })
              if (first.offset !== input.offset || first.offset > first.size)
                return yield* new LeadContentChannelFailure({
                  message: "The computer answered a different content range.",
                  reached: "unknown",
                })
              if (input.sized !== undefined) yield* input.sized(first.size)
              const expected = Math.max(
                0,
                Math.min(first.size - first.offset, input.length ?? first.size),
              )
              let taken = 0
              while (true) {
                const item = yield* watched(
                  link,
                  Queue.take(entry.data),
                  `${link.channel.peer} sent nothing more of a get`,
                  LEAD_CONTENT_DATA_WITHIN,
                )
                if (item === null) break
                if (item instanceof LeadContentChannelFailure)
                  return yield* item
                if (item.byteLength === 0 || item.byteLength > expected - taken)
                  return yield* new LeadContentChannelFailure({
                    message:
                      "The computer sent data outside the requested content range.",
                    reached: "unknown",
                  })
                yield* input.write(item)
                taken += item.byteLength
                if (
                  entry.credited - taken <= LEAD_CONTENT_WINDOW_BYTES / 2 &&
                  taken < expected
                ) {
                  const more =
                    taken + LEAD_CONTENT_WINDOW_BYTES - entry.credited
                  entry.credited += more
                  yield* control(link, leadContentMoreFrame(id, more))
                }
              }
              if (taken < expected)
                return yield* new LeadContentCutShort({
                  message: `${link.channel.peer} ended a get of ${input.address} after ${taken} of ${expected} bytes`,
                  address: input.address,
                  expected,
                  received: taken,
                })
              return {
                outcome: "content",
                size: first.size,
                offset: first.offset,
                received: taken,
              } satisfies LeadContentGetAnswer
            }),
          ).pipe(
            Effect.onExit((exit) =>
              leave(link, id, entry, Exit.isSuccess(exit)),
            ),
          )
        }),
      )
    const getThere = <E>(owner: LeadOwner, input: GetInput<E>) =>
      Effect.flatMap(linkFor(owner), (link) => getFromLink(link, input))
    const getFromSources = <E>(
      owner: LeadOwner,
      input: GetInput<E>,
      sources: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const here = yield* self
        const candidates = [
          ...new Set(sources.filter((computer) => computer !== here)),
        ]
        if (candidates.length === 0)
          return {
            outcome: "refused",
            reason: "not_held",
            message: "No other computer was named to fetch this content from.",
          } satisfies LeadContentGetAnswer
        let lastRefusal: LeadContentGetAnswer | undefined
        let lastFailure: LeadContentChannelFailure | undefined
        for (const computer of candidates) {
          const opened = yield* linkTo(owner, computer, {
            peer: true,
            directOnly: input.directOnly === true,
          }).pipe(Effect.result)
          if (opened._tag === "Failure") {
            lastFailure = opened.failure
            continue
          }
          let wrote = false
          const got = yield* getFromLink(opened.success, {
            ...input,
            sized:
              input.sized === undefined
                ? undefined
                : (size) => {
                    wrote = true
                    return input.sized!(size)
                  },
            write: (bytes) => {
              wrote = true
              return input.write(bytes)
            },
          }).pipe(Effect.result)
          if (got._tag === "Success") {
            if (got.success.outcome === "content") return got.success
            lastRefusal = got.success
            if (
              got.success.reason === "not_held" ||
              got.success.reason === "missing" ||
              got.success.reason === "not_kept" ||
              got.success.reason === "not_lead"
            )
              continue
            return got.success
          }
          if (!wrote && got.failure instanceof LeadContentChannelFailure) {
            lastFailure = got.failure
            continue
          }
          return yield* Effect.fail(got.failure)
        }
        if (lastFailure !== undefined) return yield* Effect.fail(lastFailure)
        if (lastRefusal !== undefined) return lastRefusal
        return {
          outcome: "refused",
          reason: "not_held",
          message: "None of the computers asked holds this content.",
        } satisfies LeadContentGetAnswer
      })
    const keepOpen = (owner: LeadOwner, lead: string) =>
      Effect.gen(function* () {
        let failures = 0
        while (true) {
          const opened = yield* linkTo(owner, lead).pipe(Effect.exit)
          if (Exit.isSuccess(opened)) {
            failures = 0
            yield* Deferred.await(opened.value.gone)
            continue
          }
          const wait =
            KEEP_BACKOFF_MILLIS[
              Math.min(failures, KEEP_BACKOFF_MILLIS.length - 1)
            ] ?? 5_000
          failures += 1
          yield* Effect.sleep(Duration.millis(wait))
        }
      })
    const follow = (
      owner: LeadOwner,
      state: string,
      leading: string | null,
      here: string,
    ) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const current = kept.get(id)
        const stops = state === "leading" || leading === null
        if (!stops && (state !== "following" || leading === here)) return
        const target = stops ? null : leading
        if (current?.lead === target) return
        if (current !== undefined) {
          kept.delete(id)
          yield* Fiber.interrupt(current.fiber)
          const old = links.get(`${id}|${current.lead}`)
          if (old !== undefined)
            yield* old.channel.end.pipe(
              Effect.ignore,
              Effect.andThen(
                forget(
                  old,
                  new LeadContentChannelFailure({
                    message:
                      state === "leading"
                        ? `this computer leads now, so it no longer follows ${current.lead}`
                        : target === null
                          ? `this computer no longer follows ${current.lead}`
                          : `this computer follows ${target} now, not ${current.lead}`,
                    reached: "unknown",
                  }),
                ),
              ),
            )
        }
        if (target === null) return
        const fiber = yield* Effect.forkIn(keepOpen(owner, target), scope)
        kept.set(id, { lead: target, fiber })
      })
    yield* Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* connections.standings
        const here = yield* self.pipe(
          Effect.retry(Schedule.spaced(Duration.seconds(1))),
        )
        for (const now of yield* connections.standingsNow)
          yield* follow(now.owner, now.state, now.lead, here)
        while (true) {
          const change = yield* PubSub.take(changes)
          yield* follow(change.owner, change.state, change.lead, here)
        }
      }),
    ).pipe(Effect.forkIn(scope))
    const sweep = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const link of retired) {
        if (link.pending.size > 0) continue
        retired.delete(link)
        yield* link.channel.end.pipe(
          Effect.ignore,
          Effect.andThen(Scope.close(link.scope, Exit.void)),
          Effect.forkIn(scope),
        )
      }
      for (const link of Array.from(links.values())) {
        if (
          kept.get(link.owner)?.lead !== link.computer &&
          now - link.lastUsed < IDLE_AFTER_MILLIS
        )
          yield* improve(
            link.key,
            link,
            openLink(
              link.channel.owner,
              link.computer,
              link.key,
              Duration.seconds(2),
              true,
            ),
          )
        if (
          kept.get(link.owner)?.lead !== link.computer &&
          link.pending.size === 0 &&
          now - link.lastUsed > IDLE_AFTER_MILLIS
        ) {
          links.delete(link.key)
          yield* link.channel.end.pipe(Effect.ignore)
          yield* Deferred.succeed(link.gone, undefined)
          yield* Scope.close(link.scope, Exit.void)
        }
      }
    })
    yield* sweep.pipe(
      Effect.repeat(Schedule.spaced(SWEEP_EVERY)),
      Effect.forkIn(scope),
    )
    return LeadContentChannels.of({
      offlineSources: (owner, folderId) =>
        Effect.gen(function* () {
          if (
            (yield* connections.leads(owner)) ||
            Option.isSome(yield* connections.linkOf(owner))
          )
            return undefined
          const here = yield* self.pipe(Effect.orElseSucceed(() => undefined))
          const permissions = yield* endpoint.offline.view(owner)
          return permissions.flatMap((g) =>
            g.peer === here &&
            g.state === "active" &&
            g.folderIds.includes(folderId)
              ? [g.host]
              : [],
          )
        }),
      put: (owner, input) =>
        converge(input.offset ?? 0, (offset) => putFrom(owner, input, offset)),
      probe: (owner, input) =>
        putFrom(
          owner,
          { ...input, read: () => Effect.succeed(new Uint8Array()) },
          input.size,
        ).pipe(Effect.map(probeAnswerOf)),
      get: (owner, input) =>
        input.sources !== undefined
          ? getFromSources(owner, input, input.sources)
          : Effect.flatMap(connections.leads(owner), (leading) =>
              leading ? getHere(owner, input) : getThere(owner, input),
            ),
    })
  }),
)
