import { Schema } from "effect"

import { Protocol } from "../protocol/index.js"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const RendererKeySchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_.:-]{1,128}$/),
)
export const ToolUiRendererCacheKeySchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{16,64}$/),
)
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
export const ToolUiRendererProtocolRefSchema = Schema.Struct({
  id: Schema.Literal("outer.tool-ui-renderer"),
  version: Schema.Literal("1.0.0"),
  range: Schema.optional(Schema.Literal("^1.0.0")),
})

export const ToolUiRendererEntrySchema = Schema.Struct({
  rendererKey: RendererKeySchema,
  description: Schema.optional(NonEmptyTrimmedString),
})
export type ToolUiRendererEntry = Schema.Schema.Type<
  typeof ToolUiRendererEntrySchema
>

function duplicateRendererKey(
  renderers: ReadonlyArray<ToolUiRendererEntry>,
): string | undefined {
  const seen = new Set<string>()
  for (const renderer of renderers) {
    if (seen.has(renderer.rendererKey)) {
      return `Duplicate tool-UI renderer key "${renderer.rendererKey}".`
    }
    seen.add(renderer.rendererKey)
  }
  return undefined
}

export const ToolUiRendererEntriesSchema = Schema.Array(
  ToolUiRendererEntrySchema,
)
  .check(Schema.isMinLength(1))
  .check(Schema.makeFilter(duplicateRendererKey))

export const ToolUiRendererManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  protocol: ToolUiRendererProtocolRefSchema,
  pluginId: NonEmptyTrimmedString,
  cacheKey: ToolUiRendererCacheKeySchema,
  entryUrl: NonEmptyTrimmedString,
  renderers: ToolUiRendererEntriesSchema,
  settings: Schema.optional(UnknownRecordSchema),
})
export type ToolUiRendererManifest = Schema.Schema.Type<
  typeof ToolUiRendererManifestSchema
>

export const ToolUiRendererModuleSchema = Schema.Struct({
  renderers: Schema.Record(RendererKeySchema, Schema.Unknown),
})
export type ToolUiRendererModule = Schema.Schema.Type<
  typeof ToolUiRendererModuleSchema
>

export const ToolUiRendererDescribeResultSchema = Schema.Struct({
  manifest: ToolUiRendererManifestSchema,
})
export type ToolUiRendererDescribeResult = Schema.Schema.Type<
  typeof ToolUiRendererDescribeResultSchema
>

export const decodeToolUiRendererManifest = Schema.decodeUnknownSync(
  ToolUiRendererManifestSchema,
)
export const decodeToolUiRendererManifestOption = Schema.decodeUnknownOption(
  ToolUiRendererManifestSchema,
)
export const decodeToolUiRendererModuleOption = Schema.decodeUnknownOption(
  ToolUiRendererModuleSchema,
)

export const ToolUiRendererProtocol = Protocol.make({
  id: "outer.tool-ui-renderer",
  version: "1.0.0",
  summary:
    "Describes plugin-provided renderer-process tool UI modules and manifests.",
  operations: {
    describe: {
      summary: "Describe the renderer manifest this provider serves.",
      request: Schema.Void,
      response: ToolUiRendererDescribeResultSchema,
    },
  },
  settings: Schema.NullOr(UnknownRecordSchema),
  authority: [
    {
      kind: "provider_right",
      protocol: "outer.tool-ui-renderer",
    },
  ],
})
