import { Data, type Effect } from "effect"
import * as EffectContext from "effect/Context"
import type {
  ProviderCandidateEmissionResult,
  ProviderEgressRequest,
  ProviderEgressResult,
  ProviderPollRequest,
  ProviderPollResult,
  ProviderRuntimeRealizeRequest,
  ProviderSubscriptionAcknowledgement,
  ProviderSubscriptionSet,
  ProviderSurfaceHandshake,
  ProviderTriggerCandidate,
} from "./protocol.js"

export class TriggerProviderError extends Data.TaggedError(
  "TriggerProviderError",
)<{
  readonly code:
    | "authentication_failed"
    | "connection_unavailable"
    | "invalid_candidate"
    | "operation_unavailable"
    | "refused"
  readonly message: string
  readonly cause?: unknown
}> {}

export interface RuntimeTriggerProviderServiceApi {
  readonly realize: (
    input: ProviderRuntimeRealizeRequest,
  ) => Effect.Effect<ProviderSurfaceHandshake, TriggerProviderError>
  readonly configure: (
    input: ProviderSubscriptionSet,
  ) => Effect.Effect<ProviderSubscriptionAcknowledgement, TriggerProviderError>
  readonly poll: (
    input: ProviderPollRequest,
  ) => Effect.Effect<ProviderPollResult, TriggerProviderError>
  readonly emitCandidate: (
    input: ProviderTriggerCandidate,
  ) => Effect.Effect<ProviderCandidateEmissionResult, TriggerProviderError>
  readonly egress: (
    input: ProviderEgressRequest,
  ) => Effect.Effect<ProviderEgressResult, TriggerProviderError>
}

export class RuntimeTriggerProviderService extends EffectContext.Service<
  RuntimeTriggerProviderService,
  RuntimeTriggerProviderServiceApi
>()("@outer/services/RuntimeTriggerProviderService") {}
