import { Effect } from "effect"

type GatewayShutdownResponse = {
  readonly status: number
  readonly retryAfterMs: number
}

type DevelopmentGatewayControl = {
  readonly ready: Effect.Effect<boolean, Error>
  readonly requestIdleShutdown: Effect.Effect<GatewayShutdownResponse, Error>
}

export function makeDevelopmentGatewayControl(input: {
  readonly baseUrl: string
  readonly shutdownToken: string
}): DevelopmentGatewayControl {
  return {
    ready: Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(`${input.baseUrl}/gateway/ready`, {
          signal,
        })
        await response.arrayBuffer()
        return response.status === 200
      },
      catch: (cause) =>
        new Error("Could not check Gateway readiness.", { cause }),
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.mapError(
        (cause) => new Error("Gateway readiness check failed.", { cause }),
      ),
    ),
    requestIdleShutdown: Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(
          `${input.baseUrl}/__outer/server/shutdown`,
          {
            method: "POST",
            headers: {
              "x-outer-shutdown-token": input.shutdownToken,
              "x-outer-shutdown-mode": "when-idle",
            },
            signal,
          },
        )
        await response.arrayBuffer()
        const retryAfterSeconds = Number(response.headers.get("retry-after"))
        return {
          status: response.status,
          retryAfterMs:
            response.status === 429 && Number.isFinite(retryAfterSeconds)
              ? Math.max(7_000, retryAfterSeconds * 1_000)
              : 7_000,
        }
      },
      catch: (cause) =>
        new Error("Could not request Gateway plugin activation.", { cause }),
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.mapError(
        (cause) =>
          new Error("Gateway plugin activation request failed.", { cause }),
      ),
    ),
  }
}

const waitForReady = (control: DevelopmentGatewayControl) =>
  Effect.gen(function* () {
    while (
      !(yield* control.ready.pipe(Effect.catch(() => Effect.succeed(false))))
    )
      yield* Effect.sleep("250 millis")
  })

export const waitForDevelopmentGatewayIdle = (
  control: DevelopmentGatewayControl,
) =>
  Effect.gen(function* () {
    yield* waitForReady(control)
    while (true) {
      const response = yield* Effect.result(control.requestIdleShutdown)
      if (response._tag === "Failure") {
        yield* Effect.logWarning(
          "Gateway connection was lost before plugin activation; waiting for readiness.",
          response.failure,
        )
        yield* Effect.sleep("250 millis")
        yield* waitForReady(control)
        continue
      }
      if (response.success.status === 200) return
      if (response.success.status !== 409)
        yield* Effect.logWarning(
          `Gateway plugin activation is still pending (${response.success.status}).`,
        )
      yield* Effect.sleep(response.success.retryAfterMs)
    }
  })
