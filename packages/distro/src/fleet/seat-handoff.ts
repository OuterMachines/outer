import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { awaitFedRecords } from "#outer/fleet/fed-records"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import {
  SEAT_HANDOFF_COMMAND_SCHEMA_VERSION,
  SEAT_HANDOFF_COMMAND,
  SeatHandoffCommandSchema,
  SeatHandoffResultSchema,
  type SeatHandoffCommand,
  type SeatHandoffResult,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  asCommandPayload,
  seatHandoffCommandId,
} from "#outer/fleet/computer-command-contract"
import {
  CurrentTaskFleetSeatResolverError,
  resolveCurrentTaskFleetSeatDecision,
} from "#outer/fleet/task-seat-authority"
import {
  collectiveComputerCommandRequestedKind,
  computerCommandRequestedKind,
} from "#outer/journal/command-kinds"
import { journalSpaceScope } from "#outer/journal/entry"
import {
  deliverComputerCommands,
  ComputerCommandTargetUnpaired,
  queueComputerCommand,
  readComputerCommandDecision,
} from "#outer/journal/computer-command"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { SeatedObjectAuthorityError } from "#outer/fleet/seated-object-authority"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { lawEntitles, seatAuthoredFamily } from "#outer/fleet/seat-law"
import { spaceHeadSeatsOf } from "#outer/fleet/seat-decider"
import {
  managerComputerTarget,
  resolveManagerComputers,
} from "#outer/fleet/manager-computers"
import type { CurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import * as Crypto from "@outer/utils/crypto"

type SeatHandoffInput = {
  readonly family: SeatHandoffCommand["family"]
  readonly objectId: string
  readonly spaceId: string
  readonly ownerPrincipal: OwnerPrincipalRef
}

export class SeatHandoffError extends Data.TaggedError("SeatHandoffError")<{
  readonly code: "handoff_refused" | "holder_unreachable" | "seat_changed"
  readonly message: string
  readonly cause?: unknown
}> {}

const refuse = (message: string, cause?: unknown) =>
  Effect.fail(
    new SeatHandoffError({
      code: "handoff_refused",
      message,
      ...(cause === undefined ? {} : { cause }),
    }),
  )

const refusalCodes: ReadonlySet<string> = new Set([
  "input_invalid",
  "owner_unavailable",
  "seat_unavailable",
])

const currentHandoffSeat = (
  facts: FleetFactRepository["Service"],
  input: Pick<SeatHandoffInput, "objectId" | "family" | "spaceId">,
) =>
  Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const current = yield* resolveCurrentTaskFleetSeatDecision(facts, {
      taskId: input.objectId,
      objectFamily: input.family,
      scope: journalSpaceScope(input.spaceId),
      at,
      inspectLifecycle: true,
    })
    return { current, at }
  }).pipe(
    Effect.retry({
      times: 3,
      schedule: Schedule.spaced("10 millis"),
      while: (cause) =>
        cause instanceof CurrentTaskFleetSeatResolverError &&
        cause.code === "seat_frontier_future",
    }),
  )

function handOffTask(input: {
  readonly payload: SeatHandoffCommand
  readonly owner: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const tasks = yield* TaskQueryService
    const seats = yield* TaskSeatHandoff
    return yield* (yield* TaskCommandService).withTaskLease(
      input.payload.objectId,
      Effect.gen(function* () {
        const task = yield* tasks.getTask(input.payload.objectId)
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        )
          return "The Task has settled or is not on this computer; it does not move."
        if (
          task.value.attempts.some(
            (attempt) =>
              !["completed", "failed", "canceled"].includes(attempt.status),
          )
        )
          return "The Task has an Attempt running on this computer; stop it first, then move it."
        return yield* seats.park({
          taskId: input.payload.objectId,
          spaceId: input.payload.spaceId,
          ownerPrincipal: input.owner,
          successor: input.payload.requester.computerId,
        })
      }),
    )
  })
}

