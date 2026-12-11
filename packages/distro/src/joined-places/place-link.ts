import {
  exchangeExecServer,
  execServerNotReached,
} from "@outermachines/visor/agent/socket-client"
import {
  placeError,
  placeErrorFromVisor,
  type PlaceError,
} from "@outer/services/place"
import { Data, Deferred, Duration, Effect, Exit, Option, Random } from "effect"
import type * as Net from "node:net"
import {
  decodeJoinControlFromPlace,
  encodeJoinFrame,
  JOIN_REASON_CHARACTERS,
  type JoinToPlace,
  makeFrameReader,
  shownJoinText,
  takeFirstFrame,
} from "#outer/joined-places/join-wire"

const PLACE_LINK_STREAM_WAIT = Duration.seconds(10)
const PLACE_LINK_PING_MS = 10_000
const PLACE_LINK_SILENCE_MS = 35_000
const PLACE_LINK_SPARES_HELD = 16
const PLACE_LINK_UNSENT_BYTES = 1_048_576
const PLACE_LINK_OPEN_STREAMS = 256
const PLACE_LINK_RELAY_WAIT = Duration.seconds(10)

export type PlaceLinkEnd =
  | { readonly kind: "lost" }
  | { readonly kind: "left"; readonly reason: string }
  | { readonly kind: "released"; readonly reason: string }
  | { readonly kind: "replaced" }

export type PlaceLink = {
  readonly instanceId: string
  readonly generation: number
  readonly spares: number
  readonly quietForMs: () => number
  readonly openStream: Effect.Effect<Net.Socket, PlaceError>
  readonly streamArrived: (streamId: string, socket: Net.Socket) => boolean
  readonly streamLost: Effect.Effect<void>
  readonly release: (reason: string) => Effect.Effect<void>
  readonly refuse: (reason: string) => Effect.Effect<void>
  readonly replace: Effect.Effect<void>
  readonly relayListen: (input: {
    readonly relayId: string
    readonly network: "tcp" | "unix"
    readonly address: string
  }) => Effect.Effect<number, PlaceError>
  readonly relayClose: (relayId: string) => Effect.Effect<void>
  readonly relayHandover: (input: {
    readonly relayId: string
    readonly nonce: string
    readonly socket: string
  }) => Effect.Effect<void, PlaceError>
  readonly relayAccept: (relayId: string) => Effect.Effect<void>
  readonly ended: Deferred.Deferred<PlaceLinkEnd>
}

const notReached = (message: string) =>
  placeErrorFromVisor(execServerNotReached(new Error(message)))

