import { clientCreationFolderChannel } from "@/shared/ipc/client-creation-ipc"
import {
  desktopFolderChoiceFailure,
  desktopShellPathExistsChannel,
  desktopShellRevealPathChannel,
  type DesktopFolderChoice,
  type DesktopPathRevealResult,
} from "@outer/client/desktop-shell-contract"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { Effect, FiberSet, Layer, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron"

const decodedPath = Option.liftThrowable(decodeURIComponent)

const pathOnThisComputer = (requested: unknown) =>
  Effect.gen(function* () {
    const written = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(
      requested,
    ).pipe(Effect.option)
    if (Option.isNone(written)) return Option.none<string>()
    const path = yield* Path
    const fileSystem = yield* FileSystem
    const expanded = written.value.startsWith("~/")
      ? path.join(app.getPath("home"), written.value.slice(2))
      : written.value
    if (!path.isAbsolute(expanded)) return Option.none<string>()
    const present = (candidate: string) =>
      fileSystem
        .stat(candidate)
        .pipe(Effect.option, Effect.map(Option.map(() => candidate)))
    const exact = yield* present(expanded)
    if (Option.isSome(exact)) return exact
    const decoded = decodedPath(expanded)
    return Option.isSome(decoded)
      ? yield* present(decoded.value)
      : Option.none<string>()
  }).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)))

const revealResult = Option.match({
  onNone: () =>
    ({
      kind: "failed",
      message: "That is no longer on this computer.",
    }) satisfies DesktopPathRevealResult,
  onSome: (path: string) => {
    shell.showItemInFolder(path)
    return { kind: "revealed" } satisfies DesktopPathRevealResult
  },
})

export const registerClientCreationFolder = (input: {
  readonly isAppFrame: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
  readonly localGateway: (event: {
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
}) =>
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make<
      DesktopFolderChoice | DesktopPathRevealResult | boolean,
      Error
    >()
    const run = yield* FiberSet.runtimePromise(fibers)()
    const failed = desktopFolderChoiceFailure
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        ipcMain.handle(desktopShellRevealPathChannel, (event, path) =>
          run(
            input.isAppFrame(event) && input.localGateway(event)
              ? pathOnThisComputer(path).pipe(Effect.map(revealResult))
              : Effect.fail(new Error("Showing a file is unavailable.")),
          ),
        )
        ipcMain.handle(desktopShellPathExistsChannel, (event, path) =>
          run(
            input.isAppFrame(event)
              ? input.localGateway(event)
                ? pathOnThisComputer(path).pipe(Effect.map(Option.isSome))
                : Effect.succeed(false)
              : Effect.fail(new Error("Checking a file is unavailable.")),
          ),
        )
        ipcMain.handle(clientCreationFolderChannel, (event) =>
          run(
            Effect.gen(function* () {
              if (!input.isAppFrame(event))
                return yield* Effect.fail(new Error("Creation is unavailable."))
              if (!input.localGateway(event))
                return failed(
                  "Enter a folder path on a paired computer, or choose a folder in the desktop app.",
                )
              const window = BrowserWindow.fromWebContents(event.sender)
              if (!window) return failed("The desktop window is unavailable.")
              return yield* Effect.tryPromise(() =>
                dialog.showOpenDialog(window, {
                  title: "Choose a folder",
                  properties: ["openDirectory"],
                }),
              ).pipe(
                Effect.map(
                  (result): DesktopFolderChoice => ({
                    kind: "picked_folder",
                    path: result.canceled
                      ? null
                      : (result.filePaths[0] ?? null),
                  }),
                ),
                Effect.catch(() =>
                  Effect.succeed(failed("The folder could not be selected.")),
                ),
              )
            }),
          ),
        )
      }),
      () =>
        Effect.sync(() => {
          ipcMain.removeHandler(clientCreationFolderChannel)
          ipcMain.removeHandler(desktopShellRevealPathChannel)
          ipcMain.removeHandler(desktopShellPathExistsChannel)
        }),
    )
  })
