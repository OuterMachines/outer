import { RuntimeExecutableEnvironmentProjectionSchema } from "@outer/process-environment/schemas"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import * as Schema from "effect/Schema"
import { createHash } from "node:crypto"

export const RUNTIME_EXECUTABLE_PROTOCOL_VERSION = "1.0.0" as const
export const RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION =
  "runtime-executable-admission.v1" as const
export const RUNTIME_EXECUTABLE_LAUNCH_PLAN_SCHEMA_VERSION =
  "runtime-executable-launch-plan.v1" as const
const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
export const RuntimeExecutableOutboundEndpointSchema = Schema.Struct({
  address: Schema.String.check(
    Schema.isPattern(/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/),
    Schema.makeFilter((address) =>
      address.split(".").every((part) => Number(part) <= 255)
        ? undefined
        : "An endpoint must have a canonical IPv4 address.",
    ),
  ),
  port: PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(65535)),
})
export type RuntimeExecutableOutboundEndpoint = Schema.Schema.Type<
  typeof RuntimeExecutableOutboundEndpointSchema
>

export const RuntimeExecutablePublicModeSchema = Schema.Literals([
  "api",
  "env",
  "model",
  "inspect",
  "wait",
  "verify",
  "scenario",
  "process",
  "socket",
  "serve",
  "run-gateway",
  "version",
  "install",
  "start",
  "status",
  "stop",
  "kill",
  "logs",
  "provision",
  "release-verify",
  "restore",
])
export type RuntimeExecutablePublicMode = Schema.Schema.Type<
  typeof RuntimeExecutablePublicModeSchema
>

export const RuntimeExecutableInternalModeSchema = Schema.Literals([
  "invocation-runtime",
  "managed-app",
  "local-computer",
  "sandbox-bridge",
  "plugin-host",
])
export type RuntimeExecutableInternalMode = Schema.Schema.Type<
  typeof RuntimeExecutableInternalModeSchema
>

export const RUNTIME_EXECUTABLE_INTERNAL_MODE_PERMISSIONS = {
  "invocation-runtime": "invocation.runtime.execute",
  "managed-app": "managed-app.execute",
  "local-computer": "computer.runtime.execute",
  "sandbox-bridge": "sandbox.bridge.execute",
  "plugin-host": "plugin.host.execute",
} as const satisfies Readonly<Record<RuntimeExecutableInternalMode, string>>

function internalModeArtifactAddress(
  mode: RuntimeExecutableInternalMode,
): `sha256:${string}` {
  return `sha256:${createHash("sha256")
    .update(`outer.runtime-executable.internal-mode.v1:${mode}`)
    .digest("hex")}`
}

export const RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES = {
  "invocation-runtime": internalModeArtifactAddress("invocation-runtime"),
  "managed-app": internalModeArtifactAddress("managed-app"),
  "local-computer": internalModeArtifactAddress("local-computer"),
  "sandbox-bridge": internalModeArtifactAddress("sandbox-bridge"),
  "plugin-host": internalModeArtifactAddress("plugin-host"),
} satisfies Readonly<Record<RuntimeExecutableInternalMode, `sha256:${string}`>>

export function runtimeExecutableInternalModePermission(
  mode: RuntimeExecutableInternalMode,
): (typeof RUNTIME_EXECUTABLE_INTERNAL_MODE_PERMISSIONS)[RuntimeExecutableInternalMode] {
  return RUNTIME_EXECUTABLE_INTERNAL_MODE_PERMISSIONS[mode]
}

export const RuntimeExecutableIdentitySchema = Schema.Struct({
  releaseVersion: NonEmptyStringSchema,
  sourceRevision: NonEmptyStringSchema,
  platform: Schema.Literals(["darwin", "linux", "windows"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: NonEmptyStringSchema,
  bunVersion: NonEmptyStringSchema,
  gatewayContractVersion: NonEmptyStringSchema,
  pluginRuntimeProtocolVersion: NonEmptyStringSchema,
  webShellSha256: Sha256ContentAddressSchema,
  sha256: Sha256ContentAddressSchema,
})
export type RuntimeExecutableIdentity = Schema.Schema.Type<
  typeof RuntimeExecutableIdentitySchema
>

export const RuntimeExecutableAuthorityScopeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("gateway") }),
  Schema.Struct({
    kind: Schema.Literal("owner"),
    ownerPrincipal: OwnerPrincipalRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    ownerPrincipal: OwnerPrincipalRefSchema,
    spaceId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("processor-session"),
    taskId: NonEmptyStringSchema,
    identity: NonEmptyStringSchema,
    ownerPrincipal: OwnerPrincipalRefSchema,
    spaceId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("processor-pool-slot"),
    slotId: NonEmptyStringSchema,
    identity: NonEmptyStringSchema,
    ownerPrincipal: OwnerPrincipalRefSchema,
    spaceId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("attempt"),
    taskId: Schema.optional(NonEmptyStringSchema),
    attemptId: NonEmptyStringSchema,
    ownerPrincipal: Schema.optional(OwnerPrincipalRefSchema),
    spaceId: Schema.optional(NonEmptyStringSchema),
  }),
])
export type RuntimeExecutableAuthorityScope = Schema.Schema.Type<
  typeof RuntimeExecutableAuthorityScopeSchema
