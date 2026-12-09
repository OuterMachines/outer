import type {
  ComposerProviderQueryInput,
  ComposerProviderQueryResult,
} from "@outer/gate/contracts/composer"
import { type Effect, Schema } from "effect"
import * as EffectContext from "effect/Context"

export class ComposerProviderError extends Schema.TaggedError<ComposerProviderError>()(
  "ComposerProviderError",
  {
    code: Schema.Trim.check(Schema.isMinLength(1)),
    message: Schema.Trim.check(Schema.isMinLength(1)),
    retryable: Schema.Boolean,
  },
) {}

export type RuntimeComposerProviderServiceApi = {
  readonly query: (
    input: ComposerProviderQueryInput,
  ) => Effect.Effect<ComposerProviderQueryResult, ComposerProviderError>
}

export class RuntimeComposerProviderService extends EffectContext.Service<
  RuntimeComposerProviderService,
  RuntimeComposerProviderServiceApi
>()("@outer/services/RuntimeComposerProviderService") {}
