import { fieldsUnknownSentence } from "#outer/fleet/computer-peer-request"
import { PEER_FIELDS_UNKNOWN } from "@outer/gate/contracts/computer-pairing"
import { awaitFedRecords } from "#outer/fleet/fed-records"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  afterSqliteTransactionCommit,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import type { PlaceFeature, TaskPlaceChoice } from "@outer/gate/contracts/place"
import {
  FLEET_FACT_SYNC_MAX_BATCH_FACTS,
  FleetFactRecordFamilySchema,
  type FleetHeldStream,
  FleetHeldStreamsSchema,
  type FleetOwnerRef,
  fleetHeldStreamKey,
} from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  FleetFactSyncRangesRequestSchema,
  type FleetFactSyncRangesResponse,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  fleetSeatTakeoverAt,
  type FleetSeatEnvelope,
} from "@outer/gate/contracts/fleet-seat"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { AttemptStartInput } from "@outer/gate/contracts/invocation"
import { placeCannot, offeredFor } from "@outer/gate/contracts/space-places"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { ExecutionCoreComputer } from "#outer/execution-core/ports"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { hostWaitStatement } from "#outer/execution-host/host-wait-kinds"
import { AttemptWakes } from "#outer/execution-host/attempt-wakes"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  JournalCommandRelay,
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import {
  TASK_ASK_COMMAND,
  TASK_RUN_COMMAND,
  TASK_RUN_COMMAND_SCHEMA_VERSION,
  TaskRunAnswerSchema,
  TaskRunCommandSchema,
  TaskRunResultSchema,
  type TaskRunAnswer,
  type TaskRunCommand,
  TaskRunCarriedRecordsSchema,
  type TaskRunResult,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  asCommandPayload,
  taskRunCommandId,
} from "#outer/fleet/computer-command-contract"
import {
  CurrentTaskFleetSeatResolverError,
  resolveCurrentTaskFleetSeatDecision,
} from "#outer/fleet/task-seat-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { lawEntitles } from "#outer/fleet/seat-law"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { pullSpacesFirst } from "#outer/fleet/fleet-changes"
import { TASK_PULL_ORDER, taskPullPlan } from "#outer/fleet/named-record-pull"
import type { FleetPeerAskedSelection } from "#outer/fleet/peer-asked-selections"
import { FleetPeerExchange } from "#outer/fleet/peer-exchange"
import type { FleetPeerSyncPlanEntry } from "#outer/fleet/peer-sync-plan"
import {
  handOverAdmitted,
  handOverExpected,
} from "#outer/fleet/hand-overs-underway"
import { FleetPeerSyncClient } from "#outer/fleet/peer-sync-client"
import { FLEET_PEER_SYNC_STREAMS_PER_PEER } from "#outer/fleet/peer-sync-bounds"
import { peerHeard } from "#outer/fleet/peer-protocol"
import { PeerSyncRounds } from "#outer/fleet/peer-sync-rounds"
import {
  collectiveComputerCommandDeliveredKind,
  collectiveComputerCommandRequestedKind,
  computerCommandDeliveredKind,
  computerCommandRequestedKind,
} from "#outer/journal/command-kinds"
import {
  dispatchOutbox,
  loadOutboxCommand,
  queuedOutboxCommands,
} from "#outer/journal/command-outbox"
import { taskSeatRoute } from "#outer/journal/person-command"
import { journalSpaceScope } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import {
  queueComputerCommand,
  readComputerCommandDecision,
} from "#outer/journal/computer-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  liveAttemptsOf,
  placeAttemptRow,
  readAttempt,
} from "#outer/execution-core/rows"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { attemptEnding } from "#outer/task/persistence/task-stream"
import {
  type TaskQueryApi,
  TaskQueryService,
} from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"

const decodeRunResult = Schema.decodeUnknownEffect(TaskRunResultSchema, {
  onExcessProperty: "error",
})
const decodeRunAnswer = Schema.decodeUnknownEffect(TaskRunAnswerSchema, {
  onExcessProperty: "error",
})
export class ComputerAskError extends Data.TaggedError("ComputerAskError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class TaskRunNotReached extends Data.TaggedError("TaskRunNotReached")<{
  readonly message: string
}> {}

function notReached(cause: unknown): Option.Option<TaskRunNotReached> {
  let current: unknown = cause
  for (let depth = 0; depth < 16; depth += 1) {
    if (current instanceof TaskRunNotReached) return Option.some(current)
    if (Cause.isCause(current)) {
      const first = Cause.findFail(current)
      if (first._tag !== "Success") return Option.none()
      current = first.success.error
      continue
    }
    if (!Predicate.hasProperty(current, "cause")) return Option.none()
    current = current.cause
  }
  return Option.none()
}

function unwantedRun(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly targetComputerId: string
  readonly asking: boolean
  readonly tasks: Pick<TaskQueryApi, "getTask">
}) {
  return Effect.gen(function* () {
    const found = yield* input.tasks.getTask(input.taskId)
    if (Option.isNone(found))
      return Option.some("the Task is no longer on this computer.")
    if (found.value.settlement?.lifecycle === "terminal")
      return Option.some("the Task settled first.")
    if (input.asking) return Option.none()
    const asking = (yield* liveAttemptsOf([input.taskId])).find(
      (attempt) => attempt.attemptId === input.attemptId,
    )
    if (asking === undefined)
      return Option.some("the Attempt that asked has ended.")
    if (
      asking.placeId !== UNPLACED_PLACE &&
      asking.computerId !== input.targetComputerId
    )
      return Option.some("the Attempt that asked found another place to run.")
    return Option.none()
  })
}

const now = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
)

export function runningAttempts(task: Pick<TaskView, "attempts">) {
  return task.attempts.filter((attempt) => attemptEnding(attempt) === null)
}

export function hasLiveAttempt(task: Pick<TaskView, "attempts">) {
  return runningAttempts(task).length > 0
}

function taskSeat(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    return (yield* resolveCurrentTaskFleetSeatDecision(
      yield* FleetFactRepository,
      {
        taskId: input.taskId,
        scope: journalSpaceScope(input.spaceId),
        at: yield* now,
        inspectLifecycle: true,
      },
    )).seat
  })
}

