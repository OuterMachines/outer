import { Context as EffectContext, Schema } from "effect"
import type { GatewayServiceEffect } from "./common.js"
import { GatewayNonEmptyStringSchema, GatewayRecordSchema } from "./common.js"
import { EXECUTION_SELECTION_SCHEMA_VERSION } from "./execution-selection.js"
import { SPACE_THREAD_SCHEMA_VERSION } from "./space-thread.js"
import type { SpaceOperationContext } from "./spaces.js"

const ComposerFiniteIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isFinite(),
)
const ComposerPositiveIntegerSchema = ComposerFiniteIntegerSchema.check(
  Schema.isGreaterThan(0),
)

export const ComposerSectionIdSchema = Schema.Literals([
  "add",
  "folders",
  "plugins",
])
const ComposerSourceIdSchema = GatewayNonEmptyStringSchema

export const ComposerSourceDescriptorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  sourceId: ComposerSourceIdSchema,
  label: GatewayNonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  sectionId: ComposerSectionIdSchema,
  order: ComposerFiniteIntegerSchema,
})
const ComposerOptionalServiceIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const ComposerProviderIdSchema = GatewayNonEmptyStringSchema

export const ComposerSourceContributionSchema = Schema.Struct({
  ...ComposerSourceDescriptorSchema.fields,
  type: Schema.Literal("composer_source"),
  id: GatewayNonEmptyStringSchema,
  providerId: ComposerProviderIdSchema,
  serviceId: ComposerOptionalServiceIdSchema,
  protocol: Schema.Struct({
    id: Schema.Literal("outer.composer"),
    version: Schema.Literal("1.0.0"),
    range: Schema.Literal("^1.0.0"),
  }),
  scope: Schema.optional(Schema.Literals(["user", "gateway"])),
  scopePolicy: Schema.optional(Schema.String),
  lifecycleScope: Schema.optional(
    Schema.Literals(["gateway", "user", "space", "run"]),
  ),
  activation: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  ),
  activationEvents: Schema.optional(Schema.Array(Schema.String)),
  launch: Schema.optional(GatewayRecordSchema),
  health: Schema.optional(GatewayRecordSchema),
  permissions: Schema.optional(Schema.Array(Schema.String)),
  settingsKey: Schema.optional(Schema.String),
  storage: Schema.optional(Schema.Array(GatewayRecordSchema)),
  idlePolicy: Schema.optional(GatewayRecordSchema),
  restartPolicy: Schema.optional(GatewayRecordSchema),
})

export const ComposerSearchRootSchema = Schema.Struct({
  rootPath: GatewayNonEmptyStringSchema,
  rootKind: Schema.Literals(["working_directory", "additional_mount"]),
})
const ComposerSlugSchema = GatewayNonEmptyStringSchema

export const ComposerAvailableSpaceSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  slug: ComposerSlugSchema,
  displayName: GatewayNonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
  workspaceMode: Schema.Literals(["shared", "isolated"]),
})

export const ComposerProviderContextSchema = Schema.Struct({
  searchRoots: Schema.Array(ComposerSearchRootSchema),
  availableSpaces: Schema.Array(ComposerAvailableSpaceSchema),
})
const ComposerOptionalThreadIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const ComposerSpaceSlugSchema = GatewayNonEmptyStringSchema

export const ComposerProviderQueryInputSchema = Schema.Struct({
  spaceSlug: ComposerSpaceSlugSchema,
  threadId: ComposerOptionalThreadIdSchema,
  query: Schema.String,
  limit: Schema.optional(ComposerPositiveIntegerSchema),
  context: ComposerProviderContextSchema,
})

export const ComposerInsertFileActionSchema = Schema.Struct({
  type: Schema.Literal("insert_file"),
  path: GatewayNonEmptyStringSchema,
  display: GatewayNonEmptyStringSchema,
})
const ComposerUriSchema = GatewayNonEmptyStringSchema

