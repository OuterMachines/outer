import { Effect } from "effect"
import {
  serveScriptedModel as serveFlauxde,
  type RequestTags,
  type ScriptedModelArrival as FlauxdeArrival,
  type ScriptedModelOptions,
  type ScriptedModelRequest as FlauxdeRequest,
  type ScriptedModelServer as FlauxdeServer,
} from "@outermachines/flauxde/server"

export * from "@outermachines/flauxde/server"

export const SCRIPTED_GATEWAY_HEADER = "x-outer-environment-gateway"
export const SCRIPTED_TASK_HEADER = "x-outer-environment-task"

type OuterTags = {
  readonly gateway: string | null
  readonly taskId: string | null
}

type Tagged<A> = A & OuterTags

export type ScriptedModelRequest = Tagged<FlauxdeRequest>
export type ScriptedModelArrival = Tagged<FlauxdeArrival>

export type ScriptedModelServer = Omit<
  FlauxdeServer,
  "requests" | "arrivals" | "pending" | "unanswered"
> & {
  readonly requests: Effect.Effect<ReadonlyArray<ScriptedModelRequest>>
  readonly arrivals: Effect.Effect<ReadonlyArray<ScriptedModelArrival>>
  readonly pending: Effect.Effect<
    ReadonlyArray<Tagged<Effect.Success<FlauxdeServer["pending"]>[number]>>
  >
  readonly unanswered: Effect.Effect<
    ReadonlyArray<Tagged<Effect.Success<FlauxdeServer["unanswered"]>[number]>>
  >
}

function tagged<A extends { readonly tags: RequestTags }>(
  records: ReadonlyArray<A>,
): ReadonlyArray<Tagged<A>> {
  return records.map((record) => ({
    ...record,
    gateway: record.tags["gateway"] ?? null,
    taskId: record.tags["taskId"] ?? null,
  }))
}

export function serveScriptedModel(
  options: Omit<ScriptedModelOptions, "tagHeaders">,
) {
  return serveFlauxde({
    ...options,
    tagHeaders: {
      gateway: SCRIPTED_GATEWAY_HEADER,
      taskId: SCRIPTED_TASK_HEADER,
    },
  }).pipe(
    Effect.map(
      (server): ScriptedModelServer => ({
        ...server,
        requests: Effect.map(server.requests, tagged),
        arrivals: Effect.map(server.arrivals, tagged),
        pending: Effect.map(server.pending, tagged),
        unanswered: Effect.map(server.unanswered, tagged),
      }),
    ),
  )
}
