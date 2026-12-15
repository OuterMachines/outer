import { TaskJobCancelRequestSchema } from "@outer/gate/contracts/space-resources/job-peer"
import {
  publicBudgetUse,
  taskBudgetFigures,
} from "#outer/task/resources/task-budgets"
import { cancelTaskJob } from "#outer/execution-host/task-job-control"
import {
  OfflineTaskOwner,
  supportsOfflineTasks,
} from "#outer/lead/offline-task"
import { LeadConnections } from "#outer/lead/lead-connections"
import { leadGrantedOfflineAccess } from "#outer/lead/offline-grants"
import { TaskHolders } from "#outer/lead/task-holders"
import { PersonWaitsForLead } from "#outer/lead/person-waits"
import { withParkedCommandsReadFor } from "#outer/fleet/away-holder"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { COMPUTER_REMOVED } from "#outer/computers/removed-computer-starts"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import {
  type ContextIdentityRef,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { readAttempt } from "#outer/execution-core/rows"
import { TaskCreateSchema } from "@outer/gate/contracts/task-graph"
import {
  TASK_VERB_COMMAND_SCHEMA_VERSION,
  type TaskVerbCommand,
} from "@outer/gate/contracts/task-commands"
import {
  TaskControlRequestSchema,
  TaskEndWaitRequestSchema,
  TaskTurnRequestSchema,
} from "@outer/gate/contracts/gateway-api-operation-schemas"
import { requestPersonTaskVerb } from "#outer/roots/task-command-relay"
import { endTaskWaitAsPerson } from "#outer/task/triggers/person-ends-wait"
import {
  readIdleCompactionAsPerson,
  setIdleCompactionAsPerson,
} from "#outer/task/core/idle-compaction-mode"
import { TaskIdleCompactionRequestSchema } from "@outer/gate/contracts/task-idle-compaction"
import { createTaskForPerson } from "#outer/task/composition/task-create-person"
import { sentByPerson } from "#outer/conversation/typed-by-person"
import { listSharedSpaceMemberRoots } from "#outer/roots/shared-space-visibility"
import {
  outerTaskAddress,
  type OwnerPrincipalRef,
  UsersAuthService,
  type TaskExportSelection,
  type TaskView,
} from "@outer/gate"
import { projectTaskToolCalls } from "@outer/gate/contracts/evidence"
import {
  PERSON_TASK_ATTEMPTS_SHOWN,
  PERSON_TASK_OUTPUTS_SHOWN,
  personTaskAttempt,
  personTaskListItem,
  type DeferredTaskSummary,
  TASK_ATTEMPTS_PAGE_MOST,
  TASK_OUTPUTS_PAGE_MOST,
  TaskAttemptsPageSchema,
  type TaskReader,
  TaskStatusSchema,
} from "@outer/gate/contracts/task"
import { TASK_TRANSCRIPT_PAGE_MOST } from "@outer/gate/contracts/task-transcript"
import {
  NO_TASK_CONTENT,
  PERSON_TASK_WINDOW,
} from "#outer/task/projections/content"
import {
  readTaskOutputs as readTaskOutputsOf,
  taskOutputPage,
} from "#outer/task/outputs/task-outputs"
import {
  GatewayTaskViewsInputSchema,
  GatewayTaskThreadsInputSchema,
} from "@outer/gate/contracts/gateway-api-tasks-schemas"
import { Effect, Layer, Option, Result, Schema } from "effect"
import {
  requireTaskControlAuthorPrincipal,
  viewerAuthorsTask,
  type TaskControlOperation,
} from "#outer/task/authority/task-control-author"
import { taskToolCallRecords } from "#outer/conversation/tool-call-record"
import {
  taskThreads,
  taskTranscript,
  ThreadCursorInvalid,
} from "#outer/conversation/task-transcript"
import { JournalReadRefused } from "#outer/journal/read"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { messageFileVisibleTo } from "#outer/gateway/http/routes/message-file-playback"
import { messageFileHere } from "#outer/conversation/message-file-fetch"
import { messageFileBaseName } from "#outer/conversation/turn-attachments"
import { HttpServerResponse } from "effect/http"
import { base64OfBytes } from "#outer/shared/base64"
import {
  MESSAGE_DIFF_FILE_MAXIMUM_BYTES,
  MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES,
  type StoredMessageFile,
} from "@outer/gate/contracts/task-files"
import { messageDiff } from "#outer/conversation/message-file-diff"
import { reopenThread, ThreadOpen } from "#outer/task/ingress/thread-reopen"
import { turnRefusalResponse } from "#outer/gateway/http/routes/turns"
import type { JournalHistoryReader } from "#outer/journal/read"
import {
  OuterTaskExportService,
  outerTaskExportAuthorityPolicyLayer,
  outerTaskExportServiceLayer,
  type TaskExportInput,
} from "#outer/task/composition/export-service"
import {
  namedTaskRefusalResponse,
  routeSpaceIds,
  routeNamedTask,
  viewerReadsCandidate,
} from "#outer/gateway/http/routes/task-short-id"
import {
  type TaskQueryApi,
  TaskQueryService,
} from "#outer/task/queries/service"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"
import {
  badRequest,
  forbidden,
  headersFor,
  jsonResponse,
  notFound,
  notReady,
  ok,
  readJsonBody,
  outgoingPersonTaskSpaceView,
  outgoingPersonTaskView,
  taskReaderOf,
  outgoingTaskAttempts,
  refusal,
} from "#outer/gateway/http/responses"
import {
  callRemoteRoom,
  findJoinedRemoteSpaceRow,
  GuestRoomProxyError,
  lookupRememberedRemoteTaskSpace,
} from "#outer/spaces/shared-rooms/guest-room-proxy"
import { executionSelectionRefusal } from "#outer/gateway/http/domain-refusals"
import {
  type CallMediaAnswer,
  CallMediaOfferSchema,
} from "@outer/gate/contracts/call-media"
import {
  callAttemptOf,
  callRunsOn,
  exchangeCallMediaHere,
  exchangeCallMediaOn,
} from "#outer/task/invocation/runtime/call-media-relay"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteHandler,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import {
  nativeRootSpaceListVisible,
  nativeRootSpaceVisible,
} from "#outer/gateway/http/routes/native-root-space-visibility"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"
import * as NodeCrypto from "@outer/utils/node-crypto"

type DecodedVerb = {
  readonly verb: TaskVerbCommand
  readonly reopen: boolean
  readonly clientMessageId?: string
}

const decodeTaskTurnRequest = decodeRequest(TaskTurnRequestSchema, {
  onExcessProperty: "error",
})
const decodeTaskControlRequest = decodeRequest(TaskControlRequestSchema, {
  onExcessProperty: "error",
})
const decodeTaskEndWaitRequest = decodeRequest(TaskEndWaitRequestSchema, {
  onExcessProperty: "error",
})
const decodeTaskIdleCompactionRequest = decodeRequest(
  TaskIdleCompactionRequestSchema,
  { onExcessProperty: "error" },
)
const decodeTaskCreate = decodeRequest(TaskCreateSchema, {
  onExcessProperty: "error",
})
const decodeTaskViews = decodeRequest(GatewayTaskViewsInputSchema, {
  onExcessProperty: "error",
})

const exportSelectionKeys = [
  "includeSubmissionHistory",
  "includeLineage",
  "includeAttempts",
  "includeEvidence",
  "includeArtifacts",
  "includeAuthority",
  "includeResources",
] as const satisfies ReadonlyArray<keyof TaskExportSelection>

const taskExportRouteLayer = outerTaskExportServiceLayer.pipe(
  Layer.provideMerge(outerTaskExportAuthorityPolicyLayer),
)

function currentPersonId(context: GatewayRouteContext) {
  if (context.auth?.personId) return Effect.succeed(context.auth.personId)
  return UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

function authorVisibleTask(input: {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly queries: TaskQueryApi
  readonly taskId: string
  readonly reader?: JournalHistoryReader | undefined
}) {
  return Effect.gen(function* () {
    const visible = yield* viewerVisibleTask({
      ...input,
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(visible)) return visible
    return (yield* viewerAuthorsTask({
      task: visible.value,
      viewer: input.ownerPrincipal,
    }))
      ? visible
      : Option.none<TaskView>()
  })
}

function taskControlRefusal(input: {
  readonly task: TaskView
  readonly caller: OwnerPrincipalRef
  readonly operation: TaskControlOperation
  readonly tenancyOwner: OwnerPrincipalRef | null
}) {
  return requireTaskControlAuthorPrincipal(input).pipe(
    Effect.as(undefined),
    Effect.catchTag("TaskControlAuthorityError", (refusal) =>
      Effect.succeed(refusal.message),
    ),
  )
}

function rulesSpaceOf(spaceId: string) {
  return SqliteGatewayDatabase.pipe(
    Effect.flatMap((database) => readRulesSpace(database, spaceId)),
    Effect.option,
  )
}

type RulesSpace = Effect.Success<ReturnType<typeof rulesSpaceOf>>

function taskResponse(input: {
  readonly personId: string
  readonly task: TaskView
  readonly reader: TaskReader
  readonly spaceOf?: typeof rulesSpaceOf
}) {
  return Effect.gen(function* () {
    const space = yield* (input.spaceOf ?? rulesSpaceOf)(
      input.task.identity.spaceId,
    )
    const address = Option.isNone(space)
      ? undefined
      : outerTaskAddress(
          { identity: input.personId, space: space.value.slug },
          input.task.taskId,
        )
    const response = {
      taskId: input.task.taskId,
      taskRef: { kind: "task" as const, taskId: input.task.taskId },
      task: yield* outgoingPersonTaskView(input.task, input.reader),
    }
    return address !== undefined && Result.isSuccess(address)
      ? { ...response, address: address.success }
      : response
  })
}

function readAttemptTask(input: {
  readonly context: GatewayRouteContext
  readonly attemptId: string
}) {
  const { options, request } = input.context
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input.context)
    const attempt = yield* readAttempt(input.attemptId)
    if (Option.isNone(attempt)) return notFound(request, options)
    const task = yield* viewerVisibleTask({
      queries: yield* TaskQueryService,
      taskId: attempt.value.taskId,
      ownerPrincipal: personRef(personId),
      reader: { kind: "person", personId },
      window: NO_TASK_CONTENT,
    })
    return Option.isNone(task)
      ? notFound(request, options)
      : ok(request, options, {
          attemptId: attempt.value.attemptId,
          taskId: task.value.taskId,
        })
  })
}

