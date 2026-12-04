import {
  MODELS_DEV_CATALOG_URL,
  ModelCatalogRefreshError,
  modelsDevPriceTable,
  modelsDevProvider,
} from "#outer-authoring/model-catalog"
import type {
  PriceTableDocument,
  PriceTableModel,
} from "@outer/services/resource-accounting"
import { canonicalJson } from "@outer/utils/canonical-json"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, FileSystem, Layer, Path, Schema } from "effect"

const USAGE =
  "Usage: refresh-model-catalog.ts <provider> <output.json> [--check] | --prices <output.json> [--check]"

function byCodeUnit(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

function priceLine(modelId: string, model: PriceTableModel) {
  const rates = (entry: Omit<PriceTableModel, "tiers">) => ({
    input: entry.input,
    output: entry.output,
    cacheRead: entry.cacheRead,
    cacheWrite: entry.cacheWrite,
  })
  return `      ${JSON.stringify(modelId)}: ${JSON.stringify({
    ...rates(model),
    tiers: model.tiers?.map((tier) => ({
      inputTokensAbove: tier.inputTokensAbove,
      ...rates(tier),
    })),
  })}`
}

function priceTableSource(table: PriceTableDocument) {
  const providers = Object.keys(table.providers)
    .sort(byCodeUnit)
    .map((providerId) => {
      const models = table.providers[providerId] ?? {}
      const lines = Object.keys(models)
        .sort(byCodeUnit)
        .flatMap((modelId) => {
          const model = models[modelId]
          return model === undefined ? [] : [priceLine(modelId, model)]
        })
      return `    ${JSON.stringify(providerId)}: {\n${lines.join(",\n")}\n    }`
    })
  return `{\n  "schemaVersion": ${JSON.stringify(table.schemaVersion)},\n  "source": ${JSON.stringify(table.source)},\n  "providers": {\n${providers.join(",\n")}\n  }\n}\n`
}

const download = Effect.tryPromise({
  try: async () => {
    const response = await fetch(MODELS_DEV_CATALOG_URL, {
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok)
      throw new ModelCatalogRefreshError({
        message: `models.dev returned HTTP ${response.status}.`,
      })
    return response.text()
  },
  catch: (cause) =>
    new ModelCatalogRefreshError({
      message: "Could not download the models.dev catalog.",
      cause,
    }),
}).pipe(
  Effect.flatMap(
    Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
  ),
)

function writeOrCheck(input: {
  readonly output: string
  readonly value: unknown
  readonly source: string
  readonly check: boolean
  readonly label: string
  readonly command: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const outputPath = path.resolve(input.output)
    if (!input.check) {
      yield* fs.makeDirectory(path.dirname(outputPath), { recursive: true })
      yield* fs.writeFileString(outputPath, input.source)
      return yield* Effect.logInfo(`${input.label} refreshed.`)
    }
    const current = yield* fs
      .readFileString(outputPath)
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
        ),
      )
    if (canonicalJson(current) !== canonicalJson(input.value))
      return yield* new ModelCatalogRefreshError({
        message: `${outputPath} differs from models.dev; run ${input.command}.`,
      })
    return yield* Effect.logInfo(`${input.label} current.`)
  })
}

const refresh = Effect.gen(function* () {
  const [first, output, ...flags] = process.argv.slice(2)
  if (!first || !output || flags.some((flag) => flag !== "--check"))
    return yield* new ModelCatalogRefreshError({ message: USAGE })
  const check = flags.includes("--check")
  const document = yield* download
  if (first === "--prices") {
    const table = yield* modelsDevPriceTable(document)
    return yield* writeOrCheck({
      output,
      check,
      value: table,
      source: priceTableSource(table),
      label: "Model price table",
      command: "refresh:prices",
    })
  }
  const provider = yield* modelsDevProvider(document, first)
  const sorted = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Json),
  )(canonicalJson(provider))
  return yield* writeOrCheck({
    output,
    check,
    value: provider,
    source: `${JSON.stringify(sorted, null, 2)}\n`,
    label: `${first} model catalog`,
    command: "refresh:models",
  })
}).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)))

await Effect.runPromise(refresh)
