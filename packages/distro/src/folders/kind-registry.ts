import { anySpaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import {
  ActiveGatewayPluginRuntimeSourcesRevisionService,
  pluginRuntimeSourceRevisionFromRuntimeInventoryRevision,
} from "#outer/plugins/source-revision"
import { personRef } from "@outer/gate/contracts/context-identity"
import { createHash } from "node:crypto"
import path from "node:path"
import {
  type GatewayPlugin,
  SpaceProjectionService,
  UsersAuthService,
} from "@outer/gate"
import {
  GatewayContentAddressSchema,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SpaceProviderRuntimeBindingsResult } from "@outer/gate/contracts/spaces"
import {
  FOLDER_KIND_METADATA_SCHEMA_VERSION,
  type FolderKindAvailability,
  FolderKindAvailabilitySchema,
  type FolderKindId,
  FolderKindIdSchema,
  FolderKindMetadataSchema,
  FolderKindProviderCapabilitySchema,
  FolderProviderProtocolVersionSchema,
} from "@outer/gate/contracts/folder-kind-provider"
import {
  MANAGED_FILE_TREE_SCHEMA_VERSION,
  ManagedFileTreeFolderDescriptorSchema,
  SpaceFolderError,
  type SpaceFolderRegistrationInput,
  SpaceFolderRegistrationInputSchema,
} from "@outer/gate/contracts/space-folders"
import {
  FOLDER_KIND_PROVIDER_PROTOCOL_VERSION,
  FolderKindProviderFailureSchema,
  type ValidateFolderDescriptorResponseSchema,
} from "@outer/services/folder-kind"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import {
  includedProductPlugins,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import { sourcesFromGatewayPlugin } from "#outer/plugins/gateway-plugin-sources"
import { listActiveGatewayPluginRuntimeSources } from "#outer/plugins/plugin-sources"
import {
  type GatewayPluginArtifactRuntimeSource,
  providerCapabilities,
  recordField,
} from "#outer/plugins/runtime-source-schema"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  builtinFolderKindById,
  builtinFolderKindForPlugin,
  callBuiltinFolderKindProvider,
  callBuiltinPureOperation,
  decodeFolderKindResponse,
  type FolderKindOperationName,
  type FolderKindOperationRequest,
  type FolderKindOperationResponse,
} from "#outer/folders/providers/builtin"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { canonicalJson } from "@outer/utils/canonical-json"

function loadArtifactServiceProxyModule() {
  return import("#outer/runtime/services/plugin-runtime/artifact-service-proxies")
}

const NATIVE_MANAGED_FILE_TREE_KIND_ID = Schema.decodeUnknownSync(
  FolderKindIdSchema,
)("outer.native.managed-file-tree")

const MANAGED_FILE_TREE_DESCRIPTOR_SCHEMA_VERSION =
  "managed-file-tree-descriptor.v1" as const

const NATIVE_PROVIDER_FINGERPRINT = Schema.decodeUnknownSync(
  FolderKindMetadataSchema.fields.providerArtifactFingerprint,
)(`sha256:${"0".repeat(64)}`)

export const NativeManagedFileTreeKindMetadata = Schema.decodeUnknownSync(
  FolderKindMetadataSchema,
)({
  schemaVersion: FOLDER_KIND_METADATA_SCHEMA_VERSION,
  kindId: NATIVE_MANAGED_FILE_TREE_KIND_ID,
  family: "materializable_file_tree",
  displayName: "Managed folder",
  description:
    "Outer-native recoverable file tree with per-settlement versioning.",
  icon: "folder",
  descriptorSchemaVersion: MANAGED_FILE_TREE_DESCRIPTOR_SCHEMA_VERSION,
  readableDescriptorSchemaVersions: [
    MANAGED_FILE_TREE_DESCRIPTOR_SCHEMA_VERSION,
  ],
  credentialPolicy: "forbidden",
  defaultAccess: "read_write",
  writerPolicy: "serial",
  registrationFields: [],

  supportsLiveDiff: true,
  supportsFetch: false,

  workspaceObservation: { folderStatePathPrefixes: [] },
  requiredRuntimePacks: [],
  ownerFolder: { precedence: 0 },
  providerId: "outer.native.managed-file-tree",
  providerProtocolVersion: FOLDER_KIND_PROVIDER_PROTOCOL_VERSION,
  providerArtifactFingerprint: NATIVE_PROVIDER_FINGERPRINT,
  providerRefFormatVersion: MANAGED_FILE_TREE_SCHEMA_VERSION,
  readableProviderRefFormatVersions: [MANAGED_FILE_TREE_SCHEMA_VERSION],
  trustRequirement: "product_signed_first_party",
})

const FolderKindRegistrySourceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("native") }),
  Schema.Struct({
    kind: Schema.Literal("builtin"),
    pluginId: Schema.String,
    providerId: Schema.String,
    descriptorSchemaVersion:
      FolderKindMetadataSchema.fields.descriptorSchemaVersion,
    providerRefFormatVersion:
      FolderKindMetadataSchema.fields.providerRefFormatVersion,
    artifactFingerprint:
      FolderKindMetadataSchema.fields.providerArtifactFingerprint,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin"),
    pluginId: Schema.String,
    providerId: Schema.String,
    artifactRoot: Schema.String,
    entrypoint: Schema.String,
    module: Schema.String,
    exportName: Schema.String,
    serviceId: Schema.String,
    protocolId: Schema.String,
    descriptorSchemaVersion:
      FolderKindMetadataSchema.fields.descriptorSchemaVersion,
    providerRefFormatVersion:
      FolderKindMetadataSchema.fields.providerRefFormatVersion,
    artifactFingerprint:
      FolderKindMetadataSchema.fields.providerArtifactFingerprint,
  }),
]).annotate({ identifier: "FolderKindRegistrySource" })

