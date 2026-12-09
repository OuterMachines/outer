import { personRef } from "@outer/gate/contracts/context-identity"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { Data, Effect, Option, Schema } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canAdministerSpace } from "#outer/spaces/space-administration"
import { accountEnded } from "#outer/users/account-end"
import { taskAdmissionAuthor } from "#outer/task/persistence/task-admission-author"
import { declaredRootOf } from "#outer/spaces/declared-root"
import { spacesStoodIn } from "#outer/spaces/space-standing"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { subtreeOf } from "#outer/roots/root-space"
import { and, eq, notInArray } from "drizzle-orm"

export class TaskControlAuthorityError extends Data.TaggedError(
  "TaskControlAuthorityError",
)<{
  readonly taskId: string
  readonly message: string
}> {}

export const TaskControlAuthorRecordSchema = Schema.Struct({
  taskId: Schema.String,
  identity: Schema.Struct({ personId: Schema.String }),
  origin: Schema.Struct({
    kind: Schema.String,
    personId: Schema.optional(Schema.String),
  }),
})

export type TaskControlAuthorRecord = {
  readonly taskId: string
  readonly identity: { readonly personId: string }
  readonly origin: {
    readonly kind: string
    readonly personId?: string | undefined
  }
}

function taskControlNotAuthorMessage(taskId: string) {
  return `Task ${taskId} serves another person's request; only the person whose request it serves may steer, cancel or interrupt it, and a Space's owner has no such authority over another member's Tasks.`
}

function refusedControl(taskId: string) {
  return Effect.fail(
    new TaskControlAuthorityError({
      taskId,
      message: taskControlNotAuthorMessage(taskId),
    }),
  )
}

export type TaskControlOperation = "cancel" | "steer"

export function taskControlOperationForVerb(
  verb: string | undefined,
): TaskControlOperation {
  return verb === "cancel" || verb === "interrupt" ? "cancel" : "steer"
}

function spaceAuthoredTaskControlMessage(taskId: string) {
  return `Task ${taskId} is authored by its Space; only the Space's owner, a current admin of the collective that owns it, or, below the Space's root Task, the person it acts for, may steer, stop or cancel it.`
}

function spaceAuthoredTaskControl(input: {
  readonly taskId: string
  readonly personId: string
  readonly caller: OwnerPrincipalRef & { readonly kind: "context_identity" }
}) {
  return Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({ rootId: taskRows.rootId })
      .from(taskRows)
      .where(eq(taskRows.taskId, input.taskId))
      .get()
    if (row === undefined) return Option.none<boolean>()
    const declared = yield* declaredRootOf(row.rootId)
    if (Option.isNone(declared)) return Option.none<boolean>()
    if (
      row.rootId !== input.taskId &&
      input.personId === input.caller.contextIdentityId &&
      (yield* spacesStoodIn(
        yield* SqliteGatewayDatabase,
        input.caller.contextIdentityId,
      )).has(declared.value.spaceId)
    )
      return Option.some(true)
    return Option.some(
      yield* canAdministerSpace({
        spaceId: declared.value.spaceId,
        actor: input.caller,
      }),
    )
  })
}

function taskControlUnboundAuthorMessage(taskId: string) {
  return `Task ${taskId} was authored by a person whose account has ended; only the owner of its Space may cancel or interrupt it, and nobody may steer it or add Tasks to it.`
}

export function taskAuthorPerson(
  task: Pick<TaskControlAuthorRecord, "taskId" | "identity">,
) {
  return Effect.gen(function* () {
    const admitted = yield* taskAdmissionAuthor(
      yield* SqliteGatewayDatabase,
      task.taskId,
    )
    return Option.some(admitted ?? personRef(task.identity.personId))
  })
}

function unresolved(taskId: string) {
  return (cause: { readonly message: string }) =>
    new TaskControlAuthorityError({
      taskId,
      message: `The recorded author of Task ${taskId} could not be resolved: ${cause.message}`,
    })
}

