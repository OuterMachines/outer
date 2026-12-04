import { configureDesktopApplicationPaths } from "@main/services/application-paths"
import { configureLinuxDesktopStartup } from "@main/services/linux-desktop-integration"
import {
  finishDesktopDataReset,
  resolveDesktopResetDataPaths,
} from "@main/services/reset-data"
import { configureDesktopSecureStorage } from "@main/services/secure-storage"
import { app } from "electron"
import { Effect } from "effect"

configureDesktopApplicationPaths()
if (app.isPackaged)
  Effect.runSync(
    finishDesktopDataReset(
      resolveDesktopResetDataPaths({
        homePath: app.getPath("home"),
        profileRoot: app.getPath("userData"),
        appDataPath: app.getPath("appData"),
        platform: process.platform,
        environment: process.env,
      }),
    ),
  )
Effect.runSync(
  configureDesktopSecureStorage({
    platform: process.platform,
    environment: process.env,
    commandLine: app.commandLine,
  }),
)
if (process.platform === "linux")
  Effect.runSync(
    configureLinuxDesktopStartup(
      {
        packaged: app.isPackaged,
        environment: process.env,
        homePath: app.getPath("home"),
        userDataPath: app.getPath("userData"),
        resourcesPath: process.resourcesPath,
        executablePath: process.execPath,
      },
      app.commandLine,
    ),
  )
void import("@main/index")
