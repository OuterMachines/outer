import {
  inventoryPreparedSkillDirectory,
  prepareSkillEntry,
} from "@outer/authoring"
import { parseDeclarativeSkillFrontmatter } from "@outer/authoring/declarative-bundle-schema"
import type { PreparedSkillEntry } from "@outer/gate/contracts"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { sha256Hex } from "#outer/crypto/hash"
import { sealTree, unsealTree } from "#outer/folders/current-tree-files"
import {
  PluginArtifactManifestSchema,
  PluginContributionsSchema,
  PluginIntegritySchema,
} from "#outer/plugins/artifact-schemas"
import { artifactFingerprintFor } from "#outer/plugins/artifact-validator"
import { sourcePluginFiles } from "#outer/plugins/source-plugin-artifact"

const INTEGRITY_FILE = "integrity.json"
const CONTRIBUTIONS_FILE = "contributions.json"

const JsonRecordSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
)

const OpenContributesSchema = Schema.fromJsonString(
  Schema.Struct({
    contributes: Schema.Record(Schema.String, Schema.Unknown),
  }),
)

type SealedPlugin = {
  readonly fingerprint: string
  readonly contributions: string
  readonly integrity: string
}

const skillEntries = (input: {
  readonly root: string
  readonly pluginId: string
  readonly version: string
  readonly held: ReadonlyArray<PreparedSkillEntry>
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const skills = path.join(input.root, "skills")
    if (!(yield* fileSystem.exists(skills))) return []
    const entries: Array<PreparedSkillEntry> = []
    for (const skillId of (yield* fileSystem.readDirectory(
      skills,
    )).toSorted()) {
      const packageRoot = path.join(skills, skillId)
      if ((yield* fileSystem.stat(packageRoot)).type !== "Directory") continue
      const members = yield* inventoryPreparedSkillDirectory({ packageRoot })
      const document = members.find((member) => member.path === "SKILL.md")
      if (document === undefined)
        return yield* Effect.fail(
          new Error(`The skill ${skillId} has no SKILL.md.`),
        )
      const frontmatter = yield* parseDeclarativeSkillFrontmatter(
        new TextDecoder("utf-8", { fatal: true }).decode(document.bytes),
      )
      const held = input.held.find((entry) => entry.skillId === skillId)
      entries.push(
        yield* prepareSkillEntry({
          skillId,
          owner: { kind: "plugin", ownerId: input.pluginId },
          bundle: { bundleId: input.pluginId, version: input.version },
          displayName: held?.display.name ?? skillId,
          description: frontmatter.description,
          tags: held?.display.tags ?? [],
          disableModelInvocation: held?.policy.disableModelInvocation ?? false,
          members,
        }),
      )
    }
    return entries
  })

export function sealEditedPlugin(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const read = (name: string) =>
      fileSystem.readFileString(path.join(root, name))
    if (!(yield* fileSystem.exists(path.join(root, INTEGRITY_FILE))))
      return null
    const rawManifest = yield* read("plugin.json")
    const rawContributions = yield* read(CONTRIBUTIONS_FILE)
    const rawIntegrity = yield* read(INTEGRITY_FILE)
    const manifest = yield* Schema.decodeEffect(
      Schema.fromJsonString(PluginArtifactManifestSchema),
    )(rawManifest)
    const contributions = yield* Schema.decodeEffect(
      Schema.fromJsonString(PluginContributionsSchema),
    )(rawContributions)
    const held = yield* Schema.decodeEffect(
      Schema.fromJsonString(PluginIntegritySchema),
    )(rawIntegrity)
    const openContributions =
      yield* Schema.decodeEffect(JsonRecordSchema)(rawContributions)
    const openContributes = yield* Schema.decodeEffect(OpenContributesSchema)(
      rawContributions,
    )
    const openIntegrity =
      yield* Schema.decodeEffect(JsonRecordSchema)(rawIntegrity)
    const sealedContributions = JSON.stringify({
      ...openContributions,
      contributes: {
        ...openContributes.contributes,
        skills: yield* skillEntries({
          root,
          pluginId: manifest.id,
          version: manifest.version,
          held: contributions.contributes.skills ?? [],
        }),
      },
    })
    const walked = yield* sourcePluginFiles(root)
    const files = Object.fromEntries(
      Object.entries(walked.files).filter(([name]) => name !== INTEGRITY_FILE),
    )
    files[CONTRIBUTIONS_FILE] = {
      sha256: yield* sha256Hex([sealedContributions]),
      bytes: new TextEncoder().encode(sealedContributions).byteLength,
    }
    const manifestHash = yield* sha256Hex([rawManifest])
    const contributionsHash = yield* sha256Hex([sealedContributions])
    const fingerprint = yield* artifactFingerprintFor({
      files,
      manifestHash,
      contributionsHash,
      triggerSurface: held.triggerSurface,
    })
    return {
      fingerprint,
      contributions: sealedContributions,
      integrity: JSON.stringify({
        ...openIntegrity,
        artifactFingerprint: fingerprint,
        files,
        totalBytes: Object.values(files).reduce(
          (total, file) => total + file.bytes,
          0,
        ),
        manifestHash,
        contributionsHash,
      }),
    } satisfies SealedPlugin
  })
}

export function writeSealedPlugin(root: string, sealed: SealedPlugin) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* unsealTree(root)
    yield* fileSystem.writeFileString(
      path.join(root, CONTRIBUTIONS_FILE),
      sealed.contributions,
    )
    yield* fileSystem.writeFileString(
      path.join(root, INTEGRITY_FILE),
      sealed.integrity,
    )
    yield* sealTree(root)
  })
}
