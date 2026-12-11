import {
  type GatewayObservability,
  type GatewayObservabilitySpanOptions,
  Observability,
} from "@outer/gate"
import * as NodeSdk from "@effect/opentelemetry/NodeSdk"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base"
import { Effect, Layer } from "effect"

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

function normalizeOtlpTraceEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim()
  if (URL.canParse(trimmed)) {
    const parsed = new URL(trimmed)
    const stripped = parsed.pathname.replace(/\/+$/u, "")
    parsed.pathname = stripped.endsWith("/v1/traces")
      ? stripped
      : `${stripped}/v1/traces`
    return parsed.toString()
  }
  const stripped = trimmed.replace(/\/+$/u, "")
  if (stripped.endsWith("/v1/traces")) return stripped
  return `${stripped}/v1/traces`
}

export function openTelemetry(input: OpenTelemetryInput) {
  const explicit = input.endpoint?.trim()
  const endpoint =
    explicit && explicit.length > 0 ? explicit : readEnv(input.endpointEnv)
  const layer = endpoint
    ? Layer.mergeAll(
        NodeSdk.layer(() => ({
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
          spanProcessor: new BatchSpanProcessor(
            new OTLPTraceExporter({
              url: normalizeOtlpTraceEndpoint(endpoint),
            }),
          ),
        })),
        Layer.succeed(
          Observability,
          Observability.of({
            span: <A, E, R>(
              name: string,
              effect: Effect.Effect<A, E, R>,
              options?: GatewayObservabilitySpanOptions,
            ) => {
              // SAFETY: This Observability layer installs the Tracer service
              // consumed by withSpan, so it does not escape as a caller
              // requirement through the GatewayObservability contract.
              return Effect.withSpan(effect, name, {
                attributes: options?.attributes,
              }) as Effect.Effect<A, E, R>
            },
          }),
        ),
      )
    : Layer.succeed(
        Observability,
        Observability.of({
          span: (_name, effect) => effect,
        }),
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
