import { Effect } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"

export const folderComputerOf = <E, R>(input: {
  readonly folders: Pick<
    SpaceFolderRepositoryApi,
    "folderRecords" | "folderHeadSeat"
  >
  readonly headSeats: FolderHeadSeat["Service"]
  readonly localComputer: LocalComputerIdentity["Service"]
  readonly folderOnThisComputer: (
    folderId: string,
  ) => Effect.Effect<string | null, E, R>
  readonly folderId: SpaceFolderId
}) =>
  Effect.gen(function* () {
    const [entry] = yield* input.folders.folderRecords(
      undefined,
      input.folderId,
    )
    if (entry === undefined) return null
    const here = (yield* input.localComputer.current()).computerId
    if (entry.source !== undefined)
      return entry.source.computerId === here ? null : entry.source.computerId
    if ((yield* input.folderOnThisComputer(input.folderId)) !== null)
      return null
    const holder = yield* input.folders.folderHeadSeat(input.folderId).pipe(
      Effect.flatMap(input.headSeats.current),
      Effect.map((decision) => decision.seat.holderComputer.computerId),
      Effect.orElseSucceed(() => here),
    )
    return holder === here ? null : holder
  })
