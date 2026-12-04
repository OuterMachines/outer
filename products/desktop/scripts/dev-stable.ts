import { spawn } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { BunRuntime } from "@effect/platform-bun"
import { Config, Effect, FileSystem, Path } from "effect"
import { createServer } from "vite"
import { resolveLocalDesktopUpdateFeed } from "#desktop-local-update-feed"
import * as BunServices from "@outer/utils/bun-services"

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const arguments_ = process.argv.slice(2).filter((value) => value !== "--")
  if (arguments_.length !== 2 || arguments_[0] !== "--app") {
    return yield* Effect.fail(
      new Error(
        "Usage: bun run dev:desktop:stable --app /absolute/path/to/installed/Outer.AppImage (or packaged desktop executable)",
      ),
    )
  }
  const executable = path.resolve(arguments_[1])
  const stat = yield* fs.stat(executable)
  if (stat.type !== "File")
    return yield* Effect.fail(
      new Error(
        "--app must point to a packaged executable, not an application directory.",
      ),
    )
  const productRoot = path.resolve(import.meta.dirname, "..")
  const port = yield* Config.Port("OUTER_DESKTOP_WEB_DEV_PORT").pipe(
    Config.withDefault(5174),
  )
  const webRoot = path.resolve(productRoot, "../web")
  const updateUrl = yield* resolveLocalDesktopUpdateFeed({
    ...process.env,
    OUTER_DESKTOP_MOCK_UPDATES: "1",
  })
  const server = yield* Effect.acquireRelease(
    Effect.tryPromise(() =>
      createServer({
        root: webRoot,
        configFile: path.join(webRoot, "vite.config.ts"),
        server: { host: "127.0.0.1", port, strictPort: true },
        clearScreen: false,
      }),
    ),
    (server) => Effect.promise(() => server.close()),
  )
  yield* Effect.tryPromise(() => server.listen())
  const rendererUrl = `http://127.0.0.1:${port}/`
  const environment = yield* makeHostProcessEnvironment({
    purpose: "desktop_development",
    managedPlatform: Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.startsWith("OUTER_"),
      ),
    ),
    launchDeclaration: {
      OUTER_DESKTOP_APP_URL: rendererUrl,
      OUTER_DESKTOP_UPDATE_URL: updateUrl,
      OUTER_RUNTIME_ROOT: process.env.OUTER_RUNTIME_ROOT,
      OUTER_CLI_STATE_DIR: process.env.OUTER_CLI_STATE_DIR,
      OUTER_DESKTOP_STATE_ROOT: process.env.OUTER_DESKTOP_STATE_ROOT,
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      XDG_STATE_HOME: process.env.XDG_STATE_HOME,
      XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
    },
  })
  yield* Effect.callback<void, Error>((resume) => {
    const child = spawn(executable, [], {
      env: environment,
      stdio: "inherit",
      detached: true,
    })
    child.once("error", (error) => resume(Effect.fail(error)))
    child.once("spawn", () => {
      child.unref()
      resume(Effect.void)
    })
  })
  yield* Effect.log(`Live desktop UI: ${rendererUrl}`)
  yield* Effect.log(
    `Local update feed: ${updateUrl}. Start it with bun run start:mock-update-server.`,
  )
  yield* Effect.log(
    "The installed app owns its compiled Gateway. This UI server stays running across app updates; Ctrl-C stops only the UI server.",
  )
  return yield* Effect.never
})

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)))
