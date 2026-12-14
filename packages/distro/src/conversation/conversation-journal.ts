import { answeredFilesOf } from "#outer/conversation/task-answered-files"
import { sha256Hex } from "#outer/crypto/hash"
import { PairedUploadService } from "#outer/apps/paired-upload-service"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { handedFilesOf } from "#outer/conversation/task-message-files"
import {
  inlinedFileText,
  inlinesFileText,
  type MessageFile,
  messageFileNameIn,
  type TurnAttachedFile,
  TurnAttachedFileSchema,
  uploadOfPart,
} from "#outer/conversation/turn-attachments"
import { storedTask } from "#outer/task/composition/task-delivery"
import type { JournalPersonAuthor } from "#outer/journal/journal-service"
import {
  type MessageDelivered,
  type ConversationMessageReacted,
  type PersonMessagePartReacted,
  type MessageSent,
  type MessageSentContent,
  MessageSentContentSchema,
} from "@outer/gate/contracts/message-send"
import {
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
  type FleetFactJsonValue,
  type FleetFactRef,
} from "@outer/gate/contracts/fleet-fact"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import {
  type ModelJsonObject,
  type ModelRequest,
  type ModelResponse,
} from "@outer/gate/contracts/model"
import {
  type TaskOrigin,
  type TaskTurn,
  TaskTurnSchema,
} from "@outer/gate/contracts/task"
import type { TurnSender } from "@outer/gate/contracts/turn-from"
import {
  type ReceivingTask,
  stampTurnFrom,
} from "#outer/conversation/turn-from"
import { turnWithoutTypedByPerson } from "#outer/conversation/typed-by-person"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_TASK_CONVERSATION_ENTRY } from "@outer/gate/contracts/runtime-rpc"
import {
  canonicalJson,
  type CanonicalJsonEncoder,
  makeCanonicalJsonEncoder,
} from "@outer/utils/canonical-json"
import {
  Cause,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
  type Types,
} from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { publishToTaskSpaceReaders } from "#outer/spaces/space-reader-events"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { readTaskReadRestriction } from "#outer/task/core/read-restriction-record"
import { eq } from "drizzle-orm"
import { createEvidenceBackedRuntimeEvent } from "#outer/task/composition/runtime-events"
import {
  conversationHarnessHeadKind,
  conversationModelCallKind,
  conversationToolIntentKind,
  messageDeliveredKind,
  messagePartReactedKind,
  messageReactedKind,
  messageSentKind,
  conversationToolCallKind,
  conversationTurnKind,
} from "#outer/conversation/conversation-kinds"
import {
  type ConversationToolCall,
  type ConversationHarnessHead,
  ConversationToolCallSchema,
  ConversationToolIntentSchema,
} from "#outer/conversation/conversation-values"
import {
  journalCommandId,
  journalDigest,
  journalSpaceScope,
  type JournalEntry,
} from "#outer/journal/entry"
import { Journal, type JournalCommitError } from "#outer/journal/journal"
import { JournalReader } from "#outer/journal/read"
import type { JournalKind } from "#outer/journal/registry"
import {
  type ConversationPlace,
  ConversationJournalError,
  ConversationReader,
  journalEntryEvidenceRef,
  journalError,
  jsonValue,
  type ToolCallOutputs,
  toolCallId,
  turnExtras,
  turnFrame,
} from "#outer/conversation/conversation-reader"
import * as Crypto from "@outer/utils/crypto"

