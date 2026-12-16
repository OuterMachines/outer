import { startedFromRoot } from "#outer/task/core/started-from"
import type { TaskView } from "@outer/gate/contracts/task"
import type { GatewayEventBusApi } from "@outer/gate"
import type { MessageInput } from "#outer/task/invocation/scheduler-contracts"
import {
  makeReplyTypingPublisher,
  type ReplyTypingExplicitDestination,
} from "#outer/conversation/reply-typing"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import type { NetworkOptionsView } from "@outer/gate/contracts/network-option"
import {
  parseMessageEmbeds,
  type MessageEmbedItem,
} from "@outer/gate/contracts/message-embeds"
import {
  type MessageDestination,
  type MessageFile,
  type MessageSendInput,
  MessageSendInputSchema,
  type MessageSentContent,
  type MessageSentFile,
  SEND_MESSAGE_TOOL,
  SPACE_CONVERSATION_TARGET,
  StoredFileReferenceSchema,
  toolFilePathInTaskFolder,
} from "@outer/gate/contracts/message-send"
import {
  ARTIFACT_MEDIA_TYPE,
  ARTIFACTS_DIRECTORY,
  artifactFileName,
  artifactOf,
} from "@outer/gate/contracts/artifact"
import { ArtifactInvalid } from "@outer/artifact-runtime/compile"
import {
  passesQuestionOn,
  QUESTION_PAYLOAD_KEY,
  questionFieldRefusal,
  type QuestionOrReference,
  QuestionSchema,
  QUESTION_SHOWN_FIELD_KINDS,
  questionShownToPerson,
} from "@outer/gate/contracts/question"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import {
  explainedSchemaRefusal,
  strictDecode,
  taskVerbRefusal,
} from "#outer/task/composition/schema-refusal"
import { OuterTaskToolNames } from "@outer/gate/contracts/task-tools"
import { personLineThread } from "#outer/conversation/person-line"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, sql } from "drizzle-orm"
import { outerIngressArrivals } from "#outer/database/ingress-arrival-schema"
import {
  Clock,
  Data,
  Duration,
  Effect,
  Option,
  Predicate,
  Schema,
  type Scope,
  type Types,
} from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  type AskHolds,
  askParent,
  askPerson,
  passQuestionUp,
  receivedHeldAsk,
  sourceAttemptOf,
  type TaskQuestionVerbDependencies,
  toolCallOf,
} from "#outer/task/composition/task-questions"
import {
  parentTaskIdOf,
  takesQuestionTurn,
} from "#outer/task/core/question-rise"
import type { TaskQuestionDependencies } from "#outer/task/emission/ports"
import {
  ConversationJournal,
  type ConversationJournalApi,
} from "#outer/conversation/conversation-journal"
import {
  CHANNEL_SEND_COMMAND,
  channelSendCommandId,
} from "#outer/conversation/conversation-kinds"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { stoppedAwayOrGivenUp } from "#outer/task/core/away-stop"
import {
  messagesSentByAttempts,
  sameDestination,
  setAsideAnswersTo,
} from "#outer/conversation/attempt-sent-messages"
import { executionInputs } from "#outer/execution-core/schema"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"
import {
  IngressArrivalRepository,
  type IngressArrivalRepositoryApi,
} from "#outer/ingress/arrival-repository"
import { sourceArrivalOwnerPersonId } from "#outer/ingress/source-intake"
import { taskAdmissionAuthor } from "#outer/task/persistence/task-admission-author"
import { queueMemberDelivered } from "#outer/task/ingress/member-delivered"
import {
  originDelivery,
  storedTask,
} from "#outer/task/composition/task-delivery"
import {
  consumedInputsOfAttempt,
  lastAttemptsOf,
} from "#outer/execution-core/rows"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  LocalComputerIdentity,
  type LocalComputerIdentityApi,
} from "#outer/computers/local-computer-identity"
import {
  ConversationReader,
  type ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { JournalApi } from "#outer/journal/journal-service"
import type { StoredValuesApi } from "#outer/execution-core/stored-values"
import type { MessageFileStoreApi } from "#outer/conversation/message-file-store"
import {
  fileNameForMediaType,
  type MessageFile as MessageFileRecord,
  MessageFileSchema,
  mediaTypeOfFileName,
} from "#outer/conversation/turn-attachments"
import { readTaskArtifactListings } from "#outer/task/artifacts/task-artifacts"
import { handedFilesOf } from "#outer/conversation/task-message-files"
import { sinceChannelMessageSent } from "#outer/apps/channel-message-timing"
import type { OuterInteractionRepositoryApi } from "#outer/runtime/interaction-repository"
import type { OuterChannelRepositoryApi } from "#outer/runtime/channel-repository"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import type { TaskInteractionServiceApi } from "#outer/task/ingress/interaction-delivery"
import {
  publishChannelInteractionRequest,
  publishChannelMessage,
} from "#outer/task/emission/channel-runtime-delivery"
import type { TaskCallableInvocationOutput } from "#outer/task/invocation/scheduler"
import type { TaskQueryApi } from "#outer/task/queries/service"
import {
  linksAsText,
  resolveMessageLinks,
  textWithLinks,
} from "#outer/task/composition/message-links"
import type * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"

export type StagedSentFile = {
  readonly sha256: string
  readonly sizeBytes: number
  readonly publish: Effect.Effect<void, Error>
  readonly notice?: string
  readonly path?: string
}

export type UnfoundSentFile = {
  readonly unfound: true
  readonly linked: boolean
  readonly place?: string
}

export function unfoundFileReason(path: string, unfound: UnfoundSentFile) {
  const where =
    unfound.place === undefined
      ? "this Task's copy of the folder"
      : `this Task's folder in ${unfound.place}`
  return `${path} is not a file in ${where}${unfound.linked ? " (a link is never followed)" : ""}`
}

export type MessageSendDependencies = {
  readonly database: SqliteGatewayDatabaseService
  readonly journal: Pick<JournalApi, "content">
  readonly conversation: Pick<ConversationJournalApi, "commitMessageSent">
  readonly conversations: Pick<
    ConversationReaderApi,
    | "messageSent"
    | "messageDelivered"
    | "messageDeliveredEvenSetAside"
    | "messageTail"
    | "taskConversation"
    | "turn"
  >
  readonly questions: TaskQuestionDependencies | undefined
  readonly taskQueries: Pick<TaskQueryApi, "getTask" | "getTaskWithAttempt">
  readonly values: Option.Option<StoredValuesApi>
  readonly sentFiles: Option.Option<{
    readonly stage: (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly path: string
      readonly place?: string | undefined
      readonly mediaType: string
    }) => Effect.Effect<
      (StagedSentFile & { readonly mediaType: string }) | UnfoundSentFile,
      Error,
      Scope.Scope
    >
    readonly stageArtifact: (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly folder: string
      readonly slug: string
      readonly place?: string | undefined
    }) => Effect.Effect<
      StagedSentFile & { readonly title: string },
      Error | ArtifactInvalid,
      Scope.Scope
    >
    readonly store: Pick<MessageFileStoreApi, "held" | "has">
    readonly fetchMissing: (taskId: string) => Effect.Effect<void, Error>
    readonly recordRead: (input: {
      readonly taskId: string
      readonly spaceId: string
      readonly fromTaskId: string
    }) => Effect.Effect<void, Error, Crypto.Crypto>
  }>
  readonly interactionRecords: OuterInteractionRepositoryApi
  readonly interactions: Option.Option<TaskInteractionServiceApi>
  readonly channels: Option.Option<{
    readonly eventBus: GatewayEventBusApi
    readonly repository: OuterChannelRepositoryApi
  }>
  readonly delivering: Option.Option<ChannelSendDelivering>
  readonly wake?: Option.Option<
    (input: MessageInput) => Effect.Effect<void, Error>
  >
  readonly holds?: Option.Option<AskHolds>
  readonly spaceConversation?: Option.Option<
    (input: {
      readonly spaceId: string
      readonly personId: string
    }) => Effect.Effect<string | undefined, Error>
  >
  readonly networkOptions?: Option.Option<{
    readonly computers: (
      personId: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly computerId: string; readonly name: string }>,
      Error
    >
    readonly view: (input: {
      readonly personId: string
      readonly computerId: string
    }) => Effect.Effect<NetworkOptionsView, Error>
  }>
  readonly spacePlaces?: Option.Option<
    (input: {
      readonly spaceId: string
      readonly personId: string
    }) => Effect.Effect<
      ReadonlyArray<{
        readonly placeId: string
        readonly name: string
        readonly displayName: string
        readonly computer: {
          readonly computerId: string
          readonly name: string
        }
        readonly attached: boolean
        readonly attachable: boolean
      }>,
      Error
    >
  >
}

const FILE_FETCH_WAIT_MS = 120_000
const FILE_FETCH_FIRST_RETRY_MS = 1_000
const FILE_FETCH_LAST_RETRY_MS = 15_000

