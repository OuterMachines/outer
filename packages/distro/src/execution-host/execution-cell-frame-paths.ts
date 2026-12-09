import {
  GatewayJsonObjectSchema,
  GatewayJsonValueSchema,
  type GatewayJsonObject,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import { Option, Predicate, Schema } from "effect"

function record(value: unknown): GatewayJsonObject {
  const decoded = Schema.decodeUnknownOption(GatewayJsonObjectSchema)(value)
  return Option.getOrElse(decoded, () => ({}))
}

export function rewriteExecutionCellFramePaths(input: {
  readonly payload: Uint8Array | undefined
  readonly bindings: ReadonlyArray<{
    readonly from: string
    readonly to: string
  }>
}): Uint8Array | undefined {
  if (!input.payload || input.bindings.length === 0) return input.payload
  const bindings = [...input.bindings].sort(
    (left, right) => right.from.length - left.from.length,
  )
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
        (key === "cwd" && record(parent).kind === "folder_workspace")
      ) {
        return value
      }
      for (const binding of bindings) {
        if (value === binding.from || value.startsWith(`${binding.from}/`)) {
          return `${binding.to}${value.slice(binding.from.length)}`
        }
      }
      return value
    }
    if (Array.isArray(value)) return value.map((entry) => rewrite(entry))
    if (!Schema.is(GatewayJsonObjectSchema)(value)) return value
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        rewrite(
          Schema.decodeUnknownSync(GatewayJsonValueSchema)(entry),
          key,
          value,
        ),
      ]),
    )
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(input.payload)
    const hasTrailingNewline = text.endsWith("\n")
    const lines = text.split("\n")
    if (hasTrailingNewline) lines.pop()
    const rewritten = lines.map((line) => {
      if (!line.trim()) return line
      return JSON.stringify(
        rewrite(
          Schema.decodeUnknownSync(GatewayJsonValueSchema)(JSON.parse(line)),
        ),
      )
    })
    return new TextEncoder().encode(
      `${rewritten.join("\n")}${hasTrailingNewline ? "\n" : ""}`,
    )
  } catch {
    return input.payload
  }
}
