import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { Effect, Option, Schema } from "effect"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)

type ArrivedUnmerged = {
  readonly folderId: string
  readonly paths: ReadonlyArray<string>
  readonly fromTasks: ReadonlyArray<string>
}

export function arrivalsUnmerged(input: {
  readonly runtime: Pick<
    SpaceFolderRuntimeServiceApi,
    "taskBranches" | "versionChangedPaths"
  >
  readonly taskId: string
  readonly only?: string | undefined
}) {
  return Effect.gen(function* () {
    const waiting = yield* input.runtime.taskBranches.waitingOnBranch(
      input.taskId,
    )
    const asked = waiting.flatMap((entry) => {
      const arrivals = entry.arrivals.filter(
        (arrival) =>
          input.only === undefined || arrival.arrivalId === input.only,
      )
      return arrivals.length === 0 ? [] : [{ ...entry, arrivals }]
    })
    return yield* Effect.forEach(asked, (entry) =>
      Effect.gen(function* () {
        const folderId = yield* decodeFolderId(entry.folderId)
        const paths = new Set<string>()
        for (const arrival of entry.arrivals) {
          const changed = yield* input.runtime.versionChangedPaths(
            folderId,
            yield* decodeVersionId(arrival.baseVersionId),
            yield* decodeVersionId(arrival.versionId),
          )
          for (const path of Option.getOrElse(changed, () => []))
            paths.add(path)
        }
        const unmerged: ArrivedUnmerged = {
          folderId: entry.folderId,
          paths: [...paths].toSorted(),
          fromTasks: [
            ...new Set(entry.arrivals.map((arrival) => arrival.childTaskId)),
          ],
        }
        return unmerged
      }),
    )
  }).pipe(Effect.withSpan("task_branch.arrivals_unmerged"))
}
