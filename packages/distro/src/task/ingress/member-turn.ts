import {
  MEMBER_TURN_COMMAND,
  MemberTurnSchema,
  type MemberTurn,
  MemberTurnPayloadSchema,
  MemberTurnResultSchema,
  type MemberTurnResult,
  MEMBER_TURN_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { SpaceFolderSpaceIdSchema } from "@outer/gate/contracts/space-folders"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  Clock,
  Data,
  Duration,
  Effect,
  Option,
  Predicate,
  Schema,
} from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { writtenByPerson } from "#outer/conversation/typed-by-person"
import { isCallTurn } from "#outer/task/core/call-end"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import {
  loadOutboxCommand,
  makeOutboxKindDue,
  queuedOutboxCommands,
} from "#outer/journal/command-outbox"
import { JournalCommandConflict } from "#outer/journal/journal-service"
import {
  deliverPersonCommands,
  personCommandRequestKey,
  queuePersonCommand,
  readPersonCommandDecision,
  relayPersonCommand,
  taskDecisionRoute,
  untilAuthorCertified,
} from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { recordRefusedTurn } from "#outer/journal/person-turn-outbound"
import { reachableHolder } from "#outer/fleet/reachable-holder"
import { managerComputerForNewTasks } from "#outer/task/composition/task-create-on-manager-computer"
import { askPeerProtocol } from "#outer/fleet/peer-protocol"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { takeSeatFromAwayHolder } from "#outer/task/ingress/away-seat"

const OWNER_DECIDED_ORIGIN_KEY = "actorAttemptId"

export const MEMBER_CALL_REFUSAL =
  "Calls start only in your own Spaces: this Space belongs to someone else, and their computers take your messages but not your calls, so the call did not start."

export function memberTurnOriginRefusal(
  turn: Pick<MemberTurn, "origin" | "sentBy">,
): Option.Option<string> {
  if (!writtenByPerson(turn))
    return Option.some(
      "A member's computer speaks only as its person; a turn a program, trigger or agent wrote is not carried.",
    )
  if (isCallTurn({ origin: turn.origin }))
    return Option.some(
      "A member's call stays on their own computer; it is not carried as a turn.",
    )
  return turn.origin.metadata?.[OWNER_DECIDED_ORIGIN_KEY] === undefined
    ? Option.none()
    : Option.some(
        `A member's turn cannot set ${OWNER_DECIDED_ORIGIN_KEY}; the Space owner's computer decides it.`,
      )
}

export class MemberTurnError extends Data.TaggedError("MemberTurnError")<{
  readonly code: "conflict" | "unavailable" | "peer_protocol_mismatch"
  readonly message: string
  readonly cause?: unknown
}> {}

class CreatedTurnPlaceTaken extends Data.TaggedError("CreatedTurnPlaceTaken")<{
  readonly commandId: string
}> {}

function recordedDifferently(cause: unknown): boolean {
  return (
    cause instanceof JournalCommandConflict ||
    (Predicate.hasProperty(cause, "cause") && recordedDifferently(cause.cause))
  )
}

export function memberTurnCommandId(input: {
  readonly person: ContextIdentityRef
  readonly spaceId: string
  readonly key: string
}) {
  return durableIdentityDigest("outer.member-turn.v1", [
    canonicalJson({
      person: input.person,
      spaceId: input.spaceId,
      key: input.key,
    }),
  ]).pipe(Effect.map((digest) => `member-turn:sha256:${digest}`))
}

export function memberTurnTaskId(commandId: string) {
  return durableIdentityDigest("outer.member-turn-task.v1", [commandId]).pipe(
    Effect.map((digest) => `task:member:${digest}`),
  )
}

function spaceHeadHolder(spaceId: string) {
  return Effect.gen(function* () {
    const folderPath = yield* (yield* SpaceFolderRepository).spaceFolder(
      yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(spaceId),
    )
    if (folderPath === null) return Option.none<string>()
    const seat = yield* resolveCurrentTaskFleetSeatDecision(
      yield* FleetFactRepository,
      {
        taskId: folderPath.folderId,
        objectFamily: "folder",
        scope: journalSpaceScope(spaceId),
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      },
    )
    return Option.some(seat.seat.holderComputer.computerId)
  })
}

export function senderTurnKey(input: {
  readonly triggerTaskId: string
  readonly arrivalId: string
}) {
  return `sender-turn:${input.triggerTaskId}:${input.arrivalId}`
}

type SentMemberTurn =
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly message: string }
  | {
      readonly kind: "sent"
      readonly taskId: string
      readonly rootId: string
    }