function namedMessageFile(input: {
  readonly context: GatewayRouteContext
  readonly taskId: string
  readonly sha256: string
}) {
  return currentPersonId(input.context).pipe(
    Effect.flatMap((personId) =>
      messageFileVisibleTo({
        personId,
        taskId: input.taskId,
        sha256: input.sha256,
      }),
    ),
  )
}

function withWholeMessageFile(
  input: {
    readonly context: GatewayRouteContext
    readonly taskId: string
    readonly sha256: string
  },
  answer: (
    file: StoredMessageFile,
    bytes: Uint8Array,
  ) => HttpServerResponse.HttpServerResponse,
) {
  const { options, request } = input.context
  return Effect.gen(function* () {
    const named = yield* namedMessageFile(input)
    if (Option.isNone(named)) return notFound(request, options)
    const { file, store } = named.value
    if (file.sizeBytes > MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES)
      return refusal(request, options, {
        status: 409,
        code: "message_file_too_large",
        message: `${file.name} is ${file.sizeBytes} bytes; a message's file is read whole here only up to ${MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES} bytes, and task.messageFileContent streams any size.`,
      })
    const here = yield* messageFileHere(named.value).pipe(
      Effect.provideService(MessageFileStore, store),
    )
    const bytes = here ? yield* store.held(file) : Option.none<Uint8Array>()
    return Option.isNone(bytes)
      ? notFound(request, options)
      : answer(file, bytes.value)
  })
}

function readMessageFile(input: {
  readonly context: GatewayRouteContext
  readonly taskId: string
  readonly sha256: string
}) {
  const { options, request } = input.context
  return withWholeMessageFile(input, (file, bytes) =>
    ok(request, options, { ...file, dataBase64: base64OfBytes(bytes) }),
  )
}

function readMessageFileDiff(input: {
  readonly context: GatewayRouteContext
  readonly taskId: string
  readonly sha256: string
}) {
  const { options, request } = input.context
  return withWholeMessageFile(input, (_file, bytes) =>
    ok(request, options, { files: messageDiff(bytes).files }),
  )
}

function readMessageFileDiffPart(input: {
  readonly context: GatewayRouteContext
  readonly taskId: string
  readonly sha256: string
  readonly index: string
}) {
  const { options, request } = input.context
  const index = /^(0|[1-9]\d{0,8})$/u.test(input.index)
    ? Number(input.index)
    : undefined
  if (index === undefined) return Effect.succeed(notFound(request, options))
  return withWholeMessageFile(input, (file, bytes) => {
    const diff = messageDiff(bytes)
    const part = diff.part(index)
    const listed = diff.files[index]
    if (part === undefined || listed === undefined)
      return notFound(request, options)
    return listed.sizeBytes > MESSAGE_DIFF_FILE_MAXIMUM_BYTES
      ? refusal(request, options, {
          status: 409,
          code: "message_diff_file_too_large",
          message: `${listed.path} takes ${listed.sizeBytes} bytes of ${file.name}; one file's changes are read here only up to ${MESSAGE_DIFF_FILE_MAXIMUM_BYTES} bytes, and task.messageFileContent streams the whole diff.`,
        })
      : ok(request, options, { index, text: part })
  })
}