export type ConversationJournalApi = {
  readonly commitMessageReacted: (input: {
    readonly value: ConversationMessageReacted | PersonMessagePartReacted
    readonly author: JournalPersonAuthor
    readonly targetEntryId?: string
  }) => Effect.Effect<JournalEntry, ConversationJournalError>
  readonly turnCauses: (input: {
    readonly place: ConversationPlace
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<FleetFactRef>, ConversationJournalError>
  readonly commitTurn: (input: {
    readonly taskId: string
    readonly turn: TaskTurnDraft
    readonly from: TurnSender
    readonly receiving: ReceivingTask
    readonly author: JournalPersonAuthor
    readonly itemId?: string
    readonly place?: ConversationPlace
    readonly files?: ReadonlyArray<MessageFile>
  }) => Effect.Effect<JournalEntry, ConversationJournalError>
  readonly commitMessageSent: (input: {
    readonly value: MessageSent
    readonly content: MessageSentContent
    readonly attached: ReadonlyArray<JournalContentObject>
    readonly author: JournalPersonAuthor
  }) => Effect.Effect<JournalEntry, ConversationJournalError>
  readonly commitMessageDelivered: (input: {
    readonly value: MessageDelivered
    readonly author: JournalPersonAuthor
  }) => Effect.Effect<JournalEntry, ConversationJournalError>
  readonly commitModelCall: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly turnIndex: number
    readonly request: ModelRequest
    readonly response: ModelResponse
    readonly context: ReadonlyArray<string>
    readonly author: JournalPersonAuthor
  }) => Effect.Effect<JournalEntry, ConversationJournalError>
  readonly modelRequestDigest: (
    request: ModelRequest,
  ) => Effect.Effect<string, ConversationJournalError>
  readonly commitToolCall: (input: {
    readonly value: ConversationToolCall
    readonly inputs: ModelJsonObject
    readonly outputs: ToolCallOutputs
  }) => Effect.Effect<JournalEntry, ConversationJournalError>
  readonly commitHarnessHead: (
    input: ConversationHarnessHead,
  ) => Effect.Effect<JournalEntry, ConversationJournalError>
  readonly beginToolCall: (
    input: ToolCallRun,
  ) => Effect.Effect<
    "recorded" | "cut_off" | "database_cut_off" | "ran",
    ConversationJournalError
  >
  readonly beginDatabaseToolCall: (
    input: ToolCallRun,
  ) => Effect.Effect<void, ConversationJournalError>
  readonly endToolCall: (
    input: ToolCallRun,
  ) => Effect.Effect<void, ConversationJournalError>
  readonly attemptToolCalls: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly inFlightOnly?: boolean
  }) => Effect.Effect<ReadonlyArray<AttemptToolCall>, ConversationJournalError>
}

export type TaskTurnDraft = Omit<TaskTurn, "origin"> & {
  readonly origin: TaskOrigin
}

export type ToolCallRun = {
  readonly taskId: string
  readonly attemptId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly inputDigest?: string
  readonly place?: {
    readonly placeId: string
    readonly computerId: string
  }
}

export type AttemptToolCall = {
  readonly toolCallId: string
  readonly toolName: string
  readonly inputDigest?: string
  readonly ran: boolean
}

export class ConversationJournal extends EffectContext.Service<
  ConversationJournal,
  ConversationJournalApi
>()("@outer/distro/ConversationJournal") {}

const CONVERSATION_ENTRY_HINTS_MOST = 2_048
const conversationEntryKinds = new Map<string, string>()

export function conversationEntryKindHint(evidenceId: string) {
  return conversationEntryKinds.get(evidenceId)
}

function noteConversationEntryKind(evidenceId: string, kind: string) {
  conversationEntryKinds.set(evidenceId, kind)
  if (conversationEntryKinds.size > CONVERSATION_ENTRY_HINTS_MOST) {
    const oldest = conversationEntryKinds.keys().next()
    if (!oldest.done) conversationEntryKinds.delete(oldest.value)
  }
}

