import { servePendingFolder } from "#outer/folders/pending-folder-versions"
import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import {
  LEAD_CONTENT_DATA_BYTES,
  LEAD_CONTENT_REQUESTS_AT_ONCE,
  LEAD_CONTENT_WINDOW_BYTES,
  type LeadContentAnswer,
  type LeadContentRequest,
} from "@outer/gate/contracts/lead-content-channel"
import {
  LEAD_MAX_CHUNK_BYTES,
  type LeadPutAnswer,
} from "@outer/gate/contracts/lead-verbs"
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  type Scope,
} from "effect"
import {
  LeadChannelEndpoint,
  type LeadChannel,
} from "#outer/lead/lead-channel-end"
import { LeadContent } from "#outer/lead/lead-content"
import { LeadConnections } from "#outer/lead/lead-connections"
import {
  decodeLeadContentRequest,
  leadContentAnswerFrame,
  leadContentDataFrame,
  leadContentEndFrame,
  leadContentIdOf,
  leadContentMoreFrame,
  readLeadContentFrame,
} from "#outer/lead/lead-content-frames"
import {
  getLeadPieces,
  LEAD_CONTENT_DATA_WITHIN,
  LeadContentCutShort,
  putLeadPieces,
} from "#outer/lead/lead-content-pieces"
import {
  LeadContentHere,
  type LeadHereError,
  LeadSettingsHere,
} from "#outer/lead/lead-ports"
import { leadContentSender } from "#outer/lead/lead-content-sender"

type Session = { readonly computer: string; readonly owner: LeadOwner }

type PutHead = Extract<LeadContentRequest, { readonly put: unknown }>["put"]
type GetHead = Extract<LeadContentRequest, { readonly get: unknown }>["get"]

type PutServed = {
  readonly kind: "put"
  readonly queue: Queue.Queue<Uint8Array | null>
  readonly pieces: Array<number>
  covered: number
  credited: number
  received: number
  fiber: Fiber.Fiber<void> | undefined
}

type GetServed = {
  readonly kind: "get"
  credited: number
  sent: number
  reserved: number
  wake: Deferred.Deferred<void> | undefined
  fiber: Fiber.Fiber<void> | undefined
}

type Served = PutServed | GetServed

type Drain = {
  limit: number
  readonly roundTrips: Array<number>
  grantedIdleAt: number | null
  busySince: number | null
  busyMillis: number
  busyBytes: number
}

type Waiter = {
  readonly bytes: number
  readonly ready: Deferred.Deferred<void>
}

type Pool = {
  readonly limit: number
  reserved: number
  readonly waiters: Array<Waiter>
}

const PUTS_HELD_BYTES = 8_388_608
const GETS_HELD_BYTES = 2 * LEAD_CONTENT_WINDOW_BYTES
const LIVE_POLL = Duration.seconds(1)
const GRANT_LEAST_BYTES = 65_536
const GRANT_STEP_LEAST_BYTES = 16_384
const GRANT_QUEUED_MILLIS = 50
const GRANT_SAMPLE_MILLIS = 100
const ROUND_TRIPS_KEPT = 4

const grantFor = (rate: number, roundTrip: number) =>
  Math.min(
    LEAD_CONTENT_WINDOW_BYTES,
    Math.max(
      GRANT_LEAST_BYTES,
      Math.round(rate * (roundTrip + GRANT_QUEUED_MILLIS)),
    ),
  )

const grantStep = (limit: number) =>
  Math.min(
    LEAD_CONTENT_DATA_BYTES,
    Math.max(GRANT_STEP_LEAST_BYTES, Math.floor(limit / 4)),
  )

class ContentStopped extends Data.TaggedError("ContentStopped")<{
  readonly message: string
}> {}

class PutMoved extends Data.TaggedError("PutMoved")<{
  readonly held: number
}> {}

const joined = (pieces: ReadonlyArray<Uint8Array>, size: number) => {
  if (pieces.length === 1 && pieces[0] !== undefined) return pieces[0]
  const bytes = new Uint8Array(size)
  let at = 0
  for (const piece of pieces) {
    bytes.set(piece, at)
    at += piece.byteLength
  }
  return bytes
}

const answerOfPut = (id: number, put: LeadPutAnswer): LeadContentAnswer =>
  put.outcome === "held"
    ? { id, outcome: "held", held: put.held, complete: put.complete }
    : {
        id,
        outcome: "refused",
        reason: put.reason,
        message: put.message,
        ...(put.held === undefined ? {} : { held: put.held }),
      }

