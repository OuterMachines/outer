import type { TaskView } from "@outer/gate/contracts/task"
import type { TaskTrigger } from "@outer/gate/contracts/task-trigger"
import { Context, Data, type Effect, type Schema, type Stream } from "effect"

export type SourceOccurrence = {
  readonly eventId: string
  readonly timestamp: string
  readonly data: Schema.Json
  readonly cursor: string | null
}

export type SourcePoll = {
  readonly events: ReadonlyArray<SourceOccurrence>
  readonly cursor: string | null
  readonly truncated: boolean
  readonly hasMore: boolean
  readonly nextPollMs: number | null
}

export type SourceFrame =
  | {
      readonly kind: "active"
      readonly cursor: string | null
      readonly truncated: boolean
      readonly heartbeatMs: number | null
    }
  | { readonly kind: "event"; readonly occurrence: SourceOccurrence }
  | { readonly kind: "heartbeat"; readonly cursor: string | null }
  | { readonly kind: "error"; readonly message: string }

export class EventSourceProblem extends Data.TaggedError("EventSourceProblem")<{
  readonly kind: "stopped" | "rate_limited" | "needs_sign_in" | "unavailable"
  readonly message: string
  readonly retryAfterMs?: number | undefined
}> {}

export type SubscribedSource = {
  readonly bundle: string
  readonly event: string
  readonly poll: (input: {
    readonly cursor: string | null
    readonly maxAgeMs: number
  }) => Effect.Effect<SourcePoll, EventSourceProblem>
  readonly stream?:
    | ((input: {
        readonly cursor: string | null
        readonly maxAgeMs: number
        readonly heartbeatMs: number
      }) => Stream.Stream<SourceFrame, EventSourceProblem>)
    | undefined
  readonly payloadOf: (input: {
    readonly occurrence: SourceOccurrence
    readonly cursor: string | null
    readonly gap: boolean
  }) => Schema.Json
}

export class EventSources extends Context.Service<
  EventSources,
  {
    readonly subscribes: (trigger: TaskTrigger) => boolean
    readonly resolve: (input: {
      readonly task: TaskView
      readonly trigger: TaskTrigger
    }) => Effect.Effect<SubscribedSource, EventSourceProblem>
  }
>()("@outer/distro/EventSources") {}
