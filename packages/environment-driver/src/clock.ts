import { connect, createServer, type Server, type Socket } from "node:net"
import { createInterface } from "node:readline"
import { Clock, Deferred, Duration, Effect, Option, Schema } from "effect"
import { driverError } from "#environment-driver/contracts"

const MAX_TIMEOUT_MS = 2_147_483_647
const LOOPBACK = "127.0.0.1"
const CLOCK_RPC_TIMEOUT = "5 seconds"

export type OffsetClockState = {
  readonly nowMs: number
  readonly nowIso: string
  readonly offsetMs: number
  readonly sleeping: number
}

export type OffsetClockAdvance = OffsetClockState & {
  readonly advancedMs: number
  readonly woken: number
}

export type OffsetClockController = {
  readonly clock: Clock.Clock
  readonly state: () => OffsetClockState
  readonly advance: (byMs: number) => OffsetClockAdvance
  readonly dispose: () => void
}

type Sleeper = {
  readonly wakeAtNanos: bigint
  readonly wake: () => void
  timer: ReturnType<typeof setTimeout> | null
}

export function makeOffsetClock(initialOffsetMs = 0): OffsetClockController {
  let offsetMs = initialOffsetMs
  const sleepers = new Set<Sleeper>()

  const currentTimeMillisUnsafe = () => Date.now() + offsetMs
  const currentTimeNanosUnsafe = () =>
    BigInt(Date.now() + offsetMs) * 1_000_000n
  const monotonicTimeNanosUnsafe = () =>
    process.hrtime.bigint() + BigInt(offsetMs) * 1_000_000n

  const clearSleeperTimer = (sleeper: Sleeper) => {
    if (sleeper.timer !== null) {
      clearTimeout(sleeper.timer)
      sleeper.timer = null
    }
  }

  const armSleeper = (sleeper: Sleeper) => {
    clearSleeperTimer(sleeper)
    const remainingNanos = sleeper.wakeAtNanos - monotonicTimeNanosUnsafe()
    if (remainingNanos <= 0n) {
      sleepers.delete(sleeper)
      sleeper.wake()
      return
    }
    const remainingMs = Math.ceil(Number(remainingNanos) / 1_000_000)
    const delayMs = Math.max(1, Math.min(MAX_TIMEOUT_MS, remainingMs))
    sleeper.timer = setTimeout(() => {
      sleeper.timer = null
      if (!sleepers.has(sleeper)) return
      if (monotonicTimeNanosUnsafe() >= sleeper.wakeAtNanos) {
        sleepers.delete(sleeper)
        sleeper.wake()
      } else {
        armSleeper(sleeper)
      }
    }, delayMs)
    sleeper.timer.unref?.()
  }

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe,
    currentTimeMillis: Effect.sync(currentTimeMillisUnsafe),
    currentTimeNanosUnsafe,
    currentTimeNanos: Effect.sync(currentTimeNanosUnsafe),
    monotonicTimeNanosUnsafe,
    monotonicTimeNanos: Effect.sync(monotonicTimeNanosUnsafe),
    sleep: (duration) => {
      if (!Duration.isFinite(duration)) return Effect.never
      const nanos = Duration.toNanos(duration)
      if (Option.isNone(nanos)) return Effect.never
      if (nanos.value <= 0n) return Effect.void
      return Effect.callback<void>((resume) => {
        const sleeper: Sleeper = {
          wakeAtNanos: monotonicTimeNanosUnsafe() + nanos.value,
          wake: () => resume(Effect.void),
          timer: null,
        }
        sleepers.add(sleeper)
        armSleeper(sleeper)
        return Effect.sync(() => {
          clearSleeperTimer(sleeper)
          sleepers.delete(sleeper)
        })
      })
    },
  }

  const state = (): OffsetClockState => {
    const nowMs = currentTimeMillisUnsafe()
    return {
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
      offsetMs,
      sleeping: sleepers.size,
    }
  }

  const advance = (byMs: number): OffsetClockAdvance => {
    offsetMs += byMs
    let woken = 0
    for (const sleeper of Array.from(sleepers)) {
      if (!sleepers.has(sleeper)) continue
      const remainingNanos = sleeper.wakeAtNanos - monotonicTimeNanosUnsafe()
      if (remainingNanos <= 0n) {
        clearSleeperTimer(sleeper)
        sleepers.delete(sleeper)
        woken += 1
        sleeper.wake()
      } else {
        armSleeper(sleeper)
      }
    }
    return {
      ...state(),
      advancedMs: byMs,
      woken,
    }
  }

  const dispose = () => {
    for (const sleeper of Array.from(sleepers)) {
      clearSleeperTimer(sleeper)
      sleepers.delete(sleeper)
    }
  }

  return { clock, state, advance, dispose }
}

