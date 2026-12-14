import { BunHttpServer } from "@effect/platform-bun"
import { Clock, Context, Effect, Layer, Schema, Stream } from "effect"
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import {
  DriverError,
  driverError,
  MAX_RECORD_BYTES,
} from "#environment-driver/contracts"
import { outputFile } from "#environment-driver/observations"
import {
  makeStatements,
  statementDigest,
  summarizeStatements,
} from "#environment-driver/statements"
import type {
  ObservedSpan,
  SpanQuery,
} from "#environment-driver/timing-contracts"
import * as Crypto from "@outer/utils/crypto"
import * as NetAddress from "effect/net/NetAddress"

const GATEWAY_REQUEST_SPAN = "gateway.http.request"
const REQUEST_ID_ATTRIBUTE = "request.id"
const SPAN_LIMIT = 1_000_000
const GATEWAY_SPAN_QUEUE = "65536"
const GATEWAY_SPAN_DELAY_MS = "1000"
const EXPORT_BYTES = 16_777_216
const ATTRIBUTE_LIMIT = 16
const TEXT_LIMIT = 256
const STATEMENT_TEXT_ATTRIBUTES = ["db.query.text", "db.statement"]

const Nanoseconds = Schema.Union([Schema.String, Schema.Number])
const AttributeSchema = Schema.Struct({
  key: Schema.String,
  value: Schema.optional(
    Schema.Struct({
      stringValue: Schema.optional(Schema.String),
      intValue: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
      doubleValue: Schema.optional(Schema.Number),
      boolValue: Schema.optional(Schema.Boolean),
    }),
  ),
})
const ExportSchema = Schema.Struct({
  resourceSpans: Schema.optional(
    Schema.Array(
      Schema.Struct({
        scopeSpans: Schema.optional(
          Schema.Array(
            Schema.Struct({
              spans: Schema.optional(
                Schema.Array(
                  Schema.Struct({
                    traceId: Schema.String,
                    spanId: Schema.String,
                    parentSpanId: Schema.optional(Schema.String),
                    name: Schema.String,
                    startTimeUnixNano: Nanoseconds,
                    endTimeUnixNano: Nanoseconds,
                    attributes: Schema.optional(Schema.Array(AttributeSchema)),
                    status: Schema.optional(
                      Schema.Struct({ code: Schema.optional(Schema.Number) }),
                    ),
                  }),
                ),
              ),
            }),
          ),
        ),
      }),
    ),
  ),
})

function milliseconds(value: string | number) {
  if (typeof value === "number") return value / 1_000_000
  if (!/^\d{1,20}$/u.test(value)) return Number.NaN
  return Number(BigInt(value) / 1000n) / 1000
}

export function spanNamed(name: string, selectors: ReadonlyArray<string>) {
  return selectors.some((selector) =>
    selector.endsWith("*")
      ? name.startsWith(selector.slice(0, -1))
      : name === selector,
  )
}

function statementText(attributes: ReadonlyArray<typeof AttributeSchema.Type>) {
  return attributes.find((attribute) =>
    STATEMENT_TEXT_ATTRIBUTES.includes(attribute.key),
  )?.value?.stringValue
}

function attributesOf(attributes: ReadonlyArray<typeof AttributeSchema.Type>) {
  const kept: Record<string, string | number | boolean> = {}
  for (const attribute of attributes) {
    if (Object.keys(kept).length >= ATTRIBUTE_LIMIT) break
    const value = attribute.value
    if (value?.stringValue !== undefined)
      kept[attribute.key] = value.stringValue.slice(0, TEXT_LIMIT)
    else if (value?.intValue !== undefined)
      kept[attribute.key] = Number(value.intValue)
    else if (value?.doubleValue !== undefined)
      kept[attribute.key] = value.doubleValue
    else if (value?.boolValue !== undefined)
      kept[attribute.key] = value.boolValue
  }
  return kept
}

export function exportSpans(
  spans: ReadonlyArray<ObservedSpan>,
  destination: string,
  runtimeRoot: string,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const file = yield* outputFile(destination, runtimeRoot)
      const encoder = new TextEncoder()
      let bytes = 0
      let written = 0
      yield* Stream.fromIterable(spans).pipe(
        Stream.map((span) => encoder.encode(`${JSON.stringify(span)}\n`)),
        Stream.takeWhile((line) => {
          bytes += line.byteLength
          return bytes <= MAX_RECORD_BYTES
        }),
        Stream.grouped(512),
        Stream.runForEach((lines) =>
          Effect.gen(function* () {
            const chunk = new Uint8Array(
              lines.reduce((total, line) => total + line.byteLength, 0),
            )
            let offset = 0
            for (const line of lines) {
              chunk.set(line, offset)
              offset += line.byteLength
            }
            yield* file.writeAll(chunk)
            written += lines.length
          }),
        ),
      )
      return {
        path: destination,
        format: "one_span_per_line",
        spans: written,
        complete: written === spans.length,
      }
    }),
  ).pipe(
    Effect.mapError((error) =>
      error instanceof DriverError
        ? error
        : driverError("output_failed", "The spans could not be exported."),
    ),
  )
}

export type SpanReceiver = Effect.Success<ReturnType<typeof makeSpanReceiver>>

