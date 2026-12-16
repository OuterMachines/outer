import {
  type EvidenceRecord,
  TOOL_CALL_TARGET_SUMMARY_MAX_LENGTH,
} from "@outer/gate/contracts/evidence"
import {
  type ModelJsonObject,
  ModelJsonObjectSchema,
} from "@outer/gate/contracts/model"
import type { TaskBudgetUse } from "@outer/gate/contracts/task-execution"
import type { TaskHandleSummary } from "@outer/gate/contracts/handles"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import type {
  TaskAway,
  TaskDependencyInputSchema,
  TaskView,
} from "@outer/gate/contracts/task"
import {
  OuterTaskToolNames,
  outerTaskToolAddress,
  type ReadTaskEntry,
  type ReadTaskProgress,
  ReadTaskInputSchema,
  ReadTaskOutputSchema,
  publishedToolInputJsonSchema,
} from "@outer/gate/contracts/task-tools"
import {
  callableAdmissionExposure,
  type SpaceCallableAdmissionPolicy,
} from "@outer/gate/contracts/callable-admission"
import type { DependencyResultReaders } from "@outer/invocation-kernel/scheduler/internal/attempt-input"
import {
  decodePublishedCallable,
  type PublishedCallable,
} from "@outer/services/tool"
import { Effect, Option, Predicate, Schema, type Types } from "effect"
import {
  explainedSchemaRefusal,
  strictDecode,
  taskVerbRefusal,
} from "#outer/task/composition/schema-refusal"
import { TaskVerbRejection } from "#outer/task/errors"
import { sha256Hex } from "#outer/crypto/hash"
import { taskToolsAllow } from "#outer/spaces/callable-admission"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  type BranchVersion,
  branchVersionName,
} from "#outer/folders/branch-versions"
import { withoutHarnessEchoes } from "#outer/conversation/harness-echoes"
import {
  boundedToolTargetSummary,
  TOOL_TARGET_SUMMARY_KEYS,
} from "#outer/conversation/tool-call-record"
import { turnDisplayText } from "#outer/conversation/turn-text"
import type {
  ConversationItem,
  ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import type {
  LiveAssistantText,
  RunningToolCall,
} from "#outer/conversation/running-tool-calls"
import {
  type HeldElsewhere,
  TRANSCRIPT_PAGE_LENGTH,
  type TranscriptSource,
  transcriptPage,
  transcriptTextOf,
  transcriptWindowStart,
} from "#outer/conversation/transcript-text"
import * as Crypto from "@outer/utils/crypto"

const ReadTaskProviderId = "task-query"

const READ_TASK_ADDRESS = outerTaskToolAddress(OuterTaskToolNames.readTask)

const READ_ROOT_PAGE = 50

const decodeSpaceFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const decodeSpaceFolderVersionId = Schema.decodeUnknownEffect(
  SpaceFolderVersionIdSchema,
)

export function readTaskReadersOfPolicy(input: {
  readonly task: Pick<TaskView, "tools">
  readonly policy: SpaceCallableAdmissionPolicy | undefined
}): DependencyResultReaders {
  const entry = input.policy?.entries.find(
    (candidate) =>
      candidate.address === READ_TASK_ADDRESS && candidate.stale !== true,
  )
  return {
    readTask:
      taskToolsAllow(input.task.tools, READ_TASK_ADDRESS) &&
      (entry === undefined ||
        callableAdmissionExposure({ entry, codeMode: true }) !== "off"),
  }
}

const TASK_QUERY_RESULT_PAGE_LENGTH = 16_384

const MESSAGE_PREVIEW_CHARACTERS = 500

const RUNNING_INPUT_CHARACTERS = 2_000

const PROGRESS_RUNNING_TOOLS_LIMIT = 8

const PROGRESS_RUNNING_INPUT_CHARACTERS = 240

const PROGRESS_RECENT_TOOLS_LIMIT = 8

const PROGRESS_ASSISTANT_TEXT_CHARACTERS = 400

const PROGRESS_VERSION_NOTE_CHARACTERS = 200

const PROGRESS_TOOL_SUMMARY_KEYS: ReadonlyArray<string> = [
  ...TOOL_TARGET_SUMMARY_KEYS,
  "cmd",
  "action",
  "folder",
  "note",
  "taskId",
  "to",
]

const decodeJsonObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(ModelJsonObjectSchema),
)

