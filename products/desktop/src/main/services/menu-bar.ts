import type { MenuBarRoot } from "@main/services/menu-bar-roots"
import type { NetworkOptionView } from "@outer/gate/contracts/network-option"
import {
  Menu as ElectronMenu,
  type MenuItemConstructorOptions,
  nativeImage,
  Tray,
} from "electron"
import type {
  DesktopNetworkOptions,
  DesktopNetworkStatus,
} from "@/shared/ipc/desktop-settings-ipc"
import type { ServerProfile, ServerState } from "@/shared/ipc/server-ipc"

type MenuBarController = {
  readonly refresh: () => void
  readonly destroy: () => void
}

type MenuBarOptions = {
  readonly platform: NodeJS.Platform
  readonly productName: string
  readonly getServerState: () => ServerState
  readonly getServerProfiles: () => ServerProfile[]
  readonly getNetworkStatus: () => DesktopNetworkStatus
  readonly hasOpenWindow: () => boolean
  readonly onOpenApp: () => void
  readonly onOpenServerSettings: () => void
  readonly onSelectServerProfile: (profileID: string) => void
  readonly onStartServer: () => void
  readonly onDisconnectGateway: () => void
  readonly onSetNetworkOption: (optionId: string, on: boolean) => void
  readonly onOpenNetworkOptionLink: (url: string) => void
  readonly refreshNetworkStatus?: () => void
  readonly subscribeNetworkStatus?: (listener: () => void) => () => void
  readonly onSetWebAppServing: (enabled: boolean) => void
  readonly onOpenWebApp: (url: string) => void
  readonly onQuitApp: () => void
  readonly loadRoots?: () => Promise<readonly MenuBarRoot[]>
  readonly menuServer?: () => string | null
  readonly onOpenRoot?: (taskTree: MenuBarRoot) => void
  readonly onOpenRoots?: () => void
  readonly runtime?: MenuBarRuntime
}

interface MenuBarRuntime {
  readonly createTray: () => MenuBarTrayPort
  readonly buildFromTemplate: (
    template: ReadonlyArray<MenuBarMenuItem>,
    onShown: () => void,
  ) => MenuBarRenderedMenu
}

export type MenuBarMenuItemClick = NonNullable<
  MenuItemConstructorOptions["click"]
> &
  (() => void)

export type MenuBarMenuItem = Omit<
  MenuItemConstructorOptions,
  "click" | "submenu"
> & {
  readonly click?: MenuBarMenuItemClick
  readonly submenu?:
    | MenuBarMenuItem[]
    | ReturnType<typeof ElectronMenu.buildFromTemplate>
}

interface MenuBarRenderedMenu {
  readonly template: ReadonlyArray<MenuBarMenuItem>
  readonly nativeMenu?: ReturnType<typeof ElectronMenu.buildFromTemplate>
}

type MenuBarTrayEvent = "click" | "mouse-enter"

interface MenuBarTrayPort {
  readonly setToolTip: (tooltip: string) => void
  readonly setTitle: (title: string) => void
  readonly setContextMenu: (menu: MenuBarRenderedMenu) => void
  readonly on: (event: MenuBarTrayEvent, listener: () => void) => void
  readonly removeListener: (
    event: MenuBarTrayEvent,
    listener: () => void,
  ) => void
  readonly destroy: () => void
}

type MenuBarTaskSnapshot =
  | { kind: "loading" }
  | { kind: "ready"; taskTrees: readonly MenuBarRoot[] }
  | { kind: "error"; message: string }

type MenuBarTaskSection = {
  readonly snapshot: MenuBarTaskSnapshot
  readonly onOpenRoot: (taskTree: MenuBarRoot) => void
  readonly onOpenRoots: () => void
  readonly onRefreshRoots: () => void
}

type BackgroundApplicationMenuOptions = {
  readonly getServerProfiles: () => ServerProfile[]
  readonly productName: string
  readonly onBackgroundApp: () => void
  readonly onCloseWindow: () => void
  readonly onOpenServerSettings: () => void
  readonly onSelectServerProfile: (profileID: string) => void
  readonly onOpenSettings: () => void
}

