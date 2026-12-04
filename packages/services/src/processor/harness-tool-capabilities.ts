import {
  type ToolAnnotations,
  ToolAnnotationsSchema,
} from "@outer/gate/contracts/callable-admission"
import { Data, Effect, Schema } from "effect"

export type { ToolAnnotations }

export const HARNESS_TOOL_CAPABILITY_MANIFEST_SCHEMA_VERSION =
  "outer.harness-tool-capability-manifest.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

export const HarnessToolEditsSchema = Schema.Union([
  Schema.Struct({ paths: Schema.NonEmptyArray(NonEmptyStringSchema) }),
  Schema.Struct({ patch: NonEmptyStringSchema }),
]).annotate({
  identifier: "HarnessToolEdits",
  description:
    "The arguments of a harness tool that name the files it changes, as file paths or as one patch, so Outer makes the Task's own copy of a Folder before the tool runs.",
})

export const HarnessToolReadsSchema = Schema.Struct({
  paths: Schema.NonEmptyArray(NonEmptyStringSchema),
}).annotate({
  identifier: "HarnessToolReads",
  description:
    "The arguments of a harness tool that name the files it reads, so a path that names a Folder's original files is read through the Task's own path for that Folder.",
})

export const HarnessToolCapabilitySchema = Schema.Struct({
  name: NonEmptyStringSchema,
  description: Schema.String,
  inputSchema: JsonRecordSchema,
  outputSchema: Schema.optional(JsonRecordSchema),
  annotations: ToolAnnotationsSchema,
  codeMode: Schema.optional(Schema.Literal(true)),
  callHints: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Each call names the tool it calls in tool, its app in app, its arguments in arguments and its hints, as an app tool does; those hints decide whether it asks, as an MCP call's do, and an approval for the Task holds for that app's tool; the declared annotations stand for a call that names no hints.",
  }),
  web: Schema.optional(Schema.Literal(true)),
  image: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "The tool makes or edits images, so while the harness keeps it for an Attempt the Attempt is offered no other image tool.",
  }),
  routes: Schema.optional(Schema.NonEmptyArray(NonEmptyStringSchema)).annotate({
    description:
      "The harness egress routes on which the harness has the tool, such as only its ChatGPT sign-in; absent, it has the tool on every route.",
  }),
  edits: Schema.optional(HarnessToolEditsSchema),
  reads: Schema.optional(HarnessToolReadsSchema),
})

export const HarnessToolCapabilityManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    HARNESS_TOOL_CAPABILITY_MANIFEST_SCHEMA_VERSION,
  ),
  harnessId: NonEmptyStringSchema,
  harnessVersion: NonEmptyStringSchema,
  runtimePackId: NonEmptyStringSchema,
  runtimePackVersion: NonEmptyStringSchema,
  runtimePackDigest: NonEmptyStringSchema,
  tools: Schema.Array(HarnessToolCapabilitySchema),
}).check(
  Schema.makeFilter((manifest) => {
    const names = new Set(manifest.tools.map((tool) => tool.name))
    return names.size === manifest.tools.length
      ? undefined
      : `Harness "${manifest.harnessId}" declares duplicate tool names.`
  }),
)

export type HarnessToolCapability = Schema.Schema.Type<
  typeof HarnessToolCapabilitySchema
>
export type HarnessToolCapabilityManifest = Schema.Schema.Type<
  typeof HarnessToolCapabilityManifestSchema
>

export const READ_ONLY_TOOL: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

export class HarnessToolCapabilityDiagnostic extends Data.TaggedError(
  "HarnessToolCapabilityDiagnostic",
)<{
  readonly code: "tool_disabled"
  readonly message: string
  readonly harnessId: string
  readonly toolName: string
}> {}

export function harnessNativeToolAddress(input: {
  readonly harnessId: string
  readonly toolName: string
}) {
  return `harness:${input.harnessId}:${input.toolName}`
}

export function assertHarnessToolInvocationAllowed(input: {
  readonly manifest: HarnessToolCapabilityManifest
  readonly tools: ReadonlyArray<string>
  readonly toolName: string
}): Effect.Effect<HarnessToolCapability, HarnessToolCapabilityDiagnostic> {
  const tool = input.tools.includes(input.toolName)
    ? input.manifest.tools.find(
        (candidate) => candidate.name === input.toolName,
      )
    : undefined
  return tool
    ? Effect.succeed(tool)
    : Effect.fail(
        new HarnessToolCapabilityDiagnostic({
          code: "tool_disabled",
          message: `Harness tool "${input.toolName}" is not among this Task's tools.`,
          harnessId: input.manifest.harnessId,
          toolName: input.toolName,
        }),
      )
}
