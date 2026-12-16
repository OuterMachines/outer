import {
  FolderCredentialBindingIdSchema,
  SpaceFolderIdSchema,
  SpaceFolderGenerationSchema,
} from "@outer/gate/contracts/space-folders"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { FolderCredentialTargetSchema } from "@outer/gate/contracts/folder-credential-binding"
import { Context, Data, Effect, Layer, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

/**
 * A real-remote repository route grant (architecture section 5.5/5.8).
 *
 * The grant is per Space and per repository, off until minted, and binds the
 * canonical repository destination, the admitted Git/API operations, the
 * credential reference and version, and the exact cell/Attempt that may use
 * it. The cell sees only the placeholder; the broker releases the credential
 * at the terminal boundary once every binding matches.
 */

const REPOSITORY_ROUTE_GRANT_SCHEMA_VERSION =
  "repository-route-grant.v1" as const

const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const TimestampSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const milliseconds = Date.parse(value)
    return Number.isNaN(milliseconds) ||
      new Date(milliseconds).toISOString() !== value
      ? "Expected a canonical UTC ISO timestamp."
      : undefined
  }),
)

const RepositoryRouteGrantIdSchema = Schema.String.check(
  Schema.isPattern(/^repository-route-grant:[A-Za-z0-9._-]{1,120}$/u),
)
export const RepositoryRouteOperationSchema = Schema.Literals([
  "git_fetch",
  "git_push",
  "api_read",
  "api_write",
])
export type RepositoryRouteOperation = Schema.Schema.Type<
  typeof RepositoryRouteOperationSchema
>
export const RepositoryRouteAuthenticationSchemeSchema = Schema.Literals([
  "basic",
  "token",
  "bearer",
])
export type RepositoryRouteAuthenticationScheme = Schema.Schema.Type<
  typeof RepositoryRouteAuthenticationSchemeSchema
>

export const RepositoryRouteDestinationSchema = Schema.Struct({
  scheme: Schema.Literals(["http", "https"]),
  hostname: Schema.String.check(Schema.isMinLength(1), Schema.isLowercased()),
  port: PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(65_535)),
  /** Canonical repository path without a trailing slash, e.g. `/octo/repo.git`. */
  path: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^\/[^\0?#\s]*[^\0?#\s/]$/u)),
  ),
  destinationClass: Schema.Literals(["public", "internal"]),
})
export type RepositoryRouteDestination = Schema.Schema.Type<
  typeof RepositoryRouteDestinationSchema
>

const PluginAccountRouteRefSchema = Schema.Struct({
  kind: Schema.Literal("plugin_account"),
  pluginId: GatewayNonEmptyStringSchema,
  accountId: GatewayNonEmptyStringSchema,
  pushRefusal: Schema.NullOr(GatewayNonEmptyStringSchema),
})

export const RepositoryRouteGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(REPOSITORY_ROUTE_GRANT_SCHEMA_VERSION),
  grantId: RepositoryRouteGrantIdSchema,
  spaceId: GatewayNonEmptyStringSchema,
  personId: GatewayNonEmptyStringSchema,
  taskId: GatewayNonEmptyStringSchema,
  attemptId: GatewayNonEmptyStringSchema,
  egressAttemptId: GatewayNonEmptyStringSchema,
  cellId: GatewayNonEmptyStringSchema,
  repository: RepositoryRouteDestinationSchema,
  operations: Schema.Array(RepositoryRouteOperationSchema).check(
    Schema.isMinLength(1),
  ),
  sourceBinding: Schema.optional(
    Schema.Struct({
      folderId: SpaceFolderIdSchema,
      bindingId: FolderCredentialBindingIdSchema,
      folderGeneration: SpaceFolderGenerationSchema,
    }),
  ),
  credential: Schema.Struct({
    ref: Schema.Union([
      FolderCredentialTargetSchema.fields.ref,
      PluginAccountRouteRefSchema,
    ]),
    /** Provider-required username for HTTP Basic, e.g. `x-access-token`. */
    username: GatewayNonEmptyStringSchema,
    schemes: Schema.Array(RepositoryRouteAuthenticationSchemeSchema).check(
      Schema.isMinLength(1),
    ),
    /** Whether the remote provider narrowed the token to this repository. */
    providerNarrowing: Schema.Literals(["narrowed", "unsupported"]),
  }),
  limits: Schema.Struct({
    maximumUses: PositiveIntegerSchema,
    requestBytes: PositiveIntegerSchema,
    responseBytes: PositiveIntegerSchema,
    durationMilliseconds: PositiveIntegerSchema,
  }),
  consumedUses: NonNegativeIntegerSchema,
  issuedAt: TimestampSchema,
  expiresAt: TimestampSchema,
  revokedAt: Schema.NullOr(TimestampSchema),
  state: Schema.Literals(["active", "exhausted", "expired", "revoked"]),
}).check(
  Schema.makeFilter((grant) => {
    if (grant.consumedUses > grant.limits.maximumUses) {
      return "Repository route grant use count exceeds its maximum."
    }
    if (Date.parse(grant.expiresAt) <= Date.parse(grant.issuedAt)) {
      return "Repository route grant expiry must follow issuance."
    }
    if (grant.state === "revoked" && grant.revokedAt === null) {
      return "A revoked repository route grant records its revocation time."
    }
    if (
      grant.state === "exhausted" &&
      grant.consumedUses !== grant.limits.maximumUses
    ) {
      return "An exhausted repository route grant consumed every use."
    }
    return undefined
  }),
)
export type RepositoryRouteGrant = Schema.Schema.Type<
  typeof RepositoryRouteGrantSchema
