import {
  canonicalJson,
  type CanonicalJsonInput,
} from "@outer/utils/canonical-json"
import crypto from "node:crypto"
import { Effect, Option, Schema } from "effect"
import type { FileSystem as EffectFileSystem } from "effect/FileSystem"
import type { Path as EffectPath } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"

export class SidecarPayloadAdmissionError extends Schema.TaggedError<SidecarPayloadAdmissionError>()(
  "SidecarPayloadAdmissionError",
  { message: Schema.String },
) {}

export const SidecarPayloadHashSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
)
export const SidecarPayloadRefSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter((ref) =>
    ref
      .split("/")
      .some(
        (segment) =>
          segment.length === 0 || segment === "." || segment === "..",
      ) || /[\\:\0]/u.test(ref)
      ? "Sidecar payload reference must be a relative artifact path."
      : undefined,
  ),
)

export const SidecarNativeHelperSchema = Schema.Struct({
  platform: Schema.Literals(["darwin", "linux", "win32"]),
  architectures: Schema.Array(Schema.Literals(["arm64", "x64"])).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      new Set(values).size === values.length
        ? undefined
        : "Native helper architectures must be unique.",
    ),
  ),
  executableRelativePath: SidecarPayloadRefSchema,
})

export const nativeHelperRelativePath = (expectedHash: string, ref: string) =>
  `native-helpers/${expectedHash}/${ref.split("/").at(-1)}`

export function containedSidecarPayloadPath(
  pathApi: EffectPath,
  root: string,
  candidate: string,
) {
  const relative = pathApi.relative(root, candidate)
  return (
    relative === "" ||
    (!pathApi.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(`..${pathApi.sep}`))
  )
}

export function hashSidecarPayload(input: {
  readonly fileSystem: EffectFileSystem
  readonly pathApi: EffectPath
  readonly filePath: string
}) {
  const treeEntries: CanonicalJsonInput[] = []
  const visitedDirectories = new Set<string>()
  let payloadRoot: string

  function visit(
    absolutePath: string,
    relativePath: string,
  ): Effect.Effect<void, PlatformError | SidecarPayloadAdmissionError> {
    return Effect.gen(function* () {
      const canonicalPath = yield* input.fileSystem.realPath(absolutePath)
      if (
        !containedSidecarPayloadPath(input.pathApi, payloadRoot, canonicalPath)
      )
        return yield* Effect.fail(
          new SidecarPayloadAdmissionError({
            message:
              "Sidecar payload contains a path outside its admitted tree.",
          }),
        )
      const linkTarget = yield* input.fileSystem
        .readLink(absolutePath)
        .pipe(Effect.option)
      if (Option.isSome(linkTarget)) {
        treeEntries.push(["symlink", relativePath, linkTarget.value])
        return yield* Effect.void
      }

      const stat = yield* input.fileSystem.stat(absolutePath)

      if (stat.type === "Directory") {
        if (visitedDirectories.has(canonicalPath))
          return yield* Effect.fail(
            new SidecarPayloadAdmissionError({
              message: "Sidecar payload contains a directory cycle.",
            }),
          )
        visitedDirectories.add(canonicalPath)
        treeEntries.push(["directory", relativePath])
        const entries = (yield* input.fileSystem.readDirectory(absolutePath))
          .slice()
          .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
        for (const entry of entries) {
          yield* visit(
            input.pathApi.join(absolutePath, entry),
            relativePath === "." ? entry : `${relativePath}/${entry}`,
          )
        }
        visitedDirectories.delete(canonicalPath)
        return yield* Effect.void
      }

      if (stat.type === "File") {
        const bytes = yield* input.fileSystem.readFile(absolutePath)
        treeEntries.push([
          "file",
          relativePath,
          crypto.createHash("sha256").update(bytes).digest("hex"),
        ])
        return yield* Effect.void
      }

      treeEntries.push(["other", relativePath, stat.mode, String(stat.size)])
      return yield* Effect.void
    })
  }

  return Effect.gen(function* () {
    payloadRoot = yield* input.fileSystem.realPath(input.filePath)
    yield* visit(input.filePath, ".")
    return crypto
      .createHash("sha256")
      .update(canonicalJson(treeEntries))
      .digest("hex")
  })
}

export function copySidecarPayloadTree(input: {
  readonly fileSystem: EffectFileSystem
  readonly pathApi: EffectPath
  readonly sourcePath: string
  readonly targetPath: string
}) {
  return Effect.gen(function* () {
    const root = yield* input.fileSystem.realPath(input.sourcePath)
    const visit = (
      sourcePath: string,
      targetPath: string,
    ): Effect.Effect<void, PlatformError | SidecarPayloadAdmissionError> =>
      Effect.gen(function* () {
        const canonical = yield* input.fileSystem.realPath(sourcePath)
        if (!containedSidecarPayloadPath(input.pathApi, root, canonical))
          return yield* Effect.fail(
            new SidecarPayloadAdmissionError({
              message: "Sidecar copy source escapes its admitted tree.",
            }),
          )
        const link = yield* input.fileSystem
          .readLink(sourcePath)
          .pipe(Effect.option)
        if (Option.isSome(link)) {
          if (input.pathApi.isAbsolute(link.value))
            return yield* Effect.fail(
              new SidecarPayloadAdmissionError({
                message:
                  "Sidecar payload requires relocatable relative symlinks.",
              }),
            )
          yield* input.fileSystem.symlink(link.value, targetPath)
          return yield* Effect.void
        }
        const stat = yield* input.fileSystem.stat(sourcePath)
        if (stat.type === "Directory") {
          yield* input.fileSystem.makeDirectory(targetPath, { recursive: true })
          for (const entry of yield* input.fileSystem.readDirectory(sourcePath))
            yield* visit(
              input.pathApi.join(sourcePath, entry),
              input.pathApi.join(targetPath, entry),
            )
        } else if (stat.type === "File") {
          yield* input.fileSystem.copyFile(sourcePath, targetPath)
        } else
          return yield* Effect.fail(
            new SidecarPayloadAdmissionError({
              message:
                "Sidecar payload contains an unsupported filesystem entry.",
            }),
          )
        yield* input.fileSystem.chmod(targetPath, stat.mode & 0o777)
        return yield* Effect.void
      })
    yield* visit(input.sourcePath, input.targetPath)
  })
}
