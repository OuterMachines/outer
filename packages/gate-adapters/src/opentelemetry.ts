import { type GatewayObservability, Observability } from "@outer/gate"
import * as NodeSdk from "@effect/opentelemetry/NodeSdk"
import { ExportResultCode } from "@opentelemetry/core"
import { OTLPTraceExporter as JsonExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { OTLPTraceExporter as ProtobufExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import {
  BatchSpanProcessor,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base"
import { Context, Effect, Layer, Option, Schema, Tracer } from "effect"

export type OpenTelemetryInput = {
  id: string
  serviceName: string
  serviceVersion?: string
  displayName?: string | null
  description?: string | null
  endpoint?: string
  endpointEnv?: string
}

export type OpenTelemetryFromEnvInput = Omit<OpenTelemetryInput, "endpoint"> & {
  endpointEnv?: string
}

function readEnv(name: string | undefined): string | undefined {
  if (!name) return undefined
  const value = process.env[name]
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function traceDestination(input: OpenTelemetryInput) {
  if (
    readEnv("OTEL_SDK_DISABLED")?.toLowerCase() === "true" ||
    readEnv("OTEL_TRACES_EXPORTER") === "none"
  )
    return undefined
  const explicit = input.endpoint?.trim()
  const traces =
    !explicit && input.endpointEnv === "OTEL_EXPORTER_OTLP_ENDPOINT"
      ? readEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
      : undefined
  const endpoint = explicit || traces || readEnv(input.endpointEnv)
  if (!endpoint || !URL.canParse(endpoint)) return undefined
  const url = new URL(endpoint)
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  if (!traces) {
    const path = url.pathname.replace(/\/+$/u, "")
    url.pathname = path.endsWith("/v1/traces") ? path : `${path}/v1/traces`
  }
  const protocol =
    readEnv("OTEL_EXPORTER_OTLP_TRACES_PROTOCOL") ??
    readEnv("OTEL_EXPORTER_OTLP_PROTOCOL") ??
    "http/json"
  if (protocol !== "http/json" && protocol !== "http/protobuf") return undefined
  return {
    url: url.toString(),
    Exporter: protocol === "http/protobuf" ? ProtobufExporter : JsonExporter,
  }
}

function deferredExporter(exporter: SpanExporter): SpanExporter {
  return {
    export(spans, done) {
      setImmediate(() => {
        try {
          exporter.export(spans, done)
        } catch {
          done({ code: ExportResultCode.FAILED })
        }
      })
    },
    shutdown: () => exporter.shutdown(),
  }
}

export const AgentTracer = Context.Reference<Tracer.Tracer>(
  "@outer/gate-adapters/AgentTracer",
  { defaultValue: () => Tracer.nativeTracer },
)

const positiveInteger = Schema.decodeUnknownOption(
  Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
)

function batchSetting(name: string, fallback: number) {
  return Option.getOrElse(positiveInteger(readEnv(name)), () => fallback)
}

export function openTelemetry(input: OpenTelemetryInput) {
  const destination = traceDestination(input)
  const full = readEnv("OUTER_TRACE_SCOPE") === "all"
  const sdk = destination
    ? NodeSdk.layer(() => ({
        resource: {
          serviceName: input.serviceName,
          ...(input.serviceVersion
            ? { serviceVersion: input.serviceVersion }
            : {}),
          attributes: {
            "gateway.observability.id": input.id,
            "gateway.observability.provider": "opentelemetry",
          },
        },
        shutdownTimeout: 1000,
        spanProcessor: new BatchSpanProcessor(
          deferredExporter(new destination.Exporter({ url: destination.url })),
          {
            maxQueueSize: batchSetting("OTEL_BSP_MAX_QUEUE_SIZE", 2048),
            maxExportBatchSize: batchSetting(
              "OTEL_BSP_MAX_EXPORT_BATCH_SIZE",
              512,
            ),
          },
        ),
      }))
    : Layer.empty
  const agent = Layer.effect(AgentTracer, Effect.tracer)
  const layer = Layer.merge(
    !destination
      ? Layer.empty
      : full
        ? Layer.provideMerge(agent, sdk)
        : Layer.provide(agent, sdk),
    Layer.succeed(
      Observability,
      Observability.of({
        span: (name, effect, options) =>
          full && destination
            ? Effect.withSpan(effect, name, {
                attributes: options?.attributes,
              })
            : effect,
      }),
    ),
  )

  return {
    id: `observability:${input.id}`,
    displayName: input.displayName ?? "OpenTelemetry",
    description: input.description ?? null,
    provider: "opentelemetry",
    layer,
  } satisfies GatewayObservability
}

export function openTelemetryFromEnv(input: OpenTelemetryFromEnvInput) {
  return openTelemetry({
    endpointEnv: "OTEL_EXPORTER_OTLP_ENDPOINT",
    ...input,
  })
}
