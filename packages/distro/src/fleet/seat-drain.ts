import { noticeComputerBack } from "#outer/fleet/computer-status"
import { personRef } from "@outer/gate/contracts/context-identity"
import { recheckPluginSetup } from "#outer/fleet/plugin-setup-rechecks"
import { FLEET_FEED_SOCKET_PING_EVERY_MILLIS } from "@outer/gate/contracts/fleet-fact-sync"
import {
  SEAT_HAND_OVER_MAX_SEATS,
  SEAT_HAND_OVER_PEER_PATH,
  SEAT_HAND_OVER_SCHEMA_VERSION,
  SeatHandOverPeerRequestSchema,
  type FleetSeatFamily,
  type SeatHandOverPeerReply,
  type SeatHandOverPeerRequest,
} from "@outer/gate/contracts/fleet-seat"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SpaceLawRecord } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull, max } from "drizzle-orm"
import {
  Cause,
  Clock,
  Effect,
  Fiber,
  Option,
  Queue,
  Result,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import type { ExecutorOutcome } from "#outer/execution-core/ports"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  isStartingAgain,
  latestAttemptId,
} from "#outer/task/persistence/starting-again"
import { definesUnattendedWork } from "#outer/fleet/unattended-hold"
import {
  ComputerAvailability,
  WOKE_AFTER_GAP_MILLIS,
} from "#outer/fleet/computer-availability"
import {
  askComputer,
  ComputerPeerRequestError,
} from "#outer/fleet/computer-peer-request"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  announceFleetChange,
  type FleetChange,
  openFleetChanges,
  pullSpacesFirst,
} from "#outer/fleet/fleet-changes"
import { awaitFedRecords } from "#outer/fleet/fed-records"
import { taskSeatsArrived } from "#outer/fleet/parked-seat"
import { peerHeard } from "#outer/fleet/peer-protocol"
import { lawEntitles } from "#outer/fleet/seat-law"
import { carryHarnessSession } from "#outer/fleet/harness-session-carry"
import { TaskPlaces } from "#outer/execution-host/task-places"
import {
  leadRankOf,
  managerComputerTaker,
  resolveManagerComputers,
} from "#outer/fleet/manager-computers"
import {
  NOTHING_HANDED,
  SeatHandOver,
  type SeatHandOverReport,
} from "#outer/fleet/seat-hand-over"
import { headSeatOf, spaceHeadSeatsOf } from "#outer/fleet/seat-decider"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { journalSpaceScope } from "#outer/journal/entry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { TaskCommandService } from "#outer/task/commands/service"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import * as Crypto from "@outer/utils/crypto"

const PARKING_BUDGET_MILLIS = 3_000
const ASK_TIMEOUT = "3 seconds"
const SYNCS_BEFORE_CARRY = "20 seconds"
const PULL_TIMEOUT = "15 seconds"
const ANSWER_WITHIN = "2 seconds"
const AWAITED_SEATS_FIRST_MILLIS = 2_000
const AWAITED_SEATS_LAST_MILLIS = 15_000
const AWAITED_SEATS_FOR_MILLIS = 120_000
const RECORDS_ARRIVED_SETTLE = "300 millis"
const RECORDS_ARRIVED: ReadonlyArray<FleetChange> = [
  "pulled",
  "pulled-by-name",
  "pulled-records",
]
const WAKE_TICK = "2 seconds"
const TAKERS_HEARD_WITHIN = "2 seconds"
const TAKERS_HEARD_EVERY = "100 millis"
const STOP_SETTLE_STEP = "100 millis"

const OpenTaskDefinitionJson = Schema.fromJsonString(
  Schema.Struct({
    metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    triggers: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
)

type HandedSeat = SeatHandOverPeerRequest["seats"][number]

type Pair = Effect.Success<
  ReturnType<
    OuterComputerPairingRepository["Service"]["listActivePairedComputers"]
  >
>[number]

type TaskDefinitionJson = Schema.Schema.Type<typeof OpenTaskDefinitionJson>

export type OpenTask = {
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
  readonly dueAt: string | null
  readonly declared: boolean
  readonly metadata: TaskDefinitionJson["metadata"]
  readonly unattended: boolean
}

export const openTasks = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const rows = yield* database.db
    .select({
      taskId: taskRows.taskId,
      spaceId: taskRows.spaceId,
      personId: taskRows.personId,
      dueAt: taskRows.dueAt,
      declaredKey: taskRows.declaredKey,
      definitionJson: taskRows.definitionJson,
    })
    .from(taskRows)
    .where(isNull(taskRows.settlementJson))
    .all()
  return rows.map((row) => {
    const definition = Option.getOrUndefined(
      Schema.decodeUnknownOption(OpenTaskDefinitionJson)(row.definitionJson),
    )
    return {
      taskId: row.taskId,
      spaceId: row.spaceId,
      personId: row.personId,
      dueAt: row.dueAt,
      declared: row.declaredKey !== null,
      metadata: definition?.metadata,
      unattended: definition !== undefined && definesUnattendedWork(definition),
    } satisfies OpenTask
  })
})

export const liveAttemptTasks = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const rows = yield* database.db
    .select({ taskId: executionAttempts.taskId })
    .from(executionAttempts)
    .where(isNull(executionAttempts.outcome))
    .all()
  const startingAgain = yield* database.db
    .select({ taskId: taskRows.taskId })
    .from(taskRows)
    .where(isStartingAgain)
    .all()
  return new Set([...rows, ...startingAgain].map((row) => row.taskId))
})

