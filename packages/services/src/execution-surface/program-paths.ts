import type {
  ToolExecutionCatalogEntry,
  ToolExecutionJsonSchema,
} from "#services/execution-surface/runtime"
import { OUTER_TOOL_ADDRESS_PREFIX } from "@outer/gate/contracts/callable-admission"
import {
  OuterTaskToolNames,
  ReviewerToolNames,
} from "@outer/gate/contracts/task-tools"

export interface ProgramToolContract {
  readonly method: string
  readonly workspace?: true
  readonly returnsJob?: true
  readonly result?: {
    readonly field: "callable" | "details" | "structuredContent"
    readonly schema: ToolExecutionJsonSchema
  }
}

const nativeOperations = new Map(
  [
    [OuterTaskToolNames.createTask, "tasks.create"],
    [OuterTaskToolNames.updateTask, "tasks.update"],
    [OuterTaskToolNames.readTask, "tasks.read"],
    [OuterTaskToolNames.searchTasks, "tasks.search"],
    [OuterTaskToolNames.taskFiles, "files.task"],
    [OuterTaskToolNames.searchHistory, "tasks.searchHistory"],
    [OuterTaskToolNames.queryHistory, "tasks.queryHistory"],
    [OuterTaskToolNames.sendMessage, "tasks.sendMessage"],
    [OuterTaskToolNames.react, "tasks.react"],
    [OuterTaskToolNames.requestLocation, "tasks.requestLocation"],
    [OuterTaskToolNames.draftConfig, "tasks.draftConfig"],
    [OuterTaskToolNames.raise, "tasks.raise"],
    [OuterTaskToolNames.places, "places.list"],
    [OuterTaskToolNames.models, "resources.models"],
    [OuterTaskToolNames.spaces, "resources.spaces"],
    [ReviewerToolNames.execCommand, "tasks.execCommand"],
    [ReviewerToolNames.writeStdin, "tasks.writeStdin"],
    [ReviewerToolNames.viewImage, "tasks.viewImage"],
  ].map(([name, path]) => [OUTER_TOOL_ADDRESS_PREFIX + name, "tools." + path]),
)

const protectedNames = new Set([
  "workspace",
  "files",
  "volumes",
  "compute",
  "tasks",
  "resources",
  "workflows",
  "places",
  "search",
  "llm",
  "tool",
  "mcp",
  "processor",
  "service",
  "outer",
  "describe",
])
const properties = new Set([
  "then",
  "prototype",
  ...Object.getOwnPropertyNames(Object.prototype),
])

function segment(value: string, source?: string) {
  const simple =
    /^[A-Za-z_][a-zA-Z0-9_]*$/u.test(value) &&
    !value.includes("__") &&
    !properties.has(value)
  if (simple) {
    if (!source || (source === "mcp" && !protectedNames.has(value)))
      return value
    return value + "__" + source
  }
  const readable =
    value
      .replaceAll(/[^a-zA-Z0-9]+/gu, "_")
      .slice(0, 32)
      .replace(/^_+|_+$/gu, "") || "external"
  const prefix = /^[0-9]/u.test(readable) ? "_" + readable : readable
  const encoded = value.replaceAll(
    /[^a-zA-Z0-9]/g,
    (unit) => "_" + unit.charCodeAt(0).toString(16).padStart(4, "0"),
  )
  return prefix + "__" + (source ?? "op") + "_" + encoded
}

export function programToolPath(entry: ToolExecutionCatalogEntry) {
  const d = entry.descriptor
  if (d.source === "processor" && entry.program?.workspace)
    return "tools.workspace." + segment(entry.program.method)
  if (d.source === "tool" && !d.toolPackageId && d.callableAddress) {
    const builtIn = nativeOperations.get(d.callableAddress)
    if (builtIn) return builtIn
  }
  const owner =
    d.source === "mcp"
      ? d.serviceId
      : (d.toolPackageId ?? d.serviceId ?? d.pluginId ?? d.callableAddress)
  const group = segment(owner || d.source, d.source)
  const method = segment(entry.program?.method || d.toolName || entry.tool.name)
  return "tools." + group + "." + method
}