export function makeSpanReceiver(enabled: boolean | "agents") {
  return Effect.gen(function* () {
    const refuse = Effect.fail(
      driverError(
        "unavailable",
        "This environment was started without spans. Start it with spans: true.",
      ),
    )
    if (!enabled)
      return {
        endpoint: null,
        gatewayEnvironment: {},
        status: (): Schema.JsonObject => ({ status: "off" }),
        retained: (): ReadonlyArray<ObservedSpan> => [],
        lastBatchAt: (): number | null => null,
        read: (_query: SpanQuery) => refuse,
      }
    const crypto = yield* Crypto.Crypto
    const token = yield* crypto.randomUUIDv4
    const retained: ObservedSpan[] = []
    const identities = new Set<string>()
    const describeStatement = makeStatements()
    let received = 0
    let evicted = 0
    let refused = 0
    let batches = 0
    let lastBatchAt: number | null = null
    const accept = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const body = yield* request.json.pipe(
        Effect.provideService(
          HttpServerRequest.MaxBodySize,
          BigInt(EXPORT_BYTES),
        ),
        Effect.flatMap(Schema.decodeUnknownEffect(ExportSchema)),
      )
      for (const resource of body.resourceSpans ?? [])
        for (const scope of resource.scopeSpans ?? [])
          for (const span of scope.spans ?? []) {
            const startMs = milliseconds(span.startTimeUnixNano)
            const endMs = milliseconds(span.endTimeUnixNano)
            if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
              refused += 1
              continue
            }
            const name = span.name.slice(0, TEXT_LIMIT)
            const attributes = span.attributes ?? []
            const statement = statementText(attributes)
            retained.push({
              traceId: span.traceId,
              spanId: span.spanId,
              parentSpanId: span.parentSpanId ? span.parentSpanId : null,
              name,
              startMs,
              endMs,
              durationMs: Math.round((endMs - startMs) * 1000) / 1000,
              failed: span.status?.code === 2,
              attributes:
                statement === undefined
                  ? attributesOf(attributes)
                  : describeStatement(statement),
            })
            identities.add(span.spanId)
            received += 1
          }
      if (retained.length > SPAN_LIMIT)
        for (const removed of retained.splice(
          0,
          retained.length - SPAN_LIMIT,
        )) {
          identities.delete(removed.spanId)
          evicted += 1
        }
      batches += 1
      lastBatchAt = yield* Clock.currentTimeMillis
      return HttpServerResponse.jsonUnsafe({})
    }).pipe(
      Effect.catch(() =>
        Effect.sync(() => {
          refused += 1
          return HttpServerResponse.jsonUnsafe({}, { status: 400 })
        }),
      ),
    )
    const context = yield* Layer.build(
      HttpRouter.serve(HttpRouter.add("POST", `/${token}/v1/traces`, accept), {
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
        "The span receiver has no loopback address.",
      )
    const status = () => ({
      status: "on",
      source: "gateway_trace_export",
      retained: retained.length,
      received,
      batches,
      evicted,
      refused,
      limit: SPAN_LIMIT,
      statementText: "withheld",
      lastBatchAt:
        lastBatchAt === null ? null : new Date(lastBatchAt).toISOString(),
    })
    const endpoint = `http://127.0.0.1:${address.port}/${token}`
    return {
      endpoint,
      gatewayEnvironment: {
        ...(enabled === true ? { OUTER_TRACE_SCOPE: "all" } : {}),
        OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
        OTEL_BSP_MAX_QUEUE_SIZE: GATEWAY_SPAN_QUEUE,
        OTEL_BSP_SCHEDULE_DELAY: GATEWAY_SPAN_DELAY_MS,
      },
      status,
      retained: (): ReadonlyArray<ObservedSpan> => retained,
      lastBatchAt: () => lastBatchAt,
      read: (query: SpanQuery) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          const since = Math.max(
            query.sinceMs ?? Number.NEGATIVE_INFINITY,
            query.lastMs === undefined
              ? Number.NEGATIVE_INFINITY
              : now - query.lastMs,
          )
          const requestTraces =
            query.correlationId === undefined
              ? undefined
              : new Set(
                  retained
                    .filter(
                      (span) =>
                        span.name === GATEWAY_REQUEST_SPAN &&
                        span.attributes[REQUEST_ID_ATTRIBUTE] ===
                          query.correlationId,
                    )
                    .map((span) => span.traceId),
                )
          const matched = retained.filter(
            (span) =>
              span.endMs >= since &&
              (query.untilMs === undefined || span.startMs <= query.untilMs) &&
              (query.traceId === undefined || span.traceId === query.traceId) &&
              (requestTraces === undefined ||
                requestTraces.has(span.traceId)) &&
              (query.failed === undefined || span.failed === query.failed) &&
              (query.statement === undefined ||
                statementDigest(span) === query.statement) &&
              (query.names === undefined || spanNamed(span.name, query.names)),
          )
          const names = new Map<string, { count: number; totalMs: number }>()
          let orphaned = 0
          for (const span of matched) {
            const entry = names.get(span.name) ?? { count: 0, totalMs: 0 }
            entry.count += 1
            entry.totalMs += span.durationMs
            names.set(span.name, entry)
            if (
              span.parentSpanId !== null &&
              !identities.has(span.parentSpanId)
            )
              orphaned += 1
          }
          return {
            matched,
            summary: {
              ...status(),
              matched: matched.length,
              parentNotReceived: orphaned,
              statements: summarizeStatements(matched),
              names: [...names]
                .map(([name, entry]) => ({
                  name,
                  count: entry.count,
                  totalMs: Math.round(entry.totalMs * 1000) / 1000,
                }))
                .sort((left, right) => right.count - left.count)
                .slice(0, 200),
            },
          }
        }),
    }
  })
}