function broughtHere(input: {
  readonly store: Pick<MessageFileStoreApi, "has">
  readonly fetchMissing: (taskId: string) => Effect.Effect<void, Error>
  readonly file: MessageFileRecord
  readonly fromTaskId: string
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    let tries = 0
    let retry = FILE_FETCH_FIRST_RETRY_MS
    let failure: string | undefined
    while (true) {
      tries += 1
      const fetched = yield* Effect.result(input.fetchMissing(input.fromTaskId))
      if (fetched._tag === "Failure") failure = fetched.failure.message
      if (yield* input.store.has(input.file)) {
        if (tries > 1)
          yield* Effect.logInfo(
            "A file a message names was brought from the computer that holds it after it was away.",
            {
              code: "message_file_brought",
              taskId: input.taskId,
              fromTaskId: input.fromTaskId,
              file: input.file.name,
              tries,
              waitedMs: (yield* Clock.currentTimeMillis) - startedAt,
            },
          )
        return true
      }
      const left =
        startedAt + FILE_FETCH_WAIT_MS - (yield* Clock.currentTimeMillis)
      if (left <= 0) break
      yield* Effect.sleep(Duration.millis(Math.min(retry, left)))
      retry = Math.min(retry * 2, FILE_FETCH_LAST_RETRY_MS)
    }
    yield* Effect.logWarning(
      "A file a message names could not be brought from the computer that holds it, so the message was not sent.",
      {
        code: "message_file_unreachable",
        taskId: input.taskId,
        fromTaskId: input.fromTaskId,
        file: input.file.name,
        tries,
        waitedMs: (yield* Clock.currentTimeMillis) - startedAt,
        ...(failure === undefined ? {} : { cause: failure }),
      },
    )
    return false
  })
}

function refusal(message: string) {
  return taskVerbRefusal(message)
}

class ChannelSendWaitsForChannel extends Data.TaggedError(
  "ChannelSendWaitsForChannel",
)<{ readonly message: string }> {}

function waitsForChannel(entryId: string, thread: string) {
  return Effect.fail(
    new ChannelSendWaitsForChannel({
      message: `Message ${entryId} waits for a connected channel that owns thread ${thread}.`,
    }),
  )
}

export function originConversation<E>(input: {
  readonly task: StoredTask
  readonly taskQueries: {
    readonly getTask: (
      taskId: string,
    ) => Effect.Effect<Option.Option<StoredTask>, E>
  }
}) {
  return originDelivery(input).pipe(
    Effect.map(
      (origin): MessageDestination =>
        Option.isSome(origin)
          ? {
              kind: "channel",
              channel: origin.value.delivery.channel,
              thread: origin.value.delivery.thread,
            }
          : { kind: "conversation", taskId: input.task.taskId },
    ),
  )
}

export function answerDestination(input: {
  readonly deps: Pick<
    MessageSendDependencies,
    "database" | "taskQueries" | "conversations"
  >
  readonly task: StoredTask
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const origin = yield* originConversation({
      task: input.task,
      taskQueries: input.deps.taskQueries,
    })
    if (origin.kind === "conversation") return origin
    const answering = (yield* consumedInputsOfAttempt(input.attemptId).pipe(
      Effect.provideService(SqliteGatewayDatabase, input.deps.database),
    )).findLast((consumed) => consumed.kind === "turn")
    if (answering === undefined) return origin
    const answered = yield* input.deps.conversations.turn({
      taskId: input.task.taskId,
      turnId: answering.ref,
    })
    const inApp =
      answered !== undefined &&
      answered.turn !== null &&
      answered.entry.author.kind === "person" &&
      answered.turn.origin.from.kind !== "channel"
    return inApp
      ? ({
          kind: "conversation",
          taskId: input.task.taskId,
        } satisfies MessageDestination)
      : origin
  })
}

function userOf(database: SqliteGatewayDatabaseService, taskId: string) {
  return database.db
    .select({ personId: taskRows.personId })
    .from(taskRows)
    .where(eq(taskRows.taskId, taskId))
    .get()
    .pipe(Effect.map((row) => row?.personId))
}

export function channelSendersFor(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly channel: string
  readonly thread: string
}) {
  return Effect.gen(function* () {
    const sender = yield* userOf(input.database, input.task.taskId)
    const own = sender === undefined ? [] : [sender]
    const origin = yield* originConversation({
      task: input.task,
      taskQueries: { getTask: (taskId) => storedTask(input.database, taskId) },
    })
    if (
      origin.kind !== "channel" ||
      origin.channel !== input.channel ||
      origin.thread !== input.thread
    )
      return own
    const chatAuthor = yield* userOf(input.database, input.task.rootRef.taskId)
    return [
      ...new Set([...own, ...(chatAuthor === undefined ? [] : [chatAuthor])]),
    ]
  })
}

function holdsArrivalOnThread(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly personId: string
  readonly channel: string
  readonly thread: string
}) {
  return input.database.db
    .select({ arrivalId: outerIngressArrivals.arrivalId })
    .from(outerIngressArrivals)
    .where(
      and(
        eq(
          outerIngressArrivals.ownerPrincipalRef,
          `principal:person:${input.personId}`,
        ),
        eq(outerIngressArrivals.subject, input.thread),
        sql`json_extract(${outerIngressArrivals.arrivalJson}, '$.source.bundle') = ${input.channel}`,
      ),
    )
    .limit(1)
    .get()
    .pipe(Effect.map((row) => row !== undefined))
}

type ChannelSendDelivering = {
  readonly arrivals: IngressArrivalRepositoryApi
  readonly localComputer: LocalComputerIdentityApi
}

function deliveringSenders(input: {
  readonly delivering: ChannelSendDelivering
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly entry: {
    readonly writtenBy: { readonly computer: { readonly computerId: string } }
  }
  readonly destination: Extract<
    MessageDestination,
    { readonly kind: "channel" }
  >
}) {
  return Effect.gen(function* () {
    const local = yield* input.delivering.localComputer.current()
    const committedHere =
      input.entry.writtenBy.computer.computerId === local.computerId
    const delivery = Option.filter(
      yield* originDelivery({
        task: input.task,
        taskQueries: {
          getTask: (taskId) => storedTask(input.database, taskId),
        },
      }),
      (origin) =>
        origin.delivery.channel === input.destination.channel &&
        origin.delivery.thread === input.destination.thread,
    )
    const held = channelSendersFor({
      database: input.database,
      task: input.task,
      channel: input.destination.channel,
      thread: input.destination.thread,
    }).pipe(Effect.map(Option.some))
    if (Option.isNone(delivery)) {
      if (committedHere) return yield* held
      const person = yield* userOf(input.database, input.task.taskId)
      return person !== undefined &&
        (yield* holdsArrivalOnThread({
          database: input.database,
          personId: person,
          channel: input.destination.channel,
          thread: input.destination.thread,
        }))
        ? Option.some([person])
        : Option.none<ReadonlyArray<string>>()
    }
    const arrival = yield* input.delivering.arrivals.getArrival({
      arrivalId: delivery.value.delivery.arrivalId,
    })
    if (arrival === null) return Option.none<ReadonlyArray<string>>()
    if (committedHere) return yield* held
    const owner = sourceArrivalOwnerPersonId(arrival)
    if (
      owner === null ||
      arrival.source.bundle !== input.destination.channel ||
      arrival.subject !== input.destination.thread ||
      !(yield* authoredByPerson({
        database: input.database,
        personId: owner,
        carrier: delivery.value.carrier,
      }))
    )
      return Option.none<ReadonlyArray<string>>()
    return Option.some([owner])
  })
}

function authoredByPerson(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly personId: string
  readonly carrier: StoredTask
}) {
  return Effect.gen(function* () {
    const author = yield* taskAdmissionAuthor(
      input.database,
      input.carrier.taskId,
    )
    return author !== null && author.contextIdentityId === input.personId
  })
}

const MESSAGE_OUTBOUND_PREFIX = "message-sent:"

function messageOutboundId(input: {
  readonly taskId: string
  readonly toolCallId: string
}) {
  return `${MESSAGE_OUTBOUND_PREFIX}${encodeURIComponent(input.taskId)}/${encodeURIComponent(input.toolCallId)}`
}

function sendOfOutboundId(outboundId: string) {
  if (!outboundId.startsWith(MESSAGE_OUTBOUND_PREFIX)) return Option.none()
  const parts = outboundId.slice(MESSAGE_OUTBOUND_PREFIX.length).split("/")
  const [taskId, toolCallId] = parts
  return parts.length === 2 && taskId && toolCallId
    ? Option.some({
        taskId: decodeURIComponent(taskId),
        toolCallId: decodeURIComponent(toolCallId),
      })
    : Option.none()
}

const CHANNEL_FILE_OUTBOUND_PREFIX = "message-file:"

interface StagedChannelAttachment {
  readonly path: string
  readonly mimeType: string
  readonly fileName: string
}

