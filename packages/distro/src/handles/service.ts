import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  handleFileView,
  activeFiles,
  observedPaths,
} from "#outer/handles/file-access"
import { makeHandleNotices } from "#outer/handles/notices"
import { routeGatewayHandles } from "#outer/handles/routing"
import { managedToolExecution } from "#outer/apps/services/managed-tool-execution"
import { sourceAppliesInSpace } from "#outer/plugins/plugin-scope"
import { gatewayHandleDigest } from "#outer/handles/child-attachments"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  withoutSqliteTransaction,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { taskHasJobs } from "#outer/execution-host/declared-job-store"
import {
  CLASSIFIER_MCP_METHOD,
  McpClassifyRequestSchema,
} from "@outer/gate/contracts/classifier"
import {
  HANDLE_ACTIVITY_MCP_METHOD,
  HANDLE_FILES_MCP_METHOD,
  HandleFilesAskSchema,
  type HandleAttachedAsk,
  HANDLE_ATTACHED_MCP_METHOD,
  HANDLE_CLOSED_MCP_METHOD,
  HANDLE_CONTEXT_MCP_METHOD,
  HANDLE_DETACHED_MCP_METHOD,
  HANDLE_META,
  HANDLE_NOTIFY_CLEAR_MCP_METHOD,
  HANDLE_NOTIFY_MCP_METHOD,
  HandleContextAnswerSchema,
  type HandleDeclaration,
  HandleDeclarationSchema,
  type HandleDetachedReason,
  type HandleMeta,
  HandleMetaSchema,
  HandleNotifyAskSchema,
  HandleNotifyClearAskSchema,
  type HandleNotifyMode,
  OUTER_JOB_HANDLE_SERVER_ID,
  OUTER_PORT_HANDLE_SERVER_ID,
  type ResolvedHandleDefaults,
  resolveHandleDefaults,
  type TaskHandlesOverride,
  type TaskHandleSummary,
} from "@outer/gate/contracts/handles"
import { ManagedMcpServerTargetSchema } from "@outer/gate/contracts/mcp"
import {
  PLUGIN_COMMAND_MCP_METHOD,
  PluginCommandAnswerSchema,
} from "@outer/gate/contracts/place-server"
import {
  PLUGIN_DATA_MCP_METHOD,
  PluginDataRequestSchema,
} from "@outer/gate/contracts/plugin-data"
import type { TaskView } from "@outer/gate/contracts/task"
import { HostExecServers, hostPlaceTarget } from "@outer/services/host-process"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Result,
  Schema,
  Scope,
  type Types,
} from "effect"
import { LOCAL_LEXICAL_CLASSIFIER_ID } from "#outer/apps/services/classifier-selection"
import { scoreCandidatesLexically } from "#outer/apps/services/classifier-service"
import {
  openPlaceToolServer,
  type PlaceToolServerClient,
} from "#outer/execution-host/place-tool-servers"
import {
  type AttachedHandleRow,
  attachmentOfTask,
  blockingHandlesOfTask,
  type ClosedHandleOutcome,
  closeHandleIfNoHolders,
  closeHandleRecord,
  closeHandlesOfPluginInSpace,
  detachHandleAttachment,
  findHandlesByIdInSpace,
  getHandle,
  type HandleRow,
  inheritableHandlesOfTask,
  liveAttachmentsOfHandle,
  liveGatewayHandlesOfTask,
  liveHandlesOfTask,
  touchHandleAttachment,
  upsertHandle,
  upsertHandleAttachment,
} from "#outer/handles/store"
import {
  hasSecretRefs,
  resolvedPluginSettings,
} from "#outer/plugins/plugin-secret-settings"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { placeMcpServerOf } from "#outer/spaces/services/managed-mcp-servers"
import { TaskQueryService } from "#outer/task/queries/service"

const CONTEXT_TIMEOUT = Duration.millis(2_500)
const LIFECYCLE_TIMEOUT = Duration.seconds(10)
const CALL_TIMEOUT = Duration.seconds(60)

const GatewayHandleCapabilitySchema = Schema.Struct({
  serverId: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  runs: Schema.optional(Schema.Literal("gateway")),
  targets: Schema.optional(Schema.Array(ManagedMcpServerTargetSchema)),
  tools: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.NonEmptyString })),
  ),
  handles: Schema.optional(HandleDeclarationSchema),
  commands: Schema.optional(
    Schema.Array(
      Schema.Struct({
        command: Schema.NonEmptyString,
        list: Schema.optional(Schema.String),
      }),
    ),
  ),
})

const McpToolCallResultSchema = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
      data: Schema.optional(Schema.String),
      mimeType: Schema.optional(Schema.String),
    }),
  ),
  structuredContent: Schema.optional(Schema.JsonObject),
  isError: Schema.optional(Schema.Boolean),
  _meta: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})

const decodeToolCallResult = Schema.decodeUnknownOption(McpToolCallResultSchema)
const decodeHandleMeta = Schema.decodeUnknownOption(HandleMetaSchema)
const decodeContextAnswer = Schema.decodeUnknownOption(
  HandleContextAnswerSchema,
)
const decodeNotifyAsk = Schema.decodeUnknownOption(HandleNotifyAskSchema)
const decodeNotifyClearAsk = Schema.decodeUnknownOption(
  HandleNotifyClearAskSchema,
)
const decodeCommandAnswer = Schema.decodeUnknownOption(
  PluginCommandAnswerSchema,
)
const decodePluginDataAsk = Schema.decodeUnknownOption(PluginDataRequestSchema)

type GatewayHandleOffer = {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly pluginId: string
  readonly serverId: string
  readonly name: string
  readonly targets: ReadonlyArray<
    Schema.Schema.Type<typeof ManagedMcpServerTargetSchema>
  >
  readonly handles: HandleDeclaration
  readonly tools: ReadonlyArray<string>
  readonly resolved: ResolvedHandleDefaults
  readonly commands: ReadonlyArray<{
    readonly command: string
    readonly list: string | undefined
  }>
}

type RunningGatewayHandleServer = {
  readonly key: string
  readonly identity: string
  readonly personId: string
  readonly spaceId: string
  readonly pluginId: string
  readonly serverId: string
  readonly handles: ResolvedHandleDefaults
  readonly client: PlaceToolServerClient
  readonly scope: Scope.Closeable
}

type StartingGatewayHandleServer = {
  readonly key: string
  readonly personId: string
  readonly spaceId: string
  readonly pluginId: string
  readonly deferred: Deferred.Deferred<RunningGatewayHandleServer, Error>
  readonly fiber: Fiber.Fiber<void>
  waiters: number
}

export type HandleTurnDelivery = (input: {
  readonly taskId: string
  readonly serverId: string
  readonly handleId: string
  readonly mode: Exclude<HandleNotifyMode, "trailer">
  readonly key: string
  readonly text: string
}) => Effect.Effect<boolean>

export type GatewayHandleToolCallResult = {
  readonly structuredContent?: Schema.JsonObject
  readonly content: ReadonlyArray<{
    readonly type: string
    readonly text?: string | undefined
    readonly data?: string | undefined
    readonly mimeType?: string | undefined
  }>
  readonly isError: boolean
}

export type GatewayHandleCommandResult = {
  readonly handled: boolean
  readonly exitCode: number
  readonly output: string
}

export type HandleHostRequests = {
  readonly classify: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly authorizedHandleId: string
    readonly params: Schema.Json | undefined
  }) => Effect.Effect<Schema.Json, Error>
  readonly pluginData: (
    input: {
      readonly pluginId: string
      readonly callId: string
      readonly params: Schema.Json | undefined
    } & (
      | { readonly taskId: string }
      | { readonly spaceId: string; readonly personId: string }
    ),
  ) => Effect.Effect<Schema.Json, Error>
}

export type GatewayHandleCommandInfo = {
  readonly pluginId: string
  readonly serverId: string
  readonly list: string | undefined
}

export type HandleAccessTask = Pick<
  TaskView,
  "taskId" | "identity" | "lineage" | "tools" | "replyOnly"
>

type ChildHandleSelection = {
  readonly parentTaskId: string
  readonly identity: TaskView["identity"]
  readonly override: TaskHandlesOverride | undefined
}

