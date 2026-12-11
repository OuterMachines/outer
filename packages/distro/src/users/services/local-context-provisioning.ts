import { writeStatusForNewOwner } from "#outer/lead/computer-status-object"
import { followNewOwner } from "#outer/lead/lead-connections"
import { provisionAccountSpace } from "#outer/plugins/account-space"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import {
  CONTEXT_IDENTITY_SCHEMA_VERSION,
  type ContextIdentity,
  IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
  type IdentityLocationBinding,
  IdentityLocationBindingSchema,
  LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
  type LocalAuthContextBinding,
  type SpaceOperationContext,
} from "@outer/gate"
import { accountSpaceIdOf } from "@outer/gate/contracts/space-rules"
import {
  loadOrCreateLocalComputerIdentity,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { desc, eq, inArray } from "drizzle-orm"
import { Clock, Data, Effect, Layer, Option, Schema } from "effect"
import type { RuntimeUserSpaceRecord } from "#outer/gateway/http/types"
import {
  ContextIdentityPersistenceRepository,
  contextIdentityLocationBindingProofPayload,
} from "#outer/database/context-identity-repository"
import {
  outerIdentityLocationBindings,
  outerLocalAuthContextBindings,
} from "#outer/database/context-identity-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { PersonMembers } from "#outer/fleet/person-members"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import {
  OuterUsersRepository,
  normalizeOuterUserId,
} from "#outer/users/repository"
import { checkUserPassword } from "#outer/users/services/user-password"

type LocalContextProvisioningFailureCode =
  | "local_context_user_exists"
  | "local_context_substrate_unavailable"
  | "local_context_secret_custody_failed"
  | "local_context_persistence_failed"
  | "local_context_deprovisioning_has_remote_history"
  | "local_context_deprovisioning_failed"

export class LocalContextProvisioningError extends Data.TaggedError(
  "LocalContextProvisioningError",
)<{
  readonly code: LocalContextProvisioningFailureCode
  readonly message: string
  readonly localAuthUserId: string
  readonly cause?: unknown
}> {}

export function signedLocalLocationBinding(input: {
  readonly identity: IdentityLocationBinding["identity"]
  readonly homeComputerId: string
  readonly localAuthBindingRef: string
  readonly now: string
  readonly succeeds?: IdentityLocationBinding
}) {
  return Effect.gen(function* () {
    const unsigned: Omit<IdentityLocationBinding, "identityProof"> = {
      schemaVersion: IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
      bindingId: `context-location:${crypto.randomUUID()}`,
      identity: input.identity,
      generation: (input.succeeds?.generation ?? 0) + 1,
      location: {
        kind: "local",
        homeComputer: { computerId: input.homeComputerId },
        localAuthBindingRef: input.localAuthBindingRef,
      },
      status: input.succeeds === undefined ? "authoritative" : "pending",
      boundAt: input.now,
      authoritativeAt: input.succeeds === undefined ? input.now : null,
      endedAt: null,
      previousBindingId: input.succeeds?.bindingId ?? null,
    }
    const signing = yield* (yield* ComputerKeyService).signingKeyPair()
    const identityProof = yield* (yield* FleetRosterCrypto).signEd25519({
      payload: new TextEncoder().encode(
        canonicalJson(
          contextIdentityLocationBindingProofPayload({
            ...unsigned,
            identityProof: "pending",
          }),
        ),
      ),
      privateKeyPkcs8Base64Url: signing.privateKeyPkcs8Base64Url,
    })
    return { ...unsigned, identityProof } satisfies IdentityLocationBinding
  })
}