function channelAttachments(
  files: ReadonlyArray<{
    readonly name: string
    readonly mediaType: string
    readonly sha256: string
  }>,
) {
  return Effect.gen(function* () {
    const store = yield* Effect.serviceOption(MessageFileStore)
    const fileSystem = yield* Effect.serviceOption(FileSystem)
    const path = yield* Effect.serviceOption(Path)
    if (
      files.length === 0 ||
      Option.isNone(store) ||
      Option.isNone(fileSystem) ||
      Option.isNone(path)
    )
      return []
    const { dataRoot } = yield* resolveOuterRuntimeRoots.pipe(
      Effect.provideService(Path, path.value),
    )
    return yield* Effect.forEach(files, (file) =>
      Effect.gen(function* () {
        const sizeBytes = yield* store.value.sizeOf(file.sha256)
        if (Option.isNone(sizeBytes)) return []
        const source = yield* store.value.file({
          sha256: file.sha256,
          sizeBytes: sizeBytes.value,
        })
        if (Option.isNone(source)) return []
        const directory = path.value.join(
          dataRoot,
          "channel-outbound",
          file.sha256.replace(/^sha256:/u, ""),
        )
        const rawBase = path.value.basename(file.name)
        const safeBase =
          rawBase === "" || rawBase === "." || rawBase === ".."
            ? "file"
            : rawBase
        const filePath = path.value.join(directory, safeBase)
        const tempPath = path.value.join(
          directory,
          `.${safeBase}.${crypto.randomUUID()}.tmp`,
        )
        yield* fileSystem.value.makeDirectory(directory, { recursive: true })
        yield* fileSystem.value.copyFile(source.value, tempPath).pipe(
          Effect.andThen(fileSystem.value.rename(tempPath, filePath)),
          Effect.onError(() =>
            fileSystem.value
              .remove(tempPath, { force: true })
              .pipe(Effect.ignore),
          ),
        )
        return [
          {
            sha256: file.sha256,
            attachment: {
              path: filePath,
              mimeType: file.mediaType,
              fileName: file.name,
            } satisfies StagedChannelAttachment,
          },
        ]
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            `A message's file ${file.name} could not be handed to its channel: ${String(cause)}`,
          ).pipe(Effect.as([])),
        ),
      ),
    ).pipe(Effect.map((handed) => handed.flat()))
  })
}

interface ChannelDispatchItem {
  readonly text?: string
  readonly attachment?: StagedChannelAttachment
}

const channelItemForEmbed = <
  File extends {
    readonly name: string
    readonly mediaType: string
    readonly sha256: string
  },
>(
  item: MessageEmbedItem<File>,
  bySha256: ReadonlyMap<string, StagedChannelAttachment>,
): ChannelDispatchItem => {
  const staged = bySha256.get(item.file.sha256)
  const caption = item.caption.trim()
  if (staged !== undefined) {
    return caption.length > 0
      ? { text: caption, attachment: staged }
      : { attachment: staged }
  }
  return { text: caption.length > 0 ? caption : item.file.name }
}

const ChannelSendPayloadSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  toolCallId: Schema.NonEmptyString,
})

type ChannelServices = {
  readonly eventBus: GatewayEventBusApi
  readonly repository: OuterChannelRepositoryApi
}

function publishRecordedChannelSend(input: {
  readonly conversations: Pick<
    ConversationReaderApi,
    "messageSent" | "messageDelivered"
  >
  readonly channels: Option.Option<ChannelServices>
  readonly delivering: ChannelSendDelivering
  readonly send: { readonly taskId: string; readonly toolCallId: string }
}) {
  return Effect.gen(function* () {
    const sent = yield* input.conversations.messageSent(input.send)
    if (sent === undefined)
      return yield* refusal(
        `Task ${input.send.taskId} recorded no message for tool call ${input.send.toolCallId}.`,
      )
    const destination = sent.value.destination
    if (
      destination.kind !== "channel" ||
      sent.content === null ||
      (yield* input.conversations.messageDelivered(input.send))
    )
      return yield* Effect.void
    const database = yield* SqliteGatewayDatabase
    const task = yield* storedTask(database, input.send.taskId)
    if (Option.isNone(task))
      return yield* refusal(`Task ${input.send.taskId} has no owner.`)
    const senders = yield* deliveringSenders({
      delivering: input.delivering,
      database,
      task: task.value,
      entry: sent.entry,
      destination,
    })
    if (Option.isNone(senders)) return yield* Effect.void
    const channels = input.channels
    const content = sent.content
    if (Option.isNone(channels))
      return yield* waitsForChannel(sent.entry.entryId, destination.thread)
    const stagedFiles = yield* channelAttachments(sent.files)
    const outboundId = messageOutboundId(input.send)
    const parsedEmbeds = parseMessageEmbeds(
      content.text,
      sent.files,
      content.links,
    )

    const dispatches: Array<ChannelDispatchItem> = []
    if (!parsedEmbeds.hasEmbeds) {
      const [firstStaged, ...restStaged] = stagedFiles
      dispatches.push({
        text: yield* textWithLinks(content.text, content.links),
        ...(firstStaged === undefined
          ? {}
          : { attachment: firstStaged.attachment }),
      })
      for (const more of restStaged) {
        dispatches.push({ attachment: more.attachment })
      }
    } else {
      const bySha256 = new Map(
        stagedFiles.map((entry) => [entry.sha256, entry.attachment] as const),
      )
      for (const segment of parsedEmbeds.segments) {
        switch (segment.kind) {
          case "text":
            dispatches.push({ text: segment.text })
            break
          case "embed":
            dispatches.push(channelItemForEmbed(segment.item, bySha256))
            break
          case "link": {
            const formatted = yield* linksAsText([segment.item.link])
            const caption = segment.item.caption.trim()
            const linkText =
              caption.length > 0 &&
              caption.toLowerCase() !==
                (segment.item.link.title ?? "").trim().toLowerCase()
                ? `${caption}\n${formatted}`
                : formatted
            const previous = dispatches.at(-1)
            if (
              previous !== undefined &&
              previous.text !== undefined &&
              previous.attachment === undefined
            ) {
              dispatches[dispatches.length - 1] = {
                text: `${previous.text}\n\n${linkText}`,
              }
            } else {
              dispatches.push({ text: linkText })
            }
            break
          }
          case "compare":
            for (const item of segment.items) {
              dispatches.push(channelItemForEmbed(item, bySha256))
            }
            break
        }
      }
      for (const unmatched of parsedEmbeds.unmatchedFiles) {
        const staged = bySha256.get(unmatched.sha256)
        if (staged !== undefined) dispatches.push({ attachment: staged })
      }
      if (parsedEmbeds.unmatchedLinks.length > 0) {
        let lastTextIndex = -1
        for (let i = dispatches.length - 1; i >= 0; i -= 1) {
          if (dispatches[i]?.text !== undefined) {
            lastTextIndex = i
            break
          }
        }
        if (lastTextIndex >= 0) {
          const target = dispatches[lastTextIndex]!
          dispatches[lastTextIndex] = {
            ...target,
            text: yield* textWithLinks(
              target.text ?? "",
              parsedEmbeds.unmatchedLinks,
            ),
          }
        } else {
          dispatches.push({
            text: yield* linksAsText(parsedEmbeds.unmatchedLinks),
          })
        }
      }
    }

    const [firstDispatch, ...restDispatches] = dispatches
    if (firstDispatch === undefined) return yield* Effect.void
    const outbound: Types.Mutable<
      Pick<
        Parameters<typeof publishChannelMessage>[0],
        "text" | "replyToMessageId" | "attachment"
      >
    > = {}
    if (firstDispatch.text !== undefined) outbound.text = firstDispatch.text
    if (firstDispatch.attachment !== undefined)
      outbound.attachment = firstDispatch.attachment
    if (sent.value.replyTo !== null)
      outbound.replyToMessageId = sent.value.replyTo
    const publisher = yield* Effect.findFirst(senders.value, (personId) =>
      publishChannelMessage({
        eventBus: channels.value.eventBus,
        channels: channels.value.repository,
        personId,
        chatJid: destination.thread,
        ...outbound,
        outboundId,
        source: SEND_MESSAGE_TOOL,
      }),
    )
    if (Option.isNone(publisher))
      return yield* waitsForChannel(sent.entry.entryId, destination.thread)
    yield* Effect.forEach(
      restDispatches,
      (more, index) => {
        const moreOutbound: Types.Mutable<
          Pick<
            Parameters<typeof publishChannelMessage>[0],
            "text" | "attachment"
          >
        > = {}
        if (more.text !== undefined) moreOutbound.text = more.text
        if (more.attachment !== undefined)
          moreOutbound.attachment = more.attachment
        return publishChannelMessage({
          eventBus: channels.value.eventBus,
          channels: channels.value.repository,
          personId: publisher.value,
          chatJid: destination.thread,
          ...moreOutbound,
          outboundId: `${CHANNEL_FILE_OUTBOUND_PREFIX}${outboundId}:${index + 1}`,
          source: SEND_MESSAGE_TOOL,
        })
      },
      { discard: true },
    )
    if (sent.value.request === null) return yield* Effect.void
    const request = yield* channelRequestFrame({
      database,
      requestTaskId: sent.value.request,
      chatJid: destination.thread,
    })
    if (Option.isSome(request))
      yield* publishChannelInteractionRequest({
        eventBus: channels.value.eventBus,
        channels: channels.value.repository,
        personId: publisher.value,
        chatJid: destination.thread,
        request: request.value,
        source: SEND_MESSAGE_TOOL,
      })
    return yield* Effect.void
  })
}

