import { Predicate } from "effect"
import type { TriggerJsonValue } from "#services/trigger/protocol"

export type ExtractedTriggerPath = {
  readonly present: boolean
  readonly values: ReadonlyArray<TriggerJsonValue>
}

export function extractTriggerPayloadPath(
  payload: TriggerJsonValue,
  path: string,
): ExtractedTriggerPath {
  let current: ReadonlyArray<TriggerJsonValue> = [payload]
  for (const rawSegment of path.split(".")) {
    const traversesArray = rawSegment.endsWith("[]")
    const segment = traversesArray
      ? rawSegment.slice(0, rawSegment.length - 2)
      : rawSegment
    const next: TriggerJsonValue[] = []
    let present = false
    for (const value of current) {
      if (
        value === null ||
        !Predicate.isObject(value) ||
        Array.isArray(value) ||
        !Object.hasOwn(value, segment)
      ) {
        continue
      }
      present = true
      // SAFETY: TriggerJsonValue objects recursively contain only TriggerJsonValue entries.
      const triggerRecord = value as Readonly<Record<string, TriggerJsonValue>>
      const child = triggerRecord[segment]
      if (child === undefined) continue
      if (traversesArray) {
        if (Array.isArray(child)) next.push(...child)
      } else {
        next.push(child)
      }
    }
    if (!present) return { present: false, values: [] }
    current = next
  }
  return { present: true, values: current }
}
