import fs from "node:fs"
import path from "node:path"

import {
  gatewayExecutableTargetFor,
  stageGatewayExecutableReleaseTarget,
} from "../../../scripts/lib/gateway-executable-release.mjs"

function option(name) {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]?.trim()
}

const platform = option("--platform") ?? process.platform
const arch = option("--arch") ?? process.arch
const releaseRoot =
  option("--release-root") ??
  process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT?.trim()
const resourcesRootInput =
  option("--resources-root") ??
  process.env.OUTER_DESKTOP_STAGE_RESOURCES_ROOT?.trim()

if (!releaseRoot) {
  throw new Error(
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT is required; Desktop packaging never rebuilds or falls back to a Distro source/backend mirror.",
  )
}
if (!resourcesRootInput) {
  throw new Error(
    "An explicit Desktop staging resources root is required via --resources-root or OUTER_DESKTOP_STAGE_RESOURCES_ROOT; compiled Gateway output must not default into the source tree.",
  )
}

const resourcesRoot = path.resolve(resourcesRootInput)

for (const retiredRoot of ["backend", "node"]) {
  const retiredPath = path.join(resourcesRoot, retiredRoot)
  if (fs.existsSync(retiredPath))
    throw new Error(
      `Desktop compiled-Gateway staging refuses retired ${retiredRoot} resource at ${retiredPath}.`,
    )
}

const target = gatewayExecutableTargetFor({ platform, arch })
const result = stageGatewayExecutableReleaseTarget({
  releaseRoot,
  outputRoot: path.join(resourcesRoot, "gateway"),
  target,
  hostKind: "desktop",
  platform,
  arch,
})

process.stdout.write(
  `${JSON.stringify({
    passed: true,
    gatewayRoot: result.gatewayRoot,
    target,
    executableSha256: result.hostManifest.executableSha256,
    releaseManifestSha256: result.hostManifest.releaseManifestSha256,
    rosterSha256: result.hostManifest.rosterSha256,
  })}\n`,
)
