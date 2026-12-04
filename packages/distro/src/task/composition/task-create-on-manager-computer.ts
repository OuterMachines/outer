import { personRef } from "@outer/gate/contracts/context-identity"
import {
  TASK_CREATE_PEER_PATH,
  TASK_CREATE_PEER_SCHEMA_VERSION,
  type TaskCreate,
  type TaskCreatePeerReply,
  TaskCreatePeerRequestSchema,
} from "@outer/gate/contracts/task-graph"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Data, Duration, Effect, Option, Schema } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { askComputer } from "#outer/fleet/computer-peer-request"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  type ManagerComputerTarget,
  managerComputerTarget,
  resolveManagerComputers,
} from "#outer/fleet/manager-computers"
import { peerHeard } from "#outer/fleet/peer-protocol"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { TaskQueryService } from "#outer/task/queries/service"

const CREATE_ANSWERED_WITHIN = Duration.seconds(60)
const CREATED_ARRIVES_WITHIN_MILLIS = 15_000
const CREATED_ARRIVES_STEP = "100 millis"

export class TaskCreateOnManagerComputerRefused extends Data.TaggedError(
  "TaskCreateOnManagerComputerRefused",
)<{
  readonly code: string
  readonly message: string
}> {}

type Created = Extract<TaskCreatePeerReply, { kind: "created" }>["created"]

const newTaskTarget = (spaceId: string) =>
  Effect.gen(function* () {
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const facts = yield* Effect.serviceOption(FleetFactRepository)
    if (
      Option.isNone(availability) ||
      Option.isNone(local) ||
      Option.isNone(pairings) ||
      Option.isNone(facts)
    )
      return Option.none<ManagerComputerTarget>()
    const placed = yield* resolveManagerComputers(spaceId).pipe(
      Effect.flatMap((placement) =>
        managerComputerTarget(placement, { fresh: true }),
      ),
      Effect.provideService(ComputerAvailability, availability.value),
      Effect.provideService(LocalComputerIdentity, local.value),
      Effect.provideService(OuterComputerPairingRepository, pairings.value),
      Effect.provideService(FleetFactRepository, facts.value),
    )
    return Option.some(placed.target)
  }).pipe(Effect.orElseSucceed(() => Option.none<ManagerComputerTarget>()))

export function managerComputerForNewTasks(spaceId: string) {
  return Effect.gen(function* () {
    const target = yield* newTaskTarget(spaceId)
    if (Option.isNone(target) || target.value.kind !== "move")
      return Option.none<string>()
    return peerHeard(yield* SqliteGatewayDatabase, target.value.computerId)
      ? Option.some(target.value.computerId)
      : Option.none<string>()
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))
}

export const newTasksThinkHere = (spaceId: string) =>
  newTaskTarget(spaceId).pipe(
    Effect.map(
      (target) => Option.isSome(target) && target.value.kind === "here",
    ),
  )

const arrivedHere = (created: Created) =>
  tasksArriveHere(created.map((entry) => entry.taskId))

export const tasksArriveHere = (taskIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const until =
      (yield* Clock.currentTimeMillis) + CREATED_ARRIVES_WITHIN_MILLIS
    for (const taskId of taskIds) {
      while (
        Option.isNone(
          yield* queries
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none())),
        ) &&
        (yield* Clock.currentTimeMillis) < until
      )
        yield* Effect.sleep(CREATED_ARRIVES_STEP)
    }
  })

export function createOnManagerComputer(input: {
  readonly personId: string
  readonly computerId: string
  readonly call: TaskCreate
  readonly sentByPerson: boolean
  readonly requestedAt: string
}) {
  return Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    const computer = yield* pairedComputerName(pairings, input.computerId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(TaskCreatePeerRequestSchema)({
        schemaVersion: TASK_CREATE_PEER_SCHEMA_VERSION,
        call: input.call,
        sentByPerson: input.sentByPerson,
        requestedAt: input.requestedAt,
      }),
    )
    const reply = yield* askComputer({
      person: personRef(input.personId),
      computerId: input.computerId,
      computerName: computer,
      path: TASK_CREATE_PEER_PATH,
      body,
      request: "task-create.request",
      reply: "task-create.reply",
      timeout: CREATE_ANSWERED_WITHIN,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new TaskCreateOnManagerComputerRefused({
            code: "unavailable",
            message:
              cause.fieldsUnknown === true
                ? cause.message
                : cause.callUnknown === true
                  ? `${computer}, the computer this Space's Tasks think on, runs an Outer that cannot create a Task for another computer, so nothing was created: ${cause.message}`
                  : cause.unreached === true
                    ? `${computer}, the computer this Space's Tasks think on, could not be reached, so nothing was created: ${cause.message} Send it again once ${computer} is back.`
                    : `${computer}, the computer this Space's Tasks think on, did not say whether it created the Task: ${cause.message} Send it again with the same key; it is created once.`,
          }),
      ),
    )
    if (reply.kind === "refused")
      return yield* new TaskCreateOnManagerComputerRefused({
        code: reply.code,
        message: reply.message,
      })
    yield* arrivedHere(reply.created)
    return reply.created
  })
}
