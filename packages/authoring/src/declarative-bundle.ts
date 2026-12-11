import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  inventoryPreparedSkillDirectory,
  prepareSkillEntry,
} from "./prepared-skill.js"
import {
  type DeclarativeBundleIntegrity,
  type DeclarativeBundleBoundaryRecord,
  DeclarativeBundleBoundaryRecordSchema,
  type DeclarativeSkillManifest,
  DeclarativeSkillManifestSchema,
  parseDeclarativeSkillFrontmatter,
} from "./declarative-bundle-schema.js"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export * from "./declarative-bundle-schema.js"

export type PrepareDeclarativeBundleResult = {
  readonly packageRoot: string
  readonly manifest: DeclarativeSkillManifest
  readonly bundle: DeclarativeBundleBoundaryRecord
  readonly integrity: DeclarativeBundleIntegrity
  readonly artifactFingerprint: string
}

const textEncoder = new TextEncoder()
const DeclarativeBundleBoundaryValueSchema = Schema.Unknown

type DeclarativeBundleBoundaryError = Schema.Schema.Type<
  typeof DeclarativeBundleBoundaryValueSchema
>

const jsonSource = sharedCanonicalJson

const stableJson = sharedCanonicalJson

function sha256Hex(input: string | Uint8Array) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const bytes = Predicate.isString(input) ? textEncoder.encode(input) : input
    const digest = yield* crypto
      .digest("SHA-256", new Uint8Array(bytes))
      .pipe(
        Effect.mapError(
          (cause) =>
            new Error(
              `Unable to hash declarative bundle content: ${cause.message}`,
              { cause },
            ),
        ),
      )
    return Hex.encode(digest)
  })
}

function sha256Address(input: string | Uint8Array) {
  return Effect.map(sha256Hex(input), (hash) => `sha256:${hash}`)
}

