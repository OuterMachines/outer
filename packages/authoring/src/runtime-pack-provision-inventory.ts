import { createHash } from "node:crypto"
import {
  RuntimePackProvisionSchema,
  type RuntimePackProvision,
} from "@outer/services/runtime-executable"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { RuntimePackProvisionRefreshError } from "#outer-authoring/runtime-pack-provision-refresh"
import { verifyRuntimePackProvisionSources } from "#outer-authoring/runtime-pack-provision-verification"

const ProductProvisionInventorySchema = Schema.Struct({
  identity: Schema.Struct({ id: Schema.NonEmptyString }),
  plugins: Schema.Array(Schema.Struct({ artifactRoot: Schema.NonEmptyString })),
})

const PluginProvisionInventorySchema = Schema.Struct({
  id: Schema.NonEmptyString,
  runtimePackProvisions: Schema.optional(
    Schema.Array(RuntimePackProvisionSchema),
  ),
})

const PreparedProvisionIntegritySchema = Schema.Struct({
  algorithm: Schema.Literal("sha256"),
  artifactFingerprint: Schema.String,
  manifestHash: Schema.String,
  contributionsHash: Schema.String,
  totalBytes: Schema.Number,
  triggerSurface: Schema.optional(Schema.Json),
  files: Schema.Record(
    Schema.String,
    Schema.Struct({ sha256: Schema.String, bytes: Schema.Number }),
  ),
})

const PreparedBundleProvisionInventorySchema = Schema.Struct({
  payloads: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      artifact: Schema.optional(PluginProvisionInventorySchema),
    }),
  ),
})

function inventoryError(message: string, cause?: unknown) {
  return new RuntimePackProvisionRefreshError({
    code: "invalid_provision",
    message,
    cause,
  })
}

function digest(source: string) {
  return createHash("sha256").update(source).digest("hex")
}

