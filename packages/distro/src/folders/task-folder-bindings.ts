import {
  TaskFolderBindingSetSchema,
  type SpaceFolderError,
} from "@outer/gate/contracts/space-folders"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNull, like } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  outerFolderWriterLeases,
  outerTaskFolderBindings,
} from "#outer/database/space-folder-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { retireCopies } from "#outer/folders/copy-on-edit/copies"
import { folderUses } from "#outer/folders/copy-on-edit/schema"
import { taskRowsChanged } from "#outer/task/persistence/task-row-generations"

const decodeTaskFolderBindingSetJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskFolderBindingSetSchema),
)

export function bindingsLeaving<
  T extends {
    readonly revision: number
    readonly bindings: ReadonlyArray<{
      readonly kind: string
      readonly status: string
      readonly folderId: string
    }>
    readonly primaryFolderId: string | null
  },
>(
  current: T,
  leaves: (binding: T["bindings"][number]) => boolean,
  status: "released" | "revoked",
  includeReleased = false,
): T {
  const bindings = current.bindings.map((binding) =>
    (binding.status === "active" ||
      (includeReleased && binding.status === "released")) &&
    binding.status !== status &&
    leaves(binding)
      ? { ...binding, status }
      : binding,
  )
  const primaryActive = bindings.some(
    (binding) =>
      binding.status === "active" &&
      binding.folderId === current.primaryFolderId,
  )
  return {
    ...current,
    revision: current.revision + 1,
    bindings,
    primaryFolderId: primaryActive
      ? current.primaryFolderId
      : (bindings.find(
          (binding) =>
            binding.kind === "workspace" && binding.status === "active",
        )?.folderId ?? null),
  }
}

type TaskBindingFilterSubject = {
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
}

type WithdrawFolders = (
  taskIds: ReadonlyArray<string>,
) => Effect.Effect<void, SpaceFolderError>

const withdrawals = new WeakMap<object, WithdrawFolders>()

export function handleFolderWithdrawals(
  database: SqliteGatewayDatabaseService,
  withdraw: WithdrawFolders,
) {
  return Effect.acquireRelease(
    Effect.sync(() => withdrawals.set(database.db, withdraw)),
    () =>
      Effect.sync(() => {
        if (withdrawals.get(database.db) === withdraw)
          withdrawals.delete(database.db)
      }),
  ).pipe(Effect.asVoid)
}

