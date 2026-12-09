import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { type ProjectedSpaceFolder } from "#outer/spaces/services/space-projection-data"
import {
  type ComposerProviderQueryInput,
  type ComposerProviderQueryResult,
} from "@outer/gate"
import { type OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

type ComposerEntry = ComposerProviderQueryResult["entries"][number]

function rebasedEntry(
  entry: ComposerEntry,
  rebase: (value: string) => string,
): ComposerEntry {
  const action =
    entry.action.type === "insert_file" ||
    entry.action.type === "insert_mention"
      ? { ...entry.action, path: rebase(entry.action.path) }
      : entry.action
  return {
    ...entry,
    entryId: rebase(entry.entryId),
    ...(entry.detail === undefined ? {} : { detail: rebase(entry.detail) }),
    aliases: entry.aliases.map(rebase),
    action,
  }
}

export function composerQueryOverLeasedSpaceFolder<E, R>(input: {
  readonly actor: OwnerPrincipalRef
  readonly folder: ProjectedSpaceFolder
  readonly query: (
    queryInput: ComposerProviderQueryInput,
  ) => Effect.Effect<ComposerProviderQueryResult, E, R>
}) {
  return (queryInput: ComposerProviderQueryInput) =>
    Effect.scoped(
      Effect.gen(function* () {
        if (
          !queryInput.context.searchRoots.some(
            (root) => root.rootPath === input.folder.root,
          )
        )
          return yield* input.query(queryInput)
        const fileSystem = yield* FileSystem
        const path = yield* Path
        const leased =
          yield* (yield* SpaceFolderRuntimeService).currentSpaceFolderTree(
            input.actor,
            input.folder.spaceId,
          )
        const tree = yield* fileSystem.realPath(leased.tree)
        const result = yield* input.query({
          ...queryInput,
          context: {
            ...queryInput.context,
            searchRoots: queryInput.context.searchRoots.map((root) =>
              root.rootPath === input.folder.root
                ? { ...root, rootPath: tree }
                : root,
            ),
          },
        })
        const rebase = (value: string) =>
          value === tree
            ? leased.root
            : value.startsWith(`${tree}${path.sep}`)
              ? path.join(leased.root, value.slice(tree.length + 1))
              : value
        return {
          entries: result.entries.map((entry) => rebasedEntry(entry, rebase)),
        }
      }),
    )
}
