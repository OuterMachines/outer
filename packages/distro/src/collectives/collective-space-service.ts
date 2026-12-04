import {
  includedProductPlugins,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import {
  CollectiveSpaceCreationSchema,
  CollectiveSpaceInstantiationCommandSchema,
  CollectiveSpaceInstantiationResultSchema,
  type CollectiveSpaceCreationDecision,
  type CollectiveSpaceInstantiationCommand,
  COLLECTIVE_SPACE_INSTANTIATION_RESULT_SCHEMA_VERSION,
} from "@outer/gate/contracts/collective-space-commands"
import { createSpace } from "#outer/folders/space-folder"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  SpacePlaceAttachments,
  withInitialSpacePlaces,
} from "#outer/execution-host/space-place-attachments"
import { CollectiveIdentityLifecycle } from "#outer/collectives/collective-identity-lifecycle"
import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import { resolveCollectivePreparedComposition } from "#outer/collectives/collective-prepared-composition"
import {
  COLLECTIVE_STREAM_SUBJECT,
  CollectiveSpaceCreatedSchema,
  collectiveSpaceCreatedKind,
  decodeCollectiveSpaceCreation,
} from "#outer/collectives/collective-stream"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import {
  type SpaceRules,
  SpaceRulesSchema,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import { Clock, Context, Data, Effect, Layer, Schema } from "effect"
import { CollectiveContextPersistenceRepository } from "#outer/database/collective-context-repository"
import { sha256Hex } from "#outer/crypto/hash"
import { Journal } from "#outer/journal/journal"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  installSpaceRules,
  SpaceRulesService,
  type SpaceRulesCommitServices,
  withNewSpaceFolder,
} from "#outer/spaces/services/space-rules-service"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import type { OfferedPlaceDeclaration } from "#outer/spaces/space-rules"
import * as Crypto from "@outer/utils/crypto"

