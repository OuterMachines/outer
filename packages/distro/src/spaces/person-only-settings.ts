import type { SpaceModuleMutation } from "@outer/gate"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { Schema } from "effect"

export const PERSON_ONLY_SETTING = "person_only_setting"

type PersonOnlyChange = {
  readonly what: string
  readonly ask: string
}

const IN_SETTINGS = "ask the person to change it in the Space's settings."

export const personOnlyChange = (
  what: string,
  ask: string = IN_SETTINGS,
): PersonOnlyChange => ({
  what,
  ask,
})

export const ATTACH_PLACE_CHANGE = personOnlyChange(
  "attach a place",
  "draft it with draft_config, subject place and action attach, and the person adds it from the form.",
)

export const DETACH_PLACE_CHANGE = personOnlyChange(
  "detach a place",
  "draft it with draft_config, subject place and action detach, and the person removes it from the form.",
)

export const SPACE_AGENT_CHANGE = personOnlyChange(
  "set the Space's agent",
  "draft it with draft_config, subject space_agents, and the person chooses it from the form.",
)

export const FOLDER_INSTRUCTIONS_CHANGE = personOnlyChange(
  "set how much of a Folder's AGENTS.md files this Space's Tasks are given",
)

export const IDLE_COMPACTION_CHANGE = personOnlyChange(
  "turn background compaction of this Space's standing conversation on or off",
)

const PERMISSION_REVIEW_CHANGE = personOnlyChange(
  "choose who reviews this Space's permission requests",
)

type ExecutionDefaults = NonNullable<
  SpaceRules["policies"]["executionDefaults"]
>

const samePermission = Schema.toEquivalence(
  Schema.UndefinedOr(ExecutionSelectionTupleSchema),
)

function executionDefaultsChange(
  before: ExecutionDefaults | undefined,
  after: ExecutionDefaults | undefined,
): PersonOnlyChange | undefined {
  if (before?.agentId !== after?.agentId) return SPACE_AGENT_CHANGE
  if (
    !samePermission(before?.permission, after?.permission) ||
    before?.permissionReviewer !== after?.permissionReviewer
  )
    return PERMISSION_REVIEW_CHANGE
  return undefined
}

export function personOnlyMutationChange(
  mutation: SpaceModuleMutation,
  rules: SpaceRules,
): PersonOnlyChange | undefined {
  const current = rules.policies.executionDefaults
  switch (mutation.type) {
    case "runtime.places.attach":
      return ATTACH_PLACE_CHANGE
    case "runtime.places.detach":
      return DETACH_PLACE_CHANGE
    case "runtime.places.order.set":
      return personOnlyChange("set the order of the Space's places")
    case "runtime.managerComputers.set":
      return personOnlyChange(
        "choose the computers this Space's Tasks think on",
      )
    case "runtime.workspaceProvider.set":
      return personOnlyChange("choose the provider of the Space's places")
    case "callable.admission.replace":
      return personOnlyChange("turn the Space's tools on or off")
    case "retention.set":
      return personOnlyChange("change how long the Space keeps its work")
    case "runtime.processor.set":
    case "runtime.processors.set":
      return personOnlyChange("choose which harnesses' tools this Space offers")
    case "runtime.model.set":
    case "runtime.modelBindings.set":
      return personOnlyChange(
        "choose the models and providers this Space's Tasks run on",
      )
    case "runtime.evidenceSearchProvider.set":
      return personOnlyChange(
        "choose where this Space's work is indexed for search",
      )
    case "folders.prewarm.set":
      return personOnlyChange("turn a folder's prewarm on or off")
    case "folders.instructions.set":
      return FOLDER_INSTRUCTIONS_CHANGE
    case "conversations.idle_compaction.set":
      return IDLE_COMPACTION_CHANGE
    case "execution.defaults.set":
      return executionDefaultsChange(current, mutation.defaults)
    case "execution.defaults.clear":
      return executionDefaultsChange(current, undefined)
    case "service.upsert":
    case "service.remove":
    case "service.settings.set":
    case "workflow.intent.set":
    case "skill.policy.set":
    case "skill.policy.clear":
    case "skill.policy.replace":
      return undefined
    default: {
      const unclassified: never = mutation
      return unclassified
    }
  }
}

export function personOnlyMutationsChange(
  mutations: ReadonlyArray<SpaceModuleMutation>,
  rules: SpaceRules,
): PersonOnlyChange | undefined {
  for (const mutation of mutations) {
    const found = personOnlyMutationChange(mutation, rules)
    if (found !== undefined) return found
  }
  return undefined
}

export function personOnlySettingMessage(found: PersonOnlyChange) {
  return `${PERSON_ONLY_SETTING}: an Attempt cannot ${found.what}, because it changes where and how this Space's work runs; ${found.ask} Nothing changed.`
}
