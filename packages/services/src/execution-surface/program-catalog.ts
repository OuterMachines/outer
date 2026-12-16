import { Schema, Option } from "effect"
import {
  completedToolContent,
  completedToolReceipt,
  nativeProgramOperations,
  type NativeProgramOperation,
  type ProgramAccess,
} from "#services/execution-surface/program-builtins"
import {
  type ToolExecutionCatalogEntry,
  type ToolExecutionDescriptor,
  ToolExecutionJsonSchema,
  ToolExecutionOpaqueJsonSchema,
  getExecutionSurfaceToolInputJsonSchema,
  getExecutionSurfaceToolOutputJsonSchema,
  programToolPath,
  toolExecutionJsonSchemaToTypeScript,
} from "#services/execution-surface/runtime"

export type { ProgramAccess } from "#services/execution-surface/program-builtins"

export type ProgramOperation =
  | {
      readonly path: string
      readonly entry: ToolExecutionCatalogEntry
      readonly native?: never
    }
  | {
      readonly path: string
      readonly native: NativeProgramOperation
      readonly entry?: never
    }

export function programOperationIndex(
  catalog: readonly ToolExecutionCatalogEntry[],
  withdrawn: ReadonlySet<string>,
  access: ProgramAccess,
) {
  const index = new Map<string, ProgramOperation>()
  const ambiguous = new Set<string>()
  for (const entry of catalog) {
    const path = programToolPath(entry)
    if (index.has(path)) {
      ambiguous.add(path)
      continue
    }
    index.set(path, { path, entry })
  }
  for (const [path, { entry }] of index) {
    const address = entry?.descriptor.callableAddress
    if (ambiguous.has(path) || (address && withdrawn.has(address)))
      index.delete(path)
  }
  for (const native of nativeProgramOperations(access, new Set(index.keys())))
    index.set(native.path, { path: native.path, native })
  return index
}

export function programNamespace(path: string) {
  return path.slice("tools.".length).split(".", 1)[0]!
}

export function programNamespaces(
  index: ReadonlyMap<string, ProgramOperation>,
) {
  const counts = new Map<string, number>()
  for (const path of index.keys()) {
    const namespace = programNamespace(path)
    counts.set(namespace, (counts.get(namespace) ?? 0) + 1)
  }
  return [...counts.keys()]
    .sort()
    .map((namespace) => ({ namespace, count: counts.get(namespace)! }))
}

function concise(type: string) {
  return type.replaceAll(/\s*\n\s*/gu, " ").trim()
}
export function programSignature(d: ToolExecutionDescriptor) {
  const stream = d.path === "tools.tasks.asCompleted"
  const optional = d.path === "tools.search" || d.path === "tools.volumes.list"
  return (
    d.path +
    "(" +
    (stream ? "handles" : optional ? "input?" : "input") +
    ": " +
    concise(d.inputTypeScript) +
    "): " +
    (stream ? "AsyncIterable" : "Promise") +
    "<" +
    concise(d.outputTypeScript) +
    ">"
  )
}
function declared(schema: ToolExecutionJsonSchema | undefined) {
  return schema ? ("declared" as const) : ("opaque" as const)
}
const fields = Schema.decodeUnknownOption(ToolExecutionJsonSchema)
function expanded(document: ToolExecutionJsonSchema) {
  const active = new Set<string>()
  let remaining = 2048
  function expand(
    value: ToolExecutionJsonSchema[string],
    depth: number,
  ): ToolExecutionJsonSchema[string] {
    if (depth > 24 || --remaining < 0) return {}
    const parsed = fields(value)
    if (Option.isNone(parsed)) return value
    const item = parsed.value
    const ref = item.$ref
    if (typeof ref === "string") {
      if (!ref.startsWith("#/") || active.has(ref)) return {}
      let target: ToolExecutionJsonSchema[string] = document
      for (const k of ref.slice(2).split("/")) {
        const key = k.replaceAll("~1", "/").replaceAll("~0", "~")
        const parent = fields(target)
        if (Option.isNone(parent) || !Object.hasOwn(parent.value, key))
          return {}
        target = parent.value[key]
      }
      active.add(ref)
      const full = expand(target, depth + 1)
      active.delete(ref)
      return full
    }
    const result = { ...item }
    const properties = fields(item.properties)
    if (Option.isSome(properties))
      result.properties = Object.fromEntries(
        Object.entries(properties.value).map(([name, prop]) => [
          name,
          expand(prop, depth + 1),
        ]),
      )
    for (const key of ["items", "additionalProperties"]) {
      if (item[key] !== undefined) result[key] = expand(item[key], depth + 1)
    }
    for (const key of ["prefixItems", "anyOf", "allOf", "oneOf"]) {
      const list = item[key]
      if (Array.isArray(list))
        result[key] = list.map((child) => expand(child, depth + 1))
    }
    return result
  }
  return expand(document, 0)
}

