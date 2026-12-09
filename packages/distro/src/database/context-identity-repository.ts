import { createHash } from "node:crypto"
import {
  CONTEXT_IDENTITY_SCHEMA_VERSION,
  type ContextIdentity,
  type ContextIdentityRef,
  type ContextMemberRecord,
  decodeContextIdentity,
  decodeContextIdentityRef,
  decodeIdentityLocationBinding,
  decodeLocalAuthContextBinding,
  IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
  type IdentityLocationBinding,
  LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
  type LocalAuthContextBinding,
} from "@outer/gate/contracts/context-identity"
import {
  contextMemberView,
  mergeContextIdentities,
} from "@outer/gate/contracts/context-members"
import {
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
} from "@outer/gate/contracts/fleet-fact"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, desc, eq, or, sql } from "drizzle-orm"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { outerUsers } from "#outer/database/sign-in-schema"
import {
  outerContextIdentities,
  outerIdentityLocationBindings,
  outerLocalAuthContextBindings,
  outerRemoteTransportCredentials,
} from "#outer/database/context-identity-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"

const StoredJsonSchema = Schema.fromJsonString(Schema.Unknown)
const decodeStoredJson = Schema.decodeUnknownSync(StoredJsonSchema)
const RemoteCredentialInputSchema = Schema.Struct({
  credentialId: Schema.Trim.check(Schema.isMinLength(1)),
  inboundCredential: Schema.String.check(Schema.isMinLength(32)),
  outboundCredentialSecretRef: Schema.Trim.check(Schema.isMinLength(1)),
  createdAt: Schema.Trim.check(Schema.isMinLength(1)),
})
const decodeRemoteCredentialInput = Schema.decodeUnknownSync(
  RemoteCredentialInputSchema,
)
const LocalAuthUserRowSchema = Schema.Struct({ id: Schema.String })
const decodeLocalAuthUserRows = Schema.decodeUnknownEffect(
  Schema.Array(LocalAuthUserRowSchema),
)

const ContextIdentityPersistenceFailureCodeSchema = Schema.Literals([
  "target_schema_missing",
  "schema_refused",
  "context_identity_members_invalid",
  "context_identity_local_auth_binding_missing",
  "context_identity_local_auth_binding_conflict",
  "context_identity_local_auth_generation_stale",
  "context_identity_local_auth_not_active",
  "context_identity_binding_missing",
  "context_identity_binding_conflict",
  "context_identity_location_generation_stale",
  "context_identity_location_not_authoritative",
  "context_identity_dual_authority",
  "context_identity_record_mismatch",
  "context_identity_credential_invalid",
  "persistence_failure",
])
type ContextIdentityPersistenceFailureCode = Schema.Schema.Type<
  typeof ContextIdentityPersistenceFailureCodeSchema
>

export class ContextIdentityPersistenceError extends Data.TaggedError(
  "ContextIdentityPersistenceError",
)<{
  readonly code: ContextIdentityPersistenceFailureCode
  readonly message: string
  readonly contextIdentityId?: string
  readonly bindingId?: string
  readonly localAuthBindingRef?: string
  readonly cause?: unknown
}> {}

export type RemoteTransportCredentialInput = Schema.Codec.Encoded<
  typeof RemoteCredentialInputSchema
>

export type RemoteTransportCredentialRecord = {
  readonly credentialId: string
  readonly bindingId: string
  readonly contextIdentityId: string
  readonly inboundCredentialHash: string
  readonly outboundCredentialSecretRef: string
  readonly createdAt: string
  readonly revokedAt: string | null
}

export type ContextIdentityPersistenceRepositoryApi = {
  readonly registerIdentity: (input: {
    readonly identity: ContextIdentity
  }) => Effect.Effect<ContextIdentity, ContextIdentityPersistenceError>
  readonly getIdentity: (
    identity: ContextIdentityRef,
  ) => Effect.Effect<ContextIdentity | null, ContextIdentityPersistenceError>
  readonly appendLocalAuthContextBinding: (
    binding: LocalAuthContextBinding,
  ) => Effect.Effect<LocalAuthContextBinding, ContextIdentityPersistenceError>
  readonly admitExistingContextLocalPrincipal: (input: {
    readonly identity: ContextIdentityRef
    readonly localAuthUserId: string
    readonly localAuthBindingRef: string
    readonly boundAt: string
  }) => Effect.Effect<LocalAuthContextBinding, ContextIdentityPersistenceError>
  readonly getActiveLocalAuthContextBinding: (
    localAuthUserId: string,
  ) => Effect.Effect<
    LocalAuthContextBinding | null,
    ContextIdentityPersistenceError
  >
  readonly getActiveLocalAuthBindingForContext: (
    identity: ContextIdentityRef,
  ) => Effect.Effect<
    LocalAuthContextBinding | null,
    ContextIdentityPersistenceError
  >
  readonly appendLocationBinding: (input: {
    readonly binding: IdentityLocationBinding
    readonly remoteCredential?: RemoteTransportCredentialInput
  }) => Effect.Effect<IdentityLocationBinding, ContextIdentityPersistenceError>
  readonly activateLocationBinding: (input: {
    readonly bindingId: string
    readonly activatedAt: string
  }) => Effect.Effect<IdentityLocationBinding, ContextIdentityPersistenceError>
  readonly revokeLocationBinding: (input: {
    readonly bindingId: string
    readonly revokedAt: string
  }) => Effect.Effect<IdentityLocationBinding, ContextIdentityPersistenceError>
  readonly getLocationBinding: (
    bindingId: string,
  ) => Effect.Effect<
    IdentityLocationBinding | null,
    ContextIdentityPersistenceError
  >
  readonly listLocationBindings: (
    identity: ContextIdentityRef,
  ) => Effect.Effect<
    ReadonlyArray<IdentityLocationBinding>,
    ContextIdentityPersistenceError
  >
  readonly getRemoteTransportCredential: (
    bindingId: string,
  ) => Effect.Effect<
    RemoteTransportCredentialRecord | null,
    ContextIdentityPersistenceError
  >
}