export function collectiveSpaceCreationDecisionBytes(
  value: CollectiveSpaceCreationDecision,
) {
  return new TextEncoder().encode(
    `outer.collective-space-decision.v1\0${canonicalJson(value)}`,
  )
}
export class CollectiveSpaceManagementError extends Data.TaggedError(
  "CollectiveSpaceManagementError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}
export class CollectiveSpaceService extends Context.Service<
  CollectiveSpaceService,
  {
    readonly create: (input: {
      readonly personId: string
      readonly command: CollectiveSpaceInstantiationCommand
    }) => Effect.Effect<
      Schema.Schema.Type<typeof CollectiveSpaceInstantiationResultSchema>,
      CollectiveSpaceManagementError,
      SpaceRulesCommitServices
    >
  }
>()("@outer/distro/CollectiveSpaceService") {}

const decodeCreated = Schema.decodeUnknownEffect(CollectiveSpaceCreatedSchema)

export const collectiveSpaceServiceLayer = Layer.effect(
  CollectiveSpaceService,
  Effect.gen(function* () {
    const members = yield* CollectiveMembershipAuthority
    const collectives = yield* CollectiveContextPersistenceRepository
    const collectiveIdentities = yield* CollectiveIdentityLifecycle
    const spaces = yield* OuterSpacesRepository
    const places = yield* SpacePlaceAttachments
    const journal = yield* Journal
    const distribution = yield* ProductDistributionService
    const crypto = yield* Crypto.Crypto
    const folderRepository = yield* SpaceFolderRepository
    const resourceRuntime = yield* SpaceFolderRuntimeService
    const mounts = yield* SpaceMountRepository
    const fail = (message: string) =>
      Effect.fail(new CollectiveSpaceManagementError({ message }))
    const digest = (value: Parameters<typeof canonicalJson>[0]) =>
      sha256Hex([
        "outer.collective-space-instantiation.v1\0",
        canonicalJson(value),
      ]).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.map((hash) => `sha256:${hash}`),
      )
    const wrap = <A, E, R>(
      operation: Effect.Effect<A, E, R | Crypto.Crypto | Journal>,
    ): Effect.Effect<
      A,
      CollectiveSpaceManagementError,
      Exclude<Exclude<R, Crypto.Crypto>, Journal>
    > =>
      operation.pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(Journal, journal),
        Effect.mapError((cause) =>
          cause instanceof CollectiveSpaceManagementError
            ? cause
            : new CollectiveSpaceManagementError({
                message: "Collective Space management failed.",
                cause,
              }),
        ),
      )
    const decide = (input: {
      readonly command: CollectiveSpaceInstantiationCommand
      readonly commandDigest: string
      readonly spaceId: string
      readonly at: string
      readonly personId: string
      readonly declaration: SpaceRules
      readonly offeredPlaces: ReadonlyArray<OfferedPlaceDeclaration>
    }) =>
      Effect.gen(function* () {
        const { command, commandDigest, spaceId, at, declaration } = input
        yield* members.administer({
          owner: command.owner,
          actor: command.actor,
        })
        if (yield* spaces.getUserSpace(command.owner, command.spaceSlug))
          return yield* fail(
            "Collective Space creation cannot replace an existing Space.",
          )
        yield* resolveCollectivePreparedComposition({
          productPlugins: includedProductPlugins(distribution),
          declaration,
        })
        const text = spaceRulesText(declaration)
        const rulesDigest = `sha256:${yield* sha256Hex([text])}`
        yield* withNewSpaceFolder(
          {
            actor: command.owner,
            space: { id: spaceId, slug: command.spaceSlug },
            rules: declaration,
          },
          (made) =>
            Effect.gen(function* () {
              yield* createSpace({
                actor: command.owner,
                space: {
                  id: spaceId,
                  slug: command.spaceSlug,
                  displayName: declaration.name,
                  description: declaration.description ?? null,
                  workspaceMode: "managed",
                  workingDirectory: null,
                  provenance: null,
                  createdAt: at,
                  updatedAt: at,
                },
                folder: made.folder,
              })
              yield* installSpaceRules({
                spaceId,
                personId: input.personId,
                rules: declaration,
                byPerson: true,
                offeredPlaces: input.offeredPlaces,
                staged: made.rules,
              })
            }),
        ).pipe(
          Effect.provideService(OuterSpacesRepository, spaces),
          Effect.provideService(SpaceFolderRepository, folderRepository),
          Effect.provideService(SpaceFolderRuntimeService, resourceRuntime),
        )
        const decision = {
          command,
          commandDigest,
          rules: declaration,
          result: {
            schemaVersion: COLLECTIVE_SPACE_INSTANTIATION_RESULT_SCHEMA_VERSION,
            owner: command.owner,
            spaceId,
            spaceSlug: command.spaceSlug,
            rulesDigest,
          },
          issuedAt: at,
        } satisfies CollectiveSpaceCreationDecision
        const signature = yield* collectiveIdentities.signBytes({
          signer: command.actor,
          bytes: collectiveSpaceCreationDecisionBytes(decision),
        })
        return [
          {
            kind: collectiveSpaceCreatedKind,
            value: yield* collectiveSpaceCreatedKind.encode({
              spaceId,
              creation: yield* Schema.decodeUnknownEffect(
                FleetFactJsonValueSchema,
              )(
                yield* Schema.encodeEffect(CollectiveSpaceCreationSchema)({
                  ...decision,
                  signature,
                }),
              ),
            }),
            changes: [],
            causes: [],
            content: [],
          },
        ]
      })
    return CollectiveSpaceService.of({
      create: (input) =>
        wrap(
          Effect.gen(function* () {
            const command = yield* Schema.decodeUnknownEffect(
              CollectiveSpaceInstantiationCommandSchema,
            )(input.command, { onExcessProperty: "error" })
            if (input.personId !== command.actor.contextIdentityId)
              return yield* fail(
                "Creating a collective Space requires the exact authenticated person.",
              )
            const commandDigest = yield* digest(command)
            const operationId = yield* digest({
              actor: command.actor,
              owner: command.owner,
              commandId: command.commandId,
            })
            const spaceId = `space:collective:${operationId.slice(7)}`
            const at = new Date(yield* Clock.currentTimeMillis).toISOString()
            const declared = yield* Schema.decodeUnknownEffect(
              SpaceRulesSchema,
            )({
              name: command.displayName,
              ...(command.initialRuntime?.places === undefined
                ? {}
                : { places: command.initialRuntime.places }),
            })
            const initial = yield* withInitialSpacePlaces(
              declared,
              command.owner,
            ).pipe(Effect.provideService(SpacePlaceAttachments, places))
            const offeredPlaces =
              yield* (yield* SpaceRulesService).offeredPlaces(initial.rules)
            const committed = yield* journal.commit({
              owner: command.owner,
              kind: collectiveSpaceCreatedKind.kind,
              subject: COLLECTIVE_STREAM_SUBJECT,
              idempotencyKey: `${command.actor.contextIdentityId}:${command.commandId}`,
              input: { commandDigest },
              author: { kind: "person", personId: input.personId },
              decide: decide({
                command,
                commandDigest,
                spaceId,
                at,
                personId: input.personId,
                declaration: initial.rules,
                offeredPlaces,
              }),
              outbox: () =>
                Effect.gen(function* () {
                  for (const member of yield* collectives.listMembers(
                    command.owner,
                  ))
                    yield* mounts.mountUnderMain({
                      viewer: member.memberContext,
                      spaceId,
                      createdAt: at,
                    })
                }),
            })
            const entry = committed.entries[0]
            if (entry === undefined)
              return yield* fail(
                "The collective Space creation entry is missing.",
              )
            const created = yield* decodeCreated(entry.value)
            return (yield* decodeCollectiveSpaceCreation(created.creation))
              .result
          }),
        ),
    })
  }),
)