function streamMessageFile(input: {
  readonly context: GatewayRouteContext
  readonly taskId: string
  readonly sha256: string
}) {
  const { options, request } = input.context
  return Effect.gen(function* () {
    const named = yield* namedMessageFile(input)
    if (Option.isNone(named)) return notFound(request, options)
    const { file, store } = named.value
    const here = yield* messageFileHere(named.value).pipe(
      Effect.provideService(MessageFileStore, store),
    )
    if (!here) return notFound(request, options)
    return HttpServerResponse.stream(store.stream(file), {
      contentType: file.mediaType,
      headers: {
        ...headersFor(request, options),
        "accept-ranges": "none",
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="${messageFileBaseName(file.name)}"`,
        "content-length": String(file.sizeBytes),
        "x-content-type-options": "nosniff",
      },
    })
  })
}

export function exchangeCallMedia(input: {
  readonly context: GatewayRouteContext
  readonly taskId: string
  readonly attemptId: string
}) {
  const { options, request } = input.context
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input.context)
    const ownerPrincipal = personRef(personId)
    const queries = yield* TaskQueryService
    const maybeTask = yield* viewerVisibleTask({
      queries,
      taskId: input.taskId,
      ownerPrincipal,
      reader: { kind: "person", personId },
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    const task = maybeTask.value
    const controlRefusal = yield* taskControlRefusal({
      task,
      caller: ownerPrincipal,
      operation: "steer",
      tenancyOwner: null,
    })
    if (controlRefusal !== undefined)
      return forbidden(request, options, controlRefusal)
    const attempt = yield* callAttemptOf({
      personId,
      task,
      attemptId: input.attemptId,
    })
    if (Result.isFailure(attempt))
      return notFound(request, options, attempt.failure.message)
    const offer = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(CallMediaOfferSchema)(body ?? {}, {
          onExcessProperty: "error",
        }),
      ),
      Effect.option,
    )
    if (Option.isNone(offer))
      return badRequest(
        request,
        options,
        "A call's media handshake carries the device's offer as sdp.",
      )
    const elsewhere = yield* callRunsOn({ task, attempt: attempt.success })
    const exchanged = Option.isSome(elsewhere)
      ? yield* exchangeCallMediaOn({
          personId,
          computerId: elsewhere.value,
          taskId: task.taskId,
          attemptId: attempt.success.execution.attemptRef.attemptId,
          sdp: offer.value.sdp,
        })
      : yield* exchangeCallMediaHere({
          task,
          attempt: attempt.success,
          sdp: offer.value.sdp,
        })
    if (exchanged.kind === "answered")
      return ok(request, options, {
        sdp: exchanged.sdp,
        record: exchanged.record,
      } satisfies CallMediaAnswer)
    return exchanged.code === "not_live" || exchanged.code === "not_found"
      ? notFound(request, options, exchanged.message)
      : exchanged.code === "already_offered"
        ? badRequest(request, options, exchanged.message)
        : notReady(request, options, { message: exchanged.message })
  })
}

function searchBoolean(value: string | null): boolean | undefined {
  if (value === null) return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false
  }
  return true
}

function selectionFromQuery(
  searchParams: URLSearchParams,
): TaskExportSelection {
  const selection: Partial<Record<keyof TaskExportSelection, boolean>> = {}
  for (const key of exportSelectionKeys) {
    const value = searchBoolean(searchParams.get(key))
    if (value !== undefined) selection[key] = value
  }
  return selection
}

function loadTaskToolCalls(input: {
  readonly attemptId?: string
  readonly task: TaskView
  readonly reader?: JournalHistoryReader | undefined
}) {
  return Effect.gen(function* () {
    const decoded = yield* taskToolCallRecords({
      taskId: input.task.taskId,
      reader: input.reader,
      attemptId: input.attemptId,
    })
    return projectTaskToolCalls({
      attempts: input.task.attempts,
      taskId: input.task.taskId,
      ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
      omittedRecordCount: decoded.omittedRecordCount,
      records: decoded.records,
    })
  })
}
function exportRouteTask(input: TaskExportInput) {
  return OuterTaskExportService.pipe(
    Effect.flatMap((exportService) => exportService.exportTask(input)),
    Effect.provide(taskExportRouteLayer),
  )
}

function taskListFilters(context: GatewayRouteContext) {
  const { url } = context
  const parent = Schema.decodeUnknownOption(
    Schema.NullOr(Schema.Literal("none")),
  )(url.searchParams.get("parent"))
  if (Option.isNone(parent)) return "parent must be none when supplied."
  const status = Schema.decodeUnknownOption(Schema.NullOr(TaskStatusSchema))(
    url.searchParams.get("status"),
  )
  if (Option.isNone(status))
    return "status must be a Task status when supplied."
  const withoutParent = parent.value === "none"
  return {
    where:
      withoutParent || status.value !== null
        ? { rootsOnly: withoutParent, status: status.value }
        : undefined,
    keepsDeferred: (item: DeferredTaskSummary) => {
      const terminalStatus =
        item.outcome === "succeeded" ? "settled" : (item.outcome ?? "settled")
      return (
        (!withoutParent || item.rootId === item.taskId) &&
        (status.value === null ||
          (item.state === "settled" && terminalStatus === status.value))
      )
    },
    keeps: (item: {
      readonly taskId: string
      readonly rootRef: { readonly taskId: string }
      readonly status: string
    }) =>
      (!withoutParent || item.rootRef.taskId === item.taskId) &&
      (status.value === null || item.status === status.value),
  }
}

function memberRoots(ownerPrincipal: OwnerPrincipalRef) {
  return listSharedSpaceMemberRoots(ownerPrincipal).pipe(
    Effect.map((visible) =>
      visible.map((visibility) => ({
        rootRef: { kind: "task" as const, taskId: visibility.rootId },
        ownerPrincipal: visibility.tenancyOwner,
      })),
    ),
  )
}

function pageLimit(text: string | null, most: number) {
  if (text === null) return undefined
  const limit = /^[1-9][0-9]{0,3}$/u.test(text) ? Number(text) : Number.NaN
  return Number.isInteger(limit) && limit <= most ? limit : null
}

export function answerTaskTranscript(input: {
  readonly context: GatewayRouteContext
  readonly taskId: string
  readonly reader: JournalHistoryReader
  readonly paged?: boolean
}) {
  const { options, request, url } = input.context
  return Effect.gen(function* () {
    const limit = pageLimit(
      url.searchParams.get("limit"),
      TASK_TRANSCRIPT_PAGE_MOST,
    )
    if (limit === null)
      return badRequest(
        request,
        options,
        `limit is a whole number from 1 to ${TASK_TRANSCRIPT_PAGE_MOST}.`,
      )
    const threads = url.searchParams.get("threads")
    if (threads !== null && threads !== "anchored")
      return badRequest(request, options, "threads is anchored when given.")
    const transcript = yield* taskTranscript({
      taskId: input.taskId,
      reader: input.reader,
      after: url.searchParams.get("after") ?? undefined,
      ...(threads === null ? {} : { threads: [] }),
      readFor: taskReaderOf(input.context.auth),
      page:
        input.paged === true
          ? {
              before: url.searchParams.get("before") ?? undefined,
              ...(limit === undefined ? {} : { limit }),
            }
          : undefined,
    }).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause) =>
          "cause" in cause && cause.cause instanceof JournalReadRefused,
        () => Effect.succeed(Option.none()),
      ),
      Effect.result,
    )
    if (Result.isFailure(transcript))
      return transcript.failure instanceof ThreadCursorInvalid
        ? badRequest(request, options, transcript.failure.message)
        : yield* Effect.fail(transcript.failure)
    return Option.isNone(transcript.success)
      ? notFound(request, options)
      : ok(request, options, transcript.success.value)
  })
}

function listTasks(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input)
    const ownerPrincipal = personRef(personId)
    const taskQueries = yield* TaskQueryService
    const filters = taskListFilters(input)
    if (typeof filters === "string")
      return badRequest(request, options, filters)
    const attempts = input.url.searchParams.get("attempts")
    if (attempts !== null && attempts !== "newest" && attempts !== "all")
      return badRequest(
        request,
        options,
        "attempts must be newest or all when supplied.",
      )
    const where = filters.where === undefined ? {} : { where: filters.where }
    const pending = yield* taskQueries.listDeferredTasks({ ownerPrincipal })
    const deferred = pending.filter(filters.keepsDeferred)
    const deferredIds = new Set(pending.map((row) => row.taskId))
    const ownedTask = yield* taskQueries.listTaskItemsForOwner({
      ownerPrincipal,
      ...where,
    })
    const memberTask = yield* taskQueries
      .listTaskItemsForRootOwners({
        roots: yield* memberRoots(ownerPrincipal),
        ...where,
      })
      .pipe(
        Effect.catchTag("TaskTenancyOwnerFailure", () => Effect.succeed([])),
      )
    const task = [...ownedTask, ...memberTask].filter(
      (item) => !deferredIds.has(item.taskId) && filters.keeps(item),
    )
    return ok(request, options, {
      task: task.map((item) => personTaskListItem(item, attempts === "all")),
      ...(deferred.length ? { deferred } : {}),
    })
  })
}

function listTaskSummaries(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input)
    const ownerPrincipal = personRef(personId)
    const taskQueries = yield* TaskQueryService
    const filters = taskListFilters(input)
    if (typeof filters === "string")
      return badRequest(request, options, filters)
    const pending = yield* taskQueries.listDeferredTasks({ ownerPrincipal })
    const deferred = pending.filter(filters.keepsDeferred)
    const deferredIds = new Set(pending.map((row) => row.taskId))
    const ownedTask = yield* taskQueries.listTaskSummariesForOwner({
      ownerPrincipal,
    })
    const memberTask = yield* taskQueries
      .listTaskSummariesForRootOwners({
        roots: yield* memberRoots(ownerPrincipal),
      })
      .pipe(
        Effect.catchTag("TaskTenancyOwnerFailure", () => Effect.succeed([])),
      )
    return ok(request, options, {
      task: [...ownedTask, ...memberTask].filter(
        (item) => !deferredIds.has(item.taskId) && filters.keeps(item),
      ),
      ...(deferred.length ? { deferred } : {}),
    })
  })
}

export function remoteTaskProxyErrorResponse(
  input: GatewayRouteInput,
  error: GuestRoomProxyError,
) {
  const status =
    error.status === 400 ||
    error.status === 401 ||
    error.status === 403 ||
    error.status === 404 ||
    error.status === 409 ||
    error.status === 503
      ? error.status
      : 503
  return refusal(input.request, input.options, {
    status,
    code: error.code,
    message: error.message,
  })
}

function createTask(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input)
    const ownerPrincipal = personRef(personId)
    const call = yield* decodeTaskCreate((yield* readJsonBody(request)) ?? {})
    if (call.space) {
      const remoteSpace = yield* findJoinedRemoteSpaceRow(
        personId,
        call.space,
      ).pipe(Effect.orElseSucceed(() => null))
      if (remoteSpace !== null) {
        return yield* callRemoteRoom({
          personId,
          spaceRef: remoteSpace.spaceId,
          method: "POST",
          path: "/tasks",
          body: { ...call, space: remoteSpace.spaceId },
        }).pipe(
          Effect.map((called) =>
            jsonResponse(request, options, called.body, called.status),
          ),
          Effect.catchTag("GuestRoomProxyError", (error) =>
            Effect.succeed(remoteTaskProxyErrorResponse(input, error)),
          ),
        )
      }
    }
    const created = yield* createTaskForPerson({
      personId,
      person: ownerPrincipal,
      call,
      sentByPerson: sentByPerson(input.auth),
      requestedAt: new Date().toISOString(),
    }).pipe(Effect.result)
    if (Result.isFailure(created)) {
      const refused = created.failure
      const answered = executionSelectionRefusal(refused)
      if (answered !== undefined) return refusal(request, options, answered)
      const message = `${refused.code}: ${refused.message}`
      return refused.code === "forbidden"
        ? forbidden(request, options, message)
        : refused.code === "not_found"
          ? notFound(request, options, message)
          : refused.code === COMPUTER_REMOVED
            ? refusal(request, options, {
                status: 409,
                code: refused.code,
                message,
              })
            : badRequest(request, options, message)
    }
    return ok(request, options, { created: created.success }, 201)
  })
}

type TaskRouteScope = {
  readonly personId: string
  readonly ownerPrincipal: ContextIdentityRef
  readonly taskId: string
  readonly taskQueries: TaskQueryApi
}

type RemoteTaskProxySpec = {
  readonly method: "GET" | "POST"
  readonly path: (taskId: string, search: string) => string
  readonly sendBody?: boolean
}

function taskRoute(
  answer: (
    input: GatewayRouteInput,
    scope: TaskRouteScope,
  ) => GatewayRouteResult,
  remote?: RemoteTaskProxySpec,
): GatewayRouteHandler {
  return (input) => {
    const { options, request, url } = input
    return Effect.gen(function* () {
      const personId = yield* currentPersonId(input)
      const ownerPrincipal = personRef(personId)
      const rawTaskId = routeParameter(input, "taskId")
      if (remote !== undefined) {
        const spaceSlugParam = url.searchParams.get("spaceSlug")
        const localTask = yield* (yield* TaskQueryService)
          .getTask(rawTaskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        const remoteSpaceId = Option.isSome(localTask)
          ? null
          : (lookupRememberedRemoteTaskSpace(personId, rawTaskId) ??
            (spaceSlugParam
              ? ((yield* findJoinedRemoteSpaceRow(
                  personId,
                  spaceSlugParam,
                ).pipe(Effect.orElseSucceed(() => null)))?.spaceId ?? null)
              : null))
        if (remoteSpaceId !== null) {
          const body = remote.sendBody
            ? ((yield* readJsonBody(request)) ?? {})
            : undefined
          return yield* callRemoteRoom({
            personId,
            spaceRef: remoteSpaceId,
            method: remote.method,
            path: remote.path(rawTaskId, url.search),
            ...(body !== undefined ? { body } : {}),
          }).pipe(
            Effect.map((called) =>
              jsonResponse(request, options, called.body, called.status),
            ),
            Effect.catchTag("GuestRoomProxyError", (error) =>
              Effect.succeed(remoteTaskProxyErrorResponse(input, error)),
            ),
          )
        }
      }
      const named = yield* routeNamedTask({
        named: "task",
        text: rawTaskId,
        spaceIds: routeSpaceIds({
          spaceSlug: url.searchParams.get("spaceSlug"),
          personId,
        }),
        readable: viewerReadsCandidate(ownerPrincipal),
      })
      if (named.kind !== "named")
        return namedTaskRefusalResponse(request, options, named)
      return yield* answer(input, {
        personId,
        ownerPrincipal,
        taskId: named.id,
        taskQueries: yield* TaskQueryService,
      })
    })
  }
}

function tenancyOwnerOf(scope: TaskRouteScope) {
  return scope.taskQueries
    .getTaskOwnerBinding(scope.taskId)
    .pipe(
      Effect.map((binding) =>
        binding?.ownerPrincipal.kind === "context_identity"
          ? binding.ownerPrincipal
          : scope.ownerPrincipal,
      ),
    )
}

function readTask(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    const maybeTask = yield* viewerVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader: { kind: "person", personId: scope.personId },
      window: PERSON_TASK_WINDOW,
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    const response = yield* taskResponse({
      personId: scope.personId,
      task: maybeTask.value,
      reader: taskReaderOf(input.auth),
    })
    const budgetUse =
      maybeTask.value.budgets === undefined
        ? []
        : yield* taskBudgetFigures(maybeTask.value.taskId).pipe(
            Effect.map((figures) =>
              publicBudgetUse(figures, maybeTask.value.taskId),
            ),
            Effect.orElseSucceed(() => []),
          )
    return ok(
      request,
      options,
      budgetUse.length === 0
        ? response
        : { ...response, task: { ...response.task, budgetUse } },
    )
  })
}

function readTasks(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input)
    const ownerPrincipal = personRef(personId)
    const reader = taskReaderOf(input.auth)
    const call = yield* decodeTaskViews((yield* readJsonBody(request)) ?? {})
    const taskQueries = yield* TaskQueryService
    const spaces = new Map<string, RulesSpace>()
    const spaceOf = (spaceId: string) =>
      Effect.suspend(() => {
        const known = spaces.get(spaceId)
        return known === undefined
          ? rulesSpaceOf(spaceId).pipe(
              Effect.tap((space) =>
                Effect.sync(() => {
                  spaces.set(spaceId, space)
                }),
              ),
            )
          : Effect.succeed(known)
      })
    const taskIds = [...new Set(call.taskIds)]
    const remoteBySpace = new Map<string, Array<string>>()
    const localTaskIds: Array<string> = []
    for (const taskId of taskIds) {
      const localTask = yield* taskQueries
        .getTask(taskId)
        .pipe(Effect.orElseSucceed(() => Option.none()))
      const remoteSpaceId = Option.isSome(localTask)
        ? null
        : lookupRememberedRemoteTaskSpace(personId, taskId)
      if (remoteSpaceId !== null) {
        const bucket = remoteBySpace.get(remoteSpaceId) ?? []
        bucket.push(taskId)
        remoteBySpace.set(remoteSpaceId, bucket)
      } else {
        localTaskIds.push(taskId)
      }
    }
    const remoteTasks: Array<object> = []
    const remoteMissing: Array<string> = []
    const RemoteTaskViewsEnvelopeSchema = Schema.Struct({
      data: Schema.optional(
        Schema.Struct({
          tasks: Schema.optional(
            Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
          ),
          missing: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    })
    for (const [remoteSpaceId, remoteIds] of remoteBySpace) {
      const called = yield* callRemoteRoom({
        personId,
        spaceRef: remoteSpaceId,
        method: "POST",
        path: "/tasks/views",
        body:
          call.view !== undefined
            ? { taskIds: remoteIds, view: call.view }
            : { taskIds: remoteIds },
      }).pipe(Effect.result)
      if (called._tag === "Success" && called.success.status === 200) {
        const decoded = Schema.decodeUnknownOption(
          RemoteTaskViewsEnvelopeSchema,
        )(called.success.body)
        if (Option.isSome(decoded) && decoded.value.data !== undefined) {
          if (decoded.value.data.tasks)
            remoteTasks.push(...decoded.value.data.tasks)
          if (decoded.value.data.missing)
            remoteMissing.push(...decoded.value.data.missing)
        }
      } else {
        remoteMissing.push(...remoteIds)
      }
    }
    const owned =
      localTaskIds.length > 0
        ? yield* taskQueries.getTasksForOwner({
            taskIds: localTaskIds,
            ownerPrincipal,
            reader: { kind: "person", personId },
            window: PERSON_TASK_WINDOW,
          })
        : new Map()
    const read = yield* Effect.forEach(localTaskIds, (taskId) =>
      Option.match(Option.fromUndefinedOr(owned.get(taskId)), {
        onSome: (view) => Effect.succeed(Option.some(view)),
        onNone: () =>
          viewerVisibleTask({
            queries: taskQueries,
            taskId,
            ownerPrincipal,
            reader: { kind: "person", personId },
            window: PERSON_TASK_WINDOW,
          }),
      }).pipe(
        Effect.flatMap((visible) =>
          Option.isNone(visible)
            ? Effect.succeed({ taskId, answer: Option.none() })
            : call.view === "space"
              ? outgoingPersonTaskSpaceView(visible.value, reader).pipe(
                  Effect.map((task) => ({
                    taskId,
                    answer: Option.some({ taskId, task }),
                  })),
                )
              : taskResponse({
                  personId,
                  task: visible.value,
                  reader,
                  spaceOf,
                }).pipe(
                  Effect.map((answer) => ({
                    taskId,
                    answer: Option.some<object>(answer),
                  })),
                ),
        ),
      ),
    ).pipe(withParkedCommandsReadFor(localTaskIds))
    return ok(request, options, {
      tasks: [
        ...remoteTasks,
        ...read.flatMap(({ answer }) => Option.toArray(answer)),
      ],
      missing: [
        ...remoteMissing,
        ...read.flatMap(({ taskId, answer }) =>
          Option.isNone(answer) ? [taskId] : [],
        ),
      ],
    })
  })
}

function readTaskTranscript(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    const reader = { kind: "person" as const, personId: scope.personId }
    const maybeTask = yield* viewerVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader,
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    return yield* answerTaskTranscript({
      context: input,
      taskId: scope.taskId,
      reader,
      paged: true,
    })
  })
}

function readTaskThreads(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    const reader = { kind: "person" as const, personId: scope.personId }
    const maybeTask = yield* viewerVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader,
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    const named = yield* decodeRequest(GatewayTaskThreadsInputSchema, {
      onExcessProperty: "error",
    })(yield* readJsonBody(request))
    const threads = yield* taskThreads({
      taskId: scope.taskId,
      reader,
      taskIds: named.taskIds,
    }).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause) =>
          "cause" in cause && cause.cause instanceof JournalReadRefused,
        () => Effect.succeed(Option.none()),
      ),
    )
    return Option.isNone(threads)
      ? notFound(request, options)
      : ok(request, options, { threads: threads.value })
  })
}

const OutputsCursorJson = Schema.fromJsonString(
  Schema.Struct({ before: Schema.String }),
)

const AttemptsCursorJson = Schema.fromJsonString(
  Schema.Struct({ attemptsBefore: Schema.String }),
)

function readTaskAttempts(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const maybeTask = yield* viewerVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader: { kind: "person", personId: scope.personId },
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    const limit = pageLimit(
      url.searchParams.get("limit"),
      TASK_ATTEMPTS_PAGE_MOST,
    )
    if (limit === null)
      return badRequest(
        request,
        options,
        `limit is a whole number from 1 to ${TASK_ATTEMPTS_PAGE_MOST}.`,
      )
    const attempts = yield* outgoingTaskAttempts(
      maybeTask.value,
      taskReaderOf(input.auth),
    )
    const beforeText = url.searchParams.get("before")
    const before =
      beforeText === null
        ? attempts.length
        : yield* Effect.fromResult(Base64Url.decodeString(beforeText)).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(AttemptsCursorJson)),
            Effect.map((cursor) =>
              attempts.findIndex(
                (attempt) => attempt.attemptId === cursor.attemptsBefore,
              ),
            ),
            Effect.orElseSucceed(() => -1),
          )
    if (before === -1)
      return badRequest(
        request,
        options,
        "cursor_invalid: before is not a cursor this Task's Attempts returned.",
      )
    const from = Math.max(0, before - (limit ?? PERSON_TASK_ATTEMPTS_SHOWN))
    const page = attempts.slice(from, before)
    const oldest = page[0]
    const earlier =
      from === 0 || oldest === undefined
        ? undefined
        : Base64Url.encode(
            yield* Schema.encodeEffect(AttemptsCursorJson)({
              attemptsBefore: oldest.attemptId,
            }),
          )
    return ok(
      request,
      options,
      yield* Schema.decodeUnknownEffect(TaskAttemptsPageSchema)({
        taskId: scope.taskId,
        attempts: page.map(personTaskAttempt),
        attemptCount: maybeTask.value.attemptCount ?? attempts.length,
        ...(earlier === undefined ? {} : { earlier }),
      }),
    )
  })
}

function readTaskOutputs(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const reader = { kind: "person" as const, personId: scope.personId }
    const maybeTask = yield* viewerVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader,
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    const limit = pageLimit(
      url.searchParams.get("limit"),
      TASK_OUTPUTS_PAGE_MOST,
    )
    if (limit === null)
      return badRequest(
        request,
        options,
        `limit is a whole number from 1 to ${TASK_OUTPUTS_PAGE_MOST}.`,
      )
    const beforeText = url.searchParams.get("before")
    const before =
      beforeText === null
        ? undefined
        : yield* Effect.fromResult(Base64Url.decodeString(beforeText)).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(OutputsCursorJson)),
            Effect.map((cursor) => cursor.before),
            Effect.orElseSucceed(() => null),
          )
    const record = yield* scope.taskQueries.getTaskRecord(scope.taskId)
    if (Option.isNone(record)) return notFound(request, options)
    const page =
      before === null
        ? undefined
        : taskOutputPage({
            task: record.value,
            before,
            limit: limit ?? PERSON_TASK_OUTPUTS_SHOWN,
          })
    if (page === undefined)
      return badRequest(
        request,
        options,
        "cursor_invalid: before is not a cursor this Task's outputs returned.",
      )
    const outputs = yield* readTaskOutputsOf({
      database: yield* SqliteGatewayDatabase,
      task: record.value,
      only: page.outputIds,
    })
    const earlier =
      page.earlier === undefined
        ? undefined
        : Base64Url.encode(
            yield* Schema.encodeEffect(OutputsCursorJson)({
              before: page.earlier,
            }),
          )
    return ok(request, options, {
      taskId: scope.taskId,
      outputs: outputs.map((listed) => listed.output),
      outputCount: page.outputCount,
      ...(earlier === undefined ? {} : { earlier }),
    })
  })
}

function readTaskToolCalls(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const reader = { kind: "person" as const, personId: scope.personId }
    const maybeTask = yield* authorVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader,
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    const attemptId = url.searchParams.get("attemptId")?.trim()
    return ok(
      request,
      options,
      yield* loadTaskToolCalls({
        ...(attemptId ? { attemptId } : {}),
        task: maybeTask.value,
        reader,
      }),
    )
  })
}

function exportedTask(
  input: GatewayRouteInput,
  scope: TaskRouteScope,
  selection: TaskExportSelection | undefined,
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const bundle = yield* exportRouteTask({
      taskId: scope.taskId,
      ownerPrincipal: yield* tenancyOwnerOf(scope),
      ...(selection === undefined ? {} : { selection }),
      exportedBy: scope.personId,
    }).pipe(
      Effect.map(Result.succeed),
      Effect.catchIf(
        (error) =>
          error.code === "task_export_task_not_found" ||
          error.code === "task_export_owner_mismatch" ||
          error.code === "task_export_too_large",
        (error) => Effect.succeed(Result.fail(error)),
      ),
    )
    if (Result.isSuccess(bundle))
      return ok(request, options, { bundle: bundle.success })
    return bundle.failure.code === "task_export_too_large"
      ? refusal(request, options, {
          status: 400,
          code: bundle.failure.code,
          message: bundle.failure.message,
        })
      : notFound(request, options)
  })
}

function readTaskExport(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const maybeTask = yield* authorVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader: { kind: "person", personId: scope.personId },
    })
    if (Option.isNone(maybeTask)) return notFound(request, options)
    return yield* exportedTask(
      input,
      scope,
      selectionFromQuery(url.searchParams),
    )
  })
}

const endWaitRefusalStatus = {
  no_wait: 409,
  trigger_not_found: 404,
  seat_not_held: 409,
  unavailable: 503,
} as const

function stopTaskJob(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { request, options } = input
  return Effect.gen(function* () {
    const found = yield* viewerVisibleTask({
      queries: scope.taskQueries,
      taskId: scope.taskId,
      ownerPrincipal: scope.ownerPrincipal,
      reader: { kind: "person", personId: scope.personId },
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(found)) return notFound(request, options)
    const task = found.value
    const issue = yield* taskControlRefusal({
      task,
      caller: scope.ownerPrincipal,
      operation: "cancel",
      tenancyOwner: yield* tenancyOwnerOf(scope),
    })
    if (issue !== undefined) return forbidden(request, options, issue)
    const command = Schema.decodeUnknownOption(TaskJobCancelRequestSchema)({
      taskId: scope.taskId,
      spaceId: task.spaceRef.spaceId,
      receiptId: routeParameter(input, "receiptId"),
    })
    if (Option.isNone(command))
      return badRequest(request, options, "Provide a valid job receipt.")
    const stopped = yield* cancelTaskJob(scope.personId, command.value).pipe(
      Effect.result,
    )
    if (Result.isFailure(stopped)) {
      const { code, message } = stopped.failure
      if (code === "not_found") return notFound(request, options, message)
      if (code === "denied") return forbidden(request, options, message)
      return refusal(request, options, {
        status: code === "unavailable" ? 503 : 409,
        code,
        message,
      })
    }
    return ok(
      request,
      options,
      yield* taskResponse({
        personId: scope.personId,
        task,
        reader: taskReaderOf(input.auth),
      }),
      stopped.success.pending ? 202 : 200,
    )
  })
}

function endTaskWait(input: GatewayRouteInput, scope: TaskRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    const { triggerKey } = yield* decodeTaskEndWaitRequest(
      (yield* readJsonBody(request)) ?? {},
    )
    const ended = yield* endTaskWaitAsPerson({
      person: scope.ownerPrincipal,
      taskId: scope.taskId,
      triggerKey,
    }).pipe(Effect.result)
    if (Result.isFailure(ended)) {
      const refused = ended.failure
      if (refused._tag !== "PersonEndWaitRefused")
        return badRequest(request, options, refused.message)
      const message = `${refused.code}: ${refused.message}`
      if (refused.code === "not_found")
        return notFound(request, options, message)
      return refusal(request, options, {
        status: endWaitRefusalStatus[refused.code],
        code: refused.code,
        message,
      })
    }
    return ok(
      request,
      options,
      yield* taskResponse({
        personId: scope.personId,
        task: ended.success.task,
        reader: taskReaderOf(input.auth),
      }),
      ended.success.kind === "awaiting" ? 202 : 200,
    )
  })
}

const idleCompactionRefusalStatus = {
  not_found: 404,
  set_by_space: 409,
  seat_not_held: 409,
  unavailable: 503,
} as const

function taskIdleCompactionRoute(set: boolean) {
  return (input: GatewayRouteInput, scope: TaskRouteScope) => {
    const { options, request } = input
    return Effect.gen(function* () {
      const answer = set
        ? yield* setIdleCompactionAsPerson({
            person: scope.ownerPrincipal,
            taskId: scope.taskId,
            mode: (yield* decodeTaskIdleCompactionRequest(
              (yield* readJsonBody(request)) ?? {},
            )).mode,
          })
        : yield* readIdleCompactionAsPerson({
            person: scope.ownerPrincipal,
            taskId: scope.taskId,
          })
      return ok(request, options, answer)
    }).pipe(
      Effect.catchTag("IdleCompactionRefused", (refused) =>
        Effect.succeed(
          refusal(request, options, {
            status: idleCompactionRefusalStatus[refused.code],
            code: refused.code,
            message: `${refused.code}: ${refused.message}`,
          }),
        ),
      ),
    )
  }
}

type TaskVerbAction = "turn" | "stop" | "cancel" | "settle"

function verbOnTask(action: TaskVerbAction) {
  return (input: GatewayRouteInput, scope: TaskRouteScope) => {
    const { options, request } = input
    return Effect.gen(function* () {
      const body = (yield* readJsonBody(request)) ?? {}
      const commandId = yield* Crypto.Crypto.use(
        (crypto) => crypto.randomUUIDv4,
      ).pipe(Effect.provide(NodeCrypto.layer))
      const fields = {
        schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
        taskId: scope.taskId,
      } as const
      const command =
        action === "turn"
          ? yield* decodeTaskTurnRequest(body).pipe(
              Effect.map(
                (turn): DecodedVerb => ({
                  verb: {
                    ...fields,
                    kind: "task.turn",
                    commandId: turn.key ?? commandId,
                    text: turn.text,
                    ...(turn.whenBusy === undefined
                      ? {}
                      : { whenBusy: turn.whenBusy }),
                  },
                  reopen: turn.reopen === true,
                  ...(turn.clientMessageId === undefined
                    ? {}
                    : { clientMessageId: turn.clientMessageId }),
                }),
              ),
            )
          : yield* decodeTaskControlRequest(body).pipe(
              Effect.map(
                (control): DecodedVerb => ({
                  verb: {
                    ...fields,
                    kind:
                      action === "stop"
                        ? "task.stop"
                        : action === "settle"
                          ? "task.settle"
                          : "task.cancel",
                    commandId: control.key ?? commandId,
                    reason:
                      control.reason ??
                      (action === "stop"
                        ? "Stopped by its person."
                        : action === "settle"
                          ? "Settled by its person."
                          : "Canceled by its person."),
                  },
                  reopen: false,
                }),
              ),
            )
      const verb = command.verb
      if (verb.kind === "task.turn" && command.reopen) {
        const reopened = yield* reopenThread({
          person: scope.ownerPrincipal,
          sentBy: sentByPerson(input.auth) ? "person" : "runtime",
          taskId: scope.taskId,
          key: verb.commandId,
          text: verb.text,
          ...(command.clientMessageId === undefined
            ? {}
            : { clientMessageId: command.clientMessageId }),
        }).pipe(Effect.result)
        if (Result.isFailure(reopened))
          return reopened.failure instanceof ThreadOpen
            ? badRequest(request, options, reopened.failure.message)
            : turnRefusalResponse(input, reopened.failure)
        const continuation = yield* scope.taskQueries.getTask(
          reopened.success.taskId,
        )
        if (Option.isNone(continuation)) return notFound(request, options)
        return ok(
          request,
          options,
          yield* taskResponse({
            personId: scope.personId,
            task: continuation.value,
            reader: taskReaderOf(input.auth),
          }),
        )
      }
      const outcome = yield* requestPersonTaskVerb({
        person: scope.ownerPrincipal,
        sentBy: sentByPerson(input.auth) ? "person" : "runtime",
        command: verb,
      }).pipe(Effect.result)
      if (Result.isFailure(outcome)) {
        const refused = outcome.failure
        const message = `${refused.code}: ${refused.message}`
        return refused.code === "forbidden"
          ? forbidden(request, options, message)
          : refused.code === "not_found"
            ? notFound(request, options, message)
            : refused.code === TaskBusyRefusalCode ||
                refused.code === "peer_protocol_mismatch" ||
                refused.code === COMPUTER_REMOVED ||
                refused.code === "task_settled"
              ? refusal(request, options, {
                  status: 409,
                  code: refused.code,
                  message,
                })
              : refused.code === "seat_unavailable"
                ? refusal(request, options, {
                    status: 503,
                    code: refused.code,
                    message,
                  })
                : badRequest(request, options, message)
      }
      return ok(
        request,
        options,
        yield* taskResponse({
          personId: scope.personId,
          task: outcome.success.task,
          reader: taskReaderOf(input.auth),
        }),
        outcome.success.kind === "awaiting" ? 202 : 200,
      )
    })
  }
}

const readyForPerson = (context: GatewayRouteInput) =>
  Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    if (Option.isNone(connections)) return undefined
    const owner = personRef(yield* currentPersonId(context))
    yield* connections.value.leadAnswers(owner)
    const standing = yield* connections.value.standingOf(owner)
    if (
      standing.state === "away" &&
      (yield* supportsOfflineTasks(
        yield* SqliteGatewayDatabase,
        owner.contextIdentityId,
      ))
    ) {
      const taskId = context.params.taskId
      if (!taskId) return owner.contextIdentityId
      const holders = yield* Effect.serviceOption(TaskHolders)
      if (
        Option.isSome(holders) &&
        (yield* holders.value.canActOnBirth({ owner, taskId }))
      )
        return owner.contextIdentityId
      const { term } = yield* connections.value.view(owner)
      if (
        term &&
        (yield* leadGrantedOfflineAccess(owner.contextIdentityId, term))
      )
        return owner.contextIdentityId
    }
    yield* connections.value.leadNow(owner)
    yield* connections.value.reached(owner)
    return undefined
  }).pipe(Effect.orElseSucceed(() => undefined))

const byPerson =
  <I extends GatewayRouteInput, A, E, R>(
    handler: (input: I) => Effect.Effect<A, E, R>,
  ) =>
  (input: I) =>
    readyForPerson(input).pipe(
      Effect.flatMap((offlineOwner) =>
        handler(input).pipe(
          Effect.provideService(PersonWaitsForLead, offlineOwner === undefined),
          Effect.provideService(OfflineTaskOwner, offlineOwner),
        ),
      ),
    )

export const taskOperations = {
  "task.list": nativeRootSpaceListVisible(listTasks),
  "task.create": nativeRootSpaceListVisible(byPerson(createTask)),
  "task.listSummaries": nativeRootSpaceListVisible(listTaskSummaries),
  "task.attempt": nativeRootSpaceVisible((input) =>
    readAttemptTask({
      context: input,
      attemptId: routeParameter(input, "attemptId"),
    }),
  ),
  "task.callMedia": nativeRootSpaceVisible((input) =>
    exchangeCallMedia({
      context: input,
      taskId: routeParameter(input, "taskId"),
      attemptId: routeParameter(input, "attemptId"),
    }),
  ),
  "task.messageFile": nativeRootSpaceVisible((input) =>
    readMessageFile({
      context: input,
      taskId: routeParameter(input, "taskId"),
      sha256: routeParameter(input, "sha256"),
    }),
  ),
  "task.messageFileContent": nativeRootSpaceVisible((input) =>
    streamMessageFile({
      context: input,
      taskId: routeParameter(input, "taskId"),
      sha256: routeParameter(input, "sha256"),
    }),
  ),
  "task.messageFileDiff": nativeRootSpaceVisible((input) =>
    readMessageFileDiff({
      context: input,
      taskId: routeParameter(input, "taskId"),
      sha256: routeParameter(input, "sha256"),
    }),
  ),
  "task.messageFileDiffPart": nativeRootSpaceVisible((input) =>
    readMessageFileDiffPart({
      context: input,
      taskId: routeParameter(input, "taskId"),
      sha256: routeParameter(input, "sha256"),
      index: routeParameter(input, "index"),
    }),
  ),
  "task.get": nativeRootSpaceVisible(
    taskRoute(readTask, {
      method: "GET",
      path: (taskId) => `/tasks/${encodeURIComponent(taskId)}`,
    }),
  ),
  "task.getMany": nativeRootSpaceVisible(readTasks),
  "task.transcript": nativeRootSpaceVisible(
    taskRoute(readTaskTranscript, {
      method: "GET",
      path: (taskId, search) =>
        `/tasks/${encodeURIComponent(taskId)}/transcript${search}`,
    }),
  ),
  "task.threads": nativeRootSpaceVisible(taskRoute(readTaskThreads)),
  "task.outputs": nativeRootSpaceVisible(
    taskRoute(readTaskOutputs, {
      method: "GET",
      path: (taskId, search) =>
        `/tasks/${encodeURIComponent(taskId)}/outputs${search}`,
    }),
  ),
  "task.attempts": nativeRootSpaceVisible(
    taskRoute(readTaskAttempts, {
      method: "GET",
      path: (taskId, search) =>
        `/tasks/${encodeURIComponent(taskId)}/attempts${search}`,
    }),
  ),
  "task.toolCalls": nativeRootSpaceVisible(taskRoute(readTaskToolCalls)),
  "task.export": nativeRootSpaceVisible(taskRoute(readTaskExport)),
  "task.turn": nativeRootSpaceVisible(
    byPerson(
      taskRoute(verbOnTask("turn"), {
        method: "POST",
        path: (taskId) => `/tasks/${encodeURIComponent(taskId)}/turn`,
        sendBody: true,
      }),
    ),
  ),
  "task.stop": nativeRootSpaceVisible(
    taskRoute(verbOnTask("stop"), {
      method: "POST",
      path: (taskId) => `/tasks/${encodeURIComponent(taskId)}/stop`,
      sendBody: true,
    }),
  ),
  "task.cancel": nativeRootSpaceVisible(
    taskRoute(verbOnTask("cancel"), {
      method: "POST",
      path: (taskId) => `/tasks/${encodeURIComponent(taskId)}/cancel`,
      sendBody: true,
    }),
  ),
  "task.settle": nativeRootSpaceVisible(
    taskRoute(verbOnTask("settle"), {
      method: "POST",
      path: (taskId) => `/tasks/${encodeURIComponent(taskId)}/settle`,
      sendBody: true,
    }),
  ),
  "task.cancelJob": nativeRootSpaceVisible(taskRoute(stopTaskJob)),
  "task.endWait": nativeRootSpaceVisible(taskRoute(endTaskWait)),
  "task.idleCompaction.get": nativeRootSpaceVisible(
    taskRoute(taskIdleCompactionRoute(false)),
  ),
  "task.idleCompaction.set": nativeRootSpaceVisible(
    taskRoute(taskIdleCompactionRoute(true)),
  ),
} satisfies GatewayOperationHandlers
