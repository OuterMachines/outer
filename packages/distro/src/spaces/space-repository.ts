import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import {
  outerSpaceCurrentMemberships,
  outerSpaceCurrentRegistrations,
  outerSpaceMembershipRevisions,
  outerSpaceRegistrationRevisions,
} from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import type { SpaceLawRecord } from "@outer/gate/contracts/space-rules"
import { makeSpaceLawReader } from "#outer/spaces/space-law"
import type { SpaceRulesError } from "#outer/spaces/space-rules-read"
import type { SpaceRef } from "@outer/gate/contracts/space-refs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  decodeSpaceMembership,
  decodeSpaceRegistration,
  type SpaceMembership,
  type FolderSpaceRegistration,
} from "@outer/gate/contracts/space"
import { and, eq } from "drizzle-orm"
import { Context, Data, Effect, Layer } from "effect"
import { requireRootSpace, requireTaskSpace } from "#outer/roots/root-space"

export class SpaceRepositoryError extends Data.TaggedError(
  "SpaceRepositoryError",
)<{
  readonly code:
    | "not_found"
    | "conflict"
    | "stale_fence"
    | "revocation_regression"
    | "corrupt"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export type SpaceRepositoryApi = {
  readonly loadCurrentLaw: (
    spaceId: string,
  ) => Effect.Effect<SpaceLawRecord, SpaceRepositoryError>
  readonly loadTaskLaw: (input: {
    readonly taskId: string
    readonly spaceId: string
  }) => Effect.Effect<SpaceLawRecord, SpaceRepositoryError>
  readonly appendMembership: (
    membership: SpaceMembership,
    expectedFence: number,
  ) => Effect.Effect<"inserted" | "replayed", SpaceRepositoryError>
  readonly loadCurrentMembership: (
    membershipId: string,
  ) => Effect.Effect<SpaceMembership, SpaceRepositoryError>
  readonly loadSpaceOwner: (
    spaceId: string,
  ) => Effect.Effect<OwnerPrincipalRef, SpaceRepositoryError>
  readonly loadRootSpace: (
    rootId: string,
  ) => Effect.Effect<SpaceRef, SpaceRepositoryError>
  readonly loadTaskSpace: (
    taskId: string,
  ) => Effect.Effect<SpaceRef, SpaceRepositoryError>
  readonly appendRegistration: (
    registration: FolderSpaceRegistration,
    expectedFence: number,
  ) => Effect.Effect<"inserted" | "replayed", SpaceRepositoryError>
  readonly loadCurrentRegistration: (
    registrationId: string,
  ) => Effect.Effect<FolderSpaceRegistration, SpaceRepositoryError>
}

export class SpaceRepository extends Context.Service<
  SpaceRepository,
  SpaceRepositoryApi
>()("@outer/distro/SpaceRepository") {}

function repositoryError(
  code: SpaceRepositoryError["code"],
  message: string,
  cause?: unknown,
) {
  return new SpaceRepositoryError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

const canonicalJson = sharedCanonicalJson

function sameRecord(left: GatewayUnknownValue, right: GatewayUnknownValue) {
  return canonicalJson(left) === canonicalJson(right)
}

function principalId(principal: SpaceMembership["principal"]) {
  return principal.contextIdentityId
}

function storageBoundary<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.catch((cause) =>
      cause instanceof SpaceRepositoryError
        ? Effect.fail(cause)
        : Effect.fail(
            repositoryError(
              "storage_failed",
              `Space persistence failed: ${String(cause)}`,
              cause,
            ),
          ),
    ),
  )
}

function placeJoinedSpace(membership: SpaceMembership, alreadyActive: boolean) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const space = yield* db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, membership.space.spaceId))
      .get()
    if (
      space &&
      isAccountSpace(space) &&
      membership.status === "active" &&
      !(
        space.ownerKind === membership.principal.kind &&
        space.ownerId === principalId(membership.principal)
      )
    )
      return yield* Effect.fail(
        repositoryError(
          "conflict",
          "An account Space is never shared, so no one else can join it.",
        ),
      )
    if (
      !space ||
      (space.ownerKind === membership.principal.kind &&
        space.ownerId === principalId(membership.principal))
    )
      return yield* Effect.void
    const mounts = yield* Effect.serviceOption(SpaceMountRepository)
    if (mounts._tag === "None")
      return yield* Effect.fail(
        repositoryError(
          "storage_failed",
          "A joined Space is placed in the member's tree through their mount stream, which this caller cannot write.",
        ),
      )
    if (membership.status === "active" && alreadyActive)
      return yield* Effect.void
    if (membership.status === "active")
      yield* mounts.value.mountUnderMain({
        viewer: membership.principal,
        spaceId: space.id,
        createdAt: membership.updatedAt,
      })
    else
      yield* mounts.value.unmountFromViewer({
        viewer: membership.principal,
        spaceId: space.id,
      })
    return yield* Effect.void
  })
}

