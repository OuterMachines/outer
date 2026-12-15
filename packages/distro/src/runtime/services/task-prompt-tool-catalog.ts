import { JournalReader } from "#outer/journal/read"
import {
  publicBudgetUse,
  taskBudgetFigures,
} from "#outer/task/resources/task-budgets"
import { UserBudgetPolicyService } from "#outer/task/resources/user-budget-policy-service"
import { transcriptSourceOf } from "#outer/conversation/transcript-source"
import {
  historyCallableHandler,
  historyPublishedCallables,
  isHistoryCallable,
} from "#outer/history/history-callables"
import { HistoryQuery } from "#outer/history/history-query"
import {
  recordHistorySpacesRead,
  recordHistoryTasksRead,
} from "#outer/history/history-reads"
import { History } from "#outer/history/history-service"
import { heldElsewhereOf } from "#outer/conversation/held-elsewhere"
import { resolveSpaceOwner } from "#outer/spaces/task-space-access"
import { runnerReadOnlyCommand } from "#outer/task/invocation/runtime/place-runner-service"
import { personRef } from "@outer/gate/contracts/context-identity"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import type { TaskView } from "@outer/gate/contracts/task"
import { SpaceRulesStore, type SpaceRulesApi } from "#outer/spaces/space-rules"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { EMPTY_SPACE_CALLABLE_ADMISSION_POLICY } from "@outer/gate/contracts/callable-admission"
import { partitionPublishedCallablesForAdmission } from "#outer/spaces/published-callable-admission"
import { attemptWithheldCallablesBlock } from "@outer/gate/contracts/invocation"
import type { PublishedCallable } from "@outer/services/tool"
import { Context, Effect, Layer, Option, Schema } from "effect"
import {
  mcpToolCallerFor,
  type McpToolCallServices,
} from "#outer/apps/services/mcp-service"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import { latestSavedBranchVersionsOf } from "#outer/folders/branch-versions"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  isReadTaskCallable,
  readTaskCallableHandler,
  readTaskPublishedCallables,
} from "#outer/task/queries/callables"
import { privateRootHiddenFrom } from "#outer/spaces/private-root-reader"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { RunningToolCalls } from "#outer/conversation/running-tool-calls"
import { Journal } from "#outer/journal/journal"
import {
  inheritedReadRestriction,
  recordTaskRead,
} from "#outer/task/core/read-restriction"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import { ChannelReceiveSockets } from "#outer/apps/channel-receive-sockets"
import {
  isReceiverCallable,
  receiveMessagesHandler,
  receiverPublishedCallables,
} from "#outer/task/core/channel-receiver"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { taskHeldElsewhere } from "#outer/task/triggers/task-triggers"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  taskRuntimeTenancy,
  taskSpaceTenancyPersonId,
} from "#outer/task/invocation/runtime/task-runtime-context"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import {
  OuterSpacesRepository,
  type OuterSpacesRepositoryApi,
} from "#outer/spaces/repository"
import {
  handedInDependency,
  readDependencyResult,
} from "#outer/task/core/dependency-result-text"
import { taskVerbPublishedCallables } from "#outer/task/composition/task-verb-callables"
import {
  isReviewerToolCallable,
  ReviewerSessions,
  reviewerToolHandler,
  reviewerToolPublishedCallables,
} from "#outer/task/core/reviewer-tools"
import { reviewerOf } from "#outer/task/core/request-review"
import { ComputerAsk } from "#outer/execution-host/computer-ask"
import { awayHolderOf } from "#outer/fleet/away-holder"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { TaskPlaceRuntime } from "#outer/place/runtime"
import { HandleService } from "#outer/handles/service"
import {
  type TaskPromptToolCatalogInput,
  TaskPromptToolCatalogInputSchema,
  TaskPromptToolCatalogResultSchema,
  TaskPromptToolCatalogService,
  type TaskPromptToolDescriptor,
} from "#outer/task/ingress/prompt-tool-catalog"
import {
  type TaskQueryApi,
  TaskQueryService,
} from "#outer/task/queries/service"
import {
  type TaskPublishedToolInvocationHandler,
  TaskPublishedToolRegistry,
} from "#outer/runtime/services/task-callable-invocation"