type StandardApplicationMenuOptions = {
  readonly getServerProfiles: () => ServerProfile[]
  readonly productName: string
  readonly onCloseWindow: () => void
  readonly onOpenServerSettings: () => void
  readonly onSelectServerProfile: (profileID: string) => void
  readonly onOpenSettings: () => void
  readonly onQuitApp: () => void
}

function fire(action: () => void) {
  try {
    action()
  } catch {
    // Electron menu click handlers are fire-and-forget; lifecycle code logs failures.
  }
}

function statusLabel(productName: string, state: ServerState) {
  switch (state) {
    case "ready":
      return `${productName} local server is running`
    case "starting":
      return `${productName} local server is starting`
    case "error":
      return `${productName} local server needs attention`
    case "idle":
    default:
      return `${productName} local server is stopped`
  }
}

const MAX_ACTIVE_ROOTS = 5
const MAX_RECENT_ROOTS = 8
const MAX_ROOT_TITLE_LENGTH = 56

function isActiveRoot(taskTree: MenuBarRoot): boolean {
  return (
    taskTree.status === "running" ||
    taskTree.status === "waiting" ||
    taskTree.status === "blocked"
  )
}

function rootStatusLabel(taskTree: MenuBarRoot): string {
  if (taskTree.unread && !isActiveRoot(taskTree)) return "Unread"

  switch (taskTree.status) {
    case "running":
      return "Working"
    case "waiting":
      return "Needs attention"
    case "blocked":
      return "Blocked"
    case "completed":
      return "Complete"
    case "canceled":
      return "Canceled"
    case "open":
    default:
      return "Ready"
  }
}

function rootStatusGlyph(taskTree: MenuBarRoot): string {
  if (taskTree.unread && !isActiveRoot(taskTree)) return "🔵"

  switch (taskTree.status) {
    case "running":
      return "🟠"
    case "waiting":
      return "🟡"
    case "blocked":
      return "🔴"
    case "completed":
      return "🟢"
    case "canceled":
      return "⚪️"
    case "open":
    default:
      return "🔵"
  }
}

function truncateRootTitle(title: string): string {
  const normalized = title.replaceAll(/\s+/g, " ").trim()
  if (normalized.length <= MAX_ROOT_TITLE_LENGTH) return normalized
  return `${normalized.slice(0, MAX_ROOT_TITLE_LENGTH - 1).trimEnd()}…`
}

function buildTaskMenuItem(
  taskTree: MenuBarRoot,
  onOpenRoot: (taskTree: MenuBarRoot) => void,
): MenuBarMenuItem {
  return {
    label: `${rootStatusGlyph(taskTree)}  ${truncateRootTitle(taskTree.title)} — ${rootStatusLabel(taskTree)}`,
    click: () => fire(() => onOpenRoot(taskTree)),
  }
}

function buildMenuBarTaskItems(input: MenuBarTaskSection): MenuBarMenuItem[] {
  return [
    {
      label: "Tasks",
      submenu: buildMenuBarTaskSubmenu(input),
    },
    { type: "separator" },
  ]
}

function buildMenuBarTaskSubmenu(input: MenuBarTaskSection): MenuBarMenuItem[] {
  if (input.snapshot.kind === "loading") {
    return [
      { label: "Loading Tasks…", enabled: false },
      { type: "separator" },
      {
        label: "Open Task List",
        click: () => fire(() => input.onOpenRoots()),
      },
      {
        label: "Refresh Task Status",
        click: () => fire(() => input.onRefreshRoots()),
      },
    ]
  }

  if (input.snapshot.kind === "error") {
    return [
      {
        label: input.snapshot.message,
        enabled: false,
      },
      { type: "separator" },
      {
        label: "Open Task List",
        click: () => fire(() => input.onOpenRoots()),
      },
      {
        label: "Refresh Task Status",
        click: () => fire(() => input.onRefreshRoots()),
      },
    ]
  }

  const active = input.snapshot.taskTrees
    .filter(isActiveRoot)
    .slice(0, MAX_ACTIVE_ROOTS)
  const recent = input.snapshot.taskTrees
    .filter((taskTree) => !isActiveRoot(taskTree))
    .slice(0, MAX_RECENT_ROOTS)
  const shownCount = active.length + recent.length
  const hiddenCount = Math.max(0, input.snapshot.taskTrees.length - shownCount)
  const items: MenuBarMenuItem[] = []

  if (active.length > 0) {
    items.push({ label: "Active Tasks", enabled: false })
    items.push(
      ...active.map((taskTree) =>
        buildTaskMenuItem(taskTree, (selected) => input.onOpenRoot(selected)),
      ),
    )
  }

  if (recent.length > 0) {
    if (active.length > 0) items.push({ type: "separator" })
    items.push({ label: "Recent Tasks", enabled: false })
    items.push(
      ...recent.map((taskTree) =>
        buildTaskMenuItem(taskTree, (selected) => input.onOpenRoot(selected)),
      ),
    )
  }

  if (items.length === 0) {
    items.push({ label: "No Tasks Yet", enabled: false })
  } else if (hiddenCount > 0) {
    items.push({
      label: `Show ${hiddenCount} More ${hiddenCount === 1 ? "Task" : "Tasks"}…`,
      click: () => fire(() => input.onOpenRoots()),
    })
  }

  items.push(
    { type: "separator" },
    {
      label: "Open Task List",
      click: () => fire(() => input.onOpenRoots()),
    },
    {
      label: "Refresh Task Status",
      click: () => fire(() => input.onRefreshRoots()),
    },
  )
  return items
}

