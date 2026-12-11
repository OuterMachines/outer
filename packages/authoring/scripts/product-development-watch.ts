import type { PlatformError } from "effect/PlatformError"
import { Cause, Effect, FileSystem, Queue, Stream } from "effect"

function isProductPreparationWatchPath(relative: string) {
  const normalized = relative.replaceAll("\\", "/")
  if (
    normalized
      .split("/")
      .some((part) =>
        [
          ".git",
          ".jj",
          ".cache",
          ".turbo",
          "node_modules",
          ".tmp",
          ".build",
          ".swiftpm",
          "DerivedData",
          "xcuserdata",
          "dist",
          "out",
          "coverage",
        ].includes(part),
      )
  )
    return false
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(normalized)) return false
  if (normalized.endsWith(".tsbuildinfo")) return false
  if (normalized.endsWith(".tmp")) return false
  if (normalized.startsWith("products/web/")) return false
  if (/^capabilities\/plugins\/[^/]+\/(?:dist|compiled)\//u.test(normalized))
    return false
  if (
    /^capabilities\/plugins\/[^/]+\/(?:integrity|contributions|bundle)\.json$/u.test(
      normalized,
    )
  )
    return false
  if (
    /^capabilities\/plugins\/[^/]+\/assets\/(?:tool-ui|presentation-cells)\//u.test(
      normalized,
    )
  )
    return false
  return (
    normalized === "bun.lock" ||
    normalized === "package.json" ||
    normalized === "tsconfig.base.json" ||
    normalized.startsWith("packages/") ||
    normalized.startsWith("capabilities/") ||
    normalized.startsWith("products/")
  )
}

export function watchProductPreparationInputs(
  workspaceRoot: string,
  watchFile?: string,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const changes = yield* Queue.unbounded<
      ReadonlyArray<string>,
      PlatformError
    >()
    const pending = new Set<string>()
    yield* fs.watch(workspaceRoot, { recursive: true }).pipe(
      Stream.map((event) =>
        event.path.startsWith(`${workspaceRoot}/`)
          ? event.path
          : `${workspaceRoot}/${event.path}`,
      ),
      Stream.filter(
        (file) =>
          (watchFile !== undefined && file.startsWith(`${watchFile}/`)) ||
          isProductPreparationWatchPath(file.slice(workspaceRoot.length + 1)),
      ),
      Stream.tap((file) => Effect.sync(() => pending.add(file))),
      Stream.debounce("250 millis"),
      Stream.runForEach(() => {
        const files = [...pending]
        pending.clear()
        return Queue.offer(changes, files)
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Queue.failCause(changes, cause),
      ),
      Effect.forkScoped,
    )
    return changes
  })
}
