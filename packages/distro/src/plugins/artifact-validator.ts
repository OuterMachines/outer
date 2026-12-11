import { canonicalJson } from "@outer/utils/canonical-json"
import { pluginApiRefusal } from "@outer/gate/contracts/plugin-runtime-services"
import { ManagedMcpServerTargetSchema } from "@outer/gate/contracts/mcp"
import {
  type GatewayJsonObject,
  GatewayJsonObjectSchema,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import { validatePreparedSkillEntryIntegrity } from "@outer/authoring"
import {
  type PresentationContributionError,
  validatePreparedPresentationContributionSet,
} from "@outer/authoring/presentation-contribution"
import { presentationContentAddress } from "@outer/services/presentation"
import {
  canonicalTriggerSurfaceJson,
  prepareTriggerSurfaceContribution,
} from "@outer/services/trigger"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
} from "effect"
import type { Crypto } from "@outer/utils/crypto"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import { sha256Hex, sha256HexFile } from "#outer/crypto/hash"
import { StreamingHash } from "@outer/services/streaming-hash"
import {
  PluginRuntimeLogger,
  PluginRuntimeLoggerLive,
} from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import type {
  PluginArtifact,
  PluginArtifactManifest,
  PluginContributions,
} from "#outer/plugins/artifact-schemas"
import {
  isSourceArtifact,
  verifySourceArtifact,
} from "#outer/plugins/source-plugin-artifact"

type PluginArtifactValidationError =
  | Error
  | PlatformError
  | PresentationContributionError

type PluginArtifactValidationOptions = {
  readonly builtIn: boolean
}

type PluginArtifactValidatorApi = {
  readonly validate: (
    artifact: PluginArtifact,
    options: PluginArtifactValidationOptions,
  ) => Effect.Effect<
    PluginArtifact,
    PluginArtifactValidationError,
    Crypto | EffectFileSystem | EffectPath
  >
}

export class PluginApiVersionRefused extends Data.TaggedError(
  "PluginApiVersionRefused",
)<{ readonly message: string }> {}

export class PluginArtifactValidator extends EffectContext.Service<
  PluginArtifactValidator,
  PluginArtifactValidatorApi
>()("@outer/distro/PluginArtifactValidator") {}

const scannedArtifactFingerprints = new Set<string>()

export function isBuiltInPluginArtifact(input: {
  readonly plugins: ReadonlyArray<{
    readonly downloadUrl?: string
    readonly integrity: { readonly artifactFingerprint: string }
  }>
  readonly artifactFingerprint: string
}) {
  const fingerprint = input.artifactFingerprint.replace(/^sha256:/u, "")
  return input.plugins.some(
    (plugin) =>
      plugin.downloadUrl === undefined &&
      plugin.integrity.artifactFingerprint.replace(/^sha256:/u, "") ===
        fingerprint,
  )
}

const decodeGatewayJsonObjectOption = Schema.decodeUnknownOption(
  GatewayJsonObjectSchema,
)
const decodeGatewayJsonObjectArrayOption = Schema.decodeUnknownOption(
  Schema.Array(GatewayJsonObjectSchema),
)
const decodeGatewayJsonArrayOption = Schema.decodeUnknownOption(
  Schema.Array(GatewayJsonValueSchema),
)
const decodeStringOption = Schema.decodeUnknownOption(Schema.String)
const decodeManagedMcpServerTargetsOption = Schema.decodeUnknownOption(
  Schema.Array(ManagedMcpServerTargetSchema),
)

function recordArrayField(
  value: Option.Option<ReadonlyArray<GatewayJsonObject>>,
): ReadonlyArray<GatewayJsonObject> {
  return Option.getOrElse(value, () => [])
}

function recordField(
  value: Option.Option<GatewayJsonObject>,
): GatewayJsonObject {
  return Option.getOrElse(value, () => ({}))
}

function stringField(value: Option.Option<string>): string | null {
  return Option.match(value, {
    onNone: () => null,
    onSome: (decoded) => decoded.trim() || null,
  })
}

function stringArrayField(
  value: Option.Option<
    ReadonlyArray<Schema.Schema.Type<typeof GatewayJsonValueSchema>>
  >,
): ReadonlyArray<string> {
  return Option.getOrElse(value, () => []).flatMap((entry) => {
    const decoded = Option.getOrNull(decodeStringOption(entry))?.trim()
    return decoded ? [decoded] : []
  })
}