function buildSelectServerMenuItem(input: {
  readonly getServerProfiles: () => ServerProfile[]
  readonly onOpenServerSettings: () => void
  readonly onSelectServerProfile: (profileID: string) => void
}): MenuBarMenuItem {
  const profiles = input.getServerProfiles()
  const profileItems: MenuBarMenuItem[] =
    profiles.length === 0
      ? [
          {
            label: "No Servers",
            enabled: false,
          },
        ]
      : profiles.map((profile) => ({
          label: profile.name,
          type: "radio" as const,
          checked: profile.active,
          click: () => {
            if (!profile.active) {
              fire(() => input.onSelectServerProfile(profile.id))
            }
          },
        }))

  return {
    label: "Select Server",
    submenu: [
      ...profileItems,
      { type: "separator" },
      {
        label: "Server Settings…",
        click: () => fire(() => input.onOpenServerSettings()),
      },
    ],
  }
}

function buildNetworkOptionItems(input: {
  readonly networkOptions: DesktopNetworkOptions
  readonly onSetNetworkOption: (optionId: string, on: boolean) => void
  readonly onOpenNetworkOptionLink: (url: string) => void
}): MenuBarMenuItem[] {
  const status = input.networkOptions
  if (status.kind === "unread") return []
  const heading: MenuBarMenuItem = { label: "Network Options", enabled: false }
  if (status.kind === "unavailable")
    return [
      { type: "separator" },
      heading,
      { label: status.message, enabled: false },
    ]
  if (status.options.length === 0)
    return [
      { type: "separator" },
      heading,
      { label: "This computer has no network options.", enabled: false },
    ]
  return [
    { type: "separator" },
    heading,
    ...status.options.flatMap((option): MenuBarMenuItem[] => [
      {
        label: option.label,
        type: "checkbox",
        checked: option.on,
        enabled: option.locked === null,
        toolTip: option.summary,
        click: () =>
          fire(() => input.onSetNetworkOption(option.optionId, !option.on)),
      },
      ...(option.locked === null
        ? []
        : [{ label: option.locked, enabled: false }]),
      ...waitingItems(option, input.onOpenNetworkOptionLink),
    ]),
  ]
}

function waitingItems(
  option: NetworkOptionView,
  open: (url: string) => void,
): MenuBarMenuItem[] {
  const link = option.link
  if (option.state !== "needs_you" || link === null) return []
  return [
    ...(option.message === null
      ? []
      : [{ label: option.message, enabled: false }]),
    { label: "Continue…", click: () => fire(() => open(link)) },
  ]
}

const TRAY_ICON_PNG_BASE64 =
  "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"

function createTrayIcon() {
  const image = nativeImage.createFromBuffer(
    Buffer.from(TRAY_ICON_PNG_BASE64, "base64"),
    { scaleFactor: 2 },
  )
  image.setTemplateImage(true)
  return image
}

