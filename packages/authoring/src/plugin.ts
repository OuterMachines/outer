import {
  type GatewayJsonObject,
  GatewayJsonObjectSchema,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import type {
  PluginDeclareContext,
  SpaceDeclaration,
} from "@outer/gate/contracts/space-declaration"
import type {
  HookedToolCall,
  HookedToolResult,
  ToolCallAfterAnswer,
  ToolCallBeforeAnswer,
} from "@outer/gate/contracts/tool-call-hooks"
import type { TaskCreateExecutor } from "@outer/gate/contracts/task-execution"
import type { DeclarableTaskTriggerSource } from "@outer/gate/contracts/task-trigger"
import type { PluginAccountKind } from "@outer/gate/contracts/account-settings"
import type { CredentialProviderDescriptor } from "@outer/services/provider-auth"
import { Effect, Option, Schema, type Types } from "effect"
import { Provider } from "#outer-authoring/runtime"
import type {
  PlacePromptScope,
  PlaceScopedPromptContribution,
  PromptContribution,
} from "@outer/gate/contracts"
import type { PluginPromptContext } from "#outer-authoring/plugin-data"
import {
  OUTER_PLUGIN_DEFINITION_MARKER,
  OUTER_PLUGIN_DEFINITION_VERSION,
  type OuterPluginDefinition,
  type OuterPluginEntryDefinition,
  type AuthoringValue,
  type PluginProviderDefinition,
  type PluginToolCallHooks,
  type PluginToolEntry,
} from "#outer-authoring/types"

export { isPluginDefinition, Provider } from "#outer-authoring/runtime"
export type {
  OuterPluginDefinition,
  PluginProviderDefinition,
} from "#outer-authoring/types"

export function modelLoginKinds(
  descriptors: ReadonlyArray<CredentialProviderDescriptor>,
  options: {
    readonly site: (descriptor: CredentialProviderDescriptor) => string
    readonly refreshes?: ReadonlyArray<string>
  },
): ReadonlyArray<PluginAccountKind> {
  return descriptors.flatMap((descriptor) =>
    (descriptor.methods ?? []).map((method, index) => {
      const providerId = descriptor.providerId ?? descriptor.id
      const label = method.label ?? descriptor.name ?? descriptor.id
      const kind: Types.Mutable<PluginAccountKind> = {
        id:
          index === 0
            ? descriptor.id
            : `${descriptor.id}-${method.type.replaceAll("_", "-")}`,
        label,
        description: descriptor.description ?? label,
        type: method.type,
        site: options.site(descriptor),
        egressOnly: true,
        providerId,
        family: descriptor.accountProviderId ?? providerId,
      }
      if (method.instructions !== undefined)
        kind.instructions = method.instructions
      if (
        (method.type === "oauth" || method.type === "device_code") &&
        options.refreshes?.includes(providerId) === true
      )
        kind.refreshable = true
      return kind
    }),
  )
}

export const PLUGIN_TOOL_SERVER_TRANSPORT = "in_gateway" as const

export type PluginOptions = GatewayJsonObject

export type PluginToolInput = Schema.Top & { readonly DecodingServices: never }

export type PluginToolAnnotations = {
  readonly readOnly?: boolean
  readonly destructive?: boolean
  readonly idempotent?: boolean
  readonly openWorld?: boolean
}

export type PluginToolContext = {
  readonly options: PluginOptions
}

export type PluginTool<S extends PluginToolInput> = {
  readonly description: string
  readonly input: S
  readonly annotations?: PluginToolAnnotations
  readonly run: (
    input: S["Type"],
    context: PluginToolContext,
  ) => Effect.Effect<GatewayJsonValue, Error>
}

export type PluginHooks = {
  readonly beforeToolCall?: (
    call: HookedToolCall,
    options: PluginOptions,
  ) => Effect.Effect<ToolCallBeforeAnswer | void, Error>
  readonly afterToolCall?: (
    call: HookedToolResult,
    options: PluginOptions,
  ) => Effect.Effect<ToolCallAfterAnswer | void, Error>
}

export type PluginTrigger = {
  readonly title: string
  readonly on: DeclarableTaskTriggerSource
  readonly goal: string
  readonly executor?: TaskCreateExecutor
}

export type PluginDeclare = (
  space: PluginDeclareContext,
) => Effect.Effect<ReadonlyArray<SpaceDeclaration>, Error>

export type StaticPromptSectionInput =
  | string
  | {
      readonly content: string
      readonly place?: PlacePromptScope
      readonly elsewhere?: string
    }

export type PluginInput<T extends Record<string, PluginToolInput>> = Omit<
  OuterPluginEntryDefinition,
  "name" | "providers" | "toolCallHooks" | "declare" | "promptSections"
> & {
  readonly name?: string
  readonly providers?: ReadonlyArray<PluginProviderDefinition>
  readonly tools?: { readonly [K in keyof T]: PluginTool<T[K]> }
  readonly hooks?: PluginHooks
  readonly triggers?: Readonly<Record<string, PluginTrigger>>
  readonly promptSections?:
    | Readonly<Record<string, StaticPromptSectionInput>>
    | ((
        context: PluginPromptContext,
      ) => Effect.Effect<ReadonlyArray<PromptContribution>, Error>)
  readonly declare?: PluginDeclare
}

const runEffect = <A>(effect: Effect.Effect<A, Error>) =>
  Effect.runPromise(effect)

const toolInputSchema = (schema: Schema.Top) => {
  const document = Schema.toJsonSchemaDocument(schema)
  return Object.keys(document.definitions).length > 0
    ? { ...document.schema, $defs: document.definitions }
    : { ...document.schema }
}

const toolAnnotations = (annotations: PluginToolAnnotations | undefined) => {
  const readOnlyHint = annotations?.readOnly ?? false
  return {
    readOnlyHint,
    destructiveHint: annotations?.destructive ?? !readOnlyHint,
    idempotentHint: readOnlyHint ? true : (annotations?.idempotent ?? false),
    openWorldHint: annotations?.openWorld ?? true,
  }
}

const decodeOptions = Schema.decodeUnknownOption(GatewayJsonObjectSchema)

const optionsOf = (
  value: Readonly<Record<string, AuthoringValue>> | undefined,
): PluginOptions => Option.getOrElse(decodeOptions(value ?? {}), () => ({}))

function toolEntry<S extends PluginToolInput>(
  name: string,
  tool: PluginTool<S>,
): PluginToolEntry {
  const decode = Schema.decodeUnknownEffect(tool.input)
  return {
    name,
    description: tool.description,
    inputSchema: toolInputSchema(tool.input),
    annotations: toolAnnotations(tool.annotations),
    execute: (input, context) =>
      runEffect(
        decode(input ?? {}).pipe(
          Effect.mapError(
            (cause) =>
              new Error(
                `The ${name} tool was given input it cannot read: ${cause.message}`,
              ),
          ),
          Effect.flatMap((decoded) =>
            tool.run(decoded, { options: optionsOf(context?.options) }),
          ),
        ),
      ),
  }
}

function triggerDeclaration(
  key: string,
  trigger: PluginTrigger,
): SpaceDeclaration {
  const declaration: Types.Mutable<SpaceDeclaration> = {
    key,
    title: trigger.title,
    goal: { statement: trigger.goal, details: null },
    standing: true,
    triggers: [{ key, source: trigger.on }],
  }
  if (trigger.executor !== undefined) declaration.executor = trigger.executor
  return declaration
}

function pluginProvider(input: {
  readonly id: string
  readonly displayName: string
  readonly description: string
  readonly tools: ReadonlyArray<PluginToolEntry>
}): ReadonlyArray<PluginProviderDefinition> {
  if (input.tools.length === 0) return []
  return [
    Provider.make({
      providerId: `${input.id}.plugin`,
      displayName: input.displayName,
      description: input.description,
      scope: "user",
      capabilities: [
        {
          type: "managed_mcp_server" as const,
          serverId: input.id,
          name: input.displayName,
          transport: PLUGIN_TOOL_SERVER_TRANSPORT,
          tools: input.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: tool.annotations,
          })),
        },
      ],
    }),
  ]
}

