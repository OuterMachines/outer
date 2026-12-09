import type { Effect } from "effect"
import * as EffectContext from "effect/Context"
import type {
  TelemetrySinkFlushInput,
  TelemetrySinkRecordInput,
} from "./types.js"

export type RuntimeTelemetrySinkServiceApi = {
  readonly record: (
    input: TelemetrySinkRecordInput,
  ) => Effect.Effect<void, Error>
  readonly flush: (
    input?: TelemetrySinkFlushInput,
  ) => Effect.Effect<void, Error>
}

export class RuntimeTelemetrySinkService extends EffectContext.Service<
  RuntimeTelemetrySinkService,
  RuntimeTelemetrySinkServiceApi
>()("@outer/services/RuntimeTelemetrySinkService") {}
