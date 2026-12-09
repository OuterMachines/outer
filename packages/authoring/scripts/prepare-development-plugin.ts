import { BunRuntime } from "@effect/platform-bun"
import { Effect, Schema } from "effect"
import { prepareDevelopmentPlugin } from "#outer-authoring-scripts/development-plugins"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as BunServices from "@outer/utils/bun-services"

BunRuntime.runMain(
  Effect.gen(function* () {
    const root = process.argv[2]
    if (!root)
      return yield* Effect.fail(
        new Error("Usage: prepare-development-plugin.ts <plugin-source>"),
      )
    const parentPid =
      process.argv[3] === undefined
        ? process.ppid
        : yield* Schema.decodeUnknownEffect(
            Schema.Int.check(Schema.isGreaterThan(0)),
          )(Number(process.argv[3]))
    const artifactRoot = yield* prepareDevelopmentPlugin(root, parentPid)
    return yield* Effect.sync(() => console.log(artifactRoot))
  }).pipe(Effect.provide(BunServices.layer), Effect.provide(NodeCrypto.layer)),
)
