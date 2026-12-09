import { Context, Effect } from "effect"

type McpListingProgress = {
  readonly reached: (step: string) => Effect.Effect<void>
}

export const McpListingProgressContext = Context.Reference<McpListingProgress>(
  "@outer/distro/McpListingProgress",
  { defaultValue: () => ({ reached: () => Effect.void }) },
)

export const mcpListingReached = (step: string) =>
  Effect.gen(function* () {
    const progress = yield* McpListingProgressContext
    yield* progress.reached(step)
  })
