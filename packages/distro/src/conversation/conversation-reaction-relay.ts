import {
  addressPersonCommand,
  type AddressedCommand,
} from "#outer/task/core/addressed-commands"
import type { ConversationReactionInputSchema } from "@outer/gate/contracts/message-send"
import {
  CONVERSATION_REACT_COMMAND,
  CONVERSATION_REACT_COMMAND_SCHEMA_VERSION,
  ConversationReactCommandSchema,
  ConversationReactResultSchema,
  type ConversationReactCommand,
  type ConversationReactResult,
} from "@outer/gate/contracts/journal-command-kinds"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option, Schema } from "effect"
import { reactToConversationMessage } from "#outer/conversation/person-message-reaction"
import { durableIdentityDigest } from "#outer/crypto/hash"

export class ConversationReactionRelayError extends Data.TaggedError(
  "ConversationReactionRelayError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

function relayError(message: string) {
  return (cause: unknown) =>
    new ConversationReactionRelayError({ message, cause })
}

type Reaction = Omit<ConversationReactCommand, "schemaVersion" | "commandId">

const asJsonObject = (value: unknown) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
    JSON.stringify(value),
  )

function reactionPayload(command: Reaction) {
  return Effect.gen(function* () {
    const digest = yield* durableIdentityDigest(
      "outer.conversation-react-command.v1",
      [
        canonicalJson({
          rootId: command.rootId,
          person: command.person.contextIdentityId,
          reaction: command.reaction,
        }),
      ],
    )
    const commandId = `conversation-react:sha256:${digest}`
    return {
      commandId,
      payload: yield* asJsonObject(
        yield* Schema.encodeEffect(ConversationReactCommandSchema)({
          ...command,
          schemaVersion: CONVERSATION_REACT_COMMAND_SCHEMA_VERSION,
          commandId,
        }),
      ),
    }
  })
}

type RelayedConversationReaction =
  | { readonly kind: "awaiting"; readonly commandId: string }
  | {
      readonly kind: "decided"
      readonly commandId: string
      readonly result: ConversationReactResult
    }

export function relayConversationReaction(input: {
  readonly rootId: string
  readonly spaceId: string
  readonly person: ConversationReactCommand["person"]
  readonly reaction: typeof ConversationReactionInputSchema.Type
  readonly holderComputerId: string
}) {
  return Effect.gen(function* () {
    const { commandId, payload } = yield* reactionPayload({
      rootId: input.rootId,
      spaceId: input.spaceId,
      person: input.person,
      reaction: input.reaction,
    }).pipe(Effect.mapError(relayError("The reaction could not be recorded.")))
    const relayed = yield* addressPersonCommand({
      person: input.person,
      sentBy: "runtime",
      kind: CONVERSATION_REACT_COMMAND,
      commandId,
      payload,
      taskId: input.rootId,
      spaceId: input.spaceId,
    }).pipe(
      Effect.mapError(
        relayError("The reaction could not be addressed to its conversation."),
      ),
    )
    if (Option.isNone(relayed.decided))
      return {
        kind: "awaiting",
        commandId: relayed.commandId,
      } satisfies RelayedConversationReaction
    return {
      kind: "decided",
      commandId: relayed.commandId,
      result: yield* Schema.decodeUnknownEffect(ConversationReactResultSchema)(
        relayed.decided.value,
      ).pipe(
        Effect.mapError(
          relayError("The reaction's recorded decision is unreadable."),
        ),
      ),
    } satisfies RelayedConversationReaction
  })
}

export function applyAddressedConversationReaction(command: AddressedCommand) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      ConversationReactCommandSchema,
    )(command.payload, { onExcessProperty: "error" })
    const author = command.entry.author
    const decided = (result: ConversationReactResult) =>
      Schema.encodeEffect(ConversationReactResultSchema)(result).pipe(
        Effect.flatMap(asJsonObject),
      )
    if (
      author.kind !== "person" ||
      author.person.contextIdentityId !== payload.person.contextIdentityId ||
      payload.rootId !== command.taskId ||
      payload.spaceId !== command.spaceId ||
      payload.commandId !== command.commandId
    )
      return yield* decided({
        kind: "refused",
        code: "not_reactor",
        message:
          "The reaction addressed to the conversation names a conversation or a person other than the one whose computer signed it.",
      })
    const reacted = yield* reactToConversationMessage({
      rootId: payload.rootId,
      personId: payload.person.contextIdentityId,
      reaction: payload.reaction,
    })
    if (Option.isNone(reacted))
      return yield* decided({
        kind: "refused",
        code: "message_not_found",
        message: "This conversation holds no such message to react to.",
      })
    return yield* decided({ kind: "reacted" })
  })
}