>

export const RuntimeExecutableResourceGrantSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("artifact"),
    contentAddress: Sha256ContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("execution-image"),
    imageFingerprint: Sha256ContentAddressSchema,
    memberArtifactFingerprints: Schema.Array(Sha256ContentAddressSchema).check(
      Schema.isMinLength(1),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("runtime-pack"),
    packId: NonEmptyStringSchema,
    version: NonEmptyStringSchema,
    contentAddress: Sha256ContentAddressSchema,
    runtimeRootAddress: Sha256ContentAddressSchema,
    entrypoint: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    spaceSlug: NonEmptyStringSchema,
    access: Schema.Literals(["read", "read-write"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("network"),
    policyId: NonEmptyStringSchema,
  }),
])
export type RuntimeExecutableResourceGrant = Schema.Schema.Type<
  typeof RuntimeExecutableResourceGrantSchema
>

export const RuntimeExecutablePermissionGrantSchema = Schema.Struct({
  grantId: NonEmptyStringSchema,
  permissions: Schema.Array(NonEmptyStringSchema).check(Schema.isMinLength(1)),
  reaches: Schema.Array(RuntimeExecutableResourceGrantSchema).check(
    Schema.isMinLength(1),
  ),
})
export type RuntimeExecutablePermissionGrant = Schema.Schema.Type<
  typeof RuntimeExecutablePermissionGrantSchema
>

export const RuntimeExecutableTransportSchema = Schema.Struct({
  kind: Schema.Literal("inherited-authenticated-pipe"),
  controlDescriptor: NonNegativeIntegerSchema,
  inputDescriptor: NonNegativeIntegerSchema,
  outputDescriptor: NonNegativeIntegerSchema,
  errorDescriptor: NonNegativeIntegerSchema,
  controlDescriptorHeld: Schema.optional(Schema.Literal(true)),
}).check(
  Schema.makeFilter((transport) =>
    transport.controlDescriptor >= 3
      ? undefined
      : "The control descriptor must be fd 3 or above.",
  ),
)
export type RuntimeExecutableTransport = Schema.Schema.Type<
  typeof RuntimeExecutableTransportSchema
>

export const RuntimeExecutableCancellationSchema = Schema.Struct({
  cancellationId: NonEmptyStringSchema,
  deadlineEpochMs: Schema.NullOr(PositiveIntegerSchema),
})
export type RuntimeExecutableCancellation = Schema.Schema.Type<
  typeof RuntimeExecutableCancellationSchema
>

export const RuntimeExecutableHostAuthenticationSchema = Schema.Struct({
  nonce: NonEmptyStringSchema,
  oneTimeToken: NonEmptyStringSchema,
})
export type RuntimeExecutableHostAuthentication = Schema.Schema.Type<
  typeof RuntimeExecutableHostAuthenticationSchema
>

const RuntimeExecutableDescriptorEnvironmentNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]*$/),
)

export const RuntimeExecutableInternalExecutionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("builtin"),
    environment: Schema.Record(
      RuntimeExecutableDescriptorEnvironmentNameSchema,
      Schema.String,
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("module"),
    modulePath: NonEmptyStringSchema,
    moduleContentAddress: Sha256ContentAddressSchema,
    args: Schema.Array(Schema.String),
    environment: Schema.Record(
      RuntimeExecutableDescriptorEnvironmentNameSchema,
      Schema.String,
    ),
  }),
])
export type RuntimeExecutableInternalExecution = Schema.Schema.Type<
  typeof RuntimeExecutableInternalExecutionSchema
>

export const RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_ENVIRONMENT =
  "OUTER_RUNNER_PRELOADED_EXECUTORS"
export const RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_LIMIT = 8

export const RUNTIME_EXECUTABLE_SERVES_ENVIRONMENT = "OUTER_RUNNER_SERVES"
export const RUNTIME_EXECUTABLE_SERVES_PLACE_FILES = "place-files"

