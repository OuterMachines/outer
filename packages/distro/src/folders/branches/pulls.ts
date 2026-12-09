import type {
  SpaceFolderId,
  SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { Effect } from "effect"
import type {
  TaskBranchRuntimeApi,
  TaskBranchWaiting,
} from "#outer/folders/branches/runtime"
import type { EditCopy } from "#outer/folders/copy-on-edit/copies"

export type BranchHead = {
  readonly kind: "read"
  readonly version: SpaceFolderVersionRef
  readonly said: string
}

export type TaskPullHead =
  | BranchHead
  | { readonly kind: "refused"; readonly message: string }

export type TaskPullHeads = ReadonlyMap<string, TaskPullHead>

type ArrivalsTaken<Paths> = {
  readonly taken: ReadonlyArray<TaskBranchWaiting["arrivals"][number]>
  readonly stopped: Paths | null
  readonly paths: ReadonlyArray<Paths>
}

export function pullArrivals<Paths, E1, R1, E2, R2>(input: {
  readonly copy: Pick<EditCopy, "taskId" | "folderId">
  readonly branches: TaskBranchRuntimeApi
  readonly tree: (version: {
    readonly versionId: string
  }) => Effect.Effect<string, E1, R1>
  readonly apply: (trees: {
    readonly baseTree: string
    readonly headTree: string
  }) => Effect.Effect<Paths, E2, R2>
  readonly clashed: (paths: Paths) => boolean
}) {
  return Effect.gen(function* () {
    const waiting = (yield* input.branches.waitingOnBranch(
      input.copy.taskId,
    )).find((entry) => entry.folderId === input.copy.folderId)
    const taken: Array<TaskBranchWaiting["arrivals"][number]> = []
    const applied: Array<Paths> = []
    for (const arrival of waiting?.arrivals ?? []) {
      const paths = yield* input.apply({
        baseTree: yield* input.tree({ versionId: arrival.baseVersionId }),
        headTree: yield* input.tree({ versionId: arrival.versionId }),
      })
      applied.push(paths)
      if (input.clashed(paths)) {
        const stopped: ArrivalsTaken<Paths> = {
          taken,
          stopped: paths,
          paths: applied,
        }
        return stopped
      }
      yield* input.branches.takenOffBranch([arrival.arrivalId])
      taken.push(arrival)
    }
    const all: ArrivalsTaken<Paths> = { taken, stopped: null, paths: applied }
    return all
  })
}

export function pullHeadOf(
  heads: TaskPullHeads | undefined,
  folderId: SpaceFolderId,
) {
  return heads?.get(folderId)
}
