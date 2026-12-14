import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync } from "node:fs"
import { join, parse } from "node:path"
import {
  DESKTOP_BROWSER_PREVIEW_PARTITION,
  DesktopBrowserPreviewCapturePageInputSchema,
  DesktopBrowserPreviewDownloadEventSchema,
  DesktopBrowserPreviewDownloadIdSchema,
  desktopBrowserPreviewCapturePageChannel,
  desktopBrowserPreviewDownloadEventChannel,
  desktopBrowserPreviewForgetDownloadChannel,
  desktopBrowserPreviewRevealDownloadChannel,
  type DesktopBrowserPreviewDownloadEvent,
} from "@outer/client/desktop-shell-contract"
import { Effect, FiberSet, Schema } from "effect"
import { app, ipcMain, session, shell, webContents } from "electron"

const MAX_TRACKED_DOWNLOADS = 200
const MAX_DOWNLOAD_COLLISIONS = 9_999

const decodeCapturePageInput = Schema.decodeUnknownEffect(
  DesktopBrowserPreviewCapturePageInputSchema,
  { onExcessProperty: "error" },
)
const decodeDownloadId = Schema.decodeUnknownEffect(
  DesktopBrowserPreviewDownloadIdSchema,
  { onExcessProperty: "error" },
)
const encodeDownloadEvent = Schema.encodeSync(
  DesktopBrowserPreviewDownloadEventSchema,
)

function sanitizeDownloadFilename(raw: string): string {
  const cleaned = raw
    .replaceAll("\0", "")
    .replace(/^[/\\]+/u, "")
    .replace(/[/\\]/gu, "_")
    .replace(/^\.+/u, "")
    .trim()
  if (cleaned.length === 0) return "download"
  return cleaned.slice(0, 200)
}

function chooseDownloadSavePath(directory: string, filename: string): string {
  try {
    mkdirSync(directory, { recursive: true })
    const parsed = parse(filename)
    for (let index = 0; index <= MAX_DOWNLOAD_COLLISIONS; index += 1) {
      const candidateName =
        index === 0
          ? filename
          : `${parsed.name} (${String(index)})${parsed.ext}`
      const candidate = join(directory, candidateName)
      if (!existsSync(candidate)) return candidate
    }
    return join(directory, `${randomUUID()}-${filename}`)
  } catch {
    return join(directory, `${randomUUID()}-${filename}`)
  }
}

type TrackedDownload = {
  readonly path: string
  readonly ownerId: number
}

export const registerDesktopBrowserPreviewIpc = (input: {
  readonly isAppFrame: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
}) =>
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make<void, Error>()
    const run = yield* FiberSet.runtimePromise(fibers)()
    const downloads = new Map<string, TrackedDownload>()
    let disposed = false
    let detachDownloads: (() => void) | undefined

    const trackDownload = (id: string, entry: TrackedDownload) => {
      downloads.set(id, entry)
      while (downloads.size > MAX_TRACKED_DOWNLOADS) {
        const oldest = downloads.keys().next()
        if (oldest.done) break
        downloads.delete(oldest.value)
      }
    }

    const installDownloadListener = () => {
      if (disposed || detachDownloads !== undefined) return
      const previewSession = session.fromPartition(
        DESKTOP_BROWSER_PREVIEW_PARTITION,
      )
      const onWillDownload = (
        _event: Electron.Event,
        item: Electron.DownloadItem,
        guest: Electron.WebContents,
      ) => {
        const host = guest.hostWebContents
        if (host === null || host.isDestroyed()) return
        const filename = sanitizeDownloadFilename(item.getFilename())
        const savePath = chooseDownloadSavePath(
          app.getPath("downloads"),
          filename,
        )
        item.setSavePath(savePath)
        const id = `dl-${randomUUID()}`
        trackDownload(id, { path: savePath, ownerId: host.id })

        const emit = (state: DesktopBrowserPreviewDownloadEvent["state"]) => {
          if (host.isDestroyed()) return
          const totalBytes = item.getTotalBytes()
          const sizeBytes =
            totalBytes > 0 ? totalBytes : item.getReceivedBytes()
          host.send(
            desktopBrowserPreviewDownloadEventChannel,
            encodeDownloadEvent({
              id,
              name: filename,
              sizeBytes,
              state,
            }),
          )
        }

        emit("progressing")
        item.on("updated", (_updateEvent, state) => {
          emit(state === "interrupted" ? "interrupted" : "progressing")
        })
        item.once("done", (_doneEvent, state) => {
          if (state === "completed") {
            emit("completed")
          } else if (state === "cancelled") {
            downloads.delete(id)
            emit("cancelled")
          } else {
            emit("interrupted")
          }
        })
      }
      previewSession.on("will-download", onWillDownload)
      detachDownloads = () => {
        previewSession.removeListener("will-download", onWillDownload)
      }
    }

    if (app.isReady()) {
      installDownloadListener()
    } else {
      void app.whenReady().then(() => {
        installDownloadListener()
      })
    }

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        ipcMain.handle(
          desktopBrowserPreviewCapturePageChannel,
          (event, request) =>
            run(
              Effect.gen(function* () {
                if (!input.isAppFrame(event)) {
                  return yield* Effect.fail(
                    new Error("Browser preview capture is unavailable."),
                  )
                }
                const decoded = yield* decodeCapturePageInput(request)
                const guest = webContents.fromId(decoded.webContentsId)
                const previewSession = session.fromPartition(
                  DESKTOP_BROWSER_PREVIEW_PARTITION,
                )
                if (
                  guest === undefined ||
                  guest.isDestroyed() ||
                  guest.hostWebContents?.id !== event.sender.id ||
                  guest.session !== previewSession
                ) {
                  return null
                }
                const image = yield* Effect.tryPromise(() =>
                  guest.capturePage(),
                )
                return image.isEmpty() ? null : new Uint8Array(image.toPNG())
              }),
            ),
        )

        ipcMain.handle(
          desktopBrowserPreviewRevealDownloadChannel,
          (event, request) =>
            run(
              Effect.gen(function* () {
                if (!input.isAppFrame(event)) {
                  yield* Effect.fail(
                    new Error("Browser preview downloads are unavailable."),
                  )
                }
                const decoded = yield* decodeDownloadId(request)
                const tracked = downloads.get(decoded.id)
                if (
                  tracked === undefined ||
                  tracked.ownerId !== event.sender.id
                ) {
                  return
                }
                shell.showItemInFolder(tracked.path)
              }),
            ),
        )

        ipcMain.handle(
          desktopBrowserPreviewForgetDownloadChannel,
          (event, request) =>
            run(
              Effect.gen(function* () {
                if (!input.isAppFrame(event)) {
                  yield* Effect.fail(
                    new Error("Browser preview downloads are unavailable."),
                  )
                }
                const decoded = yield* decodeDownloadId(request)
                const tracked = downloads.get(decoded.id)
                if (
                  tracked !== undefined &&
                  tracked.ownerId === event.sender.id
                ) {
                  downloads.delete(decoded.id)
                }
              }),
            ),
        )
      }),
      () =>
        Effect.sync(() => {
          disposed = true
          detachDownloads?.()
          detachDownloads = undefined
          downloads.clear()
          ipcMain.removeHandler(desktopBrowserPreviewCapturePageChannel)
          ipcMain.removeHandler(desktopBrowserPreviewRevealDownloadChannel)
          ipcMain.removeHandler(desktopBrowserPreviewForgetDownloadChannel)
        }),
    )
  })