function encodeResult(result: SeatHandoffResult) {
  return asCommandPayload(SeatHandoffResultSchema, result).pipe(
    Effect.map((encoded) => ({ result: encoded })),
  )
}

export function receiveSeatHandoff(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(SeatHandoffCommandSchema)(
      input.command.payload,
      { onExcessProperty: "error" },
    )
    if (
      (input.sourceEntry.kind !== computerCommandRequestedKind.kind &&
        input.sourceEntry.kind !==
          collectiveComputerCommandRequestedKind.kind) ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.objectId ||
      input.target.subject !== payload.objectId ||
      input.target.spaceId !== payload.spaceId ||
      payload.requester.computerId !== input.sourceComputer.computerId ||
      !ownerPrincipalRefsEqual(input.sourceOwner, payload.owner) ||
      payload.commandId !== (yield* seatHandoffCommandId(payload))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The seat hand-off changed its signed source entry, its seat or its requesting computer.",
      })
    const refused = (message: string) =>
      encodeResult({ kind: "refused", message })
    const label = seatAuthoredFamily[payload.family].label
    const spaceRepository = yield* SpaceRepository
    const owner = yield* spaceRepository.loadSpaceOwner(payload.spaceId)
    if (!ownerPrincipalRefsEqual(owner, payload.owner))
      return yield* refused(
        `The ${label} seat's Space belongs to another owner.`,
      )
    const { current, at } = yield* currentHandoffSeat(
      yield* FleetFactRepository,
      {
        objectId: payload.objectId,
        family: payload.family,
        spaceId: payload.spaceId,
      },
    )
    if (
      current.seat.holderComputer.computerId !== payload.holder.computerId ||
      current.seat.epoch !== payload.holderEpoch ||
      current.seat.lastTransitionId !== payload.seatTransitionId
    )
      return yield* encodeResult({
        kind: "seat_changed",
        message: `The ${label} seat changed after its hand-off was requested.`,
      })
    if (
      !lawEntitles({
        family: payload.family,
        law: yield* spaceRepository.loadCurrentLaw(payload.spaceId),
        computerId: payload.requester.computerId,
        owner,
        at,
      })
    )
      return yield* refused(
        `Only a computer the Space law lets author for the ${label} seat may take it.`,
      )
    if (payload.family === "folder" && owner.kind === "context_identity") {
      const heads = yield* spaceHeadSeatsOf(
        yield* SqliteGatewayDatabase,
        payload.spaceId,
      )
      if (heads.some((seat) => seat.folderId === payload.objectId)) {
        const placed = yield* resolveManagerComputers(payload.spaceId).pipe(
          Effect.flatMap((placement) => managerComputerTarget(placement)),
        )
        if (
          placed.target.kind !== "move" ||
          placed.target.computerId !== payload.requester.computerId
        )
          return yield* refused(
            placed.target.kind === "here"
              ? "This computer is the first of the Space's manager computers that can be reached, so the Space's folder stays here; it moves only when the Space's manager computers say so."
              : placed.target.kind === "move"
                ? `The Space's folder goes to computer ${placed.target.computerId}, the first of the Space's manager computers that can be reached, not to the computer that asked.`
                : placed.target.message,
          )
      }
    }
    const decided = yield* (
      payload.family === "task"
        ? handOffTask({ payload, owner })
        : (yield* FolderHeadSeat).handOff({
            folderId: payload.objectId,
            spaceId: payload.spaceId,
            ownerPrincipal: owner,
            target: payload.requester.computerId,
          })
    ).pipe(Effect.result)
    if (decided._tag === "Failure") {
      if (
        decided.failure instanceof SeatedObjectAuthorityError &&
        refusalCodes.has(decided.failure.code)
      )
        return yield* refused(decided.failure.message)
      return yield* new JournalCommandRelayError({
        message: `The ${label} seat could not be handed over yet.`,
        cause: decided.failure,
      })
    }
    if (typeof decided.success === "string")
      return yield* refused(decided.success)
    const parkFactId = decided.success.binding.authorStreamHead.factRef
    if (parkFactId === null)
      return yield* refused("The handed-off seat has no signed park.")
    return yield* encodeResult({ kind: "handed_off", parkFactId })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "The seat holder could not decide the hand-off yet.",
            cause,
          }),
    ),
  )
}

