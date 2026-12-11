import { builtinModules } from "node:module"
import { Data, Duration, Effect, Option } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"

const PLATFORM_MODULE_SPECIFIERS = new Set(
  builtinModules.flatMap((specifier) => [
    specifier,
    specifier.startsWith("node:") ? specifier.slice(5) : `node:${specifier}`,
  ]),
)

const BROWSER_HOST_MODULE_SPECIFIERS = new Set([
  "/gateway/v1/apps/plugins-runtime/plugin-ui-highlight.mjs",
  "/gateway/v1/apps/plugins-runtime/react-jsx-runtime.mjs",
  "/gateway/v1/apps/plugins-runtime/react.mjs",
])

const DYNAMIC_LOOKUP = /\b__require\(\s*[A-Za-z_$]/
const LITERAL_REQUIRE = /\b__require\(\s*(["'])([^"']+)\1\s*\)/g

const moduleScanWorkerSource = `
const transpiler = new Bun.Transpiler({ loader: "js" })
self.onmessage = async (event) => {
  try {
    const source = await Bun.file(event.data.path).text()
    const dynamicLookup = source.match(${DYNAMIC_LOOKUP.toString()})
    if (dynamicLookup) {
      postMessage({ ok: true, specifiers: [], dynamicLookup: dynamicLookup[0] })
      return
    }
    const specifiers = transpiler.scanImports(source).map((entry) => entry.path)
    for (const match of source.matchAll(${LITERAL_REQUIRE.toString()})) {
      if (match[2]) specifiers.push(match[2])
    }
    postMessage({ ok: true, specifiers, dynamicLookup: null })
  } catch (cause) {
    postMessage({ ok: false, message: String(cause) })
  }
}
`

type ModuleScan =
  | {
      readonly ok: true
      readonly specifiers: ReadonlyArray<string>
      readonly dynamicLookup: string | null
    }
  | { readonly ok: false; readonly message: string }

type ScannedModule = {
  readonly specifiers: ReadonlySet<string>
  readonly dynamicLookup: string | null
}

const MODULE_SCAN_DEADLINE = Duration.seconds(10)

class ModuleScanWorkerStopped extends Data.TaggedError(
  "ModuleScanWorkerStopped",
)<{ readonly reason: string }> {}

type ModuleScanWorkerHistory = { reason: string | null }

const scanWorkerStopped: ModuleScanWorkerHistory = { reason: null }

type ModuleScanWorker = {
  readonly worker: Worker
  readonly scriptUrl: string
  stopped: string | null
}

const SCANNABLE_MODULE_EXTENSIONS = new Set([
  ".mjs",
  ".js",
  ".cjs",
  ".mts",
  ".cts",
  ".ts",
])

function isScannableModulePath(relativePath: string, entrypoint: string) {
  if (relativePath === entrypoint) return true
  const dot = relativePath.lastIndexOf(".")
  return (
    dot !== -1 &&
    SCANNABLE_MODULE_EXTENSIONS.has(relativePath.slice(dot).toLowerCase())
  )
}

const moduleScanWorker = Effect.acquireRelease(
  Effect.option(
    Effect.try(() => {
      if (scanWorkerStopped.reason !== null)
        throw new Error(scanWorkerStopped.reason)
      const scriptUrl = URL.createObjectURL(
        new Blob([moduleScanWorkerSource], {
          type: "application/javascript",
        }),
      )
      try {
        const scanner: ModuleScanWorker = {
          worker: new Worker(scriptUrl),
          scriptUrl,
          stopped: null,
        }
        scanner.worker.addEventListener("close", () => {
          scanner.stopped ??= "the worker exited"
        })
        scanner.worker.addEventListener("error", (event: ErrorEvent) => {
          scanner.stopped ??= event.message || "the worker failed"
        })
        return scanner
      } catch (cause) {
        URL.revokeObjectURL(scriptUrl)
        throw cause
      }
    }),
  ),
  (scanner) =>
    Effect.sync(() => {
      if (Option.isSome(scanner)) {
        scanner.value.worker.terminate()
        URL.revokeObjectURL(scanner.value.scriptUrl)
      }
    }),
)

const scanInWorker = (
  scanner: ModuleScanWorker,
  relativePath: string,
  absolutePath: string,
) =>
  Effect.callback<ScannedModule, Error | ModuleScanWorkerStopped>((resume) => {
    if (scanner.stopped !== null) {
      resume(
        Effect.fail(new ModuleScanWorkerStopped({ reason: scanner.stopped })),
      )
      return Effect.void
    }
    const worker = scanner.worker
    const answered = (event: MessageEvent<ModuleScan>) => {
      settle()
      const scan = event.data
      resume(
        scan.ok
          ? Effect.succeed({
              specifiers: new Set(scan.specifiers),
              dynamicLookup: scan.dynamicLookup,
            })
          : Effect.fail(
              new Error(
                `Plugin artifact module ${relativePath} could not be scanned: ${scan.message}`,
              ),
            ),
      )
    }
    const stopped = (reason: string) => {
      settle()
      resume(Effect.fail(new ModuleScanWorkerStopped({ reason })))
    }
    const failed = (event: ErrorEvent) =>
      stopped(event.message || "the worker failed")
    const unreadable = () => stopped("the worker sent an unreadable answer")
    const exited = () => stopped("the worker exited")
    const settle = () => {
      worker.removeEventListener("message", answered)
      worker.removeEventListener("error", failed)
      worker.removeEventListener("messageerror", unreadable)
      worker.removeEventListener("close", exited)
    }
    worker.addEventListener("message", answered)
    worker.addEventListener("error", failed)
    worker.addEventListener("messageerror", unreadable)
    worker.addEventListener("close", exited)
    worker.postMessage({ path: absolutePath })
    return Effect.sync(settle)
  }).pipe(
    Effect.timeoutOrElse({
      duration: MODULE_SCAN_DEADLINE,
      orElse: () =>
        Effect.fail(
          new ModuleScanWorkerStopped({
            reason: `the worker did not answer within ${Duration.format(MODULE_SCAN_DEADLINE)}`,
          }),
        ),
    }),
  )

const scanOnThread = (
  transpiler: {
    readonly scanImports: (
      source: string,
    ) => ReadonlyArray<{ readonly path: string }>
  },
  relativePath: string,
  absolutePath: string,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(absolutePath)
    const dynamicLookup = source.match(DYNAMIC_LOOKUP)
    if (dynamicLookup)
      return { specifiers: new Set<string>(), dynamicLookup: dynamicLookup[0] }
    const specifiers = yield* Effect.try({
      try: () =>
        new Set(transpiler.scanImports(source).map((entry) => entry.path)),
      catch: (cause) =>
        new Error(
          `Plugin artifact module ${relativePath} could not be scanned: ${String(cause)}`,
        ),
    })
    for (const match of source.matchAll(LITERAL_REQUIRE)) {
      if (match[2]) specifiers.add(match[2])
    }
    return { specifiers, dynamicLookup: null }
  })

export function validateSelfContainedArtifactModules(artifact: PluginArtifact) {
  return Effect.gen(function* () {
    const path = yield* Path
    const bun = "Bun" in globalThis ? globalThis.Bun : undefined
    if (!bun) {
      return yield* Effect.fail(
        new Error("Plugin artifact admission requires the Bun runtime."),
      )
    }
    const transpiler = new bun.Transpiler({ loader: "js" })
    const stoppedBefore = scanWorkerStopped.reason
    let scanner = Option.getOrUndefined(yield* moduleScanWorker)
    if (scanner === undefined && stoppedBefore === null) {
      scanWorkerStopped.reason = "the scan worker could not start"
      yield* Effect.logWarning(
        "Plugin module imports are scanned on the Gateway's thread because the scan worker could not start.",
        { pluginId: artifact.manifest.id },
      )
    }
    const integrityFiles = new Set(Object.keys(artifact.integrity.files))
    const scannedFiles = new Set<string>()
    for (const relativePath of integrityFiles) {
      if (isScannableModulePath(relativePath, artifact.manifest.entrypoint)) {
        scannedFiles.add(relativePath)
      }
    }
    for (const relativePath of scannedFiles) {
      const absolutePath = path.join(artifact.rootPath, relativePath)
      const working = scanner
      const scanned =
        working === undefined
          ? yield* scanOnThread(transpiler, relativePath, absolutePath)
          : yield* scanInWorker(working, relativePath, absolutePath).pipe(
              Effect.catchTag("ModuleScanWorkerStopped", (stopped) =>
                Effect.gen(function* () {
                  working.worker.terminate()
                  scanner = undefined
                  return yield* Effect.fail(
                    new Error(
                      `Plugin artifact module ${relativePath} could not be scanned in worker: ${stopped.reason}`,
                    ),
                  )
                }),
              ),
            )
      if (scanned.dynamicLookup !== null) {
        return yield* Effect.fail(
          new Error(
            `Plugin artifact module ${relativePath} retains dynamic ambient lookup ${scanned.dynamicLookup}.`,
          ),
        )
      }
      for (const specifier of scanned.specifiers) {
        if (
          PLATFORM_MODULE_SPECIFIERS.has(specifier) ||
          specifier.startsWith("bun:") ||
          BROWSER_HOST_MODULE_SPECIFIERS.has(specifier)
        ) {
          continue
        }
        if (specifier.startsWith("./") || specifier.startsWith("../")) {
          const siblingPath = path
            .relative(
              artifact.rootPath,
              path.resolve(path.dirname(absolutePath), specifier),
            )
            .replace(/\\/g, "/")
          if (
            !siblingPath.startsWith("..") &&
            !path.isAbsolute(siblingPath) &&
            integrityFiles.has(siblingPath) &&
            (scannedFiles.has(siblingPath) || siblingPath.endsWith(".json"))
          ) {
            continue
          }
        }
        return yield* Effect.fail(
          new Error(
            `Plugin artifact module ${relativePath} retains forbidden ambient import ${specifier}.`,
          ),
        )
      }
    }
    return yield* Effect.void
  }).pipe(Effect.scoped)
}
