#!/usr/bin/env bun
import {
  readRuntimePackSourceBytes,
  runtimePackProvisionSourceClientLayer,
} from "#outer-authoring/runtime-pack-provision-verification"
import { runtimePackProvisionOwner } from "#outer-authoring/runtime-pack-provision-owner"
import { pathToFileURL } from "node:url"
import {
  RuntimePackManagedEntrypointSchema,
  RuntimePackProvisionTargetSchema,
  RuntimePackSourceRedirectOriginsSchema,
} from "@outer/services/runtime-executable"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  type RuntimePackProvisionRefreshInput,
  refreshRuntimePackProvision,
  verifyRuntimePackProvisionRefresh,
} from "#outer-authoring/runtime-pack-provision-refresh"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const RefreshLockSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.runtime-pack-provision-refresh.v1"),
  target: RuntimePackProvisionTargetSchema,
  source: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("https-archive"),
      url: NonEmptyStringSchema,
      redirectOrigins: Schema.optional(RuntimePackSourceRedirectOriginsSchema),
      mediaType: NonEmptyStringSchema,
      immutability: Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("version"),
          value: NonEmptyStringSchema,
        }),
        Schema.Struct({
          kind: Schema.Literal("content-address"),
          value: NonEmptyStringSchema,
        }),
      ]),
    }),
    Schema.Struct({
      kind: Schema.Literal("npm-package"),
      packageName: NonEmptyStringSchema,
      version: NonEmptyStringSchema,
      lifecycleScripts: Schema.Array(NonEmptyStringSchema),
    }),
  ]),
  sourceFile: Schema.optional(NonEmptyStringSchema),
  maximumDownloadBytes: Schema.optional(
    Schema.Number.check(
      Schema.isFinite(),
      Schema.isInt(),
      Schema.isGreaterThan(0),
    ),
  ),
  extractedTreeRoot: Schema.optional(NonEmptyStringSchema),
  entrypoints: Schema.Array(RuntimePackManagedEntrypointSchema).check(
    Schema.isMinLength(1),
  ),
  maximumFiles: Schema.optional(Schema.Number),
  maximumBytes: Schema.optional(Schema.Number),
})

type CliInput = {
  readonly provisionPath: string
  readonly lockPath: string
  readonly check: boolean
  readonly packId?: string
}

function parseCli(arguments_: ReadonlyArray<string>): CliInput {
  let provisionPath = ""
  let lockPath = ""
  let check = false
  let packId: string | undefined
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index]
    if (argument === "--provision") provisionPath = arguments_[++index] ?? ""
    else if (argument === "--lock") lockPath = arguments_[++index] ?? ""
    else if (argument === "--check") check = true
    else if (argument === "--pack") packId = arguments_[++index] ?? ""
    else throw new Error(`Unknown runtime-pack refresh argument: ${argument}`)
  }
  if (!provisionPath || !lockPath) {
    throw new Error("--provision and --lock are required.")
  }
  return { provisionPath, lockPath, check, packId }
}

const RuntimePackProvisionJsonSchema = Schema.fromJsonString(Schema.Json)

function parseJson(source: string, label: string) {
  return Schema.decodeUnknownEffect(RuntimePackProvisionJsonSchema)(
    source,
  ).pipe(
    Effect.mapError(
      (cause) => new Error(`${label} is not valid JSON.`, { cause }),
    ),
  )
}

export function runRuntimePackProvisionRefreshCli(input: CliInput) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const provisionPath = path.resolve(input.provisionPath)
    const lockPath = path.resolve(input.lockPath)
    const document = yield* fileSystem
      .readFileString(provisionPath)
      .pipe(Effect.flatMap((source) => parseJson(source, provisionPath)))
    const owner = yield* runtimePackProvisionOwner(document, input.packId)
    const lock = yield* fileSystem.readFileString(lockPath).pipe(
      Effect.flatMap((source) => parseJson(source, lockPath)),
      Effect.flatMap(
        Schema.decodeUnknownEffect(RefreshLockSchema, {
          onExcessProperty: "error",
        }),
      ),
    )
    const lockRoot = path.dirname(lockPath)
    let refresh: RuntimePackProvisionRefreshInput = {
      provision: owner.provision,
      target: lock.target,
      source: lock.source,
      sourceBytes: yield* lock.sourceFile === undefined
        ? readRuntimePackSourceBytes({
            source: lock.source,
            maximumBytes: lock.maximumDownloadBytes ?? 268_435_456,
          })
        : fileSystem.readFile(path.resolve(lockRoot, lock.sourceFile)),
      extractedTreeRoot:
        lock.extractedTreeRoot === undefined
          ? undefined
          : path.resolve(lockRoot, lock.extractedTreeRoot),
      entrypoints: lock.entrypoints,
    }
    if (lock.maximumFiles !== undefined) {
      refresh = { ...refresh, maximumFiles: lock.maximumFiles }
    }
    if (lock.maximumBytes !== undefined) {
      refresh = { ...refresh, maximumBytes: lock.maximumBytes }
    }
    const result = yield* input.check
      ? verifyRuntimePackProvisionRefresh(refresh)
      : refreshRuntimePackProvision(refresh)
    if (!input.check && result.changed) {
      const temporaryPath = `${provisionPath}.outer-refresh.tmp`
      yield* fileSystem.writeFileString(
        temporaryPath,
        `${JSON.stringify(owner.replace(result.provision), null, 2)}\n`,
      )
      yield* fileSystem.rename(temporaryPath, provisionPath)
    }
    return result
  })
}

function isCliEntryPoint() {
  const scriptPath = process.argv[1]
  return scriptPath ? pathToFileURL(scriptPath).href === import.meta.url : false
}

if (isCliEntryPoint()) {
  Effect.runPromise(
    runRuntimePackProvisionRefreshCli(parseCli(process.argv.slice(2))).pipe(
      Effect.provide(runtimePackProvisionSourceClientLayer),
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodePath.layer),
    ),
  )
    .then((result) => {
      console.log(
        `${result.changed ? "Refreshed" : "Verified"} runtime-pack provision ${result.provision.packId} (${result.provisionFingerprint}).`,
      )
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