export const FolderKindRegistryEntrySchema = Schema.Struct({
  metadata: FolderKindMetadataSchema,
  availability: FolderKindAvailabilitySchema,
  runtimePackRequirements: Schema.Array(
    Schema.Struct({
      packId: Schema.NonEmptyString,
      versionRange: Schema.NonEmptyString,
      entrypoint: Schema.NonEmptyString,
    }),
  ),
  runtimePackRequirementsFingerprint: GatewayContentAddressSchema,
  source: FolderKindRegistrySourceSchema,
}).annotate({ identifier: "FolderKindRegistryEntry" })
export type FolderKindRegistryEntry = Schema.Schema.Type<
  typeof FolderKindRegistryEntrySchema
>

export type {
  FolderKindOperationName,
  FolderKindOperationRequest,
  FolderKindOperationResponse,
}

export type FolderKindProviderCall<
  Op extends FolderKindOperationName = FolderKindOperationName,
> = {
  readonly kindId: FolderKindId
  readonly spaceId: string
  readonly sourceScope?: "active_user" | "product"
  readonly operation: Op
  readonly payload: FolderKindOperationRequest<Op>
}

const FOLDER_PROVIDER_MOUNT_KEYS_BY_OPERATION = {
  validateDescriptor: [],
  prepareRegistration: ["custody", "staging", "folder"],
  finalizeRegistration: ["custody"],
  populateBase: ["custody", "target"],
  refreshBase: ["custody", "source", "target"],
  prepareIntegration: ["custody"],
  finalizeSettlement: ["custody"],
  recoverSettlement: ["custody"],
  computeLiveDiff: ["custody"],

  serveFetch: ["custody", "request", "response"],

  releaseStaging: ["staging"],
  inspectFolder: ["folder"],
  captureFolder: ["custody", "folder"],
  publishFolder: ["custody", "folder"],
  mergeOnto: ["custody", "folder"],
  readChangeSet: ["custody", "copy"],
  listChangedPaths: ["custody"],
  readFolderEdits: ["custody", "folder"],
  exportVersion: ["custody", "output"],
  importVersion: ["custody", "bundle"],
  readView: ["custody", "folder", "sealed"],
  editCopy: ["custody", "folder", "sealed", "staging", "target"],
  resumeEditCopy: ["custody", "staging", "target"],
  widenEditCopy: ["custody", "copy", "heldAside"],
  releaseEditCopy: ["custody", "folder", "target"],
  rebaseEditCopy: ["custody", "copy"],
  pullLineChanges: ["custody", "folder", "copy", "fork", "tip"],
  fetchIntoCopy: ["custody", "folder", "copy"],
  releaseReadViews: ["custody"],
  readEditCopyNotes: ["custody", "copy"],
  seal: ["custody", "folder", "copy"],
  commitFiles: ["custody", "changes"],
  checkMergeOptions: [],
  layOutCopyChanges: ["custody", "copy", "before", "after"],
  resetEditCopy: ["custody", "copy"],
  readLineVersion: ["custody", "folder"],
  deleteLine: ["custody", "folder"],
} as const satisfies Readonly<
  Record<FolderKindProviderCall["operation"], ReadonlyArray<string>>
>

const FOLDER_PROVIDER_RUNTIME_PACK_OPERATIONS = [
  "execute",
  "openSession",
  "writeSession",
  "pollSession",
  "closeSession",
] as const

const FOLDER_PROVIDER_DIRECT_NETWORK_OPERATIONS = new Set([
  "prepareRegistration",
])

function folderProviderExecutionBoundary(
  input: FolderKindProviderCall,
  options: { readonly permitsRuntimePackExecution?: boolean } = {},
) {
  const payload = recordField(input.payload) ?? {}
  const settlementInput = recordField(payload.settlementInput)
  const mounts = FOLDER_PROVIDER_MOUNT_KEYS_BY_OPERATION[input.operation].map(
    (key) => payload[key],
  )
  if (input.operation === "computeLiveDiff" && settlementInput !== null)
    mounts.push(settlementInput.workspace)
  const grants = mounts.flatMap((mount) => {
    const grant = recordField(mount)
    if (grant === null) return []
    const grantId = grant.grantId
    const mountPath = grant.mountPath
    const access = grant.access
    return typeof grantId === "string" &&
      grantId.trim() === grantId &&
      typeof mountPath === "string" &&
      mountPath.trim() === mountPath &&
      path.isAbsolute(mountPath) &&
      (access === "read_only" || access === "read_write")
      ? [{ grantId, mountPath, access }]
      : []
  })
  if (grants.length === 0) return "declared" as const
  const sortedGrants = [...grants].sort((left, right) =>
    left.grantId.localeCompare(right.grantId),
  )
  const allowedReadPaths = [
    ...new Set(sortedGrants.map((grant) => grant.mountPath)),
  ]
  const allowedWritePaths = [
    ...new Set(
      sortedGrants
        .filter((grant) => grant.access === "read_write")
        .map((grant) => grant.mountPath),
    ),
  ]
  return {
    kind: "granted_host_calls" as const,
    grantRef: `folder-provider-mounts:${createHash("sha256").update(JSON.stringify(sortedGrants)).digest("hex")}`,
    allowedHostCalls: options.permitsRuntimePackExecution
      ? FOLDER_PROVIDER_RUNTIME_PACK_OPERATIONS.map((operation) => ({
          capability: "host.runtime-pack",
          operation,
        }))
      : [],
    ...(FOLDER_PROVIDER_DIRECT_NETWORK_OPERATIONS.has(input.operation)
      ? { directNetwork: "allow" as const }
      : {}),
    allowedReadPaths,
    allowedWritePaths,
  }
}

