import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PreparationFileDigestCache } from "#outer-authoring-scripts/preparation-receipt"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const PreparedCodeIntegritySchema = Schema.Struct({
  algorithm: Schema.optional(Schema.Literal("sha256")),
  artifactFingerprint: Schema.optional(Schema.String),
  manifestHash: Schema.optional(Schema.String),
  contributionsHash: Schema.optional(Schema.String),
  triggerSurface: Schema.optional(Schema.Json),
  files: Schema.Record(
    Schema.String,
    Schema.Struct({
      bytes: Schema.Number,
      sha256: Schema.String,
    }),
  ),
})

const DeclarativeBundleIntegritySchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  algorithm: Schema.Literal("sha256"),
  artifactFingerprint: Schema.String,
  manifestHash: Schema.String,
  bundleHash: Schema.String,
  files: Schema.Record(Schema.String, Schema.String),
})

const PreparedIntegritySchema = Schema.Union([
  PreparedCodeIntegritySchema,
  DeclarativeBundleIntegritySchema,
])

function isWithinCanonicalRoot(
  path: Path,
  canonicalRoot: string,
  candidate: string,
) {
  const relative = path.relative(canonicalRoot, candidate)
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

export function preparedArtifactIntegrityReason(input: {
  readonly artifactRoot: string
  readonly fileDigests?: PreparationFileDigestCache
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const canonicalRootOption = yield* fileSystem
      .realPath(input.artifactRoot)
      .pipe(Effect.option)
    if (Option.isNone(canonicalRootOption)) return "missing artifact root"
    const canonicalRoot = canonicalRootOption.value
    const integrity = yield* fileSystem
      .readFileString(path.join(input.artifactRoot, "integrity.json"))
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
        ),
      )
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(PreparedIntegritySchema, {
            onExcessProperty: "ignore",
          }),
        ),
        Effect.option,
      )
    if (Option.isNone(integrity)) return "invalid integrity.json"

    const sha256Text = (text: string) =>
      Effect.gen(function* () {
        const crypto = yield* Crypto.Crypto
        return Hex.encode(
          yield* crypto.digest("SHA-256", new TextEncoder().encode(text)),
        )
      })

    const digestFile = (absolutePath: string) =>
      input.fileDigests
        ? input.fileDigests.digest(absolutePath)
        : fileSystem.readFile(absolutePath).pipe(
            Effect.flatMap((bytes) =>
              Effect.gen(function* () {
                const crypto = yield* Crypto.Crypto
                return Hex.encode(yield* crypto.digest("SHA-256", bytes))
              }),
            ),
          )

    if ("bundleHash" in integrity.value) {
      for (const [relativePath, expectedAddress] of Object.entries(
        integrity.value.files,
      )) {
        const absolutePath = path.resolve(input.artifactRoot, relativePath)
        const canonicalRelativePath = path
          .relative(input.artifactRoot, absolutePath)
          .split(path.sep)
          .join("/")
        if (
          !canonicalRelativePath ||
          canonicalRelativePath.startsWith("../") ||
          canonicalRelativePath !== relativePath
        ) {
          return `invalid integrity path ${relativePath}`
        }

        const canonicalFile = yield* fileSystem
          .realPath(absolutePath)
          .pipe(Effect.option)
        if (
          Option.isNone(canonicalFile) ||
          !isWithinCanonicalRoot(path, canonicalRoot, canonicalFile.value)
        ) {
          return `escaping integrity path ${relativePath}`
        }

        const stat = yield* fileSystem.stat(absolutePath).pipe(Effect.option)
        if (Option.isNone(stat) || stat.value.type !== "File") {
          return `missing integrity file ${relativePath}`
        }

        const actualAddress = `sha256:${yield* digestFile(canonicalFile.value)}`
        if (actualAddress !== expectedAddress) {
          return `prepared artifact hash mismatch for ${relativePath}`
        }
      }
      const expectedFingerprint = `sha256:${yield* sha256Text(
        canonicalJson({
          algorithm: "sha256",
          files: integrity.value.files,
          manifestHash: integrity.value.manifestHash,
          bundleHash: integrity.value.bundleHash,
        }),
      )}`
      if (integrity.value.artifactFingerprint !== expectedFingerprint) {
        return "prepared artifact fingerprint mismatch"
      }
      return undefined
    }

    for (const [relativePath, expected] of Object.entries(
      integrity.value.files,
    )) {
      const absolutePath = path.resolve(input.artifactRoot, relativePath)
      const canonicalRelativePath = path
        .relative(input.artifactRoot, absolutePath)
        .split(path.sep)
        .join("/")
      if (
        !canonicalRelativePath ||
        canonicalRelativePath.startsWith("../") ||
        canonicalRelativePath !== relativePath
      ) {
        return `invalid integrity path ${relativePath}`
      }

      const canonicalFile = yield* fileSystem
        .realPath(absolutePath)
        .pipe(Effect.option)
      if (
        Option.isNone(canonicalFile) ||
        !isWithinCanonicalRoot(path, canonicalRoot, canonicalFile.value)
      ) {
        return `escaping integrity path ${relativePath}`
      }

      const stat = yield* fileSystem.stat(absolutePath).pipe(Effect.option)
      if (Option.isNone(stat) || stat.value.type !== "File") {
        return `missing integrity file ${relativePath}`
      }
      if (Number(stat.value.size) !== expected.bytes) {
        return `prepared artifact size mismatch for ${relativePath}`
      }

      const actualSha256 = yield* digestFile(canonicalFile.value)
      if (actualSha256 !== expected.sha256) {
        return `prepared artifact hash mismatch for ${relativePath}`
      }
    }

    if (
      integrity.value.artifactFingerprint !== undefined &&
      integrity.value.manifestHash !== undefined &&
      integrity.value.contributionsHash !== undefined
    ) {
      const expectedFingerprint = yield* sha256Text(
        canonicalJson({
          algorithm: "sha256",
          files: Object.fromEntries(
            Object.entries(integrity.value.files).sort(([left], [right]) =>
              compareCanonicalText(left, right),
            ),
          ),
          manifestHash: integrity.value.manifestHash,
          contributionsHash: integrity.value.contributionsHash,
          ...(integrity.value.triggerSurface !== undefined
            ? { triggerSurface: integrity.value.triggerSurface }
            : {}),
        }),
      )
      if (integrity.value.artifactFingerprint !== expectedFingerprint) {
        return "prepared artifact fingerprint mismatch"
      }
    }
    return undefined
  })
}
