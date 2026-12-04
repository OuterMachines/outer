import type { ModelEgressRateLimit } from "@outer/services/model"
import { Option, Schema } from "effect"

const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)
const record = Schema.is(Schema.Record(Schema.String, Schema.Json))
function atPath(
  value: Schema.Json | undefined,
  path: ReadonlyArray<string>,
): Schema.Json | undefined {
  let current = value
  for (const segment of path) {
    if (!record(current) || !Object.hasOwn(current, segment)) return undefined
    current = current[segment]
  }
  return current
}

export function usageLimitResetsAt(input: {
  readonly status: number
  readonly headers: Headers
  readonly body: string
  readonly now: Date
  readonly declaration: ModelEgressRateLimit | undefined
}): string | undefined {
  if (input.status !== 429) return undefined
  const decoded = decodeBody(input.body)
  const body = Option.getOrUndefined(decoded)
  for (const rule of input.declaration ?? []) {
    const value =
      rule.source === "header"
        ? input.headers.get(rule.name)
        : atPath(body, rule.path)
    const matches =
      rule.when === undefined ||
      (rule.source === "header"
        ? input.headers.get(rule.when.name) === rule.when.equals
        : atPath(body, rule.when.path) === rule.when.equals)
    if (!matches || (typeof value !== "number" && typeof value !== "string"))
      continue
    if (typeof value === "string" && !/^\d+(?:\.\d+)?$/u.test(value.trim()))
      continue
    const numeric = Number(value)
    if (!Number.isFinite(numeric) || numeric < 0) continue
    const millis =
      rule.units === "epoch_milliseconds"
        ? numeric
        : numeric * 1000 +
          (rule.units === "delay_seconds" ? input.now.getTime() : 0)
    const at = new Date(millis)
    if (!Number.isNaN(at.getTime())) return at.toISOString()
  }
  return undefined
}