export const ResolvedSpaceFolderRegistrationInputSchema = Schema.Struct({
  ...SpaceFolderRegistrationInputSchema.fields,
  providerProtocolVersion:
    FolderKindMetadataSchema.fields.providerProtocolVersion,
  providerArtifactFingerprint:
    FolderKindMetadataSchema.fields.providerArtifactFingerprint,
  providerRefFormatVersion:
    FolderKindMetadataSchema.fields.providerRefFormatVersion,
  writerPolicy: FolderKindMetadataSchema.fields.writerPolicy,
}).annotate({ identifier: "ResolvedSpaceFolderRegistrationInput" })

type PluginRegistryEntry = FolderKindRegistryEntry & {
  readonly source: Extract<
    Schema.Schema.Type<typeof FolderKindRegistrySourceSchema>,
    { readonly kind: "plugin" | "builtin" }
  >
  readonly runtimeSource: GatewayPluginArtifactRuntimeSource
}

const RegistryApiMarkerSchema = Schema.Struct({
  serviceId: Schema.Literal("@outer/distro/FolderKindRegistry"),
})
type RegistryApiMarker = Schema.Schema.Type<typeof RegistryApiMarkerSchema>

export type FolderKindRegistryApi = RegistryApiMarker & {
  readonly list: () => Effect.Effect<
    ReadonlyArray<FolderKindRegistryEntry>,
    SpaceFolderError
  >
  readonly resolve: (
    kindId: FolderKindId,
  ) => Effect.Effect<FolderKindRegistryEntry, SpaceFolderError>
  readonly validateRegistration: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRegistrationInput,
  ) => Effect.Effect<
    Schema.Schema.Type<typeof ValidateFolderDescriptorResponseSchema>,
    SpaceFolderError
  >
  readonly call: <Op extends FolderKindOperationName>(
    input: FolderKindProviderCall<Op>,
  ) => Effect.Effect<FolderKindOperationResponse<Op>, SpaceFolderError>
}

export class FolderKindRegistry extends EffectContext.Service<
  FolderKindRegistry,
  FolderKindRegistryApi
>()("@outer/distro/FolderKindRegistry") {}