function sourceColumns(registration: FolderSpaceRegistration) {
  return {
    folderFamily: registration.source.folderFamily,
    folderMentionHandle: registration.source.mentionHandle,
    folderSourceSpaceId: registration.source.sourceSpaceId,
    folderId: registration.source.folderId,
    folderGeneration: registration.source.folderGeneration,
    folderKindId: registration.source.kindId,
    folderDescriptorSchemaVersion: registration.source.descriptorSchemaVersion,
    folderVersionId: registration.source.folderVersionId,
    folderCustodyId: registration.source.custodyId,
    folderDescriptorFingerprint: registration.source.descriptorFingerprint,
    folderProviderId: registration.source.providerId,
    folderProviderProtocolVersion: registration.source.providerProtocolVersion,
    folderProviderArtifactFingerprint:
      registration.source.providerArtifactFingerprint,
    folderProviderRefFormatVersion:
      registration.source.providerRefFormatVersion,
    folderProviderRefDigest: registration.source.providerRefDigest,
    folderProviderAttestationDigest:
      registration.source.providerAttestationDigest,
    folderVersionPolicy: registration.source.versionPolicy,
    folderGrantReceiptId: registration.source.grantReceiptId,
    folderApprovalReceiptId: registration.source.approvalReceiptId,
    folderExpiresAt: registration.source.expiresAt,
    folderRevocationReceiptId: registration.source.revocationReceiptId,
    folderFingerprint: registration.source.fingerprint,
  }
}

const UNREAD_RESTRICTION_FINGERPRINT = `sha256:${"0".repeat(64)}`

function registrationRevisionId(registration: FolderSpaceRegistration) {
  return `${registration.registrationId}:${registration.revision}`
}

type RegistrationRow = typeof outerSpaceRegistrationRevisions.$inferSelect

export function registrationFromRow(row: RegistrationRow) {
  const envelope = {
    schemaVersion: row.schemaVersion,
    registrationId: row.registrationId,
    destination: { spaceId: row.destinationSpaceId },
    custody: { spaceId: row.custodySpaceId },
    revision: row.revision,
    visibility: row.visibility,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revokedAt: row.revokedAt,
  }
  if (row.family !== "folder")
    throw repositoryError(
      "corrupt",
      `Stored space registration ${row.registrationId} has unknown family ${row.family}.`,
    )
  return decodeSpaceRegistration({
    ...envelope,
    source: {
      family: "folder",
      folderFamily: row.folderFamily,
      mentionHandle: row.folderMentionHandle,
      sourceSpaceId: row.folderSourceSpaceId,
      folderId: row.folderId,
      folderGeneration: row.folderGeneration,
      kindId: row.folderKindId,
      descriptorSchemaVersion: row.folderDescriptorSchemaVersion,
      folderVersionId: row.folderVersionId,
      custodyId: row.folderCustodyId,
      descriptorFingerprint: row.folderDescriptorFingerprint,
      providerId: row.folderProviderId,
      providerProtocolVersion: row.folderProviderProtocolVersion,
      providerArtifactFingerprint: row.folderProviderArtifactFingerprint,
      providerRefFormatVersion: row.folderProviderRefFormatVersion,
      providerRefDigest: row.folderProviderRefDigest,
      providerAttestationDigest: row.folderProviderAttestationDigest,
      versionPolicy: row.folderVersionPolicy,
      grantReceiptId: row.folderGrantReceiptId,
      approvalReceiptId: row.folderApprovalReceiptId,
      expiresAt: row.folderExpiresAt,
      revocationReceiptId: row.folderRevocationReceiptId,
      fingerprint: row.folderFingerprint,
    },
  })
}

const keptSpaceOwners = tableReadFamily<OwnerPrincipalRef | null>()

