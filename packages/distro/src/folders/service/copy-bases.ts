import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type SpaceFolder,
  SpaceFolderIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import {
  FetchIntoFolderEditCopyResponseSchema,
  RebaseFolderEditCopyResponseSchema,
} from "@outer/services/folder-kind"
import type { CommitIdentity } from "@outer/gate/contracts/folder-commits"
import { Effect, Schema } from "effect"
import { type CommitsInFolder, commitsMade } from "#outer/commits/commits-made"
import {
  type EditCopy,
  type EditCopyBase,
  recordPulled,
} from "#outer/folders/copy-on-edit/copies"
import type { FolderRuntimeKindsScope } from "#outer/folders/service/kinds"
import {
  mountGrant,
  providerContext,
  providerLacksOperation,
} from "#outer/folders/service/shared"

const REQUEST_NOT_KNOWN = "request failed schema validation"

function fromOlderProvider(cause: Error) {
  return (
    cause.message.includes(REQUEST_NOT_KNOWN) ||
    providerLacksOperation(cause, "rebaseEditCopy") ||
    providerLacksOperation(cause, "fetchIntoCopy")
  )
}

export function movedCopyBase(
  copy: EditCopy,
  version: SpaceFolderVersionRef,
  provider: EditCopyBase["provider"],
): EditCopyBase {
  const leftOut = copy.base.leftOut ?? []
  return leftOut.length === 0
    ? { version, provider }
    : { version, provider, leftOut }
}

