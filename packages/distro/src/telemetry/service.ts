import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { Analytics, Observability } from "@outer/gate"
import {
  RuntimeTelemetrySinkService,
  TELEMETRY_SINK_RECORD_SCHEMA_VERSION,
  type TelemetrySinkRecordInput,
} from "@outer/services/telemetry-sink"
import { Effect, Layer, Schema } from "effect"
import { OuterTelemetryService } from "#outer/telemetry/api"
import { outerTelemetrySinkServiceLayer } from "./sink.js"

export {
  OuterTelemetryService,
  type OuterTelemetryServiceApi,
} from "#outer/telemetry/api"

const RestrictedTelemetryKeySchema = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value) =>
      !isRestrictedTelemetryKey(value)
        ? undefined
        : "Telemetry properties must not include content fields.",
    ),
  ),
)

const TelemetryEventNameSchema = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value) =>
      /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(value)
        ? undefined
        : "Telemetry event names must be stable identifiers.",
    ),
  ),
)

const TelemetryPropertiesSchema = Schema.Record(
  RestrictedTelemetryKeySchema,
  Schema.Unknown,
)
type TelemetryProperties = Schema.Schema.Type<typeof TelemetryPropertiesSchema>
type SanitizedTelemetryValue = string | number | boolean | null
type SanitizedTelemetryProperties = Record<string, SanitizedTelemetryValue>
type MutableTelemetrySinkReferenceFields = {
  runId?: string
  threadId?: string
  spaceId?: string
  evidenceRefs?: ReadonlyArray<string>
}

const CaptureOperationalEventInputSchema = Schema.Struct({
  event: TelemetryEventNameSchema,
  properties: Schema.optional(TelemetryPropertiesSchema),
})

const SpanInputSchema = Schema.Struct({
  name: TelemetryEventNameSchema,
  attributes: Schema.optional(TelemetryPropertiesSchema),
})

const HASH_PROPERTY_KEYS = new Set([
  "attemptId",
  "chatJid",
  "commandId",
  "connectionId",
  "attemptId",
  "observationId",
  "operationHash",
  "operationId",
  "requestId",
  "runId",
  "runtimeInstanceId",
  "ownerKey",
  "scopeKey",
  "sessionId",
  "subagentRunId",
  "threadId",
  "transitionId",
  "personId",
  "userId",
  "taskId",
])

const SAFE_PROPERTY_KEYS = new Set([
  "activeRequests",
  "activeStreams",
  "appId",
  "authPresent",
  "attemptPhase",
  "cellCount",
  "clientKind",
  "cpuTimeMs",
  "currentRssBytes",
  "demandCount",
  "durationMs",
  "errorCount",
  "eventLoopDelayMs",
  "eventType",
  "executionSurface",
  "serviceId",
  "fallbackReason",
  "launchSource",
  "method",
  "memberCount",
  "moduleId",
  "openFileCount",
  "openHandleCount",
  "peakRssBytes",
  "pluginKey",
  "pluginId",
  "policyClass",
  "policyRevision",
  "previousStatus",
  "warmCount",
  "projectionDisposition",
  "projectionStatus",
  "prewarmStatus",
  "principalFingerprint",
  "processCount",
  "processId",
  "processTitle",
  "providerId",
  "reason",
  "requestCount",
  "sourceRevision",
  "stateFence",
  "stateRevision",
  "imageFingerprint",
  "routeGroup",
  "source",
  "spaceId",
  "status",
  "statusCode",
  "terminalStatus",
])
const SINK_FIRST_CLASS_PROPERTY_KEYS = new Set([
  "runIdHash",
  "sessionIdHash",
  "threadIdHash",
  "spaceId",
])

function isRestrictedTelemetryKey(key: string): boolean {
  const normalized = key.trim().toLowerCase()
  if (normalized === "openfilecount") return false
  return (
    normalized.includes("authorization") ||
    normalized.includes("cookie") ||
    normalized.includes("secret") ||
    normalized.includes("token") ||
    normalized.includes("password") ||
    normalized.includes("prompt") ||
    normalized.includes("message") ||
    normalized.includes("content") ||
    normalized.includes("transcript") ||
    normalized.includes("payload") ||
    normalized.includes("input") ||
    normalized.includes("output") ||
    normalized.includes("text") ||
    normalized.includes("delta") ||
    normalized.includes("argument") ||
    normalized === "args" ||
    normalized.endsWith("args") ||
    normalized.includes("path") ||
    normalized.includes("file") ||
    normalized.includes("directory") ||
    normalized === "cwd"
  )
}

