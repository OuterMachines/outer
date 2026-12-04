import { type ProcessorToolDefinition, tool } from "@outer/processor"
import type { RunnerHostProviderCallPayload } from "@outer/services/sandbox"
import { Option, Schema } from "effect"
import type { SandboxRunInput } from "../types/index.js"
import type { RunnerHostBridgeApi } from "./host-bridge.js"

interface RunnerToolPackageEntry {
  toolPackageId: string
  toolPackageDisplayName: string
  toolName: string
  tool: ProcessorToolDefinition
}

const HOST_SERVICE_TOOL_PACKAGE_ID = "outer.host.service-tools"
const HOST_SERVICE_TOOL_PACKAGE_DISPLAY_NAME = "Host Service Tools"
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

const HostServiceToolTargetSchema = Schema.Struct({
  kind: Schema.Literals([
    "workspace",
    "transcription",
    "processor",
    "evidenceSearchProvider",
    "managedMcp",
    "managedApp",
    "provider",
  ]),
  providerId: Schema.String,
})

const HostServiceToolDescriptorSchema = Schema.Struct({
  name: Schema.String,
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  inputSchema: Schema.optional(Schema.String),
  source: Schema.Unknown,
  scopeKey: Schema.String,
  target: HostServiceToolTargetSchema,
  operation: Schema.String,
  inputDefaults: Schema.optional(UnknownRecord),
  lockedInputDefaults: Schema.optional(Schema.Array(Schema.String)),
  context: Schema.optional(UnknownRecord),
  effects: Schema.optional(
    Schema.Literals(["read_only", "mutating", "streaming", "unknown"]),
  ),
})

const HostServiceToolManifestSchema = Schema.Struct({
  tools: Schema.Array(HostServiceToolDescriptorSchema),
})

type HostServiceToolDescriptor = Schema.Schema.Type<
  typeof HostServiceToolDescriptorSchema
>
type HostServiceRecord = Schema.Schema.Type<typeof UnknownRecord>
type HostServiceBoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>
type MutableProviderCallPayload = {
  -readonly [Key in keyof RunnerHostProviderCallPayload]: RunnerHostProviderCallPayload[Key]
}

function recordFromUnknown(value: HostServiceBoundaryValue): HostServiceRecord {
  return Schema.decodeUnknownOption(UnknownRecord)(value).pipe(
    Option.getOrElse(() => ({})),
  )
}

function hostServiceToolDescriptors(input: SandboxRunInput) {
  const threadPrompt = recordFromUnknown(input.threadPrompt)
  const decoded = Schema.decodeUnknownOption(HostServiceToolManifestSchema)(
    threadPrompt.serviceTools,
  )
  return Option.isSome(decoded) ? decoded.value.tools : []
}

function createHostServiceTool(input: {
  readonly descriptor: HostServiceToolDescriptor
  readonly hostBridge: RunnerHostBridgeApi
}): ProcessorToolDefinition {
  const definition = tool({
    name: input.descriptor.name,
    displayName: input.descriptor.displayName ?? input.descriptor.name,
    description:
      input.descriptor.description ??
      `Call ${input.descriptor.target.providerId}.${input.descriptor.operation}.`,
    schema: UnknownRecord,
    effects:
      input.descriptor.effects === "read_only" ? "read_only" : "mutating",
    async execute(args) {
      const defaults = input.descriptor.inputDefaults ?? {}
      const serviceInput = {
        ...defaults,
        ...recordFromUnknown(args),
      }
      for (const key of input.descriptor.lockedInputDefaults ?? []) {
        if (Object.hasOwn(defaults, key)) serviceInput[key] = defaults[key]
      }
      const payload: MutableProviderCallPayload = {
        source: input.descriptor.source,
        scopeKey: input.descriptor.scopeKey,
        target: input.descriptor.target,
        operation: input.descriptor.operation,
        input: serviceInput,
      }
      if (input.descriptor.context !== undefined) {
        payload.context = input.descriptor.context
      }
      const result = await input.hostBridge.callProviderOperation(payload)
      if (!result.ok) {
        throw new Error(
          Schema.is(Schema.String)(result.error?.message)
            ? result.error.message
            : `Host service call failed: ${input.descriptor.operation}`,
        )
      }
      return result.output
    },
  })
  return definition
}

export function createHostServiceToolPackageTools(input: {
  readonly sandboxInput: SandboxRunInput
  readonly hostBridge: RunnerHostBridgeApi
}): RunnerToolPackageEntry[] {
  return hostServiceToolDescriptors(input.sandboxInput).map((descriptor) => ({
    toolPackageId: HOST_SERVICE_TOOL_PACKAGE_ID,
    toolPackageDisplayName: HOST_SERVICE_TOOL_PACKAGE_DISPLAY_NAME,
    toolName: descriptor.name,
    tool: createHostServiceTool({
      descriptor,
      hostBridge: input.hostBridge,
    }),
  }))
}
