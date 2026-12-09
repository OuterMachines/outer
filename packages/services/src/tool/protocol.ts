import { OuterAddressSchema } from "@outer/gate/contracts/addresses"
import {
  outerCallableRefFromAddress,
  outerSpaceRefFromAddress,
} from "@outer/gate/contracts/address-refs"
import {
  CallableConsequenceSchema,
  type CallableConsequence,
} from "@outer/gate/contracts/routing"
import {
  mcpToolAnnotations,
  type ToolAnnotations,
  ToolAnnotationsSchema,
} from "@outer/gate/contracts/callable-admission"
import type { ProcessorToolDefinition } from "@outer/processor"
import { Data, Predicate, Result, Schema } from "effect"

import { Protocol } from "../protocol/index.js"

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const PublishedCallableBoundaryValueSchema = Schema.Unknown
type PublishedCallableBoundaryValue = Schema.Schema.Type<
  typeof PublishedCallableBoundaryValueSchema
>
const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))

const ToolProtocolValueRefSchema = Schema.Struct({
  id: Schema.Literal("outer.tool"),
  version: Schema.Literal("1.0.0"),
})

const OuterSpaceAddressSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    Result.match(outerSpaceRefFromAddress(value), {
      onFailure: (error) => error.message,
      onSuccess: () => undefined,
    }),
  ),
).pipe(Schema.brand("OuterSpaceAddress"))

const OuterCallableAddressSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    Result.match(outerCallableRefFromAddress(value), {
      onFailure: (error) => error.message,
      onSuccess: () => undefined,
    }),
  ),
).pipe(Schema.brand("OuterCallableAddress"))
export type OuterCallableAddress = Schema.Schema.Type<
  typeof OuterCallableAddressSchema
>

/**
 * The tool capability protocol.
 *
 * The registry entry describes the *protocol*; dynamic tool sources (MCP
 * servers, app-socket tool providers) are providers of it that surface
 * per-value descriptors at runtime. Authored with the
 * F14 requirements: every tool declares its permission
 * display and exactly one authority-resolution path — access hints XOR
 * preflight — so permission UX never falls back to name special-casing.
 */

/** Mirrors `ProcessorToolFilesystemAccessHint` / `ProcessorToolShellAccessHint`. */
export const ToolAccessHintSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("fs"),
    mode: Schema.Literals(["read", "write"]),
    arg: NonEmptyTrimmedString,
    pathKind: Schema.optional(Schema.Literals(["file", "directory"])),
  }),
  Schema.Struct({
    kind: Schema.Literal("shell"),
    arg: NonEmptyTrimmedString,
  }),
])
export type ToolAccessHint = Schema.Schema.Type<typeof ToolAccessHintSchema>

/**
 * F14: declarative permission-prompt display. Each field names a display
 * label and the tool input parameter whose value the prompt shows; an
 * optional `maxLength` truncates long values (e.g. shell commands). This
 * replaces the 14-arm tool-name switch in
 * `invocation-runtime/src/tools/permission.ts` — unknown tools get first-class
 * permission UX from their declaration, not worse UX from a fallback.
 */
export const ToolPermissionDisplayFieldSchema = Schema.Struct({
  label: NonEmptyTrimmedString,
  arg: NonEmptyTrimmedString,
  maxLength: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
})
export type ToolPermissionDisplayField = Schema.Schema.Type<
  typeof ToolPermissionDisplayFieldSchema
>

export const ToolPermissionDisplaySchema = Schema.Struct({
  fields: Schema.mutable(Schema.Array(ToolPermissionDisplayFieldSchema)),
})
export type ToolPermissionDisplay = Schema.Schema.Type<
  typeof ToolPermissionDisplaySchema
>

/**
 * F14: authority resolution is exactly one of access hints or preflight.
 * The XOR is structural — a descriptor carrying both (or neither) does not
 * decode.
 */
export const ToolAuthorityDeclarationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("access_hints"),
    hints: Schema.mutable(Schema.Array(ToolAccessHintSchema)).check(
      Schema.isMinLength(1),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("preflight"),
  }),
])
export type ToolAuthorityDeclaration = Schema.Schema.Type<
  typeof ToolAuthorityDeclarationSchema
>

export const PublishedCallableVisibilityClassSchema = Schema.Literals([
  "system",
  "space",
])
export type PublishedCallableVisibilityClass = Schema.Schema.Type<
  typeof PublishedCallableVisibilityClassSchema