export const ComposerInsertResourceActionSchema = Schema.Struct({
  type: Schema.Literal("insert_resource"),
  clientName: GatewayNonEmptyStringSchema,
  uri: ComposerUriSchema,
  display: GatewayNonEmptyStringSchema,
})
export const ComposerInsertMentionActionSchema = Schema.Struct({
  type: Schema.Literal("insert_mention"),
  name: GatewayNonEmptyStringSchema,
  path: GatewayNonEmptyStringSchema,
  content: GatewayNonEmptyStringSchema,
})

export const ComposerInsertTextActionSchema = Schema.Struct({
  type: Schema.Literal("insert_text"),
  content: GatewayNonEmptyStringSchema,
})

export const ComposerInvokeCommandActionSchema = Schema.Struct({
  type: Schema.Literal("invoke_command"),
  commandName: GatewayNonEmptyStringSchema,
})

export const ComposerEntryActionSchema = Schema.Union([
  ComposerInsertFileActionSchema,
  ComposerInsertResourceActionSchema,
  ComposerInsertMentionActionSchema,
  ComposerInsertTextActionSchema,
  ComposerInvokeCommandActionSchema,
])
const ComposerEntryIdSchema = GatewayNonEmptyStringSchema

export const ComposerProviderEntrySchema = Schema.Struct({
  entryId: ComposerEntryIdSchema,
  label: GatewayNonEmptyStringSchema,
  detail: Schema.optional(Schema.String),
  aliases: Schema.Array(Schema.String),
  action: ComposerEntryActionSchema,
})

export const ComposerProviderQueryResultSchema = Schema.Struct({
  entries: Schema.Array(ComposerProviderEntrySchema),
})

export const ComposerQueryInputSchema = Schema.Struct({
  spaceSlug: ComposerSpaceSlugSchema,
  threadId: ComposerOptionalThreadIdSchema,
  query: Schema.String,
  limit: Schema.optional(ComposerPositiveIntegerSchema),
  sourceIds: Schema.optional(Schema.Array(ComposerSourceIdSchema)),
})

export const ComposerRegistryEntrySchema = Schema.Struct({
  sourceId: ComposerSourceIdSchema,
  entryId: ComposerEntryIdSchema,
  label: GatewayNonEmptyStringSchema,
  detail: Schema.optional(Schema.String),
  aliases: Schema.Array(Schema.String),
  action: ComposerEntryActionSchema,
})

export const ComposerSourceFailureSchema = Schema.Struct({
  sourceId: ComposerSourceIdSchema,
  label: GatewayNonEmptyStringSchema,
  code: GatewayNonEmptyStringSchema,
  message: GatewayNonEmptyStringSchema,
  retryable: Schema.Boolean,
})

export const ComposerSectionSchema = Schema.Struct({
  sectionId: ComposerSectionIdSchema,
  label: GatewayNonEmptyStringSchema,
  order: ComposerFiniteIntegerSchema,
  entries: Schema.Array(ComposerRegistryEntrySchema),
  failures: Schema.Array(ComposerSourceFailureSchema),
})

export const ComposerQueryResultSchema = Schema.Struct({
  spaceSlug: ComposerSpaceSlugSchema,
  query: Schema.String,
  sections: Schema.Array(ComposerSectionSchema),
})

export type ComposerSectionId = Schema.Schema.Type<
  typeof ComposerSectionIdSchema
>
export type ComposerSourceDescriptor = Schema.Schema.Type<
  typeof ComposerSourceDescriptorSchema
>
export type ComposerSourceContribution = Schema.Schema.Type<
  typeof ComposerSourceContributionSchema
>
export type ComposerProviderContext = Schema.Schema.Type<
  typeof ComposerProviderContextSchema
>
export type ComposerProviderQueryInput = Schema.Schema.Type<
  typeof ComposerProviderQueryInputSchema
>
export type ComposerProviderQueryResult = Schema.Schema.Type<
  typeof ComposerProviderQueryResultSchema
>
export type ComposerProviderEntry = Schema.Schema.Type<
  typeof ComposerProviderEntrySchema
>
export type ComposerRegistryEntry = Schema.Schema.Type<
  typeof ComposerRegistryEntrySchema
>
export type ComposerEntryAction = Schema.Schema.Type<
  typeof ComposerEntryActionSchema