export function deliverSeatHandoffs(commandId?: string) {
  return Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    return yield* deliverComputerCommands({
      kind: SEAT_HANDOFF_COMMAND,
      ...(commandId === undefined ? {} : { commandId }),
      address: (command) =>
        Effect.gen(function* () {
          const payload = yield* Schema.decodeUnknownEffect(
            SeatHandoffCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          if (
            payload.commandId !== command.commandId ||
            payload.objectId !== command.target
          )
            return yield* refuse(
              "The queued seat hand-off changed its committed address.",
            )
          const pair = (yield* pairings.listActivePairedComputers()).find(
            (candidate) =>
              candidate.peer.computerId === payload.holder.computerId,
          )
          if (pair === undefined)
            return yield* new ComputerCommandTargetUnpaired({
              computerId: payload.holder.computerId,
            })
          return {
            owner: payload.owner,
            personId: pair.personId,
            sourceSpaceId: payload.spaceId,
            target: {
              owner: payload.owner,
              computer: payload.holder,
              spaceId: payload.spaceId,
              subject: payload.objectId,
            },
          }
        }),
    })
  })
}

const makeSeatHandoff = Effect.gen(function* () {
  const facts = yield* FleetFactRepository
  const policies = yield* SpaceRepository
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const database = yield* SqliteGatewayDatabase
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof queueComputerCommand>>
    | Effect.Services<ReturnType<typeof readComputerCommandDecision>>
    | Effect.Services<ReturnType<typeof deliverSeatHandoffs>>
    | Crypto.Crypto
  >()
  const decisionOf = (owner: OwnerPrincipalRef, commandId: string) =>
    readComputerCommandDecision({ owner, commandId }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (value) =>
            Schema.decodeUnknownEffect(SeatHandoffResultSchema)(value).pipe(
              Effect.map(Option.some),
            ),
        }),
      ),
    )
  const pullHandedOff = (input: {
    readonly spaceId: string
    readonly owner: OwnerPrincipalRef
    readonly pairId: string
    readonly seat: CurrentTaskFleetSeatDecision
  }) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const holder = input.seat.seat.holderComputer.computerId
      const head = input.seat.binding.authorStreamHead
      const fed = yield* awaitFedRecords({
        spaceId: input.spaceId,
        computerId: computer.computerId,
        recordRefs: [],
        fromComputerIds: [holder],
        heads: [
          {
            recordFamily: "seat",
            streamId: head.streamId,
            sequence: head.sequence,
            authorComputerId: holder,
          },
        ],
      }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
      if (!fed.complete)
        yield* Effect.logInfo(
          "The handed-off seat has not come over the feed yet; it arrives with the next records from its holder.",
          { spaceId: input.spaceId, holder },
        )
    })
  const openRequest = (input: SeatHandoffInput) =>
    Effect.gen(function* () {
      const label = seatAuthoredFamily[input.family].label
      const computer = yield* local.current()
      const { current: seat, at } = yield* currentHandoffSeat(facts, input)
      const holder = seat.seat.holderComputer
      if (
        holder.computerId === computer.computerId ||
        seat.seat.status === "parked"
      )
        return { kind: "unneeded" as const }
      if (
        !lawEntitles({
          family: input.family,
          law: yield* policies.loadCurrentLaw(input.spaceId),
          computerId: computer.computerId,
          owner: input.ownerPrincipal,
          at,
        })
      )
        return yield* refuse(
          `This computer is not one the Space law lets author for the ${label} seat.`,
        )
      const pair = (yield* pairings.listActivePairedComputers()).find(
        (candidate) =>
          candidate.peer.computerId === holder.computerId &&
          candidate.status === "active" &&
          candidate.revokedAt === null,
      )
      if (pair === undefined)
        return yield* Effect.fail(
          new SeatHandoffError({
            code: "holder_unreachable",
            message: `The computer that holds the ${label} seat is not paired with this computer any more, so this computer takes the seat once that computer's lease on it ends at ${seat.seat.leaseNotAfter}.`,
          }),
        )
      const address = {
        family: input.family,
        objectId: input.objectId,
        spaceId: input.spaceId,
        owner: input.ownerPrincipal,
        requester: computer,
        holder,
        holderEpoch: seat.seat.epoch,
        seatTransitionId: seat.seat.lastTransitionId,
      }
      let attempt = 0
      let commandId = yield* seatHandoffCommandId({ ...address, attempt })
      for (;;) {
        const earlier = yield* decisionOf(input.ownerPrincipal, commandId)
        if (Option.isNone(earlier))
          return {
            kind: "open" as const,
            label,
            seat,
            pair,
            address,
            attempt,
            commandId,
          }
        if (earlier.value.kind === "handed_off") {
          yield* pullHandedOff({
            spaceId: input.spaceId,
            owner: input.ownerPrincipal,
            pairId: pair.pairId,
            seat,
          })
          return { kind: "handed_off" as const, decided: earlier }
        }
        attempt += 1
        commandId = yield* seatHandoffCommandId({ ...address, attempt })
      }
    })
  const request = (input: SeatHandoffInput, asked: string | null = null) =>
    Effect.gen(function* () {
      const open = yield* openRequest(input)
      if (open.kind === "unneeded")
        return { commandId: null, decided: Option.none<SeatHandoffResult>() }
      if (open.kind === "handed_off")
        return { commandId: null, decided: open.decided }
      const { label, seat, pair, address, attempt, commandId } = open
      if (commandId === asked)
        return { commandId, decided: Option.none<SeatHandoffResult>() }
      const holder = address.holder
      yield* queueComputerCommand({
        owner: input.ownerPrincipal,
        personId: pair.personId,
        kind: SEAT_HANDOFF_COMMAND,
        commandId,
        target: input.objectId,
        payload: yield* asCommandPayload(SeatHandoffCommandSchema, {
          schemaVersion: SEAT_HANDOFF_COMMAND_SCHEMA_VERSION,
          commandId,
          ...address,
          attempt,
        }),
      })
      yield* deliverSeatHandoffs(commandId).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "The seat hand-off stays queued until its holder answers.",
            { commandId, holder: holder.computerId, cause },
          ),
        ),
      )
      const decided = yield* decisionOf(input.ownerPrincipal, commandId)
      if (Option.isSome(decided) && decided.value.kind === "seat_changed")
        return yield* Effect.fail(
          new SeatHandoffError({
            code: "seat_changed",
            message: decided.value.message,
          }),
        )
      if (Option.isSome(decided) && decided.value.kind === "refused")
        return yield* refuse(
          `Computer ${holder.computerId} refused to hand over the ${label} seat: ${decided.value.message}`,
        )
      if (Option.isSome(decided))
        yield* pullHandedOff({
          spaceId: input.spaceId,
          owner: input.ownerPrincipal,
          pairId: pair.pairId,
          seat,
        })
      return { commandId, decided }
    }).pipe(Effect.provide(context), Effect.mapError(unreachable))
  return { request }
})

const unreachable = (cause: unknown) =>
  cause instanceof SeatHandoffError
    ? cause
    : new SeatHandoffError({
        code: "holder_unreachable",
        message:
          "The computer holding the seat could not be asked to hand it over.",
        cause,
      })

export class SeatHandoff extends Context.Service<
  SeatHandoff,
  Effect.Success<typeof makeSeatHandoff>
>()("@outer/distro/SeatHandoff") {}

export const seatHandoffLayer = Layer.effect(SeatHandoff, makeSeatHandoff)
