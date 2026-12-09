#!/usr/bin/env bun
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import { verifyRuntimePackProvisionInventory } from "#outer-authoring/runtime-pack-provision-inventory"
import { runtimePackProvisionSourceClientLayer } from "#outer-authoring/runtime-pack-provision-verification"

const ArgumentsSchema = Schema.Tuple([
  Schema.Literal("--distribution"),
  Schema.NonEmptyString,
  Schema.Literal("--root"),
  Schema.NonEmptyString,
])

Effect.runPromise(
  Effect.gen(function* () {
    const [, distributionPath, , workspaceRoot] =
      yield* Schema.decodeUnknownEffect(ArgumentsSchema)(process.argv.slice(2))
    return yield* verifyRuntimePackProvisionInventory({
      distributionPath,
      workspaceRoot,
    })
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeFileSystem.layer,
        NodePath.layer,
        runtimePackProvisionSourceClientLayer,
      ),
    ),
  ),
).then(
  (result) =>
    console.log(
      `Verified ${result.provisions} Runtime Pack provisions: ${result.managedTargets} declared managed targets and ${result.witnessOnlyProvisions} witness-only provisions.`,
    ),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  },
)