const RequestPresentationSchema = Schema.Struct({
  presentation: Schema.Struct({
    title: Schema.optional(Schema.String),
    message: Schema.String,
    options: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.NonEmptyString,
          label: Schema.NonEmptyString,
          description: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
  [QUESTION_PAYLOAD_KEY]: Schema.optional(QuestionSchema),
})

export function channelRequestFrame(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly requestTaskId: string
  readonly chatJid: string
}) {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select({
        interactionId: outerRequestTaskProjection.interactionId,
        status: outerRequestTaskProjection.status,
        payloadJson: outerRequestTaskProjection.payloadJson,
      })
      .from(outerRequestTaskProjection)
      .where(eq(outerRequestTaskProjection.requestTaskId, input.requestTaskId))
      .get()
    if (row === undefined || row.status !== "pending") return Option.none()
    const asked = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(RequestPresentationSchema),
    )(row.payloadJson)
    const options = asked.presentation.options ?? []
    const presentation = {
      ...(asked.presentation.title === undefined
        ? {}
        : { title: asked.presentation.title }),
      message: asked.presentation.message,
    }
    return Option.some(
      options.length > 0
        ? {
            kind: "question",
            requestId: row.interactionId,
            chatJid: input.chatJid,
            presentation: { ...presentation, options },
          }
        : {
            kind: "elicitation",
            requestId: row.interactionId,
            chatJid: input.chatJid,
            presentation,
            payload: {
              serverId: "outer",
              question: asked.question ?? {
                prompt: asked.presentation.message,
                fields: [{ kind: "text", id: "answer", label: "Answer" }],
              },
            },
          },
    )
  })
}

function dispatchChannelSends(input: {
  readonly conversations: Pick<
    ConversationReaderApi,
    "messageSent" | "messageDelivered"
  >
  readonly channels: Option.Option<ChannelServices>
  readonly delivering: ChannelSendDelivering
  readonly commandId?: string
}) {
  return dispatchOutbox({
    kind: CHANNEL_SEND_COMMAND,
    ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
    deliver: (command) =>
      Schema.decodeUnknownEffect(ChannelSendPayloadSchema)(
        command.payload,
      ).pipe(
        Effect.flatMap((send) =>
          command.commandId === channelSendCommandId(send)
            ? publishRecordedChannelSend({ ...input, send })
            : refusal("A channel send changed its recorded message."),
        ),
      ),
    recordOutcome: () => Effect.void,
    waitsUntilMadeDue: (cause) => cause instanceof ChannelSendWaitsForChannel,
  })
}

export function deliverChannelSends() {
  return Effect.gen(function* () {
    const eventBus = yield* Effect.serviceOption(GatewayEventBus)
    const repository = yield* Effect.serviceOption(OuterChannelRepository)
    return yield* dispatchChannelSends({
      conversations: yield* ConversationReader,
      delivering: {
        arrivals: yield* IngressArrivalRepository,
        localComputer: yield* LocalComputerIdentity,
      },
      channels:
        Option.isSome(eventBus) && Option.isSome(repository)
          ? Option.some({
              eventBus: eventBus.value,
              repository: repository.value,
            })
          : Option.none(),
    })
  })
}

export function recordChannelDelivery(input: {
  readonly personId: string
  readonly outboundId: string
  readonly platformMessageId: string
}) {
  return Effect.gen(function* () {
    const send = sendOfOutboundId(input.outboundId)
    if (Option.isNone(send)) return Option.none()
    const database = yield* SqliteGatewayDatabase
    const owner = yield* storedTask(database, send.value.taskId)
    if (Option.isNone(owner)) return Option.none()
    const sent = yield* (yield* ConversationReader).messageSent(send.value)
    const destination = sent?.value.destination
    if (sent === undefined || destination?.kind !== "channel")
      return Option.none()
    const delivered = {
      ...send.value,
      channel: destination.channel,
      thread: destination.thread,
      platformMessageId: input.platformMessageId,
    }
    yield* Effect.logInfo("A reply reached its channel.", {
      code: "channel_reply_sent",
      taskId: send.value.taskId,
      channelId: destination.channel,
      ...(yield* sinceChannelMessageSent({
        messageId: sent.value.replyTo ?? undefined,
        thread: destination.thread,
      })),
    })
    const localComputer = yield* LocalComputerIdentity
    if (
      sent.entry.writtenBy.computer.computerId ===
      (yield* localComputer.current()).computerId
    ) {
      const senders = yield* channelSendersFor({
        database,
        task: owner.value,
        channel: destination.channel,
        thread: destination.thread,
      })
      if (!senders.includes(input.personId)) return Option.none()
      return Option.some(
        yield* (yield* ConversationJournal).commitMessageDelivered({
          value: delivered,
          author: { kind: "runtime", personId: input.personId },
        }),
      )
    }
    const senders = yield* deliveringSenders({
      delivering: {
        arrivals: yield* IngressArrivalRepository,
        localComputer,
      },
      database,
      task: owner.value,
      entry: sent.entry,
      destination,
    })
    const spaceId = yield* spaceOf(database, send.value.taskId)
    if (
      Option.isNone(senders) ||
      !senders.value.includes(input.personId) ||
      spaceId === undefined
    )
      return Option.none()
    yield* queueMemberDelivered({
      person: { kind: "context_identity", contextIdentityId: input.personId },
      delivered: { spaceId, ...delivered },
    }).pipe(Effect.provide(NodeCrypto.layer))
    return Option.none()
  })
}

function spaceOf(database: SqliteGatewayDatabaseService, taskId: string) {
  return database.db
    .select({ spaceId: taskRows.spaceId })
    .from(taskRows)
    .where(eq(taskRows.taskId, taskId))
    .get()
    .pipe(Effect.map((row) => row?.spaceId))
}

export function requireDestination(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
  readonly destination: MessageDestination
}) {
  return Effect.gen(function* () {
    if (input.destination.kind !== "conversation") return yield* Effect.void
    const target = yield* input.deps.taskQueries.getTask(
      input.destination.taskId,
    )
    if (Option.isNone(target))
      return yield* refusal(
        `conversation_unknown: Task ${input.destination.taskId} is not a Task this computer holds, so it has no thread to send into.`,
      )
    const [senderSpace, targetSpace] = yield* Effect.all([
      spaceOf(input.deps.database, input.sender.taskId),
      spaceOf(input.deps.database, target.value.taskId),
    ])
    if (senderSpace === undefined || senderSpace !== targetSpace)
      return yield* refusal(
        `conversation_outside_space: Task ${input.destination.taskId} is a conversation of another Space; a Task sends only to its own Space's conversations and channels.`,
      )
    if (
      target.value.identity.personId !== input.sender.identity.personId ||
      (target.value.declaration?.member !== undefined &&
        target.value.declaration.member !== input.sender.identity.personId)
    )
      return yield* refusal(
        `conversation_another_person: Task ${input.destination.taskId} belongs to another person; a Task sends only to its own person's conversations.`,
      )
    return yield* Effect.void
  })
}

function waitedOnByTaker(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
}) {
  return Effect.gen(function* () {
    const parentId = parentTaskIdOf(input.sender)
    if (parentId === undefined || input.sender.detached === true) return false
    const parent = yield* input.deps.taskQueries
      .getTask(parentId)
      .pipe(Effect.orElseSucceed(() => Option.none<TaskView>()))
    return Option.isSome(parent) && takesQuestionTurn(parent.value)
  })
}

function contactOfSender(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
}) {
  const holds = Option.getOrUndefined(input.deps.holds ?? Option.none())
  return holds === undefined
    ? Effect.succeed(undefined)
    : holds
        .contactOf(input.sender.taskId)
        .pipe(Effect.orElseSucceed(() => undefined))
}

function relayToContact(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
  readonly contact: string
  readonly text: string
  readonly messageId: string
}) {
  return Effect.gen(function* () {
    const wake = Option.getOrUndefined(input.deps.wake ?? Option.none())
    if (wake === undefined) return false
    const target = yield* input.deps.taskQueries.getTask(input.contact)
    if (Option.isNone(target)) return false
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* wake({
      actorTaskId: input.sender.taskId,
      from: { kind: "task", taskId: input.sender.taskId },
      taskId: input.contact,
      guidance: relayedMessageText({
        sender: input.sender.title ?? `Task ${input.sender.taskId}`,
        senderTaskId: input.sender.taskId,
        text: input.text,
        messageId: input.messageId,
      }),
      origin: {
        kind: "system",
        personId: target.value.identity.personId,
        source: "message:relay",
        occurredAt: at,
      },
      commandKey: `message-relay:${input.messageId}`,
      requestedAt: at,
    })
    return true
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        `Task ${input.contact} could not be given message ${input.messageId} for the person.`,
        { cause },
      ).pipe(Effect.as(false)),
    ),
  )
}

function forwardMark(input: {
  readonly inChat: boolean
  readonly taskId: string
  readonly title: string
}) {
  return input.inChat
    ? `Forwarded from "${input.title}"`
    : `Forwarded from [cite:${input.taskId}]`
}

function taskTitleOf(deps: MessageSendDependencies, taskId: string) {
  return deps.taskQueries.getTask(taskId).pipe(
    Effect.map((task) =>
      Option.isSome(task) && task.value.title !== undefined
        ? task.value.title
        : `Task ${taskId}`,
    ),
    Effect.orElseSucceed(() => `Task ${taskId}`),
  )
}

