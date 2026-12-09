import {
  type GatewayJsonObject,
  GatewayJsonObjectSchema,
  type GatewayRecord,
} from "@outer/gate/contracts/common"
import { Context, Effect, Layer, Option, Schema } from "effect"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"
import {
  LoadedPlugins,
  type LoadedPlugin,
} from "#outer/plugins/loaded-plugins-service"
import { CurrentPluginScope, selectForScope } from "#outer/plugins/plugin-scope"
import type { PluginPinPlace } from "#outer/plugins/runtime-source-schema"

export type PluginArtifactRecord = {
  readonly artifactKey: string
  readonly pluginKey: string
  readonly pluginId: string
  readonly artifactRoot: string
  readonly entrypoint: string
  readonly artifactFingerprint: string
  readonly manifest: GatewayRecord
  readonly contributions: GatewayRecord
  readonly integrity: GatewayRecord
  readonly status: "active"
  readonly product: boolean
  readonly pinnedIn: ReadonlyArray<PluginPinPlace>
}

export type PluginArtifactContributionRecord = {
  readonly recordId: string
  readonly artifactKey: string
  readonly pluginKey: string
  readonly contributionKind: string
  readonly contributionId: string
  readonly metadata: GatewayJsonObject
}

const decodeGatewayJsonObjectOption = Schema.decodeUnknownOption(
  GatewayJsonObjectSchema,
)
const isString = Schema.is(Schema.String)

function firstStringField(
  metadata: GatewayJsonObject,
  keys: ReadonlyArray<string>,
): string | null {
  for (const key of keys) {
    const value = metadata[key]
    if (isString(value) && value.trim()) return value.trim()
  }
  return null
}

function appendContributionRecord(input: {
  readonly records: PluginArtifactContributionRecord[]
  readonly pluginKey: string
  readonly artifactKey: string
  readonly contributionKind: string
  readonly contributionId: string
  readonly metadata: GatewayJsonObject
}) {
  input.records.push({
    recordId: `${input.artifactKey}:${input.contributionKind}:${input.contributionId}`,
    artifactKey: input.artifactKey,
    pluginKey: input.pluginKey,
    contributionKind: input.contributionKind,
    contributionId: input.contributionId,
    metadata: input.metadata,
  })
}

function pluginArtifactContributionRecords(input: {
  readonly pluginKey: string
  readonly artifactKey: string
  readonly artifact: Pick<PluginArtifact, "manifest" | "contributions">
}): ReadonlyArray<PluginArtifactContributionRecord> {
  const contributes = input.artifact.contributions["contributes"]
  const records: PluginArtifactContributionRecord[] = []
  for (const provider of contributes.providers ?? []) {
    const metadata = decodeGatewayJsonObjectOption(provider)
    if (Option.isNone(metadata)) continue
    appendContributionRecord({
      records,
      pluginKey: input.pluginKey,
      artifactKey: input.artifactKey,
      contributionKind: "provider",
      contributionId: provider.providerId,
      metadata: metadata.value,
    })
  }
  for (const provider of contributes.infrastructureHostProviders ?? []) {
    const metadata = decodeGatewayJsonObjectOption(provider)
    if (Option.isNone(metadata)) continue
    const contributionId = firstStringField(metadata.value, [
      "providerId",
      "id",
    ])
    if (!contributionId) continue
    appendContributionRecord({
      records,
      pluginKey: input.pluginKey,
      artifactKey: input.artifactKey,
      contributionKind: "infrastructure_host_provider",
      contributionId,
      metadata: metadata.value,
    })
  }
  for (const driver of contributes.placeDrivers ?? []) {
    const metadata = decodeGatewayJsonObjectOption(driver)
    if (Option.isNone(metadata)) continue
    const contributionId = firstStringField(metadata.value, ["providerId"])
    if (!contributionId) continue
    appendContributionRecord({
      records,
      pluginKey: input.pluginKey,
      artifactKey: input.artifactKey,
      contributionKind: "place_driver",
      contributionId,
      metadata: metadata.value,
    })
  }
  if (contributes.settings) {
    const metadata = decodeGatewayJsonObjectOption(contributes.settings)
    if (Option.isSome(metadata)) {
      appendContributionRecord({
        records,
        pluginKey: input.pluginKey,
        artifactKey: input.artifactKey,
        contributionKind: "settings",
        contributionId: input.artifact.manifest.id,
        metadata: metadata.value,
      })
    }
  }
  return records
}

