import type { LibraryFolderRef } from "@outer/gate/contracts/space-resources"
import type { RunnerPlaceListResult } from "@outer/services/sandbox/runner"
import { canonicalJson } from "@outer/utils/canonical-json"

export type ProgramFolderRow = NonNullable<
  RunnerPlaceListResult["resources"]
>[number]
export type ProgramFolder = ProgramFolderRow & {
  readonly resource: LibraryFolderRef
}
export type ProgramFolderScope = ReadonlyMap<string, ProgramFolder>
type Reference = {
  readonly alias: string
  readonly mode?: ProgramFolderRow["mode"]
}

export function permitsProgramFolder(
  held: ProgramFolderScope | undefined,
  input: Reference,
  resource: LibraryFolderRef,
  mode: ProgramFolderRow["mode"],
  action: ProgramFolderRow["actions"][number],
) {
  if (input.mode && input.mode !== mode) return false
  if (!held) return input.mode === undefined
  const initial = held.get(input.alias)
  return (
    !!initial &&
    initial.mode === mode &&
    initial.actions.includes(action) &&
    (action === "list" ||
      action === "read" ||
      initial.ceiling === "read_write") &&
    canonicalJson(initial.resource) === canonicalJson(resource)
  )
}

export function permittedProgramFolders(
  held: ProgramFolderScope,
  live: readonly ProgramFolder[],
) {
  return live.flatMap(({ alias, resource, mode, ceiling, actions }) => {
    const permitted = actions.filter((action) =>
      permitsProgramFolder(held, { alias }, resource, mode, action),
    )
    if (!permitted.length) return []
    const writable =
      ceiling === "read_write" && held.get(alias)?.ceiling === "read_write"
    const row: ProgramFolderRow = {
      alias,
      mode,
      actions: permitted,
      ceiling: writable ? "read_write" : "read_only",
    }
    return [row]
  })
}
