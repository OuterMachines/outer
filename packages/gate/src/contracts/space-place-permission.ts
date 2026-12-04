import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { Schema } from "effect"

const Text = GatewayNonEmptyStringSchema

export const SpacePermissionChoiceSchema = Schema.Literals([
  "ask_for_approval",
  "approve_for_me",
  "full_access",
]).annotate({
  description:
    "Ask for approval asks the person for anything outside the Task's own copy and for the internet; Approve for me lets the harness's own reviewer, or Outer's request reviewer for a harness without one, answer and asks the person only about what it rates risky; Full access asks no one inside that place.",
})
export type SpacePermissionChoice = Schema.Schema.Type<
  typeof SpacePermissionChoiceSchema
>

export const SPACE_PERMISSION_CHOICE_ORDER: ReadonlyArray<SpacePermissionChoice> =
  ["ask_for_approval", "approve_for_me", "full_access"]

export type ManagedPermissionCap = {
  readonly maxChoice: SpacePermissionChoice | undefined
  readonly webAccess: boolean | undefined
  readonly commandNetwork: boolean | undefined
}

export function choiceAboveManagedCap(
  choice: SpacePermissionChoice,
  ceiling: SpacePermissionChoice | undefined,
) {
  return (
    ceiling !== undefined &&
    SPACE_PERMISSION_CHOICE_ORDER.indexOf(choice) >
      SPACE_PERMISSION_CHOICE_ORDER.indexOf(ceiling)
  )
}

export function clampManagedChoice(
  choice: SpacePermissionChoice,
  ceiling: SpacePermissionChoice | undefined,
) {
  return choiceAboveManagedCap(choice, ceiling) && ceiling !== undefined
    ? ceiling
    : choice
}

export const CommandSandboxSchema = Schema.Literals([
  "workspace_write",
  "none",
]).annotate({
  description:
    "How the harness confines the commands it runs. workspace_write sandboxes each command: it reads anywhere, writes only the Task's folders and temp, and has the network only when the place's web access gives commands the network, and a command that needs more asks under the permission choice. none runs commands as they are.",
})
export type CommandSandbox = Schema.Schema.Type<typeof CommandSandboxSchema>

export const HarnessApprovalSchema = Schema.Struct({
  choice: SpacePermissionChoiceSchema,
  sandbox: CommandSandboxSchema,
  commandNetwork: Schema.Boolean,
}).annotate({
  description:
    "The permission choice and command sandbox the harness applies for the Attempt's place, and whether a sandboxed command reaches the network, from that place's web access.",
})
export type HarnessApproval = Schema.Schema.Type<typeof HarnessApprovalSchema>

export const SpaceCommandRuleSchema = Schema.Struct({
  prefix: Schema.Array(Text).check(Schema.isMinLength(1)),
  decision: Schema.Literals(["allow", "ask", "forbidden"]),
}).annotate({
  description:
    "A command rule: a plain command whose words start with prefix runs without asking (allow), always asks (ask) or is refused (forbidden).",
})
export type SpaceCommandRule = Schema.Schema.Type<typeof SpaceCommandRuleSchema>

export const PlaceWebAccessSchema = Schema.Struct({
  enabled: Schema.Boolean,
  commandNetwork: Schema.optional(Schema.Boolean),
}).annotate({
  description:
    "Web access for the Tasks one place runs. enabled offers each harness's own web tools, such as web search and fetching a page, and every other web tool, and gives the place's commands the network: those the harness sandboxes, and those that reach out through the Gateway's egress broker, which, while they are without it, refuses them every destination but the Outer API and those the Space grants them, such as a repository route, a saved password's site or the Space's private network. commandNetwork false keeps the web tools but leaves the commands without the network, as Codex does by default; it only narrows, so with enabled false neither is given. Turning either on widens the place's permissions.",
})
export type PlaceWebAccess = Schema.Schema.Type<typeof PlaceWebAccessSchema>

export const EffectiveWebAccessSchema = Schema.Struct({
  enabled: Schema.Boolean,
  commandNetwork: Schema.Boolean,
})
export type EffectiveWebAccess = Schema.Schema.Type<
  typeof EffectiveWebAccessSchema
>

export function effectiveWebAccess(
  value: PlaceWebAccess | undefined,
): EffectiveWebAccess {
  const enabled = value?.enabled ?? true
  return { enabled, commandNetwork: enabled && (value?.commandNetwork ?? true) }
}

export const WhoMayRunSchema = Schema.Literals(["owner", "space"]).annotate({
  description:
    "Who may run work in one place: owner runs only the work of the person the place belongs to; space also runs the work of everyone in this Space. Every place starts with owner, and only its owner may turn space on.",
})
export type WhoMayRun = Schema.Schema.Type<typeof WhoMayRunSchema>

export type SpacePermissionSettings = {
  readonly choice: SpacePermissionChoice
  readonly commandRules: ReadonlyArray<SpaceCommandRule>
  readonly webAccess: EffectiveWebAccess
  readonly whoMayRun: WhoMayRun
}

export type DeclaredPlaceSettings = {
  readonly defaultPermission?: SpacePermissionChoice | undefined
  readonly defaultWebAccess?: PlaceWebAccess | undefined
}

export function declaredSpacePermission(
  declared: DeclaredPlaceSettings | undefined,
): SpacePermissionSettings {
  return {
    choice: declared?.defaultPermission ?? "ask_for_approval",
    commandRules: [],
    webAccess: effectiveWebAccess(declared?.defaultWebAccess),
    whoMayRun: "owner",
  }
}