export const taskSeatOf = (task: {
  readonly taskId: string
  readonly spaceId: string
}) =>
  Effect.gen(function* () {
    return yield* resolveCurrentTaskFleetSeatDecision(
      yield* FleetFactRepository,
      {
        taskId: task.taskId,
        scope: journalSpaceScope(task.spaceId),
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      },
    )
  })

const seatOfFamily = (seat: {
  readonly family: FleetSeatFamily
  readonly spaceId: string
  readonly objectId: string
}) =>
  Effect.gen(function* () {
    return yield* resolveCurrentTaskFleetSeatDecision(
      yield* FleetFactRepository,
      {
        taskId: seat.objectId,
        objectFamily: seat.family,
        scope: journalSpaceScope(seat.spaceId),
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      },
    )
  })

const spaceComputerOrder = (spaceId: string) =>
  Effect.gen(function* () {
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    if (Option.isNone(rules)) return []
    const view = yield* Effect.option(rules.value.current(spaceId))
    if (Option.isNone(view)) return []
    const places = view.value.rules.places
    return [
      ...new Set([
        ...(places?.agents ?? []).flatMap((entry) =>
          entry.computer === undefined ? [] : [entry.computer],
        ),
        ...(places?.attached ?? []).map((entry) => entry.computer),
      ]),
    ]
  })

const firstAwake = (input: {
  readonly preferred: ReadonlyArray<string>
  readonly awake: ReadonlyArray<string>
  readonly me: string
  readonly entitled: (computerId: string) => boolean
}) =>
  [...input.preferred, ...input.awake].find(
    (computerId) =>
      computerId !== input.me &&
      input.awake.includes(computerId) &&
      input.entitled(computerId),
  )

const parkOf = (decided: {
  readonly binding: {
    readonly authorStreamHead: {
      readonly streamId: string
      readonly sequence: number
    }
  }
}) => ({
  streamId: decided.binding.authorStreamHead.streamId,
  sequence: decided.binding.authorStreamHead.sequence,
})

const liveAttemptOf = (taskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ attemptId: executionAttempts.attemptId })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, taskId),
          isNull(executionAttempts.outcome),
        ),
      )
      .get()
    if (row !== undefined) return Option.some(row.attemptId)
    const startingAgain = yield* database.db
      .select({ attemptId: latestAttemptId })
      .from(taskRows)
      .where(and(eq(taskRows.taskId, taskId), isStartingAgain))
      .get()
    return Option.fromNullishOr(startingAgain?.attemptId)
  })

const EXECUTOR_OUTCOMES: ReadonlyArray<string> = [
  "succeeded",
  "waiting",
  "failed",
  "could-not-start",
] satisfies ReadonlyArray<ExecutorOutcome>

const outcomeOfAttempt = (attemptId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ outcome: executionAttempts.outcome })
      .from(executionAttempts)
      .where(eq(executionAttempts.attemptId, attemptId))
      .get()
    return row?.outcome ?? null
  })

const stopForHandOver = (input: {
  readonly taskId: string
  readonly successor: string
  readonly why: string
  readonly until: number
}) =>
  Effect.gen(function* () {
    const live = yield* liveAttemptOf(input.taskId)
    if (Option.isNone(live)) return Option.none<string>()
    const running = (yield* outcomeOfAttempt(live.value)) === null
    const computer = yield* pairedComputerName(
      yield* OuterComputerPairingRepository,
      input.successor,
    )
    const interrupted = yield* (yield* AttemptSchedulerService)
      .interruptTask({
        taskId: input.taskId,
        reason: `This computer stopped the turn because ${input.why}, and handed the Task to ${computer}, which goes on with it.`,
        commandKey: `hand-over-stop:${input.taskId}:${live.value}`,
        requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        handOver: true,
        ...(running ? { attemptId: live.value } : {}),
      })
      .pipe(Effect.result)
    while (
      Option.isSome(yield* liveAttemptOf(input.taskId)) &&
      (yield* Clock.currentTimeMillis) < input.until
    )
      yield* Effect.sleep(STOP_SETTLE_STEP)
    const ended = running ? yield* outcomeOfAttempt(live.value) : null
    if (ended === null || !EXECUTOR_OUTCOMES.includes(ended))
      return Result.isFailure(interrupted)
        ? yield* Effect.fail(interrupted.failure)
        : live
    yield* Effect.logInfo(
      "A Task's turn ended on its own while this computer was stopping it to hand it over, so it goes over idle and the computer taking it starts no turn to go on with it.",
      { taskId: input.taskId, attemptId: live.value, outcome: ended },
    )
    return Option.none<string>()
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logInfo(
        "A Task's running turn could not be stopped to hand it over; it keeps its seat.",
        { taskId: input.taskId, cause: Cause.pretty(cause) },
      ).pipe(Effect.as(Option.none<string>())),
    ),
  )