const serveChannel = (channel: LeadChannel) =>
  Effect.gen(function* () {
    if (channel.offline?.pendingFolderId) {
      yield* servePendingFolder(channel, channel.offline.pendingFolderId)
      return
    }
    const connections = yield* LeadConnections
    const contentHere = yield* Effect.serviceOption(LeadContentHere)
    const uploads = yield* Effect.serviceOption(LeadContent)
    const settingsHere = yield* Effect.serviceOption(LeadSettingsHere)
    const scope = yield* Effect.scope
    const sender = yield* leadContentSender(channel)
    const session: Session = { computer: channel.peer, owner: channel.owner }
    const served = new Map<number, Served>()
    const started = yield* Clock.currentTimeMillis
    const budget = {
      outstanding: 0,
      heard: started,
      freed: started,
      turn: 0,
    }
    const drain: Drain = {
      limit: GRANT_LEAST_BYTES,
      roundTrips: [],
      grantedIdleAt: null,
      busySince: null,
      busyMillis: 0,
      busyBytes: 0,
    }
    const idle = (now: number) => {
      if (drain.busySince !== null) drain.busyMillis += now - drain.busySince
      drain.busySince = null
      drain.grantedIdleAt = null
    }
    const roundTrip = () =>
      drain.roundTrips.length === 0 ? 0 : Math.min(...drain.roundTrips)
    const drained = (bytes: number, wanting: boolean) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        if (drain.grantedIdleAt !== null) {
          drain.roundTrips.push(now - drain.grantedIdleAt)
          if (drain.roundTrips.length > ROUND_TRIPS_KEPT)
            drain.roundTrips.shift()
          drain.grantedIdleAt = null
        }
        drain.busyBytes += bytes
        const busy =
          drain.busyMillis +
          (drain.busySince === null ? 0 : now - drain.busySince)
        if (busy >= GRANT_SAMPLE_MILLIS) {
          drain.limit = grantFor(drain.busyBytes / busy, roundTrip())
          drain.busyBytes = 0
          drain.busyMillis = 0
          drain.busySince = budget.outstanding > 0 ? now : null
        }
        if (budget.outstanding > 0) return
        idle(now)
        if (wanting)
          drain.limit = Math.min(LEAD_CONTENT_WINDOW_BYTES, drain.limit * 2)
      })
    const puts: Pool = { limit: PUTS_HELD_BYTES, reserved: 0, waiters: [] }
    const gets: Pool = { limit: GETS_HELD_BYTES, reserved: 0, waiters: [] }
    const answer = (value: LeadContentAnswer) =>
      Effect.flatMap(
        leadContentAnswerFrame(value, channel.protocol),
        sender.control,
      ).pipe(Effect.asVoid)
    const failed = (id: number, message: string) =>
      answer({ id, outcome: "refused", reason: "failed", message })
    const live = (what: string) =>
      Effect.gen(function* () {
        const limit = Duration.toMillis(LEAD_CONTENT_DATA_WITHIN)
        while (true) {
          yield* Effect.sleep(LIVE_POLL)
          const now = yield* Clock.currentTimeMillis
          if (now - Math.max(budget.heard, budget.freed) >= limit)
            return yield* new ContentStopped({
              message: `${what}, and ${channel.peer}'s content channel moved nothing for ${Duration.format(LEAD_CONTENT_DATA_WITHIN)}.`,
            })
        }
      })
    const whileLive = <A, E>(effect: Effect.Effect<A, E>, what: string) =>
      Effect.raceFirst(effect, live(what))
    const admit = (pool: Pool) =>
      Effect.gen(function* () {
        while (true) {
          const first = pool.waiters[0]
          if (first === undefined || pool.reserved + first.bytes > pool.limit)
            return
          pool.waiters.shift()
          pool.reserved += first.bytes
          yield* Deferred.succeed(first.ready, undefined)
        }
      })
    const free = (pool: Pool, bytes: number) =>
      Effect.gen(function* () {
        if (bytes <= 0) return
        pool.reserved -= bytes
        budget.freed = yield* Clock.currentTimeMillis
        yield* admit(pool)
      })
    const reserve = (pool: Pool, bytes: number, what: string) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (
            pool.waiters.length === 0 &&
            pool.reserved + bytes <= pool.limit
          ) {
            pool.reserved += bytes
            return
          }
          const waiter: Waiter = { bytes, ready: yield* Deferred.make<void>() }
          pool.waiters.push(waiter)
          yield* admit(pool)
          yield* restore(whileLive(Deferred.await(waiter.ready), what)).pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit)
                ? Effect.void
                : Effect.gen(function* () {
                    const at = pool.waiters.indexOf(waiter)
                    if (at >= 0) pool.waiters.splice(at, 1)
                    else if (yield* Deferred.isDone(waiter.ready))
                      yield* free(pool, bytes)
                    yield* admit(pool)
                  }),
            ),
          )
        }),
      )
    const wantingPuts = () =>
      [...served].flatMap(([id, entry]) =>
        entry.kind === "put" && entry.covered > entry.credited
          ? [{ id, entry }]
          : [],
      )
    const grant = Effect.gen(function* () {
      while (budget.outstanding < drain.limit) {
        const wanting = wantingPuts()
        const next = wanting[budget.turn % Math.max(1, wanting.length)]
        if (next === undefined) return
        budget.turn += 1
        const give = Math.min(
          next.entry.covered - next.entry.credited,
          drain.limit - budget.outstanding,
          grantStep(drain.limit),
        )
        if (budget.outstanding === 0) {
          const now = yield* Clock.currentTimeMillis
          drain.grantedIdleAt ??= now
          drain.busySince ??= now
        }
        next.entry.credited += give
        budget.outstanding += give
        yield* sender.control(leadContentMoreFrame(next.id, give))
      }
    })
    const covering = (entry: PutServed, length: number) =>
      Effect.sync(() => {
        entry.pieces.push(length)
        entry.covered += length
      })
    const release = (id: number, entry: Served) =>
      Effect.gen(function* () {
        if (served.get(id) === entry) served.delete(id)
        if (entry.kind === "get") {
          const reserved = entry.reserved
          entry.reserved = 0
          yield* free(gets, reserved)
          return
        }
        yield* Queue.shutdown(entry.queue)
        budget.outstanding -= entry.credited - entry.received
        entry.credited = entry.received
        if (budget.outstanding === 0) idle(yield* Clock.currentTimeMillis)
        const pieces = entry.pieces.reduce((sum, piece) => sum + piece, 0)
        entry.pieces.length = 0
        yield* free(puts, pieces)
        yield* grant
      })
    const stop = (id: number, entry: Served) =>
      Effect.gen(function* () {
        yield* release(id, entry)
        const fiber = entry.fiber
        if (fiber !== undefined)
          yield* Effect.forkIn(Fiber.interrupt(fiber), scope)
      })
    const putHere = (id: number, head: PutHead, entry: PutServed) =>
      Effect.gen(function* () {
        if (!(yield* connections.leads(channel.owner)))
          return yield* answer({
            id,
            outcome: "refused",
            reason: "not_lead",
            message: "This computer does not lead this owner's feed now.",
          })
        if (head.for !== undefined && Option.isSome(settingsHere)) {
          const policy = yield* settingsHere.value.policy(channel.owner)
          if (!policy.keepsFiles)
            return yield* answer({
              id,
              outcome: "refused",
              reason: "not_kept",
              message: "This lead does not keep files.",
            })
        }
        let position = head.offset
        let ended = false
        let returned = false
        let left: Uint8Array | undefined
        const take = (from: number, length: number) =>
          Effect.gen(function* () {
            if (returned) {
              returned = false
              yield* free(puts, entry.pieces.shift() ?? 0)
            }
            if (from !== position) return yield* new PutMoved({ held: from })
            if (entry.pieces.length === 0)
              yield* Effect.uninterruptibleMask((restore) =>
                restore(
                  reserve(puts, length, "This computer had no room for a put"),
                ).pipe(Effect.andThen(covering(entry, length))),
              )
            const ahead = Math.min(
              head.size - position - length,
              LEAD_MAX_CHUNK_BYTES,
            )
            if (
              ahead > 0 &&
              entry.pieces.length < 2 &&
              puts.waiters.length === 0 &&
              puts.reserved + ahead <= puts.limit
            ) {
              puts.reserved += ahead
              yield* covering(entry, ahead)
            }
            yield* grant
            const pieces: Array<Uint8Array> = []
            let bytes = 0
            if (left !== undefined) {
              pieces.push(left)
              bytes += left.byteLength
              left = undefined
            }
            while (bytes < length && !ended) {
              const taken = yield* whileLive(
                Queue.take(entry.queue),
                `${channel.peer} sent no more of a put`,
              )
              if (taken === null) {
                ended = true
                break
              }
              pieces.push(taken)
              bytes += taken.byteLength
            }
            if (bytes === 0) return null
            const whole = joined(pieces, bytes)
            const piece =
              whole.byteLength <= length ? whole : whole.subarray(0, length)
            if (whole.byteLength > length) left = whole.subarray(length)
            position += piece.byteLength
            returned = true
            return piece
          })
        const put = yield* putLeadPieces({
          session,
          address: head.address,
          size: head.size,
          offset: head.offset,
          ...(head.for === undefined ? {} : { for: head.for }),
          take,
        })
        return yield* answer(answerOfPut(id, put.answer))
      }).pipe(
        Effect.catchTag("PutMoved", (moved) =>
          answer({
            id,
            outcome: "refused",
            reason: "offset_mismatch",
            message: `The lead holds ${moved.held} bytes of this owner's upload; continue from there.`,
            held: moved.held,
          }),
        ),
        Effect.catchTag(["LeadError", "ContentStopped"], (error) =>
          failed(id, error.message),
        ),
      )
    const creditFor = (entry: GetServed) =>
      Effect.gen(function* () {
        while (entry.credited - entry.sent <= 0) {
          const waiting = yield* Deferred.make<void>()
          entry.wake = waiting
          if (entry.credited - entry.sent > 0) break
          yield* whileLive(
            Deferred.await(waiting),
            `${channel.peer} took none of a get`,
          )
        }
        return entry.credited - entry.sent
      })
    const streamGetChunk = (entry: GetServed, id: number, bytes: Uint8Array) =>
      Effect.gen(function* () {
        let at = 0
        while (at < bytes.byteLength) {
          const credit = yield* creditFor(entry)
          if (!(yield* channel.stillMember))
            yield* new ContentStopped({
              message: "This computer no longer belongs to the owner.",
            })
          const part = bytes.subarray(
            at,
            at + Math.min(LEAD_CONTENT_DATA_BYTES, credit),
          )
          entry.sent += part.byteLength
          at += part.byteLength
          yield* sender.data(leadContentDataFrame(id, part))
        }
        const reserved = entry.reserved
        entry.reserved = 0
        yield* free(gets, reserved)
      })
    const reserveGetRoom = (entry: GetServed, wanted: number) =>
      Effect.gen(function* () {
        yield* creditFor(entry)
        const bytes = Math.min(wanted, LEAD_CONTENT_WINDOW_BYTES)
        yield* Effect.uninterruptibleMask((restore) =>
          restore(
            reserve(gets, bytes, "This computer had no room for a get"),
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                entry.reserved += bytes
              }),
            ),
          ),
        )
        return bytes
      })
    const getLocalHere = (
      id: number,
      head: GetHead,
      entry: GetServed,
      missingReason: "not_held" | "not_kept" | "missing",
      missingMessage: string,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(contentHere))
          return yield* answer({
            id,
            outcome: "refused",
            reason: missingReason,
            message: missingMessage,
          })
        const here = contentHere.value
        const ownerId = leadOwnerId(channel.owner)
        let source:
          | {
              readonly size: number
              readonly read: (
                offset: number,
                maxBytes: number,
              ) => Effect.Effect<Uint8Array, LeadHereError>
            }
          | undefined
        if (Option.isSome(here.folders)) {
          const folderSize = yield* here.folders.value.sizeOf(head.address)
          if (
            Option.isSome(folderSize) &&
            (yield* here.folders.value.maySend(
              channel.owner,
              head.address,
              channel.offline ? head.folderId : undefined,
            ))
          ) {
            const folders = here.folders.value
            source = {
              size: folderSize.value,
              read: (offset, maxBytes) =>
                folders.readChunk({
                  address: head.address,
                  offset,
                  maxBytes,
                }),
            }
          }
        }
        if (source === undefined && channel.offline)
          return yield* answer({
            id,
            outcome: "refused",
            reason: "not_held",
            message: missingMessage,
          })
        if (source === undefined) {
          const carrySize = yield* here
            .carrySizeOf(ownerId, head.address)
            .pipe(Effect.orElseSucceed(() => Option.none<number>()))
          if (Option.isSome(carrySize))
            source = {
              size: carrySize.value,
              read: (offset, maxBytes) =>
                here.carryReadChunk({
                  owner: ownerId,
                  address: head.address,
                  offset,
                  maxBytes,
                }),
            }
        }
        if (source === undefined) {
          const held = yield* here
            .journalHeld(ownerId, [head.address])
            .pipe(Effect.orElseSucceed(() => new Set<string>()))
          if (held.has(head.address)) {
            const bytes = yield* here
              .journalBytes(head.address)
              .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()))
            if (Option.isSome(bytes)) {
              const whole = bytes.value
              source = {
                size: whole.byteLength,
                read: (offset, maxBytes) =>
                  Effect.succeed(whole.subarray(offset, offset + maxBytes)),
              }
            }
          }
        }
        if (source === undefined && Option.isSome(uploads)) {
          const uploaded = (offset: number, length: number) =>
            uploads.value
              .getUpload(ownerId, { address: head.address, offset, length })
              .pipe(
                Effect.option,
                Effect.map((answer) =>
                  Option.isSome(answer) && answer.value.outcome === "content"
                    ? answer.value
                    : undefined,
                ),
              )
          const held = yield* uploaded(0, 1)
          if (held !== undefined)
            source = {
              size: held.size,
              read: (offset, length) =>
                uploaded(offset, length).pipe(
                  Effect.map((piece) => piece?.bytes ?? new Uint8Array()),
                ),
            }
        }
        if (source === undefined)
          return yield* answer({
            id,
            outcome: "refused",
            reason: missingReason,
            message: missingMessage,
          })
        if (head.offset < 0 || head.offset > source.size)
          return yield* answer({
            id,
            outcome: "refused",
            reason: "invalid",
            message: "The offset is past the end of the content.",
          })
        const end =
          head.length === undefined
            ? source.size
            : Math.min(source.size, head.offset + head.length)
        yield* answer({
          id,
          outcome: "content",
          size: source.size,
          offset: head.offset,
        })
        let offset = head.offset
        while (offset < end) {
          const wanted = Math.min(LEAD_MAX_CHUNK_BYTES, end - offset)
          const length = Math.max(
            1,
            Math.min(wanted, yield* reserveGetRoom(entry, wanted)),
          )
          const chunk = yield* source.read(offset, length).pipe(
            Effect.mapError(
              () =>
                new LeadContentCutShort({
                  message: "This computer could not read more of that content.",
                  address: head.address,
                  expected: end - head.offset,
                  received: offset - head.offset,
                }),
            ),
          )
          const bytes = chunk.subarray(0, Math.min(length, end - offset))
          if (bytes.byteLength === 0)
            return yield* new LeadContentCutShort({
              message: "This computer read no bytes where it holds some.",
              address: head.address,
              expected: end - head.offset,
              received: offset - head.offset,
            })
          yield* streamGetChunk(entry, id, bytes)
          offset += bytes.byteLength
        }
        return yield* Effect.asVoid(sender.data(leadContentEndFrame(id)))
      })
    const getHere = (id: number, head: GetHead, entry: GetServed) =>
      Effect.gen(function* () {
        const leading = yield* connections.leads(channel.owner)
        if (!leading || channel.offline)
          return yield* getLocalHere(
            id,
            head,
            entry,
            "not_held",
            "This computer does not hold that content.",
          )
        const got = yield* getLeadPieces<
          Effect.Error<ReturnType<typeof answer>> | ContentStopped
        >({
          session,
          address: head.address,
          offset: head.offset,
          ...(head.length === undefined ? {} : { length: head.length }),
          room: (wanted) => reserveGetRoom(entry, wanted),
          first: (size) =>
            answer({ id, outcome: "content", size, offset: head.offset }),
          each: (bytes) => streamGetChunk(entry, id, bytes),
        })
        if (
          got.outcome === "refused" &&
          (got.reason === "not_kept" || got.reason === "missing")
        ) {
          const reserved = entry.reserved
          entry.reserved = 0
          yield* free(gets, reserved)
          return yield* getLocalHere(id, head, entry, got.reason, got.message)
        }
        if (got.outcome === "refused")
          return yield* answer({
            id,
            outcome: "refused",
            reason: got.reason,
            message: got.message,
          })
        return yield* Effect.asVoid(sender.data(leadContentEndFrame(id)))
      }).pipe(
        Effect.catchTag(
          ["LeadError", "LeadContentCutShort", "ContentStopped"],
          (error) => failed(id, error.message),
        ),
      )
    const begin = (id: number, request: LeadContentRequest) =>
      Effect.gen(function* () {
        if ("cancel" in request) {
          const entry = served.get(id)
          if (entry !== undefined) yield* stop(id, entry)
          return
        }
        if (
          !(yield* channel.mayStart) ||
          (channel.offline &&
            ("put" in request ||
              !channel.offline.spaces.some((s) =>
                s.folderIds.some((id) => id === request.get.folderId),
              )))
        ) {
          yield* failed(id, "A current permission for this Folder is required.")
          return
        }
        if (!(yield* channel.stillMember)) {
          yield* failed(id, "This computer no longer belongs to the owner.")
          return
        }
        if (served.size >= LEAD_CONTENT_REQUESTS_AT_ONCE || served.has(id)) {
          yield* answer({
            id,
            outcome: "refused",
            reason: "too_many",
            message: `A content channel takes at most ${LEAD_CONTENT_REQUESTS_AT_ONCE} requests at once.`,
          })
          return
        }
        if ("put" in request) {
          const entry: PutServed = {
            kind: "put",
            queue: yield* Queue.unbounded<Uint8Array | null>(),
            pieces: [],
            covered: 0,
            credited: 0,
            received: 0,
            fiber: undefined,
          }
          served.set(id, entry)
          entry.fiber = yield* putHere(id, request.put, entry).pipe(
            Effect.ignore,
            Effect.ensuring(release(id, entry)),
            Effect.forkIn(scope),
          )
          return
        }
        const entry: GetServed = {
          kind: "get",
          credited: LEAD_CONTENT_WINDOW_BYTES,
          sent: 0,
          reserved: 0,
          wake: undefined,
          fiber: undefined,
        }
        served.set(id, entry)
        entry.fiber = yield* getHere(id, request.get, entry).pipe(
          Effect.ignore,
          Effect.ensuring(release(id, entry)),
          Effect.forkIn(scope),
        )
      })
    const received = (id: number, bytes: Uint8Array | null) =>
      Effect.gen(function* () {
        const entry = served.get(id)
        if (entry?.kind !== "put") return
        if (bytes === null) {
          yield* Queue.offer(entry.queue, null)
          return
        }
        const over = bytes.byteLength > LEAD_CONTENT_DATA_BYTES
        if (over || entry.received + bytes.byteLength > entry.credited) {
          yield* stop(id, entry)
          yield* answer({
            id,
            outcome: "refused",
            reason: "invalid",
            message: over
              ? `A data frame holds at most ${LEAD_CONTENT_DATA_BYTES} bytes.`
              : `${channel.peer} sent more of a put than this computer granted.`,
          })
          return
        }
        entry.received += bytes.byteLength
        budget.outstanding -= bytes.byteLength
        yield* drained(bytes.byteLength, wantingPuts().length > 0)
        yield* Queue.offer(entry.queue, bytes)
        yield* grant
      })
    const credited = (id: number, bytes: number) =>
      Effect.gen(function* () {
        const entry = served.get(id)
        if (entry?.kind !== "get") return
        entry.credited += bytes
        const waiting = entry.wake
        entry.wake = undefined
        if (waiting !== undefined) yield* Deferred.succeed(waiting, undefined)
      })
    const taken = (frame: Uint8Array) =>
      Effect.gen(function* () {
        budget.heard = yield* Clock.currentTimeMillis
        const read = readLeadContentFrame(frame)
        if (Option.isNone(read)) return
        if (read.value.kind === "more") {
          yield* credited(read.value.id, read.value.bytes)
          return
        }
        if (read.value.kind === "data" || read.value.kind === "end") {
          yield* received(
            read.value.id,
            read.value.kind === "data" ? read.value.bytes : null,
          )
          return
        }
        const value = read.value.value
        const request = yield* decodeLeadContentRequest(
          value,
          channel.protocol,
        ).pipe(Effect.option)
        if (Option.isSome(request)) {
          yield* begin(request.value.id, request.value)
          return
        }
        const id = leadContentIdOf(value)
        if (Option.isSome(id))
          yield* answer({
            id: id.value,
            outcome: "refused",
            reason: "invalid",
            message: "The request did not decode as a content request.",
          })
      })
    const frames = Effect.gen(function* () {
      while (true) {
        const frame = yield* channel.receive
        if (frame === null) return
        yield* taken(frame)
      }
    })
    yield* Effect.raceFirst(frames, Deferred.await(sender.stopped))
  })

export const serveLeadContent = Effect.gen(function* () {
  const endpoint = yield* LeadChannelEndpoint
  const context =
    yield* Effect.context<
      Exclude<Effect.Services<ReturnType<typeof serveChannel>>, Scope.Scope>
    >()
  yield* endpoint.serve("content", (channel) =>
    serveChannel(channel).pipe(
      Effect.provide(context),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logInfo("A content channel this computer served ended.", {
              from: channel.peer,
              cause: Cause.pretty(cause),
            }),
      ),
    ),
  )
})