export function makeCopyBases(
  scope: Pick<
    FolderRuntimeKindsScope,
    "callProvider" | "custodyPath" | "database" | "repository"
  > & {
    readonly taskCommits: (asked: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
    }) => Effect.Effect<CommitsInFolder, Error>
    readonly ensureVersionHere: (request: {
      readonly spaceId: string
      readonly folderId: string
      readonly versionId: string
      readonly preferPairId: string | null
    }) => Effect.Effect<void, Error>
  },
) {
  const {
    callProvider,
    custodyPath,
    database,
    ensureVersionHere,
    repository,
    taskCommits,
  } = scope

  const madeUnder = (input: {
    readonly copy: EditCopy
    readonly folder: SpaceFolder
  }) =>
    taskCommits({
      taskId: input.copy.taskId,
      folderId: input.folder.folderId,
    }).pipe(
      Effect.map(
        (
          found,
        ):
          | {
              readonly committer: CommitIdentity
              readonly author: CommitIdentity
            }
          | Record<string, never> => {
          const made = commitsMade(found)
          return made === undefined
            ? {}
            : { committer: made.committer, author: made.author }
        },
      ),
    )

  const rebaseRequest = (input: {
    readonly copy: EditCopy
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersionRef
  }) => {
    const leftOut = input.copy.base.leftOut ?? []
    return {
      context: providerContext(input.folder),
      custody: mountGrant(custodyPath(input.folder), "read_write"),
      copy: mountGrant(input.copy.path, "read_write"),
      base: input.copy.base.version,
      baseVersion: input.copy.base.provider,
      version: input.version,
      ...(leftOut.length === 0 ? {} : { leftOutOfCheckout: leftOut }),
    }
  }

  const rebase = (input: Parameters<typeof rebaseRequest>[0], probe: boolean) =>
    madeUnder(input).pipe(
      Effect.flatMap((made) =>
        callProvider({
          kindId: input.folder.kindId,
          spaceId: input.folder.spaceId,
          operation: "rebaseEditCopy",
          payload: probe
            ? { ...rebaseRequest(input), ...made, probe: true }
            : { ...rebaseRequest(input), ...made },
        }),
      ),
      Effect.flatMap(
        Schema.decodeUnknownEffect(RebaseFolderEditCopyResponseSchema),
      ),
    )

  const versionHere = (folder: SpaceFolder, version: SpaceFolderVersionRef) =>
    ensureVersionHere({
      spaceId: folder.spaceId,
      folderId: folder.folderId,
      versionId: version.versionId,
      preferPairId: null,
    })

  const baseStanding = (input: Parameters<typeof rebaseRequest>[0]) =>
    rebase(input, true).pipe(
      Effect.catch((cause) =>
        fromOlderProvider(cause)
          ? Effect.succeed({
              outcome: "kept" as const,
              message:
                "The folder's provider is an older build that cannot move the copy's base.",
            })
          : Effect.fail(cause),
      ),
    )

  const recordBase = (copy: EditCopy, base: EditCopyBase | null) =>
    recordPulled({ copyId: copy.copyId, base }).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
    )

  const commitsSittingOn = (input: {
    readonly copy: EditCopy
    readonly folder: SpaceFolder
    readonly candidates: ReadonlyArray<SpaceFolderVersionRef>
  }) =>
    Effect.gen(function* () {
      const { copy, folder } = input
      const seen = new Set([copy.base.version.versionId])
      for (const version of input.candidates) {
        if (seen.has(version.versionId)) continue
        seen.add(version.versionId)
        const standing = yield* baseStanding({ copy, folder, version })
        if (standing.outcome !== "rebased") continue
        if (standing.holds !== true) return null
        yield* versionHere(folder, version)
        const moved = yield* rebase({ copy, folder, version }, false)
        if (moved.outcome !== "rebased") return null
        const base = movedCopyBase(copy, version, moved.baseVersion)
        yield* recordBase(copy, base)
        return { ...copy, base, sealedVersionId: null, sealedAt: null }
      }
      return null
    })

  const copyOnItsCommits = (copy: EditCopy, folder: SpaceFolder) =>
    Effect.gen(function* () {
      const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
        copy.folderId,
      )
      const actor = yield* repository.ownerForFolder(folderId)
      const head = yield* repository.head(actor, folderId)
      const sitting = yield* commitsSittingOn({
        copy,
        folder,
        candidates: [
          head.ref,
          ...(copy.base.fetched === undefined ? [] : [copy.base.fetched]),
        ],
      })
      return sitting ?? copy
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logInfo(
          "Whether the copy's own commits sit on the Folder's current version could not be read, so the copy's base stays.",
          { copyId: copy.copyId, folderId: copy.folderId, cause },
        ).pipe(Effect.as(copy)),
      ),
    )

  const fetchIntoCopy = (input: {
    readonly copy: EditCopy
    readonly folder: SpaceFolder
    readonly name: string
    readonly source:
      | { readonly version: SpaceFolderVersionRef }
      | {
          readonly options: Readonly<Record<string, string>>
          readonly folderPath: string
        }
  }) =>
    Effect.gen(function* () {
      const { copy, folder, source } = input
      if ("version" in source) yield* versionHere(folder, source.version)
      return yield* callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "fetchIntoCopy",
        payload: {
          context: providerContext(folder),
          custody: mountGrant(custodyPath(folder), "read_write"),
          copy: mountGrant(copy.path, "read_write"),
          base: copy.base.version,
          baseVersion: copy.base.provider,
          name: input.name,
          ...("version" in source
            ? { version: source.version }
            : {
                options: source.options,
                folder: mountGrant(source.folderPath, "read_only"),
              }),
        },
      }).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(FetchIntoFolderEditCopyResponseSchema),
        ),
        Effect.catch((cause) =>
          fromOlderProvider(cause)
            ? Effect.succeed({
                outcome: "unsupported" as const,
                message:
                  "The folder's provider is an older build that cannot bring a commit into the copy under a name.",
              })
            : Effect.fail(cause),
        ),
      )
    })

  return {
    baseStanding,
    moveBase: (input: Parameters<typeof rebaseRequest>[0]) =>
      rebase(input, false),
    recordBase,
    commitsSittingOn,
    copyOnItsCommits,
    fetchIntoCopy,
    versionHere,
  }
}
