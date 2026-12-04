import { BunRuntime } from "@effect/platform-bun"
import { Effect, Path } from "effect"
import { verifyOuterOpenApiArtifacts } from "#outer/gateway/http/openapi-artifacts"
import * as BunServices from "@outer/utils/bun-services"

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const location = yield* path.fromFileUrl(new URL(import.meta.url))
  const artifacts = yield* verifyOuterOpenApiArtifacts({
    repositoryRoot: path.resolve(path.dirname(location), "../../.."),
    includeDocs: process.argv.includes("--docs"),
  })
  yield* Effect.log(`Current OpenAPI artifacts: ${artifacts.join(", ")}`)
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