>
export type ComposerQueryInput = Schema.Schema.Type<
  typeof ComposerQueryInputSchema
>
export type ComposerQueryResult = Schema.Schema.Type<
  typeof ComposerQueryResultSchema
>
export type ComposerServiceApi = {
  readonly query: (
    context: SpaceOperationContext,
    input: ComposerQueryInput,
  ) => GatewayServiceEffect<ComposerQueryResult>
}

export class ComposerService extends EffectContext.Service<
  ComposerService,
  ComposerServiceApi
>()("@outer/gate/ComposerService") {}

/**
 * The frozen text-first composer contract.
 *
 * The composer is not a second grammar: every Main, Space and root Task send is
 * one `Turn` submitted to the one turn intake.
 * This manifest names the one submission grammar, the one exact
 * execution selection or the Space default, the one committed receipt shape and
 * its read path, the exact owning-domain commands a receipt edit maps to, the
 * projection contract, and the retired
 * predecessor vocabulary that generated and prepared artifacts must not carry.
 * Product shells own navigation and transport only; none of the values here
 * is chosen by a client.
 */
export const COMPOSER_CONTRACT_VERSION = "composer-contract.v1" as const

export const composerContract = {
  version: COMPOSER_CONTRACT_VERSION,
  submission: {
    grammar: "Turn",
    /** Text existence is the only send precondition. */
    sendPrecondition: "text",
    /** Retained inputs riding the same submission and admission authority. */
    adjacentInputs: ["attachment", "dictation"],
    addresses: ["main", "space", "task"],
    /**
     * A turn names the root it is addressed to. A Main or Space turn is a new
     * child Task of that tier's conversation root, a root Task turn a new Task of
     * that root Task. Nothing is classified before send.
     */
    admission: {
      owner: "TurnIntake",
      preSendClassification: "none",
      spaceGate: "none",
    },
    writer: {
      route: "/gateway/v1/internal/turns",
      relay: "/gateway/v1/apps/intake",
      outcome: "TurnOutcome",
    },
    roleField: "none",
  },
  executionSelection: {
    shape: "ExecutionSelectionTuple",
    schemaVersion: EXECUTION_SELECTION_SCHEMA_VERSION,
    fields: ["processorId", "modelRouteRef", "reasoning", "speed"],
    omitted: "space_default",
    /** One provenance for the whole selection, never per facet. */
    provenance: ["prompt_structured", "prompt_text_directive", "default"],
    mixedOrPartial: "refused",
  },
  receipt: {
    shape: "AdmissionReceipt",
    schemaVersion: SPACE_THREAD_SCHEMA_VERSION,
    issuer: "server",
    committed: ["task_continuation", "dedicated_root"],
    reserved: ["refused"],
    unboundSend: {
      truth: "TurnOutcome",
      receipt: "task_continuation",
    },
    truth: {
      space: "outcome.placementBasis.space",
      cadence: "outcome.deliveryPolicy.scheduled.cadenceRef",
      taskTree: "outcome.rootRef | outcome.dedicatedRootRef",
      task: "outcome.taskRef | outcome.taskDisposition | outcome.dedicatedInitialTaskRef",
      bindingAnchors: "outcome.boundaryRefs",
      authoringAddress: "outcome.authoringAddress | outcome.sourceAddress",
    },
    /** A receipt is edited only through its owning domain command. */
    edits: [
      {
        field: "ask",
        command: "POST /gateway/v1/internal/space-thread/ask-answers",
      },
    ],
  },
  projection: {
    snapshot: "SpaceThreadSnapshot",
    scopes: ["space", "root"],
    voiceless: "task",
    mounts: "viewer-relative SpaceMountRef over one shared SpaceRef",
    shells: "navigation and transport only",
  },
  retired: {
    actions: ["set_prompt_action"],
    fields: ["roleRef", "roleId", "roleLabel", "agentId", "agentLabel"],
    nouns: ["Anywhere", "New root Task modal", "Task router", "Space-home"],
    /** The client-side pre-send classification flag. */
    submissionFields: ["operation"],
    commands: ["task.new", "task.new.launcher"],
  },
} as const
export type ComposerContract = typeof composerContract
