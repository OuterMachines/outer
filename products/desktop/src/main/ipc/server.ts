import type { BrowserWindow, IpcMain } from "electron"
import type {
  ActiveProfileAuthStateInput,
  CreateRemoteServerProfileInput,
  CustomServerUrl,
  ServerProfile,
  UpdateRemoteServerProfileInput,
} from "@/shared/ipc/server-ipc"
import { ServerIpc } from "@/shared/ipc/server-ipc"

export type RegisterServerIpcInput = {
  onProfilesChanged?(profiles: ServerProfile[]): void
}

type DesktopServerApi = typeof import("@main/services/server").OuterServer
type ServerIpcApi = Pick<
  DesktopServerApi,
  | "addRemoteProfile"
  | "ensureReady"
  | "getActiveProfile"
  | "getCachedStatus"
  | "getCustomServerUrl"
  | "getStartupProgress"
  | "getStatus"
  | "listProfiles"
  | "refreshActiveAuthToken"
  | "refreshLocalAuthToken"
  | "reload"
  | "removeProfile"
  | "reorderProfiles"
  | "setActiveProfile"
  | "setActiveProfileAuthState"
  | "setCustomServerUrl"
  | "subscribeStartupProgress"
  | "updateRemoteProfile"
>

interface ServerIpcDependencies {
  readonly server: ServerIpcApi
  readonly ipcMain: Pick<IpcMain, "handle">
  readonly allWindows: typeof BrowserWindow.getAllWindows
}

let startupProgressBridgeRegistered = false

export function registerServerIpc(
  input: RegisterServerIpcInput = {},
  dependencies: ServerIpcDependencies,
) {
  const server = dependencies.server
  const notifyProfilesChanged = () => {
    input.onProfilesChanged?.(server.listProfiles())
  }

  // Ensures server is ready - can be called multiple times, all callers share the same promise
  dependencies.ipcMain.handle("outer:server:ensure-ready", () => {
    return server.ensureReady()
  })

  // Get current server status without starting
  dependencies.ipcMain.handle("outer:server:status", () => {
    return server.getStatus()
  })

  dependencies.ipcMain.handle(ServerIpc.startupProgressGet, () => {
    return server.getStartupProgress()
  })

  if (!startupProgressBridgeRegistered) {
    startupProgressBridgeRegistered = true
    server.subscribeStartupProgress((progress) => {
      for (const window of dependencies.allWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(ServerIpc.startupProgressChanged, progress)
        }
      }
    })
  }

  dependencies.ipcMain.handle("outer:server:cached-status", () => {
    return server.getCachedStatus()
  })

  dependencies.ipcMain.handle("outer:server:reload", () => {
    return server.reload()
  })

  // Get/set user's custom server URL preference
  dependencies.ipcMain.handle("outer:server:custom-url:get", () => {
    return server.getCustomServerUrl()
  })

  dependencies.ipcMain.handle(
    "outer:server:custom-url:set",
    (_event, url: CustomServerUrl) => {
      return server.setCustomServerUrl(url)
    },
  )

  dependencies.ipcMain.handle("outer:server:profiles:list", () => {
    return server.listProfiles()
  })

  dependencies.ipcMain.handle("outer:server:profiles:active:get", () => {
    return server.getActiveProfile()
  })

  dependencies.ipcMain.handle(
    "outer:server:profiles:active:set",
    (_event, id: string) => {
      const profile = server.setActiveProfile(id)
      notifyProfilesChanged()
      return profile
    },
  )

  dependencies.ipcMain.handle(
    "outer:server:profiles:remote:add",
    (_event, input: CreateRemoteServerProfileInput) => {
      const profile = server.addRemoteProfile(input)
      notifyProfilesChanged()
      return profile
    },
  )

  dependencies.ipcMain.handle(
    "outer:server:profiles:remote:update",
    (_event, input: UpdateRemoteServerProfileInput) => {
      const profile = server.updateRemoteProfile(input)
      notifyProfilesChanged()
      return profile
    },
  )

  dependencies.ipcMain.handle(
    "outer:server:profiles:remove",
    (_event, id: string) => {
      const result = server.removeProfile(id)
      notifyProfilesChanged()
      return result
    },
  )

  dependencies.ipcMain.handle(
    "outer:server:profiles:reorder",
    (_event, ids: string[]) => {
      const profiles = server.reorderProfiles(ids)
      notifyProfilesChanged()
      return profiles
    },
  )

  dependencies.ipcMain.handle("outer:server:local-token:refresh", () => {
    return server.refreshLocalAuthToken()
  })

  dependencies.ipcMain.handle("outer:server:active-token:refresh", () => {
    return server.refreshActiveAuthToken()
  })

  dependencies.ipcMain.handle(
    "outer:server:profiles:active:auth:set",
    (_event, input: ActiveProfileAuthStateInput) => {
      return server.setActiveProfileAuthState(input)
    },
  )
}