function contributionId(
  record: GatewayJsonObject,
  fields: ReadonlyArray<string>,
) {
  for (const field of fields) {
    const value = stringField(decodeStringOption(record[field]))
    if (value) return value
  }
  return null
}

type DecodedProviders = {
  readonly services: ReadonlyArray<GatewayJsonObject>
  readonly capabilities: ReadonlyArray<GatewayJsonObject>
}

const decodedProvidersOf = new WeakMap<PluginContributions, DecodedProviders>()

function decodedProviders(contributions: PluginContributions) {
  const known = decodedProvidersOf.get(contributions)
  if (known !== undefined) return known
  const services = recordArrayField(
    decodeGatewayJsonObjectArrayOption(contributions["contributes"].providers),
  )
  const decoded: DecodedProviders = {
    services,
    capabilities: services.flatMap((service) =>
      recordArrayField(
        decodeGatewayJsonObjectArrayOption(service.capabilities),
      ),
    ),
  }
  decodedProvidersOf.set(contributions, decoded)
  return decoded
}

function contributionCollections(contributions: PluginContributions) {
  return [
    {
      kind: "provider",
      fields: ["providerId", "id"],
      records: decodedProviders(contributions).services,
      providerLike: true,
    },
  ] as const
}

function providerCapabilityRecords(
  contributions: PluginContributions,
  type: string,
): ReadonlyArray<GatewayJsonObject> {
  return decodedProviders(contributions).capabilities.filter(
    (provide) => provide.type === type,
  )
}

function providerCapabilityCollections() {
  return [
    {
      kind: "place provider capability",
      type: "workspace_provider",
      fields: ["providerId", "id"],
    },
    {
      kind: "Evidence Search provider capability",
      type: "evidence_search_provider",
      fields: ["providerId", "id"],
    },
    {
      kind: "managed app provider capability",
      type: "managed_app_server",
      fields: ["appId", "serverId", "id"],
    },
    {
      kind: "managed MCP provider capability",
      type: "managed_mcp_server",
      fields: ["serverId", "id"],
    },
    {
      kind: "execution surface provider capability",
      type: "execution_surface",
      fields: ["surfaceId", "id"],
    },
    {
      kind: "model catalog provider capability",
      type: "model_catalog",
      fields: ["catalogId", "id"],
    },
    {
      kind: "model access provider capability",
      type: "model_access_provider",
      fields: ["providerId", "id"],
    },
    {
      kind: "credential provider registry capability",
      type: "credential_provider_registry",
      fields: ["providerId", "id"],
    },
    {
      kind: "model graph provider capability",
      type: "model_graph_provider",
      fields: ["providerId", "id"],
    },
    {
      kind: "price table provider capability",
      type: "price_table",
      fields: ["tableId", "id"],
    },
    {
      kind: "model provider capability",
      type: "model_provider",
      fields: ["providerId", "id"],
    },
    {
      kind: "transcription provider capability",
      type: "transcription_service",
      fields: ["transcriptionServiceId", "id"],
    },
    {
      kind: "dictation provider capability",
      type: "dictation_service",
      fields: ["dictationServiceId", "id"],
    },
    {
      kind: "image provider capability",
      type: "image_service",
      fields: ["imageServiceId", "id"],
    },
    {
      kind: "classifier provider capability",
      type: "classifier_service",
      fields: ["classifierServiceId", "id"],
    },
    {
      kind: "password source provider capability",
      type: "password_source",
      fields: ["passwordSourceId", "id"],
    },
    {
      kind: "processor capability",
      type: "processor",
      fields: ["processorId", "id"],
    },
    {
      kind: "database table provider capability",
      type: "database_table",
      fields: ["tableId", "tableName", "id"],
    },
  ] as const
}

function artifactPath(input: {
  readonly path: EffectPath
  readonly rootPath: string
  readonly relativePath: string
}) {
  return input.path.resolve(input.rootPath, input.relativePath)
}

