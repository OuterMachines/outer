import type { GatewayPlugin } from "@outer/gate"
import {
  AppConnectionService,
  type AppConnectionServiceApi,
  type GatewayRecord,
  GatewayRecordSchema,
  type GatewayIncludedPlugin,
  GatewayRuntimePlanContext,
  type GatewayUnknownValue,
  UsersAuthService,
} from "@outer/gate"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import {
  Cause,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { stringField } from "#outer/gateway/http/fields"
import { titleFromIdentifier } from "#outer/shared/format"
import {
  type PluginArtifactContributionRecord,
  type PluginArtifactRecord,
} from "#outer/plugins/contribution-index"
import {
  isPluginCapabilitySpecifier,
  pluginCapabilitySpecifier,
} from "#outer/plugins/capability-identity"
import { PluginContributionIndex } from "#outer/plugins/contribution-index"
import * as Crypto from "@outer/utils/crypto"
type SpaceImportStatus = "active" | "installed" | "available" | "missing_auth"
const SpaceImportStatusSchema = Schema.Union([
  Schema.Literal("active"),
  Schema.Literal("installed"),
  Schema.Literal("available"),
  Schema.Literal("missing_auth"),
])
const SpaceImportPluginSummarySchema = Schema.Struct({
  pluginId: Schema.String,
  displayName: Schema.String,
  description: Schema.NullOr(Schema.String),
  installed: Schema.Boolean,
  repoId: Schema.optional(Schema.NullOr(Schema.String)),
  sourceRef: Schema.optional(Schema.NullOr(Schema.String)),
})
const SpaceImportCardSchema = Schema.Struct({
  serviceId: Schema.String,
  cardId: Schema.String,
  capabilityId: Schema.String,
  pluginId: Schema.String,
  exportId: Schema.String,
  specifier: Schema.String,
  provides: Schema.Array(Schema.Unknown),
  requires: Schema.Array(Schema.Unknown),
  module: Schema.String,
  exportName: Schema.String,
  displayName: Schema.String,
  description: Schema.NullOr(Schema.String),
  settingsForm: Schema.NullOr(GatewayRecordSchema),
  providerId: Schema.String,
  providerSettings: Schema.NullOr(GatewayRecordSchema),
  providerMetadata: Schema.NullOr(GatewayRecordSchema),
  blockKinds: Schema.Array(Schema.String),
  tags: Schema.Array(Schema.String),
  examples: Schema.Array(Schema.Unknown),
  inputSchema: Schema.optional(Schema.Unknown),
  outputSchema: Schema.optional(Schema.Unknown),
  requiredPermissions: Schema.Array(Schema.String),
  requiredConnections: Schema.Array(Schema.Unknown),
  snippetTemplate: Schema.NullOr(Schema.String),
  status: SpaceImportStatusSchema,
  plugin: SpaceImportPluginSummarySchema,
})
const decodeSpaceImportCard = Schema.decodeUnknownEffect(SpaceImportCardSchema)
type SpaceImportPluginSummary = Schema.Schema.Type<
  typeof SpaceImportPluginSummarySchema
>
type SpaceImportCard = Schema.Schema.Type<typeof SpaceImportCardSchema>
type SpaceImportSearchInput = {
  readonly query?: string | null
  readonly activeOnly?: boolean | null
}
type SpaceImportResolution = {
  readonly card: SpaceImportCard
  readonly artifactRoot: string
  readonly artifactFingerprint: string
  readonly moduleFilePath: string
  readonly exportName: string
}
type SpaceServiceSearchResult = {
  readonly services: ReadonlyArray<SpaceImportCard>
}
type SpaceServiceInspectResult = {
  readonly service: SpaceImportCard | null
}
type SpaceServiceCatalogApi = {
  readonly search: (
    input?: SpaceImportSearchInput,
  ) => Effect.Effect<
    SpaceServiceSearchResult,
    Effect.Error<ReturnType<typeof searchCards>>,
    Crypto.Crypto
  >
  readonly inspect: (
    serviceId: string,
  ) => Effect.Effect<
    SpaceServiceInspectResult,
    Effect.Error<ReturnType<typeof inspectCard>>,
    Crypto.Crypto
  >
  readonly resolveSpecifier: (input: {
    readonly personId: string
    readonly specifier: string
    readonly spaceSlug?: string | null
  }) => Effect.Effect<
    SpaceImportResolution,
    Effect.Error<ReturnType<typeof resolveCatalogImport>>,
    Crypto.Crypto
  >
}
export class SpaceServiceCatalog extends EffectContext.Service<
  SpaceServiceCatalog,
  SpaceServiceCatalogApi
>()("@outer/distro/SpaceServiceCatalog") {}
type InternalSpaceImportCard = SpaceImportCard & {
  readonly artifactRoot?: string
  readonly artifactFingerprint?: string
  readonly sourceOnly?: boolean
}
const StringArraySchema = Schema.Array(Schema.String)
const UnknownArraySchema = Schema.Array(Schema.Unknown)
const RecordArraySchema = Schema.Array(GatewayRecordSchema)
const decodeRecordOption = Schema.decodeUnknownEffect(GatewayRecordSchema)
const decodeStringArrayOption = Schema.decodeUnknownEffect(StringArraySchema)
const decodeUnknownArrayOption = Schema.decodeUnknownEffect(UnknownArraySchema)
const decodeRecordArrayOption = Schema.decodeUnknownEffect(RecordArraySchema)
const decodeStringOption = Schema.decodeUnknownEffect(Schema.String)
function record(value: GatewayUnknownValue): Effect.Effect<GatewayRecord> {
  return Effect.gen(function* () {
    const decoded = yield* decodeRecordOption(value).pipe(Effect.option)
    return Option.isSome(decoded) ? decoded.value : {}
  })
}
function stringArray(
  value: GatewayUnknownValue,
): Effect.Effect<ReadonlyArray<string>> {
  return Effect.gen(function* () {
    const decoded = yield* decodeStringArrayOption(value).pipe(Effect.option)
    return Option.isSome(decoded)
      ? decoded.value.flatMap((entry) => (entry.trim() ? [entry.trim()] : []))
      : []
  })
}
function unknownArray(
  value: GatewayUnknownValue,
): Effect.Effect<ReadonlyArray<GatewayUnknownValue>> {
  return Effect.gen(function* () {
    const decoded = yield* decodeUnknownArrayOption(value).pipe(Effect.option)
    return Option.isSome(decoded) ? decoded.value : []
  })
}
function recordArray(
  value: GatewayUnknownValue,
): Effect.Effect<ReadonlyArray<GatewayRecord>> {
  return Effect.gen(function* () {
    const decoded = yield* decodeRecordArrayOption(value).pipe(Effect.option)
    return Option.isSome(decoded)
      ? decoded.value.filter((item) => Object.keys(item).length > 0)
      : []
  })
}
function capabilityIdFor(pluginId: string, exportId: string) {
  return pluginCapabilitySpecifier({ pluginId, exportId })
}
function serviceImportSpecifierFor(pluginId: string, exportId: string) {
  return capabilityIdFor(pluginId, exportId)
}
function serviceSpaceImportFacets(
  metadata: GatewayRecord,
): Effect.Effect<ReadonlyArray<GatewayRecord>> {
  return Effect.gen(function* () {
    const explicitFacets = (yield* recordArray(metadata.capabilities)).filter(
      (provide) => provide.type === "space_import",
    )
    if (explicitFacets.length > 0) return explicitFacets
    const modulePath = stringField(metadata, "module")
    const exportName = stringField(metadata, "exportName")
    if (!modulePath || !exportName) return []
    return [
      {
        type: "space_import",
        id:
          stringField(metadata, "exportId") ||
          stringField(metadata, "providerId") ||
          stringField(metadata, "id") ||
          exportName,
        exportId:
          stringField(metadata, "exportId") ||
          stringField(metadata, "providerId") ||
          stringField(metadata, "id") ||
          exportName,
        ...(stringField(metadata, "specifier")
          ? { specifier: stringField(metadata, "specifier") }
          : {}),
        module: modulePath,
        exportName,
      },
    ]
  })
}
function spaceImportFacetSpecifier(input: {
  readonly facet: GatewayRecord
  readonly pluginId: string
  readonly exportId: string
}) {
  return Effect.gen(function* () {
    const canonical = yield* serviceImportSpecifierFor(
      input.pluginId,
      input.exportId,
    )
    const declared = stringField(input.facet, "specifier")
    if (declared && declared !== canonical) {
      return yield* Effect.fail(
        new Error(
          `Space import specifier "${declared}" is not the canonical full-digest identity "${canonical}".`,
        ),
      )
    }
    return canonical
  })
}
function serviceProvidesFor(input: {
  readonly facet: GatewayRecord
  readonly metadata: GatewayRecord
  readonly pluginId: string
  readonly exportId: string
  readonly modulePath: string
  readonly exportName: string
}) {
  return Effect.gen(function* () {
    const canonicalProvides = (yield* recordArray(
      input.metadata.capabilities,
    )).filter((provide) => provide.type !== "space_import")
    const specifier = yield* spaceImportFacetSpecifier({
      facet: input.facet,
      pluginId: input.pluginId,
      exportId: input.exportId,
    })
    return [
      ...canonicalProvides,
      {
        ...input.facet,
        type: "space_import",
        specifier,
        module: input.modulePath,
        exportName: input.exportName,
      },
    ]
  })
}
function serviceRequiresFor(metadata: GatewayRecord) {
  return Effect.gen(function* () {
    if (Array.isArray(metadata.requires)) return metadata.requires
    const requires: unknown[] = []
    for (const permission of yield* stringArray(
      metadata.requiredPermissions ?? metadata.permissions,
    )) {
      requires.push({ type: "permission", permission })
    }
    for (const connection of yield* unknownArray(
      metadata.requiredConnections,
    )) {
      const connectionId = yield* requiredConnectionId(connection)
      if (connectionId) {
        requires.push({ type: "connection", connectionId })
      }
    }
    return requires
  })
}
function serviceSettingsForm(input: {
  readonly facet: GatewayRecord
  readonly metadata: GatewayRecord
}) {
  return Effect.gen(function* () {
    const settings = yield* record(
      input.facet.settings ?? input.metadata.settings,
    )
    const form = yield* record(
      input.facet.settingsForm ??
        settings.form ??
        settings.settingsForm ??
        input.metadata.settingsForm,
    )
    return Object.keys(form).length > 0 ? form : null
  })
}
function serviceProviderId(input: {
  readonly metadata: GatewayRecord
  readonly exportId: string
  readonly capabilityId: string
}) {
  return (
    stringField(input.metadata, "providerId") ||
    stringField(input.metadata, "id") ||
    input.exportId ||
    input.capabilityId
  )
}
function metadataExportId(
  contribution: PluginArtifactContributionRecord,
): string {
  return (
    stringField(contribution.metadata, "exportId") ||
    stringField(contribution.metadata, "id") ||
    contribution.contributionId
  )
}
function publicCard(
  card: InternalSpaceImportCard,
): Effect.Effect<SpaceImportCard> {
  return Effect.gen(function* () {
    const { artifactRoot, artifactFingerprint, sourceOnly, ...rest } = card
    void artifactRoot
    void artifactFingerprint
    void sourceOnly
    return yield* decodeSpaceImportCard(rest).pipe(Effect.orDie)
  })
}
function requiredConnectionId(
  value: GatewayUnknownValue,
): Effect.Effect<string | null> {
  return Effect.gen(function* () {
    const decoded = yield* decodeStringOption(value).pipe(Effect.option)
    if (Option.isSome(decoded) && decoded.value.trim()) {
      return decoded.value.trim()
    }
    const item = yield* record(value)
    return (
      stringField(item, "appId") ||
      stringField(item, "connectionId") ||
      stringField(item, "id") ||
      null
    )
  })
}
function missingRequiredConnectionIds(input: {
  readonly requiredConnections: ReadonlyArray<unknown>
  readonly activeConnectionIds: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    return (yield* Effect.forEach(
      input.requiredConnections,
      requiredConnectionId,
    )).flatMap((id) => (id && !input.activeConnectionIds.has(id) ? [id] : []))
  })
}
function activeConnectionIdsForCurrentUser(
  appsOption: Option.Option<AppConnectionServiceApi>,
) {
  return Effect.gen(function* () {
    if (Option.isNone(appsOption)) return new Set<string>()
    const result = yield* appsOption.value
      .listConnections()
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.succeed({ connections: [] }),
        ),
      )
    return new Set(
      result.connections.flatMap((connection) =>
        connection.status === "active"
          ? [connection.appId, connection.id].filter(
              (value): value is string =>
                typeof value === "string" && value.trim().length > 0,
            )
          : [],
      ),
    )
  })
}
function statusWithAuth(input: {
  readonly baseStatus: Exclude<SpaceImportStatus, "missing_auth">
  readonly requiredConnections: ReadonlyArray<unknown>
  readonly activeConnectionIds: ReadonlySet<string>
}): Effect.Effect<SpaceImportStatus> {
  return Effect.gen(function* () {
    if (
      input.baseStatus === "active" &&
      (yield* missingRequiredConnectionIds({
        requiredConnections: input.requiredConnections,
        activeConnectionIds: input.activeConnectionIds,
      })).length > 0
    ) {
      return "missing_auth"
    }
    return input.baseStatus
  })
}
function cardsFromServiceContribution(input: {
  readonly contribution: PluginArtifactContributionRecord
  readonly artifact: PluginArtifactRecord
  readonly activeConnectionIds: ReadonlySet<string>
  readonly baseStatus?: Exclude<SpaceImportStatus, "missing_auth">
  readonly plugin?: SpaceImportPluginSummary
}) {
  return Effect.gen(function* () {
    const metadata = input.contribution.metadata
    const pluginManifest = yield* record(input.artifact.manifest)
    const artifactSourceType = stringField(
      yield* record(input.artifact),
      "sourceType",
    )
    const baseStatus =
      input.baseStatus ??
      (input.artifact.status === "active" ? "active" : "installed")
    const pluginId =
      input.artifact.pluginId || stringField(pluginManifest, "id")
    if (!pluginId) return []
    return (yield* Effect.forEach(
      yield* serviceSpaceImportFacets(metadata),
      (facet) =>
        Effect.gen(function* () {
          const rawExportId =
            stringField(facet, "id") ||
            stringField(facet, "exportId") ||
            metadataExportId(input.contribution)
          if (!rawExportId) return []
          const specifier = yield* spaceImportFacetSpecifier({
            facet,
            pluginId,
            exportId: rawExportId,
          })
          const exportId = rawExportId
          const modulePath = stringField(facet, "module")
          const exportName = stringField(facet, "exportName")
          if (!exportId || !modulePath || !exportName) return []
          const capabilityId = yield* capabilityIdFor(pluginId, exportId)
          const requiredConnections = yield* unknownArray(
            facet.requiredConnections ?? metadata.requiredConnections,
          )
          const requiredPermissions = yield* stringArray(
            facet.requiredPermissions ??
              facet.permissions ??
              metadata.requiredPermissions ??
              metadata.permissions,
          )
          const bundleManifest = yield* record(metadata.bundleManifest)
          const bundleVersion =
            stringField(pluginManifest, "version") ||
            stringField(bundleManifest, "version")
          const mergedMetadata = {
            ...metadata,
            ...facet,
            requiredPermissions,
            requiredConnections,
          }
          const normalizedFacet = {
            ...facet,
            type: "space_import",
            specifier,
            module: modulePath,
            exportName,
          }
          const displayName =
            stringField(facet, "displayName") ||
            stringField(metadata, "displayName") ||
            titleFromIdentifier(exportId)
          const description =
            stringField(facet, "description") ||
            stringField(metadata, "description") ||
            null
          const requires = yield* serviceRequiresFor(mergedMetadata)
          const provides = yield* serviceProvidesFor({
            facet: normalizedFacet,
            metadata,
            pluginId,
            exportId,
            modulePath,
            exportName,
          })
          const providerMetadata: GatewayRecord = {
            pluginId,
            exportId,
            bundleId: pluginId,
          }
          if (bundleVersion) providerMetadata.bundleVersion = bundleVersion
          if (Object.keys(bundleManifest).length > 0) {
            providerMetadata.bundleManifest = bundleManifest
          }
          if (artifactSourceType) {
            providerMetadata.packageSourceType = artifactSourceType
          }
          const card: InternalSpaceImportCard = {
            serviceId: capabilityId,
            cardId: capabilityId,
            capabilityId,
            pluginId,
            exportId,
            specifier,
            provides,
            requires,
            module: modulePath,
            exportName,
            displayName,
            description,
            settingsForm: yield* serviceSettingsForm({ facet, metadata }),
            providerId: serviceProviderId({
              metadata,
              exportId,
              capabilityId,
            }),
            providerSettings: yield* serviceSettingsForm({ facet, metadata }),
            providerMetadata,
            blockKinds: yield* stringArray(
              facet.blockKinds ?? metadata.blockKinds,
            ),
            tags: yield* stringArray(facet.tags ?? metadata.tags),
            examples: yield* unknownArray(facet.examples ?? metadata.examples),
            inputSchema: facet.inputSchema ?? metadata.inputSchema,
            outputSchema: facet.outputSchema ?? metadata.outputSchema,
            requiredPermissions,
            requiredConnections,
            snippetTemplate:
              stringField(facet, "snippetTemplate") ||
              stringField(metadata, "snippetTemplate") ||
              stringField(facet, "snippet") ||
              stringField(metadata, "snippet") ||
              null,
            sourceOnly:
              facet.sourceOnly === true || metadata.sourceOnly === true,
            status: yield* statusWithAuth({
              baseStatus,
              requiredConnections,
              activeConnectionIds: input.activeConnectionIds,
            }),
            plugin: input.plugin ?? {
              pluginId,
              displayName:
                stringField(pluginManifest, "displayName") ||
                titleFromIdentifier(pluginId),
              description: stringField(pluginManifest, "description") || null,
              installed: true,
              sourceRef: stringField(input.artifact, "pluginKey"),
            },
            artifactRoot: input.artifact.artifactRoot ?? undefined,
            artifactFingerprint: input.artifact.artifactFingerprint,
          }
          return [card]
        }),
    )).flat()
  })
}
function contributionCapabilityCards(input: {
  readonly activeConnectionIds: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const contributionIndex = yield* PluginContributionIndex
    const [providerContributions, artifacts] = yield* Effect.all([
      contributionIndex.listContributions({
        contributionKind: "provider",
      }),
      contributionIndex.listActiveArtifacts(),
    ])
    const artifactsByKey = new Map(
      artifacts.map((artifact) => [artifact.artifactKey, artifact]),
    )
    return (yield* Effect.forEach(providerContributions, (contribution) => {
      const artifact = artifactsByKey.get(contribution.artifactKey)
      if (!artifact) return Effect.succeed([])
      return cardsFromServiceContribution({
        contribution,
        artifact,
        activeConnectionIds: input.activeConnectionIds,
      })
    })).flat()
  })
}
function cardsFromBundledPlugin(input: {
  readonly plugin: GatewayIncludedPlugin
  readonly activeConnectionIds: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const metadata = yield* record(input.plugin.sourceMetadata)
    const artifactRoot =
      stringField(metadata, "artifactRoot") ||
      stringField(metadata, "managedPackageRoot")
    const artifactFingerprint =
      stringField(metadata, "artifactFingerprint") || input.plugin.cacheVersion
    if (!artifactRoot || !artifactFingerprint) return []
    const pluginKey =
      input.plugin.pluginKey || `${input.plugin.pluginId}@product-bundled`
    const artifactKey = `${pluginKey}:${artifactFingerprint}`
    const artifact: PluginArtifactRecord = {
      artifactKey,
      pluginKey,
      pluginId: input.plugin.pluginId,
      artifactRoot,
      entrypoint:
        stringField(yield* record(input.plugin.pluginJson), "entrypoint") ||
        "dist/index.mjs",
      artifactFingerprint,
      manifest: yield* record(input.plugin.pluginJson),
      contributions: yield* record(metadata.contributions),
      integrity: yield* record(metadata.integrity),
      status: "active",
      product: true,
      pinnedIn: [],
    }
    const contributionCards = yield* Effect.forEach(
      input.plugin.capabilities?.providers ?? [],
      (service, index) =>
        Effect.gen(function* () {
          const serviceRecord = yield* record(service)
          const contribution: PluginArtifactContributionRecord = {
            recordId: `${artifactKey}:provider:${index}`,
            artifactKey,
            pluginKey,
            contributionKind: "provider",
            contributionId:
              stringField(serviceRecord, "providerId") || `${index}`,
            metadata: Option.getOrElse(
              Schema.decodeUnknownOption(GatewayJsonObjectSchema)(
                serviceRecord,
              ),
              () => ({}),
            ),
          }
          return yield* cardsFromServiceContribution({
            contribution,
            artifact,
            activeConnectionIds: input.activeConnectionIds,
          })
        }),
    )
    return contributionCards.flat()
  })
}
function uniqueCardsByCapability(
  cards: ReadonlyArray<InternalSpaceImportCard>,
): ReadonlyArray<InternalSpaceImportCard> {
  const seen = new Set<string>()
  return cards.filter((card) => {
    if (seen.has(card.capabilityId)) return false
    seen.add(card.capabilityId)
    return true
  })
}
function rankCapability(card: SpaceImportCard, normalizedQuery: string) {
  if (!normalizedQuery) return 1
  const fields = [
    card.capabilityId,
    card.pluginId,
    card.exportId,
    card.displayName,
    card.description ?? "",
    card.specifier,
    ...card.tags,
    ...card.blockKinds,
  ].map((field) => field.toLowerCase())
  if (fields.some((field) => field === normalizedQuery)) return 100
  if (fields.some((field) => field.startsWith(normalizedQuery))) return 50
  if (fields.some((field) => field.includes(normalizedQuery))) return 10
  return 0
}
function allCapabilityCards(
  appsOption: Option.Option<AppConnectionServiceApi>,
) {
  return Effect.gen(function* () {
    const activeConnectionIds =
      yield* activeConnectionIdsForCurrentUser(appsOption)
    return uniqueCardsByCapability(
      yield* contributionCapabilityCards({ activeConnectionIds }),
    )
  })
}
function inspectCapabilityId(input: string) {
  return Effect.sync(() => decodeURIComponent(input))
}
function searchCards(
  input: SpaceImportSearchInput = {},
  appsOption: Option.Option<AppConnectionServiceApi>,
) {
  return Effect.gen(function* () {
    const query = input.query?.trim().toLowerCase() ?? ""
    const includeSourceOnly = Boolean(input.activeOnly) && query.length === 0
    const ranked = (yield* allCapabilityCards(appsOption))
      .filter((card) => includeSourceOnly || !card.sourceOnly)
      .map((card) => ({
        card,
        rank: rankCapability(card, query),
      }))
      .filter((entry) => !query || entry.rank > 0)
      .sort((left, right) => {
        if (right.rank !== left.rank) return right.rank - left.rank
        const statusOrder = ["active", "installed", "missing_auth", "available"]
        const leftStatus = statusOrder.indexOf(left.card.status)
        const rightStatus = statusOrder.indexOf(right.card.status)
        if (leftStatus !== rightStatus) return leftStatus - rightStatus
        return left.card.displayName.localeCompare(right.card.displayName)
      })
    return yield* Effect.forEach(ranked, (entry) => publicCard(entry.card))
  })
}
function inspectCard(
  serviceId: string,
  appsOption: Option.Option<AppConnectionServiceApi>,
) {
  return Effect.gen(function* () {
    const normalized = yield* inspectCapabilityId(serviceId)
    return (
      (yield* allCapabilityCards(appsOption)).find(
        (candidate) =>
          candidate.serviceId === normalized ||
          candidate.providerId === normalized ||
          candidate.capabilityId === normalized ||
          candidate.specifier === normalized,
      ) ?? null
    )
  })
}
function resolveCatalogImport(
  input: {
    readonly personId: string
    readonly specifier: string
    readonly spaceSlug?: string | null
  },
  appsOption: Option.Option<AppConnectionServiceApi>,
) {
  return Effect.gen(function* () {
    if (!isPluginCapabilitySpecifier(input.specifier)) {
      return yield* Effect.fail(
        new Error(
          `Invalid space import "${input.specifier}". Use the canonical catalog specifier.`,
        ),
      )
    }
    const card =
      (yield* allCapabilityCards(appsOption)).find(
        (candidate) => candidate.specifier === input.specifier,
      ) ?? null
    if (!card) {
      return yield* Effect.fail(
        new Error(`Space import "${input.specifier}" is not available`),
      )
    }
    const capabilityId = card.capabilityId
    if (card.status !== "active") {
      return yield* Effect.fail(
        new Error(
          `Space import "${capabilityId}" is ${card.status}; enable the plugin and required auth before applying the draft.`,
        ),
      )
    }
    if (!card.artifactRoot || !card.artifactFingerprint) {
      return yield* Effect.fail(
        new Error(
          `Space import "${capabilityId}" is missing a prepared artifact`,
        ),
      )
    }
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const moduleFilePath = path.resolve(card.artifactRoot, card.module)
    const relativePath = path.relative(card.artifactRoot, moduleFilePath)
    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      return yield* Effect.fail(
        new Error(
          `Space import "${capabilityId}" resolves outside its artifact`,
        ),
      )
    }
    const stat = yield* fileSystem
      .stat(moduleFilePath)
      .pipe(
        Effect.mapError(
          () =>
            new Error(
              `Space import "${capabilityId}" is missing module "${card.module}"`,
            ),
        ),
      )
    if (stat.type !== "File") {
      return yield* Effect.fail(
        new Error(`Space import "${capabilityId}" module is not a file`),
      )
    }
    return {
      card: yield* publicCard(card),
      artifactRoot: card.artifactRoot,
      artifactFingerprint: card.artifactFingerprint,
      moduleFilePath,
      exportName: card.exportName,
    }
  })
}
export const spaceServiceCatalogLayer = Layer.effect(
  SpaceServiceCatalog,
  Effect.gen(function* () {
    const appConnections = yield* Effect.serviceOption(AppConnectionService)
    const catalogDependencies = Layer.mergeAll(
      Layer.succeed(FileSystem, yield* FileSystem),
      Layer.succeed(Path, yield* Path),
      Layer.succeed(PluginContributionIndex, yield* PluginContributionIndex),
      Layer.succeed(
        ProductDistributionService,
        yield* ProductDistributionService,
      ),
      Layer.succeed(
        GatewayRuntimePlanContext,
        yield* GatewayRuntimePlanContext,
      ),
      Layer.succeed(UsersAuthService, yield* UsersAuthService),
    )
    return SpaceServiceCatalog.of({
      search: (input = {}) =>
        Effect.map(searchCards(input, appConnections), (services) => ({
          services,
        })).pipe(Effect.provide(catalogDependencies)),
      inspect: (serviceId) =>
        Effect.gen(function* () {
          const service = yield* inspectCard(serviceId, appConnections)
          return { service: service ? yield* publicCard(service) : null }
        }).pipe(Effect.provide(catalogDependencies)),
      resolveSpecifier: (input) =>
        resolveCatalogImport(input, appConnections).pipe(
          Effect.provide(catalogDependencies),
        ),
    })
  }),
)

export function productPreparedCapabilityCards(
  plugins: ReadonlyArray<GatewayPlugin>,
) {
  return Effect.map(
    Effect.forEach(plugins, (plugin) =>
      cardsFromBundledPlugin({
        plugin,
        activeConnectionIds: new Set<string>(),
      }),
    ),
    (cards) => cards.flat().filter((card) => card.status === "active"),
  )
}