function buildMenuBarTrayMenuTemplate(
  input: Pick<
    MenuBarOptions,
    | "productName"
    | "getServerState"
    | "getServerProfiles"
    | "getNetworkStatus"
    | "hasOpenWindow"
    | "onOpenApp"
    | "onOpenServerSettings"
    | "onSelectServerProfile"
    | "onStartServer"
    | "onDisconnectGateway"
    | "onSetNetworkOption"
    | "onOpenNetworkOptionLink"
    | "onSetWebAppServing"
    | "onOpenWebApp"
    | "onQuitApp"
  >,
  taskSection?: MenuBarTaskSection,
): MenuBarMenuItem[] {
  const state = input.getServerState()
  const networkStatus = input.getNetworkStatus()
  const isStarting = state === "starting"
  const isReady = state === "ready"
  const webAppUrl =
    networkStatus.webAppServing && networkStatus.running
      ? networkStatus.localUrl
      : null

  const serverAction: MenuBarMenuItem = isReady
    ? {
        label: "Disconnect Gateway",
        enabled: !isStarting,
        click: () => fire(() => input.onDisconnectGateway()),
      }
    : {
        label: "Start Server",
        enabled: !isStarting,
        click: () => fire(() => input.onStartServer()),
      }

  const networkActions: MenuBarMenuItem[] = [
    ...buildNetworkOptionItems({
      networkOptions: networkStatus.networkOptions,
      onSetNetworkOption: input.onSetNetworkOption,
      onOpenNetworkOptionLink: input.onOpenNetworkOptionLink,
    }),
    { type: "separator" },
    {
      label: "Serve Web App",
      type: "checkbox",
      checked: networkStatus.webAppServing,
      enabled: !isStarting && networkStatus.webAppLocked === null,
      click: () =>
        fire(() => input.onSetWebAppServing(!networkStatus.webAppServing)),
    },
    ...(networkStatus.webAppLocked === null
      ? []
      : [{ label: networkStatus.webAppLocked, enabled: false }]),
    {
      label: "Open Web App",
      enabled: webAppUrl !== null,
      click: () => {
        if (webAppUrl !== null) fire(() => input.onOpenWebApp(webAppUrl))
      },
    },
  ]

  return [
    ...(taskSection ? buildMenuBarTaskItems(taskSection) : []),
    {
      label: statusLabel(input.productName, state),
      enabled: false,
    },
    {
      label: input.hasOpenWindow()
        ? `Show ${input.productName}`
        : `Open ${input.productName}`,
      click: () => fire(() => input.onOpenApp()),
    },
    buildSelectServerMenuItem(input),
    serverAction,
    ...networkActions,
    { type: "separator" },
    {
      label: `Quit ${input.productName}`,
      click: () => fire(() => input.onQuitApp()),
    },
  ]
}

export function buildBackgroundApplicationMenuTemplate(
  input: BackgroundApplicationMenuOptions,
): MenuBarMenuItem[] {
  return [
    {
      label: input.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: "Settings…",
          accelerator: "Command+,",
          click: () => fire(() => input.onOpenSettings()),
        },
        buildSelectServerMenuItem(input),
        { type: "separator" },
        {
          label: `Close ${input.productName} Window`,
          accelerator: "Command+Q",
          click: () => fire(() => input.onBackgroundApp()),
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        {
          label: "Close Window",
          click: () => fire(() => input.onCloseWindow()),
        },
        { type: "separator" },
        { role: "front" },
      ],
    },
  ]
}

export function buildStandardApplicationMenuTemplate(
  input: StandardApplicationMenuOptions,
): MenuBarMenuItem[] {
  return [
    {
      label: input.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: "Settings…",
          accelerator: "Command+,",
          click: () => fire(() => input.onOpenSettings()),
        },
        buildSelectServerMenuItem(input),
        { type: "separator" },
        {
          label: `Quit ${input.productName}`,
          accelerator: "Command+Q",
          click: () => fire(() => input.onQuitApp()),
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        {
          label: "Close Window",
          click: () => fire(() => input.onCloseWindow()),
        },
        { type: "separator" },
        { role: "front" },
      ],
    },
  ]
}