function validateArtifactPath(input: {
  readonly path: EffectPath
  readonly rootPath: string
  readonly relativePath: string
  readonly label: string
}) {
  return Effect.gen(function* () {
    const filePath = artifactPath(input)
    const relativePath = input.path.relative(input.rootPath, filePath)
    if (relativePath.startsWith("..") || input.path.isAbsolute(relativePath)) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact ${input.label} escapes artifact root: ${input.relativePath}`,
        ),
      )
    }
    return filePath
  })
}

function validateExistingFile(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly rootPath: string
  readonly relativePath: string
  readonly label: string
}) {
  return Effect.gen(function* () {
    const filePath = yield* validateArtifactPath(input)
    const isSymbolicLink = yield* Effect.match(
      input.fileSystem.readLink(filePath),
      { onFailure: () => false, onSuccess: () => true },
    )
    if (isSymbolicLink) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact ${input.label} cannot be a symbolic link: ${input.relativePath}`,
        ),
      )
    }
    const stat = yield* input.fileSystem
      .stat(filePath)
      .pipe(
        Effect.mapError(
          () =>
            new Error(
              `Plugin artifact missing ${input.label}: ${input.relativePath}`,
            ),
        ),
      )
    if (stat.type !== "File") {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact ${input.label} must be a file: ${input.relativePath}`,
        ),
      )
    }
    const canonicalRoot = yield* input.fileSystem.realPath(input.rootPath)
    const canonicalFile = yield* input.fileSystem.realPath(filePath)
    const canonicalRelative = input.path.relative(canonicalRoot, canonicalFile)
    if (
      canonicalRelative.startsWith("..") ||
      input.path.isAbsolute(canonicalRelative)
    ) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact ${input.label} resolves outside the artifact root: ${input.relativePath}`,
        ),
      )
    }
    return filePath
  })
}

function contributionFileReferences(
  contributions: PluginContributions,
): ReadonlyArray<{ readonly relativePath: string; readonly label: string }> {
  const references: Array<{ relativePath: string; label: string }> = []
  for (const presentation of contributions.contributes.presentations ?? []) {
    references.push({
      relativePath: presentation.host.entry,
      label: `presentation ${presentation.contributionId} host member`,
    })
    if (presentation.variant === "presentation_cell") {
      references.push({
        relativePath: presentation.webBundle.entry,
        label: `presentation ${presentation.contributionId} web bundle`,
      })
    }
  }
  for (const table of providerCapabilityRecords(contributions, "price_table")) {
    const tablePath = stringField(decodeStringOption(table.path))
    if (tablePath) {
      references.push({
        relativePath: tablePath,
        label: "price table",
      })
    }
  }
  for (const toolUi of providerCapabilityRecords(contributions, "tool_ui")) {
    const browserEntry = stringField(decodeStringOption(toolUi.browserEntry))
    if (browserEntry) {
      references.push({
        relativePath: browserEntry,
        label: "tool UI browser entry",
      })
    }
    const compiledEntry = stringField(decodeStringOption(toolUi.compiledEntry))
    if (compiledEntry) {
      references.push({
        relativePath: compiledEntry,
        label: "tool UI compiled entry",
      })
    }
  }

  for (const app of providerCapabilityRecords(
    contributions,
    "managed_app_server",
  )) {
    const compiledEntry = stringField(decodeStringOption(app.compiledEntry))
    if (compiledEntry) {
      references.push({
        relativePath: compiledEntry,
        label: "managed app service compiled entry",
      })
    }
  }
  for (const server of providerCapabilityRecords(
    contributions,
    "managed_mcp_server",
  )) {
    for (const target of Option.getOrElse(
      decodeManagedMcpServerTargetsOption(server.targets),
      () => [],
    ))
      references.push({
        relativePath: target.compiledEntry,
        label: `managed MCP server ${target.target} entry`,
      })
  }

  for (const surface of providerCapabilityRecords(
    contributions,
    "execution_surface",
  )) {
    const compiledEntry = stringField(decodeStringOption(surface.compiledEntry))
    if (compiledEntry) {
      references.push({
        relativePath: compiledEntry,
        label: "execution surface compiled entry",
      })
    }
    const sandboxCompiledEntry = stringField(
      decodeStringOption(surface.sandboxCompiledEntry),
    )
    if (sandboxCompiledEntry) {
      references.push({
        relativePath: sandboxCompiledEntry,
        label: "execution surface sandbox compiled entry",
      })
    }
  }

  for (const spaceImport of providerCapabilityRecords(
    contributions,
    "space_import",
  )) {
    const modulePath = stringField(decodeStringOption(spaceImport.module))
    if (modulePath) {
      references.push({
        relativePath: modulePath,
        label: "space import module",
      })
    }
  }

  for (const service of decodedProviders(contributions).services) {
    const modulePath = stringField(decodeStringOption(service.module))
    if (modulePath) {
      references.push({
        relativePath: modulePath,
        label: "service helper module",
      })
    }
  }

  for (const provider of recordArrayField(
    decodeGatewayJsonObjectArrayOption(
      contributions["contributes"].infrastructureHostProviders,
    ),
  )) {
    const modulePath = stringField(decodeStringOption(provider.module))
    if (modulePath) {
      references.push({
        relativePath: modulePath,
        label: "infrastructure-host provider module",
      })
    }
  }

  for (const driver of contributions["contributes"].placeDrivers ?? [])
    references.push({
      relativePath: driver.module,
      label: "place driver module",
    })

  return references
}