>

const PublishedCallableToolUiChromeSchema = Schema.Struct({
  toolId: Schema.optional(NonEmptyTrimmedString),
  group: Schema.optional(NonEmptyTrimmedString),
  rendererKey: Schema.optional(NonEmptyTrimmedString),
  statusLabels: Schema.optional(
    Schema.Struct({
      pending: Schema.optional(NonEmptyTrimmedString),
      running: Schema.optional(NonEmptyTrimmedString),
      completed: Schema.optional(NonEmptyTrimmedString),
      error: Schema.optional(NonEmptyTrimmedString),
    }),
  ),
})

export const PublishedCallableChromeSchema = Schema.Struct({
  icon: Schema.optional(NonEmptyTrimmedString),
  title: Schema.optional(NonEmptyTrimmedString),
  subtitle: Schema.optional(NonEmptyTrimmedString),
  toolUi: Schema.optional(PublishedCallableToolUiChromeSchema),
})
export type PublishedCallableChrome = Schema.Schema.Type<
  typeof PublishedCallableChromeSchema
>

export const PublishedCallableBundlePublisherSchema = Schema.Struct({
  kind: Schema.Literal("bundle"),
  bundleId: NonEmptyTrimmedString,
  bundleVersion: Schema.optional(NonEmptyTrimmedString),
  processorId: Schema.optional(NonEmptyTrimmedString),
  spaceAddress: OuterSpaceAddressSchema,
})

export const PublishedCallableSpacePublisherSchema = Schema.Struct({
  kind: Schema.Literal("space"),
  spaceAddress: OuterSpaceAddressSchema,
})

export const PublishedCallableDynamicSourcePublisherSchema = Schema.Struct({
  kind: Schema.Literal("dynamic_source"),
  sourceKind: Schema.Literals([
    "mcp_server",
    "app_socket_provider",
    "runtime_provider",
  ]),
  sourceId: NonEmptyTrimmedString,
  providerId: NonEmptyTrimmedString,
  sourceRevision: Schema.optional(NonEmptyTrimmedString),
  sourceVersion: Schema.optional(NonEmptyTrimmedString),
  toolRevision: Schema.optional(NonEmptyTrimmedString),
  sourceAddress: OuterAddressSchema,
})

export const PublishedCallablePublisherSchema = Schema.Union([
  PublishedCallableBundlePublisherSchema,
  PublishedCallableSpacePublisherSchema,
  PublishedCallableDynamicSourcePublisherSchema,
])
export type PublishedCallablePublisher = Schema.Schema.Type<
  typeof PublishedCallablePublisherSchema
>

export const PublishedCallableProvenanceSchema = Schema.Struct({
  publisher: PublishedCallablePublisherSchema,
})
export type PublishedCallableProvenance = Schema.Schema.Type<
  typeof PublishedCallableProvenanceSchema
>
export type PublishedCallableProvenanceEncoded =
  (typeof PublishedCallableProvenanceSchema)["Encoded"]

/**
 * Registry-facing published callable value. The per-callable
 * `inputSchema`/`outputSchema` are JSON Schema documents — the operative
 * payload validators for `invoke`, since callable values are dynamic and the
 * registry cannot name their shapes statically. T701 makes this the one
 * descriptor family for every invocable under `outer.tool`: authored tools,
 * space-published intents, and dynamic providers differ by provenance, not by
 * schema family.
 */
export const PublishedCallableSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  kind: Schema.Literal("published_callable"),
  protocol: ToolProtocolValueRefSchema,
  address: OuterCallableAddressSchema,
  name: NonEmptyTrimmedString,
  displayName: Schema.optional(NonEmptyTrimmedString),
  description: Schema.String,
  effects: Schema.optional(Schema.Literals(["read_only", "mutating"])),
  internal: Schema.optional(Schema.Literal(true)),
  web: Schema.optional(Schema.Literal(true)),
  transcription: Schema.optional(Schema.Literal(true)),
  image: Schema.optional(Schema.Literal(true)),
  consequence: Schema.optional(CallableConsequenceSchema),
  annotations: Schema.optional(ToolAnnotationsSchema),
  inputSchema: UnknownRecord,
  outputSchema: Schema.optional(UnknownRecord),
  chrome: Schema.optional(PublishedCallableChromeSchema),
  permissionDisplay: Schema.optional(ToolPermissionDisplaySchema),
  authority: ToolAuthorityDeclarationSchema,
  provenance: PublishedCallableProvenanceSchema,
  visibility: PublishedCallableVisibilityClassSchema,
})
export type PublishedCallable = Schema.Schema.Type<
  typeof PublishedCallableSchema