function forwardedMessage(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
  readonly contactOf: (taskId: string) => Effect.Effect<string | undefined>
  readonly senderSpaceConversation: string | undefined
  readonly forward: { readonly task: string; readonly message: string }
  readonly inChat: boolean
}) {
  return Effect.gen(function* () {
    const { deps, forward } = input
    const items = yield* deps.conversations
      .taskConversation({ taskId: forward.task })
      .pipe(Effect.orElseSucceed(() => []))
    const found = items.find(
      (item) =>
        item.kind === "message" && item.entry.entryId === forward.message,
    )
    const ownsForward = yield* Effect.gen(function* () {
      if ((yield* input.contactOf(forward.task)) === input.sender.taskId)
        return true
      if (input.senderSpaceConversation !== input.sender.taskId) return false
      const writer = yield* deps.taskQueries
        .getTask(forward.task)
        .pipe(Effect.orElseSucceed(() => Option.none<TaskView>()))
      return (
        Option.isSome(writer) &&
        writer.value.identity.spaceId === input.sender.identity.spaceId &&
        writer.value.identity.personId === input.sender.identity.personId
      )
    })
    if (found === undefined || found.kind !== "message" || !ownsForward)
      return yield* refusal(
        `forward_not_yours: message ${forward.message} of Task ${forward.task} is not one written for the person that came to you, so nothing was sent.`,
      )
    const said = found.content?.text ?? ""
    const mark = forwardMark({
      inChat: input.inChat,
      taskId: forward.task,
      title: yield* taskTitleOf(deps, forward.task),
    })
    return {
      text: input.inChat
        ? `${mark}:\n${said}`
        : `${mark}:\n\n${said
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n")}`,
      files: found.files.map((file) => ({
        task: forward.task,
        file: file.sha256,
      })),
    }
  })
}

function relayedMessageText(input: {
  readonly sender: string
  readonly senderTaskId: string
  readonly text: string
  readonly messageId: string
}) {
  return [
    `"${input.sender}" wrote a message for the person. It comes to you, since you decide what the person reads; they have not seen it.`,
    input.text,
    `Tell them what they need from it in your own words, or forward it as written with tools.tasks.sendMessage's forward {"task": "${input.senderTaskId}", "message": "${input.messageId}"} and a line of your own, or say nothing.`,
  ].join("\n\n")
}

const QUESTION_NOT_SHOWN = `question_not_shown: the app shows the person a question of ${QUESTION_SHOWN_FIELD_KINDS.join(", ")} fields, or one location field alone. Ask with those, or draft a change to their Spaces, folders, apps, agents, models, providers, computers, devices or network options with draft_config, leaving what you do not know for them to fill in; nothing was sent or asked.`

function appShowsQuestion(question: QuestionOrReference | undefined) {
  return (
    question === undefined ||
    passesQuestionOn(question) ||
    questionShownToPerson(question)
  )
}

type AskedWithMessage = {
  readonly requestTaskId: string
  readonly interactionId: string
  readonly route: "person" | "above" | "shown"
  readonly passedOn: boolean
  readonly takenBy?: string | undefined
  readonly holderTaskId?: string | undefined
  readonly askingTaskId?: string | undefined
}

function askedWithMessage(input: {
  readonly deps: MessageSendDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly ownContact: boolean
  readonly question: QuestionOrReference | undefined
  readonly commitWithRequest: (
    requestTaskId: string,
  ) => Effect.Effect<void, Error>
  readonly commitBeforeWake: (
    requestTaskId: string,
  ) => Effect.Effect<void, Error>
}): Effect.Effect<AskedWithMessage | null, Error, Crypto.Crypto> {
  return Effect.gen(function* () {
    if (input.question === undefined) return null
    const wake = Option.getOrUndefined(input.deps.wake ?? Option.none())
    const deps: TaskQuestionVerbDependencies = {
      questions: input.deps.questions,
      interactions: Option.getOrUndefined(input.deps.interactions),
      records: input.deps.interactionRecords,
      taskQueries: {
        getTask: (taskId) =>
          input.deps.taskQueries
            .getTask(taskId)
            .pipe(
              Effect.mapError((cause) =>
                Predicate.isError(cause) ? cause : new Error(String(cause)),
              ),
            ),
      },
      conversations: input.deps.conversations,
      steer: wake,
      holds: Option.getOrUndefined(input.deps.holds ?? Option.none()),
    }
    const hasParent = parentTaskIdOf(input.invocation.task) !== undefined
    if (passesQuestionOn(input.question)) {
      if (!input.ownContact) {
        const passed = yield* passQuestionUp({
          deps,
          invocation: input.invocation,
          reference: input.question.passOn,
        })
        return {
          requestTaskId: passed.requestTaskId,
          interactionId: passed.interactionId,
          route: "above",
          passedOn: true,
          takenBy: passed.takenBy,
        }
      }
      const received = yield* receivedHeldAsk({
        deps,
        holder: input.invocation.task,
        reference: input.question.passOn,
      })
      return { ...received, route: "shown", passedOn: true }
    }
    if (!input.ownContact && hasParent) {
      const asked = yield* askParent({
        deps,
        invocation: input.invocation,
        question: input.question,
        beforeWake: input.commitBeforeWake,
      })
      return {
        requestTaskId: asked.requestTaskId,
        interactionId: asked.interactionId,
        route: "above",
        passedOn: false,
        takenBy: asked.takenBy,
      }
    }
    const asked = yield* askPerson({
      deps,
      invocation: input.invocation,
      question: input.question,
      commitWithRequest: input.commitWithRequest,
    })
    return {
      requestTaskId: asked.requestTaskId,
      interactionId: asked.interactionId,
      route: "person",
      passedOn: false,
    }
  })
}

function treeFileNamed(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
  readonly task: string
  readonly file: string
}) {
  return Effect.gen(function* () {
    const unknown = `file_unknown: Task ${input.task} has no file ${input.file} on its messages or among the files its tools kept, so it was not sent and neither was the message.`
    const found = yield* input.deps.taskQueries
      .getTask(input.task)
      .pipe(
        Effect.mapError((cause) =>
          Predicate.isError(cause) ? cause : new Error(String(cause)),
        ),
      )
    const unreadable = refusal(
      `file_unreadable: Task ${input.task} is neither a Task in this Task's tree nor one started from it in another Space, so its files cannot be attached. Nothing was sent.`,
    )
    if (
      Option.isNone(found) ||
      found.value.identity.personId !== input.sender.identity.personId
    )
      return yield* unreadable
    const sameSpaceConversation =
      input.sender.declaration?.default === true &&
      input.sender.declaration.withoutGoal === true &&
      found.value.identity.spaceId === input.sender.identity.spaceId
    const elsewhere =
      found.value.identity.spaceId !== input.sender.identity.spaceId ||
      (!sameSpaceConversation &&
        found.value.rootRef.taskId !== input.sender.rootRef.taskId)
    if (
      elsewhere &&
      !(yield* startedFromRoot({
        task: found.value,
        rootId: input.sender.rootRef.taskId,
        taskOf: (taskId) =>
          input.deps.taskQueries
            .getTask(taskId)
            .pipe(
              Effect.mapError((cause) =>
                Predicate.isError(cause) ? cause : new Error(String(cause)),
              ),
            ),
      }))
    )
      return yield* unreadable
    const items = yield* input.deps.conversations
      .taskConversation({ taskId: input.task })
      .pipe(
        Effect.catchIf(
          (cause) => cause.code === "place_missing",
          () => Effect.succeed([]),
        ),
        Effect.mapError((cause) => new Error(cause.message)),
      )
    const kept = yield* readTaskArtifactListings({
      database: input.deps.database,
      taskId: input.task,
    }).pipe(Effect.mapError((cause) => new Error(messageFromUnknown(cause))))
    const carried: ReadonlyArray<MessageFileRecord> = [
      ...handedFilesOf(found.value),
      ...items.flatMap(
        (item): ReadonlyArray<MessageFileRecord> =>
          item.kind === "turn"
            ? item.attached
            : item.kind === "message"
              ? item.files
              : [],
      ),
      ...kept.flatMap(
        (listing): ReadonlyArray<MessageFileRecord> =>
          listing.role === "tool_output" || listing.role === "deliverable"
            ? [
                {
                  name:
                    listing.fileName ??
                    fileNameForMediaType(
                      listing.contentAddress.slice(7, 19),
                      listing.mediaType,
                    ),
                  mediaType: listing.mediaType,
                  sizeBytes: listing.byteLength,
                  sha256: listing.contentAddress,
                },
              ]
            : [],
      ),
    ]
    const bySha = carried.find((file) => file.sha256 === input.file)
    const byName = [
      ...new Map(
        carried
          .filter((file) => file.name === input.file)
          .map((file) => [file.sha256, file]),
      ).values(),
    ]
    if (bySha === undefined && byName.length > 1)
      return yield* refusal(
        `file_ambiguous: Task ${input.task} carries ${byName.length} files named ${input.file}; name one by its sha256. Nothing was sent.`,
      )
    const named = bySha ?? byName[0]
    if (named === undefined) return yield* refusal(unknown)
    return {
      elsewhere,
      file: {
        name: named.name,
        mediaType: named.mediaType,
        sizeBytes: named.sizeBytes,
        sha256: named.sha256,
      },
    }
  })
}