function manifestFileReferences(
  manifest: PluginArtifactManifest,
): ReadonlyArray<{ readonly relativePath: string; readonly label: string }> {
  const references: Array<{ relativePath: string; label: string }> = []
  for (const auxiliary of manifest.auxiliaryInstallables ?? []) {
    if (auxiliary.path) {
      references.push({
        relativePath: auxiliary.path,
        label: `auxiliary installable ${auxiliary.id}`,
      })
    }
    if (auxiliary.entrypoint) {
      references.push({
        relativePath: auxiliary.entrypoint,
        label: `auxiliary installable ${auxiliary.id} entrypoint`,
      })
    }
    for (const [label, relativePath] of Object.entries(
      auxiliary.assets ?? {},
    )) {
      references.push({
        relativePath,
        label: `auxiliary installable ${auxiliary.id} asset ${label}`,
      })
    }
  }
  return references
}

function validateContributionGraph(artifact: PluginArtifact) {
  const declaredPermissions = new Set(artifact.manifest.permissions)
  const workspaceProviderIds = new Set<string>()
  const evidenceSearchProviderIds = new Set<string>()
  const executionSurfaceIds = new Set<string>()
  const transcriptionServiceIds = new Set<string>()

  for (const collection of contributionCollections(artifact.contributions)) {
    const ids = new Set<string>()
    for (const record of collection.records) {
      const id = contributionId(record, collection.fields)
      if (!id) {
        return new Error(
          `Plugin artifact ${collection.kind} contribution is missing an id.`,
        )
      }
      if (ids.has(id)) {
        return new Error(
          `Plugin artifact has duplicate ${collection.kind} contribution id "${id}".`,
        )
      }
      ids.add(id)
      for (const permission of stringArrayField(
        decodeGatewayJsonArrayOption(record.permissions),
      )) {
        if (!declaredPermissions.has(permission)) {
          return new Error(
            `Plugin artifact contribution "${id}" requests undeclared permission "${permission}".`,
          )
        }
      }
      if ("providerLike" in collection && collection.providerLike) {
        if (!Array.isArray(record.activationEvents)) {
          return new Error(
            `Plugin artifact provider declaration "${id}" must declare activation events.`,
          )
        }
        if (typeof record.scopePolicy !== "string") {
          return new Error(
            `Plugin artifact provider declaration "${id}" must declare scopePolicy.`,
          )
        }
        if (!record.idlePolicy || typeof record.idlePolicy !== "object") {
          return new Error(
            `Plugin artifact provider declaration "${id}" must declare idlePolicy.`,
          )
        }
        if (!record.restartPolicy || typeof record.restartPolicy !== "object") {
          return new Error(
            `Plugin artifact provider declaration "${id}" must declare restartPolicy.`,
          )
        }
      }
    }
  }
  for (const collection of providerCapabilityCollections()) {
    const ids = new Set<string>()
    for (const record of providerCapabilityRecords(
      artifact.contributions,
      collection.type,
    )) {
      const id = contributionId(record, collection.fields)
      if (!id) {
        return new Error(`Plugin artifact ${collection.kind} is missing an id.`)
      }
      if (ids.has(id)) {
        return new Error(
          `Plugin artifact has duplicate ${collection.kind} id "${id}".`,
        )
      }
      ids.add(id)
      for (const permission of stringArrayField(
        decodeGatewayJsonArrayOption(record.permissions),
      )) {
        if (!declaredPermissions.has(permission)) {
          return new Error(
            `Plugin artifact ${collection.kind} "${id}" requests undeclared permission "${permission}".`,
          )
        }
      }
    }
  }
  for (const placeProvider of providerCapabilityRecords(
    artifact.contributions,
    "workspace_provider",
  )) {
    const id = contributionId(placeProvider, ["providerId", "id"])
    if (id) workspaceProviderIds.add(id)
  }
  for (const evidenceSearchProvider of providerCapabilityRecords(
    artifact.contributions,
    "evidence_search_provider",
  )) {
    const id = contributionId(evidenceSearchProvider, ["providerId", "id"])
    if (id) evidenceSearchProviderIds.add(id)
  }
  for (const transcription of providerCapabilityRecords(
    artifact.contributions,
    "transcription_service",
  )) {
    const id = contributionId(transcription, ["transcriptionServiceId", "id"])
    if (id) transcriptionServiceIds.add(id)
  }
  for (const surface of providerCapabilityRecords(
    artifact.contributions,
    "execution_surface",
  )) {
    const id = contributionId(surface, ["surfaceId", "id"])
    if (id) executionSurfaceIds.add(id)
  }

  for (const service of decodedProviders(artifact.contributions).services) {
    const serviceId = contributionId(service, ["id", "serviceId"]) ?? "unknown"
    const runtimeMetadata = recordField(
      decodeGatewayJsonObjectOption(service.runtimeMetadata),
    )
    const workspaceProviderId = stringField(
      decodeStringOption(runtimeMetadata.workspaceProviderId),
    )
    if (workspaceProviderId && !workspaceProviderIds.has(workspaceProviderId)) {
      return new Error(
        `Plugin artifact service "${serviceId}" references missing place provider "${workspaceProviderId}".`,
      )
    }
    const evidenceSearchProviderId = stringField(
      decodeStringOption(runtimeMetadata.evidenceSearchProviderId),
    )
    if (
      evidenceSearchProviderId &&
      !evidenceSearchProviderIds.has(evidenceSearchProviderId)
    ) {
      return new Error(
        `Plugin artifact service "${serviceId}" references missing Evidence Search provider "${evidenceSearchProviderId}".`,
      )
    }
    const executionSurfaceId = stringField(
      decodeStringOption(runtimeMetadata.executionSurfaceId),
    )
    if (executionSurfaceId && !executionSurfaceIds.has(executionSurfaceId)) {
      return new Error(
        `Plugin artifact service "${serviceId}" references missing execution surface "${executionSurfaceId}".`,
      )
    }
    const transcriptionServiceId = stringField(
      decodeStringOption(runtimeMetadata.transcriptionServiceId),
    )
    if (
      transcriptionServiceId &&
      !transcriptionServiceIds.has(transcriptionServiceId)
    ) {
      return new Error(
        `Plugin artifact service "${serviceId}" references missing transcription service "${transcriptionServiceId}".`,
      )
    }
  }

  for (const auxiliary of artifact.manifest.auxiliaryInstallables ?? []) {
    for (const permission of auxiliary.permissions ?? []) {
      if (!declaredPermissions.has(permission)) {
        return new Error(
          `Plugin artifact auxiliary installable "${auxiliary.id}" requests undeclared permission "${permission}".`,
        )
      }
    }
  }

  return null
}

