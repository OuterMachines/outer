import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import {
  type McpEventOccurrence,
  type McpEventsProblem,
  type McpEventsServer,
  type McpEventsStreamFrame,
  pollMcpEvents,
  streamMcpEvents,
} from "#outer/mcp/events-client"
import {
  EventSourceProblem,
  EventSources,
  type SourceFrame,
  type SourceOccurrence,
  type SubscribedSource,
} from "#outer/task/triggers/event-source"
import {
  TASK_MCP_EVENT_SOURCE,
  type TaskTrigger,
} from "@outer/gate/contracts/task-trigger"
import { Effect, Option, Ref, Schema, Stream, type Types } from "effect"

function sourceProblem(problem: McpEventsProblem) {
  switch (problem.kind) {
    case "forbidden":
      return new EventSourceProblem({
        kind: "stopped",
        message: `The MCP server refused the subscription: ${problem.message}`,
      })
    case "not_found":
      return new EventSourceProblem({
        kind: "stopped",
        message: `The MCP server no longer offers this event: ${problem.message}`,
      })
    case "invalid":
    case "unsupported":
    case "not_modern":
      return new EventSourceProblem({
        kind: "stopped",
        message: `The MCP server cannot serve this subscription: ${problem.message}`,
      })
    case "rate_limited":
      return new EventSourceProblem({
        kind: "rate_limited",
        message: `The MCP server limits how often it is asked: ${problem.message}`,
        retryAfterMs: problem.retryAfterMs,
      })
    case "unauthorized":
      return new EventSourceProblem({
        kind: "needs_sign_in",
        message:
          "The MCP server's account needs to sign in again before its events arrive.",
      })
    case "unavailable":
      return new EventSourceProblem({
        kind: "unavailable",
        message: problem.message,
      })
  }
  return problem.kind satisfies never
}

function occurrenceOf(occurrence: McpEventOccurrence): SourceOccurrence {
  return {
    eventId: occurrence.eventId,
    timestamp: occurrence.timestamp,
    data: occurrence.data,
    cursor: occurrence.cursor ?? null,
  }
}

function frameOf(
  frame: McpEventsStreamFrame,
): Effect.Effect<SourceFrame, EventSourceProblem> {
  switch (frame.kind) {
    case "active":
    case "heartbeat":
    case "error":
      return Effect.succeed(frame)
    case "event":
      return Effect.succeed({
        kind: "event",
        occurrence: occurrenceOf(frame.occurrence),
      })
    case "terminated":
      return Effect.fail(sourceProblem(frame.problem))
  }
  return frame satisfies never
}

const McpEventPayloadSchema = Schema.Struct({
  server: Schema.String,
  event: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Json),
  eventId: Schema.String,
  timestamp: Schema.String,
  data: Schema.Json,
  cursor: Schema.optional(Schema.String),
  gap: Schema.optional(Schema.Boolean),
})
type McpEventPayload = typeof McpEventPayloadSchema.Type

function needsSignIn(problem: EventSourceProblem) {
  return problem.kind === "needs_sign_in"
}

type StreamInput = Parameters<NonNullable<SubscribedSource["stream"]>>[0]

const stopped = (message: string) =>
  Effect.fail(new EventSourceProblem({ kind: "stopped", message }))

const passing = (message: string) =>
  Effect.fail(new EventSourceProblem({ kind: "unavailable", message }))

function subscribesToMcp(trigger: TaskTrigger) {
  return (
    trigger.source.kind === "source" &&
    trigger.source.bundle === TASK_MCP_EVENT_SOURCE.bundle &&
    trigger.source.event === TASK_MCP_EVENT_SOURCE.event &&
    trigger.source.mcp !== undefined
  )
}