const goOnWithStoppedTurn = (input: {
  readonly taskId: string
  readonly attemptId: string
  readonly from: string
}) =>
  Effect.gen(function* () {
    const computer = yield* pairedComputerName(
      yield* OuterComputerPairingRepository,
      input.from,
    )
    yield* (yield* AttemptSchedulerService).restartTask({
      taskId: input.taskId,
      attemptId: input.attemptId,
      guidance: `${computer} stopped this turn when it went away and handed the Task to this computer; go on with it from where it stopped.`,
      commandKey: `hand-over-go-on:${input.taskId}:${input.attemptId}`,
      requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logInfo(
        "A Task handed over mid-turn could not go on here at once; its next message starts it.",
        { taskId: input.taskId, cause: Cause.pretty(cause) },
      ),
    ),
  )

const HANDING_OVER_REFUSAL =
  "This computer is handing its own seats over before it goes away."

export function askToTake(input: {
  readonly pairs: ReadonlyArray<{
    readonly personId: string
    readonly peer: { readonly computerId: string }
  }>
  readonly handed: ReadonlyArray<{
    readonly successor: string
    readonly seat: HandedSeat
  }>
  readonly staying: boolean
  readonly carry?: boolean
}) {
  return Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    const { pairs, handed } = input
    const bySuccessor = new Map<string, Array<HandedSeat>>()
    for (const { successor, seat } of handed)
      bySuccessor.set(successor, [...(bySuccessor.get(successor) ?? []), seat])
    return yield* Effect.forEach(
      [...bySuccessor],
      ([successor, seats]) =>
        Effect.gen(function* () {
          const pair = pairs.find(
            (candidate) => candidate.peer.computerId === successor,
          )
          if (pair === undefined)
            return {
              successor,
              answered: false,
              leaving: false,
              taken: 0,
              left: seats.length,
              reasons: [],
            }
          const computer = yield* pairedComputerName(pairings, successor)
          const carries = yield* Effect.forEach(
            input.carry === false
              ? []
              : seats.filter((seat) => seat.family === "task"),
            (seat) =>
              Effect.gen(function* () {
                const places = yield* Effect.serviceOption(TaskPlaces)
                if (Option.isNone(places)) return []
                yield* places.value.syncsSettled(seat.objectId).pipe(
                  Effect.timeoutOption(SYNCS_BEFORE_CARRY),
                  Effect.tap((settled) =>
                    Option.isSome(settled)
                      ? Effect.void
                      : Effect.logWarning(
                          "A Task's last changes in a place were still coming back when its seat was handed over, so they may stay on this computer.",
                          { taskId: seat.objectId, computer: successor },
                        ),
                  ),
                )
                return yield* places.value.checkedOutPlaces(seat.objectId)
              }).pipe(
                Effect.flatMap((checkouts) => {
                  const withheld: Array<string> = []
                  return carryHarnessSession({
                    taskId: seat.objectId,
                    personId: pair.personId,
                    successorId: successor,
                    computer,
                    computerId: me,
                    checkouts,
                    withheld: (note) =>
                      Effect.sync(() => {
                        withheld.push(
                          `${seat.family} ${seat.objectId}: ${note}`,
                        )
                      }),
                  }).pipe(Effect.map((carried) => ({ carried, withheld })))
                }),
                Effect.tap(({ carried }) =>
                  carried === "carried"
                    ? Effect.void
                    : Effect.logInfo(
                        typeof carried === "string"
                          ? "A Task handed to another computer goes without its harness session; it continues there from Outer's record of its conversation."
                          : `${carried.fieldsUnknown} The Task handed to it goes without its harness session, its copies and its place checkouts, and continues there from Outer's record of its conversation; its own edits stay in its copy on this computer.`,
                        { taskId: seat.objectId, computer: successor, carried },
                      ),
                ),
                Effect.map(({ carried, withheld }) =>
                  typeof carried === "string"
                    ? withheld
                    : [
                        ...withheld,
                        `${seat.family} ${seat.objectId}: ${carried.fieldsUnknown} The Task goes there without its harness session, its copies or its place checkouts, and continues from Outer's record of its conversation; its own edits stay in its copy on this computer.`,
                      ],
                ),
              ),
            { concurrency: 4 },
          )
          const sessionsLeft = carries.flat()
          const handing = seats
          const body = JSON.stringify(
            yield* Schema.encodeEffect(SeatHandOverPeerRequestSchema)({
              schemaVersion: SEAT_HAND_OVER_SCHEMA_VERSION,
              ...(input.staying ? { staying: true as const } : {}),
              seats: handing.slice(0, SEAT_HAND_OVER_MAX_SEATS),
            }),
          )
          return yield* askComputer({
            person: personRef(pair.personId),
            computerId: successor,
            computerName: computer,
            path: SEAT_HAND_OVER_PEER_PATH,
            body,
            request: "seat-hand-over.request",
            reply: "seat-hand-over.reply",
            timeout: ASK_TIMEOUT,
          }).pipe(
            Effect.map((reply) => ({
              successor,
              answered: true,
              leaving: reply.left.some((seat) => seat.leaving === true),
              taken: reply.taken.length,
              left: reply.left.length,
              reasons: [
                ...sessionsLeft,
                ...reply.left.map(
                  (seat) => `${seat.family} ${seat.objectId}: ${seat.reason}`,
                ),
              ],
            })),
            Effect.catch((cause) =>
              cause instanceof ComputerPeerRequestError &&
              (cause.callUnknown === true ||
                cause.fieldsUnknown === true ||
                cause.notUnderstood === true)
                ? Effect.logInfo(
                    "A computer handed seats runs an Outer that cannot take this hand-over; the seats wait for it as they do for a computer that did not answer.",
                    { successor, cause },
                  ).pipe(
                    Effect.as({
                      successor,
                      answered: false,
                      leaving: false,
                      taken: 0,
                      left: seats.length,
                      reasons: [cause.message],
                    }),
                  )
                : Effect.logInfo(
                    "A computer handed seats did not answer; it takes them when it hears of them.",
                    { successor, cause },
                  ).pipe(
                    Effect.as({
                      successor,
                      answered: false,
                      leaving: false,
                      taken: 0,
                      left: seats.length,
                      reasons: [`${computer} did not answer.`],
                    }),
                  ),
            ),
          )
        }),
      { concurrency: "unbounded" },
    )
  })
}