function integrityHashForRaw(source: string) {
  return sha256Hex([source])
}

const INTEGRITY_READ_BYTES = 64 * 1024

export function artifactFingerprintFor(input: {
  readonly files: Record<
    string,
    { readonly sha256: string; readonly bytes: number }
  >
  readonly manifestHash: string
  readonly contributionsHash: string
  readonly triggerSurface?: PluginArtifact["integrity"]["triggerSurface"]
}) {
  return sha256Hex([
    canonicalJson({
      algorithm: "sha256",
      files: Object.fromEntries(
        Object.entries(input.files).sort(([left], [right]) =>
          left.localeCompare(right),
        ),
      ),
      manifestHash: input.manifestHash,
      contributionsHash: input.contributionsHash,
      triggerSurface: input.triggerSurface,
    }),
  ])
}

function validateTriggerSurfaceIntegrity(artifact: PluginArtifact) {
  return Effect.gen(function* () {
    const contribution = artifact.contributions.contributes.triggerSurface
    const integrity = artifact.integrity.triggerSurface
    if (!contribution && !integrity) return
    const current = yield* Option.all({
      contribution: Option.fromNullishOr(contribution),
      integrity: Option.fromNullishOr(integrity),
    }).pipe(
      Option.match({
        onNone: () =>
          Effect.fail(
            new Error(
              "Plugin artifact trigger surface must be present in both contributions and integrity.",
            ),
          ),
        onSome: Effect.succeed,
      }),
    )
    const expected = yield* prepareTriggerSurfaceContribution(
      current.contribution.contribution,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new Error(
            "Plugin artifact trigger surface cannot be fingerprinted.",
            {
              cause,
            },
          ),
      ),
    )
    if (
      canonicalTriggerSurfaceJson(expected) !==
        canonicalTriggerSurfaceJson(current.contribution) ||
      canonicalTriggerSurfaceJson(expected) !==
        canonicalTriggerSurfaceJson(current.integrity)
    ) {
      yield* Effect.fail(
        new Error(
          "Plugin artifact trigger surface fingerprints do not match the static contribution.",
        ),
      )
    }
  })
}