>

export function publishedCallableAnnotations(
  callable: Pick<
    PublishedCallable,
    "annotations" | "effects" | "internal" | "consequence" | "provenance"
  >,
): ToolAnnotations {
  if (callable.annotations !== undefined) return callable.annotations
  if (callable.effects === "read_only")
    return {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }
  if (callable.provenance.publisher.kind === "dynamic_source")
    return mcpToolAnnotations(undefined)
  if (callable.internal === true)
    return {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }
  return {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: callable.consequence === "consequential",
  }
}

export function toolCallRunsOnce(annotations: ToolAnnotations): boolean {
  return (
    annotations.destructiveHint ||
    (!annotations.readOnlyHint && !annotations.idempotentHint)
  )
}

export const OUTER_TOOL_DESCRIPTION_MAX_CHARACTERS = 4096

export class OuterToolDescriptionTooLong extends Data.TaggedError(
  "OuterToolDescriptionTooLong",
)<{ readonly message: string }> {}

export function fittedOuterToolDescription(input: {
  readonly tool: string
  readonly description: string
}): string {
  if (input.description.length <= OUTER_TOOL_DESCRIPTION_MAX_CHARACTERS)
    return input.description
  throw new OuterToolDescriptionTooLong({
    message: `Outer's ${input.tool} tool description is ${input.description.length} characters; harnesses cut a tool description after ${OUTER_TOOL_DESCRIPTION_MAX_CHARACTERS}, so Outer refuses to publish it.`,
  })
}

export function toolCallNeedsApproval(annotations: ToolAnnotations) {
  return (
    annotations.destructiveHint ||
    (!annotations.readOnlyHint && annotations.openWorldHint)
  )
}

export function readOnlyTool(annotations: ToolAnnotations) {
  return (
    annotations.readOnlyHint &&
    !annotations.destructiveHint &&
    !annotations.openWorldHint
  )
}

export const ToolProtocolDescriptorSchema = PublishedCallableSchema
export type ToolProtocolDescriptor = Schema.Schema.Type<
  typeof ToolProtocolDescriptorSchema
>

const decodePublishedCallableStrict = Schema.decodeUnknownSync(
  PublishedCallableSchema,
)

/**
 * Fail-closed callable decode: unknown keys are errors, so a payload
 * smuggling `hints` onto a `preflight` authority (or vice versa) is rejected
 * rather than silently stripped.
 */
export const decodePublishedCallable = (
  input: PublishedCallableBoundaryValue,
) => decodePublishedCallableStrict(input, { onExcessProperty: "error" })

export const decodeToolProtocolDescriptor = decodePublishedCallable

/**
 * Definition-time F14 enforcement for tool-definition-shaped values
 * (`ProcessorToolDefinition` and wrapped runner tools): derives the declared
 * authority, failing on both-or-neither. `prepare-plugin` (S102) and the
 * tool conformance kit (S106) call this at build/registration time.
 */
export function toolAuthorityDeclaration(
  definition: Pick<
    ProcessorToolDefinition,
    "name" | "accessHints" | "preflight"
  >,
): ToolAuthorityDeclaration {
  const hints = definition.accessHints ?? []
  const hasHints = hints.length > 0
  const hasPreflight = Predicate.isFunction(definition.preflight)
  if (hasHints && hasPreflight) {
    throw new Error(
      `Tool "${definition.name}" declares both accessHints and preflight; declare exactly one authority-resolution path (F14).`,
    )
  }
  if (!hasHints && !hasPreflight) {
    throw new Error(
      `Tool "${definition.name}" declares neither accessHints nor preflight; declare exactly one authority-resolution path (F14).`,
    )
  }
  return hasPreflight
    ? { kind: "preflight" }
    : { kind: "access_hints", hints: [...hints] }
}

function callableNameFromAddress(address: string): string {
  const parsed = outerCallableRefFromAddress(address)
  if (Result.isFailure(parsed)) {
    throw new Error(parsed.failure.message)
  }
  return parsed.success.name
}