export const RuntimeExecutablePreloadedExecutorsSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Union([
      Schema.Struct({
        entryPath: NonEmptyStringSchema,
        providerId: Schema.optional(NonEmptyStringSchema),
        localProcessorId: NonEmptyStringSchema,
      }),
      Schema.Struct({
        entryPath: NonEmptyStringSchema,
        surfaceId: NonEmptyStringSchema,
      }),
    ]),
  ).check(Schema.isMaxLength(RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_LIMIT)),
)
export type RuntimeExecutablePreloadedExecutors = Schema.Schema.Type<
  typeof RuntimeExecutablePreloadedExecutorsSchema
>

export const RuntimeExecutableAdmissionEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION),
  protocolVersion: Schema.Literal(RUNTIME_EXECUTABLE_PROTOCOL_VERSION),
  mode: RuntimeExecutableInternalModeSchema,
  parentExecutable: RuntimeExecutableIdentitySchema,
  artifactContentAddress: Sha256ContentAddressSchema,
  authority: RuntimeExecutableAuthorityScopeSchema,
  grant: RuntimeExecutablePermissionGrantSchema,
  transport: RuntimeExecutableTransportSchema,
  cancellation: RuntimeExecutableCancellationSchema,
  hostAuthentication: RuntimeExecutableHostAuthenticationSchema,
  execution: RuntimeExecutableInternalExecutionSchema,
})
export type RuntimeExecutableAdmissionEnvelope = Schema.Schema.Type<
  typeof RuntimeExecutableAdmissionEnvelopeSchema
>

export const RuntimeExecutableControlDescriptorSchema = Schema.Struct({
  mode: RuntimeExecutableInternalModeSchema,
  controlDescriptor: PositiveIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(3),
  ),
})
export type RuntimeExecutableControlDescriptor = Schema.Schema.Type<
  typeof RuntimeExecutableControlDescriptorSchema
>

export {
  RuntimeExecutableEnvironmentProjectionClassSchema,
  RuntimeExecutableEnvironmentEntrySchema,
  RuntimeExecutableEnvironmentProjectionSchema,
} from "@outer/process-environment/schemas"
export type {
  RuntimeExecutableEnvironmentProjectionClass,
  RuntimeExecutableEnvironmentProjectionData,
  RuntimeExecutableEnvironmentProjection,
} from "@outer/process-environment/schemas"

export const RuntimeExecutableInternalLaunchPlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_EXECUTABLE_LAUNCH_PLAN_SCHEMA_VERSION),
  mode: RuntimeExecutableInternalModeSchema,
  parentExecutable: RuntimeExecutableIdentitySchema,
  artifactContentAddress: Sha256ContentAddressSchema,
  controlDescriptor: PositiveIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(3),
  ),
  command: NonEmptyStringSchema,
  args: Schema.Array(Schema.String),
  cwd: Schema.optional(NonEmptyStringSchema),
  environmentProjection: RuntimeExecutableEnvironmentProjectionSchema,
})
export type RuntimeExecutableInternalLaunchPlan = Schema.Schema.Type<
  typeof RuntimeExecutableInternalLaunchPlanSchema
>

export const RuntimeExecutableInternalLaunchRequestSchema = Schema.Struct({
  plan: RuntimeExecutableInternalLaunchPlanSchema,
  authority: RuntimeExecutableAuthorityScopeSchema,
  grant: RuntimeExecutablePermissionGrantSchema,
  cancellation: RuntimeExecutableCancellationSchema,
  execution: RuntimeExecutableInternalExecutionSchema,
})
export type RuntimeExecutableInternalLaunchRequest = Schema.Schema.Type<
  typeof RuntimeExecutableInternalLaunchRequestSchema
>

export const decodeRuntimeExecutableAdmission = Schema.decodeUnknownEffect(
  RuntimeExecutableAdmissionEnvelopeSchema,
  { onExcessProperty: "error" },
)

export const decodeRuntimeExecutableControlDescriptor =
  Schema.decodeUnknownEffect(RuntimeExecutableControlDescriptorSchema, {
    onExcessProperty: "error",
  })

export const decodeRuntimeExecutableInternalLaunchPlan =
  Schema.decodeUnknownEffect(RuntimeExecutableInternalLaunchPlanSchema, {
    onExcessProperty: "error",
  })

export const decodeRuntimeExecutableInternalLaunchRequest =
  Schema.decodeUnknownEffect(RuntimeExecutableInternalLaunchRequestSchema, {
    onExcessProperty: "error",
  })