function error(
  code:
    | "kind_unavailable"
    | "kind_identifier_collision"
    | "descriptor_invalid"
    | "provider_protocol_incompatible"
    | "provider_unavailable",
  message: string,
  cause?: unknown,
) {
  return new SpaceFolderError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

/**
 * The failure `FolderKindRegistry.call` reports when a resolved, available
 * provider does not complete an operation: transport, selected-computer, tool,
 * typed provider, or receipt failures all surface as `provider_unavailable`
 * with the underlying failure attached as `cause`. `kind_unavailable` is
 * reserved for a missing or unavailable plugin. The acceptance harness wraps
 * its in-process providers with the same function so test doubles carry the
 * production shape.
 */
const decodeProviderFailureOption = Schema.decodeUnknownOption(
  FolderKindProviderFailureSchema,
  { onExcessProperty: "ignore" },
)

function providerFailureReason(cause: unknown) {
  let candidate: unknown = cause
  for (let depth = 0; depth < 6; depth += 1) {
    const failure = decodeProviderFailureOption(candidate)
    if (Option.isSome(failure) && failure.value.message.trim())
      return failure.value.message.trim()
    if (Predicate.hasProperty(candidate, "value")) candidate = candidate.value
    else if (Predicate.hasProperty(candidate, "cause"))
      candidate = candidate.cause
    else return null
  }
  return null
}

function providerCallReason(cause: unknown) {
  return (
    providerFailureReason(cause) ??
    (Predicate.isError(cause) && cause.message.trim()
      ? cause.message.trim()
      : null)
  )
}

function folderKindProviderCallFailure(input: {
  readonly operation: string
  readonly kindId: string
  readonly cause: unknown
}) {
  return input.cause instanceof SpaceFolderError
    ? input.cause
    : error(
        "provider_unavailable",
        providerCallReason(input.cause) ??
          `Folder provider call ${input.operation} failed for ${input.kindId}.`,
        input.cause,
      )
}

export function providerCouldNotRun(failure: SpaceFolderError) {
  let candidate: unknown = failure
  for (let depth = 0; depth < 4; depth += 1) {
    if (Predicate.hasProperty(candidate, "retryable"))
      return candidate.retryable === true
    if (!Predicate.hasProperty(candidate, "cause")) return false
    candidate = candidate.cause
  }
  return false
}

function runtimePackRequirementsFingerprint(
  runtimePacks: ReadonlyArray<{
    readonly packId: string
    readonly versionRange: string
    readonly entrypoint: string
  }>,
) {
  return Schema.decodeUnknownSync(GatewayContentAddressSchema)(
    `sha256:${createHash("sha256")
      .update(
        JSON.stringify(
          runtimePacks
            .map(({ packId, versionRange, entrypoint }) => ({
              packId,
              versionRange,
              entrypoint,
            }))
            .sort((left, right) => left.packId.localeCompare(right.packId)),
        ),
      )
      .digest("hex")}`,
  )
}

function requiredRuntimePackJoin(input: {
  readonly requiredPackIds: ReadonlyArray<string>
  readonly declaredRequirements: ReadonlyArray<{
    readonly packId: string
    readonly versionRange: string
    readonly entrypoint: string
  }>
}) {
  const byId = new Map(
    input.declaredRequirements.map((requirement) => [
      requirement.packId,
      requirement,
    ]),
  )
  const missing = [...input.requiredPackIds]
    .sort((left, right) => left.localeCompare(right))
    .filter((packId) => !byId.has(packId))
  return {
    missing,
    requirements: [...input.requiredPackIds]
      .sort((left, right) => left.localeCompare(right))
      .flatMap((packId) => {
        const requirement = byId.get(packId)
        return requirement ? [requirement] : []
      }),
  }
}

const entriesOfSource = new WeakMap<
  GatewayPluginArtifactRuntimeSource,
  ReadonlyArray<PluginRegistryEntry>
>()

function pluginEntriesFromSources(
  sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>,
) {
  return Effect.forEach(sources, (source) => {
    const known = entriesOfSource.get(source)
    return known === undefined
      ? pluginEntriesOfSource(source).pipe(
          Effect.tap((entries) =>
            Effect.sync(() => entriesOfSource.set(source, entries)),
          ),
        )
      : Effect.succeed(known)
  }).pipe(Effect.map((groups) => groups.flat()))
}

function builtinEntryOfSource(
  source: GatewayPluginArtifactRuntimeSource,
): PluginRegistryEntry | null {
  if (source.trustClass !== "product") return null
  const spec = builtinFolderKindForPlugin(source.pluginId)
  if (spec === null) return null
  const runtimePackJoin = requiredRuntimePackJoin({
    requiredPackIds: spec.metadata.requiredRuntimePacks,
    declaredRequirements: source.runtimePacks ?? [],
  })
  const availability: FolderKindAvailability =
    runtimePackJoin.missing.length > 0
      ? {
          kind: "provider_unhealthy",
          message: `Required runtime packs are undeclared by plugin ${source.pluginId}: ${runtimePackJoin.missing.join(", ")}.`,
        }
      : { kind: "available" }
  const artifactFingerprint = /^[a-f0-9]{64}$/u.test(
    source.artifactFingerprint ?? "",
  )
    ? Schema.decodeUnknownSync(
        FolderKindMetadataSchema.fields.providerArtifactFingerprint,
      )(`sha256:${source.artifactFingerprint}`)
    : spec.metadata.providerArtifactFingerprint
  return {
    metadata: Schema.decodeUnknownSync(FolderKindMetadataSchema)({
      ...spec.metadata,
      providerArtifactFingerprint: artifactFingerprint,
    }),
    availability,
    runtimePackRequirements: runtimePackJoin.requirements,
    runtimePackRequirementsFingerprint: runtimePackRequirementsFingerprint(
      runtimePackJoin.requirements,
    ),
    source: {
      kind: "builtin",
      pluginId: source.pluginId,
      providerId: spec.metadata.providerId,
      descriptorSchemaVersion: spec.metadata.descriptorSchemaVersion,
      providerRefFormatVersion: spec.metadata.providerRefFormatVersion,
      artifactFingerprint,
    },
    runtimeSource: source,
  }
}

function pluginEntriesOfSource(source: GatewayPluginArtifactRuntimeSource) {
  return Effect.suspend(() => {
    const capabilities = providerCapabilities(
      source.providers,
      "folder_kind_provider",
    )
    if (capabilities.length === 0) {
      const builtin = builtinEntryOfSource(source)
      return Effect.succeed(builtin === null ? [] : [builtin])
    }
    if (capabilities.length > 0 && source.trustClass !== "product") {
      return Effect.fail(
        error(
          "kind_unavailable",
          `Plugin ${source.pluginId} is not product-trusted and cannot contribute Folder kinds.`,
        ),
      )
    }
    if (
      capabilities.length > 0 &&
      !/^[a-f0-9]{64}$/u.test(source.artifactFingerprint ?? "")
    ) {
      return Effect.fail(
        error(
          "provider_protocol_incompatible",
          `Plugin ${source.pluginId} Folder kind providers require an exact prepared artifact fingerprint.`,
        ),
      )
    }
    return Effect.forEach(capabilities, (raw) =>
      Schema.decodeUnknownEffect(FolderKindProviderCapabilitySchema, {
        onExcessProperty: "error",
      })({
        type: raw.type,
        providerId: raw.providerId,
        serviceId: raw.serviceId,
        protocol: raw.protocol,
        lifecycleScope: raw.lifecycleScope,
        metadata: raw.metadata,
      }).pipe(
        Effect.flatMap((capability) => {
          const wrapperCandidates = source.providers.filter((provider) => {
            const providerId = provider.providerId ?? provider.id
            return providerId === capability.providerId
          })
          if (wrapperCandidates.length !== 1) {
            return Effect.fail(
              error(
                "provider_protocol_incompatible",
                `Plugin ${source.pluginId} Folder kind ${capability.metadata.kindId} must join to exactly one runtime provider wrapper.`,
              ),
            )
          }
          const wrapper = wrapperCandidates[0]!
          const wrapperProtocol = recordField(wrapper.protocol)
          const module =
            typeof wrapper.module === "string" && wrapper.module.trim()
              ? wrapper.module.trim()
              : null
          const exportName =
            typeof wrapper.exportName === "string" && wrapper.exportName.trim()
              ? wrapper.exportName.trim()
              : null
          if (!module || !exportName) {
            return Effect.fail(
              error(
                "provider_protocol_incompatible",
                `Plugin ${source.pluginId} Folder kind ${capability.metadata.kindId} has no prepared runtime module/export binding.`,
              ),
            )
          }
          if (
            capability.serviceId !== capability.providerId ||
            capability.metadata.providerId !== capability.providerId
          ) {
            return Effect.fail(
              error(
                "provider_protocol_incompatible",
                `Plugin ${source.pluginId} Folder kind ${capability.metadata.kindId} has mismatched provider identities.`,
              ),
            )
          }
          if (
            wrapperProtocol?.id !== capability.protocol.id ||
            wrapperProtocol.version !== capability.protocol.version ||
            wrapperProtocol.range !== capability.protocol.range ||
            capability.metadata.providerProtocolVersion !==
              capability.protocol.version
          ) {
            return Effect.fail(
              error(
                "provider_protocol_incompatible",
                `Plugin ${source.pluginId} Folder kind ${capability.metadata.kindId} has mismatched protocol identities.`,
              ),
            )
          }
          const runtimePackJoin = requiredRuntimePackJoin({
            requiredPackIds: capability.metadata.requiredRuntimePacks,
            declaredRequirements: source.runtimePacks ?? [],
          })
          const protocolCompatible =
            capability.protocol.version ===
            FOLDER_KIND_PROVIDER_PROTOCOL_VERSION
          const availability: FolderKindAvailability = !protocolCompatible
            ? {
                kind: "protocol_incompatible",
                requiredVersion: Schema.decodeUnknownSync(
                  FolderProviderProtocolVersionSchema,
                )(FOLDER_KIND_PROVIDER_PROTOCOL_VERSION),
                installedVersion: capability.protocol.version,
              }
            : runtimePackJoin.missing.length > 0
              ? {
                  kind: "provider_unhealthy",
                  message: `Required runtime packs are undeclared by plugin ${source.pluginId}: ${runtimePackJoin.missing.join(", ")}.`,
                }
              : { kind: "available" }
          const artifactFingerprint = Schema.decodeUnknownSync(
            FolderKindMetadataSchema.fields.providerArtifactFingerprint,
          )(`sha256:${source.artifactFingerprint}`)
          return Effect.succeed({
            metadata: Schema.decodeUnknownSync(FolderKindMetadataSchema)({
              ...capability.metadata,
              providerArtifactFingerprint: artifactFingerprint,
            }),
            availability,
            runtimePackRequirements: runtimePackJoin.requirements,
            runtimePackRequirementsFingerprint:
              runtimePackRequirementsFingerprint(runtimePackJoin.requirements),
            source: {
              kind: "plugin",
              pluginId: source.pluginId,
              providerId: capability.providerId,
              artifactRoot: source.artifactRoot,
              entrypoint: source.entrypoint,
              module,
              exportName,
              serviceId: capability.serviceId,
              protocolId: capability.protocol.id,
              descriptorSchemaVersion:
                capability.metadata.descriptorSchemaVersion,
              providerRefFormatVersion:
                capability.metadata.providerRefFormatVersion,
              artifactFingerprint,
            },
            runtimeSource: source,
          } satisfies PluginRegistryEntry)
        }),
        Effect.mapError((cause) =>
          error(
            "provider_protocol_incompatible",
            `Plugin ${source.pluginId} declares an invalid Folder kind provider.`,
            cause,
          ),
        ),
      ),
    )
  })
}

function pluginEntries(
  listSources: typeof listActiveGatewayPluginRuntimeSources,
) {
  return Effect.sync(() => {
    if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
      process.stderr.write("[folder-kind-registry] pluginEntries:start\n")
    }
  }).pipe(
    Effect.andThen(listSources()),
    Effect.flatMap(pluginEntriesFromSources),
    Effect.mapError((cause) =>
      cause instanceof SpaceFolderError
        ? cause
        : error(
            "kind_unavailable",
            "Installed Folder kind providers could not be enumerated.",
            cause,
          ),
    ),
  )
}