function chromeFromToolDefinition(
  definition: Pick<ProcessorToolDefinition, "toolUi">,
): PublishedCallableChrome | undefined {
  const toolUi = definition.toolUi
  if (!toolUi) return undefined

  const toolUiChrome: NonNullable<PublishedCallableChrome["toolUi"]> = {}
  if (toolUi.toolId) Object.assign(toolUiChrome, { toolId: toolUi.toolId })
  if (toolUi.group) Object.assign(toolUiChrome, { group: toolUi.group })
  if (toolUi.rendererKey)
    Object.assign(toolUiChrome, { rendererKey: toolUi.rendererKey })
  if (toolUi.statusLabels)
    Object.assign(toolUiChrome, { statusLabels: toolUi.statusLabels })
  return { toolUi: toolUiChrome }
}

export function publishedCallableFromToolDefinition(input: {
  readonly tool: Pick<
    ProcessorToolDefinition,
    | "name"
    | "description"
    | "displayName"
    | "effects"
    | "inputSchema"
    | "outputSchema"
    | "toolUi"
    | "accessHints"
    | "preflight"
  >
  readonly address: OuterCallableAddress | string
  readonly provenance: PublishedCallableProvenanceEncoded
  readonly visibility: PublishedCallableVisibilityClass
  readonly permissionDisplay?: ToolPermissionDisplay
  readonly chrome?: PublishedCallableChrome
  readonly consequence?: CallableConsequence
}): PublishedCallable {
  const callableName = callableNameFromAddress(input.address)
  if (callableName !== input.tool.name) {
    throw new Error(
      `Tool "${input.tool.name}" cannot publish at callable address "${input.address}" because the address names "${callableName}".`,
    )
  }

  const chrome = input.chrome ?? chromeFromToolDefinition(input.tool)

  const callableInput = {
    schemaVersion: 1,
    kind: "published_callable",
    protocol: { id: "outer.tool", version: "1.0.0" },
    address: input.address,
    name: input.tool.name,
    description: input.tool.description,
    inputSchema: input.tool.inputSchema.jsonSchema,
    authority: toolAuthorityDeclaration(input.tool),
    provenance: input.provenance,
    visibility: input.visibility,
  }
  if (input.tool.displayName)
    Object.assign(callableInput, { displayName: input.tool.displayName })
  if (input.tool.effects)
    Object.assign(callableInput, { effects: input.tool.effects })
  if (input.consequence)
    Object.assign(callableInput, { consequence: input.consequence })
  if (input.tool.outputSchema) {
    Object.assign(callableInput, {
      outputSchema: input.tool.outputSchema.jsonSchema,
    })
  }
  if (chrome) Object.assign(callableInput, { chrome })
  if (input.permissionDisplay)
    Object.assign(callableInput, {
      permissionDisplay: input.permissionDisplay,
    })
  return decodePublishedCallable(callableInput)
}

export const ToolDescribeResultSchema = Schema.Struct({
  tools: Schema.mutable(Schema.Array(PublishedCallableSchema)),
})

export const ToolInvokeInputSchema = Schema.Struct({
  tool: NonEmptyTrimmedString,
  arguments: UnknownRecord,
})

/**
 * The invoke envelope is typed; the inner result's operative validator is the
 * invoked tool's declared `outputSchema` (a per-value JSON Schema), applied at
 * the boundary by S103/S106 — dynamic providers surface tools no static
 * registry entry can describe.
 */
export const ToolInvokeResultSchema = Schema.Struct({
  result: Schema.Unknown,
})

export const ToolProtocol = Protocol.make({
  id: "outer.tool",
  version: "1.0.0",
  summary:
    "Describes and invokes published callables; dynamic tool sources are providers of this protocol.",
  operations: {
    describe: {
      summary: "List the published callable values this provider surfaces.",
      request: Schema.Void,
      response: ToolDescribeResultSchema,
    },
    invoke: {
      summary:
        "Invoke a named tool; per-tool input/output JSON Schemas validate the inner payloads.",
      request: ToolInvokeInputSchema,
      response: ToolInvokeResultSchema,
    },
  },
  // Explicitly empty: authority rides each published callable (F14's
  // permission display + access-hints-XOR-preflight), not the protocol —
  // the protocol itself grants nothing beyond describing and dispatching.
  authority: [],
})