export const makePlaceLink = (input: {
  readonly instanceId: string
  readonly generation: number
  readonly control: Net.Socket
  readonly spares: number
  readonly leftover: Uint8Array
  readonly refillsItself?: boolean
}) =>
  Effect.gen(function* () {
    const ended = yield* Deferred.make<PlaceLinkEnd>()
    const pending = new Map<string, Deferred.Deferred<Net.Socket, PlaceError>>()
    const spares: Array<Net.Socket> = []
    const relayAnswers = new Map<
      string,
      Deferred.Deferred<number, PlaceError>
    >()
    const handoverAnswers = new Map<
      string,
      Deferred.Deferred<void, PlaceError>
    >()
    let heardAt = Date.now()
    let streams = 0
    let open = 0
    const counted = (socket: Net.Socket) => {
      if (socket.destroyed) return socket
      open += 1
      let closed = false
      socket.once("close", () => {
        if (closed) return
        closed = true
        open = Math.max(0, open - 1)
      })
      return socket
    }
    const end = (why: PlaceLinkEnd) => {
      if (!Deferred.doneUnsafe(ended, Exit.succeed(why))) return
      for (const waiting of pending.values())
        Deferred.doneUnsafe(
          waiting,
          Exit.fail(notReached("The place's connection to Outer closed.")),
        )
      pending.clear()
      superseded.clear()
      for (const waiting of relayAnswers.values())
        Deferred.doneUnsafe(
          waiting,
          Exit.fail(notReached("The place's connection to Outer closed.")),
        )
      relayAnswers.clear()
      for (const waiting of handoverAnswers.values())
        Deferred.doneUnsafe(
          waiting,
          Exit.fail(notReached("The place's connection to Outer closed.")),
        )
      handoverAnswers.clear()
      for (const spare of spares.splice(0)) spare.destroy()
      clearInterval(pinger)
      if (why.kind === "released") input.control.end()
      else input.control.destroy()
    }
    const send = (frame: JoinToPlace) => {
      if (input.control.destroyed || !input.control.writable) return false
      if (input.control.writableLength > PLACE_LINK_UNSENT_BYTES) {
        end({ kind: "lost" })
        return false
      }
      input.control.write(encodeJoinFrame(frame))
      return true
    }
    const reader = makeFrameReader()
    const read = (chunk: Uint8Array) => {
      const frames = reader.push(chunk)
      if (frames === "too_large") return end({ kind: "lost" })
      heardAt = Date.now()
      for (const frame of frames) {
        const decoded = decodeJoinControlFromPlace(
          new TextDecoder().decode(frame),
        )
        if (decoded._tag === "None") continue
        if (decoded.value.kind === "ping") send({ kind: "pong" })
        if (
          decoded.value.kind === "relay_listening" ||
          decoded.value.kind === "relay_refused"
        ) {
          const relayId = decoded.value.relayId ?? ""
          const waiting = relayAnswers.get(relayId)
          relayAnswers.delete(relayId)
          if (waiting !== undefined)
            Deferred.doneUnsafe(
              waiting,
              decoded.value.kind === "relay_listening" &&
                decoded.value.port !== undefined
                ? Exit.succeed(decoded.value.port)
                : Exit.fail(
                    placeError({
                      code: "launch_failed",
                      message:
                        shownJoinText(
                          decoded.value.reason ?? "",
                          JOIN_REASON_CHARACTERS,
                        ) || "The place could not listen for its commands.",
                    }),
                  ),
            )
        }
        if (
          decoded.value.kind === "relay_handed" ||
          decoded.value.kind === "relay_kept"
        ) {
          const nonce = decoded.value.nonce ?? ""
          const waiting = handoverAnswers.get(nonce)
          handoverAnswers.delete(nonce)
          if (waiting !== undefined)
            Deferred.doneUnsafe(
              waiting,
              decoded.value.kind === "relay_handed"
                ? Exit.void
                : Exit.fail(
                    placeError({
                      code: "launch_failed",
                      message:
                        shownJoinText(
                          decoded.value.reason ?? "",
                          JOIN_REASON_CHARACTERS,
                        ) || "The place kept its listener.",
                    }),
                  ),
            )
        }
        if (decoded.value.kind === "leaving")
          end({
            kind: "left",
            reason:
              shownJoinText(
                decoded.value.reason ?? "",
                JOIN_REASON_CHARACTERS,
              ) || "its exec server stopped",
          })
      }
    }
    input.control.on("data", read)
    input.control.on("error", () => undefined)
    input.control.once("close", () => end({ kind: "lost" }))
    if (input.control.destroyed) end({ kind: "lost" })
    if (input.leftover.byteLength > 0) read(input.leftover)
    const pinger = setInterval(() => {
      if (Date.now() - heardAt > PLACE_LINK_SILENCE_MS)
        return end({ kind: "lost" })
      send({ kind: "ping" })
    }, PLACE_LINK_PING_MS)
    const nextStreamId = Effect.gen(function* () {
      streams += 1
      const salt = yield* Random.nextIntBetween(0, 2 ** 31)
      return `${String(input.generation)}.${String(streams)}.${salt.toString(36)}`
    })
    const askForStream = (kind: "take" | "refill") =>
      Effect.gen(function* () {
        const streamId = `${kind}:${yield* nextStreamId}`
        const arrived = yield* Deferred.make<Net.Socket, PlaceError>()
        if (kind === "take") pending.set(streamId, arrived)
        if (!send({ kind: "stream", streamId })) {
          pending.delete(streamId)
          return yield* Effect.fail(
            notReached("The place is not connected to Outer."),
          )
        }
        return { streamId, arrived }
      })
    const takeSpare = () => {
      for (;;) {
        const spare = spares.shift()
        if (spare === undefined) return undefined
        if (!spare.destroyed && spare.readyState === "open") return spare
      }
    }
    const openStream = Effect.gen(function* () {
      if (yield* Deferred.isDone(ended))
        return yield* Effect.fail(
          notReached("The place is not connected to Outer."),
        )
      if (open + pending.size >= PLACE_LINK_OPEN_STREAMS)
        return yield* Effect.fail(
          placeError({
            code: "resource_exhausted",
            message: `The place has ${String(PLACE_LINK_OPEN_STREAMS)} connections open to Outer, the most one place may have; a call there waits for one to close.`,
            retryable: true,
          }),
        )
      const spare = takeSpare()
      if (spare !== undefined) {
        if (input.refillsItself !== true)
          yield* askForStream("refill").pipe(Effect.ignore)
        return counted(spare)
      }
      const asked = yield* askForStream("take")
      return yield* Effect.uninterruptibleMask((restore) =>
        restore(
          Deferred.await(asked.arrived).pipe(
            Effect.timeoutOrElse({
              duration: PLACE_LINK_STREAM_WAIT,
              orElse: () =>
                Effect.fail(
                  notReached(
                    `The place did not open a stream to Outer within ${Duration.format(PLACE_LINK_STREAM_WAIT)}.`,
                  ),
                ),
            }),
          ),
        ).pipe(
          Effect.map(counted),
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              pending.delete(asked.streamId)
              if (Exit.isFailure(exit)) {
                const polled = yield* Deferred.poll(asked.arrived)
                if (Option.isSome(polled)) {
                  const arrivedExit = yield* Effect.exit(polled.value)
                  if (Exit.isSuccess(arrivedExit)) {
                    arrivedExit.value.destroy()
                  }
                }
              }
            }),
          ),
        ),
      )
    })
    const superseded = new Set<string>()
    const handToWaiting = (socket: Net.Socket) => {
      for (const [waitingId, waiting] of pending) {
        pending.delete(waitingId)
        superseded.add(waitingId)
        if (Deferred.doneUnsafe(waiting, Exit.succeed(socket))) return true
      }
      return false
    }
    const streamArrived = (streamId: string, socket: Net.Socket) => {
      if (Deferred.isDoneUnsafe(ended)) return false
      const waiting = pending.get(streamId)
      if (waiting !== undefined) {
        pending.delete(streamId)
        return Deferred.doneUnsafe(waiting, Exit.succeed(socket))
      }
      const spare =
        streamId.startsWith("spare:") ||
        streamId.startsWith("refill:") ||
        superseded.delete(streamId)
      if (spare && handToWaiting(socket)) return true
      if (
        spare &&
        !socket.destroyed &&
        spares.length < PLACE_LINK_SPARES_HELD
      ) {
        spares.push(socket)
        socket.once("close", () => {
          const index = spares.indexOf(socket)
          if (index >= 0) spares.splice(index, 1)
        })
        return true
      }
      return false
    }
    const streamLost = Effect.gen(function* () {
      if (yield* Deferred.isDone(ended)) return
      const taking = pending.size > 0
      if (!taking && spares.length >= PLACE_LINK_SPARES_HELD) return
      const streamId = `${taking ? "take" : "refill"}:${yield* nextStreamId}`
      if (taking) superseded.add(streamId)
      if (!send({ kind: "stream", streamId })) superseded.delete(streamId)
    })
    const link: PlaceLink = {
      instanceId: input.instanceId,
      generation: input.generation,
      spares: input.spares,
      quietForMs: () => Date.now() - heardAt,
      openStream,
      streamArrived,
      streamLost,
      release: (reason) =>
        Effect.sync(() => {
          send({ kind: "release", reason })
          end({ kind: "released", reason })
        }),
      refuse: (reason) =>
        Effect.sync(() => {
          send({ kind: "refused", reason })
          end({ kind: "released", reason })
        }),
      replace: Effect.sync(() => end({ kind: "replaced" })),
      relayListen: (relay) =>
        Effect.gen(function* () {
          const answer = yield* Deferred.make<number, PlaceError>()
          const previous = relayAnswers.get(relay.relayId)
          if (previous !== undefined) {
            Deferred.doneUnsafe(
              previous,
              Exit.fail(
                notReached("Superseded by a newer relay listen request."),
              ),
            )
          }
          relayAnswers.set(relay.relayId, answer)
          if (!send({ kind: "relay_listen", ...relay })) {
            if (relayAnswers.get(relay.relayId) === answer)
              relayAnswers.delete(relay.relayId)
            return yield* Effect.fail(
              notReached("The place is not connected to Outer."),
            )
          }
          return yield* Deferred.await(answer).pipe(
            Effect.timeoutOrElse({
              duration: PLACE_LINK_RELAY_WAIT,
              orElse: () =>
                Effect.fail(
                  notReached(
                    `The place did not say within ${Duration.format(PLACE_LINK_RELAY_WAIT)} whether it listens for its commands.`,
                  ),
                ),
            }),
            Effect.ensuring(
              Effect.sync(() => {
                if (relayAnswers.get(relay.relayId) === answer)
                  relayAnswers.delete(relay.relayId)
              }),
            ),
          )
        }),
      relayClose: (relayId) =>
        Effect.sync(() => {
          send({ kind: "relay_close", relayId })
        }),
      relayHandover: (handover) =>
        Effect.gen(function* () {
          const answer = yield* Deferred.make<void, PlaceError>()
          const previous = handoverAnswers.get(handover.nonce)
          if (previous !== undefined) {
            Deferred.doneUnsafe(
              previous,
              Exit.fail(
                notReached("Superseded by a newer relay handover request."),
              ),
            )
          }
          handoverAnswers.set(handover.nonce, answer)
          if (!send({ kind: "relay_handover", ...handover })) {
            if (handoverAnswers.get(handover.nonce) === answer)
              handoverAnswers.delete(handover.nonce)
            return yield* Effect.fail(
              notReached("The place is not connected to Outer."),
            )
          }
          return yield* Deferred.await(answer).pipe(
            Effect.timeoutOrElse({
              duration: PLACE_LINK_RELAY_WAIT,
              orElse: () =>
                Effect.fail(
                  notReached(
                    `The place did not hand Outer its listener within ${Duration.format(PLACE_LINK_RELAY_WAIT)}.`,
                  ),
                ),
            }),
            Effect.ensuring(
              Effect.sync(() => {
                if (handoverAnswers.get(handover.nonce) === answer)
                  handoverAnswers.delete(handover.nonce)
              }),
            ),
          )
        }),
      relayAccept: (relayId) =>
        Effect.sync(() => {
          send({ kind: "relay_accept", relayId })
        }),
      ended,
    }
    return link
  })