function staticPromptSections(input: {
  readonly id: string
  readonly version: string
  readonly sections: Readonly<Record<string, StaticPromptSectionInput>>
}) {
  const staticSections: Array<PromptContribution> = []
  const placeSections: Array<PlaceScopedPromptContribution> = []
  for (const [key, entry] of Object.entries(input.sections)) {
    const rawContent = typeof entry === "string" ? entry : entry.content
    const content = rawContent.trim()
    if (content.length === 0) continue
    const contributionId = `${input.id}.${key}`
    if (typeof entry === "string" || entry.place === undefined) {
      staticSections.push({
        contributionId,
        version: input.version,
        content,
      })
      continue
    }
    const elsewhere = entry.elsewhere?.trim()
    placeSections.push({
      contributionId,
      version: input.version,
      content,
      scope: entry.place,
      ...(elsewhere ? { elsewhere } : {}),
    })
  }
  return { staticSections, placeSections }
}

export function definePlugin<
  T extends Record<string, PluginToolInput> = Record<string, PluginToolInput>,
>(input: PluginInput<T>): OuterPluginDefinition {
  const {
    tools: toolsInput,
    hooks,
    triggers,
    promptSections,
    declare,
    providers,
    name,
    ...entry
  } = input
  const displayName = entry.displayName ?? name ?? entry.id
  const description = entry.description?.trim() || displayName
  const tools = Object.entries(toolsInput ?? {}).map(([toolName, tool]) =>
    toolEntry(toolName, tool),
  )
  const declarations = Object.entries(triggers ?? {}).map(([key, trigger]) =>
    triggerDeclaration(key, trigger),
  )
  const before = hooks?.beforeToolCall
  const after = hooks?.afterToolCall
  const definition: OuterPluginDefinition = {
    ...entry,
    displayName,
    description,
    enabledByDefault: entry.enabledByDefault !== false,
    providers: [
      ...(providers ?? []),
      ...pluginProvider({
        id: entry.id,
        displayName,
        description,
        tools,
      }),
    ],
    [OUTER_PLUGIN_DEFINITION_MARKER]: OUTER_PLUGIN_DEFINITION_VERSION,
  }
  if (tools.length > 0) definition.tools = tools
  if (typeof promptSections === "function")
    definition.promptSections = (context) => runEffect(promptSections(context))
  else if (promptSections !== undefined) {
    const { staticSections, placeSections } = staticPromptSections({
      id: entry.id,
      version: entry.version ?? "0.0.0",
      sections: promptSections,
    })
    if (staticSections.length > 0) {
      definition.staticPromptSections = staticSections
      definition.promptSections = () => Promise.resolve(staticSections)
    }
    if (placeSections.length > 0) definition.placePromptSections = placeSections
  }
  if (before !== undefined || after !== undefined) {
    const toolCallHooks: Types.Mutable<PluginToolCallHooks> = {}
    if (before !== undefined)
      toolCallHooks.before = (call, options) =>
        runEffect(before(call, optionsOf(options))).then(
          (answer) => answer ?? undefined,
        )
    if (after !== undefined)
      toolCallHooks.after = (call, options) =>
        runEffect(after(call, optionsOf(options))).then(
          (answer) => answer ?? undefined,
        )
    definition.toolCallHooks = toolCallHooks
  }
  if (declare !== undefined || declarations.length > 0)
    definition.declare = (space) =>
      declare === undefined
        ? Promise.resolve(declarations)
        : runEffect(declare(space)).then((declared) => [
            ...declarations,
            ...declared,
          ])
  return definition
}