function decodeAddressed(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(TaskRunCommandSchema)(
      input.command.payload,
      { onExcessProperty: "error" },
    )
    const local = yield* (yield* LocalComputerIdentity).current()
    if (
      (input.sourceEntry.kind !== computerCommandRequestedKind.kind &&
        input.sourceEntry.kind !==
          collectiveComputerCommandRequestedKind.kind) ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.taskId ||
      input.target.subject !== payload.taskId ||
      input.target.spaceId !== payload.spaceId ||
      payload.requester.computerId !== input.sourceComputer.computerId ||
      payload.target.computerId !== local.computerId ||
      payload.place.host?.computerId !== local.computerId ||
      payload.place.fallbacks !== undefined ||
      !ownerPrincipalRefsEqual(input.sourceOwner, payload.owner) ||
      payload.commandId !== (yield* taskRunCommandId(payload)) ||
      payload.start.taskId !== payload.taskId
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The request to run a Task changed its signed source entry, its Task, its place or its computers.",
      })
    return payload
  })
}

function handedTo(input: {
  readonly attemptId: string
  readonly computerId: string
  readonly placeId: string
}) {
  return Effect.gen(function* () {
    const asking = yield* readAttempt(input.attemptId)
    if (
      Option.isNone(asking) ||
      asking.value.outcome !== null ||
      asking.value.placeId !== UNPLACED_PLACE
    )
      return false
    yield* placeAttemptRow({
      attemptId: input.attemptId,
      placeId: input.placeId,
      computerId: input.computerId,
    })
    return true
  })
}

function handedBack(input: {
  readonly attemptId: string
  readonly computerId: string
  readonly computer: ExecutionCoreComputer["Service"]
}) {
  return Effect.gen(function* () {
    const asking = yield* readAttempt(input.attemptId)
    if (
      Option.isNone(asking) ||
      asking.value.outcome !== null ||
      asking.value.computerId !== input.computerId
    )
      return
    yield* placeAttemptRow({
      attemptId: input.attemptId,
      placeId: UNPLACED_PLACE,
      computerId: input.computer.computerId,
    })
    input.computer.waiting.set(input.attemptId, {
      taskId: asking.value.taskId,
      attemptId: input.attemptId,
      reason: "host",
      acceptedAt: asking.value.startedAt,
    })
  })
}

function relayFailure(message: string) {
  return (cause: unknown) =>
    cause instanceof JournalCommandRelayError
      ? cause
      : new JournalCommandRelayError({ message, cause })
}

const CARRIED_RANGE_BYTES = 192 * 1024
const CARRIED_TRUST_BYTES = 64 * 1024
const CARRIED_TOTAL_BYTES = 640 * 1024

function carriedSelection(
  entry: FleetPeerSyncPlanEntry,
  asked: FleetPeerAskedSelection | undefined,
): FleetPeerAskedSelection {
  const named =
    asked !== undefined &&
    asked.family.recordFamily === entry.localRule.recordFamily &&
    [
      {
        ruleId: entry.localRule.ruleId,
        recordSchemaVersion: entry.localRule.recordSchemaVersion,
      },
      ...entry.additionalVersions,
    ].some(
      (version) =>
        version.ruleId === asked.ruleId &&
        version.recordSchemaVersion === asked.family.recordSchemaVersion,
    )
  return named
    ? asked
    : {
        ruleId: entry.localRule.ruleId,
        family: {
          recordFamily: entry.localRule.recordFamily,
          recordSchemaVersion: entry.localRule.recordSchemaVersion,
        },
        additionalVersions: entry.additionalVersions,
      }
}

function carriedTaskRecords(input: {
  readonly payload: TaskRunCommand
  readonly pairId: string
  readonly held: ReadonlyArray<FleetHeldStream>
}) {
  return Effect.gen(function* () {
    const exchange = yield* FleetPeerExchange
    const facts = yield* FleetFactRepository
    const crypto = yield* Crypto.Crypto
    const local = yield* (yield* LocalComputerIdentity).current()
    const { payload } = input
    const scope = {
      kind: "space" as const,
      space: { kind: "space" as const, spaceId: payload.spaceId },
    }
    const { policy, entries } = yield* taskPullPlan({
      spaceId: payload.spaceId,
      computerId: payload.target.computerId,
      fromComputerIds: [local.computerId],
    })
    const heldAt = new Map(
      input.held.map((stream) => [fleetHeldStreamKey(stream), stream.sequence]),
    )
    const ranges: Array<FleetFactSyncRangesResponse> = []
    let bytes = 0
    for (const entry of entries) {
      const owner = entry.localRule.subject.owner
      const author = (yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: owner,
        computer: { computerId: local.computerId },
      })).identity.author
      const listing = yield* facts.listAuthorStreams({
        scope,
        author,
        recordFamily: entry.localRule.recordFamily,
        recordSchemaVersions: [
          entry.localRule.recordSchemaVersion,
          ...entry.additionalVersions.map(
            (version) => version.recordSchemaVersion,
          ),
        ],
        afterStreamId: null,
        recordRefs: [payload.taskId],
        limit: FLEET_PEER_SYNC_STREAMS_PER_PEER,
      })
      const wanted = listing.streams.flatMap((stream) => {
        const afterSequence =
          heldAt.get(
            fleetHeldStreamKey({
              authorComputerId: local.computerId,
              streamId: stream.streamId,
            }),
          ) ?? 0
        return afterSequence >= stream.contiguousSequence
          ? []
          : [
              {
                streamId: stream.streamId,
                afterSequence,
                throughSequence: stream.contiguousSequence,
              },
            ]
      })
      if (wanted.length === 0) continue
      const selection = carriedSelection(
        entry,
        yield* exchange.askedSelection({
          peerComputerId: payload.target.computerId,
          owner,
          recordFamily: entry.localRule.recordFamily,
          authorComputerId: local.computerId,
        }),
      )
      const request = yield* Schema.decodeUnknownEffect(
        FleetFactSyncRangesRequestSchema,
      )({
        protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
        exchangeId: yield* crypto.randomUUIDv4,
        sourceComputer: { computerId: payload.target.computerId },
        targetComputer: { computerId: local.computerId },
        owner,
        space: { spaceId: payload.spaceId },
        ruleId: selection.ruleId,
        expectedPolicyRevision: policy.revision,
        family: selection.family,
        author,
        ...(selection.additionalVersions === undefined ||
        selection.additionalVersions.length === 0
          ? {}
          : { additionalVersions: selection.additionalVersions }),
        heldTrust: input.held,
        streams: wanted,
        maximumFacts: FLEET_FACT_SYNC_MAX_BATCH_FACTS,
        maximumBytes: CARRIED_RANGE_BYTES,
      })
      const response = yield* exchange.rangesFor({
        pairId: input.pairId,
        request,
        trustBudgetBytes: CARRIED_TRUST_BYTES,
      })
      bytes += new TextEncoder().encode(JSON.stringify(response)).byteLength
      if (bytes > CARRIED_TOTAL_BYTES) break
      ranges.push(response)
    }
    if (ranges.length === 0) return null
    return yield* asCommandPayload(TaskRunCarriedRecordsSchema, { ranges })
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "The Task's records were not sent with its run request; the other computer pulls them.",
        { taskId: input.payload.taskId, cause },
      ).pipe(Effect.as(null)),
    ),
  )
}

