import type {
  SpacePluginPin,
  SpaceRules,
} from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { Types } from "effect"

function keptFrom(held: SpacePluginPin | undefined, proposed: SpacePluginPin) {
  const kept: Types.Mutable<SpacePluginPin> = { ...proposed }
  delete kept.account
  delete kept.options
  if (held?.account !== undefined) kept.account = held.account
  if (held?.options !== undefined) kept.options = held.options
  return kept
}

function withAgentKept(
  proposed: SpaceRules["policies"],
  held: SpaceRules["policies"]["executionDefaults"],
) {
  const kept: Types.Mutable<SpaceRules["policies"]> = { ...proposed }
  delete kept.executionDefaults
  if (held !== undefined) kept.executionDefaults = held
  return kept
}

export function withoutOwnerOnlyChanges(input: {
  readonly before: SpaceRules | null
  readonly proposed: SpaceRules
}) {
  const plugins: Array<string> = []
  const pins = input.proposed.plugins.map((pin) => {
    const held = (input.before?.plugins ?? []).find(
      (candidate) => candidate.id === pin.id,
    )
    if (
      held?.account === pin.account &&
      canonicalJson(held?.options ?? null) ===
        canonicalJson(pin.options ?? null)
    )
      return pin
    plugins.push(pin.id)
    return keptFrom(held, pin)
  })
  const heldAgent = input.before?.policies.executionDefaults
  const agent =
    canonicalJson(heldAgent ?? null) !==
    canonicalJson(input.proposed.policies.executionDefaults ?? null)
  if (plugins.length === 0 && !agent)
    return {
      rules: input.proposed,
      refused: { plugins, agent },
    }
  const rules: Types.Mutable<SpaceRules> = {
    ...input.proposed,
    plugins: pins,
    policies: agent
      ? withAgentKept(input.proposed.policies, heldAgent)
      : input.proposed.policies,
  }
  return { rules, refused: { plugins, agent } }
}

export function ownerOnlyChangesRefused(refused: {
  readonly plugins: ReadonlyArray<string>
  readonly agent: boolean
}) {
  return refused.plugins.length > 0 || refused.agent
}

export function ownerOnlyChangesRefusal(input: {
  readonly owner: string
  readonly refused: {
    readonly plugins: ReadonlyArray<string>
    readonly agent: boolean
  }
}) {
  return [
    ...(input.refused.agent
      ? [
          `Only ${input.owner}, who owns this Space, chooses its agent and the models it uses, so the change to its executionDefaults was left out.`,
        ]
      : []),
    ...(input.refused.plugins.length > 0
      ? [
          `Only ${input.owner}, who owns this Space, chooses the accounts and settings of its plugins, so the change to ${input.refused.plugins.join(", ")} was left out.`,
        ]
      : []),
  ].join(" ")
}
