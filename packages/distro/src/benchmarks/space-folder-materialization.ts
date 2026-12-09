/**
 * Space Folder warm-materialization and settlement-capture benchmark.
 *
 * Run with:
 *   bun run --cwd packages/distro bench:space-folders [samples] [entries]
 */
import { cpus, totalmem } from "node:os"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { makeFileObjectStore } from "@outer/services/object-store"
import { objectStoreFolderContent } from "@outer/services/folder-content"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { layer as bunCryptoLayer } from "#outer/crypto/platform/bun-crypto"
import { captureManagedFileTree } from "#outer/folders/managed-file-tree"
import { stagingFolderOf } from "#outer/folders/staging-folders"
import { cloneWorkspaceDirectory } from "#outer/folders/substrate/clone-primitive"
import { makeTestScratchDirectory } from "#outer/testing/test-scratch"

const MATERIALIZATION_P95_BUDGET_MS = 1_000
const SETTLEMENT_CAPTURE_P95_BUDGET_MS = 5_000
const DEFAULT_SAMPLES = 20
const DEFAULT_ENTRIES = 4_000

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number.parseInt(value ?? "", 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function quantile(samples: ReadonlyArray<number>, q: number) {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? Number.NaN
}

function stats(samples: ReadonlyArray<number>) {
  return {
    p50: quantile(samples, 0.5),
    p95: quantile(samples, 0.95),
    average:
      samples.reduce((total, sample) => total + sample, 0) / samples.length,
  }
}

function measured<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const startedAt = process.hrtime.bigint()
    const value = yield* effect
    return {
      value,
      milliseconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
    }
  })
}

const samples = positiveInteger(process.argv[2], DEFAULT_SAMPLES)
const entryCount = positiveInteger(process.argv[3], DEFAULT_ENTRIES)

const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
  "space_folder:materialization-benchmark",
)

const benchmark = Effect.scoped(
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = yield* makeTestScratchDirectory({
      prefix: "outer-space-folder-benchmark-",
    })
    const source = path.join(root, "source")
    const targets = path.join(root, "targets")
    const content = yield* objectStoreFolderContent(
      yield* makeFileObjectStore({ root: path.join(root, "object-store") }),
    )
    yield* fileSystem.makeDirectory(source, { recursive: true })
    yield* fileSystem.makeDirectory(targets, { recursive: true })

    const directoryCount = Math.min(1_000, Math.max(1, entryCount))
    const fileCount = entryCount - directoryCount
    const directories = Array.from({ length: directoryCount }, (_, index) =>
      path.join(source, `directory-${index.toString().padStart(4, "0")}`),
    )
    yield* Effect.forEach(
      directories,
      (directory) => fileSystem.makeDirectory(directory),
      { concurrency: 64, discard: true },
    )
    yield* Effect.forEach(
      Array.from({ length: fileCount }, (_, index) => index),
      (index) =>
        fileSystem.writeFileString(
          path.join(
            directories[index % directories.length]!,
            `file-${index.toString().padStart(6, "0")}.txt`,
          ),
          "x\n",
        ),
      { concurrency: 128, discard: true },
    )

    const cloneSamples: number[] = []
    const settlementSamples: number[] = []
    for (let index = -1; index < samples; index += 1) {
      const target = path.join(targets, `workspace-${index + 1}`)
      const clone = yield* measured(
        cloneWorkspaceDirectory({
          sourcePath: source,
          targetPath: target,
          stagingFolder: stagingFolderOf(path, root),
        }),
      )
      const settlement = yield* measured(
        captureManagedFileTree({
          root: target,
          folderId,
          content,
        }),
      )
      if (index >= 0) {
        cloneSamples.push(clone.milliseconds)
        settlementSamples.push(settlement.milliseconds)
      }
      yield* fileSystem.remove(target, { recursive: true, force: true })
    }

    return {
      clone: stats(cloneSamples),
      settlement: stats(settlementSamples),
    }
  }),
).pipe(
  Effect.provide(
    Layer.mergeAll(BunFileSystem.layer, BunPath.layer, bunCryptoLayer),
  ),
)

const result = await Effect.runPromise(benchmark)
const fixed = (value: number) => value.toFixed(1)
console.log("# Space Folder Materialization Benchmark")
console.log("")
console.log(`platform: ${process.platform}-${process.arch}`)
console.log(`runtime: ${process.version}`)
console.log(`cpu: ${cpus()[0]?.model ?? "unknown"}`)
console.log(`logical CPUs: ${cpus().length}`)
console.log(`memory GiB: ${(totalmem() / 1024 ** 3).toFixed(1)}`)
console.log(`entries: ${entryCount}`)
console.log(`samples: ${samples} plus one warm-up`)
console.log("")
console.log("| path | p50 ms | p95 ms | average ms | budget ms |")
console.log("|---|---:|---:|---:|---:|")
console.log(
  `| warm materialization | ${fixed(result.clone.p50)} | ${fixed(result.clone.p95)} | ${fixed(result.clone.average)} | ${MATERIALIZATION_P95_BUDGET_MS} |`,
)
console.log(
  `| settlement capture | ${fixed(result.settlement.p50)} | ${fixed(result.settlement.p95)} | ${fixed(result.settlement.average)} | ${SETTLEMENT_CAPTURE_P95_BUDGET_MS} |`,
)

if (result.clone.p95 > MATERIALIZATION_P95_BUDGET_MS) {
  throw new Error(
    `Warm materialization p95 ${fixed(result.clone.p95)} ms exceeded ${MATERIALIZATION_P95_BUDGET_MS} ms.`,
  )
}
if (result.settlement.p95 > SETTLEMENT_CAPTURE_P95_BUDGET_MS) {
  throw new Error(
    `Settlement capture p95 ${fixed(result.settlement.p95)} ms exceeded ${SETTLEMENT_CAPTURE_P95_BUDGET_MS} ms.`,
  )
}
