import { Effect, Schema } from "effect"

export const PluginRequirementsSchema = Schema.Struct({
  requiresPlugins: Schema.optional(
    Schema.Array(
      Schema.NonEmptyString.check(
        Schema.makeFilter((id) =>
          id.trim() === id
            ? undefined
            : "Plugin IDs must not contain surrounding whitespace.",
        ),
      ),
    ).check(
      Schema.makeFilter((ids) =>
        new Set(ids).size === ids.length
          ? undefined
          : "A plugin may require each plugin only once.",
      ),
    ),
  ),
})

export type PluginRequirements = typeof PluginRequirementsSchema.Type

export function decodePluginRequirements(
  input: PluginRequirements & { readonly id: string },
) {
  return Schema.decodeUnknownEffect(
    PluginRequirementsSchema.check(
      Schema.makeFilter((requirements) =>
        requirements.requiresPlugins?.includes(input.id)
          ? "A plugin cannot require itself."
          : undefined,
      ),
    ),
  )({ requiresPlugins: input.requiresPlugins }).pipe(
    Effect.map((requirements) =>
      requirements.requiresPlugins === undefined ? {} : requirements,
    ),
  )
}
