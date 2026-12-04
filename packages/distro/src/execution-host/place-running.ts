import type {
  SpacePlaceInstance,
  SpacePlaceRunning,
  SpacePlaceRunningPeerReply,
  SpacePlaceRunningPeerRequest,
} from "@outer/gate/contracts/computer-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull } from "drizzle-orm"
import { Effect, Option, type Types } from "effect"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { TaskPlaceRuntime } from "#outer/place/runtime"
import { taskOfPlaceSlot } from "#outer/place/place-slot"
import { askSpacePlaceRunning } from "#outer/fleet/computer-status"
import { personReadsSpaces } from "#outer/journal/read"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { TaskPlaces } from "#outer/execution-host/task-places"

const gone = new Set(["closing", "closed", "failed"])
const starting = new Set(["queued", "allocating"])

const isoOf = (millis: number) => new Date(millis).toISOString()

const slotRank = (entry: {
  readonly attemptId: string | null
  readonly state: string
  readonly used: boolean
}) =>
  entry.attemptId !== null
    ? 3
    : starting.has(entry.state)
      ? 2
      : entry.used
        ? 1
        : 0

function placeRunningHere(input: {
  readonly spaceId: string
  readonly placeId: string
  readonly computer: { readonly computerId: string; readonly name: string }
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    const live = yield* database.db
      .select({
        taskId: executionAttempts.taskId,
        startedAt: executionAttempts.startedAt,
        spaceId: taskRows.spaceId,
        title: taskRows.title,
      })
      .from(executionAttempts)
      .innerJoin(taskRows, eq(taskRows.taskId, executionAttempts.taskId))
      .where(
        and(
          isNull(executionAttempts.outcome),
          eq(executionAttempts.placeId, input.placeId),
          eq(executionAttempts.computerId, here),
        ),
      )
    const runtime = yield* Effect.serviceOption(TaskPlaceRuntime)
    const slots = Option.isNone(runtime)
      ? []
      : (yield* runtime.value.snapshot).flatMap((host) =>
          host.places
            .map((entry) => ({
              ...entry,
              taskId: taskOfPlaceSlot(entry.taskId)?.taskId ?? entry.taskId,
            }))
            .filter(
              (entry) =>
                entry.placeId === input.placeId &&
                !gone.has(entry.state) &&
                !live.some((attempt) => attempt.taskId === entry.taskId),
            ),
        )
    const shownOfTask = new Map<string, (typeof slots)[number]>()
    for (const entry of slots) {
      const shown = shownOfTask.get(entry.taskId)
      shownOfTask.set(
        entry.taskId,
        shown === undefined
          ? entry
          : {
              ...(slotRank(entry) > slotRank(shown) ? entry : shown),
              startedAt: Math.min(entry.startedAt, shown.startedAt),
            },
      )
    }
    const kept = [...shownOfTask.values()]
    const spaces = new Map(
      yield* Effect.forEach(
        [...new Set(kept.map((entry) => entry.taskId))],
        (taskId) =>
          database.db
            .select({ spaceId: taskRows.spaceId, title: taskRows.title })
            .from(taskRows)
            .where(eq(taskRows.taskId, taskId))
            .limit(1)
            .pipe(Effect.map((rows) => [taskId, rows[0]] as const)),
      ),
    )
    const instances: Array<SpacePlaceInstance> = []
    let elsewhere = 0
    for (const attempt of live) {
      if (attempt.spaceId !== input.spaceId) {
        elsewhere += 1
        continue
      }
      const instance: Types.Mutable<SpacePlaceInstance> = {
        taskId: attempt.taskId,
        state: "in_use",
        since: attempt.startedAt,
      }
      if (attempt.title !== null && attempt.title.trim() !== "")
        instance.title = attempt.title
      instances.push(instance)
    }
    for (const entry of kept) {
      const task = spaces.get(entry.taskId)
      if (task?.spaceId !== input.spaceId) {
        elsewhere += 1
        continue
      }
      const instance: Types.Mutable<SpacePlaceInstance> = {
        taskId: entry.taskId,
        state:
          entry.attemptId !== null
            ? "in_use"
            : starting.has(entry.state)
              ? "starting"
              : entry.used
                ? "waiting"
                : "prewarmed",
        since: isoOf(entry.startedAt),
      }
      if (task.title !== null && task.title.trim() !== "")
        instance.title = task.title
      if (entry.expiresAt !== null && instance.state !== "in_use")
        instance.stopsAt = isoOf(entry.expiresAt)
      instances.push(instance)
    }
    const places = yield* Effect.serviceOption(TaskPlaces)
    const vms = Option.isNone(places)
      ? []
      : yield* places.value.spaceVms({
          spaceId: input.spaceId,
          placeId: input.placeId,
        })
    return {
      placeId: input.placeId,
      computer: input.computer,
      instances,
      ...(vms.length === 0 ? {} : { vms }),
      elsewhere,
    } satisfies SpacePlaceRunning
  })
}

export function answerSpacePlaceRunning(input: {
  readonly askingPersonId: string
  readonly request: SpacePlaceRunningPeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer shows only its own person's places.",
      } satisfies SpacePlaceRunningPeerReply
    if (
      !(yield* personReadsSpaces(yield* SqliteGatewayDatabase, {
        contextIdentityId: input.askingPersonId,
        spaceIds: [input.request.spaceId],
      }))
    )
      return {
        kind: "refused",
        message: "This computer does not hold that Space for you.",
      } satisfies SpacePlaceRunningPeerReply
    const computer = yield* (yield* LocalComputerIdentity).current()
    return yield* placeRunningHere({
      spaceId: input.request.spaceId,
      placeId: input.request.placeId,
      computer: { computerId: computer.computerId, name: computer.computerId },
    }).pipe(
      Effect.map(
        (running): SpacePlaceRunningPeerReply => ({
          kind: "running",
          running,
        }),
      ),
      Effect.catch(() =>
        Effect.succeed<SpacePlaceRunningPeerReply>({
          kind: "refused",
          message: "This computer could not read what runs there now.",
        }),
      ),
    )
  })
}

export function spacePlaceRunning(input: {
  readonly personId: string
  readonly spaceId: string
  readonly placeId: string
  readonly computer: { readonly computerId: string; readonly name: string }
}) {
  return Effect.gen(function* () {
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (input.computer.computerId === here)
      return yield* placeRunningHere(input)
    const reply = yield* askSpacePlaceRunning({
      personId: input.personId,
      computerId: input.computer.computerId,
      name: input.computer.name,
      spaceId: input.spaceId,
      placeId: input.placeId,
    })
    return reply.kind === "running"
      ? { ...reply.running, computer: input.computer }
      : ({
          placeId: input.placeId,
          computer: input.computer,
          instances: [],
          elsewhere: 0,
          unreadable: reply.message,
        } satisfies SpacePlaceRunning)
  })
}
