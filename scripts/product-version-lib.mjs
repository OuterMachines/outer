import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, "..")
export const ROOT_PACKAGE_JSON_PATH = path.join(REPO_ROOT, "package.json")
export const MARKETPLACE_JSON_PATH = path.join(
  REPO_ROOT,
  "products/outer/marketplace.json",
)

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

const OPENAPI_SOURCE_TARGETS = [
  "packages/distro/src/gateway/http/openapi-hand-written.json",
]

const GENERATED_VERSION_TARGETS = [
  {
    relativePath: "packages/distro/src/gateway/http/openapi.json",
    type: "openapi",
  },
  {
    relativePath: "products/docs/src/generated/sdk-reference.json",
    type: "sdkReference",
  },
  {
    relativePath: "products/docs/public/sdk-reference.json",
    type: "sdkReference",
  },
]

const EXTRA_PACKAGE_JSON_RELATIVE_PATHS = []

const STANDALONE_PACKAGE_SCOPE = "@outermachines/"

function toRepoRelative(filePath) {
  return path.relative(REPO_ROOT, filePath).replace(/\\/g, "/")
}

function uniqueSorted(values) {
  return Array.from(new Set(values)).sort((left, right) =>
    left.localeCompare(right),
  )
}

function readRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
    ? value
    : undefined
}

function expandWorkspacePattern(pattern) {
  const normalized = pattern.replace(/\\/g, "/")
  if (!normalized.includes("*")) {
    return [normalized]
  }

  if (!normalized.endsWith("/*") || normalized.slice(0, -2).includes("*")) {
    throw new Error(
      `Unsupported workspace package pattern "${pattern}". Only trailing /* globs are supported.`,
    )
  }

  const baseRelativePath = normalized.slice(0, -2)
  const basePath = resolveRepoPath(baseRelativePath)
  if (!fs.existsSync(basePath)) {
    return []
  }

  return fs
    .readdirSync(basePath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${baseRelativePath}/${entry.name}`)
}

function readWorkspacePackagePatterns() {
  const rootPackage = readRootPackageJson()
  const packages = rootPackage.workspaces?.packages
  if (!Array.isArray(packages)) {
    throw new Error("Root package.json is missing workspaces.packages.")
  }
  return packages.filter((entry) => typeof entry === "string")
}

function readMarketplaceCatalog() {
  if (!fs.existsSync(MARKETPLACE_JSON_PATH)) {
    return {
      bundles: [],
    }
  }

  const parsed = readJson(MARKETPLACE_JSON_PATH)
  for (const retiredField of [
    "templates",
    "extensions",
    "plugins",
    "skills",
    "tools",
  ]) {
    if (Array.isArray(parsed[retiredField])) {
      throw new Error(
        `marketplace.json uses retired field "${retiredField}". Use bundles instead.`,
      )
    }
  }
  return {
    bundles: Array.isArray(parsed.bundles) ? parsed.bundles : [],
  }
}

function entryPath(entry) {
  return typeof entry?.path === "string" && entry.path.trim()
    ? entry.path.trim().replace(/\\/g, "/")
    : ""
}

function existingRelativePath(relativePath) {
  return fs.existsSync(resolveRepoPath(relativePath)) ? relativePath : null
}

export function resolveRepoPath(relativePath) {
  return path.join(REPO_ROOT, relativePath)
}

export function isValidSemver(version) {
  return SEMVER_RE.test(version)
}

export function assertSemver(version, label = "Version") {
  if (!isValidSemver(version)) {
    throw new Error(
      `${label} must be a valid semantic version, received "${version}"`,
    )
  }
}

function parseSemver(version) {
  assertSemver(version)
  const match = version.match(
    /^(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)(?:-(?<prerelease>[0-9A-Za-z.-]+))?(?:\+(?<build>[0-9A-Za-z.-]+))?$/,
  )
  if (!match?.groups) {
    throw new Error(`Unable to parse semantic version "${version}".`)
  }
  return {
    major: Number(match.groups.major),
    minor: Number(match.groups.minor),
    patch: Number(match.groups.patch),
    prerelease: match.groups.prerelease
      ? match.groups.prerelease.split(".")
      : [],
    build: match.groups.build || "",
  }
}

export function bumpVersion(version, bumpType) {
  const parsed = parseSemver(version)
  switch (bumpType) {
    case "major":
      return `${parsed.major + 1}.0.0`
    case "minor":
      return `${parsed.major}.${parsed.minor + 1}.0`
    case "patch":
      return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`
    default:
      throw new Error(`Unsupported version bump "${bumpType}".`)
  }
}

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"))
}

export function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

export function readRootPackageJson() {
  return readJson(ROOT_PACKAGE_JSON_PATH)
}

export function getProductVersion() {
  const rootPackage = readRootPackageJson()
  const version = rootPackage.version
  if (typeof version !== "string" || !version.trim()) {
    throw new Error("Root package.json is missing a product version")
  }
  assertSemver(version, "Root product version")
  return version.trim()
}

export function setRootProductVersion(version) {
  assertSemver(version, "Requested product version")
  const rootPackage = readRootPackageJson()
  rootPackage.version = version
  writeJson(ROOT_PACKAGE_JSON_PATH, rootPackage)
}