function answeringNow(pairs: ReadonlyArray<Pair>) {
  return Effect.gen(function* () {
    if (pairs.length === 0) return []
    const availability = yield* ComputerAvailability
    const askedAt = yield* Clock.currentTimeMillis
    const answered = yield* Effect.forEach(
      [...new Map(pairs.map((pair) => [pair.peer.computerId, pair])).values()],
      (pair) =>
        availability
          .heardOnSocketWithin(
            pair.peer.computerId,
            FLEET_FEED_SOCKET_PING_EVERY_MILLIS * 2,
          )
          .pipe(Effect.map((heard) => (heard ? [pair.peer.computerId] : []))),
    )
    const answering = answered.flat()
    const silent = pairs
      .map((pair) => pair.peer.computerId)
      .filter((computerId) => !answering.includes(computerId))
    if (silent.length > 0)
      yield* Effect.logInfo(
        "A paired computer was not heard on its feed socket within the last ping interval just before this computer handed its seats over, so it is handed none and they stay here.",
        {
          computers: silent,
          elapsedMillis: (yield* Clock.currentTimeMillis) - askedAt,
        },
      )
    return answering
  })
}

function handOverHere(why: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const pairings = yield* OuterComputerPairingRepository
    const availability = yield* ComputerAvailability
    const spaceRepository = yield* SpaceRepository
    const heads = yield* FolderHeadSeat
    const taskSeats = yield* TaskSeatHandoff
    const commands = yield* TaskCommandService
    const state = yield* SeatHandOver
    const startedAt = yield* Clock.currentTimeMillis
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    const pairs = (yield* pairings.listActivePairedComputers()).filter(
      (pair) => pair.status === "active" && pair.revokedAt === null,
    )
    const peers = [...new Set(pairs.map((pair) => pair.peer.computerId))]
    const away = yield* availability.away(peers)
    const awake = yield* answeringNow(
      pairs.filter(
        (pair) =>
          !away.has(pair.peer.computerId) &&
          peerHeard(database, pair.peer.computerId),
      ),
    )
    if (awake.length === 0) return NOTHING_HANDED
    const parkUntil = (yield* Clock.currentTimeMillis) + PARKING_BUDGET_MILLIS
    yield* state.handedOver
    const laws = new Map<string, SpaceLawRecord>()
    const lawOf = (spaceId: string) =>
      Effect.gen(function* () {
        const known = laws.get(spaceId)
        if (known !== undefined) return known
        const law = yield* spaceRepository.loadCurrentLaw(spaceId)
        laws.set(spaceId, law)
        return law
      })
    const orders = new Map<string, ReadonlyArray<string>>()
    const orderOf = (spaceId: string) =>
      Effect.gen(function* () {
        const known = orders.get(spaceId)
        if (known !== undefined) return known
        const order = yield* spaceComputerOrder(spaceId)
        orders.set(spaceId, order)
        return order
      })
    const successorFor = (input: {
      readonly family: FleetSeatFamily
      readonly spaceId: string
      readonly owner: OwnerPrincipalRef
      readonly order: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const law = yield* lawOf(input.spaceId)
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        return firstAwake({
          preferred: input.order,
          awake,
          me,
          entitled: (computerId) =>
            lawEntitles({
              family: input.family,
              law,
              computerId,
              owner: input.owner,
              at,
            }),
        })
      })
    const handed: Array<{
      readonly successor: string
      readonly seat: HandedSeat
    }> = []
    let kept = 0
    const keptReasons: Array<string> = []
    const stillParking = Clock.currentTimeMillis.pipe(
      Effect.map((now) => now < parkUntil),
    )
    for (const seat of yield* spaceHeadSeatsOf(database)) {
      if (!(yield* stillParking)) {
        kept += 1
        continue
      }
      const current = yield* Effect.result(
        headSeatOf(yield* FleetFactRepository, seat),
      )
      if (
        Result.isFailure(current) ||
        current.success.holderComputer.computerId !== me ||
        current.success.status !== "active"
      )
        continue
      const successor = yield* successorFor({
        family: "folder",
        spaceId: seat.spaceId,
        owner: seat.ownerPrincipal,
        order: yield* orderOf(seat.spaceId),
      }).pipe(Effect.orElseSucceed(() => undefined))
      if (successor === undefined) {
        kept += 1
        continue
      }
      const parked = yield* Effect.result(
        heads.handOff({ ...seat, target: successor }),
      )
      if (Result.isFailure(parked)) {
        kept += 1
        yield* Effect.logInfo(
          "A Space head seat stays on this computer until its lease runs out.",
          { spaceId: seat.spaceId, cause: parked.failure.message },
        )
        continue
      }
      handed.push({
        successor,
        seat: {
          family: "folder",
          spaceId: seat.spaceId,
          objectId: seat.folderId,
          park: parkOf(parked.success),
        },
      })
    }
    const running = yield* liveAttemptTasks
    for (const task of yield* openTasks) {
      if (handed.length >= SEAT_HAND_OVER_MAX_SEATS * awake.length) break
      const current = yield* Effect.result(taskSeatOf(task))
      if (
        Result.isFailure(current) ||
        current.success.seat.holderComputer.computerId !== me ||
        (current.success.seat.status !== "active" &&
          current.success.seat.status !== "birth")
      )
        continue
      if (!(yield* stillParking)) {
        kept += 1
        continue
      }
      const owner = yield* Effect.option(
        spaceRepository.loadSpaceOwner(task.spaceId),
      )
      if (Option.isNone(owner)) continue
      const placement = yield* resolveManagerComputers(task.spaceId).pipe(
        Effect.option,
      )
      const taker = Option.isNone(placement)
        ? undefined
        : managerComputerTaker({ placement: placement.value, away: me, awake })
      const leadLeaves =
        Option.isSome(placement) &&
        placement.value.entries.some(
          (entry) => entry.entry.kind === "lead" && entry.computerId === me,
        )
      const successor =
        taker === undefined && (leadLeaves || Option.isNone(placement))
          ? yield* successorFor({
              family: "task",
              spaceId: task.spaceId,
              owner: owner.value,
              order: [
                ...(Option.isSome(placement) ? placement.value.order : []),
                ...(yield* leadRankOf(owner.value)),
              ],
            }).pipe(Effect.orElseSucceed(() => undefined))
          : taker
      if (successor === undefined) {
        kept += 1
        continue
      }
      const stopped = running.has(task.taskId)
        ? yield* stopForHandOver({
            taskId: task.taskId,
            successor,
            why,
            until: parkUntil,
          })
        : Option.none<string>()
      const parked = yield* Effect.result(
        commands.withTaskLease(
          task.taskId,
          Effect.gen(function* () {
            if ((yield* liveAttemptTasks).has(task.taskId))
              return Option.none<HandedSeat>()
            const decided = yield* taskSeats.park({
              taskId: task.taskId,
              spaceId: task.spaceId,
              ownerPrincipal: owner.value,
              successor,
            })
            const seat: HandedSeat = {
              family: "task",
              spaceId: task.spaceId,
              objectId: task.taskId,
              park: parkOf(decided),
            }
            return Option.some(
              Option.isSome(stopped)
                ? { ...seat, stopped: stopped.value }
                : seat,
            )
          }),
        ),
      )
      if (Result.isFailure(parked) || Option.isNone(parked.success)) {
        kept += 1
        continue
      }
      handed.push({ successor, seat: parked.success.value })
    }
    const answers = yield* askToTake({ pairs, handed, staying: false })
    yield* takersHeard({
      handed,
      taken: answers.reduce((sum, answer) => sum + answer.taken, 0),
      me,
    })
    const report: SeatHandOverReport = {
      handed: handed.length,
      taken: answers.reduce((sum, answer) => sum + answer.taken, 0),
      left: answers.reduce((sum, answer) => sum + answer.left, 0),
      kept,
      computers: [...new Set(handed.map(({ successor }) => successor))],
      reasons: [
        ...keptReasons,
        ...answers.flatMap((answer) => answer.reasons),
      ].slice(0, 8),
    }
    yield* Effect.logInfo(
      `This computer handed ${report.handed} seats to its other computers before ${why}; they took ${report.taken}, and ${report.kept} stay here until their lease runs out.`,
      {
        why,
        computers: report.computers,
        left: report.left,
        elapsedMillis: (yield* Clock.currentTimeMillis) - startedAt,
      },
    )
    return report
  })
}

