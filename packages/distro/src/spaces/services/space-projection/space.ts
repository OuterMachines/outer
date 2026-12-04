import { SpacePlacesSchema } from "@outer/gate/contracts/space-places"
import { type ProjectionData } from "#outer/spaces/services/space-projection-data"

import { type GatewaySpace, SpaceSummarySchema } from "@outer/gate"

import { SpaceSpeakerIdentitySchema } from "@outer/gate/contracts/spaces"

import { Effect, Schema, Option } from "effect"

import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"

import {
  spaceWorkspaceSummary,
  toUserSpaceResponse,
} from "#outer/gateway/http/projections"

import { placeProviderSummary } from "#outer/spaces/services/space-projection/capabilities"

import { nullableStringField, objectField } from "#outer/gateway/http/fields"

import { type ProjectedSpaceResponse } from "#outer/spaces/services/space-projection/contracts"

import {
  spaceRulesRuntime,
  spaceRulesView,
} from "#outer/spaces/services/space-projection/snapshot"

import { type RuntimeUserSpaceRecord } from "#outer/gateway/http/types"

function distributionSpaceResponse(data: ProjectionData, module: GatewaySpace) {
  return Effect.gen(function* () {
    const space = module.space
    const composition = resolvedSpaceCompositionFromManifest(space.manifest)
    const rules = space.rules
    return yield* applySpaceRulesResponse(data, space.slug, {
      id: space.id,
      ownerPrincipal: data.ownerPrincipal,
      slug: space.slug,
      displayName: space.displayName,
      description: space.description,
      spaceAvatar:
        module.spaceAvatar ??
        space.spaceAvatar ??
        space.manifest.spaceAvatar ??
        null,
      speakerIdentity: Option.getOrUndefined(
        Schema.decodeUnknownOption(SpaceSpeakerIdentitySchema)(
          rules?.settings.speakerIdentity,
        ),
      ),
      spaceColor:
        module.spaceColor ??
        space.spaceColor ??
        space.manifest.spaceColor ??
        null,
      workspaceMode: composition.workspace?.mode ?? "shared",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      activeThreadId: data.activeThreadIdBySpace.get(space.slug) ?? null,
      workspace: spaceWorkspaceSummary(
        composition.runtime?.workingDirectory ?? null,
      ),
      sandbox: placeProviderSummary(data, space.slug),
      workspaceProviderId: composition.runtime?.workspaceProviderId ?? null,
      places: composition.runtime?.places ?? null,
    })
  })
}

function applySpaceRulesResponse(
  data: ProjectionData,
  spaceSlug: string,
  response: ProjectedSpaceResponse,
) {
  return Effect.gen(function* () {
    const declaration = spaceRulesView(data, spaceSlug)?.rules
    const runtime = spaceRulesRuntime(data, spaceSlug)
    const projectedWorkspace = spaceWorkspaceSummary(
      nullableStringField(runtime, "workingDirectory"),
    )
    return {
      ...response,
      displayName: declaration?.name ?? response.displayName,
      description: declaration
        ? (declaration.description ?? null)
        : response.description,
      spaceAvatar:
        declaration && declaration.avatar !== undefined
          ? declaration.avatar
          : response.spaceAvatar,
      spaceColor:
        declaration && declaration.color !== undefined
          ? declaration.color
          : response.spaceColor,
      speakerIdentity: declaration
        ? Option.getOrUndefined(
            Schema.decodeUnknownOption(SpaceSpeakerIdentitySchema)(
              declaration.settings.speakerIdentity,
            ),
          )
        : response.speakerIdentity,
      workspace:
        projectedWorkspace.kind === "explicit"
          ? projectedWorkspace
          : response.workspace,
      workspaceProviderId:
        nullableStringField(runtime, "workspaceProviderId") ??
        response.workspaceProviderId ??
        null,
      places: Option.getOrElse(
        Schema.decodeUnknownOption(SpacePlacesSchema)(
          objectField(runtime, "places"),
        ),
        () => response.places ?? null,
      ),
      activeThreadId: data.activeThreadIdBySpace.get(spaceSlug) ?? null,
    }
  })
}

function userSpaceResponse(
  data: ProjectionData,
  space: RuntimeUserSpaceRecord,
) {
  return applySpaceRulesResponse(data, space.slug, toUserSpaceResponse(space))
}

function ownedDistributionSpaceResponse(
  data: ProjectionData,
  module: GatewaySpace,
  space: RuntimeUserSpaceRecord,
): Effect.Effect<ProjectedSpaceResponse> {
  return Effect.gen(function* () {
    const distribution = yield* distributionSpaceResponse(data, module)
    const owned = yield* userSpaceResponse(data, space)
    return {
      ...distribution,
      ...owned,
      spaceAvatar: owned.spaceAvatar ?? distribution.spaceAvatar,
      spaceColor: owned.spaceColor ?? distribution.spaceColor,
      workspace:
        owned.workspace.kind === "explicit"
          ? owned.workspace
          : distribution.workspace,
      sandbox: distribution.sandbox,
    }
  })
}

export function listedSpaces(data: ProjectionData) {
  return Effect.gen(function* () {
    const joined = yield* Schema.decodeUnknownEffect(
      Schema.Array(SpaceSummarySchema),
      { onExcessProperty: "error" },
    )(
      yield* Effect.forEach(data.joinedSpaces, (space) =>
        joinedSpaceResponse(data, space),
      ),
    )
    return [...(yield* allSpaces(data)), ...joined].filter(
      (space) => !data.archivedSpaceIds.includes(space.id),
    )
  })
}

function joinedSpaceResponse(
  data: ProjectionData,
  space: RuntimeUserSpaceRecord,
) {
  return applySpaceRulesResponse(
    {
      ...data,
      spaceRules: data.joinedSpaceRules.filter(
        (view) => view.spaceId === space.id,
      ),
      activeThreadIdBySpace: new Map(),
    },
    space.slug,
    toUserSpaceResponse(space),
  )
}

export function allSpaces(data: ProjectionData) {
  return Effect.gen(function* () {
    const userSpacesBySlug = new Map(
      data.userSpaces.map((space) => [space.slug, space]),
    )
    const visiblePlanSpaces = data.plan.spaceModules
    const visiblePlanSpaceSlugs = new Set(
      visiblePlanSpaces.map((module) => module.space.slug),
    )
    const spaces = [
      ...(yield* Effect.forEach(visiblePlanSpaces, (module) =>
        Effect.gen(function* () {
          const owned = userSpacesBySlug.get(module.space.slug)
          return owned
            ? yield* ownedDistributionSpaceResponse(data, module, owned)
            : yield* distributionSpaceResponse(data, module)
        }),
      )),
      ...(yield* Effect.forEach(
        data.userSpaces.filter(
          (space) => !visiblePlanSpaceSlugs.has(space.slug),
        ),
        (space) => userSpaceResponse(data, space),
      )),
    ]
    return yield* Schema.decodeUnknownEffect(Schema.Array(SpaceSummarySchema), {
      onExcessProperty: "error",
    })(spaces)
  })
}
