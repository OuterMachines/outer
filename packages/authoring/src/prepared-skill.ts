import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import {
  type PreparedSkillEntry,
  PreparedSkillEntrySchema,
  PreparedSkillMemberPathSchema,
  PREPARED_SKILL_MAX_MEMBERS,
  PREPARED_SKILL_MAX_PATH_DEPTH,
  PREPARED_SKILL_MAX_MEMBER_BYTES,
  PREPARED_SKILL_MAX_TOTAL_BYTES,
} from "@outer/gate/contracts/prepared-skill"
import { Effect, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { parseDeclarativeSkillFrontmatter } from "#outer-authoring/declarative-bundle-schema"
import { PREPARED_SKILL_SCHEMA_VERSION } from "@outer/gate/contracts/prepared-skill"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const PREPARED_SKILL_IDENTITY_SCHEMA_VERSION =
  "prepared-skill-identity.v1" as const

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder("utf-8", { fatal: true })
const PreparedSkillBoundaryValueSchema = Schema.Unknown

type PreparedSkillTraversalError = Schema.Schema.Type<
  typeof PreparedSkillBoundaryValueSchema
>

export type PreparedSkillSourceMember = {
  readonly path: string
  readonly bytes: Uint8Array
  readonly mediaType: string
  readonly executable?: boolean
}

export const canonicalPreparedSkillJson = sharedCanonicalJson

function sha256Address(input: Uint8Array | string) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const bytes = Predicate.isString(input) ? textEncoder.encode(input) : input
    const digest = yield* crypto
      .digest("SHA-256", new Uint8Array(bytes))
      .pipe(
        Effect.mapError(
          (cause) =>
            new Error(
              `Unable to hash prepared skill content: ${cause.message}`,
              { cause },
            ),
        ),
      )
    return `sha256:${Hex.encode(digest)}`
  })
}

function mediaTypeForPath(path: string): string {
  if (path.endsWith(".md")) return "text/markdown"
  if (path.endsWith(".json")) return "application/json"
  if (path.endsWith(".txt")) return "text/plain"
  if (path.endsWith(".png")) return "image/png"
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg"
  if (path.endsWith(".svg")) return "image/svg+xml"
  return "application/octet-stream"
}