function taskStreamsHeld(input: {
  readonly owner: FleetOwnerRef
  readonly payload: TaskRunCommand
}) {
  return Effect.gen(function* () {
    const scope = {
      kind: "space" as const,
      space: { kind: "space" as const, spaceId: input.payload.spaceId },
    }
    const held = yield* (yield* FleetFactRepository).readHeldStreams({
      owner: input.owner,
      records: TASK_PULL_ORDER.filter(isRecordFamily).map((recordFamily) => ({
        scope,
        recordFamily,
        recordRef: input.payload.taskId,
      })),
    })
    const ordered = [
      ...new Map(held.map((stream) => [fleetHeldStreamKey(stream), stream])),
    ]
      .toSorted(([left], [right]) => compareCanonicalText(left, right))
      .map(([, stream]) => stream)
    return yield* Schema.decodeUnknownEffect(FleetHeldStreamsSchema)(ordered)
  }).pipe(Effect.orElseSucceed(() => null))
}

const isRecordFamily = Schema.is(FleetFactRecordFamilySchema)

export function probeTaskRun(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* decodeAddressed(input)
    const answer = (value: TaskRunAnswer) =>
      asCommandPayload(TaskRunAnswerSchema, value)
    const database = yield* SqliteGatewayDatabase
    const notReady = (refusal: string, waitsFor: string) =>
      answer(
        peerHeard(database, input.sourceComputer.computerId)
          ? { kind: "not_ready", message: waitsFor }
          : { kind: "refused", message: refusal },
      )
    const local = yield* (yield* LocalComputerIdentity).current()
    const spaceRepository = yield* SpaceRepository
    const owner = yield* spaceRepository.loadSpaceOwner(payload.spaceId)
    if (!ownerPrincipalRefsEqual(owner, payload.owner))
      return yield* answer({
        kind: "refused",
        message: "The Task's Space belongs to another owner on this computer.",
      })
    if (
      !lawEntitles({
        family: "task",
        law: yield* spaceRepository.loadCurrentLaw(payload.spaceId),
        computerId: local.computerId,
        owner,
        at: yield* now,
      })
    )
      return yield* answer({
        kind: "refused",
        message:
          "The Space's law does not let this computer run its Task, so it cannot take this one.",
      })
    const attachments = yield* SpacePlaceAttachments
    const declaration = offeredFor(
      yield* attachments.declarations,
      payload.place,
    )
    const setUpHere = attachments.provisioning.entryOf(payload.place.placeId)
    if (declaration === null) {
      const refusal = `This computer does not offer the ${payload.place.placeId} place.`
      const setUp = yield* setUpHere
      return yield* setUp?.state === "provisioning" ||
      setUp?.state === "needs_setup"
        ? notReady(
            refusal,
            setUp.message ??
              `The ${payload.place.placeId} place is still being set up on this computer.`,
          )
        : answer({ kind: "refused", message: refusal })
    }
    if (!declaration.available) {
      const refusal = `The ${declaration.displayName} place on this computer cannot take Task right now.`
      const setUp = yield* setUpHere
      return yield* setUp?.state === "failed"
        ? answer({ kind: "refused", message: refusal })
        : notReady(
            refusal,
            setUp?.message ??
              `The ${declaration.displayName} place on this computer cannot take a Task yet.`,
          )
    }
    const limit = placeCannot(declaration, payload.needs)
    if (limit !== undefined)
      return yield* answer({ kind: "refused", message: limit.sentence })
    const places = yield* Effect.serviceOption(TaskPlaceAuthority)
    const checked = Option.isNone(places)
      ? null
      : yield* places.value.checkTask(payload.taskId, payload.place)
    if (checked?.refusal != null) {
      const refusal = `place_refused: ${checked.refusal.reason}: ${checked.refusal.message}`
      return yield* checked.refusal.reason === "place_not_offered_yet"
        ? notReady(refusal, checked.refusal.message)
        : answer({ kind: "refused", message: refusal })
    }
    yield* handOverExpected(database, payload.taskId)
    if (!peerHeard(database, input.sourceComputer.computerId))
      return yield* answer({ kind: "can_take" })
    const held = yield* taskStreamsHeld({ owner, payload })
    return yield* answer(
      held === null ? { kind: "can_take" } : { kind: "can_take", held },
    )
  }).pipe(
    Effect.mapError(
      relayFailure(
        "This computer could not decide whether it can run the Task.",
      ),
    ),
  )
}

function taskRunKey(payload: TaskRunCommand) {
  return `task-run:${payload.commandId}`
}

function startOn(payload: TaskRunCommand): AttemptStartInput {
  return {
    ...payload.start,
    idempotencyKey: taskRunKey(payload),
    input: { ...payload.start.input, place: payload.place },
  }
}

const runsReceived = makeKeyedPermits()

const SEAT_ARRIVAL_ROUNDS = 2
const SEAT_ARRIVAL_WAIT = "2 seconds"
const SEAT_ARRIVALS_REMEMBERED = 1024
const seatArrivalsTried = new Set<string>()

function triedArrival(commandId: string) {
  if (seatArrivalsTried.has(commandId)) return true
  seatArrivalsTried.add(commandId)
  for (const oldest of seatArrivalsTried) {
    if (seatArrivalsTried.size <= SEAT_ARRIVALS_REMEMBERED) break
    seatArrivalsTried.delete(oldest)
  }
  return false
}

function parkedFor(seat: FleetSeatEnvelope, computerId: string) {
  return seat.status === "parked" && seat.parkedFor?.computerId === computerId
}

function seatReached(seat: FleetSeatEnvelope, computerId: string) {
  return seat.status === "parked"
    ? parkedFor(seat, computerId)
    : seat.holderComputer.computerId === computerId
}

function spacePulledNow(spaceId: string) {
  return Effect.gen(function* () {
    const rounds = yield* PeerSyncRounds
    const since = yield* Clock.currentTimeMillis
    const pulled = yield* rounds.rounds.pipe(
      Stream.filter(
        (round) =>
          round.startedAt >= since &&
          round.results.some((result) => result.spaceId === spaceId),
      ),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    )
    yield* pullSpacesFirst(yield* SqliteGatewayDatabase, [spaceId])
    yield* Fiber.join(pulled)
  })
}

