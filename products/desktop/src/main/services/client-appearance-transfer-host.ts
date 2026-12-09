import type {
  OuterClientAppearanceExportInput,
  OuterClientAppearanceExportResult,
  OuterClientAppearanceImportResult,
  OuterClientAppearanceTransferFailure,
  OuterClientAppearanceTransferHostService,
} from "@outer/client/appearance-transfer-host"
import { OuterClientAppearanceExportInputSchema } from "@outer/client/appearance-transfer-host"
import {
  decodePortableThemeProfileJson,
  exportThemeProfileJson,
  PortableThemeProfileJsonError,
} from "@outer/design-contract"
import { Cause, Effect, Option, Schema, Semaphore } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as PlatformError from "effect/PlatformError"
import type { Dialog } from "electron"
import { dialog } from "electron"

const strictDecodeOptions = { onExcessProperty: "error" as const }
const PhysicalFailureSchema = Schema.Struct({ code: Schema.String })

export interface DesktopClientAppearanceTransferHostApi {
  readonly host: OuterClientAppearanceTransferHostService
}

interface DesktopClientAppearanceTransferDependencies {
  readonly dialog: Pick<Dialog, "showOpenDialog" | "showSaveDialog">
}

const failure = (
  operation: OuterClientAppearanceTransferFailure["operation"],
  reason: OuterClientAppearanceTransferFailure["reason"],
): OuterClientAppearanceTransferFailure =>
  Object.freeze({
    version: 1,
    _tag: "appearance-transfer-failure",
    operation,
    reason,
    redacted: true,
  })

const combineCauses = (causes: ReadonlyArray<Cause.Cause<never>>) => {
  let combined = causes[0]
  for (const cause of causes.slice(1)) combined = Cause.combine(combined, cause)
  return combined
}

