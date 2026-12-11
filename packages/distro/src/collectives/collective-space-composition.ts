import { eq } from "drizzle-orm"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  includedProductPlugins,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import {
  CollectiveContextRefSchema,
  type CollectiveContextRef,
} from "@outer/gate/contracts/collective-context"
import {
  type ContextIdentityRef,
  ContextIdentityRefSchema,
} from "@outer/gate/contracts/context-identity"
import {
  GatewayRuntimePlanContext,
  type GatewayRuntimePlan,
  type GatewaySpace,
} from "@outer/gate"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import type { CollectiveSpaceConfigurationProof } from "@outer/gate/contracts/collective-space-commands"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import { resolveCollectivePreparedComposition } from "#outer/collectives/collective-prepared-composition"
import {
  readCollectiveSpaceConfigurationProof,
  verifyCollectiveSpaceConfigurationProof,
} from "#outer/collectives/collective-space-configuration-proof"
import { CollectiveSpaceManagementError } from "#outer/collectives/collective-space-service"
import { AdmitSubmissionCommandStateSchema } from "@outer/gate/contracts/admit-submission"
import { outerAdmitSubmissionCommands } from "#outer/database/task-schema"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { type PluginScope, selectForScope } from "#outer/plugins/plugin-scope"
import { runtimePlanWithLoadedPlugins } from "#outer/runtime/effective-plan"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { runtimeSpaceFromOwnedComposition } from "#outer/spaces/services/runtime-space-resolution"
import { TaskQueryService } from "#outer/task/queries/service"
import { spaceDeclarationsAuthorityRef } from "#outer/spaces/declared-root"
import * as Crypto from "@outer/utils/crypto"

const OriginAuthoritySchema = Schema.Struct({
  commandKey: Schema.NonEmptyString,
  rootId: Schema.NonEmptyString,
  ownerPrincipal: CollectiveContextRefSchema,
  actingPrincipal: ContextIdentityRefSchema,
  authoritySource: Schema.Literal("collective_authority"),
  authorityRef: Schema.NonEmptyString,
})

type CollectiveOwnedSpaceComposition = {
  readonly plan: GatewayRuntimePlan
  readonly pluginScope: PluginScope
  readonly space: GatewaySpace
  readonly ownerScope: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId: string
    readonly declarationDigest: string
  }
}
export class CollectiveSpaceComposition extends Context.Service<
  CollectiveSpaceComposition,
  {
    readonly resolveForOwner: (input: {
      readonly personId: string
      readonly owner: CollectiveContextRef
      readonly spaceId: string
    }) => Effect.Effect<
      CollectiveOwnedSpaceComposition,
      CollectiveSpaceManagementError
    >
    readonly resolveForTask: (
      taskId: string,
    ) => Effect.Effect<
      CollectiveOwnedSpaceComposition & { readonly task: TaskRecord },
      CollectiveSpaceManagementError
    >
  }
>()("@outer/distro/CollectiveSpaceComposition") {}

