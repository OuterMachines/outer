import { SpacePlaceRunningSchema } from "@outer/gate/contracts/computer-setup"
import {
  attachedBlobOf,
  rememberStreamedBlob,
} from "#internal/attachment-blobs"
import { joinedPlacesPath, placeTokensPath } from "#internal/joined-places"
import {
  JoinedPlaceListSchema,
  JoinedPlaceViewSchema,
  JoinTokenCreatedSchema,
  JoinListenerViewSchema,
  JoinTokenListSchema,
  JoinTokenViewSchema,
} from "@outer/gate/contracts/joined-place"
import {
  JoinedSharedSpaceSchema,
  SharedSpaceAccountsResponseSchema,
  SharedSpaceInviteCreatedSchema,
  SharedSpaceMemberSchema,
  SharedSpaceSharingOverviewSchema,
} from "@outer/gate/contracts/shared-spaces"
import { isArtifactMediaType } from "@outer/gate/contracts/artifact"
import { dataUrlBase64 } from "#internal/folder-upload"
import type { OuterName } from "@outer/gate/contracts/addresses"
import {
  currentLocationAttachment,
  currentLocationFromPart,
  currentLocationPart,
} from "@outer/gate/contracts/current-location"
import {
  type SpaceViewChange,
  type SpaceViewRowMove,
  type SpaceViewTask,
  type TaskReplyTyping,
  type SpaceStartupChanged,
  type SpaceStartupStatus,
  spaceViewAlignedDigests,
} from "@outer/gate/contracts/runtime-rpc"
import {
  SpaceViewTaskSourceSchema,
  spaceViewCatalogDigest,
  spaceViewContentDigest,
  spaceViewGroupDigest,
  spaceViewHeldOrder,
  spaceViewIndexDigest,
  spaceViewMovedOrder,
  spaceViewRecordDigest,
  spaceViewRowDigest,
  spaceViewStartedDigest,
  spaceViewTaskExpired,
  spaceViewTaskOf,
  spaceViewThreadSummaryDigest,
  spaceViewWindowDigest,
} from "@outer/gate/contracts/space-view"
import {
  isTerminalTaskStatus,
  TaskAttemptWaitingSchema,
  TaskStatusSchema,
  TaskLineageRefSchema,
  TASK_VIEWS_READ_MOST,
  type TaskTurn,
} from "@outer/gate/contracts/task"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { TaskBudgetUseSchema } from "@outer/gate/contracts/task-execution"
import {
  SpaceExecutionSetupResponseSchema,
  SpaceExecutionSetupSchema,
} from "@outer/gate/contracts/space-messages"
import {
  TASK_DELIVERY_KEY,
  TaskDeliverySchema,
} from "@outer/gate/contracts/message-send"
import {
  type SpaceDocumentAsset,
  SpaceDocumentAssetContentSchema,
  SpaceDocumentsSchema,
  SpacePluginViewPageSchema,
  SpacePluginViewSchema,
  SpacePluginViewsSchema,
} from "@outer/gate/contracts/space-rules"
import { VmSetupStatusSchema } from "@outer/gate/contracts/vm-setup"
import {
  PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
  ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshotSchema,
  type ProductPluginLifecycleSnapshot,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import {
  type SpaceFolder,
  SpaceFolderKindListResultSchema,
  SpaceFolderListResultSchema,
} from "@outer/gate/contracts/space-folders"
import type { FolderKindMetadata } from "@outer/gate/contracts/folder-kind-provider"
import {
  type SpaceResourceView,
  SpaceResourceViewSchema,
} from "@outer/gate/contracts/space-resources"
import {
  SpaceListResultSchema,
  SpaceResultSchema,
  SpacePersonalTreeResultSchema,
  type SpaceSummarySchema,
} from "@outer/gate/contracts/spaces"
import type { SpaceMountProjectionNode } from "@outer/gate/contracts/space-refs"
import { SpaceLastMessageResultSchema } from "@outer/gate/contracts/space-last-message"
import {
  SPACE_THREAD_OPEN_MOST,
  SPACE_THREAD_STARTED_FACTS_MOST,
  SPACE_THREAD_TASK_PAGE,
  SPACE_THREAD_WINDOW_ROWS_MOST,
  SpaceThreadAskAnswerSchema,
  SpaceThreadSnapshotSchema,
  SPACE_THREAD_SCHEMA_VERSION,
  SpaceThreadScopeSchema,
  SpaceThreadStartedRunsSchema,
  type SpaceThreadGroupConversation,
  type SpaceThreadIndexedTask,
  type SpaceThreadPerson,
  type SpaceThreadRow,
  type SpaceThreadStartedBlock,
  type SpaceThreadTaskFacts,
  type SpaceThreadTaskGroupKey,
  type SpaceThreadWindowSchema,
} from "@outer/gate/contracts/space-thread"
import {
  type ConfigDraftImages,
  ConfigDraftSubmittedSchema,
} from "@outer/gate/contracts/config-draft"
import {
  TurnSchema,
  TurnOutcomeSchema,
} from "@outer/gate/contracts/turn-intake"
import {
  CALL_MEDIA_DEVICE_WAIT_SECONDS,
  CallMediaAnswerSchema,
  callMediaPath,
} from "@outer/gate/contracts/call-media"
import { SpaceSubtreeCommandRecordedReceiptSchema } from "@outer/gate/contracts/space-subtree-command"
import {
  APP_UPLOAD_SCHEMA_VERSION,
  type AppUploadReference,
  AppUploadReferenceSchema,
  AppUploadStatusSchema,
} from "@outer/gate/contracts/apps"
import { GatewayRefusalBodySchema } from "@outer/gate/contracts/gateway-error"
import {
  OUTER_UPLOAD_SENT_WHOLE_MAX_BYTES,
  sendUploadInChunks,
} from "@outer/sdk/gate/client"
import {
  PasswordEntrySchema,
  VaultViewSchema,
} from "@outer/gate/contracts/passwords"
import type {
  QuestionFieldValue,
  QuestionFileValue,
} from "@outer/gate/contracts/question"
import {
  AttemptTaskSchema,
  TaskRefSchema,
} from "@outer/gate/contracts/task-refs"
import {
  MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES,
  TaskMessageFileContentSchema,
  TaskMessageFileDiffPartSchema,
  TaskMessageFileDiffSchema,
  TaskMessageFilePlaybackSchema,
  type StoredMessageFile,
} from "@outer/gate/contracts/task-files"
import {
  TASK_TRANSCRIPT_PAGE_MOST,
  TaskTranscriptSchema,
  type TaskTranscript,
  type TaskTranscriptItem,
} from "@outer/gate/contracts/task-transcript"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { MessageSentLink } from "@outer/gate/contracts/message-send"
import {
  SERVED_PORT_RESOLVE_PATH,
  type ServedPortRef,
  ServedPortViewSchema,
} from "@outer/gate/contracts/served-port"
import {
  TaskContentProjectionSchema,
  TaskEvidenceRefSchema,
} from "@outer/gate/contracts/task"
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Queue,
  Random,
  Redacted,
  Ref,
  Schedule,
  Schema,
  Scope,
  Semaphore,
  type Types,
} from "effect"

import {
  compareSpaceThreadMessages,
  foldSpaceThreadStartedTasks,
  spaceThreadMessageOnlyStartsTasks,
  spaceThreadMessageOrder,
  spaceThreadStartedTasks,
  type SpaceThreadApp,
  type SpaceThreadAttachment,
  type SpaceThreadCallSchema,
  type SpaceThreadCitation,
  type SpaceThreadTaskBudget,
  type SpaceThreadPluginViewPage,
  type SpaceThreadDelegation,
  type SpaceThreadAsk,
  type SpaceThreadFormAnswer,
  type SpaceThreadLink,
  type SpaceThreadMessage,
  type SpaceThreadParticipant,
  type SpaceThreadReply,
  SpaceThreadReplySchema,
  type SpaceThreadFolder,
  type SpaceThreadRoutine,
  type SpaceThreadSpaceLink,
  type SpaceThreadTaskLink,
  type SpaceThreadRoot,
  type SpaceThreadTask,
  SpaceThreadTaskStatusSchema,
  type SpaceThreadTaskStatus,
  type SpaceThreadWait,
  spaceThreadMessageExcerpt,
  spaceThreadTargetKey,
} from "#internal/space-thread-contract"
import { fileTypeLabel, isDiffDocument } from "#internal/document-preview"
import { computerReadinessTransitional } from "#internal/computer-readiness"
import { ComputerReadinessStateSchema } from "@outer/gate/contracts/computer-pairing"
import {
  spaceThreadRunningTaskCount,
  spaceThreadTaskFinished,
  spaceThreadTaskStatusLabel,
  spaceThreadWaitLabel,
} from "#internal/space-thread-activity"
import {
  OuterClientSpaceThread,
  OuterClientSpaceThreadUnavailable,
  type SpaceActivity,
  SpaceActivitySchema,
  reportSendingFile,
  whenSendingFileStopped,
} from "#internal/space-thread"
import { OuterIdentityColorIdSchema } from "#internal/identity-palette"
import { grantsWithAccounts } from "#internal/plugins-contract"
import {
  citedAttemptIds,
  citedSpaceIds,
  citedTaskIds,
} from "#internal/space-thread-references"
import { withoutSpaceThreadAskedCopies } from "#internal/space-thread-fold"
import {
  hungUpCallSettles,
  openSpaceThreadCallDevice,
  playSpaceThreadCallPickupSound,
  runSpaceThreadCall,
  showSpaceThreadCallLevels,
  type SpaceThreadCallDevice,
} from "#internal/space-thread-call"
import type {
  SpaceThreadLiveSignal,
  SpaceThreadLiveSource,
} from "#internal/space-thread-live"

import {
  SpaceThreadResultSchema,
  type SpaceThreadCommand,
  type SpaceThreadResult,
  type SpaceThreadSentFile,
  type SpaceThreadTypingScope,
} from "#internal/space-thread-command"
export {
  SpaceThreadCommandSchema,
  SpaceThreadResultSchema,
  type SpaceThreadCommand,
  type SpaceThreadResult,
} from "#internal/space-thread-command"
import {
  spaceThreadShowsUsageLimit,
  spaceThreadUsageLimitMessages,
} from "#internal/space-thread-usage-limit"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"

export interface SpaceThreadGatewayRequest {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE"
  readonly path: string
  readonly body?: unknown
  readonly signal: AbortSignal
  readonly as?: "blob"
}

export interface SpaceThreadGatewayResponse {
  readonly status: number
  readonly body: unknown
}

type SpaceSummary = typeof SpaceSummarySchema.Type
type TaskContent = typeof TaskContentProjectionSchema.Type

const TaskReadSchema = Schema.Struct({
  task: Schema.Struct({
    content: TaskContentProjectionSchema,
    shortId: Schema.String,
    title: Schema.optional(Schema.String),
    statusLine: Schema.optional(Schema.String),
    status: Schema.optional(Schema.String),
    waitingOn: Schema.optional(Schema.Array(Schema.String)),
    away: Schema.optional(
      Schema.Struct({
        computer: Schema.optional(Schema.NonEmptyString),
        statement: Schema.NonEmptyString,
        headline: Schema.optional(Schema.NonEmptyString),
        readiness: Schema.optional(ComputerReadinessStateSchema),
        place: Schema.optional(Schema.Literal(true)),
      }),
    ),
    external: Schema.optional(
      Schema.Struct({
        kind: Schema.String,
        at: Schema.optional(Schema.NullOr(Schema.String)),
        requestId: Schema.optional(Schema.NonEmptyString),
      }),
    ),
    standing: Schema.optional(Schema.Boolean),
    triggers: Schema.optional(
      Schema.Array(
        Schema.Struct({
          key: Schema.String,
          label: Schema.optional(Schema.String),
          nextAt: Schema.optional(Schema.NullOr(Schema.String)),
          expiresAt: Schema.optional(Schema.String),
          source: Schema.Struct({ kind: Schema.String }),
        }),
      ),
    ),
    executionSelection: Schema.optional(
      Schema.Struct({
        selection: Schema.optional(
          Schema.Struct({
            processorId: Schema.String,
            modelRouteRef: Schema.Struct({
              accessProviderId: Schema.String,
              routeId: Schema.String,
            }),
          }),
        ),
      }),
    ),
    attempts: Schema.optional(
      Schema.Array(
        Schema.Struct({
          phase: Schema.optional(Schema.String),
          metrics: Schema.optional(
            Schema.Struct({
              time: Schema.Struct({
                completedAt: Schema.optional(Schema.NullOr(Schema.String)),
              }),
            }),
          ),
          waiting: Schema.optional(
            Schema.Struct({
              reason: TaskAttemptWaitingSchema.fields.reason,
              statement: Schema.optional(
                TaskAttemptWaitingSchema.fields.statement,
              ),
            }),
          ),
          place: Schema.optional(
            Schema.Struct({
              placeId: Schema.NonEmptyString,
              host: Schema.optional(
                Schema.Struct({ computerId: Schema.NonEmptyString }),
              ),
            }),
          ),
          placeHost: Schema.optional(
            Schema.Struct({ computerId: Schema.NonEmptyString }),
          ),
          settlement: Schema.optional(
            Schema.NullOr(
              Schema.Struct({
                terminalOutcome: Schema.optional(
                  Schema.NullOr(
                    Schema.Struct({
                      kind: Schema.String,
                      summary: Schema.String,
                      recordedAt: Schema.String,
                    }),
                  ),
                ),
              }),
            ),
          ),
        }),
      ),
    ),
    settlement: SpaceViewTaskSourceSchema.fields.settlement,
    createdAt: Schema.optional(Schema.String),
    updatedAt: Schema.optional(Schema.String),
    lineage: Schema.optional(Schema.Array(TaskLineageRefSchema)),
    rootRef: Schema.optional(TaskRefSchema),
    spaceRef: Schema.optional(Schema.Struct({ spaceId: Schema.String })),
    evidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
    dependsOn: Schema.optional(
      Schema.Array(Schema.Struct({ taskId: Schema.String })),
    ),
    executor: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          kind: Schema.String,
          person: Schema.optional(
            Schema.Struct({ contextIdentityId: Schema.String }),
          ),
        }),
      ),
    ),
  }),
})
type TaskRead = typeof TaskReadSchema.Type
const TaskReadBodySchema = Schema.Struct({ task: Schema.Unknown })
const TaskViewsBodySchema = Schema.Struct({
  tasks: Schema.Array(
    Schema.Struct({ taskId: Schema.String, task: Schema.Unknown }),
  ),
  missing: Schema.Array(Schema.String),
})
const taskViewsPath = "/gateway/v1/internal/tasks/views"
const TaskThreadsSchema = Schema.Struct({
  threads: TaskTranscriptSchema.fields.threads,
})
const TASK_THREADS_READ_MOST = 500
const chunksOf = <A>(items: ReadonlyArray<A>, size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

const CallTaskSchema = Schema.Struct({
  task: Schema.Struct({
    status: Schema.optional(Schema.String),
    settlement: Schema.optional(Schema.NullOr(Schema.Unknown)),
    attempts: Schema.Array(
      Schema.Struct({ attemptId: Schema.String, status: Schema.String }),
    ),
  }),
})
const callEndedStatuses = new Set(["completed", "failed", "canceled"])
const callOpening = "The person is calling you."
const voiceSettingAgeMillis = 60_000
const settledCatalogReuseMillis = 1_000
const prefetchedReuseMillis = 10_000

const ReceiptListSchema = Schema.Struct({
  receipts: Schema.Array(Schema.Unknown),
})
const SubtreeCommandReceiptEnvelopeSchema = Schema.Struct({
  receiptId: Schema.NonEmptyString,
  taskId: Schema.NonEmptyString,
  issuer: Schema.Literal("space-subtree-commands"),
  summary: Schema.NonEmptyString,
  metadata: Schema.Struct({
    kind: Schema.Literal("space.subtree_command"),
    subtreeCommand: SpaceSubtreeCommandRecordedReceiptSchema,
  }),
})
const decodeSubtreeCommandReceipt = Schema.decodeUnknownOption(
  SubtreeCommandReceiptEnvelopeSchema,
)

const unavailable = {
  _tag: "OuterClientSpaceThreadUnavailable",
  version: 1,
  reason: "thread-unavailable",
  redacted: true,
} as const
const missing = { ...unavailable, reason: "space-not-found" } as const
const unreached = { ...unavailable, unreached: true } as const
const gatewayAway = (status: number) =>
  status === 502 || status === 503 || status === 504
const ComputerSecureAddressesSchema = Schema.Struct({
  defaultAddress: Schema.NullOr(Schema.String),
  addresses: Schema.optional(
    Schema.Struct({
      payload: Schema.Struct({
        addresses: Schema.Array(
          Schema.Struct({ url: Schema.String, trust: Schema.String }),
        ),
      }),
    }),
  ),
})
const browserTrustedOrigin = (
  computer: typeof ComputerSecureAddressesSchema.Type,
) =>
  computer.addresses?.payload.addresses.find(
    (address) =>
      address.trust === "public-certificate" &&
      address.url.startsWith("https://"),
  )?.url ??
  (computer.defaultAddress === null
    ? undefined
    : `https://${computer.defaultAddress}`)
const insecureCallRefusal = (origin: string | undefined) => ({
  ...unavailable,
  refusal:
    origin === undefined
      ? "Calls need a secure address, and this page was opened over plain http. Open Outer over https to call."
      : `Calls need a secure address, and this page was opened over plain http. Open Outer at ${origin} to call.`,
})
const GatewaySentenceSchema = Schema.Union([
  Schema.Struct({ data: Schema.Struct({ message: Schema.String }) }),
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
])
const decodeGatewaySentence = Schema.decodeUnknownOption(GatewaySentenceSchema)
const LEADING_REFUSAL_CODE = /^(?:Error:\s*|[a-z][a-z0-9_]*:\s+)+/u
const JoinTokenListReadSchema = Schema.Struct({
  ...JoinTokenListSchema.fields,
  listeners: Schema.optional(Schema.Array(JoinListenerViewSchema)),
  installCommand: Schema.optional(Schema.String),
})

const joinedPlacesOf = (result: SpaceThreadResult) =>
  result.kind === "joined_places"
    ? Effect.succeed(result.joined)
    : Effect.fail(unavailable)

const refusedWith = (
  response: SpaceThreadGatewayResponse,
  extra?: { readonly taskId: string },
) => {
  const refused = response.status === 404 ? missing : unavailable
  const sentence = Option.flatMap(
    decodeGatewaySentence(response.body),
    (said) => {
      const message = "data" in said ? said.data.message : said.error.message
      const plain = message.trim().replace(LEADING_REFUSAL_CODE, "")
      return plain.length === 0 ? Option.none() : Option.some(plain)
    },
  )
  return Option.match(sentence, {
    onNone: () => ({ ...refused, ...extra }),
    onSome: (refusal) => ({ ...refused, ...extra, refusal }),
  })
}
const CommittedSendFailureSchema = Schema.Struct({
  _tag: Schema.Literal("OuterBadRequestError"),
  data: Schema.Struct({ committedTaskId: Schema.NonEmptyString }),
})
const ThreadOpenRefusalSchema = Schema.Struct({
  data: Schema.Struct({
    message: Schema.String.check(Schema.isStartingWith("thread_open:")),
  }),
})
const isThreadOpenRefusal = Schema.is(ThreadOpenRefusalSchema)
const ReopenedThreadSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    task: Schema.Struct({ taskId: Schema.NonEmptyString }),
  }),
})
const decodeReopenedThread = Schema.decodeUnknownOption(ReopenedThreadSchema)
const pageSize = 20
const historyPageSize = SPACE_THREAD_WINDOW_ROWS_MOST
const SHOWN_CARD_TASKS = 8
const INDEXED_READ_FIRST = 40
type SpaceThreadWindow = Schema.Codec.Encoded<typeof SpaceThreadWindowSchema>
const tasksWanted = (
  wanted:
    | Partial<Record<SpaceThreadTaskGroupKey | "deferred", number>>
    | undefined,
  key: SpaceThreadTaskGroupKey | "deferred",
) => Math.max(SPACE_THREAD_TASK_PAGE, wanted?.[key] ?? 0)
const tasksWindowOf = (
  wanted:
    | Partial<Record<SpaceThreadTaskGroupKey | "deferred", number>>
    | undefined,
): NonNullable<SpaceThreadWindow["tasks"]> => ({
  "waiting-on-you": tasksWanted(wanted, "waiting-on-you"),
  working: tasksWanted(wanted, "working"),
  scheduled: tasksWanted(wanted, "scheduled"),
  idle: tasksWanted(wanted, "idle"),
  completed: tasksWanted(wanted, "completed"),
  deferred: tasksWanted(wanted, "deferred"),
})
const openingWindow: SpaceThreadWindow = {
  rows: pageSize,
  started: SPACE_THREAD_STARTED_FACTS_MOST,
  tasks: tasksWindowOf(undefined),
}
const windowKey = (window: SpaceThreadWindow) => JSON.stringify(window)
const previewCacheLimit = 256
const playbackUrlCacheLimit = 1024
const mediaDimensionsCacheLimit = 2048
type MediaDimensions = {
  readonly width: number
  readonly height: number
}
const THREAD_REPLICA_ITEMS_MOST = 600
const validatedSpaceThreadResults = new WeakSet<object>()
const documentImageByteLimit = 10 * 1024 * 1024
const documentAssetShown = (path: string, contents: ReadonlyArray<string>) => {
  const name = path.split("/").at(-1) ?? path
  return contents.some(
    (content) => content.includes(name) || content.includes(encodeURI(name)),
  )
}
const titleLimit = 80
const settledCacheLimit = 256
const knownReadLimit = 2048
const turnsPath = "/gateway/v1/internal/turns"
const ownerUploadsPath = "/gateway/v1/internal/uploads"
const passwordsPath = "/gateway/v1/internal/users/me/passwords"
const sentFileUploadId = (requestId: string, index: number) =>
  `upload.${index}.${requestId.replaceAll(/[^A-Za-z0-9._:-]/g, "-")}`.slice(
    0,
    128,
  )
const sentFilePart = (upload: AppUploadReference) => ({
  kind: "attachment",
  mediaType: upload.mediaType,
  metadata: {
    pairedUpload: {
      schemaVersion: upload.schemaVersion,
      reference: upload.reference,
      uploadId: upload.uploadId,
      spaceSlug: upload.spaceSlug,
      fileName: upload.fileName,
      mediaType: upload.mediaType,
      sizeBytes: upload.sizeBytes,
      contentSha256: upload.contentSha256,
    },
  },
})
const isTaskStatus = Schema.is(TaskStatusSchema)
const terminal = (status: string | undefined) =>
  isTaskStatus(status) && isTerminalTaskStatus(status)
const compareMessages = compareSpaceThreadMessages

const findMount = (
  node: SpaceMountProjectionNode,
  spaceId: string,
): SpaceMountProjectionNode | undefined =>
  node.spaceRef.spaceId === spaceId
    ? node
    : node.children
        .map((child) => findMount(child, spaceId))
        .find((child) => child !== undefined)

const subtreeSlugs = (
  node: SpaceMountProjectionNode,
  spaces: ReadonlyArray<SpaceSummary>,
): ReadonlyArray<string> =>
  node.children.flatMap((child) => {
    const slug = spaces.find(
      (entry) => entry.id === child.spaceRef.spaceId,
    )?.slug
    return [
      ...(slug === undefined ? [] : [slug]),
      ...subtreeSlugs(child, spaces),
    ]
  })

const subtreeSpaceIds = (
  node: SpaceMountProjectionNode,
): ReadonlyArray<string> =>
  node.children.flatMap((child) => [
    child.spaceRef.spaceId,
    ...subtreeSpaceIds(child),
  ])

const spaceColor = (space: SpaceSummary) =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(OuterIdentityColorIdSchema)(space.spaceColor),
  )

type SpaceSpeakerIdentity = Omit<SpaceThreadParticipant, "id">

const spaceThreadName = (space: Pick<SpaceSummary, "displayName" | "slug">) =>
  space.displayName.trim() || space.slug

const RunningTaskListSchema = Schema.Struct({
  task: Schema.Array(
    Schema.Struct({ spaceRef: Schema.Struct({ spaceId: Schema.String }) }),
  ),
})

const StandingTaskListSchema = Schema.Struct({
  task: Schema.Array(
    Schema.Struct({
      taskId: Schema.String,
      shortId: Schema.String,
      title: Schema.optional(Schema.NullOr(Schema.String)),
      status: Schema.String,
      expired: Schema.optional(Schema.Literal(true)),
      standing: Schema.optional(Schema.NullOr(Schema.Boolean)),
      createdAt: Schema.optional(Schema.String),
      updatedAt: Schema.optional(Schema.String),
      lineage: Schema.optional(
        Schema.Array(
          Schema.Struct({
            relation: Schema.String,
            taskRef: Schema.Struct({
              kind: Schema.String,
              taskId: Schema.optional(Schema.String),
            }),
          }),
        ),
      ),
      triggers: Schema.optional(
        Schema.NullOr(
          Schema.Array(
            Schema.Struct({
              key: Schema.String,
              label: Schema.optional(Schema.String),
              nextAt: Schema.optional(Schema.NullOr(Schema.String)),
            }),
          ),
        ),
      ),
      executor: Schema.optional(
        Schema.Struct({
          kind: Schema.String,
          plugin: Schema.optional(Schema.String),
        }),
      ),
      declaration: Schema.optional(
        Schema.Struct({ plugin: Schema.optional(Schema.String) }),
      ),
      attempts: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
})

const routineStatus = (task: {
  readonly status: string
  readonly expired?: true | undefined
}): SpaceThreadTaskStatus =>
  task.expired === true
    ? "expired"
    : task.status === "settled"
      ? "finished"
      : Option.getOrElse(
          Schema.decodeUnknownOption(SpaceThreadTaskStatusSchema)(task.status),
          () => "waiting" as const,
        )

const RoutineRunnerSchema = Schema.Literals(["agent", "program", "person"])

type ListedTask = (typeof StandingTaskListSchema.Type)["task"][number]

const durationLabel = (seconds: number) =>
  seconds < 60
    ? `${seconds}s`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
      : `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`

const childTasksOf = (tasks: ReadonlyArray<ListedTask>, parentId: string) =>
  tasks.filter(
    (task) =>
      task.lineage?.some(
        (edge) =>
          edge.relation === "parent" &&
          edge.taskRef.kind === "task" &&
          edge.taskRef.taskId === parentId,
      ) === true,
  )

const projectSpaceThreadChildTasks = (input: {
  readonly tasks: ReadonlyArray<ListedTask>
  readonly parentId: string
  readonly now: number
}): ReadonlyArray<SpaceThreadTask> =>
  childTasksOf(input.tasks, input.parentId)
    .sort((left, right) =>
      (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
    )
    .map((task) => {
      const status = routineStatus(task)
      const title = clippedTitle(task.title ?? undefined)
      const end =
        spaceThreadTaskFinished(status) && task.updatedAt !== undefined
          ? Date.parse(task.updatedAt)
          : input.now
      const child: Types.Mutable<SpaceThreadTask> = {
        id: task.taskId,
        shortId: task.shortId,
        detail: spaceThreadTaskStatusLabel(status),
        elapsed:
          task.createdAt === undefined
            ? spaceThreadTaskStatusLabel(status)
            : durationLabel(
                Math.max(
                  0,
                  Math.floor((end - Date.parse(task.createdAt)) / 1000),
                ),
              ),
        status,
      }
      if (title !== undefined) child.title = title
      if (task.createdAt !== undefined) child.startedAt = task.createdAt
      if (task.updatedAt !== undefined) child.updatedAt = task.updatedAt
      return child
    })

const listedParentOf = (task: ListedTask) =>
  task.lineage?.find(
    (edge) => edge.relation === "parent" && edge.taskRef.kind === "task",
  )?.taskRef.taskId

const routineIdsOf = (input: {
  readonly tasks: (typeof StandingTaskListSchema.Type)["task"]
  readonly conversationRoots: ReadonlySet<string>
}) =>
  new Set(
    input.tasks.flatMap((task) =>
      task.standing === true && !input.conversationRoots.has(task.taskId)
        ? [task.taskId]
        : [],
    ),
  )

const ROUTINE_CHILDREN_SHOWN = 20

const recentRoutineChildren = (input: {
  readonly tasks: (typeof StandingTaskListSchema.Type)["task"]
  readonly conversationRoots: ReadonlySet<string>
}) => {
  const routineIds = routineIdsOf(input)
  return input.tasks
    .filter((task) => {
      const parent = listedParentOf(task)
      return parent !== undefined && routineIds.has(parent)
    })
    .sort((left, right) =>
      (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
    )
    .slice(0, ROUTINE_CHILDREN_SHOWN)
    .map((task) => task.taskId)
}

export const projectSpaceThreadRoutines = (input: {
  readonly tasks: (typeof StandingTaskListSchema.Type)["task"]
  readonly conversationRoots: ReadonlySet<string>
}): ReadonlyArray<SpaceThreadRoutine> => {
  const routineIds = routineIdsOf(input)
  const parentOf = listedParentOf
  return input.tasks
    .filter((task) => {
      const parent = parentOf(task)
      return (
        routineIds.has(task.taskId) &&
        (parent === undefined || !routineIds.has(parent))
      )
    })
    .map((task) => {
      const status = routineStatus(task)
      const triggers = task.triggers ?? []
      const app = task.declaration?.plugin ?? task.executor?.plugin
      const children = childTasksOf(input.tasks, task.taskId)
      const updatedAt = [
        task.updatedAt,
        ...children.map((child) => child.updatedAt),
      ]
        .filter((timestamp): timestamp is string => timestamp !== undefined)
        .sort()
        .at(-1)
      return {
        id: task.taskId,
        shortId: task.shortId,
        title: clippedTitle(task.title ?? undefined),
        detail:
          triggers.length === 0
            ? spaceThreadTaskStatusLabel(status)
            : triggers
                .map((trigger) =>
                  trigger.label === undefined || trigger.label.length === 0
                    ? trigger.key
                    : trigger.label,
                )
                .join(", "),
        status,
        updatedAt,
        ran: (task.attempts?.length ?? 0) > 0 || children.length > 0,
        attempted: (task.attempts?.length ?? 0) > 0,
        triggers: triggers.flatMap((trigger) => {
          if (trigger.label === undefined || trigger.label.length === 0)
            return []
          const listed: Types.Mutable<
            NonNullable<SpaceThreadRoutine["triggers"]>[number]
          > = { key: trigger.key, label: trigger.label }
          if (trigger.nextAt && !spaceThreadTaskFinished(status))
            listed.nextAt = trigger.nextAt
          return [listed]
        }),
        runner: Option.getOrElse(
          Schema.decodeUnknownOption(RoutineRunnerSchema)(task.executor?.kind),
          () => "agent" as const,
        ),
        app: app || undefined,
      }
    })
}

const projectSpaceThreadFolders = (input: {
  readonly space: SpaceSummary
  readonly spaces: ReadonlyArray<SpaceSummary>
  readonly folders: ReadonlyArray<SpaceFolder>
  readonly prewarmed?: ReadonlyArray<string> | undefined
  readonly prewarmPlaces?:
    | ReadonlyArray<{
        readonly folderId: string
        readonly places: NonNullable<SpaceThreadFolder["prewarmPlaces"]>
      }>
    | undefined
  readonly kinds: ReadonlyArray<FolderKindMetadata>
}): ReadonlyArray<SpaceThreadFolder> => {
  const prewarmPlacesByFolder =
    input.prewarmPlaces === undefined
      ? undefined
      : new Map(
          input.prewarmPlaces.map((entry) => [entry.folderId, entry.places]),
        )
  return input.folders.map((folder) => {
    const kind = input.kinds.find((entry) => entry.kindId === folder.kindId)
    const owner = input.spaces.find((entry) => entry.id === folder.spaceId)
    const places = prewarmPlacesByFolder?.get(folder.folderId)
    const projected: Types.Mutable<SpaceThreadFolder> = {
      id: folder.folderId,
      name: folder.displayName,
      handle: folder.mentionHandle,
      kind: kind?.displayName ?? folder.kindId,
      family: folder.family,
    }
    if (folder.spaceId === input.space.id) {
      if (folder.role !== null) projected.ownFolder = true
    } else {
      projected.sharedFrom = owner === undefined ? null : spaceThreadName(owner)
    }
    if (input.prewarmed !== undefined)
      projected.prewarm = input.prewarmed.includes(folder.folderId)
    if (places !== undefined) projected.prewarmPlaces = places
    return projected
  })
}

const projectSpaceThreadVolumes = (
  access: SpaceResourceView | undefined,
): ReadonlyArray<SpaceThreadFolder> =>
  (access?.bindings ?? [])
    .filter((binding) => binding.mode === "volume")
    .map((binding) => ({
      id: binding.stamp.resource.id,
      name: binding.descriptor.displayName,
      handle: binding.alias,
      kind: "Volume",
      family: "materializable_file_tree",
      mode: "volume",
    }))

export const projectSpaceThreadApps = (
  snapshot: ProductPluginLifecycleSnapshot,
): ReadonlyArray<SpaceThreadApp> =>
  snapshot.plugins
    .filter((plugin) => plugin.role !== "agent" && plugin.installed)
    .map((plugin) => {
      const app: Types.Mutable<SpaceThreadApp> = {
        id: plugin.pluginId,
        name: plugin.displayName || plugin.pluginId,
        description: plugin.description ?? "",
        default: plugin.default,
        enabled: plugin.enabled,
      }
      if (plugin.image !== undefined && plugin.image.length > 0)
        app.image = plugin.image
      if (plugin.usesAccounts !== undefined && plugin.usesAccounts.length > 0) {
        app.usesAccounts = plugin.usesAccounts
        app.grantedAccounts = plugin.grants.accounts ?? []
      }
      return app
    })

const productPluginsPath = "/gateway/v1/internal/users/me/product-plugins"

const spaceIdentity = (space: SpaceSummary): SpaceSpeakerIdentity => {
  const color = spaceColor(space)
  const named: SpaceSpeakerIdentity = { name: spaceThreadName(space) }
  const avatared: SpaceSpeakerIdentity = space.spaceAvatar
    ? { ...named, avatar: space.spaceAvatar }
    : named
  return color === undefined ? avatared : { ...avatared, color }
}

export const spaceThreadSpeaker = (
  space: SpaceSummary,
): SpaceThreadMessage["sender"] => ({ id: space.id, ...spaceIdentity(space) })

const spaceThreadSpaceLinks = (
  body: string,
  spaces: ReadonlyArray<SpaceSummary>,
): ReadonlyArray<SpaceThreadSpaceLink> =>
  citedSpaceIds(body).map((spaceId) => {
    const space = spaces.find(
      (entry) => entry.id === spaceId || entry.slug === spaceId,
    )
    return space === undefined
      ? { spaceId }
      : { spaceId, space: space.slug, ...spaceIdentity(space) }
  })

const replyTypingKey = (
  call: Pick<TaskReplyTyping, "taskId" | "attemptId" | "toolCallId">,
) => JSON.stringify([call.taskId, call.attemptId, call.toolCallId])

const spaceStartupStatus = (startup: SpaceStartupChanged): SpaceStartupStatus =>
  startup.state === "blocked"
    ? { state: "blocked", reason: startup.reason }
    : { state: startup.state }

const spaceThreadTypingScope = (
  rows: ReadonlyArray<SpaceThreadRow>,
  conversations: ReadonlyArray<TaskTranscript>,
  spaceSpeaker: SpaceThreadParticipant,
): SpaceThreadTypingScope => ({
  runningRoots: rows
    .filter(
      (row) =>
        row.scopeRow &&
        row.taskRef.taskId === row.rootRef.taskId &&
        row.taskStatus === "running",
    )
    .map((row) => row.taskRef.taskId),
  committed: conversations.flatMap((conversation) =>
    conversation.items.flatMap((item) =>
      item.kind === "message" || item.kind === "tool_call"
        ? [replyTypingKey(item)]
        : [],
    ),
  ),
  participant: spaceSpeaker,
})

const projectSpaceThreadTyping = (
  scope: SpaceThreadTypingScope,
  composing: ReadonlyArray<TaskReplyTyping>,
) =>
  composing
    .filter(
      (call) =>
        call.active &&
        scope.runningRoots.includes(call.taskId) &&
        !scope.committed.includes(replyTypingKey(call)),
    )
    .map((call) => ({
      id: replyTypingKey(call),
      participant: scope.participant,
    }))

const clippedTitle = (title: string | undefined) => {
  const line = title?.trim().split("\n", 1)[0]?.trim() ?? ""
  if (line.length === 0) return undefined
  return line.length > titleLimit
    ? `${line.slice(0, titleLimit - 1).trimEnd()}…`
    : line
}

type TaskNaming = { readonly shortId: string; readonly title?: string }

const taskNaming = (read: TaskRead): TaskNaming => {
  const title = clippedTitle(read.task.title)
  return title === undefined
    ? { shortId: read.task.shortId }
    : { shortId: read.task.shortId, title }
}

type TaskLiveStatus = {
  status?: SpaceThreadTaskStatus
}

type TaskGlance = {
  readonly naming: TaskNaming
  readonly live: TaskLiveStatus
}

const isSpaceThreadTaskStatus = Schema.is(SpaceThreadTaskStatusSchema)

const spaceThreadStatusOf = (
  status: string | undefined,
): SpaceThreadTaskStatus | undefined =>
  status === "settled"
    ? "finished"
    : isSpaceThreadTaskStatus(status)
      ? status
      : undefined

const readStatusOf = (
  read: TaskRead,
  status: string | undefined = read.task.status,
): SpaceThreadTaskStatus | undefined =>
  spaceViewTaskExpired(read.task) ? "expired" : spaceThreadStatusOf(status)

const taskGlance = (
  read: TaskRead,
  statusOverride?: SpaceThreadTaskStatus,
): TaskGlance => {
  const live: TaskLiveStatus = {}
  const status = statusOverride ?? readStatusOf(read)
  if (status !== undefined) live.status = status
  return { naming: taskNaming(read), live }
}

const taskSchedule = (task: TaskRead["task"]): SpaceThreadRoot["schedule"] => {
  if (
    task.standing !== true ||
    spaceThreadTaskFinished(spaceThreadStatusOf(task.status))
  )
    return undefined
  const schedules = (task.triggers ?? []).filter(
    (trigger) => trigger.source.kind === "schedule",
  )
  if (schedules.length === 0) return undefined
  const schedule: Types.Mutable<NonNullable<SpaceThreadRoot["schedule"]>> = {
    label: schedules
      .map((trigger) => trigger.label?.trim() || trigger.key)
      .join(", "),
  }
  const nextAt = schedules
    .flatMap((trigger) => (trigger.nextAt ? [trigger.nextAt] : []))
    .sort()[0]
  if (nextAt !== undefined) schedule.nextAt = nextAt
  const lastRun = (task.attempts ?? [])
    .flatMap((attempt) =>
      attempt.settlement?.terminalOutcome
        ? [attempt.settlement.terminalOutcome]
        : [],
    )
    .at(-1)
  if (lastRun?.kind === "failed") schedule.lastRunFailed = true
  return schedule
}

const COMMAND_EXIT = /^exit (\d+) after /u

const commandStateLabel = (input: {
  readonly status: SpaceThreadTaskStatus
  readonly elapsed: string
  readonly summary: string | undefined
}) => {
  if (input.status === "stopped" || input.status === "canceled")
    return "stopped"
  if (!spaceThreadTaskFinished(input.status)) return `running ${input.elapsed}`
  const exit = COMMAND_EXIT.exec(input.summary ?? "")?.[1]
  if (exit !== undefined) return `exit ${exit}`
  return input.status === "failed" ? "failed" : "done"
}

const parentTaskIdOfRead = (read: TaskRead) =>
  read.task.lineage?.find((edge) => edge.relation === "parent")?.taskRef.taskId

const withChildTasks = <Task extends SpaceThreadTask>(
  task: Task,
  childrenByParent: ReadonlyMap<string, ReadonlyArray<SpaceThreadRoot>>,
  visited: ReadonlySet<string>,
): Task => {
  const children = (childrenByParent.get(task.id) ?? []).filter(
    (child) => !visited.has(child.id) && child.id !== task.id,
  )
  if (children.length === 0) return task
  const below = new Set([...visited, task.id])
  return {
    ...task,
    tasks: children.map((child) =>
      withChildTasks(child, childrenByParent, below),
    ),
  }
}

const rootChildren = (
  rows: ReadonlyArray<SpaceThreadRow>,
  reads: ReadonlyArray<TaskRead>,
) => {
  const scoped = new Map(
    rows
      .filter(
        (row) => row.scopeRow && row.taskRef.taskId !== row.rootRef.taskId,
      )
      .map((row) => [row.taskRef.taskId, row]),
  )
  return reads.flatMap((read) => {
    const row = scoped.get(read.task.content.taskId)
    if (
      !row ||
      read.task.rootRef?.taskId !== row.rootRef.taskId ||
      !read.task.lineage?.some(
        (lineage) =>
          lineage.relation === "parent" &&
          lineage.taskRef.taskId === row.rootRef.taskId &&
          lineage.rootRef.taskId === row.rootRef.taskId,
      )
    )
      return []
    return [{ row, read }]
  })
}

type SpaceThreadSidebarTask = {
  readonly read: TaskRead
  readonly status: SpaceThreadTaskStatus
  readonly settledAt: string | null
  readonly spaceName?: string
}

const sidebarTaskOfRow = ({
  row,
  read,
}: {
  readonly row: SpaceThreadRow
  readonly read: TaskRead
}): SpaceThreadSidebarTask => ({
  read,
  status: readStatusOf(read, row.taskStatus) ?? "running",
  settledAt: row.settledAt,
})

const sidebarTaskOfRead = (
  read: TaskRead,
  spaceName?: string,
): ReadonlyArray<SpaceThreadSidebarTask> => {
  const status = readStatusOf(read)
  if (status === undefined) return []
  const settledAt = spaceThreadTaskFinished(status)
    ? (read.task.updatedAt ?? null)
    : null
  return [
    spaceName === undefined
      ? { read, status, settledAt }
      : { read, status, settledAt, spaceName },
  ]
}

/** A child another conversation delegated into this root was started there:
 * its chip follows that conversation's reply, and here it stays in the
 * sidebar only. */
const startedElsewhere = (read: TaskRead, rootId: string) =>
  read.task.lineage?.some(
    (edge) =>
      edge.relation === "started_from" && edge.rootRef.taskId !== rootId,
  ) === true

const projectSpaceThreadStartedTasks = (input: {
  readonly rows: ReadonlyArray<SpaceThreadRow>
  readonly reads: ReadonlyArray<TaskRead>
  readonly spaceName: string
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly linkOf: (read: TaskRead) => SpaceThreadTaskLink | undefined
  readonly statusOf?: (taskId: string) => SpaceThreadTaskStatus | undefined
}): ReadonlyArray<SpaceThreadMessage> =>
  rootChildren(input.rows, input.reads).flatMap(({ row, read }) => {
    if (startedElsewhere(read, row.rootRef.taskId)) return []
    const target = input.linkOf(read)
    const sentAt = read.task.createdAt ?? read.task.content.turns[0]?.appendedAt
    if (target === undefined || sentAt === undefined) return []
    const delegation: Types.Mutable<SpaceThreadDelegation> = {
      id: `${target.taskId}:started`,
      command: "create_task",
      spaceName: input.spaceName,
      target,
    }
    const status =
      input.statusOf?.(target.taskId) ?? readStatusOf(read, row.taskStatus)
    if (status !== undefined) delegation.status = status
    return [
      {
        id: `${target.taskId}:started`,
        sender: input.spaceSpeaker,
        sentAt,
        body: "",
        attachments: [],
        delegations: [delegation],
      },
    ]
  })

const readOfFacts = (
  facts: SpaceThreadTaskFacts,
  rootRef: SpaceThreadRow["rootRef"],
  spaceId: string,
) => {
  const named: Types.Mutable<Pick<TaskRead["task"], "title">> = {}
  if (facts.title !== undefined) named.title = facts.title
  const status: Types.Mutable<Pick<TaskRead["task"], "status">> = {}
  if (facts.status !== undefined) status.status = facts.status
  return decodeTaskRead({
    task: {
      content: {
        taskId: facts.taskId,
        turns: [],
        outputs: [],
        evidenceRefs: [],
      },
      shortId: facts.shortId,
      ...named,
      ...status,
      createdAt: facts.createdAt,
      rootRef,
      spaceRef: { spaceId: facts.spaceId ?? spaceId },
      lineage: facts.childOfRoot
        ? [
            {
              relation: "parent",
              rootRef,
              taskRef: rootRef,
              evidenceRefs: [],
              createdAt: facts.createdAt,
            },
          ]
        : [],
    },
  })
}

const startedMessageOfRead = (input: {
  readonly read: TaskRead
  readonly sentAt: string
  readonly spaceName: string
  readonly call: boolean
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly linkOf: (read: TaskRead) => SpaceThreadTaskLink | undefined
  readonly status?: SpaceThreadTaskStatus
}): Option.Option<SpaceThreadMessage> => {
  const target = input.linkOf(input.read)
  if (target === undefined) return Option.none()
  const delegation: Types.Mutable<SpaceThreadDelegation> = {
    id: `${target.taskId}:started`,
    command: "create_task",
    spaceName: input.spaceName,
    target,
  }
  const status = input.status ?? readStatusOf(input.read)
  if (status !== undefined) delegation.status = status
  if (input.call) delegation.call = true
  return Option.some({
    id: `${target.taskId}:started`,
    sender: input.spaceSpeaker,
    sentAt: input.sentAt,
    body: "",
    attachments: [],
    delegations: [delegation],
  })
}

const projectSpaceThreadStartedFacts = (input: {
  readonly facts: ReadonlyArray<SpaceThreadTaskFacts>
  readonly rootRef: SpaceThreadRow["rootRef"]
  readonly spaceId: string
  readonly spaceName: string
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly linkOf: (read: TaskRead) => SpaceThreadTaskLink | undefined
  readonly statusOf?: (taskId: string) => SpaceThreadTaskStatus | undefined
}): ReadonlyArray<SpaceThreadMessage> =>
  input.facts.flatMap((facts) =>
    facts.startedFrom !== undefined || !facts.childOfRoot
      ? []
      : Option.toArray(
          Option.flatMap(
            readOfFacts(facts, input.rootRef, input.spaceId),
            (read) =>
              startedMessageOfRead({
                read,
                sentAt: facts.createdAt,
                spaceName: input.spaceName,
                call: facts.call === true,
                spaceSpeaker: input.spaceSpeaker,
                linkOf: input.linkOf,
                status: input.statusOf?.(facts.taskId),
              }),
          ),
        ),
  )

const projectSpaceThreadStartedBlocks = (input: {
  readonly blocks: ReadonlyArray<SpaceThreadStartedBlock>
  readonly rootRef: SpaceThreadRow["rootRef"]
  readonly spaceId: string
  readonly spaceName: string
  readonly spaces: ReadonlyArray<SpaceSummary>
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly linkOf: (read: TaskRead) => SpaceThreadTaskLink | undefined
  readonly statusOf?: (taskId: string) => SpaceThreadTaskStatus | undefined
}): ReadonlyArray<SpaceThreadMessage> =>
  input.blocks.flatMap((block) => {
    const delegations = block.tasks.flatMap((facts) => {
      const elsewhere =
        facts.spaceId === undefined
          ? undefined
          : input.spaces.find((space) => space.id === facts.spaceId)
      return Option.toArray(
        Option.flatMap(
          readOfFacts(facts, input.rootRef, input.spaceId),
          (read) =>
            startedMessageOfRead({
              read,
              sentAt: facts.createdAt,
              spaceName:
                elsewhere === undefined
                  ? input.spaceName
                  : spaceThreadName(elsewhere),
              call: facts.call === true,
              spaceSpeaker: input.spaceSpeaker,
              linkOf: input.linkOf,
              status: input.statusOf?.(facts.taskId),
            }),
        ),
      ).flatMap((message) => message.delegations ?? [])
    })
    const [first] = block.tasks
    if (first === undefined || delegations.length === 0) return []
    const counts = new Map<SpaceThreadTaskStatus, number>()
    for (const entry of block.statuses) {
      const status = spaceThreadStatusOf(entry.status)
      if (status !== undefined)
        counts.set(status, (counts.get(status) ?? 0) + entry.count)
    }
    const more = block.count - block.tasks.length
    const message: Types.Mutable<SpaceThreadMessage> = {
      id: `${first.taskId}:started`,
      sender: input.spaceSpeaker,
      sentAt: first.createdAt,
      body: "",
      attachments: [],
      delegations,
    }
    if (more > 0)
      message.startedMore = {
        count: more,
        statuses: [...counts].map(([status, count]) => ({ status, count })),
      }
    return [message]
  })

const projectSpaceThreadDelegatedTasks = (input: {
  readonly dependencies: ReadonlyArray<{
    readonly rootId: string
    readonly read: TaskRead
  }>
  readonly spaceId: string
  readonly spaces: ReadonlyArray<SpaceSummary>
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly linkOf: (read: TaskRead) => SpaceThreadTaskLink | undefined
  readonly statusOf?: (taskId: string) => SpaceThreadTaskStatus | undefined
}): ReadonlyArray<SpaceThreadMessage> =>
  input.dependencies.flatMap(({ rootId, read }) => {
    const started = read.task.lineage?.find(
      (edge) =>
        edge.relation === "started_from" && edge.taskRef.taskId === rootId,
    )
    const target = input.linkOf(read)
    const space = input.spaces.find(
      (entry) => entry.id === read.task.spaceRef?.spaceId,
    )
    if (
      started === undefined ||
      target === undefined ||
      space === undefined ||
      space.id === input.spaceId
    )
      return []
    const delegation: Types.Mutable<SpaceThreadDelegation> = {
      id: `${target.taskId}:started`,
      command: "create_task",
      spaceName: spaceThreadName(space),
      target,
    }
    const status = input.statusOf?.(target.taskId) ?? readStatusOf(read)
    if (status !== undefined) delegation.status = status
    return [
      {
        id: `${target.taskId}:started`,
        sender: input.spaceSpeaker,
        sentAt: started.createdAt,
        body: "",
        attachments: [],
        delegations: [delegation],
      },
    ]
  })

const decodeTurnDelivery = Schema.decodeUnknownOption(
  Schema.Struct({
    metadata: Schema.Struct({ [TASK_DELIVERY_KEY]: TaskDeliverySchema }),
  }),
)

const chatTask = (task: {
  readonly content: { readonly turns: ReadonlyArray<Pick<TaskTurn, "origin">> }
}) =>
  task.content.turns.some((turn) =>
    Option.isSome(decodeTurnDelivery(turn.origin)),
  )

const runByViewer = (read: TaskRead, viewer: OwnerPrincipalRef | undefined) =>
  read.task.executor?.kind === "person" &&
  viewer?.kind === "context_identity" &&
  read.task.executor.person?.contextIdentityId === viewer.contextIdentityId

const triggerWaitsOf = (task: TaskRead["task"]) =>
  task.standing === true
    ? []
    : (task.triggers ?? []).flatMap(
        (trigger): ReadonlyArray<SpaceThreadWait> => {
          if (trigger.source.kind === "schedule")
            return trigger.nextAt
              ? [{ kind: "time", at: trigger.nextAt, triggerKey: trigger.key }]
              : []
          const event = {
            kind: "event",
            label: trigger.label ?? trigger.key,
            triggerKey: trigger.key,
          } as const
          return [
            trigger.expiresAt === undefined
              ? event
              : { ...event, expiresAt: trigger.expiresAt },
          ]
        },
      )

type SpaceThreadTaskLookup = (
  taskId: string,
) => SpaceThreadSidebarTask | undefined

const turnWriter = (input: {
  readonly from: TaskTurn["origin"]["from"]
  readonly spaces: ReadonlyArray<SpaceSummary>
  readonly lookup: SpaceThreadTaskLookup | undefined
}) => {
  const { from } = input
  if (from.kind !== "task") return undefined
  const conversationSpace = input.spaces.find(
    (space) => space.activeThreadId === from.taskId,
  )
  if (conversationSpace !== undefined) return spaceThreadName(conversationSpace)
  if (!input.spaces.some((space) => space.id === from.spaceId)) return undefined
  return clippedTitle(
    from.title ?? input.lookup?.(from.taskId)?.read.task.title,
  )
}

const ownWaitsOf = (
  entry: SpaceThreadSidebarTask,
  lookup: SpaceThreadTaskLookup,
  viewer: OwnerPrincipalRef | undefined,
): ReadonlyArray<SpaceThreadWait> => {
  const { task } = entry.read
  if (spaceThreadTaskFinished(entry.status)) return []
  const waits: Array<SpaceThreadWait> = []
  if (task.away?.computer !== undefined && task.away.place !== true)
    waits.push(
      task.away.readiness === undefined
        ? { kind: "computer", name: task.away.computer }
        : {
            kind: "computer",
            name: task.away.computer,
            readiness: task.away.readiness,
          },
    )
  const placement = task.attempts?.at(-1)?.waiting
  if (
    entry.status === "running" &&
    placement !== undefined &&
    (task.away === undefined || task.away.place === true)
  )
    waits.push(
      placement.statement === undefined
        ? { kind: "placement", reason: placement.reason }
        : {
            kind: "placement",
            reason: placement.reason,
            statement: placement.statement,
          },
    )
  if (entry.status !== "waiting") return waits
  for (const taskId of task.waitingOn ?? []) {
    const found = lookup(taskId)
    if (found === undefined) {
      waits.push({
        kind: "task",
        taskId,
        title: "Another Task",
        status: "waiting",
      })
      continue
    }
    const title =
      clippedTitle(found.read.task.title) ?? `Task ${found.read.task.shortId}`
    waits.push(
      runByViewer(found.read, viewer) && !spaceThreadTaskFinished(found.status)
        ? { kind: "person", taskId, title }
        : { kind: "task", taskId, title, status: found.status },
    )
  }
  if (waits.length === 0 && runByViewer(entry.read, viewer))
    waits.push({
      kind: "person",
      taskId: task.content.taskId,
      title: clippedTitle(task.title) ?? `Task ${task.shortId}`,
    })
  if (waits.length === 0) waits.push(...triggerWaitsOf(task))
  return waits
}

const spaceThreadWaitsOf = (
  tasks: ReadonlyArray<{
    readonly key: string
    readonly entry: SpaceThreadSidebarTask
  }>,
  viewer: OwnerPrincipalRef | undefined,
  known: SpaceThreadTaskLookup | undefined,
) => {
  const byId = new Map(tasks.map(({ key, entry }) => [key, entry] as const))
  for (const { entry } of tasks) {
    const id = entry.read.task.content.taskId
    if (!byId.has(id)) byId.set(id, entry)
  }
  const lookup: SpaceThreadTaskLookup = (taskId) =>
    byId.get(taskId) ?? known?.(taskId)
  const ownOf = (taskId: string) => {
    const found = lookup(taskId)
    return found === undefined ? undefined : ownWaitsOf(found, lookup, viewer)
  }
  return new Map(
    tasks.map(({ key, entry }) => [
      key,
      ownWaitsOf(entry, lookup, viewer).map((wait): SpaceThreadWait => {
        if (wait.kind !== "task") return wait
        const state = spaceThreadWaitLabel(ownOf(wait.taskId))
        return state === undefined ? wait : { ...wait, state }
      }),
    ]),
  )
}

function projectSpaceThreadActivity(input: {
  readonly tasks: ReadonlyArray<SpaceThreadSidebarTask>
  readonly now: number
  readonly threads: ReadonlyMap<string, SpaceTaskThread>
  readonly previews: ReadonlyMap<string, string>
  readonly dimensions?: ReadonlyMap<string, MediaDimensions>
  readonly threadStates: ReadonlyMap<
    string,
    NonNullable<SpaceThreadRoot["thread"]>
  >
  readonly threadReads?: ReadonlyMap<string, TaskRead>
  readonly spaces: ReadonlyArray<SpaceSummary>
  readonly viewer?: OwnerPrincipalRef
  readonly lookup?: SpaceThreadTaskLookup
}): ReadonlyArray<SpaceThreadRoot> {
  const taskReadById = new Map(
    input.tasks.map((candidate) => [
      candidate.read.task.content.taskId,
      candidate.read,
    ]),
  )
  const resolvedTasks = input.tasks.map(
    ({ read, status, settledAt, spaceName }) => {
      const task = read.task
      const taskId = task.content.taskId
      const thread = input.threads.get(taskId)
      const threadState = input.threadStates.get(taskId)
      const readInChain = (id: string) =>
        id === taskId
          ? read
          : (input.threadReads?.get(id) ??
            taskReadById.get(id) ??
            input.lookup?.(id)?.read)
      const chainReads = (threadState?.tasks ?? [taskId]).flatMap((id) => {
        const found = readInChain(id)
        return found === undefined ? [] : [found]
      })
      const effectiveReads = chainReads.length > 0 ? chainReads : [read]
      const latestRead = effectiveReads.at(-1) ?? read
      const latestTask = latestRead.task
      const reopened = latestTask.content.taskId !== taskId
      const effectiveStatus = threadState?.status ?? status
      const effectiveSettledAt =
        threadState === undefined
          ? settledAt
          : threadState.resolved
            ? reopened
              ? (latestTask.updatedAt ?? settledAt ?? null)
              : (settledAt ?? latestTask.updatedAt ?? null)
            : null
      return {
        read,
        task,
        taskId,
        thread,
        threadState,
        effectiveReads,
        latestRead,
        latestTask,
        reopened,
        effectiveStatus,
        effectiveSettledAt,
        spaceName,
      }
    },
  )
  const waitsByTask = spaceThreadWaitsOf(
    resolvedTasks.map((item) => ({
      key: item.taskId,
      entry: {
        read: item.latestRead,
        status: item.effectiveStatus,
        settledAt: item.effectiveSettledAt,
        ...(item.spaceName === undefined ? {} : { spaceName: item.spaceName }),
      },
    })),
    input.viewer,
    input.lookup,
  )
  return resolvedTasks.flatMap(
    ({
      task,
      taskId,
      thread,
      threadState,
      effectiveReads,
      latestTask,
      reopened,
      effectiveStatus,
      effectiveSettledAt,
      spaceName,
    }) => {
      const outputById = new Map<
        string,
        TaskRead["task"]["content"]["outputs"][number]
      >()
      for (const entry of effectiveReads) {
        for (const output of entry.task.content.outputs) {
          outputById.set(output.outputId, output)
        }
      }
      const outputs = [...outputById.values()]
      const latestOutput = [...outputs].sort((a, b) =>
        b.recordedAt.localeCompare(a.recordedAt),
      )[0]
      const latestReadOutput = reopened
        ? [...latestTask.content.outputs].sort((a, b) =>
            b.recordedAt.localeCompare(a.recordedAt),
          )[0]
        : latestOutput
      const chainTurns = effectiveReads.flatMap(
        (entry) => entry.task.content.turns,
      )
      const latestTurn = [...chainTurns].sort((a, b) =>
        b.appendedAt.localeCompare(a.appendedAt),
      )[0]
      const latestReadTurn = reopened
        ? [...latestTask.content.turns].sort((a, b) =>
            b.appendedAt.localeCompare(a.appendedAt),
          )[0]
        : latestTurn
      const startedAt = task.createdAt ?? task.content.turns[0]?.appendedAt
      const updatedAt = [
        task.updatedAt,
        latestTask.updatedAt,
        latestOutput?.recordedAt,
        latestTurn?.appendedAt,
        effectiveSettledAt ?? undefined,
        startedAt,
        ...(thread?.messages.map((message) => message.sentAt) ?? []),
        ...(thread?.continuedTurns.map((turn) => turn.sentAt) ?? []),
      ]
        .filter((timestamp): timestamp is string => timestamp !== undefined)
        .sort()
        .at(-1)
      const watchedRead =
        effectiveStatus === "watching"
          ? (latestTask.waitingOn ?? [])
              .map(
                (waitingTaskId) =>
                  taskReadById.get(waitingTaskId) ??
                  input.threadReads?.get(waitingTaskId) ??
                  input.lookup?.(waitingTaskId)?.read,
              )
              .find((candidate) => candidate !== undefined)
          : undefined
      const watching =
        watchedRead === undefined
          ? undefined
          : (clippedTitle(watchedRead.task.title) ??
            `Task ${watchedRead.task.shortId}`)
      const end = effectiveSettledAt
        ? Date.parse(effectiveSettledAt)
        : input.now
      const seconds = startedAt
        ? Math.max(0, Math.floor((end - Date.parse(startedAt)) / 1000))
        : undefined
      const elapsed =
        seconds === undefined
          ? spaceThreadTaskStatusLabel(effectiveStatus, watching)
          : durationLabel(seconds)
      const away = spaceThreadTaskFinished(effectiveStatus)
        ? undefined
        : latestTask.away
      const waits = waitsByTask.get(taskId) ?? []
      const detail =
        away?.statement ??
        (effectiveStatus === "waiting" ||
        waits.some((wait) => wait.kind === "placement")
          ? spaceThreadWaitLabel(waits)
          : undefined) ??
        latestReadOutput?.summary ??
        latestReadTurn?.submission.summary ??
        spaceThreadTaskStatusLabel(effectiveStatus, watching)
      const isChat = !reopened && chatTask(task)
      const root: Types.Mutable<SpaceThreadRoot> = {
        id: taskId,
        ...taskNaming({ task }),
        detail: spaceName === undefined ? detail : `${spaceName} · ${detail}`,
        summary: latestOutput?.body,
        activity: isChat
          ? []
          : outputs
              .filter(
                (output) =>
                  output.attemptId === undefined ||
                  thread?.answeredByMessage.has(output.attemptId) !== true,
              )
              .sort((left, right) =>
                left.recordedAt.localeCompare(right.recordedAt),
              )
              .map((output) => ({
                id: output.outputId,
                title: output.summary,
                recordedAt: output.recordedAt,
                status:
                  output.status === "failed"
                    ? ("failed" as const)
                    : ("finished" as const),
              })),
        turns: [
          ...[
            ...(thread !== undefined &&
            thread.ownTurns.length > task.content.turns.length
              ? thread.ownTurns
              : task.content.turns),
          ]
            .sort((left, right) => left.sequence - right.sequence)
            .flatMap((turn) =>
              threadTurn({
                turnId: turn.turnId,
                submission: turn.submission,
                sentAt: turn.appendedAt,
                fromPerson:
                  thread?.typedTurns.has(turn.turnId) === true ||
                  forwardedTurn(turn) ||
                  deliveredByPerson(turn),
                writer: turnWriter({
                  from: turn.origin.from,
                  spaces: input.spaces,
                  lookup: input.lookup,
                }),
                forwardedNote: forwardedTurnNote({
                  metadata: turn.metadata,
                  spaces: input.spaces,
                  lookup: input.lookup,
                }),
                seen: thread?.seenTurns,
                deliveries: thread?.deliveries,
                previews: input.previews,
                dimensions: input.dimensions,
                reactions: thread?.reactions,
              }),
            ),
          ...(thread?.continuedTurns ?? []).flatMap(
            ({ from, metadata, ...turn }) =>
              threadTurn({
                ...turn,
                writer: turnWriter({
                  from,
                  spaces: input.spaces,
                  lookup: input.lookup,
                }),
                forwardedNote: forwardedTurnNote({
                  metadata,
                  spaces: input.spaces,
                  lookup: input.lookup,
                }),
                seen: thread?.seenTurns,
                previews: input.previews,
                dimensions: input.dimensions,
                reactions: thread?.reactions,
              }),
          ),
        ],
        elapsed,
        status: effectiveStatus,
        startedAt,
        updatedAt,
      }
      const statusLine =
        latestTask.statusLine?.trim() ||
        (reopened ? threadState?.statusLine : undefined)
      if (statusLine) root.statusLine = statusLine
      if (latestTask.executor?.kind === "program") {
        const ended = latestTask.attempts?.at(-1)?.settlement?.terminalOutcome
        root.command = commandStateLabel({
          status: effectiveStatus,
          elapsed,
          summary: ended?.summary,
        })
        if (ended !== undefined && ended !== null && ended.summary.length > 0)
          root.activity = [
            ...(root.activity ?? []),
            {
              id: `${latestTask.content.taskId}:result`,
              title:
                ended.kind === "succeeded"
                  ? `\`\`\`\n${ended.summary}\n\`\`\``
                  : ended.summary,
              recordedAt: ended.recordedAt,
              status: ended.kind === "succeeded" ? "finished" : "failed",
            },
          ]
      }
      const place = latestTask.attempts?.at(-1)?.place
      if (place !== undefined) {
        root.placeId = place.placeId
        const placeHost = latestTask.attempts?.at(-1)?.placeHost ?? place.host
        if (placeHost !== undefined) root.placeComputerId = placeHost.computerId
      }
      const attemptWaiting = latestTask.attempts?.at(-1)?.waiting?.reason
      if (effectiveStatus === "running" && attemptWaiting !== undefined)
        root.attemptWaiting = attemptWaiting
      if (away !== undefined) root.away = away.statement
      if (away?.headline !== undefined && away.place !== true)
        root.awayHeadline = away.headline
      if (away?.readiness !== undefined && away.place !== true)
        root.awayReadiness = away.readiness
      if (watching !== undefined) root.watching = watching
      if (waits.length > 0) root.waits = waits
      if (task.external?.requestId !== undefined)
        root.requestId = task.external.requestId
      const schedule = taskSchedule(task)
      if (schedule !== undefined) root.schedule = schedule
      if (
        !spaceThreadTaskFinished(effectiveStatus) &&
        latestTask.executor?.kind === "person" &&
        input.viewer?.kind === "context_identity" &&
        latestTask.executor.person?.contextIdentityId ===
          input.viewer.contextIdentityId
      )
        root.waitingOnYou = true
      if (thread !== undefined && thread.messages.length > 0)
        root.messages = thread.messages.map((message) => {
          const attachments = messageAttachments(
            message.taskId,
            message.id,
            message.attached,
            input.previews,
            undefined,
            input.dimensions,
          )
          const spaceLinks = spaceThreadSpaceLinks(message.body, input.spaces)
          const projected: Types.Mutable<
            NonNullable<SpaceThreadRoot["messages"]>[number]
          > = {
            id: message.id,
            body: message.body,
            sentAt: message.sentAt,
            carriesRequest: message.requestTaskId !== undefined,
          }
          if (message.requestTaskId !== undefined)
            projected.requestTaskId = message.requestTaskId
          const reacted = threadTargetReactions(
            message.id,
            attachments,
            thread.reactions,
          )
          if (reacted.attachments.length > 0)
            projected.attachments = reacted.attachments
          const links = messageLinks(message.id, message.links, input.previews)
          if (links.length > 0) projected.links = links
          if (spaceLinks.length > 0) projected.spaceLinks = spaceLinks
          if (reacted.reactions !== undefined)
            projected.reactions = reacted.reactions
          if (reacted.imageReactions !== undefined)
            projected.imageReactions = reacted.imageReactions
          return projected
        })
      if (threadState !== undefined) root.thread = threadState
      return [root]
    },
  )
}

type SpaceTaskThreadMessage = {
  readonly id: string
  readonly taskId: string
  readonly body: string
  readonly sentAt: string
  readonly requestTaskId: string | undefined
  readonly attached: ReadonlyArray<StoredMessageFile>
  readonly links: ReadonlyArray<MessageSentLink> | undefined
}

type SpaceThreadReaction = {
  readonly emoji: string
  readonly count: number
  readonly self: boolean
}

type SpaceTaskThread = {
  readonly messages: ReadonlyArray<SpaceTaskThreadMessage>
  readonly reactions: ReadonlyMap<string, ReadonlyArray<SpaceThreadReaction>>
  readonly answeredByMessage: ReadonlySet<string>
  readonly typedTurns: ReadonlySet<string>
  readonly seenTurns: ReadonlyMap<string, string | undefined>
  readonly continuedTurns: ReadonlyArray<{
    readonly taskId: string
    readonly turnId: string
    readonly submission: TaskTurn["submission"]
    readonly sentAt: string
    readonly fromPerson: boolean
    readonly from: TaskTurn["origin"]["from"]
    readonly metadata?: TaskTurn["metadata"]
  }>
  readonly ownTurns: ReadonlyArray<TaskTurn>
  readonly deliveries?: ReadonlyMap<
    string,
    NonNullable<Extract<TaskTranscriptItem, { kind: "turn" }>["delivery"]>
  >
}

const turnBody = (
  submission: TaskTurn["submission"],
  attachments: ReadonlyArray<SpaceThreadAttachment>,
) =>
  submission.parts
    .filter(
      (part) =>
        part.kind === "text" &&
        currentLocationFromPart(part) === undefined &&
        replyOfPart(part) === undefined,
    )
    .map((part) => part.text ?? "")
    .join("\n")
    .trim() || (attachments.length === 0 ? (submission.summary ?? "") : "")

const decodeForwardedTurn = Schema.decodeUnknownOption(
  Schema.Struct({
    steering: Schema.Struct({
      forwardedFrom: Schema.Struct({ turnId: Schema.NonEmptyString }),
      forwardedNote: Schema.optional(Schema.NonEmptyString),
      actorTaskId: Schema.optional(Schema.NonEmptyString),
    }),
  }),
)

const forwardedTurn = (turn: Pick<TaskTurn, "metadata">) =>
  Option.isSome(decodeForwardedTurn(turn.metadata))

const forwardedTurnNote = (input: {
  readonly metadata: TaskTurn["metadata"]
  readonly spaces: ReadonlyArray<SpaceSummary>
  readonly lookup: SpaceThreadTaskLookup | undefined
}) =>
  Option.match(decodeForwardedTurn(input.metadata), {
    onNone: () => undefined,
    onSome: ({ steering }) => {
      const text = steering.forwardedNote?.trim()
      if (text === undefined || text.length === 0) return undefined
      const actorTaskId = steering.actorTaskId
      const conversationSpace =
        actorTaskId === undefined
          ? undefined
          : input.spaces.find((space) => space.activeThreadId === actorTaskId)
      const author =
        conversationSpace !== undefined
          ? spaceThreadName(conversationSpace)
          : actorTaskId === undefined
            ? undefined
            : clippedTitle(input.lookup?.(actorTaskId)?.read.task.title)
      return {
        text,
        ...(author === undefined ? {} : { author }),
      }
    },
  })

const deliveredByPerson = (turn: Pick<TaskTurn, "origin">) =>
  (turn.origin.from.kind === "person" || turn.origin.from.kind === "channel") &&
  (turn.origin.kind === "user" || turn.origin.kind === "external")

const channelMessageIdOf = (turn: Pick<TaskTurn, "origin">) =>
  turn.origin.from.kind === "channel"
    ? turn.origin.from.messageId
    : Option.getOrUndefined(decodeTurnDelivery(turn.origin))?.metadata[
        TASK_DELIVERY_KEY
      ].messageId

const threadTurn = (input: {
  readonly turnId: string
  readonly submission: TaskTurn["submission"]
  readonly sentAt: string
  readonly fromPerson: boolean
  readonly writer: string | undefined
  readonly forwardedNote?: {
    readonly text: string
    readonly author?: string
  }
  readonly seen: ReadonlyMap<string, string | undefined> | undefined
  readonly deliveries?: SpaceTaskThread["deliveries"]
  readonly previews: ReadonlyMap<string, string> | undefined
  readonly dimensions?: ReadonlyMap<string, MediaDimensions>
  readonly reactions:
    | ReadonlyMap<string, ReadonlyArray<SpaceThreadReaction>>
    | undefined
}): Array<NonNullable<SpaceThreadRoot["turns"]>[number]> => {
  const attachments = turnAttachments(
    input.turnId,
    input.submission.parts,
    input.previews,
    undefined,
    input.dimensions,
  )
  const body = turnBody(input.submission, attachments)
  if (!body && attachments.length === 0) return []
  const turn: Types.Mutable<NonNullable<SpaceThreadRoot["turns"]>[number]> = {
    id: input.turnId,
    body,
    sentAt: input.sentAt,
    fromPerson: input.fromPerson,
    ...turnReply(input.submission.parts),
  }
  if (!input.fromPerson && input.writer !== undefined)
    turn.writer = input.writer
  if (input.forwardedNote !== undefined)
    turn.forwardedNote = input.forwardedNote
  const reacted = threadTargetReactions(
    input.turnId,
    attachments,
    input.reactions,
  )
  if (reacted.attachments.length > 0) turn.attachments = reacted.attachments
  const clientMessageId = input.submission.metadata?.clientMessageId
  if (typeof clientMessageId === "string" && clientMessageId.length > 0)
    turn.clientMessageId = clientMessageId
  if (input.seen?.has(input.turnId) === true) {
    turn.seen = true
    const seenAt = input.seen.get(input.turnId)
    if (seenAt !== undefined) turn.seenAt = seenAt
  }
  const delivery = input.deliveries?.get(input.turnId)
  if (delivery?.state === "sending") turn.pending = true
  if (delivery?.state === "not_sent") turn.notSent = { reason: delivery.reason }
  if (reacted.reactions !== undefined) turn.reactions = reacted.reactions
  if (reacted.imageReactions !== undefined)
    turn.imageReactions = reacted.imageReactions
  return [turn]
}

const heldReactions = (
  reactions: ReadonlyArray<SpaceThreadReaction> | undefined,
) => (reactions === undefined || reactions.length === 0 ? undefined : reactions)

const threadTargetReactions = (
  messageId: string,
  attachments: ReadonlyArray<SpaceThreadAttachment>,
  reactions: SpaceTaskThread["reactions"] | undefined,
) => ({
  reactions: heldReactions(reactions?.get(spaceThreadTargetKey(messageId))),
  imageReactions: heldReactions(
    reactions?.get(spaceThreadTargetKey(messageId, { kind: "images" })),
  ),
  attachments: attachments.map((attachment) => {
    const held = heldReactions(
      reactions?.get(
        spaceThreadTargetKey(messageId, {
          kind: "attachment",
          attachmentId: attachment.id,
        }),
      ),
    )
    return held === undefined ? attachment : { ...attachment, reactions: held }
  }),
})

const threadReactions = (
  transcript: TaskTranscript,
  viewer: OwnerPrincipalRef | undefined,
) => {
  const targets = new Map<string, string>()
  for (const item of transcript.items) {
    if (item.kind === "turn") {
      targets.set(item.turnId, item.turnId)
      targets.set(item.entryRef.evidenceId, item.turnId)
      targets.set(`${item.taskId}:turn:${item.turnId}`, item.turnId)
      const delivered =
        item.turn === null ? undefined : channelMessageIdOf(item.turn)
      if (delivered !== undefined) targets.set(delivered, item.turnId)
    }
    if (item.kind === "message") {
      targets.set(item.entryRef.evidenceId, item.entryRef.evidenceId)
      if (item.platformMessageId !== null)
        targets.set(item.platformMessageId, item.entryRef.evidenceId)
    }
  }
  const actorsByTarget = new Map<string, Map<string, Set<string>>>()
  for (const item of transcript.items) {
    if (
      item.kind !== "reaction" ||
      (item.destination.kind === "conversation" &&
        !transcript.tasks.includes(item.destination.taskId))
    )
      continue
    const reacted = targets.get(item.messageId)
    if (reacted === undefined) continue
    const target = spaceThreadTargetKey(reacted, item.target)
    const byEmoji = actorsByTarget.get(target) ?? new Map<string, Set<string>>()
    const actors = byEmoji.get(item.emoji) ?? new Set<string>()
    const actor =
      item.person === undefined
        ? `task:${item.taskId}`
        : `person:${item.person.contextIdentityId}`
    if (item.action === "add") actors.add(actor)
    else actors.delete(actor)
    byEmoji.set(item.emoji, actors)
    actorsByTarget.set(target, byEmoji)
  }
  return new Map(
    [...actorsByTarget].map(([target, byEmoji]) => [
      target,
      [...byEmoji].flatMap(([emoji, actors]) =>
        actors.size === 0
          ? []
          : [
              {
                emoji,
                count: actors.size,
                self:
                  viewer?.kind === "context_identity" &&
                  actors.has(`person:${viewer.contextIdentityId}`),
              },
            ],
      ),
    ]),
  )
}

const threadOf = (
  transcript: TaskTranscript,
  viewer: OwnerPrincipalRef | undefined,
): SpaceTaskThread => ({
  reactions: threadReactions(transcript, viewer),
  messages: transcript.items.flatMap((item) =>
    item.kind === "message" &&
    (item.destination.kind === "channel" ||
      item.destination.taskId === item.taskId) &&
    transcript.tasks.includes(item.taskId) &&
    item.text !== null
      ? [
          {
            id: item.entryRef.evidenceId,
            taskId: item.taskId,
            body: item.text,
            sentAt: item.authoredAt,
            requestTaskId: item.request ?? undefined,
            attached: item.attached,
            links: item.links,
          },
        ]
      : [],
  ),
  answeredByMessage: new Set(
    transcript.items.flatMap((item) => {
      if (item.kind === "reaction")
        return item.attemptId === undefined ? [] : [item.attemptId]
      return item.kind === "message" &&
        (item.destination.kind === "channel" ||
          item.destination.taskId === item.taskId)
        ? [item.attemptId]
        : []
    }),
  ),
  typedTurns: new Set(
    transcript.items.flatMap((item) =>
      item.kind === "turn" &&
      item.taskId === transcript.taskId &&
      item.person !== undefined
        ? [item.turnId]
        : [],
    ),
  ),
  seenTurns: new Map(
    transcript.items.flatMap((item) =>
      item.kind === "turn" && item.seen ? [[item.turnId, item.seenAt]] : [],
    ),
  ),
  continuedTurns: transcript.items.flatMap((item) => {
    if (
      item.kind !== "turn" ||
      item.turn === null ||
      item.taskId === transcript.taskId ||
      !transcript.tasks.includes(item.taskId)
    )
      return []
    return [
      {
        taskId: item.taskId,
        turnId: item.turnId,
        submission: item.turn.submission,
        sentAt: item.turn.appendedAt,
        fromPerson:
          item.person !== undefined ||
          forwardedTurn(item.turn) ||
          deliveredByPerson(item.turn),
        from: item.turn.origin.from,
        ...(item.turn.metadata === undefined
          ? {}
          : { metadata: item.turn.metadata }),
      },
    ]
  }),
  ownTurns: transcript.items.flatMap((item) =>
    item.kind === "turn" &&
    item.taskId === transcript.taskId &&
    item.turn !== null
      ? [item.turn]
      : [],
  ),
  deliveries: new Map(
    transcript.items.flatMap((item) =>
      item.kind === "turn" && item.delivery !== undefined
        ? [[item.turnId, item.delivery] as const]
        : [],
    ),
  ),
})

const awaitsRead = (thread: SpaceTaskThread) =>
  [
    ...thread.typedTurns,
    ...thread.continuedTurns.flatMap((turn) =>
      turn.fromPerson ? [turn.turnId] : [],
    ),
  ].some((turnId) => !thread.seenTurns.has(turnId))

const decodeReplyPart = Schema.decodeUnknownOption(
  Schema.Struct({ replyTo: SpaceThreadReplySchema }),
)
const replyOfPart = (part: { readonly metadata?: unknown }) =>
  Option.getOrUndefined(
    Option.map(decodeReplyPart(part.metadata), (held) => held.replyTo),
  )
export const spaceThreadReplyPart = (reply: SpaceThreadReply) => {
  const replyTo: Types.Mutable<SpaceThreadReply> = {
    messageId: reply.messageId,
    senderName: reply.senderName,
    sentAt: reply.sentAt,
    excerpt: reply.excerpt,
  }
  if (reply.target !== undefined) replyTo.target = reply.target
  return {
    kind: "text" as const,
    text: `Replying to ${reply.senderName}:\n${reply.excerpt
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n")}`,
    metadata: { replyTo },
  }
}
const turnReply = (
  parts: ReadonlyArray<{ readonly metadata?: unknown }>,
): Pick<SpaceThreadMessage, "reply"> => {
  const reply = parts.map(replyOfPart).find((held) => held !== undefined)
  return reply === undefined ? {} : { reply }
}

const decodeSentFilePart = Schema.decodeUnknownOption(
  Schema.Struct({
    pairedUpload: Schema.Struct({
      uploadId: Schema.NonEmptyString,
      fileName: Schema.NonEmptyString,
      mediaType: Schema.NonEmptyString,
      sizeBytes: Schema.Number,
      contentSha256: Schema.optional(Schema.NonEmptyString),
    }),
  }),
)
const previewKind = (mediaType: string) =>
  mediaType.startsWith("image/")
    ? "image"
    : mediaType.startsWith("video/")
      ? "video"
      : mediaType.startsWith("audio/")
        ? "audio"
        : undefined
const playedFromGateway = (mediaType: string | undefined) => {
  const kind = mediaType === undefined ? undefined : previewKind(mediaType)
  return kind === "image" || kind === "video" || kind === "audio"
}
const previewRead = (file: {
  readonly mediaType: string
  readonly sizeBytes: number
}) =>
  playedFromGateway(file.mediaType) ||
  (previewKind(file.mediaType) !== undefined &&
    file.sizeBytes <= MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES)
const mediaPreviewSha256 = (pairedUpload: {
  readonly mediaType: string
  readonly sizeBytes: number
  readonly contentSha256?: string | undefined
}) => (previewRead(pairedUpload) ? pairedUpload.contentSha256 : undefined)
type PreviewSource = {
  readonly taskId: string
  readonly turns: ReadonlyArray<{
    readonly submission: { readonly parts: TaskTurn["submission"]["parts"] }
  }>
}
const mediaPreviewSha256s = (content: PreviewSource) =>
  content.turns.flatMap((turn) =>
    turn.submission.parts.flatMap((part) =>
      Option.toArray(decodeSentFilePart(part.metadata)).flatMap(
        ({ pairedUpload }) => {
          const sha256 = mediaPreviewSha256(pairedUpload)
          return sha256 === undefined
            ? []
            : [{ sha256, mediaType: pairedUpload.mediaType }]
        },
      ),
    ),
  )

const ServedPortAnswerSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), data: ServedPortViewSchema }),
  ServedPortViewSchema,
])

const linkImagesOf = (
  links: ReadonlyArray<MessageSentLink> | undefined,
): ReadonlyArray<StoredMessageFile> =>
  (links ?? []).flatMap((link) =>
    link.kind === "web"
      ? [
          ...(link.image === null ? [] : [link.image]),
          ...(link.icon === undefined ? [] : [link.icon]),
        ]
      : [],
  )

const webLinkTitle = (url: string) =>
  URL.canParse(url) ? new URL(url).host : url

const messageLinks = (
  messageId: string,
  links: ReadonlyArray<MessageSentLink> | undefined,
  previews: ReadonlyMap<string, string> | undefined,
): Array<SpaceThreadLink> =>
  (links ?? []).map((link, index): SpaceThreadLink => {
    const id = `${messageId}:link:${index}`
    if (link.kind === "port")
      return { kind: "port", id, title: link.title, port: link.port }
    const projected: Types.Mutable<
      Extract<SpaceThreadLink, { readonly kind: "web" }>
    > = {
      kind: "web",
      id,
      url: link.url,
      title: link.title ?? webLinkTitle(link.url),
    }
    const image =
      link.image === null ? undefined : previews?.get(link.image.sha256)
    if (image !== undefined) projected.image = image
    const icon =
      link.icon === undefined ? undefined : previews?.get(link.icon.sha256)
    if (icon !== undefined) projected.icon = icon
    return projected
  })

export const conversationMediaFiles = (transcript: TaskTranscript) =>
  transcript.items.flatMap((item) => {
    const evidenceId = item.entryRef.evidenceId
    if (!evidenceId.startsWith("journal:")) return []
    const files =
      item.kind === "message"
        ? [...item.attached, ...linkImagesOf(item.links)]
        : item.kind === "turn" && item.turn !== null
          ? item.turn.submission.parts.flatMap((part) =>
              Option.toArray(decodeSentFilePart(part.metadata)).flatMap(
                ({ pairedUpload }) =>
                  pairedUpload.contentSha256 === undefined
                    ? []
                    : [
                        {
                          sha256: pairedUpload.contentSha256,
                          mediaType: pairedUpload.mediaType,
                          sizeBytes: pairedUpload.sizeBytes,
                        },
                      ],
              ),
            )
          : []
    return files.filter(previewRead).map((file) => ({
      taskId: item.taskId,
      entryId: evidenceId.slice("journal:".length),
      sha256: file.sha256,
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
    }))
  })
const sentFileDescription = (file: {
  readonly fileName: string
  readonly mediaType: string
  readonly sizeBytes: number
}) => {
  const size =
    file.sizeBytes >= 1_000_000
      ? `${(file.sizeBytes / 1_000_000).toFixed(1)} MB`
      : file.sizeBytes >= 1_000
        ? `${Math.round(file.sizeBytes / 1_000)} KB`
        : `${file.sizeBytes} B`
  if (file.mediaType.startsWith("image/")) return size
  if (isArtifactMediaType(file.mediaType)) return "Page"
  return `${fileTypeLabel(file.fileName, file.mediaType)} · ${size}`
}

const turnMessageId = (taskId: string, turnId: string) =>
  `${taskId}:turn:${turnId}`

const ForwardingCallSchema = Schema.Struct({
  kind: Schema.Literal("tool_call"),
  name: Schema.String.check(Schema.isEndingWith("update_task")),
  status: Schema.Literal("completed"),
  disposition: Schema.Literal("succeeded"),
  inputs: Schema.Struct({
    action: Schema.Literal("message"),
    forward: Schema.Array(Schema.NonEmptyString),
  }),
  outputs: Schema.Struct({
    result: Schema.Struct({
      output: Schema.Union([
        Schema.Struct({ taskId: Schema.NonEmptyString }),
        Schema.Struct({
          targetTaskRef: Schema.Struct({ taskId: Schema.NonEmptyString }),
        }),
      ]),
    }),
  }),
})
const decodeForwardingCall = Schema.decodeUnknownOption(ForwardingCallSchema)

export const conversationForwards = (
  transcripts: ReadonlyArray<TaskTranscript>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const forwards = new Map<string, ReadonlyArray<string>>()
  for (const transcript of transcripts) {
    const messageOfTurn = new Map(
      transcript.items.flatMap((item) =>
        item.kind === "turn"
          ? [[item.turnId, turnMessageId(item.taskId, item.turnId)] as const]
          : [],
      ),
    )
    const threadOfTask = new Map(
      transcript.threads.flatMap((thread) =>
        thread.tasks.map((taskId) => [taskId, thread.taskId] as const),
      ),
    )
    const forward = (messageId: string, target: string) => {
      const targets = forwards.get(messageId) ?? []
      if (!targets.includes(target))
        forwards.set(messageId, [...targets, target])
    }
    for (const thread of transcript.threads)
      for (const from of thread.forwarded) {
        const messageId = turnMessageId(from.taskId, from.turnId)
        const anchoredHere =
          thread.anchor !== null &&
          turnMessageId(thread.anchor.taskId, thread.anchor.turnId) ===
            messageId
        if (!anchoredHere) forward(messageId, thread.taskId)
      }
    for (const item of transcript.items) {
      const call = decodeForwardingCall(item)
      if (Option.isNone(call)) continue
      const output = call.value.outputs.result.output
      const target =
        "taskId" in output ? output.taskId : output.targetTaskRef.taskId
      for (const turnId of call.value.inputs.forward) {
        const messageId = messageOfTurn.get(turnId)
        if (messageId !== undefined)
          forward(messageId, threadOfTask.get(target) ?? target)
      }
    }
  }
  return forwards
}

const cameOverChannel = (item: TaskTranscript["items"][number]) =>
  item.kind === "turn" && item.turn?.origin.from.kind === "channel"

export const conversationAnsweringChannel = (
  transcript: TaskTranscript,
): boolean => {
  const personTurns = transcript.items.filter(
    (
      item,
    ): item is Extract<TaskTranscript["items"][number], { kind: "turn" }> =>
      item.kind === "turn" &&
      item.taskId === transcript.rootId &&
      item.person !== undefined &&
      item.turn !== null,
  )
  if (personTurns.some((item) => !item.seen && !cameOverChannel(item)))
    return false
  const latest = personTurns.findLast((item) => item.seen) ?? personTurns.at(-1)
  return latest !== undefined && cameOverChannel(latest)
}

const conversationPersonTurns = (transcript: TaskTranscript) =>
  transcript.items.flatMap((item) =>
    item.kind === "turn" &&
    item.taskId === transcript.rootId &&
    item.person !== undefined &&
    item.turn !== null &&
    !cameOverChannel(item)
      ? [item.turn]
      : [],
  )

const conversationTurnWriters = (
  transcripts: ReadonlyArray<TaskTranscript>,
): ReadonlyMap<string, ContextIdentityRef> =>
  new Map(
    transcripts.flatMap((transcript) =>
      transcript.items.flatMap((item) =>
        item.kind === "turn" &&
        item.taskId === transcript.rootId &&
        item.person !== undefined &&
        !cameOverChannel(item)
          ? [[turnMessageId(item.taskId, item.turnId), item.person] as const]
          : [],
      ),
    ),
  )

const conversationSeenTurns = (
  transcripts: ReadonlyArray<TaskTranscript>,
): ReadonlyMap<string, string | undefined> =>
  new Map(
    transcripts.flatMap((transcript) =>
      transcript.items.flatMap((item) =>
        item.kind === "turn" &&
        item.taskId === transcript.rootId &&
        item.seen &&
        !cameOverChannel(item)
          ? [[turnMessageId(item.taskId, item.turnId), item.seenAt] as const]
          : [],
      ),
    ),
  )

const fileAttachment = (input: {
  readonly id: string
  readonly fileName: string
  readonly mediaType: string
  readonly sizeBytes: number
  readonly src: string | undefined
  readonly dimensions?: MediaDimensions | undefined
  readonly stored?: {
    readonly taskId: string
    readonly sha256: string
    readonly entryId?: string
  }
  readonly sourceTaskId?: string
}): SpaceThreadAttachment => {
  const attachment: Types.Mutable<SpaceThreadAttachment> = {
    id: input.id,
    name: input.fileName,
    description: sentFileDescription(input),
  }
  if (input.sourceTaskId !== undefined)
    attachment.sourceTaskId = input.sourceTaskId
  const kind = previewKind(input.mediaType)
  if (
    input.stored !== undefined &&
    (kind === undefined || input.src === undefined)
  )
    attachment.stored = input.stored
  if (isDiffDocument(input.fileName, input.mediaType))
    attachment.fileKind = "diff"
  if (isArtifactMediaType(input.mediaType)) attachment.fileKind = "artifact"
  if (input.src === undefined) return attachment
  if (kind === "audio") attachment.audio = { src: input.src }
  else if (kind === "video")
    attachment.video =
      input.dimensions === undefined
        ? { src: input.src }
        : {
            src: input.src,
            width: input.dimensions.width,
            height: input.dimensions.height,
          }
  else
    attachment.preview =
      input.dimensions === undefined
        ? { src: input.src, alt: input.fileName }
        : {
            src: input.src,
            alt: input.fileName,
            width: input.dimensions.width,
            height: input.dimensions.height,
          }
  return attachment
}

const turnAttachments = (
  turnId: string,
  parts: TaskTurn["submission"]["parts"],
  previews: ReadonlyMap<string, string> | undefined,
  taskId?: string,
  dimensions?: ReadonlyMap<string, MediaDimensions>,
): Array<SpaceThreadAttachment> => [
  ...parts.flatMap((part) => {
    const location = currentLocationFromPart(part)
    return location ? [currentLocationAttachment(location)] : []
  }),
  ...parts.flatMap((part) =>
    Option.toArray(decodeSentFilePart(part.metadata)).map(
      ({ pairedUpload }) => {
        const sha256 = mediaPreviewSha256(pairedUpload)
        return fileAttachment({
          id: `${turnId}:${pairedUpload.uploadId}`,
          fileName: pairedUpload.fileName,
          mediaType: pairedUpload.mediaType,
          sizeBytes: pairedUpload.sizeBytes,
          src: sha256 === undefined ? undefined : previews?.get(sha256),
          dimensions:
            sha256 === undefined ? undefined : dimensions?.get(sha256),
          ...(taskId === undefined || pairedUpload.contentSha256 === undefined
            ? {}
            : { stored: { taskId, sha256: pairedUpload.contentSha256 } }),
        })
      },
    ),
  ),
]

const messageAttachments = (
  taskId: string,
  messageId: string,
  attached: ReadonlyArray<StoredMessageFile>,
  previews: ReadonlyMap<string, string> | undefined,
  sourceTasks?: ReadonlyMap<string, string>,
  dimensions?: ReadonlyMap<string, MediaDimensions>,
): Array<SpaceThreadAttachment> =>
  attached.map((file) =>
    fileAttachment({
      id: `${messageId}:${file.sha256}`,
      fileName: file.name,
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
      stored: messageId.startsWith("journal:")
        ? {
            taskId,
            sha256: file.sha256,
            entryId: messageId.slice("journal:".length),
          }
        : { taskId, sha256: file.sha256 },
      sourceTaskId: sourceTasks?.get(file.sha256),
      src:
        previewKind(file.mediaType) === undefined
          ? undefined
          : previews?.get(file.sha256),
      dimensions:
        previewKind(file.mediaType) === undefined
          ? undefined
          : dimensions?.get(file.sha256),
    }),
  )

const messageMediaFiles = (
  messages: ReadonlyArray<{
    readonly taskId: string
    readonly attached: ReadonlyArray<StoredMessageFile>
    readonly links?: ReadonlyArray<MessageSentLink> | undefined
  }>,
) =>
  messages.flatMap((message) =>
    [...message.attached, ...linkImagesOf(message.links)].flatMap((file) =>
      previewRead(file)
        ? [
            {
              taskId: message.taskId,
              sha256: file.sha256,
              mediaType: file.mediaType,
            },
          ]
        : [],
    ),
  )

const latestFailedTurn = (read: TaskRead) => {
  const outcome = read.task.attempts?.at(-1)?.settlement?.terminalOutcome
  return outcome?.kind === "failed" ? outcome : undefined
}

const markUnansweredFailures = (
  messages: ReadonlyArray<SpaceThreadMessage>,
  failure: {
    readonly taskId: string
    readonly summary: string
    readonly recordedAt: string
  },
  spaceSpeaker: SpaceThreadMessage["sender"],
): ReadonlyArray<SpaceThreadMessage> => {
  const failedAt = Date.parse(failure.recordedAt)
  const lastAnswer = messages.findLastIndex(
    (message) => message.sender.id === spaceSpeaker.id,
  )
  return messages.map((message, index) =>
    index > lastAnswer &&
    message.taskId === failure.taskId &&
    message.sender.isSelf === true &&
    Date.parse(message.sentAt) <= failedAt
      ? { ...message, replyFailure: { summary: failure.summary } }
      : message,
  )
}

type SpaceThreadPeople = ReadonlyMap<string, SpaceThreadPerson>

const spaceThreadPeopleOf = (
  group: SpaceThreadGroupConversation | undefined,
): SpaceThreadPeople =>
  new Map(
    (group?.people ?? []).map(
      (person) => [person.person.contextIdentityId, person] as const,
    ),
  )

const personSender = (
  id: string,
  isSelf: boolean,
  people: SpaceThreadPeople | undefined,
): SpaceThreadParticipant => {
  if (isSelf) return { id, name: "You", isSelf }
  const person = people?.get(id)
  const name = person?.name ?? "Member"
  return person?.avatar === undefined || person.avatar === null
    ? { id, name, isSelf }
    : { id, name, isSelf, avatar: person.avatar }
}

export const projectSpaceThreadMessages = (input: {
  readonly rows: ReadonlyArray<SpaceThreadRow>
  readonly content: TaskContent
  readonly viewer: OwnerPrincipalRef
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly writers: ReadonlyMap<string, ContextIdentityRef>
  readonly seen: ReadonlyMap<string, string | undefined>
  readonly previews?: ReadonlyMap<string, string>
  readonly dimensions?: ReadonlyMap<string, MediaDimensions>
  readonly people?: SpaceThreadPeople
}): ReadonlyArray<SpaceThreadMessage> => {
  const scopeRow = input.rows.some((row) => row.scopeRow)
  const messages: SpaceThreadMessage[] = []
  if (scopeRow) {
    for (const turn of input.content.turns) {
      const id = turnMessageId(input.content.taskId, turn.turnId)
      const writer = input.writers.get(id)
      if (writer === undefined) continue
      const attachments = turnAttachments(
        turn.turnId,
        turn.submission.parts,
        input.previews,
        input.content.taskId,
        input.dimensions,
      )
      const body = turnBody(turn.submission, attachments)
      if (!body && attachments.length === 0) continue
      const isSelf =
        input.viewer.kind === "context_identity" &&
        writer.contextIdentityId === input.viewer.contextIdentityId
      messages.push({
        id,
        taskId: input.content.taskId,
        clientMessageId:
          typeof turn.submission.metadata?.clientMessageId === "string"
            ? turn.submission.metadata.clientMessageId
            : undefined,
        sender: personSender(writer.contextIdentityId, isSelf, input.people),
        sentAt: turn.appendedAt,
        body,
        attachments,
        seen: input.seen.has(id),
        seenAt: input.seen.get(id),
        ...turnReply(turn.submission.parts),
      })
    }
  }
  for (const message of input.content.messages ?? []) {
    messages.push({
      id: message.messageId,
      taskId: message.taskId,
      sender: input.spaceSpeaker,
      sentAt: message.recordedAt,
      body: message.body,
      tone: message.tone,
      attachments: [],
    })
  }
  return messages.sort(compareMessages)
}

const conversationTurnTargets = (
  transcripts: ReadonlyArray<TaskTranscript>,
): ReadonlyMap<string, string> =>
  new Map(
    transcripts.flatMap((transcript) =>
      transcript.items.flatMap((item) =>
        item.kind === "turn"
          ? [
              [
                item.entryRef.evidenceId,
                turnMessageId(item.taskId, item.turnId),
              ] as const,
            ]
          : [],
      ),
    ),
  )

function conversationReactions(
  transcripts: ReadonlyArray<TaskTranscript>,
  viewer?: OwnerPrincipalRef,
) {
  const targets = conversationTurnTargets(transcripts)
  const reactions = new Map<string, Map<string, Set<string>>>()
  for (const transcript of transcripts) {
    for (const item of transcript.items) {
      if (
        item.kind !== "reaction" ||
        item.destination.kind !== "conversation" ||
        item.destination.taskId !== transcript.rootId
      )
        continue
      const key = spaceThreadTargetKey(
        targets.get(item.messageId) ?? item.messageId,
        item.target,
      )
      const byEmoji = reactions.get(key) ?? new Map<string, Set<string>>()
      const actors = byEmoji.get(item.emoji) ?? new Set<string>()
      const actor =
        item.person === undefined
          ? `task:${item.taskId}`
          : `person:${item.person.contextIdentityId}`
      if (item.action === "add") actors.add(actor)
      else actors.delete(actor)
      byEmoji.set(item.emoji, actors)
      reactions.set(key, byEmoji)
    }
  }
  return new Map(
    [...reactions].map(([key, emojis]) => [
      key,
      [...emojis].flatMap(([emoji, actors]) =>
        actors.size === 0
          ? []
          : [
              {
                emoji,
                count: actors.size,
                self:
                  viewer?.kind === "context_identity" &&
                  actors.has(`person:${viewer.contextIdentityId}`),
              },
            ],
      ),
    ]),
  )
}

export function projectConversationReactions(
  transcripts: ReadonlyArray<TaskTranscript>,
  messages: ReadonlyArray<SpaceThreadMessage>,
  viewer?: OwnerPrincipalRef,
): ReadonlyArray<SpaceThreadMessage> {
  const byTarget = conversationReactions(transcripts, viewer)
  if (byTarget.size === 0) return messages
  return messages.map((message) => {
    const text = byTarget.get(spaceThreadTargetKey(message.id))
    const images = byTarget.get(
      spaceThreadTargetKey(message.id, { kind: "images" }),
    )
    const attachments = message.attachments.map((attachment) => {
      const reactions = byTarget.get(
        spaceThreadTargetKey(message.id, {
          kind: "attachment",
          attachmentId: attachment.id,
        }),
      )
      return reactions === undefined ? attachment : { ...attachment, reactions }
    })
    return text === undefined &&
      images === undefined &&
      attachments.every((attachment, index) =>
        Object.is(attachment, message.attachments[index]),
      )
      ? message
      : {
          ...message,
          reactions: text ?? message.reactions,
          imageReactions: images ?? message.imageReactions,
          attachments,
        }
  })
}

const conversationMessageItems = (transcript: TaskTranscript) =>
  transcript.items.flatMap((item) =>
    item.kind === "message" &&
    item.destination.kind === "conversation" &&
    transcript.tasks.includes(item.destination.taskId) &&
    item.text !== null
      ? [{ ...item, text: item.text }]
      : [],
  )

const forwardedFileTaskIds = (
  files: ReadonlyArray<
    | { readonly task: string; readonly file: string }
    | { readonly path: string }
    | { readonly value: string }
  >,
): ReadonlyMap<string, string> | undefined => {
  let map: Map<string, string> | undefined
  for (const entry of files) {
    if ("task" in entry) {
      map ??= new Map()
      map.set(entry.file, entry.task)
    }
  }
  return map
}

const conversationMessages = (
  transcript: TaskTranscript,
  spaceSpeaker: SpaceThreadParticipant,
  previews?: ReadonlyMap<string, string>,
  dimensions?: ReadonlyMap<string, MediaDimensions>,
): ReadonlyArray<SpaceThreadMessage> =>
  conversationMessageItems(transcript).map((item) => {
    const message: Types.Mutable<SpaceThreadMessage> = {
      id: item.entryRef.evidenceId,
      taskId: item.taskId,
      sender: spaceSpeaker,
      sentAt: item.authoredAt,
      body: item.text,
      carriesRequest: item.request !== null,
      attachments: messageAttachments(
        item.taskId,
        item.entryRef.evidenceId,
        item.attached,
        previews,
        forwardedFileTaskIds(item.files),
        dimensions,
      ),
    }
    if (item.request !== null) message.requestTaskId = item.request
    const links = messageLinks(item.entryRef.evidenceId, item.links, previews)
    if (links.length > 0) message.links = links
    return message
  })

const conversationTurnMessages = (
  transcript: TaskTranscript,
  viewer: OwnerPrincipalRef,
  previews?: ReadonlyMap<string, string>,
  people?: SpaceThreadPeople,
  dimensions?: ReadonlyMap<string, MediaDimensions>,
): ReadonlyArray<SpaceThreadMessage> =>
  transcript.items.flatMap((item): ReadonlyArray<SpaceThreadMessage> => {
    if (
      item.kind !== "turn" ||
      item.turn === null ||
      item.turn.submission.kind !== "prompt" ||
      !transcript.tasks.includes(item.taskId) ||
      item.person === undefined ||
      (item.taskId === transcript.rootId && cameOverChannel(item))
    )
      return []
    const personId = item.person.contextIdentityId
    const self =
      viewer.kind === "context_identity" &&
      personId === viewer.contextIdentityId
    return [
      {
        id: turnMessageId(item.taskId, item.turnId),
        taskId: item.taskId,
        clientMessageId:
          typeof item.turn.submission.metadata?.clientMessageId === "string"
            ? item.turn.submission.metadata.clientMessageId
            : undefined,
        sender: personSender(personId, self, people),
        sentAt: item.authoredAt,
        body: item.turn.submission.parts
          .flatMap((part) =>
            part.kind === "text" && replyOfPart(part) === undefined
              ? [part.text]
              : [],
          )
          .join("\n"),
        attachments: turnAttachments(
          item.turnId,
          item.turn.submission.parts,
          previews,
          item.taskId,
          dimensions,
        ),
        seen: item.seen,
        seenAt: item.seenAt,
        pending: item.delivery?.state === "sending" ? true : undefined,
        notSent:
          item.delivery?.state === "not_sent"
            ? { reason: item.delivery.reason }
            : undefined,
        ...turnReply(item.turn.submission.parts),
      },
    ]
  })

function projectConversationReplies(input: {
  readonly transcripts: ReadonlyArray<TaskTranscript>
  readonly messages: ReadonlyArray<SpaceThreadMessage>
  readonly viewer: OwnerPrincipalRef
  readonly spaceSpeaker: SpaceThreadParticipant
  readonly people?: SpaceThreadPeople
}): ReadonlyArray<SpaceThreadMessage> {
  const quoted = new Map(
    input.transcripts.flatMap((transcript) =>
      transcript.items.flatMap((item) =>
        item.kind === "message" &&
        item.destination.kind === "conversation" &&
        transcript.tasks.includes(item.destination.taskId) &&
        item.replyTo !== null
          ? [[item.entryRef.evidenceId, item.replyTo] as const]
          : [],
      ),
    ),
  )
  if (quoted.size === 0) return input.messages
  const targets = conversationTurnTargets(input.transcripts)
  const quotable = new Map(
    [
      ...input.transcripts.flatMap((transcript) => [
        ...conversationTurnMessages(
          transcript,
          input.viewer,
          undefined,
          input.people,
        ),
        ...conversationMessages(transcript, input.spaceSpeaker),
      ]),
      ...input.messages,
    ].map((message) => [message.id, message]),
  )
  return input.messages.map((message) => {
    const reference = quoted.get(message.id)
    const parent =
      reference === undefined
        ? undefined
        : quotable.get(targets.get(reference) ?? reference)
    return parent === undefined || parent.id === message.id
      ? message
      : {
          ...message,
          reply: {
            messageId: parent.id,
            senderName: parent.sender.name,
            sentAt: parent.sentAt,
            excerpt: spaceThreadMessageExcerpt(parent),
          },
        }
  })
}

export function projectConversationMessages(input: {
  readonly transcript: TaskTranscript
  readonly viewer: OwnerPrincipalRef
  readonly spaceSpeaker: SpaceThreadParticipant
  readonly previews?: ReadonlyMap<string, string>
  readonly dimensions?: ReadonlyMap<string, MediaDimensions>
  readonly people?: SpaceThreadPeople
}): ReadonlyArray<SpaceThreadMessage> {
  return projectConversationReplies({
    transcripts: [input.transcript],
    messages: projectConversationReactions(
      [input.transcript],
      [
        ...conversationTurnMessages(
          input.transcript,
          input.viewer,
          input.previews,
          input.people,
          input.dimensions,
        ),
        ...conversationMessages(
          input.transcript,
          input.spaceSpeaker,
          input.previews,
          input.dimensions,
        ),
      ].sort(compareMessages),
      input.viewer,
    ),
    viewer: input.viewer,
    spaceSpeaker: input.spaceSpeaker,
    people: input.people,
  })
}

type SubtreeCommandReceipt = typeof SubtreeCommandReceiptEnvelopeSchema.Type

export const projectSpaceThreadDelegations = (input: {
  readonly taskId: string
  readonly receipts: ReadonlyArray<unknown>
  readonly spaces: ReadonlyArray<SpaceSummary>
  readonly glanceOf: (receipt: SubtreeCommandReceipt) => TaskGlance | undefined
}): ReadonlyArray<SpaceThreadDelegation & { readonly decidedAt: string }> =>
  input.receipts
    .flatMap((raw) => {
      const decoded = decodeSubtreeCommandReceipt(raw)
      if (Option.isNone(decoded)) return []
      const receipt = decoded.value
      const command = receipt.metadata.subtreeCommand
      if (
        receipt.taskId !== input.taskId ||
        command.sourceTaskRef.taskId !== input.taskId
      )
        return []
      const space = input.spaces.find(
        (entry) => entry.id === command.targetSpaceRef.spaceId,
      )
      const glance = input.glanceOf(receipt)
      if (space === undefined || glance === undefined) return []
      return [
        {
          id: command.commandId,
          command: command.command,
          spaceName: spaceThreadName(space),
          target: {
            taskId: command.targetTaskRef.taskId,
            space: space.slug,
            rootId: command.targetRootRef.taskId,
            ...glance.naming,
          },
          ...glance.live,
          decidedAt: command.decidedAt,
        },
      ]
    })
    .sort(
      (left, right) =>
        left.decidedAt.localeCompare(right.decidedAt) ||
        left.id.localeCompare(right.id),
    )

export const attachSpaceThreadDelegations = (input: {
  readonly taskId: string
  readonly messages: ReadonlyArray<SpaceThreadMessage>
  readonly delegations: ReadonlyArray<
    SpaceThreadDelegation & { readonly decidedAt: string }
  >
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
}): ReadonlyArray<SpaceThreadMessage> => {
  if (input.delegations.length === 0) return input.messages
  const delegations = input.delegations.map(
    ({ decidedAt: _decidedAt, ...delegation }) => delegation,
  )
  const replyIndex = input.messages.findLastIndex(
    (message) =>
      message.sender.id === input.spaceSpeaker.id &&
      message.taskId === input.taskId,
  )
  if (replyIndex >= 0)
    return input.messages.map((message, index) =>
      index === replyIndex ? { ...message, delegations } : message,
    )
  return [
    ...input.messages,
    {
      id: `${input.taskId}:delegations`,
      sender: input.spaceSpeaker,
      sentAt: input.delegations.at(-1)?.decidedAt ?? "",
      body: "",
      attachments: [],
      delegations,
    },
  ].sort(compareMessages)
}

const threadCursorMemory = 32

const decodeTaskRead = Schema.decodeUnknownOption(TaskReadSchema)

const recordAttempts = (record: SpaceViewTask) => {
  const latest =
    record.attempt === undefined
      ? []
      : [
          {
            phase: record.attempt.phase,
            waiting: record.attempt.waiting,
            place: record.attempt.place,
            settlement:
              record.attempt.outcome === undefined
                ? null
                : { terminalOutcome: record.attempt.outcome },
          },
        ]
  return record.lastOutcome !== undefined &&
    record.attempt?.outcome === undefined
    ? [{ settlement: { terminalOutcome: record.lastOutcome } }, ...latest]
    : latest
}

const readOfRecord = (record: SpaceViewTask, known: TaskRead | undefined) =>
  decodeTaskRead({
    task: {
      content: {
        ...(record.content ??
          known?.task.content ?? {
            taskId: record.taskId,
            turns: [],
            outputs: [],
            evidenceRefs: [],
          }),
        messages: record.messages,
      },
      shortId: record.shortId,
      title: record.title,
      statusLine: record.statusLine,
      status: record.status,
      waitingOn: record.waitingOn,
      away: record.away,
      external:
        record.requestId !== undefined
          ? { kind: "request", requestId: record.requestId }
          : undefined,
      standing: record.standing,
      triggers: record.triggers,
      attempts: recordAttempts(record),
      settlement:
        record.expired === true
          ? { externalResult: { kind: "request", outcome: "expired" } }
          : undefined,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      lineage: record.lineage,
      rootRef: record.rootRef,
      spaceRef: record.spaceRef,
      evidenceRefs: record.receipts.map((evidenceId) => ({
        kind: "receipt",
        taskId: record.taskId,
        evidenceId,
      })),
      dependsOn: record.dependsOn,
      executor: record.executor,
    },
  })

const readOfStartedFacts = (
  facts: SpaceThreadTaskFacts,
  row: SpaceThreadRow,
) => {
  const named: Types.Mutable<Pick<TaskRead["task"], "title">> = {}
  if (facts.title !== undefined) named.title = facts.title
  return decodeTaskRead({
    task: {
      content: {
        taskId: facts.taskId,
        turns: [],
        outputs: [],
        evidenceRefs: [],
      },
      shortId: facts.shortId,
      ...named,
      status: row.taskStatus,
      createdAt: facts.createdAt,
      rootRef: row.rootRef,
      spaceRef: { spaceId: row.space.spaceId },
      lineage: [
        ...(facts.childOfRoot
          ? [
              {
                relation: "parent",
                rootRef: row.rootRef,
                taskRef: row.rootRef,
                evidenceRefs: [],
                createdAt: facts.createdAt,
              },
            ]
          : []),
        ...(facts.startedFrom === undefined
          ? []
          : [
              {
                relation: "started_from",
                rootRef: facts.startedFrom,
                taskRef: facts.startedFrom,
                evidenceRefs: [],
                createdAt: facts.createdAt,
              },
            ]),
      ],
    },
  })
}

const listedWithRecord = (
  tasks: ReadonlyArray<ListedTask>,
  record: SpaceViewTask,
): ReadonlyArray<ListedTask> => {
  const known = tasks.find((task) => task.taskId === record.taskId)
  const listed: Types.Mutable<ListedTask> = {
    taskId: record.taskId,
    shortId: record.shortId,
    status: record.status,
    attempts: record.attempted
      ? known?.attempts !== undefined && known.attempts.length > 0
        ? known.attempts
        : [record.taskId]
      : [],
  }
  if (record.title !== undefined) listed.title = record.title
  if (record.expired === true) listed.expired = true
  if (record.standing !== undefined) listed.standing = record.standing
  if (record.createdAt !== undefined) listed.createdAt = record.createdAt
  if (record.updatedAt !== undefined) listed.updatedAt = record.updatedAt
  if (record.lineage !== undefined)
    listed.lineage = record.lineage.map((edge) => ({
      relation: edge.relation,
      taskRef: edge.taskRef,
    }))
  if (record.triggers !== undefined)
    listed.triggers = record.triggers.map((trigger) => {
      const entry: Types.Mutable<NonNullable<ListedTask["triggers"]>[number]> =
        { key: trigger.key }
      if (trigger.label !== undefined) entry.label = trigger.label
      if (trigger.nextAt !== undefined) entry.nextAt = trigger.nextAt
      return entry
    })
  if (record.executor !== undefined)
    listed.executor =
      record.executor.plugin === undefined
        ? { kind: record.executor.kind }
        : { kind: record.executor.kind, plugin: record.executor.plugin }
  if (record.declaration !== undefined) listed.declaration = record.declaration
  return known === undefined
    ? [...tasks, listed]
    : tasks.map((task) => (task.taskId === record.taskId ? listed : task))
}

const patchedList = <A>(
  items: ReadonlyArray<A>,
  patch: {
    readonly changed: ReadonlyArray<A>
    readonly removed: ReadonlyArray<string>
    readonly order?: ReadonlyArray<string> | undefined
    readonly moves?: ReadonlyArray<SpaceViewRowMove> | undefined
  },
  idOf: (item: A) => string,
): ReadonlyArray<A> => {
  const byId = new Map<string, A>(items.map((item) => [idOf(item), item]))
  for (const item of patch.changed) byId.set(idOf(item), item)
  for (const id of patch.removed) byId.delete(id)
  const order =
    patch.order ??
    spaceViewMovedOrder(
      spaceViewHeldOrder(
        items.map(idOf),
        patch.removed,
        patch.changed.map(idOf),
      ),
      patch.moves ?? [],
    )
  return order.flatMap((id) => {
    const item = byId.get(id)
    return item === undefined ? [] : [item]
  })
}

const transcriptItemKey = (item: TaskTranscriptItem) =>
  item.kind === "turn"
    ? JSON.stringify(["turn", item.taskId, item.turnId])
    : item.entryRef.evidenceId

const undeliveredTurn = (item: TaskTranscriptItem) =>
  item.kind === "turn" && item.delivery !== undefined

const turnOrItsStandIn = (
  known: TaskTranscriptItem | undefined,
  item: TaskTranscriptItem,
) =>
  known !== undefined && undeliveredTurn(item) && !undeliveredTurn(known)
    ? known
    : item

const mergedTranscript = (
  base: TaskTranscript,
  delta: SpaceViewChange["transcripts"][number],
): TaskTranscript => {
  const held = new Map<string, TaskTranscriptItem>()
  for (const item of base.items) {
    const key = transcriptItemKey(item)
    held.set(key, turnOrItsStandIn(held.get(key), item))
  }
  const incoming = new Map<string, TaskTranscriptItem>()
  for (const item of delta.transcript.items) {
    const key = transcriptItemKey(item)
    incoming.set(
      key,
      turnOrItsStandIn(incoming.get(key) ?? held.get(key), item),
    )
  }
  const { earlier: _tail, ...since } = delta.transcript
  const mergedItems = [
    ...[...held].map(([key, item]) => incoming.get(key) ?? item),
    ...[...incoming].flatMap(([key, item]) => (held.has(key) ? [] : [item])),
  ]
  return {
    ...since,
    items:
      mergedItems.length > THREAD_REPLICA_ITEMS_MOST
        ? mergedItems.slice(-THREAD_REPLICA_ITEMS_MOST)
        : mergedItems,
    threads:
      delta.threads === undefined
        ? base.threads
        : patchedList(base.threads, delta.threads, (thread) => thread.taskId),
    ...(base.earlier === undefined ? {} : { earlier: base.earlier }),
  }
}

const HistoryCursorJson = Schema.fromJsonString(
  Schema.Struct({
    end: Schema.NullOr(Schema.String),
    threads: Schema.Array(
      Schema.Struct({ rootId: Schema.String, earlier: Schema.String }),
    ),
    horizon: Schema.NullOr(Schema.String),
  }),
)
type HistoryCursor = typeof HistoryCursorJson.Type
const encodeHistoryCursor = Schema.encodeSync(HistoryCursorJson)
const decodeHistoryCursor = (before: string): HistoryCursor =>
  Option.getOrElse(
    Schema.decodeUnknownOption(HistoryCursorJson)(before),
    () => ({ end: before, threads: [], horizon: null }),
  )

const itemSentAt = (item: TaskTranscript["items"][number]) =>
  item.kind === "turn" && item.turn !== null
    ? item.turn.appendedAt
    : item.authoredAt

const transcriptMessageIds = (transcript: TaskTranscript) =>
  transcript.items.map((item) =>
    item.kind === "turn"
      ? turnMessageId(item.taskId, item.turnId)
      : item.entryRef.evidenceId,
  )

const transcriptHorizon = (transcript: TaskTranscript) =>
  transcript.items.map(itemSentAt).sort()[0]

const patchedRows = (
  rows: ReadonlyArray<SpaceThreadRow>,
  patch: NonNullable<SpaceViewChange["rows"]>,
): ReadonlyArray<SpaceThreadRow> => patchedList(rows, patch, (row) => row.rowId)

export const makeSpaceThreadGatewayCommand = (input: {
  readonly sourceId: string
  readonly request: (
    request: SpaceThreadGatewayRequest,
  ) => Promise<SpaceThreadGatewayResponse>
  readonly changesSeen?: () => number
  readonly settingsChangesSeen?: () => number
  readonly gatewayUrl?: (path: string) => string
}) => {
  const request = <A>(
    path: string,
    schema: Schema.Decoder<A>,
    body?: unknown,
    method: SpaceThreadGatewayRequest["method"] = body === undefined
      ? "GET"
      : "POST",
    wait: Duration.Input = "30 seconds",
  ) =>
    Effect.tryPromise((signal) =>
      input.request({
        method,
        path,
        signal,
        ...(body === undefined ? {} : { body }),
      }),
    ).pipe(
      Effect.timeout(wait),
      Effect.mapError(() => unreached),
      Effect.flatMap((response) => {
        if (response.status >= 200 && response.status < 300)
          return Effect.succeed(response.body)
        if (gatewayAway(response.status))
          return Effect.fail({ ...refusedWith(response), unreached: true })
        const committed = Schema.decodeUnknownOption(
          CommittedSendFailureSchema,
        )(response.body)
        if (path === turnsPath && Option.isSome(committed))
          return Effect.fail(
            refusedWith(response, {
              taskId: committed.value.data.committedTaskId,
            }),
          )
        return Effect.fail(refusedWith(response))
      }),
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
        ),
      ),
      Effect.map(({ data }) => data),
    )
  const resolveServedPort = (port: ServedPortRef) =>
    Effect.tryPromise((signal) =>
      input.request({
        method: "POST",
        path: SERVED_PORT_RESOLVE_PATH,
        signal,
        body: port,
      }),
    ).pipe(
      Effect.timeout("15 seconds"),
      Effect.mapError(() => unavailable),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Schema.decodeUnknownEffect(ServedPortAnswerSchema)(
              response.body,
            ).pipe(Effect.mapError(() => unavailable))
          : Effect.fail(refusedWith(response)),
      ),
      Effect.map((answer) => ("state" in answer ? answer : answer.data)),
    )
  const readCatalog = Effect.all(
    [
      request("/gateway/v1/internal/spaces", SpaceListResultSchema),
      request(
        "/gateway/v1/internal/users/me/spaces/tree",
        SpacePersonalTreeResultSchema,
      ),
    ],
    { concurrency: 2 },
  )
  let catalogShare:
    | {
        readonly changesSeen: number | undefined
        readonly settingsSeen: number | undefined
        readonly epoch: number
        readonly prefetched: boolean
        readonly startedAt: number
        settledAt?: number
        readonly done: Deferred.Deferred<
          Effect.Success<typeof readCatalog>,
          Effect.Error<typeof readCatalog>
        >
      }
    | undefined
  const catalogShareFits = (
    share: NonNullable<typeof catalogShare>,
    changesSeen: number | undefined,
    now: number,
  ) => {
    if (live) return share.epoch === catalogEpoch
    if (
      share.prefetched &&
      share.settingsSeen === input.settingsChangesSeen?.() &&
      now - share.startedAt < prefetchedReuseMillis
    )
      return true
    return (
      share.changesSeen === changesSeen &&
      (share.settledAt === undefined ||
        now - share.settledAt < settledCatalogReuseMillis)
    )
  }
  const catalogRead = (prefetched: boolean) =>
    Effect.gen(function* () {
      const changesSeen = input.changesSeen?.()
      if (!live && changesSeen === undefined) return yield* readCatalog
      const now = yield* Clock.currentTimeMillis
      if (
        catalogShare !== undefined &&
        catalogShareFits(catalogShare, changesSeen, now)
      )
        return yield* Deferred.await(catalogShare.done)
      const done = yield* Deferred.make<
        Effect.Success<typeof readCatalog>,
        Effect.Error<typeof readCatalog>
      >()
      catalogShare = {
        changesSeen,
        settingsSeen: input.settingsChangesSeen?.(),
        epoch: catalogEpoch,
        prefetched,
        startedAt: now,
        done,
      }
      const exit = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const exit = yield* Effect.exit(readCatalog)
          if (catalogShare?.done === done)
            if (Exit.isSuccess(exit))
              catalogShare.settledAt = yield* Clock.currentTimeMillis
            else catalogShare = undefined
          yield* Deferred.done(done, exit)
          return exit
        }),
      )
      if (Exit.isSuccess(exit)) return exit.value
      return yield* Effect.failCause(exit.cause)
    })
  const sharedCatalog = catalogRead(false)
  const catalogDigests = new WeakMap<object, string>()
  const catalogDigestOf = (
    catalog: Effect.Success<typeof readCatalog>[0],
    tree: Effect.Success<typeof readCatalog>[1],
  ) => {
    const known = catalogDigests.get(catalog)
    if (known !== undefined) return known
    const digest = spaceViewCatalogDigest(catalog, tree)
    catalogDigests.set(catalog, digest)
    return digest
  }
  const resolveIn = (catalogOf: typeof sharedCatalog, slug: string) =>
    Effect.gen(function* () {
      const [catalog, tree] = yield* catalogOf
      const space = catalog.spaces.find((entry) => entry.slug === slug)
      if (!space) return yield* Effect.fail(missing)
      const mount = findMount(tree.root, space.id)
      if (!mount) return yield* Effect.fail(missing)
      return {
        space,
        mount,
        tree,
        spaces: catalog.spaces,
        catalogDigest: catalogDigestOf(catalog, tree),
      }
    })
  const resolve = (slug: string) =>
    resolveIn(sharedCatalog, slug).pipe(
      Effect.catchIf(
        (failure) => failure === missing && catalogShare !== undefined,
        () =>
          Effect.suspend(() => {
            catalogShare = undefined
            return resolveIn(sharedCatalog, slug)
          }),
      ),
    )
  const taskLink = (
    taskId: string,
    read: TaskRead,
    spaces: ReadonlyArray<SpaceSummary>,
  ): SpaceThreadTaskLink | undefined => {
    const space = spaces.find(
      (entry) => entry.id === read.task.spaceRef?.spaceId,
    )
    if (!space || !read.task.rootRef) return undefined
    return {
      taskId,
      space: space.slug,
      rootId: read.task.rootRef.taskId,
      ...taskNaming(read),
    }
  }
  const messageTasks = new Map<string, string>()
  const knownReads = new Map<string, TaskRead>()
  const threadReplicas = new Map<
    string,
    { transcript: TaskTranscript; readonly past: Array<string> }
  >()
  const spaceReplicas = new Map<
    string,
    {
      spaceId: string | undefined
      snapshot: typeof SpaceThreadSnapshotSchema.Type | undefined
      window: string | undefined
      listed: typeof StandingTaskListSchema.Type | undefined
    }
  >()
  const appliedChanges = new WeakSet<SpaceViewChange>()
  const touchedTasks = new Set<string>()
  const followedThreadIds = new Set<string>()
  const followedSpaces = new Set<string>()
  const absentThreads = new Map<string, Set<string>>()
  const absentThreadRootLimit = 64
  const absentThreadLimit = 1024
  const rememberAbsentThread = (rootId: string, taskId: string) => {
    let absent = absentThreads.get(rootId)
    if (absent === undefined) {
      if (absentThreads.size >= absentThreadRootLimit) {
        const oldest = absentThreads.keys().next().value
        if (oldest !== undefined) absentThreads.delete(oldest)
      }
      absent = new Set()
      absentThreads.set(rootId, absent)
    } else {
      absentThreads.delete(rootId)
      absentThreads.set(rootId, absent)
    }
    absent.delete(taskId)
    absent.add(taskId)
    if (absent.size > absentThreadLimit) {
      const oldest = absent.values().next().value
      if (oldest !== undefined) absent.delete(oldest)
    }
  }
  const forgetAbsentThread = (rootId: string, taskId: string) => {
    const absent = absentThreads.get(rootId)
    if (absent === undefined) return
    absent.delete(taskId)
    if (absent.size === 0) absentThreads.delete(rootId)
  }
  let live = false
  let threadsAnchored = false
  let followReset = false
  let catalogEpoch = 0
  const receiptLists = new Map<
    string,
    { readonly signature: string; readonly receipts: ReadonlyArray<unknown> }
  >()
  const threadLists = new Map<
    string,
    {
      readonly replies: number
      readonly forwarded: number
      readonly transcript: TaskTranscript
      readonly thread: SpaceTaskThread
      readonly nested: TaskTranscript["threads"]
    }
  >()
  const routineThreadReads = new Map<
    string,
    {
      readonly updatedAt: string
      readonly transcript: TaskTranscript
      readonly thread: SpaceTaskThread
    }
  >()
  const openRootThreadReads = new Map<
    string,
    {
      readonly transcript: TaskTranscript
      readonly thread: SpaceTaskThread
    }
  >()
  const startedRunsCache = new Map<
    string,
    {
      readonly key: string
      readonly blocks: (typeof SpaceThreadStartedRunsSchema.Type)["blocks"]
    }
  >()
  const mediaPreviews = new Map<string, string>()
  const mediaDimensions = new Map<string, MediaDimensions>()
  const documentImages = new Map<string, string>()
  const pluginViewDocuments = new Map<
    string,
    typeof SpacePluginViewSchema.Type.document
  >()
  const remember = <A>(
    cache: Map<string, A>,
    key: string,
    value: A,
    limit = settledCacheLimit,
  ) => {
    cache.delete(key)
    cache.set(key, value)
    const oldest = cache.keys().next()
    if (cache.size > limit && !oldest.done) cache.delete(oldest.value)
  }
  const heldRecords = new Map<string, string>()
  const heldContents = new Map<string, string>()
  const holdTaskRead = (
    taskId: string,
    source: Option.Option<typeof SpaceViewTaskSourceSchema.Type>,
    read: TaskRead,
  ) => {
    if (Option.isSome(source))
      remember(
        heldRecords,
        taskId,
        spaceViewRecordDigest(spaceViewTaskOf(source.value)),
        knownReadLimit,
      )
    else heldRecords.delete(taskId)
    remember(
      heldContents,
      taskId,
      spaceViewContentDigest(read.task.content),
      knownReadLimit,
    )
  }
  const holdRecord = (record: SpaceViewTask) => {
    remember(
      heldRecords,
      record.taskId,
      spaceViewRecordDigest(record),
      knownReadLimit,
    )
    if (record.content !== undefined)
      remember(
        heldContents,
        record.taskId,
        spaceViewContentDigest(record.content),
        knownReadLimit,
      )
  }
  const heldTaskRead = (taskId: string, body: typeof TaskReadBodySchema.Type) =>
    Schema.decodeUnknownEffect(TaskReadSchema)(body).pipe(
      Effect.flatMap((read) =>
        read.task.content.taskId === taskId
          ? Effect.sync(() => {
              holdTaskRead(
                taskId,
                Schema.decodeUnknownOption(SpaceViewTaskSourceSchema)(
                  body.task,
                ),
                read,
              )
              return read
            })
          : Effect.fail(unavailable),
      ),
    )
  const readTask = (taskId: string) =>
    request(
      `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}`,
      TaskReadBodySchema,
    ).pipe(Effect.flatMap((body) => heldTaskRead(taskId, body)))
  const readBudgets = (
    budgeted: ReadonlyArray<string>,
    reads: ReadonlyMap<string, TaskRead>,
  ) =>
    Effect.forEach(
      [
        ...new Set([
          ...budgeted,
          ...[...reads].flatMap(([taskId, read]) =>
            readStatusOf(read) === "waiting" ? [taskId] : [],
          ),
        ]),
      ],
      (taskId) =>
        request(
          `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}`,
          TaskBudgetBodySchema,
        ).pipe(
          Effect.map(
            (body) =>
              [
                taskId,
                {
                  budget: (body.task.budgetUse ?? []).map((use) => ({
                    meter: use.meter,
                    period: use.period,
                    limit: use.limit,
                    spent: use.spent,
                    left: use.left,
                  })),
                  paused: (
                    body.task.attempts?.at(-1)?.settlement?.diagnostics ?? []
                  ).some((diagnostic) => diagnostic.code === BUDGET_PAUSED),
                },
              ] as const,
          ),
          Effect.option,
        ),
      { concurrency: 4 },
    ).pipe(
      Effect.map(
        (states): ReadonlyMap<string, TaskBudgetState> =>
          new Map(states.flatMap(Option.toArray)),
      ),
    )
  const citationsOf = (
    taskIds: ReadonlyArray<string>,
    reads: ReadonlyMap<string, TaskRead>,
    budgets: ReadonlyMap<string, TaskBudgetState>,
    spaces: ReadonlyArray<SpaceSummary>,
  ): ReadonlyArray<SpaceThreadCitation> =>
    taskIds.flatMap((taskId) => {
      const found = reads.get(taskId)
      if (found === undefined) return []
      const link = taskLink(taskId, found, spaces)
      if (link === undefined) return []
      const citation: Types.Mutable<SpaceThreadCitation> = { ...link }
      const status = readStatusOf(found)
      if (status !== undefined) citation.status = status
      const budget = budgets.get(taskId)
      if (budget !== undefined && budget.budget.length > 0)
        citation.budget = budget.budget
      if (budget?.paused === true) citation.budgetPaused = true
      return [citation]
    })
  const readTasks = (taskIds: ReadonlyArray<string>) =>
    Effect.forEach(
      chunksOf(taskIds, TASK_VIEWS_READ_MOST),
      (chunk) =>
        request(taskViewsPath, TaskViewsBodySchema, {
          taskIds: chunk,
          view: "space",
        }),
      { concurrency: 4 },
    ).pipe(
      Effect.flatMap((answers) =>
        Effect.forEach(
          answers.flatMap((answer) => answer.tasks),
          (body) =>
            heldTaskRead(body.taskId, body).pipe(
              Effect.map((read) => [body.taskId, read] as const),
            ),
        ),
      ),
      Effect.map((reads): ReadonlyMap<string, TaskRead> => new Map(reads)),
    )
  const usageLimitReads = new Map<
    string,
    { readonly updatedAt: string | undefined; readonly read: TaskRead }
  >()
  const readUsageLimitTask = (taskId: string) =>
    Effect.suspend(() => {
      const updatedAt = knownReads.get(taskId)?.task.updatedAt
      const held = usageLimitReads.get(taskId)
      if (
        held !== undefined &&
        updatedAt !== undefined &&
        held.updatedAt === updatedAt
      )
        return Effect.succeed(Option.some(held.read))
      return optionalRead(
        request(
          `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}`,
          TaskReadBodySchema,
        ).pipe(
          Effect.flatMap((body) =>
            Option.match(decodeTaskRead(body), {
              onNone: () => Effect.fail(unavailable),
              onSome: (read) => {
                usageLimitReads.set(taskId, { updatedAt, read })
                return Effect.succeed(read)
              },
            }),
          ),
        ),
      )
    })
  const rowDigests = new WeakMap<SpaceThreadRow, string>()
  const rowDigestOf = (row: SpaceThreadRow) => {
    const known = rowDigests.get(row)
    if (known !== undefined) return known
    const digest = spaceViewRowDigest(row)
    rowDigests.set(row, digest)
    return digest
  }
  const summaryDigests = new WeakMap<TaskTranscript, string>()
  const summaryDigestOf = (transcript: TaskTranscript) => {
    const known = summaryDigests.get(transcript)
    if (known !== undefined) return known
    const digest = spaceViewThreadSummaryDigest(transcript)
    summaryDigests.set(transcript, digest)
    return digest
  }
  const optionalRead = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none<A>())),
    )
  const heldUnlessSettled = (taskId: string, needContent = false) => {
    const known = knownReads.get(taskId)
    return known !== undefined &&
      (!needContent || heldContents.has(taskId)) &&
      (live || terminal(known.task.status))
      ? known
      : undefined
  }
  const readUnlessSettled = (taskId: string, needContent = false) =>
    Effect.suspend(() => {
      touchedTasks.add(taskId)
      const known = heldUnlessSettled(taskId, needContent)
      if (known !== undefined) return Effect.succeed(known)
      return readTask(taskId).pipe(
        Effect.tap((read) =>
          Effect.sync(() => {
            remember(knownReads, taskId, read, knownReadLimit)
          }),
        ),
      )
    })
  const readManyUnlessSettled = (
    taskIds: ReadonlyArray<string>,
    needContent = false,
  ) =>
    Effect.suspend(() => {
      const found = new Map<string, TaskRead>()
      const wanted: Array<string> = []
      for (const taskId of new Set(taskIds)) {
        touchedTasks.add(taskId)
        const known = heldUnlessSettled(taskId, needContent)
        if (known !== undefined) found.set(taskId, known)
        else wanted.push(taskId)
      }
      if (wanted.length === 0)
        return Effect.succeed<ReadonlyMap<string, TaskRead>>(found)
      return readTasks(wanted).pipe(
        Effect.map((reads): ReadonlyMap<string, TaskRead> => {
          for (const [taskId, read] of reads) {
            remember(knownReads, taskId, read, knownReadLimit)
            found.set(taskId, read)
          }
          return found
        }),
      )
    })
  const readTranscriptBefore = (
    taskId: string,
    earlier: string,
    limit: number | undefined,
  ) =>
    request(
      `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}/transcript?before=${encodeURIComponent(earlier)}${limit === undefined ? "" : `&limit=${limit}`}${threadsAnchored ? "&threads=anchored" : ""}`,
      TaskTranscriptSchema,
    )
  type ThreadsBeside = {
    readonly asked: ReadonlyArray<string>
    readonly threads: TaskTranscript["threads"]
  }
  const threadsNamed = (
    rootId: string,
    taskIds: ReadonlyArray<string>,
  ): Effect.Effect<ThreadsBeside> =>
    Effect.forEach(
      chunksOf(taskIds, TASK_THREADS_READ_MOST),
      (chunk) =>
        optionalRead(
          request(
            `/gateway/v1/internal/tasks/${encodeURIComponent(rootId)}/threads`,
            TaskThreadsSchema,
            { taskIds: chunk },
          ),
        ).pipe(Effect.map((found) => ({ chunk, found }))),
      { concurrency: 2 },
    ).pipe(
      Effect.map((read) => ({
        asked: read.flatMap(({ chunk, found }) =>
          Option.isNone(found) ? [] : chunk,
        ),
        threads: read.flatMap(({ found }) =>
          Option.isNone(found) ? [] : found.value.threads,
        ),
      })),
    )
  const threadsBeside = (
    rootId: string,
    taskIds: ReadonlyArray<string>,
  ): Effect.Effect<ThreadsBeside> => {
    const absent = absentThreads.get(rootId)
    const asked = [...new Set(taskIds)].filter(
      (taskId) => taskId !== rootId && !(absent?.has(taskId) ?? false),
    )
    return asked.length === 0 ||
      (live && threadReplicas.has(rootId) && followedThreadIds.has(rootId))
      ? Effect.succeed({ asked: [], threads: [] })
      : threadsNamed(rootId, asked)
  }
  const withThreadsOf = (
    transcript: TaskTranscript,
    taskIds: ReadonlyArray<string>,
    beside: ThreadsBeside = { asked: [], threads: [] },
  ) =>
    Effect.gen(function* () {
      const held = new Set(transcript.threads.map((thread) => thread.taskId))
      const besideHeld = beside.threads.filter(
        (thread) => !held.has(thread.taskId),
      )
      for (const thread of besideHeld) held.add(thread.taskId)
      const asked = new Set(beside.asked)
      const absent = absentThreads.get(transcript.taskId)
      const wanted = [...new Set(taskIds)].filter(
        (taskId) =>
          !held.has(taskId) &&
          !asked.has(taskId) &&
          !(absent?.has(taskId) ?? false) &&
          taskId !== transcript.taskId,
      )
      const read: ThreadsBeside =
        wanted.length === 0
          ? { asked: [], threads: [] }
          : yield* threadsNamed(transcript.taskId, wanted)
      for (const thread of read.threads) held.add(thread.taskId)
      for (const taskId of [...beside.asked, ...read.asked]) {
        if (held.has(taskId)) forgetAbsentThread(transcript.taskId, taskId)
        else if (knownReads.has(taskId))
          rememberAbsentThread(transcript.taskId, taskId)
      }
      if (besideHeld.length === 0 && read.threads.length === 0)
        return transcript
      const merged: TaskTranscript = {
        ...transcript,
        threads: [...transcript.threads, ...besideHeld, ...read.threads].sort(
          (left, right) =>
            left.createdAt === right.createdAt
              ? left.taskId < right.taskId
                ? -1
                : left.taskId > right.taskId
                  ? 1
                  : 0
              : left.createdAt < right.createdAt
                ? -1
                : 1,
        ),
      }
      const replica = threadReplicas.get(transcript.taskId)
      if (replica !== undefined && replica.transcript === transcript)
        replica.transcript = merged
      return merged
    })
  const spaceReplica = (space: string) => {
    const known = spaceReplicas.get(space)
    if (known !== undefined) return known
    const created = {
      spaceId: undefined,
      snapshot: undefined,
      window: undefined,
      listed: undefined,
    }
    spaceReplicas.set(space, created)
    return created
  }
  const readTranscript = (taskId: string, whole = false) =>
    Effect.suspend(() => {
      const replica = threadReplicas.get(taskId)
      if (live && replica !== undefined && followedThreadIds.has(taskId))
        return Effect.succeed(replica.transcript)
      const query = [
        ...(whole ? [`limit=${TASK_TRANSCRIPT_PAGE_MOST}`] : []),
        ...(threadsAnchored ? ["threads=anchored"] : []),
      ]
      return request(
        `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}/transcript${query.length === 0 ? "" : `?${query.join("&")}`}`,
        TaskTranscriptSchema,
      ).pipe(
        Effect.tap((transcript) =>
          Effect.sync(() => {
            const known = threadReplicas.get(taskId)
            if (
              known !== undefined &&
              known.transcript.tasks.length !== transcript.tasks.length
            )
              absentThreads.delete(taskId)
            for (const thread of transcript.threads)
              forgetAbsentThread(taskId, thread.taskId)
            threadReplicas.set(taskId, {
              transcript,
              past:
                known === undefined
                  ? []
                  : [...known.past, known.transcript.cursor].slice(
                      -threadCursorMemory,
                    ),
            })
          }),
        ),
      )
    })
  const prefetchedSnapshots = new Map<
    string,
    {
      readonly startedAt: number
      readonly done: Deferred.Deferred<
        Option.Option<typeof SpaceThreadSnapshotSchema.Type>
      >
    }
  >()
  const scopeOf = (
    tree: Effect.Success<typeof readCatalog>[1],
    mount: SpaceMountProjectionNode,
  ) =>
    ({
      kind: "space",
      treeOwner: tree.rootRef.treeOwner,
      mountRef: mount.mountRef,
      includeDescendants: true,
    }) as const
  const readSnapshotOver = (
    scope: typeof SpaceThreadScopeSchema.Type,
    window: SpaceThreadWindow,
  ) =>
    request(
      "/gateway/v1/internal/space-thread/snapshots",
      SpaceThreadSnapshotSchema,
      { scope, window },
    )
  const takePrefetchedSnapshot = (
    space: string,
    scope: typeof SpaceThreadScopeSchema.Type,
    window: SpaceThreadWindow,
  ) =>
    Effect.gen(function* () {
      const prefetched = prefetchedSnapshots.get(space)
      if (
        prefetched === undefined ||
        live ||
        windowKey(window) !== windowKey(openingWindow)
      )
        return Option.none<typeof SpaceThreadSnapshotSchema.Type>()
      prefetchedSnapshots.delete(space)
      const now = yield* Clock.currentTimeMillis
      if (now - prefetched.startedAt >= prefetchedReuseMillis)
        return Option.none<typeof SpaceThreadSnapshotSchema.Type>()
      const snapshot = yield* Deferred.await(prefetched.done)
      return Option.filter(snapshot, (taken) =>
        Schema.toEquivalence(SpaceThreadScopeSchema)(taken.scope, scope),
      )
    })
  const readSnapshot = (
    space: string,
    scope: typeof SpaceThreadScopeSchema.Type,
    window: SpaceThreadWindow,
    keep: boolean,
  ) =>
    Effect.gen(function* () {
      const replica = spaceReplica(space)
      if (
        live &&
        followedSpaces.has(space) &&
        replica.snapshot !== undefined &&
        replica.window === windowKey(window) &&
        Schema.toEquivalence(SpaceThreadScopeSchema)(
          replica.snapshot.scope,
          scope,
        )
      )
        return replica.snapshot
      if (!keep) return yield* readSnapshotOver(scope, window)
      const prefetched = yield* takePrefetchedSnapshot(space, scope, window)
      const snapshot = Option.isSome(prefetched)
        ? prefetched.value
        : yield* readSnapshotOver(scope, window)
      replica.snapshot = snapshot
      replica.window = windowKey(window)
      return snapshot
    })
  const prefetch = (space: Effect.Effect<Option.Option<string>>) =>
    Effect.gen(function* () {
      if (live) return
      const catalog = yield* Effect.forkChild(
        catalogRead(true).pipe(Effect.option),
      )
      const slug = yield* space
      if (Option.isNone(slug) || prefetchedSnapshots.has(slug.value)) {
        yield* Fiber.join(catalog)
        return
      }
      const done =
        yield* Deferred.make<
          Option.Option<typeof SpaceThreadSnapshotSchema.Type>
        >()
      prefetchedSnapshots.set(slug.value, {
        startedAt: yield* Clock.currentTimeMillis,
        done,
      })
      const snapshot = yield* resolveIn(catalogRead(true), slug.value).pipe(
        Effect.flatMap(({ tree, mount }) =>
          readSnapshotOver(scopeOf(tree, mount), openingWindow),
        ),
        Effect.option,
      )
      yield* Deferred.succeed(done, snapshot)
    })
  const readListed = (space: string) =>
    Effect.suspend(() => {
      const replica = spaceReplica(space)
      if (live && followedSpaces.has(space) && replica.listed !== undefined)
        return Effect.succeed(replica.listed)
      return request(
        `/gateway/v1/internal/tasks/summaries?spaceSlug=${encodeURIComponent(space)}`,
        StandingTaskListSchema,
      ).pipe(
        Effect.tap((listed) =>
          Effect.sync(() => {
            replica.listed = listed
          }),
        ),
      )
    })
  const applyChange = (change: SpaceViewChange) => {
    if (appliedChanges.has(change)) return
    appliedChanges.add(change)
    if (change.catalog) {
      catalogEpoch += 1
      absentThreads.clear()
    }
    const replica = spaceReplica(change.spaceSlug)
    replica.spaceId = change.spaceId
    for (const record of change.tasks) {
      holdRecord(record)
      const read = readOfRecord(record, knownReads.get(record.taskId))
      if (Option.isSome(read))
        remember(knownReads, record.taskId, read.value, knownReadLimit)
      if (
        replica.listed !== undefined &&
        record.spaceRef.spaceId === change.spaceId
      )
        replica.listed = {
          task: listedWithRecord(replica.listed.task, record),
        }
    }
    for (const delta of change.transcripts) {
      const thread = threadReplicas.get(delta.taskId)
      if (thread === undefined) continue
      const at = thread.transcript.cursor
      if (delta.after !== at && !thread.past.includes(delta.after)) {
        followReset = true
        absentThreads.delete(delta.taskId)
        continue
      }
      thread.past.push(at)
      if (thread.past.length > threadCursorMemory) thread.past.shift()
      const next = mergedTranscript(thread.transcript, delta)
      if (next.tasks.length !== thread.transcript.tasks.length)
        absentThreads.delete(delta.taskId)
      else if (absentThreads.has(delta.taskId))
        for (const summary of next.threads)
          forgetAbsentThread(delta.taskId, summary.taskId)
      thread.transcript = next
    }
    if (change.rows !== undefined && replica.snapshot !== undefined)
      replica.snapshot = {
        ...replica.snapshot,
        rows: patchedRows(replica.snapshot.rows, change.rows),
      }
    if (change.started !== undefined && replica.snapshot !== undefined) {
      const removed = new Set([
        ...change.started.removed,
        ...change.started.changed.map((facts) => facts.taskId),
      ])
      replica.snapshot = {
        ...replica.snapshot,
        tasks: [
          ...(replica.snapshot.tasks ?? []).filter(
            (facts) => !removed.has(facts.taskId),
          ),
          ...change.started.changed,
        ].sort(
          (left, right) =>
            right.createdAt.localeCompare(left.createdAt) ||
            right.taskId.localeCompare(left.taskId),
        ),
      }
    }
    if (change.index !== undefined && replica.snapshot !== undefined) {
      const { index: _held, ...rest } = replica.snapshot
      replica.snapshot =
        change.index === null ? rest : { ...rest, index: change.index }
    }
    if (change.window !== undefined && replica.snapshot !== undefined)
      replica.snapshot = { ...replica.snapshot, window: change.window }
    if (
      change.groupConversation !== undefined &&
      replica.snapshot !== undefined
    )
      replica.snapshot = {
        ...replica.snapshot,
        groupConversation: change.groupConversation ?? undefined,
      }
  }
  const attemptTasks = new Map<string, string>()
  const attemptTask = (attemptId: string) =>
    Effect.suspend(() => {
      const known = attemptTasks.get(attemptId)
      if (known !== undefined) return Effect.succeed(Option.some(known))
      return optionalRead(
        request(
          `/gateway/v1/internal/attempts/${encodeURIComponent(attemptId)}`,
          AttemptTaskSchema,
        ),
      ).pipe(
        Effect.map(Option.map((found) => found.taskId)),
        Effect.tap((taskId) =>
          Effect.sync(() => {
            if (Option.isSome(taskId))
              remember(attemptTasks, attemptId, taskId.value)
          }),
        ),
      )
    })
  const attemptTasksOf = (bodies: ReadonlyArray<string>) =>
    Effect.forEach(
      [...new Set(bodies.flatMap((body) => citedAttemptIds(body)))],
      (attemptId) =>
        attemptTask(attemptId).pipe(
          Effect.map(Option.map((taskId) => [attemptId, taskId] as const)),
        ),
      { concurrency: 4 },
    ).pipe(
      Effect.map(
        (owners): ReadonlyMap<string, string> =>
          new Map(owners.flatMap((owner) => Option.toArray(owner))),
      ),
    )
  const playbackRenewAt = new Map<string, number>()
  const readPlayback = (file: {
    readonly taskId: string
    readonly sha256: string
  }) =>
    Effect.gen(function* () {
      const gatewayUrl = input.gatewayUrl
      if (gatewayUrl === undefined) return
      const playback = yield* optionalRead(
        request(
          `/gateway/v1/internal/tasks/${encodeURIComponent(file.taskId)}/files/${encodeURIComponent(file.sha256)}/playback`,
          TaskMessageFilePlaybackSchema,
          {},
        ),
      )
      if (Option.isNone(playback)) return
      const expiresAt = Date.parse(playback.value.expiresAt)
      const issuedAt = yield* Clock.currentTimeMillis
      remember(
        mediaPreviews,
        file.sha256,
        gatewayUrl(playback.value.path),
        playbackUrlCacheLimit,
      )
      remember(
        playbackRenewAt,
        file.sha256,
        issuedAt + (expiresAt - issuedAt) / 2,
        playbackUrlCacheLimit,
      )
      if (
        playback.value.width !== undefined &&
        playback.value.height !== undefined
      )
        remember(
          mediaDimensions,
          file.sha256,
          {
            width: playback.value.width,
            height: playback.value.height,
          },
          mediaDimensionsCacheLimit,
        )
    })
  const readFilePreviews = (
    files: ReadonlyArray<{
      readonly taskId: string
      readonly sha256: string
      readonly mediaType?: string
    }>,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const seenSha = new Set<string>()
      const wanted = files.filter((file) => {
        if (seenSha.has(file.sha256)) return false
        seenSha.add(file.sha256)
        return playedFromGateway(file.mediaType) &&
          input.gatewayUrl !== undefined
          ? (playbackRenewAt.get(file.sha256) ?? 0) <= now
          : !mediaPreviews.has(file.sha256)
      })
      yield* Effect.forEach(
        wanted,
        (file) =>
          playedFromGateway(file.mediaType) && input.gatewayUrl !== undefined
            ? readPlayback(file)
            : optionalRead(
                request(
                  `/gateway/v1/internal/tasks/${encodeURIComponent(file.taskId)}/files/${encodeURIComponent(file.sha256)}`,
                  TaskMessageFileContentSchema,
                ),
              ).pipe(
                Effect.tap((read) =>
                  Effect.sync(() => {
                    if (Option.isSome(read))
                      remember(
                        mediaPreviews,
                        file.sha256,
                        `data:${read.value.mediaType};base64,${read.value.dataBase64}`,
                        previewCacheLimit,
                      )
                  }),
                ),
              ),
        { concurrency: 6, discard: true },
      )
      return mediaPreviews
    })
  const readMediaPreviews = (content: PreviewSource) =>
    readFilePreviews(
      mediaPreviewSha256s(content).map((file) => ({
        taskId: content.taskId,
        ...file,
      })),
    )
  const readDocumentImages = (
    space: string,
    assets: ReadonlyArray<SpaceDocumentAsset>,
    contents: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const shown = assets.filter((asset) =>
        documentAssetShown(asset.path, contents),
      )
      yield* Effect.forEach(
        shown.filter(
          (asset) =>
            asset.sizeBytes <= documentImageByteLimit &&
            !documentImages.has(asset.digest),
        ),
        (asset) =>
          optionalRead(
            request(
              `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(space)}/documents/assets/${encodeURIComponent(asset.path)}`,
              SpaceDocumentAssetContentSchema,
            ),
          ).pipe(
            Effect.tap((file) =>
              Effect.sync(() => {
                if (Option.isSome(file))
                  remember(
                    documentImages,
                    file.value.digest,
                    `data:${file.value.mediaType};base64,${file.value.dataBase64}`,
                    previewCacheLimit,
                  )
              }),
            ),
          ),
        { concurrency: 4, discard: true },
      )
      return Object.fromEntries(
        shown.flatMap((asset) => {
          const source = documentImages.get(asset.digest)
          return source === undefined ? [] : [[asset.path, source] as const]
        }),
      )
    })
  const uploadCall = (
    method: SpaceThreadGatewayRequest["method"],
    path: string,
    body?: unknown,
  ) =>
    Effect.tryPromise((signal) =>
      input.request({
        method,
        path,
        signal,
        ...(body === undefined ? {} : { body }),
      }),
    ).pipe(
      Effect.timeout("2 minutes"),
      Effect.mapError((): SentFileFailure => ({ kind: "unreachable" })),
      Effect.flatMap((response) => {
        if (response.status >= 200 && response.status < 300)
          return Schema.decodeUnknownEffect(
            Schema.Struct({
              ok: Schema.Literal(true),
              data: AppUploadStatusSchema,
            }),
          )(response.body).pipe(
            Effect.map(({ data }) => data),
            Effect.mapError((): SentFileFailure => ({ kind: "unreachable" })),
          )
        const refused = decodeUploadRefusal(response.body)
        return Effect.fail<SentFileFailure>({
          kind: "refused",
          status: response.status,
          code: Option.isSome(refused) ? refused.value.code : "refused",
          message: Option.isSome(refused) ? refused.value.data.message : "",
        })
      }),
    )
  const sendFile = (sent: {
    readonly uploadId: string
    readonly spaceId: string
    readonly file: SpaceThreadSentFile
    readonly messageId?: string
  }) =>
    Effect.gen(function* () {
      const { file } = sent
      if (file.blob.size <= OUTER_UPLOAD_SENT_WHOLE_MAX_BYTES) {
        const bytes = yield* Effect.tryPromise({
          try: () => file.blob.arrayBuffer(),
          catch: () => unavailable,
        })
        return yield* request(ownerUploadsPath, AppUploadReferenceSchema, {
          schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
          uploadId: sent.uploadId,
          spaceId: sent.spaceId,
          fileName: file.fileName,
          mediaType: file.mediaType,
          dataBase64: Base64.encode(new Uint8Array(bytes)),
        })
      }
      const path = `${ownerUploadsPath}/${encodeURIComponent(sent.uploadId)}`
      const subtle = globalThis.crypto?.subtle
      const messageId = sent.messageId
      let shownPercent = -1
      const shown = (sentBytes: number) => {
        if (messageId === undefined) return
        const percent = Math.floor((sentBytes * 100) / file.blob.size)
        if (percent === shownPercent) return
        shownPercent = percent
        reportSendingFile(messageId, {
          fileName: file.fileName,
          sentBytes,
          sizeBytes: file.blob.size,
        })
      }
      const stopped =
        messageId === undefined
          ? Effect.never
          : Effect.callback<void>((resume) =>
              Effect.sync(
                whenSendingFileStopped(messageId, () => resume(Effect.void)),
              ),
            )
      shown(0)
      const upload = sendUploadInChunks({
        transport: {
          start: uploadCall("POST", path, {
            schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
            spaceId: sent.spaceId,
            fileName: file.fileName,
            mediaType: file.mediaType,
            sizeBytes: file.blob.size,
          }),
          status: uploadCall("GET", path),
          append: (chunk) => uploadCall("POST", `${path}/chunks`, chunk),
          complete: (completion) =>
            uploadCall("POST", `${path}/complete`, completion),
          retryable: (failure) =>
            failure.kind === "unreachable" ||
            (failure.kind === "refused" &&
              (failure.code === "chunk_conflict" ||
                (failure.status >= 500 &&
                  failure.code !== "storage_insufficient"))),
        },
        source: {
          sizeBytes: file.blob.size,
          read: (offset, length) =>
            Effect.tryPromise({
              try: () =>
                file.blob
                  .slice(offset, offset + length)
                  .arrayBuffer()
                  .then((bytes) => new Uint8Array(bytes)),
              catch: (): SentFileFailure => ({ kind: "unreadable" }),
            }),
        },
        encodeChunk: dataUrlBase64,
        ...(subtle === undefined
          ? {}
          : {
              chunkDigest: (bytes: Uint8Array) =>
                Effect.tryPromise(() =>
                  subtle.digest("SHA-256", new Uint8Array(bytes)),
                ).pipe(
                  Effect.map(
                    (digest) => `sha256:${Hex.encode(new Uint8Array(digest))}`,
                  ),
                  Effect.orElseSucceed(() => null),
                ),
            }),
        onProgress: shown,
      }).pipe(
        Effect.mapError((failure) =>
          failure._tag === "OuterUploadIncomplete"
            ? {
                ...unavailable,
                refusal: `${file.fileName}: ${failure.message}`,
              }
            : failure.kind === "refused" &&
                failure.code === "storage_insufficient" &&
                failure.message !== ""
              ? { ...unavailable, refusal: failure.message }
              : unavailable,
        ),
      )
      const finished = yield* Effect.raceFirst(
        upload.pipe(Effect.map(Option.some)),
        stopped.pipe(Effect.as(Option.none<AppUploadReference>())),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (messageId !== undefined) reportSendingFile(messageId, undefined)
          }),
        ),
      )
      if (Option.isSome(finished)) return finished.value
      yield* uploadCall("POST", `${path}/cancel`, {
        schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
      }).pipe(Effect.ignore)
      return yield* Effect.fail({
        ...unavailable,
        refusal: `You stopped sending ${file.fileName}.`,
        stopped: true,
      })
    })
  const sendTurn = (command: Extract<SpaceThreadCommand, { kind: "send" }>) =>
    Effect.gen(function* () {
      const { space, tree } = yield* resolve(command.space)
      const isMain = space.id === tree.rootRef.rootSpaceRef.spaceId
      const requestedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      const uploads = yield* Effect.forEach(
        command.files ?? [],
        (file, index) =>
          sendFile({
            uploadId: sentFileUploadId(command.requestId, index),
            spaceId: space.id,
            file,
            messageId: command.requestId,
          }),
        { concurrency: 2 },
      )
      const submission = yield* Schema.decodeUnknownEffect(TurnSchema, {
        onExcessProperty: "error",
      })({
        idempotencyKey: command.requestId,
        to:
          command.task !== undefined
            ? { kind: "task", taskId: command.task }
            : isMain
              ? { kind: "main" }
              : { kind: "space", spaceId: space.id },
        submission: {
          kind: "prompt",
          ...(command.body.trim() || command.location || uploads.length === 0
            ? {}
            : {
                summary: uploads.map((upload) => upload.fileName).join(", "),
              }),
          parts: [
            ...(command.reply === undefined
              ? []
              : [spaceThreadReplyPart(command.reply)]),
            ...(command.body.trim()
              ? [{ kind: "text", text: command.body }]
              : []),
            ...(command.location
              ? [currentLocationPart(command.location)]
              : []),
            ...uploads.map(sentFilePart),
          ],
          metadata: { clientMessageId: command.requestId },
        },
        requestedAt,
      })
      yield* request(
        turnsPath,
        Schema.Struct({ outcome: TurnOutcomeSchema }),
        submission,
      )
      return { kind: "sent" } as const
    })
  const reopenThread = (
    command: Extract<SpaceThreadCommand, { kind: "send" }> & {
      readonly task: string
      readonly reopen: string
    },
  ) =>
    Effect.gen(function* () {
      const files = command.files ?? []
      const text =
        command.body.trim() ||
        files.map((file) => file.fileName).join(", ") ||
        "Reopened."
      const response = yield* Effect.tryPromise((signal) =>
        input.request({
          method: "POST",
          path: `/gateway/v1/internal/tasks/${encodeURIComponent(command.task)}/turn`,
          signal,
          body: {
            text,
            key: command.reopen,
            reopen: true,
            clientMessageId: command.requestId,
          },
        }),
      ).pipe(
        Effect.timeout("30 seconds"),
        Effect.mapError(() => unreached),
      )
      if (gatewayAway(response.status))
        return yield* Effect.fail({ ...refusedWith(response), unreached: true })
      if (response.status === 400 && isThreadOpenRefusal(response.body))
        return yield* sendTurn(command)
      const reopened = decodeReopenedThread(response.body)
      if (Option.isNone(reopened))
        return yield* Effect.fail(refusedWith(response))
      if (files.length > 0 || command.location !== undefined)
        yield* sendTurn({
          ...command,
          body: "",
          requestId: `${command.requestId}:files`,
          task: reopened.value.data.task.taskId,
        })
      return { kind: "sent" } as const
    })
  const voiceSettings = new Map<
    string,
    {
      readonly on: boolean
      readonly readAt: number
      readonly catalogEpoch: number
      readonly settingsSeen: number | undefined
    }
  >()
  const rememberVoiceSetting = (
    space: string,
    setup: typeof SpaceExecutionSetupSchema.Type,
    settingsSeen: number | undefined,
  ) =>
    Effect.gen(function* () {
      const on = setup.defaults?.voice !== undefined
      voiceSettings.set(space, {
        on,
        readAt: yield* Clock.currentTimeMillis,
        catalogEpoch,
        settingsSeen,
      })
      return on
    })
  const executionSetupPath = (space: string, models: "all" | undefined) =>
    `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(space)}/execution-settings${models === undefined ? "" : `?models=${models}`}`
  const readExecutionSetupOnce = (space: string, models: "all" | undefined) =>
    request(
      executionSetupPath(space, models),
      SpaceExecutionSetupResponseSchema,
    )
  type ExecutionSetupRead = {
    readonly startedAt: number
    readonly changesSeen: number | undefined
    settledAt?: number
    readonly done: Deferred.Deferred<
      Effect.Success<ReturnType<typeof readExecutionSetupOnce>>,
      Effect.Error<ReturnType<typeof readExecutionSetupOnce>>
    >
  }
  const executionSetupReads = new Map<string, ExecutionSetupRead>()
  const executionSetupKey = (space: string, models: "all" | undefined) =>
    models === undefined ? space : `${space}\u0000${models}`
  const executionSetupReusable = (
    held: ExecutionSetupRead,
    after: number | undefined,
    models: "all" | undefined,
    connections: string | undefined,
    now: number,
  ) =>
    after === undefined
      ? held.changesSeen === input.settingsChangesSeen?.() &&
        (held.settledAt === undefined ||
          (held.changesSeen !== undefined &&
            (now - held.settledAt < settledCatalogReuseMillis ||
              (live && models === undefined && connections === undefined))))
      : held.startedAt >= after
  const rememberExecutionSetup = (
    space: string,
    setup: Effect.Success<ReturnType<typeof readExecutionSetupOnce>>,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const done = yield* Deferred.make<
        Effect.Success<ReturnType<typeof readExecutionSetupOnce>>,
        Effect.Error<ReturnType<typeof readExecutionSetupOnce>>
      >()
      yield* Deferred.succeed(done, setup)
      const kept: ExecutionSetupRead = {
        startedAt: now,
        changesSeen: input.settingsChangesSeen?.(),
        settledAt: now,
        done,
      }
      executionSetupReads.set(executionSetupKey(space, undefined), kept)
      if (setup.modelScope === "all")
        executionSetupReads.set(executionSetupKey(space, "all"), kept)
      else executionSetupReads.delete(executionSetupKey(space, "all"))
    })
  const heldExecutionSetup = (
    space: string,
    after: number | undefined,
    models: "all" | undefined,
    connections: string | undefined,
    now: number,
  ) =>
    [
      executionSetupReads.get(executionSetupKey(space, models)),
      models === undefined
        ? executionSetupReads.get(executionSetupKey(space, "all"))
        : undefined,
    ].find(
      (held): held is ExecutionSetupRead =>
        held !== undefined &&
        executionSetupReusable(held, after, models, connections, now),
    )
  const readExecutionSetup = (
    space: string,
    after: number | undefined,
    models?: "all",
    connections?: string,
  ) =>
    Effect.gen(function* () {
      const held = heldExecutionSetup(
        space,
        after,
        models,
        connections,
        yield* Clock.currentTimeMillis,
      )
      if (held !== undefined) return yield* Deferred.await(held.done)
      const key = executionSetupKey(space, models)
      const reading: ExecutionSetupRead = {
        startedAt: yield* Clock.currentTimeMillis,
        changesSeen: input.settingsChangesSeen?.(),
        done: yield* Deferred.make<
          Effect.Success<ReturnType<typeof readExecutionSetupOnce>>,
          Effect.Error<ReturnType<typeof readExecutionSetupOnce>>
        >(),
      }
      executionSetupReads.set(key, reading)
      yield* Effect.exit(readExecutionSetupOnce(space, models)).pipe(
        Effect.flatMap((exit) =>
          Effect.gen(function* () {
            if (executionSetupReads.get(key) === reading)
              if (Exit.isSuccess(exit))
                reading.settledAt = yield* Clock.currentTimeMillis
              else executionSetupReads.delete(key)
            yield* Deferred.done(reading.done, exit)
          }),
        ),
        Effect.forkDetach({ startImmediately: true }),
      )
      return yield* Deferred.await(reading.done)
    })
  const realtimeVoiceEnabled = (space: string) =>
    Effect.gen(function* () {
      const known = voiceSettings.get(space)
      const now = yield* Clock.currentTimeMillis
      const settingsSeen = input.settingsChangesSeen?.()
      if (
        known !== undefined &&
        known.settingsSeen === settingsSeen &&
        (live
          ? known.catalogEpoch === catalogEpoch
          : now - known.readAt < voiceSettingAgeMillis)
      )
        return known.on
      const setup = yield* optionalRead(readExecutionSetup(space, undefined))
      return Option.isNone(setup)
        ? (known?.on ?? false)
        : yield* rememberVoiceSetting(space, setup.value, settingsSeen)
    })
  const readDocuments = (
    command: Extract<SpaceThreadCommand, { kind: "documents" }>,
  ) =>
    Effect.gen(function* () {
      const [{ spaces }, read] = yield* Effect.all(
        [
          resolve(command.space),
          request(
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/documents`,
            SpaceDocumentsSchema,
          ),
        ],
        { concurrency: 2 },
      )
      const attemptOwners = yield* attemptTasksOf(
        read.documents.map((document) => document.content),
      )
      const links = new Map<string, SpaceThreadCitation>()
      const citedIds = [
        ...new Set([
          ...read.documents.flatMap((document) => [
            ...citedTaskIds(document.content),
            ...(document.updatedByTaskId === null
              ? []
              : [document.updatedByTaskId]),
          ]),
          ...attemptOwners.values(),
        ]),
      ]
      const citedReads =
        citedIds.length === 0
          ? new Map<string, TaskRead>()
          : Option.getOrElse(
              yield* optionalRead(readManyUnlessSettled(citedIds)),
              () => new Map<string, TaskRead>(),
            )
      for (const taskId of citedIds) {
        const found = citedReads.get(taskId)
        if (found === undefined) continue
        const link = taskLink(taskId, found, spaces)
        if (link === undefined) continue
        const status = readStatusOf(found)
        links.set(taskId, status === undefined ? link : { ...link, status })
      }
      const images = yield* readDocumentImages(
        command.space,
        read.assets,
        read.documents.map((document) => document.content),
      )
      return {
        kind: "documents" as const,
        documents: {
          space: command.space,
          enabled: read.enabled,
          directory: read.directory,
          versionId: read.versionId,
          taskId: read.taskId ?? null,
          images,
          people: read.people,
          documents: read.documents.map((document) => {
            const updatedBy =
              document.updatedByTaskId === null
                ? undefined
                : links.get(document.updatedByTaskId)
            return {
              path: document.path,
              content: document.content,
              updatedAt: document.updatedAt,
              ...(updatedBy === undefined ? {} : { updatedBy }),
              citations: bodyCitations(document.content, links, attemptOwners),
              spaceLinks: spaceThreadSpaceLinks(document.content, spaces),
            }
          }),
        },
      }
    })
  const readPluginViews = (
    command: Extract<SpaceThreadCommand, { kind: "plugin_views" }>,
  ) =>
    Effect.gen(function* () {
      const viewsPath = `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/plugin-views`
      const [{ spaces }, listed] = yield* Effect.all(
        [resolve(command.space), request(viewsPath, SpacePluginViewsSchema)],
        { concurrency: 2 },
      )
      const read = yield* Effect.forEach(
        listed.views,
        (view) => {
          const key = `${command.space}\u0000${view.pluginId}\u0000${view.digest}`
          const known = pluginViewDocuments.get(key)
          if (known !== undefined)
            return Effect.succeed(Option.some({ view, document: known }))
          return optionalRead(
            request(
              `${viewsPath}/${encodeURIComponent(view.pluginId)}`,
              SpacePluginViewSchema,
            ),
          ).pipe(
            Effect.map(
              Option.map((answer) => {
                remember(
                  pluginViewDocuments,
                  `${command.space}\u0000${answer.pluginId}\u0000${answer.digest}`,
                  answer.document,
                  previewCacheLimit,
                )
                return {
                  view: { ...view, digest: answer.digest },
                  document: answer.document,
                }
              }),
            ),
          )
        },
        { concurrency: 4 },
      )
      const shown = read.flatMap((entry) =>
        Option.isSome(entry) ? [entry.value] : [],
      )
      const taskIds = [
        ...new Set(shown.flatMap((entry) => taskReferenceIds(entry.document))),
      ]
      const reads =
        taskIds.length === 0
          ? new Map<string, TaskRead>()
          : Option.getOrElse(
              yield* optionalRead(readTasks(taskIds)),
              () => new Map<string, TaskRead>(),
            )
      const budgets = yield* readBudgets(
        shown.flatMap((entry) => taskBudgetIds(entry.document)),
        reads,
      )
      return {
        kind: "plugin_views" as const,
        views: {
          space: command.space,
          views: shown.map((entry) => ({
            pluginId: entry.view.pluginId,
            label: entry.view.label,
            icon: entry.view.icon,
            ...(entry.view.description === undefined
              ? {}
              : { description: entry.view.description }),
            digest: entry.view.digest,
            document: entry.document,
            tasks: citationsOf(
              [...new Set(taskReferenceIds(entry.document))],
              reads,
              budgets,
              spaces,
            ),
          })),
        },
      }
    })
  const PageRefusalSchema = Schema.Struct({
    data: Schema.Struct({ code: Schema.String }),
  })
  const readPluginViewPage = (
    command: Extract<SpaceThreadCommand, { kind: "plugin_view_page" }>,
  ) =>
    Effect.gen(function* () {
      const asked = {
        space: command.space,
        pluginId: command.pluginId,
        pageId: command.pageId,
      }
      const path = `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/plugin-views/${encodeURIComponent(command.pluginId)}/pages/${encodeURIComponent(command.pageId)}`
      const [{ spaces }, response] = yield* Effect.all(
        [
          resolve(command.space),
          Effect.tryPromise((signal) =>
            input.request({ method: "GET", path, signal }),
          ).pipe(
            Effect.timeout("30 seconds"),
            Effect.mapError(() => unreached),
          ),
        ],
        { concurrency: 2 },
      )
      if (response.status === 404) {
        const code = Option.match(
          Schema.decodeUnknownOption(PageRefusalSchema)(response.body),
          { onNone: () => "", onSome: (refusal) => refusal.data.code },
        )
        return {
          kind: "plugin_view_page" as const,
          page: {
            state:
              code === "page_missing"
                ? ("page_missing" as const)
                : ("view_missing" as const),
            ...asked,
          },
        }
      }
      if (response.status < 200 || response.status >= 300)
        return yield* Effect.fail(refusedWith(response))
      const answer = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ok: Schema.Literal(true),
          data: SpacePluginViewPageSchema,
        }),
      )(response.body).pipe(Effect.mapError(() => unavailable))
      const document = answer.data.document
      const talkTo = talkToOf(document)
      const taskIds = [
        ...new Set([
          ...(talkTo === undefined ? [] : [talkTo]),
          ...taskReferenceIds(document),
        ]),
      ]
      const reads =
        taskIds.length === 0
          ? new Map<string, TaskRead>()
          : Option.getOrElse(
              yield* optionalRead(readTasks(taskIds)),
              () => new Map<string, TaskRead>(),
            )
      const budgets = yield* readBudgets(taskBudgetIds(document), reads)
      const shown: Types.Mutable<
        Extract<SpaceThreadPluginViewPage, { readonly state: "shown" }>
      > = {
        state: "shown",
        ...asked,
        label: answer.data.label,
        digest: answer.data.digest,
        document,
        tasks: citationsOf(taskIds, reads, budgets, spaces),
      }
      if (talkTo !== undefined) shown.talkTo = talkTo
      return { kind: "plugin_view_page" as const, page: shown }
    })
  const startCall = (
    command: Extract<SpaceThreadCommand, { kind: "call_start" }>,
  ) =>
    Effect.gen(function* () {
      const { space, tree } = yield* resolve(command.space)
      const isMain = space.id === tree.rootRef.rootSpaceRef.spaceId
      const turn = yield* Schema.decodeUnknownEffect(TurnSchema, {
        onExcessProperty: "error",
      })({
        idempotencyKey: command.requestId,
        to: isMain ? { kind: "main" } : { kind: "space", spaceId: space.id },
        submission: {
          kind: "prompt",
          parts: [{ kind: "text", text: callOpening }],
        },
        requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        call: true,
      })
      const { outcome } = yield* request(
        turnsPath,
        Schema.Struct({ outcome: TurnOutcomeSchema }),
        turn,
      )
      return { kind: "call_started" as const, taskId: outcome.taskId }
    })
  const callSecureAddress = request(
    "/gateway/v1/computers/pair",
    ComputerSecureAddressesSchema,
  ).pipe(
    Effect.map(browserTrustedOrigin),
    Effect.orElseSucceed(() => undefined),
    Effect.map((origin) => ({
      kind: "call_secure_address" as const,
      ...(origin === undefined ? {} : { origin }),
    })),
  )
  const callAttempt = (
    command: Extract<SpaceThreadCommand, { kind: "call_attempt" }>,
  ) =>
    request(
      `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}`,
      CallTaskSchema,
    ).pipe(
      Effect.map(({ task }) => {
        const running = task.attempts.findLast(
          (attempt) => attempt.status === "running",
        )
        return {
          kind: "call_attempt" as const,
          ended:
            (task.settlement !== undefined && task.settlement !== null) ||
            callEndedStatuses.has(task.status ?? ""),
          ...(running === undefined ? {} : { attemptId: running.attemptId }),
        }
      }),
    )
  const callMedia = (
    command: Extract<SpaceThreadCommand, { kind: "call_media" }>,
  ) =>
    request(
      callMediaPath({ taskId: command.taskId, attemptId: command.attemptId }),
      CallMediaAnswerSchema,
      { sdp: command.sdp },
      "POST",
      `${CALL_MEDIA_DEVICE_WAIT_SECONDS} seconds`,
    ).pipe(
      Effect.map((answer) => ({
        kind: "call_answer" as const,
        sdp: answer.sdp,
      })),
    )
  const stopCall = (
    command: Extract<SpaceThreadCommand, { kind: "call_stop" }>,
  ) =>
    request(
      `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}/stop`,
      Schema.Unknown,
      { reason: "The person hung up." },
    ).pipe(Effect.as({ kind: "call_stopped" as const }))
  const settleTask = (
    command: Extract<SpaceThreadCommand, { kind: "settle_task" }>,
  ) =>
    request(
      `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}/settle`,
      Schema.Unknown,
      {},
    ).pipe(Effect.as({ kind: "task_settled" as const }))
  const cancelTask = (
    command: Extract<SpaceThreadCommand, { kind: "cancel_task" }>,
  ) =>
    request(
      `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}/cancel`,
      Schema.Unknown,
      {},
    ).pipe(Effect.as({ kind: "task_canceled" as const }))
  const endWait = (
    command: Extract<SpaceThreadCommand, { kind: "end_wait" }>,
  ) =>
    request(
      `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}/end-wait`,
      Schema.Unknown,
      { triggerKey: command.triggerKey },
    ).pipe(Effect.as({ kind: "wait_ended" as const }))
  const formResponse = (
    answer: Extract<SpaceThreadFormAnswer, { kind: "values" }>,
  ) =>
    Effect.gen(function* () {
      const values = new Map<string, QuestionFieldValue>(
        Object.entries(answer.values),
      )
      if (answer.secrets.length > 0) {
        const vault = yield* request(passwordsPath, VaultViewSchema)
        const account = vault.places.find((place) => place.kind === "account")
        if (account === undefined) return yield* Effect.fail(unavailable)
        for (const secret of answer.secrets) {
          const saved = yield* request(passwordsPath, PasswordEntrySchema, {
            spaceId: account.spaceId,
            holder: "space",
            site: secret.site,
            username: secret.name,
            kind: "token",
            password: secret.password,
            name: secret.name,
          })
          values.set(secret.fieldId, { savedAs: saved.name ?? secret.name })
        }
      }
      const attached = new Map<string, Array<QuestionFileValue>>()
      for (const [index, file] of answer.files.entries()) {
        const upload = yield* sendFile({
          uploadId: sentFileUploadId(
            `${file.fieldId}.${yield* Clock.currentTimeMillis}`,
            index,
          ),
          spaceId: file.spaceId,
          file: {
            fileName: sentFileName(file.fileName),
            mediaType: sentFileMediaType(file.mediaType),
            blob: file.blob,
          },
        })
        const files = attached.get(file.fieldId) ?? []
        files.push({
          name: upload.fileName,
          mediaType: upload.mediaType,
          sizeBytes: upload.sizeBytes,
          sha256: upload.contentSha256,
          uploadId: upload.uploadId,
        })
        attached.set(file.fieldId, files)
      }
      for (const [fieldId, files] of attached) values.set(fieldId, files)
      return { values: Object.fromEntries(values) }
    })
  const readMessageFile = (
    command: Extract<SpaceThreadCommand, { kind: "message_file" }>,
  ) =>
    Effect.gen(function* () {
      const path = `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}/files/${encodeURIComponent(command.sha256)}`
      const whole = yield* Effect.tryPromise((signal) =>
        input.request({ method: "GET", path, signal }),
      ).pipe(
        Effect.timeout("3 minutes"),
        Effect.mapError(() => unavailable),
      )
      if (whole.status !== 409) {
        if (whole.status < 200 || whole.status >= 300)
          return yield* Effect.fail(
            whole.status === 404 ? missing : unavailable,
          )
        const { data: file } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            ok: Schema.Literal(true),
            data: TaskMessageFileContentSchema,
          }),
        )(whole.body).pipe(Effect.mapError(() => unavailable))
        return {
          kind: "message_file" as const,
          file: {
            mediaType: file.mediaType,
            src: `data:${file.mediaType};base64,${file.dataBase64}`,
          },
        }
      }
      const streamed = yield* Effect.tryPromise((signal) =>
        input.request({
          method: "GET",
          path: `${path}/content`,
          signal,
          as: "blob",
        }),
      ).pipe(Effect.mapError(() => unavailable))
      if (
        streamed.status < 200 ||
        streamed.status >= 300 ||
        !(streamed.body instanceof Blob)
      )
        return yield* Effect.fail(
          streamed.status === 404 ? missing : unavailable,
        )
      const src = rememberStreamedBlob(streamed.body, "message")
      return {
        kind: "message_file" as const,
        file: {
          mediaType: streamed.body.type || "application/octet-stream",
          src,
        },
      }
    })
  const readMessageDiff = (
    command: Extract<SpaceThreadCommand, { kind: "message_diff" }>,
  ) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise((signal) =>
        input.request({
          method: "GET",
          path: `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}/files/${encodeURIComponent(command.sha256)}/diff`,
          signal,
        }),
      ).pipe(
        Effect.timeout("3 minutes"),
        Effect.mapError(() => unavailable),
      )
      if (response.status < 200 || response.status >= 300)
        return yield* Effect.fail(
          response.status === 404 ? missing : unavailable,
        )
      const { data } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ok: Schema.Literal(true),
          data: TaskMessageFileDiffSchema,
        }),
      )(response.body).pipe(Effect.mapError(() => unavailable))
      return { kind: "message_diff" as const, files: data.files }
    })
  const readMessageDiffPart = (
    command: Extract<SpaceThreadCommand, { kind: "message_diff_part" }>,
  ) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise((signal) =>
        input.request({
          method: "GET",
          path: `/gateway/v1/internal/tasks/${encodeURIComponent(command.taskId)}/files/${encodeURIComponent(command.sha256)}/diff/${command.index}`,
          signal,
        }),
      ).pipe(
        Effect.timeout("1 minute"),
        Effect.mapError(() => unavailable),
      )
      if (response.status < 200 || response.status >= 300)
        return yield* Effect.fail(
          response.status === 404 ? missing : unavailable,
        )
      const { data } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ok: Schema.Literal(true),
          data: TaskMessageFileDiffPartSchema,
        }),
      )(response.body).pipe(Effect.mapError(() => unavailable))
      return { kind: "message_diff_part" as const, text: data.text }
    })
  const answerAsk = (
    command: Extract<SpaceThreadCommand, { kind: "answer_ask" }>,
  ) =>
    Effect.gen(function* () {
      const { mount, tree } = yield* resolve(command.space)
      const { answer } = yield* request(
        "/gateway/v1/internal/space-thread/ask-answers",
        Schema.Struct({ answer: SpaceThreadAskAnswerSchema }),
        {
          scope: {
            kind: "space",
            treeOwner: tree.rootRef.treeOwner,
            mountRef: mount.mountRef,
            includeDescendants: true,
          },
          interactionRequestId: command.interactionRequestId,
          response:
            command.formAnswer !== undefined
              ? command.formAnswer.kind === "skipped"
                ? { outcome: "skipped" }
                : yield* formResponse(command.formAnswer)
              : command.configAnswer !== undefined
                ? {
                    values: {
                      [command.configAnswer.fieldId]:
                        command.configAnswer.value,
                    },
                  }
                : command.locationAnswer !== undefined
                  ? command.locationAnswer.value === null
                    ? { outcome: "skipped" }
                    : {
                        values: {
                          [command.locationAnswer.fieldId]:
                            command.locationAnswer.value,
                        },
                      }
                  : command.ownAnswer !== undefined
                    ? { answer: command.ownAnswer }
                    : { optionId: command.optionId },
        },
      )
      return { kind: answer.status } as const
    })
  const submitConfigDraft = (
    command: Extract<SpaceThreadCommand, { kind: "submit_config_draft" }>,
  ) =>
    Effect.gen(function* () {
      const { mount, tree } = yield* resolve(command.space)
      const { kind: _kind, space: _space, ...submission } = command
      const submitted = yield* request(
        "/gateway/v1/internal/space-thread/config-drafts",
        ConfigDraftSubmittedSchema,
        {
          scope: {
            kind: "space",
            treeOwner: tree.rootRef.treeOwner,
            mountRef: mount.mountRef,
            includeDescendants: true,
          },
          ...submission,
        },
        "POST",
        "5 minutes",
      )
      return { kind: "config_draft_submitted", submitted } as const
    })
  const readVoice = (
    command: Extract<SpaceThreadCommand, { kind: "read" | "history" }>,
  ) =>
    Effect.gen(function* () {
      if (command.kind === "read") {
        live = command.live ?? false
        if (!live) absentThreads.clear()
        for (const change of command.changes ?? []) applyChange(change)
        touchedTasks.clear()
      }
      const followedThreads = new Set<string>()
      const voiceEnabled = yield* Effect.forkChild(
        command.kind === "read"
          ? realtimeVoiceEnabled(command.space)
          : Effect.succeed(false),
      )
      const { space, mount, tree, spaces, catalogDigest } = yield* resolve(
        command.space,
      )
      const scope = {
        kind: "space",
        treeOwner: tree.rootRef.treeOwner,
        mountRef: mount.mountRef,
        includeDescendants: true,
      } as const
      const cursor =
        command.kind === "history"
          ? decodeHistoryCursor(command.before)
          : undefined
      const window: Types.Mutable<SpaceThreadWindow> =
        command.kind === "history"
          ? cursor?.end === undefined || cursor.end === null
            ? { rows: historyPageSize, started: 0 }
            : { rows: historyPageSize, before: cursor.end, started: 0 }
          : { ...openingWindow, tasks: tasksWindowOf(command.tasks) }
      if (command.kind === "read" && (command.open ?? []).length > 0)
        window.open = command.open
      if (command.kind === "read" && command.mention !== undefined)
        window.mention = command.mention
      const replica = spaceReplica(command.space)
      const reusableHistorySnapshot =
        command.kind === "history" &&
        cursor !== undefined &&
        cursor.threads.length > 0 &&
        cursor.end === null &&
        replica.snapshot !== undefined &&
        Schema.toEquivalence(SpaceThreadScopeSchema)(
          replica.snapshot.scope,
          scope,
        ) &&
        ownerPrincipalRefsEqual(replica.snapshot.viewer, tree.rootRef.treeOwner)
          ? replica.snapshot
          : undefined
      const snapshot =
        reusableHistorySnapshot !== undefined
          ? reusableHistorySnapshot
          : yield* readSnapshot(
              command.space,
              scope,
              window,
              command.kind === "read",
            ).pipe(
              Effect.catch((error) =>
                space.sharedRoom?.remote === true
                  ? Schema.decodeUnknownEffect(SpaceThreadSnapshotSchema)({
                      schemaVersion: SPACE_THREAD_SCHEMA_VERSION,
                      completeness: "complete",
                      snapshotId: `remote-offline:${space.id}`,
                      scope,
                      viewer: tree.rootRef.treeOwner,
                      viewerFenceRevision: 1,
                      generation: 1,
                      sourceRevision: 1,
                      cursor: {
                        revision: 1,
                        ordinal: 0,
                        tieBreaker: "remote-offline",
                      },
                      rows: [],
                      presenceRows: [],
                      countClaims: [],
                      holes: [],
                      viewerOverrides: {
                        watchedRowIds: [],
                        mutedRowIds: [],
                      },
                    }).pipe(Effect.mapError(() => error))
                  : Effect.fail(error),
              ),
            )
      const windowed = snapshot.window
      threadsAnchored = windowed !== undefined
      const listedTasks = yield* Effect.forkChild(
        command.kind === "read" && windowed === undefined
          ? readListed(command.space).pipe(Effect.option)
          : Effect.succeed(Option.none()),
      )
      if (
        !Schema.toEquivalence(SpaceThreadScopeSchema)(snapshot.scope, scope) ||
        !ownerPrincipalRefsEqual(snapshot.viewer, tree.rootRef.treeOwner)
      )
        return yield* Effect.fail(unavailable)
      const rows = snapshot.rows.filter(
        (row) => row.scopeRow || row.reply.kind !== "none",
      )
      const windowPage =
        windowed === undefined
          ? undefined
          : windowed.page.flatMap((rowId) => {
              const row = rows.find((candidate) => candidate.rowId === rowId)
              return row === undefined ? [] : [row]
            })
      const end =
        windowPage !== undefined
          ? rows.length
          : cursor === undefined || cursor.end === null
            ? rows.length
            : rows.findIndex((row) => row.rowId === cursor.end)
      if (end < 0) return yield* Effect.fail(unavailable)
      const olderThreads = new Map(
        (cursor?.threads ?? []).map((thread) => [
          thread.rootId,
          thread.earlier,
        ]),
      )
      const start =
        windowPage === undefined
          ? Math.max(
              0,
              end - (cursor === undefined ? pageSize : historyPageSize),
            )
          : windowed?.earlier === true
            ? 1
            : 0
      const pageRows = windowPage ?? rows.slice(start, end)
      // Conversation root rows carry the Space's own person turns; they stay
      // anchored in `snapshot.rows` even when newer child tasks push them out
      // of `window.page`, so keep them in the projected set while preserving
      // `pageRows[0]` for row pagination.
      const pageRowIds = new Set(pageRows.map((row) => row.rowId))
      const projectedRows = [
        ...pageRows,
        ...rows.filter(
          (row) =>
            row.scopeRow &&
            row.taskRef.taskId === row.rootRef.taskId &&
            !pageRowIds.has(row.rowId),
        ),
      ]
      const pageTaskIds = new Set(
        projectedRows.map((row) => row.taskRef.taskId),
      )
      const scopeChildren =
        command.kind === "read" && windowed === undefined
          ? snapshot.rows
              .filter(
                (row) =>
                  row.scopeRow && row.taskRef.taskId !== row.rootRef.taskId,
              )
              .map((row) => row.taskRef.taskId)
          : []
      const startedFacts = new Map(
        (snapshot.tasks ?? []).map((facts) => [facts.taskId, facts] as const),
      )
      const unread =
        command.kind === "read" && command.children === "later"
          ? scopeChildren.filter(
              (taskId) =>
                !pageTaskIds.has(taskId) &&
                heldUnlessSettled(taskId) === undefined,
            )
          : []
      const childrenLater = new Set(
        unread.every((taskId) => startedFacts.has(taskId)) ? unread : [],
      )
      const startedLater = snapshot.rows.flatMap((row) => {
        const facts = startedFacts.get(row.taskRef.taskId)
        return row.scopeRow &&
          facts !== undefined &&
          childrenLater.has(facts.taskId)
          ? Option.toArray(readOfStartedFacts(facts, row))
          : []
      })
      const runningLater = snapshot.rows.some(
        (row) =>
          row.scopeRow &&
          childrenLater.has(row.taskRef.taskId) &&
          row.taskStatus === "running",
      )
      const indexed = (snapshot.index?.groups ?? []).flatMap(
        (group) => group.tasks,
      )
      const indexedLater =
        windowed !== undefined &&
        command.kind === "read" &&
        command.children === "later" &&
        indexed.filter(
          (entry) =>
            !pageTaskIds.has(entry.taskId) &&
            heldUnlessSettled(entry.taskId) === undefined,
        ).length > INDEXED_READ_FIRST
      const taskIds = [
        ...new Set([
          ...pageTaskIds,
          ...scopeChildren.filter((taskId) => !childrenLater.has(taskId)),
        ]),
      ]
      const openedEntries = windowed?.opened ?? []
      const mentionedEntries = windowed?.mentioned ?? []
      const windowReads = [
        ...(windowed === undefined || indexedLater
          ? []
          : indexed.map((entry) => entry.taskId)),
        ...openedEntries.map((entry) => entry.taskId),
        ...mentionedEntries.map((entry) => entry.taskId),
      ]
      const spaceSpeaker = spaceThreadSpeaker(space)
      const conversationRoots = [
        ...new Set(
          snapshot.rows
            .filter((row) => row.scopeRow)
            .map((row) => row.rootRef.taskId),
        ),
      ]
      const group = snapshot.groupConversation
      const groupConversation =
        group !== undefined &&
        conversationRoots.every((rootId) => rootId === group.rootRef.taskId)
      const people = spaceThreadPeopleOf(groupConversation ? group : undefined)
      const lookups = new Map<string, Option.Option<TaskRead>>()
      const rootsRead =
        command.kind === "read"
          ? conversationRoots.filter((rootId) => !taskIds.includes(rootId))
          : []
      const threadsWanted = windowed === undefined ? [] : windowReads
      const [reads, readConversations, besideConversations] = yield* Effect.all(
        [
          readManyUnlessSettled([
            ...taskIds,
            ...rootsRead,
            ...windowReads,
          ]).pipe(
            Effect.tap((found) =>
              Effect.sync(() => {
                for (const rootId of [...rootsRead, ...windowReads])
                  lookups.set(rootId, Option.fromNullishOr(found.get(rootId)))
              }),
            ),
            Effect.flatMap((found) =>
              Effect.forEach(taskIds, (taskId) => {
                const read = found.get(taskId)
                return read === undefined
                  ? Effect.fail(missing)
                  : Effect.succeed(read)
              }),
            ),
          ),
          Effect.forEach(
            conversationRoots,
            (rootId) => {
              const earlierThread = olderThreads.get(rootId)
              return (
                earlierThread === undefined
                  ? readTranscript(rootId)
                  : readTranscriptBefore(
                      rootId,
                      earlierThread,
                      command.kind === "history" ? command.limit : undefined,
                    )
              ).pipe(
                Effect.flatMap((transcript) =>
                  transcript.rootId === rootId
                    ? Effect.succeed(transcript)
                    : Effect.fail(unavailable),
                ),
              )
            },
            { concurrency: 4 },
          ),
          Effect.forEach(
            conversationRoots,
            (rootId) =>
              olderThreads.has(rootId)
                ? Effect.succeed<ThreadsBeside>({ asked: [], threads: [] })
                : threadsBeside(rootId, threadsWanted),
            { concurrency: 4 },
          ),
        ],
        { concurrency: 3 },
      )
      let conversations = yield* Effect.forEach(
        readConversations,
        (transcript, index) =>
          withThreadsOf(transcript, threadsWanted, besideConversations[index]),
        { concurrency: 2 },
      )
      const writers = conversationTurnWriters(conversations)
      const seen = conversationSeenTurns(conversations)
      yield* readFilePreviews(
        conversations.flatMap((transcript) =>
          messageMediaFiles(conversationMessageItems(transcript)),
        ),
      )
      const known = new Map(
        reads.map((read) => [read.task.content.taskId, read]),
      )
      const contentLookups = new Set<string>()
      const preload = (taskIds: ReadonlyArray<string>, needContent = false) =>
        Effect.suspend(() => {
          const wanted = [...new Set(taskIds)].filter((taskId) =>
            needContent
              ? !contentLookups.has(taskId) &&
                !(
                  heldContents.has(taskId) &&
                  (known.has(taskId) || lookups.has(taskId))
                )
              : !known.has(taskId) && !lookups.has(taskId),
          )
          if (wanted.length === 0) return Effect.void
          return optionalRead(readManyUnlessSettled(wanted, needContent)).pipe(
            Effect.map((found) => {
              for (const taskId of wanted) {
                lookups.set(
                  taskId,
                  Option.flatMap(found, (reads) =>
                    Option.fromNullishOr(reads.get(taskId)),
                  ),
                )
                if (needContent) contentLookups.add(taskId)
              }
            }),
          )
        })
      const heldLookup = (taskId: string) => {
        const read = known.get(taskId)
        return read === undefined
          ? (lookups.get(taskId) ?? Option.none<TaskRead>())
          : Option.some(read)
      }
      const lookupWithContent = (taskId: string, needContent: boolean) =>
        Effect.suspend(() => {
          const read = known.get(taskId)
          if (read !== undefined && (!needContent || heldContents.has(taskId)))
            return Effect.succeed(Option.some(read))
          const cached = lookups.get(taskId)
          if (
            cached !== undefined &&
            (!needContent ||
              contentLookups.has(taskId) ||
              heldContents.has(taskId))
          )
            return Effect.succeed(cached)
          return optionalRead(readUnlessSettled(taskId, needContent)).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                lookups.set(taskId, result)
                if (needContent) contentLookups.add(taskId)
              }),
            ),
          )
        })
      const lookup = (taskId: string) => lookupWithContent(taskId, false)
      const lookupContent = (taskId: string) => lookupWithContent(taskId, true)
      const preloadThreadContinuations = (
        threadList: ReadonlyArray<TaskTranscript["threads"][number]>,
      ) =>
        preload(
          threadList.flatMap((thread) => thread.tasks.slice(1)),
          true,
        )
      const effectiveThreadStatus = (taskId: string) => {
        const thread = conversations
          .flatMap((conversation) => conversation.threads)
          .find((entry) => entry.taskId === taskId)
        const newest = thread?.tasks.at(-1)
        if (newest === undefined || newest === taskId) return undefined
        const read = heldLookup(newest)
        return Option.isSome(read) ? readStatusOf(read.value) : undefined
      }
      yield* preloadThreadContinuations(
        conversations.flatMap((conversation) => conversation.threads),
      )
      const pageReads = reads.filter((read) =>
        projectedRows.some(
          (row) => row.taskRef.taskId === read.task.content.taskId,
        ),
      )
      const receiptsOf = (read: TaskRead) => {
        const taskId = read.task.content.taskId
        const receiptIds = (read.task.evidenceRefs ?? [])
          .filter((ref) => ref.kind === "receipt")
          .map((ref) => ref.evidenceId)
        if (receiptIds.length === 0)
          return Effect.succeed(Option.none<ReadonlyArray<unknown>>())
        const signature = [...receiptIds].sort().join("\n")
        const remembered = receiptLists.get(taskId)
        return remembered?.signature === signature
          ? Effect.succeed(Option.some(remembered.receipts))
          : optionalRead(
              request(
                `/gateway/v1/internal/evidence/receipts?taskId=${encodeURIComponent(taskId)}`,
                ReceiptListSchema,
              ),
            ).pipe(
              Effect.map(Option.map((list) => list.receipts)),
              Effect.tap((receipts) =>
                Effect.sync(() => {
                  if (Option.isSome(receipts))
                    remember(receiptLists, taskId, {
                      signature,
                      receipts: receipts.value,
                    })
                }),
              ),
            )
      }
      const pageReceipts = yield* Effect.forEach(pageReads, receiptsOf, {
        concurrency: 4,
      })
      yield* preload(
        pageReceipts.flatMap((listed) =>
          Option.isNone(listed)
            ? []
            : listed.value.flatMap((raw) =>
                Option.toArray(
                  Option.map(
                    decodeSubtreeCommandReceipt(raw),
                    (decoded) =>
                      decoded.metadata.subtreeCommand.targetTaskRef.taskId,
                  ),
                ),
              ),
        ),
      )
      const perTask = yield* Effect.forEach(
        pageReads,
        (read, index) =>
          Effect.gen(function* () {
            const conversation = conversations.find(
              (transcript) => transcript.rootId === read.task.content.taskId,
            )
            const content =
              conversation === undefined
                ? read.task.content
                : {
                    ...read.task.content,
                    turns: conversationPersonTurns(conversation),
                  }
            const rows = projectedRows.filter(
              (row) => row.taskRef.taskId === content.taskId,
            )
            const previews = rows.some((row) => row.scopeRow)
              ? yield* readMediaPreviews(content)
              : mediaPreviews
            const messages = projectSpaceThreadMessages({
              rows,
              content,
              viewer: snapshot.viewer,
              spaceSpeaker,
              writers,
              seen,
              previews,
              dimensions: mediaDimensions,
              people,
            })
            const listed = pageReceipts[index] ?? Option.none()
            if (Option.isNone(listed)) return messages
            const targets = new Map<string, TaskGlance>()
            for (const raw of listed.value) {
              const decoded = decodeSubtreeCommandReceipt(raw)
              if (Option.isNone(decoded)) continue
              const target =
                decoded.value.metadata.subtreeCommand.targetTaskRef.taskId
              const targetRead = yield* lookup(target)
              if (Option.isSome(targetRead))
                targets.set(
                  target,
                  taskGlance(targetRead.value, effectiveThreadStatus(target)),
                )
            }
            return attachSpaceThreadDelegations({
              taskId: content.taskId,
              messages,
              spaceSpeaker,
              delegations: projectSpaceThreadDelegations({
                taskId: content.taskId,
                receipts: listed.value,
                spaces,
                glanceOf: (receipt) =>
                  targets.get(
                    receipt.metadata.subtreeCommand.targetTaskRef.taskId,
                  ),
              }),
            })
          }),
        { concurrency: 4 },
      )
      const spaceNameElsewhere = (read: TaskRead) => {
        const taskSpace = read.task.spaceRef?.spaceId
        const elsewhere =
          taskSpace === space.id
            ? undefined
            : spaces.find((entry) => entry.id === taskSpace)
        return elsewhere === undefined ? undefined : spaceThreadName(elsewhere)
      }
      if (command.kind === "read") {
        yield* preload(conversationRoots)
        yield* preload(
          conversationRoots.flatMap((rootId) =>
            Option.match(heldLookup(rootId), {
              onNone: () => [],
              onSome: (root) =>
                (root.task.dependsOn ?? []).map(
                  (dependency) => dependency.taskId,
                ),
            }),
          ),
        )
      }
      const rootDependencies =
        command.kind === "read"
          ? (yield* Effect.forEach(
              conversationRoots,
              (rootId) =>
                lookup(rootId).pipe(
                  Effect.flatMap((root) =>
                    Effect.forEach(
                      Option.isNone(root)
                        ? []
                        : (root.value.task.dependsOn ?? []),
                      (dependency) =>
                        lookup(dependency.taskId).pipe(
                          Effect.map(
                            Option.map((read) => ({ rootId, read }) as const),
                          ),
                        ),
                      { concurrency: 4 },
                    ),
                  ),
                ),
              { concurrency: 4 },
            ))
              .flat()
              .flatMap(Option.toArray)
          : []
      const failedTurns = reads.flatMap((read) => {
        const taskId = read.task.content.taskId
        const failure = latestFailedTurn(read)
        return failure !== undefined &&
          projectedRows.some(
            (row) => row.taskRef.taskId === taskId && row.scopeRow,
          )
          ? [
              {
                taskId,
                summary: failure.summary,
                recordedAt: failure.recordedAt,
              },
            ]
          : []
      })
      const paged =
        cursor === undefined
          ? conversations
          : conversations.filter((transcript) =>
              olderThreads.has(transcript.rootId),
            )
      const pageMessageIds = new Set(paged.flatMap(transcriptMessageIds))
      const olderInThreads = paged.flatMap((transcript) =>
        transcript.earlier === undefined
          ? []
          : [{ rootId: transcript.rootId, earlier: transcript.earlier }],
      )
      const horizon =
        olderInThreads.length === 0
          ? undefined
          : paged
              .filter((transcript) => transcript.earlier !== undefined)
              .flatMap((transcript) => {
                const oldest = transcriptHorizon(transcript)
                return oldest === undefined ? [] : [oldest]
              })
              .sort()
              .at(-1)
      const startedFactsList = snapshot.tasks ?? []
      const oldestFact = startedFactsList.at(-1)
      const conversationRootRef = snapshot.rows.find(
        (row) => row.scopeRow && row.taskRef.taskId === row.rootRef.taskId,
      )?.rootRef
      const startedFolded =
        windowed !== undefined &&
        command.kind === "read" &&
        startedFactsList.length < windowed.started &&
        (horizon === undefined ||
          oldestFact === undefined ||
          oldestFact.createdAt >= horizon)
      const startedLink = (read: TaskRead) =>
        taskLink(read.task.content.taskId, read, spaces)
      const reacted = projectConversationReactions(
        conversations,
        failedTurns.reduce<ReadonlyArray<SpaceThreadMessage>>(
          (marked, failure) =>
            markUnansweredFailures(marked, failure, spaceSpeaker),
          [
            ...perTask.flat(),
            ...conversations.flatMap((transcript) =>
              conversationMessages(
                transcript,
                spaceSpeaker,
                mediaPreviews,
                mediaDimensions,
              ),
            ),
            ...(command.kind !== "read" || startedFolded
              ? []
              : windowed === undefined
                ? projectSpaceThreadStartedTasks({
                    rows: snapshot.rows,
                    reads: [...reads, ...startedLater],
                    spaceName: spaceThreadName(space),
                    spaceSpeaker,
                    linkOf: startedLink,
                    statusOf: effectiveThreadStatus,
                  })
                : conversationRootRef === undefined
                  ? []
                  : projectSpaceThreadStartedFacts({
                      facts: startedFactsList,
                      rootRef: conversationRootRef,
                      spaceId: space.id,
                      spaceName: spaceThreadName(space),
                      spaceSpeaker,
                      linkOf: startedLink,
                      statusOf: effectiveThreadStatus,
                    })),
            ...(startedFolded
              ? []
              : projectSpaceThreadDelegatedTasks({
                  dependencies: rootDependencies,
                  spaceId: space.id,
                  spaces,
                  spaceSpeaker,
                  linkOf: startedLink,
                  statusOf: effectiveThreadStatus,
                })),
          ].sort(compareMessages),
        ),
        snapshot.viewer,
      )
      const shownBefore =
        olderThreads.size === 0 ? undefined : (cursor?.horizon ?? undefined)
      const shownMessages = projectConversationReplies({
        transcripts: conversations,
        messages: reacted,
        viewer: snapshot.viewer,
        spaceSpeaker,
        people,
      }).filter(
        (message) =>
          pageMessageIds.has(message.id) ||
          ((horizon === undefined || message.sentAt >= horizon) &&
            (shownBefore === undefined || message.sentAt < shownBefore)),
      )
      for (const message of shownMessages) {
        if (message.taskId !== undefined)
          remember(messageTasks, message.id, message.taskId)
      }
      const earlier =
        olderInThreads.length > 0
          ? encodeHistoryCursor({
              end: cursor?.end ?? null,
              threads: olderInThreads,
              horizon: horizon ?? null,
            })
          : start > 0
            ? encodeHistoryCursor({
                end: pageRows[0]?.rowId ?? null,
                threads: [],
                horizon: null,
              })
            : undefined
      const ownAskRows = snapshot.rows.filter(
        (row) => row.space.spaceId === space.id,
      )
      yield* readFilePreviews(draftImageFiles(ownAskRows))
      const oldestShown = shownMessages
        .map((message) => message.sentAt)
        .sort()[0]
      const asks = projectSpaceThreadAsks({
        rows: ownAskRows,
        spaceSpeaker,
        previews: mediaPreviews,
        ...(earlier === undefined || oldestShown === undefined
          ? {}
          : { answeredSince: oldestShown }),
      }).filter((ask) =>
        command.kind !== "history" || shownBefore === undefined
          ? true
          : ask.sentAt < shownBefore &&
            (earlier === undefined ||
              oldestShown === undefined ||
              ask.sentAt >= oldestShown),
      )
      const startedBlocks =
        startedFolded && conversationRootRef !== undefined
          ? yield* Effect.gen(function* () {
              const boundaries = withoutAskedCopies(shownMessages, asks)
                .filter(
                  (message) => !spaceThreadMessageOnlyStartsTasks(message),
                )
                .map((message) => ({
                  ...spaceThreadMessageOrder(message),
                  fromSpace: message.sender.id === spaceSpeaker.id,
                  starts: spaceThreadStartedTasks(message).length > 0,
                }))
              const cacheKey = JSON.stringify([
                space.id,
                horizon ?? null,
                windowed?.started ?? 0,
                boundaries,
              ])
              const cached = startedRunsCache.get(space.id)
              if (cached?.key === cacheKey) return cached.blocks
              const blocks = yield* request(
                "/gateway/v1/internal/space-thread/started-runs",
                SpaceThreadStartedRunsSchema,
                {
                  scope,
                  since: horizon ?? null,
                  boundaries,
                },
              ).pipe(Effect.map(({ blocks: nextBlocks }) => nextBlocks))
              remember(
                startedRunsCache,
                space.id,
                { key: cacheKey, blocks },
                16,
              )
              return blocks
            })
          : []
      const messages = [
        ...shownMessages,
        ...(conversationRootRef === undefined
          ? []
          : projectSpaceThreadStartedBlocks({
              blocks: startedBlocks,
              rootRef: conversationRootRef,
              spaceId: space.id,
              spaceName: spaceThreadName(space),
              spaces,
              spaceSpeaker,
              linkOf: startedLink,
              statusOf: effectiveThreadStatus,
            })),
      ].sort(compareMessages)
      const cardTaskIds =
        windowed === undefined ||
        command.kind !== "read" ||
        command.children === "later"
          ? []
          : foldSpaceThreadStartedTasks(
              [...messages, ...asks].sort(compareMessages),
            ).flatMap((message) =>
              spaceThreadStartedTasks(message)
                .slice(0, SHOWN_CARD_TASKS)
                .map((delegation) => delegation.target.taskId),
            )
      if (cardTaskIds.length > 0) {
        yield* preload(cardTaskIds)
        conversations = yield* Effect.forEach(
          conversations,
          (transcript) => withThreadsOf(transcript, cardTaskIds),
          { concurrency: 2 },
        )
        yield* preloadThreadContinuations(
          conversations.flatMap((conversation) => conversation.threads),
        )
      }
      const patchedMessages = messages.map((message) =>
        message.delegations === undefined
          ? message
          : {
              ...message,
              delegations: message.delegations.map((delegation) => {
                const status = effectiveThreadStatus(delegation.target.taskId)
                return status === undefined
                  ? delegation
                  : { ...delegation, status }
              }),
            },
      )
      const bodies = [...patchedMessages, ...asks].map(
        (message) => message.body,
      )
      const attemptOwners = yield* attemptTasksOf(bodies)
      const cited = [
        ...new Set([
          ...bodies.flatMap((body) => citedTaskIds(body)),
          ...attemptOwners.values(),
        ]),
      ]
      yield* preload([
        ...cited,
        ...conversations.flatMap((conversation) =>
          conversation.threads.flatMap((thread) =>
            thread.anchor === null ? [] : [thread.taskId],
          ),
        ),
        ...[...conversationForwards(conversations).values()].flat(),
      ])
      const links = new Map<string, SpaceThreadCitation>()
      yield* Effect.forEach(
        cited,
        (taskId) =>
          lookup(taskId).pipe(
            Effect.tap((read) =>
              Effect.sync(() => {
                if (Option.isNone(read)) return
                const link = taskLink(taskId, read.value, spaces)
                if (link === undefined) return
                const status =
                  effectiveThreadStatus(taskId) ?? readStatusOf(read.value)
                links.set(
                  taskId,
                  status === undefined ? link : { ...link, status },
                )
              }),
            ),
          ),
        { concurrency: 4, discard: true },
      )
      const anchoredThreads = new Map<
        string,
        ReadonlyArray<{ readonly taskId: string; readonly replies: number }>
      >()
      for (const conversation of conversations)
        for (const thread of conversation.threads) {
          if (thread.anchor === null) continue
          const messageId = turnMessageId(
            thread.anchor.taskId,
            thread.anchor.turnId,
          )
          anchoredThreads.set(messageId, [
            ...(anchoredThreads.get(messageId) ?? []),
            { taskId: thread.taskId, replies: thread.replies },
          ])
        }
      const threadLinks = new Map<string, SpaceThreadTaskLink>()
      yield* Effect.forEach(
        [
          ...new Set(
            [...anchoredThreads.values()].flat().map((thread) => thread.taskId),
          ),
        ],
        (taskId) =>
          lookup(taskId).pipe(
            Effect.tap((read) =>
              Effect.sync(() => {
                if (Option.isNone(read)) return
                const link = taskLink(taskId, read.value, spaces)
                if (link !== undefined) threadLinks.set(taskId, link)
              }),
            ),
          ),
        { concurrency: 4, discard: true },
      )
      const forwards = conversationForwards(conversations)
      const forwardLinks = new Map<string, SpaceThreadTaskLink>()
      yield* Effect.forEach(
        [...new Set([...forwards.values()].flat())],
        (taskId) =>
          lookup(taskId).pipe(
            Effect.tap((read) =>
              Effect.sync(() => {
                if (Option.isNone(read)) return
                const link = taskLink(taskId, read.value, spaces)
                if (link !== undefined) forwardLinks.set(taskId, link)
              }),
            ),
          ),
        { concurrency: 4, discard: true },
      )
      const projectedMessages = projectConversationLinks({
        messages: patchedMessages,
        transcripts: conversations,
        links: new Map([...threadLinks, ...forwardLinks, ...links]),
        spaceLinks: (body) => spaceThreadSpaceLinks(body, spaces),
        attemptOwners,
      })
      if (command.kind === "history")
        return {
          kind: "history",
          page: {
            version: 1,
            space: command.space,
            messages: [
              ...withoutAskedCopies(
                projectedMessages,
                asks.map((ask) => {
                  const citations = bodyCitations(
                    ask.body,
                    links,
                    attemptOwners,
                  )
                  return citations.length === 0 ? ask : { ...ask, citations }
                }),
              ),
            ].sort(compareMessages),
            ...(earlier ? { earlier } : {}),
          },
        } as const
      const parents = new Set(
        reads.flatMap((read) => parentTaskIdOfRead(read) ?? []),
      )
      const liveParents = new Set(
        reads.flatMap((read) =>
          terminal(read.task.status) ? [] : (parentTaskIdOfRead(read) ?? []),
        ),
      )
      const readThread = (thread: TaskTranscript["threads"][number]) => {
        const remembered = threadLists.get(thread.taskId)
        if (
          !live &&
          remembered !== undefined &&
          remembered.replies === thread.replies &&
          remembered.forwarded === thread.forwarded.length &&
          remembered.transcript.resolved === thread.resolved &&
          remembered.transcript.tasks.length === thread.tasks.length &&
          thread.tasks.every((taskId) =>
            remembered.transcript.tasks.includes(taskId),
          ) &&
          !liveParents.has(thread.taskId) &&
          (thread.resolved ||
            (!parents.has(thread.taskId) && !awaitsRead(remembered.thread)))
        )
          return Effect.succeed(Option.some(remembered))
        followedThreads.add(thread.taskId)
        return optionalRead(readTranscript(thread.taskId, true)).pipe(
          Effect.map(
            Option.map((transcript) => {
              if (remembered?.transcript === transcript) return remembered
              const listed = {
                replies: thread.replies,
                forwarded: thread.forwarded.length,
                transcript,
                thread: threadOf(transcript, snapshot.viewer),
                nested: transcript.threads,
              }
              remember(threadLists, thread.taskId, listed)
              return listed
            }),
          ),
        )
      }
      const discoveredThreads = new Map<
        string,
        TaskTranscript["threads"][number]
      >(
        conversations.flatMap((conversation) =>
          conversation.threads.map(
            (thread) => [thread.taskId, thread] as const,
          ),
        ),
      )
      const threads: Array<Array<readonly [string, SpaceTaskThread]>> = []
      const visitedThreads = new Set<string>()
      let pendingThreads = conversations.flatMap(
        (conversation) => conversation.threads,
      )
      while (pendingThreads.length > 0) {
        for (const thread of pendingThreads) {
          if (!discoveredThreads.has(thread.taskId))
            discoveredThreads.set(thread.taskId, thread)
        }
        const level = pendingThreads.filter(
          (thread) =>
            (thread.replies > 0 ||
              thread.forwarded.length > 0 ||
              thread.tasks.length > 1 ||
              parents.has(thread.taskId)) &&
            !visitedThreads.has(thread.taskId),
        )
        for (const thread of level) visitedThreads.add(thread.taskId)
        const listed = yield* Effect.forEach(
          level,
          (thread) =>
            readThread(thread).pipe(
              Effect.map(
                Option.map((read) => ({ taskId: thread.taskId, read })),
              ),
            ),
          { concurrency: 4 },
        )
        const found = listed.flatMap(Option.toArray)
        threads.push(
          found.map(({ taskId, read }) => [taskId, read.thread] as const),
        )
        pendingThreads = found.flatMap(({ read }) => read.nested)
      }
      const allThreadSummaries = [...discoveredThreads.values()]
      const continuationIds = [
        ...new Set(
          allThreadSummaries.flatMap((thread) => thread.tasks.slice(1)),
        ),
      ]
      yield* preload(continuationIds, true)
      const threadReadEntries = yield* Effect.forEach(
        continuationIds,
        (taskId) =>
          lookupContent(taskId).pipe(
            Effect.map((read) => [taskId, read] as const),
          ),
        { concurrency: 4 },
      )
      const threadReads = new Map(
        threadReadEntries.flatMap(([taskId, read]) =>
          Option.isSome(read) ? [[taskId, read.value] as const] : [],
        ),
      )
      const threadStates = new Map(
        allThreadSummaries.map((thread) => {
          const newest = thread.tasks.at(-1)
          const state: Types.Mutable<NonNullable<SpaceThreadRoot["thread"]>> = {
            resolved: thread.resolved,
            tasks: thread.tasks,
          }
          if (newest !== undefined && newest !== thread.taskId) {
            const read = threadReads.get(newest)
            if (read !== undefined) {
              const status = readStatusOf(read)
              if (status !== undefined) state.status = status
              const statusLine = read.task.statusLine?.trim()
              if (statusLine) state.statusLine = statusLine
              const away = read.task.away
              if (
                away?.headline !== undefined &&
                away.place !== true &&
                !spaceThreadTaskFinished(state.status)
              ) {
                state.awayHeadline = away.headline
                if (away.readiness !== undefined)
                  state.awayReadiness = away.readiness
              }
            }
          }
          return [thread.taskId, state] as const
        }),
      )
      const dependencies = rootDependencies.flatMap(({ read }) =>
        sidebarTaskOfRead(read, spaceNameElsewhere(read)),
      )
      const listed = yield* Fiber.join(listedTasks)
      const routineChildren =
        windowed !== undefined
          ? indexedLater
            ? []
            : indexed.flatMap((entry) =>
                entry.kind === "routine" ? [entry.taskId] : [],
              )
          : Option.isNone(listed)
            ? []
            : recentRoutineChildren({
                tasks: listed.value.task,
                conversationRoots: new Set(
                  snapshot.rows
                    .filter((row) => row.scopeRow)
                    .map((row) => row.rootRef.taskId),
                ),
              })
      yield* preload(routineChildren)
      const routineRuns = yield* Effect.forEach(routineChildren, lookup, {
        concurrency: 4,
      })
      const chatThreadIds = new Set(
        routineRuns.flatMap((read) =>
          Option.isSome(read) ? [read.value.task.content.taskId] : [],
        ),
      )
      const routineThreads = yield* Effect.forEach(
        routineRuns.flatMap(Option.toArray),
        (read) => {
          const taskId = read.task.content.taskId
          const updatedAt = read.task.updatedAt ?? ""
          const remembered = routineThreadReads.get(taskId)
          if (!live && remembered?.updatedAt === updatedAt)
            return Effect.succeed(
              Option.some([taskId, remembered.thread] as const),
            )
          followedThreads.add(taskId)
          return optionalRead(readTranscript(taskId, true)).pipe(
            Effect.map(
              Option.map((transcript) => {
                if (remembered?.transcript === transcript)
                  return [taskId, remembered.thread] as const
                const thread = threadOf(transcript, snapshot.viewer)
                remember(routineThreadReads, taskId, {
                  updatedAt,
                  transcript,
                  thread,
                })
                return [taskId, thread] as const
              }),
            ),
          )
        },
        { concurrency: 4 },
      )
      threads.push(routineThreads.flatMap(Option.toArray))
      const indexedSidebar = (entry: SpaceThreadIndexedTask) =>
        Option.match(heldLookup(entry.taskId), {
          onNone: (): ReadonlyArray<SpaceThreadSidebarTask> => [],
          onSome: (read): ReadonlyArray<SpaceThreadSidebarTask> =>
            entry.kind === "child"
              ? [
                  {
                    read,
                    status: readStatusOf(read, entry.status) ?? "running",
                    settledAt: entry.settledAt,
                  },
                ]
              : entry.kind === "dependency"
                ? sidebarTaskOfRead(read, spaceNameElsewhere(read))
                : sidebarTaskOfRead(read),
        })
      const seenSidebarIds = new Set<string>()
      const sidebarTasks = (
        windowed !== undefined
          ? indexedLater
            ? []
            : indexed.flatMap(indexedSidebar)
          : [
              ...rootChildren(snapshot.rows, reads).map(sidebarTaskOfRow),
              ...dependencies,
              ...routineRuns
                .flatMap(Option.toArray)
                .flatMap((read) => sidebarTaskOfRead(read)),
            ]
      ).filter((entry) => {
        const id = entry.read.task.content.taskId
        if (seenSidebarIds.has(id)) return false
        seenSidebarIds.add(id)
        return true
      })
      const sidebarIds = new Set(
        sidebarTasks.map(({ read }) => read.task.content.taskId),
      )
      const openedParents = new Map(
        openedEntries.map((entry) => [entry.taskId, entry.parentId] as const),
      )
      const openAsked = new Set(
        (command.kind === "read" ? (command.open ?? []) : []).filter(
          (taskId) =>
            openedParents.has(taskId) && Option.isSome(heldLookup(taskId)),
        ),
      )
      const heldUnderOpened = (
        taskId: string,
        visited: ReadonlySet<string>,
      ): boolean => {
        const parent = openedParents.get(taskId)
        return (
          typeof parent === "string" &&
          openedParents.has(parent) &&
          !visited.has(parent) &&
          Option.isSome(heldLookup(parent)) &&
          (sidebarIds.has(parent) ||
            openAsked.has(parent) ||
            heldUnderOpened(parent, new Set([...visited, parent])))
        )
      }
      const openRoots = new Set(
        [...openAsked].filter(
          (taskId) =>
            sidebarIds.has(taskId) ||
            !heldUnderOpened(taskId, new Set([taskId])),
        ),
      )
      const threadsHeld = new Set(threads.flat().map(([taskId]) => taskId))
      const openRootThreads = yield* Effect.forEach(
        [...openRoots].filter((taskId) => !threadsHeld.has(taskId)),
        (taskId) => {
          followedThreads.add(taskId)
          return optionalRead(readTranscript(taskId, true)).pipe(
            Effect.map(
              Option.map((transcript) => {
                const remembered = openRootThreadReads.get(taskId)
                if (remembered?.transcript === transcript)
                  return [taskId, remembered.thread] as const
                const thread = threadOf(transcript, snapshot.viewer)
                remember(openRootThreadReads, taskId, { transcript, thread })
                return [taskId, thread] as const
              }),
            ),
          )
        },
        { concurrency: 4 },
      )
      threads.push(openRootThreads.flatMap(Option.toArray))
      const openedReads = openedEntries.flatMap((entry) =>
        openRoots.has(entry.taskId)
          ? []
          : Option.toArray(heldLookup(entry.taskId)),
      )
      const parentOfRead = new Map(
        windowed === undefined
          ? reads.flatMap((read) => {
              const parent = parentTaskIdOfRead(read)
              return parent === undefined
                ? []
                : [[read.task.content.taskId, parent] as const]
            })
          : openedEntries.flatMap((entry) =>
              entry.parentId === null || openRoots.has(entry.taskId)
                ? []
                : [[entry.taskId, entry.parentId] as const],
            ),
      )
      const nestedUnder = new Set([...sidebarIds, ...openRoots])
      const underSidebar = (
        taskId: string,
        visited: ReadonlySet<string>,
      ): boolean => {
        const parent = parentOfRead.get(taskId)
        return (
          parent !== undefined &&
          !visited.has(parent) &&
          (nestedUnder.has(parent) ||
            underSidebar(parent, new Set([...visited, taskId])))
        )
      }
      const parentOf = new Map(
        [...parentOfRead].filter(([taskId]) =>
          underSidebar(taskId, new Set([taskId])),
        ),
      )
      const childReads = (windowed === undefined ? reads : openedReads).filter(
        (read) => parentOf.has(read.task.content.taskId),
      )
      const delegatedParents = new Map<string, Array<string>>()
      const delegatedReads: Array<TaskRead> = []
      const walked = new Set([
        ...sidebarIds,
        ...childReads.map((read) => read.task.content.taskId),
      ])
      let dependents = [...sidebarTasks.map(({ read }) => read), ...childReads]
      while (dependents.length > 0) {
        const edges = dependents.flatMap((dependent) =>
          (dependent.task.dependsOn ?? []).map((dependency) => ({
            dependent: dependent.task.content.taskId,
            taskId: dependency.taskId,
          })),
        )
        yield* preload(edges.map(({ taskId }) => taskId))
        const found = yield* Effect.forEach(
          edges,
          ({ dependent, taskId }) =>
            lookup(taskId).pipe(
              Effect.map(
                Option.flatMap((read) => {
                  const taskSpace = read.task.spaceRef?.spaceId
                  return taskSpace === undefined ||
                    taskSpace === space.id ||
                    taskId === dependent
                    ? Option.none()
                    : Option.some({ dependent, read })
                }),
              ),
            ),
          { concurrency: 4 },
        )
        dependents = []
        for (const { dependent, read } of found.flatMap(Option.toArray)) {
          const taskId = read.task.content.taskId
          const listedUnder = delegatedParents.get(taskId) ?? []
          if (listedUnder.includes(dependent)) continue
          delegatedParents.set(taskId, [...listedUnder, dependent])
          if (listedUnder.length > 0) continue
          delegatedReads.push(read)
          if (walked.has(taskId)) continue
          walked.add(taskId)
          dependents.push(read)
        }
      }
      yield* Effect.forEach(
        [
          ...sidebarTasks.map(({ read }) => read.task.content),
          ...childReads.map((read) => read.task.content),
          ...delegatedReads.map((read) => read.task.content),
          ...threads.flat().flatMap(([, thread]) =>
            thread.continuedTurns.map((turn) => ({
              taskId: turn.taskId,
              turns: [turn],
            })),
          ),
        ],
        readMediaPreviews,
        { concurrency: 4, discard: true },
      )
      yield* readFilePreviews(
        threads
          .flat()
          .flatMap(([, thread]) => messageMediaFiles(thread.messages)),
      )
      const now = yield* Clock.currentTimeMillis
      const heldSidebarTask: SpaceThreadTaskLookup = (taskId) =>
        Option.match(heldLookup(taskId), {
          onNone: () => undefined,
          onSome: (read) => sidebarTaskOfRead(read).at(0),
        })
      const childrenByParent = new Map<string, Array<SpaceThreadRoot>>()
      const delegatedIds = new Set(
        delegatedReads.map((read) => read.task.content.taskId),
      )
      for (const child of [
        ...projectSpaceThreadActivity({
          tasks: [
            ...childReads
              .filter((read) => !delegatedIds.has(read.task.content.taskId))
              .flatMap((read) => sidebarTaskOfRead(read)),
            ...delegatedReads.flatMap((read) =>
              sidebarTaskOfRead(read, spaceNameElsewhere(read)),
            ),
          ],
          now,
          threads: new Map(threads.flat()),
          previews: mediaPreviews,
          dimensions: mediaDimensions,
          threadStates,
          threadReads,
          spaces,
          viewer: snapshot.viewer,
          lookup: heldSidebarTask,
        }),
      ].sort((left, right) =>
        (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
      )) {
        const parent = parentOf.get(child.id)
        for (const below of new Set([
          ...(parent === undefined ? [] : [parent]),
          ...(delegatedParents.get(child.id) ?? []),
        ])) {
          const list = childrenByParent.get(below)
          if (list === undefined) childrenByParent.set(below, [child])
          else list.push(child)
        }
      }
      const taskTrees = projectSpaceThreadActivity({
        tasks: sidebarTasks,
        now,
        threads: new Map(threads.flat()),
        previews: mediaPreviews,
        dimensions: mediaDimensions,
        threadStates,
        threadReads,
        spaces,
        viewer: snapshot.viewer,
        lookup: heldSidebarTask,
      })
        .map((root) => withChildTasks(root, childrenByParent, new Set()))
        .map((root) =>
          chatThreadIds.has(root.id)
            ? { ...root, chatThread: true as const }
            : root,
        )
      const sidebarIdsHeld = new Set(taskTrees.map((root) => root.id))
      const openTrees = projectSpaceThreadActivity({
        tasks: [...openRoots]
          .filter((taskId) => !sidebarIdsHeld.has(taskId))
          .flatMap((taskId) =>
            Option.match(heldLookup(taskId), {
              onNone: () => [],
              onSome: (read) => sidebarTaskOfRead(read),
            }),
          ),
        now,
        threads: new Map(threads.flat()),
        previews: mediaPreviews,
        dimensions: mediaDimensions,
        threadStates,
        threadReads,
        spaces,
        viewer: snapshot.viewer,
        lookup: heldSidebarTask,
      }).map((root) => withChildTasks(root, childrenByParent, new Set()))
      const openTreeIds = new Set(openTrees.map((root) => root.id))
      const cardIds =
        windowed === undefined || command.kind !== "read"
          ? []
          : [
              ...new Set([
                ...(command.children === "later" ? [] : cardTaskIds),
                ...cited,
                ...mentionedEntries.map((entry) => entry.taskId),
              ]),
            ].filter(
              (taskId) =>
                !sidebarIdsHeld.has(taskId) && !openTreeIds.has(taskId),
            )
      yield* preload(cardIds)
      const cardTrees = projectSpaceThreadActivity({
        tasks: cardIds.flatMap((taskId) =>
          Option.match(heldLookup(taskId), {
            onNone: () => [],
            onSome: (read) =>
              read.task.rootRef?.taskId === conversationRootRef?.taskId
                ? sidebarTaskOfRead(read)
                : [],
          }),
        ),
        now,
        threads: new Map(threads.flat()),
        previews: mediaPreviews,
        dimensions: mediaDimensions,
        threadStates,
        threadReads,
        spaces,
        viewer: snapshot.viewer,
        lookup: heldSidebarTask,
      })
      const heldTrees = [...taskTrees, ...openTrees, ...cardTrees]
      const typingScope = spaceThreadTypingScope(
        snapshot.rows,
        conversations,
        spaceSpeaker,
      )
      const subtree = [
        ...new Set([command.space, ...subtreeSlugs(mount, spaces)]),
      ]
      const followContents = [
        ...new Set([
          ...sidebarTasks.map(({ read }) => read.task.content.taskId),
          ...childReads.map((read) => read.task.content.taskId),
          ...delegatedReads.map((read) => read.task.content.taskId),
          ...continuationIds,
          ...openRoots,
        ]),
      ].sort()
      const followTasks = [
        ...new Set([...touchedTasks, ...followContents]),
      ].sort()
      const follow = {
        spaces: subtree,
        scope,
        ...(windowed === undefined || command.kind !== "read"
          ? {}
          : { window }),
        threads: [...new Set([...conversationRoots, ...followedThreads])]
          .sort()
          .flatMap((taskId) => {
            const replica = threadReplicas.get(taskId)
            return replica === undefined
              ? []
              : [
                  {
                    taskId,
                    cursor: replica.transcript.cursor,
                    summary: summaryDigestOf(replica.transcript),
                    ...(threadsAnchored
                      ? {
                          threads: replica.transcript.threads.map(
                            (thread) => thread.taskId,
                          ),
                        }
                      : {}),
                  },
                ]
          }),
        tasks: followTasks,
        contents: followContents,
        held: {
          tasks: spaceViewAlignedDigests(followTasks, heldRecords),
          contents: spaceViewAlignedDigests(followContents, heldContents),
          rows: snapshot.rows.map(
            (row) => [row.rowId, rowDigestOf(row)] as const,
          ),
          group: spaceViewGroupDigest(snapshot.groupConversation),
          catalog: catalogDigest,
          ...(windowed === undefined
            ? {}
            : {
                started: (snapshot.tasks ?? []).map(
                  (facts) =>
                    [facts.taskId, spaceViewStartedDigest(facts)] as const,
                ),
                index: spaceViewIndexDigest(snapshot.index),
                window: spaceViewWindowDigest(windowed),
              }),
        },
      }
      followedSpaces.add(command.space)
      for (const thread of follow.threads) followedThreadIds.add(thread.taskId)
      if (command.follows === true) live = true
      const reset = followReset
      const later: Types.Mutable<
        Pick<
          Extract<SpaceThreadResult, { kind: "transcript" }>,
          "childrenLater"
        >
      > = {}
      const loading: Types.Mutable<
        Pick<
          Extract<SpaceThreadResult, { kind: "transcript" }>["transcript"],
          "taskTreesLoading" | "runningTasksLoading"
        >
      > = {}
      if (childrenLater.size > 0 || indexedLater) {
        later.childrenLater = true
        loading.taskTreesLoading = true
      }
      if (
        windowed !== undefined &&
        command.kind === "read" &&
        command.children === "later" &&
        (startedBlocks.length > 0 || (snapshot.tasks ?? []).length > 0)
      )
        later.childrenLater = true
      if (runningLater) loading.runningTasksLoading = true
      const paging: Types.Mutable<
        Pick<
          Extract<SpaceThreadResult, { kind: "transcript" }>["transcript"],
          "earlier"
        >
      > = {}
      if (earlier) paging.earlier = earlier
      const indexed2: Types.Mutable<
        Pick<
          Extract<SpaceThreadResult, { kind: "transcript" }>["transcript"],
          | "tasksOpened"
          | "mentionedTasks"
          | "runningStatusLines"
          | "taskGroups"
          | "deferredTasks"
        >
      > = {}
      if (command.kind === "read" && command.open !== undefined)
        indexed2.tasksOpened = command.open
      if (
        windowed?.mentioned !== undefined &&
        command.kind === "read" &&
        command.mention !== undefined
      )
        indexed2.mentionedTasks = {
          query: command.mention,
          duplicates: windowed.mentioned.flatMap((entry) =>
            entry.duplicate ? [entry.taskId] : [],
          ),
        }
      if (snapshot.index !== undefined) {
        if (snapshot.index.deferred !== undefined)
          indexed2.deferredTasks = snapshot.index.deferred
        indexed2.runningStatusLines = snapshot.index.running.statusLines
        indexed2.taskGroups = snapshot.index.groups.map((group) => ({
          key: group.key,
          count: group.count,
          taskIds: group.tasks.map((entry) => entry.taskId),
        }))
      }
      followReset = false
      const conversationAnsweredAt = projectedMessages
        .filter((message) => message.sender.isSelf !== true)
        .map((message) => message.sentAt)
        .sort()
        .at(-1)
      const usageLimitReads = new Map(
        (yield* Effect.forEach(
          [...known].flatMap(([taskId, read]) =>
            spaceThreadShowsUsageLimit(read.task) ? [taskId] : [],
          ),
          (taskId) =>
            readUsageLimitTask(taskId).pipe(
              Effect.map((read) => [taskId, read] as const),
            ),
          { concurrency: 2 },
        )).flatMap(([taskId, read]) =>
          Option.isNone(read) ? [] : [[taskId, read.value] as const],
        ),
      )
      const usageLimitMessages = conversationRoots.flatMap((taskId) => {
        const read = usageLimitReads.get(taskId)
        return read === undefined
          ? []
          : spaceThreadUsageLimitMessages({
              task: read.task,
              sender: spaceSpeaker,
              answeredAt: conversationAnsweredAt,
            })
      })
      const usageLimitsOf = (node: {
        readonly id: string
        readonly messages?: ReadonlyArray<{ readonly sentAt: string }>
      }) => {
        const read = usageLimitReads.get(node.id)
        return read === undefined
          ? []
          : spaceThreadUsageLimitMessages({
              task: read.task,
              sender: spaceSpeaker,
              answeredAt: (node.messages ?? [])
                .map((message) => message.sentAt)
                .sort()
                .at(-1),
            }).flatMap((message) =>
              message.usageLimit === undefined
                ? []
                : [
                    {
                      id: message.id,
                      sentAt: message.sentAt,
                      body: message.body,
                      usageLimit: message.usageLimit,
                    },
                  ],
            )
      }
      const withChildUsageLimits = (
        tasks: ReadonlyArray<SpaceThreadTask> | undefined,
      ): ReadonlyArray<SpaceThreadTask> | undefined =>
        tasks?.map((task) => {
          const usageLimits = usageLimitsOf(task)
          const children = withChildUsageLimits(task.tasks)
          const patched: Types.Mutable<SpaceThreadTask> = { ...task }
          if (usageLimits.length > 0) patched.usageLimits = usageLimits
          if (children !== undefined) patched.tasks = children
          return patched
        })
      const withUsageLimits = (
        trees: ReadonlyArray<SpaceThreadRoot> | undefined,
      ): ReadonlyArray<SpaceThreadRoot> | undefined =>
        trees === undefined || usageLimitReads.size === 0
          ? trees
          : trees.map((tree) => {
              const usageLimits = usageLimitsOf(tree)
              const children = withChildUsageLimits(tree.tasks)
              const patched: Types.Mutable<SpaceThreadRoot> = { ...tree }
              if (usageLimits.length > 0) patched.usageLimits = usageLimits
              if (children !== undefined) patched.tasks = children
              return patched
            })
      const conversationAway = snapshot.rows
        .filter(
          (row) =>
            row.scopeRow &&
            row.taskRef.taskId === row.rootRef.taskId &&
            !spaceThreadTaskFinished(spaceThreadStatusOf(row.taskStatus)),
        )
        .flatMap((row) => {
          const away = known.get(row.taskRef.taskId)?.task.away
          return away?.headline === undefined || away.place === true
            ? []
            : [away]
        })
        .at(0)
      const answeringChannel = new Set(
        conversations
          .filter(conversationAnsweringChannel)
          .map((transcript) => transcript.rootId),
      )
      return {
        kind: "transcript",
        follow,
        followReset: reset,
        ...later,
        spaces: subtree,
        spaceIds: [...new Set([space.id, ...subtreeSpaceIds(mount)])],
        typingScope,
        entryTaskIds: [
          ...new Set([
            ...rows.flatMap((row) => [row.taskRef.taskId, row.rootRef.taskId]),
            ...threads.flat().map(([taskId]) => taskId),
          ]),
        ],
        transcript: {
          version: 1,
          viewer: {
            id:
              snapshot.viewer.kind === "context_identity"
                ? snapshot.viewer.contextIdentityId
                : snapshot.viewer.collectiveContextId,
            name: "You",
            isSelf: true,
          },
          space: {
            id: space.id,
            slug: command.space,
            ...spaceIdentity(space),
            ...(space.sharedRoom !== undefined
              ? { sharedRoom: space.sharedRoom }
              : {}),
          },
          groupConversation: groupConversation || undefined,
          settings: {
            description: space.description ?? "",
          },
          attachmentsSupported: true,
          reactionsSupported: true,
          realtimeVoiceEnabled: yield* Fiber.join(voiceEnabled),
          startup: command.startups?.find(
            (startup) => startup.spaceId === space.id,
          ),
          conversationRunning: snapshot.rows.some(
            (row) =>
              row.scopeRow &&
              row.taskRef.taskId === row.rootRef.taskId &&
              row.taskStatus === "running" &&
              !answeringChannel.has(row.taskRef.taskId),
          ),
          conversationLaunching: snapshot.rows.some(
            (row) =>
              row.scopeRow &&
              row.taskRef.taskId === row.rootRef.taskId &&
              row.taskStatus === "running" &&
              !answeringChannel.has(row.taskRef.taskId) &&
              known.get(row.taskRef.taskId)?.task.attempts?.at(-1)?.phase ===
                "launching",
          ),
          conversationWaiting: snapshot.rows
            .filter(
              (row) =>
                row.scopeRow &&
                row.taskRef.taskId === row.rootRef.taskId &&
                row.taskStatus === "running",
            )
            .flatMap((row) => {
              const reason = known
                .get(row.taskRef.taskId)
                ?.task.attempts?.at(-1)?.waiting?.reason
              return reason === undefined ? [] : [reason]
            })
            .at(0),
          conversationAway: conversationAway?.headline,
          conversationAwayReadiness: conversationAway?.readiness,
          typing: projectSpaceThreadTyping(
            typingScope,
            command.composing ?? [],
          ),
          runningRoots:
            snapshot.index === undefined
              ? spaceThreadRunningTaskCount(taskTrees)
              : snapshot.index.running.count,
          taskTrees: withUsageLimits(
            windowed === undefined ? taskTrees : heldTrees,
          ),
          ...indexed2,
          ...loading,
          messages: [
            ...withoutAskedCopies(
              projectedMessages,
              asks.map((ask) => {
                const citations = bodyCitations(ask.body, links, attemptOwners)
                return citations.length === 0 ? ask : { ...ask, citations }
              }),
            ),
            ...usageLimitMessages,
          ].sort(compareMessages),
          ...paging,
        },
      } as const
    })
  const react = (command: Extract<SpaceThreadCommand, { kind: "react" }>) =>
    Effect.gen(function* () {
      const target =
        command.target === undefined || command.target.kind === "text"
          ? undefined
          : command.target
      const key = spaceThreadTargetKey(command.messageId, target)
      const taskId =
        command.task ??
        (yield* readVoice({
          kind: "read",
          space: command.space,
          live,
        }).pipe(
          Effect.flatMap((current) =>
            current.kind === "transcript"
              ? Effect.succeed(
                  current.transcript.messages.find(
                    (item) => item.id === command.messageId,
                  )?.taskId ??
                    messageTasks.get(command.messageId) ??
                    (command.messageId.includes(":turn:")
                      ? command.messageId.slice(
                          0,
                          command.messageId.lastIndexOf(":turn:"),
                        )
                      : undefined),
                )
              : Effect.fail(unavailable),
          ),
        ))
      if (taskId === undefined) return yield* Effect.fail(unavailable)
      const threadId =
        command.task ?? (yield* readTask(taskId)).task.rootRef?.taskId ?? taskId
      const path = `/gateway/v1/internal/tasks/${encodeURIComponent(threadId)}`
      const { tree } = yield* resolve(command.space)
      const viewer = tree.rootRef.treeOwner
      const reactionsOf = (transcript: TaskTranscript) =>
        command.task === undefined
          ? conversationReactions([transcript], viewer)
          : threadReactions(transcript, viewer)
      const before = yield* request(
        `${path}/transcript?limit=${TASK_TRANSCRIPT_PAGE_MOST}`,
        TaskTranscriptSchema,
      )
      const selected =
        reactionsOf(before)
          .get(key)
          ?.some(
            (reaction) => reaction.emoji === command.emoji && reaction.self,
          ) ?? false
      const after = yield* request(`${path}/reactions`, TaskTranscriptSchema, {
        requestId: command.requestId,
        messageId: command.messageId,
        ...(target === undefined ? {} : { target }),
        emoji: command.emoji,
        action: selected ? "remove" : "add",
      })
      return {
        kind: "reacted" as const,
        reactions: reactionsOf(after).get(key) ?? [],
      }
    })
  const spaceApps = (
    command: Extract<SpaceThreadCommand, { kind: "apps" | "set_app_enabled" }>,
  ) =>
    Effect.gen(function* () {
      if (command.kind === "set_app_enabled") {
        const grants = command.enabled
          ? grantsWithAccounts(
              (yield* request(
                `${productPluginsPath}?space=${encodeURIComponent(command.space)}`,
                ProductPluginLifecycleSnapshotSchema,
              )).plugins.find((plugin) => plugin.pluginId === command.pluginId)
                ?.grants ?? {},
              command.accounts,
            )
          : {}
        const occurredAt = yield* Clock.currentTimeMillis
        const nonce = yield* Effect.all([Random.nextInt, Random.nextInt])
        yield* request(
          `${productPluginsPath}/${encodeURIComponent(command.pluginId)}/${command.enabled ? "enable" : "disable"}`,
          ProductPluginLifecycleMutationResultSchema,
          {
            schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
            commandId: [
              "space-apps",
              occurredAt.toString(36),
              nonce.map((part) => (part >>> 0).toString(36)).join(""),
            ].join(":"),
            reason: command.enabled
              ? "Turned on in the Space's Plugins"
              : "Turned off in the Space's Plugins",
            occurredAt: new Date(occurredAt).toISOString(),
            space: command.space,
            ...(Object.keys(grants).length === 0 ? {} : { grants }),
          },
        )
      }
      const snapshot = yield* request(
        `${productPluginsPath}?space=${encodeURIComponent(command.space)}`,
        ProductPluginLifecycleSnapshotSchema,
      )
      return { kind: "apps" as const, apps: projectSpaceThreadApps(snapshot) }
    })
  const executionSettingsCommand = (
    command: Extract<
      SpaceThreadCommand,
      {
        kind:
          | "read_execution_settings"
          | "execution_settings"
          | "place_administrator_password"
      }
    >,
  ) =>
    Effect.gen(function* () {
      const settingsSeen = input.settingsChangesSeen?.()
      if (command.kind === "place_administrator_password") {
        const setup = yield* request(
          `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/execution-settings/administrator${command.models === undefined ? "" : `?models=${command.models}`}`,
          SpaceExecutionSetupResponseSchema,
          {
            placeId: command.placeId,
            ...(command.computer === undefined
              ? {}
              : { computer: command.computer }),
            password: Redacted.value(command.password),
          },
        )
        yield* rememberVoiceSetting(command.space, setup, settingsSeen)
        return { kind: "setup" as const, setup }
      }
      const setup =
        command.kind === "execution_settings"
          ? yield* request(
              executionSetupPath(command.space, command.models),
              SpaceExecutionSetupResponseSchema,
              command.operation,
            ).pipe(
              Effect.tap((changed) =>
                rememberExecutionSetup(command.space, changed),
              ),
            )
          : yield* readExecutionSetup(
              command.space,
              command.after,
              command.models,
              command.connections,
            )
      yield* rememberVoiceSetting(command.space, setup, settingsSeen)
      return { kind: "setup" as const, setup }
    })
  const readJoinedPlaces = (space: OuterName) =>
    Effect.all(
      [
        request(placeTokensPath(space), JoinTokenListReadSchema),
        request(joinedPlacesPath(space), JoinedPlaceListSchema),
      ],
      { concurrency: 2 },
    ).pipe(
      Effect.map(([tokens, joined]) => ({
        kind: "joined_places" as const,
        joined: {
          tokens: tokens.tokens,
          addresses: tokens.addresses,
          listeners: tokens.listeners ?? [],
          installCommand: tokens.installCommand ?? null,
          places: joined.places,
        },
      })),
    )
  const run = (command: SpaceThreadCommand) =>
    Effect.gen(function* () {
      if (
        command.kind === "read_execution_settings" ||
        command.kind === "execution_settings" ||
        command.kind === "place_administrator_password"
      )
        return yield* executionSettingsCommand(command)
      if (command.kind === "vm_setup_status")
        return {
          kind: "vm_setup_status" as const,
          status: yield* request(
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/vm-setup?placeId=${encodeURIComponent(command.placeId)}${command.computer === undefined ? "" : `&computer=${encodeURIComponent(command.computer)}`}`,
            VmSetupStatusSchema,
          ),
        }
      if (command.kind === "make_place_token")
        return {
          kind: "place_token_made" as const,
          made: yield* request(
            placeTokensPath(command.space),
            JoinTokenCreatedSchema,
            command.token,
          ),
        }
      if (command.kind === "revoke_place_token") {
        yield* request(
          `${placeTokensPath(command.space)}/${encodeURIComponent(command.tokenId)}/revoke`,
          JoinTokenViewSchema,
          {},
        )
        return yield* readJoinedPlaces(command.space)
      }
      if (command.kind === "release_joined_place") {
        yield* request(
          `${joinedPlacesPath(command.space)}/${encodeURIComponent(command.placeId)}/release`,
          JoinedPlaceViewSchema,
          {},
        )
        return yield* readJoinedPlaces(command.space)
      }
      if (command.kind === "joined_places")
        return yield* readJoinedPlaces(command.space)
      if (command.kind === "sharing_overview")
        return {
          kind: "sharing_overview" as const,
          overview: yield* request(
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/sharing`,
            SharedSpaceSharingOverviewSchema,
          ),
        }
      if (command.kind === "create_space_invite")
        return {
          kind: "space_invite_created" as const,
          created: yield* request(
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/invites`,
            SharedSpaceInviteCreatedSchema,
            command.invite,
            "POST",
          ),
        }
      if (command.kind === "revoke_space_invite") {
        yield* request(
          `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/invites/${encodeURIComponent(command.inviteId)}`,
          Schema.Struct({
            inviteId: Schema.String,
            revoked: Schema.Literal(true),
          }),
          undefined,
          "DELETE",
        )
        return {
          kind: "sharing_overview" as const,
          overview: yield* request(
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/sharing`,
            SharedSpaceSharingOverviewSchema,
          ),
        }
      }
      if (command.kind === "update_space_member")
        return {
          kind: "space_member_updated" as const,
          member: yield* request(
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/members/${encodeURIComponent(command.memberId)}`,
            SharedSpaceMemberSchema,
            command.patch,
            "PATCH",
          ),
        }
      if (command.kind === "join_shared_space") {
        const joined = yield* request(
          "/gateway/v1/internal/users/me/shared-spaces/join",
          Schema.Struct({ space: JoinedSharedSpaceSchema }),
          command.join,
          "POST",
        )
        return {
          kind: "shared_space_joined" as const,
          space: joined.space,
        }
      }
      if (command.kind === "leave_shared_space") {
        const left = yield* request(
          `/gateway/v1/internal/users/me/shared-spaces/${encodeURIComponent(command.spaceId)}`,
          Schema.Struct({
            spaceId: Schema.NonEmptyString,
            left: Schema.Literal(true),
          }),
          undefined,
          "DELETE",
        )
        return {
          kind: "shared_space_left" as const,
          spaceId: left.spaceId,
          left: left.left,
        }
      }
      if (command.kind === "shared_space_accounts")
        return {
          kind: "shared_space_accounts" as const,
          accounts: yield* request(
            `/gateway/v1/internal/users/me/shared-spaces/${encodeURIComponent(command.spaceId)}/accounts`,
            SharedSpaceAccountsResponseSchema,
          ),
        }
      if (command.kind === "place_running")
        return {
          kind: "place_running" as const,
          running: yield* request(
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}/place-running?placeId=${encodeURIComponent(command.placeId)}&computer=${encodeURIComponent(command.computer)}`,
            SpacePlaceRunningSchema,
          ),
        }
      if (command.kind === "served_port")
        return {
          kind: "served_port" as const,
          view: yield* resolveServedPort(command.port),
        }
      if (command.kind === "react") return yield* react(command)
      if (command.kind === "documents") return yield* readDocuments(command)
      if (command.kind === "plugin_views")
        return yield* readPluginViews(command)
      if (command.kind === "plugin_view_page")
        return yield* readPluginViewPage(command)
      if (command.kind === "apps" || command.kind === "set_app_enabled")
        return yield* spaceApps(command)
      if (command.kind === "send")
        return yield* command.task !== undefined && command.reopen !== undefined
          ? reopenThread({
              ...command,
              task: command.task,
              reopen: command.reopen,
            })
          : sendTurn(command)
      if (command.kind === "answer_ask") return yield* answerAsk(command)
      if (command.kind === "submit_config_draft")
        return yield* submitConfigDraft(command)
      if (command.kind === "call_start") return yield* startCall(command)
      if (command.kind === "call_secure_address")
        return yield* callSecureAddress
      if (command.kind === "call_attempt") return yield* callAttempt(command)
      if (command.kind === "call_media") return yield* callMedia(command)
      if (command.kind === "call_stop") return yield* stopCall(command)
      if (command.kind === "settle_task") return yield* settleTask(command)
      if (command.kind === "cancel_task") return yield* cancelTask(command)
      if (command.kind === "end_wait") return yield* endWait(command)
      if (command.kind === "message_file")
        return yield* readMessageFile(command)
      if (command.kind === "message_diff")
        return yield* readMessageDiff(command)
      if (command.kind === "message_diff_part")
        return yield* readMessageDiffPart(command)
      if (command.kind === "read" || command.kind === "history")
        return yield* readVoice(command)
      if (command.kind === "space_activity" && command.since !== undefined) {
        const since = command.since
        const [catalog] = yield* sharedCatalog
        const slugOf = new Map(
          catalog.spaces.map((space) => [space.id, space.slug] as const),
        )
        const known = (ids: ReadonlyArray<string>) =>
          ids.every((spaceId) => slugOf.has(spaceId))
        if (known(since.running) && known(since.messages)) {
          const runningSlugs = since.running.flatMap((spaceId) =>
            Option.toArray(Option.fromNullishOr(slugOf.get(spaceId))),
          )
          const messageSlugs = since.messages.flatMap((spaceId) =>
            Option.toArray(Option.fromNullishOr(slugOf.get(spaceId))),
          )
          const [running, messages] = yield* Effect.all(
            [
              Effect.forEach(
                runningSlugs,
                (slug) =>
                  request(
                    `/gateway/v1/internal/tasks/summaries?status=running&spaceSlug=${encodeURIComponent(slug)}`,
                    RunningTaskListSchema,
                  ).pipe(
                    Effect.map(
                      (listed) =>
                        [
                          slug,
                          listed.task.some(
                            (task) =>
                              slugOf.get(task.spaceRef.spaceId) === slug,
                          ),
                        ] as const,
                    ),
                  ),
                { concurrency: 3 },
              ),
              Effect.forEach(
                messageSlugs,
                (slug) =>
                  request(
                    `/gateway/v1/internal/spaces/last-message?spaceSlug=${encodeURIComponent(slug)}`,
                    SpaceLastMessageResultSchema,
                  ).pipe(
                    Effect.map(
                      (read) =>
                        [
                          slug,
                          read.spaces.find((space) => space.spaceSlug === slug)
                            ?.lastMessageAt ?? null,
                        ] as const,
                    ),
                  ),
                { concurrency: 3 },
              ),
            ],
            { concurrency: 2 },
          )
          const busy = new Map(running)
          const lastAt = new Map(messages)
          const kept = since.activity.lastMessages.flatMap((message) => {
            const read = lastAt.get(message.space)
            return read === undefined
              ? [message]
              : read === null
                ? []
                : [{ space: message.space, at: read }]
          })
          return {
            kind: "space_activity" as const,
            activity: {
              running: catalog.spaces
                .filter((space) => {
                  const read = busy.get(space.slug)
                  return read === undefined
                    ? since.activity.running.includes(space.slug)
                    : read
                })
                .map((space) => space.slug),
              lastMessages: [
                ...kept,
                ...messageSlugs.flatMap((slug) => {
                  const at = lastAt.get(slug)
                  return at === undefined ||
                    at === null ||
                    kept.some((message) => message.space === slug)
                    ? []
                    : [{ space: slug, at }]
                }),
              ],
            },
            watched: catalog.spaces.map((space) => space.slug),
          }
        }
      }
      if (command.kind === "space_activity") {
        const [[catalog], running, messages] = yield* Effect.all(
          [
            sharedCatalog,
            request(
              "/gateway/v1/internal/tasks/summaries?status=running",
              RunningTaskListSchema,
            ),
            request(
              "/gateway/v1/internal/spaces/last-message",
              SpaceLastMessageResultSchema,
            ),
          ],
          { concurrency: 3 },
        )
        const busy = new Set(running.task.map((task) => task.spaceRef.spaceId))
        return {
          kind: "space_activity" as const,
          activity: {
            running: catalog.spaces
              .filter((space) => busy.has(space.id))
              .map((space) => space.slug),
            lastMessages: messages.spaces.flatMap((space) =>
              space.lastMessageAt === null
                ? []
                : [{ space: space.spaceSlug, at: space.lastMessageAt }],
            ),
          },
          watched: catalog.spaces.map((space) => space.slug),
        }
      }
      if (command.kind === "subtree") {
        const { mount, spaces } = yield* resolve(command.space)
        return {
          kind: "subtree" as const,
          spaces: [...new Set([command.space, ...subtreeSlugs(mount, spaces)])],
        }
      }
      const { space, spaces, mount, tree } = yield* resolve(command.space)
      if (command.kind === "routines") {
        const scope = {
          kind: "space",
          treeOwner: tree.rootRef.treeOwner,
          mountRef: mount.mountRef,
          includeDescendants: true,
        } as const
        const [snapshot, listed] = yield* Effect.all(
          [
            readSnapshot(command.space, scope, { rows: 1, started: 0 }, false),
            readListed(command.space),
          ],
          { concurrency: 2 },
        )
        return {
          kind: "routines" as const,
          routines: projectSpaceThreadRoutines({
            tasks: listed.task,
            conversationRoots: new Set(
              snapshot.rows
                .filter((row) => row.scopeRow)
                .map((row) => row.rootRef.taskId),
            ),
          }),
        }
      }
      if (command.kind === "routine_thread") {
        const read = yield* readUnlessSettled(command.taskId)
        if (read.task.spaceRef?.spaceId !== space.id)
          return yield* Effect.fail(unavailable)
        const [transcript, , listed] = yield* Effect.all(
          [
            optionalRead(readTranscript(command.taskId, true)),
            readMediaPreviews(read.task.content),
            readListed(command.space),
          ],
          { concurrency: 3 },
        )
        const thread = Option.map(transcript, (held) =>
          threadOf(held, tree.rootRef.treeOwner),
        )
        if (Option.isSome(thread))
          yield* readFilePreviews(messageMediaFiles(thread.value.messages))
        const now = yield* Clock.currentTimeMillis
        const [projected] = projectSpaceThreadActivity({
          tasks: sidebarTaskOfRead(read),
          now,
          threads: Option.isNone(thread)
            ? new Map()
            : new Map([[command.taskId, thread.value]]),
          previews: mediaPreviews,
          dimensions: mediaDimensions,
          threadStates: new Map(),
          spaces,
        })
        if (projected === undefined) return yield* Effect.fail(unavailable)
        const children = projectSpaceThreadChildTasks({
          tasks: listed.task,
          parentId: command.taskId,
          now,
        })
        const root =
          children.length === 0 ? projected : { ...projected, tasks: children }
        return { kind: "routine_thread" as const, root }
      }
      if (command.kind === "folders" || command.kind === "detach_folder") {
        if (command.kind === "detach_folder")
          yield* request(
            "/gateway/v1/internal/space-folders/detach",
            Schema.Unknown,
            { folderId: command.folderId, spaceId: space.id },
          )
        const [listed, kinds, access] = yield* Effect.all(
          [
            request(
              `/gateway/v1/internal/space-folders?spaceId=${encodeURIComponent(space.id)}`,
              SpaceFolderListResultSchema,
            ),
            optionalRead(
              request(
                "/gateway/v1/internal/space-folders/kinds",
                SpaceFolderKindListResultSchema,
              ),
            ),
            optionalRead(
              request(
                `/gateway/v1/internal/space-folders/resources?spaceId=${encodeURIComponent(space.id)}`,
                SpaceResourceViewSchema,
              ),
            ),
          ],
          { concurrency: 3 },
        )
        return {
          kind: "folders" as const,
          folders: [
            ...projectSpaceThreadFolders({
              space,
              spaces,
              folders: listed.folders,
              prewarmed: listed.prewarmed,
              prewarmPlaces: listed.prewarmPlaces,
              kinds: Option.match(kinds, {
                onNone: () => [],
                onSome: (result) => result.kinds.map((entry) => entry.metadata),
              }),
            }),
            ...projectSpaceThreadVolumes(Option.getOrUndefined(access)),
          ],
        }
      }
      if (command.kind === "identity_settings") {
        const result = yield* request(
          `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.space)}`,
          SpaceResultSchema,
          command.patch,
          "PATCH",
        )
        if (!result.space || result.space.id !== space.id)
          return yield* Effect.fail(missing)
        return { kind: "settings_updated" as const }
      }
      return yield* Effect.die(command satisfies never)
    })
  const commandOf = (
    command: SpaceThreadCommand,
  ): Effect.Effect<SpaceThreadResult> =>
    run(command).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(SpaceThreadResultSchema)),
      Effect.tap((validated) =>
        Effect.sync(() => {
          validatedSpaceThreadResults.add(validated)
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed({
          kind: "failed" as const,
          failure: Schema.is(OuterClientSpaceThreadUnavailable)(error)
            ? error
            : unavailable,
        }),
      ),
    )
  return Object.assign(commandOf, { prefetch })
}

type LiveSpaceThreadCall = {
  state: typeof SpaceThreadCallSchema.Type
  answered: boolean
  readonly taskId: string
  readonly device: SpaceThreadCallDevice
}

type StartingSpaceThreadCall = {
  cancelled: boolean
  readonly hungUp: Deferred.Deferred<void>
  readonly placed: Deferred.Deferred<void>
}

const STARTING_CALL: typeof SpaceThreadCallSchema.Type = {
  status: "calling",
  muted: false,
}

type SpaceThreadObserverSignal =
  | SpaceThreadLiveSignal
  | { readonly kind: "local"; readonly fromSend?: true }

const SPACE_ACTIVITY_SETTLE = Duration.seconds(1)

type ViewJson = typeof Schema.Json.Type
type ViewJsonArray = Extract<ViewJson, ReadonlyArray<ViewJson>>

const isViewJsonArray = (node: ViewJson): node is ViewJsonArray =>
  Array.isArray(node)

const taskReferenceIds = (node: ViewJson): ReadonlyArray<string> => {
  if (isViewJsonArray(node)) return node.flatMap(taskReferenceIds)
  if (node === null || typeof node !== "object") return []
  const { kind, taskId, taskBudget, root, children, main, aside, rows, cells } =
    node
  if (
    (kind === "task_reference" || kind === undefined) &&
    typeof taskId === "string"
  )
    return [taskId]
  if (typeof taskBudget === "string") return [taskBudget]
  return [root, children, main, aside, rows, cells, node.entries].flatMap(
    (part) => (part === undefined ? [] : taskReferenceIds(part)),
  )
}

const talkToOf = (document: ViewJson) =>
  document !== null &&
  typeof document === "object" &&
  !isViewJsonArray(document) &&
  typeof document.talkTo === "string"
    ? document.talkTo
    : undefined

const taskBudgetIds = (node: ViewJson): ReadonlyArray<string> => {
  if (isViewJsonArray(node)) return node.flatMap(taskBudgetIds)
  if (node === null || typeof node !== "object") return []
  const { taskBudget, root, children, main, aside, entries } = node
  if (typeof taskBudget === "string") return [taskBudget]
  return [root, children, main, aside, entries].flatMap((part) =>
    part === undefined ? [] : taskBudgetIds(part),
  )
}

const TaskBudgetBodySchema = Schema.Struct({
  task: Schema.Struct({
    budgetUse: Schema.optional(Schema.Array(TaskBudgetUseSchema)),
    attempts: Schema.optional(
      Schema.Array(
        Schema.Struct({
          settlement: Schema.optional(
            Schema.NullOr(
              Schema.Struct({
                diagnostics: Schema.optional(
                  Schema.Array(Schema.Struct({ code: Schema.String })),
                ),
              }),
            ),
          ),
        }),
      ),
    ),
  }),
})

const BUDGET_PAUSED = "task_budget_paused"

type TaskBudgetState = {
  readonly budget: ReadonlyArray<SpaceThreadTaskBudget>
  readonly paused: boolean
}

const SPACE_READ_SPACING = Duration.millis(500)

const BUDGET_SETTLE = Duration.seconds(2)

const PROVISIONING_REREAD = Duration.seconds(2)

const READINESS_REREAD = Duration.seconds(5)

const placeRereadEvery = (setup: typeof SpaceExecutionSetupSchema.Type) => {
  const attached = (setup.places ?? []).filter((place) => place.attached)
  if (attached.some((place) => place.provisioning?.state === "provisioning"))
    return Option.some(PROVISIONING_REREAD)
  return attached.some((place) =>
    computerReadinessTransitional(place.computerReadiness?.state),
  )
    ? Option.some(READINESS_REREAD)
    : Option.none<Duration.Duration>()
}

const sameSpaceActivity = Schema.toEquivalence(SpaceActivitySchema)

const firstRetryDelayMillis = 1_000
const longestRetryDelayMillis = 30_000

const firstReadAgain = Schedule.min([
  Schedule.exponential(Duration.millis(firstRetryDelayMillis)),
  Schedule.spaced(Duration.millis(longestRetryDelayMillis)),
])

const nextRetryDelay = (previous: number | undefined) =>
  previous === undefined
    ? firstRetryDelayMillis
    : Math.min(previous * 2, longestRetryDelayMillis)

const retryAfterFailedRead = (
  signals: Queue.Queue<SpaceThreadObserverSignal>,
  delayMillis: number,
) =>
  Queue.takeAll(signals).pipe(
    Effect.timeoutOption(Duration.millis(delayMillis)),
    Effect.map(Option.getOrElse(() => [])),
  )

type SentFileFailure =
  | { readonly kind: "unreachable"; readonly _tag?: never }
  | { readonly kind: "unreadable"; readonly _tag?: never }
  | {
      readonly kind: "refused"
      readonly _tag?: never
      readonly status: number
      readonly code: string
      readonly message: string
    }
const decodeUploadRefusal = Schema.decodeUnknownOption(GatewayRefusalBodySchema)

const SENT_FILE_MEDIA_TYPE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/
const sentFileMediaType = (mediaType: string) => {
  const bare = (mediaType.split(";", 1)[0] ?? "").trim().toLowerCase()
  return SENT_FILE_MEDIA_TYPE.test(bare) ? bare : "application/octet-stream"
}
const sentFileName = (name: string) =>
  name
    .replaceAll(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_")
    .trim()
    .slice(0, 160) || "file"
const sentFileOf = (attachment: SpaceThreadAttachment) =>
  Effect.gen(function* () {
    const source =
      attachment.preview?.src ??
      attachment.document?.src ??
      attachment.audio?.src ??
      attachment.video?.src
    if (source === undefined) return yield* Effect.fail(unavailable)
    const kept = attachedBlobOf(source)
    const blob = Option.isSome(kept)
      ? kept.value
      : yield* Effect.tryPromise({
          try: () => fetch(source).then((response) => response.blob()),
          catch: () => unavailable,
        })
    if (blob.size === 0) return yield* Effect.fail(unavailable)
    return {
      fileName: sentFileName(attachment.name),
      mediaType: sentFileMediaType(
        blob.type || attachment.document?.mediaType || "",
      ),
      blob,
    }
  })

const readCommandOf = (input: {
  readonly space: OuterName
  readonly composing: ReadonlyArray<TaskReplyTyping>
  readonly startups: ReadonlyArray<SpaceStartupChanged>
  readonly changes: ReadonlyArray<SpaceViewChange>
  readonly live: boolean
  readonly follows: boolean
  readonly children: "later" | undefined
  readonly tasks:
    | Partial<Record<SpaceThreadTaskGroupKey | "deferred", number>>
    | undefined
  readonly open: ReadonlyArray<string> | undefined
  readonly mention: string | undefined
}) => {
  const read: Types.Mutable<Extract<SpaceThreadCommand, { kind: "read" }>> = {
    kind: "read",
    space: input.space,
    composing: input.composing,
    startups: input.startups,
    changes: input.changes,
    live: input.live,
    follows: input.follows,
  }
  if (input.children !== undefined) read.children = input.children
  if (input.tasks !== undefined) read.tasks = input.tasks
  if (input.open !== undefined) read.open = input.open
  if (input.mention !== undefined) read.mention = input.mention
  return read
}

export const makeSpaceThreadLayer = (
  invoke: (command: SpaceThreadCommand) => Promise<SpaceThreadResult>,
  live: SpaceThreadLiveSource,
) => {
  const spaceSignalChanges = (
    space: string,
    matches: (signal: SpaceThreadLiveSignal) => boolean,
  ) =>
    Effect.gen(function* () {
      const signals = yield* Queue.unbounded<SpaceThreadLiveSignal>()
      const watch = yield* Effect.acquireRelease(
        Effect.sync(() =>
          live.open((signal) => {
            Queue.offerUnsafe(signals, signal)
          }),
        ),
        (opened) => Effect.sync(() => opened.close()),
      )
      watch.watch([space])
      let link: "unknown" | "up" | "down" = "unknown"
      const changedIn = (batch: ReadonlyArray<SpaceThreadLiveSignal>) => {
        let changed = false
        for (const signal of batch) {
          if (matches(signal)) changed = true
          if (signal.kind !== "connection") continue
          if (signal.connected && link === "down") changed = true
          link = signal.connected ? "up" : "down"
        }
        return changed && link !== "down"
      }
      return Effect.gen(function* () {
        let changed = false
        while (!changed) changed = changedIn(yield* Queue.takeAll(signals))
      })
    })
  const wantedTasks = new Map<
    string,
    Partial<Record<SpaceThreadTaskGroupKey | "deferred", number>>
  >()
  const wantedOpen = new Map<string, ReadonlyArray<string>>()
  const wantedMention = new Map<string, string>()
  const command = (input: SpaceThreadCommand) =>
    Effect.tryPromise(() => invoke(input)).pipe(
      Effect.flatMap((raw) =>
        typeof raw === "object" &&
        raw !== null &&
        validatedSpaceThreadResults.has(raw)
          ? Effect.succeed(raw)
          : Schema.decodeUnknownEffect(SpaceThreadResultSchema)(raw),
      ),
      Effect.mapError(() => unavailable),
      Effect.flatMap((result) =>
        result.kind === "failed"
          ? Effect.fail(result.failure)
          : Effect.succeed(result),
      ),
    )
  const read = (
    space: OuterName,
    composing: ReadonlyArray<TaskReplyTyping> = [],
    startups: ReadonlyArray<SpaceStartupChanged> = [],
    changes: ReadonlyArray<SpaceViewChange> = [],
    live = false,
    follows = false,
    children?: "later",
  ) =>
    command(
      readCommandOf({
        space,
        composing,
        startups,
        changes,
        live,
        follows,
        children,
        tasks: wantedTasks.get(space),
        open: wantedOpen.get(space),
        mention: wantedMention.get(space),
      }),
    ).pipe(
      Effect.flatMap((result) =>
        result.kind === "transcript" && result.transcript.space.slug === space
          ? Effect.succeed(result)
          : Effect.fail(unavailable),
      ),
    )
  const subtree = (space: OuterName) =>
    command({ kind: "subtree", space }).pipe(
      Effect.flatMap((result) =>
        result.kind === "subtree" && result.spaces.includes(space)
          ? Effect.succeed(result.spaces)
          : Effect.fail(unavailable),
      ),
    )
  return Layer.effect(
    OuterClientSpaceThread,
    Effect.gen(function* () {
      const observers = new Map<
        string,
        Set<Queue.Queue<SpaceThreadObserverSignal>>
      >()
      const documentObservers = new Map<
        string,
        Set<Queue.Queue<SpaceThreadLiveSignal>>
      >()
      const pluginViewObservers = new Map<
        string,
        Set<Queue.Queue<SpaceThreadLiveSignal>>
      >()
      const executionSettingsObservers = new Map<
        string,
        Set<{
          readonly models: "all" | undefined
          readonly show: (
            setup: typeof SpaceExecutionSetupSchema.Type,
          ) => Effect.Effect<void>
        }>
      >()
      const showExecutionSettings = (
        space: string,
        setup: typeof SpaceExecutionSetupSchema.Type,
      ) =>
        Effect.forEach(
          [...(executionSettingsObservers.get(space) ?? [])],
          (observer) => observer.show(setup),
          { discard: true },
        )
      const executionSettingsScope = (space: string) =>
        [...(executionSettingsObservers.get(space) ?? [])].some(
          (observer) => observer.models === "all",
        )
          ? { models: "all" as const }
          : {}
      const refreshLocally = (space: string, fromSend?: true) =>
        Effect.sync(() => {
          for (const signals of observers.get(space) ?? [])
            Queue.offerUnsafe(
              signals,
              fromSend ? { kind: "local", fromSend } : { kind: "local" },
            )
        })
      const observeSpace = (
        space: OuterName,
        signals: Queue.Queue<SpaceThreadObserverSignal>,
      ) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const registered = observers.get(space) ?? new Set()
            registered.add(signals)
            observers.set(space, registered)
          }),
          () =>
            Effect.sync(() => {
              const registered = observers.get(space)
              registered?.delete(signals)
              if (registered?.size === 0) observers.delete(space)
            }),
        )
      const calls = new Map<string, LiveSpaceThreadCall>()
      const startingCalls = new Map<string, StartingSpaceThreadCall>()
      const callFibers = yield* FiberMap.make<string>()
      const callOf = (space: string) =>
        calls.get(space)?.state ??
        (startingCalls.has(space) ? STARTING_CALL : undefined)
      const withCall = <A extends { readonly transcript: object }>(
        space: string,
        result: A,
      ) => ({
        ...result,
        transcript: { ...result.transcript, call: callOf(space) },
      })
      const sequence = yield* Ref.make(0)
      const sendsInOrderByTarget = new Map<string, Semaphore.Semaphore>()
      const sendPermitOf = (target: string) => {
        const held = sendsInOrderByTarget.get(target)
        if (held !== undefined) return held
        const created = Semaphore.makeUnsafe(1)
        sendsInOrderByTarget.set(target, created)
        return created
      }
      const requestId = Effect.gen(function* () {
        const sentAt = yield* Clock.currentTimeMillis
        const count = yield* Ref.updateAndGet(sequence, (value) => value + 1)
        const nonce = yield* Effect.all([Random.nextInt, Random.nextInt])
        return [
          "space-thread",
          sentAt.toString(36),
          nonce.map((part) => (part >>> 0).toString(36)).join(""),
          count.toString(36),
        ].join(":")
      })
      const callLine = (space: OuterName) => ({
        attempt: (taskId: string) =>
          command({ kind: "call_attempt", space, taskId }).pipe(
            Effect.flatMap((result) =>
              result.kind === "call_attempt"
                ? Effect.succeed(result)
                : Effect.fail(unavailable),
            ),
          ),
        answer: (media: {
          readonly taskId: string
          readonly attemptId: string
          readonly sdp: string
        }) =>
          command({ kind: "call_media", space, ...media }).pipe(
            Effect.flatMap((result) =>
              result.kind === "call_answer"
                ? Effect.succeed(result.sdp)
                : Effect.fail(unavailable),
            ),
          ),
        changes: (taskId: string) =>
          spaceSignalChanges(
            space,
            (signal) => signal.kind === "changed" && signal.taskId === taskId,
          ),
      })
      const updateCall = (
        space: OuterName,
        live: LiveSpaceThreadCall,
        next: (
          state: typeof SpaceThreadCallSchema.Type,
        ) => typeof SpaceThreadCallSchema.Type,
      ) =>
        Effect.gen(function* () {
          if (calls.get(space) !== live) return
          live.state = next(live.state)
          yield* refreshLocally(space)
        })
      const stopHungUpCall = (space: OuterName, live: LiveSpaceThreadCall) =>
        Effect.gen(function* () {
          const settled =
            live.answered &&
            (yield* hungUpCallSettles({
              taskId: live.taskId,
              line: callLine(space),
            }))
          if (!settled)
            yield* command({ kind: "call_stop", space, taskId: live.taskId })
        }).pipe(Effect.ignore)
      const placeCall = (space: OuterName, starting: StartingSpaceThreadCall) =>
        Effect.gen(function* () {
          if (!globalThis.isSecureContext)
            return yield* command({ kind: "call_secure_address", space }).pipe(
              Effect.map((result) =>
                result.kind === "call_secure_address"
                  ? result.origin
                  : undefined,
              ),
              Effect.orElseSucceed(() => undefined),
              Effect.flatMap((origin) =>
                Effect.fail(insecureCallRefusal(origin)),
              ),
            )
          const scope = yield* Scope.make()
          const closeDevice = Scope.close(scope, Exit.void)
          const callRequest = yield* requestId
          const stopWhenHungUp = (taskId: string) =>
            Deferred.await(starting.hungUp).pipe(
              Effect.andThen(
                Effect.uninterruptible(
                  command({ kind: "call_stop", space, taskId }).pipe(
                    Effect.ignore,
                  ),
                ),
              ),
              Effect.raceFirst(Deferred.await(starting.placed)),
              Effect.forkDetach({ startImmediately: true }),
            )
          const [opened, sent] = yield* Effect.all(
            [
              openSpaceThreadCallDevice(scope).pipe(
                Effect.mapError((failure) => ({
                  ...unavailable,
                  refusal: failure.message,
                })),
                Effect.exit,
              ),
              command({
                kind: "call_start",
                space,
                requestId: callRequest,
              }).pipe(
                Effect.flatMap((result) =>
                  result.kind === "call_started"
                    ? Effect.succeed(result.taskId)
                    : Effect.fail(unavailable),
                ),
                Effect.tap(stopWhenHungUp),
                Effect.exit,
              ),
            ],
            { concurrency: "unbounded" },
          )
          if (Exit.isFailure(opened)) {
            yield* closeDevice
            if (Exit.isSuccess(sent) && !starting.cancelled)
              yield* command({
                kind: "call_stop",
                space,
                taskId: sent.value,
              }).pipe(Effect.ignore)
            return yield* Effect.failCause(opened.cause)
          }
          if (Exit.isFailure(sent)) {
            yield* closeDevice
            return yield* Effect.failCause(sent.cause)
          }
          const device = opened.value
          const started = sent.value
          if (starting.cancelled) return yield* closeDevice
          const live: LiveSpaceThreadCall = {
            state: { status: "calling", muted: false },
            answered: false,
            taskId: started,
            device,
          }
          calls.set(space, live)
          yield* showSpaceThreadCallLevels(space, device).pipe(
            Scope.provide(scope),
          )
          yield* FiberMap.run(
            callFibers,
            space,
            runSpaceThreadCall({
              taskId: started,
              device,
              line: callLine(space),
              onAnswered: Effect.sync(() => {
                live.answered = true
              }),
              onConnected: Effect.gen(function* () {
                if (calls.get(space) !== live) return
                if (live.state.status === "connected") return
                const connectedAt = yield* Clock.currentTimeMillis
                yield* updateCall(space, live, (state) => ({
                  ...state,
                  status: "connected",
                  connectedAt,
                }))
                yield* playSpaceThreadCallPickupSound
              }),
            }).pipe(
              Effect.tapError((error) =>
                Effect.logWarning("The call ended early.", error),
              ),
              Effect.ensuring(
                Effect.gen(function* () {
                  yield* closeDevice
                  if (calls.get(space) !== live) return
                  calls.delete(space)
                  yield* refreshLocally(space)
                }),
              ),
            ),
          )
          return yield* refreshLocally(space)
        })
      const startCall = (space: OuterName) =>
        Effect.gen(function* () {
          if (calls.has(space) || startingCalls.has(space)) return
          const starting: StartingSpaceThreadCall = {
            cancelled: false,
            hungUp: Deferred.makeUnsafe<void>(),
            placed: Deferred.makeUnsafe<void>(),
          }
          startingCalls.set(space, starting)
          yield* refreshLocally(space)
          yield* placeCall(space, starting).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                Deferred.doneUnsafe(starting.placed, Effect.void)
                if (startingCalls.get(space) === starting)
                  startingCalls.delete(space)
                yield* refreshLocally(space)
              }),
            ),
            Effect.forkDetach({ startImmediately: true }),
            Effect.flatMap(Fiber.join),
          )
        })
      const hangUp = (space: OuterName, live: LiveSpaceThreadCall) =>
        Effect.gen(function* () {
          calls.delete(space)
          yield* refreshLocally(space)
          const running = yield* FiberMap.get(callFibers, space)
          yield* Effect.forkDetach(
            Effect.gen(function* () {
              if (Option.isSome(running)) yield* Fiber.interrupt(running.value)
              yield* stopHungUpCall(space, live)
            }),
          )
        })
      const cancelStart = (space: OuterName) =>
        Effect.gen(function* () {
          const starting = startingCalls.get(space)
          if (starting === undefined) return
          starting.cancelled = true
          Deferred.doneUnsafe(starting.hungUp, Effect.void)
          startingCalls.delete(space)
          yield* refreshLocally(space)
        })
      return OuterClientSpaceThread.of({
        call: ({ space, operation }) =>
          Effect.gen(function* () {
            if (operation === "start") return yield* startCall(space)
            const live = calls.get(space)
            if (operation === "hang-up")
              return live === undefined
                ? yield* cancelStart(space)
                : yield* hangUp(space, live)
            if (live === undefined) return yield* Effect.fail(unavailable)
            if (operation === "toggle-mute")
              return yield* updateCall(space, live, (state) => {
                live.device.microphone.enabled = state.muted
                return { ...state, muted: !state.muted }
              })
            return yield* updateCall(space, live, (state) => {
              const speaker = !(state.speaker ?? true)
              live.device.speaker.muted = !speaker
              return { ...state, speaker }
            })
          }),
        react: (input) =>
          Effect.gen(function* () {
            const result = yield* command({
              kind: "react",
              ...input,
              requestId: yield* requestId,
            })
            if (result.kind !== "reacted")
              return yield* Effect.fail(unavailable)
            yield* refreshLocally(input.space)
            return result.reactions
          }),
        readExecutionSettings: (input) =>
          command({ kind: "read_execution_settings", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "setup"
                ? Effect.succeed(result.setup)
                : Effect.fail(unavailable),
            ),
          ),
        refreshExecutionSettings: (input) =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((after) =>
              command({
                kind: "read_execution_settings",
                ...executionSettingsScope(input.space),
                ...input,
                after,
              }),
            ),
            Effect.flatMap((result) =>
              result.kind === "setup"
                ? Effect.succeed(result.setup)
                : Effect.fail(unavailable),
            ),
            Effect.tap((setup) => showExecutionSettings(input.space, setup)),
          ),
        submitPlaceAdministratorPassword: (input) =>
          command({
            kind: "place_administrator_password",
            ...input,
            ...executionSettingsScope(input.space),
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "setup"
                ? Effect.succeed(result.setup)
                : Effect.fail(unavailable),
            ),
            Effect.tap((setup) => showExecutionSettings(input.space, setup)),
            Effect.tap(() => refreshLocally(input.space)),
          ),
        executionSettings: (input) =>
          command({
            kind: "execution_settings",
            ...input,
            ...executionSettingsScope(input.space),
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "setup"
                ? Effect.succeed(result.setup)
                : Effect.fail(unavailable),
            ),
            Effect.tap((setup) => showExecutionSettings(input.space, setup)),
            Effect.tap(() => refreshLocally(input.space)),
          ),
        observeExecutionSettings: ({ space, models, connections, publish }) =>
          Effect.gen(function* () {
            const encode = Schema.encodeSync(SpaceExecutionSetupSchema)
            const readCurrent = (after?: number) => {
              const read: Types.Mutable<
                Extract<SpaceThreadCommand, { kind: "read_execution_settings" }>
              > = { kind: "read_execution_settings", space }
              if (after !== undefined) read.after = after
              if (models !== undefined) read.models = models
              if (connections !== undefined) read.connections = connections
              return command(read).pipe(
                Effect.flatMap((result) =>
                  result.kind === "setup"
                    ? Effect.succeed(result.setup)
                    : Effect.fail(unavailable),
                ),
              )
            }
            const signals = yield* Queue.unbounded<SpaceThreadLiveSignal>()
            const watch = yield* Effect.acquireRelease(
              Effect.sync(() =>
                live.open((signal) => {
                  Queue.offerUnsafe(signals, signal)
                }),
              ),
              (opened) => Effect.sync(() => opened.close()),
            )
            watch.watch([space])
            const initial = yield* readCurrent()
            let rereadEvery = placeRereadEvery(initial)
            yield* publish.initial(encode(initial))
            yield* publish.drain
            const shown = (setup: typeof SpaceExecutionSetupSchema.Type) =>
              Effect.suspend(() => {
                rereadEvery = placeRereadEvery(setup)
                return publish.live(encode(setup))
              })
            const show = (setup: typeof SpaceExecutionSetupSchema.Type) =>
              models === "all" && setup.modelScope !== "all"
                ? Clock.currentTimeMillis.pipe(
                    Effect.flatMap(readCurrent),
                    Effect.flatMap(shown),
                    Effect.catch(() => Effect.void),
                  )
                : shown(setup)
            const observer = { models, show }
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                const registered =
                  executionSettingsObservers.get(space) ?? new Set()
                registered.add(observer)
                executionSettingsObservers.set(space, registered)
              }),
              () =>
                Effect.sync(() => {
                  const registered = executionSettingsObservers.get(space)
                  registered?.delete(observer)
                  if (registered?.size === 0)
                    executionSettingsObservers.delete(space)
                }),
            )
            let link: "unknown" | "up" | "down" = "unknown"
            const offersChanged = (
              batch: ReadonlyArray<SpaceThreadLiveSignal>,
            ) => {
              let changed = false
              for (const signal of batch) {
                if (signal.kind === "places" || signal.kind === "settings")
                  changed = true
                if (signal.kind !== "connection") continue
                if (signal.connected && link === "down") changed = true
                link = signal.connected ? "up" : "down"
              }
              return changed
            }
            return yield* Effect.forever(
              Effect.gen(function* () {
                const batch = Option.isSome(rereadEvery)
                  ? yield* Queue.takeAll(signals).pipe(
                      Effect.timeoutOption(rereadEvery.value),
                    )
                  : Option.some(yield* Queue.takeAll(signals))
                let signalledAt = yield* Clock.currentTimeMillis
                if (Option.isSome(batch)) {
                  if (!offersChanged(batch.value)) return
                  yield* Effect.sleep(SPACE_ACTIVITY_SETTLE)
                  if (offersChanged(yield* Queue.clear(signals)))
                    signalledAt = yield* Clock.currentTimeMillis
                }
                if (link === "down") return
                yield* readCurrent(signalledAt).pipe(
                  Effect.flatMap(show),
                  Effect.catch(() => Effect.void),
                )
              }),
            )
          }),
        observeSpaceActivity: ({ publish }) =>
          Effect.gen(function* () {
            const readActivityOf = (
              since: Extract<
                SpaceThreadCommand,
                { kind: "space_activity" }
              >["since"],
            ) =>
              command(
                since === undefined
                  ? { kind: "space_activity" }
                  : { kind: "space_activity", since },
              ).pipe(
                Effect.flatMap((result) =>
                  result.kind === "space_activity"
                    ? Effect.succeed(result)
                    : Effect.fail(unavailable),
                ),
              )
            const readActivity = readActivityOf(undefined)
            const statuses = new Map<string, string>()
            const signals = yield* Queue.unbounded<SpaceThreadObserverSignal>()
            const watch = yield* Effect.acquireRelease(
              Effect.sync(() =>
                live.open((signal) => {
                  Queue.offerUnsafe(signals, signal)
                }),
              ),
              (opened) => Effect.sync(() => opened.close()),
            )
            const first = yield* readActivity.pipe(Effect.option)
            let shown = Option.match(first, {
              onNone: (): SpaceActivity => ({ running: [], lastMessages: [] }),
              onSome: (read) => read.activity,
            })
            if (Option.isSome(first)) watch.watch(first.value.watched)
            let retryDelay = Option.isSome(first)
              ? undefined
              : nextRetryDelay(undefined)
            yield* publish.initial(shown)
            yield* publish.drain
            let link: "unknown" | "up" | "down" = "unknown"
            let lastReadAt = Number.NEGATIVE_INFINITY
            return yield* Effect.forever(
              Effect.gen(function* () {
                const taken =
                  retryDelay === undefined
                    ? yield* Queue.takeAll(signals)
                    : yield* retryAfterFailedRead(signals, retryDelay)
                const changes = { whole: retryDelay !== undefined, any: false }
                const noteLink = (
                  batch: ReadonlyArray<SpaceThreadObserverSignal>,
                ) => {
                  for (const signal of batch) {
                    if (signal.kind === "changed" || signal.kind === "view")
                      changes.any = true
                    if (signal.kind === "catalog") changes.whole = true
                    if (signal.kind !== "connection") continue
                    if (signal.connected && link === "down")
                      changes.whole = true
                    link = signal.connected ? "up" : "down"
                  }
                  return link === "down"
                }
                if (noteLink(taken) || (!changes.whole && !changes.any)) return
                const spacing =
                  lastReadAt +
                  Duration.toMillis(SPACE_ACTIVITY_SETTLE) -
                  (yield* Clock.currentTimeMillis)
                const settled =
                  spacing > 0
                    ? yield* Effect.sleep(Duration.millis(spacing)).pipe(
                        Effect.andThen(Queue.clear(signals)),
                      )
                    : []
                if (noteLink(settled)) return
                const batch = [...taken, ...settled]
                const recorded = new Set<string>()
                const conversations = new Set<string>()
                const running = new Set<string>()
                const messages = new Set<string>()
                for (const signal of batch) {
                  if (signal.kind !== "view") continue
                  const change = signal.change
                  recorded.add(change.spaceId)
                  for (const record of change.tasks) {
                    recorded.add(record.spaceRef.spaceId)
                    if (statuses.get(record.taskId) !== record.status)
                      running.add(record.spaceRef.spaceId)
                    statuses.delete(record.taskId)
                    statuses.set(record.taskId, record.status)
                    const oldest = statuses.keys().next()
                    if (statuses.size > knownReadLimit && oldest.done !== true)
                      statuses.delete(oldest.value)
                  }
                  for (const delta of change.transcripts) {
                    if (delta.transcript.rootId !== delta.transcript.taskId)
                      continue
                    conversations.add(change.spaceId)
                    if (
                      delta.transcript.items.some(
                        (item) => item.kind === "message",
                      )
                    )
                      messages.add(change.spaceId)
                  }
                }
                for (const signal of batch) {
                  if (signal.kind !== "changed") continue
                  if (signal.spaceId === undefined) {
                    changes.whole = true
                    continue
                  }
                  if (!conversations.has(signal.spaceId))
                    messages.add(signal.spaceId)
                  if (
                    signal.entryTaskId === undefined &&
                    !recorded.has(signal.spaceId)
                  )
                    running.add(signal.spaceId)
                }
                if (!changes.whole && running.size === 0 && messages.size === 0)
                  return
                lastReadAt = yield* Clock.currentTimeMillis
                const read = yield* (
                  changes.whole
                    ? readActivity
                    : readActivityOf({
                        activity: shown,
                        running: [...running],
                        messages: [...messages],
                      })
                ).pipe(Effect.option)
                if (Option.isNone(read)) {
                  retryDelay = nextRetryDelay(retryDelay)
                  return
                }
                retryDelay = undefined
                watch.watch(read.value.watched)
                if (sameSpaceActivity(read.value.activity, shown)) return
                shown = read.value.activity
                yield* publish.live(shown)
              }),
            )
          }),
        observeDocuments: ({ space, publish }) =>
          Effect.gen(function* () {
            const readCurrent = command({ kind: "documents", space }).pipe(
              Effect.flatMap((result) =>
                result.kind === "documents"
                  ? Effect.succeed(result.documents)
                  : Effect.fail(unavailable),
              ),
            )
            const signals = yield* Queue.unbounded<SpaceThreadLiveSignal>()
            const watch = yield* Effect.acquireRelease(
              Effect.sync(() =>
                live.open((signal) => {
                  Queue.offerUnsafe(signals, signal)
                }),
              ),
              (opened) => Effect.sync(() => opened.close()),
            )
            watch.watch([space])
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                const registered = documentObservers.get(space) ?? new Set()
                registered.add(signals)
                documentObservers.set(space, registered)
              }),
              () =>
                Effect.sync(() => {
                  const registered = documentObservers.get(space)
                  registered?.delete(signals)
                  if (registered?.size === 0) documentObservers.delete(space)
                }),
            )
            const initial = yield* readCurrent
            yield* publish.initial(initial)
            yield* publish.drain
            let missingTask =
              initial.enabled && (initial.taskId ?? null) === null
            let link: "unknown" | "up" | "down" = "unknown"
            return yield* Effect.forever(
              Effect.gen(function* () {
                const batch = yield* Queue.takeAll(signals)
                let changed = false
                for (const signal of batch) {
                  if (
                    signal.kind === "documents" ||
                    (missingTask &&
                      (signal.kind === "view" || signal.kind === "changed"))
                  )
                    changed = true
                  if (signal.kind !== "connection") continue
                  if (signal.connected && link === "down") changed = true
                  link = signal.connected ? "up" : "down"
                }
                if (!changed || link === "down") return
                yield* readCurrent.pipe(
                  Effect.flatMap((documents) => {
                    missingTask =
                      documents.enabled && (documents.taskId ?? null) === null
                    return publish.live(documents)
                  }),
                  Effect.catch(() => Effect.void),
                )
              }),
            )
          }),
        observePluginViews: ({ space, publish }) =>
          Effect.gen(function* () {
            const readCurrent = command({ kind: "plugin_views", space }).pipe(
              Effect.flatMap((result) =>
                result.kind === "plugin_views"
                  ? Effect.succeed(result.views)
                  : Effect.fail(unavailable),
              ),
            )
            const signals = yield* Queue.unbounded<SpaceThreadLiveSignal>()
            const watch = yield* Effect.acquireRelease(
              Effect.sync(() =>
                live.open((signal) => {
                  Queue.offerUnsafe(signals, signal)
                }),
              ),
              (opened) => Effect.sync(() => opened.close()),
            )
            watch.watch([space])
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                const registered = pluginViewObservers.get(space) ?? new Set()
                registered.add(signals)
                pluginViewObservers.set(space, registered)
              }),
              () =>
                Effect.sync(() => {
                  const registered = pluginViewObservers.get(space)
                  registered?.delete(signals)
                  if (registered?.size === 0) pluginViewObservers.delete(space)
                }),
            )
            const referencedBy = (views: typeof initial) =>
              new Set(
                views.views.flatMap((view) => taskReferenceIds(view.document)),
              )
            const budgetBound = (views: typeof initial) =>
              new Set(
                views.views.flatMap((view) => taskBudgetIds(view.document)),
              )
            const initial = yield* readCurrent
            yield* publish.initial(initial)
            yield* publish.drain
            let referenced = referencedBy(initial)
            let bound = budgetBound(initial)
            let link: "unknown" | "up" | "down" = "unknown"
            return yield* Effect.forever(
              Effect.gen(function* () {
                const batch = yield* Queue.takeAll(signals)
                let changed = false
                let spending = false
                for (const signal of batch) {
                  if (
                    signal.kind === "plugin-views" ||
                    signal.kind === "documents" ||
                    (signal.kind === "changed" &&
                      signal.taskId !== undefined &&
                      referenced.has(signal.taskId))
                  )
                    changed = true
                  if (
                    signal.kind === "changed" &&
                    signal.entryTaskId !== undefined &&
                    bound.has(signal.entryTaskId)
                  )
                    spending = true
                  if (signal.kind !== "connection") continue
                  if (signal.connected && link === "down") changed = true
                  link = signal.connected ? "up" : "down"
                }
                if ((!changed && !spending) || link === "down") return
                const reread = readCurrent.pipe(
                  Effect.flatMap((views) => {
                    referenced = referencedBy(views)
                    bound = budgetBound(views)
                    return publish.live(views)
                  }),
                  Effect.catch(() => Effect.void),
                )
                yield* reread
                if (spending)
                  yield* Effect.sleep(BUDGET_SETTLE).pipe(
                    Effect.andThen(reread),
                  )
              }),
            )
          }),
        observePluginViewPage: ({ space, pluginId, pageId, publish }) =>
          Effect.gen(function* () {
            const readCurrent = command({
              kind: "plugin_view_page",
              space,
              pluginId,
              pageId,
            }).pipe(
              Effect.flatMap((result) =>
                result.kind === "plugin_view_page"
                  ? Effect.succeed(result.page)
                  : Effect.fail(unavailable),
              ),
            )
            const signals = yield* Queue.unbounded<SpaceThreadLiveSignal>()
            const watch = yield* Effect.acquireRelease(
              Effect.sync(() =>
                live.open((signal) => {
                  Queue.offerUnsafe(signals, signal)
                }),
              ),
              (opened) => Effect.sync(() => opened.close()),
            )
            watch.watch([space])
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                const registered = pluginViewObservers.get(space) ?? new Set()
                registered.add(signals)
                pluginViewObservers.set(space, registered)
              }),
              () =>
                Effect.sync(() => {
                  const registered = pluginViewObservers.get(space)
                  registered?.delete(signals)
                  if (registered?.size === 0) pluginViewObservers.delete(space)
                }),
            )
            const referencedBy = (page: typeof initial) =>
              new Set(
                page.state === "shown" ? taskReferenceIds(page.document) : [],
              )
            const budgetBound = (page: typeof initial) =>
              new Set(
                page.state === "shown" ? taskBudgetIds(page.document) : [],
              )
            const initial = yield* readCurrent
            yield* publish.initial(initial)
            yield* publish.drain
            let referenced = referencedBy(initial)
            let bound = budgetBound(initial)
            let link: "unknown" | "up" | "down" = "unknown"
            return yield* Effect.forever(
              Effect.gen(function* () {
                const batch = yield* Queue.takeAll(signals)
                let changed = false
                let spending = false
                for (const signal of batch) {
                  if (
                    signal.kind === "plugin-views" ||
                    (signal.kind === "changed" &&
                      signal.taskId !== undefined &&
                      referenced.has(signal.taskId))
                  )
                    changed = true
                  if (
                    signal.kind === "changed" &&
                    signal.entryTaskId !== undefined &&
                    bound.has(signal.entryTaskId)
                  )
                    spending = true
                  if (signal.kind !== "connection") continue
                  if (signal.connected && link === "down") changed = true
                  link = signal.connected ? "up" : "down"
                }
                if ((!changed && !spending) || link === "down") return
                const reread = readCurrent.pipe(
                  Effect.flatMap((page) => {
                    referenced = referencedBy(page)
                    bound = budgetBound(page)
                    return publish.live(page)
                  }),
                  Effect.catch(() => Effect.void),
                )
                yield* reread
                if (spending)
                  yield* Effect.sleep(BUDGET_SETTLE).pipe(
                    Effect.andThen(reread),
                  )
              }),
            )
          }),
        spaceChanges: ({ space }) =>
          spaceSignalChanges(
            space,
            (signal) =>
              signal.kind === "view" ||
              signal.kind === "catalog" ||
              signal.kind === "changed",
          ),
        routines: ({ space }) =>
          command({ kind: "routines", space }).pipe(
            Effect.flatMap((result) =>
              result.kind === "routines"
                ? Effect.succeed(result.routines)
                : Effect.fail(unavailable),
            ),
          ),
        routineThread: ({ space, taskId }) =>
          command({ kind: "routine_thread", space, taskId }).pipe(
            Effect.flatMap((result) =>
              result.kind === "routine_thread"
                ? Effect.succeed(result.root)
                : Effect.fail(unavailable),
            ),
          ),
        threadOpened: ({ taskId }) =>
          Effect.sync(() => live.threadOpened?.(taskId)),
        openTasks: ({ space, taskIds }) =>
          Effect.sync(() => {
            const held = wantedOpen.get(space) ?? []
            const next = [...new Set([...taskIds, ...held])].slice(
              0,
              SPACE_THREAD_OPEN_MOST,
            )
            if (next.join("\n") === held.join("\n")) return
            wantedOpen.set(space, next)
            for (const signals of observers.get(space) ?? [])
              Queue.offerUnsafe(signals, { kind: "local" })
          }),
        mentionTasks: ({ space, query }) =>
          Effect.sync(() => {
            if (wantedMention.get(space) === query) return
            if (query === undefined) wantedMention.delete(space)
            else wantedMention.set(space, query)
            for (const signals of observers.get(space) ?? [])
              Queue.offerUnsafe(signals, { kind: "local" })
          }),
        moreTasks: ({ space, group, shown }) =>
          Effect.sync(() => {
            const wanted = wantedTasks.get(space) ?? {}
            const next = shown + SPACE_THREAD_TASK_PAGE
            if ((wanted[group] ?? 0) >= next) return
            wantedTasks.set(space, { ...wanted, [group]: next })
            for (const signals of observers.get(space) ?? [])
              Queue.offerUnsafe(signals, { kind: "local" })
          }),
        messageFile: ({ taskId, sha256 }) =>
          command({ kind: "message_file", taskId, sha256 }).pipe(
            Effect.flatMap((result) =>
              result.kind === "message_file"
                ? Effect.succeed(result.file)
                : Effect.fail(unavailable),
            ),
          ),
        messageDiff: ({ taskId, sha256 }) =>
          command({ kind: "message_diff", taskId, sha256 }).pipe(
            Effect.flatMap((result) =>
              result.kind === "message_diff"
                ? Effect.succeed(result.files)
                : Effect.fail(unavailable),
            ),
          ),
        messageDiffPart: ({ taskId, sha256, index }) =>
          command({ kind: "message_diff_part", taskId, sha256, index }).pipe(
            Effect.flatMap((result) =>
              result.kind === "message_diff_part"
                ? Effect.succeed(result.text)
                : Effect.fail(unavailable),
            ),
          ),
        detachFolder: ({ space, folderId }) =>
          command({ kind: "detach_folder", space, folderId }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folders"
                ? Effect.succeed(result.folders)
                : Effect.fail(unavailable),
            ),
          ),
        apps: ({ space }) =>
          command({ kind: "apps", space }).pipe(
            Effect.flatMap((result) =>
              result.kind === "apps"
                ? Effect.succeed(result.apps)
                : Effect.fail(unavailable),
            ),
          ),
        setAppEnabled: ({ space, pluginId, enabled, accounts }) =>
          command({
            kind: "set_app_enabled",
            space,
            pluginId,
            enabled,
            ...(accounts === undefined ? {} : { accounts }),
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "apps"
                ? Effect.succeed(result.apps)
                : Effect.fail(unavailable),
            ),
            Effect.tap(() =>
              Effect.sync(() => {
                for (const signals of documentObservers.get(space) ?? [])
                  Queue.offerUnsafe(signals, { kind: "documents" })
                for (const signals of pluginViewObservers.get(space) ?? [])
                  Queue.offerUnsafe(signals, { kind: "plugin-views" })
              }),
            ),
          ),
        folders: ({ space }) =>
          command({ kind: "folders", space }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folders"
                ? Effect.succeed(result.folders)
                : Effect.fail(unavailable),
            ),
          ),
        vmSetupChanges: ({ space }) =>
          spaceSignalChanges(
            space,
            (signal) => signal.kind === "vm-setup" || signal.kind === "places",
          ),
        pluginsChanges: ({ space }) =>
          spaceSignalChanges(
            space,
            (signal) =>
              signal.kind === "places" ||
              signal.kind === "documents" ||
              signal.kind === "catalog" ||
              (signal.kind === "view" && signal.change.catalog),
          ),
        foldersChanges: ({ space }) =>
          spaceSignalChanges(space, (signal) => signal.kind === "folders"),
        placesChanges: ({ space }) =>
          spaceSignalChanges(space, (signal) => signal.kind === "places"),
        servedPort: (port) =>
          command({ kind: "served_port", port }).pipe(
            Effect.flatMap((result) =>
              result.kind === "served_port"
                ? Effect.succeed(result.view)
                : Effect.fail(unavailable),
            ),
          ),
        joinedPlaces: ({ space }) =>
          command({ kind: "joined_places", space }).pipe(
            Effect.flatMap(joinedPlacesOf),
          ),
        makePlaceToken: ({ space, token }) =>
          command({ kind: "make_place_token", space, token }).pipe(
            Effect.flatMap((result) =>
              result.kind === "place_token_made"
                ? Effect.succeed(result.made)
                : Effect.fail(unavailable),
            ),
          ),
        revokePlaceToken: ({ space, tokenId }) =>
          command({ kind: "revoke_place_token", space, tokenId }).pipe(
            Effect.flatMap(joinedPlacesOf),
          ),
        releaseJoinedPlace: ({ space, placeId }) =>
          command({ kind: "release_joined_place", space, placeId }).pipe(
            Effect.flatMap(joinedPlacesOf),
          ),
        sharingOverview: ({ space }) =>
          command({ kind: "sharing_overview", space }).pipe(
            Effect.flatMap((result) =>
              result.kind === "sharing_overview"
                ? Effect.succeed(result.overview)
                : Effect.fail(unavailable),
            ),
          ),
        createSpaceInvite: ({ space, invite }) =>
          command({ kind: "create_space_invite", space, invite }).pipe(
            Effect.flatMap((result) =>
              result.kind === "space_invite_created"
                ? Effect.succeed(result.created)
                : Effect.fail(unavailable),
            ),
          ),
        revokeSpaceInvite: ({ space, inviteId }) =>
          command({ kind: "revoke_space_invite", space, inviteId }).pipe(
            Effect.flatMap((result) =>
              result.kind === "sharing_overview"
                ? Effect.succeed(result.overview)
                : Effect.fail(unavailable),
            ),
          ),
        updateSpaceMember: ({ space, memberId, patch }) =>
          command({ kind: "update_space_member", space, memberId, patch }).pipe(
            Effect.flatMap((result) =>
              result.kind === "space_member_updated"
                ? Effect.succeed(result.member)
                : Effect.fail(unavailable),
            ),
          ),
        joinSharedSpace: ({ join }) =>
          command({ kind: "join_shared_space", join }).pipe(
            Effect.flatMap((result) =>
              result.kind === "shared_space_joined"
                ? Effect.succeed(result.space)
                : Effect.fail(unavailable),
            ),
          ),
        leaveSharedSpace: ({ spaceId }) =>
          command({ kind: "leave_shared_space", spaceId }).pipe(
            Effect.flatMap((result) =>
              result.kind === "shared_space_left"
                ? Effect.succeed({ spaceId: result.spaceId, left: result.left })
                : Effect.fail(unavailable),
            ),
          ),
        sharedSpaceAccounts: ({ spaceId }) =>
          command({ kind: "shared_space_accounts", spaceId }).pipe(
            Effect.flatMap((result) =>
              result.kind === "shared_space_accounts"
                ? Effect.succeed(result.accounts)
                : Effect.fail(unavailable),
            ),
          ),
        placeRunning: (input) =>
          command({ kind: "place_running", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "place_running"
                ? Effect.succeed(result.running)
                : Effect.fail(unavailable),
            ),
          ),
        vmSetupStatus: ({ space, placeId, computer }) =>
          command({
            kind: "vm_setup_status",
            space,
            placeId,
            ...(computer === undefined ? {} : { computer }),
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "vm_setup_status"
                ? Effect.succeed(result.status)
                : Effect.fail(unavailable),
            ),
          ),
        observe: ({ space, publish }) =>
          Effect.gen(function* () {
            const composing = new Map<string, TaskReplyTyping>()
            const startups = new Map<string, SpaceStartupChanged>()
            let changes: Array<SpaceViewChange> = []
            let opened = false
            const readCurrent = (children?: "later") =>
              Effect.suspend(() => {
                const taken = changes
                changes = []
                const following = opened && watch.live()
                opened = true
                return read(
                  space,
                  [...composing.values()],
                  [...startups.values()],
                  taken,
                  following,
                  watch.live(),
                  children,
                ).pipe(
                  Effect.tap((result) =>
                    Effect.sync(() => {
                      if (watch.live())
                        watch.follow(space, result.follow, result.followReset)
                    }),
                  ),
                  Effect.onError(() =>
                    Effect.sync(() => {
                      changes = [...taken, ...changes]
                    }),
                  ),
                  Effect.map((result) => withCall(space, result)),
                )
              })
            const signals = yield* Queue.unbounded<SpaceThreadObserverSignal>()
            yield* observeSpace(space, signals)
            const watch = yield* Effect.acquireRelease(
              Effect.sync(() =>
                live.open((signal) => {
                  Queue.offerUnsafe(signals, signal)
                }),
              ),
              (opened) => Effect.sync(() => opened.close()),
            )
            watch.watch([space])
            const subscribeThenRead = (children?: "later") =>
              Effect.gen(function* () {
                watch.watch(yield* subtree(space))
                const result = yield* readCurrent(children)
                watch.watch(result.spaces)
                return result
              })
            const first = yield* Effect.suspend(() => {
              opened = false
              return subscribeThenRead("later")
            }).pipe(
              Effect.retry({
                schedule: firstReadAgain,
                while: (failure) => failure.reason !== "space-not-found",
              }),
            )
            let shown: ReadonlySet<string> = new Set(first.spaceIds)
            let typingScope = first.typingScope
            let entryTasks: ReadonlySet<string> = new Set(first.entryTaskIds)
            const spaceId = first.spaceIds[0]
            let current = first.transcript
            yield* publish.initial(first.transcript)
            yield* publish.drain
            if (first.childrenLater === true)
              Queue.offerUnsafe(signals, { kind: "local" })
            let link: "unknown" | "connecting" | "up" | "down" = "unknown"
            let owesReplay = false
            let announcedReconnecting = false
            let retryDelay: number | undefined
            let lastReadAt = Number.NEGATIVE_INFINITY
            const reconnecting = Effect.gen(function* () {
              owesReplay = true
              if (announcedReconnecting) return
              announcedReconnecting = true
              yield* publish.reconnecting
            })
            return yield* Effect.forever(
              Effect.gen(function* () {
                const failedRead =
                  retryDelay !== undefined && link !== "down"
                    ? retryDelay
                    : undefined
                const taken =
                  failedRead === undefined
                    ? yield* Queue.takeAll(signals)
                    : yield* retryAfterFailedRead(signals, failedRead)
                const spacing =
                  lastReadAt +
                  Duration.toMillis(SPACE_READ_SPACING) -
                  (yield* Clock.currentTimeMillis)
                const pushedOnly =
                  watch.live() &&
                  taken.every(
                    (signal) =>
                      signal.kind === "view" ||
                      signal.kind === "changed" ||
                      signal.kind === "typing" ||
                      signal.kind === "startup",
                  )
                const batch =
                  failedRead === undefined &&
                  spacing > 0 &&
                  !pushedOnly &&
                  !taken.some((signal) => signal.kind === "local")
                    ? [
                        ...taken,
                        ...(yield* Effect.sleep(Duration.millis(spacing)).pipe(
                          Effect.andThen(Queue.clear(signals)),
                        )),
                      ]
                    : taken
                let changed = failedRead !== undefined && batch.length === 0
                let dropped = false
                let local = false
                let presence = false
                const following = watch.live()
                for (const signal of batch) {
                  if (signal.kind === "view") {
                    if (signal.change.spaceSlug !== space) continue
                    changes.push(signal.change)
                    changed = true
                    continue
                  }
                  if (signal.kind === "changed" && following) continue
                  const signalSpace =
                    signal.kind === "startup"
                      ? signal.startup.spaceId
                      : signal.kind === "changed" || signal.kind === "typing"
                        ? signal.spaceId
                        : undefined
                  if (signalSpace !== undefined && !shown.has(signalSpace))
                    continue
                  if (
                    signal.kind === "changed" &&
                    signal.entryTaskId !== undefined &&
                    !entryTasks.has(signal.entryTaskId)
                  )
                    continue
                  if (signal.kind === "local") {
                    if (signal.fromSend === true && following) continue
                    local = true
                  }
                  if (signal.kind === "typing") {
                    const key = replyTypingKey(signal)
                    if (signal.active) composing.set(key, signal)
                    else composing.delete(key)
                  }
                  if (signal.kind === "startup")
                    startups.set(signal.startup.spaceId, signal.startup)
                  if (signal.kind === "connection") {
                    composing.clear()
                    if (!signal.connected) startups.clear()
                  }
                  if (signal.kind === "typing" || signal.kind === "startup")
                    presence = true
                  else if (signal.kind !== "connection") changed = true
                  else if (link === "unknown")
                    link = signal.connected ? "up" : "connecting"
                  else if (signal.connected) {
                    if (link === "connecting") changed = true
                    link = "up"
                  } else if (link === "up") {
                    link = "down"
                    dropped = true
                  }
                }
                const call = callOf(space)
                if (local && call !== current.call) {
                  current = { ...current, call }
                  yield* publish.live(current)
                }
                if (dropped) {
                  if (current.typing?.length || current.startup !== undefined) {
                    current = {
                      ...current,
                      typing: [],
                      startup: undefined,
                    }
                    yield* publish.live(current)
                  }
                  yield* reconnecting
                }
                if (link === "down") return
                if (!owesReplay && !changed) {
                  if (!presence) return
                  const typing = projectSpaceThreadTyping(typingScope, [
                    ...composing.values(),
                  ])
                  const changed = [...startups.values()].find(
                    (entry) => entry.spaceId === spaceId,
                  )
                  const startup =
                    changed === undefined
                      ? undefined
                      : spaceStartupStatus(changed)
                  if (
                    JSON.stringify(startup) ===
                      JSON.stringify(current.startup) &&
                    typing.map((entry) => entry.id).join("\n") ===
                      (current.typing ?? []).map((entry) => entry.id).join("\n")
                  )
                    return
                  current = { ...current, typing, startup }
                  yield* publish.live(current)
                  return
                }
                const replaying = owesReplay
                lastReadAt = yield* Clock.currentTimeMillis
                yield* (replaying ? subscribeThenRead() : readCurrent()).pipe(
                  Effect.matchEffect({
                    onFailure: (failure) =>
                      failure.reason === "space-not-found"
                        ? Effect.fail(failure)
                        : Effect.gen(function* () {
                            retryDelay = nextRetryDelay(retryDelay)
                            yield* reconnecting
                          }),
                    onSuccess: (result) =>
                      Effect.gen(function* () {
                        current = result.transcript
                        shown = new Set(result.spaceIds)
                        typingScope = result.typingScope
                        entryTasks = new Set(result.entryTaskIds)
                        const active = new Set(
                          current.typing?.map((entry) => entry.id),
                        )
                        for (const key of composing.keys())
                          if (!active.has(key)) composing.delete(key)
                        retryDelay = undefined
                        watch.watch(result.spaces)
                        if (!replaying) {
                          yield* publish.live(result.transcript)
                          return
                        }
                        owesReplay = false
                        announcedReconnecting = false
                        yield* publish.replay(result.transcript)
                        yield* publish.drain
                      }),
                  }),
                )
              }),
            )
          }),
        history: ({ space, before, limit }) =>
          command(
            limit === undefined
              ? { kind: "history", space, before }
              : { kind: "history", space, before, limit },
          ).pipe(
            Effect.flatMap((result) =>
              result.kind === "history" && result.page.space === space
                ? Effect.succeed(result.page)
                : Effect.fail(unavailable),
            ),
          ),
        send: ({
          space,
          task,
          reopen,
          body,
          attachments,
          replyTo,
          clientMessageId,
        }) =>
          attachments.filter((attachment) => attachment.location !== undefined)
            .length > 1
            ? Effect.fail(unavailable)
            : Effect.all([
                clientMessageId === undefined
                  ? requestId
                  : Effect.succeed(clientMessageId),
                Effect.forEach(
                  attachments.filter(
                    (attachment) => attachment.location === undefined,
                  ),
                  sentFileOf,
                ),
              ]).pipe(
                Effect.flatMap(([id, files]) => {
                  const sent: Types.Mutable<
                    Extract<SpaceThreadCommand, { kind: "send" }>
                  > = {
                    kind: "send",
                    space,
                    body,
                    requestId: id,
                    location: attachments.find(
                      (attachment) => attachment.location !== undefined,
                    )?.location,
                  }
                  if (files.length > 0) sent.files = files
                  if (replyTo !== undefined) sent.reply = replyTo
                  if (task !== undefined) sent.task = task
                  if (reopen !== undefined) sent.reopen = reopen
                  return command(sent).pipe(
                    Semaphore.withPermit(
                      sendPermitOf(`${space}:${task ?? ""}`),
                    ),
                  )
                }),
                Effect.flatMap((result) =>
                  result.kind === "sent"
                    ? Effect.void
                    : Effect.fail(unavailable),
                ),
                Effect.tap(() => refreshLocally(space, true)),
                Effect.tapError(() => refreshLocally(space)),
                Effect.forkDetach({ startImmediately: true }),
                Effect.flatMap(Fiber.join),
              ),
        settle: ({ space, task }) =>
          command({ kind: "settle_task", space, taskId: task }).pipe(
            Effect.flatMap((result) =>
              result.kind === "task_settled"
                ? Effect.void
                : Effect.fail(unavailable),
            ),
            Effect.ensuring(refreshLocally(space)),
          ),
        cancel: ({ space, task }) =>
          command({ kind: "cancel_task", space, taskId: task }).pipe(
            Effect.flatMap((result) =>
              result.kind === "task_canceled"
                ? Effect.void
                : Effect.fail(unavailable),
            ),
            Effect.ensuring(refreshLocally(space)),
          ),
        endWait: ({ space, task, triggerKey }) =>
          command({ kind: "end_wait", space, taskId: task, triggerKey }).pipe(
            Effect.flatMap((result) =>
              result.kind === "wait_ended"
                ? Effect.void
                : Effect.fail(unavailable),
            ),
            Effect.ensuring(refreshLocally(space)),
          ),
        answerAsk: (input) =>
          command({ kind: "answer_ask", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "answered" || result.kind === "awaiting"
                ? Effect.succeed(result.kind)
                : Effect.fail(unavailable),
            ),
            Effect.ensuring(refreshLocally(input.space)),
          ),
        submitConfigDraft: (input) =>
          command({ kind: "submit_config_draft", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "config_draft_submitted"
                ? Effect.succeed(result.submitted)
                : Effect.fail(unavailable),
            ),
            Effect.ensuring(refreshLocally(input.space)),
          ),
        updateSettings: ({ space, patch }) =>
          command({ kind: "identity_settings", space, patch }).pipe(
            Effect.flatMap((result) =>
              result.kind === "settings_updated"
                ? Effect.void
                : Effect.fail(unavailable),
            ),
            Effect.tap(() => refreshLocally(space)),
          ),
      })
    }),
  )
}

export const projectConversationLinks = (input: {
  readonly messages: ReadonlyArray<SpaceThreadMessage>
  readonly transcripts: ReadonlyArray<TaskTranscript>
  readonly links: ReadonlyMap<string, SpaceThreadCitation>
  readonly spaceLinks: (body: string) => ReadonlyArray<SpaceThreadSpaceLink>
  readonly attemptOwners?: ReadonlyMap<string, string>
}): ReadonlyArray<SpaceThreadMessage> => {
  const forwards = conversationForwards(input.transcripts)
  const threadsByMessage = new Map<
    string,
    Array<{
      readonly taskId: string
      readonly replies: number
      readonly link: SpaceThreadCitation | undefined
    }>
  >()
  for (const transcript of input.transcripts) {
    for (const thread of transcript.threads) {
      if (thread.anchor === null) continue
      const anchorId = turnMessageId(thread.anchor.taskId, thread.anchor.turnId)
      const entry = {
        taskId: thread.taskId,
        replies: thread.replies,
        link: input.links.get(thread.taskId),
      }
      const list = threadsByMessage.get(anchorId)
      if (list === undefined) threadsByMessage.set(anchorId, [entry])
      else list.push(entry)
    }
  }
  const emptyOwners = new Map<string, string>()
  const attemptOwners = input.attemptOwners ?? emptyOwners
  return input.messages.map((message) => ({
    ...message,
    citations: bodyCitations(message.body, input.links, attemptOwners),
    spaceLinks: input.spaceLinks(message.body),
    taskThreads: threadsByMessage.get(message.id) ?? [],
    forwardedTo: (forwards.get(message.id) ?? []).flatMap((taskId) => {
      const link = input.links.get(taskId)
      return link ? [link] : []
    }),
  }))
}

const bodyCitations = (
  body: string,
  links: ReadonlyMap<string, SpaceThreadCitation>,
  attemptOwners: ReadonlyMap<string, string>,
): ReadonlyArray<SpaceThreadCitation> => {
  const attempts = citedAttemptIds(body).flatMap((attemptId) => {
    const taskId = attemptOwners.get(attemptId)
    return taskId === undefined ? [] : [{ attemptId, taskId }]
  })
  return [
    ...new Set([
      ...citedTaskIds(body),
      ...attempts.map((attempt) => attempt.taskId),
    ]),
  ].flatMap((taskId) => {
    const link = links.get(taskId)
    if (link === undefined) return []
    const attemptIds = attempts
      .filter((attempt) => attempt.taskId === taskId)
      .map((attempt) => attempt.attemptId)
    return [attemptIds.length === 0 ? link : { ...link, attemptIds }]
  })
}

const withoutAskedCopies = withoutSpaceThreadAskedCopies

const answeredAskShown = (
  row: SpaceThreadRow,
  lineage: NonNullable<SpaceThreadRow["askLineage"]>,
  since: string | undefined,
) =>
  (row.classification === "answered_ask" ||
    row.classification === "expired_ask") &&
  (lineage.locationFieldId !== undefined ||
    lineage.choices.length > 0 ||
    lineage.ownAnswer === true ||
    lineage.config !== undefined ||
    lineage.fields !== undefined) &&
  (since === undefined || lineage.askedAt >= since)

const draftImageFiles = (rows: ReadonlyArray<SpaceThreadRow>) =>
  rows.flatMap((row) =>
    Object.values(row.askLineage?.config?.images ?? {}).map((image) => ({
      taskId: image.taskId,
      sha256: image.sha256,
    })),
  )

const draftImageSources = (
  images: ConfigDraftImages | undefined,
  previews: ReadonlyMap<string, string> | undefined,
) =>
  Object.fromEntries(
    Object.entries(images ?? {}).flatMap(([fieldId, image]) => {
      const src = previews?.get(image.sha256)
      return src === undefined ? [] : [[fieldId, src] as const]
    }),
  )

export const projectSpaceThreadAsks = (input: {
  readonly rows: ReadonlyArray<SpaceThreadRow>
  readonly spaceSpeaker: SpaceThreadParticipant
  readonly answeredSince?: string
  readonly previews?: ReadonlyMap<string, string>
}) =>
  input.rows.flatMap((row): ReadonlyArray<SpaceThreadMessage> => {
    const lineage = row.askLineage
    if (
      lineage === null ||
      (row.classification === "ask"
        ? lineage.choices.length === 0 &&
          lineage.ownAnswer !== true &&
          lineage.locationFieldId === undefined &&
          lineage.config === undefined &&
          lineage.fields === undefined
        : !answeredAskShown(row, lineage, input.answeredSince))
    )
      return []
    const ask: Types.Mutable<SpaceThreadAsk> = {
      interactionRequestId: lineage.interactionRequestId,
      ownAnswer: lineage.ownAnswer === true,
      choices: lineage.choices.slice(0, 8).map((choice) => {
        const option: Types.Mutable<SpaceThreadAsk["choices"][number]> = {
          id: choice.optionId,
          label: choice.label,
        }
        if (choice.description !== undefined)
          option.description = choice.description
        if (choice.recommended === true) option.recommended = true
        return option
      }),
    }
    if (lineage.locationFieldId !== undefined)
      ask.locationFieldId = lineage.locationFieldId
    if (lineage.config !== undefined) {
      const imageSources = draftImageSources(
        lineage.config.images,
        input.previews,
      )
      ask.config =
        Object.keys(imageSources).length === 0
          ? lineage.config
          : { ...lineage.config, imageSources }
    }
    if (lineage.fields !== undefined) ask.fields = lineage.fields
    if (lineage.skipped === true) ask.skipped = true
    if (lineage.place !== undefined) ask.place = lineage.place
    if (lineage.request !== undefined) ask.request = lineage.request
    if (lineage.answer !== undefined) ask.answer = lineage.answer
    if (row.classification !== "ask") ask.answered = true
    if (lineage.answerRefused !== undefined)
      ask.answerRefused = lineage.answerRefused.message
    if (lineage.answerWaits !== undefined && ask.answered !== true) {
      ask.answerWaits = lineage.answerWaits.message
      if (
        ask.fields === undefined &&
        ask.config === undefined &&
        lineage.answerWaits.answer.kind !== "other"
      )
        ask.answer = lineage.answerWaits.answer
    }
    if (lineage.computerReadiness !== undefined && ask.answered !== true)
      ask.computerReadiness = lineage.computerReadiness.state
    if (lineage.expired !== undefined) ask.expired = lineage.expired.message
    const projected: Types.Mutable<SpaceThreadMessage> = {
      id: row.rowId,
      taskId: row.taskRef.taskId,
      sender: input.spaceSpeaker,
      sentAt: lineage.askedAt,
      body: lineage.question,
      attachments: [],
      ask,
    }
    if (lineage.requestTaskId !== undefined)
      projected.requestTaskId = lineage.requestTaskId
    return [projected]
  })