const ClockAuthSchema = Schema.Struct({ token: Schema.NonEmptyString })
const ClockRequestSchema = Schema.Union([
  Schema.Struct({
    id: Schema.NonEmptyString,
    op: Schema.Literal("get"),
  }),
  Schema.Struct({
    id: Schema.NonEmptyString,
    op: Schema.Literal("advance"),
    byMs: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 2_592_000_000 }),
    ),
  }),
])
const ClockStateSchema = Schema.Struct({
  nowMs: Schema.Number,
  nowIso: Schema.String,
  offsetMs: Schema.Number,
  sleeping: Schema.Int,
  advancedMs: Schema.optional(Schema.Number),
  woken: Schema.optional(Schema.Int),
})
const ClockResponseSchema = Schema.Union([
  Schema.Struct({
    id: Schema.NonEmptyString,
    ok: Schema.Literal(true),
    state: ClockStateSchema,
  }),
  Schema.Struct({
    id: Schema.NonEmptyString,
    ok: Schema.Literal(false),
    message: Schema.String,
  }),
])

export type GatewayClockBridge = {
  readonly port: number
  readonly token: string
  readonly currentOffsetMs: () => number
  readonly get: Effect.Effect<OffsetClockState, ReturnType<typeof driverError>>
  readonly advance: (
    byMs: number,
  ) => Effect.Effect<OffsetClockAdvance, ReturnType<typeof driverError>>
}

export function makeGatewayClockBridge(token: string, initialOffsetMs = 0) {
  return Effect.gen(function* () {
    let offsetMs = initialOffsetMs
    let activeSocket: Socket | null = null
    let sequence = 0
    const pending = new Map<
      string,
      Deferred.Deferred<
        typeof ClockStateSchema.Type,
        ReturnType<typeof driverError>
      >
    >()

    const failPending = (message: string) => {
      for (const [id, deferred] of Array.from(pending)) {
        pending.delete(id)
        Effect.runSync(
          Deferred.fail(deferred, driverError("unavailable", message)),
        )
      }
    }

    const server: Server = createServer((socket) => {
      let authenticated = false
      const lines = createInterface({ input: socket })
      lines.on("line", (line) => {
        if (!authenticated) {
          const auth = Schema.decodeUnknownOption(
            Schema.fromJsonString(ClockAuthSchema),
          )(line)
          if (Option.isNone(auth) || auth.value.token !== token) {
            socket.destroy()
            return
          }
          authenticated = true
          if (activeSocket !== null && activeSocket !== socket)
            activeSocket.destroy()
          activeSocket = socket
          socket.write('{"authenticated":true}\n')
          return
        }
        const response = Schema.decodeUnknownOption(
          Schema.fromJsonString(ClockResponseSchema),
        )(line)
        if (Option.isNone(response)) return
        const waiter = pending.get(response.value.id)
        if (waiter === undefined) return
        pending.delete(response.value.id)
        if (response.value.ok) {
          offsetMs = response.value.state.offsetMs
          Effect.runSync(Deferred.succeed(waiter, response.value.state))
        } else {
          Effect.runSync(
            Deferred.fail(
              waiter,
              driverError("operation_failed", response.value.message),
            ),
          )
        }
      })
      const detach = () => {
        lines.close()
        if (activeSocket === socket) {
          activeSocket = null
          failPending(
            "The Gateway clock control connection closed before answering.",
          )
        }
      }
      socket.once("close", detach)
      socket.once("error", detach)
    })

    const port = yield* Effect.callback<number, ReturnType<typeof driverError>>(
      (resume) => {
        const onError = () =>
          resume(
            Effect.fail(
              driverError(
                "unavailable",
                "Could not listen for Gateway clock control on loopback.",
              ),
            ),
          )
        server.once("error", onError)
        server.listen(0, LOOPBACK, () => {
          server.off("error", onError)
          const address = server.address()
          resume(
            typeof address === "object" && address !== null
              ? Effect.succeed(address.port)
              : Effect.fail(
                  driverError(
                    "unavailable",
                    "Gateway clock control listener has no TCP port.",
                  ),
                ),
          )
        })
      },
    )

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        failPending("The environment stopped.")
        activeSocket?.destroy()
        activeSocket = null
        server.close()
      }),
    )

    const send = (
      request:
        | { readonly op: "get" }
        | { readonly op: "advance"; readonly byMs: number },
    ) =>
      Effect.gen(function* () {
        const socket = activeSocket
        if (socket === null || socket.destroyed)
          return yield* driverError(
            "unavailable",
            "This Gateway has no live clock control connection (it may be stopped or an older build).",
          )
        const id = `clk_${++sequence}`
        const waiter = yield* Deferred.make<
          typeof ClockStateSchema.Type,
          ReturnType<typeof driverError>
        >()
        pending.set(id, waiter)
        socket.write(`${JSON.stringify({ id, ...request })}\n`)
        return yield* Deferred.await(waiter).pipe(
          Effect.timeoutOrElse({
            duration: CLOCK_RPC_TIMEOUT,
            orElse: () => {
              pending.delete(id)
              return Effect.fail(
                driverError(
                  "deadline_exceeded",
                  "The Gateway did not answer the clock control request before its deadline.",
                ),
              )
            },
          }),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              pending.delete(id)
            }),
          ),
        )
      })

    return {
      port,
      token,
      currentOffsetMs: () => offsetMs,
      get: send({ op: "get" }).pipe(
        Effect.map(
          (state): OffsetClockState => ({
            nowMs: state.nowMs,
            nowIso: state.nowIso,
            offsetMs: state.offsetMs,
            sleeping: state.sleeping,
          }),
        ),
      ),
      advance: (byMs) =>
        send({ op: "advance", byMs }).pipe(
          Effect.map(
            (state): OffsetClockAdvance => ({
              nowMs: state.nowMs,
              nowIso: state.nowIso,
              offsetMs: state.offsetMs,
              sleeping: state.sleeping,
              advancedMs: state.advancedMs ?? byMs,
              woken: state.woken ?? 0,
            }),
          ),
        ),
    } satisfies GatewayClockBridge
  })
}

