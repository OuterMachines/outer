import type { GatewayJsonValue, SpaceCompileDiagnostic } from "@outer/gate"
import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import { type FileSystem as FileSystemApi, FileSystem } from "effect/FileSystem"
import { type Path as PathApi, Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import {
  PluginRuntimeLogger,
  PluginRuntimeLoggerLive,
} from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import {
  FutureCompatibilityDiagnosticError,
  pluginArtifactManifestFutureCompatibilityDiagnostics,
} from "#outer/plugins/future-compatibility-diagnostics"
import {
  type PluginArtifact,
  PluginArtifactManifestSchema,
  PluginContributionsSchema,
  PluginIntegritySchema,
} from "#outer/plugins/artifact-schemas"
import {
  isSourcePluginFolder,
  readSourcePluginArtifact,
} from "#outer/plugins/source-plugin-artifact"

const PLUGIN_ARTIFACT_MANIFEST_FILENAME = "plugin.json"
const PLUGIN_ARTIFACT_CONTRIBUTIONS_FILENAME = "contributions.json"
const PLUGIN_ARTIFACT_INTEGRITY_FILENAME = "integrity.json"

type PluginArtifactReadError = Error | PlatformError

type PluginArtifactReaderApi = {
  readonly read: (input: {
    readonly artifactRoot: string
  }) => Effect.Effect<
    PluginArtifact,
    PluginArtifactReadError,
    FileSystemApi | PathApi
  >
}

export class PluginArtifactReader extends EffectContext.Service<
  PluginArtifactReader,
  PluginArtifactReaderApi
>()("@outer/distro/PluginArtifactReader") {}

function readArtifactJson<S extends Schema.Top>(input: {
  readonly filePath: string
  readonly label: string
  readonly schema: S
  readonly futureCompatibilityDiagnostics?: (
    value: GatewayJsonValue,
  ) => ReadonlyArray<SpaceCompileDiagnostic>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const raw = yield* fileSystem.readFileString(input.filePath)
    const rawValue = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GatewayJsonValueSchema),
    )(raw).pipe(
      Effect.mapError(
        (cause) => new Error(`Invalid ${input.label}.`, { cause }),
      ),
    )
    const diagnostics = input.futureCompatibilityDiagnostics?.(rawValue) ?? []
    if (diagnostics.length > 0) {
      return yield* Effect.fail(
        new FutureCompatibilityDiagnosticError(diagnostics),
      )
    }
    const value = yield* Schema.decodeUnknownEffect(input.schema)(
      rawValue,
    ).pipe(
      Effect.mapError(
        (error) =>
          new Error(
            `Invalid ${input.label}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
      ),
    )
    return { raw, value }
  })
}

const pluginArtifactReaderLayer = Layer.effect(
  PluginArtifactReader,
  Effect.gen(function* () {
    const runtimeLogger = yield* PluginRuntimeLogger
    return PluginArtifactReader.of({
      read: (input) =>
        Effect.gen(function* () {
          const path = yield* Path
          const rootPath = path.resolve(input.artifactRoot)
          const manifest = yield* readArtifactJson({
            filePath: path.join(rootPath, PLUGIN_ARTIFACT_MANIFEST_FILENAME),
            label: PLUGIN_ARTIFACT_MANIFEST_FILENAME,
            schema: PluginArtifactManifestSchema,
            futureCompatibilityDiagnostics: (value) =>
              pluginArtifactManifestFutureCompatibilityDiagnostics(value),
          })
          const contributions = yield* readArtifactJson({
            filePath: path.join(
              rootPath,
              PLUGIN_ARTIFACT_CONTRIBUTIONS_FILENAME,
            ),
            label: PLUGIN_ARTIFACT_CONTRIBUTIONS_FILENAME,
            schema: PluginContributionsSchema,
          })
          const integrity = yield* readArtifactJson({
            filePath: path.join(rootPath, PLUGIN_ARTIFACT_INTEGRITY_FILENAME),
            label: PLUGIN_ARTIFACT_INTEGRITY_FILENAME,
            schema: PluginIntegritySchema,
          })
          return {
            rootPath,
            manifest: manifest.value,
            contributions: contributions.value,
            integrity: integrity.value,
            raw: {
              manifest: manifest.raw,
              contributions: contributions.raw,
              integrity: integrity.raw,
            },
          }
        }).pipe(
          Effect.tap((artifact) =>
            runtimeLogger.info({
              phase: "artifact.read",
              pluginId: artifact.manifest.id,
              artifactFingerprint: artifact.integrity.artifactFingerprint,
              artifactRoot: artifact.rootPath,
              entrypoint: artifact.manifest.entrypoint,
            }),
          ),
          Effect.tapError((error) =>
            runtimeLogger.error({
              phase: "artifact.read",
              artifactRoot: input.artifactRoot,
              errorMessage:
                error instanceof Error ? error.message : String(error),
            }),
          ),
        ),
    })
  }),
)

export function readPluginArtifact(input: {
  readonly artifactRoot: string
  readonly expectedFingerprint?: string
}) {
  return Effect.gen(function* () {
    if (yield* isSourcePluginFolder(input.artifactRoot))
      return (yield* readSourcePluginArtifact(input.artifactRoot, input))
        .artifact
    const reader = yield* PluginArtifactReader
    return yield* reader.read({ artifactRoot: input.artifactRoot })
  }).pipe(
    Effect.provide(pluginArtifactReaderLayer),
    Effect.provide(PluginRuntimeLoggerLive),
  )
}
