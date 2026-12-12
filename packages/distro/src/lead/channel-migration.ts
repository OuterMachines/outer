import { createHmac, timingSafeEqual } from "node:crypto"
import { Clock, Deferred, Effect, Option, Queue } from "effect"
import type { LeadOwner } from "@outer/gate/contracts/lead"
import {
  LEAD_CHANNEL_CLOSE,
  LEAD_CHANNEL_PING,
} from "@outer/gate/contracts/lead-channel"
import type { Wire } from "#outer/lead/lead-channel-end"
import type { directNetwork } from "#outer/lead/direct-channel"
import type { ChannelQuality } from "#outer/lead/channel-quality"
import type { Traffic } from "#outer/lead/channel-traffic"

type Path = { readonly wire: Wire; readonly sequence: number }
type Context = {
  readonly owner: LeadOwner
  readonly peer: string
  readonly network: Effect.Success<ReturnType<typeof directNetwork>>
  readonly opener: boolean
  readonly dialer: boolean
  readonly allowed: Effect.Effect<boolean>
  readonly quality: ChannelQuality
  readonly restore: Effect.Effect<void>
  readonly relay: (wire: Wire) => Effect.Effect<boolean>
  readonly moved: (
    wire: Wire,
    sequence: number,
    key: string,
  ) => Effect.Effect<void>
}
type Activity = {
  readonly samples: number
  readonly traffic: Traffic
  readonly recent: boolean
  readonly finished: boolean
  readonly stalled: boolean
}

const PREPARE = 2
const LISTENING = 3
const PROVE = 4
const CONFIRM = 5
const COMMIT = 6
const ACCEPT = 7
const MEASURE = 8
const labels = [
  "network",
  "local",
  "tailnet",
  "tailscale",
  "public",
  "cloudflare-mesh",
  "private-network",
] as const

const proof = (secret: string, sequence: number, kind: number, label = 0) => {
  const result = new Uint8Array(39)
  result[0] = LEAD_CHANNEL_PING
  result[1] = kind
  result[2] = label
  new DataView(result.buffer).setUint32(3, sequence)
  result.set(
    createHmac("sha256", secret)
      .update("outer-move-v1")
      .update(result.subarray(0, 7))
      .digest(),
    7,
  )
  return result
}