export function sentMemberTurn(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: ContextIdentityRef
  readonly spaceId: string
  readonly key: string
}) {
  return Effect.gen(function* () {
    const commandId = yield* memberTurnCommandId(input)
    const taskId = yield* memberTurnTaskId(commandId)
    const waiting = yield* loadOutboxCommand(input.database, commandId)
    if (waiting !== null) {
      const { turn } = yield* Schema.decodeUnknownEffect(
        MemberTurnPayloadSchema,
      )(waiting.payload)
      const addressed = turn.to.kind === "task" ? turn.to.taskId : taskId
      return {
        kind: "sent",
        taskId: addressed,
        rootId: addressed,
      } satisfies SentMemberTurn
    }
    const decision = yield* readPersonCommandDecision({
      person: input.person,
      commandId,
    }).pipe(Effect.provideService(SqliteGatewayDatabase, input.database))
    if (Option.isNone(decision))
      return { kind: "none" } satisfies SentMemberTurn
    const result = yield* Schema.decodeUnknownEffect(MemberTurnResultSchema)(
      decision.value,
    )
    return result.kind === "decided"
      ? ({
          kind: "sent",
          taskId: result.outcome.taskId,
          rootId: result.outcome.rootId,
        } satisfies SentMemberTurn)
      : ({ kind: "refused", message: result.message } satisfies SentMemberTurn)
  })
}

export function memberTurnHolder(input: {
  readonly spaceId: string
  readonly addressedTaskId?: string | undefined
  readonly turn?: Pick<MemberTurn, "to">
}) {
  return Effect.gen(function* () {
    const local = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (input.addressedTaskId !== undefined) {
      const seat = yield* taskDecisionRoute({
        taskId: input.addressedTaskId,
        spaceId: input.spaceId,
      })
      if (seat.kind === "remote" || seat.held) return seat.computer
    }
    const to = input.turn?.to
    if (to !== undefined && to.kind !== "task") {
      const managerComputer = yield* managerComputerForNewTasks(input.spaceId)
      if (Option.isSome(managerComputer))
        return { computerId: managerComputer.value }
    }
    const head = yield* spaceHeadHolder(input.spaceId)
    if (Option.isNone(head) || head.value === local)
      return yield* new MemberTurnError({
        code: "unavailable",
        message:
          "This computer knows no computer of the Space's owner to take the turn.",
      })
    return { computerId: head.value }
  })
}

function waitsBehindQueuedTurn(
  payload: Schema.Schema.Type<typeof MemberTurnPayloadSchema>,
) {
  return Effect.gen(function* () {
    const to = payload.turn.to
    if (to.kind !== "task") return Option.none<string>()
    const queued = yield* queuedOutboxCommands(yield* SqliteGatewayDatabase, {
      kind: MEMBER_TURN_COMMAND,
      target: payload.spaceId,
    })
    const own = queued.findIndex(
      (command) => command.commandId === payload.commandId,
    )
    for (const [position, command] of queued.entries()) {
      if (command.commandId === payload.commandId) continue
      if ((yield* memberTurnTaskId(command.commandId)) === to.taskId)
        return Option.some(
          "The turn follows a root Task whose opening turn this computer has not delivered yet.",
        )
      if (own !== -1 && position > own) continue
      const earlier = (yield* Schema.decodeUnknownEffect(
        MemberTurnPayloadSchema,
      )(command.payload)).turn.to
      if (earlier.kind === "task" && earlier.taskId === to.taskId)
        return Option.some(
          "The turn follows an earlier follow-up to its root Task that this computer has not delivered yet.",
        )
    }
    return Option.none<string>()
  })
}

