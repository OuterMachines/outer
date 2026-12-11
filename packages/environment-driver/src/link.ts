import { connect, createServer, type Server, type Socket } from "node:net"
import { networkInterfaces } from "node:os"
import { Effect } from "effect"
import {
  type ChaosFaultEvent,
  type ChaosSchedule,
  type LinkChaosConfig,
} from "#environment-driver/chaos-contracts"
import { makeChaosScheduler, makeReorderGate } from "#environment-driver/chaos"
import { driverError } from "#environment-driver/contracts"

export type LinkState = "cut" | "restored" | "refused" | "unauthorized" | "hung"

export type LinkChaosStats = {
  readonly enabled: boolean
  readonly seed: number
  readonly schedule: ChaosSchedule
  readonly faultsInjected: number
  readonly dropped: number
  readonly unauthorized: number
  readonly frozen: number
  readonly delayed: number
  readonly reordered: number
  readonly events: ReadonlyArray<ChaosFaultEvent>
}

type LinkRelay = {
  readonly origin: string
  readonly option: string | null
  readonly state: () => LinkState
  readonly connections: () => number
  readonly refused: () => number
  readonly hung: () => number
  readonly unauthorized: () => Readonly<Record<string, number>>
  readonly carried: () => LinkCarried
  readonly delayMs: () => number
  readonly bytesPerSecond: () => number
  readonly freezeAfterBytes: () => number
  readonly frozen: () => number
  readonly set: (
    state: LinkState,
  ) => Effect.Effect<LinkState, ReturnType<typeof driverError>>
  readonly delay: (delayMs: number) => Effect.Effect<number>
  readonly pace: (bytesPerSecond: number) => Effect.Effect<number>
  readonly freezeAfter: (bytes: number) => Effect.Effect<number>
  readonly cutPairs: (
    pairIds: ReadonlyArray<string>,
    cut: boolean,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly pairsCut: () => ReadonlyArray<string>
  readonly pairRefused: () => number
  readonly setChaos: (
    config: LinkChaosConfig | null,
  ) => Effect.Effect<LinkChaosStats, ReturnType<typeof driverError>>
  readonly chaosStats: () => LinkChaosStats
}

type LinkCarried = {
  readonly bytesToTarget: number
  readonly bytesFromTarget: number
  readonly busiestSecondFromTarget: number
}

type LinkTarget =
  | { readonly kind: "loopback"; readonly port: number }
  | { readonly kind: "interfaces"; readonly port: number }

type LinkRelayOptions = {
  readonly scheme?: "http" | "https"
  readonly option?: string
}

const LOOPBACK = "127.0.0.1"
const CONNECT_DEADLINE_MS = 1_000
const HEADERS_END = "\r\n\r\n"
const HEADERS_MOST_BYTES = 65_536
const UNAUTHORIZED_BODY = JSON.stringify({
  code: "unauthorized",
  message: "The environment driver answered this request 401 for its link.",
})
const UNAUTHORIZED_ANSWER = [
  "HTTP/1.1 401 Unauthorized",
  "content-type: application/json",
  `content-length: ${Buffer.byteLength(UNAUTHORIZED_BODY)}`,
  "connection: close",
  "",
  UNAUTHORIZED_BODY,
].join("\r\n")

function answerUnauthorized(inbound: Socket, heard: (line: string) => void) {
  let seen = 0
  let headers = ""
  inbound.setEncoding("latin1")
  inbound.on("error", () => inbound.destroy())
  inbound.on("data", (chunk: string) => {
    if (headers.includes(HEADERS_END)) return
    seen += chunk.length
    headers += chunk
    if (headers.includes(HEADERS_END) || seen > HEADERS_MOST_BYTES) {
      const [method = "", target = ""] = (headers.split("\r\n")[0] ?? "").split(
        " ",
      )
      heard(`${method} ${target.split("?")[0] ?? ""}`)
      inbound.end(UNAUTHORIZED_ANSWER)
    }
  })
}

const COMPUTER_PROOF_PAIR = /computer_proof2\.([^.\s]+)\./u

function peekPair(inbound: Socket, done: (pairId: string | undefined) => void) {
  const chunks: Array<Buffer> = []
  let seen = 0
  const read = (chunk: Buffer) => {
    chunks.push(chunk)
    seen += chunk.byteLength
    const head = Buffer.concat(chunks).toString("latin1")
    if (!head.includes(HEADERS_END) && seen <= HEADERS_MOST_BYTES) return
    inbound.off("data", read)
    inbound.pause()
    inbound.unshift(Buffer.concat(chunks))
    done(COMPUTER_PROOF_PAIR.exec(head)?.[1])
  }
  inbound.on("data", read)
}

function listenOn(server: Server, port: number) {
  return Effect.callback<number, ReturnType<typeof driverError>>((resume) => {
    const failed = () =>
      resume(
        Effect.fail(
          driverError(
            "unavailable",
            "The link relay could not listen on a loopback port.",
          ),
        ),
      )
    server.once("error", failed)
    server.listen(port, LOOPBACK, () => {
      server.off("error", failed)
      const address = server.address()
      resume(
        typeof address === "object" && address !== null
          ? Effect.succeed(address.port)
          : Effect.fail(
              driverError(
                "unavailable",
                "The link relay did not report its loopback port.",
              ),
            ),
      )
    })
  })
}

type Held = {
  readonly due: number
  readonly chunk: Buffer | null
  readonly laneMs: number
  readonly laneEnds: number
}

type Lane = { lastDue: number }

const LANE_HOLDS_BYTES = 262_144
const PACED_SLICE_BYTES = 4_096

function forwardLater(
  from: Socket,
  to: Socket,
  delayMs: number,
  bytesPerSecond: number,
  lane: Lane,
) {
  const held: Array<Held> = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastDue = 0
  let heldBytes = 0
  const release = () => {
    timer = null
    const now = Date.now()
    const later = held.findIndex((next) => next.due > now)
    for (const next of held.splice(0, later === -1 ? held.length : later)) {
      if (to.destroyed) return
      if (next.chunk === null) to.end()
      else {
        heldBytes -= next.chunk.byteLength
        to.write(next.chunk)
      }
    }
    if (bytesPerSecond > 0 && heldBytes < LANE_HOLDS_BYTES) from.resume()
    const waiting = held[0]
    if (waiting !== undefined) timer = setTimeout(release, waiting.due - now)
  }
  const hold = (chunk: Buffer | null) => {
    if (
      chunk !== null &&
      bytesPerSecond > 0 &&
      chunk.byteLength > PACED_SLICE_BYTES
    ) {
      for (let at = 0; at < chunk.byteLength; at += PACED_SLICE_BYTES)
        holdSlice(chunk.subarray(at, at + PACED_SLICE_BYTES))
      return
    }
    holdSlice(chunk)
  }
  const holdSlice = (chunk: Buffer | null) => {
    const now = Date.now()
    const laneMs =
      bytesPerSecond === 0 || chunk === null
        ? 0
        : (chunk.byteLength * 1000) / bytesPerSecond
    const carriedBy = laneMs === 0 ? 0 : Math.max(lane.lastDue, now) + laneMs
    if (carriedBy > 0) lane.lastDue = carriedBy
    const due = Math.max(now + delayMs, lastDue, carriedBy)
    lastDue = due
    held.push({ due, chunk, laneMs, laneEnds: carriedBy })
    heldBytes += chunk?.byteLength ?? 0
    if (bytesPerSecond > 0 && heldBytes >= LANE_HOLDS_BYTES) from.pause()
    if (timer === null) timer = setTimeout(release, Math.max(0, due - now))
  }
  from.on("data", (chunk: Buffer) => hold(chunk))
  from.on("end", () => hold(null))
  to.on("close", () => {
    if (timer !== null) clearTimeout(timer)
    const now = Date.now()
    const unsentMs = held.reduce(
      (total, next) =>
        total + Math.min(next.laneMs, Math.max(0, next.laneEnds - now)),
      0,
    )
    if (unsentMs > 0) lane.lastDue = Math.max(now, lane.lastDue - unsentMs)
    held.length = 0
    heldBytes = 0
  })
}

function interfaceHosts() {
  return Object.values(networkInterfaces()).flatMap((entries) =>
    (entries ?? [])
      .filter((entry) => entry.family === "IPv4" && !entry.internal)
      .map((entry) => entry.address),
  )
}

function connectTo(
  host: string,
  port: number,
  done: (socket: Socket | null) => void,
) {
  const socket = connect(port, host)
  const timer = setTimeout(() => {
    socket.destroy()
    done(null)
  }, CONNECT_DEADLINE_MS)
  socket.once("connect", () => {
    clearTimeout(timer)
    done(socket)
  })
  socket.once("error", () => {
    clearTimeout(timer)
    socket.destroy()
    done(null)
  })
}

export function makeLinkRelay(
  target: LinkTarget,
  options: LinkRelayOptions = {},
) {
  return Effect.gen(function* () {
    let state: LinkState = "restored"
    let delayMs = 0
    let bytesPerSecond = 0
    let freezeAfterBytes = 0
    let frozen = 0
    let chaosConfig: LinkChaosConfig | null = null
    let chaosScheduler = makeChaosScheduler({
      seed: 1,
      schedule: "random",
      pctDepth: 2,
    })
    let chaosReorderGate = makeReorderGate({
      windowMs: 0,
      scheduler: chaosScheduler,
    })
    let chaosFaultsInjected = 0
    let chaosDropped = 0
    let chaosUnauthorized = 0
    let chaosFrozen = 0
    let chaosDelayed = 0
    let chaosEventSeq = 0
    const chaosEvents: Array<ChaosFaultEvent> = []
    const chaosTimers = new Set<ReturnType<typeof setTimeout>>()
    const recordChaosEvent = (
      event: Omit<ChaosFaultEvent, "seq" | "seed" | "boundary">,
    ) => {
      chaosEventSeq += 1
      chaosEvents.push({
        seq: chaosEventSeq,
        seed: chaosScheduler.rng.seed,
        boundary: "link",
        ...event,
      })
      if (chaosEvents.length > 256) chaosEvents.shift()
    }
    const canInjectChaos = () => {
      if (chaosConfig === null || !chaosConfig.enabled) return false
      if (
        chaosConfig.maxFaults !== undefined &&
        chaosFaultsInjected >= chaosConfig.maxFaults
      )
        return false
      return true
    }
    const toTarget: Lane = { lastDue: 0 }
    const fromTarget: Lane = { lastDue: 0 }
    let accepted = 0
    let turnedAway = 0
    let leftUnanswered = 0
    let refusedForPair = 0
    const scheme = options.scheme ?? "http"
    const cutPairIds = new Set<string>()
    const answeredUnauthorized = new Map<string, number>()
    let bytesToTarget = 0
    let bytesFromTarget = 0
    const fromTargetBySecond = new Map<number, number>()
    let reached: string | undefined
    const open = new Set<Socket>()
    const close = (socket: Socket) => {
      open.delete(socket)
      socket.destroy()
    }
    const outbound = (done: (socket: Socket | null) => void) => {
      if (target.kind === "loopback") {
        connectTo(LOOPBACK, target.port, done)
        return
      }
      const hosts = [
        ...(reached === undefined ? [] : [reached]),
        ...interfaceHosts().filter((host) => host !== reached),
      ]
      const next = (index: number) => {
        const host = hosts[index]
        if (host === undefined) {
          done(null)
          return
        }
        connectTo(host, target.port, (socket) => {
          if (socket === null) {
            next(index + 1)
            return
          }
          reached = host
          done(socket)
        })
      }
      next(0)
    }
    const server = createServer((inbound) => {
      if (state === "cut") {
        turnedAway += 1
        inbound.destroy()
        return
      }
      if (state === "hung") {
        leftUnanswered += 1
        open.add(inbound)
        inbound.on("error", () => close(inbound))
        inbound.on("end", () => close(inbound))
        inbound.on("close", () => close(inbound))
        inbound.resume()
        return
      }
      if (state === "unauthorized") {
        turnedAway += 1
        answerUnauthorized(inbound, (line) =>
          answeredUnauthorized.set(
            line,
            (answeredUnauthorized.get(line) ?? 0) + 1,
          ),
        )
        return
      }
      const dispatchInbound = () => {
        if (inbound.destroyed) return
        const activeChaos = chaosConfig
        if (activeChaos !== null && activeChaos.enabled) {
          if (
            canInjectChaos() &&
            activeChaos.dropRate !== undefined &&
            chaosScheduler.rng.chance(activeChaos.dropRate)
          ) {
            chaosFaultsInjected += 1
            chaosDropped += 1
            turnedAway += 1
            recordChaosEvent({ action: "drop_connection" })
            inbound.destroy()
            return
          }
          if (
            canInjectChaos() &&
            scheme === "http" &&
            activeChaos.unauthorizedRate !== undefined &&
            chaosScheduler.rng.chance(activeChaos.unauthorizedRate)
          ) {
            chaosFaultsInjected += 1
            chaosUnauthorized += 1
            turnedAway += 1
            recordChaosEvent({ action: "unauthorized", status: 401 })
            answerUnauthorized(inbound, (line) =>
              answeredUnauthorized.set(
                line,
                (answeredUnauthorized.get(line) ?? 0) + 1,
              ),
            )
            return
          }
        }
        if (cutPairIds.size > 0 && scheme === "http") {
          inbound.on("error", () => inbound.destroy())
          peekPair(inbound, (pairId) => {
            if (pairId !== undefined && cutPairIds.has(pairId)) {
              refusedForPair += 1
              inbound.destroy()
              return
            }
            carry(inbound)
          })
          return
        }
        carry(inbound)
      }
      if (chaosConfig !== null && chaosConfig.enabled) {
        inbound.pause()
        const streamKey = `${inbound.remoteAddress ?? LOOPBACK}:${inbound.remotePort ?? 0}`
        chaosReorderGate.enqueue(streamKey, dispatchInbound)
        return
      }
      dispatchInbound()
    })
    const carry = (inbound: Socket) => {
      accepted += 1
      open.add(inbound)
      inbound.pause()
      inbound.on("error", () => close(inbound))
      const activeChaos = chaosConfig
      const connectionJitterMs =
        activeChaos !== null &&
        activeChaos.enabled &&
        activeChaos.jitterMs !== undefined &&
        activeChaos.jitterMs > 0
          ? chaosScheduler.rng.nextInt(0, activeChaos.jitterMs)
          : 0
      const freezeThisConnection =
        activeChaos !== null &&
        activeChaos.enabled &&
        canInjectChaos() &&
        activeChaos.freezeRate !== undefined &&
        chaosScheduler.rng.chance(activeChaos.freezeRate)
      if (connectionJitterMs > 0) {
        chaosDelayed += 1
        recordChaosEvent({
          action: "jitter_delay",
          delayMs: connectionJitterMs,
        })
      }
      if (freezeThisConnection) {
        chaosFaultsInjected += 1
        chaosFrozen += 1
        recordChaosEvent({ action: "freeze_connection" })
      }
      const openOutbound = () => {
        if (inbound.destroyed || state !== "restored") {
          close(inbound)
          return
        }
        outbound((socket) => {
          if (socket === null || state !== "restored" || inbound.destroyed) {
            socket?.destroy()
            close(inbound)
            return
          }
          open.add(socket)
          const end = () => {
            close(inbound)
            close(socket)
          }
          for (const side of [inbound, socket]) {
            side.on("error", end)
            side.on("close", end)
          }
          let carriedToTarget = 0
          let isFrozen = false
          const effectiveFreezeBytes =
            freezeThisConnection && freezeAfterBytes === 0
              ? 1
              : freezeAfterBytes
          inbound.on("data", (chunk: Buffer) => {
            bytesToTarget += chunk.byteLength
            carriedToTarget += chunk.byteLength
            if (
              isFrozen ||
              effectiveFreezeBytes === 0 ||
              carriedToTarget < effectiveFreezeBytes
            )
              return
            isFrozen = true
            frozen += 1
            for (const side of [inbound, socket]) {
              side.unpipe()
              side.removeAllListeners("data")
              side.removeAllListeners("drain")
              side.pause()
            }
          })
          socket.on("data", (chunk: Buffer) => {
            bytesFromTarget += chunk.byteLength
            const second = Math.floor(Date.now() / 1000)
            fromTargetBySecond.set(
              second,
              (fromTargetBySecond.get(second) ?? 0) + chunk.byteLength,
            )
          })
          const effectiveDelayMs = delayMs + connectionJitterMs
          if (effectiveDelayMs === 0 && bytesPerSecond === 0) {
            inbound.pipe(socket)
            socket.pipe(inbound)
          } else {
            forwardLater(
              inbound,
              socket,
              effectiveDelayMs,
              bytesPerSecond,
              toTarget,
            )
            forwardLater(
              socket,
              inbound,
              effectiveDelayMs,
              bytesPerSecond,
              fromTarget,
            )
          }
          inbound.resume()
        })
      }
      if (connectionJitterMs > 0) {
        const timer = setTimeout(() => {
          chaosTimers.delete(timer)
          openOutbound()
        }, connectionJitterMs)
        timer.unref?.()
        chaosTimers.add(timer)
        return
      }
      openOutbound()
    }
    const port = yield* listenOn(server, 0)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        chaosReorderGate.flush()
        for (const timer of chaosTimers) clearTimeout(timer)
        chaosTimers.clear()
        for (const socket of open) close(socket)
        server.close()
      }),
    )
    const chaosStats = (): LinkChaosStats => ({
      enabled: chaosConfig?.enabled === true,
      seed: chaosScheduler.rng.seed,
      schedule: chaosConfig?.schedule ?? "random",
      faultsInjected: chaosFaultsInjected,
      dropped: chaosDropped,
      unauthorized: chaosUnauthorized,
      frozen: chaosFrozen,
      delayed: chaosDelayed,
      reordered: chaosReorderGate.reordered(),
      events: [...chaosEvents],
    })
    return {
      origin:
        options.option === undefined
          ? `${scheme}://localhost:${port}`
          : `${scheme}://${LOOPBACK}:${port}`,
      option: options.option ?? null,
      state: () => state,
      connections: () => accepted,
      refused: () => turnedAway,
      hung: () => leftUnanswered,
      unauthorized: () => Object.fromEntries(answeredUnauthorized),
      carried: () => ({
        bytesToTarget,
        bytesFromTarget,
        busiestSecondFromTarget: Math.max(0, ...fromTargetBySecond.values()),
      }),
      delayMs: () => delayMs,
      bytesPerSecond: () => bytesPerSecond,
      freezeAfterBytes: () => freezeAfterBytes,
      frozen: () => frozen,
      set: (next: LinkState) =>
        Effect.gen(function* () {
          if (next === "unauthorized" && scheme !== "http")
            return yield* driverError(
              "invalid_input",
              "Only a plain http relay can answer 401 itself; an https relay's requests are encrypted to its Gateway.",
            )
          const listening = server.listening
          if (next === "refused" && listening)
            yield* Effect.sync(() => server.close())
          if (next !== "refused" && !listening) yield* listenOn(server, port)
          const leavesHung = state === "hung"
          state = next
          if (next !== "restored" || leavesHung)
            for (const socket of open) close(socket)
          return state
        }),
      cutPairs: (pairIds: ReadonlyArray<string>, cut: boolean) =>
        Effect.sync(() => {
          for (const pairId of pairIds)
            if (cut) cutPairIds.add(pairId)
            else cutPairIds.delete(pairId)
          if (cut) for (const socket of open) close(socket)
          return [...cutPairIds]
        }),
      pairsCut: () => [...cutPairIds],
      pairRefused: () => refusedForPair,
      delay: (next: number) =>
        Effect.sync(() => {
          delayMs = next
          for (const socket of open) close(socket)
          return delayMs
        }),
      pace: (next: number) =>
        Effect.sync(() => {
          bytesPerSecond = next
          toTarget.lastDue = 0
          fromTarget.lastDue = 0
          for (const socket of open) close(socket)
          return bytesPerSecond
        }),
      freezeAfter: (next: number) =>
        Effect.sync(() => {
          freezeAfterBytes = next
          return freezeAfterBytes
        }),
      setChaos: (next: LinkChaosConfig | null) =>
        Effect.gen(function* () {
          if (
            next !== null &&
            next.enabled &&
            next.unauthorizedRate !== undefined &&
            next.unauthorizedRate > 0 &&
            scheme !== "http"
          )
            return yield* driverError(
              "invalid_input",
              "Only a plain http relay can inject 401 unauthorized chaos; an https relay's requests are encrypted to its Gateway.",
            )
          chaosReorderGate.flush()
          chaosConfig = next
          if (next !== null && next.enabled) {
            chaosScheduler = makeChaosScheduler({
              seed: next.seed ?? 1,
              schedule: next.schedule ?? "random",
              pctDepth: next.pctDepth ?? 2,
            })
            chaosReorderGate = makeReorderGate({
              windowMs: next.reorderWindowMs ?? 0,
              scheduler: chaosScheduler,
            })
            chaosFaultsInjected = 0
            chaosDropped = 0
            chaosUnauthorized = 0
            chaosFrozen = 0
            chaosDelayed = 0
            chaosEventSeq = 0
            chaosEvents.length = 0
          } else {
            chaosReorderGate = makeReorderGate({
              windowMs: 0,
              scheduler: chaosScheduler,
            })
          }
          return chaosStats()
        }),
      chaosStats,
    } satisfies LinkRelay
  })
}
