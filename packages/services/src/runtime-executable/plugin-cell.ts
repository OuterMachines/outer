import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { createHash } from "node:crypto"
import { Data, Effect, Schema } from "effect"
import type {
  RuntimeExecutableAuthorityScope,
  RuntimeExecutableIdentity,
  RuntimeExecutablePermissionGrant,
  RuntimeExecutableResourceGrant,
} from "./types.js"

export const RUNTIME_EXECUTABLE_PLUGIN_CELL_PRINCIPAL_SCHEMA_VERSION =
  "runtime-executable-plugin-cell-principal.v2" as const
export const EXECUTION_CELL_RESOURCE_POLICY_SCHEMA_VERSION =
  "outer.execution-cell-resource-policy.v2" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const NullablePositiveIntegerSchema = Schema.NullOr(PositiveIntegerSchema)
const ImageRelativePathSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    if (
      value.includes("\\") ||
      value.includes("\0") ||
      value.startsWith("/") ||
      /^[A-Za-z]:\//u.test(value)
    ) {
      return "Plugin-cell member entrypoints must be canonical relative POSIX paths."
    }
    return value
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
      ? "Plugin-cell member entrypoints must stay inside the execution image."
      : undefined
  }),
)

export const ExecutionCellPolicyClassSchema = Schema.Literals([
  "one_shot",
  "interactive_hot_path",
  "ingress_listener",
  "processor_session",
  "background_service",
  "dedicated_high_risk",
])

export const RuntimeExecutablePluginCellResourcePolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_CELL_RESOURCE_POLICY_SCHEMA_VERSION),
  policyRevision: Sha256ContentAddressSchema,
  policyClass: ExecutionCellPolicyClassSchema,
  idlePolicy: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("timeout"),
      timeoutMs: PositiveIntegerSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("lifecycle_bound"),
    }),
  ]),
  ceilings: Schema.Struct({
    rssBytes: NullablePositiveIntegerSchema,
  }),
})

export const RuntimeExecutablePluginCellPrincipalSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    RUNTIME_EXECUTABLE_PLUGIN_CELL_PRINCIPAL_SCHEMA_VERSION,
  ),
  principalFingerprint: Sha256ContentAddressSchema,
  imageFingerprint: Sha256ContentAddressSchema,
  members: Schema.Array(
    Schema.Struct({
      pluginKey: NonEmptyStringSchema,
      pluginId: NonEmptyStringSchema,
      artifactFingerprint: Sha256ContentAddressSchema,
      imageMemberFingerprint: Sha256ContentAddressSchema,
      entrypoint: ImageRelativePathSchema,
    }),
  ).check(Schema.isMinLength(1)),
  memberRosterFingerprint: Sha256ContentAddressSchema,
  authorityFingerprint: Sha256ContentAddressSchema,
  grantFingerprint: Sha256ContentAddressSchema,
  permissionFingerprint: Sha256ContentAddressSchema,
  reachFingerprint: Sha256ContentAddressSchema,
  runtimePackFingerprint: Sha256ContentAddressSchema,
  protocolFingerprint: Sha256ContentAddressSchema,
  runtimeRevisionFingerprint: Sha256ContentAddressSchema,
  resourcePolicy: RuntimeExecutablePluginCellResourcePolicySchema,
})

export type ExecutionCellPolicyClass = Schema.Schema.Type<
  typeof ExecutionCellPolicyClassSchema
>
export type RuntimeExecutablePluginCellResourcePolicy = Schema.Schema.Type<
  typeof RuntimeExecutablePluginCellResourcePolicySchema
>
export type RuntimeExecutablePluginCellPrincipal = Schema.Schema.Type<
  typeof RuntimeExecutablePluginCellPrincipalSchema
>

class PluginCellPrincipalRefused extends Data.TaggedError(
  "PluginCellPrincipalRefused",
)<{
  readonly code:
    | "invalid_principal"
    | "invalid_member_roster"
    | "fingerprint_mismatch"
    | "image_mismatch"
  readonly message: string
  readonly cause?: unknown
}> {}

type PluginCellCanonicalValue = Schema.Schema.Type<typeof Schema.Unknown>

const canonicalJson = sharedCanonicalJson