export function attachGatewayClockControl(input: {
  readonly port: number
  readonly token: string
  readonly initialOffsetMs?: number
}) {
  return Effect.gen(function* () {
    const controller = makeOffsetClock(input.initialOffsetMs ?? 0)
    const socket = yield* Effect.callback<Socket, Error>((resume) => {
      const client = connect({ host: LOOPBACK, port: input.port })
      let buf = ""
      const cleanup = () => {
        client.off("error", onError)
        client.off("data", onAuth)
        client.off("close", onClose)
      }
      const onError = (error: Error) => {
        cleanup()
        client.destroy()
        resume(Effect.fail(error))
      }
      const onClose = () => {
        cleanup()
        resume(
          Effect.fail(
            new Error(
              "Clock control server closed before confirming authentication.",
            ),
          ),
        )
      }
      const onAuth = (chunk: Buffer) => {
        buf += chunk.toString("utf8")
        const newline = buf.indexOf("\n")
        if (newline === -1) return
        cleanup()
        const rest = buf.slice(newline + 1)
        if (rest.length > 0) client.unshift(Buffer.from(rest, "utf8"))
        resume(Effect.succeed(client))
      }
      client.once("error", onError)
      client.once("close", onClose)
      client.on("data", onAuth)
      client.once("connect", () => {
        client.write(`${JSON.stringify({ token: input.token })}\n`)
      })
    })
    socket.unref?.()
    const lines = createInterface({ input: socket })
    lines.on("line", (line) => {
      const request = Schema.decodeUnknownOption(
        Schema.fromJsonString(ClockRequestSchema),
      )(line)
      if (Option.isNone(request)) return
      const state =
        request.value.op === "get"
          ? controller.state()
          : controller.advance(request.value.byMs)
      if (!socket.destroyed)
        socket.write(
          `${JSON.stringify({ id: request.value.id, ok: true, state })}\n`,
        )
    })
    socket.on("error", () => {})
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lines.close()
        socket.destroy()
        controller.dispose()
      }),
    )
    return controller
  })
}
