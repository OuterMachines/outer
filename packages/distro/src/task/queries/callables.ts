import type { EvidenceRecord } from "@outer/gate/contracts/evidence"
import { withoutHarnessEchoes } from "#outer/conversation/harness-echoes"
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
import { Effect, Option, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { taskToolsAllow } from "#outer/spaces/callable-admission"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { turnText } from "#outer/conversation/turn-text"
import {
  type ConversationItem,
  type ConversationReaderApi,
  shownConversationItem,
} from "#outer/conversation/conversation-reader"
import type { RunningToolCall } from "#outer/conversation/running-tool-calls"
import { transcriptItemOf } from "#outer/conversation/task-transcript"
import type { TaskTranscriptItem } from "@outer/gate/contracts/task-transcript"
import * as Crypto from "@outer/utils/crypto"
import { toolResultText as calledToolResultText } from "@outer/utils/tool-result-text"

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

const ReadTaskCallable = decodePublishedCallable({
  schemaVersion: 1,
  kind: "published_callable",
  protocol: { id: "outer.tool", version: "1.0.0" },
  address: READ_TASK_ADDRESS,
  name: OuterTaskToolNames.readTask,
  description:
    "Read one task: its goal, status and goal revision, then by nextCursor its entries: its messages, newest first, with direction (received, or sent by the task, in its thread or elsewhere), id, the start of the text and files (attach one to your own send_message by {task, file} with its sha256), the Tasks it depends on (a result this Attempt received carries its releaseRef), settlement receipts, its Evidence index (never the bytes) and its Folder versions. With releaseRef it reads a result this Attempt received, a page at a time: pass nextOffset as offset until it is null; value names one of its stored values, read as JSON text. With transcript true it reads the task's turns, messages and tool calls as text, a window at a time: the newest with no offset, then previousOffset or nextOffset as offset; running lists calls in flight. That counts as reading its Space.",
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
        readonly ownerPrincipal: {
          readonly kind: "context_identity"
          readonly contextIdentityId: string
        }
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
      ownerPrincipal: {
        readonly kind: "context_identity"
        readonly contextIdentityId: string
      },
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
      ownerPrincipal: {
        readonly kind: "context_identity"
        readonly contextIdentityId: string
      },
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
    }) => Effect.Effect<ReadonlyArray<ConversationItem>, Error>
    readonly recordRead: (input: {
      readonly taskId: string
      readonly spaceId: string
      readonly fromTaskId: string
    }) => Effect.Effect<void, Error, Crypto.Crypto>
    readonly running: (
      taskId: string,
    ) => Effect.Effect<ReadonlyArray<RunningToolCall>>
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
    return Effect.fail(
      new Error(
        "The read_task cursor is malformed or belongs to an older view of the task.",
      ),
    )
  }
  const offset = Number(match[2])
  if (!Number.isSafeInteger(offset)) {
    return Effect.fail(
      new Error("The read_task cursor offset is outside the safe range."),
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
    const unreadable = new Error(
      `root Task "${text}" is not one this Task can read: it reads the tasks its person can see.`,
    )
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

function evidenceVisibleTo(own: boolean, visibility: string) {
  return own
    ? visibility === "task" || visibility === "space" || visibility === "shared"
    : visibility === "space" || visibility === "shared"
}

function rootEntries(input: {
  readonly dependencies: ReadTaskDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly target: TaskView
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
    const toTask = input.target.content.turns
      .filter(
        (turn) =>
          turn.origin.kind === "user" && turn.submission.kind === "prompt",
      )
      .map((turn) => ({
        kind: "message" as const,
        direction: "received" as const,
        messageId: turn.turnId,
        sentAt: turn.appendedAt,
        text: turnText(turn.submission).slice(0, MESSAGE_PREVIEW_CHARACTERS),
      }))
    const sent = (yield* input.dependencies.conversations
      .taskConversation({ taskId: input.target.taskId })
      .pipe(
        Effect.catchIf(
          (cause) => cause.code === "place_missing",
          () => Effect.succeed<ReadonlyArray<ConversationItem>>([]),
        ),
      )).flatMap((item) =>
      item.kind === "message" && item.value.taskId === input.target.taskId
        ? [
            {
              kind: "message" as const,
              direction: "sent" as const,
              messageId: item.entry.entryId,
              sentAt: item.entry.authoredAt,
              text: (item.content?.text ?? item.summary).slice(
                0,
                MESSAGE_PREVIEW_CHARACTERS,
              ),
              ...(item.files.length === 0
                ? {}
                : {
                    files: item.files.map((file) => ({
                      name: file.name,
                      mediaType: file.mediaType,
                      sizeBytes: file.sizeBytes,
                      sha256: file.sha256,
                    })),
                  }),
            },
          ]
        : [],
    )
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
      return yield* Effect.fail(
        new Error("The read_task cursor starts beyond this task's entries."),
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
      return yield* Effect.fail(
        new Error("Dependency results are not readable in this runtime."),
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
      return yield* Effect.fail(
        new Error(
          "A dependency result is readable only by an Attempt that received it.",
        ),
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

const decodeToolResultContent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      content: Schema.Array(
        Schema.Struct({ text: Schema.optional(Schema.String) }),
      ),
    }),
  ),
)

function toolResultText(result: string) {
  return Option.match(decodeToolResultContent(result), {
    onNone: () => result,
    onSome: ({ content }) =>
      content.flatMap((part) => part.text ?? []).join("\n"),
  })
}

function toolCallOutput(
  outputs: Extract<TaskTranscriptItem, { kind: "tool_call" }>["outputs"],
) {
  if (outputs === null) return "(its output is not on this computer)"
  if (outputs.body !== undefined) return outputs.body
  if (typeof outputs.result === "string") return toolResultText(outputs.result)
  return outputs.result === null
    ? outputs.summary
    : calledToolResultText(outputs.result)
}

function transcriptSection(item: TaskTranscriptItem) {
  switch (item.kind) {
    case "turn":
      return [
        `[${item.authoredAt}] turn`,
        item.turn === null ? item.summary : turnText(item.turn.submission),
      ]
    case "message":
      return [
        `[${item.authoredAt}] message from ${item.taskId}`,
        item.text ?? item.summary,
      ]
    case "model_call":
      return [
        `[${item.authoredAt}] model`,
        ...(item.response?.content ?? []).flatMap((part) =>
          part.kind === "text" ? [part.text] : [],
        ),
        ...(item.response?.toolCalls ?? []).map(
          (call) => `called ${call.name}`,
        ),
      ]
    case "tool_call":
      return [
        `[${item.authoredAt}] tool ${item.name}: ${item.status} in ${item.durationMs} ms`,
        `input: ${item.inputs === null ? "(not on this computer)" : canonicalJson(item.inputs)}`,
        "output:",
        toolCallOutput(item.outputs),
      ]
    default:
      return []
  }
}

const SECTION_GAP = "\n\n"

type TranscriptText = {
  readonly sections: ReadonlyArray<string>
  readonly starts: ReadonlyArray<number>
  readonly length: number
  readonly toolCallIds: ReadonlySet<string>
}

const transcriptTexts = new WeakMap<
  ReadonlyArray<ConversationItem>,
  TranscriptText
>()

function transcriptTextOf(items: ReadonlyArray<ConversationItem>) {
  const kept = transcriptTexts.get(items)
  if (kept !== undefined) return kept
  const sections: Array<string> = []
  const starts: Array<number> = []
  const toolCallIds = new Set<string>()
  let length = 0
  for (const item of withoutHarnessEchoes(items)) {
    if (item.kind === "delivered" || !shownConversationItem(item)) continue
    const view = transcriptItemOf(item)
    if (view.kind === "tool_call") toolCallIds.add(view.toolCallId)
    const lines = transcriptSection(view)
    if (lines.length === 0) continue
    const section = lines.join("\n")
    if (sections.length > 0) length += SECTION_GAP.length
    starts.push(length)
    sections.push(section)
    length += section.length
  }
  const text = { sections, starts, length, toolCallIds }
  transcriptTexts.set(items, text)
  return text
}

function sectionAt(text: TranscriptText, position: number) {
  let low = 0
  let high = text.starts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((text.starts[middle] ?? 0) <= position) low = middle
    else high = middle - 1
  }
  return low
}

function textBetween(text: TranscriptText, from: number, to: number) {
  const start = Math.max(0, Math.min(from, text.length))
  const end = Math.max(start, Math.min(to, text.length))
  if (start === end) return ""
  const first = sectionAt(text, start)
  const last = sectionAt(text, end - 1)
  const joined = text.sections.slice(first, last + 1).join(SECTION_GAP)
  const offset = text.starts[first] ?? 0
  return joined.slice(start - offset, end - offset)
}

function windowStart(text: TranscriptText, wanted: number) {
  const start = Math.max(0, wanted)
  return /[\uDC00-\uDFFF]/.test(textBetween(text, start, start + 1))
    ? start + 1
    : start
}

function transcriptPage(text: TranscriptText, offset: number) {
  const start = Math.min(offset, text.length)
  const limit = Math.min(text.length, start + TASK_QUERY_RESULT_PAGE_LENGTH)
  const end =
    limit < text.length &&
    /[\uD800-\uDBFF]/.test(textBetween(text, limit - 1, limit))
      ? limit - 1
      : limit
  return {
    text: textBetween(text, start, end),
    offset: start,
    nextOffset: end < text.length ? end : null,
  }
}

function transcriptQuery(input: {
  readonly dependencies: ReadTaskDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly target: TaskView
  readonly offset: number | undefined
}) {
  return Effect.gen(function* () {
    const transcripts = input.dependencies.transcripts
    const reader = input.invocation.task
    const items = yield* transcripts.read({
      taskId: input.target.taskId,
      personId: reader.identity.personId,
    })
    yield* transcripts.recordRead({
      taskId: reader.taskId,
      spaceId: reader.identity.spaceId,
      fromTaskId: input.target.taskId,
    })
    const text = transcriptTextOf(items)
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
        windowStart(text, text.length - TASK_QUERY_RESULT_PAGE_LENGTH),
    )
    return {
      running,
      text: page.text,
      length: text.length,
      offset: page.offset,
      previousOffset:
        page.offset === 0
          ? null
          : windowStart(text, page.offset - TASK_QUERY_RESULT_PAGE_LENGTH),
      nextOffset: page.nextOffset,
    }
  })
}

export function readTaskCallableHandler(dependencies: ReadTaskDependencies) {
  return (invocation: TaskPublishedToolInvocationInput) =>
    Effect.gen(function* () {
      const request = yield* Schema.decodeUnknownEffect(ReadTaskInputSchema)(
        invocation.arguments,
        { onExcessProperty: "error" },
      ).pipe(
        Effect.mapError(
          (cause) => new Error("read_task's input is invalid.", { cause }),
        ),
      )
      if (request.releaseRef !== undefined && request.transcript === true)
        return yield* Effect.fail(
          new Error("Name either releaseRef or transcript, not both."),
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
      if (
        request.transcript === true &&
        (request.cursor != null || request.limit !== undefined)
      )
        return yield* Effect.fail(
          new Error(
            "cursor and limit page a task's entries: page a transcript by offset.",
          ),
        )
      if (
        request.value !== undefined ||
        (request.offset !== undefined && request.transcript !== true)
      )
        return yield* Effect.fail(
          new Error(
            "value and offset read a dependency result or a transcript: name its releaseRef or transcript.",
          ),
        )
      const target = yield* readTarget({
        invocation,
        dependencies,
        text: request.taskId,
      })
      if (request.transcript === true) {
        const read = yield* transcriptQuery({
          dependencies,
          invocation,
          target,
          offset: request.offset,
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
      const page = yield* paginate({
        taskId: target.taskId,
        entries: yield* rootEntries({ dependencies, invocation, target }),
        cursor: request.cursor ?? null,
        limit: request.limit ?? READ_ROOT_PAGE,
      })
      const away = yield* dependencies.away(target)
      const output = yield* Schema.decodeUnknownEffect(ReadTaskOutputSchema)(
        {
          kind: "task",
          taskRef: { kind: "task", taskId: target.taskId },
          shortId: target.shortId,
          title: target.title,
          status: target.status,
          away: Option.getOrUndefined(away),
          goal: target.goalContent,
          goalRevision: target.goal.revision,
          entries: page.entries,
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