function admitCarriedRecords(arrival: {
  readonly input: JournalCommandReceiveInput
  readonly payload: TaskRunCommand
  readonly local: string
}) {
  return Effect.gen(function* () {
    const { input, payload, local } = arrival
    if (input.authority === undefined || input.transport === null) return
    const carried = yield* Schema.decodeUnknownEffect(
      TaskRunCarriedRecordsSchema,
      { onExcessProperty: "error" },
    )(input.authority).pipe(Effect.option)
    if (Option.isNone(carried)) return
    const client = yield* FleetPeerSyncClient
    const { entries } = yield* taskPullPlan({
      spaceId: payload.spaceId,
      computerId: local,
      fromComputerIds: [payload.requester.computerId],
    })
    const pairId = input.transport.pairId
    yield* client.admitCarried(
      carried.value.ranges.flatMap((response) => {
        const { statement } = response.signed
        const entry = entries.find(
          (candidate) =>
            candidate.localRule.recordFamily ===
              statement.family.recordFamily &&
            candidate.authorComputerId ===
              statement.author.computer.computerId &&
            ownerPrincipalRefsEqual(
              candidate.localRule.subject.owner,
              statement.owner,
            ),
        )
        return entry === undefined
          ? []
          : [
              {
                pairId,
                owner: entry.localRule.subject.owner,
                spaceId: payload.spaceId,
                ruleId: entry.localRule.ruleId,
                authorComputerId: entry.authorComputerId,
                additionalVersions: entry.additionalVersions,
                response,
              },
            ]
      }),
    )
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "The Task's records carried with its run request could not be admitted; they are pulled instead.",
        { taskId: arrival.payload.taskId, cause },
      ),
    ),
  )
}

export function seatArrivesForRun(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* decodeAddressed(input)
    const database = yield* SqliteGatewayDatabase
    yield* seatArrives(input, payload).pipe(
      Effect.ensuring(handOverAdmitted(database, payload.taskId)),
    )
  }).pipe(
    Effect.timeoutOption(SEAT_ARRIVAL_WAIT),
    Effect.asVoid,
    Effect.catch((cause) =>
      Effect.logInfo(
        "The Task's seat could not be pulled from the computer that asked to run it; the request is decided with the seat this computer holds.",
        { cause },
      ),
    ),
  )
}

function seatArrives(
  input: JournalCommandReceiveInput,
  payload: TaskRunCommand,
) {
  return Effect.gen(function* () {
    const local = (yield* (yield* LocalComputerIdentity).current()).computerId
    const arrived = taskSeat(payload).pipe(
      Effect.option,
      Effect.map(Option.exists((seat) => seatReached(seat, local))),
    )
    if (yield* arrived) return
    yield* admitCarriedRecords({ input, payload, local })
    if (yield* arrived) return
    const tasks = yield* TaskQueryService
    const held = tasks.getTaskRecord(payload.taskId).pipe(
      Effect.map(Option.isSome),
      Effect.orElseSucceed(() => false),
    )
    if (!(yield* held)) {
      yield* spacePulledNow(payload.spaceId)
      if ((yield* arrived) || !(yield* held)) return
    }
    if (triedArrival(payload.commandId)) return
    yield* awaitFedRecords({
      spaceId: payload.spaceId,
      computerId: local,
      recordRefs: [payload.taskId],
      fromComputerIds: [payload.requester.computerId],
      rounds: SEAT_ARRIVAL_ROUNDS,
    })
  })
}

export function receiveTaskRun(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* decodeAddressed(input)
    return yield* runsReceived.withPermit(payload.taskId, runReceived(payload))
  }).pipe(
    Effect.mapError(relayFailure("This computer could not run the Task yet.")),
  )
}

function runReceived(payload: TaskRunCommand) {
  return Effect.gen(function* () {
    const encode = (value: TaskRunResult) =>
      asCommandPayload(TaskRunResultSchema, value).pipe(
        Effect.map((result) => ({ result })),
      )
    const local = yield* (yield* LocalComputerIdentity).current()
    const seat = yield* taskSeat(payload)
    const parkedHere = parkedFor(seat, local.computerId)
    if (!seatReached(seat, local.computerId))
      return yield* new JournalCommandRelayError({
        message: "The Task's seat has not reached this computer yet.",
      })
    if (parkedHere)
      yield* (yield* TaskSeatHandoff).take({
        taskId: payload.taskId,
        spaceId: payload.spaceId,
        ownerPrincipal: payload.owner,
      })
    const ran = yield* (yield* AttemptSchedulerService).runHandedIn({
      start: startOn(payload),
      attemptId: payload.attemptId,
    })
    const heldWithNothingRunning =
      ran.kind === "refused" &&
      !parkedHere &&
      seat.status === "active" &&
      !(yield* liveAttemptsOf([payload.taskId])).some(
        (attempt) => attempt.computerId === local.computerId,
      )
    if (ran.kind === "refused" && (parkedHere || heldWithNothingRunning))
      yield* (yield* TaskSeatHandoff).park({
        taskId: payload.taskId,
        spaceId: payload.spaceId,
        ownerPrincipal: payload.owner,
        successor: payload.requester.computerId,
      })
    const scheduled: TaskRunResult =
      ran.kind === "running"
        ? { kind: "running", attemptId: payload.attemptId }
        : { kind: "refused", message: ran.message }
    return yield* encode(scheduled)
  })
}

type DeliveredRun =
  | {
      readonly _tag: "decided"
      readonly owner: FleetOwnerRef
      readonly personId: string
      readonly outcomeEntryId: string | null
      readonly result: TaskRunResult
    }
  | { readonly _tag: "unpaired"; readonly computerId: string }
  | { readonly _tag: "not_ready" }

const NOT_READY_WAIT_MINUTES = 10
const NOT_READY_FIRST_RETRY_MS = 1_000
const NOT_READY_LAST_RETRY_MS = 5_000

type NotReadyRun = {
  readonly since: number
  readonly answers: number
  readonly message: string
}

const notReadyRunsByDatabase = new WeakMap<object, Map<string, NotReadyRun>>()

function notReadyRuns(database: { readonly db: object }) {
  const held = notReadyRunsByDatabase.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, NotReadyRun>()
  notReadyRunsByDatabase.set(database.db, made)
  return made
}