export interface HandleServiceApi {
  readonly setTurnDelivery: (deliver: HandleTurnDelivery) => Effect.Effect<void>
  readonly setTaskRelease: (
    release: (taskId: string) => Effect.Effect<void>,
  ) => Effect.Effect<void>
  readonly setHostRequests: (
    handlers: HandleHostRequests,
  ) => Effect.Effect<void>
  readonly releaseUnblockedTasks: (
    taskIds: ReadonlyArray<string>,
  ) => Effect.Effect<void>
  readonly gatewayCommandInfo: (input: {
    readonly personId: string
    readonly command: string
  }) => Effect.Effect<Option.Option<GatewayHandleCommandInfo>>
  readonly registerBuiltInPort: (input: {
    readonly taskId: string
    readonly spaceId: string
    readonly personId: string
    readonly placeKey: string
    readonly vm?: string | undefined
    readonly port: number
    readonly web: boolean
    readonly hostPort?: number | null | undefined
  }) => Effect.Effect<void>
  readonly closeBuiltInPort: (input: {
    readonly taskId: string
    readonly placeKey: string
    readonly port: number
    readonly reason: string
  }) => Effect.Effect<void>
  readonly registerBuiltInJob: (input: {
    readonly taskId: string
    readonly spaceId: string
    readonly personId: string
    readonly placeKey: string
    readonly vm?: string | undefined
    readonly jobId: string
    readonly command: string
  }) => Effect.Effect<void>
  readonly closeBuiltInJob: (input: {
    readonly taskId: string
    readonly placeKey: string
    readonly jobId: string
    readonly reason: string
  }) => Effect.Effect<void>
  readonly listTaskHandles: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<TaskHandleSummary>>
  readonly blockingHandles: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<AttachedHandleRow>>
  readonly validateCreateNodeHandles: (input: {
    readonly creator: HandleAccessTask
    readonly nodeKey: string
    readonly override: TaskHandlesOverride | undefined
    readonly restricted: boolean
  }) => Effect.Effect<string | undefined>
  readonly gatewayHome: (
    taskId: string,
  ) => Effect.Effect<string | undefined, Error>
  readonly childGatewayHandleDigest: (
    input: ChildHandleSelection,
  ) => Effect.Effect<string | null, Error>
  readonly inheritHandlesForTask: (input: {
    readonly parentTaskId: string
    readonly childTask: TaskView
    readonly override: TaskHandlesOverride | undefined
    readonly expectedGatewayDigest?: string | null
  }) => Effect.Effect<void, Error>
  readonly callGatewayHandleTool: (input: {
    readonly explicitHandle?: boolean
    readonly personId: string
    readonly spaceId: string
    readonly taskId: string
    readonly attemptId: string
    readonly serverId: string
    readonly toolName: string
    readonly args: Readonly<Record<string, Schema.Json>>
    readonly toolCallId?: string | undefined
  }) => Effect.Effect<Option.Option<GatewayHandleToolCallResult>, Error>
  readonly runGatewayHandleCommand: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly command: string
    readonly argv: ReadonlyArray<string>
  }) => Effect.Effect<Option.Option<GatewayHandleCommandResult>, Error>
  readonly contextForAttemptStart: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly turn: number
  }) => Effect.Effect<string | undefined>
  readonly hasHookWork: (taskId: string) => Effect.Effect<boolean>
  readonly drainTrailers: (
    taskId: string,
    operationId?: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly flushTrailersOnAttemptEnd: (taskId: string) => Effect.Effect<void>
  readonly observeToolActivity: (input: {
    readonly taskId: string
    readonly toolName: string
    readonly input: Readonly<Record<string, Schema.Json>>
  }) => Effect.Effect<void>
  readonly onTaskStopped: (
    taskId: string,
    reason: string,
  ) => Effect.Effect<void>
  readonly onTaskSettling: (taskId: string) => Effect.Effect<void>
  readonly onTaskEnded: (
    taskId: string,
    reason: "settled" | "canceled",
  ) => Effect.Effect<void>
  readonly retirePluginInSpace: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly pluginId: string
    readonly reason: string
  }) => Effect.Effect<void>
}

export class HandleService extends Context.Service<
  HandleService,
  HandleServiceApi
>()("@outer/distro/HandleService") {}

function restrictedTask(task: Pick<TaskView, "tools" | "replyOnly">) {
  return task.tools !== undefined || task.replyOnly === true
}

function parentTaskIdOf(task: Pick<TaskView, "lineage">): string | undefined {
  const parent = task.lineage?.find((edge) => edge.relation === "parent")
  if (parent === undefined) return undefined
  return parent.taskRef.kind === "task" ? parent.taskRef.taskId : undefined
}

function goalTextOf(task: TaskView): string | undefined {
  const statement = task.goal.goal.statement.trim()
  const details = task.goal.goal.details?.trim() ?? ""
  if (statement === "" && details === "") return undefined
  if (details === "") return statement
  if (statement === "") return details
  return `${statement}\n${details}`
}

function portHandleId(taskId: string, placeKey: string, port: number) {
  return `${taskId}:${placeKey}:${String(port)}`
}

function jobHandleId(taskId: string, placeKey: string, jobId: string) {
  return `${taskId}:${placeKey}:${jobId}`
}

function gatewayHandleOffersOf(
  source: GatewayPluginArtifactRuntimeSource,
): ReadonlyArray<GatewayHandleOffer> {
  return sourceProviderCapabilities(source, "managed_mcp_server").flatMap(
    (record) => {
      const decoded = Schema.decodeUnknownOption(GatewayHandleCapabilitySchema)(
        record,
      )
      if (Option.isNone(decoded)) return []
      const value = decoded.value
      if (
        value.handles === undefined ||
        value.targets === undefined ||
        value.targets.length === 0
      )
        return []
      const resolved = resolveHandleDefaults(value.handles, {
        serverId: value.serverId,
        runsOnGateway: value.runs === "gateway",
      })
      if (resolved.scope !== "gateway") return []
      return [
        {
          source,
          pluginId: source.pluginId,
          serverId: value.serverId.trim().toLowerCase(),
          name: value.name ?? value.serverId,
          targets: value.targets,
          handles: value.handles,
          tools: value.tools?.map((tool) => tool.name) ?? [],
          resolved,
          commands: (value.commands ?? []).map((entry) => ({
            command: entry.command,
            list: entry.list,
          })),
        },
      ]
    },
  )
}

const WRITE_TOOL_NAME_PATTERN =
  /(?:write|edit|remove|delete|merge|patch|create|save|stage|publish)/iu

type GatewayHandleCallMeta = {
  "outer/task": string
  "outer/space": string
  "outer/call"?: string
  "outer/parent_task"?: string
  "outer/task_title"?: string
  "outer/task_goal"?: string
}

function summaryOf(row: AttachedHandleRow): TaskHandleSummary {
  const summary: Types.Mutable<TaskHandleSummary> = {
    handleId: row.handle.handleId,
    kind: row.handle.kind,
    serverId: row.handle.serverId,
    location: row.handle.locationKind,
    role: row.attachment.role,
    inherit: row.attachment.inherit,
    blocksSettle: row.handle.blocksSettle,
  }
  if (row.handle.placeKey !== null) summary.place = row.handle.placeKey
  if (row.handle.label !== null) summary.label = row.handle.label
  if (row.handle.mode !== null) summary.mode = row.handle.mode
  return summary
}

