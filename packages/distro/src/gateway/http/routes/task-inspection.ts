import { inspectArtifact } from "#outer/inspection/artifact"
import { getBearerToken, GatewayEventBus } from "@outer/gate"
import { SqliteReadSnapshot } from "@outer/gate-adapters/sqlite"
import {
  TASK_INSPECTION_MAX_BYTES,
  TASK_INSPECTION_MAX_PAGE,
  TASK_INSPECTION_PAGE_LIMIT,
  type TaskInspectionFrame,
} from "@outer/gate/contracts/task-inspection"
import {
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
} from "@outer/gate/contracts/runtime-rpc"
import { Cause, Effect, Option, Schema, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { headersFor } from "#outer/gateway/http/responses"
import { inspectionAuthority } from "#outer/inspection/authorization"
import {
  inspectTask,
  inspectionTime,
  InspectionRefused,
  readInspectionTask,
} from "#outer/inspection/queries"
import { inspectEntry, inspectHistory } from "#outer/inspection/history"

const eventTask = Schema.Struct({ taskId: Schema.String })
const encoder = new TextEncoder()
const queryLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: TASK_INSPECTION_MAX_PAGE }),
)

function inspectionJson(
  context: GatewayRouteContext,
  value: Schema.Schema.Type<typeof Schema.Json>,
  status = 200,
) {
  const text = JSON.stringify(value)
  if (encoder.encode(text).byteLength > TASK_INSPECTION_MAX_BYTES)
    return HttpServerResponse.jsonUnsafe(
      { error: "Inspection response exceeds its byte limit." },
      { status: 413, headers: { "cache-control": "no-store" } },
    )
  return HttpServerResponse.text(text, {
    status,
    contentType: "application/json",
    headers: {
      ...headersFor(context.request, context.options),
      "cache-control": "no-store",
    },
  })
}

type TaskInspectionAction = "task" | "history" | "watch" | "entry" | "artifact"

function readQuery(context: GatewayRouteInput, action: TaskInspectionAction) {
  return Effect.gen(function* () {
    const taskId = routeParameter(context, "taskId")
    const limit = yield* Schema.decodeUnknownEffect(queryLimit)(
      Number(
        context.url.searchParams.get("limit") ?? TASK_INSPECTION_PAGE_LIMIT,
      ),
    )
    const attemptId = context.url.searchParams.get("attemptId") ?? undefined
    const cursor = context.url.searchParams.get("cursor") ?? undefined
    if (
      (cursor?.length ?? 0) > 4_096 ||
      taskId.length > 512 ||
      (attemptId?.length ?? 0) > 512
    )
      return yield* new InspectionRefused({
        code: "invalid_query",
        message: "Inspection selection exceeds its limit.",
      })
    if (action === "history" && attemptId !== undefined)
      return yield* new InspectionRefused({
        code: "invalid_query",
        message:
          "History pages cover the Task; each item includes its retained Attempt correlation.",
      })
    return {
      taskId,
      action,
      entryId:
        action === "entry" ? routeParameter(context, "entryId") : undefined,
      contentAddress:
        action === "artifact"
          ? routeParameter(context, "contentAddress")
          : undefined,
      limit,
      attemptId,
      cursor,
    }
  }).pipe(
    Effect.mapError(
      () =>
        new InspectionRefused({
          code: "invalid_query",
          message: "Invalid inspection selection.",
        }),
    ),
  )
}

function watchTaskInspection<R>(input: {
  readonly personId: string
  readonly taskId: string
  readonly attemptId?: string
  readonly principal?: "owner" | "workload"
  readonly authorize: Effect.Effect<void, InspectionRefused, R>
}) {
  return Effect.gen(function* () {
    const context = yield* Effect.context<
      R | Effect.Services<ReturnType<typeof readInspectionTask>>
    >()
    const bus = yield* GatewayEventBus
    const initial = yield* inspectTask(input)
    if (
      encoder.encode(JSON.stringify(initial)).byteLength >
      TASK_INSPECTION_MAX_BYTES - 128
    )
      return yield* new InspectionRefused({
        code: "unavailable",
        message: "Snapshot exceeds the watch frame limit.",
      })
    const coverage: TaskInspectionFrame = {
      kind: "coverage",
      observedAt: yield* inspectionTime,
      delivery: "existing_events_may_coalesce_or_drop",
      liveFields: "refresh_on_task_change_or_request",
    }
    const events = bus.subscribe({ personId: input.personId }).pipe(
      Stream.filter((event) => {
        if (
          event.type !== RUNTIME_EVENT_TASK_CHANGED &&
          event.type !== RUNTIME_EVENT_TASK_CONVERSATION_ENTRY
        )
          return false
        const task = Schema.decodeUnknownOption(eventTask)(event.properties)
        return Option.isSome(task) && task.value.taskId === input.taskId
      }),
      Stream.mapEffect(() =>
        Effect.gen(function* () {
          yield* input.authorize
          yield* readInspectionTask(input)
          const frame: TaskInspectionFrame = {
            kind: "changed",
            taskId: input.taskId,
            observedAt: yield* inspectionTime,
          }
          return frame
        }),
      ),
    )
    const first: TaskInspectionFrame = { kind: "snapshot", snapshot: initial }
    return Stream.concat(Stream.make(first, coverage), events).pipe(
      Stream.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Stream.fromEffect(Effect.interrupt)
          : Stream.fromEffect(
              inspectionTime.pipe(
                Effect.map(
                  (observedAt): TaskInspectionFrame => ({
                    kind: "gap",
                    reason: "subscription_unavailable",
                    observedAt,
                  }),
                ),
              ),
            ),
      ),
      Stream.provideService(SqliteReadSnapshot, true),
      Stream.provideContext(context),
    )
  })
}

