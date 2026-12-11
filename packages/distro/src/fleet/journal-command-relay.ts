import {
  gatewayIsStopping,
  GATEWAY_STOPPING_MESSAGE,
} from "#outer/runtime/gateway-started"
import {
  gatewayUpdateProbation,
  UPDATE_PROBATION_EXCHANGE_MESSAGE,
} from "#outer/gateway/update-probation"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import {
  CommandRequestedSchema,
  computerCommandRequestedKind,
  personCommandRequestedKind,
} from "#outer/journal/command-kinds"
import { commandPayloadDigest } from "#outer/journal/task-command-delivery"
import {
  PLACE_PROVISION_COMMAND,
  SPACE_WARM_COMMAND,
  type ComputerCommandAnswerSchema,
  type ComputerCommandCallSchema,
} from "@outer/gate/contracts/journal-command"
import type { AddressedCommand } from "#outer/task/core/addressed-commands"
import {
  COPY_MERGE_COMMAND,
  FOLDER_MERGE_COMMAND,
  MEMBER_DELIVERED_COMMAND,
  MEMBER_TURN_COMMAND,
  DELEGATED_TASK_COMMAND,
  isJournalCommandKind,
} from "@outer/gate/contracts/journal-command-kinds"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  FleetEd25519Verifier,
  fleetOwnerFactScope,
  type FleetFactJsonValue,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import type { LeadRecord } from "@outer/gate/contracts/lead"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Context,
  Data,
  Duration,
  Effect,
  Fiber,
  Layer,
  Ref,
  Schedule,
  Schema,
} from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  JournalCommandOutcomeValueSchema,
  type JournalCommandTarget,
  type JournalCommandWaiting,
  type OutboxCommand,
} from "@outer/gate/contracts/journal-command"
import {
  collectiveJournalCommandOutcomeKind,
  journalCommandMutationStartedKind,
  journalCommandOutcomeKind,
} from "#outer/fleet/journal-command-kind"
import type { JournalEntry } from "#outer/journal/entry"
import {
  readJournalEntries,
  readJournalEntry,
} from "#outer/journal/record-reads"
import { Journal } from "#outer/journal/journal"
import { JournalCommandConflict } from "#outer/journal/journal-service"
import { spaceOwnerOf } from "#outer/spaces/space-standing"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const ADMITTED_HERE_BEFORE_OUTCOME: ReadonlySet<string> = new Set([
  DELEGATED_TASK_COMMAND,
  "task.return",
])

export class JournalCommandRelayError extends Data.TaggedError(
  "JournalCommandRelayError",
)<{
  readonly message: string
  readonly code?:
    | undefined
    | "identity_conflict"
    | "request_too_large"
    | "not_recorded"
    | "refused"
    | "unauthorized"
    | "seat_disagreement"
  readonly computerName?: string
  readonly fields?: ReadonlyArray<string>
  readonly refusal?: "member_access_revoked" | "refused"
  readonly waiting?: JournalCommandWaiting
  readonly holderComputerId?: string | undefined
  readonly cause?: unknown
}> {}

export type JournalCommandReceiveInput = {
  readonly command: OutboxCommand
  readonly sourceOwner: FleetOwnerRef
  readonly sourceComputer: ComputerIdentityRef
  readonly sourceEntry: JournalEntry
  readonly authority?: Schema.Schema.Type<typeof Schema.JsonObject>
  readonly transport: {
    readonly auth: GatewayAuthContext
    readonly pairId: string
  } | null
  readonly target: JournalCommandTarget
  readonly beginMutation: Effect.Effect<boolean, JournalCommandRelayError>
  readonly request: JournalCommandRequest
}

export class JournalCommandReceiver extends Context.Service<
  JournalCommandReceiver,
  {
    readonly receive: (input: JournalCommandReceiveInput) => Effect.Effect<
      {
        readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
        readonly trustFrontiers?: ReadonlyArray<string>
      },
      JournalCommandRelayError
    >
    readonly arrives: (input: JournalCommandReceiveInput) => Effect.Effect<void>
    readonly applyAddressed: (
      command: AddressedCommand,
    ) => Effect.Effect<
      Schema.Schema.Type<typeof Schema.JsonObject>,
      JournalCommandRelayError
    >
    readonly afterApplied: (
      command: AddressedCommand,
      result: Schema.Schema.Type<typeof Schema.JsonObject>,
    ) => Effect.Effect<void>
    readonly probes: (kind: string) => boolean
    readonly probe: (
      input: JournalCommandReceiveInput,
    ) => Effect.Effect<
      Schema.Schema.Type<typeof Schema.JsonObject>,
      JournalCommandRelayError
    >
  }