function productPluginEntries(plugins: ReadonlyArray<GatewayPlugin>) {
  return Effect.gen(function* () {
    const debug = (phase: string) => {
      if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
        process.stderr.write(
          `[folder-kind-registry] productPluginEntries:${phase}\n`,
        )
      }
    }
    debug("plan-start")
    debug("plan-finish")
    const sources: GatewayPluginArtifactRuntimeSource[] = []
    for (const module of plugins) {
      debug(`source-start:${module.pluginId}`)
      sources.push(...sourcesFromGatewayPlugin(module))
      debug(`source-finish:${module.pluginId}`)
    }
    debug(`sources:${sources.length}`)
    const entries = yield* pluginEntriesFromSources(sources)
    debug(`entries:${entries.length}`)
    return entries
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SpaceFolderError
        ? cause
        : error(
            "kind_unavailable",
            "Product Folder kind providers could not be enumerated.",
            cause,
          ),
    ),
  )
}

function assertNoKindCollisions(
  entries: ReadonlyArray<FolderKindRegistryEntry>,
) {
  const seen = new Map<string, FolderKindRegistryEntry>()
  for (const entry of entries) {
    const previous = seen.get(entry.metadata.kindId)
    if (
      previous &&
      previous.metadata.providerId !== entry.metadata.providerId
    ) {
      return Effect.fail(
        error(
          "kind_identifier_collision",
          `Folder kind ${entry.metadata.kindId} is claimed by both ${previous.metadata.providerId} and ${entry.metadata.providerId}.`,
        ),
      )
    }
    seen.set(entry.metadata.kindId, entry)
  }
  return Effect.succeed([...seen.values()])
}

const keptProviderSpaceSlugs = tableReadFamily<string>(256)

function resolveProviderSpaceSlug(actor: OwnerPrincipalRef, spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const lookup = providerSpaceSlug(actor, spaceId)
    return Option.isNone(database)
      ? yield* lookup
      : yield* keptProviderSpaceSlugs(database.value).read(
          `${canonicalJson(actor)}\u0000${spaceId}`,
          "",
          lookup,
        )
  })
}