function isPrimitiveTelemetryValue(
  value: unknown,
): value is SanitizedTelemetryValue {
  return (
    value === null ||
    Schema.is(Schema.String)(value) ||
    Schema.is(Schema.Number)(value) ||
    Schema.is(Schema.Boolean)(value)
  )
}

function looksLikeFilesystemPath(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  )
}

function validateTelemetryValue(
  value: unknown,
  key?: string,
): Effect.Effect<void, Error> {
  const isString = Schema.is(Schema.String)(value)
  if (key !== undefined && isRestrictedTelemetryKey(key)) {
    return Effect.fail(
      new Error("Telemetry properties must not include content fields."),
    )
  }
  if (key !== "routeGroup" && isString && looksLikeFilesystemPath(value)) {
    return Effect.fail(
      new Error("Telemetry properties must not include filesystem paths."),
    )
  }
  if (isPrimitiveTelemetryValue(value)) return Effect.void
  if (Array.isArray(value)) {
    return Effect.forEach(value, (item) => validateTelemetryValue(item), {
      discard: true,
    }).pipe(Effect.asVoid)
  }
  if (Schema.is(Schema.Record(Schema.String, Schema.Unknown))(value)) {
    return Effect.forEach(
      Object.entries(value),
      ([key, nested]) => validateTelemetryValue(nested, key),
      { discard: true },
    ).pipe(Effect.asVoid)
  }
  return Effect.void
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  )
}

function hashTelemetryValue(value: string): Effect.Effect<string, Error> {
  return Effect.tryPromise({
    try: async () => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(value),
      )
      return bytesToHex(new Uint8Array(digest)).slice(0, 24)
    },
    catch: (cause) =>
      new Error("Telemetry value could not be hashed.", { cause }),
  })
}

function sanitizedPropertyName(key: string): string {
  return HASH_PROPERTY_KEYS.has(key) ? `${key}Hash` : key
}

function sanitizeTelemetryProperties(
  properties: TelemetryProperties | undefined,
): Effect.Effect<SanitizedTelemetryProperties, Error> {
  return Effect.gen(function* () {
    const sanitized: SanitizedTelemetryProperties = {}
    for (const [key, value] of Object.entries(properties ?? {})) {
      yield* validateTelemetryValue(value, key)
      if (HASH_PROPERTY_KEYS.has(key)) {
        if (Schema.is(Schema.String)(value) && value.trim()) {
          sanitized[sanitizedPropertyName(key)] = yield* hashTelemetryValue(
            value.trim(),
          )
        }
        continue
      }
      if (SAFE_PROPERTY_KEYS.has(key) && isPrimitiveTelemetryValue(value)) {
        sanitized[key] = value
      }
    }
    return sanitized
  })
}

function trimmedStringProperty(
  properties: TelemetryProperties,
  key: string,
): string | undefined {
  const value = properties[key]
  return Schema.is(Schema.String)(value) && value.trim()
    ? value.trim()
    : undefined
}