function parseJsonRecord(input: {
  readonly source: string
  readonly label: string
}) {
  return Schema.decodeUnknownEffect(
    Schema.fromJsonString(DeclarativeBundleBoundaryRecordSchema),
  )(input.source).pipe(
    Effect.mapError(
      (error) =>
        new Error(
          `Invalid ${input.label}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
    ),
  )
}

function readUtf8File(input: {
  readonly packageRoot: string
  readonly relativePath: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    return yield* fileSystem.readFileString(
      path.join(input.packageRoot, input.relativePath),
    )
  })
}

function collectIntegrityFiles(packageRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const canonicalRoot = yield* fileSystem.realPath(packageRoot)
    const roots = [
      "plugin.json",
      "SKILL.md",
      "bundle.json",
      "assets",
      "references",
      "scripts",
    ]
    const files: string[] = []
    const visit = (
      relativePath: string,
    ): Effect.Effect<void, DeclarativeBundleBoundaryError, FileSystem | Path> =>
      Effect.gen(function* () {
        const absolutePath = path.join(packageRoot, relativePath)
        if (!(yield* fileSystem.exists(absolutePath))) return
        const canonicalPath = yield* fileSystem.realPath(absolutePath)
        const within = path.relative(canonicalRoot, canonicalPath)
        if (
          within === ".." ||
          within.startsWith(`..${path.sep}`) ||
          path.isAbsolute(within)
        ) {
          yield* Effect.fail(
            new Error(
              `Declarative bundle entry "${relativePath}" escapes its package root.`,
            ),
          )
          return
        }
        const stat = yield* fileSystem.stat(absolutePath)
        if (stat.type === "File") {
          files.push(relativePath.replace(/\\/g, "/"))
          return
        }
        if (stat.type !== "Directory") return
        for (const child of yield* fileSystem.readDirectory(absolutePath)) {
          yield* visit(path.join(relativePath, child).replace(/\\/g, "/"))
        }
      })
    for (const root of roots) {
      yield* visit(root)
    }
    return [...new Set(files)].sort()
  })
}

export function isDeclarativeBundleSource(packageRootInput?: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const packageRoot = path.resolve(packageRootInput ?? process.cwd())
    return (
      (yield* fileSystem.exists(path.join(packageRoot, "SKILL.md"))) &&
      (yield* fileSystem.exists(path.join(packageRoot, "plugin.json")))
    )
  }).pipe(Effect.provide(NodeFileSystem.layer), Effect.provide(NodePath.layer))
}

export function prepareDeclarativeBundle(input: {
  readonly packageRoot?: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const packageRoot = path.resolve(input.packageRoot ?? process.cwd())
    const manifestSource = yield* readUtf8File({
      packageRoot,
      relativePath: "plugin.json",
    })
    const rawManifest = yield* parseJsonRecord({
      source: manifestSource,
      label: "plugin.json",
    })
    if ("capabilities" in rawManifest) {
      return yield* Effect.fail(
        new Error(
          'Declarative skill manifests must use kind: "skill"; capabilities.skills is retired.',
        ),
      )
    }
    const manifest = yield* Schema.decodeUnknownEffect(
      DeclarativeSkillManifestSchema,
      { onExcessProperty: "error" },
    )(rawManifest).pipe(
      Effect.mapError(
        (error) =>
          new Error(
            `Invalid declarative skill manifest: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
      ),
    )
    const skillSource = yield* readUtf8File({
      packageRoot,
      relativePath: "SKILL.md",
    })
    const frontmatter = yield* parseDeclarativeSkillFrontmatter(skillSource)
    if (frontmatter.name !== manifest.id) {
      return yield* Effect.fail(
        new Error(
          `Skill manifest id "${manifest.id}" does not match SKILL.md name "${frontmatter.name}".`,
        ),
      )
    }
    const normalizedManifestSource = jsonSource(manifest)
    yield* fileSystem.writeFileString(
      path.join(packageRoot, "plugin.json"),
      normalizedManifestSource,
    )
    const preparedSkill = yield* prepareSkillEntry({
      skillId: manifest.id,
      owner: { kind: "standalone", ownerId: manifest.id },
      bundle: { bundleId: manifest.id, version: manifest.version },
      displayName: manifest.displayName,
      description: manifest.description ?? frontmatter.description,
      tags: manifest.tags,
      disableModelInvocation: frontmatter["disable-model-invocation"],
      members: yield* inventoryPreparedSkillDirectory({ packageRoot }),
    })
    const objectRefs = [
      {
        contentAddress: yield* sha256Address(normalizedManifestSource),
        mediaType: "application/json",
        path: "plugin.json",
        metadata: { role: "manifest" },
      },
      ...preparedSkill.package.members.map((member) => ({
        contentAddress: member.contentAddress,
        mediaType: member.mediaType,
        path: member.path,
        bytes: member.bytes,
        metadata: {
          role: member.path === "SKILL.md" ? "skill" : "skill_package_member",
        },
      })),
    ]
    const imageRef = manifest.image ?? manifest.icon
    const payloadMetadata: DeclarativeBundleBoundaryRecord = {
      packagePath: ".",
      installableKind: "skill",
      contentKind: "skill",
      disableModelInvocation: frontmatter["disable-model-invocation"] ?? false,
    }
    if (imageRef) Object.assign(payloadMetadata, { image: imageRef })
    const bundleMetadata: DeclarativeBundleBoundaryRecord = {
      sourceKind: "skill",
      contentKind: "skill",
      ...manifest.metadata,
    }
    if (manifest.tags) Object.assign(bundleMetadata, { tags: manifest.tags })
    const bundle = {
      schemaVersion: 1,
      id: manifest.id,
      displayName: manifest.displayName,
      description: manifest.description,
      version: manifest.version,
      engine: { outer: "^1.0.0" },
      payloads: [
        {
          kind: "declarative_content",
          contentKind: "skill",
          id: manifest.id,
          displayName: manifest.displayName,
          description: manifest.description,
          objects: objectRefs,
          preparedSkill,
          authority: [],
          metadata: payloadMetadata,
        },
      ],
      metadata: bundleMetadata,
    }
    if (imageRef) Object.assign(bundle, { image: imageRef })
    const bundleSource = jsonSource(bundle)
    yield* fileSystem.writeFileString(
      path.join(packageRoot, "bundle.json"),
      bundleSource,
    )

    const files: Record<string, string> = {}
    for (const relativePath of yield* collectIntegrityFiles(packageRoot)) {
      const bytes = yield* fileSystem.readFile(
        path.join(packageRoot, relativePath),
      )
      files[relativePath] = yield* sha256Address(bytes)
    }
    const manifestHash = yield* sha256Address(normalizedManifestSource)
    const bundleHash = yield* sha256Address(bundleSource)
    const artifactFingerprint = yield* sha256Address(
      stableJson({
        algorithm: "sha256",
        files,
        manifestHash,
        bundleHash,
      }),
    )
    const integrity: DeclarativeBundleIntegrity = {
      schemaVersion: 1,
      algorithm: "sha256",
      artifactFingerprint,
      files,
      manifestHash,
      bundleHash,
      signature: null,
      publisher: null,
      build: {
        preparedBy: "@outer/authoring",
        contentKind: "skill",
        sourceKind: "skill",
      },
    }
    yield* fileSystem.writeFileString(
      path.join(packageRoot, "integrity.json"),
      jsonSource(integrity),
    )
    return {
      packageRoot,
      manifest,
      bundle,
      integrity,
      artifactFingerprint,
    } satisfies PrepareDeclarativeBundleResult
  }).pipe(Effect.provide(NodeFileSystem.layer), Effect.provide(NodePath.layer))
}