function providerSpaceSlug(actor: OwnerPrincipalRef, spaceId: string) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const space =
      (yield* spaces
        .getUserSpaceById(actor, spaceId)
        .pipe(
          Effect.catchTag("SpaceOwnerOperationError", () =>
            Effect.succeed(null),
          ),
        )) ??
      (actor.kind === "context_identity"
        ? (yield* spaces.listJoinedSpaces(actor)).find(
            (joined) => joined.id === spaceId,
          )
        : undefined)
    if (!space) {
      return yield* Effect.fail(
        error(
          "kind_unavailable",
          `Folder provider Space ${spaceId} is unavailable to its owner.`,
        ),
      )
    }
    return space.slug
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SpaceFolderError
        ? cause
        : error(
            "kind_unavailable",
            `Folder provider Space ${spaceId} could not be resolved.`,
            cause,
          ),
    ),
  )
}

function folderProviderRuntimeScope(input: {
  readonly sourceScope?: "active_user" | "product"
  readonly spaceId: string
}) {
  return input.sourceScope === "product"
    ? {
        requiresLocalSpace: false as const,
        loadsSpaceRuntimeConfig: false as const,
      }
    : {
        requiresLocalSpace: true as const,
        loadsSpaceRuntimeConfig: true as const,
      }
}

function providerSettingsInSpace(input: {
  readonly bindings: SpaceProviderRuntimeBindingsResult
  readonly spaceSlug: string
  readonly providerId: string
}) {
  const binding = input.bindings.providers
    .find(({ providerId }) => providerId === input.providerId)
    ?.spaces.find(({ spaceSlug }) => spaceSlug === input.spaceSlug)
  return binding?.settings ?? undefined
}

const providerRuntimeConfigs = new Map<
  string,
  {
    readonly revision: string
    readonly settings: ReturnType<typeof providerSettingsInSpace>
  }
>()

function providerRuntimeConfig(input: {
  readonly actor: OwnerPrincipalRef
  readonly personId: string
  readonly spaceSlug: string
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    const projection = yield* Effect.serviceOption(SpaceProjectionService)
    if (Option.isNone(projection)) return undefined
    const sources = yield* Effect.serviceOption(
      ActiveGatewayPluginRuntimeSourcesRevisionService,
    )
    const revision = Option.isNone(sources)
      ? null
      : JSON.stringify([
          anySpaceProjectionRevision(),
          pluginRuntimeSourceRevisionFromRuntimeInventoryRevision(
            yield* sources.value.current,
          ),
        ])
    const key = `${input.personId}\u0000${input.spaceSlug}\u0000${input.providerId}`
    const kept = providerRuntimeConfigs.get(key)
    if (revision !== null && kept?.revision === revision) return kept.settings
    const settings = providerSettingsInSpace({
      bindings: yield* projection.value.providerRuntimeBindings(
        { actingPrincipal: personRef(input.personId) },
        { providerIds: [input.providerId] },
      ),
      spaceSlug: input.spaceSlug,
      providerId: input.providerId,
    })
    if (revision !== null)
      providerRuntimeConfigs.set(key, { revision, settings })
    return settings
  })
}

function nativeFolderKindEntries(): ReadonlyArray<FolderKindRegistryEntry> {
  return [
    {
      metadata: NativeManagedFileTreeKindMetadata,
      availability: { kind: "available" },
      runtimePackRequirements: [],
      runtimePackRequirementsFingerprint: runtimePackRequirementsFingerprint(
        [],
      ),
      source: { kind: "native" },
    },
  ]
}

function resolveFolderKindEntry(
  entries: ReadonlyArray<FolderKindRegistryEntry>,
  kindId: FolderKindId,
) {
  const entry = entries.find(
    (candidate) => candidate.metadata.kindId === kindId,
  )
  if (!entry) {
    return Effect.fail(
      error("kind_unavailable", `Folder kind ${kindId} is not installed.`),
    )
  }
  return entry.availability.kind === "available"
    ? Effect.succeed(entry)
    : Effect.fail(
        error(
          "kind_unavailable",
          `Folder kind ${kindId} is not currently available (${entry.availability.kind}).`,
        ),
      )
}

export function resolvePreparedFolderKind(input: {
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly kindId: FolderKindId
}) {
  const native = nativeFolderKindEntries()
  if (native.some((entry) => entry.metadata.kindId === input.kindId))
    return resolveFolderKindEntry(native, input.kindId)
  return pluginEntriesFromSources(input.sources).pipe(
    Effect.flatMap((installed) =>
      assertNoKindCollisions([...native, ...installed]),
    ),
    Effect.flatMap((entries) => resolveFolderKindEntry(entries, input.kindId)),
  )
}

