import { type Effect, Context as EffectContext, Schema } from "effect"

const TelemetryPropertiesSchema = Schema.Record(Schema.String, Schema.Unknown)
type TelemetryProperties = Schema.Schema.Type<typeof TelemetryPropertiesSchema>

export type CaptureOperationalEventInput = {
  readonly event: string
  readonly properties?: TelemetryProperties
}

export type OuterTelemetrySpanOptions = {
  readonly attributes?: TelemetryProperties
}

export type OuterTelemetryServiceApi = {
  readonly captureOperationalEvent: (
    input: CaptureOperationalEventInput,
  ) => Effect.Effect<void, Error | Schema.SchemaError>
  readonly span: <A, E, R>(
    name: string,
    effect: Effect.Effect<A, E, R>,
    options?: OuterTelemetrySpanOptions,
  ) => Effect.Effect<A, E, R>
}

export class OuterTelemetryService extends EffectContext.Service<
  OuterTelemetryService,
  OuterTelemetryServiceApi
>()("@outer/distro/OuterTelemetryService") {}
