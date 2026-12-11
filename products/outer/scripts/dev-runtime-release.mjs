import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { pruneDevelopmentRuntimeReleases } from "@outer/authoring/build-cache-pruning"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { execFileSync, spawn } from "@outer/process-environment/native"
import { BunServices } from "@effect/platform-bun"
import { Effect, Order } from "effect"

const excluded = new Set([
  "node_modules",
  "dist",
  "out",
  ".cache",
  ".turbo",
  ".outer",
  ".DS_Store",
  ".git",
  ".jj",
  ".build",
  ".swiftpm",
  "DerivedData",
  "xcuserdata",
  "__tests__",
  "__snapshots__",
  "tests",
  "Tests",
  "coverage",
  "docs",
])

function backendRoots(root) {
  const workspace = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  )
  const packages = new Map()
  for (const pattern of workspace.workspaces.packages) {
    for (const file of fs.globSync(`${pattern}/package.json`, { cwd: root })) {
      const document = JSON.parse(
        fs.readFileSync(path.join(root, file), "utf8"),
      )
      packages.set(document.name, { directory: path.dirname(file), document })
    }
  }
  const roots = new Set(["scripts/lib"])
  const visit = (name) => {
    const entry = packages.get(name)
    if (!entry || roots.has(entry.directory)) return
    roots.add(entry.directory)
    for (const section of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const dependency of Object.keys(entry.document[section] ?? {}))
        visit(dependency)
    }
    for (const input of entry.document.outerPreparation?.inputs ?? [])
      roots.add(input)
  }
  for (const name of [
    "@outer/product-outer",
    "@outer/web",
    "@outer/authoring",
    "@outer/exec-server",
    "@outermachines/visor",
    "@outer/invocation-runtime",
    "@outer/tool-program-runtime",
  ])
    visit(name)
  return [...roots].sort()
}

function configuredSourceRevision() {
  return process.env.OUTER_SOURCE_REVISION?.trim() || undefined
}

export function releaseSourceRevision(repositoryRoot) {
  const configured = configuredSourceRevision()
  if (configured && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(configured))
    throw new Error(
      `OUTER_SOURCE_REVISION is ${configured}, which is not a full commit id: set it to the commit this source was made from.`,
    )
  if (configured) return configured
  if (!fs.existsSync(path.join(repositoryRoot, ".git")))
    throw new Error(
      `${repositoryRoot} has no .git to read its source revision from: set OUTER_SOURCE_REVISION to the commit this source was made from.`,
    )
  return execFileSync("git", ["rev-parse", "HEAD"], {
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "artifact_builder",
        managedPlatform: process.env,
      }),
    ),
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim()
}