function notReadyStatement(input: {
  readonly payload: TaskRunCommand
  readonly computerName: string
  readonly environmentName: string
  readonly message: string
}) {
  return hostWaitStatement({
    localComputerId: input.payload.requester.computerId,
    hosts: [
      {
        computerId: input.payload.target.computerId,
        placeId: input.payload.place.placeId,
        state: "setup",
        note: input.message,
        environmentName: input.environmentName,
        computerName: input.computerName,
      },
    ],
  })
}

export function deliverTaskRuns(
  commandId?: string,
  options?:
    | { readonly kind: "asking" }
    | { readonly kind: "withdraw"; readonly reason: string },
) {
  return Effect.gen(function* () {
    const relay = yield* JournalCommandRelay
    const journal = yield* Journal
    const pairings = yield* OuterComputerPairingRepository
    const local = yield* LocalComputerIdentity
    const stillPaired = (computerId: string) =>
      pairings
        .listActivePairedComputers()
        .pipe(
          Effect.map((pairs) =>
            pairs.some(
              (candidate) =>
                candidate.peer.computerId === computerId &&
                candidate.status === "active" &&
                candidate.revokedAt === null,
            ),
          ),
        )
    const seats = yield* TaskSeatHandoff
    const tasks = yield* TaskQueryService
    const kernel = yield* TaskCommandService
    const wakes = yield* Effect.serviceOption(AttemptWakes)
    const computer = yield* Effect.serviceOption(ExecutionCoreComputer)
    const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
    const database = yield* SqliteGatewayDatabase
    const context = withoutSqliteTransaction(
      yield* Effect.context<FleetFactRepository | Crypto.Crypto>(),
      database,
    )
    return yield* dispatchOutbox({
      kind: TASK_RUN_COMMAND,
      ...(commandId === undefined ? {} : { commandId }),
      deliver: (command) =>
        Effect.gen(function* () {
          const payload = yield* Schema.decodeUnknownEffect(
            TaskRunCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          const pair = (yield* pairings.listActivePairedComputers()).find(
            (candidate) =>
              candidate.peer.computerId === payload.target.computerId &&
              candidate.status === "active" &&
              candidate.revokedAt === null,
          )
          if (pair === undefined) {
            const unpaired: DeliveredRun = {
              _tag: "unpaired",
              computerId: payload.target.computerId,
            }
            const former = (yield* pairings.listPairedComputers({})).findLast(
              (candidate) =>
                candidate.peer.computerId === payload.target.computerId,
            )
            if (former === undefined) return unpaired
            const seat = yield* taskSeat(payload).pipe(Effect.option)
            const me = (yield* local.current()).computerId
            if (
              Option.exists(
                seat,
                (current) =>
                  parkedFor(current, payload.target.computerId) &&
                  current.holderComputer.computerId === me,
              )
            ) {
              const takenBack = yield* seats
                .takeOver({
                  taskId: payload.taskId,
                  spaceId: payload.spaceId,
                  ownerPrincipal: payload.owner,
                })
                .pipe(
                  Effect.as(true),
                  Effect.catch((cause) =>
                    Effect.logInfo(
                      "A Task's seat parked for a removed computer is not taken back yet; the removed computer's Tasks are moved later.",
                      { taskId: payload.taskId, cause },
                    ).pipe(Effect.as(false)),
                  ),
                )
              if (!takenBack) return unpaired
            } else if (
              Option.exists(seat, (current) =>
                seatReached(current, payload.target.computerId),
              )
            )
              return unpaired
            const formerName = former.peer.displayName
            return {
              _tag: "decided",
              owner: payload.owner,
              personId: former.personId,
              outcomeEntryId: null,
              result: {
                kind: "not_delivered",
                message: `The request to run this Task never reached ${formerName}, so it was withdrawn unsent: ${formerName} was removed from your computers.`,
              },
            } satisfies DeliveredRun
          }
          const decided = (
            outcomeEntryId: string | null,
            result: TaskRunResult,
          ): DeliveredRun => ({
            _tag: "decided",
            owner: payload.owner,
            personId: pair.personId,
            outcomeEntryId,
            result,
          })
          const request = {
            sourceOwner: payload.owner,
            sourceSpaceId: payload.spaceId,
            target: {
              owner: payload.owner,
              computer: payload.target,
              spaceId: payload.spaceId,
              subject: payload.taskId,
            },
            command,
          }
          const seat = yield* taskSeat(payload)
          const handed =
            seat.parkedFor?.computerId === payload.target.computerId ||
            (seat.status !== "parked" &&
              seat.holderComputer.computerId === payload.target.computerId)
          if (!handed) {
            const runAttemptId = payload.attemptId
            const startedThere = Option.exists(
              yield* tasks.getTask(payload.taskId),
              (task) =>
                task.attempts.some(
                  (attempt) =>
                    attempt.attemptId === runAttemptId &&
                    attempt.place?.host?.computerId ===
                      payload.target.computerId,
                ),
            )
            if (startedThere)
              return decided(null, {
                kind: "running",
                attemptId: runAttemptId,
              })
            const unwanted =
              options?.kind === "withdraw"
                ? Option.some(options.reason)
                : yield* unwantedRun({
                    taskId: payload.taskId,
                    attemptId: payload.attemptId,
                    targetComputerId: payload.target.computerId,
                    asking: options?.kind === "asking",
                    tasks,
                  })
            if (Option.isSome(unwanted))
              return decided(null, {
                kind: "not_delivered",
                message: `The request to run this Task never reached ${pair.peer.displayName}, so it was withdrawn unsent: ${unwanted.value}`,
              })
          }
          const probed = yield* relay.probe(request).pipe(Effect.result)
          if (probed._tag === "Failure") {
            if (probed.failure.code === PEER_FIELDS_UNKNOWN)
              return decided(null, {
                kind: "refused",
                message: fieldsUnknownSentence({
                  computerName: pair.peer.displayName,
                  fields: probed.failure.fields ?? [],
                }),
              })
            if (handed) return yield* probed.failure
            return yield* new TaskRunNotReached({
              message: `The request to run this Task never reached ${pair.peer.displayName}: ${probed.failure.message}`,
            })
          }
          if (probed.success.kind === "recorded")
            return decided(
              probed.success.entryId,
              yield* decodeRunResult(probed.success.result),
            )
          const answer = yield* decodeRunAnswer(probed.success.answer)
          if (!handed) {
            if (answer.kind === "refused")
              return decided(null, {
                kind: "refused",
                message: answer.message,
              })
            if (answer.kind === "not_ready") {
              const runs = notReadyRuns(database)
              const before = runs.get(command.commandId)
              const at = yield* Clock.currentTimeMillis
              const environmentName =
                offeredFor(
                  yield* (yield* SpacePlaceAttachments).declarations,
                  payload.place,
                )?.displayName ?? payload.place.placeId
              const since = before?.since ?? at
              if (at - since >= NOT_READY_WAIT_MINUTES * 60_000)
                return decided(null, {
                  kind: "refused",
                  message: `${environmentName} on ${pair.peer.displayName} was still not ready after ${NOT_READY_WAIT_MINUTES} minutes: ${answer.message}`,
                })
              const answers = (before?.answers ?? 0) + 1
              runs.set(command.commandId, {
                since,
                answers,
                message: answer.message,
              })
              yield* database.db
                .update(outerCommandOutbox)
                .set({
                  nextAttemptAt: new Date(
                    at +
                      Math.min(
                        NOT_READY_LAST_RETRY_MS,
                        NOT_READY_FIRST_RETRY_MS * 2 ** (answers - 1),
                      ),
                  ).toISOString(),
                })
                .where(eq(outerCommandOutbox.commandId, command.commandId))
                .run()
              const shown = Option.getOrUndefined(
                yield* tasks.getTask(payload.taskId),
              )?.attempts.find(
                (attempt) => attempt.attemptId === payload.attemptId,
              )
              const statement = notReadyStatement({
                payload,
                computerName: pair.peer.displayName,
                environmentName,
                message: answer.message,
              })
              if (
                options?.kind !== "asking" &&
                shown?.waiting !== undefined &&
                shown.waiting.statement !== statement
              )
                yield* kernel.recordAttempt({
                  ...shown,
                  waiting: { reason: "setup", statement },
                })
              return { _tag: "not_ready" } satisfies DeliveredRun
            }
            const handedOff = yield* kernel.withTaskLease(
              payload.taskId,
              Effect.gen(function* () {
                const task = yield* tasks.getTask(payload.taskId)
                if (
                  Option.isNone(task) ||
                  task.value.settlement?.lifecycle === "terminal"
                )
                  return "settled"
                if (
                  hasLiveAttempt({
                    attempts: task.value.attempts.filter(
                      (attempt) => attempt.attemptId !== payload.attemptId,
                    ),
                  })
                )
                  return false
                if (!(yield* stillPaired(payload.target.computerId)))
                  return "removed"
                const since = yield* unwantedRun({
                  taskId: payload.taskId,
                  attemptId: payload.attemptId,
                  targetComputerId: payload.target.computerId,
                  asking: options?.kind === "asking",
                  tasks,
                })
                if (Option.isSome(since))
                  return { unwanted: since.value } as const
                const parked = yield* seats
                  .park({
                    taskId: payload.taskId,
                    spaceId: payload.spaceId,
                    ownerPrincipal: payload.owner,
                    successor: payload.target.computerId,
                  })
                  .pipe(
                    Effect.as<string | null>(null),
                    Effect.catchIf(
                      (cause) => cause.code === "seat_unavailable",
                      (cause) => Effect.succeed<string | null>(cause.message),
                    ),
                  )
                return parked === null ? "parked" : parked
              }),
            )
            if (handedOff === "settled")
              return decided(null, {
                kind: "not_delivered",
                message: `The request to run this Task never reached ${pair.peer.displayName}, so it was withdrawn unsent: the Task settled first.`,
              })
            if (handedOff === "removed")
              return decided(null, {
                kind: "not_delivered",
                message: `The request to run this Task never reached ${pair.peer.displayName}, so it was withdrawn unsent: ${pair.peer.displayName} was removed from your computers.`,
              })
            if (typeof handedOff === "object")
              return decided(null, {
                kind: "not_delivered",
                message: `The request to run this Task never reached ${pair.peer.displayName}, so it was withdrawn unsent: ${handedOff.unwanted}`,
              })
            if (handedOff === false)
              return decided(null, {
                kind: "refused",
                message:
                  "This Task has an Attempt still running on this computer, so it stays here.",
              })
            if (handedOff !== "parked")
              return decided(null, {
                kind: "refused",
                message: `This computer could not hand the Task's seat over: ${handedOff}`,
              })
          }
          const carried =
            answer.kind === "can_take" &&
            answer.held !== undefined &&
            peerHeard(database, payload.target.computerId)
              ? yield* carriedTaskRecords({
                  payload,
                  pairId: pair.pairId,
                  held: answer.held,
                })
              : null
          const delivered = yield* carried === null
            ? relay.deliver(request)
            : relay.deliver({ ...request, authority: carried }).pipe(
                Effect.catchIf(
                  (cause) => cause.code === "request_too_large",
                  () => relay.deliver(request),
                ),
              )
          return decided(
            delivered.entryId,
            yield* Schema.decodeUnknownEffect(TaskRunResultSchema)(
              delivered.result,
            ),
          )
        }).pipe(
          Effect.provide(context),
          Effect.mapError(
            (cause) =>
              new ComputerAskError({
                message: "The other computer has not answered yet.",
                cause,
              }),
          ),
        ),
      isDelivered: (outcome) => outcome._tag !== "not_ready",
      recordOutcome: (command, outcome) =>
        Effect.gen(function* () {
          notReadyRuns(database).delete(command.commandId)
          if (outcome._tag === "not_ready") return yield* Effect.void
          if (outcome._tag === "unpaired")
            return yield* Effect.logInfo(
              "A request to run a Task was withdrawn because its computer is no longer paired; the Task's seat went there, so it comes back with the removed computer's other Tasks.",
              { commandId: command.commandId, computerId: outcome.computerId },
            )
          const delivered =
            outcome.owner.kind === "context_identity"
              ? computerCommandDeliveredKind
              : collectiveComputerCommandDeliveredKind
          const value = yield* delivered.encode({
            commandId: command.commandId,
            sourceEntryId: command.sourceEntryId,
            target: command.target,
            outcomeEntryId: outcome.outcomeEntryId,
            result: yield* asCommandPayload(
              TaskRunResultSchema,
              outcome.result,
            ),
          })
          yield* journal.commit({
            owner: outcome.owner,
            kind: delivered.kind,
            subject: command.commandId,
            idempotencyKey: command.commandId,
            input: value,
            author: { kind: "runtime", personId: outcome.personId },
            decide: Effect.succeed([
              { kind: delivered, value, changes: [], causes: [], content: [] },
            ]),
          })
          const asked = yield* Schema.decodeUnknownEffect(TaskRunCommandSchema)(
            command.payload,
          )
          if (outcome.result.kind === "running") {
            const placed = yield* handedTo({
              attemptId: asked.attemptId,
              computerId: asked.target.computerId,
              placeId: asked.place.placeId,
            })
            if (placed && Option.isSome(scheduler))
              yield* afterSqliteTransactionCommit(
                scheduler.value.handedOver({
                  taskId: asked.taskId,
                  attemptId: asked.attemptId,
                }),
                database,
                `task-run-handed-over:${asked.attemptId}`,
              )
          } else if (Option.isSome(computer)) {
            if (outcome.result.kind === "refused")
              computer.value.refusedElsewhere.set(asked.attemptId, [
                ...(computer.value.refusedElsewhere.get(asked.attemptId) ?? []),
                {
                  placeId: asked.place.placeId,
                  computerId: asked.target.computerId,
                  refusal: outcome.result.message,
                },
              ])
            yield* handedBack({
              attemptId: asked.attemptId,
              computerId: asked.target.computerId,
              computer: computer.value,
            })
          }
          if (Option.isSome(wakes)) yield* wakes.value.wake(["host"])
          return yield* Effect.void
        }).pipe(
          Effect.provide(context),
          Effect.mapError(
            (cause) =>
              new ComputerAskError({
                message:
                  "The answer to a request to run a Task was not recorded.",
                cause,
              }),
          ),
        ),
    })
  })
}

type ComputerAskOutcome =
  | { readonly kind: "running" | "awaiting"; readonly computerId: string }
  | {
      readonly kind: "refused" | "not_delivered" | "not_ready"
      readonly computerId: string
      readonly message: string
    }

function pendingRunsOf(input: {
  readonly taskId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const rows = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerCommandOutbox)
      .where(
        and(
          eq(outerCommandOutbox.kind, TASK_RUN_COMMAND),
          eq(outerCommandOutbox.target, input.taskId),
        ),
      )
    const pending: Array<TaskRunCommand> = []
    for (const row of rows) {
      const payload = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(TaskRunCommandSchema),
      )(row.payloadJson)
      if (payload.target.computerId === input.computerId) pending.push(payload)
    }
    return pending
  })
}