export const PLACE_OPENING_WAIT_MS = 10_000
export const PLACE_FENCE_WAIT = Duration.seconds(10)

export class PlaceOpeningRefused extends Data.TaggedError(
  "PlaceOpeningRefused",
)<{
  readonly message: string
}> {}

export const readPlaceOpening = (socket: Net.Socket) =>
  Effect.callback<
    { readonly text: string; readonly rest: Uint8Array },
    PlaceOpeningRefused
  >((resume) => {
    if (socket.destroyed) {
      resume(
        Effect.fail(
          new PlaceOpeningRefused({
            message: "The connection closed before its opening.",
          }),
        ),
      )
      return Effect.void
    }
    let buffered = new Uint8Array(0)
    let settled = false
    const timer = setTimeout(
      () =>
        fail(
          `The place sent no opening within ${String(PLACE_OPENING_WAIT_MS / 1_000)} s.`,
        ),
      PLACE_OPENING_WAIT_MS,
    )
    const fail = (message: string) => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new PlaceOpeningRefused({ message })))
    }
    const cleanup = () => {
      clearTimeout(timer)
      socket.off("data", onData)
      socket.off("close", onClose)
    }
    const onClose = () => fail("The connection closed before its opening.")
    const onData = (chunk: Uint8Array) => {
      if (settled) return
      const joined = new Uint8Array(buffered.byteLength + chunk.byteLength)
      joined.set(buffered)
      joined.set(chunk, buffered.byteLength)
      buffered = joined
      const first = takeFirstFrame(buffered)
      if (first === "too_large")
        return fail("The place's opening is larger than Outer reads.")
      if (first === undefined) return
      settled = true
      cleanup()
      socket.pause()
      resume(
        Effect.succeed({
          text: new TextDecoder().decode(first.frame),
          rest: first.rest,
        }),
      )
    }
    socket.on("data", onData)
    socket.once("close", onClose)
    socket.on("error", () => undefined)
    return Effect.sync(cleanup)
  })

