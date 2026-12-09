import { type Effect, Context as EffectContext, type Stream } from "effect"

import type {
  InteractionEvent,
  InteractionReply,
  InteractionReplyInput,
  InteractionRequest,
  InteractionRequestInput,
} from "./types.js"

export interface InteractionServiceApi {
  readonly request: (
    input: InteractionRequestInput,
  ) => Effect.Effect<InteractionReply, Error>
  readonly list: (input?: {
    personId?: string
  }) => Effect.Effect<InteractionRequest[]>
  readonly reply: (
    input: InteractionReplyInput,
  ) => Effect.Effect<boolean, Error>
  readonly events: Stream.Stream<InteractionEvent>
}

export class InteractionService extends EffectContext.Service<
  InteractionService,
  InteractionServiceApi
>()("@outer/InteractionService") {}
