import { BunRuntime } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  inventoryTerminalCompanionRelease,
  stageTerminalCompanionRelease,
} from "#outer/runtime-executable/compile-producer"
import type { GatewayExecutableTarget } from "#outer/runtime-executable/release"
import * as BunServices from "@outer/utils/bun-services"

function hostTarget(): GatewayExecutableTarget {
  if (process.platform === "darwin" && process.arch === "arm64") {
    return "bun-darwin-arm64"
  }
  if (process.platform === "darwin" && process.arch === "x64") {
    return "bun-darwin-x64"
  }
  if (process.platform === "linux" && process.arch === "arm64") {
    return "bun-linux-arm64"
  }
  if (process.platform === "linux" && process.arch === "x64") {
    return "bun-linux-x64"
  }
  throw new Error(
    `Outer terminal companion build does not support ${process.platform}/${process.arch}.`,
  )
}

const program = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  const path = yield* Path
  const sourcePath = yield* path.fromFileUrl(new URL(import.meta.url))
  const repositoryRoot = path.resolve(path.dirname(sourcePath), "../../../..")
  const outputRoot = path.join(repositoryRoot, "products", "tui", "dist")
  yield* fileSystem.remove(outputRoot, { recursive: true, force: true })
  yield* fileSystem.makeDirectory(outputRoot, { recursive: true })
  const release = yield* inventoryTerminalCompanionRelease({
    repositoryRoot,
    productId: "outer",
    target: hostTarget(),
  })
  yield* stageTerminalCompanionRelease({ targetRoot: outputRoot, release })
  const manifestPath = path.join(
    outputRoot,
    "manifest",
    "terminal-companion.json",
  )
  yield* fileSystem.makeDirectory(path.dirname(manifestPath), {
    recursive: true,
  })
  yield* fileSystem.writeFileString(
    manifestPath,
    `${JSON.stringify(release.manifest, null, 2)}\n`,
  )
  process.stdout.write(`${manifestPath}\n`)
}).pipe(Effect.provide(Layer.mergeAll(BunServices.layer)))

if (import.meta.main) {
  BunRuntime.runMain(program)
}