function validateEngineRange(range: string) {
  const trimmed = range.trim()
  if (!trimmed || trimmed === "0" || trimmed === "0.0.0") {
    return Effect.fail(new Error("Plugin engine.outer must be a valid range."))
  }
  const version = process.env.OUTER_ENGINE_VERSION?.trim() || "1.0.0"
  const [currentMajor] = version.split(".")
  if (trimmed.startsWith("^")) {
    const [requiredMajor] = trimmed.slice(1).split(".")
    if (requiredMajor && currentMajor && requiredMajor !== currentMajor) {
      return Effect.fail(
        new Error(
          `Plugin engine.outer ${trimmed} is incompatible with Outer ${version}.`,
        ),
      )
    }
  }
  return Effect.void
}

function validatePreparedSkillContributions(
  artifact: Pick<PluginArtifact, "contributions" | "integrity" | "manifest">,
) {
  return Effect.gen(function* () {
    const preparedSkills = artifact.contributions.contributes.skills ?? []
    const preparedSkillKeys = new Set<string>()
    for (const skill of preparedSkills) {
      const collisionKey = skill.skillId
        .normalize("NFC")
        .toLocaleLowerCase("en-US")
      if (preparedSkillKeys.has(collisionKey)) {
        return yield* Effect.fail(
          new Error(
            `Plugin artifact has duplicate prepared skill identity "${skill.skillId}".`,
          ),
        )
      }
      preparedSkillKeys.add(collisionKey)
      if (
        skill.owner.kind !== "plugin" ||
        skill.owner.ownerId !== artifact.manifest.id ||
        skill.bundle.bundleId !== artifact.manifest.id ||
        skill.bundle.version !== artifact.manifest.version
      ) {
        return yield* Effect.fail(
          new Error(
            `Prepared skill "${skill.skillId}" owner or bundle identity does not match its plugin artifact.`,
          ),
        )
      }
      yield* validatePreparedSkillEntryIntegrity(skill)
      for (const member of skill.package.members) {
        const relativePath = `skills/${skill.skillId}/${member.path}`
        const integrityFile = artifact.integrity.files[relativePath]
        if (
          !integrityFile ||
          `sha256:${integrityFile.sha256}` !== member.contentAddress ||
          integrityFile.bytes !== member.bytes
        ) {
          return yield* Effect.fail(
            new Error(
              `Prepared skill "${skill.skillId}" member ${member.path} does not match plugin integrity.`,
            ),
          )
        }
      }
    }
    return preparedSkills
  })
}

function validatePreparedPresentationContributions(
  artifact: Pick<PluginArtifact, "contributions" | "integrity" | "manifest">,
) {
  return Effect.gen(function* () {
    const presentations = yield* validatePreparedPresentationContributionSet(
      artifact.contributions.contributes.presentations ?? [],
    )
    const build = recordField(
      decodeGatewayJsonObjectOption(artifact.integrity.build),
    )
    const dependencyFingerprint = yield* presentationContentAddress({
      schemaVersion: build.schemaVersion,
      target: build.target,
      platform: build.platform,
      selfContained: build.selfContained,
      bundledDependencies: build.bundledDependencies,
    })
    const webEntries = new Set<string>()
    for (const presentation of presentations) {
      if (presentation.host.dependencyFingerprint !== dependencyFingerprint) {
        return yield* Effect.fail(
          new Error(
            `Prepared presentation "${presentation.contributionId}" host dependency fingerprint does not match artifact dependency composition.`,
          ),
        )
      }
      const hostFile = artifact.integrity.files[presentation.host.entry]
      if (
        !hostFile ||
        `sha256:${hostFile.sha256}` !== presentation.host.contentFingerprint
      ) {
        return yield* Effect.fail(
          new Error(
            `Prepared presentation "${presentation.contributionId}" host member does not match artifact integrity.`,
          ),
        )
      }
      if (presentation.variant !== "presentation_cell") continue
      if (
        presentation.webBundle.entry === presentation.host.entry ||
        webEntries.has(presentation.webBundle.entry)
      ) {
        return yield* Effect.fail(
          new Error(
            `Prepared presentation "${presentation.contributionId}" web bundle must be a distinct, uniquely owned artifact member.`,
          ),
        )
      }
      webEntries.add(presentation.webBundle.entry)
      if (
        presentation.webBundle.dependencyFingerprint !== dependencyFingerprint
      ) {
        return yield* Effect.fail(
          new Error(
            `Prepared presentation "${presentation.contributionId}" web dependency fingerprint does not match artifact dependency composition.`,
          ),
        )
      }
      const webFile = artifact.integrity.files[presentation.webBundle.entry]
      if (
        !webFile ||
        `sha256:${webFile.sha256}` !== presentation.webBundle.contentFingerprint
      ) {
        return yield* Effect.fail(
          new Error(
            `Prepared presentation "${presentation.contributionId}" web bundle does not match artifact integrity.`,
          ),
        )
      }
      const auxiliaryClaims = (
        artifact.manifest.auxiliaryInstallables ?? []
      ).flatMap((auxiliary) => [
        auxiliary.path,
        auxiliary.entrypoint,
        ...Object.values(auxiliary.assets ?? {}),
      ])
      if (auxiliaryClaims.includes(presentation.webBundle.entry)) {
        return yield* Effect.fail(
          new Error(
            `Prepared presentation "${presentation.contributionId}" web bundle cannot be a second auxiliary installable.`,
          ),
        )
      }
    }
    return presentations
  })
}