>()("@outer/distro/JournalCommandReceiver") {}

type JournalCommandDelivered = {
  readonly entryId: string
  readonly outcomeEntry: LeadRecord
  readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
  readonly outcomeHeld: boolean
}

export type JournalCommandRequest = (input: {
  readonly command: OutboxCommand
  readonly sourceOwner: FleetOwnerRef
  readonly sourceSpaceId?: string
  readonly target: JournalCommandTarget
  readonly authority?: Schema.Schema.Type<typeof Schema.JsonObject>
}) => Effect.Effect<JournalCommandDelivered, JournalCommandRelayError>

const followsTaskHolder = (kind: string) =>
  kind === MEMBER_TURN_COMMAND || kind === MEMBER_DELIVERED_COMMAND

const carriedToComputer = (kind: string) =>
  kind === SPACE_WARM_COMMAND ||
  kind === PLACE_PROVISION_COMMAND ||
  kind === COPY_MERGE_COMMAND ||
  kind === FOLDER_MERGE_COMMAND ||
  followsTaskHolder(kind)

const ELSEWHERE =
  "Direct Journal command requests are retired. Paired computers send supported requests through their lead."

const makeJournalCommandRelay = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const lifetime = yield* Effect.scope
  const admissions = makeKeyedPermits()
  const calls = yield* ComputerServiceCalls
  const journal = yield* Journal
  const verifier = yield* FleetEd25519Verifier
  const local = yield* LocalComputerIdentity
  const identities = yield* ContextIdentityPersistenceRepository
  const refuse = (message: string) =>
    Effect.fail(new JournalCommandRelayError({ message }))
  const boundary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        cause instanceof JournalCommandRelayError
          ? cause
          : cause instanceof JournalCommandConflict
            ? new JournalCommandRelayError({
                code: "identity_conflict",
                message:
                  "This computer already admitted a different command under this command identity and keeps its first outcome.",
                cause,
              })
            : new JournalCommandRelayError({
                message: "The Journal command awaits its outcome.",
                cause,
              }),
      ),
    )
  const digest = (value: FleetFactJsonValue) =>
    verifier.sha256(new TextEncoder().encode(canonicalJson(value)))
  const commandDigest = (
    command: OutboxCommand,
    target: JournalCommandTarget,
  ) => digest({ command, target })
  const confirmed = (entryId: string) =>
    readJournalEntry({ database, entryId, confirmedOnly: true }).pipe(
      Effect.repeat({
        while: (entry) => entry === null,
        schedule: Schedule.spaced("100 millis"),
        times: 10,
      }),
    )
  type Delivery = Parameters<JournalCommandRequest>[0]
  const decision = (
    { command, target, sourceOwner }: Delivery,
    entryId: string,
    allowPreviousHolder = false,
  ) =>
    Effect.gen(function* () {
      const entry = yield* confirmed(entryId)
      if (entry === null)
        return yield* refuse(
          "The signed command decision has not reached this computer yet.",
        )
      const outcome = yield* Schema.decodeUnknownEffect(
        JournalCommandOutcomeValueSchema,
      )(entry.value)
      const recipient = allowPreviousHolder
        ? { ...target, computer: entry.writtenBy.computer }
        : target
      if (
        entry.kind !== journalCommandOutcomeKind.kind ||
        entry.subject !== command.commandId ||
        !ownerPrincipalRefsEqual(entry.writtenBy.owner, target.owner) ||
        entry.writtenBy.computer.computerId !== recipient.computer.computerId ||
        outcome.commandId !== command.commandId ||
        outcome.commandKind !== command.kind ||
        outcome.sourceEntryId !== command.sourceEntryId ||
        outcome.sourceTaskId !== command.sourceTaskId ||
        !ownerPrincipalRefsEqual(outcome.sourceOwner, sourceOwner) ||
        canonicalJson(outcome.target) !== canonicalJson(recipient) ||
        outcome.commandDigest !== (yield* commandDigest(command, recipient))
      )
        return yield* new JournalCommandRelayError({
          code: "identity_conflict",
          message:
            "The signed decision does not match the command sent to that computer.",
        })
      return {
        entryId,
        outcomeEntry: entry.record,
        result: outcome.result,
        outcomeHeld: true,
      }
    })
  const earlierDecision = (input: Delivery) =>
    Effect.gen(function* () {
      const { command, target, sourceOwner } = input
      const entries = yield* readJournalEntries({
        database,
        scope: fleetOwnerFactScope(sourceOwner),
        groups: [journalCommandOutcomeKind.group],
        subject: command.commandId,
      })
      const followsHolder = followsTaskHolder(command.kind)
      const earlier = entries.find(
        (entry) =>
          entry.revision !== null &&
          entry.kind === journalCommandOutcomeKind.kind &&
          (followsHolder ||
            entry.writtenBy.computer.computerId === target.computer.computerId),
      )
      return earlier === undefined
        ? undefined
        : yield* decision(input, earlier.entryId, followsHolder)
    })
  const deliver: JournalCommandRequest = (input) =>
    boundary(
      Effect.gen(function* () {
        if (yield* gatewayUpdateProbation)
          return yield* refuse(UPDATE_PROBATION_EXCHANGE_MESSAGE)
        const { command, target, sourceOwner } = input
        if (
          !carriedToComputer(command.kind) ||
          sourceOwner.kind !== "context_identity" ||
          !ownerPrincipalRefsEqual(sourceOwner, target.owner)
        )
          return yield* refuse(
            "This computer can send only its own person's turns, delivery receipts, Space warming, place setup, Folder merges and held copy requests through that person's lead.",
          )
        const earlier = yield* earlierDecision(input)
        if (earlier !== undefined) return earlier
        const reply = yield* calls.ask({
          personId: sourceOwner.contextIdentityId,
          computerId: target.computer.computerId,
          computerName: target.computer.computerId,
          service: "commands",
          name: "computer-command.request",
          value: { command, target },
          within: Duration.seconds(30),
          what: "This request",
          cannot: "take this request",
          changes: true,
        })
        if (reply.kind !== "recorded")
          return yield* new JournalCommandRelayError({
            message: reply.message,
            ...(reply.kind === "waiting" ? {} : { code: reply.kind }),
          })
        return yield* decision(input, reply.entryId)
      }),
    )
  const receive = (_input: {
    readonly transport: { readonly pairId: string }
  }): Effect.Effect<never, JournalCommandRelayError> =>
    Effect.fail(
      new JournalCommandRelayError({ code: "refused", message: ELSEWHERE }),
    )
  const probe = (
    _input: Parameters<JournalCommandRequest>[0],
  ): Effect.Effect<never, JournalCommandRelayError> => refuse(ELSEWHERE)
  const admit = (input: {
    readonly peer?: string
    readonly command: OutboxCommand
    readonly sourceOwner: FleetOwnerRef
    readonly target: JournalCommandTarget
  }) =>
    boundary(
      Effect.gen(function* () {
        if (input.peer !== undefined && (yield* gatewayIsStopping))
          return yield* refuse(GATEWAY_STOPPING_MESSAGE)
        if (input.peer !== undefined && (yield* gatewayUpdateProbation))
          return yield* refuse(UPDATE_PROBATION_EXCHANGE_MESSAGE)
        const computer = yield* local.current()
        const source = yield* input.peer === undefined
          ? readJournalEntry({ database, entryId: input.command.sourceEntryId })
          : confirmed(input.command.sourceEntryId)
        if (
          input.target.computer.computerId !== computer.computerId ||
          input.command.target !== input.target.subject ||
          source === null ||
          !ownerPrincipalRefsEqual(source.writtenBy.owner, input.sourceOwner)
        )
          return yield* refuse(
            "A local command requires this computer as its target and its own durable source entry.",
          )
        if (input.peer !== undefined) {
          const command = input.command
          const requested = yield* Schema.decodeUnknownEffect(
            CommandRequestedSchema,
          )(source.value)
          const fromComputer =
            command.kind === COPY_MERGE_COMMAND ||
            command.kind === FOLDER_MERGE_COMMAND
          const followsHolder = followsTaskHolder(command.kind)
          if (followsHolder) {
            const owner = yield* spaceOwnerOf(database, command.target)
            if (owner === undefined)
              return yield* refuse(
                "The request's Space has not reached this computer yet.",
              )
            if (
              owner.kind !== "context_identity" ||
              input.sourceOwner.kind !== "context_identity" ||
              owner.id !== input.sourceOwner.contextIdentityId
            )
              return yield* new JournalCommandRelayError({
                code: "unauthorized",
                message:
                  "Only the Space owner's computers can send each other a turn or delivery receipt.",
              })
          }
          if (
            !carriedToComputer(command.kind) ||
            command.sourceTaskId !== null ||
            source.writtenBy.computer.computerId !== input.peer ||
            source.scope.kind !== "context" ||
            !ownerPrincipalRefsEqual(source.scope.context, input.sourceOwner) ||
            (fromComputer
              ? source.author.kind !== "runtime" ||
                !ownerPrincipalRefsEqual(source.author.for, input.sourceOwner)
              : source.author.kind !== "person" ||
                !ownerPrincipalRefsEqual(
                  source.author.person,
                  input.sourceOwner,
                )) ||
            source.kind !==
              (fromComputer
                ? computerCommandRequestedKind.kind
                : personCommandRequestedKind.kind) ||
            source.subject !== command.commandId ||
            requested.commandId !== command.commandId ||
            requested.kind !== command.kind ||
            requested.target !== command.target ||
            (fromComputer || followsHolder
              ? input.target.spaceId !== command.target
              : input.target.spaceId !== null) ||
            requested.payloadDigest !==
              (yield* commandPayloadDigest(command.payload))
          )
            return yield* new JournalCommandRelayError({
              code: "refused",
              message:
                "The request does not match the sending computer's signed command.",
            })
        }
        const outcomeKind =
          input.target.owner.kind === "context_identity"
            ? journalCommandOutcomeKind
            : collectiveJournalCommandOutcomeKind
        const bindingOwner =
          input.target.owner.kind === "context_identity"
            ? input.target.owner
            : input.sourceOwner.kind === "context_identity"
              ? input.sourceOwner
              : null
        if (
          bindingOwner === null ||
          (yield* identities.getActiveLocalAuthBindingForContext(
            bindingOwner,
          )) === null
        )
          return yield* refuse("The target's local author is unavailable.")
        const receiver = yield* JournalCommandReceiver
        const received = yield* Ref.make<Effect.Success<
          ReturnType<typeof receiver.receive>
        > | null>(null)
        const commandHash = yield* commandDigest(input.command, input.target)
        const beginMutation = boundary(
          Effect.gen(function* () {
            if (input.peer === undefined) return true
            const started = {
              commandId: input.command.commandId,
              sourceEntryId: input.command.sourceEntryId,
              commandDigest: commandHash,
              computerId: computer.computerId,
            }
            const kind = journalCommandMutationStartedKind
            const saved = yield* journal.commit({
              owner: bindingOwner,
              kind: kind.kind,
              subject: started.commandId,
              idempotencyKey: started.commandId,
              input: started,
              author: {
                kind: "runtime",
                personId: bindingOwner.contextIdentityId,
              },
              decide: Effect.gen(function* () {
                return [
                  {
                    kind,
                    value: yield* kind.encode(started),
                    content: [],
                    causes: [],
                    changes: [],
                  },
                ]
              }),
            })
            if (saved.status === "replayed") {
              yield* Effect.logWarning(
                "This computer started a change but did not record its result. Check the change before asking again.",
                {
                  code: "computer_command_interrupted",
                  commandId: started.commandId,
                },
              )
              return false
            }
            yield* Effect.logInfo(
              "This computer is starting a change requested by another computer.",
              {
                code: "computer_command_mutation_started",
                commandId: started.commandId,
                kind: input.command.kind,
              },
            )
            return true
          }),
        )
        const receiverInput = {
          beginMutation,
          command: input.command,
          sourceOwner: input.sourceOwner,
          sourceComputer:
            input.peer === undefined ? computer : source.writtenBy.computer,
          sourceEntry: source,
          transport: null,
          target: input.target,
          request: deliver,
        }
        const admittedBeforeOutcome =
          isJournalCommandKind(input.command.kind) ||
          ADMITTED_HERE_BEFORE_OUTCOME.has(input.command.kind)
        const value = {
          commandId: input.command.commandId,
          commandKind: input.command.kind,
          sourceTaskId: input.command.sourceTaskId,
          sourceEntryId: input.command.sourceEntryId,
          commandDigest: commandHash,
          sourceOwner: input.sourceOwner,
          target: input.target,
        }
        const committed = yield* journal
          .commit({
            owner: input.target.owner,
            kind: outcomeKind.kind,
            subject: input.command.commandId,
            idempotencyKey: input.command.commandId,
            input: value,
            author: {
              kind: "runtime",
              personId: bindingOwner.contextIdentityId,
            },
            ...(admittedBeforeOutcome
              ? {
                  prepare: receiver
                    .receive(receiverInput)
                    .pipe(
                      Effect.flatMap((result) => Ref.set(received, result)),
                    ),
                }
              : {}),
            decide: Effect.gen(function* () {
              const decided = admittedBeforeOutcome
                ? yield* Ref.get(received)
                : yield* receiver.receive(receiverInput)
              if (decided === null)
                return yield* refuse(
                  "This computer has no prepared command decision.",
                )
              return [
                {
                  kind: outcomeKind,
                  value: yield* outcomeKind.encode({
                    ...value,
                    result: decided.result,
                    trustFrontiers: decided.trustFrontiers ?? [],
                  }),
                  content: [],
                  causes: [],
                  changes: [],
                },
              ]
            }),
          })
          .pipe(
            Effect.catchIf(
              (cause) =>
                followsTaskHolder(input.command.kind) &&
                cause instanceof JournalCommandConflict,
              () =>
                refuse(
                  "A computer has already recorded a decision for this request. Its sender will check the signed decision when it arrives.",
                ),
            ),
          )
        const entry = committed.entries[0]
        if (entry === undefined)
          return yield* refuse("This computer recorded no command outcome.")
        const outcome = yield* Schema.decodeUnknownEffect(
          JournalCommandOutcomeValueSchema,
        )(entry.value)
        return {
          entryId: entry.entryId,
          outcomeEntry: entry.record,
          result: outcome.result,
          outcomeHeld: true,
        } satisfies JournalCommandDelivered
      }),
    )
  const receiveLocal = (input: {
    readonly command: OutboxCommand
    readonly sourceOwner: FleetOwnerRef
    readonly target: JournalCommandTarget
  }) =>
    !followsTaskHolder(input.command.kind)
      ? admit(input)
      : boundary(
          earlierDecision(input).pipe(
            Effect.flatMap((earlier) =>
              earlier === undefined ? admit(input) : Effect.succeed(earlier),
            ),
          ),
        )
  const receiveFromComputer = (
    peer: string,
    request: typeof ComputerCommandCallSchema.Type,
  ) =>
    admissions
      .withPermit(
        request.command.commandId,
        admit({ ...request, sourceOwner: request.target.owner, peer }),
      )
      .pipe(
        Effect.forkIn(lifetime),
        Effect.flatMap(Fiber.join),
        Effect.match({
          onSuccess: (answer): typeof ComputerCommandAnswerSchema.Type => ({
            kind: "recorded",
            entryId: answer.entryId,
          }),
          onFailure: (error): typeof ComputerCommandAnswerSchema.Type => ({
            kind:
              error.code === "refused" ||
              error.code === "identity_conflict" ||
              error.code === "unauthorized"
                ? error.code
                : "waiting",
            message: error.message,
          }),
        }),
      )
  return { receive, deliver, probe, receiveLocal, receiveFromComputer }
})

export class JournalCommandRelay extends Context.Service<
  JournalCommandRelay,
  Effect.Success<typeof makeJournalCommandRelay>
>()("@outer/distro/JournalCommandRelay") {}

export const journalCommandRelayLayer = Layer.effect(
  JournalCommandRelay,
  makeJournalCommandRelay,
)
