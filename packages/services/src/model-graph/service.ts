import { type Effect, Context as EffectContext } from "effect"

import type {
  ModelGraphProviderDescriptor,
  ModelGraphSnapshot,
} from "./types.js"

export interface RuntimeModelGraphProviderServiceApi {
  readonly describe: () => Effect.Effect<ModelGraphProviderDescriptor>
  readonly snapshot: () => Effect.Effect<ModelGraphSnapshot>
}

export class RuntimeModelGraphProviderService extends EffectContext.Service<
  RuntimeModelGraphProviderService,
  RuntimeModelGraphProviderServiceApi
>()("@outer/RuntimeModelGraphProviderService") {}
