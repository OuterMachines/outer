import { forgetSpaceNameToMake } from "#outer/apps/repository"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { SpaceOperationContext } from "@outer/gate"
import {
  AppSpaceRulesResponseSchema,
  type AppSpaceMakeBodySchema,
} from "@outer/gate/contracts/apps"
import {
  isAccountSpace,
  type SpaceRules,
} from "@outer/gate/contracts/space-rules"
import { SpaceProjectionService } from "@outer/gate/contracts/spaces"
import { Clock, Data, Effect, Schema } from "effect"
import { createSpace } from "#outer/folders/space-folder"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import {
  SpaceRulesService,
  type SpaceRulesCommitResult,
  withNewSpaceFolder,
} from "#outer/spaces/services/space-rules-service"
import * as Crypto from "@outer/utils/crypto"

export class AppSpaceRulesError extends Data.TaggedError("AppSpaceRulesError")<{
  readonly code: "target_forbidden" | "wrong_target" | "invalid_request"
  readonly message: string
}> {}

type AppSpaceActor = {
  readonly appConnectionId: string
  readonly appId: string
}

function rulesResponse(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly actor: AppSpaceActor
  readonly committed: SpaceRulesCommitResult
}) {
  const view = input.committed.view
  if (!input.committed.applied || view === null)
    return Effect.fail(
      new AppSpaceRulesError({
        code: "invalid_request",
        message:
          input.committed.diagnostics
            .filter((diagnostic) => diagnostic.severity === "error")
            .map((diagnostic) => diagnostic.message)
            .join(" ") || "The Space rules were not applied.",
      }),
    )
  return Schema.decodeUnknownEffect(AppSpaceRulesResponseSchema)({
    personId: input.personId,
    spaceSlug: input.spaceSlug,
    rules: view.file,
    versionId: view.revision.versionId,
    ownerAppConnectionId: input.actor.appConnectionId,
    ownerAppId: input.actor.appId,
  })
}

function ownedSpace(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly actor: AppSpaceActor
}) {
  return Effect.gen(function* () {
    if (isAccountSpace({ slug: input.spaceSlug }))
      return yield* new AppSpaceRulesError({
        code: "target_forbidden",
        message:
          "The account Space's files change only through the account settings, never through an app's Space rules.",
      })
    const space = yield* (yield* OuterSpacesRepository).getUserSpace(
      input.context.actingPrincipal,
      input.spaceSlug,
    )
    if (
      space?.ownerAppConnectionId !== undefined &&
      space.ownerAppConnectionId !== null &&
      space.ownerAppConnectionId !== input.actor.appConnectionId
    )
      return yield* new AppSpaceRulesError({
        code: "target_forbidden",
        message: `App connection does not own space "${input.spaceSlug}"`,
      })
    return space
  })
}

function commitAppRules(input: {
  readonly context: SpaceOperationContext
  readonly spaceId: string
  readonly rules: SpaceRules
  readonly actor: AppSpaceActor
}) {
  return SpaceRulesService.use((service) =>
    service.commit({
      personId: input.context.actingPrincipal.contextIdentityId,
      spaceId: input.spaceId,
      rules: input.rules,
      author: { kind: "person" },
      ownerApp: {
        connectionId: input.actor.appConnectionId,
        appId: input.actor.appId,
      },
    }),
  )
}

export function updateAppSpaceRules(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly rules: SpaceRules
  readonly actor: AppSpaceActor
}) {
  return Effect.gen(function* () {
    const space = yield* ownedSpace(input)
    if (space === null)
      return yield* new AppSpaceRulesError({
        code: "wrong_target",
        message: `Space "${input.spaceSlug}" does not exist.`,
      })
    const committed = yield* commitAppRules({ ...input, spaceId: space.id })
    return {
      rules: yield* rulesResponse({
        personId: input.context.actingPrincipal.contextIdentityId,
        spaceSlug: input.spaceSlug,
        actor: input.actor,
        committed,
      }),
    }
  })
}

export function makeAppSpace(input: {
  readonly context: SpaceOperationContext
  readonly body: Schema.Schema.Type<typeof AppSpaceMakeBodySchema>
  readonly actor: AppSpaceActor
}) {
  return Effect.gen(function* () {
    const spaceSlug = input.body.slug?.trim() || "app-space"
    const existing = yield* ownedSpace({ ...input, spaceSlug })
    let spaceId = existing?.id
    if (existing === null) {
      const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      const id = yield* (yield* Crypto.Crypto).randomUUIDv4
      const saved = yield* withNewSpaceFolder(
        {
          actor: input.context.actingPrincipal,
          space: { id, slug: spaceSlug },
          rules: null,
        },
        (made) =>
          createSpace({
            actor: input.context.actingPrincipal,
            space: {
              id,
              slug: spaceSlug,
              displayName: input.body.rules.name,
              description: input.body.rules.description ?? null,
              workspaceMode: input.body.workspaceMode ?? "shared",
              workingDirectory: input.body.workingDirectory ?? null,
              provenance: null,
              ownerAppConnectionId: input.actor.appConnectionId,
              ownerAppId: input.actor.appId,
              createdAt,
              updatedAt: createdAt,
            },
            folder: made.folder,
          }),
      )
      spaceId = saved.id
      yield* forgetSpaceNameToMake((yield* SqliteGatewayDatabase).db, {
        personId: input.context.actingPrincipal.contextIdentityId,
        name: spaceSlug,
        madeByConnectionId: input.actor.appConnectionId,
      })
      yield* (yield* SpaceMountRepository).mountUnderMain({
        viewer: input.context.actingPrincipal,
        spaceId: saved.id,
        createdAt,
      })
    }
    if (spaceId === undefined)
      return yield* new AppSpaceRulesError({
        code: "wrong_target",
        message: `Space "${spaceSlug}" does not exist.`,
      })
    const committed = yield* commitAppRules({
      context: input.context,
      spaceId,
      rules: input.body.rules,
      actor: input.actor,
    })
    const rules = yield* rulesResponse({
      personId: input.context.actingPrincipal.contextIdentityId,
      spaceSlug,
      actor: input.actor,
      committed,
    })
    const projected = yield* (yield* SpaceProjectionService).get(
      input.context,
      spaceSlug,
    )
    return { space: projected.space, rules }
  })
}