function takersHeard(input: {
  readonly handed: ReadonlyArray<{ readonly seat: HandedSeat }>
  readonly taken: number
  readonly me: string
}) {
  return Effect.gen(function* () {
    if (input.taken === 0) return
    const database = yield* SqliteGatewayDatabase
    yield* pullSpacesFirst(database, [
      ...new Set(input.handed.map(({ seat }) => seat.spaceId)),
    ])
    const parkedHere = Effect.forEach(input.handed, ({ seat }) =>
      Effect.result(seatOfFamily(seat)).pipe(
        Effect.map(
          (decided) =>
            Result.isSuccess(decided) &&
            decided.success.seat.status === "parked" &&
            decided.success.seat.holderComputer.computerId === input.me,
        ),
      ),
    ).pipe(Effect.map((parked) => parked.filter(Boolean).length))
    const heard = yield* parkedHere.pipe(
      Effect.repeat({
        until: (parked) => parked <= input.handed.length - input.taken,
        schedule: Schedule.spaced(TAKERS_HEARD_EVERY),
      }),
      Effect.timeoutOption(TAKERS_HEARD_WITHIN),
    )
    if (Option.isNone(heard))
      yield* Effect.logInfo(
        "The computers that took this computer's seats were not heard taking them before it went on; if they are gone when it is back, the Tasks it parked for them wait for them.",
        { taken: input.taken },
      )
  })
}

type HandedSeats = {
  readonly fromComputerId: string
  readonly staying: boolean
  readonly seats: ReadonlyArray<HandedSeat>
}

type SeatsTaken = {
  readonly taken: ReadonlyArray<SeatHandOverPeerReply["taken"][number]>
  readonly left: ReadonlyArray<SeatHandOverPeerReply["left"][number]>
  readonly awaited: ReadonlyArray<HandedSeat>
}