function typeOf(document: ToolExecutionJsonSchema | undefined) {
  return document
    ? toolExecutionJsonSchemaToTypeScript(expanded(document))
    : "unknown"
}

function programOutput(
  entry: ToolExecutionCatalogEntry,
): ToolExecutionJsonSchema | undefined {
  const result = entry.program?.result
  if (!entry.program?.returnsJob)
    return result?.schema ?? getExecutionSurfaceToolOutputJsonSchema(entry.tool)
  return {
    type: "object",
    required: ["content", "details"],
    properties: {
      content: expanded(completedToolContent),
      details: {
        type: "object",
        required: result ? ["job", "structuredContent"] : ["job"],
        properties: {
          job: expanded(completedToolReceipt),
          structuredContent: result ? expanded(result.schema) : {},
        },
      },
    },
  }
}

export function operationDescriptor(
  op: ProgramOperation,
): ToolExecutionDescriptor {
  const { path, entry, native } = op
  const input = entry
    ? getExecutionSurfaceToolInputJsonSchema(entry.tool)
    : native.inputSchema
  const output = entry ? programOutput(entry) : native.outputSchema
  const inputTypeScript = typeOf(input)
  const outputTypeScript = typeOf(output)
  const namespace = path.substring(0, path.lastIndexOf("."))
  const name = path.slice(namespace.length + 1)
  const d = entry?.descriptor
  const resultType =
    (native?.stream ? "AsyncIterable" : "Promise") +
    "<" +
    outputTypeScript +
    ">"
  const invocation = "(input: " + inputTypeScript + ") => " + resultType
  const nested = path
    .split(".")
    .slice(1)
    .reduceRight(
      (type, prop) => "{ readonly " + prop + ": " + type + " }",
      invocation,
    )
  return {
    name,
    path,
    callablePath: path,
    namespace,
    source: d?.source ?? "service",
    ...(d?.callableAddress && { callableAddress: d.callableAddress }),
    ...(d?.pluginId && { pluginId: d.pluginId }),
    ...(d?.toolPackageId && { toolPackageId: d.toolPackageId }),
    ...(d?.serviceId && { serviceId: d.serviceId }),
    ...(native && { serviceId: "outer" }),
    toolName: name,
    displayName: d?.displayName ?? name,
    description: entry ? (entry.tool.description ?? "") : native.description,
    inputSchema: input ?? ToolExecutionOpaqueJsonSchema,
    outputSchema: output ?? ToolExecutionOpaqueJsonSchema,
    inputSchemaQuality: declared(input),
    outputSchemaQuality: declared(output),
    inputTypeScript,
    outputTypeScript,
    typeScriptDefinitions: "declare const tools: " + nested + ";",
    examples: [
      native?.stream
        ? "for await (const child of " + path + "(handles)) { /* ... */ }"
        : "const result = await " + path + "(input)",
    ],
    effects: native?.effects ?? entry?.tool.effects ?? "unknown",
    approvalHints: entry?.tool.accessHints?.map((h) => ({ ...h })) ?? [],
    listed: d?.exposure !== "search",
  }
}

export function programDescriptors(
  index: ReadonlyMap<string, ProgramOperation>,
) {
  return [...index.values()].map(operationDescriptor)
}
