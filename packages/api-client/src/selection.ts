import { Effect, Predicate, Schema } from "effect"

export class JsonSelectionError extends Schema.TaggedError<JsonSelectionError>()(
  "JsonSelectionError",
  {
    reason: Schema.Literals(["invalid_input", "limit_exceeded"]),
    message: Schema.String,
  },
) {}

function isJsonObject(value: Schema.Json): value is Schema.JsonObject {
  return Predicate.isObject(value) && !Array.isArray(value)
}

const SELECTED_ITEMS = 500

export function selectJson(value: Schema.Json, pointer: string, from?: number) {
  const segments =
    pointer === ""
      ? []
      : pointer
          .slice(1)
          .split("/")
          .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
  const paged = segments.indexOf("*")
  if (from !== undefined && paged === -1)
    return Effect.fail(
      new JsonSelectionError({
        reason: "invalid_input",
        message: `from pages the first * of a pointer, and ${pointer} has none.`,
      }),
    )
  const visit = (
    current: Schema.Json,
    index: number,
  ): Effect.Effect<Schema.Json, JsonSelectionError> => {
    const key = segments[index]
    if (key === undefined) return Effect.succeed(current)
    if (key === "*" && Array.isArray(current)) {
      const page =
        from !== undefined && index === paged
          ? current.slice(from, from + SELECTED_ITEMS)
          : current
      return page.length > SELECTED_ITEMS
        ? Effect.fail(
            new JsonSelectionError({
              reason: "limit_exceeded",
              message: `The pointer ${pointer} selects ${page.length} items with *, more than its limit of ${SELECTED_ITEMS}; narrow the selection or page its first * with from.`,
            }),
          )
        : Effect.forEach(page, (entry) => visit(entry, index + 1))
    }
    if (Array.isArray(current))
      return visit(current[Number(key)] ?? null, index + 1)
    if (isJsonObject(current))
      return visit(
        Object.hasOwn(current, key) ? (current[key] ?? null) : null,
        index + 1,
      )
    return Effect.succeed(null)
  }
  return visit(value, 0)
}
