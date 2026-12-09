/**
 * T405 — cold-activation latency benchmark.
 *
 * Measures the first-prompt activation costs the prewarm-as-cache policy
 * can and cannot remove, per configured
 * plugin provider:
 *
 *   1. provider process spawn: plugin artifact host spawn + plugin load,
 *      cold (fresh scope) vs prewarmed (scope already loaded)
 *
 * Run with:
 *
 *   node --conditions=development --import tsx \
 *     packages/distro/src/benchmarks/cold-activation-latency.ts \
 *     <product-benchmark-config.json> [iterations]
 */
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Clock, Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  PluginArtifactHost,
  pluginArtifactHostLayer,
  pluginArtifactScopeKey,
} from "../runtime/services/plugin-runtime/artifact-host.js"

const BENCH_USER_ID = "bench-cold-activation"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const ColdActivationBenchmarkConfigSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.cold-activation-benchmark.v1"),
  distributionFile: NonEmptyString,
  distributionRoot: NonEmptyString,
  providers: Schema.Array(
    Schema.Struct({
      pluginId: NonEmptyString,
      providerId: NonEmptyString,
      artifactRoot: NonEmptyString,
    }),
  ),
})
type ColdActivationBenchmarkConfig = Schema.Schema.Type<
  typeof ColdActivationBenchmarkConfigSchema
>
type BenchProvider = ColdActivationBenchmarkConfig["providers"][number]

function quantile(samples: ReadonlyArray<number>, q: number): number {
  if (samples.length === 0) return Number.NaN
  const sorted = [...samples].sort((left, right) => left - right)
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(q * sorted.length) - 1),
  )
  return sorted[index] ?? Number.NaN
}

function stats(samples: ReadonlyArray<number>) {
  return {
    n: samples.length,
    p50: Number(quantile(samples, 0.5).toFixed(1)),
    p95: Number(quantile(samples, 0.95).toFixed(1)),
    min: Number(Math.min(...samples).toFixed(1)),
    max: Number(Math.max(...samples).toFixed(1)),
  }
}

function timed<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    yield* effect
    const finishedAt = yield* Clock.currentTimeMillis
    return finishedAt - startedAt
  })
}

function benchSource(input: {
  readonly provider: BenchProvider
  readonly artifactRoot: string
}): GatewayPluginArtifactRuntimeSource {
  return {
    sourceKind: "artifact",
    pluginId: input.provider.pluginId,
    pluginKey: `${input.provider.pluginId}@bench`,
    artifactRoot: input.artifactRoot,
    entrypoint: "dist/index.mjs",
    artifactFingerprint: `bench:${input.provider.pluginId}`,
    activationEvents: [],
    permissions: [],
    auxiliaryInstallables: [],
    serviceSettings: null,
    userSettings: null,
    providers: [
      {
        id: input.provider.pluginId,
        capabilities: [
          {
            type: "workspace_provider",
            providerId: input.provider.providerId,
            serviceId: input.provider.pluginId,
          },
        ],
      },
    ],
  }
}

function prewarmContext(input: { readonly provider: BenchProvider }) {
  return {
    personId: BENCH_USER_ID,
    spaceSlug: "main",
    pluginId: input.provider.pluginId,
    serviceSettings: null,
    userSettings: null,
    config: null,
  }
}