export const makeDesktopClientAppearanceTransferHost = (
  dependencies: DesktopClientAppearanceTransferDependencies = { dialog },
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const permit = yield* Semaphore.make(1)
    const temporaryPaths = new Set<string>()
    const retainedCauses: Array<Cause.Cause<never>> = []
    let accepting = true

    const retain = (cause: unknown) => retainedCauses.push(Cause.die(cause))
    const physicalFailure = (
      operation: OuterClientAppearanceTransferFailure["operation"],
      cause: unknown,
    ) => {
      retain(cause)
      if (cause instanceof PlatformError.PlatformError) {
        if (cause.reason._tag === "PermissionDenied") {
          return failure(operation, "permission-denied")
        }
        const physicalCause = Schema.decodeUnknownOption(PhysicalFailureSchema)(
          cause.reason.cause,
        )
        if (
          Option.isSome(physicalCause) &&
          (physicalCause.value.code === "EACCES" ||
            physicalCause.value.code === "EPERM")
        ) {
          return failure(operation, "permission-denied")
        }
      }
      return failure(operation, "io-failed")
    }

    const requireOpen = (
      operation: OuterClientAppearanceTransferFailure["operation"],
    ) =>
      accepting ? Effect.void : Effect.fail(failure(operation, "unavailable"))

    const importThemeProfile = permit.withPermit(
      Effect.gen(function* () {
        yield* requireOpen("import")
        const selection = yield* Effect.tryPromise({
          try: () =>
            dependencies.dialog.showOpenDialog({
              title: "Import appearance profile",
              properties: ["openFile"],
              filters: [
                { name: "Outer appearance profile", extensions: ["json"] },
              ],
            }),
          catch: (cause) => physicalFailure("import", cause),
        })
        yield* requireOpen("import")
        const selectedPath = selection.filePaths[0]
        if (selection.canceled || selectedPath === undefined) {
          return Object.freeze({
            version: 1,
            _tag: "cancelled",
          }) satisfies OuterClientAppearanceImportResult
        }
        const bytes = yield* fileSystem
          .readFile(selectedPath)
          .pipe(Effect.mapError((cause) => physicalFailure("import", cause)))
        const profile = yield* decodePortableThemeProfileJson(bytes).pipe(
          Effect.mapError((cause) =>
            failure(
              "import",
              cause instanceof PortableThemeProfileJsonError &&
                cause.reason === "input-too-large"
                ? "input-too-large"
                : "invalid-profile",
            ),
          ),
        )
        yield* requireOpen("import")
        return Object.freeze({
          version: 1,
          _tag: "selected",
          profile,
        }) satisfies OuterClientAppearanceImportResult
      }),
    )

    const exportThemeProfile = (
      encodedInput: OuterClientAppearanceExportInput,
    ) =>
      permit.withPermit(
        Effect.gen(function* () {
          yield* requireOpen("export")
          const decodedInput = yield* Schema.decodeUnknownEffect(
            OuterClientAppearanceExportInputSchema,
            strictDecodeOptions,
          )(encodedInput).pipe(
            Effect.mapError(() => failure("export", "invalid-profile")),
          )
          const input = yield* exportThemeProfileJson(
            decodedInput.profile,
          ).pipe(Effect.mapError(() => failure("export", "invalid-profile")))
          const selection = yield* Effect.tryPromise({
            try: () =>
              dependencies.dialog.showSaveDialog({
                title: "Export appearance profile",
                defaultPath: "outer-appearance-profile.json",
                filters: [
                  { name: "Outer appearance profile", extensions: ["json"] },
                ],
              }),
            catch: (cause) => physicalFailure("export", cause),
          })
          yield* requireOpen("export")
          if (selection.canceled || selection.filePath === undefined) {
            return Object.freeze({
              version: 1,
              _tag: "cancelled",
            }) satisfies OuterClientAppearanceExportResult
          }
          const targetPath = selection.filePath
          const parentPath = path.dirname(targetPath)
          const temporaryPath = path.join(
            parentPath,
            `.${path.basename(targetPath)}.outer-appearance-transfer.temporary`,
          )
          temporaryPaths.add(temporaryPath)
          yield* Effect.scoped(
            fileSystem.open(temporaryPath, { flag: "w" }).pipe(
              Effect.flatMap((file) =>
                file.writeAll(input).pipe(Effect.andThen(file.sync)),
              ),
              Effect.mapError((cause) => physicalFailure("export", cause)),
            ),
          ).pipe(
            Effect.andThen(
              Effect.uninterruptible(
                fileSystem.rename(temporaryPath, targetPath).pipe(
                  Effect.mapError((cause) => physicalFailure("export", cause)),
                  Effect.tap(() =>
                    Effect.sync(() => temporaryPaths.delete(temporaryPath)),
                  ),
                  Effect.andThen(
                    Effect.scoped(
                      fileSystem
                        .open(parentPath, { flag: "r" })
                        .pipe(Effect.flatMap((directory) => directory.sync)),
                    ).pipe(
                      Effect.catchCause((cause) =>
                        Effect.sync(() =>
                          retainedCauses.push(Cause.die(Cause.squash(cause))),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
            Effect.ensuring(
              fileSystem.remove(temporaryPath, { force: true }).pipe(
                Effect.tap(() =>
                  Effect.sync(() => temporaryPaths.delete(temporaryPath)),
                ),
                Effect.catchCause((cause) =>
                  Effect.sync(() =>
                    retainedCauses.push(Cause.die(Cause.squash(cause))),
                  ),
                ),
              ),
            ),
          )
          return Object.freeze({
            version: 1,
            _tag: "saved",
          }) satisfies OuterClientAppearanceExportResult
        }),
      )

    yield* Effect.addFinalizer(() =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          accepting = false
          yield* permit.withPermit(
            Effect.forEach(
              Array.from(temporaryPaths),
              (temporaryPath) =>
                fileSystem
                  .remove(temporaryPath, { force: true })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.sync(() =>
                        retainedCauses.push(Cause.die(Cause.squash(cause))),
                      ),
                    ),
                  ),
              { discard: true },
            ),
          )
          temporaryPaths.clear()
          if (retainedCauses.length > 0) {
            return yield* Effect.failCause(combineCauses(retainedCauses))
          }
          return yield* Effect.void
        }),
      ),
    )

    return Object.freeze({
      host: Object.freeze({ importThemeProfile, exportThemeProfile }),
    }) satisfies DesktopClientAppearanceTransferHostApi
  })
