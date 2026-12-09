import type { SandboxStreamEvent } from "@outer/services/sandbox"
import { Option, Predicate, Schema } from "effect"

export const FITTED_STREAM_EVENT_STRING_CHARACTERS = [
  1_048_576, 65_536, 4_096, 256,
] as const

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function leftOut(characters: number) {
  return `[${characters} more characters are left out of Outer's record of this call: it is larger than one message from the sandbox to Outer can carry.]`
}

function jsonContainerText(text: string) {
  const first = text.trimStart().at(0)
  return first === "{" || first === "["
    ? decodeJsonText(text)
    : Option.none<Schema.Json>()
}

function fittedText(text: string, keep: number): string {
  if (text.length <= keep) return text
  const container = jsonContainerText(text)
  if (Option.isSome(container))
    return `${JSON.stringify(fittedJson(container.value, keep))}${text.endsWith("\n") ? "\n" : ""}`
  return `${text.slice(0, keep)}\n\n${leftOut(text.length - keep)}`
}

export function fittedJson(value: Schema.Json, keep: number): Schema.Json {
  if (Predicate.isString(value)) return fittedText(value, keep)
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map((item) => fittedJson(item, keep))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, fittedJson(item, keep)]),
  )
}

export function streamEventJson(event: SandboxStreamEvent) {
  return decodeJsonText(JSON.stringify(event))
}
