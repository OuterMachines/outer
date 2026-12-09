import type { McpToolAnnotationHints } from "@outer/gate/contracts/callable-admission"
import type { ManagedMcpServerTool } from "@outer/gate/contracts/mcp"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Option, Predicate, Schema, type Types } from "effect"

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
type JsonObject = Schema.Schema.Type<typeof JsonObjectSchema>
const decodeJsonObject = Schema.decodeUnknownOption(JsonObjectSchema)
const decodeStringArray = Schema.decodeUnknownOption(
  Schema.Array(Schema.String),
)
const decodeTypeValue = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
)

const SYSTEM_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["darwin", "macOS"],
  ["linux", "Linux"],
  ["windows", "Windows"],
]

type TargetMcpTools = {
  readonly target: string
  readonly tools: ReadonlyArray<ManagedMcpServerTool>
}

export function systemLabelOfTarget(target: string): string {
  const [prefix = target] = target.split("-")
  return (
    SYSTEM_LABELS.find(([candidate]) => candidate === prefix)?.[1] ??
    (prefix.length > 0 ? prefix : target)
  )
}

function uniqueStrings(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>()
  const result: Array<string> = []
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

function appendSentence(base: string | undefined, sentence: string): string {
  const trimmed = base?.trim() ?? ""
  if (trimmed.length === 0) return sentence
  const separator = /[.!?]$/u.test(trimmed) ? " " : ". "
  return `${trimmed}${separator}${sentence}`
}

function appendParenNote(base: string | undefined, note: string): string {
  const trimmed = base?.trim() ?? ""
  return trimmed.length === 0 ? note : `${trimmed} ${note}`
}

function jsonTypesOf(value: Schema.Json | undefined): ReadonlyArray<string> {
  return Option.match(decodeTypeValue(value), {
    onNone: () => [],
    onSome: (decoded) => (Predicate.isString(decoded) ? [decoded] : decoded),
  })
}

function propertiesOf(schema: ManagedMcpServerTool["inputSchema"]): JsonObject {
  return Option.getOrElse(
    decodeJsonObject(schema.properties),
    (): JsonObject => ({}),
  )
}

function requiredOf(
  schema: ManagedMcpServerTool["inputSchema"],
): ReadonlyArray<string> {
  return Option.getOrElse(
    decodeStringArray(schema.required),
    (): ReadonlyArray<string> => [],
  )
}

type ToolVariant = {
  readonly system: string
  readonly tool: ManagedMcpServerTool
  readonly schemaKey: string
}

function mergeInputSchemas(
  variants: ReadonlyArray<ToolVariant>,
  toolSystems: ReadonlyArray<string>,
): ManagedMcpServerTool["inputSchema"] {
  const parsed = variants.map((variant) => ({
    system: variant.system,
    schema: variant.tool.inputSchema,
    properties: propertiesOf(variant.tool.inputSchema),
    required: new Set(requiredOf(variant.tool.inputSchema)),
  }))
  const propertyNames = uniqueStrings(
    parsed.flatMap((entry) => Object.keys(entry.properties)),
  )
  const mergedPropertyEntries: Array<readonly [string, Schema.Json]> = []
  for (const name of propertyNames) {
    const holders = parsed.filter((entry) => name in entry.properties)
    const propSystems = uniqueStrings(holders.map((entry) => entry.system))
    const reqSystems = uniqueStrings(
      holders
        .filter((entry) => entry.required.has(name))
        .map((entry) => entry.system),
    )
    const firstValue = holders[0]?.properties[name]
    const firstRecord = Option.getOrUndefined(decodeJsonObject(firstValue))
    if (firstRecord === undefined) {
      if (firstValue !== undefined)
        mergedPropertyEntries.push([name, firstValue])
      continue
    }
    const entries = new Map<string, Schema.Json>(Object.entries(firstRecord))
    const types = uniqueStrings(
      holders.flatMap((entry) => {
        const record = Option.getOrUndefined(
          decodeJsonObject(entry.properties[name]),
        )
        return jsonTypesOf(record?.type)
      }),
    )
    if (types.length === 1 && types[0] !== undefined)
      entries.set("type", types[0])
    else if (types.length > 1) entries.set("type", [...types])
    const notes: Array<string> = []
    if (toolSystems.length > 1 && propSystems.length < toolSystems.length)
      notes.push(`(${propSystems.join(", ")} only)`)
    if (reqSystems.length > 0 && reqSystems.length < propSystems.length)
      notes.push(`(required on ${reqSystems.join(", ")})`)
    if (notes.length > 0) {
      const current = entries.get("description")
      entries.set(
        "description",
        appendParenNote(
          Predicate.isString(current) ? current : undefined,
          notes.join(" "),
        ),
      )
    }
    mergedPropertyEntries.push([name, Object.fromEntries(entries)])
  }
  const mergedRequired = propertyNames.filter((name) =>
    parsed.every((entry) => entry.required.has(name)),
  )
  const firstSchema = Option.getOrElse(
    decodeJsonObject(parsed[0]?.schema),
    (): JsonObject => ({}),
  )
  const mergedEntries = new Map<string, Schema.Json>(
    Object.entries(firstSchema),
  )
  const additionalValues = parsed.map((entry) => {
    const value = entry.schema.additionalProperties
    return value === undefined ? undefined : canonicalJson(value)
  })
  if (additionalValues.some((value) => value !== additionalValues[0]))
    mergedEntries.delete("additionalProperties")
  if (propertyNames.length > 0 || mergedEntries.get("type") === "object") {
    mergedEntries.set("type", "object")
    mergedEntries.set("properties", Object.fromEntries(mergedPropertyEntries))
  }
  if (mergedRequired.length > 0)
    mergedEntries.set("required", [...mergedRequired])
  else mergedEntries.delete("required")
  return Object.fromEntries(mergedEntries)
}

function mergeAnnotations(
  variants: ReadonlyArray<ToolVariant>,
): McpToolAnnotationHints | undefined {
  const present = variants.flatMap((variant) =>
    variant.tool.annotations === undefined ? [] : [variant.tool.annotations],
  )
  if (present.length === 0) return undefined
  const merged: Types.Mutable<McpToolAnnotationHints> = {}
  if (present.some((entry) => entry.readOnlyHint !== undefined))
    merged.readOnlyHint = variants.every(
      (variant) => variant.tool.annotations?.readOnlyHint === true,
    )
  if (present.some((entry) => entry.destructiveHint === true))
    merged.destructiveHint = true
  else if (
    present.length === variants.length &&
    present.every((entry) => entry.destructiveHint === false)
  )
    merged.destructiveHint = false
  if (
    present.length === variants.length &&
    present.every((entry) => entry.idempotentHint === true)
  )
    merged.idempotentHint = true
  else if (present.some((entry) => entry.idempotentHint === false))
    merged.idempotentHint = false
  if (present.some((entry) => entry.openWorldHint === true))
    merged.openWorldHint = true
  else if (
    present.length === variants.length &&
    present.every((entry) => entry.openWorldHint === false)
  )
    merged.openWorldHint = false
  return Object.keys(merged).length > 0 ? merged : undefined
}

export function mergeTargetMcpTools(
  entries: ReadonlyArray<TargetMcpTools>,
): ReadonlyArray<ManagedMcpServerTool> {
  const populated = entries.filter((entry) => entry.tools.length > 0)
  if (populated.length === 0) return []
  const allSystems = uniqueStrings(
    populated.map((entry) => systemLabelOfTarget(entry.target)),
  )
  const order: Array<string> = []
  const byName = new Map<string, Array<ToolVariant>>()
  for (const entry of populated) {
    const system = systemLabelOfTarget(entry.target)
    for (const tool of entry.tools) {
      const schemaKey = canonicalJson(tool.inputSchema)
      let list = byName.get(tool.name)
      if (list === undefined) {
        list = []
        byName.set(tool.name, list)
        order.push(tool.name)
      }
      if (
        !list.some(
          (existing) =>
            existing.system === system && existing.schemaKey === schemaKey,
        )
      )
        list.push({ system, tool, schemaKey })
    }
  }
  return order.flatMap((name) => {
    const variants = byName.get(name)
    const first = variants?.[0]
    if (variants === undefined || first === undefined) return []
    const toolSystems = uniqueStrings(variants.map((variant) => variant.system))
    const distinctSchemas = new Set(
      variants.map((variant) => variant.schemaKey),
    )
    const subsetOnly =
      allSystems.length > 1 && toolSystems.length < allSystems.length
    const schemasDiffer = distinctSchemas.size > 1
    if (!subsetOnly && !schemasDiffer && variants.length === 1)
      return [first.tool]
    const merged: Types.Mutable<ManagedMcpServerTool> = {
      name: first.tool.name,
      inputSchema: schemasDiffer
        ? mergeInputSchemas(variants, toolSystems)
        : { ...first.tool.inputSchema },
    }
    let description = first.tool.description
    if (subsetOnly)
      description = appendSentence(
        description,
        `Available on ${toolSystems.join(", ")} only.`,
      )
    if (schemasDiffer && toolSystems.length > 1)
      description = appendSentence(
        description,
        `Arguments vary by system (${toolSystems.join(", ")}); pass only arguments supported on the target place's system.`,
      )
    if (description !== undefined) merged.description = description
    if (first.tool.outputSchema !== undefined)
      merged.outputSchema = first.tool.outputSchema
    const annotations = mergeAnnotations(variants)
    if (annotations !== undefined) merged.annotations = annotations
    if (variants.every((variant) => variant.tool.internal === true))
      merged.internal = true
    if (variants.some((variant) => variant.tool.web === true)) merged.web = true
    if (variants.some((variant) => variant.tool.transcription === true))
      merged.transcription = true
    if (variants.some((variant) => variant.tool.image === true))
      merged.image = true
    return [merged]
  })
}

export function acceptedArgumentsSummary(
  inputSchema: JsonObject,
): string | undefined {
  const properties = Object.keys(propertiesOf(inputSchema))
  const required = requiredOf(inputSchema)
  if (properties.length === 0 && required.length === 0) return undefined
  const accepted = properties.length === 0 ? "none" : properties.join(", ")
  return required.length === 0
    ? accepted
    : `${accepted} (required: ${required.join(", ")})`
}