export const refuseConnection = (socket: Net.Socket, reason: string) =>
  Effect.sync(() => {
    if (socket.destroyed || !socket.writable) socket.destroy()
    else {
      socket.end(encodeJoinFrame({ kind: "refused", reason }))
      setTimeout(() => socket.destroy(), PLACE_OPENING_WAIT_MS).unref()
    }
  })

export type PlaceFence = {
  readonly leaseId: string
  readonly epoch: number
  readonly tokenHash: string
}

export const installPlaceFence = (input: {
  readonly link: PlaceLink
  readonly fence: PlaceFence
  readonly name: string
}) =>
  Effect.gen(function* () {
    const fence = input.fence
    const answer = yield* exchangeExecServer(
      { path: `place:${input.link.instanceId}`, dial: input.link.openStream },
      {
        protocol: "visor.command.v1",
        commandId: `admit:${input.link.instanceId}:${String(fence.epoch)}`,
        action: "admit",
        leaseId: fence.leaseId,
        epoch: fence.epoch,
      },
      [{ protocol: "visor.fence.v1", ...fence }],
    ).pipe(
      Effect.timeoutOrElse({
        duration: PLACE_FENCE_WAIT,
        orElse: () =>
          Effect.fail(
            placeError({
              code: "transport_failed",
              message: `${input.name} did not take its fence within ${Duration.format(PLACE_FENCE_WAIT)}.`,
            }),
          ),
      }),
    )
    const accepted =
      typeof answer === "object" &&
      answer !== null &&
      "disposition" in answer &&
      answer.disposition === "accepted" &&
      "epoch" in answer &&
      answer.epoch === fence.epoch
    if (!accepted)
      yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message: `${input.name} did not take the fence Outer gave it.`,
        }),
      )
  })
