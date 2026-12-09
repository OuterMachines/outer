import fs from "node:fs"
import * as NodePath from "@effect/platform-node/NodePath"
import { Log } from "@main/services/log"
import { Effect, Option, Schema } from "effect"
import { Path } from "effect/Path"
import { app, screen } from "electron"

const DesktopWindowStateKeySchema = Schema.Literals(["app"])

type DesktopWindowStateKey = typeof DesktopWindowStateKeySchema.Type

const WindowStateSizeSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThan(0),
)

const WindowStateCoordinateSchema = Schema.Number.check(Schema.isFinite())

const RawWindowStateSchema = Schema.Struct({
  x: Schema.NullOr(WindowStateCoordinateSchema),
  y: Schema.NullOr(WindowStateCoordinateSchema),
  width: WindowStateSizeSchema,
  height: WindowStateSizeSchema,
  isMaximized: Schema.optional(Schema.Boolean),
})

const WindowStateFileSchema = Schema.Struct({
  windows: Schema.Record(Schema.String, RawWindowStateSchema),
})

type RawWindowState = typeof RawWindowStateSchema.Type

interface WindowState {
  x: number | null
  y: number | null
  width: number
  height: number
  isMaximized: boolean
}

export interface WindowStateWindow {
  readonly getNormalBounds: () => {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  readonly isMaximized: () => boolean
  readonly on: (event: string, listener: () => void) => void
}

interface WindowStateOwner {
  readonly directory: string
  readonly file: string
  readonly logError: Log.Logger["error"]
  readonly displayWorkAreas: () => ReadonlyArray<WindowStateRectangle>
  readonly primaryWorkArea: () => WindowStateRectangle
}

interface WindowStateRectangle {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

type InitialWindowState = WindowState & { readonly firstLaunch: boolean }

const FIRST_LAUNCH_SHARE_OF_WORK_AREA = 0.75

const firstLaunchWindowState = (
  workArea: WindowStateRectangle,
): InitialWindowState => {
  const width = Math.round(workArea.width * FIRST_LAUNCH_SHARE_OF_WORK_AREA)
  const height = Math.round(workArea.height * FIRST_LAUNCH_SHARE_OF_WORK_AREA)
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
    isMaximized: false,
    firstLaunch: true,
  }
}

type WindowStateStore = Partial<Record<DesktopWindowStateKey, WindowState>>

const WINDOW_STATE_KEYS: readonly DesktopWindowStateKey[] = ["app"]

const WINDOW_STATE_SAVE_DELAY_MS = 250

function normalizeWindowState(state: RawWindowState): WindowState {
  return {
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    isMaximized: state.isMaximized === true,
  }
}

const isVisibleWindowState = (
  state: WindowState,
  displays: ReadonlyArray<WindowStateRectangle>,
) => {
  const x = state.x
  const y = state.y
  if (x === null || y === null) return true
  return displays.some((display) => {
    const overlapWidth =
      Math.min(x + state.width, display.x + display.width) -
      Math.max(x, display.x)
    const overlapHeight =
      Math.min(y + state.height, display.y + display.height) -
      Math.max(y, display.y)
    return overlapWidth >= 64 && overlapHeight >= 64
  })
}

function decodeWindowState(input: unknown): WindowState | null {
  const decoded = Schema.decodeUnknownOption(RawWindowStateSchema)(input)
  return Option.isSome(decoded) ? normalizeWindowState(decoded.value) : null
}

function decodeWindowStateStore(input: unknown): WindowStateStore | null {
  const decoded = Schema.decodeUnknownOption(WindowStateFileSchema)(input)
  if (Option.isNone(decoded)) return null
  const store: WindowStateStore = {}
  for (const key of WINDOW_STATE_KEYS) {
    const state = decodeWindowState(decoded.value.windows[key])
    if (state) store[key] = state
  }
  return store
}

function readWindowStateStore(owner: WindowStateOwner): WindowStateStore {
  return Effect.runSync(
    Effect.gen(function* () {
      const exists = yield* Effect.try({
        try: () => fs.existsSync(owner.file),
        catch: (error) => error,
      })
      if (!exists) {
        return {}
      }

      const raw = yield* Effect.try({
        try: () => fs.readFileSync(owner.file, "utf-8"),
        catch: (error) => error,
      })
      const parsed = yield* Effect.try({
        try: () => JSON.parse(raw),
        catch: (error) => error,
      })
      const store = decodeWindowStateStore(parsed)
      if (!store) {
        return yield* Effect.fail(new Error("Invalid window state file"))
      }

      return store
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          owner.logError("Failed to read window state", {
            error: error instanceof Error ? error : new Error(String(error)),
          })
          return {}
        }),
      ),
    ),
  )
}

