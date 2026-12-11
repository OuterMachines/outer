import {
  GatewayJsonValueSchema,
  type GatewayJsonObject,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import { Predicate, Schema } from "effect"

const utf8Decoder = new TextDecoder("utf-8", { fatal: true })
const utf8Encoder = new TextEncoder()
const decodeJsonValue = Schema.decodeUnknownSync(GatewayJsonValueSchema)

type PathBinding = {
  readonly from: string
  readonly to: string
}

function isGatewayJsonObject(
  value: GatewayJsonValue,
): value is GatewayJsonObject {
  return (
    value !== null &&
    !Predicate.isString(value) &&
    !Predicate.isNumber(value) &&
    !Predicate.isBoolean(value) &&
    !Array.isArray(value)
  )
}

function hasJsonEscapableChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x22 || code === 0x5c) return true
  }
  return false
}

function mayContainBinding(
  text: string,
  bindings: ReadonlyArray<PathBinding>,
): boolean {
  if (text.indexOf("\\/") !== -1 || text.indexOf("\\u") !== -1) return true
  let hasBackslash: boolean | undefined
  for (let i = 0; i < bindings.length; i += 1) {
    const from = bindings[i]!.from
    if (text.indexOf(from) !== -1) return true
    if (hasJsonEscapableChar(from)) {
      hasBackslash ??= text.indexOf("\\") !== -1
      if (hasBackslash) return true
    }
  }
  return false
}

export function rewriteExecutionCellFramePaths(input: {
  readonly payload: Uint8Array | undefined
  readonly bindings: ReadonlyArray<PathBinding>
}): Uint8Array | undefined {
  if (!input.payload || input.bindings.length === 0) return input.payload
  const bindings =
    input.bindings.length <= 1
      ? input.bindings
      : [...input.bindings].sort(
          (left, right) => right.from.length - left.from.length,
        )
  let text: string
  try {
    text = utf8Decoder.decode(input.payload)
  } catch {
    return input.payload
  }
  if (!mayContainBinding(text, bindings)) return input.payload
  const rewrite = (
    value: GatewayJsonValue,
    key?: string,
    parent?: GatewayJsonObject,
  ): GatewayJsonValue => {
    if (Predicate.isString(value)) {
      if (
        key === "targetPath" ||
        key === "logicalPath" ||
        key === "placePath" ||
        (key === "cwd" && parent?.kind === "folder_workspace")
      ) {
        return value
      }
      for (let i = 0; i < bindings.length; i += 1) {
        const binding = bindings[i]!
        if (value === binding.from || value.startsWith(`${binding.from}/`)) {
          return `${binding.to}${value.slice(binding.from.length)}`
        }
      }
      return value
    }
    if (Array.isArray(value)) {
      let changed = false
      const next: Array<GatewayJsonValue> = []
      for (let i = 0; i < value.length; i += 1) {
        const item = value[i]!
        const rewritten = rewrite(item)
        if (rewritten !== item) changed = true
        next.push(rewritten)
      }
      return changed ? next : value
    }
    if (!isGatewayJsonObject(value)) return value
    let changed = false
    const next: Record<string, GatewayJsonValue> = {}
    for (const [entryKey, entry] of Object.entries(value)) {
      const rewritten = rewrite(entry, entryKey, value)
      if (rewritten !== entry) changed = true
      next[entryKey] = rewritten
    }
    return changed ? next : value
  }
  try {
    const hasTrailingNewline = text.endsWith("\n")
    const lines = text.split("\n")
    if (hasTrailingNewline) lines.pop()
    let anyChanged = false
    const rewritten = lines.map((line) => {
      if (!line.trim() || !mayContainBinding(line, bindings)) return line
      const parsed = decodeJsonValue(JSON.parse(line))
      const next = rewrite(parsed)
      if (next === parsed) return line
      anyChanged = true
      return JSON.stringify(next)
    })
    if (!anyChanged) return input.payload
    return utf8Encoder.encode(
      `${rewritten.join("\n")}${hasTrailingNewline ? "\n" : ""}`,
    )
  } catch {
    return input.payload
  }
}
