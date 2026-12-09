import { app, BrowserWindow, ipcMain, nativeTheme } from "electron"
import * as NodePath from "@effect/platform-node/NodePath"
import { Cause, Effect, Exit } from "effect"
import { Path } from "effect/Path"
import { registerPlatformIpc } from "@main/ipc/platform"
import { acquireDesktopClientPhysicalMain } from "@main/services/client-physical-main"
import { configureDesktopSecureStorage } from "@main/services/secure-storage"
import { runDesktopClientFixtureMain } from "#client-fixture-main-runtime"
import { DESKTOP_PRODUCT_NAME } from "#desktop-branding"
import appIconPath from "#desktop-app-icon?asset"

const program = Effect.gen(function* () {
  yield* configureDesktopSecureStorage({
    platform: process.platform,
    environment: process.env,
    commandLine: app.commandLine,
  })
  yield* Effect.sync(() => app.setName(DESKTOP_PRODUCT_NAME))
  const path = yield* Path
  const preloadPath = yield* path
    .fromFileUrl(new URL("../preload/index.js", import.meta.url))
    .pipe(Effect.orDie)
  yield* runDesktopClientFixtureMain({
    application: app,
    acquirePhysicalMain: Effect.gen(function* () {
      yield* Effect.sync(() => {
        nativeTheme.themeSource = "system"
      })
      return yield* acquireDesktopClientPhysicalMain({
        createWindow: (options) => new BrowserWindow(options),
        iconPath: appIconPath,
        ipcMain,
        nativeTheme,
        platform: process.platform,
        preloadPath,
        productName: DESKTOP_PRODUCT_NAME,
        registerPlatformIpc,
        rootDirectory: app.getPath("userData"),
      })
    }),
    rendererDevelopmentUrl: process.env.ELECTRON_RENDERER_URL,
    rendererHtmlPath: yield* path
      .fromFileUrl(
        new URL(
          "../renderer/client-fixture/renderer/index.html",
          import.meta.url,
        ),
      )
      .pipe(Effect.orDie),
  })
}).pipe(Effect.provide(NodePath.layer))

void Effect.runPromiseExit(program).then((exit) => {
  if (Exit.isFailure(exit)) {
    console.error(Cause.pretty(exit.cause))
    process.exitCode = 1
  }
  app.quit()
})