function attachedFiles(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
  readonly attemptId: string
  readonly files: ReadonlyArray<MessageFile>
}) {
  return Effect.gen(function* () {
    const files: Array<MessageSentFile> = []
    const objects: Array<JournalContentObject> = []
    const staged: Array<StagedSentFile> = []
    for (const file of input.files) {
      if ("path" in file) {
        if (Option.isNone(input.deps.sentFiles))
          return yield* refusal(
            "files_unavailable: this Task cannot send the bytes of its named files. Nothing was sent.",
          )
        const path = toolFilePathInTaskFolder(file.path) ?? file.path
        const made = artifactOf(
          path.startsWith("/") ? path.split("/").slice(-4).join("/") : path,
        )
        if (made !== undefined) {
          const artifact = yield* input.deps.sentFiles.value
            .stageArtifact({
              taskId: input.sender.taskId,
              attemptId: input.attemptId,
              folder: path.startsWith("/")
                ? path
                : `${made.folderName}/${ARTIFACTS_DIRECTORY}/${made.slug}`,
              slug: made.slug,
              place: file.place,
            })
            .pipe(
              Effect.catchIf(
                (cause) => cause instanceof ArtifactInvalid,
                (invalid) =>
                  refusal(
                    `artifact_invalid: ${invalid.message} Nothing was sent.`,
                  ),
              ),
            )
          staged.push(artifact)
          const object = yield* input.deps.journal.content(
            yield* Schema.encodeEffect(MessageFileSchema)({
              name: artifactFileName(artifact.title),
              mediaType: ARTIFACT_MEDIA_TYPE,
              sizeBytes: artifact.sizeBytes,
              sha256: artifact.sha256,
            }),
          )
          objects.push(object)
          files.push({
            path: `${made.folderName}/${ARTIFACTS_DIRECTORY}/${made.slug}`,
            ref: object.digest,
            bytes: artifact.sizeBytes,
          })
          continue
        }
        const name = path.split("/").at(-1) ?? path
        const stored = yield* input.deps.sentFiles.value.stage({
          taskId: input.sender.taskId,
          attemptId: input.attemptId,
          path,
          place: file.place,
          mediaType: mediaTypeOfFileName(name),
        })
        if ("unfound" in stored)
          return yield* refusal(
            `file_unreadable: ${unfoundFileReason(path, stored)}, so it was not sent and neither was the message.`,
          )
        staged.push(stored)
        const object = yield* input.deps.journal.content(
          yield* Schema.encodeEffect(MessageFileSchema)({
            name,
            mediaType: stored.mediaType,
            sizeBytes: stored.sizeBytes,
            sha256: stored.sha256,
          }),
        )
        objects.push(object)
        files.push({
          path: stored.path ?? path,
          ref: object.digest,
          bytes: stored.sizeBytes,
        })
        continue
      }
      if ("task" in file) {
        if (Option.isNone(input.deps.sentFiles))
          return yield* refusal(
            "files_unavailable: this Task cannot send the bytes of its named files. Nothing was sent.",
          )
        const { elsewhere, file: named } = yield* treeFileNamed({
          deps: input.deps,
          sender: input.sender,
          task: file.task,
          file: file.file,
        })
        const { store, fetchMissing, recordRead } = input.deps.sentFiles.value
        const heldHere = yield* store.has(named)
        if (
          !heldHere &&
          !(yield* broughtHere({
            store,
            fetchMissing,
            file: named,
            fromTaskId: file.task,
            taskId: input.sender.taskId,
          }))
        )
          return yield* refusal(
            `file_unreadable: the bytes of ${named.name} on Task ${file.task} could not be read on this computer or fetched from the one that sent it, so it was not sent and neither was the message.`,
          )
        if (elsewhere)
          yield* recordRead({
            taskId: input.sender.taskId,
            spaceId: input.sender.identity.spaceId,
            fromTaskId: file.task,
          })
        const object = yield* input.deps.journal.content(
          yield* Schema.encodeEffect(MessageFileSchema)(named),
        )
        objects.push(object)
        files.push({
          task: file.task,
          file: named.sha256,
          ref: object.digest,
          bytes: named.sizeBytes,
        })
        continue
      }
      if (Option.isNone(input.deps.values))
        return yield* refusal(
          `stored_value_unknown: stored values are not held on this computer, so ${file.value} cannot be attached.`,
        )
      const store = input.deps.values.value
      const found = yield* store.load({
        taskId: input.sender.taskId,
        key: file.value,
      })
      if (!found.found)
        return yield* refusal(
          `stored_value_unknown: this Task stored no value named ${file.value}; store it with store(key, value) before attaching it.`,
        )
      if (Schema.is(StoredFileReferenceSchema)(found.value)) {
        const toolFile = toolFilePathInTaskFolder(found.value.path)
        return yield* refusal(
          toolFile === undefined
            ? `stored_value_is_a_file: ${file.value} holds a reference to the file ${found.value.path}, not the file. Attach the file itself, by its path relative to the Task's folder. Nothing was sent.`
            : `stored_value_is_a_file: ${file.value} holds a reference to the file ${found.value.path}, not the file. Attach the file itself with {"path": "${toolFile}"}. Nothing was sent.`,
        )
      }
      const object = yield* input.deps.journal.content(
        JSON.stringify(found.value),
      )
      objects.push(object)
      files.push({
        value: file.value,
        ref: object.digest,
        bytes: new TextEncoder().encode(JSON.stringify(found.value)).byteLength,
      })
    }
    return {
      files,
      objects,
      keep: Effect.forEach(staged, (file) => file.publish, { discard: true }),
      notices: staged.flatMap((file) =>
        file.notice === undefined ? [] : [file.notice],
      ),
    }
  })
}

export function personLineDestination(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
  readonly channel: string
}) {
  return Effect.gen(function* () {
    const thread = yield* personLineThread({
      database: input.deps.database,
      spaceId: input.sender.identity.spaceId,
      personId: input.sender.identity.personId,
      channel: input.channel,
    })
    if (thread === undefined)
      return yield* refusal(
        `no_line: the person this Task runs as has not written from ${input.channel} in this Space yet, so there is no chat of theirs there to send to. Nothing was sent.`,
      )
    return {
      kind: "channel",
      channel: input.channel,
      thread,
    } satisfies MessageDestination
  })
}

export function requireReplyAllowed(input: {
  readonly deps: Pick<MessageSendDependencies, "taskQueries">
  readonly sender: StoredTask
  readonly destination: MessageDestination
}) {
  const { deps, sender, destination } = input
  return Effect.gen(function* () {
    if (sender.replyOnly !== true) return
    if (
      destination.kind === "conversation" &&
      destination.taskId === sender.taskId
    )
      return
    const origin = yield* originConversation({
      task: sender,
      taskQueries: deps.taskQueries,
    })
    if (canonicalJson(origin) === canonicalJson(destination)) return
    yield* refusal(
      "reply_only: this Task may only reply in the thread that started it; nothing changed.",
    )
  })
}

function reportedThreadOf(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
  readonly named: MessageDestination
}) {
  return Effect.gen(function* () {
    const { sender, named } = input
    if (
      named.kind !== "conversation" ||
      named.taskId !== sender.taskId ||
      sender.rootRef.taskId !== sender.taskId ||
      sender.standing !== true
    )
      return undefined
    const startedIn = sender.lineage?.find(
      (edge) =>
        edge.relation === "started_from" &&
        edge.rootRef.taskId !== sender.taskId,
    )?.rootRef.taskId
    if (startedIn === undefined) return undefined
    const startedRoot = yield* input.deps.taskQueries
      .getTask(startedIn)
      .pipe(Effect.orElseSucceed(() => Option.none<TaskView>()))
    if (
      Option.isNone(startedRoot) ||
      startedRoot.value.settlement?.lifecycle === "terminal" ||
      startedRoot.value.declaration?.default === true
    )
      return "space" as const
    return startedIn
  })
}

function spaceConversationOf(input: {
  readonly deps: MessageSendDependencies
  readonly sender: StoredTask
}) {
  return Effect.gen(function* () {
    const resolve = input.deps.spaceConversation
    const found =
      resolve !== undefined && Option.isSome(resolve)
        ? yield* resolve.value({
            spaceId: input.sender.identity.spaceId,
            personId: input.sender.identity.personId,
          })
        : undefined
    if (found === undefined)
      return yield* refusal(
        `conversation_unknown: ${SPACE_CONVERSATION_TARGET} names the Space's conversation for the person this Task runs as, and this Space has none for them. Nothing was sent.`,
      )
    return found
  })
}