export function deliverMemberTurns(commandId?: string) {
  return deliverPersonCommands({
    kind: MEMBER_TURN_COMMAND,
    ...(commandId === undefined ? {} : { commandId }),
    refused: (command, message) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          MemberTurnPayloadSchema,
        )(command.payload)
        return {
          person: payload.person,
          result: yield* Schema.encodeEffect(MemberTurnResultSchema)({
            kind: "refused",
            code: "refused",
            message,
          }).pipe(
            Effect.flatMap((encoded) =>
              Schema.decodeUnknownEffect(Schema.JsonObject)(encoded),
            ),
          ),
        }
      }),
    afterDelivered: ({ command, result }) =>
      recordRefusedTurn({ command, result }).pipe(
        Effect.andThen(
          Effect.flatMap(SqliteGatewayDatabase, (database) =>
            makeOutboxKindDue(database, MEMBER_TURN_COMMAND),
          ),
        ),
      ),
    address: (command) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          MemberTurnPayloadSchema,
        )(command.payload, { onExcessProperty: "error" })
        if (
          payload.commandId !== command.commandId ||
          payload.spaceId !== command.target
        )
          return yield* new MemberTurnError({
            code: "unavailable",
            message: "The queued member turn changed its committed address.",
          })
        const held = yield* waitsBehindQueuedTurn(payload)
        if (Option.isSome(held))
          return yield* new MemberTurnError({
            code: "unavailable",
            message: held.value,
          })
        const holder = yield* memberTurnHolder(payload)
        const local = yield* (yield* LocalComputerIdentity).current()
        const through =
          holder.computerId === local.computerId
            ? holder
            : {
                computerId: yield* reachableHolder({
                  holderComputerId: holder.computerId,
                  spaceId: payload.spaceId,
                }),
              }
        const taken =
          payload.addressedTaskId !== undefined &&
          holder.computerId !== local.computerId &&
          (yield* takeSeatFromAwayHolder({
            person: payload.person,
            spaceId: payload.spaceId,
            taskId: payload.addressedTaskId,
            holder: holder.computerId,
            reason: (computer) =>
              `This computer takes the conversation to run the message waiting for it, because ${computer} is away.`,
          }))
        return {
          person: payload.person,
          spaceId: payload.spaceId,
          holder: taken ? { computerId: local.computerId } : through,
        }
      }),
  })
}

type RelayedMemberTurn =
  | {
      readonly kind: "awaiting"
      readonly commandId: string
      readonly replayed: boolean
      readonly requestedAt: string
    }
  | {
      readonly kind: "decided"
      readonly commandId: string
      readonly replayed: boolean
      readonly result: MemberTurnResult
      readonly received: Schema.Schema.Type<typeof Schema.JsonObject>
    }

export type MemberTurnCommand = {
  readonly person: ContextIdentityRef
  readonly spaceId: string
  readonly addressedTaskId?: string | undefined
  readonly turn: MemberTurn
  readonly createCall?: string | undefined
}

export type CreatedMemberTurn = {
  readonly commandId: string
  readonly key: string
  readonly replayed: boolean
}

export function queueCreatedTurn(input: {
  readonly person: ContextIdentityRef
  readonly spaceId: string
  readonly createCall: string
  readonly at: (
    position: number,
  ) => Pick<MemberTurnCommand, "addressedTaskId" | "turn">
}) {
  const take = (
    position: number,
  ): Effect.Effect<
    CreatedMemberTurn,
    Effect.Error<ReturnType<typeof recordMemberTurn>>,
    Effect.Services<ReturnType<typeof recordMemberTurn>>
  > => {
    const placed = input.at(position)
    return recordMemberTurn({
      person: input.person,
      spaceId: input.spaceId,
      createCall: input.createCall,
      ...placed,
    }).pipe(
      Effect.map((queued) => ({
        commandId: queued.commandId,
        key: placed.turn.key,
        replayed: queued.replayed,
      })),
      Effect.catchTag("CreatedTurnPlaceTaken", () => take(position + 1)),
    )
  }
  return take(0)
}

const jsonObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.JsonObject),
)

function createCallKey(createCall: string) {
  return durableIdentityDigest("outer.member-turn-create-call.v1", [
    canonicalJson({ createCall }),
  ]).pipe(Effect.map((digest) => `create-call:sha256:${digest}`))
}

