#!/usr/bin/env bun
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Data, Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  decodeGatewayApiDisposition,
  GATEWAY_API_DISPOSITION_PATH,
  gatewayApiDispositionIssues,
} from "@outer/gate/contracts/gateway-api-disposition"
import { renderGatewayApiOperationInventoryModule } from "@outer/gate/contracts/gateway-api-operation-inventory-render"

const INVENTORY_PATH =
  "packages/gate/src/contracts/gateway-api-operation-inventory.ts"

class GatewayApiDrift extends Data.TaggedError("GatewayApiDrift")<{
  readonly issues: ReadonlyArray<string>
}> {}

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
  const issues = gatewayApiDispositionIssues(document)
  const committed = yield* fileSystem.readFileString(
    path.join(repositoryRoot, INVENTORY_PATH),
  )
  if (committed !== renderGatewayApiOperationInventoryModule(document))
    issues.push(
      `${INVENTORY_PATH} differs from what ${GATEWAY_API_DISPOSITION_PATH} renders; run bun run --cwd packages/gate generate:gateway-api-operations`,
    )
  if (issues.length > 0) return yield* new GatewayApiDrift({ issues })
  return yield* Effect.log(
    `Gateway API disposition holds ${document.operations.length} operations and renders the committed inventory.`,
  )
})

await Effect.runPromise(
  program.pipe(
    Effect.catchTag("GatewayApiDrift", (drift) =>
      Effect.sync(() => {
        process.stderr.write(
          `Gateway API disposition check failed:\n${drift.issues
            .map((issue) => `- ${issue}`)
            .join("\n")}\n`,
        )
        process.exitCode = 1
      }),
    ),
    Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  ),
)