export function discoverWorkspacePackageJsonRelativePaths() {
  const discovered = []
  for (const pattern of readWorkspacePackagePatterns()) {
    for (const workspaceRelativePath of expandWorkspacePattern(pattern)) {
      const packageJsonRelativePath = `${workspaceRelativePath}/package.json`
      if (fs.existsSync(resolveRepoPath(packageJsonRelativePath))) {
        discovered.push(packageJsonRelativePath)
      }
    }
  }

  for (const relativePath of EXTRA_PACKAGE_JSON_RELATIVE_PATHS) {
    if (fs.existsSync(resolveRepoPath(relativePath))) {
      discovered.push(relativePath)
    }
  }

  return uniqueSorted(discovered)
}

export function discoverMarketplaceManifestRelativePaths() {
  const catalog = readMarketplaceCatalog()
  const targets = []

  for (const entry of catalog.bundles) {
    const packageRoot = entryPath(entry)
    if (!packageRoot) continue
    targets.push(`${packageRoot}/package.json`)
    if (fs.existsSync(resolveRepoPath(`${packageRoot}/SKILL.md`)))
      targets.push(`${packageRoot}/plugin.json`)
  }

  return uniqueSorted(targets.map(existingRelativePath).filter(Boolean))
}

function versionedWithProduct(relativePath) {
  const name = readRecord(readJson(resolveRepoPath(relativePath)))?.name
  return !(
    typeof name === "string" && name.startsWith(STANDALONE_PACKAGE_SCOPE)
  )
}

export function discoverVersionedJsonRelativePaths() {
  return uniqueSorted([
    ...discoverWorkspacePackageJsonRelativePaths(),
    ...discoverMarketplaceManifestRelativePaths(),
  ]).filter(versionedWithProduct)
}

function shouldWriteVersion(json, options) {
  if (typeof json.version === "string") {
    return true
  }
  return options?.addMissingVersion === true
}

export function syncManifestVersions(version, options = {}) {
  assertSemver(version)
  let updatedCount = 0

  for (const relativePath of discoverVersionedJsonRelativePaths()) {
    const filePath = resolveRepoPath(relativePath)
    const json = readJson(filePath)
    const record = readRecord(json)
    if (!record || !shouldWriteVersion(record, options)) {
      continue
    }
    if (record.version === version) {
      continue
    }
    record.version = version
    writeJson(filePath, record)
    updatedCount += 1
  }
  for (const relativePath of OPENAPI_SOURCE_TARGETS) {
    const filePath = resolveRepoPath(relativePath)
    const json = readJson(filePath)
    if (json?.info?.version === version) continue
    json.info.version = version
    writeJson(filePath, json)
    updatedCount += 1
  }

  return updatedCount
}

function readVersionFromGeneratedTarget(json, type) {
  if (type === "openapi") return json?.info?.version
  if (type === "sdkReference") return json?.package?.version
  return undefined
}

export function collectVersionMismatches(version, options = {}) {
  assertSemver(version)
  const mismatches = []

  for (const relativePath of discoverVersionedJsonRelativePaths()) {
    const filePath = resolveRepoPath(relativePath)
    const json = readJson(filePath)
    const record = readRecord(json)
    if (!record || !shouldWriteVersion(record, options)) {
      continue
    }

    const actual =
      typeof record.version === "string" ? record.version : "<missing>"
    if (actual !== version) {
      mismatches.push({
        relativePath,
        actual,
        expected: version,
      })
    }
  }

  for (const { relativePath, type } of GENERATED_VERSION_TARGETS) {
    const filePath = resolveRepoPath(relativePath)
    if (!fs.existsSync(filePath)) {
      mismatches.push({
        relativePath,
        actual: "<missing>",
        expected: version,
      })
      continue
    }

    const json = readJson(filePath)
    const actual = readVersionFromGeneratedTarget(json, type)
    const normalizedActual =
      typeof actual === "string" && actual.trim() ? actual.trim() : "<missing>"

    if (normalizedActual !== version) {
      mismatches.push({
        relativePath,
        actual: normalizedActual,
        expected: version,
      })
    }
  }

  return mismatches
}

export function discoverVersionTargetSummary() {
  return {
    workspacePackageJson: discoverWorkspacePackageJsonRelativePaths(),
    marketplaceManifests: discoverMarketplaceManifestRelativePaths(),
    generated: GENERATED_VERSION_TARGETS.map((target) => target.relativePath),
  }
}

export function assertContainedRepoPath(relativePath, label = "Path") {
  const normalized = relativePath.trim().replace(/\\/g, "/")
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.startsWith("../") ||
    normalized.split("/").some((segment) => !segment || segment === "..")
  ) {
    throw new Error(`${label} must stay inside the repository: ${relativePath}`)
  }
  return normalized
}

export function statRepoVersionTargets() {
  return discoverVersionedJsonRelativePaths().map((relativePath) => ({
    relativePath,
    absolutePath: resolveRepoPath(relativePath),
  }))
}

export function repoRelativePathExists(relativePath) {
  return fs.existsSync(resolveRepoPath(relativePath))
}

export function listRepoFiles() {
  const files = []

  function walk(currentDir) {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue
      const entryPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        walk(entryPath)
      } else if (entry.isFile()) {
        files.push(toRepoRelative(entryPath))
      }
    }
  }

  walk(REPO_ROOT)
  return files.sort((left, right) => left.localeCompare(right))
}
