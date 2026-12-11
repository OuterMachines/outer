import type { ApiCredential } from "#api-client/contracts"
import {
  API_REDACTED_HEADERS,
  ApiBrokerTransport,
  brokerRequest,
} from "#api-client/transport"
import { Clock, Context, Effect, Schema, Stream } from "effect"
import {
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientRequest,
} from "effect/http"
import {
  TASK_INSPECTION_MAX_BYTES,
  TaskInspectionFrameSchema,
  TaskInspectionSchema,
  taskInspectionOperation,
  type TaskInspectionFrame,
} from "@outer/gate/contracts/task-inspection"
import { ApiClientError, apiClientError } from "#api-client/errors"

export type InspectorConnection = {
  readonly origin: string
  readonly token: string
  readonly broker?: Context.Service.Shape<typeof ApiBrokerTransport>
  readonly delegated?: Extract<
    ApiCredential,
    { readonly kind: "managed_workload_handle" }
  >
}

export function inspectionGet(
  connection: InspectorConnection,
  path: string,
  watch = false,
) {
  return Effect.gen(function* () {
    if (!path.startsWith("/") || path.startsWith("//"))
      return yield* apiClientError(
        "invalid_input",
        "Inspection path must be a relative Gateway route.",
      )
    if (!URL.canParse(path, connection.origin))
      return yield* apiClientError(
        "invalid_input",
        "Inspection URL is invalid.",
      )
    const parsedUrl = new URL(path, connection.origin)
    if (
      parsedUrl.origin !== connection.origin ||
      (connection.broker !== undefined &&
        connection.broker.endpoint !== connection.origin)
    )
      return yield* apiClientError(
        "gateway_mismatch",
        "Inspection request cannot leave the configured Gateway origin.",
      )
    const operation = taskInspectionOperation(parsedUrl.pathname)
    if (operation === undefined)
      return yield* apiClientError(
        "invalid_input",
        "The requested route is not a valid task inspection endpoint.",
      )
    const delegated = connection.delegated
    if (
      delegated &&
      (!connection.broker ||
        connection.broker.endpoint !== connection.origin ||
        Date.parse(delegated.expiresAt) <= (yield* Clock.currentTimeMillis))
    )
      return yield* apiClientError(
        "authentication_refused",
        "The protected handle does not authorize this inspection.",
      )
    const client = yield* HttpClient.HttpClient
    const route = brokerRequest(connection.broker, parsedUrl.href)
    const response = yield* client
      .execute(
        HttpClientRequest.get(route.url).pipe(
          HttpClientRequest.setHeaders({
            ...route.headers,
            authorization: `Bearer ${connection.token}`,
            ...(delegated
              ? {
                  "x-outer-api-grant": delegated.grantDigest,
                  "x-outer-api-attempt": delegated.attemptId,
                  "x-outer-api-operation": operation,
                }
              : {}),
            accept: watch ? "text/event-stream" : "application/json",
          }),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "error",
          credentials: "omit",
          ...route.init,
        }),
        Effect.provideService(
          Headers.CurrentRedactedNames,
          API_REDACTED_HEADERS,
        ),
        Effect.mapError((error) =>
          error instanceof ApiClientError
            ? error
            : apiClientError(
                "transport_unavailable",
                "The Gateway could not complete the inspection request.",
              ),
        ),
      )
    if (response.status !== 200)
      return yield* apiClientError(
        "transport_unavailable",
        `Inspection request was refused (HTTP ${response.status}).`,
      )
    return response
  })
}

export function inspectionJson<
  S extends Schema.Top & { readonly DecodingServices: never },
>(connection: InspectorConnection, path: string, schema: S) {
  return Effect.scoped(
    Effect.gen(function* () {
      const response = yield* inspectionGet(connection, path)
      let size = 0
      const chunks: Uint8Array[] = []
      yield* response.stream.pipe(
        Stream.runForEach((chunk) =>
          Effect.gen(function* () {
            size += chunk.byteLength
            if (size > TASK_INSPECTION_MAX_BYTES)
              return yield* apiClientError(
                "response_too_large",
                "Inspection response exceeds one MiB.",
              )
            chunks.push(chunk)
            return undefined
          }),
        ),
      )
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
        new TextDecoder().decode(bytes),
      )
    }),
  ).pipe(Effect.timeout("30 seconds"))
}