export function verifyPluginArtifactIntegrity(artifact: PluginArtifact) {
  return Effect.gen(function* () {
    if (isSourceArtifact(artifact)) return yield* verifySourceArtifact(artifact)
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const manifestHash = yield* integrityHashForRaw(artifact.raw.manifest)
    if (manifestHash !== artifact.integrity.manifestHash) {
      return yield* Effect.fail(
        new Error("Plugin artifact manifest hash does not match."),
      )
    }
    const contributionsHash = yield* integrityHashForRaw(
      artifact.raw.contributions,
    )
    if (contributionsHash !== artifact.integrity.contributionsHash) {
      return yield* Effect.fail(
        new Error("Plugin artifact contributions hash does not match."),
      )
    }
    yield* validateTriggerSurfaceIntegrity(artifact)

    let totalBytes = 0
    const readBuffer = new Uint8Array(INTEGRITY_READ_BYTES)
    for (const [relativePath, expectedFile] of Object.entries(
      artifact.integrity.files,
    )) {
      const filePath = yield* validateExistingFile({
        fileSystem,
        path,
        rootPath: artifact.rootPath,
        relativePath,
        label: "integrity file",
      })
      const stat = yield* fileSystem.stat(filePath)
      const actualBytes = Number(stat.size)
      if (actualBytes !== expectedFile.bytes) {
        return yield* Effect.fail(
          new Error(`Plugin artifact byte size mismatch for ${relativePath}.`),
        )
      }
      totalBytes += actualBytes
      const actualHash = yield* sha256HexFile({
        filePath,
        buffer: readBuffer,
      })
      if (actualHash !== expectedFile.sha256) {
        return yield* Effect.fail(
          new Error(`Plugin artifact integrity mismatch for ${relativePath}.`),
        )
      }
    }
    if (totalBytes !== artifact.integrity.totalBytes) {
      return yield* Effect.fail(
        new Error("Plugin artifact total byte size does not match."),
      )
    }

    const artifactFingerprint = yield* artifactFingerprintFor({
      files: artifact.integrity.files,
      manifestHash: artifact.integrity.manifestHash,
      contributionsHash: artifact.integrity.contributionsHash,
      triggerSurface: artifact.integrity.triggerSurface,
    })
    if (artifactFingerprint !== artifact.integrity.artifactFingerprint) {
      return yield* Effect.fail(
        new Error("Plugin artifact fingerprint does not match."),
      )
    }

    return artifactFingerprint
  })
}