const ReadTaskCallable = decodePublishedCallable({
  schemaVersion: 1,
  kind: "published_callable",
  protocol: { id: "outer.tool", version: "1.0.0" },
  address: READ_TASK_ADDRESS,
  name: OuterTaskToolNames.readTask,
  description:
    "Read one task: its goal, status, what its running Attempt waits on if anything, goal revision, and progress (in-flight running calls, recent completed tool calls without outputs or diffs, latest short assistant text update, and latest saved branch version note for the active or latest Attempt), then by nextCursor its entries: its messages, newest first, with direction (received, or sent by the task, in its thread or elsewhere), id, the start of the text, files (attach one to your own tools.tasks.sendMessage by {task, file} with its sha256) and current emoji reactions, the Tasks it depends on (a result this Attempt received carries its releaseRef), settlement receipts, its Evidence index (never the bytes) and its Folder versions. With releaseRef it reads a result this Attempt received, a page at a time: pass nextOffset as offset until it is null; value names one of its stored values, read as JSON text. With transcript true it reads the task's turns, messages, reactions and tool calls as text, a window at a time: the newest with no offset, then previousOffset or nextOffset as offset; running lists calls in flight. That counts as reading its Space.",
  effects: "read_only",
  consequence: "inconsequential",
  inputSchema: publishedToolInputJsonSchema(ReadTaskInputSchema),
  outputSchema: publishedToolInputJsonSchema(ReadTaskOutputSchema),
  authority: { kind: "preflight" },
  provenance: {
    publisher: {
      kind: "dynamic_source",
      sourceKind: "runtime_provider",
      sourceId: ReadTaskProviderId,
      providerId: ReadTaskProviderId,
      sourceAddress: `outer://system/task/dynamic-sources/runtime-provider/${ReadTaskProviderId}`,
    },
  },
  visibility: "system",
})

export function readTaskPublishedCallables(): ReadonlyArray<PublishedCallable> {
  return [ReadTaskCallable]
}

export function isReadTaskCallable(callable: PublishedCallable) {
  return (
    callable.address === READ_TASK_ADDRESS &&
    canonicalJson(ReadTaskCallable) === canonicalJson(callable)
  )
}

type ReadTaskDependencies = {
  readonly away: (task: TaskView) => Effect.Effect<Option.Option<TaskAway>>
  readonly budgets?:
    | ((taskId: string) => Effect.Effect<ReadonlyArray<TaskBudgetUse>>)
    | undefined
  readonly handles?:
    | ((taskId: string) => Effect.Effect<ReadonlyArray<TaskHandleSummary>>)
    | undefined
  readonly latestSavedVersion?:
    | ((taskId: string) => Effect.Effect<ReadonlyArray<BranchVersion>>)
    | undefined
  readonly taskQueries: {
    readonly getTaskForIdentity: (input: {
      readonly taskId: string
      readonly identity: TaskView["identity"]
    }) => Effect.Effect<Option.Option<TaskView>, Error>
    readonly listTaskForIdentity: (input: {
      readonly identity: TaskView["identity"]
    }) => Effect.Effect<ReadonlyArray<TaskView>, Error>
    readonly getTaskForViewer: (input: {
      readonly taskId: string
      readonly personId: string
    }) => Effect.Effect<Option.Option<TaskView>, Error>
    readonly getTaskOwnerBinding: (taskId: string) => Effect.Effect<
      {
        readonly ownerPrincipal: OwnerPrincipalRef
      } | null,
      Error
    >
  }
  readonly conversations: {
    readonly taskConversation: (input: {
      readonly taskId: string
    }) => Effect.Effect<
      ReadonlyArray<ConversationItem>,
      Effect.Error<ReturnType<ConversationReaderApi["taskConversation"]>>
    >
  }
  readonly evidence: {
    readonly listEvidenceForTask: (
      taskId: string,
    ) => Effect.Effect<
      ReadonlyArray<
        Pick<
          EvidenceRecord,
          "evidenceId" | "kind" | "visibility" | "taskId" | "objectRef"
        >
      >,
      Error
    >
  }
  readonly folders: {
    readonly getVersion: (
      ownerPrincipal: OwnerPrincipalRef,
      versionId: Schema.Schema.Type<typeof SpaceFolderVersionIdSchema>,
    ) => Effect.Effect<
      {
        readonly ref: {
          readonly folderId: string
          readonly versionId: string
          readonly providerRefDigest: string
        }
      },
      Error
    >
    readonly head: (
      ownerPrincipal: OwnerPrincipalRef,
      folderId: Schema.Schema.Type<typeof SpaceFolderIdSchema>,
    ) => Effect.Effect<
      {
        readonly ref: {
          readonly folderId: string
          readonly versionId: string
          readonly providerRefDigest: string
        }
      },
      Error
    >
  }
  readonly privateRootHidden?: (input: {
    readonly reader: TaskPublishedToolInvocationInput["task"]
    readonly rootId: string
  }) => Effect.Effect<boolean, Error>
  readonly results?: {
    readonly read: (input: {
      readonly task: TaskPublishedToolInvocationInput["task"]
      readonly dependency: Schema.Schema.Type<typeof TaskDependencyInputSchema>
      readonly value?: string
    }) => Effect.Effect<string, Error, Crypto.Crypto>
    readonly handedIn: (input: {
      readonly taskId: string
      readonly releaseRef: string
    }) => Effect.Effect<
      Option.Option<Schema.Schema.Type<typeof TaskDependencyInputSchema>>,
      Error,
      Crypto.Crypto
    >
  }
  readonly transcripts: {
    readonly read: (input: {
      readonly taskId: string
      readonly personId: string
    }) => Effect.Effect<TranscriptSource, Error>
    readonly recordRead: (input: {
      readonly taskId: string
      readonly spaceId: string
      readonly fromTaskId: string
    }) => Effect.Effect<void, Error, Crypto.Crypto>
    readonly running: (
      taskId: string,
    ) => Effect.Effect<ReadonlyArray<RunningToolCall>>
    readonly latestAssistantText?:
      | ((taskId: string) => Effect.Effect<Option.Option<LiveAssistantText>>)
      | undefined
    readonly heldElsewhere: (
      items: ReadonlyArray<ConversationItem>,
    ) => Effect.Effect<HeldElsewhere>
  }
}