function validateLocalContextDeprovisioningLocations(input: {
  readonly localAuthUserId: string
  readonly locations: ReadonlyArray<IdentityLocationBinding>
}) {
  return Effect.gen(function* () {
    const locations = yield* Schema.decodeUnknownEffect(
      Schema.Array(IdentityLocationBindingSchema),
      { onExcessProperty: "error" },
    )(input.locations).pipe(
      Effect.mapError(
        (cause) =>
          new LocalContextProvisioningError({
            code: "local_context_deprovisioning_failed",
            message: "The local context location history is invalid.",
            localAuthUserId: input.localAuthUserId,
            cause,
          }),
      ),
    )
    if (
      locations.some(
        (location) =>
          location.location.kind !== "local" ||
          location.previousBindingId !== null,
      )
    ) {
      return yield* Effect.fail(
        new LocalContextProvisioningError({
          code: "local_context_deprovisioning_has_remote_history",
          message:
            "A context with remote or successor location history keeps its local authentication binding.",
          localAuthUserId: input.localAuthUserId,
        }),
      )
    }
    return undefined
  })
}

function orderOwnedSpacesForContextDeprovision(input: {
  readonly localAuthUserId: string
  readonly contextIdentityId: string
  readonly spaces: ReadonlyArray<RuntimeUserSpaceRecord>
}) {
  return Effect.gen(function* () {
    const knownSpaces = new Map(
      input.spaces.map((space) => [space.slug, space]),
    )
    if (knownSpaces.size !== input.spaces.length) {
      return yield* Effect.fail(
        new LocalContextProvisioningError({
          code: "local_context_deprovisioning_failed",
          message:
            "The local context Space inventory contains duplicate slugs.",
          localAuthUserId: input.localAuthUserId,
        }),
      )
    }
    for (const space of input.spaces) {
      if (
        space.ownerPrincipal.kind !== "context_identity" ||
        space.ownerPrincipal.contextIdentityId !== input.contextIdentityId
      ) {
        return yield* Effect.fail(
          new LocalContextProvisioningError({
            code: "local_context_deprovisioning_failed",
            message:
              "The local context Space inventory contains a foreign owner.",
            localAuthUserId: input.localAuthUserId,
            cause: { spaceId: space.id, spaceSlug: space.slug },
          }),
        )
      }
    }
    return [...input.spaces].sort((left, right) =>
      left.slug.localeCompare(right.slug),
    )
  })
}

function localHomeComputer() {
  return Effect.gen(function* () {
    const lease = yield* Effect.serviceOption(SubstrateLeaseService)
    if (Option.isNone(lease)) {
      return yield* Effect.fail(
        new LocalContextProvisioningError({
          code: "local_context_substrate_unavailable",
          message:
            "A stable context identity requires the authoritative local substrate lease.",
          localAuthUserId: "unknown",
        }),
      )
    }
    return yield* loadOrCreateLocalComputerIdentity({
      substrateRoot: lease.value.hold.substrateRoot,
      identityRoot: lease.value.hold.identityRoot,
    }).pipe(
      Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
      Effect.mapError(
        (cause) =>
          new LocalContextProvisioningError({
            code: "local_context_substrate_unavailable",
            message:
              "The authoritative local computer identity could not be resolved for context binding.",
            localAuthUserId: "unknown",
            cause,
          }),
      ),
    )
  })
}