export const spaceRepositoryLayer = Layer.effect(
  SpaceRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const law = yield* makeSpaceLawReader
    const lawError = (cause: SpaceRulesError) =>
      repositoryError(
        cause.code === "space_missing" || cause.code === "rules_missing"
          ? "not_found"
          : cause.code === "rules_invalid"
            ? "corrupt"
            : "storage_failed",
        cause.message,
        cause,
      )
    const loadCurrentLaw: SpaceRepositoryApi["loadCurrentLaw"] = (spaceId) =>
      law.current(spaceId).pipe(Effect.mapError(lawError))
    const loadTaskLaw: SpaceRepositoryApi["loadTaskLaw"] = (input) =>
      law.forTaskId(input).pipe(Effect.mapError(lawError))
    const loadCurrentMembership: SpaceRepositoryApi["loadCurrentMembership"] = (
      membershipId,
    ) =>
      storageBoundary(
        Effect.gen(function* () {
          const row = yield* db
            .select({ revision: outerSpaceMembershipRevisions })
            .from(outerSpaceCurrentMemberships)
            .innerJoin(
              outerSpaceMembershipRevisions,
              eq(
                outerSpaceCurrentMemberships.membershipRevisionId,
                outerSpaceMembershipRevisions.membershipRevisionId,
              ),
            )
            .where(eq(outerSpaceCurrentMemberships.membershipId, membershipId))
            .get()
          if (!row) {
            return yield* Effect.fail(
              repositoryError(
                "not_found",
                `Space membership ${membershipId} was not found.`,
              ),
            )
          }
          return decodeSpaceMembership({
            schemaVersion: row.revision.schemaVersion,
            membershipId: row.revision.membershipId,
            space: { spaceId: row.revision.spaceId },
            principal:
              row.revision.principalKind === "context_identity"
                ? {
                    kind: "context_identity",
                    contextIdentityId: row.revision.principalId,
                  }
                : {
                    kind: "collective",
                    collectiveContextId: row.revision.principalId,
                  },
            revision: row.revision.revision,
            status: row.revision.status,
            createdAt: row.revision.createdAt,
            updatedAt: row.revision.updatedAt,
            revokedAt: row.revision.revokedAt,
          })
        }),
      )

    const loadSpaceOwner: SpaceRepositoryApi["loadSpaceOwner"] = (spaceId) =>
      storageBoundary(
        keptSpaceOwners(database)
          .read(
            spaceId,
            "",
            db
              .select({
                kind: outerUserSpaces.ownerPrincipalKind,
                id: outerUserSpaces.ownerPrincipalId,
              })
              .from(outerUserSpaces)
              .where(eq(outerUserSpaces.id, spaceId))
              .get()
              .pipe(
                Effect.map((space) =>
                  space === undefined
                    ? null
                    : space.kind === "collective"
                      ? ({
                          kind: "collective",
                          collectiveContextId: space.id,
                        } as const)
                      : ({
                          kind: "context_identity",
                          contextIdentityId: space.id,
                        } as const),
                ),
              ),
          )
          .pipe(
            Effect.flatMap((owner) =>
              owner === null
                ? Effect.fail(
                    repositoryError(
                      "not_found",
                      `Space ${spaceId} was not found.`,
                    ),
                  )
                : Effect.succeed(owner),
            ),
          ),
      )

    const loadCurrentRegistration: SpaceRepositoryApi["loadCurrentRegistration"] =
      (registrationId) =>
        storageBoundary(
          Effect.gen(function* () {
            const row = yield* db
              .select({ revision: outerSpaceRegistrationRevisions })
              .from(outerSpaceCurrentRegistrations)
              .innerJoin(
                outerSpaceRegistrationRevisions,
                eq(
                  outerSpaceCurrentRegistrations.registrationRevisionId,
                  outerSpaceRegistrationRevisions.registrationRevisionId,
                ),
              )
              .where(
                eq(
                  outerSpaceCurrentRegistrations.registrationId,
                  registrationId,
                ),
              )
              .get()
            return row
              ? registrationFromRow(row.revision)
              : yield* Effect.fail(
                  repositoryError(
                    "not_found",
                    `Space registration ${registrationId} was not found.`,
                  ),
                )
          }),
        )

    return SpaceRepository.of({
      loadCurrentLaw,
      loadTaskLaw,
      appendMembership: (membershipInput, expectedFence) =>
        storageBoundary(
          withSqliteTransaction(
            Effect.gen(function* () {
              const membership = decodeSpaceMembership(membershipInput)
              const current = yield* db
                .select()
                .from(outerSpaceCurrentMemberships)
                .where(
                  eq(
                    outerSpaceCurrentMemberships.membershipId,
                    membership.membershipId,
                  ),
                )
                .get()
              const revisionId = `${membership.membershipId}:${membership.revision}`
              if (current?.membershipRevisionId === revisionId) {
                const stored = yield* loadCurrentMembership(
                  membership.membershipId,
                )
                return sameRecord(stored, membership)
                  ? "replayed"
                  : yield* Effect.fail(
                      repositoryError(
                        "conflict",
                        "Membership replay diverges from the immutable revision.",
                      ),
                    )
              }
              if ((current?.fence ?? 0) !== expectedFence) {
                return yield* Effect.fail(
                  repositoryError("stale_fence", "Membership fence is stale."),
                )
              }
              const prior = current
                ? yield* loadCurrentMembership(membership.membershipId)
                : null
              if (prior !== null) {
                if (
                  prior.space.spaceId !== membership.space.spaceId ||
                  prior.principal.kind !== membership.principal.kind ||
                  principalId(prior.principal) !==
                    principalId(membership.principal) ||
                  membership.revision !== prior.revision + 1
                ) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      "Membership identity changed or revision skipped.",
                    ),
                  )
                }
                if (
                  prior.status === "revoked" &&
                  membership.status === "active"
                ) {
                  return yield* Effect.fail(
                    repositoryError(
                      "revocation_regression",
                      "Membership cannot reactivate after revocation.",
                    ),
                  )
                }
              } else if (membership.revision !== 1) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Initial membership revision must be 1.",
                  ),
                )
              }
              yield* db.insert(outerSpaceMembershipRevisions).values({
                membershipRevisionId: revisionId,
                schemaVersion: membership.schemaVersion,
                membershipId: membership.membershipId,
                spaceId: membership.space.spaceId,
                principalKind: membership.principal.kind,
                principalId: principalId(membership.principal),
                revision: membership.revision,
                status: membership.status,
                createdAt: membership.createdAt,
                updatedAt: membership.updatedAt,
                revokedAt: membership.revokedAt,
              })
              if (current) {
                const advanced = yield* db
                  .update(outerSpaceCurrentMemberships)
                  .set({
                    membershipRevisionId: revisionId,
                    revision: membership.revision,
                    fence: expectedFence + 1,
                    updatedAt: membership.updatedAt,
                  })
                  .where(
                    and(
                      eq(
                        outerSpaceCurrentMemberships.membershipId,
                        membership.membershipId,
                      ),
                      eq(outerSpaceCurrentMemberships.fence, expectedFence),
                    ),
                  )
                  .returning({
                    membershipId: outerSpaceCurrentMemberships.membershipId,
                  })
                  .get()
                if (!advanced) {
                  return yield* Effect.fail(
                    repositoryError(
                      "stale_fence",
                      "Membership fence is stale.",
                    ),
                  )
                }
              } else {
                yield* db.insert(outerSpaceCurrentMemberships).values({
                  membershipId: membership.membershipId,
                  membershipRevisionId: revisionId,
                  spaceId: membership.space.spaceId,
                  principalKind: membership.principal.kind,
                  principalId: principalId(membership.principal),
                  revision: membership.revision,
                  fence: 1,
                  updatedAt: membership.updatedAt,
                })
              }
              yield* placeJoinedSpace(
                membership,
                prior?.status === "active",
              ).pipe(Effect.provideService(SqliteGatewayDatabase, database))
              return "inserted" as const
            }),
            database,
          ),
        ),
      loadCurrentMembership,
      loadSpaceOwner,
      loadRootSpace: (rootId) =>
        storageBoundary(
          Effect.gen(function* () {
            return yield* requireRootSpace(rootId).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.catchTag("RootSpaceMissingError", (missing) =>
                Effect.fail(repositoryError("not_found", missing.message)),
              ),
            )
          }),
        ),
      loadTaskSpace: (taskId) =>
        storageBoundary(
          requireTaskSpace(taskId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.catchTag("TaskSpaceMissingError", (missing) =>
              Effect.fail(repositoryError("not_found", missing.message)),
            ),
          ),
        ),
      appendRegistration: (registrationInput, expectedFence) =>
        storageBoundary(
          withSqliteTransaction(
            Effect.gen(function* () {
              const registration = decodeSpaceRegistration(registrationInput)
              const current = yield* db
                .select()
                .from(outerSpaceCurrentRegistrations)
                .where(
                  eq(
                    outerSpaceCurrentRegistrations.registrationId,
                    registration.registrationId,
                  ),
                )
                .get()
              if (
                current?.registrationRevisionId ===
                registrationRevisionId(registration)
              ) {
                const stored = yield* loadCurrentRegistration(
                  registration.registrationId,
                )
                return sameRecord(stored, registration)
                  ? "replayed"
                  : yield* Effect.fail(
                      repositoryError(
                        "conflict",
                        `Registration ${registration.registrationId} replay diverges from the immutable revision.`,
                      ),
                    )
              }
              if ((current?.fence ?? 0) !== expectedFence) {
                return yield* Effect.fail(
                  repositoryError(
                    "stale_fence",
                    `Registration ${registration.registrationId} expected fence ${expectedFence}, current fence is ${current?.fence ?? 0}.`,
                  ),
                )
              }
              if (current) {
                const prior = yield* loadCurrentRegistration(
                  registration.registrationId,
                )
                if (
                  prior.destination.spaceId !==
                    registration.destination.spaceId ||
                  prior.custody.spaceId !== registration.custody.spaceId ||
                  prior.source.family !== registration.source.family ||
                  (prior.source.family === "folder" &&
                    registration.source.family === "folder" &&
                    (prior.source.sourceSpaceId !==
                      registration.source.sourceSpaceId ||
                      prior.source.folderId !== registration.source.folderId ||
                      prior.source.folderFamily !==
                        registration.source.folderFamily ||
                      prior.source.kindId !== registration.source.kindId ||
                      prior.source.providerId !==
                        registration.source.providerId ||
                      prior.source.providerProtocolVersion !==
                        registration.source.providerProtocolVersion ||
                      prior.source.providerArtifactFingerprint !==
                        registration.source.providerArtifactFingerprint ||
                      prior.source.providerRefFormatVersion !==
                        registration.source.providerRefFormatVersion))
                ) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      `Registration ${registration.registrationId} changed semantic identity.`,
                    ),
                  )
                }
                if (
                  prior.status === "revoked" &&
                  registration.status === "active"
                ) {
                  return yield* Effect.fail(
                    repositoryError(
                      "revocation_regression",
                      `Registration ${registration.registrationId} cannot reactivate after revocation.`,
                    ),
                  )
                }
                if (registration.revision !== prior.revision + 1) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      `Registration ${registration.registrationId} revision is not monotonic.`,
                    ),
                  )
                }
              } else if (registration.revision !== 1) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    `Initial registration ${registration.registrationId} must be revision 1.`,
                  ),
                )
              }
              const revisionId = registrationRevisionId(registration)
              yield* db.insert(outerSpaceRegistrationRevisions).values({
                registrationRevisionId: revisionId,
                schemaVersion: registration.schemaVersion,
                registrationId: registration.registrationId,
                destinationSpaceId: registration.destination.spaceId,
                custodySpaceId: registration.custody.spaceId,
                family: registration.source.family,
                revision: registration.revision,
                restrictionFingerprint: UNREAD_RESTRICTION_FINGERPRINT,
                visibility: registration.visibility,
                status: registration.status,
                ...sourceColumns(registration),
                createdAt: registration.createdAt,
                updatedAt: registration.updatedAt,
                revokedAt: registration.revokedAt,
              })
              if (current) {
                const advanced = yield* db
                  .update(outerSpaceCurrentRegistrations)
                  .set({
                    registrationRevisionId: revisionId,
                    destinationSpaceId: registration.destination.spaceId,
                    revision: registration.revision,
                    fence: expectedFence + 1,
                    updatedAt: registration.updatedAt,
                  })
                  .where(
                    and(
                      eq(
                        outerSpaceCurrentRegistrations.registrationId,
                        registration.registrationId,
                      ),
                      eq(outerSpaceCurrentRegistrations.fence, expectedFence),
                    ),
                  )
                  .returning({
                    registrationId:
                      outerSpaceCurrentRegistrations.registrationId,
                  })
                  .get()
                if (!advanced) {
                  return yield* Effect.fail(
                    repositoryError(
                      "stale_fence",
                      `Registration ${registration.registrationId} fence is stale.`,
                    ),
                  )
                }
              } else {
                yield* db.insert(outerSpaceCurrentRegistrations).values({
                  registrationId: registration.registrationId,
                  registrationRevisionId: revisionId,
                  destinationSpaceId: registration.destination.spaceId,
                  revision: registration.revision,
                  fence: 1,
                  updatedAt: registration.updatedAt,
                })
              }
              return "inserted" as const
            }),
            database,
          ),
        ),
      loadCurrentRegistration,
    })
  }),
)