function cursorOffset(input: {
  readonly cursor: string | null
  readonly snapshotRevision: string
}) {
  if (input.cursor === null) return Effect.succeed(0)
  const match = /^task-query-cursor\.v1:(sha256:[0-9a-f]{64}):(\d+)$/.exec(
    input.cursor,
  )
  if (!match || match[1] !== input.snapshotRevision) {
    return taskVerbRefusal(
      "The read_task cursor is malformed or belongs to an older view of the task.",
    )
  }
  const offset = Number(match[2])
  if (!Number.isSafeInteger(offset)) {
    return taskVerbRefusal(
      "The read_task cursor offset is outside the safe range.",
    )
  }
  return Effect.succeed(offset)
}

function sameIdentity(left: TaskView["identity"], right: TaskView["identity"]) {
  return left.personId === right.personId && left.spaceId === right.spaceId
}

type ReadableTaskDependencies = {
  readonly taskQueries: Pick<
    ReadTaskDependencies["taskQueries"],
    "getTaskForIdentity" | "getTaskForViewer" | "listTaskForIdentity"
  >
  readonly privateRootHidden?: ReadTaskDependencies["privateRootHidden"]
}

export function readTarget(input: {
  readonly invocation: TaskPublishedToolInvocationInput
  readonly dependencies: ReadableTaskDependencies
  readonly text: string | undefined
}) {
  return Effect.gen(function* () {
    const reader = input.invocation.task
    const identity = reader.identity
    const text = input.text ?? reader.taskId
    const unreadable = new TaskVerbRejection({
      reason: "refused",
      message: `root Task "${text}" is not one this Task can read: it reads the tasks its person can see.`,
      explanation: `root Task "${text}" is not one this Task can read: it reads the tasks its person can see.`,
    })
    const exact = yield* input.dependencies.taskQueries.getTaskForIdentity({
      taskId: text,
      identity,
    })
    const wanted = text.trim().toLowerCase()
    const target =
      Option.isSome(exact) && sameIdentity(exact.value.identity, identity)
        ? exact.value
        : (Option.getOrUndefined(
            yield* input.dependencies.taskQueries.getTaskForViewer({
              taskId: text,
              personId: identity.personId,
            }),
          ) ??
          (yield* input.dependencies.taskQueries.listTaskForIdentity({
            identity,
          })).find(
            (task) =>
              sameIdentity(task.identity, identity) &&
              task.shortId.toLowerCase() === wanted,
          ))
    if (target === undefined) return yield* Effect.fail(unreadable)
    const rootId = target.rootRef.taskId
    const hidden =
      rootId === reader.rootRef.taskId
        ? false
        : input.dependencies.privateRootHidden === undefined
          ? true
          : yield* input.dependencies.privateRootHidden({ reader, rootId })
    return hidden ? yield* Effect.fail(unreadable) : target
  })
}

function attemptWaiting(target: TaskView) {
  const latest = target.attempts.at(-1)
  return latest === undefined ||
    latest.status === "completed" ||
    latest.status === "failed" ||
    latest.status === "canceled"
    ? undefined
    : latest.waiting
}

function evidenceVisibleTo(own: boolean, visibility: string) {
  return own
    ? visibility === "task" || visibility === "space" || visibility === "shared"
    : visibility === "space" || visibility === "shared"
}

type FoldedMessageReaction = {
  readonly emoji: string
  readonly by: "person" | "task"
  readonly reactedAt: string
}

function channelMessageKey(channel: string, thread: string, messageId: string) {
  return `${channel}\0${thread}\0${messageId}`
}

