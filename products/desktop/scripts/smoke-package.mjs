import { spawnSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"

import { verifyStagedGatewayExecutableTarget } from "../../../scripts/lib/gateway-executable-release.mjs"

const desktopRoot = path.resolve(import.meta.dirname, "..")
const distRoot = path.join(desktopRoot, "dist")
const inputRoot = process.argv[2] ? path.resolve(process.argv[2]) : distRoot

if (process.argv.length > 3) {
  throw new Error(`Unexpected argument: ${process.argv[3]}`)
}

function findResourceRoots(root) {
  const results = []
  const queue = [root]

  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || !fs.existsSync(current)) {
      continue
    }

    const entries = fs.readdirSync(current, { withFileTypes: true })
    for (const entry of entries) {
      const nextPath = path.join(current, entry.name)
      if (!entry.isDirectory()) {
        continue
      }

      const isResourceDir =
        entry.name === "resources" || entry.name === "Resources"

      if (isResourceDir && fs.existsSync(path.join(nextPath, "app.asar"))) {
        results.push(nextPath)
        continue
      }

      queue.push(nextPath)
    }
  }

  return results
}

function assertPathExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} missing at ${filePath}`)
  }
}

function isMacAppResourceRoot(resourcesPath) {
  const contentsPath = path.dirname(resourcesPath)
  const appPath = path.dirname(contentsPath)
  return (
    path.basename(resourcesPath) === "Resources" &&
    path.basename(contentsPath) === "Contents" &&
    path.basename(appPath).endsWith(".app")
  )
}

function assertMacAppIsUnsigned(resourcesPath) {
  const appPath = path.dirname(path.dirname(resourcesPath))
  const verification = spawnSync(
    "codesign",
    ["--verify", "--deep", "--strict", appPath],
    {
      encoding: "utf8",
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "artifact_acceptance",
          managedPlatform: process.env,
        }),
      ),
    },
  )
  if (verification.status === 0) {
    throw new Error(
      `ordinary unsigned package unexpectedly has a valid code signature at ${appPath}`,
    )
  }
}

const resourceRoots = findResourceRoots(inputRoot)

if (resourceRoots.length === 0) {
  throw new Error(
    `Unable to find a packaged resources directory in ${inputRoot}`,
  )
}

for (const resourcesPath of resourceRoots) {
  assertPathExists(path.join(resourcesPath, "app.asar"), "app.asar")
  verifyStagedGatewayExecutableTarget({
    gatewayRoot: path.join(resourcesPath, "gateway"),
    expectedHostKind: "desktop",
    expectedPlatform: process.platform,
    expectedArch: process.arch,
  })
  assertPathExists(
    path.join(resourcesPath, "gateway", "bin", "outer"),
    "compiled Gateway executable",
  )
  for (const retiredRoot of ["backend", "node"]) {
    if (fs.existsSync(path.join(resourcesPath, retiredRoot))) {
      throw new Error(
        `retired ${retiredRoot} resource exists at ${resourcesPath}`,
      )
    }
  }

  if (isMacAppResourceRoot(resourcesPath)) {
    if (process.env.OUTER_DESKTOP_EXPECT_UNSIGNED === "1") {
      assertMacAppIsUnsigned(resourcesPath)
    }
  }
}

console.log(`Validated ${resourceRoots.length} packaged resource tree(s).`)