export function requireTaskControlAuthorPrincipal(input: {
  readonly task: TaskControlAuthorRecord
  readonly caller: OwnerPrincipalRef
  readonly operation: TaskControlOperation
  readonly tenancyOwner: OwnerPrincipalRef | null
}) {
  return Effect.gen(function* () {
    if (input.caller.kind === "collective")
      return yield* Effect.fail(
        new TaskControlAuthorityError({
          taskId: input.task.taskId,
          message: `A collective never controls Task ${input.task.taskId} by itself; a person acts for it.`,
        }),
      )
    const spaceAuthored = yield* spaceAuthoredTaskControl({
      taskId: input.task.taskId,
      personId: input.task.identity.personId,
      caller: input.caller,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new TaskControlAuthorityError({
            taskId: input.task.taskId,
            message: `Whether Task ${input.task.taskId} is authored by its Space could not be read: ${String(cause)}`,
          }),
      ),
    )
    if (Option.isSome(spaceAuthored))
      return spaceAuthored.value
        ? undefined
        : yield* Effect.fail(
            new TaskControlAuthorityError({
              taskId: input.task.taskId,
              message: spaceAuthoredTaskControlMessage(input.task.taskId),
            }),
          )
    const originAuthor =
      input.task.origin.kind === "user" ? input.task.origin.personId : undefined
    if (
      originAuthor !== undefined &&
      originAuthor !== input.task.identity.personId
    )
      return yield* refusedControl(input.task.taskId)
    const database = yield* SqliteGatewayDatabase
    const author = Option.getOrNull(
      yield* taskAuthorPerson(input.task).pipe(
        Effect.mapError(unresolved(input.task.taskId)),
      ),
    )
    if (author === null) return yield* refusedControl(input.task.taskId)
    if (author.contextIdentityId === input.caller.contextIdentityId)
      return yield* Effect.void
    const ended = yield* accountEnded(database, author).pipe(
      Effect.mapError(unresolved(input.task.taskId)),
    )
    if (!ended) return yield* refusedControl(input.task.taskId)
    if (
      input.operation !== "cancel" ||
      input.tenancyOwner === null ||
      !ownerPrincipalRefsEqual(input.tenancyOwner, input.caller)
    )
      return yield* Effect.fail(
        new TaskControlAuthorityError({
          taskId: input.task.taskId,
          message: taskControlUnboundAuthorMessage(input.task.taskId),
        }),
      )
    return yield* Effect.void
  })
}

export function requireTaskTreeControlAuthorPrincipal(input: {
  readonly taskId: string
  readonly caller: OwnerPrincipalRef
  readonly operation: TaskControlOperation
  readonly tenancyOwner: OwnerPrincipalRef | null
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const unread = (cause: { readonly message: string }) =>
      new TaskControlAuthorityError({
        taskId: input.taskId,
        message: `The Tasks under Task ${input.taskId} could not be read: ${cause.message}`,
      })
    const target = yield* database.db
      .select({ rootId: taskRows.rootId })
      .from(taskRows)
      .where(eq(taskRows.taskId, input.taskId))
      .get()
      .pipe(Effect.mapError(unread))
    if (target === undefined) return yield* Effect.void
    const open = yield* database.db
      .select()
      .from(taskRows)
      .where(
        and(
          eq(taskRows.rootId, target.rootId),
          notInArray(taskRows.status, ["succeeded", "failed", "canceled"]),
        ),
      )
      .all()
      .pipe(Effect.mapError(unread))
    const tree = yield* database.db
      .select({ taskId: taskRows.taskId, parentId: taskRows.parentId })
      .from(taskRows)
      .where(eq(taskRows.rootId, target.rootId))
      .all()
      .pipe(Effect.mapError(unread))
    const below = subtreeOf(tree, {
      rootId: target.rootId,
      taskId: input.taskId,
    })
    for (const row of open) {
      if (row.taskId === input.taskId || !below.has(row.taskId)) continue
      const descendant = yield* storedTaskOfRow(database, row).pipe(
        Effect.mapError(unread),
      )
      yield* requireTaskControlAuthorPrincipal({
        task: descendant,
        caller: input.caller,
        operation: input.operation,
        tenancyOwner: input.tenancyOwner,
      }).pipe(
        Effect.mapError(
          (refused) =>
            new TaskControlAuthorityError({
              taskId: input.taskId,
              message: `Task ${row.taskId} is under Task ${input.taskId} and would end with it. ${refused.message}`,
            }),
        ),
      )
    }
    return yield* Effect.void
  })
}

export function viewerAuthorsTask(input: {
  readonly task: TaskControlAuthorRecord
  readonly viewer: OwnerPrincipalRef
}) {
  return requireTaskControlAuthorPrincipal({
    task: input.task,
    caller: input.viewer,
    operation: "steer",
    tenancyOwner: null,
  }).pipe(
    Effect.as(true),
    Effect.catchTag("TaskControlAuthorityError", () => Effect.succeed(false)),
  )
}
