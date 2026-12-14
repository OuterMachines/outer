import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Cause, Effect, Option, Schema, Stream } from "effect"
import {
  allArrivals,
  type BranchArrival,
  openBranchArrivalHub,
} from "#outer/folders/branches/arrivals"
import { arrivalsUnmerged } from "#outer/folders/branches/unmerged"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  type AttemptSchedulerAdmissionRequirements,
  AttemptSchedulerService,
} from "#outer/task/invocation/scheduler-contracts"

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)

function branchArrivalText(input: {
  readonly childTaskId: string
  readonly folder: string
  readonly paths: ReadonlyArray<string>
}) {
  const named =
    input.paths.length === 0
      ? ""
      : `: ${input.paths.map((path) => `${input.folder}/${path}`).join(", ")}`
  return `Task ${input.childTaskId} merged its changes in ${input.folder} into your branch, which its own branch started from${named}. They count as your unmerged changes now. If you have ${input.folder} checked out, bring them into your copy with tools.files.task pull; then merge them on with tools.files.task merge, or throw them away with tools.files.task restore and to "base".`
}

export const startBranchArrivalWakes = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
  const folders = yield* Effect.serviceOption(SpaceFolderRepository)
  const runtime = yield* Effect.serviceOption(SpaceFolderRuntimeService)
  const admission =
    yield* Effect.context<AttemptSchedulerAdmissionRequirements>()
  if (Option.isNone(scheduler)) return

  const folderName = (folderId: string) =>
    Option.isNone(folders)
      ? Effect.succeed(folderId)
      : Effect.gen(function* () {
          const id = yield* decodeFolderId(folderId)
          const owner = yield* folders.value.ownerForFolder(id)
          return (yield* folders.value.get(owner, id)).displayName
        }).pipe(Effect.orElseSucceed(() => folderId))

  const arrivedPaths = (arrival: BranchArrival) =>
    Option.isNone(runtime)
      ? Effect.succeed([])
      : arrivalsUnmerged({
          runtime: runtime.value,
          taskId: arrival.parentTaskId,
          only: arrival.arrivalId,
        }).pipe(
          Effect.map((found) => found.flatMap((entry) => entry.paths)),
          Effect.orElseSucceed(() => []),
        )

  const wake = (arrival: BranchArrival) =>
    Effect.gen(function* () {
      yield* scheduler.value
        .accept({
          actorTaskId: arrival.parentTaskId,
          taskId: arrival.parentTaskId,
          guidance: branchArrivalText({
            childTaskId: arrival.childTaskId,
            folder: yield* folderName(arrival.folderId),
            paths: yield* arrivedPaths(arrival),
          }),
          commandKey: `branch-arrival:${arrival.arrivalId}`,
          requestedAt: arrival.createdAt,
        })
        .pipe(Effect.provide(admission))
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "A Task was not told of the work another Task merged into its branch.",
              {
                taskId: arrival.parentTaskId,
                arrivalId: arrival.arrivalId,
                cause: Cause.pretty(cause),
              },
            ),
      ),
    )

  yield* Stream.fromPubSub(yield* openBranchArrivalHub(database)).pipe(
    Stream.runForEach(wake),
    Effect.interruptible,
    Effect.forkScoped,
  )
  const held = yield* allArrivals().pipe(
    Effect.provideService(SqliteGatewayDatabase, database),
    Effect.catch((cause) =>
      Effect.logWarning(
        "The work merged into Tasks' branches is unreadable, so no Task was told of it at start.",
        { cause },
      ).pipe(Effect.as([])),
    ),
  )
  for (const arrival of held) yield* wake(arrival)
})
