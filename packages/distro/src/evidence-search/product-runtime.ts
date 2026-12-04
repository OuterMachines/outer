import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { Effect, Layer } from "effect"
import { evidenceSearchArtifactProviderHost } from "#outer/evidence-search/artifact-provider-host"
import {
  EvidenceSearchProviderHost,
  EvidenceSearchProviderInventory,
  EvidenceSearchProviderUnavailableError,
  type EvidenceSearchSpaceBinding,
} from "#outer/evidence-search/provider-resolver"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { activeRuntimePlanForUser } from "#outer/runtime/effective-plan"
import { resolveRuntimeSpace } from "#outer/spaces/services/runtime-space-resolution"
import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"
import {
  resolveSpaceAdmissionOwner,
  resolveSpaceOwner,
} from "#outer/spaces/task-space-access"
import { CollectiveSpaceComposition } from "#outer/collectives/collective-space-composition"
import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"

type EvidenceSearchOwner = {
  readonly personId: string
  readonly spaceId: string
}

function unavailable(owner: EvidenceSearchOwner, reason: string) {
  return new EvidenceSearchProviderUnavailableError({
    spaceId: owner.spaceId,
    providerId: "unresolved",
    reason,
  })
}

function spaceTenantPersonId(input: {
  readonly owner: EvidenceSearchOwner
  readonly author: OwnerPrincipalRef
  readonly spaceOwner: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    if (ownerPrincipalRefsEqual(input.author, input.spaceOwner))
      return input.owner.personId
    if (input.spaceOwner.kind !== "context_identity") {
      return yield* Effect.fail(
        unavailable(
          input.owner,
          `Space ${input.owner.spaceId} is not a person-owned shared Space.`,
        ),
      )
    }
    return input.spaceOwner.contextIdentityId
  })
}

function personSpaceInventory(input: {
  readonly owner: EvidenceSearchOwner
  readonly author: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const access = yield* resolveSpaceAdmissionOwner({
      spaceId: input.owner.spaceId,
      principal: input.author,
    })
    const tenantPersonId = yield* spaceTenantPersonId({
      owner: input.owner,
      author: input.author,
      spaceOwner: access.spaceOwner,
    })
    const plan = yield* activeRuntimePlanForUser(tenantPersonId)
    const space = yield* resolveRuntimeSpace({
      personId: tenantPersonId,
      spaceId: input.owner.spaceId,
      plan,
    })
    return { tenantPersonId, spaceSlug: access.spaceSlug, space }
  })
}

function collectiveSpaceInventory(input: {
  readonly owner: EvidenceSearchOwner
  readonly collective: CollectiveContextRef
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const composition = yield* CollectiveSpaceComposition
    const owned = yield* composition.resolveForOwner({
      personId: input.owner.personId,
      owner: input.collective,
      spaceId: input.owner.spaceId,
    })
    return {
      tenantPersonId: input.owner.personId,
      spaceSlug: input.spaceSlug,
      space: owned.space,
    }
  })
}

function resolveProductInventory(owner: EvidenceSearchOwner) {
  return Effect.gen(function* () {
    const author = personRef(owner.personId)
    const spaceOwner = yield* resolveSpaceOwner(owner.spaceId)
    const resolved =
      spaceOwner.owner.kind === "collective" &&
      !ownerPrincipalRefsEqual(spaceOwner.owner, author)
        ? yield* collectiveSpaceInventory({
            owner,
            collective: spaceOwner.owner,
            spaceSlug: spaceOwner.spaceSlug,
          })
        : yield* personSpaceInventory({ owner, author })
    if (!resolved.space || resolved.space.space.id !== owner.spaceId) {
      return yield* Effect.fail(
        unavailable(
          owner,
          `Space ${owner.spaceId} is unavailable for Evidence Search.`,
        ),
      )
    }
    const runtime = resolvedSpaceCompositionFromManifest(
      resolved.space.space.manifest,
    ).runtime
    const selectedProviderId = runtime?.evidenceSearchProviderId?.trim() || null
    const binding: EvidenceSearchSpaceBinding = {
      personId: owner.personId,
      ownerPrincipal: author,
      spaceId: owner.spaceId,
      spaceSlug: resolved.spaceSlug,
      selectedProviderId,
      allowedProviderIds: [...(runtime?.evidenceSearchProviders ?? [])],
    }
    return {
      binding,
      sources: yield* listActiveGatewayPluginRuntimeSourcesForUser(
        resolved.tenantPersonId,
      ),
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof EvidenceSearchProviderUnavailableError
        ? cause
        : unavailable(
            owner,
            `Evidence Search inventory failed for user ${owner.personId} in Space ${owner.spaceId}.`,
          ),
    ),
  )
}

type ProductInventoryServices = Effect.Services<
  ReturnType<typeof resolveProductInventory>
>

/**
 * Product composition is the only place that turns the active Space and
 * artifact roster into the generic Evidence Search inventory. It never names
 * or constructs a first-party provider implementation.
 */
export const evidenceSearchProductInventoryLayer = Layer.effect(
  EvidenceSearchProviderInventory,
  Effect.gen(function* () {
    const productContext = yield* Effect.context<ProductInventoryServices>()
    return EvidenceSearchProviderInventory.of({
      forSpace: (owner) =>
        resolveProductInventory(owner).pipe(Effect.provide(productContext)),
    })
  }),
)

/** Artifact-host adapter kept at the generic protocol boundary. */
export const evidenceSearchProductProviderHostLayer = Layer.effect(
  EvidenceSearchProviderHost,
  evidenceSearchArtifactProviderHost,
)