export const channelMigration = (ctx: Context) => {
  let secret: string | undefined
  let sequence = 0
  let committed = 0
  let candidate: string | undefined
  let lastMove = 0
  let control: ((message: Uint8Array) => void) | undefined
  const run = (old: Wire, activity: () => Activity) =>
    Effect.scoped(
      Effect.gen(function* () {
        const inbox = yield* Queue.dropping<Uint8Array>(2)
        const dispatch = (message: Uint8Array) => {
          if (
            message.length === 39 &&
            (ctx.opener
              ? message[1] === LISTENING || message[1] === ACCEPT
              : message[1] === PREPARE)
          )
            Queue.offerUnsafe(inbox, message)
        }
        control = dispatch
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (control === dispatch) control = undefined
            candidate = undefined
          }),
        )
        const route = old.directRoute ?? "lead"
        const { network, quality, peer, owner } = ctx
        let after = 0
        let interval = 1_000
        let observedSample = 0
        let relayWins = 0
        let observedRevision = network.revision()
        const exchange = (key: string, id: number) =>
          Effect.scoped(
            Effect.gen(function* () {
              if (!(yield* ctx.allowed)) return undefined
              const waiting = yield* Deferred.make<Wire>()
              const token = createHmac("sha256", key)
                .update("outer-move-listen-v1|" + id)
                .digest("base64url")
              let opened: Wire | undefined
              let retained = false
              yield* Effect.addFinalizer(() =>
                !retained && opened
                  ? opened.close(LEAD_CHANNEL_CLOSE.resume)
                  : Effect.void,
              )
              if (!ctx.dialer) {
                yield* network.listen(token, (wire) => {
                  if (opened) return Effect.succeed(false)
                  opened = wire
                  return Deferred.succeed(waiting, wire)
                })
              }
              if (ctx.opener) yield* old.send(proof(key, id, PREPARE))
              else if (!ctx.dialer) yield* old.send(proof(key, id, LISTENING))
              const revision = network.revision()
              let label = 0
              if (ctx.dialer) {
                if (ctx.opener) {
                  const ready = yield* Queue.take(inbox)
                  if (!timingSafeEqual(ready, proof(key, id, LISTENING)))
                    return undefined
                }
                const options = yield* network.routes(owner, peer)
                const now = yield* Clock.currentTimeMillis
                const score = (r: string) =>
                  quality.score(
                    owner,
                    peer,
                    r,
                    network.revision(),
                    now,
                    activity().traffic,
                  )
                const next = options
                  .filter(
                    (r) =>
                      r.label !== route &&
                      (route === "lead" ||
                        activity().stalled ||
                        score(r.label) <= score(route) * 0.8),
                  )
                  .sort((a, b) => score(a.label) - score(b.label))
                for (const path of next) {
                  candidate = path.label
                  const result = yield* network
                    .connect(path.target, token)
                    .pipe(
                      Effect.timeoutOption("650 millis"),
                      Effect.orElseSucceed(() => Option.none<Wire>()),
                    )
                  if (Option.isSome(result)) {
                    opened = result.value
                    label = Math.max(
                      0,
                      labels.findIndex((name) => name === path.label),
                    )
                    break
                  }
                  quality.failure(
                    owner,
                    peer,
                    path.label,
                    network.revision(),
                    yield* Clock.currentTimeMillis,
                  )
                }
                if (!opened) return undefined
                yield* opened.send(proof(key, id, PROVE, label))
                const confirm = yield* opened.take
                if (
                  confirm.length !== 39 ||
                  !timingSafeEqual(confirm, proof(key, id, CONFIRM, label))
                )
                  return undefined
              } else {
                opened = yield* Deferred.await(waiting)
                const request = yield* opened.take
                label = request[2] ?? 0
                if (
                  !labels[label] ||
                  request.length !== 39 ||
                  !timingSafeEqual(request, proof(key, id, PROVE, label))
                )
                  return undefined
                candidate = labels[label]
                yield* opened.send(proof(key, id, CONFIRM, label))
              }
              const candidateRoute = labels[label] ?? "network"
              for (let sample = 0; sample < 3; sample++) {
                const challenge = proof(key, id, MEASURE + 2 * sample, label)
                const reply = proof(key, id, MEASURE + 2 * sample + 1, label)
                const start = yield* Clock.currentTimeMillis
                if (ctx.dialer) yield* opened.send(challenge)
                const result = yield* opened.take
                if (
                  result.length !== 39 ||
                  !timingSafeEqual(result, ctx.dialer ? reply : challenge)
                )
                  return undefined
                if (!ctx.dialer) {
                  yield* opened.send(reply)
                  continue
                }
                const measured = yield* Clock.currentTimeMillis
                const { traffic, stalled } = activity()
                const next = quality.score(
                  owner,
                  peer,
                  candidateRoute,
                  revision,
                  measured,
                  traffic,
                  undefined,
                  measured - start,
                )
                const current = quality.score(
                  owner,
                  peer,
                  route,
                  revision,
                  measured,
                  traffic,
                )
                if (!stalled && next + 5 > 0.8 * current) return undefined
              }
              if (
                activity().finished ||
                !(yield* ctx.allowed) ||
                revision !== network.revision()
              )
                return undefined
              const wire = opened
              let take = wire.take
              if (ctx.opener) {
                yield* wire.send(proof(key, id, COMMIT, label))
                const receipt = yield* Effect.raceFirst(
                  wire.take,
                  Queue.take(inbox),
                )
                const expected = proof(key, id, ACCEPT, label)
                if (
                  receipt.length !== expected.length ||
                  !timingSafeEqual(receipt, expected)
                )
                  return undefined
                let first = true
                take = Effect.gen(function* () {
                  const message = yield* wire.take
                  if (!first) return message
                  first = false
                  return message.length === expected.length &&
                    timingSafeEqual(message, expected)
                    ? yield* wire.take
                    : message
                })
              } else {
                const decision = yield* wire.take
                if (
                  decision.length !== 39 ||
                  !timingSafeEqual(decision, proof(key, id, COMMIT, label))
                )
                  return undefined
                const receipt = proof(key, id, ACCEPT, label)
                yield* wire.send(receipt)
                yield* old.send(receipt)
              }
              retained = true
              return {
                wire: {
                  ...wire,
                  take,
                  directRoute: labels[label] ?? "network",
                },
                sequence: id,
              }
            }),
          )
        for (;;) {
          let id: number
          if (ctx.opener) {
            yield* Effect.sleep("500 millis")
            const a = activity()
            const now = yield* Clock.currentTimeMillis
            if (observedRevision !== network.revision()) {
              observedRevision = network.revision()
              after = 0
              interval = 1000
              relayWins = 0
            }
            if (route !== "lead" && observedSample !== a.samples) {
              observedSample = a.samples
              relayWins =
                a.recent &&
                quality.relayImproves(
                  owner,
                  peer,
                  route,
                  observedRevision,
                  now,
                  a.traffic,
                )
                  ? relayWins + 1
                  : 0
            }
            if (
              !secret ||
              a.finished ||
              !a.recent ||
              (now < after && relayWins < 3) ||
              now - lastMove < 10_000 ||
              (!a.stalled && a.samples < 3)
            )
              continue
            const release = quality.startProbe(owner, peer, now)
            if (!release) continue
            if (relayWins >= 3) {
              relayWins = 0
              candidate = "lead"
              const offered = yield* Effect.gen(function* () {
                if (!(yield* ctx.allowed)) return false
                return yield* ctx.relay(old)
              }).pipe(Effect.ensuring(Effect.sync(release)))
              candidate = undefined
              if (offered) {
                lastMove = now
                quality.note(
                  owner,
                  peer,
                  "lead",
                  "Recent relay measurements predict faster delivery",
                  now,
                )
              }
              after = now + 10_000
              continue
            }
            id = ++sequence
            candidate = "direct"
            const result = yield* exchange(secret, id).pipe(
              Effect.timeoutOption("3 seconds"),
              Effect.ensuring(Effect.sync(release)),
            )
            if (Option.isSome(result) && result.value) return result.value
            after = (yield* Clock.currentTimeMillis) + interval
            interval = Math.min(15_000, interval * 2)
            quality.note(
              owner,
              peer,
              route,
              "Kept current path after probing alternatives",
              yield* Clock.currentTimeMillis,
            )
          } else {
            const request = yield* Queue.take(inbox)
            id = new DataView(request.buffer, request.byteOffset).getUint32(3)
            if (
              !secret ||
              id <= sequence ||
              !timingSafeEqual(request, proof(secret, id, PREPARE))
            )
              continue
            sequence = id
            candidate = "direct"
            const result = yield* exchange(secret, id).pipe(
              Effect.timeoutOption("3 seconds"),
            )
            if (Option.isSome(result) && result.value) return result.value
          }
          candidate = undefined
        }
      }),
    )
  return {
    run,
    restore: ctx.restore,
    receive: (message: Uint8Array) => control?.(message),
    candidate: () => candidate,
    authenticate: (key: string) => {
      secret = key
    },
    generation: () => committed,
    commit: (move: Path) =>
      Effect.gen(function* () {
        if (!secret || move.sequence <= committed) return
        committed = move.sequence
        lastMove = yield* Clock.currentTimeMillis
        yield* ctx.moved(move.wire, move.sequence, secret)
        ctx.quality.note(
          ctx.owner,
          ctx.peer,
          move.wire.directRoute ?? "network",
          "Moved the active stream to a better path",
          lastMove,
        )
      }),
  }
}
export type ChannelMigration = ReturnType<typeof channelMigration>