function evidenceRefsFromUnknown(value: unknown): ReadonlyArray<string> {
  const isArray = Schema.is(Schema.Array(Schema.Unknown))(value)
  if (!isArray) return []
  return value
    .filter(Schema.is(Schema.String))
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function telemetrySinkReferenceFields(
  properties: TelemetryProperties,
): Pick<
  TelemetrySinkRecordInput,
  "runId" | "threadId" | "spaceId" | "evidenceRefs"
> {
  const evidenceRefs = evidenceRefsFromUnknown(properties.evidenceRefs)
  const fields: MutableTelemetrySinkReferenceFields = {}
  const runId = trimmedStringProperty(properties, "runId")
  const threadId = trimmedStringProperty(properties, "threadId")
  const spaceId = trimmedStringProperty(properties, "spaceId")
  if (runId) fields.runId = runId
  if (threadId) fields.threadId = threadId
  if (spaceId) fields.spaceId = spaceId
  if (evidenceRefs.length > 0) fields.evidenceRefs = evidenceRefs
  return fields
}

function telemetrySinkFieldsFromSanitizedProperties(
  properties: SanitizedTelemetryProperties,
): SanitizedTelemetryProperties | undefined {
  const fields = Object.fromEntries(
    Object.entries(properties).filter(
      ([key]) => !SINK_FIRST_CLASS_PROPERTY_KEYS.has(key),
    ),
  )
  return Object.keys(fields).length > 0 ? fields : undefined
}

function telemetrySinkRecord(input: {
  readonly event: string
  readonly level: TelemetrySinkRecordInput["level"]
  readonly rawProperties: TelemetryProperties
  readonly sanitizedProperties: SanitizedTelemetryProperties
}): TelemetrySinkRecordInput {
  const fields = telemetrySinkFieldsFromSanitizedProperties(
    input.sanitizedProperties,
  )
  return {
    schemaVersion: TELEMETRY_SINK_RECORD_SCHEMA_VERSION,
    event: input.event,
    level: input.level,
    ...telemetrySinkReferenceFields(input.rawProperties),
    ...(fields ? { fields } : {}),
  }
}

function resolveLaunchSource(): string {
  const value = process.env.OUTER_LAUNCH_SOURCE?.trim().toLowerCase()
  if (value === "desktop" || value === "shell" || value === "test") {
    return value
  }
  return "unknown"
}

const outerTelemetryServiceLayer = Layer.effect(
  OuterTelemetryService,
  Effect.gen(function* () {
    const analytics = yield* Analytics
    const observability = yield* Observability
    const telemetrySink = yield* RuntimeTelemetrySinkService

    const withLaunchSource = (properties: TelemetryProperties) => ({
      launchSource: resolveLaunchSource(),
      ...properties,
    })

    return OuterTelemetryService.of({
      captureOperationalEvent: (input) =>
        Effect.gen(function* () {
          yield* validateTelemetryValue(input.properties)
          const parsed = yield* Schema.decodeUnknownEffect(
            CaptureOperationalEventInputSchema,
          )(input)
          const rawProperties = withLaunchSource(parsed.properties ?? {})
          const properties = yield* sanitizeTelemetryProperties(rawProperties)
          yield* telemetrySink.record(
            telemetrySinkRecord({
              event: parsed.event,
              level: "info",
              rawProperties,
              sanitizedProperties: properties,
            }),
          )
          yield* analytics.capture({
            event: parsed.event,
            properties,
            distinctId: Schema.is(Schema.String)(properties.userIdHash)
              ? properties.userIdHash
              : "gateway",
          })
        }),
      span: (name, effect, options) =>
        Effect.gen(function* () {
          yield* validateTelemetryValue(options?.attributes).pipe(Effect.orDie)
          const parsed = yield* Schema.decodeUnknownEffect(SpanInputSchema)({
            name,
            attributes: options?.attributes,
          }).pipe(Effect.orDie)
          const rawAttributes = withLaunchSource(parsed.attributes ?? {})
          const attributes = yield* sanitizeTelemetryProperties(
            rawAttributes,
          ).pipe(Effect.orDie)
          yield* telemetrySink
            .record(
              telemetrySinkRecord({
                event: parsed.name,
                level: "debug",
                rawProperties: rawAttributes,
                sanitizedProperties: attributes,
              }),
            )
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A span's telemetry record was not written; the work it covers goes on.",
                  { span: parsed.name, cause },
                ),
              ),
            )
          return yield* observability.span(parsed.name, effect, {
            attributes,
          })
        }),
    })
  }),
)

export const outerTelemetryRuntimeLayer = outerTelemetryServiceLayer.pipe(
  Layer.provideMerge(outerTelemetrySinkServiceLayer),
)

export function outerTelemetryServices() {
  return composedGatewayModule(
    {
      id: "telemetry",
      displayName: "Outer Telemetry",
    },
    gatewayServiceStack().with({
      id: "service:outer-telemetry",
      layer: outerTelemetryRuntimeLayer,
    }),
  )
}