function foldedMessageReactions(
  items: ReadonlyArray<ConversationItem>,
  taskId: string,
) {
  const entryIdToMessageId = new Map<string, string>()
  const channelKeyToMessageId = new Map<string, string>()
  const toolCallToEntryId = new Map<string, string>()
  for (const item of items) {
    if (item.kind === "turn") {
      entryIdToMessageId.set(item.entry.entryId, item.value.turnId)
      const from = item.turn?.origin.from
      if (from?.kind === "channel" && from.messageId !== undefined)
        channelKeyToMessageId.set(
          channelMessageKey(from.channel, from.thread, from.messageId),
          item.value.turnId,
        )
    } else if (item.kind === "message" && item.value.taskId === taskId) {
      entryIdToMessageId.set(item.entry.entryId, item.entry.entryId)
      toolCallToEntryId.set(item.value.toolCallId, item.entry.entryId)
    } else if (item.kind === "delivered" && item.value.taskId === taskId) {
      const sentEntryId = toolCallToEntryId.get(item.value.toolCallId)
      if (sentEntryId !== undefined)
        channelKeyToMessageId.set(
          channelMessageKey(
            item.value.channel,
            item.value.thread,
            item.value.platformMessageId,
          ),
          sentEntryId,
        )
    }
  }
  const active = new Map<string, Map<string, FoldedMessageReaction>>()
  for (const item of items) {
    if (item.kind !== "reaction") continue
    const targetMessageId =
      item.value.destination.kind === "conversation"
        ? entryIdToMessageId.get(item.value.messageId)
        : channelKeyToMessageId.get(
            channelMessageKey(
              item.value.destination.channel,
              item.value.destination.thread,
              item.value.messageId,
            ),
          )
    if (targetMessageId === undefined) continue
    const by =
      item.entry.author.kind === "person"
        ? ("person" as const)
        : ("task" as const)
    const actor =
      item.entry.author.kind === "person"
        ? item.entry.author.person.contextIdentityId
        : item.value.taskId
    const part =
      "target" in item.value
        ? item.value.target.kind === "images"
          ? "images"
          : `attachment:${item.value.target.attachmentId}`
        : "text"
    const slotKey = `${by}\0${actor}\0${part}\0${item.value.emoji}`
    let slots = active.get(targetMessageId)
    if (item.value.action === "add") {
      if (slots === undefined) {
        slots = new Map()
        active.set(targetMessageId, slots)
      }
      slots.set(slotKey, {
        emoji: item.value.emoji,
        by,
        reactedAt: item.entry.authoredAt,
      })
    } else {
      slots?.delete(slotKey)
    }
  }
  const folded = new Map<string, ReadonlyArray<FoldedMessageReaction>>()
  for (const [messageId, slots] of active) {
    if (slots.size === 0) continue
    folded.set(
      messageId,
      [...slots.values()].toSorted(
        (left, right) =>
          left.reactedAt.localeCompare(right.reactedAt) ||
          left.emoji.localeCompare(right.emoji) ||
          left.by.localeCompare(right.by),
      ),
    )
  }
  return folded
}

function taskConversationItems(
  dependencies: ReadTaskDependencies,
  taskId: string,
) {
  return dependencies.conversations.taskConversation({ taskId }).pipe(
    Effect.catchIf(
      (cause) => cause.code === "place_missing",
      () => Effect.succeed<ReadonlyArray<ConversationItem>>([]),
    ),
  )
}

