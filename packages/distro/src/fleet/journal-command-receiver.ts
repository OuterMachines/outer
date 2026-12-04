import { PEER_PROTOCOL_VERSION } from "@outer/gate/contracts/computer-pairing"
import { carriedMessageFilesHere } from "#outer/fleet/carried-message-files"
import { messageFilesNamedApart } from "#outer/conversation/turn-attachments"
import {
  REQUEST_ANSWER_COMMAND,
  REQUEST_TASK_ANSWER_COMMAND,
  CONVERSATION_REACT_COMMAND,
  TASK_COMMAND_RELAY,
  SEAT_HANDOFF_COMMAND,
  SPACE_RULES_CHANGE_COMMAND,
  TASK_RUN_COMMAND,
  DELEGATED_TASK_COMMAND,
  DelegatedTaskCommandSchema,
  MEMBER_TURN_COMMAND,
  MEMBER_DELIVERED_COMMAND,
  FOLDER_MERGE_COMMAND,
  COPY_MERGE_COMMAND,
  TASK_ASK_COMMAND,
} from "@outer/gate/contracts/journal-command-kinds"
import { receiveTaskAsk } from "#outer/task/core/task-ask"
import { receiveFolderMerge } from "#outer/folders/folder-merge-forward"
import { receiveCopyMerge } from "#outer/folders/copy-merge-relay"
import { receiveLend } from "#outer/plugins/account-lend"
import { receivePlaceProvision } from "#outer/execution-host/place-provision-command"
import { receiveSpaceWarm } from "#outer/execution-host/space-warm-command"
import { receiveSourceEvent } from "#outer/task/triggers/source-event-receive"
import { Effect, Layer, Schema } from "effect"
import {
  mentionsThisComputer,
  namingComputerIn,
} from "#outer/computers/computer-wording"
import {
  LocalComputerIdentity,
  type LocalComputerIdentityApi,
} from "#outer/computers/local-computer-identity"
import {
  JournalCommandReceiver,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import { receiveTaskReturn } from "#outer/task/core/return-transport"
import { receiveRequestAnswer } from "#outer/task/core/request-answer-relay"
import { receiveRequestTaskAnswer } from "#outer/task/core/request-task-answer-relay"
import { receiveConversationReaction } from "#outer/conversation/conversation-reaction-relay"
import { receiveTaskCommand } from "#outer/roots/task-command-relay"
import { commandRequestedKind } from "#outer/journal/command-kinds"
import { SpaceSubtreeCommandService } from "#outer/spaces/subtree/commands"
import { receiveSeatHandoff } from "#outer/fleet/seat-handoff"
import {
  probeTaskRun,
  receiveTaskRun,
  seatArrivesForRun,
} from "#outer/execution-host/computer-ask"
import { receiveSpaceRulesChange } from "#outer/spaces/space-rules-change-command"
import { receiveMemberTurn } from "#outer/task/ingress/member-turn-receive"
import { receiveMemberDelivered } from "#outer/task/ingress/member-delivered-receive"
import {
  PLACE_PROVISION_COMMAND,
  SPACE_WARM_COMMAND,
  TASK_SOURCE_EVENT_COMMAND,
  PLUGIN_ACCOUNT_LEND_COMMAND,
} from "@outer/gate/contracts/journal-command"
import {
  PEER_CALL_UNKNOWN,
  PEER_FIELDS_UNKNOWN,
} from "@outer/gate/contracts/computer-pairing"
import {
  decodePeerMessage,
  isPeerWireMessage,
  PeerFieldsNotUnderstood,
} from "@outer/gate/contracts/peer-wire"

type Input = Parameters<typeof JournalCommandReceiver.Service.receive>[0]

const payloadNotUnderstood = (input: Input) => {
  const name = `journal-command.${input.command.kind}.payload`
  return isPeerWireMessage(name)
    ? decodePeerMessage(name)(
        input.command.payload,
        PEER_PROTOCOL_VERSION,
      ).pipe(
        Effect.match({
          onSuccess: () => undefined,
          onFailure: (failure) =>
            failure instanceof PeerFieldsNotUnderstood
              ? new JournalCommandRelayError({
                  code: PEER_FIELDS_UNKNOWN,
                  message: `This computer cannot take ${failure.fields.join(", ")} in a ${input.command.kind} command yet: it runs an Outer that does not know ${failure.fields.length === 1 ? "that field" : "those fields"}, so nothing was stored or done.`,
                  fields: failure.fields,
                })
              : undefined,
        }),
      )
    : Effect.succeed(undefined)
}

type Answered = Schema.Schema.Type<typeof Schema.JsonObject>

function namedForAsker(
  local: LocalComputerIdentityApi,
  input: Input,
  answered: Answered,
) {
  if (!mentionsThisComputer(JSON.stringify(answered)))
    return Effect.succeed(answered)
  return local.named().pipe(
    Effect.flatMap((computer) =>
      computer.computerId === input.sourceComputer.computerId
        ? Effect.succeed(answered)
        : namingComputerIn({
            schema: Schema.JsonObject,
            value: answered,
            computerName: computer.name,
          }),
    ),
    Effect.orElseSucceed(() => answered),
  )
}

function receiveDelegatedTask(input: Input) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      DelegatedTaskCommandSchema,
    )(input.command.payload, { onExcessProperty: "error" })
    if (
      input.sourceEntry.kind !== commandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.source.taskId ||
      input.command.commandId !== payload.commandId ||
      input.command.sourceTaskId !== payload.source.taskId ||
      input.command.target !== payload.targetSpaceId ||
      input.target.spaceId !== payload.targetSpaceId
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The delegated command changed its signed source Task or target Space.",
      })
    const files = messageFilesNamedApart([
      ...(payload.fileHandoff ?? []).flatMap((handoff) => handoff.files),
      ...(payload.forwarded ?? []).flatMap((turn) => turn.files),
    ])
    yield* carriedMessageFilesHere(files, input)
    const result = yield* (yield* SpaceSubtreeCommandService)
      .admitDelegatedCommand({
        payload,
        sourceOwner: input.sourceOwner,
        sourceComputer: input.sourceComputer,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new JournalCommandRelayError({
              message: "The target Space could not decide the delegation yet.",
              cause,
            }),
        ),
      )
    return {
      result: yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.JsonObject),
      )(JSON.stringify(result)),
    }
  })
}