export function boundedInspectionLines<E, R>(
  source: Stream.Stream<Uint8Array, E, R>,
) {
  return Stream.suspend(() => {
    let pendingParts: Array<Uint8Array> = []
    let pendingBytes = 0
    const decoder = new TextDecoder()
    const flushPending = () => {
      if (pendingParts.length === 0) return ""
      if (pendingParts.length === 1) {
        const text = decoder.decode(pendingParts[0])
        pendingParts = []
        pendingBytes = 0
        return text
      }
      const combined = new Uint8Array(pendingBytes)
      let offset = 0
      for (const part of pendingParts) {
        combined.set(part, offset)
        offset += part.byteLength
      }
      pendingParts = []
      pendingBytes = 0
      return decoder.decode(combined)
    }
    return source.pipe(
      Stream.mapEffect((chunk) =>
        Effect.gen(function* () {
          const lines: Array<string> = []
          let start = 0
          for (let index = 0; index < chunk.byteLength; index += 1) {
            if (chunk[index] === 0x0a) {
              const slice = chunk.subarray(start, index)
              if (pendingBytes + slice.byteLength > TASK_INSPECTION_MAX_BYTES)
                return yield* apiClientError(
                  "response_too_large",
                  "Inspection frame exceeds one MiB.",
                )
              if (pendingBytes > 0) {
                pendingParts.push(slice)
                pendingBytes += slice.byteLength
                lines.push(flushPending())
              } else {
                lines.push(decoder.decode(slice))
              }
              start = index + 1
            }
          }
          if (start < chunk.byteLength) {
            const remainder = chunk.subarray(start)
            if (pendingBytes + remainder.byteLength > TASK_INSPECTION_MAX_BYTES)
              return yield* apiClientError(
                "response_too_large",
                "Inspection frame exceeds one MiB.",
              )
            pendingParts.push(remainder)
            pendingBytes += remainder.byteLength
          }
          return lines
        }),
      ),
      Stream.flatMap(Stream.fromIterable),
      Stream.concat(
        Stream.suspend(() =>
          pendingBytes === 0
            ? Stream.empty
            : Stream.fail(
                apiClientError(
                  "invalid_input",
                  "The capture or event stream ends with an incomplete line.",
                ),
              ),
        ),
      ),
    )
  })
}

export function inspectionEvents(
  connection: InspectorConnection,
  path: string,
) {
  if (connection.delegated) {
    const snapshotPath = path.replace("/inspection/watch", "/inspection")
    const coverage = Stream.fromEffect(
      Clock.currentTimeMillis.pipe(
        Effect.map(
          (now): TaskInspectionFrame => ({
            kind: "coverage",
            observedAt: new Date(now).toISOString(),
            delivery: "explicit_client_polling",
            liveFields: "refresh_on_task_change_or_request",
          }),
        ),
      ),
    )
    const snapshots = Stream.fromEffectRepeat(
      Effect.gen(function* () {
        yield* Effect.sleep("1 second")
        const snapshot = yield* inspectionJson(
          connection,
          snapshotPath,
          TaskInspectionSchema,
        )
        return { kind: "snapshot", snapshot } satisfies TaskInspectionFrame
      }),
    )
    return Stream.concat(coverage, snapshots)
  }
  return Stream.unwrap(
    inspectionGet(connection, path, true).pipe(
      Effect.timeout("30 seconds"),
      Effect.map((response) =>
        boundedInspectionLines(response.stream).pipe(
          Stream.filter((line) => line.startsWith("data: ")),
          Stream.mapEffect((line) =>
            Schema.decodeUnknownEffect(
              Schema.fromJsonString(TaskInspectionFrameSchema),
            )(line.slice(6)),
          ),
        ),
      ),
    ),
  )
}
