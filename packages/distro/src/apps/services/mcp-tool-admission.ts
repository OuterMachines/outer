import { watchTableWrites } from "#outer/database/table-writes"
import { Cause, Effect, Option, Schema } from "effect"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { sourceProviderCapabilities } from "#outer/plugins/runtime-source-schema"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { grantIsLive } from "#outer/execution-core/record"
import type { McpCaller } from "#outer/apps/mcp-caller"
import { TaskPromptToolCatalogService } from "#outer/task/ingress/prompt-tool-catalog"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskToolsAllow } from "#outer/spaces/callable-admission"

const ReusableReviewServerSchema = Schema.Struct({
  serverId: Schema.Trim.check(Schema.isMinLength(1)),
  review: Schema.Literals(["reuse", "computer_use"]),
})

const decodeReusableReviewServer = Schema.decodeUnknownOption(
  ReusableReviewServerSchema,
)

export function mcpReviewIsReused(input: {
  readonly personId: string
  readonly serverId: string
}) {
  return listActiveGatewayPluginRuntimeSourcesForUser(input.personId).pipe(
    Effect.map((sources) =>
      sources.some((source) =>
        sourceProviderCapabilities(source, "managed_mcp_server").some(
          (capability) =>
            Option.exists(
              decodeReusableReviewServer(capability),
              (server) =>
                server.serverId.toLowerCase() === input.serverId.toLowerCase(),
            ),
        ),
      ),
    ),
    Effect.orElseSucceed(() => false),
  )
}

export function requireAdmittedMcpTool(input: {
  readonly caller: McpCaller | undefined
  readonly serverId: string
  readonly toolName: string
}) {
  return Effect.gen(function* () {
    const caller = input.caller
    if (caller === undefined)
      return yield* Effect.fail(
        new Error("MCP tool calls require the calling Attempt."),
      )
    const catalog = yield* Effect.serviceOption(TaskPromptToolCatalogService)
    if (Option.isNone(catalog))
      return yield* Effect.fail(
        new Error("MCP tool calls need the Space's tool catalog."),
      )
    const listed = yield* catalog.value.listForTaskPrompt({
      taskId: caller.taskId,
      personId: caller.personId,
      spaceId: caller.spaceId,
    })
    const callable = listed.publishedCallables.find((candidate) => {
      const publisher = candidate.provenance.publisher
      return (
        publisher.kind === "dynamic_source" &&
        publisher.sourceId === input.serverId &&
        candidate.name === input.toolName &&
        caller.tools.includes(candidate.address)
      )
    })
    if (callable === undefined)
      return yield* Effect.fail(
        new Error(
          `The MCP tool ${input.serverId}.${input.toolName} is not in this Task's admitted tools.`,
        ),
      )
    return { callable }
  })
}

export function attemptPlannedWithoutMcpServer(input: {
  readonly caller: McpCaller
  readonly serverId: string
}) {
  return Effect.gen(function* () {
    const catalog = yield* Effect.serviceOption(TaskPromptToolCatalogService)
    const tasks = yield* Effect.serviceOption(TaskQueryService)
    if (Option.isNone(catalog) || Option.isNone(tasks)) return false
    const task = yield* tasks.value.getTask(input.caller.taskId)
    if (Option.isNone(task)) return false
    const listed = yield* catalog.value.listForTaskPrompt({
      taskId: input.caller.taskId,
      personId: input.caller.personId,
      spaceId: input.caller.spaceId,
    })
    const served = listed.publishedCallables.filter((candidate) => {
      const publisher = candidate.provenance.publisher
      return (
        publisher.kind === "dynamic_source" &&
        publisher.sourceKind === "mcp_server" &&
        publisher.sourceId === input.serverId
      )
    })
    return (
      served.some((callable) =>
        taskToolsAllow(task.value.tools, callable.address),
      ) &&
      !served.some((callable) => input.caller.tools.includes(callable.address))
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "The Task's tool catalog could not be read after an MCP server listed its tools, so its Attempt starts again only if the tools changed.",
            { serverId: input.serverId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(false)),
    ),
  )
}

type WatchedAttempt = {
  readonly attemptId: string
  readonly ended: Effect.Effect<boolean, unknown>
  readonly database: SqliteGatewayDatabaseService
}

const ATTEMPT_END_TABLES = [
  "outer_execution_attempts",
  "outer_execution_grants",
]
const ATTEMPT_END_RECHECK_MILLIS = 30_000

export function watchedByGrant(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const watched: WatchedAttempt = {
      attemptId,
      ended: grantIsLive(attemptId).pipe(
        Effect.map((live) => !live),
        Effect.provideService(SqliteGatewayDatabase, database),
      ),
      database,
    }
    return watched
  })
}

function attemptEnded(watched: WatchedAttempt) {
  return watched.ended.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "The Attempt's grant could not be read while a tool call ran; the call keeps running and the next read decides.",
            { attemptId: watched.attemptId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(false)),
    ),
  )
}

export function untilAttemptEnds<A, E, R>(
  watched: WatchedAttempt | undefined,
  call: Effect.Effect<A, E, R>,
) {
  if (watched === undefined) return call
  const ended = Effect.scoped(
    Effect.gen(function* () {
      const writes = yield* watchTableWrites(
        watched.database,
        ATTEMPT_END_TABLES,
      )
      while (!(yield* attemptEnded(watched)))
        yield* writes.wait(ATTEMPT_END_RECHECK_MILLIS)
    }),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        new Error(
          "The Attempt ended while this tool call ran, so the call was stopped.",
        ),
      ),
    ),
  )
  return call.pipe(Effect.raceFirst(ended))
}
