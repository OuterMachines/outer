import { Cause, Effect, Path } from "effect"
import { prepareStagedDesktopBackend } from "#outer-desktop-staged-backend"
import { ensureWorkspaceDependencies } from "#outer-workspace-dependency-build"
import * as BunServices from "@outer/utils/bun-services"

const started = performance.now()
const [mode, ...args] = process.argv.slice(2)
const preflightOnly = args.includes("--preflight-only")
const prepare = Effect.gen(function* () {
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  yield* ensureWorkspaceDependencies(repoRoot)
  if (mode === "desktop" || mode === "rebuild") {
    const release = yield* prepareStagedDesktopBackend({
      repoRoot,
      releaseRootOverride: process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
      rebuild: mode === "rebuild",
    })
    process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT = release.releaseRoot
    console.log(`[dev-workspace] Staged backend: ${release.releaseRoot}`)
  }
  console.log(
    `[dev-workspace] Ready in ${(performance.now() - started).toFixed(0)}ms`,
  )
  if (preflightOnly || mode === "rebuild") return
  const forwarded = args.filter((arg) => arg !== "--preflight-only")
  if (mode === "web") {
    process.argv = [
      process.execPath,
      path.join(repoRoot, "scripts/dev-web.mjs"),
      ...forwarded,
    ]
    yield* Effect.tryPromise(() => import("#outer-dev-web"))
  } else {
    process.argv = [
      process.execPath,
      path.join(repoRoot, "scripts/dev-runner.mjs"),
      mode === "source" ? "dev:desktop:source" : "dev:desktop",
      ...forwarded,
    ]
    yield* Effect.tryPromise(() => import("#outer-dev-runner"))
  }
}).pipe(Effect.provide(BunServices.layer))

const result = await Effect.runPromiseExit(prepare)
if (result._tag === "Failure") {
  const error = Cause.squash(result.cause)
  console.error(
    error instanceof Error
      ? error.message.split("\n")[0]
      : "Workspace preparation failed; run bun install --frozen-lockfile && bun run build && bun run dev:desktop:rebuild",
  )
  process.exit(1)
}
