import type { CanonicalJsonInput } from "@outer/utils/canonical-json"
import { type TextRepair, wellFormedValue } from "@outer/utils/well-formed-text"
import { Option, Schema } from "effect"

type WellFormedJson = {
  readonly value: CanonicalJsonInput
  readonly repairedCharacters: number
}

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
)

function hasLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1
      } else {
        return true
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

export function mayHoldLoneSurrogate(json: string) {
  return (
    json.includes("\\ud") || json.includes("\\uD") || hasLoneSurrogate(json)
  )
}

export function wellFormedJsonValue(value: CanonicalJsonInput): WellFormedJson {
  const repair: TextRepair = { characters: 0 }
  const repaired = wellFormedValue(value, repair)
  return { value: repaired, repairedCharacters: repair.characters }
}

export function decodeWellFormedJson(
  json: string,
): Option.Option<WellFormedJson> {
  return Option.map(decodeJsonText(json), (value) =>
    mayHoldLoneSurrogate(json)
      ? wellFormedJsonValue(value)
      : { value, repairedCharacters: 0 },
  )
}