export const handlesLayer = Layer.effect(
  HandleService,
  Effect.gen(function* () {
    const ownerScope = yield* Effect.scope
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const queries = yield* TaskQueryService
    const ambient = yield* Effect.context<
      | HostExecServers
      | Effect.Services<ReturnType<typeof handleFileView>>
      | FileSystem.FileSystem
      | Path.Path
      | Effect.Services<
          ReturnType<typeof listActiveGatewayPluginRuntimeSourcesForUser>
        >
      | Effect.Services<ReturnType<typeof placeMcpServerOf>>
    >()

    const servers = new Map<string, RunningGatewayHandleServer>()
    const starting = new Map<string, StartingGatewayHandleServer>()
    const retireGenerations = new Map<string, number>()
    const attachesInFlight = new Map<
      string,
      {
        readonly serverKey: string
        readonly handleId: string
        readonly taskId: string
        readonly done: Deferred.Deferred<void>
      }
    >()

    const lifecycleTails = new Map<string, Deferred.Deferred<void>>()
    const lifecycleKey = (
      server: RunningGatewayHandleServer,
      handleId: string,
    ) => `${server.key}\u0000${handleId}`

    const attachesOf = (input: {
      readonly server: RunningGatewayHandleServer
      readonly handleId?: string
      readonly taskId?: string
    }) =>
      [...attachesInFlight.values()]
        .filter(
          (attach) =>
            attach.serverKey === input.server.key &&
            (input.handleId === undefined ||
              attach.handleId === input.handleId) &&
            (input.taskId === undefined || attach.taskId === input.taskId),
        )
        .map((attach) => attach.done)

    const awaitEach = (dones: ReadonlyArray<Deferred.Deferred<void>>) =>
      Effect.forEach(
        dones,
        (done) =>
          Deferred.await(done).pipe(Effect.timeoutOption(LIFECYCLE_TIMEOUT)),
        { discard: true },
      )

    const afterAttaches = (input: {
      readonly server: RunningGatewayHandleServer
      readonly handleId?: string
      readonly taskId?: string
    }) => awaitEach(attachesOf(input))

    const inHandleOrder = (input: {
      readonly server: RunningGatewayHandleServer
      readonly handleId: string
      readonly taskId?: string
      readonly asks: Effect.Effect<void>
    }) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const key = lifecycleKey(input.server, input.handleId)
          const tail = lifecycleTails.get(key)
          const before = [
            ...(tail === undefined ? [] : [tail]),
            ...attachesOf(input),
          ]
          const done = yield* Deferred.make<void>()
          lifecycleTails.set(key, done)
          yield* awaitEach(before).pipe(
            Effect.andThen(input.asks),
            Effect.interruptible,
            Effect.ensuring(
              Effect.gen(function* () {
                if (lifecycleTails.get(key) === done) lifecycleTails.delete(key)
                yield* Deferred.succeed(done, undefined)
              }),
            ),
            Effect.forkIn(input.server.scope),
          )
          return done
        }),
      )

    const activePluginDataCalls = new Map<
      string,
      {
        readonly taskId: string | null
        readonly spaceId: string
        readonly personId: string
      }
    >()
    const hookedTasks = new Set<string>()
    let turnDelivery: HandleTurnDelivery | null = null
    let taskRelease: ((taskId: string) => Effect.Effect<void>) | null = null
    let hostRequests: HandleHostRequests | null = null

    const releaseTaskIfUnblocked = (
      db: SqliteGatewayDatabaseService,
      taskId: string,
    ) =>
      Effect.gen(function* () {
        if (taskRelease === null) return
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        )
          return
        const remainingHandles = yield* blockingHandlesOfTask(db, taskId)
        if (remainingHandles.length > 0) return
        const hasDeclaredJobs = yield* taskHasJobs(taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, db),
        )
        if (hasDeclaredJobs) return
        yield* taskRelease(taskId)
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "The Task could not advance after its blocking handle ended.",
                { taskId, cause: Cause.pretty(cause) },
              ),
        ),
      )

    const releaseIfUnblocked = (taskIds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (Option.isNone(database) || taskRelease === null) return
        const unique = [...new Set(taskIds)]
        if (unique.length === 0) return
        const db = database.value
        const run = Effect.forEach(
          unique,
          (taskId) => releaseTaskIfUnblocked(db, taskId),
          { discard: true },
        )
        if (Option.isSome(yield* SqliteTransactionContext)) {
          const outside = withoutSqliteTransaction(yield* Effect.context(), db)
          yield* afterSqliteTransactionCommit(
            run.pipe(
              Effect.provide(outside),
              Effect.forkIn(ownerScope),
              Effect.asVoid,
            ),
            db,
            `handles-release-unblocked:${unique.join(",")}`,
          )
          return
        }
        yield* run
      }).pipe(Effect.ignore)

    const pluginRetireKey = (spaceId: string, pluginId: string) =>
      `${spaceId}\u0000${pluginId}`

    const retireGenerationOf = (
      _personId: string,
      spaceId: string,
      pluginId: string,
    ) => retireGenerations.get(pluginRetireKey(spaceId, pluginId)) ?? 0

    const handlesNeedAfterHook = (handles: ResolvedHandleDefaults) =>
      handles.observe.length > 0 || handles.notify.includes("trailer")

    yield* Effect.addFinalizer(() =>
      Effect.forEach(
        [...starting.values()],
        (entry) => Fiber.interrupt(entry.fiber).pipe(Effect.ignore),
        { discard: true },
      ).pipe(
        Effect.andThen(
          Effect.forEach(
            [...servers.values()],
            (server) =>
              server.client.close.pipe(
                Effect.andThen(Scope.close(server.scope, Exit.void)),
                Effect.ignore,
              ),
            { discard: true },
          ),
        ),
        Effect.andThen(
          Effect.sync(() => {
            starting.clear()
            servers.clear()
          }),
        ),
      ),
    )

    const isDescendantOf = (
      task: Pick<TaskView, "taskId" | "lineage">,
      ancestorTaskId: string,
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (task.taskId === ancestorTaskId) return true
        const seen = new Set<string>([task.taskId])
        let current = parentTaskIdOf(task)
        while (current !== undefined && !seen.has(current)) {
          if (current === ancestorTaskId) return true
          seen.add(current)
          const found = yield* queries
            .getTask(current)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(found)) return false
          current = parentTaskIdOf(found.value)
        }
        return false
      })

    const canAccessHandle = (
      handle: HandleRow,
      task: HandleAccessTask,
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (handle.endedReason !== null || handle.goneAtMillis !== null)
          return false
        if (handle.spaceId !== task.identity.spaceId) return false
        if (Option.isSome(database)) {
          const existing = yield* attachmentOfTask(database.value, {
            serverId: handle.serverId,
            handleId: handle.handleId,
            taskId: task.taskId,
          }).pipe(Effect.result)
          if (Result.isFailure(existing)) return false
          if (existing.success?.detachedReason === null) return true
        }
        if (restrictedTask(task)) return false
        if (handle.sharing === "space") return true
        if (
          handle.personId !== "" &&
          handle.personId !== task.identity.personId
        )
          return false
        if (handle.sharing === "space_person") return true
        if (handle.sharing === "exclusive")
          return handle.madeByTaskId === task.taskId
        return yield* isDescendantOf(task, handle.madeByTaskId)
      })

    const offersFor = (personId: string) =>
      listActiveGatewayPluginRuntimeSourcesForUser(personId).pipe(
        Effect.map((sources) =>
          sources.flatMap((source) =>
            source.sourceKind === "artifact"
              ? gatewayHandleOffersOf(source)
              : [],
          ),
        ),
        Effect.provide(ambient),
        Effect.mapError((cause) => new Error(messageFromUnknown(cause))),
      )

    const offerForServer = (personId: string, serverId: string) =>
      offersFor(personId).pipe(
        Effect.map((offers) =>
          offers.find(
            (candidate) => candidate.serverId === serverId.trim().toLowerCase(),
          ),
        ),
      )

    const pluginOptionsForSpace = (
      source: GatewayPluginArtifactRuntimeSource,
      spaceId: string,
    ) =>
      Effect.gen(function* () {
        const pinned =
          source.pinnedIn?.find(
            (candidate) =>
              candidate.spaceId === spaceId && candidate.options !== null,
          ) ??
          source.pinnedIn?.find(
            (candidate) => candidate.account && candidate.options !== null,
          )
        if (pinned === undefined || pinned.options === null) return {}
        if (!hasSecretRefs(pinned.options)) return pinned.options
        return yield* resolvedPluginSettings({
          pluginId: source.pluginId,
          spaceId: pinned.spaceId,
          settings: pinned.options,
        }).pipe(
          Effect.provide(ambient),
          Effect.orElseSucceed(() => pinned.options ?? {}),
        )
      })

    const fileView = (
      task: TaskView,
      query?: Parameters<typeof handleFileView>[1],
    ) =>
      handleFileView(task, query).pipe(
        Effect.provide(ambient),
        Effect.mapError(
          () => new Error("Could not confirm the Task’s Folder permissions."),
        ),
      )

    const notices = yield* makeHandleNotices(
      (turn) => (turnDelivery ? turnDelivery(turn) : Effect.succeed(false)),
      (taskId, revision) =>
        Effect.gen(function* () {
          const task = yield* queries.getTask(taskId)
          if (
            Option.isNone(task) ||
            task.value.settlement?.lifecycle === "terminal"
          )
            return false
          return (
            revision === null ||
            (!restrictedTask(task.value) &&
              (yield* fileView(task.value)).revision === revision)
          )
        }).pipe(Effect.orElseSucceed(() => false)),
    )
    const clearTrailersForHandle = (serverId: string, handleId: string) =>
      notices.clear({ serverId, handleId })

    const handleServerRequest = (input: {
      readonly personId: string
      readonly spaceId: string
      readonly pluginId: string
      readonly serverId: string
      readonly handles: ResolvedHandleDefaults
      readonly method: string
      readonly params: Schema.Json | undefined
    }): Effect.Effect<Schema.Json, Error> | undefined => {
      if (input.method === HANDLE_FILES_MCP_METHOD) {
        return Effect.gen(function* () {
          const ask = yield* Schema.decodeUnknownEffect(HandleFilesAskSchema)(
            input.params,
          )
          const denied = () =>
            Effect.fail(
              new Error("A live file observer is required for this Task."),
            )
          if (
            !input.handles.observe.includes("files") ||
            Option.isNone(database)
          )
            return yield* denied()
          const task = yield* queries
            .getTask(ask.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (
            Option.isNone(task) ||
            task.value.identity.spaceId !== input.spaceId ||
            task.value.identity.personId !== input.personId ||
            restrictedTask(task.value) ||
            task.value.settlement?.lifecycle === "terminal"
          )
            return yield* denied()
          if (ask.callId !== undefined) {
            const active = activePluginDataCalls.get(
              serverKey(input.personId, input.spaceId, input.serverId) +
                "\u0000" +
                ask.callId,
            )
            if (
              active?.taskId !== ask.taskId ||
              active.spaceId !== input.spaceId ||
              active.personId !== input.personId
            )
              return yield* denied()
          } else {
            const rows = yield* liveGatewayHandlesOfTask(
              database.value,
              ask.taskId,
            ).pipe(Effect.orElseSucceed(() => []))
            if (
              !rows.some(
                ({ handle }) =>
                  handle.handleId === ask.handleId &&
                  handle.spaceId === input.spaceId &&
                  handle.serverId === input.serverId &&
                  handle.pluginId === input.pluginId,
              )
            )
              return yield* denied()
          }
          return yield* fileView(task.value, ask)
        })
      }
      if (input.method === HANDLE_NOTIFY_MCP_METHOD) {
        return Effect.gen(function* () {
          const ask = Option.getOrUndefined(decodeNotifyAsk(input.params))
          if (ask === undefined)
            return yield* Effect.fail(new Error("Invalid handle notify ask."))
          if (!input.handles.notify.includes(ask.mode))
            return {
              delivered: false,
              reason: `Server ${input.serverId} did not declare notify mode ${ask.mode}.`,
            } satisfies Schema.Json
          if (Option.isNone(database))
            return {
              delivered: false,
              reason: "Handle store unavailable.",
            } satisfies Schema.Json
          const handle = yield* getHandle(database.value, {
            serverId: input.serverId,
            handleId: ask.handleId,
          }).pipe(Effect.orElseSucceed(() => undefined))
          if (
            handle === undefined ||
            handle.spaceId !== input.spaceId ||
            handle.goneAtMillis !== null ||
            handle.endedReason !== null
          )
            return {
              delivered: false,
              reason: `Handle ${ask.handleId} is not live in this Space.`,
            } satisfies Schema.Json
          const attachment = yield* attachmentOfTask(database.value, {
            serverId: input.serverId,
            handleId: ask.handleId,
            taskId: ask.taskId,
          }).pipe(Effect.orElseSucceed(() => undefined))
          if (attachment === undefined || attachment.detachedReason !== null)
            return {
              delivered: false,
              reason: `Task ${ask.taskId} is not attached to ${ask.handleId}.`,
            } satisfies Schema.Json
          if (ask.mode !== "interrupt") {
            const delivered = yield* notices.enqueue(
              input.serverId,
              attachment.attachedAtMillis,
              ask,
              ask.grantRevision ?? null,
            )
            if (delivered && ask.mode !== "trailer")
              yield* notices.send.pipe(Effect.forkIn(ownerScope))
            return { delivered } satisfies Schema.Json
          }
          if (turnDelivery === null)
            return {
              delivered: false,
              reason: "Turn delivery is not bound on this Gateway.",
            } satisfies Schema.Json
          const delivered = yield* turnDelivery({
            taskId: ask.taskId,
            serverId: input.serverId,
            handleId: ask.handleId,
            mode: ask.mode,
            key:
              ask.key ??
              `${ask.handleId}:${String(yield* Clock.currentTimeMillis)}`,
            text: ask.text,
          }).pipe(Effect.orElseSucceed(() => false))
          const answer: Schema.Json = delivered
            ? { delivered: true }
            : {
                delivered: false,
                reason: `Task ${ask.taskId} did not accept ${ask.mode} delivery.`,
              }
          return answer
        })
      }
      if (input.method === HANDLE_NOTIFY_CLEAR_MCP_METHOD) {
        return Effect.gen(function* () {
          const ask = Option.getOrUndefined(decodeNotifyClearAsk(input.params))
          if (ask === undefined)
            return yield* Effect.fail(
              new Error("Invalid handle notify clear ask."),
            )
          if (Option.isNone(database))
            return yield* Effect.fail(new Error("Handle store unavailable."))
          const handle = yield* getHandle(database.value, {
            serverId: input.serverId,
            handleId: ask.handleId,
          }).pipe(Effect.orElseSucceed(() => undefined))
          if (handle === undefined || handle.spaceId !== input.spaceId)
            return yield* Effect.fail(
              new Error(
                `Handle ${ask.handleId} does not belong to ${input.serverId} in this Space.`,
              ),
            )
          const attached = yield* attachmentOfTask(database.value, {
            serverId: input.serverId,
            handleId: ask.handleId,
            taskId: ask.taskId,
          }).pipe(Effect.orElseSucceed(() => undefined))
          if (attached === undefined || attached.detachedReason !== null)
            return yield* Effect.fail(
              new Error(
                `Task ${ask.taskId} is not attached to handle ${ask.handleId}.`,
              ),
            )
          const cleared = yield* notices.clear({
            taskId: ask.taskId,
            serverId: input.serverId,
            handleId: ask.handleId,
            ...(ask.key === undefined ? {} : { key: ask.key }),
          })
          return { cleared }
        })
      }
      if (input.method === CLASSIFIER_MCP_METHOD) {
        return Effect.gen(function* () {
          const decoded = Schema.decodeUnknownOption(McpClassifyRequestSchema)(
            input.params,
          )
          if (Option.isNone(decoded) || decoded.value.handleId === undefined)
            return yield* Effect.fail(
              new Error("Gateway handle classify calls must name handleId."),
            )
          const handleId = decoded.value.handleId
          if (Option.isNone(database))
            return yield* Effect.fail(new Error("Handle store unavailable."))
          const handle = yield* getHandle(database.value, {
            serverId: input.serverId,
            handleId,
          }).pipe(Effect.orElseSucceed(() => undefined))
          if (handle === undefined || handle.spaceId !== input.spaceId)
            return yield* Effect.fail(
              new Error(
                `Handle ${handleId} does not belong to ${input.serverId} in this Space.`,
              ),
            )
          if (hostRequests !== null)
            return yield* hostRequests.classify({
              personId: input.personId,
              spaceId: input.spaceId,
              authorizedHandleId: handleId,
              params: input.params,
            })
          return Schema.decodeUnknownSync(Schema.Json)({
            scores: scoreCandidatesLexically({
              rubric: decoded.value.rubric,
              subject: decoded.value.subject,
              candidates: decoded.value.candidates,
            }),
            model: "lexical-v1",
            classifierServiceId: LOCAL_LEXICAL_CLASSIFIER_ID,
          })
        })
      }
      if (input.method === PLUGIN_DATA_MCP_METHOD) {
        return Effect.gen(function* () {
          const ask = Option.getOrUndefined(decodePluginDataAsk(input.params))
          if (ask === undefined)
            return yield* Effect.fail(new Error("Invalid plugin data ask."))
          if (hostRequests === null)
            return yield* Effect.fail(
              new Error("Plugin data service is not ready yet."),
            )
          const activeKey = `${serverKey(input.personId, input.spaceId, input.serverId)}\u0000${ask.callId}`
          const active = activePluginDataCalls.get(activeKey)
          if (
            active === undefined ||
            active.spaceId !== input.spaceId ||
            active.personId !== input.personId
          )
            return yield* Effect.fail(
              new Error(
                "Plugin data request does not match an active handle tool call or command in this Space.",
              ),
            )
          return yield* hostRequests.pluginData({
            pluginId: input.pluginId,
            callId: ask.callId,
            params: input.params,
            ...(active.taskId === null
              ? { spaceId: active.spaceId, personId: active.personId }
              : { taskId: active.taskId }),
          })
        })
      }
      return undefined
    }

    const serverKey = (personId: string, spaceId: string, serverId: string) =>
      `${personId}\u0000${spaceId}\u0000${serverId}`

    const startGatewayServer = (
      personId: string,
      spaceId: string,
      offer: GatewayHandleOffer,
    ) =>
      Effect.gen(function* () {
        const key = serverKey(personId, spaceId, offer.serverId)
        const generationBefore = retireGenerationOf(
          personId,
          spaceId,
          offer.pluginId,
        )
        const options = yield* pluginOptionsForSpace(offer.source, spaceId)
        const identity = JSON.stringify([
          offer.source.artifactFingerprint ?? "",
          options,
        ])
        const held = servers.get(key)
        if (
          held !== undefined &&
          held.client.alive() &&
          held.identity === identity
        )
          return held
        if (held !== undefined) {
          servers.delete(key)
          yield* held.client.close.pipe(Effect.ignore)
          yield* Scope.close(held.scope, Exit.void).pipe(Effect.ignore)
        }
        const server = yield* placeMcpServerOf({
          managedPackageRoot: offer.source.artifactRoot,
          serverId: offer.serverId,
          targets: offer.targets,
          tools: undefined,
          needs: undefined,
          handles: offer.handles,
          screenLook: undefined,
          runsIn: undefined,
          gateway: true,
          toolsFrom: undefined,
          runtimePacks: [],
          args: [],
          environment: {},
          sourceVersion: offer.source.artifactFingerprint,
        }).pipe(Effect.provide(ambient))
        const target = hostPlaceTarget()
        const entry = server.targets.find(
          (candidate) => candidate.target === target,
        )
        if (entry === undefined)
          return yield* Effect.fail(
            new Error(
              `${offer.pluginId} has no gateway handle server for ${target}.`,
            ),
          )
        const path = yield* Path.Path.pipe(Effect.provide(ambient))
        const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(ambient))
        const stateFolder = path.join(
          outerRuntimeRoots(path).dataRoot,
          "handles",
          offer.pluginId,
          spaceId,
        )
        yield* fs
          .makeDirectory(stateFolder, { recursive: true, mode: 0o700 })
          .pipe(
            Effect.mapError((cause) => new Error(messageFromUnknown(cause))),
          )
        const scope = yield* Scope.fork(ownerScope)
        const client = yield* Effect.gen(function* () {
          const exec = yield* Effect.gen(function* () {
            const execServers = yield* HostExecServers
            const opened = yield* execServers.open
            return yield* opened.spawn({
              command: process.execPath,
              args: [entry.entryHostPath],
              cwd: server.packageRootHostPath,
              env: {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                HOME: process.env.HOME ?? stateFolder,
                LANG: "C.UTF-8",
                BUN_BE_BUN: "1",
                OUTER_HANDLE_STATE: stateFolder,
                OUTER_SPACE_ID: spaceId,
                OUTER_PERSON_ID: personId,
                OUTER_PLUGIN_OPTIONS: JSON.stringify(options),
              },
              admission: new TextEncoder().encode(
                JSON.stringify({ mcpServer: offer.serverId }),
              ),
            })
          }).pipe(
            Effect.provide(ambient),
            Scope.provide(scope),
            Effect.mapError(
              (cause) =>
                new Error(
                  `${offer.pluginId}'s handle server could not start: ${messageFromUnknown(cause)}`,
                ),
            ),
          )
          yield* Scope.addFinalizer(scope, exec.stop.pipe(Effect.ignore))
          return yield* openPlaceToolServer({
            name: `${offer.pluginId}'s handle server`,
            process: {
              write: (bytes) =>
                exec
                  .write(bytes)
                  .pipe(Effect.mapError((cause) => new Error(cause.message))),
              next: exec.output.pipe(
                Effect.map((output) =>
                  output.kind === "exit"
                    ? {
                        stdout: [],
                        ended: `it exited (${String(output.exitCode)})`,
                      }
                    : output.kind === "stdout"
                      ? { stdout: [output.payload], ended: null }
                      : { stdout: [], ended: null },
                ),
                Effect.orElseSucceed(() => ({
                  stdout: [],
                  ended: "its output could not be read",
                })),
              ),
              stop: exec.stop.pipe(Effect.ignore),
            },
            answer: (method, params) =>
              handleServerRequest({
                personId,
                spaceId,
                pluginId: offer.pluginId,
                serverId: offer.serverId,
                handles: offer.resolved,
                method,
                params,
              }),
          })
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? Scope.close(scope, Exit.void).pipe(Effect.ignore)
              : Effect.void,
          ),
        )
        if (
          retireGenerationOf(personId, spaceId, offer.pluginId) !==
          generationBefore
        ) {
          yield* client.close.pipe(Effect.ignore)
          yield* Scope.close(scope, Exit.void).pipe(Effect.ignore)
          return yield* Effect.fail(
            new Error(
              `${offer.pluginId} was retired while its handle server was starting.`,
            ),
          )
        }
        const running: RunningGatewayHandleServer = {
          key,
          identity,
          personId,
          spaceId,
          pluginId: offer.pluginId,
          serverId: offer.serverId,
          handles: offer.resolved,
          client,
          scope,
        }
        servers.set(key, running)
        return running
      })

    const gatewayServerFor = (
      personId: string,
      spaceId: string,
      offer: GatewayHandleOffer,
    ) =>
      Effect.gen(function* () {
        const key = serverKey(personId, spaceId, offer.serverId)
        let entry = starting.get(key)
        if (entry === undefined) {
          const deferred = yield* Deferred.make<
            RunningGatewayHandleServer,
            Error
          >()
          let created: StartingGatewayHandleServer | undefined
          let finished = false
          const fiber = yield* startGatewayServer(
            personId,
            spaceId,
            offer,
          ).pipe(
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                finished = true
                if (starting.get(key) === created) starting.delete(key)
                if (Exit.isSuccess(exit))
                  yield* Deferred.succeed(deferred, exit.value)
                else
                  yield* Deferred.fail(
                    deferred,
                    new Error(Cause.pretty(exit.cause)),
                  )
              }),
            ),
            Effect.asVoid,
            Effect.ignore,
            Effect.forkIn(ownerScope),
          )
          entry = {
            key,
            personId,
            spaceId,
            pluginId: offer.pluginId,
            deferred,
            fiber,
            waiters: 0,
          }
          created = entry
          if (!finished) starting.set(key, entry)
        }
        const active = entry
        active.waiters += 1
        return yield* Deferred.await(active.deferred).pipe(
          Effect.onExit((exit) => {
            active.waiters = Math.max(0, active.waiters - 1)
            if (
              Exit.isFailure(exit) &&
              active.waiters === 0 &&
              starting.get(key) === active
            ) {
              starting.delete(key)
              return Fiber.interrupt(active.fiber).pipe(Effect.ignore)
            }
            return Effect.void
          }),
        )
      })

    const liveServerForHandle = (handle: HandleRow) =>
      Effect.gen(function* () {
        if (handle.locationKind !== "gateway") return undefined
        const offer = yield* offerForServer(
          handle.personId,
          handle.serverId,
        ).pipe(Effect.orElseSucceed(() => undefined))
        if (
          offer === undefined ||
          offer.pluginId !== handle.pluginId ||
          !sourceAppliesInSpace(offer.source, {
            spaceId: handle.spaceId,
            person: handle.personId,
          })
        )
          return undefined
        return yield* gatewayServerFor(
          handle.personId,
          handle.spaceId,
          offer,
        ).pipe(Effect.orElseSucceed(() => undefined))
      })

    const askWithPluginData = (input: {
      readonly server: RunningGatewayHandleServer
      readonly method: string
      readonly params: Schema.Json
      readonly taskId: string | null
    }) =>
      Effect.gen(function* () {
        const callId = crypto.randomUUID()
        const activeKey = `${input.server.key}\u0000${callId}`
        activePluginDataCalls.set(activeKey, {
          taskId: input.taskId,
          spaceId: input.server.spaceId,
          personId: input.server.personId,
        })
        return yield* input.server.client
          .request(
            input.method,
            Schema.decodeUnknownSync(Schema.JsonObject)({
              ...Schema.decodeUnknownSync(Schema.JsonObject)(input.params),
              call: callId,
            }),
          )
          .pipe(
            Effect.timeout(LIFECYCLE_TIMEOUT),
            Effect.ensuring(
              Effect.sync(() => activePluginDataCalls.delete(activeKey)),
            ),
          )
      })

    const sendAttached = (input: {
      readonly server: RunningGatewayHandleServer
      readonly handleId: string
      readonly task: TaskView
      readonly role: "owner" | "member" | "use" | "claim"
      readonly inherited: boolean
    }) =>
      Effect.gen(function* () {
        if (handlesNeedAfterHook(input.server.handles))
          hookedTasks.add(input.task.taskId)
        const parentTaskId = parentTaskIdOf(input.task)
        const goal = goalTextOf(input.task)
        const attachedParams: Types.Mutable<HandleAttachedAsk> = {
          handleId: input.handleId,
          taskId: input.task.taskId,
          spaceId: input.task.spaceRef.spaceId,
          role: input.role,
          inherited: input.inherited,
        }
        if (parentTaskId !== undefined)
          attachedParams.parentTaskId = parentTaskId
        if (input.task.title !== undefined)
          attachedParams.title = input.task.title
        if (goal !== undefined) attachedParams.goal = goal
        const attachKey = JSON.stringify([
          input.server.key,
          input.handleId,
          input.task.taskId,
        ])
        const lifecycleBefore = lifecycleTails.get(
          lifecycleKey(input.server, input.handleId),
        )
        const done = yield* Deferred.make<void>()
        attachesInFlight.set(attachKey, {
          serverKey: input.server.key,
          handleId: input.handleId,
          taskId: input.task.taskId,
          done,
        })
        yield* awaitEach(
          lifecycleBefore === undefined ? [] : [lifecycleBefore],
        ).pipe(
          Effect.andThen(
            askWithPluginData({
              server: input.server,
              method: HANDLE_ATTACHED_MCP_METHOD,
              params: Schema.decodeUnknownSync(Schema.JsonObject)(
                attachedParams,
              ),
              taskId: input.task.taskId,
            }),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A gateway handle server did not answer outer/handle_attached.",
                  {
                    serverId: input.server.serverId,
                    handleId: input.handleId,
                    taskId: input.task.taskId,
                    cause: Cause.pretty(cause),
                  },
                ),
          ),
          Effect.ensuring(
            Effect.gen(function* () {
              if (attachesInFlight.get(attachKey)?.done === done)
                attachesInFlight.delete(attachKey)
              yield* Deferred.succeed(done, undefined)
            }),
          ),
          Effect.forkIn(input.server.scope),
        )
      })

    const sendDetachedAndMaybeClose = (input: {
      readonly handle: HandleRow
      readonly taskId: string
      readonly role: "owner" | "member" | "use" | "claim"
      readonly releaseOn: "attempt_stop" | "task_end"
      readonly reason: HandleDetachedReason
    }) =>
      Effect.gen(function* () {
        const empty: ClosedHandleOutcome = {
          closed: false,
          detachedTaskIds: [],
        }
        if (Option.isNone(database)) return empty
        const db = database.value
        const remaining = yield* liveAttachmentsOfHandle(db, {
          serverId: input.handle.serverId,
          handleId: input.handle.handleId,
        }).pipe(Effect.orElseSucceed(() => []))
        const server = yield* liveServerForHandle(input.handle)
        const detachedAsk =
          server === undefined
            ? Effect.void
            : askWithPluginData({
                server,
                method: HANDLE_DETACHED_MCP_METHOD,
                params: {
                  handleId: input.handle.handleId,
                  taskId: input.taskId,
                  reason: input.reason,
                  remainingHolders: remaining.length,
                },
                taskId: input.taskId,
              }).pipe(Effect.ignore)
        const now = yield* Clock.currentTimeMillis
        let outcome: ClosedHandleOutcome = empty
        if (input.handle.destroyWhen === "no_holders") {
          outcome = yield* closeHandleIfNoHolders(db, {
            serverId: input.handle.serverId,
            handleId: input.handle.handleId,
            reason: input.reason,
            atMillis: now,
          }).pipe(Effect.orElseSucceed(() => empty))
        } else if (
          input.handle.destroyWhen === "owner_ended" &&
          (input.role === "owner" ||
            input.handle.madeByTaskId === input.taskId) &&
          (input.reason === "settled" ||
            input.reason === "canceled" ||
            (input.reason === "stopped" && input.releaseOn === "attempt_stop"))
        ) {
          outcome = yield* closeHandleRecord(db, {
            serverId: input.handle.serverId,
            handleId: input.handle.handleId,
            reason: input.reason,
            atMillis: now,
          }).pipe(Effect.orElseSucceed(() => empty))
        }
        if (!outcome.closed) {
          if (server !== undefined)
            yield* inHandleOrder({
              server,
              handleId: input.handle.handleId,
              taskId: input.taskId,
              asks: detachedAsk,
            })
          return outcome
        }
        yield* clearTrailersForHandle(
          input.handle.serverId,
          input.handle.handleId,
        )
        if (server === undefined) return outcome
        const closingAsks = Effect.gen(function* () {
          yield* detachedAsk
          for (const otherTaskId of outcome.detachedTaskIds)
            yield* askWithPluginData({
              server,
              method: HANDLE_DETACHED_MCP_METHOD,
              params: {
                handleId: input.handle.handleId,
                taskId: otherTaskId,
                reason: input.reason,
                remainingHolders: 0,
              },
              taskId: otherTaskId,
            }).pipe(Effect.ignore)
          yield* askWithPluginData({
            server,
            method: HANDLE_CLOSED_MCP_METHOD,
            params: {
              handleId: input.handle.handleId,
              reason: input.reason,
            },
            taskId: input.handle.madeByTaskId,
          }).pipe(Effect.ignore)
        })
        yield* inHandleOrder({
          server,
          handleId: input.handle.handleId,
          asks: closingAsks,
        })
        return outcome
      })

    const detachMatchingHandles = (input: {
      readonly taskId: string
      readonly detachReason: string
      readonly notifyReason: HandleDetachedReason
      readonly include: (row: AttachedHandleRow) => boolean
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return
        const db = database.value
        const attached = yield* liveHandlesOfTask(db, input.taskId).pipe(
          Effect.orElseSucceed(() => []),
        )
        for (const row of attached) {
          if (!input.include(row)) continue
          const detached = yield* detachHandleAttachment(db, {
            serverId: row.handle.serverId,
            handleId: row.handle.handleId,
            taskId: input.taskId,
            reason: input.detachReason,
          }).pipe(Effect.orElseSucceed(() => false))
          if (!detached) continue
          yield* sendDetachedAndMaybeClose({
            handle: row.handle,
            taskId: input.taskId,
            role: row.attachment.role,
            releaseOn: row.attachment.releaseOn,
            reason: input.notifyReason,
          })
        }
      })

    const applyHandleMeta = (input: {
      readonly server: RunningGatewayHandleServer
      readonly task: TaskView
      readonly meta: HandleMeta
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return
        const db = database.value
        const now = yield* Clock.currentTimeMillis
        const action = input.meta.action ?? "create"
        const defaults = input.server.handles
        if (action === "create") {
          const created = yield* withSqliteTransaction(
            Effect.gen(function* () {
              const conflicting = yield* getHandle(db, {
                serverId: input.server.serverId,
                handleId: input.meta.id,
              }).pipe(Effect.orElseSucceed(() => undefined))
              if (
                conflicting !== undefined &&
                conflicting.goneAtMillis === null &&
                conflicting.endedReason === null &&
                (conflicting.spaceId !== input.task.spaceRef.spaceId ||
                  conflicting.madeByTaskId !== input.task.taskId)
              ) {
                yield* Effect.logWarning(
                  "Refused live handle create collision.",
                  {
                    serverId: input.server.serverId,
                    handleId: input.meta.id,
                    existingSpaceId: conflicting.spaceId,
                    callingSpaceId: input.task.spaceRef.spaceId,
                    existingTaskId: conflicting.madeByTaskId,
                    callingTaskId: input.task.taskId,
                  },
                )
                return false
              }
              if (conflicting !== undefined) return false
              yield* upsertHandle(db, {
                serverId: input.server.serverId,
                handleId: input.meta.id,
                pluginId: input.server.pluginId,
                kind: defaults.kind,
                spaceId: input.task.spaceRef.spaceId,
                personId: input.task.identity.personId,
                madeByTaskId: input.task.taskId,
                restricted: restrictedTask(input.task),
                locationKind: "gateway",
                placeKey: null,
                vm: null,
                label: input.meta.label ?? null,
                mode: input.meta.mode ?? null,
                argument: defaults.argument,
                listTool: defaults.list ?? null,
                wakeTool: null,
                sharing: input.meta.sharing ?? defaults.sharing,
                destroyWhen: defaults.destroyWhen,
                blocksSettle: defaults.blocksSettle,
                metadataJson:
                  input.meta.metadata === undefined
                    ? null
                    : JSON.stringify(input.meta.metadata),
                createdAtMillis: now,
              })
              yield* upsertHandleAttachment(db, {
                serverId: input.server.serverId,
                handleId: input.meta.id,
                taskId: input.task.taskId,
                role: "owner",
                inherit: input.meta.inherit ?? defaults.inherit,
                releaseOn: defaults.releaseOn,
                attachedAtMillis: now,
                usedAtMillis: now,
              })
              return true
            }),
            db,
          )
          if (!created) return
          yield* sendAttached({
            server: input.server,
            handleId: input.meta.id,
            task: input.task,
            role: "owner",
            inherited: false,
          })
          return
        }
        const existing = yield* getHandle(db, {
          serverId: input.server.serverId,
          handleId: input.meta.id,
        }).pipe(Effect.orElseSucceed(() => undefined))
        if (existing === undefined) return
        if (action === "attach") {
          if (!(yield* canAccessHandle(existing, input.task))) return
          const held = yield* attachmentOfTask(db, {
            serverId: input.server.serverId,
            handleId: input.meta.id,
            taskId: input.task.taskId,
          }).pipe(Effect.orElseSucceed(() => undefined))
          if (held?.detachedReason === null) return
          yield* upsertHandleAttachment(db, {
            serverId: input.server.serverId,
            handleId: input.meta.id,
            taskId: input.task.taskId,
            role: "member",
            inherit: input.meta.inherit ?? defaults.inherit,
            releaseOn: defaults.releaseOn,
            attachedAtMillis: now,
            usedAtMillis: now,
          })
          yield* sendAttached({
            server: input.server,
            handleId: input.meta.id,
            task: input.task,
            role: "member",
            inherited: false,
          })
          return
        }
        if (action === "detach") {
          const prior = yield* attachmentOfTask(db, {
            serverId: input.server.serverId,
            handleId: input.meta.id,
            taskId: input.task.taskId,
          }).pipe(Effect.orElseSucceed(() => undefined))
          const detached = yield* detachHandleAttachment(db, {
            serverId: input.server.serverId,
            handleId: input.meta.id,
            taskId: input.task.taskId,
            reason: "explicit",
          })
          if (!detached) return
          yield* notices.clear({
            taskId: input.task.taskId,
            serverId: input.server.serverId,
            handleId: input.meta.id,
          })
          const closedOutcome = yield* sendDetachedAndMaybeClose({
            handle: existing,
            taskId: input.task.taskId,
            role: prior?.role ?? "member",
            releaseOn: prior?.releaseOn ?? defaults.releaseOn,
            reason: "explicit",
          })
          if (existing.blocksSettle)
            yield* releaseIfUnblocked([
              input.task.taskId,
              ...(closedOutcome.closed ? closedOutcome.detachedTaskIds : []),
            ])
          return
        }
        if (action === "close") {
          if (
            existing.spaceId !== input.task.spaceRef.spaceId ||
            !(yield* canAccessHandle(existing, input.task))
          )
            return
          const outcome = yield* closeHandleRecord(db, {
            serverId: input.server.serverId,
            handleId: input.meta.id,
            reason: "closed",
            atMillis: now,
          })
          yield* clearTrailersForHandle(input.server.serverId, input.meta.id)
          if (outcome.closed && existing.blocksSettle)
            yield* releaseIfUnblocked(outcome.detachedTaskIds)
          if (outcome.closed)
            yield* inHandleOrder({
              server: input.server,
              handleId: input.meta.id,
              asks: askWithPluginData({
                server: input.server,
                method: HANDLE_CLOSED_MCP_METHOD,
                params: { handleId: input.meta.id, reason: "closed" },
                taskId: existing.madeByTaskId,
              }).pipe(Effect.ignore),
            }).pipe(Effect.flatMap(Deferred.await))
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A gateway handle metadata update could not be stored.",
                {
                  serverId: input.server.serverId,
                  handleId: input.meta.id,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
      )

    const resolveAttachableHandle = (
      creator: HandleAccessTask,
      named: string,
    ): Effect.Effect<
      | { readonly ok: true; readonly handle: HandleRow }
      | { readonly ok: false; readonly reason: string }
    > =>
      Effect.gen(function* () {
        if (Option.isNone(database))
          return {
            ok: false as const,
            reason: `This computer keeps no handles, so ${named} cannot be attached.`,
          }
        const colon = named.indexOf(":")
        const exact =
          colon > 0
            ? yield* getHandle(database.value, {
                serverId: named.slice(0, colon),
                handleId: named.slice(colon + 1),
              })
            : undefined
        const matched =
          exact !== undefined
            ? [exact]
            : yield* findHandlesByIdInSpace(database.value, {
                spaceId: creator.identity.spaceId,
                handleId: named,
              })
        const liveMatched = matched.filter(
          (candidate) =>
            candidate.endedReason === null && candidate.goneAtMillis === null,
        )
        if (liveMatched.length > 1)
          return {
            ok: false as const,
            reason: `More than one live handle is named ${named}; name it as <serverId>:${named}.`,
          }
        const handle = liveMatched[0] ?? matched[0]
        if (handle === undefined)
          return {
            ok: false as const,
            reason: `There is no handle ${named} in this Space.`,
          }
        if (handle.endedReason !== null || handle.goneAtMillis !== null)
          return {
            ok: false as const,
            reason: `Handle ${named} has ended (${handle.endedReason ?? "closed"}).`,
          }
        if (handle.sharing === "exclusive")
          return {
            ok: false as const,
            reason: `Handle ${named} is exclusive to its creator and cannot be attached to another Task.`,
          }
        const allowed = yield* canAccessHandle(handle, creator)
        if (!allowed)
          return {
            ok: false as const,
            reason: `You do not hold or have authority to share handle ${named}.`,
          }
        return { ok: true as const, handle }
      }).pipe(
        Effect.orElseSucceed(() => ({
          ok: false as const,
          reason: "Could not confirm this handle on the owning Gateway.",
        })),
      )

    const selectChildHandles = (
      db: SqliteGatewayDatabaseService,
      input: ChildHandleSelection,
    ) =>
      Effect.gen(function* () {
        const read = yield* queries.getTask(input.parentTaskId)
        if (
          Option.isNone(read) ||
          read.value.identity.spaceId !== input.identity.spaceId
        )
          return yield* Effect.fail(
            new Error("The parent Task cannot share handles in this Space."),
          )
        const parent = read.value
        const excluded = new Set(input.override?.detach ?? [])
        const selected = new Map<
          string,
          {
            readonly handle: HandleRow
            readonly inherit: "none" | "children"
            readonly releaseOn: "attempt_stop" | "task_end"
            readonly inherited: boolean
          }
        >()
        const shareable = (handle: HandleRow) =>
          handle.spaceId === input.identity.spaceId &&
          handle.sharing !== "exclusive" &&
          (handle.sharing === "space" ||
            handle.personId === "" ||
            handle.personId === input.identity.personId)
        if (input.override?.inherit !== false) {
          for (const { handle, attachment } of yield* inheritableHandlesOfTask(
            db,
            input.parentTaskId,
          )) {
            if (
              !shareable(handle) ||
              excluded.has(handle.handleId) ||
              excluded.has(`${handle.serverId}:${handle.handleId}`)
            )
              continue
            selected.set(JSON.stringify([handle.serverId, handle.handleId]), {
              handle,
              inherit: attachment.inherit,
              releaseOn: attachment.releaseOn,
              inherited: true,
            })
          }
        }
        for (const named of input.override?.attach ?? []) {
          const resolved = yield* resolveAttachableHandle(parent, named)
          if (!resolved.ok || !shareable(resolved.handle))
            return yield* Effect.fail(
              new Error(
                "The requested handle can no longer be attached to this child Task.",
              ),
            )
          const { handle } = resolved
          selected.set(JSON.stringify([handle.serverId, handle.handleId]), {
            handle,
            inherit: handle.locationKind === "gateway" ? "children" : "none",
            releaseOn:
              handle.locationKind === "gateway" ? "task_end" : "attempt_stop",
            inherited: false,
          })
        }
        const entries = [...selected.values()]
        return { parent, entries }
      })

    const api: HandleServiceApi = {
      setTurnDelivery: (deliver) =>
        Effect.sync(() => {
          turnDelivery = deliver
        }),

      setTaskRelease: (release) =>
        Effect.sync(() => {
          taskRelease = release
        }),

      setHostRequests: (handlers) =>
        Effect.sync(() => {
          hostRequests = handlers
        }),

      releaseUnblockedTasks: (taskIds) => releaseIfUnblocked(taskIds),

      gatewayCommandInfo: (input) =>
        offersFor(input.personId).pipe(
          Effect.map((offers) => {
            for (const offer of offers) {
              const found = offer.commands.find(
                (entry) => entry.command === input.command,
              )
              if (found !== undefined)
                return Option.some({
                  pluginId: offer.pluginId,
                  serverId: offer.serverId,
                  list: found.list,
                })
            }
            return Option.none<GatewayHandleCommandInfo>()
          }),
          Effect.orElseSucceed(() => Option.none<GatewayHandleCommandInfo>()),
        ),

      registerBuiltInPort: (input) =>
        Option.isNone(database)
          ? Effect.void
          : Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              const handleId = portHandleId(
                input.taskId,
                input.placeKey,
                input.port,
              )
              yield* upsertHandle(database.value, {
                serverId: OUTER_PORT_HANDLE_SERVER_ID,
                handleId,
                pluginId: null,
                kind: "port",
                spaceId: input.spaceId,
                personId: input.personId,
                madeByTaskId: input.taskId,
                restricted: false,
                locationKind: "place",
                placeKey: input.placeKey,
                vm: input.vm ?? null,
                label: `port ${String(input.port)}`,
                mode: input.web ? "web" : "tcp",
                argument: null,
                listTool: null,
                wakeTool: null,
                sharing: "exclusive",
                destroyWhen: "owner_ended",
                blocksSettle: false,
                metadataJson: JSON.stringify({
                  port: input.port,
                  web: input.web,
                  ...(input.hostPort === undefined
                    ? {}
                    : { hostPort: input.hostPort }),
                }),
                createdAtMillis: now,
              })
              yield* upsertHandleAttachment(database.value, {
                serverId: OUTER_PORT_HANDLE_SERVER_ID,
                handleId,
                taskId: input.taskId,
                role: "owner",
                inherit: "none",
                releaseOn: "task_end",
                attachedAtMillis: now,
                usedAtMillis: now,
              })
            }).pipe(Effect.ignore),

      closeBuiltInPort: (input) =>
        Option.isNone(database)
          ? Effect.void
          : Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              yield* closeHandleRecord(database.value, {
                serverId: OUTER_PORT_HANDLE_SERVER_ID,
                handleId: portHandleId(
                  input.taskId,
                  input.placeKey,
                  input.port,
                ),
                reason: input.reason,
                atMillis: now,
              })
            }).pipe(Effect.ignore),

      registerBuiltInJob: (input) =>
        Option.isNone(database)
          ? Effect.void
          : Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              const handleId = jobHandleId(
                input.taskId,
                input.placeKey,
                input.jobId,
              )
              yield* upsertHandle(database.value, {
                serverId: OUTER_JOB_HANDLE_SERVER_ID,
                handleId,
                pluginId: null,
                kind: "job",
                spaceId: input.spaceId,
                personId: input.personId,
                madeByTaskId: input.taskId,
                restricted: false,
                locationKind: "place",
                placeKey: input.placeKey,
                vm: input.vm ?? null,
                label: input.command,
                mode: null,
                argument: null,
                listTool: null,
                wakeTool: null,
                sharing: "exclusive",
                destroyWhen: "owner_ended",
                blocksSettle: true,
                metadataJson: JSON.stringify({
                  jobId: input.jobId,
                  command: input.command,
                }),
                createdAtMillis: now,
              })
              yield* upsertHandleAttachment(database.value, {
                serverId: OUTER_JOB_HANDLE_SERVER_ID,
                handleId,
                taskId: input.taskId,
                role: "owner",
                inherit: "none",
                releaseOn: "attempt_stop",
                attachedAtMillis: now,
                usedAtMillis: now,
              })
            }).pipe(Effect.ignore),

      closeBuiltInJob: (input) =>
        Option.isNone(database)
          ? Effect.void
          : Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              const outcome = yield* closeHandleRecord(database.value, {
                serverId: OUTER_JOB_HANDLE_SERVER_ID,
                handleId: jobHandleId(
                  input.taskId,
                  input.placeKey,
                  input.jobId,
                ),
                reason: input.reason,
                atMillis: now,
              })
              if (outcome.closed)
                yield* releaseIfUnblocked(outcome.detachedTaskIds)
            }).pipe(Effect.ignore),

      listTaskHandles: (taskId) =>
        Option.isNone(database)
          ? Effect.succeed([])
          : liveHandlesOfTask(database.value, taskId).pipe(
              Effect.map((rows) => rows.map(summaryOf)),
              Effect.orElseSucceed(() => []),
            ),

      blockingHandles: (taskId) =>
        Option.isNone(database)
          ? Effect.succeed([])
          : blockingHandlesOfTask(database.value, taskId).pipe(
              Effect.orElseSucceed(() => []),
            ),

      validateCreateNodeHandles: (input) =>
        Effect.gen(function* () {
          const attach = input.override?.attach
          if (attach === undefined || attach.length === 0) return undefined
          for (const named of attach) {
            const resolved = yield* resolveAttachableHandle(
              input.creator,
              named,
            )
            if (!resolved.ok)
              return `Node ${input.nodeKey}, handles.attach ${named}: ${resolved.reason} Nothing was created.`
          }
          return undefined
        }),

      gatewayHome: () => Effect.succeed(undefined),
      childGatewayHandleDigest: (input) =>
        Effect.gen(function* () {
          if (Option.isNone(database))
            return yield* Effect.fail(
              new Error(
                "Automatic placement requires the owning Gateway's handle store.",
              ),
            )
          const { parent, entries } = yield* selectChildHandles(
            database.value,
            input,
          )
          return yield* gatewayHandleDigest(
            database.value,
            parent,
            entries.map((entry) => entry.handle),
          )
        }).pipe(
          Effect.mapError((cause) => new Error(messageFromUnknown(cause))),
        ),

      inheritHandlesForTask: (input) =>
        Effect.gen(function* () {
          if (Option.isNone(database)) {
            if (input.expectedGatewayDigest !== undefined)
              yield* Effect.fail(
                new Error("Cannot confirm the selected Gateway handles."),
              )
            return
          }
          const db = database.value
          const { parent, entries } = yield* selectChildHandles(db, {
            parentTaskId: input.parentTaskId,
            identity: input.childTask.identity,
            override: input.override,
          })
          if (input.expectedGatewayDigest !== undefined) {
            if (
              parentTaskIdOf(input.childTask) !== parent.taskId ||
              parent.rootRef.taskId !== input.childTask.rootRef.taskId ||
              parent.identity.personId !== input.childTask.identity.personId ||
              input.expectedGatewayDigest !==
                (yield* gatewayHandleDigest(
                  db,
                  parent,
                  entries.map((entry) => entry.handle),
                ))
            )
              yield* Effect.fail(
                new Error(
                  "The parent Task's Gateway handles changed during placement. Check the Task before retrying.",
                ),
              )
          }
          const now = yield* Clock.currentTimeMillis
          for (const entry of entries) {
            const key = {
              serverId: entry.handle.serverId,
              handleId: entry.handle.handleId,
              taskId: input.childTask.taskId,
            }
            if ((yield* attachmentOfTask(db, key)) !== undefined) continue
            yield* upsertHandleAttachment(db, {
              ...key,
              role: "member",
              inherit: entry.inherit,
              releaseOn: entry.releaseOn,
              attachedAtMillis: now,
              usedAtMillis: now,
            })
            if (entry.handle.locationKind === "gateway") {
              const server = yield* liveServerForHandle(entry.handle)
              if (server !== undefined)
                yield* sendAttached({
                  server,
                  handleId: entry.handle.handleId,
                  task: input.childTask,
                  role: "member",
                  inherited: entry.inherited,
                })
            }
          }
        }).pipe(
          Effect.mapError((cause) => new Error(messageFromUnknown(cause))),
        ),

      callGatewayHandleTool: (input) =>
        Effect.gen(function* () {
          const offer = yield* offerForServer(input.personId, input.serverId)
          if (offer === undefined) return Option.none()
          const task = yield* queries
            .getTask(input.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(task))
            return Option.some<GatewayHandleToolCallResult>({
              content: [
                {
                  type: "text",
                  text: `Task ${input.taskId} could not be read.`,
                },
              ],
              isError: true,
            })
          const argName = offer.resolved.argument
          const rawArgHandle =
            typeof input.args[argName] === "string"
              ? input.args[argName].trim()
              : ""
          const argHandleId = rawArgHandle.length > 0 ? rawArgHandle : undefined
          if (argHandleId !== undefined && Option.isSome(database)) {
            const existing = yield* getHandle(database.value, {
              serverId: offer.serverId,
              handleId: argHandleId,
            }).pipe(Effect.orElseSucceed(() => undefined))
            if (existing !== undefined) {
              if (
                existing.endedReason !== null ||
                existing.goneAtMillis !== null
              )
                return Option.some<GatewayHandleToolCallResult>({
                  content: [
                    {
                      type: "text",
                      text: `${argHandleId} ended: ${existing.endedReason ?? "closed"}.`,
                    },
                  ],
                  isError: true,
                })
              if (!(yield* canAccessHandle(existing, task.value)))
                return Option.some<GatewayHandleToolCallResult>({
                  content: [
                    {
                      type: "text",
                      text: `This Task cannot access ${argHandleId}.`,
                    },
                  ],
                  isError: true,
                })
              yield* touchHandleAttachment(database.value, {
                serverId: offer.serverId,
                handleId: argHandleId,
                taskId: input.taskId,
                atMillis: yield* Clock.currentTimeMillis,
              }).pipe(Effect.ignore)
            }
          }
          const server = yield* gatewayServerFor(
            input.personId,
            input.spaceId,
            offer,
          )
          const goalText = goalTextOf(task.value)
          const parentTask = parentTaskIdOf(task.value)
          const activeCallId = input.toolCallId ?? crypto.randomUUID()
          const callMeta: GatewayHandleCallMeta = {
            "outer/task": input.taskId,
            "outer/space": input.spaceId,
            "outer/call": activeCallId,
          }
          if (parentTask !== undefined)
            callMeta["outer/parent_task"] = parentTask
          if (task.value.title !== undefined)
            callMeta["outer/task_title"] = task.value.title
          if (goalText !== undefined) callMeta["outer/task_goal"] = goalText
          const activeKey = `${server.key}\u0000${activeCallId}`
          activePluginDataCalls.set(activeKey, {
            taskId: input.taskId,
            spaceId: input.spaceId,
            personId: input.personId,
          })
          yield* afterAttaches({ server, taskId: input.taskId })
          const raw = yield* server.client
            .request("tools/call", {
              name: input.toolName,
              arguments: input.args,
              _meta: Schema.decodeUnknownSync(Schema.JsonObject)(callMeta),
            })
            .pipe(
              Effect.timeout(CALL_TIMEOUT),
              Effect.ensuring(
                Effect.sync(() => activePluginDataCalls.delete(activeKey)),
              ),
            )
          const parsed = Option.getOrUndefined(decodeToolCallResult(raw))
          if (parsed === undefined)
            return yield* Effect.fail(
              new Error(
                `${offer.name} answered ${input.toolName} in a shape Outer does not read.`,
              ),
            )
          if (parsed.isError !== true && parsed._meta !== undefined) {
            const meta = Option.getOrUndefined(
              decodeHandleMeta(parsed._meta[HANDLE_META]),
            )
            if (meta !== undefined)
              yield* applyHandleMeta({ server, task: task.value, meta })
          }
          return Option.some({
            content: parsed.content,
            ...(parsed.structuredContent === undefined
              ? {}
              : { structuredContent: parsed.structuredContent }),
            isError: parsed.isError ?? false,
          })
        }),

      runGatewayHandleCommand: (input) =>
        Effect.gen(function* () {
          const offers = yield* offersFor(input.personId)
          const offer = offers.find((candidate) =>
            candidate.commands.some((cmd) => cmd.command === input.command),
          )
          if (offer === undefined) return Option.none()
          const server = yield* gatewayServerFor(
            input.personId,
            input.spaceId,
            offer,
          )
          const activeCallId = crypto.randomUUID()
          const activeKey = `${server.key}\u0000${activeCallId}`
          activePluginDataCalls.set(activeKey, {
            taskId: null,
            spaceId: input.spaceId,
            personId: input.personId,
          })
          const raw = yield* server.client
            .request(PLUGIN_COMMAND_MCP_METHOD, {
              argv: [...input.argv],
              person: input.personId,
              call: activeCallId,
            })
            .pipe(
              Effect.timeout(CALL_TIMEOUT),
              Effect.ensuring(
                Effect.sync(() => activePluginDataCalls.delete(activeKey)),
              ),
            )
          const answered = Option.getOrUndefined(decodeCommandAnswer(raw))
          if (answered === undefined)
            return Option.some<GatewayHandleCommandResult>({
              handled: false,
              exitCode: 1,
              output: `${offer.name} answered the command in an unexpected shape.`,
            })
          return Option.some({
            handled: answered.handled,
            exitCode: answered.exitCode ?? 0,
            output: answered.output ?? "",
          })
        }),

      contextForAttemptStart: (input) =>
        Option.isNone(database)
          ? Effect.succeed(undefined)
          : Effect.gen(function* () {
              const attached = yield* liveGatewayHandlesOfTask(
                database.value,
                input.taskId,
              ).pipe(Effect.orElseSucceed(() => []))
              if (attached.length === 0) return undefined
              const parts: Array<string> = []
              for (const row of attached) {
                const server = yield* liveServerForHandle(row.handle)
                if (server === undefined || !server.handles.initialContext)
                  continue
                if (handlesNeedAfterHook(server.handles))
                  hookedTasks.add(input.taskId)
                yield* afterAttaches({
                  server,
                  handleId: row.handle.handleId,
                  taskId: input.taskId,
                })
                const answer = yield* server.client
                  .request(HANDLE_CONTEXT_MCP_METHOD, {
                    handleId: row.handle.handleId,
                    taskId: input.taskId,
                    attemptId: input.attemptId,
                    turn: input.turn,
                  })
                  .pipe(
                    Effect.timeoutOption(CONTEXT_TIMEOUT),
                    Effect.orElseSucceed(() => Option.none<Schema.Json>()),
                  )
                const decoded = Option.flatMap(answer, decodeContextAnswer)
                const content = Option.getOrUndefined(decoded)?.content?.trim()
                if (content !== undefined && content.length > 0)
                  parts.push(content)
              }
              return parts.length === 0 ? undefined : parts.join("\n\n")
            }),

      hasHookWork: (taskId) =>
        Effect.gen(function* () {
          if (hookedTasks.has(taskId)) return true
          if (Option.isNone(database)) return false
          const attached = yield* liveGatewayHandlesOfTask(
            database.value,
            taskId,
          ).pipe(Effect.orElseSucceed(() => []))
          if (attached.length === 0) return false
          for (const row of attached) {
            const server = yield* liveServerForHandle(row.handle)
            if (server !== undefined && handlesNeedAfterHook(server.handles)) {
              hookedTasks.add(taskId)
              return true
            }
          }
          return false
        }),

      drainTrailers: (taskId, operationId) =>
        notices.drain(taskId, operationId ?? crypto.randomUUID()),

      flushTrailersOnAttemptEnd: notices.flush,

      observeToolActivity: (input) =>
        Option.isNone(database)
          ? Effect.void
          : Effect.gen(function* () {
              const attached = yield* liveGatewayHandlesOfTask(
                database.value,
                input.taskId,
              ).pipe(Effect.orElseSucceed(() => []))
              if (attached.length === 0) {
                hookedTasks.delete(input.taskId)
                return
              }
              const paths = observedPaths(input.input)
              const task = paths.length
                ? Option.getOrUndefined(yield* queries.getTask(input.taskId))
                : undefined
              const view =
                task && !restrictedTask(task)
                  ? yield* fileView(task).pipe(
                      Effect.orElseSucceed(() => undefined),
                    )
                  : undefined
              const files = view ? activeFiles(paths, view) : []
              const names = paths.flatMap((item) =>
                typeof item === "string" ? [item] : [],
              )
              const write =
                WRITE_TOOL_NAME_PATTERN.test(input.toolName) ||
                (typeof input.input.action === "string" &&
                  WRITE_TOOL_NAME_PATTERN.test(input.input.action))
              for (const row of attached) {
                const server = yield* liveServerForHandle(row.handle)
                if (server === undefined) continue
                const observesFiles =
                  server.handles.observe.includes("files") &&
                  (files.length > 0 || names.length > 0)
                const observesCalls =
                  server.handles.observe.includes("tool_calls")
                if (!observesFiles && !observesCalls) continue
                yield* server.client.notify(HANDLE_ACTIVITY_MCP_METHOD, {
                  handleId: row.handle.handleId,
                  taskId: input.taskId,
                  kind: observesFiles ? "files" : "tool_calls",
                  toolName: input.toolName,
                  ...(names.length > 0 && { paths: names }),
                  ...(observesFiles && files.length > 0 && { files }),
                  write,
                })
              }
            }).pipe(Effect.ignore),

      onTaskStopped: (taskId, reason) =>
        Effect.gen(function* () {
          yield* notices.clear({ taskId })
          yield* detachMatchingHandles({
            taskId,
            detachReason: reason,
            notifyReason: "stopped",
            include: (row) =>
              row.attachment.releaseOn === "attempt_stop" &&
              (row.handle.locationKind === "gateway" ||
                row.handle.serverId === OUTER_JOB_HANDLE_SERVER_ID),
          })
        }),

      onTaskSettling: (taskId) =>
        Effect.gen(function* () {
          yield* notices.clear({ taskId })
          yield* detachMatchingHandles({
            taskId,
            detachReason: "settled",
            notifyReason: "settled",
            include: (row) =>
              row.handle.locationKind === "gateway" && !row.handle.blocksSettle,
          })
          if (Option.isSome(database)) {
            const remaining = yield* liveGatewayHandlesOfTask(
              database.value,
              taskId,
            ).pipe(Effect.orElseSucceed(() => []))
            if (remaining.length === 0) hookedTasks.delete(taskId)
          }
        }),

      onTaskEnded: (taskId, reason) =>
        Effect.gen(function* () {
          yield* notices.clear({ taskId })
          hookedTasks.delete(taskId)
          yield* detachMatchingHandles({
            taskId,
            detachReason: reason,
            notifyReason: reason,
            include: (row) =>
              row.handle.locationKind === "gateway" ||
              row.handle.serverId === OUTER_PORT_HANDLE_SERVER_ID ||
              row.handle.serverId === OUTER_JOB_HANDLE_SERVER_ID,
          })
        }),

      retirePluginInSpace: (input) =>
        Effect.gen(function* () {
          const genKey = pluginRetireKey(input.spaceId, input.pluginId)
          retireGenerations.set(
            genKey,
            (retireGenerations.get(genKey) ?? 0) + 1,
          )
          const pendingStarts = [...starting.values()].filter(
            (entry) =>
              entry.spaceId === input.spaceId &&
              entry.pluginId === input.pluginId,
          )
          for (const entry of pendingStarts) {
            starting.delete(entry.key)
            yield* Fiber.interrupt(entry.fiber).pipe(Effect.ignore)
          }
          const matching = [...servers.values()].filter(
            (server) =>
              server.spaceId === input.spaceId &&
              server.pluginId === input.pluginId,
          )
          const now = yield* Clock.currentTimeMillis
          if (Option.isSome(database)) {
            const closedHandles = yield* closeHandlesOfPluginInSpace(
              database.value,
              {
                pluginId: input.pluginId,
                spaceId: input.spaceId,
                reason: input.reason,
                atMillis: now,
              },
            ).pipe(Effect.orElseSucceed(() => []))
            const unblockedTasks = closedHandles.flatMap((closed) =>
              closed.blocksSettle ? closed.detachedTaskIds : [],
            )
            if (unblockedTasks.length > 0)
              yield* releaseIfUnblocked(unblockedTasks)
            for (const closed of closedHandles) {
              yield* clearTrailersForHandle(closed.serverId, closed.handleId)
              for (const server of matching) {
                if (server.serverId !== closed.serverId) continue
                yield* inHandleOrder({
                  server,
                  handleId: closed.handleId,
                  asks: server.client
                    .request(HANDLE_CLOSED_MCP_METHOD, {
                      handleId: closed.handleId,
                      reason: input.reason,
                    })
                    .pipe(Effect.timeout(LIFECYCLE_TIMEOUT), Effect.ignore),
                }).pipe(Effect.flatMap(Deferred.await))
              }
            }
          }
          for (const server of matching) {
            servers.delete(server.key)
            yield* server.client.close.pipe(Effect.ignore)
            yield* Scope.close(server.scope, Exit.void).pipe(Effect.ignore)
          }
        }),
    }

    return HandleService.of(
      yield* routeGatewayHandles(api, (task, serverId) =>
        Effect.gen(function* () {
          const { personId, spaceId } = task.identity
          const offer = yield* offerForServer(personId, serverId)
          if (
            !offer ||
            offer.handles.routing !== "origin" ||
            !offer.source.artifactFingerprint ||
            offer.resolved.releaseOn !== "task_end" ||
            offer.resolved.blocksSettle ||
            offer.resolved.notify.includes("interrupt") ||
            !sourceAppliesInSpace(offer.source, { spaceId, person: personId })
          )
            return undefined
          return {
            serverId: offer.serverId,
            pluginId: offer.pluginId,
            fingerprint: offer.source.artifactFingerprint,
            argument: offer.resolved.argument,
            list: offer.resolved.list,
            tools: offer.tools,
            routable:
              offer.tools.length > 0 &&
              offer.tools.every((toolName) => {
                const policy = managedToolExecution(
                  [offer.source],
                  offer.serverId,
                  toolName,
                )
                return (
                  !policy || (policy.route === "handle" && !policy.localOnly)
                )
              }),
          }
        }),
      ),
    )
  }),
)