const namedSeat = (seat: HandedSeat) => ({
  family: seat.family,
  spaceId: seat.spaceId,
  objectId: seat.objectId,
})

const notArrived = (seat: HandedSeat) => ({
  ...namedSeat(seat),
  reason: "The seat has not reached this computer parked for it.",
})

const stillFetched = (seat: HandedSeat) => ({
  ...namedSeat(seat),
  reason:
    "This computer is still fetching the seat and takes it once it arrives.",
})

const parkArrived = (seat: HandedSeat, fromComputerId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ sequence: max(outerFleetFacts.streamSequence) })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.streamId, seat.park.streamId),
          eq(outerFleetFacts.authorComputerId, fromComputerId),
        ),
      )
      .get()
    return (row?.sequence ?? 0) >= seat.park.sequence
  }).pipe(Effect.orElseSucceed(() => false))

function pullHandedSeats(input: HandedSeats) {
  return Effect.gen(function* () {
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    const bySpace = new Map<string, Array<HandedSeat>>()
    for (const seat of input.seats)
      bySpace.set(seat.spaceId, [...(bySpace.get(seat.spaceId) ?? []), seat])
    yield* Effect.forEach(
      [...bySpace],
      ([spaceId, seats]) =>
        awaitFedRecords({
          spaceId,
          computerId: me,
          recordRefs: [...new Set(seats.map((seat) => seat.objectId))],
          families: ["seat", "folder"],
          heads: seats.map((seat) => ({
            recordFamily: "seat",
            streamId: seat.park.streamId,
            sequence: seat.park.sequence,
            authorComputerId: input.fromComputerId,
          })),
          fromComputerIds: [input.fromComputerId],
        }).pipe(
          Effect.timeoutOption(PULL_TIMEOUT),
          Effect.catchCause((cause) =>
            Effect.logInfo(
              "The seats a computer handed over could not be pulled from it at once.",
              { spaceId, cause: Cause.pretty(cause) },
            ),
          ),
        ),
      { concurrency: 4, discard: true },
    )
  })
}

function takeArrivedSeats(input: HandedSeats) {
  return Effect.gen(function* () {
    const spaceRepository = yield* SpaceRepository
    const heads = yield* FolderHeadSeat
    const taskSeats = yield* TaskSeatHandoff
    const availability = yield* ComputerAvailability
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    const taken: Array<SeatHandOverPeerReply["taken"][number]> = []
    const left: Array<SeatHandOverPeerReply["left"][number]> = []
    const awaited: Array<HandedSeat> = []
    let tookNow = 0
    let tookTask = false
    if (!input.staying && input.seats.length > 0)
      yield* availability.heardHandingOver(input.fromComputerId)
    for (const seat of input.seats) {
      const named = namedSeat(seat)
      const current = yield* Effect.result(seatOfFamily(seat))
      if (Result.isFailure(current)) {
        awaited.push(seat)
        continue
      }
      const held = current.success.seat
      if (held.status === "active" && held.holderComputer.computerId === me) {
        taken.push(named)
        continue
      }
      if (held.status !== "parked" || held.parkedFor?.computerId !== me) {
        if (yield* parkArrived(seat, input.fromComputerId))
          left.push({
            ...named,
            reason: "The seat is no longer parked for this computer.",
          })
        else awaited.push(seat)
        continue
      }
      const owner = yield* Effect.option(
        spaceRepository.loadSpaceOwner(seat.spaceId),
      )
      if (Option.isNone(owner)) {
        left.push({
          ...named,
          reason: "This computer does not hold the Space.",
        })
        continue
      }
      const took = yield* Effect.result(
        seat.family === "task"
          ? taskSeats.take({
              taskId: seat.objectId,
              spaceId: seat.spaceId,
              ownerPrincipal: owner.value,
            })
          : heads.take({
              folderId: seat.objectId,
              spaceId: seat.spaceId,
              ownerPrincipal: owner.value,
            }),
      )
      if (Result.isFailure(took)) {
        left.push({ ...named, reason: took.failure.message.slice(0, 2048) })
        continue
      }
      taken.push(named)
      tookNow += 1
      tookTask = tookTask || seat.family === "task"
      if (seat.family === "task" && seat.stopped !== undefined)
        yield* goOnWithStoppedTurn({
          taskId: seat.objectId,
          attemptId: seat.stopped,
          from: input.fromComputerId,
        })
    }
    if (tookTask) yield* taskSeatsArrived
    if (tookNow > 0 && !input.staying)
      yield* availability.goingAway(input.fromComputerId)
    return { taken, left, awaited } satisfies SeatsTaken
  })
}

const handedSeatsReport = (input: HandedSeats, seats: SeatsTaken) =>
  Effect.logInfo(
    `A computer going away handed this computer ${input.seats.length} seats; it took ${seats.taken.length}.`,
    {
      from: input.fromComputerId,
      left: [...seats.left, ...seats.awaited.map(notArrived)]
        .slice(0, 8)
        .map((seat) => ({
          family: seat.family,
          objectId: seat.objectId,
          reason: seat.reason,
        })),
    },
  )