const pluginArtifactValidatorLayer = Layer.effect(
  PluginArtifactValidator,
  Effect.gen(function* () {
    const runtimeLogger = yield* PluginRuntimeLogger
    const streamingHash = yield* StreamingHash
    return PluginArtifactValidator.of({
      validate: (artifact, options) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          const path = yield* Path
          if (artifact.contributions.pluginId !== artifact.manifest.id) {
            return yield* Effect.fail(
              new Error(
                `Plugin contributions id "${artifact.contributions.pluginId}" does not match manifest id "${artifact.manifest.id}".`,
              ),
            )
          }

          yield* validateEngineRange(artifact.manifest.engine.outer)
          const apiRefusal = pluginApiRefusal({
            plugin: artifact.manifest.id,
            builtFor: artifact.manifest.protocol.version,
          })
          if (apiRefusal !== null)
            return yield* Effect.fail(
              new PluginApiVersionRefused({ message: apiRefusal }),
            )
          if (isSourceArtifact(artifact)) {
            const graphError = validateContributionGraph(artifact)
            if (graphError) return yield* Effect.fail(graphError)
            yield* verifyPluginArtifactIntegrity(artifact)
            return artifact
          }
          const build = recordField(
            decodeGatewayJsonObjectOption(artifact.integrity.build),
          )
          if (build.target !== "bun" || build.selfContained !== true) {
            return yield* Effect.fail(
              new Error(
                "Plugin artifact must declare a self-contained Bun build.",
              ),
            )
          }
          if (
            build.sharedRuntime !== undefined ||
            build.mountRoots !== undefined
          ) {
            return yield* Effect.fail(
              new Error(
                "Plugin artifact cannot declare shared runtime mount roots.",
              ),
            )
          }

          const graphError = validateContributionGraph(artifact)
          if (graphError) {
            return yield* Effect.fail(graphError)
          }

          const preparedSkills =
            yield* validatePreparedSkillContributions(artifact)
          yield* validatePreparedPresentationContributions(artifact)

          const requiredFiles = [
            {
              relativePath: "bundle.json",
              label: "bundle manifest",
            },
            {
              relativePath: "plugin.json",
              label: "manifest",
            },
            {
              relativePath: "contributions.json",
              label: "contributions",
            },
            {
              relativePath: "integrity.json",
              label: "integrity",
            },
            {
              relativePath: artifact.manifest.entrypoint,
              label: "runtime entrypoint",
            },
            ...Object.entries(artifact.manifest.assets ?? {}).map(
              ([label, relativePath]) => ({
                relativePath,
                label: `asset ${label}`,
              }),
            ),
            ...manifestFileReferences(artifact.manifest),
            ...contributionFileReferences(artifact.contributions),
            ...preparedSkills.flatMap((skill) =>
              skill.package.members.map((member) => ({
                relativePath: `skills/${skill.skillId}/${member.path}`,
                label: `prepared skill ${skill.skillId} member`,
              })),
            ),
          ]

          for (const reference of requiredFiles) {
            yield* validateExistingFile({
              fileSystem,
              path,
              rootPath: artifact.rootPath,
              relativePath: reference.relativePath,
              label: reference.label,
            })
          }

          for (const reference of requiredFiles) {
            if (reference.relativePath === "integrity.json") continue
            if (!artifact.integrity.files[reference.relativePath]) {
              return yield* Effect.fail(
                new Error(
                  `Plugin artifact integrity is missing required file ${reference.relativePath}.`,
                ),
              )
            }
          }

          const artifactFingerprint =
            yield* verifyPluginArtifactIntegrity(artifact)

          if (
            !options.builtIn &&
            !scannedArtifactFingerprints.has(artifactFingerprint)
          ) {
            const { validateSelfContainedArtifactModules } =
              yield* Effect.promise(
                () => import("#outer/plugins/artifact-module-scanner"),
              )
            yield* validateSelfContainedArtifactModules(artifact)
            scannedArtifactFingerprints.add(artifactFingerprint)
          }

          return artifact
        }).pipe(
          Effect.provideService(StreamingHash, streamingHash),
          Effect.tap((validated) =>
            runtimeLogger.info({
              phase: "artifact.validate",
              pluginId: validated.manifest.id,
              artifactFingerprint: validated.integrity.artifactFingerprint,
              artifactRoot: validated.rootPath,
              entrypoint: validated.manifest.entrypoint,
            }),
          ),
          Effect.tapError((error) =>
            runtimeLogger.error({
              phase: "artifact.validate",
              pluginId: artifact.manifest.id,
              artifactFingerprint: artifact.integrity.artifactFingerprint,
              artifactRoot: artifact.rootPath,
              entrypoint: artifact.manifest.entrypoint,
              errorMessage:
                error instanceof Error ? error.message : String(error),
            }),
          ),
        ),
    })
  }),
)

export function validatePluginArtifact(
  artifact: PluginArtifact,
  options: PluginArtifactValidationOptions = { builtIn: false },
) {
  return Effect.gen(function* () {
    const validator = yield* PluginArtifactValidator
    return yield* validator.validate(artifact, options)
  }).pipe(
    Effect.provide(pluginArtifactValidatorLayer),
    Effect.provide(PluginRuntimeLoggerLive),
  )
}
