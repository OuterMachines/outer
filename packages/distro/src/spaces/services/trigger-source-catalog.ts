import {
  canonicalTriggerSurfaceJson,
  type PreparedTriggerSurfaceContribution,
  type ProviderSurfaceHandshake,
  type TriggerSource,
} from "@outer/services/trigger"
import { Data, Effect } from "effect"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"

export type StaticTriggerSourceAvailability =
  | "host"
  | "installed"
  | "installable"

export type StaticTriggerSourceCatalogEntry = {
  readonly source: TriggerSource
  readonly surfaceFingerprint: string
  readonly payloadSchemaFingerprint: string
  readonly contributionFingerprint: string
  readonly availability: StaticTriggerSourceAvailability
  readonly publisher: {
    readonly kind: "host" | "plugin"
    readonly id: string
    readonly artifactFingerprint?: string
  }
}

type TriggerSourceRealization = {
  readonly bundle: string
  readonly event: string
  readonly artifactFingerprint: string
  readonly runtimeGeneration: number
  readonly state: "realized" | "refused"
}

export class TriggerSourceCatalogError extends Data.TaggedError(
  "TriggerSourceCatalogError",
)<{
  readonly code: "integrity_mismatch" | "source_collision"
  readonly message: string
}> {}

function sourceKey(source: {
  readonly bundle: string
  readonly event: string
}) {
  return `${source.bundle}\0${source.event}`
}

function entriesFromPrepared(input: {
  readonly prepared: PreparedTriggerSurfaceContribution
  readonly availability: StaticTriggerSourceAvailability
  readonly publisher: StaticTriggerSourceCatalogEntry["publisher"]
}) {
  const fingerprints = new Map(
    input.prepared.sourceFingerprints.map((source) => [
      sourceKey(source),
      source,
    ]),
  )
  return input.prepared.contribution.sources.map((source) => ({
    source,
    surfaceFingerprint: fingerprints.get(sourceKey(source))!.surfaceFingerprint,
    payloadSchemaFingerprint: fingerprints.get(sourceKey(source))!
      .payloadSchemaFingerprint,
    contributionFingerprint: input.prepared.contributionFingerprint,
    availability: input.availability,
    publisher: input.publisher,
  }))
}

function preparedFromArtifact(artifact: PluginArtifact) {
  const contributed = artifact.contributions.contributes.triggerSurface
  const integrity = artifact.integrity.triggerSurface
  if (!contributed && !integrity) return null
  if (
    !contributed ||
    !integrity ||
    canonicalTriggerSurfaceJson(contributed) !==
      canonicalTriggerSurfaceJson(integrity)
  ) {
    throw new TriggerSourceCatalogError({
      code: "integrity_mismatch",
      message: `Plugin ${artifact.manifest.id} trigger surface differs between contributions and integrity.`,
    })
  }
  return contributed
}

export function compileStaticTriggerSourceCatalog(input: {
  readonly installed: ReadonlyArray<PluginArtifact>
  readonly installable: ReadonlyArray<PluginArtifact>
  readonly host: ReadonlyArray<{
    readonly hostId: string
    readonly prepared: PreparedTriggerSurfaceContribution
  }>
  readonly handshakes?: ReadonlyArray<ProviderSurfaceHandshake>
  readonly refusedRealizations?: ReadonlyArray<TriggerSourceRealization>
}) {
  return Effect.try({
    try: () => {
      const bySource = new Map<string, StaticTriggerSourceCatalogEntry>()
      const add = (entry: StaticTriggerSourceCatalogEntry) => {
        const key = sourceKey(entry.source)
        const current = bySource.get(key)
        if (
          current &&
          current.surfaceFingerprint !== entry.surfaceFingerprint &&
          current.availability === entry.availability
        ) {
          throw new TriggerSourceCatalogError({
            code: "source_collision",
            message: `Trigger source ${entry.source.bundle}/${entry.source.event} has conflicting static surfaces.`,
          })
        }
        const rank = { installable: 0, installed: 1, host: 2 } as const
        if (!current || rank[entry.availability] >= rank[current.availability])
          bySource.set(key, entry)
      }
      for (const artifact of input.installable) {
        const prepared = preparedFromArtifact(artifact)
        if (!prepared) continue
        for (const entry of entriesFromPrepared({
          prepared,
          availability: "installable",
          publisher: {
            kind: "plugin",
            id: artifact.manifest.id,
            artifactFingerprint: artifact.integrity.artifactFingerprint,
          },
        }))
          add(entry)
      }
      for (const artifact of input.installed) {
        const prepared = preparedFromArtifact(artifact)
        if (!prepared) continue
        for (const entry of entriesFromPrepared({
          prepared,
          availability: "installed",
          publisher: {
            kind: "plugin",
            id: artifact.manifest.id,
            artifactFingerprint: artifact.integrity.artifactFingerprint,
          },
        }))
          add(entry)
      }
      for (const host of input.host) {
        for (const entry of entriesFromPrepared({
          prepared: host.prepared,
          availability: "host",
          publisher: { kind: "host", id: host.hostId },
        }))
          add(entry)
      }
      const realizations: TriggerSourceRealization[] = [
        ...(input.refusedRealizations ?? []),
        ...(input.handshakes ?? []).flatMap((handshake) =>
          handshake.sources.map((source) => ({
            bundle: source.bundle,
            event: source.event,
            artifactFingerprint: handshake.artifactFingerprint,
            runtimeGeneration: handshake.runtimeGeneration,
            state: "realized" as const,
          })),
        ),
      ]
      return {
        sources: [...bySource.values()].sort((left, right) =>
          sourceKey(left.source).localeCompare(sourceKey(right.source)),
        ),
        realizations: realizations.sort((left, right) =>
          sourceKey(left).localeCompare(sourceKey(right)),
        ),
      }
    },
    catch: (cause) =>
      cause instanceof TriggerSourceCatalogError
        ? cause
        : new TriggerSourceCatalogError({
            code: "integrity_mismatch",
            message: cause instanceof Error ? cause.message : String(cause),
          }),
  })
}
