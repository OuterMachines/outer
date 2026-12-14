import { MessageReactInputSchema } from "@outer/gate/contracts/message-send"
import { OuterTaskToolNames } from "@outer/gate/contracts/task-tools"
import { TaskVerbRejection } from "#outer/task/errors"
import {
  explainedSchemaRefusal,
  strictDecode,
} from "#outer/task/composition/schema-refusal"
import { eq } from "drizzle-orm"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Option, Predicate, Schema } from "effect"
import type { OuterAppToolProviderRegistryApi } from "#outer/apps/tool-provider-registry"
import type { ConversationJournalApi } from "#outer/conversation/conversation-journal"
import {
  journalEntryIdOf,
  type ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import {
  channelSendersFor,
  requireReplyAllowed,
  answerDestination,
  personLineDestination,
  requireDestination,
  type MessageSendDependencies,
} from "#outer/task/composition/message-send"
import {
  sourceAttemptOf,
  toolCallOf,
} from "#outer/task/composition/task-questions"

export type MessageReactDependencies = {
  readonly messages: MessageSendDependencies
  readonly conversation: Pick<ConversationJournalApi, "commitMessageReacted">
  readonly reader: Pick<
    ConversationReaderApi,
    "taskConversation" | "threadConversation"
  >
  readonly providers: Option.Option<
    Pick<OuterAppToolProviderRegistryApi, "listServers" | "callTool">
  >
}

const CHANNEL_REACTION_TOOL = "react_to_message"

const ChannelReactionActionsSchema = Schema.Struct({
  properties: Schema.Struct({
    action: Schema.Struct({ enum: Schema.Array(Schema.String) }),
  }),
})

function channelSupportsAction(schema: unknown, action: string) {
  const decoded = Schema.decodeUnknownOption(ChannelReactionActionsSchema)(
    schema,
  )
  return (
    Option.isSome(decoded) &&
    decoded.value.properties.action.enum.includes(action)
  )
}

export function reactToMessage(
  deps: MessageReactDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const args = yield* strictDecode(MessageReactInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedSchemaRefusal(OuterTaskToolNames.react, invocation.arguments),
      ),
    )
    const task = invocation.task
    const toolCallId = toolCallOf(invocation)
    const destination = Predicate.isString(args.channel)
      ? yield* personLineDestination({
          deps: deps.messages,
          sender: task,
          channel: args.channel,
        })
      : (args.channel ??
        (yield* answerDestination({
          deps: deps.messages,
          task,
          attemptId: sourceAttemptOf(invocation),
        })))
    yield* requireDestination({
      deps: deps.messages,
      sender: task,
      destination,
    })
    yield* requireReplyAllowed({
      deps: deps.messages,
      sender: task,
      destination,
    })
    let messageId = args.messageId ?? ""
    let targetEntryId: string | undefined
    if (destination.kind === "conversation") {
      messageId = journalEntryIdOf(messageId) ?? messageId
      const { items } = yield* deps.reader.threadConversation({
        taskId: destination.taskId,
        reader: { kind: "task", taskId: task.taskId },
      })
      const target =
        args.messageId === undefined
          ? items.findLast(
              (item) =>
                item.kind === "turn" &&
                item.value.taskId === destination.taskId &&
                item.turn?.submission.kind === "prompt",
            )
          : items.find(
              (item) =>
                (item.kind === "turn" || item.kind === "message") &&
                (item.entry.entryId === messageId ||
                  (item.kind === "turn" &&
                    (item.value.turnId === messageId ||
                      `${item.value.taskId}:turn:${item.value.turnId}` ===
                        messageId))),
            )
      if (
        target === undefined ||
        (target.kind === "message" &&
          (target.value.destination.kind !== "conversation" ||
            target.value.destination.taskId !== destination.taskId))
      )
        return yield* Effect.fail(
          new TaskVerbRejection({
            reason: "refused",
            message:
              "message_unknown: that message is not in this conversation; nothing changed.",
            explanation:
              "message_unknown: that message is not in this conversation; nothing changed.",
          }),
        )
      messageId = target.entry.entryId
      targetEntryId = target.entry.entryId
    }
    const own = yield* deps.reader.taskConversation({ taskId: task.taskId })
    if (destination.kind === "channel" && args.messageId !== undefined) {
      const sentId = journalEntryIdOf(args.messageId) ?? args.messageId
      const sent = own.find(
        (item) =>
          item.kind === "message" &&
          item.entry.entryId === sentId &&
          item.value.destination.kind === "channel",
      )
      if (sent?.kind === "message") {
        const delivered = own.find(
          (item) =>
            item.kind === "delivered" &&
            item.value.taskId === sent.value.taskId &&
            item.value.toolCallId === sent.value.toolCallId,
        )
        if (delivered?.kind !== "delivered")
          return yield* Effect.fail(
            new TaskVerbRejection({
              reason: "refused",
              message:
                "message_not_delivered: that message has not reached the channel yet, so it has no id there to react to; nothing changed.",
              explanation:
                "message_not_delivered: that message has not reached the channel yet, so it has no id there to react to; nothing changed.",
            }),
          )
        messageId = delivered.value.platformMessageId
      }
    }
    const previous = own.find(
      (item) =>
        item.kind === "reaction" &&
        "toolCallId" in item.value &&
        item.value.toolCallId === toolCallId,
    )
    if (previous?.kind === "reaction") {
      if (
        previous.value.messageId !== messageId ||
        previous.value.emoji !== args.emoji ||
        previous.value.action !== args.action ||
        canonicalJson(previous.value.destination) !== canonicalJson(destination)
      )
        return yield* Effect.fail(
          new TaskVerbRejection({
            reason: "refused",
            message:
              "reaction_call_conflict: this tool call already recorded a different reaction.",
            explanation:
              "reaction_call_conflict: this tool call already recorded a different reaction.",
          }),
        )
      return {
        summary: "The reaction was already applied.",
        evidenceRefs: [],
        output: {
          kind: "message_reacted",
          reactionId: previous.entry.entryId,
          replayed: true,
        },
      }
    }
    if (destination.kind === "channel") {
      if (args.messageId === undefined)
        return yield* Effect.fail(
          new TaskVerbRejection({
            reason: "invalid_arguments",
            message:
              "message_required: name the channel message to react to by the Channel message id shown with it; nothing changed.",
            explanation:
              "message_required: name the channel message to react to by the Channel message id shown with it; nothing changed.",
          }),
        )
      if (Option.isNone(deps.providers))
        return yield* Effect.fail(
          new TaskVerbRejection({
            reason: "refused",
            message: "reaction_unavailable: no channel tools are connected.",
            explanation:
              "reaction_unavailable: no channel tools are connected.",
          }),
        )
      const providers = deps.providers.value
      const space = yield* deps.messages.database.db
        .select({ slug: outerUserSpaces.slug })
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, task.identity.spaceId))
        .get()
      if (space === undefined)
        return yield* Effect.fail(
          new TaskVerbRejection({
            reason: "refused",
            message: "space_unknown: the Task's Space is unavailable.",
            explanation: "space_unknown: the Task's Space is unavailable.",
          }),
        )
      const senders = yield* channelSendersFor({
        database: deps.messages.database,
        task,
        channel: destination.channel,
        thread: destination.thread,
      })
      const available = yield* Effect.forEach(senders, (personId) =>
        providers
          .listServers({
            personId,
            spaceId: task.identity.spaceId,
            spaceSlug: space.slug,
          })
          .pipe(
            Effect.map((servers) =>
              servers
                .filter(
                  (server) =>
                    server.providerId === destination.channel &&
                    server.capabilities.tools.some(
                      (tool) =>
                        tool.name === CHANNEL_REACTION_TOOL &&
                        channelSupportsAction(tool.inputSchema, args.action),
                    ),
                )
                .map((server) => ({ personId, server })),
            ),
          ),
      )
      const selected = available.flat()[0]
      if (selected === undefined)
        return yield* Effect.fail(
          new TaskVerbRejection({
            reason: "refused",
            message:
              "reaction_unsupported: the channel has no connected reaction tool in this Space.",
            explanation:
              "reaction_unsupported: the channel has no connected reaction tool in this Space.",
          }),
        )
      const result = yield* providers
        .callTool({
          personId: selected.personId,
          spaceId: task.identity.spaceId,
          spaceSlug: space.slug,
          serverId: selected.server.serverId,
          toolName: CHANNEL_REACTION_TOOL,
          chatJid: destination.thread,
          args: {
            chatJid: destination.thread,
            messageId,
            emoji: args.emoji,
            action: args.action,
          },
        })
        .pipe(Effect.timeout("20 seconds"))
      if (result.isError)
        return yield* Effect.fail(
          new Error(`reaction_failed: ${JSON.stringify(result.content)}`),
        )
    }
    const entry = yield* deps.conversation.commitMessageReacted({
      value: {
        taskId: task.taskId,
        attemptId: sourceAttemptOf(invocation),
        toolCallId,
        destination,
        messageId,
        emoji: args.emoji,
        action: args.action,
      },
      author: { kind: "runtime", personId: task.identity.personId },
      ...(targetEntryId === undefined ? {} : { targetEntryId }),
    })
    return {
      summary: `${args.action === "add" ? "Added" : "Removed"} reaction ${args.emoji}.`,
      evidenceRefs: [],
      output: {
        kind: "message_reacted",
        reactionId: entry.entryId,
        messageId,
        action: args.action,
        emoji: args.emoji,
      },
    }
  })
}
