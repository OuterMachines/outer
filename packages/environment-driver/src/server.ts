import type { EnvironmentDriverExtensions } from "#environment-driver/extensions"
import { ApiClientError } from "@outer/api-client"
import { BunHttpServer } from "@effect/platform-bun"
import { Cause, Context, Deferred, Effect, Layer, Schema } from "effect"
import {
  HttpRouter,
  HttpServerRequest as IncomingRequest,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import {
  CommandSchema,
  DriverError,
  driverError,
  MAX_FRAME_BYTES,
  MAX_RESULT_BYTES,
  StartSchema,
  type DriverLaunch,
} from "#environment-driver/contracts"
import { failureText } from "#environment-driver/failure-text"
import { makePairedEnvironment } from "#environment-driver/paired-environment"
import { readControlLine } from "#environment-driver/processes"
import * as Crypto from "@outer/utils/crypto"
import * as NetAddress from "effect/net/NetAddress"

function gatewayRefusal(error: ApiClientError) {
  const prefixed = /^([a-z][a-z0-9_]{0,95}): /u.exec(
    error.refusalMessage ?? "",
  )?.[1]
  return {
    code: error.refusalCode ?? prefixed ?? null,
    status: error.status ?? null,
    source:
      error.refusalCode !== undefined
        ? "response_code"
        : prefixed !== undefined
          ? "message_prefix"
          : null,
  }
}

export function serveDriver(
  launch: DriverLaunch,
  extensions: EnvironmentDriverExtensions = {},
) {
  let answered = false
  const secrets: Array<string> = []
  return Effect.scoped(
    Effect.gen(function* () {
      const text = yield* readControlLine(process.stdin)
      const config = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(StartSchema),
      )(text)
      const scope = yield* Effect.scope
      const environment = yield* makePairedEnvironment(
        config,
        launch,
        extensions,
        secrets,
      )
      const crypto = yield* Crypto.Crypto
      const token = yield* crypto.randomUUIDv4
      const stop = yield* Deferred.make<void>()
      let active = 0
      const command = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (
          request.headers.origin !== undefined ||
          request.headers.authorization !== `Bearer ${token}` ||
          request.headers["x-outer-environment"] !== environment.environmentId
        )
          return HttpServerResponse.jsonUnsafe(
            {
              ok: false,
              error: {
                code: "unauthorized",
                message: "Driver access refused.",
              },
            },
            { status: 403 },
          )
        if (active >= 8)
          return HttpServerResponse.jsonUnsafe(
            {
              ok: false,
              error: {
                code: "limit_exceeded",
                message: "The control concurrency limit is reached.",
              },
            },
            { status: 429 },
          )
        active++
        return yield* Effect.gen(function* () {
          const body = yield* request.text.pipe(
            Effect.provideService(
              IncomingRequest.MaxBodySize,
              BigInt(MAX_FRAME_BYTES),
            ),
          )
          if (new TextEncoder().encode(body).byteLength > MAX_FRAME_BYTES)
            return yield* driverError(
              "limit_exceeded",
              "The command exceeds one MiB.",
            )
          const parsed = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(CommandSchema),
          )(body)
          const result = yield* environment
            .execute(parsed)
            .pipe(
              Effect.ensuring(
                parsed.operation === "env.stop"
                  ? Effect.sleep("100 millis").pipe(
                      Effect.andThen(Deferred.succeed(stop, undefined)),
                      Effect.forkIn(scope),
                    )
                  : Effect.void,
              ),
            )
          const response = JSON.stringify({ ok: true, result })
          if (new TextEncoder().encode(response).byteLength > MAX_RESULT_BYTES)
            return yield* driverError(
              "limit_exceeded",
              "The result exceeds 16 MiB, the API client's response bound. Select a smaller part.",
            )
          return HttpServerResponse.text(response, {
            contentType: "application/json",
          })
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              active--
            }),
          ),
        )
      }).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
          const error = Cause.squash(cause)
          return Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                ok: false,
                error:
                  error instanceof ApiClientError
                    ? {
                        code: "operation_failed",
                        message: `${error.code}: ${error.refusalMessage ?? error.message} (HTTP ${error.status ?? "unavailable"}; ${error.refusalCode ?? "no refusal code"})`,
                        ...(error.status === undefined
                          ? {}
                          : { refusal: gatewayRefusal(error) }),
                      }
                    : error instanceof DriverError
                      ? {
                          code: error.code,
                          message: error.message,
                          ...(error.refusal === undefined
                            ? {}
                            : { refusal: error.refusal }),
                        }
                      : {
                          code: "operation_failed",
                          message: `The operation failed${Cause.hasFails(cause) ? "" : " unexpectedly"} with ${failureText(cause, secrets)}. Read the bounded environment logs for Gateway failures.`,
                        },
              },
              { status: 400 },
            ),
          )
        }),
      )
      const context = yield* Layer.build(
        HttpRouter.serve(HttpRouter.add("POST", "/commands", command), {
          disableLogger: true,
          disableListenLog: true,
        }).pipe(
          Layer.provideMerge(
            BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
          ),
        ),
      )
      const address = Context.get(context, HttpServer.HttpServer).address
      if (!NetAddress.isInetAddress(address))
        return yield* driverError(
          "unavailable",
          "The driver has no loopback address.",
        )
      process.stdout.write(
        `${JSON.stringify({ origin: `http://127.0.0.1:${address.port}`, token, environmentId: environment.environmentId })}\n`,
      )
      answered = true
      yield* Effect.addFinalizer(() =>
        environment.stop.pipe(Effect.asVoid, Effect.orDie),
      )
      return yield* Deferred.await(stop)
    }),
  ).pipe(
    Effect.tapCause((cause) =>
      answered
        ? Effect.void
        : Effect.sync(() => {
            const failure = Cause.squash(cause)
            const error =
              failure instanceof DriverError
                ? { code: failure.code, message: failure.message }
                : {
                    code: "operation_failed",
                    message: `The environment driver failed before it was ready: ${failureText(cause, secrets)}`,
                  }
            process.stdout.write(`${JSON.stringify({ ok: false, error })}\n`)
          }),
    ),
  )
}