/** 1. Provider process spawn: host spawn + plugin artifact load. */
function benchHostLoad(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly provider: BenchProvider
  readonly iterations: number
}) {
  return Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    const cold: number[] = []
    for (let index = 0; index < input.iterations; index += 1) {
      const scopeKey = `${pluginArtifactScopeKey({
        scope: "user",
        personId: BENCH_USER_ID,
      })}:cold:${input.provider.pluginId}:${index}`
      cold.push(
        yield* timed(
          host.prewarm({
            source: input.source,
            scopeKey,
            demand: {
              kind: "model_provider",
              pluginKey: input.source.pluginKey ?? input.source.pluginId,
              demandRevision: `benchmark-cold:${input.provider.pluginId}:${index}`,
            },
            context: prewarmContext(input),
          }),
        ),
      )
      yield* host.closeScope({ scopeKey })
    }

    const warmScopeKey = `${pluginArtifactScopeKey({
      scope: "user",
      personId: BENCH_USER_ID,
    })}:warm:${input.provider.pluginId}`
    yield* host.prewarm({
      source: input.source,
      scopeKey: warmScopeKey,
      demand: {
        kind: "model_provider",
        pluginKey: input.source.pluginKey ?? input.source.pluginId,
        demandRevision: `benchmark-warm:${input.provider.pluginId}`,
      },
      context: prewarmContext(input),
    })
    const warm: number[] = []
    for (let index = 0; index < input.iterations; index += 1) {
      warm.push(
        yield* timed(
          host.prewarm({
            source: input.source,
            scopeKey: warmScopeKey,
            demand: {
              kind: "model_provider",
              pluginKey: input.source.pluginKey ?? input.source.pluginId,
              demandRevision: `benchmark-warm:${input.provider.pluginId}`,
            },
            context: prewarmContext(input),
          }),
        ),
      )
    }
    yield* host.closeScope({ scopeKey: warmScopeKey })
    return { cold: stats(cold), warm: stats(warm) }
  })
}

const main = Effect.gen(function* () {
  const configPathArgument = process.argv[2]?.trim()
  if (!configPathArgument) {
    return yield* Effect.fail(
      new Error("Cold activation benchmark requires a product config path."),
    )
  }
  const iterations = Math.max(
    1,
    Number.parseInt(process.argv[3] ?? "5", 10) || 5,
  )
  const fileSystem = yield* FileSystem
  const path = yield* Path
  const currentFile = yield* path.fromFileUrl(new URL(import.meta.url))
  const repoRoot = path.resolve(
    path.dirname(currentFile),
    "..",
    "..",
    "..",
    "..",
  )
  const configPath = path.resolve(repoRoot, configPathArgument)
  const config = yield* fileSystem.readFileString(configPath).pipe(
    Effect.flatMap((source) =>
      Effect.try({
        try: () => JSON.parse(source),
        catch: (cause) =>
          new Error(
            `Cold activation config is not valid JSON: ${String(cause)}`,
          ),
      }),
    ),
    Effect.flatMap(
      Schema.decodeUnknownEffect(ColdActivationBenchmarkConfigSchema, {
        onExcessProperty: "error",
      }),
    ),
  )
  const providerResults = new Map<
    string,
    {
      readonly providerProcessSpawnMs: Effect.Success<
        ReturnType<typeof benchHostLoad>
      >
    }
  >()

  for (const provider of config.providers) {
    const artifactRoot = path.resolve(repoRoot, provider.artifactRoot)
    const source = benchSource({ provider, artifactRoot })
    console.error(`# ${provider.providerId}: provider process spawn ...`)
    const hostLoad = yield* benchHostLoad({
      source,
      provider,
      iterations,
    })
    providerResults.set(provider.providerId, {
      providerProcessSpawnMs: hostLoad,
    })
  }

  const results = {
    benchmark: "cold-activation-latency",
    date: new Date().toISOString(),
    iterations,
    platform: `${process.platform}-${process.arch}`,
    runtime: `node ${process.versions.node}`,
    ...Object.fromEntries(providerResults),
  }

  console.log(JSON.stringify(results, null, 2))
  return undefined
}).pipe(
  Effect.provide(
    Layer.mergeAll(pluginArtifactHostLayer, BunPath.layer, BunFileSystem.layer),
  ),
  Effect.provideService(
    LocalComputerIdentity,
    LocalComputerIdentity.of({
      serviceId: "@outer/distro/LocalComputerIdentity",
      current: () => Effect.succeed({ computerId: "bench-cold-activation" }),
      named: () =>
        Effect.succeed({
          computerId: "bench-cold-activation",
          name: "bench-cold-activation",
        }),
    }),
  ),
)

Effect.runPromise(main).then(
  () => process.exit(0),
  (error) => {
    console.error(error)
    process.exit(1)
  },
)
