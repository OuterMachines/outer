import type { ConversationReactionInputSchema } from "@outer/gate/contracts/message-send"
import {
  CONVERSATION_REACT_COMMAND,
  CONVERSATION_REACT_COMMAND_SCHEMA_VERSION,
  ConversationReactCommandSchema,
  ConversationReactResultSchema,
  type ConversationReactCommand,
  type ConversationReactResult,
} from "@outer/gate/contracts/journal-command-kinds"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option, Schema } from "effect"
import { reactToConversationMessage } from "#outer/conversation/person-message-reaction"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import {
  deliverPersonCommands,
  PersonCommandError,
  queuePersonCommand,
  relayPersonCommand,
} from "#outer/journal/person-command"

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

function queueConversationReaction(command: Reaction) {
  return Effect.gen(function* () {
    const { commandId, payload } = yield* reactionPayload(command)
    yield* queuePersonCommand({
      person: command.person,
      kind: CONVERSATION_REACT_COMMAND,
      commandId,
      target: command.rootId,
      payload,
    })
    return commandId
  }).pipe(Effect.mapError(relayError("The reaction could not be recorded.")))
}

export function deliverConversationReactions(commandId?: string) {
  return deliverPersonCommands({
    kind: CONVERSATION_REACT_COMMAND,
    ...(commandId === undefined ? {} : { commandId }),
    refused: (command, message) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          ConversationReactCommandSchema,
        )(command.payload)
        return {
          person: payload.person,
          result: yield* asJsonObject(
            yield* Schema.encodeEffect(ConversationReactResultSchema)({
              kind: "refused",
              code: "message_not_found",
              message,
            }),
          ),
        }
      }),
    address: (command) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          ConversationReactCommandSchema,
        )(command.payload, { onExcessProperty: "error" })
        if (
          payload.commandId !== command.commandId ||
          payload.rootId !== command.target
        )
          return yield* new ConversationReactionRelayError({
            message: "The queued reaction changed its committed address.",
          })
        return {
          person: payload.person,
          taskId: payload.rootId,
          spaceId: payload.spaceId,
        }
      }),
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
    const relayed = yield* relayPersonCommand({
      person: input.person,
      holder: input.holderComputerId,
      queue: queueConversationReaction({
        rootId: input.rootId,
        spaceId: input.spaceId,
        person: input.person,
        reaction: input.reaction,
      }).pipe(
        Effect.mapError(
          (cause) => new PersonCommandError({ message: cause.message, cause }),
        ),
      ),
      deliver: deliverConversationReactions,
    }).pipe(
      Effect.mapError(relayError("The reaction's delivery could not be read.")),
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

export function receiveConversationReaction(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      ConversationReactCommandSchema,
    )(input.command.payload, { onExcessProperty: "error" })
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.rootId ||
      input.target.subject !== payload.rootId ||
      input.target.spaceId !== payload.spaceId
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The reaction changed its signed source entry or its conversation.",
      })
    const decided = (result: ConversationReactResult) =>
      Schema.encodeEffect(ConversationReactResultSchema)(result).pipe(
        Effect.flatMap(asJsonObject),
        Effect.map((encoded) => ({ result: encoded })),
      )
    if (!ownerPrincipalRefsEqual(payload.person, input.sourceOwner))
      return yield* decided({
        kind: "refused",
        code: "not_reactor",
        message:
          "The reaction names a person other than the one whose computer signed it.",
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
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message:
              "The conversation's computer could not take the reaction yet.",
            cause,
          }),
    ),
  )
}
