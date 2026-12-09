import {
  type GatewayHostApi,
  type GatewayHostError,
  type GatewayHostExpectedIdentity,
  type GatewayHostPlatformAdapter,
  type GatewayHostRegistration,
  type GatewayHostTarget,
  gatewayHostError,
  makeGatewayHost,
} from "@outer/gate/host"
import { Effect, Schema } from "effect"
import { GATEWAY_HOST_TARGET_SCHEMA_VERSION } from "@outer/gate/contracts/gateway-host-target"
import * as NodeCrypto from "@outer/utils/node-crypto"

const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const DesktopGatewayHostTargetFileSchema = Schema.Struct({
  path: NonEmptyStringSchema,
  bytes: NonNegativeIntegerSchema,
  mode: NonNegativeIntegerSchema,
  sha256: Sha256ContentAddressSchema,
})

const DesktopGatewayHostTargetManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_HOST_TARGET_SCHEMA_VERSION),
  hostKind: Schema.Literal("desktop"),
  target: NonEmptyStringSchema,
  platform: Schema.Literals(["darwin", "linux"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  releaseVersion: NonEmptyStringSchema,
  sourceRevision: NonEmptyStringSchema,
  gatewayContractVersion: NonEmptyStringSchema,
  executableRelativePath: Schema.Literal("bin/outer"),
  executableSha256: Sha256ContentAddressSchema,
  releaseManifestRelativePath: Schema.Literal("manifest/release.json"),
  releaseManifestSha256: Sha256ContentAddressSchema,
  releaseCatalogRelativePath: Schema.Literal("manifest/release-catalog.json"),
  releaseCatalogSha256: Sha256ContentAddressSchema,
  builtInBundleCatalogSha256: Sha256ContentAddressSchema,
  marketplaceCatalogSha256: Schema.NullOr(Sha256ContentAddressSchema),
  marketplaceRosterSha256: Schema.NullOr(Sha256ContentAddressSchema),
  executionCellCatalogSha256: Schema.NullOr(Sha256ContentAddressSchema),
  databaseBaselineSha256: Sha256ContentAddressSchema,
  databaseCatalogFingerprint: Sha256ContentAddressSchema,
  requiredExternalResourceRoots: Schema.Array(NonEmptyStringSchema),
  fileCount: NonNegativeIntegerSchema,
  logicalBytes: NonNegativeIntegerSchema,
  rosterSha256: Sha256ContentAddressSchema,
  files: Schema.Array(DesktopGatewayHostTargetFileSchema),
}).check(
  Schema.makeFilter((target) =>
    (target.marketplaceCatalogSha256 === null) !==
    (target.marketplaceRosterSha256 === null)
      ? "Gateway host marketplace identities must be all-null or all-present."
      : undefined,
  ),
)

export const decodeDesktopGatewayHostTargetManifest = Schema.decodeUnknownSync(
  DesktopGatewayHostTargetManifestSchema,
  { onExcessProperty: "error" },
)

type DesktopGatewayHostDependencies = {
  readonly loadRegistration: () => Effect.Effect<
    GatewayHostRegistration | null,
    GatewayHostError
  >
  readonly activateService: (
    expected: GatewayHostExpectedIdentity,
  ) => Effect.Effect<void, GatewayHostError>
  readonly probeReady: (url: string) => Effect.Effect<boolean>
  readonly now?: () => number
  readonly readinessTimeoutMs?: number
  readonly readinessPollMs?: number
}

function matchesExplicitTarget(
  target: Extract<GatewayHostTarget, { readonly kind: "explicit" }>,
  registration: GatewayHostRegistration,
) {
  return new URL(target.url).toString() === new URL(registration.url).toString()
}

function makeDesktopGatewayHostPlatformAdapter(
  dependencies: DesktopGatewayHostDependencies,
): GatewayHostPlatformAdapter {
  const now = dependencies.now ?? Date.now
  const readinessTimeoutMs = dependencies.readinessTimeoutMs ?? 45_000
  const readinessPollMs = dependencies.readinessPollMs ?? 100

  const resolve = (target: GatewayHostTarget) =>
    dependencies.loadRegistration().pipe(
      Effect.map((registration) => {
        if (
          target.kind === "automatic-local" &&
          registration?.readiness === "terminated"
        )
          return null
        if (!registration || target.kind === "automatic-local") {
          return registration
        }
        return matchesExplicitTarget(target, registration) ? registration : null
      }),
    )

  return {
    resolve,
    activateAutomatic: (expected) =>
      dependencies.activateService(expected).pipe(
        Effect.andThen(dependencies.loadRegistration()),
        Effect.flatMap((registration) =>
          registration
            ? Effect.succeed(registration)
            : Effect.fail(
                gatewayHostError(
                  "automatic_activation_failed",
                  "The Desktop platform service did not publish a Gateway registration.",
                ),
              ),
        ),
      ),
    awaitReady: (registration) =>
      Effect.gen(function* () {
        const deadline = now() + readinessTimeoutMs
        let candidate = registration
        while (now() < deadline) {
          const current = yield* dependencies.loadRegistration()
          if (current) candidate = current
          if (
            candidate.instanceId === registration.instanceId &&
            candidate.readiness === "ready" &&
            (yield* dependencies.probeReady(candidate.url))
          ) {
            return candidate
          }
          yield* Effect.sleep(`${readinessPollMs} millis`)
        }
        return yield* Effect.fail(
          gatewayHostError(
            "gateway_not_ready",
            "The Desktop Gateway service did not become ready before its bounded deadline.",
            { instanceId: registration.instanceId },
          ),
        )
      }),
  }
}

export function makeDesktopGatewayHost(
  dependencies: DesktopGatewayHostDependencies,
): Effect.Effect<GatewayHostApi> {
  return makeGatewayHost({
    adapter: makeDesktopGatewayHostPlatformAdapter(dependencies),
  }).pipe(Effect.provide(NodeCrypto.layer))
}

export const stopDesktopGatewayForUpdate = (input: {
  readonly registration: GatewayHostRegistration | null | undefined
  readonly expected: GatewayHostExpectedIdentity
  readonly stop: Effect.Effect<void, Error>
}) =>
  Effect.gen(function* () {
    const registration = input.registration
    if (!registration || registration.readiness === "terminated") return false
    if (
      registration.lifetime.relationship !== "owned" ||
      registration.identity.releaseVersion !== input.expected.releaseVersion ||
      registration.identity.executableSha256 !==
        input.expected.executableSha256 ||
      registration.identity.gatewayContractVersion !==
        input.expected.gatewayContractVersion
    ) {
      return yield* Effect.fail(
        new Error(
          "The running local Gateway does not belong to this Desktop release. Stop or update it through its owning launcher before installing the Desktop update.",
        ),
      )
    }
    yield* input.stop
    return true
  })