function writeWindowStateStore(
  owner: WindowStateOwner,
  store: WindowStateStore,
): void {
  Effect.runSync(
    Effect.try({
      try: () => {
        fs.mkdirSync(owner.directory, { recursive: true })
        fs.writeFileSync(
          owner.file,
          JSON.stringify({ windows: store }, null, 2),
        )
      },
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          owner.logError("Failed to write window state", {
            error: error instanceof Error ? error : new Error(String(error)),
          })
        }),
      ),
    ),
  )
}

function readWindowState(
  owner: WindowStateOwner,
  key: DesktopWindowStateKey,
): InitialWindowState {
  const saved = readWindowStateStore(owner)[key]
  if (saved === undefined)
    return firstLaunchWindowState(owner.primaryWorkArea())
  const state = { ...saved, firstLaunch: false }
  return isVisibleWindowState(state, owner.displayWorkAreas())
    ? state
    : { ...state, x: null, y: null }
}

function writeWindowState(
  owner: WindowStateOwner,
  key: DesktopWindowStateKey,
  state: WindowState,
): void {
  writeWindowStateStore(owner, {
    ...readWindowStateStore(owner),
    [key]: state,
  })
}

function getCurrentWindowState(mainWindow: WindowStateWindow): WindowState {
  const bounds = mainWindow.getNormalBounds()
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized: mainWindow.isMaximized(),
  }
}

function makeWindowStatePersistence(input: {
  readonly directory: string
  readonly logger?: Pick<Log.Logger, "error">
  readonly displayWorkAreas?: () => ReadonlyArray<WindowStateRectangle>
  readonly primaryWorkArea: () => WindowStateRectangle
}) {
  const file = Effect.runSync(
    Effect.gen(function* () {
      const path = yield* Path
      return path.join(input.directory, "window-state.json")
    }).pipe(Effect.provide(NodePath.layer)),
  )
  const logger = input.logger ?? Log.create({ service: "window-state" })
  const owner: WindowStateOwner = {
    directory: input.directory,
    file,
    logError: (message, extra) => logger.error(message, extra),
    displayWorkAreas: input.displayWorkAreas ?? (() => []),
    primaryWorkArea: input.primaryWorkArea,
  }
  const getInitial = (key: DesktopWindowStateKey = "app"): InitialWindowState =>
    readWindowState(owner, key)
  const attach = (
    mainWindow: WindowStateWindow,
    key: DesktopWindowStateKey = "app",
  ): void => {
    let pendingSave: NodeJS.Timeout | undefined

    const clearPendingSave = () => {
      if (!pendingSave) return
      clearTimeout(pendingSave)
      pendingSave = undefined
    }

    const saveWindowState = () => {
      clearPendingSave()
      writeWindowState(owner, key, getCurrentWindowState(mainWindow))
    }

    const scheduleWindowStateSave = () => {
      clearPendingSave()
      pendingSave = setTimeout(saveWindowState, WINDOW_STATE_SAVE_DELAY_MS)
      pendingSave.unref?.()
    }

    mainWindow.on("resize", scheduleWindowStateSave)
    mainWindow.on("move", scheduleWindowStateSave)
    mainWindow.on("maximize", saveWindowState)
    mainWindow.on("unmaximize", saveWindowState)
    mainWindow.on("close", () => {
      saveWindowState()
    })
  }
  return {
    getInitialWindowState: getInitial,
    attachWindowStatePersistence: attach,
  }
}

let defaultPersistence:
  | ReturnType<typeof makeWindowStatePersistence>
  | undefined
function getDefaultPersistence() {
  defaultPersistence ??= makeWindowStatePersistence({
    directory: app.getPath("userData"),
    displayWorkAreas: () =>
      screen.getAllDisplays().map(({ workArea }) => workArea),
    primaryWorkArea: () => screen.getPrimaryDisplay().workArea,
  })
  return defaultPersistence
}

export function getInitialWindowState(
  key: DesktopWindowStateKey = "app",
): InitialWindowState {
  return getDefaultPersistence().getInitialWindowState(key)
}

export function attachWindowStatePersistence(
  mainWindow: WindowStateWindow,
  key: DesktopWindowStateKey = "app",
): void {
  getDefaultPersistence().attachWindowStatePersistence(mainWindow, key)
}
