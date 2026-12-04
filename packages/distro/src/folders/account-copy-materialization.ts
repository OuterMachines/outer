import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import type { FolderLogicalMaterializationSet } from "@outer/gate/contracts/space-folders"
import { folderLogicalWorkspaceFromEntries } from "@outer/services/sandbox"
import { Effect } from "effect"

type Entry = FolderLogicalMaterializationSet[number]["entries"][number]

const TASK_COPY_UNLANDED_DIRECTORIES = [ACCOUNT_COPY_DIRECTORY] as const
type TaskCopyUnlandedDirectory = (typeof TASK_COPY_UNLANDED_DIRECTORIES)[number]

const underAny = (directories: ReadonlyArray<string>) => (path: string) =>
  directories.some(
    (directory) => path === directory || path.startsWith(`${directory}/`),
  )

export const underUnlandedDirectory = underAny(TASK_COPY_UNLANDED_DIRECTORIES)

const ancestorsOf = (directory: string) =>
  directory
    .split("/")
    .slice(0, -1)
    .map((_, index, segments) => segments.slice(0, index + 1).join("/"))

function without(
  entries: ReadonlyArray<Entry>,
  directories: ReadonlyArray<string>,
) {
  return [...new Set(directories.flatMap(ancestorsOf))].toReversed().reduce(
    (kept, ancestor) =>
      kept.some((entry) => entry.path.startsWith(`${ancestor}/`))
        ? kept
        : kept.filter(
            (entry) => entry.kind !== "directory" || entry.path !== ancestor,
          ),
    entries.filter((entry) => !underAny(directories)(entry.path)),
  )
}

type Pages = ReadonlyArray<FolderLogicalMaterializationSet[number]>

export function withoutFolders<Held extends Pages>(
  materializations: Held,
  directories: ReadonlyArray<string>,
): Effect.Effect<
  Held | FolderLogicalMaterializationSet,
  Effect.Error<ReturnType<typeof folderLogicalWorkspaceFromEntries>>,
  Effect.Services<ReturnType<typeof folderLogicalWorkspaceFromEntries>>
> {
  const first = materializations[0]
  return first !== undefined &&
    materializations.some((page) =>
      page.entries.some((entry) => underAny(directories)(entry.path)),
    )
    ? folderLogicalWorkspaceFromEntries({
        logicalTarget: first.logicalTarget,
        entries: without(
          materializations.flatMap((page) => page.entries),
          directories,
        ),
      })
    : Effect.succeed(materializations)
}

export function withoutAccountCopyEntries<Held extends Pages>(
  materializations: Held,
) {
  return withoutFolders(materializations, TASK_COPY_UNLANDED_DIRECTORIES)
}

export function withUnlandedCopyEntries(input: {
  readonly materializations: FolderLogicalMaterializationSet
  readonly under: ReadonlyArray<{
    readonly directory: TaskCopyUnlandedDirectory
    readonly entries: ReadonlyArray<Entry>
  }>
}) {
  const filled = input.under.filter((placed) => placed.entries.length > 0)
  const placed = filled.flatMap((under) =>
    under.entries.map(
      (entry): Entry => ({
        ...entry,
        path: `${under.directory}/${entry.path}`,
      }),
    ),
  )
  const placedPaths = placed.map((entry) => entry.path)
  const placedLeaves = placed.flatMap((entry) =>
    entry.kind === "directory" ? [] : [entry.path],
  )
  const displaced = (entry: Entry) =>
    placedPaths.includes(entry.path) ||
    placedLeaves.some((leaf) => entry.path.startsWith(`${leaf}/`)) ||
    (entry.kind !== "directory" &&
      placedPaths.some((path) => path.startsWith(`${entry.path}/`)))
  const kept = input.materializations
    .flatMap((page) => page.entries)
    .filter((entry) => !underUnlandedDirectory(entry.path) && !displaced(entry))
  const held = new Set(kept.map((entry) => entry.path))
  const parents = [
    ...new Set(
      filled.flatMap((under) => [
        ...ancestorsOf(under.directory),
        under.directory,
      ]),
    ),
  ]
  return folderLogicalWorkspaceFromEntries({
    logicalTarget: input.materializations[0].logicalTarget,
    entries: [
      ...kept,
      ...parents.flatMap(
        (path): ReadonlyArray<Entry> =>
          held.has(path) ? [] : [{ kind: "directory", path, mode: 0o755 }],
      ),
      ...placed,
    ],
  })
}