export const collectiveSpaceCompositionLayer = Layer.effect(
  CollectiveSpaceComposition,
  Effect.gen(function* () {
    const tasks = yield* TaskQueryService
    const members = yield* CollectiveMembershipAuthority
    const spaces = yield* OuterSpacesRepository
    const rulesStore = yield* SpaceRulesStore
    const database = yield* SqliteGatewayDatabase
    const basePlan = yield* GatewayRuntimePlanContext
    const loadedPlugins = yield* LoadedPlugins
    const distribution = yield* ProductDistributionService
    const verifier = yield* FleetEd25519Verifier
    const crypto = yield* Crypto.Crypto
    const workspace = yield* WorkspaceAuthorityService
    const fail = (message: string) =>
      Effect.fail(new CollectiveSpaceManagementError({ message }))
    const boundary = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        Crypto.Crypto | WorkspaceAuthorityService | FleetEd25519Verifier
      >,
    ) =>
      effect.pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(WorkspaceAuthorityService, workspace),
        Effect.provideService(FleetEd25519Verifier, verifier),
        Effect.mapError((cause) =>
          cause instanceof CollectiveSpaceManagementError
            ? cause
            : new CollectiveSpaceManagementError({
                message:
                  "Collective prepared composition could not be resolved.",
                cause,
              }),
        ),
      )
    const build = (
      owner: CollectiveContextRef,
      actor: ContextIdentityRef,
      proof: CollectiveSpaceConfigurationProof,
    ) =>
      Effect.gen(function* () {
        const ownedSpace = yield* spaces.getUserSpace(owner, proof.spaceSlug)
        if (!ownedSpace || ownedSpace.id !== proof.spaceId)
          return yield* fail("Collective Task has no exact owner-scoped Space.")
        const composition = yield* resolveCollectivePreparedComposition({
          productPlugins: includedProductPlugins(distribution),
          declaration: proof.rules,
        })
        const pluginScope = yield* loadedPlugins.scopeOf({
          spaceId: ownedSpace.id,
          person: actor.contextIdentityId,
        })
        const pinned = selectForScope((yield* loadedPlugins.current).plugins, {
          scope: pluginScope,
          pluginId: (plugin) => plugin.pluginId,
          places: (plugin) => plugin.places,
        })
        return {
          plan: runtimePlanWithLoadedPlugins(basePlan, pinned, {
            scope: pluginScope,
            person: actor.contextIdentityId,
          }),
          pluginScope,
          space: runtimeSpaceFromOwnedComposition({
            userSpace: ownedSpace,
            composition,
          }),
          ownerScope: {
            ownerPrincipal: owner,
            spaceId: ownedSpace.id,
            declarationDigest: proof.rulesDigest,
          },
        }
      })
    return CollectiveSpaceComposition.of({
      resolveForOwner: (input) =>
        boundary(
          Effect.gen(function* () {
            const actor = personRef(input.personId)
            const authority = yield* members.current({
              owner: input.owner,
              actor,
            })
            const space = yield* spaces.getUserSpaceById(
              input.owner,
              input.spaceId,
            )
            if (space === null)
              return yield* fail("The collective holds no such Space here.")
            const proof = yield* readCollectiveSpaceConfigurationProof(
              input.owner,
              space.id,
            ).pipe(
              Effect.provideService(OuterSpacesRepository, spaces),
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.provideService(SpaceRulesStore, rulesStore),
            )
            yield* verifyCollectiveSpaceConfigurationProof({
              owner: input.owner,
              proof,
              state: authority.state,
            })
            return yield* build(input.owner, actor, proof)
          }),
        ),
      resolveForTask: (taskId) =>
        boundary(
          Effect.gen(function* () {
            const task = yield* tasks.getTask(taskId)
            const binding = yield* tasks.getTaskOwnerBinding(taskId)
            if (
              Option.isNone(task) ||
              !binding ||
              binding.ownerPrincipal.kind !== "collective" ||
              binding.rootRef.taskId !== task.value.rootRef.taskId
            )
              return yield* fail(
                "Collective composition requires an actual Task whose root Task the collective owns.",
              )
            const owner = binding.ownerPrincipal
            const commandKey = task.value.metadata?.admitSubmissionCommandKey
            const admitted =
              typeof commandKey !== "string"
                ? undefined
                : yield* database.db
                    .select({
                      stateJson: outerAdmitSubmissionCommands.stateJson,
                    })
                    .from(outerAdmitSubmissionCommands)
                    .where(
                      eq(outerAdmitSubmissionCommands.commandKey, commandKey),
                    )
                    .get()
            if (admitted === undefined) {
              const actor = personRef(task.value.identity.personId)
              const declaration = task.value.declaration
              if (
                declaration !== undefined &&
                declaration.member !== undefined &&
                declaration.member !== actor.contextIdentityId
              )
                return yield* fail(
                  "A member's private root acts only as that member.",
                )
              const authority =
                declaration !== undefined && declaration.member === undefined
                  ? yield* members.administer({ owner, actor })
                  : yield* members.current({ owner, actor })
              const configuration =
                yield* readCollectiveSpaceConfigurationProof(
                  owner,
                  task.value.identity.spaceId,
                  task.value,
                ).pipe(
                  Effect.provideService(OuterSpacesRepository, spaces),
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.provideService(SpaceRulesStore, rulesStore),
                )
              yield* verifyCollectiveSpaceConfigurationProof({
                owner,
                proof: configuration,
                state: authority.state,
              })
              const owned = yield* build(owner, actor, configuration)
              return { ...owned, task: task.value }
            }
            const state = yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(AdmitSubmissionCommandStateSchema),
            )(admitted.stateJson)
            const decoded =
              state.result.taskRef.taskId !== taskId ||
              !task.value.initiatingEvidenceRefs.some(
                (ref) =>
                  ref.kind === "fact" &&
                  ref.taskId === taskId &&
                  ref.evidenceId === state.result.originEvidenceRef.evidenceId,
              )
                ? Option.none()
                : Schema.decodeUnknownOption(OriginAuthoritySchema)({
                    commandKey: state.commandKey,
                    rootId: state.result.rootRef.taskId,
                    ownerPrincipal: state.ownerPrincipal,
                    actingPrincipal: state.actingPrincipal,
                    authoritySource: state.authority.source,
                    authorityRef: state.authority.authorityRef,
                  })
            const origin = Option.getOrUndefined(decoded)
            if (
              origin === undefined ||
              origin.rootId !== binding.rootRef.taskId ||
              !ownerPrincipalRefsEqual(origin.ownerPrincipal, owner)
            )
              return yield* fail(
                "The original Task actor and exact host admission evidence are missing or ambiguous.",
              )
            const declared =
              origin.authorityRef ===
              spaceDeclarationsAuthorityRef(task.value.spaceRef.spaceId)
            const member = task.value.declaration?.member
            if (
              declared &&
              member !== undefined &&
              (origin.actingPrincipal.kind !== "context_identity" ||
                origin.actingPrincipal.contextIdentityId !== member)
            )
              return yield* fail(
                "A member's private root acts only as that member.",
              )
            const authority =
              declared && member === undefined
                ? yield* members.administer({
                    owner,
                    actor: origin.actingPrincipal,
                  })
                : yield* members.current({
                    owner,
                    actor: origin.actingPrincipal,
                  })
            if (
              !declared &&
              authority.member.membershipId !== origin.authorityRef
            )
              return yield* fail(
                "The Task's author must still hold the membership it was admitted under.",
              )
            const configuration = yield* readCollectiveSpaceConfigurationProof(
              owner,
              task.value.identity.spaceId,
              task.value,
            ).pipe(
              Effect.provideService(OuterSpacesRepository, spaces),
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.provideService(SpaceRulesStore, rulesStore),
            )
            yield* verifyCollectiveSpaceConfigurationProof({
              owner,
              proof: configuration,
              state: authority.state,
            })
            const owned = yield* build(
              owner,
              origin.actingPrincipal,
              configuration,
            )
            return { ...owned, task: task.value }
          }),
        ),
    })
  }),
)