export function prepareSkillEntry(input: {
  readonly skillId: string
  readonly owner: PreparedSkillEntry["owner"]
  readonly bundle: PreparedSkillEntry["bundle"]
  readonly displayName: string
  readonly description: string
  readonly tags?: ReadonlyArray<string>
  readonly disableModelInvocation?: boolean
  readonly members: ReadonlyArray<PreparedSkillSourceMember>
}) {
  return Effect.gen(function* () {
    const members = yield* Effect.forEach(
      [...input.members].sort((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      ),
      (member) =>
        Effect.map(sha256Address(member.bytes), (contentAddress) => ({
          path: member.path,
          contentAddress,
          bytes: member.bytes.byteLength,
          mediaType: member.mediaType,
          ...(member.executable === true ? { executable: true as const } : {}),
        })),
      { concurrency: "unbounded" },
    )
    const skillDocument = input.members.find(
      (member) => member.path === "SKILL.md",
    )
    if (!skillDocument) {
      return yield* Effect.fail(
        new Error("Prepared skill package must contain SKILL.md."),
      )
    }
    const skillSource = yield* Effect.try({
      try: () => textDecoder.decode(skillDocument.bytes),
      catch: () => new Error("Prepared skill SKILL.md must be valid UTF-8."),
    })
    const frontmatter = yield* parseDeclarativeSkillFrontmatter(skillSource)
    if (frontmatter.name !== input.skillId) {
      return yield* Effect.fail(
        new Error(
          `Prepared skill id "${input.skillId}" does not match SKILL.md name "${frontmatter.name}".`,
        ),
      )
    }
    const totalBytes = members.reduce(
      (total, member) => total + member.bytes,
      0,
    )
    const packageFingerprint = yield* sha256Address(
      canonicalPreparedSkillJson({ members, totalBytes }),
    )
    const document = members.find((member) => member.path === "SKILL.md")!
    const identity = yield* sha256Address(
      canonicalPreparedSkillJson({
        schemaVersion: PREPARED_SKILL_IDENTITY_SCHEMA_VERSION,
        skillId: input.skillId,
        owner: input.owner,
      }),
    )
    const entryWithoutFingerprint = {
      schemaVersion: PREPARED_SKILL_SCHEMA_VERSION,
      identity,
      skillId: input.skillId,
      owner: input.owner,
      bundle: input.bundle,
      document: {
        path: "SKILL.md" as const,
        contentAddress: document.contentAddress,
        bytes: document.bytes,
      },
      package: {
        fingerprint: packageFingerprint,
        totalBytes,
        members,
      },
      display: {
        name: input.displayName,
        description: input.description,
        tags: [...new Set(input.tags ?? [])].sort(),
      },
      policy: {
        disableModelInvocation:
          input.disableModelInvocation ??
          frontmatter["disable-model-invocation"] ??
          false,
      },
    }
    const integrityFingerprint = yield* sha256Address(
      canonicalPreparedSkillJson(entryWithoutFingerprint),
    )
    return yield* Schema.decodeUnknownEffect(PreparedSkillEntrySchema, {
      onExcessProperty: "error",
    })({
      ...entryWithoutFingerprint,
      integrityFingerprint,
    }).pipe(
      Effect.mapError(
        (cause) => new Error(`Invalid prepared skill entry: ${String(cause)}`),
      ),
    )
  })
}

export function validatePreparedSkillEntryIntegrity(entry: PreparedSkillEntry) {
  return Effect.gen(function* () {
    const expectedPackageFingerprint = yield* sha256Address(
      canonicalPreparedSkillJson({
        members: entry.package.members,
        totalBytes: entry.package.totalBytes,
      }),
    )
    if (expectedPackageFingerprint !== entry.package.fingerprint) {
      return yield* Effect.fail(
        new Error(
          `Prepared skill "${entry.skillId}" package fingerprint mismatch.`,
        ),
      )
    }
    const expectedIdentity = yield* sha256Address(
      canonicalPreparedSkillJson({
        schemaVersion: PREPARED_SKILL_IDENTITY_SCHEMA_VERSION,
        skillId: entry.skillId,
        owner: entry.owner,
      }),
    )
    if (expectedIdentity !== entry.identity) {
      return yield* Effect.fail(
        new Error(`Prepared skill "${entry.skillId}" identity mismatch.`),
      )
    }
    const { integrityFingerprint: _integrityFingerprint, ...entryBody } = entry
    const expectedIntegrityFingerprint = yield* sha256Address(
      canonicalPreparedSkillJson(entryBody),
    )
    if (expectedIntegrityFingerprint !== entry.integrityFingerprint) {
      return yield* Effect.fail(
        new Error(
          `Prepared skill "${entry.skillId}" integrity fingerprint mismatch.`,
        ),
      )
    }
    return entry
  })
}

export function inventoryPreparedSkillDirectory(input: {
  readonly packageRoot: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = path.resolve(input.packageRoot)
    const realRoot = yield* fileSystem.realPath(root)
    const members: PreparedSkillSourceMember[] = []
    let totalBytes = 0
    let visitedEntries = 0
    const supportingMember = (member: string) =>
      ["assets", "references", "scripts"].some(
        (directory) =>
          member === directory || member.startsWith(`${directory}/`),
      )
    const visit = (
      absoluteDirectory: string,
      relativeDirectory: string,
    ): Effect.Effect<void, PreparedSkillTraversalError, FileSystem | Path> =>
      Effect.gen(function* () {
        const children = (yield* fileSystem.readDirectory(
          absoluteDirectory,
        )).sort()
        for (const child of children) {
          visitedEntries += 1
          if (
            visitedEntries >
            PREPARED_SKILL_MAX_MEMBERS * PREPARED_SKILL_MAX_PATH_DEPTH
          )
            return yield* Effect.fail(
              new Error(
                "The prepared skill directory exceeds its traversal limit.",
              ),
            )
          const absolutePath = path.join(absoluteDirectory, child)
          const relativePath = relativeDirectory
            ? `${relativeDirectory}/${child}`
            : child
          yield* Schema.decodeUnknownEffect(PreparedSkillMemberPathSchema)(
            relativePath,
          )
          const realPath = yield* fileSystem.realPath(absolutePath)
          const canonicalPath = path.join(realRoot, ...relativePath.split("/"))
          const normalizedRealRoot = realRoot.endsWith(path.sep)
            ? realRoot
            : `${realRoot}${path.sep}`
          if (realPath !== canonicalPath) {
            return yield* Effect.fail(
              new Error(
                realPath.startsWith(normalizedRealRoot)
                  ? `Prepared skill member "${relativePath}" is a symbolic link.`
                  : `Prepared skill member "${relativePath}" escapes through a symbolic link.`,
              ),
            )
          }
          const stat = yield* fileSystem.stat(absolutePath)
          if (stat.type === "Directory") {
            if (supportingMember(relativePath)) {
              yield* visit(absolutePath, relativePath)
            }
            continue
          }
          if (stat.type !== "File") {
            return yield* Effect.fail(
              new Error(
                `Prepared skill member "${relativePath}" is not a regular file.`,
              ),
            )
          }
          if (relativePath !== "SKILL.md" && !supportingMember(relativePath)) {
            continue
          }
          totalBytes += Number(stat.size)
          if (
            members.length >= PREPARED_SKILL_MAX_MEMBERS ||
            Number(stat.size) > PREPARED_SKILL_MAX_MEMBER_BYTES ||
            totalBytes > PREPARED_SKILL_MAX_TOTAL_BYTES
          )
            return yield* Effect.fail(
              new Error("The prepared skill package exceeds its size limits."),
            )
          members.push({
            path: relativePath,
            bytes: yield* fileSystem.readFile(absolutePath),
            mediaType: mediaTypeForPath(relativePath),
            executable: (stat.mode & 0o111) !== 0,
          })
        }
        return yield* Effect.void
      })
    yield* visit(root, "")
    return members
  })
}
