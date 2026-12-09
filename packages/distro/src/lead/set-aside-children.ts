import { personRef } from "@outer/gate/contracts/context-identity"
import { TASK_VERB_COMMAND_SCHEMA_VERSION } from "@outer/gate/contracts/task-commands"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, inArray, isNotNull, or } from "drizzle-orm"
import { Cause, Data, Effect, Option, PubSub, Schedule, Stream } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LeadConnections } from "#outer/lead/lead-connections"
import { rootGraphSettledHere } from "#outer/lead/lead-level"
import { TaskHolders } from "#outer/lead/task-holders"
import {
  childInTree,
  graphAdmissionsForgotten,
  namedByRootGraph,
} from "#outer/roots/graph-revision-row"
import { relayTaskCommand } from "#outer/roots/task-command-relay"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { TaskQueryService } from "#outer/task/queries/service"

const SET_ASIDE_CHILD_ENDED =
  "Made by work on its parent that was set aside when another computer took the parent over; the computer holding its root decides again what to make."
const BEHIND_TRIES = 30
const BEHIND_WAIT = "2 seconds"

const endKey = (taskId: string) => `set-aside-child-ended:${taskId}`

class RootGraphNotTaken extends Data.TaggedError("RootGraphNotTaken")<{
  readonly rootId: string
}> {}

const endIfUnnamed = (
  taskId: string,
  seen: { readonly named: Set<string>; readonly ended: Set<string> },
) =>
  Effect.gen(function* () {
    if (seen.named.has(taskId) || seen.ended.has(taskId)) return "known"
    const database = yield* SqliteGatewayDatabase
    const child = yield* childInTree(database, taskId)
    if (child === undefined) return "not_held"
    const holders = yield* TaskHolders
    const keeper = holders.holdsHere(child.rootId)
      ? child.rootId
      : holders.holdsHere(taskId)
        ? taskId
        : undefined
    if (keeper === undefined) return "not_held"
    if (yield* namedByRootGraph(database, child)) {
      seen.named.add(taskId)
      return "named"
    }
    const settled = yield* rootGraphSettledHere(keeper)
    if (settled === "not_held") return settled
    if (settled === "behind")
      return yield* new RootGraphNotTaken({ rootId: child.rootId })
    const task = yield* (yield* TaskQueryService).getTask(taskId)
    if (Option.isNone(task) || task.value.settlement?.lifecycle === "terminal")
      return "closed"
    const spaceId = task.value.spaceRef.spaceId
    const route =
      keeper === taskId
        ? { kind: "local" as const }
        : yield* taskSeatRoute({ taskId, spaceId })
    if (route.kind === "local")
      yield* (yield* AttemptSchedulerService).cancelTask({
        taskId,
        reason: SET_ASIDE_CHILD_ENDED,
        commandKey: endKey(taskId),
      })
    else
      yield* relayTaskCommand({
        person: personRef(task.value.identity.personId),
        rootId: child.rootId,
        taskId,
        spaceId,
        sentBy: "runtime",
        command: {
          schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
          commandId: endKey(taskId),
          taskId,
          kind: "task.cancel",
          reason: SET_ASIDE_CHILD_ENDED,
        },
        holderComputerId: route.computer.computerId,
      })
    seen.ended.add(taskId)
    yield* Effect.logInfo(
      keeper === taskId
        ? "This computer holds a child its root's graph does not name and ended it: work on its parent that was set aside made it."
        : "This computer holds the root and ended a child its root's graph does not name: work on its parent that was set aside made it.",
      {
        code: "set_aside_child_ended",
        taskId,
        parentTaskId: child.parentTaskId,
        rootId: child.rootId,
        heldOn: route.kind === "local" ? "here" : route.computer.computerId,
        endedBy: keeper === taskId ? "child_holder" : "root_holder",
      },
    )
    return "ended"
  })

const childrenOfHeldRoots = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const held = (yield* (yield* TaskHolders).heldClaims).map(
    (claim) => claim.taskId,
  )
  if (held.length === 0) return []
  return (yield* database.db
    .select({ taskId: taskRows.taskId, rootId: taskRows.rootId })
    .from(taskRows)
    .where(
      and(
        or(inArray(taskRows.rootId, held), inArray(taskRows.taskId, held)),
        isNotNull(taskRows.parentId),
      ),
    )
    .all()).flatMap((row) => (row.taskId === row.rootId ? [] : [row.taskId]))
})

export const startSetAsideChildUpkeep = Effect.gen(function* () {
  const connections = yield* LeadConnections
  const levelled = yield* connections.levelled
  const forgotten = yield* PubSub.subscribe(
    yield* graphAdmissionsForgotten(yield* SqliteGatewayDatabase),
  )
  const committed = yield* Effect.serviceOption(OuterTaskRepository)
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof endIfUnnamed>>
    | Effect.Services<typeof childrenOfHeldRoots>
  >()
  const seen = { named: new Set<string>(), ended: new Set<string>() }
  const waiting = new Set<string>()
  const logFailure = (taskId: string) => (cause: Cause.Cause<unknown>) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.failCause(cause)
      : Effect.logWarning(
          "A child its root's graph does not name could not be ended from here; the next change to it or this computer's next return to its lead tries again.",
          { taskId, cause: Cause.pretty(cause) },
        )
  const check = (taskId: string) =>
    endIfUnnamed(taskId, seen).pipe(
      Effect.catchTag("RootGraphNotTaken", () =>
        waiting.has(taskId)
          ? Effect.void
          : Effect.sync(() => waiting.add(taskId)).pipe(
              Effect.andThen(
                endIfUnnamed(taskId, seen).pipe(
                  Effect.delay(BEHIND_WAIT),
                  Effect.retry({
                    while: (error) => error instanceof RootGraphNotTaken,
                    schedule: Schedule.spaced(BEHIND_WAIT),
                    times: BEHIND_TRIES,
                  }),
                  Effect.catchCause(logFailure(taskId)),
                  Effect.ensuring(Effect.sync(() => waiting.delete(taskId))),
                  Effect.forkDetach,
                ),
              ),
              Effect.asVoid,
            ),
      ),
      Effect.asVoid,
      Effect.catchCause(logFailure(taskId)),
      Effect.provideContext(context),
    )
  if (Option.isSome(committed))
    yield* committed.value.committed.pipe(
      Stream.runForEach(check),
      Effect.forkScoped,
    )
  yield* PubSub.take(forgotten).pipe(
    Effect.flatMap((taskId) =>
      Effect.sync(() => seen.named.delete(taskId)).pipe(
        Effect.andThen(check(taskId)),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* PubSub.take(levelled).pipe(
    Effect.flatMap(() =>
      Effect.sync(() => seen.named.clear()).pipe(
        Effect.andThen(childrenOfHeldRoots),
        Effect.flatMap((children) =>
          Effect.forEach(children, check, { discard: true }),
        ),
        Effect.catchCause(logFailure("")),
        Effect.provideContext(context),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
})
