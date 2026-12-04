import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema, Struct } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import {
  RecordedTaskPlaceRequestSchema,
  TaskPlaceRequestSchema,
} from "@outer/gate/contracts/place"
import { GoalContentSchema } from "@outer/gate/contracts/root-goal"
import {
  RecordedTaskCreateExecutorSchema,
  TaskCreateExecutorSchema,
  TaskInstructionsSchema,
  TaskToolsSchema,
  TaskWakeSchema,
} from "@outer/gate/contracts/task-execution"
import {
  TaskEffectsSchema,
  TaskReachSchema,
} from "@outer/gate/contracts/task-effects"
import { DeclarableTaskTriggerInputsSchema } from "@outer/gate/contracts/task-trigger"

export const SpaceDeclarationKeySchema = Schema.Trim.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/),
).annotate({
  identifier: "SpaceDeclarationKey",
  description:
    "A declaration's key, unique within the plugin or Space that declares it.",
})

export const DeclarationCatchesSchema = Schema.Array(Schema.Literal("problem"))
  .check(Schema.isMinLength(1), Schema.isMaxLength(1))
  .annotate({
    identifier: "DeclarationCatches",
    description:
      "The raised kinds this root catches: problems no Task above the raiser handled reach it before a person. Approvals and questions are never caught this way.",
  })

export const SpaceDeclarationSchema = Schema.Struct({
  key: SpaceDeclarationKeySchema,
  title: Schema.optional(GatewayNonEmptyStringSchema),
  goal: Schema.optional(GoalContentSchema),
  executor: Schema.optional(TaskCreateExecutorSchema),
  instructions: Schema.optional(TaskInstructionsSchema),
  wake: Schema.optional(TaskWakeSchema),
  place: Schema.optional(TaskPlaceRequestSchema),
  tools: Schema.optional(TaskToolsSchema),
  effects: Schema.optional(TaskEffectsSchema),
  reach: Schema.optional(TaskReachSchema),
  standing: Schema.optional(Schema.Boolean),
  warm: Schema.optional(Schema.Literal("always")),
  triggers: Schema.optional(DeclarableTaskTriggerInputsSchema),
  perMember: Schema.optional(Schema.Boolean),
  default: Schema.optional(Schema.Boolean),
  catches: Schema.optional(DeclarationCatchesSchema),
  options: Schema.optional(GatewayRecordSchema),
  receives: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The channel this standing root receives for. It is always on: some computer of the person always holds it, and each of its Attempts runs the declaring plugin's receive loop for that channel on the computer running it, and nowhere else.",
  }),
})
  .check(
    Schema.makeFilter((declaration) =>
      declaration.warm === undefined ||
      declaration.goal === undefined ||
      declaration.standing === true
        ? undefined
        : "Only a standing Task can be always warm.",
    ),
    Schema.makeFilter((declaration) =>
      declaration.receives === undefined || declaration.standing === true
        ? undefined
        : "Only a standing root receives for a channel.",
    ),
    Schema.makeFilter((declaration) =>
      declaration.catches === undefined ||
      (declaration.standing === true && declaration.perMember !== true)
        ? undefined
        : "Only a standing Space-wide root catches what Tasks raise.",
    ),
  )
  .annotate({
    identifier: "SpaceDeclaration",
    description:
      "A root Task that runs in a Space, as data: its goal or none, what runs it and its instructions, how it wakes on the Tasks it waits on, where, the tools its agent may use, the outward effects it may take, the triggers a standing root owns, what a message sent to it becomes, whether each member gets their own private root, whether it claims the Space's default root, what raised kinds it catches, its options, and the channel it receives for.",
  })
export type SpaceDeclaration = Schema.Schema.Type<typeof SpaceDeclarationSchema>

const eachDeclarationKeyOnce = Schema.makeFilter(
  (declarations: ReadonlyArray<SpaceDeclaration>) =>
    new Set(declarations.map((declaration) => declaration.key)).size ===
    declarations.length
      ? undefined
      : "Each declaration has its own key.",
)