const makeComputerAsk = Effect.gen(function* () {
  const local = yield* LocalComputerIdentity
  const liveness = yield* Effect.serviceOption(SeatLiveness)
  const pairings = yield* OuterComputerPairingRepository
  const spaceRepository = yield* SpaceRepository
  const tasks = yield* TaskQueryService
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof deliverTaskRuns>>
    | Effect.Services<ReturnType<typeof queueComputerCommand>>
    | Effect.Services<ReturnType<typeof readComputerCommandDecision>>
    | FleetFactRepository
  >()
  const decisionOf = (owner: FleetOwnerRef, commandId: string) =>
    readComputerCommandDecision({ owner, commandId }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (value) =>
            Schema.decodeUnknownEffect(TaskRunResultSchema)(value).pipe(
              Effect.map(Option.some),
            ),
        }),
      ),
    )
  const elsewhere = (taskId: string) =>
    Effect.gen(function* () {
      const me = (yield* local.current()).computerId
      const task = yield* tasks.getTaskRecord(taskId)
      if (Option.isNone(task)) return Option.none<string>()
      const seat = yield* taskSeat({
        taskId,
        spaceId: task.value.identity.spaceId,
      }).pipe(
        Effect.map(Option.some),
        Effect.catchIf(
          (cause) =>
            cause instanceof CurrentTaskFleetSeatResolverError &&
            cause.code === "seat_absent",
          () => Effect.succeedNone,
        ),
      )
      if (Option.isNone(seat)) return Option.none<string>()
      const holder =
        seat.value.status === "parked"
          ? (seat.value.parkedFor?.computerId ??
            seat.value.holderComputer.computerId)
          : seat.value.holderComputer.computerId
      return holder === me ? Option.none<string>() : Option.some(holder)
    }).pipe(Effect.provide(context))
  const takeSeatParkedHere = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* tasks.getTaskRecord(taskId)
      if (Option.isNone(task)) return false
      const spaceId = task.value.identity.spaceId
      const seat = yield* taskSeat({ taskId, spaceId })
      if (
        seat.status !== "parked" ||
        seat.parkedFor?.computerId !== (yield* local.current()).computerId
      )
        return false
      yield* (yield* TaskSeatHandoff).take({
        taskId,
        spaceId,
        ownerPrincipal: yield* spaceRepository.loadSpaceOwner(spaceId),
      })
      return true
    }).pipe(Effect.provide(context))
  const mayTakeOver = (taskId: string) =>
    Effect.gen(function* () {
      const none: ReadonlyArray<string> = []
      const me = (yield* local.current()).computerId
      const task = yield* tasks.getTaskRecord(taskId)
      if (Option.isNone(task)) return none
      const spaceId = task.value.identity.spaceId
      const at = yield* now
      const current = yield* resolveCurrentTaskFleetSeatDecision(
        yield* FleetFactRepository,
        {
          taskId,
          scope: journalSpaceScope(spaceId),
          at,
          inspectLifecycle: true,
        },
      )
      const renewed = Option.isNone(liveness)
        ? true
        : yield* liveness.value.renewalsRead
      if (
        current.seat.status === "parked" ||
        current.seat.holderComputer.computerId !== me ||
        (renewed
          ? current.currentTransition?.kind !== "resume" &&
            at <= fleetSeatTakeoverAt(current.seat)
          : Option.isSome(liveness) &&
            (yield* liveness.value.holdsHere(current.seat)))
      )
        return none
      const owner = yield* spaceRepository.loadSpaceOwner(spaceId)
      const law = yield* spaceRepository.loadCurrentLaw(spaceId)
      return (yield* pairings.listActivePairedComputers()).flatMap((pair) =>
        pair.status === "active" &&
        pair.revokedAt === null &&
        lawEntitles({
          family: "task",
          law,
          computerId: pair.peer.computerId,
          owner,
          at,
        })
          ? [pair.peer.computerId]
          : [],
      )
    }).pipe(Effect.provide(context))
  const mayBeTakenOver = (taskId: string) =>
    mayTakeOver(taskId).pipe(
      Effect.map((computerIds) => computerIds.length > 0),
    )
  const ask = (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly start: AttemptStartInput
    readonly place: TaskPlaceChoice
    readonly needs: ReadonlyArray<PlaceFeature>
  }) =>
    Effect.gen(function* () {
      const target = input.place.host?.computerId
      if (target === undefined)
        return yield* new ComputerAskError({
          message: "Only a place on another computer is asked of it.",
        })
      const computer = yield* local.current()
      const task = yield* tasks.getTask(input.taskId)
      if (Option.isNone(task))
        return yield* new ComputerAskError({
          message: `Task ${input.taskId} is not on this computer.`,
        })
      const spaceId = task.value.spaceRef.spaceId
      const owner = yield* spaceRepository.loadSpaceOwner(spaceId)
      const pair = (yield* pairings.listActivePairedComputers()).find(
        (candidate) =>
          candidate.peer.computerId === target &&
          candidate.status === "active" &&
          candidate.revokedAt === null,
      )
      if (pair === undefined)
        return {
          kind: "refused",
          computerId: target,
          message: `Computer ${target} is not paired with this computer.`,
        } satisfies ComputerAskOutcome
      const asking = yield* readAttempt(input.attemptId)
      if (Option.isSome(asking) && asking.value.computerId === target)
        return {
          kind: "running",
          computerId: target,
        } satisfies ComputerAskOutcome
      const seat = yield* taskSeat({ taskId: input.taskId, spaceId })
      if (
        seat.holderComputer.computerId === target ||
        (seat.status === "parked" && seat.parkedFor?.computerId === target)
      )
        return {
          kind: "awaiting",
          computerId: target,
        } satisfies ComputerAskOutcome
      if (
        seat.status !== "active" ||
        seat.holderComputer.computerId !== computer.computerId
      )
        return {
          kind: "refused",
          computerId: target,
          message:
            "This computer does not hold this Task's seat right now, so it cannot ask another computer to run it.",
        } satisfies ComputerAskOutcome
      const place: TaskPlaceChoice = {
        placeId: input.place.placeId,
        host: { computerId: target },
        source: input.place.source,
      }
      const base = {
        owner,
        spaceId,
        taskId: input.taskId,
        attemptId: input.attemptId,
        requester: computer,
        target: { computerId: target },
        seatTransitionId: seat.lastTransitionId,
        place,
      }
      let attempt = 0
      let commandId = yield* taskRunCommandId({ ...base, attempt })
      for (;;) {
        const earlier = yield* decisionOf(owner, commandId)
        if (Option.isNone(earlier)) break
        if (earlier.value.kind === "running")
          return {
            kind: "running",
            computerId: target,
          } satisfies ComputerAskOutcome
        attempt += 1
        commandId = yield* taskRunCommandId({ ...base, attempt })
      }
      if (
        (yield* loadOutboxCommand(yield* SqliteGatewayDatabase, commandId)) ===
        null
      )
        yield* queueComputerCommand({
          owner,
          personId: pair.personId,
          kind: TASK_RUN_COMMAND,
          commandId,
          target: input.taskId,
          payload: yield* asCommandPayload(TaskRunCommandSchema, {
            schemaVersion: TASK_RUN_COMMAND_SCHEMA_VERSION,
            commandId,
            attempt,
            ...base,
            needs: input.needs,
            start: input.start,
          }),
        })
      const delivery = yield* Effect.exit(
        deliverTaskRuns(commandId, { kind: "asking" }),
      )
      if (Exit.isFailure(delivery) && Cause.hasInterruptsOnly(delivery.cause))
        return yield* Effect.failCause(delivery.cause)
      if (Exit.isFailure(delivery)) {
        const unreached = notReached(delivery.cause)
        if (Option.isSome(unreached))
          return {
            kind: "not_delivered",
            computerId: target,
            message: unreached.value.message,
          } satisfies ComputerAskOutcome
        yield* Effect.logInfo(
          "The request to run a Task stays queued until its computer answers.",
          { commandId, target, cause: Cause.pretty(delivery.cause) },
        )
      }
      const decided = yield* decisionOf(owner, commandId)
      if (Option.isNone(decided)) {
        const waiting = notReadyRuns(yield* SqliteGatewayDatabase).get(
          commandId,
        )
        return waiting === undefined
          ? ({
              kind: "awaiting",
              computerId: target,
            } satisfies ComputerAskOutcome)
          : ({
              kind: "not_ready",
              computerId: target,
              message: waiting.message,
            } satisfies ComputerAskOutcome)
      }
      if (decided.value.kind === "running")
        return {
          kind: "running",
          computerId: target,
        } satisfies ComputerAskOutcome
      return {
        kind: decided.value.kind,
        computerId: target,
        message: decided.value.message,
      } satisfies ComputerAskOutcome
    }).pipe(
      Effect.provide(context),
      Effect.mapError((cause) =>
        cause instanceof ComputerAskError
          ? cause
          : new ComputerAskError({
              message: "The other computer could not be asked to run the Task.",
              cause,
            }),
      ),
    )
  const withdraw = (input: {
    readonly taskId: string
    readonly computerId: string
    readonly reason: string
  }) =>
    Effect.gen(function* () {
      for (const run of yield* pendingRunsOf(input))
        yield* deliverTaskRuns(run.commandId, {
          kind: "withdraw",
          reason: input.reason,
        })
    }).pipe(
      Effect.provide(context),
      Effect.mapError(
        (cause) =>
          new ComputerAskError({
            message:
              "A request to run a Task that never reached its computer could not be withdrawn.",
            cause,
          }),
      ),
    )
  const askWaitsOn = (
    task: Pick<TaskView, "taskId" | "rootRef" | "spaceRef">,
  ) =>
    Effect.gen(function* () {
      const queued = yield* queuedOutboxCommands(yield* SqliteGatewayDatabase, {
        kind: TASK_ASK_COMMAND,
        target: task.taskId,
      })
      if (queued.length === 0) return Option.none<string>()
      const route = yield* taskSeatRoute({
        taskId: task.rootRef.taskId,
        spaceId: task.spaceRef.spaceId,
      }).pipe(Effect.provideService(LocalComputerIdentity, local))
      return route.kind === "remote"
        ? Option.some(route.computer.computerId)
        : Option.none<string>()
    }).pipe(Effect.provide(context))
  return {
    ask,
    askWaitsOn,
    elsewhere,
    mayBeTakenOver,
    mayTakeOver,
    takeSeatParkedHere,
    withdraw,
  }
})

export class ComputerAsk extends Context.Service<
  ComputerAsk,
  Effect.Success<typeof makeComputerAsk>
>()("@outer/distro/ComputerAsk") {}

export const computerAskLayer = Layer.effect(ComputerAsk, makeComputerAsk)
