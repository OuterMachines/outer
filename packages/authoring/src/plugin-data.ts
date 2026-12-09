import type { PromptContribution } from "@outer/gate/contracts"
import type { PluginDataOperation } from "@outer/gate/contracts/plugin-data"
import { Effect, Schema } from "effect"

export type PluginDataCall = (
  operation: PluginDataOperation,
  input: Schema.Json,
) => Promise<Schema.Json>

export type PluginPromptContext = {
  readonly data: PluginDataCall
  readonly tools: ReadonlyArray<string>
}

export type PluginPromptSections = (
  context: PluginPromptContext,
) => Promise<ReadonlyArray<PromptContribution>>

export const PluginSpaceDataSchema = Schema.Struct({
  spaceId: Schema.String,
  shared: Schema.Boolean,
  personId: Schema.String,
  mainSpaceId: Schema.NullOr(Schema.String),
  isMain: Schema.Boolean,
  options: Schema.JsonObject,
  maintenance: Schema.Boolean,
  writable: Schema.Boolean,
})

export const PluginHistoryDataSchema = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Json)),
  truncated: Schema.Boolean,
})

export function pluginData<A, I>(
  data: PluginDataCall,
  operation: PluginDataOperation,
  input: Parameters<PluginDataCall>[1],
  schema: Schema.Codec<A, I>,
) {
  return Effect.tryPromise({
    try: () => data(operation, input),
    catch: (cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(schema)))
}