function contentAddress(value: PluginCellCanonicalValue): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`
}

function compareCanonical(
  left: PluginCellCanonicalValue,
  right: PluginCellCanonicalValue,
) {
  const leftJson = canonicalJson(left)
  const rightJson = canonicalJson(right)
  return leftJson < rightJson ? -1 : leftJson > rightJson ? 1 : 0
}

function memberIdentity(
  member: RuntimeExecutablePluginCellPrincipal["members"][number],
) {
  return [
    member.pluginKey,
    member.pluginId,
    member.artifactFingerprint,
    member.imageMemberFingerprint,
    member.entrypoint,
  ].join("\0")
}

function canonicalPermissions(grant: RuntimeExecutablePermissionGrant) {
  return [...new Set(grant.permissions)].sort()
}

function canonicalReaches(grant: RuntimeExecutablePermissionGrant) {
  return [...grant.reaches].sort(compareCanonical)
}

function canonicalRuntimePacks(grant: RuntimeExecutablePermissionGrant) {
  return grant.reaches
    .filter(
      (
        resource,
      ): resource is Extract<
        RuntimeExecutableResourceGrant,
        { kind: "runtime-pack" }
      > => resource.kind === "runtime-pack",
    )
    .sort(compareCanonical)
}

function runtimeRevisionFingerprint(identity: RuntimeExecutableIdentity) {
  return contentAddress({
    releaseVersion: identity.releaseVersion,
    sourceRevision: identity.sourceRevision,
    platform: identity.platform,
    architecture: identity.architecture,
    compatibilityTier: identity.compatibilityTier,
    bunVersion: identity.bunVersion,
    gatewayContractVersion: identity.gatewayContractVersion,
    pluginRuntimeProtocolVersion: identity.pluginRuntimeProtocolVersion,
    webShellSha256: identity.webShellSha256,
    sha256: identity.sha256,
  })
}

function principalFingerprintBody(
  principal: Omit<RuntimeExecutablePluginCellPrincipal, "principalFingerprint">,
) {
  return principal
}

function assertPrincipalSelfConsistency(
  principal: RuntimeExecutablePluginCellPrincipal,
) {
  const expectedRosterFingerprint = contentAddress(principal.members)
  const { principalFingerprint: _principalFingerprint, ...body } = principal
  const expectedPrincipalFingerprint = contentAddress(
    principalFingerprintBody(body),
  )
  for (let index = 1; index < principal.members.length; index += 1) {
    const previous = memberIdentity(principal.members[index - 1]!)
    const current = memberIdentity(principal.members[index]!)
    if (previous >= current) {
      return Effect.fail(
        new PluginCellPrincipalRefused({
          code: "invalid_member_roster",
          message:
            "Plugin-cell member roster must be canonically ordered and unique.",
        }),
      )
    }
  }
  if (
    principal.memberRosterFingerprint !== expectedRosterFingerprint ||
    principal.principalFingerprint !== expectedPrincipalFingerprint
  ) {
    return Effect.fail(
      new PluginCellPrincipalRefused({
        code: "fingerprint_mismatch",
        message:
          "Plugin-cell principal or member-roster fingerprint does not match its canonical body.",
      }),
    )
  }
  return Effect.succeed(principal)
}

export function runtimeExecutablePluginCellAdmissionMatches(input: {
  readonly principal: RuntimeExecutablePluginCellPrincipal
  readonly authority: RuntimeExecutableAuthorityScope
  readonly grant: RuntimeExecutablePermissionGrant
  readonly parentExecutable: RuntimeExecutableIdentity
  readonly protocol: {
    readonly name: "outer.plugin.runtime"
    readonly version: string
  }
}) {
  return Schema.decodeUnknownEffect(
    RuntimeExecutablePluginCellPrincipalSchema,
    { onExcessProperty: "error" },
  )(input.principal).pipe(
    Effect.mapError(
      (cause) =>
        new PluginCellPrincipalRefused({
          code: "invalid_principal",
          message: "Plugin-cell principal is malformed.",
          cause,
        }),
    ),
    Effect.flatMap(assertPrincipalSelfConsistency),
    Effect.map((principal) => {
      const permissions = canonicalPermissions(input.grant)
      const reaches = canonicalReaches(input.grant)
      const runtimePacks = canonicalRuntimePacks(input.grant)
      return (
        principal.authorityFingerprint === contentAddress(input.authority) &&
        principal.grantFingerprint ===
          contentAddress({
            grantId: input.grant.grantId,
            permissions,
            reaches,
          }) &&
        principal.permissionFingerprint === contentAddress(permissions) &&
        principal.reachFingerprint === contentAddress(reaches) &&
        principal.runtimePackFingerprint === contentAddress(runtimePacks) &&
        principal.protocolFingerprint === contentAddress(input.protocol) &&
        principal.runtimeRevisionFingerprint ===
          runtimeRevisionFingerprint(input.parentExecutable)
      )
    }),
  )
}
