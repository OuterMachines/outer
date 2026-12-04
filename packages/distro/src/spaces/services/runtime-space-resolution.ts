import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { RuntimeUserSpaceRecord } from "#outer/gateway/http/types"
import { activeRuntimePlanForUser } from "#outer/runtime/effective-plan"
import { pinnedProvidersForDeclaration } from "#outer/spaces/declaration-providers"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  SpaceRulesStore,
  type SpaceRulesPin,
  type SpaceRulesView,
} from "#outer/spaces/space-rules"
import { type RuntimeSpaceManifestComposition } from "#outer/spaces/services/runtime-space-manifest-composition"
import {
  type ResolvedSpaceComposition,
  resolvedSpaceComposition,
  resolvedSpaceCompositionFromDeclaration,
  type SpaceCompositionProviderDescriptor,
} from "#outer/spaces/space-composition"
import type { GatewayRuntimePlan, GatewaySpace } from "@outer/gate"
import {
  type SpaceRules,
  SpaceRulesPoliciesSchema,
  spaceRulesRuntimeManifest,
} from "@outer/gate/contracts/space-rules"
import {
  type GatewayRecord,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { type SpaceSelectionPolicy } from "@outer/spaces"
import { Effect, Option, Schema } from "effect"

function recordFromUnknown(value: unknown): GatewayRecord {
  return Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
    () => ({}),
  )
}

function selectionPolicyFromComposition(input: {
  readonly policy?: SpaceSelectionPolicy
  readonly items: ReadonlyArray<{
    readonly id: string
    readonly enabled?: boolean
  }>
}): SpaceSelectionPolicy | undefined {
  const enabled = new Set(input.policy?.enabled ?? [])
  const disabled = new Set(input.policy?.disabled ?? [])
  for (const item of input.items) {
    const id = item.id.trim()
    if (!id) continue
    if (item.enabled === false) {
      enabled.delete(id)
      disabled.add(id)
    } else {
      disabled.delete(id)
      enabled.add(id)
    }
  }
  const policy: SpaceSelectionPolicy = {}
  if (enabled.size > 0) Object.assign(policy, { enabled: [...enabled] })
  if (disabled.size > 0) Object.assign(policy, { disabled: [...disabled] })
  return policy
}

function hasSelectionPolicy(value: SpaceSelectionPolicy | undefined) {
  return Boolean(value?.enabled?.length || value?.disabled?.length)
}

function compositionPolicies(
  composition: RuntimeSpaceManifestComposition,
): Record<string, SpaceSelectionPolicy> | undefined {
  const skills = selectionPolicyFromComposition({
    policy: composition.skillPolicy,
    items: composition.skills,
  })
  const policies: Record<string, SpaceSelectionPolicy> = {}
  if (hasSelectionPolicy(skills) && skills) policies.skills = skills
  return policies
}

function makeSpaceFromComposition(input: {
  readonly composition: RuntimeSpaceManifestComposition
  readonly manifest?: GatewayRecord
  readonly slug: string
  readonly id: string
  readonly name: string
  readonly displayName: string
  readonly description: string | null
}) {
  const metadata = input.composition.metadata
  const baseManifest = { ...input.manifest }
  delete baseManifest.policies
  delete baseManifest.workspace
  delete baseManifest.runtime
  delete baseManifest.mcpServers
  delete baseManifest.permissions
  delete baseManifest.capabilities
  const { skills: _skills, ...authoredPolicies } = Schema.decodeUnknownSync(
    SpaceRulesPoliciesSchema,
  )(input.manifest?.policies ?? {})
  const policies = {
    ...authoredPolicies,
    ...compositionPolicies(input.composition),
  }
  const manifest = {
    ...baseManifest,
    version: 1 as const,
    slug: input.slug,
    id: input.id,
    name: input.name,
    displayName: input.displayName,
    description: input.description,
  }
  if (policies && Object.keys(policies).length > 0)
    Object.assign(manifest, { policies })
  if (input.composition.workspace !== undefined)
    Object.assign(manifest, { workspace: input.composition.workspace })
  if (input.composition.runtime !== undefined)
    Object.assign(manifest, { runtime: input.composition.runtime })
  if (input.composition.mcpServers.length > 0)
    Object.assign(manifest, { mcpServers: input.composition.mcpServers })
  if (input.composition.permissions.length > 0)
    Object.assign(manifest, { permissions: input.composition.permissions })
  if (input.composition.capabilities.length > 0)
    Object.assign(manifest, { capabilities: input.composition.capabilities })
  if (metadata) Object.assign(manifest, { metadata })
  return {
    __outerSpaceModule: "@outer/spaces/SpaceModule",
    version: 1,
    slug: input.slug,
    id: input.id,
    name: input.name,
    displayName: input.displayName,
    description: input.description,
    manifest,
  } as const
}