function wakeWithMessage(input: {
  readonly deps: MessageSendDependencies
  readonly wake: (input: MessageInput) => Effect.Effect<void, Error>
  readonly sender: StoredTask
  readonly targetTaskId: string
  readonly text: string
  readonly messageId: string
}) {
  return Effect.gen(function* () {
    const target = yield* input.deps.taskQueries.getTask(input.targetTaskId)
    if (Option.isNone(target)) return false
    if (
      target.value.identity.spaceId !== input.sender.identity.spaceId ||
      target.value.identity.personId !== input.sender.identity.personId ||
      target.value.settlement?.lifecycle === "terminal" ||
      (target.value.declaration !== undefined &&
        !(
          target.value.declaration.default === true &&
          target.value.declaration.withoutGoal === true
        ))
    )
      return false
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* input.wake({
      actorTaskId: input.sender.taskId,
      from: { kind: "task", taskId: input.sender.taskId },
      taskId: input.targetTaskId,
      guidance: input.text,
      origin: {
        kind: "system",
        personId: target.value.identity.personId,
        source: "message:wake",
        occurredAt: at,
      },
      commandKey: `message-wake:${input.messageId}`,
      requestedAt: at,
    })
    return true
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        `Task ${input.targetTaskId} could not be woken with message ${input.messageId}.`,
        { cause },
      ).pipe(Effect.as(false)),
    ),
  )
}

function messageAskedSentence(input: {
  readonly sentTo: string
  readonly asked: AskedWithMessage
}) {
  const { sentTo, asked } = input
  const reached =
    asked.takenBy === undefined
      ? "no Task above you takes questions, so the person was shown it"
      : "it went to the Task above you, which answers it or passes it on; the person sees it only if it reaches them"
  if (asked.route === "shown")
    return `${sentTo} and showed the person what was asked, unchanged. Its answer goes straight to the Task that asked; do not relay it.`
  if (asked.passedOn)
    return `${sentTo}. The question was passed on unchanged: ${reached}. Its answer goes straight to the Task that asked; do not relay it.`
  if (asked.route === "above")
    return `${sentTo}. Your question did not go to the person: ${reached}. End your turn without settling: the answer comes back to you as a turn with one value per field.`
  return `${sentTo} and asked the question. End your turn without settling: the answer comes back to you as a turn with one value per field.`
}

const SendMessageHintInputSchema = Schema.Struct({
  text: Schema.optional(Schema.Unknown),
  body: Schema.optional(Schema.Unknown),
  to: Schema.optional(Schema.Unknown),
})

function sendMessageInputRefusal(argumentsValue: unknown): string | undefined {
  const input = Option.getOrUndefined(
    Schema.decodeUnknownOption(SendMessageHintInputSchema)(argumentsValue),
  )
  if (input === undefined) return undefined
  const hints: Array<string> = []
  if (input.body !== undefined && input.text === undefined)
    hints.push(
      'tools.tasks.sendMessage takes "text", not "body". Pass the message content in text.',
    )
  if (Predicate.isString(input.to))
    hints.push(
      'tools.tasks.sendMessage takes an object for "to", not a bare string — pass { kind: "conversation", taskId: "..." } or { kind: "channel", channel: "...", thread: "..." }.',
    )
  return hints.length === 0 ? undefined : `${hints.join(" ")} Nothing was sent.`
}

export function sendMessage(
  deps: MessageSendDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const unsupported = questionFieldRefusal(
      Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.Struct({ question: Schema.Unknown }))(
          invocation.arguments,
        ),
      )?.question,
    )
    if (unsupported !== undefined) return yield* refusal(unsupported)
    const inputHint = sendMessageInputRefusal(invocation.arguments)
    if (inputHint !== undefined)
      return yield* taskVerbRefusal(inputHint, "invalid_arguments")
    const args = yield* strictDecode(MessageSendInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedSchemaRefusal(
          OuterTaskToolNames.sendMessage,
          invocation.arguments,
        ),
      ),
    )
    return yield* sendDecodedMessage(deps, invocation, args)
  }).pipe(
    Effect.mapError((cause) =>
      Predicate.isError(cause) ? cause : new Error(String(cause)),
    ),
  )
}

const SET_ASIDE_MATCHES_KEPT = 256
const setAsideMatched = new Map<string, Set<string>>()

const matchedBy = (attemptId: string) => {
  const held = setAsideMatched.get(attemptId)
  if (held !== undefined) return held
  const fresh = new Set<string>()
  setAsideMatched.set(attemptId, fresh)
  const oldest = setAsideMatched.keys().next()
  if (setAsideMatched.size > SET_ASIDE_MATCHES_KEPT && oldest.done !== true)
    setAsideMatched.delete(oldest.value)
  return fresh
}

function sentBySetAsideAttempt(input: {
  readonly deps: MessageSendDependencies
  readonly taskId: string
  readonly spaceId: string
  readonly attemptId: string
  readonly destination: MessageDestination
  readonly text: string
}) {
  return Effect.gen(function* () {
    const database = input.deps.database
    const answers = yield* setAsideAnswersTo(
      database,
      (toolCallId) =>
        input.deps.conversations.messageDeliveredEvenSetAside({
          spaceId: input.spaceId,
          taskId: input.taskId,
          toolCallId,
        }),
      {
        spaceId: input.spaceId,
        taskId: input.taskId,
        turns: database.db
          .select({ ref: executionInputs.ref })
          .from(executionInputs)
          .where(
            and(
              eq(executionInputs.taskId, input.taskId),
              eq(executionInputs.attemptId, input.attemptId),
              eq(executionInputs.kind, "turn"),
            ),
          )
          .all()
          .pipe(Effect.map((rows) => new Set(rows.map((row) => row.ref)))),
      },
    )
    const matched = matchedBy(input.attemptId)
    const found = answers.find(
      (message) =>
        message.text === input.text &&
        sameDestination(message.destination, input.destination) &&
        !matched.has(message.messageId),
    )
    if (found !== undefined) matched.add(found.messageId)
    return found
  })
}

function sentByCutOffAttempt(input: {
  readonly deps: MessageSendDependencies
  readonly taskId: string
  readonly spaceId: string
  readonly attemptId: string
  readonly destination: MessageDestination
  readonly text: string
}) {
  return Effect.gen(function* () {
    const setAside = yield* sentBySetAsideAttempt(input)
    if (setAside !== undefined) return setAside
    const [latest, before] = yield* lastAttemptsOf(input.taskId, 2).pipe(
      Effect.provideService(SqliteGatewayDatabase, input.deps.database),
    )
    if (latest?.attemptId !== input.attemptId || before === undefined)
      return undefined
    if (before.outcome !== "crashed") {
      if (before.outcome !== "stopped") return undefined
      const task = yield* input.deps.taskQueries.getTaskWithAttempt({
        taskId: input.taskId,
        attemptId: before.attemptId,
      })
      const stopped = Option.isSome(task) ? task.value.attempt : undefined
      if (stopped === undefined || !stoppedAwayOrGivenUp(stopped))
        return undefined
    }
    const sent = yield* messagesSentByAttempts(input.deps.conversations, {
      taskId: input.taskId,
      attemptIds: [before.attemptId],
    })
    return sent.find(
      (message) =>
        message.text === input.text &&
        sameDestination(message.destination, input.destination),
    )
  })
}