export class ContextIdentityPersistenceRepository extends EffectContext.Service<
  ContextIdentityPersistenceRepository,
  ContextIdentityPersistenceRepositoryApi
>()("@outer/distro/ContextIdentityPersistenceRepository") {}

function resolveLocalAuthOwnerPrincipalWith<E>(
  repository: {
    readonly getActiveLocalAuthContextBinding: (
      localAuthUserId: string,
    ) => Effect.Effect<Pick<LocalAuthContextBinding, "identity"> | null, E>
  },
  localAuthUserId: string,
) {
  return Effect.gen(function* () {
    const binding =
      yield* repository.getActiveLocalAuthContextBinding(localAuthUserId)
    if (!binding) {
      return yield* Effect.fail(
        new ContextIdentityPersistenceError({
          code: "context_identity_local_auth_binding_missing",
          message: `Local authentication user "${localAuthUserId}" has no active stable context identity binding.`,
        }),
      )
    }
    return binding.identity
  })
}

/** Resolve a local authentication binding to its stable, non-local owner. */
export function resolveLocalAuthOwnerPrincipal(localAuthUserId: string) {
  return Effect.gen(function* () {
    const repositoryOption = yield* Effect.serviceOption(
      ContextIdentityPersistenceRepository,
    )
    if (Option.isNone(repositoryOption)) {
      return yield* Effect.fail(
        new ContextIdentityPersistenceError({
          code: "target_schema_missing",
          message:
            "The stable context-identity repository is unavailable for local authentication owner resolution.",
        }),
      )
    }
    return yield* resolveLocalAuthOwnerPrincipalWith(
      repositoryOption.value,
      localAuthUserId,
    )
  })
}

function persistenceError(input: {
  readonly code: ContextIdentityPersistenceFailureCode
  readonly message: string
  readonly contextIdentityId?: string
  readonly bindingId?: string
  readonly localAuthBindingRef?: string
  readonly cause?: unknown
}) {
  return new ContextIdentityPersistenceError(input)
}

function isPersistenceError(
  error: unknown,
): error is ContextIdentityPersistenceError {
  return Predicate.isTagged(error, "ContextIdentityPersistenceError")
}