export function startSeatHandOver() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const hub = yield* openFleetChanges(database)
    const state = yield* SeatHandOver
    const context = yield* Effect.context<
      | Effect.Services<ReturnType<typeof handOverHere>>
      | Effect.Services<ReturnType<typeof pullHandedSeats>>
      | Effect.Services<ReturnType<typeof takeArrivedSeats>>
      | Crypto.Crypto
    >()
    const availability = yield* ComputerAvailability
    const scope = yield* Effect.scope
    const oneTakingAtATime = yield* Semaphore.make(1)
    const awaited = new Map<
      string,
      {
        readonly seat: HandedSeat
        readonly fromComputerId: string
        readonly staying: boolean
        readonly until: number
      }
    >()
    const fetching = new Set<string>()
    const awaitedSeats = yield* Queue.sliding<void>(1)
    const apart = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join))
    const nothingTaken = (handed: HandedSeats, cause: Cause.Cause<unknown>) =>
      Effect.logWarning(
        "This computer could not take the seats handed to it.",
        {
          from: handed.fromComputerId,
          cause: Cause.pretty(cause),
        },
      ).pipe(
        Effect.as<SeatsTaken>({
          taken: [],
          left: handed.seats.map((seat) => ({
            ...namedSeat(seat),
            reason: "This computer could not take the seat now.",
          })),
          awaited: [],
        }),
      )
    const refusedWhileLeaving = new Map<
      string,
      {
        readonly seat: HandedSeat
        readonly fromComputerId: string
        readonly staying: boolean
      }
    >()
    const refuseWhileLeaving = (handed: HandedSeats) =>
      Effect.sync(() => {
        for (const seat of handed.seats)
          refusedWhileLeaving.set(seat.objectId, {
            seat,
            fromComputerId: handed.fromComputerId,
            staying: handed.staying,
          })
        return handed.seats.map((seat) => ({
          ...namedSeat(seat),
          reason: HANDING_OVER_REFUSAL,
          leaving: true as const,
        }))
      })
    const takeRefusedOnceBack = Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => {
        for (const [objectId, entry] of refusedWhileLeaving)
          awaited.set(objectId, {
            ...entry,
            until: now + AWAITED_SEATS_FOR_MILLIS,
          })
        const refused = refusedWhileLeaving.size
        refusedWhileLeaving.clear()
        return refused === 0
          ? Effect.void
          : takeAwaited(true).pipe(
              Effect.andThen(Queue.offer(awaitedSeats, undefined)),
              Effect.catchCause((cause) =>
                Effect.logInfo(
                  "The seats this computer refused while it handed its own over could not be taken at once; it tries again.",
                  { seats: refused, cause: Cause.pretty(cause) },
                ),
              ),
              Effect.forkIn(scope),
              Effect.asVoid,
            )
      }),
    )
    let arrivedWhileHandingOver = 0
    const taking = (handed: HandedSeats) =>
      Semaphore.withPermit(
        oneTakingAtATime,
        Effect.gen(function* () {
          if (yield* state.handingOver)
            return {
              taken: [],
              left: yield* refuseWhileLeaving(handed),
              awaited: [],
            } satisfies SeatsTaken
          const seats = yield* takeArrivedSeats(handed)
          if (seats.taken.length > 0 && (yield* state.handingOver))
            arrivedWhileHandingOver += seats.taken.length
          return seats
        }),
      ).pipe(
        Effect.provide(context),
        Effect.catchCause((cause) => nothingTaken(handed, cause)),
      )
    const keepAwaiting = (handed: HandedSeats, seats: SeatsTaken) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => {
          for (const seat of seats.awaited)
            awaited.set(seat.objectId, {
              seat,
              fromComputerId: handed.fromComputerId,
              staying: handed.staying,
              until: now + AWAITED_SEATS_FOR_MILLIS,
            })
          return seats.awaited.length === 0
            ? Effect.void
            : Queue.offer(awaitedSeats, undefined).pipe(Effect.asVoid)
        }),
      )
    const fetchedThenTaken = (handed: HandedSeats) =>
      pullHandedSeats(handed).pipe(
        Effect.provide(context),
        Effect.andThen(taking(handed)),
        Effect.tap((seats) => handedSeatsReport(handed, seats)),
        Effect.tap((seats) => keepAwaiting(handed, seats)),
        Effect.catchCause((cause) => nothingTaken(handed, cause)),
      )
    const takeAwaited = (fetching: boolean) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const handed = new Map<string, HandedSeats>()
        for (const [objectId, entry] of awaited) {
          if (entry.until <= now) {
            awaited.delete(objectId)
            continue
          }
          const key = `${entry.fromComputerId}:${entry.staying}`
          handed.set(key, {
            fromComputerId: entry.fromComputerId,
            staying: entry.staying,
            seats: [...(handed.get(key)?.seats ?? []), entry.seat],
          })
        }
        for (const each of handed.values()) {
          if (fetching)
            yield* pullHandedSeats(each).pipe(
              Effect.provide(context),
              Effect.catchCause((cause) =>
                Effect.logInfo(
                  "The seats this computer still awaits could not be fetched this time.",
                  { from: each.fromComputerId, cause: Cause.pretty(cause) },
                ),
              ),
            )
          const seats = yield* taking(each)
          const still = new Set(seats.awaited.map((seat) => seat.objectId))
          for (const seat of each.seats)
            if (!still.has(seat.objectId)) awaited.delete(seat.objectId)
          if (seats.taken.length > 0) yield* handedSeatsReport(each, seats)
        }
      })
    const awaitedRound = Effect.gen(function* () {
      let wait = AWAITED_SEATS_FIRST_MILLIS
      while (awaited.size > 0) {
        yield* Effect.sleep(wait)
        wait = Math.min(wait * 2, AWAITED_SEATS_LAST_MILLIS)
        yield* takeAwaited(true)
      }
    })
    yield* Queue.take(awaitedSeats).pipe(
      Effect.andThen(awaitedRound),
      Effect.forever,
      Effect.forkScoped,
    )
    const recordsArrived = yield* Queue.sliding<void>(1)
    yield* Stream.fromPubSub(hub).pipe(
      Stream.filter(
        (change) => awaited.size > 0 && RECORDS_ARRIVED.includes(change),
      ),
      Stream.runForEach(() => Queue.offer(recordsArrived, undefined)),
      Effect.interruptible,
      Effect.forkScoped,
    )
    yield* Queue.take(recordsArrived).pipe(
      Effect.andThen(Effect.sleep(RECORDS_ARRIVED_SETTLE)),
      Effect.andThen(takeAwaited(false)),
      Effect.forever,
      Effect.forkScoped,
    )
    const woke = (why: string) =>
      availability.woke.pipe(
        Effect.andThen(state.back),
        Effect.andThen(takeRefusedOnceBack),
        Effect.andThen(recheckPluginSetup(null)),
        Effect.andThen(Effect.logInfo("This computer is back.", { why })),
        Effect.andThen(noticeComputerBack),
        Effect.andThen(announceFleetChange(database, "presence")),
        Effect.andThen(announceFleetChange(database, "reachability")),
      )
    const handOverOnce = (why: string) =>
      handOverHere(why).pipe(
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "This computer could not hand its seats over; each waits for its lease.",
            { why, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(NOTHING_HANDED)),
        ),
      )
    yield* state.serve({
      handOver: (why) =>
        Effect.gen(function* () {
          arrivedWhileHandingOver = 0
          const first = yield* handOverOnce(why)
          yield* Semaphore.withPermit(oneTakingAtATime, Effect.void)
          if (arrivedWhileHandingOver === 0) return first
          const again = yield* handOverOnce(why)
          return {
            handed: first.handed + again.handed,
            taken: first.taken + again.taken,
            left: first.left + again.left,
            kept: again.kept,
            computers: [...new Set([...first.computers, ...again.computers])],
            reasons: [...first.reasons, ...again.reasons].slice(0, 8),
          } satisfies SeatHandOverReport
        }),
      received: (input) =>
        Effect.gen(function* () {
          const handed: HandedSeats = {
            fromComputerId: input.fromComputerId,
            staying: input.request.staying === true,
            seats: input.request.seats,
          }
          if (yield* state.handingOver)
            return { taken: [], left: yield* refuseWhileLeaving(handed) }
          const arrived = yield* apart(taking(handed))
          if (arrived.awaited.length === 0) {
            yield* handedSeatsReport(handed, arrived)
            return { taken: [...arrived.taken], left: [...arrived.left] }
          }
          const unfetched = arrived.awaited.filter(
            (seat) =>
              !awaited.has(seat.objectId) && !fetching.has(seat.objectId),
          )
          const alreadyFetched = arrived.awaited
            .filter((seat) => !unfetched.includes(seat))
            .map(stillFetched)
          if (unfetched.length === 0)
            return {
              taken: [...arrived.taken],
              left: [...arrived.left, ...alreadyFetched],
            }
          for (const seat of unfetched) fetching.add(seat.objectId)
          const fetched = yield* fetchedThenTaken({
            ...handed,
            seats: unfetched,
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                for (const seat of unfetched) fetching.delete(seat.objectId)
              }),
            ),
            Effect.forkIn(scope),
            Effect.flatMap(Fiber.join),
            Effect.timeoutOption(ANSWER_WITHIN),
          )
          return Option.match(fetched, {
            onNone: () => ({
              taken: [...arrived.taken],
              left: [
                ...arrived.left,
                ...alreadyFetched,
                ...unfetched.map(stillFetched),
              ],
            }),
            onSome: (seats) => ({
              taken: [...arrived.taken, ...seats.taken],
              left: [
                ...arrived.left,
                ...alreadyFetched,
                ...seats.left,
                ...seats.awaited.map(notArrived),
              ],
            }),
          }) satisfies SeatHandOverPeerReply
        }),
      takeBack: woke,
    })
    const stayedUp = takeRefusedOnceBack.pipe(
      Effect.andThen(
        Effect.logInfo(
          "This computer handed its seats over but did not go away, so it takes seats and away computers' Tasks again.",
        ),
      ),
      Effect.andThen(announceFleetChange(database, "presence")),
      Effect.andThen(announceFleetChange(database, "reachability")),
    )
    let tickedAt = yield* Clock.currentTimeMillis
    yield* Effect.sleep(WAKE_TICK).pipe(
      Effect.andThen(Clock.currentTimeMillis),
      Effect.flatMap((now) => {
        const gap = now - tickedAt
        tickedAt = now
        return gap > WOKE_AFTER_GAP_MILLIS
          ? woke(`no time passed here for ${Math.round(gap / 1_000)} s`)
          : Effect.void
      }),
      Effect.andThen(state.stayedPastHandingOver),
      Effect.flatMap((stayed) => (stayed ? stayedUp : Effect.void)),
      Effect.andThen(availability.ticked),
      Effect.forever,
      Effect.forkScoped,
    )
  })
}
