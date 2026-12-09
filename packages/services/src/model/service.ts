import type {
  ModelProtocolError,
  ModelRequest,
  ModelResponse,
  ModelTurnEvent,
} from "@outer/gate/contracts/model"
import { type Effect, Context as EffectContext, type Stream } from "effect"

export interface RuntimeModelProviderServiceApi {
  readonly complete: (
    input: ModelRequest,
  ) => Effect.Effect<ModelResponse, ModelProtocolError>
  readonly stream: (
    input: ModelRequest,
  ) => Stream.Stream<ModelTurnEvent, ModelProtocolError>
}

export class RuntimeModelProviderService extends EffectContext.Service<
  RuntimeModelProviderService,
  RuntimeModelProviderServiceApi
>()("@outer/RuntimeModelProviderService") {}