function persistenceBoundary<A, E>(
  operation: string,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, ContextIdentityPersistenceError> {
  return effect.pipe(
    Effect.catch((error) =>
      isPersistenceError(error)
        ? Effect.fail(error)
        : Effect.fail(
            persistenceError({
              code: "persistence_failure",
              message: `Context identity persistence ${operation} failed.`,
              cause: error,
            }),
          ),
    ),
  )
}

function decodeEffect<A>(input: {
  readonly value: unknown
  readonly decode: (value: unknown) => A
  readonly label: string
  readonly contextIdentityId?: string
  readonly bindingId?: string
  readonly localAuthBindingRef?: string
}) {
  return Effect.try({
    try: () => input.decode(input.value),
    catch: (cause) =>
      isPersistenceError(cause)
        ? cause
        : persistenceError({
            code: "schema_refused",
            message: `${input.label} failed the exact current schema.`,
            contextIdentityId: input.contextIdentityId,
            bindingId: input.bindingId,
            localAuthBindingRef: input.localAuthBindingRef,
            cause,
          }),
  })
}

function sha256Address(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`
}

export function contextIdentityLocationBindingProofPayload(
  binding: IdentityLocationBinding,
) {
  return {
    schemaVersion: binding.schemaVersion,
    bindingId: binding.bindingId,
    identity: binding.identity,
    generation: binding.generation,
    location: binding.location,
    boundAt: binding.boundAt,
    previousBindingId: binding.previousBindingId,
  }
}

function jsonEqual<A>(left: A, right: A): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

function decodeStoredIdentity(row: typeof outerContextIdentities.$inferSelect) {
  const identity = decodeContextIdentity(decodeStoredJson(row.identityJson))
  if (
    identity.contextIdentityId !== row.contextIdentityId ||
    identity.schemaVersion !== row.schemaVersion ||
    identity.contextKind !== row.contextKind
  ) {
    throw persistenceError({
      code: "context_identity_record_mismatch",
      message:
        "Stored context identity JSON disagrees with its normalized authority columns.",
      contextIdentityId: row.contextIdentityId,
    })
  }
  return identity
}

function decodeStoredBinding(
  row: typeof outerIdentityLocationBindings.$inferSelect,
) {
  const binding = decodeIdentityLocationBinding(
    decodeStoredJson(row.bindingJson),
  )
  const localAuthBindingRef =
    binding.location.kind === "local"
      ? binding.location.localAuthBindingRef
      : null
  if (
    binding.bindingId !== row.bindingId ||
    binding.identity.contextIdentityId !== row.contextIdentityId ||
    binding.schemaVersion !== row.schemaVersion ||
    binding.generation !== row.generation ||
    binding.location.kind !== row.locationKind ||
    localAuthBindingRef !== row.localAuthBindingRef ||
    binding.status !== row.status ||
    binding.previousBindingId !== row.previousBindingId ||
    binding.boundAt !== row.boundAt ||
    binding.authoritativeAt !== row.authoritativeAt ||
    binding.endedAt !== row.endedAt
  ) {
    throw persistenceError({
      code: "context_identity_record_mismatch",
      message:
        "Stored location binding JSON disagrees with its normalized generation or lifecycle columns.",
      contextIdentityId: row.contextIdentityId,
      bindingId: row.bindingId,
    })
  }
  return binding
}

function decodeStoredLocalAuthBinding(
  row: typeof outerLocalAuthContextBindings.$inferSelect,
) {
  const binding = decodeLocalAuthContextBinding(
    decodeStoredJson(row.bindingJson),
  )
  if (
    binding.localAuthBindingRef !== row.localAuthBindingRef ||
    binding.schemaVersion !== row.schemaVersion ||
    binding.localAuthUserId !== row.localAuthUserId ||
    binding.identity.contextIdentityId !== row.contextIdentityId ||
    binding.generation !== row.generation ||
    binding.status !== row.status ||
    binding.previousLocalAuthBindingRef !== row.previousLocalAuthBindingRef ||
    binding.boundAt !== row.boundAt ||
    binding.endedAt !== row.endedAt
  ) {
    throw persistenceError({
      code: "context_identity_record_mismatch",
      message:
        "Stored local auth binding JSON disagrees with its normalized identity, generation, or lifecycle columns.",
      contextIdentityId: row.contextIdentityId,
      localAuthBindingRef: row.localAuthBindingRef,
    })
  }
  return binding
}

export function readContextIdentity(
  database: SqliteGatewayDatabaseService,
  contextIdentityId: string,
) {
  return database.db
    .select()
    .from(outerContextIdentities)
    .where(eq(outerContextIdentities.contextIdentityId, contextIdentityId))
    .get()
    .pipe(
      Effect.flatMap((row) =>
        row === undefined
          ? Effect.succeed(null)
          : decodeEffect({
              value: row,
              decode: () => decodeStoredIdentity(row),
              label: "Stored context identity",
              contextIdentityId: row.contextIdentityId,
            }),
      ),
    )
}

export function followContextIdentity(
  database: SqliteGatewayDatabaseService,
  verifier: FleetEd25519VerifierRuntime,
  identity: ContextIdentity,
) {
  const db = database.db
  return Effect.gen(function* () {
    const heard = yield* decodeEffect({
      value: identity,
      decode: decodeContextIdentity,
      label: "Context identity",
    })
    const heardMembers = yield* contextMemberView(heard).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.mapError((cause) =>
        persistenceError({
          code: "context_identity_members_invalid",
          message: cause.message,
          contextIdentityId: heard.contextIdentityId,
          cause,
        }),
      ),
    )
    const taken: ContextIdentity = { ...heard, members: heardMembers.applied }
    return yield* withSqliteTransaction(
      Effect.gen(function* () {
        const existingRow = yield* db
          .select()
          .from(outerContextIdentities)
          .where(
            eq(
              outerContextIdentities.contextIdentityId,
              heard.contextIdentityId,
            ),
          )
          .get()
        if (existingRow === undefined) {
          yield* db.insert(outerContextIdentities).values({
            contextIdentityId: heard.contextIdentityId,
            schemaVersion: CONTEXT_IDENTITY_SCHEMA_VERSION,
            contextKind: taken.contextKind,
            identityJson: canonicalJson(taken),
            createdAt: taken.createdAt,
            updatedAt: taken.updatedAt,
          })
          return taken
        }
        const held = decodeStoredIdentity(existingRow)
        const merged = yield* mergeContextIdentities(held, heard).pipe(
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.mapError((cause) =>
            persistenceError({
              code: "context_identity_members_invalid",
              message: cause.message,
              contextIdentityId: heard.contextIdentityId,
              cause,
            }),
          ),
        )
        if (jsonEqual(merged, held)) return held
        yield* db
          .update(outerContextIdentities)
          .set({
            identityJson: canonicalJson(merged),
            updatedAt: merged.updatedAt,
          })
          .where(
            eq(
              outerContextIdentities.contextIdentityId,
              heard.contextIdentityId,
            ),
          )
        return merged
      }),
      database,
    )
  })
}

export function orderContextIdentityMembers(
  database: SqliteGatewayDatabaseService,
  verifier: FleetEd25519VerifierRuntime,
  input: {
    readonly contextIdentityId: string
    readonly numbered: ReadonlyArray<ContextMemberRecord>
    readonly dropped: ReadonlySet<string>
  },
) {
  const db = database.db
  return Effect.gen(function* () {
    if (input.numbered.length === 0 && input.dropped.size === 0) return
    const row = yield* db
      .select()
      .from(outerContextIdentities)
      .where(
        eq(outerContextIdentities.contextIdentityId, input.contextIdentityId),
      )
      .get()
    if (row === undefined) return
    const held = decodeStoredIdentity(row)
    const [genesis, ...rest] = held.members
    if (genesis === undefined) return
    const numbered = new Set(input.numbered.map((record) => record.signature))
    const view = yield* contextMemberView({
      contextIdentityId: held.contextIdentityId,
      members: [
        genesis,
        ...input.numbered,
        ...rest.filter(
          (record) =>
            !numbered.has(record.signature) &&
            !input.dropped.has(record.signature),
        ),
      ],
    }).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.mapError((cause) =>
        persistenceError({
          code: "context_identity_members_invalid",
          message: cause.message,
          contextIdentityId: held.contextIdentityId,
          cause,
        }),
      ),
    )
    if (jsonEqual(view.applied, held.members)) return
    const kept = new Set(view.applied.map((record) => record.signature))
    for (const record of rest)
      if (
        record.kind === "voucher" &&
        !kept.has(record.signature) &&
        !input.dropped.has(record.signature)
      )
        yield* Effect.logWarning(
          `${record.name} is no longer one of your ${record.member.kind === "computer" ? "computers" : "phones"}: whoever approved it had been removed from your computers before the approval reached the others. Approve ${record.name} again from one of your computers.`,
          {
            code: "member_lost_in_feed_order",
            contextIdentityId: held.contextIdentityId,
            keyId: record.key.keyId,
          },
        )
    yield* db
      .update(outerContextIdentities)
      .set({ identityJson: canonicalJson({ ...held, members: view.applied }) })
      .where(
        eq(outerContextIdentities.contextIdentityId, held.contextIdentityId),
      )
  })
}

const keptIdentities = tableReadFamily<
  typeof outerContextIdentities.$inferSelect | undefined
>()
const keptLocalAuthBindings =
  tableReadFamily<
    ReadonlyArray<typeof outerLocalAuthContextBindings.$inferSelect>
  >()
const keptLocationBindings =
  tableReadFamily<
    ReadonlyArray<typeof outerIdentityLocationBindings.$inferSelect>
  >()

function makeRepository(
  database: SqliteGatewayDatabaseService,
  verifier: FleetEd25519VerifierRuntime,
): ContextIdentityPersistenceRepositoryApi {
  const db = database.db
  const boundary = <A, E>(operation: string, effect: Effect.Effect<A, E>) =>
    persistenceBoundary(operation, effect)

  const getIdentity: ContextIdentityPersistenceRepositoryApi["getIdentity"] = (
    identityRef,
  ) =>
    boundary(
      "get identity",
      Effect.gen(function* () {
        const decodedRef = yield* decodeEffect({
          value: identityRef,
          decode: decodeContextIdentityRef,
          label: "Context identity reference",
        })
        const row = yield* keptIdentities(database).read(
          decodedRef.contextIdentityId,
          "",
          db
            .select()
            .from(outerContextIdentities)
            .where(
              eq(
                outerContextIdentities.contextIdentityId,
                decodedRef.contextIdentityId,
              ),
            )
            .get(),
        )
        return row
          ? yield* decodeEffect({
              value: row,
              decode: () => decodeStoredIdentity(row),
              label: "Stored context identity",
              contextIdentityId: row.contextIdentityId,
            })
          : null
      }),
    )

  const getActiveLocalAuthContextBinding: ContextIdentityPersistenceRepositoryApi["getActiveLocalAuthContextBinding"] =
    (localAuthUserId) =>
      boundary(
        "get active local auth context binding",
        Effect.gen(function* () {
          const rows = yield* keptLocalAuthBindings(database).read(
            localAuthUserId,
            "",
            db
              .select()
              .from(outerLocalAuthContextBindings)
              .where(
                and(
                  eq(
                    outerLocalAuthContextBindings.localAuthUserId,
                    localAuthUserId,
                  ),
                  eq(outerLocalAuthContextBindings.status, "active"),
                ),
              )
              .limit(2)
              .all(),
          )
          if (rows.length > 1) {
            return yield* Effect.fail(
              persistenceError({
                code: "context_identity_local_auth_binding_conflict",
                message:
                  "A local auth context resolved more than one active context identity.",
              }),
            )
          }
          const row = rows[0]
          return row
            ? yield* decodeEffect({
                value: row,
                decode: () => decodeStoredLocalAuthBinding(row),
                label: "Stored local auth context binding",
                contextIdentityId: row.contextIdentityId,
                localAuthBindingRef: row.localAuthBindingRef,
              })
            : null
        }),
      )

  const getLocationBinding: ContextIdentityPersistenceRepositoryApi["getLocationBinding"] =
    (bindingId) =>
      boundary(
        "get location binding",
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerIdentityLocationBindings)
            .where(eq(outerIdentityLocationBindings.bindingId, bindingId))
            .get()
          return row
            ? yield* decodeEffect({
                value: row,
                decode: () => decodeStoredBinding(row),
                label: "Stored identity location binding",
                contextIdentityId: row.contextIdentityId,
                bindingId: row.bindingId,
              })
            : null
        }),
      )

  const repository: ContextIdentityPersistenceRepositoryApi = {
    registerIdentity: (input) =>
      boundary(
        "register identity",
        followContextIdentity(database, verifier, input.identity),
      ),
    getIdentity,
    appendLocalAuthContextBinding: (inputBinding) =>
      boundary(
        "append local auth context binding",
        Effect.gen(function* () {
          const binding = yield* decodeEffect({
            value: inputBinding,
            decode: decodeLocalAuthContextBinding,
            label: "Local auth context binding",
            contextIdentityId: inputBinding.identity.contextIdentityId,
            localAuthBindingRef: inputBinding.localAuthBindingRef,
          })
          if (binding.status !== "active") {
            return yield* Effect.fail(
              persistenceError({
                code: "context_identity_local_auth_binding_conflict",
                message:
                  "A newly appended local auth binding must be active; terminal lifecycle state is repository-owned.",
                contextIdentityId: binding.identity.contextIdentityId,
                localAuthBindingRef: binding.localAuthBindingRef,
              }),
            )
          }

          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              const identity = yield* getIdentity(binding.identity)
              if (!identity) {
                return yield* Effect.fail(
                  persistenceError({
                    code: "context_identity_local_auth_binding_missing",
                    message:
                      "A local auth binding cannot be written before its stable context identity.",
                    contextIdentityId: binding.identity.contextIdentityId,
                    localAuthBindingRef: binding.localAuthBindingRef,
                  }),
                )
              }
              const localAuthUsers = yield* db
                .all(sql`
                  SELECT id
                  FROM outer_users
                  WHERE id = ${binding.localAuthUserId}
                `)
                .pipe(Effect.flatMap(decodeLocalAuthUserRows))
              if (localAuthUsers.length !== 1) {
                return yield* Effect.fail(
                  persistenceError({
                    code: "context_identity_local_auth_binding_missing",
                    message:
                      "A local auth binding must name one persisted local authentication user.",
                    contextIdentityId: binding.identity.contextIdentityId,
                    localAuthBindingRef: binding.localAuthBindingRef,
                  }),
                )
              }

              const existingRow = yield* db
                .select()
                .from(outerLocalAuthContextBindings)
                .where(
                  eq(
                    outerLocalAuthContextBindings.localAuthBindingRef,
                    binding.localAuthBindingRef,
                  ),
                )
                .get()
              if (existingRow) {
                const existing = decodeStoredLocalAuthBinding(existingRow)
                if (jsonEqual(existing, binding)) return existing
                return yield* Effect.fail(
                  persistenceError({
                    code: "context_identity_local_auth_binding_conflict",
                    message:
                      "The local auth binding ref already names a different generation record.",
                    contextIdentityId: binding.identity.contextIdentityId,
                    localAuthBindingRef: binding.localAuthBindingRef,
                  }),
                )
              }

              const latestRow = yield* db
                .select()
                .from(outerLocalAuthContextBindings)
                .where(
                  eq(
                    outerLocalAuthContextBindings.localAuthUserId,
                    binding.localAuthUserId,
                  ),
                )
                .orderBy(desc(outerLocalAuthContextBindings.generation))
                .limit(1)
                .get()
              if (!latestRow) {
                if (
                  binding.generation !== 1 ||
                  binding.previousLocalAuthBindingRef !== null
                ) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_local_auth_generation_stale",
                      message:
                        "The first local auth binding must be generation one without a predecessor.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      localAuthBindingRef: binding.localAuthBindingRef,
                    }),
                  )
                }
              } else {
                const latest = decodeStoredLocalAuthBinding(latestRow)
                if (binding.generation !== latest.generation + 1) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_local_auth_generation_stale",
                      message:
                        "A replacement local auth binding must advance exactly one generation.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      localAuthBindingRef: binding.localAuthBindingRef,
                    }),
                  )
                }
                if (
                  binding.previousLocalAuthBindingRef !==
                  latest.localAuthBindingRef
                ) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_local_auth_binding_conflict",
                      message:
                        "A replacement local auth binding must name the latest persisted predecessor.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      localAuthBindingRef: binding.localAuthBindingRef,
                    }),
                  )
                }
                if (latest.status === "active") {
                  const superseded = decodeLocalAuthContextBinding({
                    ...latest,
                    status: "superseded",
                    endedAt: binding.boundAt,
                  })
                  yield* db
                    .update(outerLocalAuthContextBindings)
                    .set({
                      status: superseded.status,
                      bindingJson: canonicalJson(superseded),
                      endedAt: superseded.endedAt,
                    })
                    .where(
                      eq(
                        outerLocalAuthContextBindings.localAuthBindingRef,
                        latest.localAuthBindingRef,
                      ),
                    )
                }
              }

              yield* db.insert(outerLocalAuthContextBindings).values({
                localAuthBindingRef: binding.localAuthBindingRef,
                schemaVersion: LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
                localAuthUserId: binding.localAuthUserId,
                contextIdentityId: binding.identity.contextIdentityId,
                generation: binding.generation,
                status: binding.status,
                previousLocalAuthBindingRef:
                  binding.previousLocalAuthBindingRef,
                bindingJson: canonicalJson(binding),
                boundAt: binding.boundAt,
                endedAt: binding.endedAt,
              })
              return binding
            }),
            database,
          )
        }),
      ),
    admitExistingContextLocalPrincipal: (input) =>
      boundary(
        "admit existing Context local principal",
        withSqliteTransaction(
          Effect.gen(function* () {
            const binding = yield* decodeEffect({
              value: {
                ...input,
                schemaVersion: LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
                generation: 1,
                status: "active",
                previousLocalAuthBindingRef: null,
                endedAt: null,
              },
              decode: decodeLocalAuthContextBinding,
              label: "Existing Context principal admission",
            })
            const persistedIdentity = yield* getIdentity(binding.identity)
            if (!persistedIdentity)
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_local_auth_binding_missing",
                  message:
                    "An existing Context principal requires its retained public identity.",
                  contextIdentityId: binding.identity.contextIdentityId,
                }),
              )
            const history = yield* db
              .select()
              .from(outerLocalAuthContextBindings)
              .where(
                eq(
                  outerLocalAuthContextBindings.contextIdentityId,
                  binding.identity.contextIdentityId,
                ),
              )
              .all()
            const active = history.filter((row) => row.status === "active")
            if (active.length > 1)
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_local_auth_binding_conflict",
                  message:
                    "The Context already has multiple active local bindings.",
                  contextIdentityId: binding.identity.contextIdentityId,
                }),
              )
            const current = active[0]
            if (current) {
              const user = yield* db
                .select()
                .from(outerUsers)
                .where(eq(outerUsers.id, current.localAuthUserId))
                .get()
              if (!user || user.status !== "active")
                return yield* Effect.fail(
                  persistenceError({
                    code: "context_identity_local_auth_not_active",
                    message:
                      "A paused or missing local user cannot be reactivated by device admission.",
                    contextIdentityId: binding.identity.contextIdentityId,
                  }),
                )
              return decodeStoredLocalAuthBinding(current)
            }
            if (history.length > 0)
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_local_auth_not_active",
                  message:
                    "An ended local Context binding cannot be replaced by device admission.",
                  contextIdentityId: binding.identity.contextIdentityId,
                }),
              )
            const user = yield* db
              .select()
              .from(outerUsers)
              .where(eq(outerUsers.id, binding.localAuthUserId))
              .get()
            const alias = yield* db
              .select()
              .from(outerLocalAuthContextBindings)
              .where(
                or(
                  eq(
                    outerLocalAuthContextBindings.localAuthUserId,
                    binding.localAuthUserId,
                  ),
                  eq(
                    outerLocalAuthContextBindings.localAuthBindingRef,
                    binding.localAuthBindingRef,
                  ),
                ),
              )
              .get()
            if (user || alias)
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_local_auth_binding_conflict",
                  message:
                    "A derived Context principal cannot occupy an existing local alias.",
                  contextIdentityId: binding.identity.contextIdentityId,
                }),
              )
            const inserted = yield* db
              .insert(outerUsers)
              .values({
                id: binding.localAuthUserId,
                role: "member",
                status: "active",
                createdAt: binding.boundAt,
                updatedAt: binding.boundAt,
              })
              .onConflictDoNothing()
              .returning({ id: outerUsers.id })
            if (inserted.length !== 1)
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_local_auth_binding_conflict",
                  message:
                    "Concurrent admission occupied the derived local principal.",
                  contextIdentityId: binding.identity.contextIdentityId,
                }),
              )
            return yield* repository.appendLocalAuthContextBinding(binding)
          }),
          database,
        ),
      ),
    getActiveLocalAuthContextBinding,
    getActiveLocalAuthBindingForContext: (input) =>
      boundary(
        "get active local auth binding for Context",
        Effect.gen(function* () {
          const identity = yield* decodeEffect({
            value: input,
            decode: decodeContextIdentityRef,
            label: "Context identity reference",
          })
          const rows = yield* db
            .select({ binding: outerLocalAuthContextBindings })
            .from(outerLocalAuthContextBindings)
            .innerJoin(
              outerUsers,
              eq(outerUsers.id, outerLocalAuthContextBindings.localAuthUserId),
            )
            .where(
              and(
                eq(
                  outerLocalAuthContextBindings.contextIdentityId,
                  identity.contextIdentityId,
                ),
                eq(outerLocalAuthContextBindings.status, "active"),
                eq(outerUsers.status, "active"),
              ),
            )
            .limit(2)
            .all()
          if (rows.length > 1)
            return yield* Effect.fail(
              persistenceError({
                code: "context_identity_local_auth_binding_conflict",
                message:
                  "The Context resolves more than one active target-local auth user.",
                contextIdentityId: identity.contextIdentityId,
              }),
            )
          const row = rows[0]?.binding
          return row
            ? yield* decodeEffect({
                value: row,
                decode: () => decodeStoredLocalAuthBinding(row),
                label: "Stored target-local auth context binding",
                contextIdentityId: row.contextIdentityId,
                localAuthBindingRef: row.localAuthBindingRef,
              })
            : null
        }),
      ),
    appendLocationBinding: (input) =>
      boundary(
        "append location binding",
        Effect.gen(function* () {
          const binding = yield* decodeEffect({
            value: input.binding,
            decode: decodeIdentityLocationBinding,
            label: "Identity location binding",
            bindingId: input.binding.bindingId,
          })
          const remoteCredential = input.remoteCredential
            ? yield* Effect.try({
                try: () =>
                  decodeRemoteCredentialInput(input.remoteCredential, {
                    onExcessProperty: "error",
                  }),
                catch: () =>
                  persistenceError({
                    code: "context_identity_credential_invalid",
                    message:
                      "Remote transport credential input failed its redacted producer schema.",
                    contextIdentityId: binding.identity.contextIdentityId,
                    bindingId: binding.bindingId,
                  }),
              })
            : undefined
          if (
            (binding.location.kind === "remote" && !remoteCredential) ||
            (binding.location.kind === "local" && remoteCredential)
          ) {
            return yield* Effect.fail(
              persistenceError({
                code: "context_identity_credential_invalid",
                message:
                  "Exactly remote location bindings require one hashed-inbound/outbound-secret-ref credential record.",
                contextIdentityId: binding.identity.contextIdentityId,
                bindingId: binding.bindingId,
              }),
            )
          }
          if (
            binding.location.kind === "remote" &&
            remoteCredential &&
            binding.location.transportCredentialRef !==
              remoteCredential.outboundCredentialSecretRef
          ) {
            return yield* Effect.fail(
              persistenceError({
                code: "context_identity_credential_invalid",
                message:
                  "The remote binding transportCredentialRef must equal its outbound secret-store reference.",
                contextIdentityId: binding.identity.contextIdentityId,
                bindingId: binding.bindingId,
              }),
            )
          }
          const inboundCredentialHash = remoteCredential
            ? sha256Address(remoteCredential.inboundCredential)
            : undefined

          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              const identity = yield* getIdentity(binding.identity)
              if (!identity) {
                return yield* Effect.fail(
                  persistenceError({
                    code: "context_identity_binding_missing",
                    message:
                      "A location binding cannot be written before its stable context identity.",
                    contextIdentityId: binding.identity.contextIdentityId,
                    bindingId: binding.bindingId,
                  }),
                )
              }
              const existingRow = yield* db
                .select()
                .from(outerIdentityLocationBindings)
                .where(
                  eq(
                    outerIdentityLocationBindings.bindingId,
                    binding.bindingId,
                  ),
                )
                .get()
              if (existingRow) {
                const existing = decodeStoredBinding(existingRow)
                if (jsonEqual(existing, binding)) return existing
                return yield* Effect.fail(
                  persistenceError({
                    code: "context_identity_binding_conflict",
                    message:
                      "The binding ID already names a different immutable generation record.",
                    contextIdentityId: binding.identity.contextIdentityId,
                    bindingId: binding.bindingId,
                  }),
                )
              }

              if (binding.location.kind === "local") {
                const localAuthRow = yield* db
                  .select()
                  .from(outerLocalAuthContextBindings)
                  .where(
                    eq(
                      outerLocalAuthContextBindings.localAuthBindingRef,
                      binding.location.localAuthBindingRef,
                    ),
                  )
                  .get()
                if (!localAuthRow) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_local_auth_binding_missing",
                      message:
                        "A local location binding must reference a persisted local auth-to-context relation.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      bindingId: binding.bindingId,
                      localAuthBindingRef: binding.location.localAuthBindingRef,
                    }),
                  )
                }
                const localAuthBinding =
                  decodeStoredLocalAuthBinding(localAuthRow)
                if (
                  localAuthBinding.identity.contextIdentityId !==
                  binding.identity.contextIdentityId
                ) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_local_auth_binding_conflict",
                      message:
                        "A local location binding cannot borrow another context identity's auth relation.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      bindingId: binding.bindingId,
                      localAuthBindingRef: binding.location.localAuthBindingRef,
                    }),
                  )
                }
                if (localAuthBinding.status !== "active") {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_local_auth_not_active",
                      message:
                        "A new local location binding requires an active local auth-to-context relation.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      bindingId: binding.bindingId,
                      localAuthBindingRef: binding.location.localAuthBindingRef,
                    }),
                  )
                }
              }

              const latestRow = yield* db
                .select()
                .from(outerIdentityLocationBindings)
                .where(
                  eq(
                    outerIdentityLocationBindings.contextIdentityId,
                    binding.identity.contextIdentityId,
                  ),
                )
                .orderBy(desc(outerIdentityLocationBindings.generation))
                .limit(1)
                .get()
              if (latestRow) {
                const latest = decodeStoredBinding(latestRow)
                if (binding.generation <= latest.generation) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_location_generation_stale",
                      message:
                        "A new location binding generation must advance monotonically.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      bindingId: binding.bindingId,
                    }),
                  )
                }
                if (
                  latest.status === "pending" ||
                  binding.previousBindingId !== latest.bindingId ||
                  binding.status !== "pending"
                ) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_binding_conflict",
                      message:
                        "A replacement location must be pending and name the latest persisted binding.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      bindingId: binding.bindingId,
                    }),
                  )
                }
              }

              yield* db.insert(outerIdentityLocationBindings).values({
                bindingId: binding.bindingId,
                contextIdentityId: binding.identity.contextIdentityId,
                schemaVersion: IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
                generation: binding.generation,
                locationKind: binding.location.kind,
                localAuthBindingRef:
                  binding.location.kind === "local"
                    ? binding.location.localAuthBindingRef
                    : null,
                status: binding.status,
                previousBindingId: binding.previousBindingId,
                bindingJson: canonicalJson(binding),
                boundAt: binding.boundAt,
                authoritativeAt: binding.authoritativeAt,
                endedAt: binding.endedAt,
              })
              if (remoteCredential && inboundCredentialHash) {
                const credentialReuse = yield* db
                  .select({
                    credentialId: outerRemoteTransportCredentials.credentialId,
                  })
                  .from(outerRemoteTransportCredentials)
                  .where(
                    or(
                      eq(
                        outerRemoteTransportCredentials.inboundCredentialHash,
                        inboundCredentialHash,
                      ),
                      eq(
                        outerRemoteTransportCredentials.outboundCredentialSecretRef,
                        remoteCredential.outboundCredentialSecretRef,
                      ),
                    ),
                  )
                  .get()
                if (credentialReuse) {
                  return yield* Effect.fail(
                    persistenceError({
                      code: "context_identity_credential_invalid",
                      message:
                        "A remote transport credential hash or outbound secret ref cannot be reused.",
                      contextIdentityId: binding.identity.contextIdentityId,
                      bindingId: binding.bindingId,
                    }),
                  )
                }
                yield* db.insert(outerRemoteTransportCredentials).values({
                  credentialId: remoteCredential.credentialId,
                  bindingId: binding.bindingId,
                  contextIdentityId: binding.identity.contextIdentityId,
                  inboundCredentialHash,
                  outboundCredentialSecretRef:
                    remoteCredential.outboundCredentialSecretRef,
                  createdAt: remoteCredential.createdAt,
                  revokedAt: null,
                })
              }
              return binding
            }),
            database,
          )
        }),
      ),
    activateLocationBinding: (input) =>
      boundary(
        "activate location binding",
        withSqliteTransaction(
          Effect.gen(function* () {
            const pendingRow = yield* db
              .select()
              .from(outerIdentityLocationBindings)
              .where(
                eq(outerIdentityLocationBindings.bindingId, input.bindingId),
              )
              .get()
            if (!pendingRow) {
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_binding_missing",
                  message: "The location binding to activate does not exist.",
                  bindingId: input.bindingId,
                }),
              )
            }
            const pending = decodeStoredBinding(pendingRow)
            if (pending.status === "authoritative") return pending
            if (pending.status !== "pending") {
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_location_not_authoritative",
                  message:
                    "Only a pending location binding can become authoritative.",
                  contextIdentityId: pending.identity.contextIdentityId,
                  bindingId: pending.bindingId,
                }),
              )
            }
            const authoritativeRow = yield* db
              .select()
              .from(outerIdentityLocationBindings)
              .where(
                and(
                  eq(
                    outerIdentityLocationBindings.contextIdentityId,
                    pending.identity.contextIdentityId,
                  ),
                  eq(outerIdentityLocationBindings.status, "authoritative"),
                ),
              )
              .get()
            if (authoritativeRow) {
              const authoritative = decodeStoredBinding(authoritativeRow)
              if (
                pending.previousBindingId !== authoritative.bindingId ||
                pending.generation <= authoritative.generation
              ) {
                return yield* Effect.fail(
                  persistenceError({
                    code: "context_identity_dual_authority",
                    message:
                      "The pending binding is not a fenced successor of the current authority.",
                    contextIdentityId: pending.identity.contextIdentityId,
                    bindingId: pending.bindingId,
                  }),
                )
              }
              const superseded = decodeIdentityLocationBinding({
                ...authoritative,
                status: "superseded",
                endedAt: input.activatedAt,
              })
              yield* db
                .update(outerIdentityLocationBindings)
                .set({
                  status: superseded.status,
                  bindingJson: canonicalJson(superseded),
                  endedAt: superseded.endedAt,
                })
                .where(
                  eq(
                    outerIdentityLocationBindings.bindingId,
                    authoritative.bindingId,
                  ),
                )
            }
            const activated = decodeIdentityLocationBinding({
              ...pending,
              status: "authoritative",
              authoritativeAt: input.activatedAt,
              endedAt: null,
            })
            yield* db
              .update(outerIdentityLocationBindings)
              .set({
                status: activated.status,
                bindingJson: canonicalJson(activated),
                authoritativeAt: activated.authoritativeAt,
                endedAt: null,
              })
              .where(
                and(
                  eq(
                    outerIdentityLocationBindings.bindingId,
                    activated.bindingId,
                  ),
                  eq(outerIdentityLocationBindings.status, "pending"),
                ),
              )
            return activated
          }),
          database,
        ),
      ),
    revokeLocationBinding: (input) =>
      boundary(
        "revoke location binding",
        withSqliteTransaction(
          Effect.gen(function* () {
            const row = yield* db
              .select()
              .from(outerIdentityLocationBindings)
              .where(
                eq(outerIdentityLocationBindings.bindingId, input.bindingId),
              )
              .get()
            if (!row) {
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_binding_missing",
                  message: "The location binding to revoke does not exist.",
                  bindingId: input.bindingId,
                }),
              )
            }
            const current = decodeStoredBinding(row)
            if (current.status === "revoked") return current
            if (
              current.location.kind !== "remote" ||
              ["superseded", "compromised"].includes(current.status)
            ) {
              return yield* Effect.fail(
                persistenceError({
                  code: "context_identity_location_not_authoritative",
                  message:
                    "Only a pending or authoritative remote binding can be revoked.",
                  contextIdentityId: current.identity.contextIdentityId,
                  bindingId: current.bindingId,
                }),
              )
            }
            const revoked = decodeIdentityLocationBinding({
              ...current,
              status: "revoked",
              endedAt: input.revokedAt,
            })
            yield* db
              .update(outerIdentityLocationBindings)
              .set({
                status: revoked.status,
                bindingJson: canonicalJson(revoked),
                endedAt: revoked.endedAt,
              })
              .where(
                eq(outerIdentityLocationBindings.bindingId, revoked.bindingId),
              )
            const credential = yield* db
              .select()
              .from(outerRemoteTransportCredentials)
              .where(
                eq(
                  outerRemoteTransportCredentials.bindingId,
                  revoked.bindingId,
                ),
              )
              .get()
            if (credential && credential.revokedAt === null) {
              yield* db
                .update(outerRemoteTransportCredentials)
                .set({ revokedAt: input.revokedAt })
                .where(
                  eq(
                    outerRemoteTransportCredentials.credentialId,
                    credential.credentialId,
                  ),
                )
            }
            return revoked
          }),
          database,
        ),
      ),
    getLocationBinding,
    listLocationBindings: (identityRef) =>
      boundary(
        "list location bindings",
        Effect.gen(function* () {
          const decodedRef = yield* decodeEffect({
            value: identityRef,
            decode: decodeContextIdentityRef,
            label: "Context identity reference",
          })
          const rows = yield* keptLocationBindings(database).read(
            decodedRef.contextIdentityId,
            "",
            db
              .select()
              .from(outerIdentityLocationBindings)
              .where(
                eq(
                  outerIdentityLocationBindings.contextIdentityId,
                  decodedRef.contextIdentityId,
                ),
              )
              .orderBy(asc(outerIdentityLocationBindings.generation))
              .all(),
          )
          return yield* Effect.forEach(rows, (row) =>
            decodeEffect({
              value: row,
              decode: () => decodeStoredBinding(row),
              label: "Stored identity location binding",
              contextIdentityId: row.contextIdentityId,
              bindingId: row.bindingId,
            }),
          )
        }),
      ),
    getRemoteTransportCredential: (bindingId) =>
      boundary(
        "get remote transport credential",
        db
          .select()
          .from(outerRemoteTransportCredentials)
          .where(eq(outerRemoteTransportCredentials.bindingId, bindingId))
          .get()
          .pipe(
            Effect.map((row) =>
              row
                ? {
                    credentialId: row.credentialId,
                    bindingId: row.bindingId,
                    contextIdentityId: row.contextIdentityId,
                    inboundCredentialHash: row.inboundCredentialHash,
                    outboundCredentialSecretRef:
                      row.outboundCredentialSecretRef,
                    createdAt: row.createdAt,
                    revokedAt: row.revokedAt,
                  }
                : null,
            ),
          ),
      ),
  }
  return repository
}

/**
 * Producer-only layer: construction creates nothing, and every first use
 * asserts the journaled target before issuing identity persistence operations.
 */
export const contextIdentityPersistenceRepositoryLayer = Layer.effect(
  ContextIdentityPersistenceRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const verifier = yield* FleetEd25519Verifier
    return ContextIdentityPersistenceRepository.of(
      makeRepository(database, verifier),
    )
  }),
)
