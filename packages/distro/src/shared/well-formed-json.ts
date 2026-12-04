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

export function mayHoldLoneSurrogate(json: string) {
  return json.includes("\\ud") || json.includes("\\uD")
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