export function provisionLocalContextUser<E = never, R = never>(input: {
  readonly localAuthUserId: string
  readonly displayName?: string
  readonly role: "admin" | "member"
  readonly password: string
  readonly allowExistingUser?: boolean
  readonly beforeTransactionCommit?: (committed: {
    readonly personId: string
    readonly userId: string
  }) => Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const localAuthUserId = normalizeOuterUserId(input.localAuthUserId)
    yield* checkUserPassword(input.password)
    const users = yield* OuterUsersRepository
    const identities = yield* ContextIdentityPersistenceRepository
    const database = yield* SqliteGatewayDatabase
    const existingUser = yield* users.getUser(localAuthUserId)
    if (existingUser && !input.allowExistingUser) {
      return yield* Effect.fail(
        new LocalContextProvisioningError({
          code: "local_context_user_exists",
          message: `Local authentication user "${localAuthUserId}" already exists.`,
          localAuthUserId,
        }),
      )
    }
    const existingBinding =
      yield* identities.getActiveLocalAuthContextBinding(localAuthUserId)
    if (existingBinding) {
      return yield* Effect.fail(
        new LocalContextProvisioningError({
          code: "local_context_user_exists",
          message: `Local authentication user "${localAuthUserId}" already has a stable context binding.`,
          localAuthUserId,
        }),
      )
    }

    const now = new Date(yield* Clock.currentTimeMillis).toISOString()
    const homeComputer = yield* localHomeComputer().pipe(
      Effect.mapError((error) =>
        error.localAuthUserId === "unknown"
          ? new LocalContextProvisioningError({
              code: error.code,
              message: error.message,
              localAuthUserId,
              ...(error.cause === undefined ? {} : { cause: error.cause }),
            })
          : error,
      ),
    )
    const keyFailure = (cause: unknown) =>
      new LocalContextProvisioningError({
        code: "local_context_secret_custody_failed",
        message:
          "This computer's own key could not vouch for the new person as their first member.",
        localAuthUserId,
        cause,
      })
    const first = yield* (yield* PersonMembers)
      .genesis({ name: homeComputer.displayName, at: now })
      .pipe(Effect.mapError(keyFailure))
    const identity: ContextIdentity = {
      schemaVersion: CONTEXT_IDENTITY_SCHEMA_VERSION,
      contextIdentityId: first.contextIdentityId,
      contextKind: "person_context",
      members: [first.genesis],
      display: { displayName: input.displayName ?? localAuthUserId },
      createdAt: now,
      updatedAt: now,
    }
    const identityRef = {
      kind: "context_identity" as const,
      contextIdentityId: identity.contextIdentityId,
    }
    const localAuthBindingRef = `local-auth-context:${crypto.randomUUID()}`
    const localAuthBinding: LocalAuthContextBinding = {
      schemaVersion: LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
      localAuthBindingRef,
      localAuthUserId,
      identity: identityRef,
      generation: 1,
      status: "active",
      previousLocalAuthBindingRef: null,
      boundAt: now,
      endedAt: null,
    }
    const locationBinding = yield* signedLocalLocationBinding({
      identity: identityRef,
      homeComputerId: homeComputer.computerId,
      localAuthBindingRef,
      now,
    }).pipe(Effect.mapError(keyFailure))
    const user = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const currentExistingUser = yield* users.getUser(localAuthUserId)
        if (currentExistingUser && !input.allowExistingUser) {
          return yield* Effect.fail(
            new LocalContextProvisioningError({
              code: "local_context_user_exists",
              message: `Local authentication user "${localAuthUserId}" already exists.`,
              localAuthUserId,
            }),
          )
        }
        const currentExistingBinding =
          yield* identities.getActiveLocalAuthContextBinding(localAuthUserId)
        if (currentExistingBinding) {
          return yield* Effect.fail(
            new LocalContextProvisioningError({
              code: "local_context_user_exists",
              message: `Local authentication user "${localAuthUserId}" already has a stable context binding.`,
              localAuthUserId,
            }),
          )
        }
        const user = yield* users.createUser({
          userId: localAuthUserId,
          role: input.role,
        })
        yield* users.setPassword(user.id, input.password)
        yield* identities.registerIdentity({ identity })
        yield* identities.appendLocalAuthContextBinding(localAuthBinding)
        yield* identities.appendLocationBinding({ binding: locationBinding })
        yield* provisionAccountSpace({
          owner: identityRef,
          personId: identityRef.contextIdentityId,
          spaceId: accountSpaceIdOf(identityRef),
          now,
        })
        if (input.beforeTransactionCommit !== undefined) {
          yield* input.beforeTransactionCommit({
            personId: identityRef.contextIdentityId,
            userId: user.id,
          })
        }
        return user
      }),
      database,
    ).pipe(
      Effect.catchIf(
        (cause) => !(cause instanceof LocalContextProvisioningError),
        (cause) =>
          Effect.fail(
            new LocalContextProvisioningError({
              code: "local_context_persistence_failed",
              message:
                "Local authentication, stable context identity, location and the account Space were not committed.",
              localAuthUserId,
              cause,
            }),
          ),
      ),
    )

    yield* followNewOwner
    yield* writeStatusForNewOwner(identityRef)
    yield* (yield* ProductPluginLifecycleService).initializeDefaults({
      personId: identityRef.contextIdentityId,
    })

    return {
      user,
      identity,
      localAuthBinding,
      locationBinding,
      operationContext: {
        actingPrincipal: identityRef,
      } satisfies SpaceOperationContext,
    }
  })
}