type DynamicSourcePublisher = Extract<
  PublishedCallable["provenance"]["publisher"],
  { readonly kind: "dynamic_source" }
>

function unique(values: ReadonlyArray<string>) {
  return [...new Set(values)]
}

function errorFromUnknown(error: Schema.Schema.Type<typeof Schema.Unknown>) {
  return error instanceof Error ? error : new Error(String(error))
}

const ContentSummarySchema = Schema.Struct({
  text: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
})

const decodeContentSummary = Schema.decodeUnknownOption(ContentSummarySchema)

function textFromContentItems(
  content: ReadonlyArray<Schema.Schema.Type<typeof Schema.Unknown>>,
) {
  return content.flatMap((item) => {
    const decoded = decodeContentSummary(item)
    if (Option.isNone(decoded)) return []
    const text = decoded.value.text?.trim()
    if (text) return [text]
    const summary = decoded.value.summary?.trim()
    return summary ? [summary] : []
  })
}

const TaskQueryCallableOwnerBindingSchema = Schema.NullOr(
  Schema.Struct({
    ownerPrincipal: OwnerPrincipalRefSchema,
  }),
)

const decodeTaskQueryCallableOwnerBinding = Schema.decodeUnknownEffect(
  TaskQueryCallableOwnerBindingSchema,
)