export const conversationJournalLayer = Layer.effect(
  ConversationJournal,
  Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const database = yield* SqliteGatewayDatabase
    const journal = yield* Journal
    const reader = yield* JournalReader
    const crypto = yield* Crypto.Crypto
    const verifier = yield* FleetEd25519Verifier
    const eventBus = yield* Effect.serviceOption(GatewayEventBus)
    const uploads = yield* Effect.serviceOption(PairedUploadService)
    const fileStore = yield* Effect.serviceOption(MessageFileStore)

    const announce = (input: {
      readonly place: ConversationPlace
      readonly taskId: string
      readonly entry: JournalEntry
    }) =>
      Option.match(eventBus, {
        onNone: () => Effect.void,
        onSome: (bus) =>
          afterSqliteTransactionCommit(
            Effect.suspend(() => {
              const ref = journalEntryEvidenceRef({
                taskId: input.taskId,
                entryId: input.entry.entryId,
              })
              noteConversationEntryKind(ref.evidenceId, input.entry.kind)
              return publishToTaskSpaceReaders({
                database,
                reader,
                bus,
                taskId: input.taskId,
                event: ({ personId, spaceId }) =>
                  createEvidenceBackedRuntimeEvent({
                    personId,
                    type: RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
                    source: "journal",
                    eventKind: "evidence",
                    taskId: input.taskId,
                    spaceId,
                    evidenceRefs: [ref],
                  }),
              })
            }).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      `Conversation entry ${input.entry.entryId} was committed but its live update was not published.`,
                      cause,
                    ),
              ),
            ),
            database,
            `task-conversation-entry:${input.entry.entryId}`,
          ),
      })

    const commit = (input: {
      readonly place: ConversationPlace
      readonly taskId: string
      readonly kind: JournalKind
      readonly idempotencyKey: string
      readonly input: FleetFactJsonValue
      readonly author: JournalPersonAuthor
      readonly value: FleetFactJsonValue
      readonly content: Effect.Effect<
        ReadonlyArray<JournalContentObject>,
        JournalCommitError | ConversationJournalError
      >
      readonly causes: ReadonlyArray<FleetFactRef>
      readonly valueWith?: (
        content: ReadonlyArray<JournalContentObject>,
      ) => Effect.Effect<FleetFactJsonValue, ConversationJournalError>
      readonly encoder?: CanonicalJsonEncoder
      readonly announced?: false
    }) =>
      journal
        .commit<JournalCommitError | ConversationJournalError, Crypto.Crypto>({
          ...(input.encoder === undefined ? {} : { encoder: input.encoder }),
          owner: input.place.owner,
          stream: {
            family: "task",
            objectId: input.taskId,
            spaceId: input.place.spaceId,
          },
          kind: input.kind.kind,
          subject: input.taskId,
          idempotencyKey: input.idempotencyKey,
          input: input.input,
          author: input.author,
          decide: Effect.gen(function* () {
            const content = yield* input.content
            return [
              {
                kind: input.kind,
                value:
                  input.valueWith === undefined
                    ? input.value
                    : yield* input.valueWith(content),
                changes: [],
                causes: input.causes,
                content,
              },
            ]
          }),
        })
        .pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.flatMap((result) => {
            const entry = result.entries[0]
            if (entry === undefined)
              return Effect.fail(
                new ConversationJournalError({
                  code: "commit_failed",
                  message: `The ${input.kind.kind} commit recorded no entry.`,
                }),
              )
            return result.status === "committed" && input.announced !== false
              ? announce({
                  place: input.place,
                  taskId: input.taskId,
                  entry,
                }).pipe(Effect.as(entry))
              : Effect.succeed(entry)
          }),
          Effect.mapError((cause) =>
            cause instanceof ConversationJournalError
              ? cause
              : new ConversationJournalError({
                  code: "commit_failed",
                  message: `The ${input.kind.kind} entry could not be committed: ${cause.message}`,
                  cause,
                }),
          ),
        )

    const causeOf = (entryId: string): FleetFactRef => ({
      factId: entryId,
      payloadDigest: entryId,
    })

    const filesHeldBy = (taskId: string) =>
      Effect.gen(function* () {
        const task = yield* storedTask(database, taskId).pipe(
          Effect.mapError(
            journalError(
              "read_failed",
              `Task ${taskId} could not be read to name its message's files.`,
            ),
          ),
        )
        const own = yield* conversations.attachedFiles({ taskId })
        const answered = yield* answeredFilesOf(database, taskId).pipe(
          Effect.mapError(
            journalError(
              "read_failed",
              `Task ${taskId}'s answered files could not be read.`,
            ),
          ),
        )
        return [
          ...(Option.isNone(task) ? [] : handedFilesOf(task.value)),
          ...own,
          ...answered,
        ]
      })

    const attachedFiles = (input: {
      readonly taskId: string
      readonly submission: TaskTurn["submission"]
      readonly carried: ReadonlyArray<MessageFile>
      readonly personId: string
      readonly spaceId: string
    }) =>
      Effect.gen(function* () {
        const uploaded = input.submission.parts.flatMap((part) =>
          Option.toArray(uploadOfPart(part)),
        )
        if (
          Option.isNone(fileStore) ||
          (uploaded.length === 0 && input.carried.length === 0)
        )
          return []
        const store = fileStore.value
        const stored = (message: string) =>
          Effect.mapError(journalError("content_invalid", message))
        const taken: Array<Pick<MessageFile, "name" | "sha256">> = [
          ...(yield* filesHeldBy(input.taskId)),
        ]
        const attached: Array<TurnAttachedFile> = []
        const attach = (file: {
          readonly fileName: string
          readonly mediaType: string
          readonly sha256: string
          readonly sizeBytes: number
          readonly reference?: string
        }) =>
          Effect.gen(function* () {
            const name = messageFileNameIn({
              taken,
              fileName: file.fileName,
              sha256: file.sha256,
            })
            if (
              attached.some(
                (held) => held.name === name && held.sha256 === file.sha256,
              )
            )
              return
            const text = inlinesFileText(file)
              ? yield* store.held(file).pipe(
                  Effect.flatMap((bytes) =>
                    Option.isNone(bytes)
                      ? Effect.succeed(Option.none<string>())
                      : inlinedFileText({
                          mediaType: file.mediaType,
                          bytes: bytes.value,
                        }),
                  ),
                )
              : Option.none<string>()
            taken.push({ name, sha256: file.sha256 })
            const recorded: Types.Mutable<TurnAttachedFile> = {
              name,
              mediaType: file.mediaType,
              sizeBytes: file.sizeBytes,
              sha256: file.sha256,
            }
            if (file.reference !== undefined)
              recorded.reference = file.reference
            if (Option.isSome(text)) recorded.text = text.value
            attached.push(recorded)
          })
        for (const upload of uploaded) {
          if (Option.isNone(uploads)) continue
          const unreadable = `The attached upload ${upload.reference} could not be read.`
          const waiting = yield* uploads.value
            .attachedFile({
              uploadId: upload.uploadId,
              personId: input.personId,
              spaceId: input.spaceId,
              contentSha256: upload.contentSha256,
            })
            .pipe(stored(unreadable))
          if (Option.isNone(waiting)) continue
          yield* attach({
            fileName: upload.fileName,
            mediaType: upload.mediaType,
            sha256: upload.contentSha256,
            sizeBytes: waiting.value.sizeBytes,
            reference: upload.reference,
          })
        }
        for (const file of input.carried) {
          if (yield* store.has(file))
            yield* attach({
              fileName: file.name,
              mediaType: file.mediaType,
              sha256: file.sha256,
              sizeBytes: file.sizeBytes,
            })
        }
        return attached
      })

    const attachedContent = (attached: ReadonlyArray<TurnAttachedFile>) =>
      Effect.gen(function* () {
        const records: Array<JournalContentObject> = []
        const texts: Array<JournalContentObject> = []
        for (const { text, ...file } of attached) {
          const shown =
            text === undefined ? undefined : yield* journal.shownContent(text)
          if (shown !== undefined) texts.push(shown)
          const record = yield* Schema.encodeEffect(TurnAttachedFileSchema)(
            shown === undefined ? file : { ...file, textRef: shown.digest },
          ).pipe(
            Effect.mapError(
              journalError(
                "content_invalid",
                "A file attached to the turn is not an exact file record.",
              ),
            ),
            Effect.flatMap(jsonValue),
          )
          records.push(yield* journal.content(record))
        }
        return [...records, ...texts]
      })

    const turnCauses: ConversationJournalApi["turnCauses"] = (input) =>
      conversations
        .seen({
          place: input.place,
          reader: { kind: "person", personId: input.personId },
        })
        .pipe(Effect.map((seen) => seen.map(causeOf)))

    const commitTurn: ConversationJournalApi["commitTurn"] = (input) =>
      Effect.gen(function* () {
        const place =
          input.place ?? (yield* conversations.placeOfTask(input.taskId))
        const itemId = input.itemId ?? input.turn.turnId
        const from = yield* stampTurnFrom({
          database,
          receiving: input.receiving,
          sender: input.from,
        }).pipe(
          Effect.mapError(
            journalError(
              "read_failed",
              `Who sent the turn to Task ${input.taskId} could not be read.`,
            ),
          ),
        )
        const stamped: TaskTurn = {
          ...input.turn,
          origin: { ...input.turn.origin, from },
        }
        const turn = yield* Schema.encodeEffect(TaskTurnSchema)(stamped).pipe(
          Effect.mapError(
            journalError("content_invalid", "The turn is not an exact turn."),
          ),
        )
        const recorded = yield* Schema.encodeEffect(TaskTurnSchema)(
          turnWithoutTypedByPerson(stamped),
        ).pipe(
          Effect.mapError(
            journalError("content_invalid", "The turn is not an exact turn."),
          ),
        )
        const frame = yield* jsonValue(turnFrame(recorded))
        const submission = yield* jsonValue(recorded.submission)
        const extras = turnExtras(recorded)
        const attached = yield* attachedFiles({
          taskId: input.taskId,
          submission: recorded.submission,
          carried: input.files ?? [],
          personId: input.author.personId,
          spaceId: place.spaceId,
        })
        const causes = yield* turnCauses({
          place,
          personId: input.author.personId,
        })
        const turnFrameValue = yield* Schema.decodeUnknownEffect(
          Schema.Record(Schema.String, FleetFactJsonValueSchema),
        )(frame).pipe(
          Effect.mapError(
            journalError("content_invalid", "The turn frame is not JSON."),
          ),
        )
        const turnValue = (attachedDigests: ReadonlyArray<string>) =>
          conversationTurnKind
            .encode({
              rootId: place.rootId,
              taskId: input.taskId,
              turnId: turn.turnId,
              itemId,
              frame: turnFrameValue,
              ...(attachedDigests.length === 0
                ? {}
                : { attached: attachedDigests }),
            })
            .pipe(
              Effect.mapError(
                journalError("content_invalid", "The turn value is invalid."),
              ),
            )
        return yield* commit({
          place,
          taskId: input.taskId,
          kind: conversationTurnKind,
          idempotencyKey: itemId,
          input: yield* jsonValue({ taskId: input.taskId, itemId, turn }),
          author: input.author,
          value: yield* turnValue([]),
          ...(attached.length === 0
            ? {}
            : {
                valueWith: (content: ReadonlyArray<JournalContentObject>) =>
                  turnValue(
                    content
                      .slice(2, 2 + attached.length)
                      .map((object) => object.digest),
                  ),
              }),
          content: Effect.gen(function* () {
            const said = yield* journal.shownAsWritten(submission)
            if (extras === undefined && attached.length === 0) return [said]
            return [
              said,
              yield* journal.content(yield* jsonValue(extras ?? {})),
              ...(yield* attachedContent(attached)),
            ]
          }),
          causes,
        })
      })

    const commitMessageSent: ConversationJournalApi["commitMessageSent"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(input.value.taskId)
        const answered =
          input.value.replyTo === null
            ? undefined
            : yield* conversations.turn({
                taskId: input.value.taskId,
                turnId: input.value.replyTo,
              })
        const said = yield* Schema.encodeEffect(MessageSentContentSchema)(
          input.content,
        ).pipe(
          Effect.mapError(
            journalError("content_invalid", "The message is not exact."),
          ),
          Effect.flatMap(jsonValue),
        )
        const sentValue = (refs: ReadonlyMap<string, string>) =>
          messageSentKind
            .encode({
              ...input.value,
              files: input.value.files.map((file) =>
                file.ref === undefined
                  ? file
                  : { ...file, ref: refs.get(file.ref) ?? file.ref },
              ),
            })
            .pipe(
              Effect.mapError(
                journalError("content_invalid", "The sent message is invalid."),
              ),
            )
        const attachedAt = new Map(
          input.attached.map((object, at) => [object.digest, `attached:${at}`]),
        )
        return yield* commit({
          place,
          taskId: input.value.taskId,
          kind: messageSentKind,
          idempotencyKey: input.value.toolCallId,
          input: yield* jsonValue({
            value: yield* sentValue(attachedAt),
            said,
            attached: input.attached.map((object) => object.value),
          }),
          author: input.author,
          value: yield* sentValue(new Map()),
          valueWith: (content) =>
            sentValue(
              new Map(
                input.attached.flatMap((object, at) => {
                  const recorded = content[1 + at]
                  return recorded === undefined
                    ? []
                    : [[object.digest, recorded.digest] as const]
                }),
              ),
            ),
          content: Effect.all([
            journal.shownAsWritten(said),
            ...input.attached.map((object) => journal.content(object.value)),
          ]),
          causes:
            answered === undefined ? [] : [causeOf(answered.entry.entryId)],
        })
      })

    const commitMessageReacted: ConversationJournalApi["commitMessageReacted"] =
      (input) =>
        Effect.gen(function* () {
          const value = yield* (
            "target" in input.value
              ? messagePartReactedKind.encode(input.value)
              : messageReactedKind.encode(input.value)
          ).pipe(
            Effect.mapError(
              journalError("content_invalid", "The reaction is invalid."),
            ),
          )
          return yield* commit({
            place: yield* conversations.placeOfTask(input.value.taskId),
            taskId: input.value.taskId,
            kind:
              "target" in input.value
                ? messagePartReactedKind
                : messageReactedKind,
            idempotencyKey:
              "requestId" in input.value
                ? `person-reaction:${input.author.personId}:${input.value.requestId}`
                : input.value.toolCallId,
            input: value,
            author: input.author,
            value,
            content: Effect.succeed([]),
            causes:
              input.targetEntryId === undefined
                ? []
                : [causeOf(input.targetEntryId)],
          })
        })

    const commitMessageDelivered: ConversationJournalApi["commitMessageDelivered"] =
      (input) =>
        Effect.gen(function* () {
          const sent = yield* conversations.messageSent({
            taskId: input.value.taskId,
            toolCallId: input.value.toolCallId,
          })
          if (sent === undefined)
            return yield* new ConversationJournalError({
              code: "read_failed",
              message: `Task ${input.value.taskId} sent no message with tool call ${input.value.toolCallId}.`,
            })
          const value = yield* messageDeliveredKind
            .encode(input.value)
            .pipe(
              Effect.mapError(
                journalError("content_invalid", "The delivery is invalid."),
              ),
            )
          return yield* commit({
            place: yield* conversations.placeOfTask(input.value.taskId),
            taskId: input.value.taskId,
            kind: messageDeliveredKind,
            idempotencyKey: input.value.toolCallId,
            input: value,
            author: input.author,
            value,
            content: Effect.succeed([]),
            causes: [causeOf(sent.entry.entryId)],
          })
        })

    const modelRequestDigest: ConversationJournalApi["modelRequestDigest"] = (
      request,
    ) =>
      jsonValue(request).pipe(
        Effect.flatMap((value) =>
          journalDigest("outer.conversation.model-request.v1", value).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.mapError(
              journalError("content_invalid", "The request digest failed."),
            ),
          ),
        ),
      )

    const commitModelCall: ConversationJournalApi["commitModelCall"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(input.taskId)
        const requestDigest = yield* modelRequestDigest(input.request)
        const response = yield* jsonValue({
          content: input.response.content,
          toolCalls: input.response.toolCalls,
          stopReason: input.response.stopReason,
        })
        return yield* commit({
          place,
          taskId: input.taskId,
          kind: conversationModelCallKind,
          idempotencyKey: `${input.attemptId}:${input.turnIndex}`,
          input: { requestDigest },
          author: input.author,
          value: yield* conversationModelCallKind
            .encode({
              taskId: input.taskId,
              attemptId: input.attemptId,
              turnIndex: input.turnIndex,
              requestDigest,
              requestUnits: canonicalJson(input.request).length,
              usage: input.response.usage,
            })
            .pipe(
              Effect.mapError(
                journalError(
                  "content_invalid",
                  "The model call value is invalid.",
                ),
              ),
            ),
          content: Effect.all([journal.shownContent(response)]),
          causes: [...new Set(input.context)].map(causeOf),
        })
      })

    const commitHarnessHead: ConversationJournalApi["commitHarnessHead"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(input.taskId)
        const task = yield* database.db
          .select({ personId: taskRows.personId })
          .from(taskRows)
          .where(eq(taskRows.taskId, input.taskId))
          .get()
          .pipe(
            Effect.mapError(
              journalError(
                "place_missing",
                "The compacted Task could not be read.",
              ),
            ),
          )
        if (task === undefined)
          return yield* Effect.fail(
            new ConversationJournalError({
              code: "place_missing",
              message: `Task ${input.taskId} is not held on this computer.`,
            }),
          )
        const encoder = makeCanonicalJsonEncoder()
        return yield* commit({
          encoder,
          place,
          taskId: input.taskId,
          kind: conversationHarnessHeadKind,
          idempotencyKey: yield* sha256Hex([encoder.encode(input)]),
          input: yield* jsonValue(input),
          author: { kind: "runtime", personId: task.personId },
          value: yield* conversationHarnessHeadKind
            .encode(input)
            .pipe(
              Effect.mapError(
                journalError("content_invalid", "The harness head is invalid."),
              ),
            ),
          content: Effect.succeed([]),
          causes: [],
        })
      }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(
          journalError(
            "commit_failed",
            "The harness head could not be committed.",
          ),
        ),
      )

    const commitToolCall: ConversationJournalApi["commitToolCall"] = (input) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(input.value.taskId)
        const task = yield* database.db
          .select({ personId: taskRows.personId })
          .from(taskRows)
          .where(eq(taskRows.taskId, input.value.taskId))
          .get()
          .pipe(
            Effect.mapError(
              journalError("place_missing", "The Task could not be read."),
            ),
          )
        if (task === undefined)
          return yield* Effect.fail(
            new ConversationJournalError({
              code: "place_missing",
              message: `Task ${input.value.taskId} is not held on this computer.`,
            }),
          )
        const inputs = yield* jsonValue(input.inputs)
        const outputs = yield* jsonValue(input.outputs)
        const requested = yield* conversations.requestingModelCall(input.value)
        const encode = (value: typeof input.value) =>
          conversationToolCallKind
            .encode(value)
            .pipe(
              Effect.mapError(
                journalError(
                  "content_invalid",
                  "The tool call value is invalid.",
                ),
              ),
            )
        return yield* commit({
          place,
          taskId: input.value.taskId,
          kind: conversationToolCallKind,
          idempotencyKey: yield* toolCallId(input.value).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.mapError(
              journalError(
                "content_invalid",
                "The tool call identity could not be encoded.",
              ),
            ),
          ),
          input: yield* jsonValue({
            toolCallId: input.value.toolCallId,
            name: input.value.name,
            inputs,
          }),
          author: { kind: "runtime", personId: task.personId },
          value: yield* encode(input.value),
          valueWith: (content) =>
            Effect.gen(function* () {
              const restricted =
                (yield* readTaskReadRestriction(
                  database,
                  input.value.taskId,
                ).pipe(
                  Effect.mapError(
                    journalError(
                      "place_missing",
                      "The Task's read restriction could not be read.",
                    ),
                  ),
                )).length > 0
              const stored = content[1]
              return yield* encode(
                restricted && stored !== undefined
                  ? {
                      ...input.value,
                      result: { ...input.value.result, digest: stored.digest },
                    }
                  : input.value,
              )
            }),
          content: Effect.all([
            journal.shownContent(inputs),
            journal.shownContent(outputs),
          ]),
          causes:
            requested === undefined ? [] : [causeOf(requested.entry.entryId)],
        })
      })

    const toolRunRecorded = (input: {
      readonly place: ConversationPlace
      readonly run: ToolCallRun
      readonly phase: "intent" | "database" | "result"
    }) =>
      Effect.gen(function* () {
        const commandId = yield* journalCommandId({
          kind: conversationToolIntentKind.kind,
          subject: input.run.taskId,
          idempotencyKey: yield* toolCallId({
            ...input.run,
            phase: input.phase,
          }).pipe(Effect.provideService(FleetEd25519Verifier, verifier)),
        }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
        const items = yield* reader.command({
          reader: { kind: "task", taskId: input.run.taskId },
          scope: journalSpaceScope(input.place.spaceId),
          group: "conversation",
          subject: input.run.taskId,
          commandId,
        })
        return items.length > 0
      }).pipe(
        Effect.mapError(
          journalError(
            "read_failed",
            `The run of tool call ${input.run.toolCallId} could not be read.`,
          ),
        ),
      )

    const commitToolRun = (input: {
      readonly place: ConversationPlace
      readonly run: ToolCallRun
      readonly phase: "intent" | "database" | "result"
    }) =>
      Effect.gen(function* () {
        const value = yield* jsonValue({ ...input.run, phase: input.phase })
        const task = yield* database.db
          .select({ personId: taskRows.personId })
          .from(taskRows)
          .where(eq(taskRows.taskId, input.run.taskId))
          .get()
          .pipe(
            Effect.mapError(
              journalError("place_missing", "The Task could not be read."),
            ),
          )
        if (task === undefined)
          return yield* Effect.fail(
            new ConversationJournalError({
              code: "place_missing",
              message: `Task ${input.run.taskId} is not held on this computer.`,
            }),
          )
        return yield* commit({
          place: input.place,
          taskId: input.run.taskId,
          kind: conversationToolIntentKind,
          idempotencyKey: yield* toolCallId({
            ...input.run,
            phase: input.phase,
          }).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.mapError(
              journalError(
                "content_invalid",
                "The tool call identity could not be encoded.",
              ),
            ),
          ),
          input: value,
          author: { kind: "runtime", personId: task.personId },
          value: yield* conversationToolIntentKind
            .encode({ ...input.run, phase: input.phase })
            .pipe(
              Effect.mapError(
                journalError(
                  "content_invalid",
                  "The tool call run is invalid.",
                ),
              ),
            ),
          content: Effect.succeed([]),
          causes: [],
          announced: false,
        })
      })

    const beginToolCall: ConversationJournalApi["beginToolCall"] = (run) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(run.taskId)
        if (yield* toolRunRecorded({ place, run, phase: "intent" }))
          return (yield* toolRunRecorded({ place, run, phase: "database" }))
            ? ("database_cut_off" as const)
            : (yield* toolRunRecorded({ place, run, phase: "result" }))
              ? ("ran" as const)
              : ("cut_off" as const)
        yield* commitToolRun({ place, run, phase: "intent" })
        return "recorded" as const
      })

    const beginDatabaseToolCall: ConversationJournalApi["beginDatabaseToolCall"] =
      (run) =>
        Effect.gen(function* () {
          const place = yield* conversations.placeOfTask(run.taskId)
          if (yield* toolRunRecorded({ place, run, phase: "database" })) return
          yield* commitToolRun({ place, run, phase: "database" })
        })

    const attemptToolCalls: ConversationJournalApi["attemptToolCalls"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(input.taskId)
        const history = yield* reader.history({
          reader: { kind: "task", taskId: input.taskId },
          scope: journalSpaceScope(place.spaceId),
          group: "conversation",
          subject: input.taskId,
          kinds: input.inFlightOnly
            ? [conversationToolIntentKind.kind, conversationToolCallKind.kind]
            : [conversationToolIntentKind.kind],
        })
        const returned = new Set<string>()
        const calls = new Map<string, AttemptToolCall>()
        for (const item of history) {
          if (item.status !== "read") continue
          if (item.entry.kind === conversationToolCallKind.kind) {
            const result = yield* Schema.decodeUnknownEffect(
              ConversationToolCallSchema,
            )(item.entry.value)
            if (
              result.attemptId === input.attemptId &&
              result.status === "completed" &&
              result.result.recorded
            )
              returned.add(result.toolCallId)
            continue
          }
          if (item.entry.kind !== conversationToolIntentKind.kind) continue
          const run = yield* Schema.decodeUnknownEffect(
            ConversationToolIntentSchema,
          )(item.entry.value)
          if (run.attemptId === input.attemptId)
            calls.set(run.toolCallId, {
              toolCallId: run.toolCallId,
              toolName: run.toolName,
              inputDigest:
                calls.get(run.toolCallId)?.inputDigest ?? run.inputDigest,
              ran:
                run.phase === "result" ||
                calls.get(run.toolCallId)?.ran === true,
            })
        }
        if (input.inFlightOnly)
          for (const [id, call] of calls)
            if (call.ran && returned.has(id.replace(/:bridge:[0-9]+$/u, "")))
              calls.delete(id)
        return [...calls.values()]
      }).pipe(
        Effect.mapError(
          journalError(
            "read_failed",
            `The tool calls of Attempt ${input.attemptId} could not be read.`,
          ),
        ),
      )

    const endToolCall: ConversationJournalApi["endToolCall"] = (run) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(run.taskId)
        yield* commitToolRun({ place, run, phase: "result" })
      })

    return ConversationJournal.of({
      turnCauses,
      commitTurn,
      commitMessageSent,
      commitMessageDelivered,
      commitMessageReacted,
      commitModelCall,
      modelRequestDigest,
      commitToolCall,
      commitHarnessHead,
      beginToolCall,
      beginDatabaseToolCall,
      attemptToolCalls,
      endToolCall,
    })
  }),
)
