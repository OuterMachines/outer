import { type Effect, Context as EffectContext } from "effect"

import type {
  McpElicitationReply,
  McpElicitationReplyInput,
  McpElicitationRequest,
  McpElicitationRequestInput,
} from "./types.js"

export interface McpElicitationHostServiceApi {
  readonly request: (
    input: McpElicitationRequestInput,
  ) => Effect.Effect<McpElicitationReply, Error>
  readonly list: (input?: {
    personId?: string
  }) => Effect.Effect<McpElicitationRequest[]>
  readonly reply: (
    input: McpElicitationReplyInput,
  ) => Effect.Effect<boolean, Error>
}

export class McpElicitationHostService extends EffectContext.Service<
  McpElicitationHostService,
  McpElicitationHostServiceApi
>()("@outer/McpElicitationHostService") {}
