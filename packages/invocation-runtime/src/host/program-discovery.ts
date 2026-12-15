import {
  programOperationIndex,
  programNamespaces,
  type ProgramAccess,
} from "@outer/services/execution-surface/program-catalog"
import { CODE_MODE_PROGRAM_TOOL } from "@outer/gate/contracts/task-tools"
import { normalizeExecutionSurfaceToolInventory } from "@outer/invocation-runtime/execution-surfaces/runtime"
import type { HostSessionState } from "#runner-host/types"
import type { ProcessorHarnessToolDefinition } from "@outer/processor"
import { buildToolExecutionCatalog } from "@outer/services/execution-surface/runtime"
import type { SandboxRunInput } from "@outer/services/sandbox"

type Inventory = HostSessionState["rawToolInventory"]
function accessFor(
  input: SandboxRunInput,
  host: HostSessionState["programPlaceHost"],
): ProgramAccess {
  return {
    operations: input.programOperations ?? [],
    jobs: typeof host?.job === "function",
    preview: typeof host?.sourceReader === "function",
    waitForChild: typeof host?.waitForChild === "function",
  }
}

function operations(
  inventory: Inventory,
  withdrawn: ReadonlySet<string>,
  access: ProgramAccess,
) {
  return programOperationIndex(
    buildToolExecutionCatalog(
      normalizeExecutionSurfaceToolInventory(inventory),
    ),
    withdrawn,
    access,
  )
}
export function taskCapabilities(
  input: SandboxRunInput,
  inventory: Inventory,
  tools: ReadonlyMap<string, ProcessorHarnessToolDefinition>,
  bridge: HostSessionState["hostBridge"],
  host: HostSessionState["programPlaceHost"],
) {
  if (!tools.has(CODE_MODE_PROGRAM_TOOL)) return undefined
  const directory =
    input.placeFolderExecutionDirectory ?? input.folderExecutionDirectory
  const mounts =
    directory?.kind === "folder_workspace"
      ? directory.mounts.map(
          (mount) =>
            mount.folderName +
            "/ (" +
            mount.placement +
            ", " +
            mount.access +
            ")",
        )
      : []
  return Promise.all([
    bridge
      .listPlaces({ resources: true })
      .catch(() => ({ resources: undefined })),
    bridge.withdrawnTools().catch(() => undefined),
  ])
    .then(([{ resources }, removed]) => {
      const withdrawn = new Set(removed)
      const resourceRows: string[] = (resources ?? []).map(
        ({ alias, mode, actions }) =>
          alias + " (" + mode + ", " + actions.join(", ") + ")",
      )
      const namespaces = removed
        ? programNamespaces(
            operations(inventory, withdrawn, {
              ...accessFor(input, host),
              resources,
            }),
          ).map(
            ({ namespace, count }) =>
              "tools." + namespace + " (" + String(count) + ")",
          )
        : []
      return formatGuide(resourceRows, mounts, namespaces)
    })
    .catch(() => formatGuide([], mounts, []))
}

function formatGuide(
  resourceRows: readonly string[],
  mounts: readonly string[],
  namespaces: readonly string[],
) {
  const rows = [...resourceRows, ...mounts]
  const shown = [...rows.slice(0, 8), ...namespaces.slice(0, 8)]
  const more = rows.length + namespaces.length - shown.length
  const resourceLine =
    resourceRows.length > 0
      ? mounts.length > 0
        ? 'Use tools.resources.list({}) for current scoped Resource bindings (aliases and rights); pass Folder names (without trailing /) to tools.files.task in folders: ["<name>"].'
        : "Use tools.resources.list({}) for current scoped Resource bindings (aliases and rights)."
      : mounts.length > 0
        ? 'No scoped Resource bindings are attached (tools.resources.list({}) returns []). Pass workspace Folder names from cwd (without trailing /) to tools.files.task in folders: ["<name>"].'
        : "No scoped Resource bindings are attached (tools.resources.list({}) returns [])."
  const moreHints = [
    ...(resourceRows.length > 8 ? ["tools.resources.list({})"] : []),
    ...(namespaces.length > 8 ? ["tools.search()"] : []),
  ]
  const moreSuffix =
    moreHints.length > 0 ? " Use " + moreHints.join(" and ") + " for more." : ""
  return [
    "Task access and program namespaces",
    "Call known tools directly in program_run. To discover operations use tools.search(), then tools.search({namespace}) or tools.search({query}).",
    resourceLine,
    ...shown.map((row) => {
      const line = row.replaceAll(/\p{Cc}/gu, " ")
      return line.length > 112 ? line.slice(0, 109) + "…" : line
    }),
    ...(more > 0
      ? ["Additional entries omitted (" + String(more) + ")." + moreSuffix]
      : []),
  ].join("\n")
}