export function runtimeSourceFingerprint(root, toolchain, sourceRevision) {
  const digest = crypto.createHash("sha256")
  const files = new Set()
  const visit = (relative) => {
    const absolute = path.join(root, relative)
    if (!fs.existsSync(absolute)) return
    const stat = fs.lstatSync(absolute)
    if (stat.isSymbolicLink()) return
    if (stat.isFile()) {
      if (/\.(?:test|spec|stories)\.[cm]?[jt]sx?$/.test(relative)) return
      if (
        relative.startsWith("capabilities/plugins/") &&
        relative.endsWith("/src/space-services.ts")
      )
        return
      if (
        /\.(?:md|mdx)$/.test(relative) &&
        !relative.includes("/skills/") &&
        !relative.includes("/assets/")
      )
        return
      files.add(relative)
      return
    }
    for (const entry of fs
      .readdirSync(absolute, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (excluded.has(entry.name) || entry.isSymbolicLink()) continue
      visit(path.join(relative, entry.name))
    }
  }
  for (const directory of backendRoots(root)) visit(directory)
  for (const file of [
    "package.json",
    "bun.lock",
    "tsconfig.base.json",
    "products/outer/scripts/dev-runtime-release.mjs",
  ])
    visit(file)
  for (const file of [...files].map(String).sort(Order.String)) {
    const contents = fs.readFileSync(path.join(root, file))
    digest.update(`${file}\0${contents.length}\0`)
    digest.update(contents)
  }
  digest.update(
    JSON.stringify({
      version: 2,
      target: `${process.platform}-${process.arch}`,
      toolchain,
      sourceRevision: sourceRevision ?? null,
    }),
  )
  return digest.digest("hex")
}

const PREPARATION_WAIT_MS = 250
const UNNAMED_PREPARATION_GRACE_MS = 10_000

function processLives(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

function preparationOwner(lock) {
  try {
    const owner = Number.parseInt(fs.readFileSync(lock, "utf8"), 10)
    if (Number.isInteger(owner) && owner > 0) return { kind: "named", owner }
    return { kind: "unnamed", age: Date.now() - fs.statSync(lock).mtimeMs }
  } catch (error) {
    if (error?.code === "ENOENT") return { kind: "gone" }
    throw error
  }
}

async function preparingAlone(releasesRoot, prepare) {
  fs.mkdirSync(releasesRoot, { recursive: true })
  const lock = path.join(releasesRoot, "preparing.lock")
  const candidate = `${lock}.${process.pid}.${crypto.randomUUID()}.candidate`
  let waited = false
  fs.writeFileSync(candidate, `${process.pid}\n`, { mode: 0o600 })
  try {
    for (;;) {
      try {
        fs.linkSync(candidate, lock)
        break
      } catch (error) {
        if (error?.code !== "EEXIST") throw error
      }
      const held = preparationOwner(lock)
      if (held.kind === "gone") continue
      const preparing =
        held.kind === "named"
          ? processLives(held.owner)
          : held.age < UNNAMED_PREPARATION_GRACE_MS
      if (!preparing) {
        const stale = `${lock}.${process.pid}.${crypto.randomUUID()}.stale`
        try {
          fs.renameSync(lock, stale)
        } catch (error) {
          if (error?.code !== "ENOENT") throw error
          continue
        }
        const taken = preparationOwner(stale)
        if (
          taken.kind === "named" &&
          (held.kind !== "named" || taken.owner !== held.owner) &&
          processLives(taken.owner)
        ) {
          try {
            fs.renameSync(stale, lock)
          } catch {}
        }
        fs.rmSync(stale, { force: true })
        continue
      }
      if (!waited)
        console.log(
          "[gateway:dev] Waiting for the native Runtime Packs another run of this checkout is preparing…",
        )
      waited = true
      await new Promise((resolve) => setTimeout(resolve, PREPARATION_WAIT_MS))
    }
  } finally {
    fs.rmSync(candidate, { force: true })
  }
  try {
    return await prepare()
  } finally {
    const held = preparationOwner(lock)
    if (held.kind === "named" && held.owner === process.pid)
      fs.rmSync(lock, { force: true })
  }
}

function holdRelease(cacheRoot, holder, directory) {
  const holders = path.join(cacheRoot, "holders")
  fs.mkdirSync(holders, { recursive: true })
  fs.writeFileSync(path.join(holders, String(holder)), `${directory}\n`)
}

export async function prepareDevelopmentRuntimeRelease({
  repoRoot,
  environment,
  releaseRootOverride,
  onBuild = () => {},
  holder = process.pid,
}) {
  if (releaseRootOverride?.trim()) return releaseRootOverride.trim()
  return preparingAlone(
    path.join(repoRoot, ".cache", "outer", "desktop-runtime-releases"),
    () =>
      prepareCurrentRuntimeRelease({ repoRoot, environment, onBuild, holder }),
  )
}

async function prepareCurrentRuntimeRelease({
  repoRoot,
  environment,
  onBuild,
  holder,
}) {
  const toolchain = {
    bun: execFileSync("bun", ["--version"], {
      env: environment,
      encoding: "utf8",
    }).trim(),
    node: process.versions.node,
  }
  const target = `bun-${process.platform}-${process.arch}`
  if (
    ![
      "bun-darwin-arm64",
      "bun-darwin-x64",
      "bun-linux-arm64",
      "bun-linux-x64",
    ].includes(target)
  )
    throw new Error(`Product source development does not support ${target}.`)
  const configuredRevision = configuredSourceRevision()
  const sourceFingerprint = runtimeSourceFingerprint(
    repoRoot,
    toolchain,
    configuredRevision,
  )
  const cacheRoot = path.join(
    repoRoot,
    ".cache",
    "outer",
    "desktop-runtime-releases",
    sourceFingerprint,
  )
  const completed = path.join(cacheRoot, "desktop-development.complete")
  if (fs.existsSync(completed)) {
    const directory = fs.readFileSync(completed, "utf8").trim()
    if (/^[0-9a-f-]{36}$/.test(directory)) {
      const retained = path.join(cacheRoot, directory)
      if (
        fs.existsSync(
          path.join(retained, "targets", target, "manifest", "release.json"),
        )
      ) {
        console.log("[gateway:dev] Reusing cached native Runtime Packs")
        const now = new Date()
        fs.utimesSync(completed, now, now)
        holdRelease(cacheRoot, holder, directory)
        return retained
      }
    }
  }
  const sourceRevision = releaseSourceRevision(repoRoot)
  fs.mkdirSync(cacheRoot, { recursive: true })
  const directory = crypto.randomUUID()
  const coreDistributionPath = path.join(
    cacheRoot,
    `${directory}.distribution.json`,
  )
  const productDistribution = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, "products/outer/distribution.json"),
      "utf8",
    ),
  )
  fs.writeFileSync(
    coreDistributionPath,
    JSON.stringify({
      ...productDistribution,
      marketplaceCatalog: null,
      defaultPlugins: [],
    }),
  )
  const releaseRoot = path.join(cacheRoot, directory)
  const webShellBuilt = fs.existsSync(
    path.join(repoRoot, "products/web/dist/index.html"),
  )
  console.log(
    "[gateway:dev] Building native Runtime Packs (backend inputs or toolchain changed)…",
  )
  onBuild()
  const child = spawn(
    "bun",
    [
      path.join(
        repoRoot,
        "products/outer/scripts/build-runtime-executable.mjs",
      ),
      "--targets",
      target,
      "--distribution",
      coreDistributionPath,
      ...(webShellBuilt ? ["--skip-web-build"] : []),
      "--runtime-packs-only",
      "--source-revision",
      sourceRevision,
      "--runtime-targets",
      target,
      "--output-root",
      releaseRoot,
    ],
    { cwd: repoRoot, env: environment, stdio: "inherit", detached: true },
  )
  const killChildGroup = (signal) => {
    if (child.pid !== undefined) {
      try {
        process.kill(-child.pid, signal)
        return
      } catch {}
    }
    try {
      child.kill(signal)
    } catch {}
  }
  let killTimer
  const stop = () => {
    killChildGroup("SIGTERM")
    killTimer ??= setTimeout(() => killChildGroup("SIGKILL"), 5_000)
    killTimer.unref()
  }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  const stagedCompletion = path.join(cacheRoot, `${directory}.complete`)
  let succeededBuild = false
  try {
    await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) =>
        code === 0
          ? resolve()
          : reject(
              new Error(`Native Runtime Pack build exited ${signal ?? code}.`),
            ),
      )
    })
    if (
      runtimeSourceFingerprint(repoRoot, toolchain, configuredRevision) !==
      sourceFingerprint
    ) {
      throw new Error(
        "Backend inputs changed during the native build. Restart development to build the current inputs.",
      )
    }
    fs.writeFileSync(stagedCompletion, `${directory}\n`)
    fs.renameSync(stagedCompletion, completed)
    holdRelease(cacheRoot, holder, directory)
    succeededBuild = true
    await Effect.runPromise(
      pruneDevelopmentRuntimeReleases({
        cacheRoot: path.dirname(cacheRoot),
        current: sourceFingerprint,
      }).pipe(Effect.provide(BunServices.layer)),
    )
    return releaseRoot
  } finally {
    if (killTimer !== undefined) clearTimeout(killTimer)
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    fs.rmSync(coreDistributionPath, { force: true })
    if (!succeededBuild) {
      fs.rmSync(stagedCompletion, { force: true })
      fs.rmSync(releaseRoot, { recursive: true, force: true })
    }
  }
}
