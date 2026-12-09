import { Effect, Option, Schema } from "effect"
import { AppIngressLiveAdmissionService } from "#outer/runtime/services/app-ingress-live-admission"
import { AUTHENTICATED_APP_INGRESS_FRAME_SCHEMA_VERSION } from "#outer/runtime/services/app-ingress-plane-adapter"

export function submitAuthenticatedAppIngress(input: {
  readonly connectionRef: string
  readonly appId: string | null
  readonly eventType: string
  readonly content: unknown
  readonly externalEventId?: string | null
  readonly occurredAt?: string
  readonly providerProofRef?: string
  readonly workerRef: string
}) {
  return Effect.gen(function* () {
    const liveIngress = yield* AppIngressLiveAdmissionService
    const occurredAt = input.occurredAt ?? new Date().toISOString()
    const externalEventId =
      input.externalEventId?.trim() || `app-event:${crypto.randomUUID()}`
    const result = yield* liveIngress.submit({
      frame: {
        schemaVersion: AUTHENTICATED_APP_INGRESS_FRAME_SCHEMA_VERSION,
        authenticated: true,
        connectionRef: input.connectionRef,
        appId: input.appId,
        eventType: input.eventType,
        identity: { externalEventId },
        occurredAt,
        payload: {
          kind: "inline_json",
          value: yield* decodeJsonValue(input.content),
        },
        ...(input.providerProofRef
          ? { providerProofRef: input.providerProofRef }
          : {}),
      },
      workerRef: input.workerRef,
      leaseDurationMs: 30_000,
    })
    return { externalEventId, result }
  })
}

function decodeJsonValue(
  value: unknown,
): Effect.Effect<Schema.Schema.Type<typeof Schema.MutableJson>, Error> {
  return Effect.try({
    try: () => {
      const stringValue = Schema.decodeUnknownOption(Schema.String)(value)
      const candidate = Option.isSome(stringValue)
        ? (() => {
            try {
              return Schema.decodeUnknownSync(Schema.MutableJson)(
                JSON.parse(stringValue.value),
              )
            } catch {
              return stringValue.value
            }
          })()
        : value
      const encoded = JSON.stringify(candidate)
      if (encoded === undefined) throw new Error("App ingress is not JSON.")
      return Schema.decodeUnknownSync(Schema.MutableJson)(JSON.parse(encoded))
    },
    catch: (cause) =>
      cause instanceof Error
        ? cause
        : new Error("App ingress is not JSON.", { cause }),
  })
}