export function taskInspectionMethodRefused(context: GatewayRouteContext) {
  return HttpServerResponse.setHeader(
    inspectionJson(
      context,
      { error: "Inspection is read-only; use GET." },
      405,
    ),
    "allow",
    "GET",
  )
}

function inspectTaskRequest(
  context: GatewayRouteInput,
  action: TaskInspectionAction,
) {
  const operation = Effect.gen(function* () {
    const token = getBearerToken(context.request.headers.authorization)
    if (!token)
      return inspectionJson(
        context,
        { error: "An inspection bearer token is required." },
        401,
      )
    const query = yield* readQuery(context, action)
    const authorizeRequest = inspectionAuthority({
      token,
      pathname: context.pathname,
      taskId: query.taskId,
      attemptId: query.attemptId,
      headers: context.request.headers,
    })
    const auth = yield* authorizeRequest
    if (auth === null)
      return inspectionJson(
        context,
        { error: "The inspection authority is invalid or expired." },
        401,
      )
    const selected = {
      taskId: query.taskId,
      personId: auth.personId,
      attemptId: query.attemptId,
      principal: auth.principal,
    }
    if (query.action === "watch") {
      const authorize = authorizeRequest.pipe(
        Effect.flatMap((current) =>
          current?.personId === auth.personId
            ? Effect.void
            : Effect.fail(
                new InspectionRefused({
                  code: "not_found",
                  message: "Observer authority ended.",
                }),
              ),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.fail(
                new InspectionRefused({
                  code: "unavailable",
                  message: "Observer authority is unavailable.",
                }),
              ),
        ),
      )
      const stream = yield* watchTaskInspection({ ...selected, authorize })
      return HttpServerResponse.stream(
        stream.pipe(
          Stream.map((frame) =>
            encoder.encode(`data: ${JSON.stringify(frame)}\n\n`),
          ),
        ),
        {
          contentType: "text/event-stream",
          headers: {
            ...headersFor(context.request, context.options),
            "cache-control": "no-store, no-transform",
            "x-accel-buffering": "no",
          },
        },
      )
    }
    if (query.action === "history")
      return inspectionJson(
        context,
        yield* inspectHistory({
          personId: auth.personId,
          taskId: query.taskId,
          cursor: query.cursor,
          limit: query.limit,
        }),
      )
    if (query.contentAddress !== undefined)
      return inspectionJson(
        context,
        yield* inspectArtifact({
          ...selected,
          contentAddress: query.contentAddress,
        }),
      )
    if (query.entryId !== undefined)
      return inspectionJson(
        context,
        yield* inspectEntry({ ...selected, entryId: query.entryId, token }),
      )
    return inspectionJson(context, yield* inspectTask(selected))
  })
  return operation.pipe(
    Effect.withTracerEnabled(false),
    Effect.provideService(SqliteReadSnapshot, true),
    Effect.catchTag("InspectionRefused", (error) =>
      Effect.succeed(
        inspectionJson(
          context,
          { error: error.message },
          error.code === "not_found"
            ? 404
            : error.code === "invalid_query"
              ? 400
              : 503,
        ),
      ),
    ),
  )
}

export const taskInspectionOperations = {
  "task.inspection.get": (input) => inspectTaskRequest(input, "task"),
  "task.inspection.history": (input) => inspectTaskRequest(input, "history"),
  "task.inspection.watch": (input) => inspectTaskRequest(input, "watch"),
  "task.inspection.entry": (input) => inspectTaskRequest(input, "entry"),
  "task.inspection.artifact": (input) => inspectTaskRequest(input, "artifact"),
} satisfies GatewayOperationHandlers