export function retractTaskFolderBindings(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly folderId?: string
    readonly spaceId?: string
    readonly taskId?: string
    readonly taskFilter?: (task: TaskBindingFilterSubject) => boolean
    readonly status: "revoked" | "released"
    readonly includeReleasedRows?: boolean
    readonly retireEditCopies?: boolean
    readonly at: string
  },
) {
  return Effect.gen(function* () {
    const db = database.db
    const filtered =
      input.spaceId !== undefined || input.taskFilter !== undefined
    const includeReleased = input.includeReleasedRows === true
    const statuses: ReadonlyArray<"active" | "released"> = includeReleased
      ? ["active", "released"]
      : ["active"]
    const matchesStatus = (status: string) =>
      status !== input.status &&
      (status === "active" || (includeReleased && status === "released"))

    if (input.taskId !== undefined && input.folderId === undefined) {
      yield* db
        .update(outerFolderWriterLeases)
        .set({ status: input.status, releasedAt: input.at })
        .where(
          and(
            eq(outerFolderWriterLeases.taskId, input.taskId),
            eq(outerFolderWriterLeases.status, "active"),
          ),
        )
        .run()
      const updatedRows = yield* db
        .update(outerTaskFolderBindings)
        .set({ status: input.status, releasedAt: input.at })
        .where(
          and(
            eq(outerTaskFolderBindings.taskId, input.taskId),
            inArray(outerTaskFolderBindings.status, [...statuses]),
          ),
        )
        .returning({ taskId: outerTaskFolderBindings.taskId })
        .all()
      const taskRow = yield* db
        .select({
          taskId: taskRows.taskId,
          folderBindingsJson: taskRows.folderBindingsJson,
        })
        .from(taskRows)
        .where(eq(taskRows.taskId, input.taskId))
        .get()
      const reboundTaskIds: Array<string> = []
      if (taskRow !== undefined) {
        const current = decodeTaskFolderBindingSetJson(
          taskRow.folderBindingsJson,
        )
        if (
          Option.isSome(current) &&
          current.value.bindings.some((binding) =>
            matchesStatus(binding.status),
          )
        ) {
          const next = bindingsLeaving(
            current.value,
            () => true,
            input.status,
            includeReleased,
          )
          yield* db
            .update(taskRows)
            .set({
              folderBindingsJson: JSON.stringify(next),
              updatedAt: input.at,
            })
            .where(eq(taskRows.taskId, taskRow.taskId))
            .run()
          reboundTaskIds.push(taskRow.taskId)
        }
      }
      if (reboundTaskIds.length > 0)
        yield* taskRowsChanged(database, reboundTaskIds)
      let discardedCopyTaskIds: Array<string> = []
      if (input.retireEditCopies === true) {
        const retired = yield* retireCopies({
          where: { kind: "task", taskId: input.taskId },
          at: input.at,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
        if (retired.length > 0) discardedCopyTaskIds = [input.taskId]
      }
      const withdrawnTaskIds =
        updatedRows.length > 0 || reboundTaskIds.length > 0
          ? [input.taskId]
          : []
      return { withdrawnTaskIds, discardedCopyTaskIds }
    }

    const folderId = input.folderId
    if (folderId === undefined)
      return { withdrawnTaskIds: [], discardedCopyTaskIds: [] }

    const holders = yield* db
      .select({ taskId: outerTaskFolderBindings.taskId })
      .from(outerTaskFolderBindings)
      .where(
        and(
          eq(outerTaskFolderBindings.folderId, folderId),
          input.taskId === undefined
            ? undefined
            : eq(outerTaskFolderBindings.taskId, input.taskId),
          inArray(outerTaskFolderBindings.status, [...statuses]),
        ),
      )
      .all()
    const matchingRows = yield* db
      .select({
        taskId: taskRows.taskId,
        spaceId: taskRows.spaceId,
        personId: taskRows.personId,
        folderBindingsJson: taskRows.folderBindingsJson,
      })
      .from(taskRows)
      .where(
        and(
          input.taskId === undefined
            ? like(taskRows.folderBindingsJson, `%${folderId}%`)
            : eq(taskRows.taskId, input.taskId),
          input.spaceId === undefined
            ? undefined
            : eq(taskRows.spaceId, input.spaceId),
        ),
      )
      .all()
    const holderIds = new Set(holders.map((row) => row.taskId))
    const byTask = new Map(matchingRows.map((row) => [row.taskId, row]))
    const missingHolderIds = [...holderIds].filter(
      (taskId) => !byTask.has(taskId),
    )
    if (missingHolderIds.length > 0) {
      const extraRows = yield* db
        .select({
          taskId: taskRows.taskId,
          spaceId: taskRows.spaceId,
          personId: taskRows.personId,
          folderBindingsJson: taskRows.folderBindingsJson,
        })
        .from(taskRows)
        .where(inArray(taskRows.taskId, missingHolderIds))
        .all()
      for (const row of extraRows) byTask.set(row.taskId, row)
    }

    const matchesTask = (row: {
      readonly taskId: string
      readonly spaceId: string
      readonly personId: string
    }) =>
      (input.spaceId === undefined || row.spaceId === input.spaceId) &&
      (input.taskFilter === undefined || input.taskFilter(row))

    const matchedRows = [...byTask.values()].filter(matchesTask)
    const matchedTaskIds = matchedRows.map((row) => row.taskId)

    if (!filtered) {
      yield* db
        .update(outerFolderWriterLeases)
        .set({ status: input.status, releasedAt: input.at })
        .where(
          and(
            eq(outerFolderWriterLeases.folderId, folderId),
            input.taskId === undefined
              ? undefined
              : eq(outerFolderWriterLeases.taskId, input.taskId),
            eq(outerFolderWriterLeases.status, "active"),
          ),
        )
        .run()
      yield* db
        .update(outerTaskFolderBindings)
        .set({ status: input.status, releasedAt: input.at })
        .where(
          and(
            eq(outerTaskFolderBindings.folderId, folderId),
            input.taskId === undefined
              ? undefined
              : eq(outerTaskFolderBindings.taskId, input.taskId),
            inArray(outerTaskFolderBindings.status, [...statuses]),
          ),
        )
        .run()
    } else if (matchedTaskIds.length > 0) {
      yield* db
        .update(outerFolderWriterLeases)
        .set({ status: input.status, releasedAt: input.at })
        .where(
          and(
            eq(outerFolderWriterLeases.folderId, folderId),
            inArray(outerFolderWriterLeases.taskId, matchedTaskIds),
            eq(outerFolderWriterLeases.status, "active"),
          ),
        )
        .run()
      yield* db
        .update(outerTaskFolderBindings)
        .set({ status: input.status, releasedAt: input.at })
        .where(
          and(
            eq(outerTaskFolderBindings.folderId, folderId),
            inArray(outerTaskFolderBindings.taskId, matchedTaskIds),
            inArray(outerTaskFolderBindings.status, [...statuses]),
          ),
        )
        .run()
    }

    const reboundTaskIds: Array<string> = []
    for (const row of matchedRows) {
      const current = decodeTaskFolderBindingSetJson(row.folderBindingsJson)
      if (Option.isNone(current)) continue
      if (
        !current.value.bindings.some(
          (binding) =>
            matchesStatus(binding.status) && binding.folderId === folderId,
        )
      )
        continue
      const next = bindingsLeaving(
        current.value,
        (binding) => binding.folderId === folderId,
        input.status,
        includeReleased,
      )
      yield* db
        .update(taskRows)
        .set({
          folderBindingsJson: JSON.stringify(next),
          updatedAt: input.at,
        })
        .where(eq(taskRows.taskId, row.taskId))
        .run()
      reboundTaskIds.push(row.taskId)
    }
    if (reboundTaskIds.length > 0)
      yield* taskRowsChanged(database, reboundTaskIds)

    const withdrawnSet = new Set<string>(reboundTaskIds)
    for (const row of matchedRows)
      if (holderIds.has(row.taskId)) withdrawnSet.add(row.taskId)

    let discardedCopyTaskIds: Array<string> = []
    if (input.retireEditCopies === true) {
      const liveCopies = yield* db
        .select({
          copyId: folderUses.copyId,
          taskId: folderUses.taskId,
          spaceId: taskRows.spaceId,
          personId: taskRows.personId,
        })
        .from(folderUses)
        .leftJoin(taskRows, eq(taskRows.taskId, folderUses.taskId))
        .where(
          and(
            eq(folderUses.folderId, folderId),
            input.taskId === undefined
              ? undefined
              : eq(folderUses.taskId, input.taskId),
            isNull(folderUses.retiredAt),
          ),
        )
        .all()
      const copiesToRetire = filtered
        ? liveCopies.filter(
            (copy) =>
              copy.spaceId !== null &&
              copy.personId !== null &&
              matchesTask({
                taskId: copy.taskId,
                spaceId: copy.spaceId,
                personId: copy.personId,
              }),
          )
        : liveCopies
      if (copiesToRetire.length > 0) {
        yield* retireCopies({
          where: {
            kind: "copies",
            copyIds: copiesToRetire.map((copy) => copy.copyId),
          },
          at: input.at,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
        discardedCopyTaskIds = [
          ...new Set(copiesToRetire.map((copy) => copy.taskId)),
        ]
      }
    }

    const withdraw = withdrawals.get(database.db)
    if (withdraw && input.retireEditCopies && input.taskId === undefined) {
      const tasks = [...new Set([...withdrawnSet, ...discardedCopyTaskIds])]
      if (tasks.length)
        yield* afterSqliteTransactionCommit(
          withdraw(tasks),
          database,
          JSON.stringify(["withdraw-folder-access", tasks]),
        )
    }
    return {
      withdrawnTaskIds: [...withdrawnSet],
      discardedCopyTaskIds,
    }
  })
}