>

export const repositoryRouteCredentialVersion = (
  credential: RepositoryRouteGrant["credential"],
) =>
  credential.ref.kind === "credential_ref"
    ? credential.ref.credentialVersionId
    : canonicalJson(credential.ref)

const decodeRepositoryRouteGrant = Schema.decodeUnknownSync(
  RepositoryRouteGrantSchema,
  { onExcessProperty: "error" },
)

const REPOSITORY_ROUTE_PLACEHOLDER_PREFIX =
  "{{OUTER_CREDENTIAL_SLOT:repository-route-grant:"
const REPOSITORY_ROUTE_PLACEHOLDER_EXACT =
  /^\{\{OUTER_CREDENTIAL_SLOT:(repository-route-grant:[A-Za-z0-9._-]{1,120})\}\}$/u
const REPOSITORY_ROUTE_PLACEHOLDER_EMBEDDED =
  /\{\{OUTER_CREDENTIAL_SLOT:(repository-route-grant:[A-Za-z0-9._-]{1,120})\}\}/u

/** The only credential-bearing field a cell may present for a route grant. */
export function repositoryRoutePlaceholder(grant: {
  readonly grantId: string
}) {
  return `{{OUTER_CREDENTIAL_SLOT:${grant.grantId}}}`
}

export function repositoryRoutePlaceholderGrantId(
  value: string,
): string | null {
  return REPOSITORY_ROUTE_PLACEHOLDER_EXACT.exec(value)?.[1] ?? null
}

export function extractRepositoryRoutePlaceholderGrantId(
  value: string,
): string | null {
  return REPOSITORY_ROUTE_PLACEHOLDER_EMBEDDED.exec(value)?.[1] ?? null
}

export function containsRepositoryRoutePlaceholder(value: string): boolean {
  return value.includes(REPOSITORY_ROUTE_PLACEHOLDER_PREFIX)
}

function repositoryRouteOrigin(repository: RepositoryRouteDestination) {
  const defaultPort = repository.scheme === "https" ? 443 : 80
  return `${repository.scheme}://${repository.hostname}${repository.port === defaultPort ? "" : `:${repository.port}`}`
}

export function repositoryRouteUrl(repository: RepositoryRouteDestination) {
  return `${repositoryRouteOrigin(repository)}${repository.path ?? ""}`
}

export function repositoryRouteCoversHost(
  repository: RepositoryRouteDestination,
) {
  return repository.path === null
}

export class RepositoryRouteGrantError extends Data.TaggedError(
  "RepositoryRouteGrantError",
)<{
  readonly code:
    | "invalid_grant"
    | "not_found"
    | "binding_mismatch"
    | "expired"
    | "exhausted"
    | "revoked"
  readonly message: string
  readonly cause?: unknown
}> {}

export type RepositoryRouteLaunchBinding = {
  readonly cellId: string
  readonly egressAttemptId: string
  readonly attemptId: string
}

