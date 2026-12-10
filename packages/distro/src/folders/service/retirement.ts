import { TASK_TEMPORARY } from "#outer/folders/copy-on-edit/task-folder"
import { folderUses } from "#outer/folders/copy-on-edit/schema"
import { and, asc, eq, gt, isNull, lte, or } from "drizzle-orm"
import { Cause, Clock, Effect, Exit, Option, Schedule } from "effect"
import { makeStoredValues } from "#outer/execution-core/stored-values"
import {
  outerFolderWriterLeases,
  outerTaskFolderBindings,
} from "#outer/database/space-folder-schema"
import { outerTaskPrivateStateRetirements } from "#outer/database/task-schema"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { RETIREMENT_BATCH } from "#outer/folders/service/shared"
import type { FolderRuntimeTreesScope } from "#outer/folders/service/trees"

export function makeFolderRuntimeRetirement(scope: FolderRuntimeTreesScope) {
  return Effect.gen(function* () {
    const {
      repository,
      database,
      fileSystem,
      background,
      inTaskFolder,
      taskFolders,
      removeTree,
      heldContent,
    } = scope

    const taskTemporaryPath = (taskId: string) =>
      inTaskFolder(taskId, TASK_TEMPORARY)

    const taskValues = makeStoredValues(database)

    const removedAfterRetry = <E>(
      taskId: string,
      effect: Effect.Effect<void, E>,
    ) =>
      effect.pipe(
        Effect.retry({
          schedule: Schedule.exponential("100 millis"),
          times: 5,
        }),
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The closed Task's folder, copies or stored values could not be removed; the next start removes them.",
            { taskId, cause },
          ).pipe(Effect.as(false)),
        ),
      )

    const removeTemporary = (taskId: string) =>
      Effect.gen(function* () {
        const temporary = yield* taskTemporaryPath(taskId)
        if (yield* fileSystem.exists(temporary)) yield* removeTree(temporary)
      })

    const sweepTaskFolder = (taskId: string) =>
      removedAfterRetry(
        taskId,
        removeTemporary(taskId).pipe(
          Effect.andThen(taskFolders.removeFolder(taskId)),
          Effect.andThen(heldContent.releaseFor(taskId)),
        ),
      )

    const retireTaskPrivateState = (taskId: string) =>
      removedAfterRetry(
        taskId,
        removeTemporary(taskId).pipe(
          Effect.andThen(taskValues.retire(taskId)),
          Effect.andThen(taskFolders.retire(taskId)),
          Effect.andThen(repository.releaseTaskBindings(taskId)),
          Effect.andThen(heldContent.releaseFor(taskId)),
        ),
      )

    const holdsPrivateState = (taskId: string) =>
      Effect.gen(function* () {
        if (yield* fileSystem.exists(yield* taskFolders.folderOf(taskId)))
          return true
        if ((yield* taskValues.keys(taskId)).length > 0) return true
        const activeBinding = yield* database.db
          .select({ bindingId: outerTaskFolderBindings.bindingId })
          .from(outerTaskFolderBindings)
          .where(
            and(
              eq(outerTaskFolderBindings.taskId, taskId),
              eq(outerTaskFolderBindings.status, "active"),
            ),
          )
          .limit(1)
          .get()
        if (activeBinding !== undefined) return true
        const activeLease = yield* database.db
          .select({ leaseId: outerFolderWriterLeases.leaseId })
          .from(outerFolderWriterLeases)
          .where(
            and(
              eq(outerFolderWriterLeases.taskId, taskId),
              eq(outerFolderWriterLeases.status, "active"),
            ),
          )
          .limit(1)
          .get()
        if (activeLease !== undefined) return true
        const liveCopy = yield* database.db
          .select({ copyId: folderUses.copyId })
          .from(folderUses)
          .where(
            and(eq(folderUses.taskId, taskId), isNull(folderUses.retiredAt)),
          )
          .limit(1)
          .get()
        return liveCopy !== undefined
      })

    const retireSettled = (taskId: string) =>
      Effect.gen(function* () {
        if (!(yield* holdsPrivateState(taskId))) return true
        const read = yield* repository.getTaskRecord(taskId).pipe(Effect.exit)
        if (Exit.isSuccess(read))
          return read.value.settlement?.lifecycle === "terminal"
            ? yield* retireTaskPrivateState(taskId)
            : true
        if (
          Option.exists(
            Cause.findErrorOption(read.cause),
            (error) => error.code === "folder_missing",
          )
        )
          return yield* retireTaskPrivateState(taskId)
        yield* Effect.logWarning(
          "A Task's private state was kept at start because its Task record could not be read; the next start sweeps it again.",
          { taskId, cause: Cause.pretty(read.cause) },
        )
        return false
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A settled Task's private state could not be looked for; the next start sweeps it again.",
            { taskId, cause },
          ).pipe(Effect.as(false)),
        ),
      )

    const retirementsAfter = (
      recordedBefore: string,
      after: { readonly recordedAt: string; readonly taskId: string } | null,
    ) =>
      database.db
        .select()
        .from(outerTaskPrivateStateRetirements)
        .where(
          and(
            lte(outerTaskPrivateStateRetirements.recordedAt, recordedBefore),
            after === null
              ? undefined
              : or(
                  gt(
                    outerTaskPrivateStateRetirements.recordedAt,
                    after.recordedAt,
                  ),
                  and(
                    eq(
                      outerTaskPrivateStateRetirements.recordedAt,
                      after.recordedAt,
                    ),
                    gt(outerTaskPrivateStateRetirements.taskId, after.taskId),
                  ),
                ),
          ),
        )
        .orderBy(
          asc(outerTaskPrivateStateRetirements.recordedAt),
          asc(outerTaskPrivateStateRetirements.taskId),
        )
        .limit(RETIREMENT_BATCH)
        .all()

    const retireRecorded = (recordedBefore: string) =>
      Effect.gen(function* () {
        let after: {
          readonly recordedAt: string
          readonly taskId: string
        } | null = null
        let swept = 0
        while (true) {
          const batch: ReadonlyArray<
            typeof outerTaskPrivateStateRetirements.$inferSelect
          > = yield* retirementsAfter(recordedBefore, after)
          for (const row of batch) {
            if (!(yield* retireSettled(row.taskId))) continue
            yield* database.db
              .delete(outerTaskPrivateStateRetirements)
              .where(eq(outerTaskPrivateStateRetirements.taskId, row.taskId))
              .run()
            swept += 1
          }
          const last = batch.at(-1)
          if (last === undefined || batch.length < RETIREMENT_BATCH)
            return swept
          after = last
        }
      })

    const sweepAtStart = (recordedBefore: string) =>
      Effect.gen(function* () {
        yield* retireRecorded(recordedBefore).pipe(
          Effect.tap((swept) =>
            Effect.annotateCurrentSpan({ "task.private_state.swept": swept }),
          ),
          Effect.catch((cause) =>
            Effect.logWarning(
              "The retired Tasks' private state could not be swept at start.",
              { cause },
            ),
          ),
        )
        yield* taskFolders.sweepRetired.pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The retired edit copies could not be swept at start; the next start sweeps them.",
              { cause },
            ),
          ),
        )
      }).pipe(Effect.withSpan("task.private_state.sweep_at_start"))

    const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString()

    yield* sweepAtStart(startedAt).pipe(
      afterGatewayStarted,
      Effect.forkIn(background),
    )
    return {
      ...scope,
      taskTemporaryPath,
      taskValues,
      removedAfterRetry,
      removeTemporary,
      sweepTaskFolder,
      retireTaskPrivateState,
      holdsPrivateState,
      retireSettled,
      retirementsAfter,
      retireRecorded,
      sweepAtStart,
      startedAt,
    }
  })
}

export type FolderRuntimeRetirementScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeRetirement>
>