function readRuntimePackProvisionInventory(input: {
  readonly distributionPath: string
  readonly workspaceRoot: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const workspaceRoot = yield* fileSystem.realPath(input.workspaceRoot)
    const distributionSource = yield* fileSystem.readFileString(
      path.resolve(input.distributionPath),
    )
    const product = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ProductProvisionInventorySchema),
    )(distributionSource)
    const provisions: RuntimePackProvision[] = []
    const roots = new Set<string>()
    for (const plugin of product.plugins) {
      const root = yield* fileSystem.realPath(
        path.resolve(workspaceRoot, plugin.artifactRoot),
      )
      const relative = path.relative(workspaceRoot, root)
      if (
        path.isAbsolute(relative) ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`)
      )
        return yield* Effect.fail(
          inventoryError(
            "Prepared plugin inventory escapes the workspace root.",
          ),
        )
      if (roots.has(root)) continue
      roots.add(root)
      const manifestSource = yield* fileSystem.readFileString(
        path.join(root, "plugin.json"),
      )
      const manifest = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(PluginProvisionInventorySchema),
      )(manifestSource)
      const declared = manifest.runtimePackProvisions ?? []
      const bundleSource = yield* fileSystem.readFileString(
        path.join(root, "bundle.json"),
      )
      const bundle = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(PreparedBundleProvisionInventorySchema),
      )(bundleSource)
      const integrity = yield* fileSystem
        .readFileString(path.join(root, "integrity.json"))
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(
              Schema.fromJsonString(PreparedProvisionIntegritySchema),
            ),
          ),
        )
      let totalBytes = 0
      for (const [name, expected] of Object.entries(integrity.files)) {
        if (
          name.includes("\\") ||
          path.isAbsolute(name) ||
          name
            .split("/")
            .some((part) => part === "" || part === "." || part === "..")
        )
          return yield* Effect.fail(
            inventoryError(
              `Prepared plugin ${manifest.id} contains a noncanonical integrity path.`,
            ),
          )
        const filePath = yield* fileSystem.realPath(path.resolve(root, name))
        const fileRelative = path.relative(root, filePath)
        if (
          path.isAbsolute(fileRelative) ||
          fileRelative === ".." ||
          fileRelative.startsWith(`..${path.sep}`)
        )
          return yield* Effect.fail(
            inventoryError(
              `Prepared plugin ${manifest.id} contains an escaping integrity path.`,
            ),
          )
        const bytes = yield* fileSystem.readFile(filePath)
        const actual = createHash("sha256").update(bytes).digest("hex")
        if (expected.sha256 !== actual || expected.bytes !== bytes.byteLength)
          return yield* Effect.fail(
            inventoryError(
              `Prepared plugin ${manifest.id} has stale ${name} integrity.`,
            ),
          )
        totalBytes += bytes.byteLength
      }
      const contributionsSource = yield* fileSystem.readFileString(
        path.join(root, "contributions.json"),
      )
      if (
        !integrity.files["plugin.json"] ||
        !integrity.files["bundle.json"] ||
        !integrity.files["contributions.json"] ||
        integrity.manifestHash !== digest(manifestSource) ||
        integrity.contributionsHash !== digest(contributionsSource) ||
        integrity.totalBytes !== totalBytes
      )
        return yield* Effect.fail(
          inventoryError(
            `Prepared plugin ${manifest.id} has stale manifest, contribution, or total-byte integrity.`,
          ),
        )
      const fingerprint = digest(
        canonicalJson({
          algorithm: "sha256",
          files: Object.fromEntries(
            Object.entries(integrity.files).sort(([left], [right]) =>
              compareCanonicalText(left, right),
            ),
          ),
          manifestHash: integrity.manifestHash,
          contributionsHash: integrity.contributionsHash,
          ...(integrity.triggerSurface !== undefined
            ? { triggerSurface: integrity.triggerSurface }
            : {}),
        }),
      )
      if (integrity.artifactFingerprint !== fingerprint)
        return yield* Effect.fail(
          inventoryError(
            `Prepared plugin ${manifest.id} has a stale artifact fingerprint.`,
          ),
        )
      const bundled = bundle.payloads.find(
        (payload) =>
          payload.kind === "provider_code" &&
          payload.artifact?.id === manifest.id,
      )?.artifact?.runtimePackProvisions
      if (JSON.stringify(bundled ?? []) !== JSON.stringify(declared))
        return yield* Effect.fail(
          inventoryError(
            `Prepared plugin ${manifest.id} omits or changes its bundled Runtime Pack supply.`,
          ),
        )
      if (
        declared.some(
          (provision) => provision.provider.providerId !== manifest.id,
        )
      )
        return yield* Effect.fail(
          inventoryError(
            `Prepared plugin ${manifest.id} claims a foreign Runtime Pack provider.`,
          ),
        )
      provisions.push(...declared)
    }
    const identities = new Set<string>()
    for (const provision of provisions) {
      if (identities.has(provision.packId))
        return yield* Effect.fail(
          inventoryError(
            `Runtime Pack ${provision.packId} has colliding source owners.`,
          ),
        )
      identities.add(provision.packId)
    }
    return provisions
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RuntimePackProvisionRefreshError
        ? cause
        : inventoryError(
            "Runtime Pack source inventory could not be read or decoded.",
            cause,
          ),
    ),
  )
}

export function verifyRuntimePackProvisionInventory(input: {
  readonly distributionPath: string
  readonly workspaceRoot: string
}) {
  return Effect.gen(function* () {
    const provisions = yield* readRuntimePackProvisionInventory(input)
    const results = yield* Effect.forEach(
      provisions,
      verifyRuntimePackProvisionSources,
      { concurrency: 2 },
    )
    return {
      provisions: results.length,
      managedTargets: results.reduce(
        (total, result) => total + result.verifiedTargets,
        0,
      ),
      witnessOnlyProvisions: results.filter(
        (result) => result.verifiedTargets === 0,
      ).length,
    }
  })
}