export function deprovisionLocalContextUser(rawLocalAuthUserId: string) {
  return Effect.gen(function* () {
    const localAuthUserId = normalizeOuterUserId(rawLocalAuthUserId)
    const users = yield* OuterUsersRepository
    const identities = yield* ContextIdentityPersistenceRepository
    const spaces = yield* OuterSpacesRepository
    const mounts = yield* SpaceMountRepository
    const database = yield* SqliteGatewayDatabase
    const binding =
      yield* identities.getActiveLocalAuthContextBinding(localAuthUserId)
    if (!binding) return yield* users.deleteUser(localAuthUserId, null)

    const locations = yield* identities.listLocationBindings(binding.identity)
    yield* validateLocalContextDeprovisioningLocations({
      localAuthUserId,
      locations,
    })

    const deleted = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const root = yield* mounts
          .loadPersonalRoot(binding.identity.contextIdentityId)
          .pipe(
            Effect.map(Option.some),
            Effect.catchIf(
              (error) => error.code === "not_found",
              () => Effect.succeed(Option.none()),
            ),
          )
        if (Option.isSome(root))
          yield* mounts.retirePersonalTreeForContextDeprovision(
            root.value.rootRef,
          )
        const orderedSpaces = yield* orderOwnedSpacesForContextDeprovision({
          localAuthUserId,
          contextIdentityId: binding.identity.contextIdentityId,
          spaces: yield* spaces.listUserSpaces(binding.identity),
        })
        for (const space of orderedSpaces) {
          yield* spaces.deleteUserSpace(binding.identity, space.slug, space.id)
        }

        const localAuthBindings = yield* database.db
          .select()
          .from(outerLocalAuthContextBindings)
          .where(
            eq(outerLocalAuthContextBindings.localAuthUserId, localAuthUserId),
          )
          .orderBy(desc(outerLocalAuthContextBindings.generation))
          .all()
        const localAuthBindingRefs = localAuthBindings.map(
          (candidate) => candidate.localAuthBindingRef,
        )
        const localLocations = localAuthBindingRefs.length
          ? yield* database.db
              .select()
              .from(outerIdentityLocationBindings)
              .where(
                inArray(
                  outerIdentityLocationBindings.localAuthBindingRef,
                  localAuthBindingRefs,
                ),
              )
              .orderBy(desc(outerIdentityLocationBindings.generation))
              .all()
          : []
        for (const location of localLocations) {
          yield* database.db
            .delete(outerIdentityLocationBindings)
            .where(
              eq(outerIdentityLocationBindings.bindingId, location.bindingId),
            )
            .run()
        }
        for (const localAuthBinding of localAuthBindings) {
          yield* database.db
            .delete(outerLocalAuthContextBindings)
            .where(
              eq(
                outerLocalAuthContextBindings.localAuthBindingRef,
                localAuthBinding.localAuthBindingRef,
              ),
            )
            .run()
        }
        return yield* users.deleteUser(
          localAuthUserId,
          binding.identity.contextIdentityId,
        )
      }),
      database,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new LocalContextProvisioningError({
            code: "local_context_deprovisioning_failed",
            message:
              "The local context credential, binding, and private Space state could not be removed atomically.",
            localAuthUserId,
            cause,
          }),
      ),
    )
    if (!deleted) return false
    return true
  })
}
