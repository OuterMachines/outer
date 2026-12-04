#!/usr/bin/env bun

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  assertGatewayApiRegistryProjection,
  generateOuterOpenApi,
} from "#outer/gateway/http/openapi-target"

const program = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  const path = yield* Path
  const directory = yield* path.fromFileUrl(new URL(".", import.meta.url))
  const sourcePath = path.join(directory, "openapi-hand-written.json")
  const outputPath = path.join(directory, "openapi.json")
  const sourceText = yield* fileSystem.readFileString(sourcePath)
  const source = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Unknown),
  )(sourceText)
  const openApi = yield* generateOuterOpenApi({ source })
  yield* assertGatewayApiRegistryProjection(openApi)
  yield* fileSystem.writeFileString(
    outputPath,
    `${JSON.stringify(openApi, null, 2)}\n`,
  )
})

await Effect.runPromise(
  program.pipe(
    Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  ),
)
