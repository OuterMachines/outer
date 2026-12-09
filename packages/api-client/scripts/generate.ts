import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Path, Schema } from "effect"
import { inventoryFromOpenApi } from "#api-client/inventory-source"
import * as BunServices from "@outer/utils/bun-services"

const program = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const source = yield* path.fromFileUrl(new URL(import.meta.url))
  const root = path.resolve(path.dirname(source), "..")
  const document = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Json),
  )(
    yield* fileSystem.readFileString(
      path.join(root, "../distro/src/gateway/http/openapi.json"),
    ),
  )
  const inventory = yield* inventoryFromOpenApi(document)
  const output = path.join(root, "src/inventory.generated.json")
  const bytes = `${JSON.stringify(inventory)}\n`
  if (process.argv.includes("--check")) {
    if ((yield* fileSystem.readFileString(output)) !== bytes)
      return yield* Effect.fail(
        new Error("API client inventory drifted; run bun run generate:sdk."),
      )
  } else {
    yield* fileSystem.writeFileString(output, bytes)
  }

  return yield* Effect.log(
    `${process.argv.includes("--check") ? "Verified" : "Generated"} ${inventory.operations.length} public API operations.`,
  )
}).pipe(Effect.provide(BunServices.layer))

BunRuntime.runMain(program)