export type MintRepositoryRouteGrantInput = {
  readonly grantId?: string
  readonly spaceId: string
  readonly personId: string
  readonly taskId: string
  readonly attemptId: string
  readonly egressAttemptId: string
  readonly cellId: string
  readonly repository: RepositoryRouteDestination
  readonly operations: ReadonlyArray<RepositoryRouteOperation>
  readonly sourceBinding?: RepositoryRouteGrant["sourceBinding"]
  readonly credential: {
    readonly ref: RepositoryRouteGrant["credential"]["ref"]
    readonly username: string
    readonly schemes: ReadonlyArray<RepositoryRouteAuthenticationScheme>
    readonly providerNarrowing: "narrowed" | "unsupported"
  }
  readonly limits?: Partial<RepositoryRouteGrant["limits"]>
  readonly issuedAt?: string
  readonly expiresAt: string
}

type RepositoryRouteGrantRepositoryApi = {
  readonly mint: (
    input: MintRepositoryRouteGrantInput,
  ) => Effect.Effect<RepositoryRouteGrant, RepositoryRouteGrantError>
  readonly get: (
    grantId: string,
  ) => Effect.Effect<RepositoryRouteGrant | null, RepositoryRouteGrantError>
  /** Active, unexpired grants bound to exactly this cell, Attempt, and Invocation. */
  readonly listActiveForLaunch: (
    binding: RepositoryRouteLaunchBinding,
    now?: string,
  ) => Effect.Effect<ReadonlyArray<RepositoryRouteGrant>>
  /** Consumes one use after re-checking every binding, expiry, and budget. */
  readonly consume: (input: {
    readonly grantId: string
    readonly binding: RepositoryRouteLaunchBinding
    readonly credentialVersionId: string
    readonly now?: string
  }) => Effect.Effect<RepositoryRouteGrant, RepositoryRouteGrantError>
  readonly revoke: (input: {
    readonly grantId: string
    readonly revokedAt?: string
  }) => Effect.Effect<RepositoryRouteGrant, RepositoryRouteGrantError>
  /** Revokes every grant bound to the launch; returns the revoked grant ids. */
  readonly revokeForLaunch: (
    binding: RepositoryRouteLaunchBinding,
    revokedAt?: string,
  ) => Effect.Effect<ReadonlyArray<string>>
}

export class RepositoryRouteGrantRepository extends Context.Service<
  RepositoryRouteGrantRepository,
  RepositoryRouteGrantRepositoryApi
>()("@outer/distro/RepositoryRouteGrantRepository") {}

