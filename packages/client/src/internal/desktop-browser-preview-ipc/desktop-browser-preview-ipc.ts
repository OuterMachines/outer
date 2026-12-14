import { Schema } from "effect"

export const DESKTOP_BROWSER_PREVIEW_PARTITION = "persist:outer-browser-preview"

export const DESKTOP_BROWSER_PREVIEW_WEB_PREFERENCES =
  "contextIsolation=true,sandbox=true,nodeIntegration=false"

export const DESKTOP_BROWSER_PREVIEW_START_PICK_CHANNEL =
  "outer:browser-preview:start-pick"

export const DESKTOP_BROWSER_PREVIEW_CANCEL_PICK_CHANNEL =
  "outer:browser-preview:cancel-pick"

export const DESKTOP_BROWSER_PREVIEW_PICK_CHANNEL =
  "outer:browser-preview:element-picked"

export const DESKTOP_BROWSER_PREVIEW_POINTER_DOWN_CHANNEL =
  "outer:browser-preview:pointer-down"

export const desktopBrowserPreviewCapturePageChannel =
  "outer:desktop-shell:browser-preview:capture-page"

export const desktopBrowserPreviewDownloadEventChannel =
  "outer:desktop-shell:browser-preview:download"

export const desktopBrowserPreviewRevealDownloadChannel =
  "outer:desktop-shell:browser-preview:reveal-download"

export const desktopBrowserPreviewForgetDownloadChannel =
  "outer:desktop-shell:browser-preview:forget-download"

export const desktopBrowserPreviewOpenTabChannel =
  "outer:desktop-shell:browser-preview:open-tab"

export const DesktopBrowserPreviewCapturePageInputSchema = Schema.Struct({
  webContentsId: Schema.Int,
})
export type DesktopBrowserPreviewCapturePageInput =
  typeof DesktopBrowserPreviewCapturePageInputSchema.Type

export const DesktopBrowserPreviewCapturePageResultSchema = Schema.NullOr(
  Schema.Uint8Array,
)

export const DesktopBrowserPreviewDownloadEventSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  sizeBytes: Schema.Number,
  state: Schema.Literals([
    "progressing",
    "completed",
    "interrupted",
    "cancelled",
  ]),
})
export type DesktopBrowserPreviewDownloadEvent =
  typeof DesktopBrowserPreviewDownloadEventSchema.Type

export const DesktopBrowserPreviewDownloadIdSchema = Schema.Struct({
  id: Schema.NonEmptyString,
})
export type DesktopBrowserPreviewDownloadId =
  typeof DesktopBrowserPreviewDownloadIdSchema.Type

export const DesktopBrowserPreviewOpenTabEventSchema = Schema.Struct({
  url: Schema.NonEmptyString,
})
export type DesktopBrowserPreviewOpenTabEvent =
  typeof DesktopBrowserPreviewOpenTabEventSchema.Type

export const DesktopBrowserPreviewPickedElementSchema = Schema.Struct({
  label: Schema.NonEmptyString,
  selector: Schema.NonEmptyString,
  excerpt: Schema.optional(Schema.String),
  rect: Schema.Struct({
    left: Schema.Number,
    top: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  }),
  stageWidth: Schema.Number,
  stageHeight: Schema.Number,
})
export type DesktopBrowserPreviewPickedElement =
  typeof DesktopBrowserPreviewPickedElementSchema.Type

export const DesktopBrowserPreviewPickMessageSchema = Schema.Union([
  Schema.Struct({ cancelled: Schema.Literal(true) }),
  Schema.Struct({
    cancelled: Schema.Literal(false),
    picked: DesktopBrowserPreviewPickedElementSchema,
  }),
])
export type DesktopBrowserPreviewPickMessage =
  typeof DesktopBrowserPreviewPickMessageSchema.Type

export interface DesktopBrowserPreviewBridge {
  readonly partition: string
  readonly webPreferences: string
  readonly capturePage: (webContentsId: number) => Promise<Uint8Array | null>
  readonly revealDownload: (id: string) => Promise<void>
  readonly forgetDownload: (id: string) => Promise<void>
  readonly subscribeDownloads: (
    listener: (event: DesktopBrowserPreviewDownloadEvent) => void,
  ) => () => void
  readonly subscribeOpenTab: (
    listener: (event: DesktopBrowserPreviewOpenTabEvent) => void,
  ) => () => void
}
