import { carriedMessageFilesHere } from "#outer/fleet/carried-message-files"
import { messageFilesNamedApart } from "#outer/conversation/turn-attachments"
import {
  REQUEST_ANSWER_COMMAND,
  REQUEST_TASK_ANSWER_COMMAND,
  CONVERSATION_REACT_COMMAND,
  TASK_COMMAND_RELAY,
  TASK_RAISE_COMMAND,
  DELEGATED_TASK_COMMAND,
  DelegatedTaskCommandSchema,
  MEMBER_TURN_COMMAND,
  MEMBER_DELIVERED_COMMAND,
  FOLDER_MERGE_COMMAND,
  COPY_MERGE_COMMAND,
  TASK_ASK_COMMAND,
  RequestAnswerCommandSchema,
  RequestTaskAnswerCommandSchema,
  TaskAskCommandSchema,
  TaskAskResultSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { waitOnAsked } from "#outer/task/core/task-ask-relay"
import { receiveTaskAsk } from "#outer/task/core/task-ask"
import { receiveFolderMerge } from "#outer/folders/folder-merge-forward"
import { receiveCopyMerge } from "#outer/folders/copy-merge-relay"
import { receivePlaceProvision } from "#outer/execution-host/place-provision-command"
import { receiveSpaceWarm } from "#outer/execution-host/space-warm-command"
import { receiveSourceEvent } from "#outer/task/triggers/source-event-receive"
import { Clock, Effect, Layer, Option, Predicate, Schema } from "effect"
import { refusedResultOf } from "#outer/task/core/addressed-command-kinds"
import { recordRefusedAnswer } from "#outer/journal/person-answer-refused"
import { recordRefusedTurn } from "#outer/journal/person-turn-outbound"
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
  type JournalCommandReceiveInput,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import {
  applyAddressedTaskReturn,
  receiveTaskReturn,
} from "#outer/task/core/return-transport"
import { receiveRequestAnswer } from "#outer/task/core/request-answer-relay"
import { receiveRequestTaskAnswer } from "#outer/task/core/request-task-answer-relay"
import { applyAddressedConversationReaction } from "#outer/conversation/conversation-reaction-relay"
import { applyAddressedRaise } from "#outer/task/core/raise-relay"
import {
  applyAddressedTaskCommand,
  noteRefusedEndHere,
} from "#outer/roots/task-command-relay"
import { commandRequestedKind } from "#outer/journal/command-kinds"
import { SpaceSubtreeCommandService } from "#outer/spaces/subtree/commands"
import { receiveMemberTurn } from "#outer/task/ingress/member-turn-receive"
import { receiveMemberDelivered } from "#outer/task/ingress/member-delivered-receive"
import {
  PLACE_PROVISION_COMMAND,
  SPACE_WARM_COMMAND,
  TASK_SOURCE_EVENT_COMMAND,
} from "@outer/gate/contracts/journal-command"
type Input = Parameters<typeof JournalCommandReceiver.Service.receive>[0]

type Answered = Schema.Schema.Type<typeof Schema.JsonObject>

function unreadable(error: Error): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 6; depth += 1) {
    if (Schema.isSchemaError(current)) return true
    current = Predicate.hasProperty(current, "cause")
      ? current.cause
      : undefined
  }
  return false
}

const RETURNS_HEARD_KEPT = 4_096

const decodeAsk = Schema.decodeUnknownOption(TaskAskCommandSchema)
const decodeAskResult = Schema.decodeUnknownOption(TaskAskResultSchema)

