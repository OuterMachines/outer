import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import type { RuntimeExecutableAuthorityScope } from "@outer/services/runtime-executable"
import { Data, Effect, Schema } from "effect"

const OWNER_SCOPE_PREFIX = "owner:v1:"
const SPACE_SCOPE_PREFIX = "space:v1:"
const RUN_SCOPE_PREFIX = "run:"

export class ExecutionCellScopeIdentityError extends Data.TaggedError(
  "ExecutionCellScopeIdentityError",
)<{ readonly message: string; readonly cause?: unknown }> {}

function encode(value: string) {
  return Buffer.from(value, "utf8").toString("base64url")
}

function decode(value: string, label: string) {
  return Effect.try({
    try: () => Buffer.from(value, "base64url").toString("utf8"),
    catch: (cause) =>
      new ExecutionCellScopeIdentityError({
        message: `Execution-cell ${label} encoding is invalid.`,
        cause,
      }),
  }).pipe(
    Effect.flatMap((decoded) =>
      decoded && encode(decoded) === value
        ? Effect.succeed(decoded)
        : Effect.fail(
            new ExecutionCellScopeIdentityError({
              message: `Execution-cell ${label} encoding is non-canonical.`,
            }),
          ),
    ),
  )
}

const ownerJson = sharedCanonicalJson

function ownerToken(ownerPrincipal: OwnerPrincipalRef) {
  return encode(ownerJson(ownerPrincipal))
}

function decodeOwnerToken(token: string) {
  return decode(token, "owner principal").pipe(
    Effect.flatMap((json) =>
      Effect.try({
        try: () =>
          Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(json),
        catch: (cause) =>
          new ExecutionCellScopeIdentityError({
            message: "Execution-cell owner principal JSON is invalid.",
            cause,
          }),
      }),
    ),
    Effect.flatMap(
      Schema.decodeUnknownEffect(OwnerPrincipalRefSchema, {
        onExcessProperty: "error",
      }),
    ),
    Effect.mapError((cause) =>
      cause instanceof ExecutionCellScopeIdentityError
        ? cause
        : new ExecutionCellScopeIdentityError({
            message: "Execution-cell owner principal is invalid.",
            cause,
          }),
    ),
    Effect.flatMap((ownerPrincipal) =>
      ownerToken(ownerPrincipal) === token
        ? Effect.succeed(ownerPrincipal)
        : Effect.fail(
            new ExecutionCellScopeIdentityError({
              message: "Execution-cell owner principal is non-canonical.",
            }),
          ),
    ),
  )
}

export function executionCellOwnerScopeKey(ownerPrincipal: OwnerPrincipalRef) {
  return `${OWNER_SCOPE_PREFIX}${ownerToken(ownerPrincipal)}`
}

export function executionCellSpaceScopeKey(input: {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly spaceId: string
}) {
  const spaceId = input.spaceId.trim()
  if (!spaceId) {
    throw new ExecutionCellScopeIdentityError({
      message: "Execution-cell Space identity must be non-empty.",
    })
  }
  return `${SPACE_SCOPE_PREFIX}${ownerToken(input.ownerPrincipal)}:${encode(spaceId)}`
}

export function executionCellRunScopeKey(attemptId: string) {
  const normalized = attemptId.trim()
  if (!normalized) {
    throw new ExecutionCellScopeIdentityError({
      message: "Execution-cell Invocation identity must be non-empty.",
    })
  }
  return `${RUN_SCOPE_PREFIX}${encode(normalized)}`
}

export function decodeExecutionCellAuthorityScopeKey(
  scopeKey: string,
): Effect.Effect<RuntimeExecutableAuthorityScope, Error> {
  if (scopeKey === "gateway") return Effect.succeed({ kind: "gateway" })
  if (scopeKey.startsWith(OWNER_SCOPE_PREFIX)) {
    const token = scopeKey.slice(OWNER_SCOPE_PREFIX.length)
    return decodeOwnerToken(token).pipe(
      Effect.map((ownerPrincipal) => ({ kind: "owner", ownerPrincipal })),
    )
  }
  if (scopeKey.startsWith(SPACE_SCOPE_PREFIX)) {
    const encoded = scopeKey.slice(SPACE_SCOPE_PREFIX.length).split(":")
    if (encoded.length !== 2 || !encoded[0] || !encoded[1]) {
      return Effect.fail(
        new ExecutionCellScopeIdentityError({
          message:
            "Execution-cell Space scope is missing owner or immutable Space identity.",
        }),
      )
    }
    return Effect.all({
      ownerPrincipal: decodeOwnerToken(encoded[0]),
      spaceId: decode(encoded[1], "Space identity"),
    }).pipe(
      Effect.map(({ ownerPrincipal, spaceId }) => ({
        kind: "space" as const,
        ownerPrincipal,
        spaceId,
      })),
    )
  }
  if (scopeKey.startsWith(RUN_SCOPE_PREFIX)) {
    return decode(
      scopeKey.slice(RUN_SCOPE_PREFIX.length),
      "Invocation identity",
    ).pipe(Effect.map((attemptId) => ({ kind: "attempt", attemptId })))
  }
  return Effect.fail(
    new ExecutionCellScopeIdentityError({
      message: `Execution-cell scope ${scopeKey} is not a stable closed authority scope.`,
    }),
  )
}

export function executionCellOwnerKey(scopeKey: string) {
  if (scopeKey === "gateway") return "gateway"
  if (scopeKey.startsWith(OWNER_SCOPE_PREFIX)) {
    const token = scopeKey.slice(OWNER_SCOPE_PREFIX.length)
    return token ? `${OWNER_SCOPE_PREFIX}${token}` : null
  }
  if (scopeKey.startsWith(SPACE_SCOPE_PREFIX)) {
    const token = scopeKey.slice(SPACE_SCOPE_PREFIX.length).split(":")[0]
    return token ? `${OWNER_SCOPE_PREFIX}${token}` : null
  }
  if (scopeKey.startsWith(RUN_SCOPE_PREFIX)) {
    const invocation = scopeKey.slice(RUN_SCOPE_PREFIX.length)
    return invocation ? `${RUN_SCOPE_PREFIX}${invocation}` : null
  }
  return null
}
