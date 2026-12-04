import {
  type McpToolAnnotationHints,
  mcpToolAnnotations,
} from "@outer/gate/contracts/callable-admission"
import {
  type OuterAddressOrigin,
  type GatewayRecord,
  outerCallableAddress,
  renderOuterAddress,
} from "@outer/gate"
import type { CallableConsequence } from "@outer/gate/contracts/routing"
import {
  decodePublishedCallable,
  type PublishedCallable,
} from "@outer/services/tool"
import { Result } from "effect"

type DynamicToolSourceKind = "mcp_server" | "app_socket_provider"

type DynamicToolDefinition = {
  readonly toolRevision?: string
  readonly name: string
  readonly description?: string | null
  readonly effects?: "read_only" | "mutating"
  readonly consequence?: CallableConsequence
  readonly annotations?: McpToolAnnotationHints
  readonly inputSchema?: GatewayRecord
  readonly outputSchema?: GatewayRecord
  readonly internal?: true
  readonly web?: true
  readonly transcription?: true
  readonly image?: true
}

const OpaqueInputSchema = {
  type: "object",
  additionalProperties: true,
} satisfies GatewayRecord

const DynamicToolContentSchema = {
  type: "array",
  items: {
    type: "object",
    properties: { type: { type: "string" } },
    required: ["type"],
    additionalProperties: true,
  },
} satisfies GatewayRecord

const DynamicToolSuccessSchema = {
  type: "object",
  properties: {
    content: DynamicToolContentSchema,
    isError: { const: false },
  },
  required: ["content"],
  additionalProperties: true,
} satisfies GatewayRecord

const DynamicToolRefusalSchema = {
  type: "object",
  properties: {
    content: DynamicToolContentSchema,
    isError: { const: true },
  },
  required: ["content", "isError"],
  additionalProperties: true,
} satisfies GatewayRecord

const DynamicToolSuccessOrRefusalSchema = {
  type: "object",
  anyOf: [DynamicToolSuccessSchema, DynamicToolRefusalSchema],
} satisfies GatewayRecord

function dynamicToolResultSchema(input: {
  readonly sourceKind: DynamicToolSourceKind
  readonly outputSchema: GatewayRecord | undefined
}): GatewayRecord {
  if (input.outputSchema === undefined) return DynamicToolSuccessOrRefusalSchema
  if (input.sourceKind !== "mcp_server") return input.outputSchema
  return {
    type: "object",
    anyOf: [
      {
        ...DynamicToolSuccessSchema,
        properties: {
          ...DynamicToolSuccessSchema.properties,
          details: {
            type: "object",
            properties: { structuredContent: input.outputSchema },
            required: ["structuredContent"],
            additionalProperties: true,
          },
        },
        required: ["content", "details"],
      },
      DynamicToolRefusalSchema,
    ],
  }
}

function addressSegment(value: string, fallback: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._~:@+-]+/g, "-")
    .replaceAll(/-+/g, "-")
    .replaceAll(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
  return normalized || fallback
}

function callableNameSegment(value: string, fallback: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, "-")
    .replaceAll(/-+/g, "-")
    .replaceAll(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
  return normalized || fallback
}

function callableAddressName(input: {
  readonly sourceKind: DynamicToolSourceKind
  readonly sourceId: string
  readonly toolName: string
}): string {
  const prefix = input.sourceKind === "app_socket_provider" ? "app-tool" : "mcp"
  return [
    prefix,
    callableNameSegment(input.sourceId, "source"),
    callableNameSegment(input.toolName, "tool"),
  ].join(".")
}

function sourceAddress(input: {
  readonly origin: OuterAddressOrigin
  readonly sourceKind: DynamicToolSourceKind
  readonly sourceId: string
}) {
  const sourceKindSegment =
    input.sourceKind === "app_socket_provider"
      ? "app-socket-provider"
      : "mcp-server"
  return renderOuterAddress(input.origin, [
    "dynamic-sources",
    sourceKindSegment,
    addressSegment(input.sourceId, "source"),
  ])
}

export function publishedCallablesForDynamicToolSource(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly sourceKind: DynamicToolSourceKind
  readonly sourceId: string
  readonly providerId: string
  readonly sourceName: string
  readonly sourceRevision?: string
  readonly sourceVersion?: string
  readonly tools: ReadonlyArray<DynamicToolDefinition>
}): ReadonlyArray<PublishedCallable> {
  const origin = { identity: input.personId, space: input.spaceSlug }
  const resolvedSourceAddress = sourceAddress({
    origin,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
  })
  if (Result.isFailure(resolvedSourceAddress)) return []

  return input.tools.flatMap((tool) => {
    const address = outerCallableAddress(
      origin,
      callableAddressName({
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        toolName: tool.name,
      }),
    )
    if (Result.isFailure(address)) return []

    const optional: {
      -readonly [Field in
        | "effects"
        | "consequence"
        | "internal"
        | "web"
        | "transcription"
        | "image"]?: DynamicToolDefinition[Field]
    } = {}
    if (tool.effects) optional.effects = tool.effects
    if (tool.consequence) optional.consequence = tool.consequence
    if (tool.internal === true) optional.internal = true
    if (tool.web === true) optional.web = true
    if (tool.transcription === true) optional.transcription = true
    if (tool.image === true) optional.image = true
    const revision: {
      -readonly [Field in
        | "sourceRevision"
        | "sourceVersion"
        | "toolRevision"]?: Extract<
        PublishedCallable["provenance"]["publisher"],
        { kind: "dynamic_source" }
      >[Field]
    } = {}
    if (input.sourceRevision) revision.sourceRevision = input.sourceRevision
    if (input.sourceVersion) revision.sourceVersion = input.sourceVersion
    if (tool.toolRevision) revision.toolRevision = tool.toolRevision
    try {
      return [
        decodePublishedCallable({
          schemaVersion: 1,
          kind: "published_callable",
          protocol: { id: "outer.tool", version: "1.0.0" },
          address: address.success,
          name: tool.name,
          description:
            tool.description?.trim() || `Tool provided by ${input.sourceName}.`,
          ...optional,
          annotations: mcpToolAnnotations(tool.annotations),
          inputSchema: tool.inputSchema ?? OpaqueInputSchema,
          outputSchema: dynamicToolResultSchema({
            sourceKind: input.sourceKind,
            outputSchema: tool.outputSchema,
          }),
          chrome: {
            title: tool.name,
            subtitle: input.sourceName,
          },
          authority: { kind: "preflight" },
          provenance: {
            publisher: {
              kind: "dynamic_source",
              sourceKind: input.sourceKind,
              sourceId: input.sourceId,
              providerId: input.providerId,
              ...revision,
              sourceAddress: resolvedSourceAddress.success,
            },
          },
          visibility: "space",
        }),
      ]
    } catch {
      return []
    }
  })
}