const decodeRecord = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown),
)

function artifactRecordOf(plugin: LoadedPlugin): PluginArtifactRecord {
  return {
    artifactKey: `${plugin.pluginKey}:${plugin.fingerprint}`,
    pluginKey: plugin.pluginKey,
    pluginId: plugin.pluginId,
    artifactRoot: plugin.root,
    entrypoint: plugin.artifact.manifest.entrypoint,
    artifactFingerprint: plugin.fingerprint,
    manifest: decodeRecord(plugin.artifact.manifest),
    contributions: decodeRecord(plugin.artifact.contributions),
    integrity: decodeRecord(plugin.artifact.integrity),
    status: "active",
    product: plugin.product,
    pinnedIn: plugin.places,
  }
}

function contributionRecordsOf(plugin: LoadedPlugin) {
  return pluginArtifactContributionRecords({
    pluginKey: plugin.pluginKey,
    artifactKey: `${plugin.pluginKey}:${plugin.fingerprint}`,
    artifact: plugin.artifact,
  })
}

export type PluginContributionIndexApi = {
  readonly listActiveArtifacts: (input?: {
    readonly pluginKey?: string
    readonly pluginId?: string
  }) => Effect.Effect<ReadonlyArray<PluginArtifactRecord>>
  readonly listContributions: (input?: {
    readonly artifactKey?: string
    readonly pluginKey?: string
    readonly contributionKind?: string
  }) => Effect.Effect<ReadonlyArray<PluginArtifactContributionRecord>>
  readonly findContribution: (input: {
    readonly contributionKind: string
    readonly contributionId: string
  }) => Effect.Effect<PluginArtifactContributionRecord | null>
}

export class PluginContributionIndex extends Context.Service<
  PluginContributionIndex,
  PluginContributionIndexApi
>()("@outer/distro/PluginContributionIndex") {}

const scopedLoadedPlugins = Effect.gen(function* () {
  const loaded = yield* (yield* LoadedPlugins).current
  const scope = yield* CurrentPluginScope
  return scope === null
    ? loaded.plugins
    : selectForScope(loaded.plugins, {
        scope,
        pluginId: (plugin) => plugin.pluginId,
        places: (plugin) => plugin.places,
      })
})

export const pluginContributionIndexLayer = Layer.effect(
  PluginContributionIndex,
  Effect.gen(function* () {
    const loaded = yield* LoadedPlugins
    const plugins = scopedLoadedPlugins.pipe(
      Effect.provideService(LoadedPlugins, loaded),
    )
    const contributions = plugins.pipe(
      Effect.map((current) => current.flatMap(contributionRecordsOf)),
    )
    return PluginContributionIndex.of({
      listActiveArtifacts: (input = {}) =>
        plugins.pipe(
          Effect.map((current) =>
            current
              .filter(
                (plugin) =>
                  (input.pluginKey === undefined ||
                    plugin.pluginKey === input.pluginKey) &&
                  (input.pluginId === undefined ||
                    plugin.pluginId === input.pluginId),
              )
              .map(artifactRecordOf),
          ),
        ),
      listContributions: (input = {}) =>
        contributions.pipe(
          Effect.map((records) =>
            records.filter(
              (record) =>
                (input.artifactKey === undefined ||
                  record.artifactKey === input.artifactKey) &&
                (input.pluginKey === undefined ||
                  record.pluginKey === input.pluginKey) &&
                (input.contributionKind === undefined ||
                  record.contributionKind === input.contributionKind),
            ),
          ),
        ),
      findContribution: (input) =>
        contributions.pipe(
          Effect.map(
            (records) =>
              records.find(
                (record) =>
                  record.contributionKind === input.contributionKind &&
                  record.contributionId === input.contributionId,
              ) ?? null,
          ),
        ),
    })
  }),
)
