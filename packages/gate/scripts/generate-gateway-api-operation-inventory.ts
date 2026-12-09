#!/usr/bin/env bun
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  decodeGatewayApiDisposition,
  GATEWAY_API_DISPOSITION_PATH,
} from "@outer/gate/contracts/gateway-api-disposition"
import { renderGatewayApiOperationInventoryModule } from "@outer/gate/contracts/gateway-api-operation-inventory-render"

const program = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  const path = yield* Path
  const repositoryRoot = yield* path.fromFileUrl(
    new URL("../../..", import.meta.url),
  )
  const document = yield* decodeGatewayApiDisposition(
    yield* fileSystem.readFileString(
      path.join(repositoryRoot, GATEWAY_API_DISPOSITION_PATH),
    ),
  )
  const outputPath = path.join(
    repositoryRoot,
    "packages/gate/src/contracts/gateway-api-operation-inventory.ts",
  )
  yield* fileSystem.writeFileString(
    outputPath,
    renderGatewayApiOperationInventoryModule(document),
  )
  yield* Effect.log(`wrote ${outputPath}`)
})

await Effect.runPromise(
  program.pipe(
    Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  ),
)