export function sendDecodedMessage(
  deps: MessageSendDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: MessageSendInput,
  keepWithMessage: Effect.Effect<void, Error> = Effect.void,
) {
  return Effect.gen(function* () {
    const publishTyping = yield* makeReplyTypingPublisher
    let clearDestination: ReplyTypingExplicitDestination | undefined
    let typingCleared = false
    const clearTyping = Effect.suspend(() => {
      if (typingCleared) return Effect.void
      typingCleared = true
      return publishTyping(
        {
          taskId: invocation.task.taskId,
          attemptId: sourceAttemptOf(invocation),
          toolCallId: toolCallOf(invocation),
          active: false,
        },
        clearDestination,
      )
    })
    yield* Effect.addFinalizer(() => clearTyping)
    const sender = invocation.task
    const toolCallId = toolCallOf(invocation)
    const recorded = yield* deps.conversations.messageSent({
      taskId: sender.taskId,
      toolCallId,
    })
    if (recorded !== undefined) {
      clearDestination =
        recorded.value.destination.kind === "channel"
          ? recorded.value.destination
          : { kind: "app" }
      return {
        summary: "The message was already sent.",
        evidenceRefs: [],
        output: {
          kind: "message_sent",
          messageId: recorded.entry.entryId,
          destination: recorded.value.destination,
          replayed: true,
        },
      } satisfies TaskCallableInvocationOutput
    }
    const lineChannel = Predicate.isString(args.channel)
      ? args.channel
      : undefined
    if (lineChannel !== undefined && args.to !== undefined)
      return yield* refusal(
        "channel_with_to: tools.tasks.sendMessage takes a channel's name in channel or a destination in to, not both. Nothing was sent.",
      )
    const line =
      lineChannel === undefined
        ? undefined
        : yield* personLineDestination({ deps, sender, channel: lineChannel })
    const answered =
      args.to === undefined && line === undefined
        ? yield* answerDestination({
            deps,
            task: sender,
            attemptId: sourceAttemptOf(invocation),
          })
        : undefined
    const ownThread: MessageDestination = {
      kind: "conversation",
      taskId: sender.taskId,
    }
    const named =
      line ??
      args.to ??
      (answered === undefined ||
      (answered.kind === "channel" &&
        (yield* waitedOnByTaker({ deps, sender })))
        ? ownThread
        : answered)
    const reported = yield* reportedThreadOf({ deps, sender, named })
    const destination: MessageDestination =
      named.kind === "conversation" &&
      (named.taskId === SPACE_CONVERSATION_TARGET || reported === "space")
        ? {
            kind: "conversation",
            taskId: yield* spaceConversationOf({ deps, sender }),
          }
        : reported !== undefined && reported !== "space"
          ? { kind: "conversation", taskId: reported }
          : named
    yield* requireDestination({ deps, sender, destination })
    yield* requireReplyAllowed({
      deps,
      sender,
      destination,
    })
    const contact = yield* contactOfSender({ deps, sender })
    const ownContact = contact === undefined || contact === sender.taskId
    const senderSpaceConversation = yield* spaceConversationOf({
      deps,
      sender,
    }).pipe(Effect.option, Effect.map(Option.getOrUndefined))
    const targetsSpaceConversation =
      destination.kind === "conversation" &&
      destination.taskId !== sender.taskId &&
      destination.taskId === senderSpaceConversation
    const contactTask =
      contact === undefined || !targetsSpaceConversation
        ? Option.none<TaskView>()
        : yield* deps.taskQueries
            .getTask(contact)
            .pipe(Effect.orElseSucceed(() => Option.none<TaskView>()))
    const contactInAnotherSpace =
      Option.isSome(contactTask) &&
      contactTask.value.identity.spaceId !== sender.identity.spaceId
    const relayed =
      !ownContact &&
      (destination.kind === "channel" ||
        (destination.kind === "conversation" &&
          destination.taskId !== sender.taskId &&
          (destination.taskId === contact || targetsSpaceConversation)))
    const relayTarget =
      targetsSpaceConversation && contactInAnotherSpace
        ? senderSpaceConversation
        : contact
    const sendTo = relayed ? ownThread : destination
    clearDestination = sendTo.kind === "channel" ? sendTo : { kind: "app" }
    if (sendTo.kind !== "channel" && !appShowsQuestion(args.question))
      return yield* refusal(QUESTION_NOT_SHOWN)
    const attemptId = sourceAttemptOf(invocation)
    const forwarded =
      args.forward === undefined
        ? undefined
        : yield* forwardedMessage({
            deps,
            sender,
            contactOf: (taskId) =>
              Option.match(deps.holds ?? Option.none(), {
                onNone: () => Effect.succeed(undefined),
                onSome: (holds) =>
                  holds
                    .contactOf(taskId)
                    .pipe(Effect.orElseSucceed(() => undefined)),
              }),
            senderSpaceConversation,
            forward: args.forward,
            inChat: sendTo.kind === "channel",
          })
    const attached = yield* attachedFiles({
      deps,
      sender,
      attemptId,
      files: [...(args.files ?? []), ...(forwarded?.files ?? [])],
    })
    const links = yield* resolveMessageLinks({
      taskQueries: deps.taskQueries,
      sender,
      attemptId,
      toolCallId,
      links: args.links ?? [],
    })
    const content: Types.Mutable<MessageSentContent> = {
      text:
        forwarded === undefined
          ? args.text
          : `${args.text}\n\n${forwarded.text}`,
    }
    if (args.channel !== undefined && !Predicate.isString(args.channel))
      content.channel = args.channel
    if (links.length > 0) content.links = links
    const commitMessage = (request: string | null) =>
      keepWithMessage.pipe(
        Effect.andThen(attached.keep),
        Effect.andThen(() =>
          deps.conversation.commitMessageSent({
            value: {
              taskId: sender.taskId,
              attemptId,
              toolCallId,
              destination: sendTo,
              replyTo: args.replyTo ?? null,
              request,
              files: attached.files,
            },
            content,
            attached: attached.objects,
            author: { kind: "runtime", personId: sender.identity.personId },
          }),
        ),
        Effect.tap(() => clearTyping),
      )
    const sentBefore = yield* sentByCutOffAttempt({
      deps,
      taskId: sender.taskId,
      spaceId: sender.identity.spaceId,
      attemptId,
      destination: sendTo,
      text: content.text,
    })
    if (sentBefore !== undefined)
      return {
        summary:
          "This message already reached where it went from an earlier Attempt of this turn, one that ended crashed, that another computer took over, or that was set aside when two computers that were apart met, so it was not sent again.",
        evidenceRefs: [],
        output: {
          kind: "message_sent",
          messageId: sentBefore.messageId,
          destination: sentBefore.destination,
          replayed: true,
        },
      } satisfies TaskCallableInvocationOutput
    const asked = yield* askedWithMessage({
      deps,
      invocation,
      ownContact,
      question: args.question,
      commitWithRequest: (request) =>
        commitMessage(request).pipe(Effect.asVoid),
      commitBeforeWake: (request) => commitMessage(request).pipe(Effect.asVoid),
    })
    if (
      asked?.route === "shown" &&
      asked.askingTaskId !== undefined &&
      (sendTo.kind === "channel" ||
        !content.text.includes(`[cite:${asked.askingTaskId}]`))
    )
      content.text = `${content.text}\n\n${forwardMark({
        inChat: sendTo.kind === "channel",
        taskId: asked.askingTaskId,
        title: yield* taskTitleOf(deps, asked.askingTaskId),
      })}`
    const committed =
      asked?.route === "person" || (asked?.route === "above" && !asked.passedOn)
        ? yield* deps.conversations.messageSent({
            taskId: sender.taskId,
            toolCallId,
          })
        : undefined
    const entry =
      committed?.entry ??
      (yield* commitMessage(
        asked === null || asked.route === "above" ? null : asked.requestTaskId,
      ))
    const holds = Option.getOrUndefined(deps.holds ?? Option.none())
    if (asked?.route === "shown" && holds !== undefined)
      yield* holds.show({
        requestTaskId: asked.requestTaskId,
        byTaskId: sender.taskId,
        holderTaskId: asked.holderTaskId,
        at: entry.authoredAt,
      })
    const relayedTo =
      relayed && asked === null && relayTarget !== undefined
        ? (yield* relayToContact({
            deps,
            sender,
            contact: relayTarget,
            text: args.text,
            messageId: entry.entryId,
          }))
          ? relayTarget
          : undefined
        : undefined
    if (sendTo.kind === "channel" && Option.isSome(deps.delivering))
      yield* dispatchChannelSends({
        conversations: deps.conversations,
        channels: deps.channels,
        delivering: deps.delivering.value,
        commandId: channelSendCommandId({
          taskId: sender.taskId,
          toolCallId,
        }),
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, deps.database),
        Effect.catch((cause) =>
          Effect.logWarning(
            `Message ${entry.entryId} was recorded and its channel send stays queued: ${cause.message}`,
          ),
        ),
      )
    const woken =
      args.wake === true &&
      sendTo.kind === "conversation" &&
      sendTo.taskId !== sender.taskId &&
      deps.wake !== undefined &&
      Option.isSome(deps.wake)
        ? yield* wakeWithMessage({
            deps,
            wake: deps.wake.value,
            sender,
            targetTaskId: sendTo.taskId,
            text: args.text,
            messageId: entry.entryId,
          })
        : false
    const sentTo =
      sendTo.kind === "channel"
        ? `Sent the message to ${sendTo.channel}`
        : sendTo.taskId === sender.taskId
          ? "Sent the message to your thread"
          : `Sent the message to the thread of Task ${sendTo.taskId}`
    const output: Types.Mutable<{
      kind: "message_sent"
      messageId: string
      destination: MessageDestination
      replayed: false
      requestTaskId?: string
      woken?: true
      asked?: {
        readonly interactionId: string
        readonly nextStep?: string
      }
    }> = {
      kind: "message_sent",
      messageId: entry.entryId,
      destination: sendTo,
      replayed: false,
    }
    if (asked !== null) output.requestTaskId = asked.requestTaskId
    if (asked !== null && !asked.passedOn)
      output.asked = {
        interactionId: asked.interactionId,
        ...(asked.route === "shown"
          ? {}
          : {
              nextStep:
                'End your turn without calling tools.tasks.update({action:"settle"}): the answer comes back to you as a turn with one value per field and wakes this Task.',
            }),
      }
    if (woken) output.woken = true
    const sent = relayed
      ? relayedTo === undefined
        ? `${sentTo}. It was meant for the person, who hears only from the Task they talk to, so it stays in your thread.`
        : targetsSpaceConversation && contactInAnotherSpace
          ? `${sentTo}. It was meant for this Space's conversation, so it went to this Space's conversation agent, which decides what the person reads.`
          : `${sentTo}. It was meant for the person, so it went to the Task they talk to, which decides what they read.`
      : asked === null
        ? woken
          ? `${sentTo} and woke that Task with it.`
          : `${sentTo}.`
        : messageAskedSentence({ sentTo, asked })
    return {
      summary: [sent, ...attached.notices].join(" "),
      evidenceRefs: [],
      output,
    } satisfies TaskCallableInvocationOutput
  }).pipe(
    Effect.scoped,
    Effect.mapError((cause) =>
      Predicate.isError(cause) ? cause : new Error(messageFromUnknown(cause)),
    ),
  )
}