function recordMemberTurn(input: MemberTurnCommand, dueAt?: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const commandId = yield* memberTurnCommandId({
      person: input.person,
      spaceId: input.spaceId,
      key: input.turn.key,
    })
    const encoded = yield* Schema.encodeEffect(MemberTurnPayloadSchema)({
      schemaVersion: MEMBER_TURN_SCHEMA_VERSION,
      commandId,
      spaceId: input.spaceId,
      ...(input.addressedTaskId === undefined
        ? {}
        : { addressedTaskId: input.addressedTaskId }),
      person: input.person,
      turn: yield* Schema.decodeUnknownEffect(MemberTurnSchema)(input.turn, {
        onExcessProperty: "error",
      }),
    })
    const command = {
      person: input.person,
      kind: MEMBER_TURN_COMMAND,
      commandId,
      target: input.spaceId,
      payload: yield* jsonObject(JSON.stringify(encoded)),
    }
    const createCall = input.createCall
    const queued =
      createCall === undefined
        ? yield* queuePersonCommand({
            ...command,
            ...(dueAt === undefined ? {} : { dueAt }),
            identity: yield* jsonObject(
              JSON.stringify({
                ...Object.fromEntries(
                  Object.entries(encoded).filter(
                    ([field]) => field !== "addressedTaskId",
                  ),
                ),
                turn: Object.fromEntries(
                  Object.entries(encoded.turn).filter(
                    ([field]) => field !== "requestedAt",
                  ),
                ),
              }),
            ),
          })
        : yield* withSqliteTransaction(
            Effect.gen(function* () {
              const requestKey = yield* createCallKey(createCall)
              const held = yield* personCommandRequestKey({
                person: input.person,
                commandId,
              })
              if (Option.isSome(held) && held.value !== requestKey)
                return yield* new CreatedTurnPlaceTaken({ commandId })
              return yield* queuePersonCommand({
                ...command,
                requestKey,
                identity: yield* jsonObject(
                  JSON.stringify({
                    commandId,
                    title: encoded.turn.title ?? null,
                    submission: encoded.turn.submission,
                  }),
                ),
              }).pipe(
                Effect.catchIf(
                  recordedDifferently,
                  () =>
                    new MemberTurnError({
                      code: "conflict",
                      message: `key_reused: create call ${createCall} already carried a different message as this turn.`,
                    }),
                ),
              )
            }),
            database,
          )
    if (!queued.replayed)
      return {
        commandId,
        replayed: false,
        requestedAt: encoded.turn.requestedAt,
      }
    const waiting = yield* loadOutboxCommand(database, commandId)
    return {
      commandId,
      replayed: true,
      requestedAt:
        waiting === null
          ? encoded.turn.requestedAt
          : (yield* Schema.decodeUnknownEffect(MemberTurnPayloadSchema)(
              waiting.payload,
            )).turn.requestedAt,
    }
  })
}

function refuseHolderOnAnotherProtocol(input: MemberTurnCommand) {
  return Effect.gen(function* () {
    const holder = yield* memberTurnHolder(input).pipe(Effect.option)
    if (Option.isNone(holder)) return
    yield* askPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      peerComputerId: yield* reachableHolder({
        holderComputerId: holder.value.computerId,
        spaceId: input.spaceId,
      }),
      localComputerId: (yield* (yield* LocalComputerIdentity).current())
        .computerId,
    }).pipe(
      Effect.mapError(
        (refused) =>
          new MemberTurnError({
            code: "peer_protocol_mismatch",
            message: `${refused.message} The turn was not sent; send it again once that computer is updated.`,
            cause: refused,
          }),
      ),
    )
  })
}

const CALL_HOLDER_ANSWER_WAIT = Duration.seconds(15)

export function relayMemberTurn(input: MemberTurnCommand, dueAt?: string) {
  return Effect.gen(function* () {
    yield* refuseHolderOnAnotherProtocol(input)
    const queued = yield* untilAuthorCertified(recordMemberTurn(input, dueAt))
    if (dueAt !== undefined)
      return {
        kind: "awaiting",
        commandId: queued.commandId,
        replayed: queued.replayed,
        requestedAt: queued.requestedAt,
      } satisfies RelayedMemberTurn
    const relayed = yield* relayPersonCommand({
      person: input.person,
      queue: Effect.succeed(queued.commandId),
      deliver: deliverMemberTurns,
      ...(input.turn.call === true
        ? { answerWait: CALL_HOLDER_ANSWER_WAIT }
        : {}),
    })
    if (Option.isNone(relayed.decided))
      return {
        kind: "awaiting",
        commandId: relayed.commandId,
        replayed: queued.replayed,
        requestedAt: queued.requestedAt,
      } satisfies RelayedMemberTurn
    return {
      kind: "decided",
      commandId: relayed.commandId,
      replayed: queued.replayed,
      result: yield* Schema.decodeUnknownEffect(MemberTurnResultSchema, {
        onExcessProperty: "error",
      })(relayed.decided.value),
      received: relayed.decided.value,
    } satisfies RelayedMemberTurn
  }).pipe(
    Effect.map((relayed): RelayedMemberTurn => relayed),
    Effect.mapError((cause) =>
      cause instanceof MemberTurnError
        ? cause
        : recordedDifferently(cause)
          ? new MemberTurnError({
              code: "conflict",
              message:
                "This idempotency key already carried a different message.",
              cause,
            })
          : new MemberTurnError({
              code: "unavailable",
              message:
                "The turn could not be sent to the Space owner's computer.",
              cause,
            }),
    ),
  )
}