export const SpaceDeclarationsSchema = Schema.Array(
  SpaceDeclarationSchema,
).check(eachDeclarationKeyOnce)

export const RecordedSpaceDeclarationsSchema = Schema.Array(
  SpaceDeclarationSchema.mapFields(
    Struct.assign({
      place: Schema.optional(RecordedTaskPlaceRequestSchema),
      executor: Schema.optional(RecordedTaskCreateExecutorSchema),
    }),
    { unsafePreserveChecks: true },
  ),
).check(eachDeclarationKeyOnce)

export const SpaceDeclarationRefSchema = Schema.Struct({
  plugin: Schema.optional(GatewayNonEmptyStringSchema),
  key: SpaceDeclarationKeySchema,
}).annotate({
  identifier: "SpaceDeclarationRef",
  description:
    "One declaration by its plugin and key; a reference without a plugin names one of the Space's own declarations.",
})
export type SpaceDeclarationRef = Schema.Schema.Type<
  typeof SpaceDeclarationRefSchema
>

export const SpaceDeclarationRefsSchema = Schema.Array(
  SpaceDeclarationRefSchema,
).check(
  Schema.makeFilter((refs: ReadonlyArray<SpaceDeclarationRef>) =>
    new Set(refs.map((ref) => canonicalJson(ref))).size === refs.length
      ? undefined
      : "Each declaration is named once.",
  ),
)

export function sameDeclarationRef(
  left: SpaceDeclarationRef,
  right: SpaceDeclarationRef,
) {
  return left.key === right.key && left.plugin === right.plugin
}

export const PluginDeclareContextSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  spaceName: Schema.optional(GatewayNonEmptyStringSchema),
  mainSpaceName: Schema.optional(GatewayNonEmptyStringSchema),
  shared: Schema.Boolean,
  settings: GatewayRecordSchema,
  options: GatewayRecordSchema,
}).annotate({
  identifier: "PluginDeclareContext",
  description:
    "What a plugin's init hook receives: the Space's display name when supplied by the host, the display name of the declaring person's main Space when this Space is another one, whether it is shared, its settings, and that plugin's own options.",
})
export type PluginDeclareContext = Schema.Schema.Type<
  typeof PluginDeclareContextSchema
>

export const TaskDeclarationSchema = Schema.Struct({
  plugin: Schema.optional(GatewayNonEmptyStringSchema),
  key: SpaceDeclarationKeySchema,
  member: Schema.optional(GatewayNonEmptyStringSchema),
  digest: GatewayContentAddressSchema,
  withoutGoal: Schema.optional(Schema.Literal(true)),
  warm: Schema.optional(Schema.Literal("always")),
  default: Schema.optional(Schema.Literal(true)),
  catches: Schema.optional(DeclarationCatchesSchema),
  place: Schema.optional(TaskPlaceRequestSchema),
})
  .annotate({
    identifier: "TaskDeclaration",
    description:
      "The declaration a Space-authored root Task was created from: its plugin and key, the member whose private root it is, the declaration's digest, whether it has no goal, whether it is always warm, whether it claims the Space's default root, what raised kinds it catches, and the place it names. Only the Space's converge sets it.",
  })
  .annotate(KEPT_EXACT_CONTRACT_BODY)
export type TaskDeclaration = Schema.Schema.Type<typeof TaskDeclarationSchema>

export function taskDeclarationRef(
  declaration: Pick<TaskDeclaration, "plugin" | "key">,
): SpaceDeclarationRef {
  return declaration.plugin === undefined
    ? { key: declaration.key }
    : { plugin: declaration.plugin, key: declaration.key }
}

export const PLUGIN_DECLARE_EVENT = "outer.declare" as const

export const PREWARM_PLUGIN_ID = "outer.prewarm" as const
