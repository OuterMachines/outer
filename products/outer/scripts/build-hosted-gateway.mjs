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

const SINGLE_VALUE_OPTIONS = new Set([
  "--release-version",
  "--target",
  "--output-root",
  "--marketplace-catalog-url",
  "--hosted-update-channel",
  "--hosted-update-server",
  "--place-signing-key-sha256",
])

const parsedSingle = new Map()
const hostedUpdateKeys = []
let singleCompile = false

for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index]
  if (argument === "--single-compile") {
    singleCompile = true
    continue
  }
  if (argument === "--hosted-update-key") {
    const raw = argv[index + 1]?.trim()
    if (!raw || raw.startsWith("--")) {
      throw new Error("--hosted-update-key requires a value.")
    }
    const keys = raw
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
    if (keys.length === 0) {
      throw new Error(
        "--hosted-update-key requires at least one non-empty key.",
      )
    }
    hostedUpdateKeys.push(...keys)
    index += 1
    continue
  }
  if (SINGLE_VALUE_OPTIONS.has(argument)) {
    if (parsedSingle.has(argument)) {
      throw new Error(`Duplicate option: ${argument}`)
    }
    const value = argv[index + 1]?.trim()
    if (!value || value.startsWith("--")) {
      throw new Error(`${argument} requires a value.`)
    }
    parsedSingle.set(argument, value)
    index += 1
    continue
  }
  throw new Error(`Unknown option: ${argument}`)
}

function option(name) {
  const value = parsedSingle.get(name)
  if (value === undefined) throw new Error(`${name} requires a value.`)
  return value
}

const releaseVersion = option("--release-version")
const target = option("--target")
const outputRoot = path.resolve(option("--output-root"))
const marketplaceCatalogUrl = parsedSingle.get("--marketplace-catalog-url")
const hostedUpdateChannel = parsedSingle.get("--hosted-update-channel")
const hostedUpdateServer = parsedSingle.get("--hosted-update-server")
const placeSigningKeySha256 = parsedSingle.get("--place-signing-key-sha256")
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
    ...(singleCompile ? ["--single-compile"] : []),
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