function grantError(
  code: RepositoryRouteGrantError["code"],
  message: string,
  cause?: unknown,
) {
  return new RepositoryRouteGrantError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export function repositoryRouteGrantMatchesBinding(
  grant: RepositoryRouteGrant,
  binding: RepositoryRouteLaunchBinding,
) {
  return (
    grant.cellId === binding.cellId &&
    grant.egressAttemptId === binding.egressAttemptId &&
    grant.attemptId === binding.attemptId
  )
}

export function repositoryRouteGrantLiveState(
  grant: RepositoryRouteGrant,
  nowMilliseconds: number,
): RepositoryRouteGrant["state"] {
  if (grant.state === "revoked") return "revoked"
  if (Date.parse(grant.expiresAt) <= nowMilliseconds) return "expired"
  if (grant.consumedUses >= grant.limits.maximumUses) return "exhausted"
  return "active"
}

const DEFAULT_LIMITS: RepositoryRouteGrant["limits"] = {
  maximumUses: 64,
  requestBytes: 64 * 1024 * 1024,
  responseBytes: 64 * 1024 * 1024,
  durationMilliseconds: 120_000,
}

/**
 * In-memory launch-scoped store. Route grants live exactly as long as the
 * host process that minted them: a restart drops every grant and every
 * listener together, which is the fail-closed cleanup section 5.5 requires.
 */
export const repositoryRouteGrantRepositoryLayer = Layer.sync(
  RepositoryRouteGrantRepository,
  () => {
    const grants = new Map<string, RepositoryRouteGrant>()
    let sequence = 0

    const store = (grant: RepositoryRouteGrant) => {
      grants.set(grant.grantId, grant)
      return grant
    }

    const load = (grantId: string) =>
      Effect.suspend(() => {
        const grant = grants.get(grantId)
        return grant
          ? Effect.succeed(grant)
          : Effect.fail(
              grantError("not_found", "Repository route grant is unknown."),
            )
      })

    return RepositoryRouteGrantRepository.of({
      mint: (input) =>
        Effect.try({
          try: () => {
            sequence += 1
            const issuedAt = input.issuedAt ?? new Date().toISOString()
            const grant = decodeRepositoryRouteGrant({
              schemaVersion: REPOSITORY_ROUTE_GRANT_SCHEMA_VERSION,
              grantId:
                input.grantId ??
                `repository-route-grant:${sequence.toString(36)}-${Date.parse(issuedAt).toString(36)}`,
              spaceId: input.spaceId,
              personId: input.personId,
              taskId: input.taskId,
              attemptId: input.attemptId,
              egressAttemptId: input.egressAttemptId,
              cellId: input.cellId,
              repository: {
                ...input.repository,
                hostname: input.repository.hostname.toLowerCase(),
              },
              operations: [...new Set(input.operations)],
              sourceBinding: input.sourceBinding,
              credential: {
                ref: input.credential.ref,
                username: input.credential.username,
                schemes: [...new Set(input.credential.schemes)],
                providerNarrowing: input.credential.providerNarrowing,
              },
              limits: { ...DEFAULT_LIMITS, ...input.limits },
              consumedUses: 0,
              issuedAt,
              expiresAt: input.expiresAt,
              revokedAt: null,
              state: "active",
            })
            if (grants.has(grant.grantId)) {
              throw new TypeError("Repository route grant id already exists.")
            }
            return store(grant)
          },
          catch: (cause) =>
            grantError(
              "invalid_grant",
              "Repository route grant could not be minted.",
              cause,
            ),
        }),
      get: (grantId) => Effect.sync(() => grants.get(grantId) ?? null),
      listActiveForLaunch: (binding, now) =>
        Effect.sync(() => {
          const nowMilliseconds = now ? Date.parse(now) : Date.now()
          return [...grants.values()].filter(
            (grant) =>
              repositoryRouteGrantMatchesBinding(grant, binding) &&
              repositoryRouteGrantLiveState(grant, nowMilliseconds) ===
                "active",
          )
        }),
      consume: (input) =>
        load(input.grantId).pipe(
          Effect.flatMap((grant) => {
            const nowMilliseconds = input.now
              ? Date.parse(input.now)
              : Date.now()
            if (!repositoryRouteGrantMatchesBinding(grant, input.binding)) {
              return Effect.fail(
                grantError(
                  "binding_mismatch",
                  "Repository route grant is bound to another cell, Attempt, or Invocation.",
                ),
              )
            }
            if (
              repositoryRouteCredentialVersion(grant.credential) !==
              input.credentialVersionId
            ) {
              return Effect.fail(
                grantError(
                  "binding_mismatch",
                  "Repository route grant binds a different credential version.",
                ),
              )
            }
            const state = repositoryRouteGrantLiveState(grant, nowMilliseconds)
            if (state !== "active") {
              return Effect.fail(
                grantError(
                  state,
                  `Repository route grant is ${state} and releases no credential.`,
                ),
              )
            }
            const consumedUses = grant.consumedUses + 1
            return Effect.succeed(
              store(
                decodeRepositoryRouteGrant({
                  ...grant,
                  consumedUses,
                  state:
                    consumedUses >= grant.limits.maximumUses
                      ? "exhausted"
                      : "active",
                }),
              ),
            )
          }),
        ),
      revoke: (input) =>
        load(input.grantId).pipe(
          Effect.map((grant) =>
            grant.state === "revoked"
              ? grant
              : store(
                  decodeRepositoryRouteGrant({
                    ...grant,
                    revokedAt: input.revokedAt ?? new Date().toISOString(),
                    state: "revoked",
                  }),
                ),
          ),
        ),
      revokeForLaunch: (binding, revokedAt) =>
        Effect.sync(() => {
          const stamp = revokedAt ?? new Date().toISOString()
          const revoked: string[] = []
          for (const grant of grants.values()) {
            if (
              !repositoryRouteGrantMatchesBinding(grant, binding) ||
              grant.state === "revoked"
            ) {
              continue
            }
            store(
              decodeRepositoryRouteGrant({
                ...grant,
                revokedAt: stamp,
                state: "revoked",
              }),
            )
            revoked.push(grant.grantId)
          }
          return revoked
        }),
    })
  },
)
