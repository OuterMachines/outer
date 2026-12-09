import { Effect, FileSystem, Option, Path } from "effect"

const TASK_CACHES_FOLDER = "task-caches"

export function personHome() {
  const home = process.env.HOME?.trim()
  return home === undefined || home === "" ? undefined : home
}

export const taskCachesRoot = Effect.gen(function* () {
  const home = personHome()
  if (home === undefined) return Option.none<string>()
  const path = yield* Path.Path
  return Option.some(path.join(home, ".cache", "outer", TASK_CACHES_FOLDER))
})

export const taskCachesFolder = (spaceId: string) =>
  Effect.gen(function* () {
    const root = yield* taskCachesRoot
    if (Option.isNone(root)) return Option.none<string>()
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const folder = path.join(root.value, encodeURIComponent(spaceId))
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
    return Option.some(folder)
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))

export function taskCacheEnvironment(folder: string) {
  return {
    XDG_CACHE_HOME: folder,
    npm_config_cache: `${folder}/npm`,
    PIP_CACHE_DIR: `${folder}/pip`,
  }
}