function taskQueryCallablePort(
  taskQueries: TaskQueryApi,
  database: SqliteGatewayDatabaseService,
) {
  return {
    getTaskForViewer: (input: {
      readonly taskId: string
      readonly personId: string
    }) =>
      viewerVisibleTask({
        ownerPrincipal: personRef(input.personId),
        queries: taskQueries,
        taskId: input.taskId,
        reader: { kind: "person", personId: input.personId },
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(errorFromUnknown),
      ),
    getTaskForIdentity: (
      input: Parameters<TaskQueryApi["getTaskForIdentity"]>[0],
    ) =>
      taskQueries
        .getTaskForIdentity(input)
        .pipe(Effect.mapError(errorFromUnknown)),
    listTaskForIdentity: (
      input: Parameters<TaskQueryApi["listTaskForIdentity"]>[0],
    ) =>
      taskQueries
        .listTaskForIdentity(input)
        .pipe(Effect.mapError(errorFromUnknown)),
    getTaskOwnerBinding: (taskId: string) =>
      taskQueries
        .getTaskOwnerBinding(taskId)
        .pipe(
          Effect.flatMap(decodeTaskQueryCallableOwnerBinding),
          Effect.mapError(errorFromUnknown),
        ),
  }
}

function dedupeCallables(
  callables: ReadonlyArray<PublishedCallable>,
): ReadonlyArray<PublishedCallable> {
  const byAddress = new Map<string, PublishedCallable>()
  for (const callable of callables) {
    byAddress.set(callable.address, callable)
  }
  return [...byAddress.values()]
}

function dynamicPublisherFor(callable: PublishedCallable) {
  const publisher = callable.provenance.publisher
  return publisher.kind === "dynamic_source" ? publisher : null
}

function modelToolDescriptorFor(callable: PublishedCallable) {
  const publisher = dynamicPublisherFor(callable)
  let metadata: TaskPromptToolDescriptor = {
    displayName: callable.displayName ?? callable.name,
  }
  if (publisher) {
    metadata = {
      ...metadata,
      sourceKind: publisher.sourceKind,
      sourceId: publisher.sourceId,
      providerId: publisher.providerId,
      sourceAddress: publisher.sourceAddress,
    }
    if (publisher.sourceKind === "mcp_server") {
      metadata = { ...metadata, serverName: publisher.providerId }
    }
  }
  let descriptor: TaskPromptToolDescriptor = {
    address: callable.address,
    name: callable.name,
    description: callable.description,
    inputSchema: callable.inputSchema,
    visibility: callable.visibility,
    metadata,
  }
  if (callable.effects)
    descriptor = { ...descriptor, effects: callable.effects }
  if (callable.consequence) {
    descriptor = { ...descriptor, consequence: callable.consequence }
  }
  return descriptor
}

function currentMcpServerAdmission(input: {
  readonly rulesStore: Option.Option<SpaceRulesApi>
  readonly task: Option.Option<TaskView>
}) {
  return Effect.gen(function* () {
    if (Option.isNone(input.rulesStore) || Option.isNone(input.task))
      return (_serverId: string) => true
    const store = input.rulesStore.value
    const task = input.task.value
    const view = yield* store.current(task.spaceRef.spaceId).pipe(
      Effect.catchIf(
        (cause) => cause.code === "rules_missing",
        () => Effect.succeed(null),
      ),
    )
    if (view === null) return (_serverId: string) => true
    const current = new Map(
      view.rules.mcpServers.map((server) => [
        server.serverId,
        server.enabled !== false,
      ]),
    )
    return (serverId: string) => current.get(serverId) ?? true
  })
}

function admittedBySpaceMcpServers(
  callables: ReadonlyArray<PublishedCallable>,
  admits: (serverId: string) => boolean,
) {
  return callables.filter((callable) => {
    const publisher = callable.provenance.publisher
    return (
      publisher.kind !== "dynamic_source" ||
      publisher.sourceKind !== "mcp_server" ||
      admits(publisher.sourceId)
    )
  })
}

function resolveCurrentCallableAdmission(input: {
  readonly personId: string
  readonly spaceId: string
  readonly spaces: Option.Option<OuterSpacesRepositoryApi>
  readonly rulesStore: Option.Option<SpaceRulesApi>
  readonly task: Option.Option<TaskView>
}) {
  return Effect.gen(function* () {
    if (Option.isNone(input.spaces)) {
      return yield* Effect.fail(
        new Error("Current Space callable admission is unavailable."),
      )
    }
    const actingPrincipal = personRef(input.personId)
    const space = yield* input.spaces.value
      .getUserSpaceById(actingPrincipal, input.spaceId)
      .pipe(
        Effect.catchIf(
          (cause) => cause.code === "space_owner_mismatch",
          () => Effect.succeed(null),
        ),
      )
    const rules =
      space === null || Option.isNone(input.rulesStore)
        ? null
        : yield* (
            Option.isSome(input.task) &&
            input.task.value.spaceRef.spaceId === space.id
              ? input.rulesStore.value.forTask({
                  spaceId: space.id,
                  pin: input.task.value.rules,
                  standing: input.task.value.standing === true,
                })
              : input.rulesStore.value.current(space.id)
          ).pipe(
            Effect.map((view): SpaceRules | null => view.rules),
            Effect.catchIf(
              (cause) => cause.code === "rules_missing",
              () => Effect.succeed(null),
            ),
          )
    return (
      rules?.policies.callableAdmission ?? EMPTY_SPACE_CALLABLE_ADMISSION_POLICY
    )
  })
}

/**
 * The callables this Task's prompt may offer, and the ones a visibility policy
 * kept from it.
 *
 * The withheld list is returned beside the visible one rather than being
 * reconstructed by a caller differencing two lists — a caller that never saw the
 * excluded callable cannot difference anything. It is EMPTY-AND-PRESENT where no
 * policy excluded anything, which is the distinction the Task page reads: "we
 * recorded that nothing was withheld" is a different claim from "nobody looked".
 */
function resolveConfiguredCallables(input: {
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly dynamicCallables: ReadonlyArray<PublishedCallable>
  readonly spaces: Option.Option<OuterSpacesRepositoryApi>
  readonly rulesStore: Option.Option<SpaceRulesApi>
  readonly task: Option.Option<TaskView>
}) {
  return Effect.gen(function* () {
    const partition = yield* partitionPublishedCallablesForAdmission({
      callables: input.dynamicCallables,
      policy: yield* resolveCurrentCallableAdmission(input),
      personId: input.personId,
      spaceSlug: input.spaceSlug,
      packageRevisions: new Map(),
    })
    return {
      callables: partition.visible,
      withheldCallables: partition.withheld,
    }
  })
}

function mcpResultSummary(result: {
  readonly content: ReadonlyArray<unknown>
}) {
  const text = textFromContentItems(result.content).join("\n").trim()
  if (text) return text
  return JSON.stringify(result.content)
}

function mcpToolHandler(input: {
  readonly mcpCallServices: Context.Context<McpToolCallServices>
  readonly spaceUserIdForTask: (
    task: StoredTask,
  ) => Effect.Effect<string, Error>
  readonly spaceSlugOf: (spaceId: string) => Effect.Effect<string, Error>
  readonly publisher: DynamicSourcePublisher
}): TaskPublishedToolInvocationHandler {
  return (invocation) =>
    Effect.gen(function* () {
      const callMcpTool = mcpToolCallerFor({
        personId: yield* input.spaceUserIdForTask(invocation.task),
        services: input.mcpCallServices,
      })
      return yield* callMcpTool({
        spaceSlug: yield* input.spaceSlugOf(invocation.task.identity.spaceId),
        serverId: input.publisher.sourceId,
        toolName: invocation.callable.name,
        arguments: { ...invocation.arguments },
        attempt: {
          attemptId: invocation.caller.attemptId,
          grantId: invocation.caller.grantId,
        },
      })
    }).pipe(
      Effect.map((result) => ({
        summary:
          mcpResultSummary(result) ||
          `Executed MCP tool ${input.publisher.sourceId}.${invocation.callable.name}.`,
        evidenceRefs: [],
        output: {
          serverId: input.publisher.sourceId,
          toolName: invocation.callable.name,
          content: result.content,
          isError: result.isError,
        },
      })),
      Effect.flatMap((output) =>
        output.output.isError
          ? Effect.fail(new Error(output.summary))
          : Effect.succeed(output),
      ),
    )
}

export const taskPromptToolCatalogRuntimeLayer = Layer.effect(
  TaskPromptToolCatalogService,
  Effect.gen(function* () {
    const appTools = yield* Effect.serviceOption(OuterAppToolProviderRegistry)
    const mcpRuntime = yield* Effect.serviceOption(OuterMcpRuntime)
    const publishedTools = yield* Effect.serviceOption(
      TaskPublishedToolRegistry,
    )
    const taskQueries = yield* Effect.serviceOption(TaskQueryService)
    const contextIdentities = yield* Effect.serviceOption(
      ContextIdentityPersistenceRepository,
    )
    const withContextIdentities = <A, E>(effect: Effect.Effect<A, E>) =>
      Option.isSome(contextIdentities)
        ? effect.pipe(
            Effect.provideService(
              ContextIdentityPersistenceRepository,
              contextIdentities.value,
            ),
          )
        : effect
    const spaceUserIdForTask = (task: StoredTask) =>
      Option.isNone(taskQueries)
        ? Effect.succeed(task.identity.personId)
        : withContextIdentities(
            taskSpaceTenancyPersonId({
              task,
              ownerBinding: taskQueries.value.getTaskOwnerBinding,
            }),
          ).pipe(Effect.mapError(errorFromUnknown))
    const folderRepository = yield* Effect.serviceOption(SpaceFolderRepository)
    const spaces = yield* Effect.serviceOption(OuterSpacesRepository)
    const rulesStore = yield* Effect.serviceOption(SpaceRulesStore)
    const sqliteDatabase = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const conversations = yield* Effect.serviceOption(ConversationReader)
    const journal = yield* Effect.serviceOption(Journal)
    const runningToolCalls = yield* Effect.serviceOption(RunningToolCalls)
    const history = yield* Effect.serviceOption(History)
    const journalReader = yield* Effect.serviceOption(JournalReader)
    const historyQuery = yield* Effect.serviceOption(HistoryQuery)
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    const receiveSockets = yield* Effect.serviceOption(ChannelReceiveSockets)
    const placeRuntime = yield* Effect.serviceOption(TaskPlaceRuntime)
    const handles = yield* Effect.serviceOption(HandleService)
    const reviewerSessions = yield* Effect.serviceOption(ReviewerSessions)
    const mcpCallServices = yield* Effect.context<McpToolCallServices>()
    const budgetPolicies = yield* Effect.serviceOption(UserBudgetPolicyService)
    const awayContext = yield* Effect.context<
      ComputerAsk | ComputerAvailability | OuterComputerPairingRepository
    >()
    const spaceSlugOf = (spaceId: string) =>
      Option.isNone(sqliteDatabase)
        ? Effect.fail(
            new Error("Task prompt callable discovery needs the Space store."),
          )
        : resolveSpaceOwner(spaceId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqliteDatabase.value),
            Effect.map((space) => space.spaceSlug),
            Effect.mapError((cause) => new Error(cause.message)),
          )

    const registerCallable = (callable: PublishedCallable) =>
      Effect.gen(function* () {
        if (Option.isNone(publishedTools)) return
        const publisher = dynamicPublisherFor(callable)
        if (!publisher) return
        if (
          publisher.sourceKind === "runtime_provider" &&
          Option.isSome(taskQueries) &&
          Option.isSome(sqliteDatabase) &&
          Option.isSome(localComputer) &&
          Option.isSome(receiveSockets) &&
          isReceiverCallable(callable)
        ) {
          const queries = taskQueries.value
          const database = sqliteDatabase.value
          const receive = receiveMessagesHandler({
            database,
            person: spaceUserIdForTask,
            task: (taskId) =>
              queries
                .getTask(taskId)
                .pipe(Effect.orElseSucceed(() => Option.none())),
            seat: (taskId) =>
              taskHeldElsewhere(taskId).pipe(
                Effect.map((held) =>
                  held ? ("elsewhere" as const) : ("here" as const),
                ),
                Effect.provideService(SqliteGatewayDatabase, database),
                Effect.provideService(
                  LocalComputerIdentity,
                  localComputer.value,
                ),
                Effect.orElseSucceed(() => "here" as const),
              ),
          })
          yield* publishedTools.value.register({
            callable,
            invoke: (invocation) =>
              receive(invocation).pipe(
                Effect.provideService(
                  ChannelReceiveSockets,
                  receiveSockets.value,
                ),
              ),
          })
          return
        }
        if (
          publisher.sourceKind === "runtime_provider" &&
          Option.isSome(taskQueries) &&
          Option.isSome(reviewerSessions) &&
          isReviewerToolCallable(callable)
        ) {
          const queries = taskQueries.value
          const handle = reviewerToolHandler({
            sessions: reviewerSessions.value,
            task: (taskId) =>
              queries.getTask(taskId).pipe(Effect.mapError(errorFromUnknown)),
            dependents: (taskId) =>
              queries
                .listTaskDependingOn(taskId)
                .pipe(Effect.mapError(errorFromUnknown)),
            sessionOf: (taskId) =>
              Option.isNone(placeRuntime)
                ? Effect.succeed(null)
                : placeRuntime.value.liveSession(taskId),
            runnerCommand: runnerReadOnlyCommand,
          })
          yield* publishedTools.value.register({
            callable,
            invoke: handle,
          })
          return
        }
        if (
          publisher.sourceKind === "mcp_server" ||
          publisher.sourceKind === "app_socket_provider"
        ) {
          yield* publishedTools.value.register({
            callable,
            invoke: mcpToolHandler({
              mcpCallServices,
              spaceUserIdForTask,
              spaceSlugOf,
              publisher,
            }),
          })
        }
        if (
          publisher.sourceKind === "runtime_provider" &&
          Option.isSome(history) &&
          Option.isSome(historyQuery) &&
          Option.isSome(taskQueries) &&
          Option.isSome(sqliteDatabase) &&
          Option.isSome(conversations) &&
          Option.isSome(journal) &&
          isHistoryCallable(callable)
        ) {
          const readsWith = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            effect.pipe(
              Effect.provideService(TaskQueryService, taskQueries.value),
              Effect.provideService(ConversationReader, conversations.value),
              Effect.provideService(Journal, journal.value),
              Effect.provideService(
                SqliteGatewayDatabase,
                sqliteDatabase.value,
              ),
              Effect.mapError(
                (cause) =>
                  new Error(
                    "This read of another Space could not be recorded, so it was refused.",
                    { cause },
                  ),
              ),
            )
          yield* publishedTools.value.register({
            callable,
            invoke: historyCallableHandler({
              run: historyQuery.value.run,
              readableSpaces: history.value.readableSpaces,
              recordTasksRead: (input) =>
                readsWith(recordHistoryTasksRead(input)),
              recordSpacesRead: (input) =>
                readsWith(recordHistorySpacesRead(input)),
            }),
          })
        }
        if (
          publisher.sourceKind === "runtime_provider" &&
          Option.isSome(taskQueries) &&
          Option.isSome(sqliteDatabase) &&
          Option.isSome(folderRepository) &&
          Option.isSome(conversations) &&
          Option.isSome(journal) &&
          Option.isSome(journalReader) &&
          Option.isSome(runningToolCalls) &&
          isReadTaskCallable(callable)
        ) {
          yield* publishedTools.value.register({
            callable,
            invoke: readTaskCallableHandler({
              away: (task) =>
                awayHolderOf(task).pipe(
                  Effect.provide(awayContext),
                  Effect.orElseSucceed(() => Option.none()),
                ),
              handles: Option.isSome(handles)
                ? handles.value.listTaskHandles
                : undefined,
              latestSavedVersion: (taskId) =>
                latestSavedBranchVersionsOf(taskId).pipe(
                  Effect.provideService(
                    SqliteGatewayDatabase,
                    sqliteDatabase.value,
                  ),
                  Effect.orElseSucceed(() => []),
                ),
              budgets: (taskId) =>
                taskBudgetFigures(taskId).pipe(
                  Effect.map((figures) => publicBudgetUse(figures)),
                  Effect.provideService(
                    SqliteGatewayDatabase,
                    sqliteDatabase.value,
                  ),
                  Option.isSome(budgetPolicies)
                    ? Effect.provideService(
                        UserBudgetPolicyService,
                        budgetPolicies.value,
                      )
                    : (unprovided) => unprovided,
                  Effect.orElseSucceed(() => []),
                ),
              taskQueries: taskQueryCallablePort(
                taskQueries.value,
                sqliteDatabase.value,
              ),
              conversations: conversations.value,
              transcripts: {
                read: ({ taskId, personId }) =>
                  transcriptSourceOf({ taskId, personId }).pipe(
                    Effect.provideService(JournalReader, journalReader.value),
                    Effect.provideService(
                      ConversationReader,
                      conversations.value,
                    ),
                    Effect.provideService(
                      SqliteGatewayDatabase,
                      sqliteDatabase.value,
                    ),
                    Effect.mapError(
                      (cause) =>
                        new Error(
                          `The transcript of Task ${taskId} could not be read here: ${cause.message}`,
                          { cause },
                        ),
                    ),
                  ),
                recordRead: (read) =>
                  Effect.gen(function* () {
                    const { added } = yield* inheritedReadRestriction({
                      taskId: read.taskId,
                      spaceId: read.spaceId,
                      fromTaskIds: [read.fromTaskId],
                    })
                    yield* recordTaskRead({
                      taskId: read.taskId,
                      spaceIds: added,
                    })
                  }).pipe(
                    Effect.provideService(TaskQueryService, taskQueries.value),
                    Effect.provideService(
                      ConversationReader,
                      conversations.value,
                    ),
                    Effect.provideService(Journal, journal.value),
                    Effect.provideService(
                      SqliteGatewayDatabase,
                      sqliteDatabase.value,
                    ),
                    Effect.mapError(
                      (cause) =>
                        new Error(
                          "This read of another Space could not be recorded, so it was refused.",
                          { cause },
                        ),
                    ),
                  ),
                running: runningToolCalls.value.ofTask,
                latestAssistantText: runningToolCalls.value.latestTextOfTask,
                heldElsewhere: (items) =>
                  heldElsewhereOf(items).pipe(
                    Effect.provideService(
                      SqliteGatewayDatabase,
                      sqliteDatabase.value,
                    ),
                  ),
              },
              evidence: taskEvidenceOf(sqliteDatabase.value),
              folders: folderRepository.value,
              privateRootHidden: (input) =>
                withContextIdentities(
                  privateRootHiddenFrom(input).pipe(
                    Effect.provideService(
                      SqliteGatewayDatabase,
                      sqliteDatabase.value,
                    ),
                  ),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new Error(
                        "Whether the task is private to another member could not be read.",
                        { cause },
                      ),
                  ),
                ),
              results: {
                read: ({ task, dependency, value }) =>
                  readDependencyResult(
                    value === undefined
                      ? { task, dependency }
                      : { task, dependency, value },
                  ).pipe(
                    Effect.provideService(
                      SqliteGatewayDatabase,
                      sqliteDatabase.value,
                    ),
                    Effect.mapError(
                      (cause) =>
                        new Error("The dependency result could not be read.", {
                          cause,
                        }),
                    ),
                  ),
                handedIn: ({ taskId, releaseRef }) =>
                  Effect.gen(function* () {
                    const task = yield* taskQueries.value.getTask(taskId)
                    if (Option.isNone(task)) return Option.none()
                    return yield* handedInDependency({
                      task: task.value,
                      releaseRef,
                    })
                  }).pipe(
                    Effect.provideService(
                      SqliteGatewayDatabase,
                      sqliteDatabase.value,
                    ),
                    Effect.mapError(
                      (cause) =>
                        new Error(
                          "The dependency result handed to this Attempt could not be found.",
                          { cause },
                        ),
                    ),
                  ),
              },
            }),
          })
        }
      })

    yield* Effect.forEach(
      [...readTaskPublishedCallables(), ...historyPublishedCallables()],
      registerCallable,
      { concurrency: "unbounded" },
    )

    const currentForTask = (rawInput: TaskPromptToolCatalogInput) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(
          TaskPromptToolCatalogInputSchema,
          { onExcessProperty: "error" },
        )(rawInput)
        const input = {
          ...decoded,
          spaceSlug: yield* spaceSlugOf(decoded.spaceId),
        }
        const promptTask = Option.isSome(taskQueries)
          ? yield* taskQueries.value.getTask(input.taskId)
          : Option.none()
        if (
          Option.isSome(promptTask) &&
          (promptTask.value.identity.personId !== input.personId ||
            promptTask.value.identity.spaceId !== input.spaceId)
        ) {
          return yield* Effect.fail(
            new Error(
              "Task prompt callable discovery identity does not match the server-owned Task.",
            ),
          )
        }
        const promptTaskOwner =
          Option.isSome(promptTask) && Option.isSome(taskQueries)
            ? yield* taskQueries.value.getTaskOwnerBinding(
                promptTask.value.taskId,
              )
            : null
        if (Option.isSome(promptTask) && promptTaskOwner === null) {
          return yield* Effect.fail(
            new Error(
              "Task prompt callable discovery requires the exact root Task tenancy owner for the server-owned Task.",
            ),
          )
        }
        const spacePersonId =
          Option.isSome(promptTask) && promptTaskOwner
            ? (yield* withContextIdentities(
                taskRuntimeTenancy({
                  task: promptTask.value,
                  ownerPrincipal: promptTaskOwner.ownerPrincipal,
                }),
              )).request.personId
            : input.personId
        const appCallables =
          Option.isSome(appTools) && appTools.value.listPublishedCallables
            ? yield* appTools.value.listPublishedCallables({
                personId: spacePersonId,
                spaceSlug: input.spaceSlug,
                spaceId: input.spaceId,
              })
            : []
        const mcpCallables =
          Option.isSome(mcpRuntime) && mcpRuntime.value.listPublishedCallables
            ? admittedBySpaceMcpServers(
                yield* mcpRuntime.value.listPublishedCallables({
                  personId: spacePersonId,
                  spaceId: input.spaceId,
                  spaceSlug: input.spaceSlug,
                }),
                yield* currentMcpServerAdmission({
                  rulesStore,
                  task: promptTask,
                }),
              )
            : []
        const dynamicCallables = dedupeCallables([
          ...mcpCallables,
          ...appCallables,
        ])
        const configuredInput: Parameters<
          typeof resolveConfiguredCallables
        >[0] = {
          personId: spacePersonId,
          spaceId: input.spaceId,
          spaceSlug: input.spaceSlug,
          dynamicCallables,
          spaces,
          rulesStore,
          task: promptTask,
        }
        const configured = yield* resolveConfiguredCallables(configuredInput)
        const reviews =
          Option.isSome(promptTask) && Option.isSome(taskQueries)
            ? (yield* taskQueries.value.listTaskDependingOn(
                promptTask.value.taskId,
              )).some((dependent) => Option.isSome(reviewerOf(dependent))) ||
              (Option.isSome(reviewerSessions) &&
                Option.isSome(
                  yield* reviewerSessions.value.scored(promptTask.value.taskId),
                ))
            : false
        const taskGraphCallables = [
          ...taskVerbPublishedCallables(),
          ...readTaskPublishedCallables(),
          ...historyPublishedCallables(),
          ...(reviews ? reviewerToolPublishedCallables() : []),
          ...receiverPublishedCallables(promptTask),
        ]
        const publishedCallables = dedupeCallables([
          ...configured.callables,
          ...taskGraphCallables,
        ])
        return {
          publishedCallables,
          withheldCallables: configured.withheldCallables,
        }
      }).pipe(Effect.mapError(errorFromUnknown))

    return TaskPromptToolCatalogService.of({
      currentForTask: (input) =>
        currentForTask(input).pipe(
          Effect.map((current) => current.publishedCallables),
        ),
      listForTaskPrompt: (input) =>
        Effect.gen(function* () {
          const { publishedCallables, withheldCallables } =
            yield* currentForTask(input)
          yield* Effect.forEach(publishedCallables, registerCallable, {
            concurrency: "unbounded",
          })
          const providerRefs = unique(
            publishedCallables.flatMap((callable) => {
              const publisher = dynamicPublisherFor(callable)
              return publisher ? [publisher.providerId] : []
            }),
          )
          return yield* Schema.decodeUnknownEffect(
            TaskPromptToolCatalogResultSchema,
          )({
            publishedCallables,
            modelToolDescriptors: publishedCallables.map(
              modelToolDescriptorFor,
            ),
            providerRefs,
            // Bounded here, at the edge the runtime hands the catalog to the
            // scheduler, rather than inside discovery: the bound protects the
            // RECORD an invocation carries, not the internal list.
            withheldCallables: attemptWithheldCallablesBlock({
              entries: withheldCallables,
            }),
          })
        }).pipe(Effect.mapError(errorFromUnknown)),
    })
  }),
)