function makeFolderKindRegistryEffect(
  listSources: typeof listActiveGatewayPluginRuntimeSources,
) {
  return Effect.gen(function* () {
    const executionContext = yield* Effect.context<
      | UsersAuthService
      | Effect.Services<ReturnType<typeof pluginEntries>>
      | Effect.Services<ReturnType<typeof resolveProviderSpaceSlug>>
      | Effect.Services<
          ReturnType<
            typeof import("#outer/runtime/services/plugin-runtime/artifact-service-proxies").callArtifactProtocolProvider
          >
        >
    >()
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const productPluginsNow = () =>
      Option.map(distribution, includedProductPlugins)
    const nativeEntries = nativeFolderKindEntries()
    const list: FolderKindRegistryApi["list"] = () =>
      pluginEntries(listSources).pipe(
        Effect.flatMap((installed) =>
          assertNoKindCollisions([...nativeEntries, ...installed]),
        ),
        Effect.provide(executionContext),
      )
    const resolve: FolderKindRegistryApi["resolve"] = (kindId) => {
      const native = nativeEntries.find(
        (entry) => entry.metadata.kindId === kindId,
      )
      return native
        ? Effect.succeed(native)
        : list().pipe(
            Effect.flatMap((entries) =>
              resolveFolderKindEntry(entries, kindId),
            ),
          )
    }
    const validateRegistration: FolderKindRegistryApi["validateRegistration"] =
      (actor, input) =>
        resolve(input.kindId).pipe(
          Effect.flatMap((entry) => {
            if (
              entry.metadata.family !== input.family ||
              !entry.metadata.readableDescriptorSchemaVersions.includes(
                input.descriptorSchemaVersion,
              )
            ) {
              return Effect.fail(
                error(
                  "descriptor_invalid",
                  `Folder descriptor does not match installed kind ${input.kindId}.`,
                ),
              )
            }
            const hasCredential = input.credentialBinding !== null
            if (
              (entry.metadata.credentialPolicy === "required" &&
                !hasCredential) ||
              (entry.metadata.credentialPolicy === "forbidden" && hasCredential)
            ) {
              return Effect.fail(
                error(
                  "descriptor_invalid",
                  `Folder credential binding violates the ${entry.metadata.credentialPolicy} policy for ${input.kindId}.`,
                ),
              )
            }
            if (entry.source.kind === "native") {
              return Schema.decodeUnknownEffect(
                ManagedFileTreeFolderDescriptorSchema,
                { onExcessProperty: "error" },
              )(input.descriptor).pipe(
                Effect.map((normalizedDescriptor) => ({
                  normalizedDescriptor,
                  providerRefFormatVersion:
                    entry.metadata.providerRefFormatVersion,
                  boundaryRequirementFloor: null,
                })),
                Effect.mapError((cause) =>
                  error(
                    "descriptor_invalid",
                    `Folder descriptor is invalid for ${input.kindId}.`,
                    cause,
                  ),
                ),
              )
            }
            if (entry.source.kind === "builtin") {
              const spec = builtinFolderKindById(input.kindId)
              if (spec === null) {
                return Effect.fail(
                  error(
                    "kind_unavailable",
                    `Folder kind ${input.kindId} has no built-in provider.`,
                  ),
                )
              }
              return spec
                .validateDescriptor(input.descriptor)
                .pipe(
                  Effect.mapError((cause) =>
                    error(
                      "descriptor_invalid",
                      `Folder provider ${entry.metadata.providerId} rejected the descriptor.`,
                      cause,
                    ),
                  ),
                )
            }
            return Effect.gen(function* () {
              const plugins = yield* pluginEntries(listSources)
              const plugin = plugins.find(
                (candidate) => candidate.metadata.kindId === input.kindId,
              )
              if (!plugin) {
                return yield* Effect.fail(
                  error(
                    "kind_unavailable",
                    `Folder kind ${input.kindId} is not installed.`,
                  ),
                )
              }
              const auth = yield* UsersAuthService
              const personId = yield* auth.currentPersonId()
              const spaceSlug = yield* resolveProviderSpaceSlug(
                actor,
                input.spaceId,
              )
              const runtimeConfig = yield* providerRuntimeConfig({
                actor,
                personId,
                spaceSlug,
                providerId: plugin.source.providerId,
              })
              const transport = yield* Effect.promise(
                loadArtifactServiceProxyModule,
              )
              return yield* transport.callArtifactProtocolProvider<
                Schema.Schema.Type<
                  typeof ValidateFolderDescriptorResponseSchema
                >
              >({
                source: plugin.runtimeSource,
                personId,
                spaceId: input.spaceId,
                providerId: plugin.source.providerId,
                operation: "validateDescriptor",
                serviceInput: {
                  kindId: input.kindId,
                  descriptorSchemaVersion: input.descriptorSchemaVersion,
                  descriptor: input.descriptor,
                  credentialBindingPresent: hasCredential,
                },
                runtimeConfig,
              })
            }).pipe(
              Effect.mapError((cause) =>
                error(
                  "descriptor_invalid",
                  `Folder provider ${entry.metadata.providerId} rejected the descriptor.`,
                  cause,
                ),
              ),
            )
          }),
          Effect.provide(executionContext),
        )

    const call: FolderKindRegistryApi["call"] = (input) =>
      Effect.gen(function* () {
        const debug = (phase: string) => {
          if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
            process.stderr.write(
              `[folder-kind-registry] ${input.operation}:${phase}\n`,
            )
          }
        }
        debug("plugins")
        const productPlugins = productPluginsNow()
        if (input.sourceScope === "product" && Option.isNone(productPlugins))
          return yield* Effect.fail(
            error(
              "kind_unavailable",
              "Product Folder kind providers require the product distribution captured by the registry.",
            ),
          )
        const sources =
          input.sourceScope === "product" && Option.isSome(productPlugins)
            ? productPlugins.value.flatMap((module) =>
                sourcesFromGatewayPlugin(module),
              )
            : yield* listSources()
        const plugin = (yield* pluginEntriesFromSources(sources)).find(
          (candidate) => candidate.metadata.kindId === input.kindId,
        )
        if (plugin === undefined) {
          return yield* Effect.fail(
            error(
              "kind_unavailable",
              `Folder kind ${input.kindId} has no installed plugin provider.`,
            ),
          )
        }
        if (plugin.availability.kind !== "available") {
          return yield* Effect.fail(
            error(
              "kind_unavailable",
              `Folder kind ${input.kindId} is not currently available (${plugin.availability.kind}).`,
            ),
          )
        }
        const target = {
          kind: plugin.source.kind,
          providerId: plugin.source.providerId,
          runtimeSource: plugin.runtimeSource,
          runsRuntimePacks: plugin.metadata.requiredRuntimePacks.length > 0,
          runtimeScope: folderProviderRuntimeScope(input),
        }
        // From here the plugin is resolved and available: any further
        // failure is the provider (or its computer, tool, or transport) not
        // completing the call, never a missing kind.
        return yield* Effect.gen(function* () {
          if (target.kind === "builtin") {
            const pure = callBuiltinPureOperation({
              kindId: input.kindId,
              operation: input.operation,
              payload: input.payload,
            })
            if (pure !== null) return yield* pure
          }
          debug("auth")
          const auth = yield* UsersAuthService
          const personId = yield* auth.currentPersonId()
          const actor = personRef(personId)
          debug("space")
          const runtimeScope = target.runtimeScope
          // Selected computers consume the frozen product provider roster. The
          // Folder's owning Space UUID is portable authority scope, but the
          // same UUID is not required to exist as a local Space row on that
          // computer. Active-user providers still require the local Space lookup.
          const spaceSlug = runtimeScope.requiresLocalSpace
            ? yield* resolveProviderSpaceSlug(actor, input.spaceId)
            : null
          debug("runtime-config")
          const runtimeConfig =
            runtimeScope.loadsSpaceRuntimeConfig && spaceSlug !== null
              ? yield* providerRuntimeConfig({
                  actor,
                  personId,
                  spaceSlug,
                  providerId: target.providerId,
                })
              : undefined
          debug("transport")
          const transport = yield* Effect.promise(
            loadArtifactServiceProxyModule,
          )
          debug("provider")
          if (target.kind === "builtin") {
            const host = yield* PluginArtifactHost
            if (host.openInProcessRuntimePacks === undefined) {
              return yield* Effect.fail(
                new Error(
                  `Folder kind ${input.kindId} requires in-process runtime-pack support from the plugin host.`,
                ),
              )
            }
            const scopeKey = transport.artifactProtocolProviderScopeKey({
              personId,
              spaceId: input.spaceId,
              ...(input.sourceScope === "product"
                ? {
                    stableSpaceAuthority: {
                      ownerPrincipal: actor,
                      spaceId: input.spaceId,
                    },
                  }
                : {}),
            })
            const broker = yield* host.openInProcessRuntimePacks({
              source: target.runtimeSource,
              scopeKey,
            })
            return yield* callBuiltinFolderKindProvider({
              kindId: input.kindId,
              operation: input.operation,
              payload: input.payload,
              broker,
              config: runtimeConfig ?? target.runtimeSource.serviceSettings,
              userSettings: target.runtimeSource.userSettings,
            })
          }
          const raw =
            yield* transport.callArtifactProtocolProvider<GatewayJsonValue>({
              source: target.runtimeSource,
              personId,
              spaceId: input.spaceId,
              providerId: target.providerId,
              operation: input.operation,
              serviceInput: input.payload,
              runtimeConfig,
              executionBoundary: folderProviderExecutionBoundary(input, {
                permitsRuntimePackExecution: target.runsRuntimePacks,
              }),
              ...(input.sourceScope === "product"
                ? {
                    stableSpaceAuthority: {
                      ownerPrincipal: actor,
                      spaceId: input.spaceId,
                    },
                  }
                : {}),
            })
          return yield* decodeFolderKindResponse(input.operation, raw)
        }).pipe(
          Effect.mapError((cause) =>
            folderKindProviderCallFailure({
              operation: input.operation,
              kindId: input.kindId,
              cause,
            }),
          ),
        )
      }).pipe(
        Effect.provide(executionContext),
        Effect.tapError((cause) =>
          process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1"
            ? Effect.sync(() => {
                const detail =
                  cause instanceof Error
                    ? (cause.stack ?? cause.message)
                    : JSON.stringify(cause)
                process.stderr.write(
                  `[folder-kind-registry] ${input.operation}:failure:${detail}\n`,
                )
              })
            : Effect.void,
        ),
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : error(
                "kind_unavailable",
                `Folder provider call ${input.operation} failed for ${input.kindId}.`,
                cause,
              ),
        ),
      )
    const registry = FolderKindRegistry.of({
      serviceId: "@outer/distro/FolderKindRegistry",
      list,
      resolve,
      validateRegistration,
      call,
    })
    const auth = yield* Effect.serviceOption(UsersAuthService)
    const setup = Option.isSome(auth)
      ? yield* auth.value.getSetupStatus().pipe(Effect.orDie)
      : null
    const productPlugins = productPluginsNow()
    if (Option.isNone(productPlugins)) {
      if (setup?.setupRequired)
        return yield* Effect.die(
          error(
            "kind_unavailable",
            "Product Folder kind collision validation requires the product distribution.",
          ),
        )
    } else {
      const productEntries = yield* productPluginEntries(
        productPlugins.value,
      ).pipe(Effect.orDie)
      yield* assertNoKindCollisions([...nativeEntries, ...productEntries]).pipe(
        Effect.orDie,
      )
    }
    return registry
  })
}

function makeFolderKindRegistryLayer(
  listSources: typeof listActiveGatewayPluginRuntimeSources,
) {
  return Layer.effect(
    FolderKindRegistry,
    makeFolderKindRegistryEffect(listSources),
  )
}

export const folderKindRegistryLayer = makeFolderKindRegistryLayer(
  listActiveGatewayPluginRuntimeSources,
)