function boundedText(value: string, limit: number): string | null {
  const trimmed = value.trim()
  if (trimmed === "") return null
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit - 1)}…`
}

const decodeModelObject = Schema.decodeUnknownOption(ModelJsonObjectSchema)

function progressToolInputSummary(input: ModelJsonObject): string {
  const top = boundedToolTargetSummary(input, PROGRESS_TOOL_SUMMARY_KEYS)
  if (!top.startsWith("arguments: ") && top !== "no arguments") return top
  const nested = decodeModelObject(input.input)
  if (Option.isSome(nested)) {
    const inner = boundedToolTargetSummary(
      nested.value,
      PROGRESS_TOOL_SUMMARY_KEYS,
    )
    if (!inner.startsWith("arguments: ") && inner !== "no arguments")
      return inner
  }
  if (!Predicate.isString(input.source)) return top
  const collapsed = input.source.replaceAll(/\s+/gu, " ").trim()
  if (collapsed === "") return top
  return (
    boundedText(`source=${collapsed}`, TOOL_CALL_TARGET_SUMMARY_MAX_LENGTH) ??
    top
  )
}

function runningToolInputSummary(raw: string | null): string | null {
  if (raw === null) return null
  const parsed = decodeJsonObject(raw)
  if (Option.isSome(parsed)) return progressToolInputSummary(parsed.value)
  return boundedText(raw, PROGRESS_RUNNING_INPUT_CHARACTERS)
}

function latestSavedVersionOf(input: {
  readonly target: TaskView
  readonly rows: ReadonlyArray<BranchVersion>
}) {
  const [first] = input.rows
  if (first === undefined) return undefined
  const folderNames = new Map(
    input.target.folderBindings.bindings.map((binding) => [
      binding.folderId,
      binding.folderName,
    ]),
  )
  const note =
    first.note === null
      ? null
      : boundedText(first.note, PROGRESS_VERSION_NOTE_CHARACTERS)
  const saved: Types.Mutable<
    NonNullable<ReadTaskProgress["latestSavedVersion"]>
  > = {
    version: branchVersionName(first.number),
    madeAt: first.madeAt,
    folders: [
      ...new Set(
        input.rows.map((row) => folderNames.get(row.folderId) ?? row.folderId),
      ),
    ],
  }
  if (note !== null) saved.note = note
  return saved
}

function taskProgress(input: {
  readonly dependencies: ReadTaskDependencies
  readonly target: TaskView
  readonly conversationItems: ReadonlyArray<ConversationItem>
}) {
  return Effect.gen(function* () {
    const latestAttempt = input.target.attempts.at(-1)
    const shownItems = withoutHarnessEchoes(input.conversationItems)
    const toolCalls = shownItems.filter((item) => item.kind === "tool_call")
    const committedIds = new Set(toolCalls.map((item) => item.value.toolCallId))
    const activeCalls = yield* input.dependencies.transcripts.running(
      input.target.taskId,
    )
    const running = activeCalls
      .filter(
        (call) =>
          !committedIds.has(call.toolCallId) &&
          (latestAttempt === undefined ||
            call.attemptId === latestAttempt.attemptId),
      )
      .toReversed()
      .slice(0, PROGRESS_RUNNING_TOOLS_LIMIT)
      .map((call) => ({
        name: call.name,
        startedAt: call.startedAt,
        input: runningToolInputSummary(call.input),
      }))
    const scopedToolCalls =
      latestAttempt === undefined
        ? toolCalls
        : toolCalls.filter(
            (item) => item.value.attemptId === latestAttempt.attemptId,
          )
    const recentTools = scopedToolCalls
      .slice(-PROGRESS_RECENT_TOOLS_LIMIT)
      .toReversed()
      .map((item) => ({
        name: item.value.name,
        status: item.value.status,
        startedAt: item.value.startedAt,
        completedAt: item.entry.authoredAt,
        durationMs: item.value.durationMs,
        input:
          item.inputs === null ? null : progressToolInputSummary(item.inputs),
      }))
    const liveAssistantText =
      input.dependencies.transcripts.latestAssistantText === undefined
        ? Option.none()
        : yield* input.dependencies.transcripts.latestAssistantText(
            input.target.taskId,
          )
    const liveTextForLatest =
      Option.isSome(liveAssistantText) &&
      (latestAttempt === undefined ||
        liveAssistantText.value.attemptId === latestAttempt.attemptId)
        ? boundedText(
            liveAssistantText.value.text,
            PROGRESS_ASSISTANT_TEXT_CHARACTERS,
          )
        : null
    const persistedOutputText =
      liveTextForLatest === null && latestAttempt?.output !== undefined
        ? boundedText(
            latestAttempt.output.summary,
            PROGRESS_ASSISTANT_TEXT_CHARACTERS,
          )
        : null
    const latestAssistantText =
      liveTextForLatest !== null && Option.isSome(liveAssistantText)
        ? {
            text: liveTextForLatest,
            at: liveAssistantText.value.at,
          }
        : persistedOutputText !== null && latestAttempt?.output !== undefined
          ? {
              text: persistedOutputText,
              at: latestAttempt.output.recordedAt,
            }
          : undefined
    const savedRows =
      input.dependencies.latestSavedVersion === undefined
        ? []
        : yield* input.dependencies.latestSavedVersion(input.target.taskId)
    const latestSavedVersion = latestSavedVersionOf({
      target: input.target,
      rows: savedRows,
    })
    if (
      latestAttempt === undefined &&
      input.target.status !== "running" &&
      running.length === 0 &&
      recentTools.length === 0 &&
      latestAssistantText === undefined &&
      latestSavedVersion === undefined
    ) {
      return undefined
    }
    const progress: Types.Mutable<ReadTaskProgress> = {
      running,
      recentTools,
    }
    if (latestAttempt !== undefined) {
      progress.attemptId = latestAttempt.attemptId
      progress.attemptStatus = latestAttempt.status
      progress.startedAt = latestAttempt.metrics.time.startedAt
    }
    if (latestAssistantText !== undefined)
      progress.latestAssistantText = latestAssistantText
    if (latestSavedVersion !== undefined)
      progress.latestSavedVersion = latestSavedVersion
    return progress
  })
}

function rootEntries(input: {
  readonly dependencies: ReadTaskDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly target: TaskView
  readonly conversationItems: ReadonlyArray<ConversationItem>
}) {
  return Effect.gen(function* () {
    const own = input.target.taskId === input.invocation.task.taskId
    const identity = input.invocation.task.identity
    const received = receivedDependencyResults(input.invocation)
    const dependencies = yield* Effect.forEach(
      input.target.dependsOn,
      (dependency) =>
        Effect.gen(function* () {
          if (!own) {
            const visible =
              yield* input.dependencies.taskQueries.getTaskForIdentity({
                taskId: dependency.taskId,
                identity,
              })
            if (Option.isNone(visible)) return []
          }
          const result = own
            ? received.find(
                (candidate) => candidate.taskId === dependency.taskId,
              )
            : undefined
          return [
            {
              kind: "dependency" as const,
              taskId: dependency.taskId,
              ...(result === undefined
                ? {}
                : { releaseRef: result.releaseRef }),
            },
          ]
        }),
    )
    const settlement = input.target.settlement
    const settlements =
      settlement?.entryRef === undefined
        ? []
        : [
            {
              kind: "settlement" as const,
              entryRef: settlement.entryRef,
              status: settlement.lifecycle,
              settlementRef: `sha256:${yield* sha256Hex([
                "task-query-settlement.v1\0",
                canonicalJson(settlement),
              ])}`,
            },
          ]
    const evidence = yield* Effect.forEach(
      (yield* input.dependencies.evidence.listEvidenceForTask(
        input.target.taskId,
      ))
        .filter((record) => evidenceVisibleTo(own, record.visibility))
        .toSorted((left, right) =>
          left.evidenceId.localeCompare(right.evidenceId),
        ),
      (record) =>
        sha256Hex([
          "task-query-evidence-index.v1\0",
          canonicalJson(record),
        ]).pipe(
          Effect.map((digest) => ({
            kind: "evidence" as const,
            evidenceId: record.evidenceId,
            evidenceKind: record.kind,
            contentAddress:
              record.objectRef?.contentAddress ?? `sha256:${digest}`,
          })),
        ),
    )
    const owner = yield* input.dependencies.taskQueries.getTaskOwnerBinding(
      input.target.taskId,
    )
    const versions =
      input.target.folderBindings.bindings.length === 0
        ? []
        : owner === null
          ? yield* Effect.fail(
              new Error(
                `Folder versions of Task ${input.target.taskId} cannot be read: its owner is unknown.`,
              ),
            )
          : yield* Effect.forEach(
              input.target.folderBindings.bindings,
              (binding) =>
                Effect.gen(function* () {
                  return binding.kind === "workspace"
                    ? yield* input.dependencies.folders.getVersion(
                        owner.ownerPrincipal,
                        yield* decodeSpaceFolderVersionId(
                          binding.baseVersionRef.versionId,
                        ),
                      )
                    : yield* input.dependencies.folders.head(
                        owner.ownerPrincipal,
                        yield* decodeSpaceFolderId(binding.folderId),
                      )
                }),
              { concurrency: "unbounded" },
            )
    const unique = new Map<string, (typeof versions)[number]>()
    for (const version of versions)
      unique.set(`${version.ref.folderId}\0${version.ref.versionId}`, version)
    const folderVersions = [...unique.values()]
      .toSorted((left, right) =>
        `${left.ref.folderId}\0${left.ref.versionId}`.localeCompare(
          `${right.ref.folderId}\0${right.ref.versionId}`,
        ),
      )
      .map((version) => ({
        kind: "folder_version" as const,
        folderRef: version.ref.folderId,
        version: version.ref.versionId,
        contentAddress: version.ref.providerRefDigest,
      }))
    const conversationItems = input.conversationItems
    const reactionsByMessage = foldedMessageReactions(
      conversationItems,
      input.target.taskId,
    )
    const toTask = input.target.content.turns
      .filter(
        (turn) =>
          turn.origin.kind === "user" && turn.submission.kind === "prompt",
      )
      .map((turn) => {
        const entry: Types.Mutable<
          Extract<ReadTaskEntry, { readonly kind: "message" }>
        > = {
          kind: "message",
          direction: "received",
          messageId: turn.turnId,
          sentAt: turn.appendedAt,
          text: turnDisplayText(turn).slice(0, MESSAGE_PREVIEW_CHARACTERS),
        }
        const reactions = reactionsByMessage.get(turn.turnId)
        if (reactions !== undefined && reactions.length > 0)
          entry.reactions = reactions
        return entry
      })
    const sent = conversationItems.flatMap((item) => {
      if (item.kind !== "message" || item.value.taskId !== input.target.taskId)
        return []
      const entry: Types.Mutable<
        Extract<ReadTaskEntry, { readonly kind: "message" }>
      > = {
        kind: "message",
        direction: "sent",
        messageId: item.entry.entryId,
        sentAt: item.entry.authoredAt,
        text: (item.content?.text ?? item.summary).slice(
          0,
          MESSAGE_PREVIEW_CHARACTERS,
        ),
      }
      if (item.files.length > 0)
        entry.files = item.files.map((file) => ({
          name: file.name,
          mediaType: file.mediaType,
          sizeBytes: file.sizeBytes,
          sha256: file.sha256,
        }))
      const reactions = reactionsByMessage.get(item.entry.entryId)
      if (reactions !== undefined && reactions.length > 0)
        entry.reactions = reactions
      return [entry]
    })
    const messages = [...toTask, ...sent].toSorted(
      (left, right) =>
        right.sentAt.localeCompare(left.sentAt) ||
        right.messageId.localeCompare(left.messageId),
    )
    return [
      ...messages,
      ...dependencies.flat(),
      ...settlements,
      ...evidence,
      ...folderVersions,
    ]
  })
}

function paginate(input: {
  readonly taskId: string
  readonly entries: ReadonlyArray<object>
  readonly cursor: string | null
  readonly limit: number
}) {
  return Effect.gen(function* () {
    const digest = yield* sha256Hex([
      "read-task-snapshot.v1\0",
      canonicalJson({ taskId: input.taskId, entries: input.entries }),
    ])
    const snapshotRevision = `sha256:${digest}`
    const offset = yield* cursorOffset({
      cursor: input.cursor,
      snapshotRevision,
    })
    if (offset > input.entries.length)
      return yield* taskVerbRefusal(
        "The read_task cursor starts beyond this task's entries.",
      )
    const nextOffset = Math.min(input.entries.length, offset + input.limit)
    return {
      entries: input.entries.slice(offset, nextOffset),
      page: {
        nextCursor:
          nextOffset < input.entries.length
            ? `task-query-cursor.v1:${snapshotRevision}:${nextOffset}`
            : null,
        snapshotRevision,
      },
    }
  })
}

function receivedDependencyResults(
  invocation: TaskPublishedToolInvocationInput,
) {
  return invocation.sourceAttempt?.dependencyResults ?? []
}

function resultPage(text: string, offset: number) {
  const start = Math.min(offset, text.length)
  const limit = Math.min(text.length, start + TASK_QUERY_RESULT_PAGE_LENGTH)
  const end =
    limit < text.length && /[\uD800-\uDBFF]/.test(text.charAt(limit - 1))
      ? limit - 1
      : limit
  return {
    text: text.slice(start, end),
    offset: start,
    nextOffset: end < text.length ? end : null,
  }
}

function resultQuery(input: {
  readonly dependencies: ReadTaskDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly releaseRef: string
  readonly value: string | undefined
  readonly offset: number
}) {
  return Effect.gen(function* () {
    if (input.dependencies.results === undefined)
      return yield* taskVerbRefusal(
        "Dependency results are not readable in this runtime.",
      )
    const received = receivedDependencyResults(input.invocation).find(
      (result) => result.releaseRef === input.releaseRef,
    )
    const dependency =
      received ??
      Option.getOrUndefined(
        yield* input.dependencies.results.handedIn({
          taskId: input.invocation.task.taskId,
          releaseRef: input.releaseRef,
        }),
      )
    if (dependency === undefined)
      return yield* taskVerbRefusal(
        "A dependency result is readable only by an Attempt that received it.",
      )
    return {
      kind: "result" as const,
      taskId: dependency.taskId,
      releaseRef: dependency.releaseRef,
      ...(input.value === undefined ? {} : { value: input.value }),
      ...resultPage(
        yield* input.dependencies.results.read({
          task: input.invocation.task,
          dependency,
          ...(input.value === undefined ? {} : { value: input.value }),
        }),
        input.offset,
      ),
    }
  })
}

function transcriptQuery(input: {
  readonly dependencies: ReadTaskDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly target: TaskView
  readonly offset: number | undefined
  readonly around: number | undefined
}) {
  return Effect.gen(function* () {
    const transcripts = input.dependencies.transcripts
    const reader = input.invocation.task
    const source = yield* transcripts.read({
      taskId: input.target.taskId,
      personId: reader.identity.personId,
    })
    const text = transcriptTextOf(
      source,
      yield* transcripts.heldElsewhere(source.items),
    )
    const running = (yield* transcripts.running(input.target.taskId))
      .filter((call) => !text.toolCallIds.has(call.toolCallId))
      .map((call) => ({
        name: call.name,
        startedAt: call.startedAt,
        input: call.input?.slice(0, RUNNING_INPUT_CHARACTERS) ?? null,
      }))
    const page = transcriptPage(
      text,
      input.offset ??
        transcriptWindowStart(
          text,
          input.around === undefined
            ? text.length - TRANSCRIPT_PAGE_LENGTH
            : input.around - TRANSCRIPT_PAGE_LENGTH / 2,
        ),
    )
    return {
      running,
      text: page.text,
      length: text.length,
      offset: page.offset,
      previousOffset:
        page.offset === 0
          ? null
          : transcriptWindowStart(text, page.offset - TRANSCRIPT_PAGE_LENGTH),
      nextOffset: page.nextOffset,
    }
  })
}

export function readTaskCallableHandler(dependencies: ReadTaskDependencies) {
  return (invocation: TaskPublishedToolInvocationInput) =>
    Effect.gen(function* () {
      const request = yield* strictDecode(ReadTaskInputSchema)(
        invocation.arguments,
      ).pipe(
        Effect.mapError(
          explainedSchemaRefusal(
            OuterTaskToolNames.readTask,
            invocation.arguments,
          ),
        ),
      )
      const transcript =
        request.transcript === true || request.around !== undefined
      if (request.releaseRef !== undefined && transcript)
        return yield* taskVerbRefusal(
          "Name either releaseRef or transcript, not both.",
          "invalid_arguments",
        )
      if (request.around !== undefined && request.offset !== undefined)
        return yield* taskVerbRefusal(
          "Name either around or offset, not both.",
          "invalid_arguments",
        )
      if (request.releaseRef !== undefined) {
        const output = yield* Schema.decodeUnknownEffect(ReadTaskOutputSchema)(
          yield* resultQuery({
            dependencies,
            invocation,
            releaseRef: request.releaseRef,
            value: request.value,
            offset: request.offset ?? 0,
          }),
          { onExcessProperty: "error" },
        )
        return {
          summary: "Read one page of a dependency result.",
          evidenceRefs: [],
          output,
        }
      }
      if (transcript && (request.cursor != null || request.limit !== undefined))
        return yield* taskVerbRefusal(
          "cursor and limit page a task's entries: page a transcript by offset.",
          "invalid_arguments",
        )
      if (
        request.value !== undefined ||
        (request.offset !== undefined && !transcript)
      )
        return yield* taskVerbRefusal(
          "value and offset read a dependency result or a transcript: name its releaseRef or transcript.",
          "invalid_arguments",
        )
      const target = yield* readTarget({
        invocation,
        dependencies,
        text: request.taskId,
      })
      if (target.taskId !== invocation.task.taskId) {
        yield* dependencies.transcripts.recordRead({
          taskId: invocation.task.taskId,
          spaceId: invocation.task.identity.spaceId,
          fromTaskId: target.taskId,
        })
      }
      if (transcript) {
        const read = yield* transcriptQuery({
          dependencies,
          invocation,
          target,
          offset: request.offset,
          around: request.around,
        })
        const away = yield* dependencies.away(target)
        const output = yield* Schema.decodeUnknownEffect(ReadTaskOutputSchema)(
          {
            kind: "transcript",
            taskRef: { kind: "task", taskId: target.taskId },
            shortId: target.shortId,
            title: target.title,
            status: target.status,
            away: Option.getOrUndefined(away),
            waiting: attemptWaiting(target),
            ...read,
          },
          { onExcessProperty: "error" },
        )
        return {
          summary: `Read ${read.text.length} of ${read.length} transcript characters of task ${target.taskId}, ${read.running.length} tool calls running.`,
          evidenceRefs: [],
          output,
        }
      }
      const conversationItems = yield* taskConversationItems(
        dependencies,
        target.taskId,
      )
      const progress = yield* taskProgress({
        dependencies,
        target,
        conversationItems,
      })
      const page = yield* paginate({
        taskId: target.taskId,
        entries: yield* rootEntries({
          dependencies,
          invocation,
          target,
          conversationItems,
        }),
        cursor: request.cursor ?? null,
        limit: request.limit ?? READ_ROOT_PAGE,
      })
      const away = yield* dependencies.away(target)
      const handles =
        dependencies.handles === undefined
          ? []
          : yield* dependencies.handles(target.taskId)
      const budgets =
        dependencies.budgets === undefined
          ? []
          : yield* dependencies.budgets(target.taskId)
      const output = yield* Schema.decodeUnknownEffect(ReadTaskOutputSchema)(
        {
          kind: "task",
          taskRef: { kind: "task", taskId: target.taskId },
          shortId: target.shortId,
          title: target.title,
          status: target.status,
          away: Option.getOrUndefined(away),
          waiting: attemptWaiting(target),
          goal: target.goalContent,
          goalRevision: target.goal.revision,
          progress,
          entries: page.entries,
          handles: handles.length === 0 ? undefined : handles,
          budgets: budgets.length === 0 ? undefined : budgets,
          page: page.page,
        },
        { onExcessProperty: "error" },
      )
      return {
        summary: `Read task ${target.taskId} with ${page.entries.length} entr${page.entries.length === 1 ? "y" : "ies"}.`,
        evidenceRefs: [],
        output,
      }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
      ),
    )
}