export const mcpEventSources = Effect.gen(function* () {
  const runtime = yield* Effect.serviceOption(OuterMcpRuntime)
  return EventSources.of({
    subscribes: subscribesToMcp,
    resolve: ({ task, trigger }) =>
      Effect.gen(function* () {
        const source = trigger.source
        if (source.kind !== "source" || source.mcp === undefined)
          return yield* stopped("The trigger names no MCP event.")
        const mcp = source.mcp
        if (Option.isNone(runtime))
          return yield* Effect.fail(
            new EventSourceProblem({
              kind: "unavailable",
              message: "This computer has no MCP runtime.",
            }),
          )
        const scope = {
          personId: task.identity.personId,
          spaceId: task.spaceRef.spaceId,
          serverId: mcp.server,
        }
        const learned = yield* runtime.value.eventTypes(scope)
        if (learned === undefined)
          return yield* passing(
            `${mcp.server} is not one of this Space's remote MCP servers on this computer now.`,
          )
        const event = learned.events.find(
          (candidate) => candidate.name === mcp.event,
        )
        if (event === undefined)
          return yield* passing(
            `${mcp.server} has not listed the event ${mcp.event} on this computer yet.`,
          )
        const server = yield* runtime.value.eventServer(scope)
        if (server === undefined)
          return yield* passing(
            `${mcp.server} is not reachable as a remote MCP server from this computer now.`,
          )
        const held = yield* Ref.make(server)
        const signedInAgain = (problem: EventSourceProblem) =>
          runtime.value
            .refreshedEventServer(scope)
            .pipe(
              Effect.flatMap((refreshed) =>
                refreshed === undefined
                  ? Effect.fail(problem)
                  : Ref.set(held, refreshed).pipe(Effect.as(refreshed)),
              ),
            )
        const pollWith = (
          current: McpEventsServer,
          input: Parameters<SubscribedSource["poll"]>[0],
        ) =>
          pollMcpEvents({
            server: current,
            event,
            arguments: mcp.arguments,
            cursor: input.cursor,
            maxAgeMs: input.maxAgeMs,
          }).pipe(
            Effect.map((polled) => ({
              events: polled.events.map(occurrenceOf),
              cursor: polled.cursor ?? null,
              truncated: polled.truncated === true,
              hasMore: polled.hasMore === true,
              nextPollMs: polled.nextPollMs ?? null,
            })),
            Effect.mapError(sourceProblem),
          )
        const streamWith = (current: McpEventsServer, input: StreamInput) =>
          streamMcpEvents({
            server: current,
            event,
            arguments: mcp.arguments,
            cursor: input.cursor,
            maxAgeMs: input.maxAgeMs,
            heartbeatMs: input.heartbeatMs,
          }).pipe(Stream.mapError(sourceProblem), Stream.mapEffect(frameOf))
        const subscribed: SubscribedSource = {
          bundle: TASK_MCP_EVENT_SOURCE.bundle,
          event: TASK_MCP_EVENT_SOURCE.event,
          poll: (input) =>
            Ref.get(held).pipe(
              Effect.flatMap((current) => pollWith(current, input)),
              Effect.catchIf(needsSignIn, (problem) =>
                signedInAgain(problem).pipe(
                  Effect.flatMap((refreshed) => pollWith(refreshed, input)),
                ),
              ),
            ),
          stream: event.delivery.includes("push")
            ? (input) =>
                Stream.unwrap(
                  Ref.get(held).pipe(
                    Effect.map((current) => streamWith(current, input)),
                  ),
                ).pipe(
                  Stream.catchIf(needsSignIn, (problem) =>
                    Stream.unwrap(
                      signedInAgain(problem).pipe(
                        Effect.map((refreshed) => streamWith(refreshed, input)),
                      ),
                    ),
                  ),
                )
            : undefined,
          payloadOf: ({ occurrence, cursor, gap }) => {
            const payload: Types.Mutable<McpEventPayload> = {
              server: mcp.server,
              event: mcp.event,
              arguments: mcp.arguments,
              eventId: occurrence.eventId,
              timestamp: occurrence.timestamp,
              data: occurrence.data,
            }
            if (cursor !== null) payload.cursor = cursor
            if (gap) payload.gap = true
            return payload
          },
        }
        return subscribed
      }),
  })
})