const decodeRequestAnswer = Schema.decodeUnknownOption(
  RequestAnswerCommandSchema,
)
const decodeRequestTaskAnswer = Schema.decodeUnknownOption(
  RequestTaskAnswerCommandSchema,
)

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
      | Effect.Services<ReturnType<typeof applyAddressedConversationReaction>>
      | Effect.Services<ReturnType<typeof applyAddressedRaise>>
      | Effect.Services<ReturnType<typeof applyAddressedTaskCommand>>
      | Effect.Services<ReturnType<typeof receiveMemberTurn>>
      | Effect.Services<ReturnType<typeof receiveMemberDelivered>>
      | Effect.Services<ReturnType<typeof receivePlaceProvision>>
      | Effect.Services<ReturnType<typeof receiveSpaceWarm>>
      | Effect.Services<ReturnType<typeof receiveSourceEvent>>
      | Effect.Services<ReturnType<typeof receiveFolderMerge>>
      | Effect.Services<ReturnType<typeof receiveTaskAsk>>
      | Effect.Services<ReturnType<typeof recordRefusedAnswer>>
      | Effect.Services<ReturnType<typeof recordRefusedTurn>>
      | Effect.Services<ReturnType<typeof waitOnAsked>>
    >()
    const returnsHeard = new Map<string, number>()
    const returnHeardAt = (commandId: string) =>
      Effect.gen(function* () {
        const known = returnsHeard.get(commandId)
        if (known !== undefined) return known
        const now = yield* Clock.currentTimeMillis
        if (returnsHeard.size >= RETURNS_HEARD_KEPT) {
          const oldest = returnsHeard.keys().next()
          if (oldest.done !== true) returnsHeard.delete(oldest.value)
        }
        returnsHeard.set(commandId, now)
        return now
      })
    const receiveAddressed = (input: JournalCommandReceiveInput) =>
      Effect.gen(function* () {
        if (input.command.kind === REQUEST_ANSWER_COMMAND)
          return yield* receiveRequestAnswer(input)
        if (input.command.kind === REQUEST_TASK_ANSWER_COMMAND)
          return yield* receiveRequestTaskAnswer(input)
        if (input.command.kind === TASK_ASK_COMMAND)
          return yield* receiveTaskAsk(input)
        return yield* receiveSourceEvent(input)
      })
    return JournalCommandReceiver.of({
      receive: (input) =>
        Effect.gen(function* () {
          if (input.command.kind === DELEGATED_TASK_COMMAND)
            return yield* receiveDelegatedTask(input)
          if (input.command.kind === "task.return")
            return yield* receiveTaskReturn(input)
          if (input.command.kind === MEMBER_TURN_COMMAND)
            return yield* receiveMemberTurn(input)
          if (input.command.kind === MEMBER_DELIVERED_COMMAND)
            return yield* receiveMemberDelivered(input)
          if (input.command.kind === FOLDER_MERGE_COMMAND)
            return yield* receiveFolderMerge(input)
          if (input.command.kind === COPY_MERGE_COMMAND)
            return yield* receiveCopyMerge(input)
          if (input.command.kind === PLACE_PROVISION_COMMAND)
            return yield* receivePlaceProvision(input)
          if (input.command.kind === SPACE_WARM_COMMAND)
            return yield* receiveSpaceWarm(input)
          return yield* new JournalCommandRelayError({
            code: "refused",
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
      applyAddressed: (command) =>
        Effect.gen(function* () {
          if (command.kind === TASK_COMMAND_RELAY)
            return (yield* applyAddressedTaskCommand(command)).result
          if (command.kind === CONVERSATION_REACT_COMMAND)
            return yield* applyAddressedConversationReaction(command)
          if (command.kind === TASK_RAISE_COMMAND)
            return yield* applyAddressedRaise(command)
          if (command.kind === "task.return")
            return yield* applyAddressedTaskReturn(
              command,
              yield* returnHeardAt(command.commandId),
            ).pipe(
              Effect.tap(() =>
                Effect.sync(() => returnsHeard.delete(command.commandId)),
              ),
              Effect.tapError((failure) =>
                failure instanceof JournalCommandRelayError &&
                failure.code === "refused"
                  ? Effect.sync(() => returnsHeard.delete(command.commandId))
                  : Effect.void,
              ),
            )
          const author = command.entry.author
          const asker =
            author.kind === "person"
              ? author.person
              : author.kind === "runtime"
                ? author.for
                : undefined
          if (asker === undefined)
            return yield* new JournalCommandRelayError({
              code: "refused",
              message:
                "A command addressed to a Task names the person it was asked for.",
            })
          const here = yield* local.current()
          const input: JournalCommandReceiveInput = {
            beginMutation: Effect.fail(
              new JournalCommandRelayError({
                code: "refused",
                message:
                  "A command addressed to a Task cannot start a computer action.",
              }),
            ),
            command: {
              commandId: command.commandId,
              kind: command.kind,
              sourceEntryId: command.entry.entryId,
              sourceTaskId: null,
              target: command.taskId,
              payload: command.payload,
            },
            sourceOwner: asker,
            sourceComputer: { computerId: command.entry.log.author },
            sourceEntry: command.entry,
            transport: null,
            target: {
              owner: command.spaceOwner,
              computer: { computerId: here.computerId },
              spaceId: command.spaceId,
              subject: command.taskId,
            },
            request: () =>
              Effect.fail(
                new JournalCommandRelayError({
                  message:
                    "A command addressed to a Task asks no other computer.",
                }),
              ),
          }
          if (
            command.kind === REQUEST_ANSWER_COMMAND ||
            command.kind === REQUEST_TASK_ANSWER_COMMAND ||
            command.kind === TASK_ASK_COMMAND ||
            command.kind === TASK_SOURCE_EVENT_COMMAND
          )
            return (yield* receiveAddressed(input)).result
          return yield* new JournalCommandRelayError({
            code: "refused",
            message: `This computer applies no ${command.kind} command addressed to a Task.`,
          })
        }).pipe(
          Effect.provide(context),
          Effect.mapError((cause) =>
            unreadable(cause)
              ? new JournalCommandRelayError({
                  code: "refused",
                  message:
                    "This computer cannot read what was asked; it may come from a newer Outer than this computer runs.",
                  cause,
                })
              : cause instanceof JournalCommandRelayError
                ? cause
                : new JournalCommandRelayError({
                    message:
                      "The command addressed to the Task could not be applied yet.",
                    cause,
                  }),
          ),
          Effect.catchIf(
            (cause) => cause.code === "refused",
            (cause) =>
              Effect.succeed(refusedResultOf(command.kind, cause.message)),
          ),
        ),
      afterApplied: (command, result) =>
        Effect.gen(function* () {
          if (command.kind === TASK_ASK_COMMAND) {
            const asked = decodeAsk(command.payload)
            const admitted = decodeAskResult(result)
            if (
              Option.isSome(asked) &&
              Option.isSome(admitted) &&
              admitted.value.kind === "admitted"
            )
              yield* waitOnAsked(asked.value.askingTaskId, admitted.value.waits)
            return
          }
          if (command.kind === TASK_COMMAND_RELAY) {
            yield* recordRefusedTurn({
              command: {
                kind: command.kind,
                commandId: command.commandId,
                sourceEntryId: command.entry.entryId,
                payload: command.payload,
              },
              result,
            })
            yield* noteRefusedEndHere(command, result)
            return
          }
          if (
            command.kind !== REQUEST_ANSWER_COMMAND &&
            command.kind !== REQUEST_TASK_ANSWER_COMMAND
          )
            return
          const answer = Option.orElse(
            Option.map(decodeRequestAnswer(command.payload), (payload) => ({
              ...payload,
              person: payload.answerer,
            })),
            () => decodeRequestTaskAnswer(command.payload),
          )
          if (Option.isNone(answer)) return
          yield* recordRefusedAnswer({
            person: answer.value.person,
            commandId: command.commandId,
            requestId: answer.value.requestId,
            requestTaskId: answer.value.requestTaskId,
            result,
          })
        }).pipe(
          Effect.provide(context),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "A refused command could not be recorded where its person reads it, so they are not told why it was not taken.",
              { commandId: command.commandId, cause },
            ),
          ),
        ),
      arrives: () => Effect.void,
      probes: () => false,
      probe: () =>
        Effect.fail(
          new JournalCommandRelayError({
            message: "This computer answers no probe of a command.",
          }),
        ),
    })
  }),
)
