import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  SidecarPayloadAdmissionError,
  SidecarNativeHelperSchema,
  nativeHelperRelativePath,
  SidecarPayloadHashSchema,
  SidecarPayloadRefSchema,
  containedSidecarPayloadPath,
  hashSidecarPayload,
  copySidecarPayloadTree,
} from "#outer-authoring/sidecar-payload"

const SidecarDeclarationSchema = Schema.Record(Schema.String, Schema.Json)

export function prepareSidecarPayloads(input: {
  readonly packageRoot: string
  readonly artifactRoot?: string
  readonly sidecars?: ReadonlyArray<unknown>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path
    const packageRoot = yield* fileSystem.realPath(input.packageRoot)
    const artifactRoot = yield* fileSystem.realPath(
      input.artifactRoot ?? input.packageRoot,
    )
    return yield* Effect.forEach(input.sidecars ?? [], (raw) =>
      Effect.gen(function* () {
        const declaration = yield* Schema.decodeUnknownEffect(
          SidecarDeclarationSchema,
        )(raw)
        const { payloadSource, ...manifest } = declaration
        const nativeHelper =
          manifest.nativeHelper === undefined
            ? undefined
            : yield* Schema.decodeUnknownEffect(SidecarNativeHelperSchema, {
                onExcessProperty: "error",
              })(manifest.nativeHelper)
        if (manifest.check !== undefined || manifest.install !== undefined) {
          if (payloadSource !== undefined || nativeHelper !== undefined)
            return yield* Effect.fail(
              new SidecarPayloadAdmissionError({
                message:
                  "Command sidecars cannot declare copied payload sources.",
              }),
            )
          return manifest
        }
        const ref = yield* Schema.decodeUnknownEffect(SidecarPayloadRefSchema)(
          manifest.ref,
        )
        if (!ref.startsWith("dist/sidecars/"))
          return yield* Effect.fail(
            new SidecarPayloadAdmissionError({
              message:
                "Prepared sidecar payloads must be rooted under dist/sidecars.",
            }),
          )
        const expectedHash = yield* Schema.decodeUnknownEffect(
          SidecarPayloadHashSchema,
        )(manifest.expectedHash)
        const sourceRef = yield* Schema.decodeUnknownEffect(
          SidecarPayloadRefSchema,
        )(payloadSource ?? ref)
        const sourcePath = yield* fileSystem.realPath(
          pathApi.join(packageRoot, sourceRef),
        )
        if (!containedSidecarPayloadPath(pathApi, packageRoot, sourcePath))
          return yield* Effect.fail(
            new SidecarPayloadAdmissionError({
              message: "Sidecar preparation source escapes its package root.",
            }),
          )
        const sourceHash = yield* hashSidecarPayload({
          fileSystem,
          pathApi,
          filePath: sourcePath,
        })
        if (sourceHash !== expectedHash)
          return yield* Effect.fail(
            new SidecarPayloadAdmissionError({
              message:
                "Sidecar preparation source does not match its declared payload identity.",
            }),
          )
        const targetPath = pathApi.join(
          artifactRoot,
          nativeHelper ? nativeHelperRelativePath(expectedHash, ref) : ref,
        )
        if (sourcePath !== targetPath) {
          const targetDir = pathApi.dirname(targetPath)
          let ancestor = targetDir
          while (!(yield* fileSystem.exists(ancestor))) {
            const next = pathApi.dirname(ancestor)
            if (next === ancestor) break
            ancestor = next
          }
          const canonicalAncestor = yield* fileSystem.realPath(ancestor)
          if (
            !containedSidecarPayloadPath(
              pathApi,
              artifactRoot,
              canonicalAncestor,
            )
          )
            return yield* Effect.fail(
              new SidecarPayloadAdmissionError({
                message:
                  "Sidecar preparation destination escapes its package root.",
              }),
            )
          yield* fileSystem.makeDirectory(targetDir, {
            recursive: true,
          })
          const targetParent = yield* fileSystem.realPath(targetDir)
          if (!containedSidecarPayloadPath(pathApi, artifactRoot, targetParent))
            return yield* Effect.fail(
              new SidecarPayloadAdmissionError({
                message:
                  "Sidecar preparation destination escapes its package root.",
              }),
            )
          yield* fileSystem.remove(targetPath, { recursive: true, force: true })
          yield* copySidecarPayloadTree({
            fileSystem,
            pathApi,
            sourcePath,
            targetPath,
          })
        }
        const copiedHash = yield* hashSidecarPayload({
          fileSystem,
          pathApi,
          filePath: targetPath,
        })
        if (copiedHash !== expectedHash)
          return yield* Effect.fail(
            new SidecarPayloadAdmissionError({
              message:
                "Prepared sidecar payload does not match its declared identity.",
            }),
          )
        if (nativeHelper) {
          const legacyPath = pathApi.join(artifactRoot, ref)
          if (yield* fileSystem.exists(legacyPath)) {
            const legacyCanonical = yield* fileSystem.realPath(legacyPath)
            if (
              !containedSidecarPayloadPath(
                pathApi,
                artifactRoot,
                legacyCanonical,
              )
            )
              return yield* Effect.fail(
                new SidecarPayloadAdmissionError({
                  message: "Legacy sidecar payload escapes its package root.",
                }),
              )
            yield* fileSystem.remove(legacyPath, {
              recursive: true,
              force: true,
            })
            let legacyParent = pathApi.dirname(legacyPath)
            const distRoot = pathApi.join(artifactRoot, "dist")
            while (
              legacyParent !== distRoot &&
              containedSidecarPayloadPath(pathApi, distRoot, legacyParent)
            ) {
              if ((yield* fileSystem.readDirectory(legacyParent)).length > 0)
                break
              yield* fileSystem.remove(legacyParent, { recursive: true })
              legacyParent = pathApi.dirname(legacyParent)
            }
          }
        }
        return { ...manifest, ref, expectedHash }
      }),
    )
  })
}
