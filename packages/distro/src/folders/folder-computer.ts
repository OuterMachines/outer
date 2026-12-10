import { Effect } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type {
  FolderAuthority,
  SpaceFolderId,
} from "@outer/gate/contracts/space-folders"

export const folderAuthorityOf = (input: {
  readonly folders: Pick<SpaceFolderRepositoryApi, "folderRecords">
  readonly folderId: SpaceFolderId
}) =>
  Effect.gen(function* () {
    const [entry] = yield* input.folders.folderRecords(
      undefined,
      input.folderId,
    )
    if (entry === undefined)
      return { kind: "lead" as const } satisfies FolderAuthority
    if (entry.folder.authority !== undefined) return entry.folder.authority
    return {
      kind: "computer" as const,
      computerId: entry.computerId,
    } satisfies FolderAuthority
  })

export const folderComputerOf = (input: {
  readonly folders: Pick<SpaceFolderRepositoryApi, "folderRecords">
  readonly localComputer: LocalComputerIdentity["Service"]
  readonly folderId: SpaceFolderId
}) =>
  Effect.gen(function* () {
    const [entry] = yield* input.folders.folderRecords(
      undefined,
      input.folderId,
    )
    if (entry === undefined) return null
    if (
      entry.folder.authority !== undefined &&
      entry.folder.authority.kind !== "computer"
    )
      return null
    const here = (yield* input.localComputer.current()).computerId
    const computerId =
      entry.folder.authority?.kind === "computer"
        ? entry.folder.authority.computerId
        : entry.computerId
    return computerId === here ? null : computerId
  })