function runtimeSpaceFromRules(input: {
  readonly spaceSlug: string
  readonly userSpace: RuntimeUserSpaceRecord
  readonly rules: SpaceRules
  readonly providers: ReadonlyArray<SpaceCompositionProviderDescriptor>
}): GatewaySpace {
  const manifest = recordFromUnknown(
    spaceRulesRuntimeManifest({
      slug: input.spaceSlug,
      id: input.userSpace.id,
      rules: input.rules,
    }),
  )
  const ruleComposition = resolvedSpaceCompositionFromDeclaration({
    declaration: input.rules,
    providers: input.providers,
  })
  const workspace: NonNullable<ResolvedSpaceComposition["workspace"]> = {
    mode:
      input.userSpace.workspaceMode === "isolated"
        ? input.userSpace.workspaceMode
        : "shared",
  }
  const composition = resolvedSpaceComposition({
    providers: ruleComposition.providers,
    capabilities: [
      { type: "workspace", workspace },
      ...(input.userSpace.workingDirectory
        ? [
            {
              type: "runtime",
              runtime: {
                ...ruleComposition.runtime,
                workingDirectory: input.userSpace.workingDirectory,
              },
            },
          ]
        : ruleComposition.runtime === undefined
          ? []
          : [{ type: "runtime", runtime: ruleComposition.runtime }]),
      ...(ruleComposition.skillPolicy
        ? [{ type: "skill_policy", ...ruleComposition.skillPolicy }]
        : []),
      ...ruleComposition.mcpServers.map((server) => ({
        type: "mcp_server",
        server,
      })),
    ],
  })
  const space = makeSpaceFromComposition({
    composition,
    manifest,
    slug: input.spaceSlug,
    id: input.userSpace.id,
    name: input.rules.name,
    displayName: input.rules.name,
    description: input.rules.description ?? null,
  })
  return { id: `space:${space.slug}`, space }
}

export function resolveRuntimeSpace(input: {
  readonly personId: string
  readonly spaceId: string
  readonly rules?: SpaceRulesPin | undefined
  readonly plan?: GatewayRuntimePlan
  readonly collective?: CollectiveContextRef | undefined
}) {
  return Effect.gen(function* () {
    const plan = input.plan ?? (yield* activeRuntimePlanForUser(input.personId))
    const spaces = yield* OuterSpacesRepository
    const actingPrincipal = input.collective ?? personRef(input.personId)
    const userSpace = yield* spaces
      .getUserSpaceById(actingPrincipal, input.spaceId)
      .pipe(Effect.orElseSucceed(() => null))
    if (userSpace === null)
      return (
        plan.spaceModules.find((module) => module.space.id === input.spaceId) ??
        null
      )
    const store = yield* SpaceRulesStore
    const view = yield* (
      input.rules === undefined
        ? store.current(userSpace.id)
        : store.at({ spaceId: userSpace.id, pin: input.rules })
    ).pipe(
      Effect.map((found): SpaceRulesView | null => found),
      Effect.catchIf(
        (cause) => cause.code === "rules_missing",
        () => Effect.succeed(null),
      ),
    )
    if (view === null) return null
    return runtimeSpaceFromRules({
      spaceSlug: userSpace.slug,
      userSpace,
      rules: view.rules,
      providers: yield* pinnedProvidersForDeclaration({
        declaration: view.rules,
      }),
    })
  })
}

export function runtimeSpaceFromOwnedComposition(input: {
  readonly userSpace: RuntimeUserSpaceRecord
  readonly composition: ResolvedSpaceComposition
}): GatewaySpace {
  const space = makeSpaceFromComposition({
    composition: input.composition,
    slug: input.userSpace.slug,
    id: input.userSpace.id,
    name: input.userSpace.displayName,
    displayName: input.userSpace.displayName,
    description: input.userSpace.description,
  })
  return { id: `space:${space.slug}`, space }
}