export function createMenuBarController(
  input: MenuBarOptions,
): MenuBarController | null {
  if (input.platform !== "darwin") {
    return null
  }

  const runtime: MenuBarRuntime = input.runtime ?? {
    createTray: () => {
      const tray = new Tray(createTrayIcon())
      return {
        setToolTip: (tooltip) => tray.setToolTip(tooltip),
        setTitle: (title) => tray.setTitle(title),
        setContextMenu: (menu) => {
          if (menu.nativeMenu) tray.setContextMenu(menu.nativeMenu)
        },
        on: (event, listener) => {
          if (event === "click") tray.on("click", listener)
          else tray.on("mouse-enter", listener)
        },
        removeListener: (event, listener) => {
          if (event === "click") tray.removeListener("click", listener)
          else tray.removeListener("mouse-enter", listener)
        },
        destroy: () => tray.destroy(),
      }
    },
    buildFromTemplate: (template, onShown) => {
      const nativeMenu = ElectronMenu.buildFromTemplate([...template])
      nativeMenu.on("menu-will-show", onShown)
      return { template, nativeMenu }
    },
  }
  const tray = runtime.createTray()
  tray.setToolTip(input.productName)

  let destroyed = false
  let taskSnapshot: MenuBarTaskSnapshot | undefined = input.loadRoots
    ? { kind: "loading" }
    : undefined
  let taskRefresh: Promise<void> | undefined
  let generation = 0
  const currentServer = () => input.menuServer?.() ?? null
  let heldFor = currentServer()
  const dropIfServerMoved = () => {
    const server = currentServer()
    if (server === heldFor) return
    heldFor = server
    generation += 1
    taskRefresh = undefined
    if (taskSnapshot !== undefined) taskSnapshot = { kind: "loading" }
  }

  const setTrayTitle = () => {
    if (taskSnapshot?.kind !== "ready") {
      tray.setTitle("")
      return
    }
    const activeCount = taskSnapshot.taskTrees.filter(isActiveRoot).length
    const unreadCount = taskSnapshot.taskTrees.filter(
      (taskTree) => taskTree.unread,
    ).length
    tray.setTitle(
      activeCount > 0 && unreadCount > 0
        ? `${activeCount} · ${unreadCount}`
        : "",
    )
  }

  const render = () => {
    if (destroyed) return
    dropIfServerMoved()
    setTrayTitle()
    tray.setContextMenu(
      runtime.buildFromTemplate(
        buildMenuBarTrayMenuTemplate(
          input,
          taskSnapshot && input.onOpenRoot && input.onOpenRoots
            ? {
                snapshot: taskSnapshot,
                onOpenRoot: (taskTree) => input.onOpenRoot?.(taskTree),
                onOpenRoots: () => input.onOpenRoots?.(),
                onRefreshRoots: () => {
                  void refreshRoots()
                },
              }
            : undefined,
        ),
        () => {
          void refreshRoots()
        },
      ),
    )
  }

  const refreshRoots = (): Promise<void> => {
    if (destroyed || !input.loadRoots) return Promise.resolve()
    dropIfServerMoved()
    if (taskRefresh) return taskRefresh

    if (taskSnapshot?.kind !== "ready") {
      taskSnapshot = { kind: "loading" }
      render()
    }

    const readFor = { generation, server: currentServer() }
    const current = () =>
      readFor.generation === generation && readFor.server === currentServer()
    const pending = input
      .loadRoots()
      .then((taskTrees) => {
        if (current()) taskSnapshot = { kind: "ready", taskTrees }
      })
      .catch((cause) => {
        if (!current()) return
        taskSnapshot = {
          kind: "error",
          message:
            cause instanceof Error && cause.message.trim()
              ? cause.message
              : "Tasks are unavailable.",
        }
      })
      .finally(() => {
        if (readFor.generation === generation) taskRefresh = undefined
        render()
      })
    taskRefresh = pending
    return pending
  }

  const refreshNetworkStatus = () => {
    if (!destroyed) input.refreshNetworkStatus?.()
  }

  const refresh = () => {
    render()
    refreshNetworkStatus()
  }

  tray.on("click", refreshNetworkStatus)
  tray.on("mouse-enter", refreshNetworkStatus)
  const unsubscribeNetworkStatus = input.subscribeNetworkStatus?.(render)

  refresh()

  return {
    refresh,
    destroy() {
      if (destroyed) return
      destroyed = true
      tray.removeListener("click", refreshNetworkStatus)
      tray.removeListener("mouse-enter", refreshNetworkStatus)
      unsubscribeNetworkStatus?.()
      tray.destroy()
    },
  }
}
