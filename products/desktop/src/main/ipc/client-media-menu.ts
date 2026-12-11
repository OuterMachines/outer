import {
  clientMediaMenuChannel,
  ClientMediaMenuRequestSchema,
  type ClientMediaMenuRequest,
} from "@outer/client/desktop-shell-contract"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { Cause, Effect, FiberSet, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
} from "electron"

const decodeRequest = Schema.decodeUnknownEffect(ClientMediaMenuRequestSchema, {
  onExcessProperty: "error",
})

const writeClipboard = (item: Record<string, string | Blob>) =>
  Effect.tryPromise(() => clipboard.write([new ClipboardItem(item)]))

const copyImage = (media: ClientMediaMenuRequest) => {
  const image = nativeImage.createFromBuffer(Buffer.from(media.bytes))
  return image.isEmpty()
    ? Effect.void
    : writeClipboard({
        "image/png": new Blob([new Uint8Array(image.toPNG())], {
          type: "image/png",
        }),
      })
}

const copyFile = (media: ClientMediaMenuRequest) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const directory = yield* fileSystem.makeTempDirectory({
      directory: app.getPath("temp"),
      prefix: "outer-media-",
    })
    const file = path.join(directory, path.basename(media.name))
    yield* fileSystem.writeFile(file, media.bytes)
    const url = yield* path.toFileUrl(file)
    yield* writeClipboard({ "text/uri-list": url.href })
  })

const copyMedia = (media: ClientMediaMenuRequest) =>
  media.kind === "image" ? copyImage(media) : copyFile(media)

const saveMedia = (window: BrowserWindow, media: ClientMediaMenuRequest) =>
  Effect.gen(function* () {
    const chosen = yield* Effect.tryPromise(() =>
      dialog.showSaveDialog(window, { defaultPath: media.name }),
    )
    if (chosen.canceled || chosen.filePath === undefined) return
    const fileSystem = yield* FileSystem
    yield* fileSystem.writeFile(chosen.filePath, media.bytes)
  })

export const registerClientMediaMenu = (input: {
  readonly isAppFrame: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
}) =>
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make<void, Error>()
    const run = yield* FiberSet.runtimePromise(fibers)()
    const act = (effect: Effect.Effect<void, Error, FileSystem | Path>) =>
      void run(
        effect.pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
          ),
        ),
      )
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        ipcMain.handle(clientMediaMenuChannel, (event, request) =>
          run(
            Effect.gen(function* () {
              if (!input.isAppFrame(event))
                return yield* Effect.fail(
                  new Error("The media menu is unavailable."),
                )
              const media = yield* decodeRequest(request)
              const window = BrowserWindow.fromWebContents(event.sender)
              if (!window)
                return yield* Effect.fail(
                  new Error("The desktop window is unavailable."),
                )
              const noun = media.kind === "image" ? "Image" : "Video"
              return yield* Effect.sync(() => {
                Menu.buildFromTemplate([
                  {
                    label: `Copy ${noun}`,
                    click: () => act(copyMedia(media)),
                  },
                  {
                    label: `Save ${noun}…`,
                    click: () => act(saveMedia(window, media)),
                  },
                ]).popup({ window })
              })
            }),
          ),
        ),
      ),
      () => Effect.sync(() => ipcMain.removeHandler(clientMediaMenuChannel)),
    )
  })
