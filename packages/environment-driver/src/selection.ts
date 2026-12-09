import { selectJson as selectJsonValue } from "@outer/api-client/selection"
import { Effect, Predicate, Schema } from "effect"
import {
  driverError,
  type ApiInvocationSchema,
} from "#environment-driver/contracts"

function isJsonObject(value: Schema.Json): value is Schema.JsonObject {
  return Predicate.isObject(value) && !Array.isArray(value)
}

export function selectJson(value: Schema.Json, pointer: string, from?: number) {
  return selectJsonValue(value, pointer, from).pipe(
    Effect.mapError((failure) => driverError(failure.reason, failure.message)),
  )
}

export function selectApiResult(
  value: Schema.Json,
  selection: Pick<
    typeof ApiInvocationSchema.Type,
    "select" | "from" | "filter"
  >,
) {
  return Effect.gen(function* () {
    if (selection.select === undefined && selection.from !== undefined)
      return yield* driverError(
        "invalid_input",
        "from pages the first * of select, and no select is given.",
      )
    const selected =
      selection.select === undefined
        ? value
        : yield* selectJson(value, selection.select, selection.from)
    const filter = selection.filter
    if (filter === undefined) return selected
    if (!Array.isArray(selected))
      return yield* driverError(
        "invalid_input",
        "An API result filter requires a selected list.",
      )
    const same = Schema.toEquivalence(Schema.Json)
    return yield* Effect.filter(selected, (item) =>
      selectJson(item, filter.pointer).pipe(
        Effect.map((found) => same(found, filter.equals)),
      ),
    )
  })
}

export function requestComponents(
  schema: Schema.Json,
  components: Readonly<Record<string, Schema.Json>>,
) {
  return Effect.gen(function* () {
    const selected = new Map<string, Schema.Json>()
    const visit = (value: Schema.Json): void => {
      if (Array.isArray(value)) {
        for (const child of value) visit(child)
        return
      }
      if (!isJsonObject(value)) return
      const ref = value.$ref
      if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) {
        const name = ref.slice("#/components/schemas/".length)
        const component = Object.hasOwn(components, name)
          ? components[name]
          : undefined
        if (
          component !== undefined &&
          !selected.has(name) &&
          selected.size < 256
        ) {
          selected.set(name, component)
          visit(component)
        }
      }
      for (const child of Object.values(value)) visit(child)
    }
    visit(schema)
    if (selected.size >= 256)
      return yield* driverError(
        "limit_exceeded",
        "The request schema exceeds the component limit.",
      )
    return Object.fromEntries(selected)
  })
}
