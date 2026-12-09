import { spawnSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { releaseSourceRevision } from "#outer-product-dev-runtime-release"
import { Effect } from "effect"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HOSTED_TARGETS = ["bun-linux-arm64", "bun-linux-x64"]

const productRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const repositoryRoot = path.resolve(productRoot, "../..")
const argv = process.argv.slice(2)

function optionalValue(name) {
  const index = argv.indexOf(name)
  if (index === -1) return undefined
  const value = argv[index + 1]?.trim()
  if (!value || value.startsWith("--"))
    throw new Error(`${name} requires a value.`)
  return value
}

function repeatedValues(name) {
  return argv.flatMap((argument, index) => {
    if (argument !== name) return []
    const value = argv[index + 1]?.trim()
    if (!value || value.startsWith("--"))
      throw new Error(`${name} requires a value.`)
    return value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
  })
}

function option(name) {
  const value = optionalValue(name)
  if (value === undefined) throw new Error(`${name} requires a value.`)
  return value
}

const releaseVersion = option("--release-version")
const target = option("--target")
const outputRoot = path.resolve(option("--output-root"))
const marketplaceCatalogUrl = optionalValue("--marketplace-catalog-url")
const hostedUpdateChannel = optionalValue("--hosted-update-channel")
const hostedUpdateKeys = repeatedValues("--hosted-update-key")
const hostedUpdateServer = optionalValue("--hosted-update-server")
const placeSigningKeySha256 = optionalValue("--place-signing-key-sha256")
if (!HOSTED_TARGETS.includes(target))
  throw new Error(
    `${target} is not a hosted Linux Gateway target; use ${HOSTED_TARGETS.join(" or ")}.`,
  )

const result = spawnSync(
  "bun",
  [
    path.join(productRoot, "scripts/build-runtime-executable.mjs"),
    "--release-version",
    releaseVersion,
    "--source-revision",
    releaseSourceRevision(repositoryRoot),
    "--output-root",
    outputRoot,
    "--targets",
    target,
    "--runtime-targets",
    target,
    "--hosted-marketplace",
    ...(marketplaceCatalogUrl === undefined
      ? []
      : ["--marketplace-catalog-url", marketplaceCatalogUrl]),
    ...(hostedUpdateChannel === undefined
      ? []
      : ["--hosted-update-channel", hostedUpdateChannel]),
    ...(hostedUpdateKeys.length === 0
      ? []
      : ["--hosted-update-key", hostedUpdateKeys.join(",")]),
    ...(hostedUpdateServer === undefined
      ? []
      : ["--hosted-update-server", hostedUpdateServer]),
    ...(placeSigningKeySha256 === undefined
      ? []
      : ["--place-signing-key-sha256", placeSigningKeySha256]),
    ...(argv.includes("--single-compile") ? ["--single-compile"] : []),
    "--skip-web-build",
  ],
  {
    cwd: productRoot,
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "artifact_builder",
        managedPlatform: process.env,
      }),
    ),
    stdio: "inherit",
  },
)

if (result.error) throw result.error
process.exitCode = result.status ?? 1
