import fs from "node:fs"
import path from "node:path"

import { verifyStagedGatewayExecutableTarget } from "../../../scripts/lib/gateway-executable-release.mjs"

const inputRoot = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(import.meta.dirname, "..", "resources")
const gatewayRoot =
  path.basename(inputRoot) === "gateway"
    ? inputRoot
    : path.join(inputRoot, "gateway")
const resourcesRoot =
  path.basename(inputRoot) === "gateway" ? path.dirname(inputRoot) : inputRoot

const verified = verifyStagedGatewayExecutableTarget({
  gatewayRoot,
  expectedHostKind: "desktop",
  expectedPlatform: process.platform,
  expectedArch: process.arch,
})

for (const retiredRoot of ["backend", "node"]) {
  if (fs.existsSync(path.join(resourcesRoot, retiredRoot))) {
    throw new Error(
      `Desktop compiled-Gateway resources retain retired ${retiredRoot}.`,
    )
  }
}

const forbidden = verified.hostManifest.files
  .map((entry) => entry.path)
  .filter((relativePath) =>
    relativePath.split("/").some((part) => part === "node_modules"),
  )
if (forbidden.length > 0) {
  throw new Error(
    `Desktop Gateway target contains ambient node_modules: ${forbidden.slice(0, 10).join(", ")}.`,
  )
}

process.stdout.write(
  `${JSON.stringify({
    passed: true,
    gatewayRoot,
    target: verified.hostManifest.target,
    executableSha256: verified.hostManifest.executableSha256,
    releaseManifestSha256: verified.hostManifest.releaseManifestSha256,
    rosterSha256: verified.hostManifest.rosterSha256,
  })}\n`,
)