export const journalCommandReceiverLayer = Layer.effect(
  JournalCommandReceiver,
  Effect.gen(function* () {
    const local = yield* LocalComputerIdentity
    const context = yield* Effect.context<
      | Effect.Services<ReturnType<typeof receiveDelegatedTask>>
      | Effect.Services<ReturnType<typeof receiveTaskReturn>>
      | Effect.Services<ReturnType<typeof receiveRequestAnswer>>
      | Effect.Services<ReturnType<typeof receiveRequestTaskAnswer>>
      | Effect.Services<ReturnType<typeof receiveConversationReaction>>
      | Effect.Services<ReturnType<typeof receiveTaskCommand>>
      | Effect.Services<ReturnType<typeof receiveMemberTurn>>
      | Effect.Services<ReturnType<typeof receiveMemberDelivered>>
      | Effect.Services<ReturnType<typeof receiveSeatHandoff>>
      | Effect.Services<ReturnType<typeof receiveSpaceRulesChange>>
      | Effect.Services<ReturnType<typeof receiveTaskRun>>
      | Effect.Services<ReturnType<typeof probeTaskRun>>
      | Effect.Services<ReturnType<typeof seatArrivesForRun>>
      | Effect.Services<ReturnType<typeof receiveLend>>
      | Effect.Services<ReturnType<typeof receivePlaceProvision>>
      | Effect.Services<ReturnType<typeof receiveSpaceWarm>>
      | Effect.Services<ReturnType<typeof receiveSourceEvent>>
      | Effect.Services<ReturnType<typeof receiveFolderMerge>>
      | Effect.Services<ReturnType<typeof receiveTaskAsk>>
    >()
    return JournalCommandReceiver.of({
      receive: (input) =>
        Effect.gen(function* () {
          const refused = yield* payloadNotUnderstood(input)
          if (refused !== undefined) return yield* refused
          if (input.command.kind === DELEGATED_TASK_COMMAND)
            return yield* receiveDelegatedTask(input)
          if (input.command.kind === "task.return")
            return yield* receiveTaskReturn(input)
          if (input.command.kind === REQUEST_ANSWER_COMMAND)
            return yield* receiveRequestAnswer(input)
          if (input.command.kind === REQUEST_TASK_ANSWER_COMMAND)
            return yield* receiveRequestTaskAnswer(input)
          if (input.command.kind === CONVERSATION_REACT_COMMAND)
            return yield* receiveConversationReaction(input)
          if (input.command.kind === TASK_COMMAND_RELAY)
            return yield* receiveTaskCommand(input)
          if (input.command.kind === MEMBER_TURN_COMMAND)
            return yield* receiveMemberTurn(input)
          if (input.command.kind === MEMBER_DELIVERED_COMMAND)
            return yield* receiveMemberDelivered(input)
          if (input.command.kind === SEAT_HANDOFF_COMMAND)
            return yield* receiveSeatHandoff(input)
          if (input.command.kind === SPACE_RULES_CHANGE_COMMAND)
            return yield* receiveSpaceRulesChange(input)
          if (input.command.kind === FOLDER_MERGE_COMMAND)
            return yield* receiveFolderMerge(input)
          if (input.command.kind === COPY_MERGE_COMMAND)
            return yield* receiveCopyMerge(input)
          if (input.command.kind === TASK_RUN_COMMAND)
            return yield* receiveTaskRun(input)
          if (input.command.kind === TASK_ASK_COMMAND)
            return yield* receiveTaskAsk(input)
          if (input.command.kind === PLUGIN_ACCOUNT_LEND_COMMAND)
            return yield* receiveLend(input)
          if (input.command.kind === PLACE_PROVISION_COMMAND)
            return yield* receivePlaceProvision(input)
          if (input.command.kind === SPACE_WARM_COMMAND)
            return yield* receiveSpaceWarm(input)
          if (input.command.kind === TASK_SOURCE_EVENT_COMMAND)
            return yield* receiveSourceEvent(input)
          return yield* new JournalCommandRelayError({
            code: PEER_CALL_UNKNOWN,
            message: `This computer takes no ${input.command.kind} command: it runs an Outer that does not know that kind of command.`,
          })
        }).pipe(
          Effect.provide(context),
          Effect.flatMap((received) =>
            namedForAsker(local, input, received.result).pipe(
              Effect.map((result) => ({ ...received, result })),
            ),
          ),
          Effect.mapError((cause) =>
            cause instanceof JournalCommandRelayError
              ? cause
              : new JournalCommandRelayError({
                  message:
                    "The target's command admission remains unavailable.",
                  cause,
                }),
          ),
        ),
      arrives: (input) =>
        input.command.kind === TASK_RUN_COMMAND
          ? payloadNotUnderstood(input).pipe(
              Effect.flatMap((refused) =>
                refused === undefined
                  ? seatArrivesForRun(input).pipe(Effect.provide(context))
                  : Effect.void,
              ),
            )
          : Effect.void,
      probes: (kind) => kind === TASK_RUN_COMMAND,
      probe: (input) =>
        input.command.kind === TASK_RUN_COMMAND
          ? payloadNotUnderstood(input).pipe(
              Effect.flatMap((refused) =>
                refused === undefined
                  ? probeTaskRun(input).pipe(
                      Effect.provide(context),
                      Effect.flatMap((answered) =>
                        namedForAsker(local, input, answered),
                      ),
                    )
                  : Effect.fail(refused),
              ),
            )
          : Effect.fail(
              new JournalCommandRelayError({
                message:
                  "This target answers probes only for requests to run a Task.",
              }),
            ),
    })
  }),
)
