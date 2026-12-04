import os from "node:os"
import { Config, Effect, Option, Path } from "effect"
import {
  LOCAL_RELEASE_ROOT_FOLDER,
  TAILNET_IPV4_PATTERN,
} from "#outer-desktop-local-update-feed"

export const LOCAL_RELEASE_KEEP_COUNT = 3

export const resolveLocalReleaseRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  const configured = yield* Config.String("OUTER_LOCAL_RELEASE_ROOT").pipe(
    Config.option,
  )
  if (configured._tag === "Some" && configured.value.trim())
    return path.resolve(configured.value.trim())
  const dataHome = yield* Config.String("XDG_DATA_HOME").pipe(Config.option)
  const dataBase =
    dataHome._tag === "Some" && path.isAbsolute(dataHome.value.trim())
      ? dataHome.value.trim()
      : path.join(os.homedir(), ".local", "share")
  return path.join(dataBase, LOCAL_RELEASE_ROOT_FOLDER)
})

export const findTailnetAddress = Effect.sync(() =>
  Option.fromNullishOr(
    Object.values(os.networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .find(
        (entry) =>
          entry.family === "IPv4" && TAILNET_IPV4_PATTERN.test(entry.address),
      )?.address,
  ),
)
