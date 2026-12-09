import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export const HOST_TARGET_MANIFEST_FILENAME = "host-target.json"

const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/
const TARGETS = new Map([
  ["darwin:arm64:native", "bun-darwin-arm64"],
  ["darwin:x64:native", "bun-darwin-x64"],
  ["darwin:x64:baseline", "bun-darwin-x64-baseline"],
  ["linux:arm64:native", "bun-linux-arm64"],
  ["linux:x64:native", "bun-linux-x64"],
  ["linux:x64:baseline", "bun-linux-x64-baseline"],
])

function fail(message) {
  throw new Error(`Gateway executable release refused: ${message}`)
}

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) fail(`${label} is missing at ${filePath}.`)
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch (error) {
    return fail(`${label} is not valid JSON: ${String(error)}`)
  }
}

function requireRecord(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} must be an object.`)
  }
  return value
}

function requireString(value, label) {
  if (typeof value !== "string" || value.trim() !== value || !value) {
    fail(`${label} must be a non-empty trimmed string.`)
  }
  return value
}

function requireSha256(value, label) {
  const address = requireString(value, label)
  if (!SHA256_PATTERN.test(address)) fail(`${label} must be a SHA-256 address.`)
  return address
}

function hasOwn(record, key) {
  return Object.hasOwn(record, key)
}

function requireNullableSha256Pair(record, leftKey, rightKey, label) {
  if (!hasOwn(record, leftKey) || !hasOwn(record, rightKey)) {
    fail(`${label} must explicitly declare both identity members.`)
  }
  const left = record[leftKey]
  const right = record[rightKey]
  if (left === null && right === null) return null
  if (left === null || right === null) {
    fail(`${label} must be all-null or all-present.`)
  }
  return {
    left: requireSha256(left, `${label} ${leftKey}`),
    right: requireSha256(right, `${label} ${rightKey}`),
  }
}

const canonicalJson = sharedCanonicalJson

function sha256Bytes(bytes) {
  return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`
}

function sha256File(filePath) {
  return sha256Bytes(fs.readFileSync(filePath))
}

function normalizedRelativePath(root, filePath) {
  const relativePath = path.relative(root, filePath).replaceAll("\\", "/")
  if (
    !relativePath ||
    relativePath === ".." ||
    relativePath.startsWith("../") ||
    path.isAbsolute(relativePath)
  ) {
    fail(`path ${filePath} escapes ${root}.`)
  }
  return relativePath
}

function inventoryTree(root) {
  if (!fs.existsSync(root)) fail(`target root is missing at ${root}.`)
  const files = []
  const directories = []
  const visit = (directory) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => compareCanonicalText(left.name, right.name))) {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        directories.push(normalizedRelativePath(root, entryPath))
        visit(entryPath)
        continue
      }
      if (!entry.isFile())
        fail(`target contains unsupported entry ${entryPath}.`)
      const stat = fs.statSync(entryPath)
      files.push({
        path: normalizedRelativePath(root, entryPath),
        bytes: stat.size,
        mode: stat.mode & 0o777,
        sha256: sha256File(entryPath),
      })
    }
  }
  visit(root)
  return { directories, files }
}

function listFiles(root) {
  return inventoryTree(root).files
}

function requireCanonicalPathWithin(root, candidate, label, type) {
  const resolvedRoot = path.resolve(root)
  const canonicalRoot = fs.realpathSync(resolvedRoot)
  const resolvedCandidate = path.resolve(candidate)
  const relativePath = normalizedRelativePath(resolvedRoot, resolvedCandidate)
  const expectedCanonicalPath = path.join(canonicalRoot, relativePath)
  if (!fs.existsSync(resolvedCandidate)) fail(`${label} is missing.`)
  const actualCanonicalPath = fs.realpathSync(resolvedCandidate)
  const stat = fs.lstatSync(resolvedCandidate)
  if (
    actualCanonicalPath !== expectedCanonicalPath ||
    stat.isSymbolicLink() ||
    (type === "directory" && !stat.isDirectory()) ||
    (type === "file" && !stat.isFile())
  ) {
    fail(`${label} is non-canonical, symbolic, or has the wrong type.`)
  }
  return actualCanonicalPath
}

function rosterIdentity(files) {
  return `sha256:${crypto.createHash("sha256").update(sharedCanonicalJson(files)).digest("hex")}`
}

function verifyMarketplaceIdentity(input) {
  requireNullableSha256Pair(
    input.identity,
    "marketplaceCatalogSha256",
    "marketplaceRosterSha256",
    "release marketplace identity",
  )
}

function verifyDistroCurrentSchemaBaseline(input) {
  const { manifest, targetRoot } = input
  if (hasOwn(manifest, "databaseMigrations")) {
    fail(
      "release manifest retains the retired Distro database migration roster.",
    )
  }
  if (!hasOwn(manifest, "databaseBaseline")) {
    fail("release manifest must declare one Distro current-schema baseline.")
  }
  const baseline = requireRecord(
    manifest.databaseBaseline,
    "Distro current-schema baseline identity",
  )
  if (baseline.relativePath !== "resources/database/current-schema.json") {
    fail("Distro current-schema baseline path is not canonical.")
  }
  const schemaId = requireString(baseline.schemaId, "Distro schema id")
  if (!Number.isSafeInteger(baseline.generation) || baseline.generation < 1) {
    fail("Distro current-schema generation is invalid.")
  }
  if (!Number.isSafeInteger(baseline.objectCount) || baseline.objectCount < 1) {
    fail("Distro current-schema object count is invalid.")
  }
  if (!Number.isSafeInteger(baseline.byteCount) || baseline.byteCount < 1) {
    fail("Distro current-schema byte count is invalid.")
  }
  const baselineSha256 = requireSha256(
    baseline.sha256,
    "Distro current-schema baseline digest",
  )
  const catalogFingerprint = requireSha256(
    baseline.catalogFingerprint,
    "Distro current-schema catalog fingerprint",
  )
  const databaseRoot = path.join(targetRoot, "resources", "database")
  const baselinePath = path.join(targetRoot, baseline.relativePath)
  requireCanonicalPathWithin(
    targetRoot,
    databaseRoot,
    "Distro database resource root",
    "directory",
  )
  requireCanonicalPathWithin(
    targetRoot,
    baselinePath,
    "Distro current-schema baseline",
    "file",
  )
  const databaseFiles = listFiles(databaseRoot)
  if (
    databaseFiles.length !== 1 ||
    databaseFiles[0]?.path !== "current-schema.json"
  ) {
    fail("Distro database resources contain undeclared migration history.")
  }
  if (
    fs.statSync(baselinePath).size !== baseline.byteCount ||
    sha256File(baselinePath) !== baselineSha256
  ) {
    fail(
      "Distro current-schema baseline bytes disagree with the release manifest.",
    )
  }
  const document = requireRecord(
    readJson(baselinePath, "Distro current-schema baseline"),
    "Distro current-schema baseline",
  )
  if (
    document.schemaVersion !== "outer.distro-current-schema-baseline.v1" ||
    document.schemaId !== schemaId ||
    document.generation !== baseline.generation ||
    document.catalogFingerprint !== catalogFingerprint ||
    !Array.isArray(document.catalog) ||
    document.catalog.length !== baseline.objectCount
  ) {
    fail("Distro current-schema baseline document and identity disagree.")
  }
  return baseline
}

export function gatewayExecutableTargetFor(input) {
  const tier = input.compatibilityTier ?? "native"
  const target = TARGETS.get(`${input.platform}:${input.arch}:${tier}`)
  if (!target) {
    fail(
      `unsupported target ${input.platform}/${input.arch}/${tier}; no fallback target was selected.`,
    )
  }
  return target
}

export function verifyGatewayExecutableReleaseTarget(input) {
  const releaseRoot = path.resolve(input.releaseRoot)
  const catalogPath = path.join(releaseRoot, "manifest", "release-catalog.json")
  const catalog = requireRecord(
    readJson(catalogPath, "release catalog"),
    "release catalog",
  )
  if (catalog.schemaVersion !== "outer.gateway-executable-catalog.v1") {
    fail(
      `release catalog schema ${String(catalog.schemaVersion)} is unsupported.`,
    )
  }
  if (!Array.isArray(catalog.targets) || catalog.targets.length === 0) {
    fail("release catalog has no targets.")
  }
  const matchingTargets = catalog.targets.filter(
    (candidate) => candidate?.target === input.target,
  )
  if (matchingTargets.length !== 1) {
    fail(`release catalog must contain exactly one ${input.target} target.`)
  }
  const catalogTarget = requireRecord(matchingTargets[0], "catalog target")
  const executableRelativePath = requireString(
    catalogTarget.executableRelativePath,
    "catalog executable path",
  )
  const manifestRelativePath = requireString(
    catalogTarget.manifestRelativePath,
    "catalog manifest path",
  )
  const targetRoot = path.join(releaseRoot, "targets", input.target)
  const executablePath = path.resolve(releaseRoot, executableRelativePath)
  const manifestPath = path.resolve(releaseRoot, manifestRelativePath)
  normalizedRelativePath(targetRoot, executablePath)
  normalizedRelativePath(targetRoot, manifestPath)
  const executableSha256 = requireSha256(
    catalogTarget.executableSha256,
    "catalog executable digest",
  )
  const manifestSha256 = requireSha256(
    catalogTarget.manifestSha256,
    "catalog manifest digest",
  )
  if (sha256File(executablePath) !== executableSha256) {
    fail(`target ${input.target} executable bytes do not match the catalog.`)
  }
  if (sha256File(manifestPath) !== manifestSha256) {
    fail(`target ${input.target} manifest bytes do not match the catalog.`)
  }

  const manifest = requireRecord(
    readJson(manifestPath, "release manifest"),
    "release manifest",
  )
  if (manifest.schemaVersion !== "outer.gateway-executable-release.v6") {
    fail(
      `release manifest schema ${String(manifest.schemaVersion)} is unsupported.`,
    )
  }
  const identity = requireRecord(manifest.releaseIdentity, "release identity")
  if (identity.target !== input.target)
    fail("release identity target is skewed.")
  if (
    identity.releaseVersion !== catalog.releaseVersion ||
    identity.sourceRevision !== catalog.sourceRevision
  ) {
    fail("release manifest and catalog identities disagree.")
  }
  if (
    requireSha256(identity.sha256, "release executable digest") !==
    executableSha256
  ) {
    fail("release identity executable digest is skewed.")
  }
  if (manifest.executableRelativePath !== "bin/outer") {
    fail("release executable path is not bin/outer.")
  }
  const unsignedSha256 = requireSha256(
    manifest.unsignedSha256,
    "unsigned executable digest",
  )
  const signedSha256 =
    manifest.signedSha256 === null
      ? null
      : requireSha256(manifest.signedSha256, "signed executable digest")
  if (signedSha256 !== null) {
    if (identity.platform !== "darwin") {
      fail("signed executable digest is only valid for darwin targets.")
    }
    if (
      !Array.isArray(manifest.signingEnvelopeInventory) ||
      !manifest.signingEnvelopeInventory.includes("bin/outer")
    ) {
      fail("signed release manifest is missing its signing envelope inventory.")
    }
    if (signedSha256 !== executableSha256) {
      fail("signed executable digest is skewed.")
    }
  } else if (unsignedSha256 !== executableSha256) {
    fail("unsigned executable digest is skewed.")
  }
  if (
    !Array.isArray(manifest.builtInBundles) ||
    manifest.builtInBundles.length === 0
  ) {
    fail("release manifest does not bind built-in bundles.")
  }
  if (!Array.isArray(manifest.requiredExternalResourceRoots)) {
    fail("release manifest does not declare its external resource roots.")
  }
  for (const relativeRoot of manifest.requiredExternalResourceRoots) {
    const root = path.resolve(
      targetRoot,
      requireString(relativeRoot, "external resource root"),
    )
    normalizedRelativePath(targetRoot, root)
    if (!fs.existsSync(root))
      fail(`required external resource root ${relativeRoot} is missing.`)
  }
  verifyMarketplaceIdentity({ identity })
  verifyDistroCurrentSchemaBaseline({ manifest, targetRoot })

  return {
    releaseRoot,
    targetRoot,
    catalogPath,
    catalog,
    catalogSha256: sha256File(catalogPath),
    catalogTarget,
    executablePath,
    executableSha256,
    manifestPath,
    manifestSha256,
    manifest,
  }
}

export function stageGatewayExecutableReleaseTarget(input) {
  const verified = verifyGatewayExecutableReleaseTarget(input)
  const outputRoot = path.resolve(input.outputRoot)
  fs.rmSync(outputRoot, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(outputRoot), { recursive: true })
  copyDirectoryTreePreservingModes(verified.targetRoot, outputRoot)
  const stagedCatalogPath = path.join(
    outputRoot,
    "manifest",
    "release-catalog.json",
  )
  fs.copyFileSync(verified.catalogPath, stagedCatalogPath)
  const files = listFiles(outputRoot)
  const hostManifest = {
    schemaVersion: "outer.gateway-host-target.v4",
    hostKind: requireString(input.hostKind, "host kind"),
    target: input.target,
    platform: requireString(input.platform, "platform"),
    architecture: requireString(input.arch, "architecture"),
    releaseVersion: verified.manifest.releaseIdentity.releaseVersion,
    sourceRevision: verified.manifest.releaseIdentity.sourceRevision,
    gatewayContractVersion:
      verified.manifest.releaseIdentity.gatewayContractVersion,
    executableRelativePath: "bin/outer",
    executableSha256: verified.executableSha256,
    releaseManifestRelativePath: "manifest/release.json",
    releaseManifestSha256: verified.manifestSha256,
    releaseCatalogRelativePath: "manifest/release-catalog.json",
    releaseCatalogSha256: verified.catalogSha256,
    builtInBundleCatalogSha256: verified.manifest.builtInBundleCatalogSha256,
    marketplaceCatalogSha256:
      verified.manifest.releaseIdentity.marketplaceCatalogSha256,
    marketplaceRosterSha256:
      verified.manifest.releaseIdentity.marketplaceRosterSha256,
    executionCellCatalogSha256: null,
    databaseBaselineSha256: verified.manifest.databaseBaseline.sha256,
    databaseCatalogFingerprint:
      verified.manifest.databaseBaseline.catalogFingerprint,
    requiredExternalResourceRoots:
      verified.manifest.requiredExternalResourceRoots,
    fileCount: files.length,
    logicalBytes: files.reduce((total, file) => total + file.bytes, 0),
    rosterSha256: rosterIdentity(files),
    files,
  }
  fs.writeFileSync(
    path.join(outputRoot, "manifest", HOST_TARGET_MANIFEST_FILENAME),
    sharedCanonicalJson(hostManifest),
  )
  return verifyStagedGatewayExecutableTarget({
    gatewayRoot: outputRoot,
    expectedHostKind: input.hostKind,
    expectedPlatform: input.platform,
    expectedArch: input.arch,
  })
}

export function copyDirectoryTreePreservingModes(sourceRoot, outputRoot) {
  fs.cpSync(sourceRoot, outputRoot, {
    dereference: false,
    recursive: true,
    verbatimSymlinks: true,
  })
  const directories = [""]
  for (let index = 0; index < directories.length; index += 1) {
    const relativePath = directories[index]
    const sourceDirectory = path.join(sourceRoot, relativePath)
    const outputDirectory = path.join(outputRoot, relativePath)
    fs.chmodSync(outputDirectory, fs.lstatSync(sourceDirectory).mode & 0o777)
    for (const entry of fs.readdirSync(sourceDirectory, {
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) {
        directories.push(path.join(relativePath, entry.name))
      }
    }
  }
}

export function verifyStagedGatewayExecutableTarget(input) {
  const gatewayRoot = path.resolve(input.gatewayRoot)
  const hostManifestPath = path.join(
    gatewayRoot,
    "manifest",
    HOST_TARGET_MANIFEST_FILENAME,
  )
  const hostManifest = requireRecord(
    readJson(hostManifestPath, "host target manifest"),
    "host target manifest",
  )
  if (hostManifest.schemaVersion !== "outer.gateway-host-target.v4") {
    fail(
      `host target schema ${String(hostManifest.schemaVersion)} is unsupported.`,
    )
  }
  const hostMarketplaceIdentity = requireNullableSha256Pair(
    hostManifest,
    "marketplaceCatalogSha256",
    "marketplaceRosterSha256",
    "host target marketplace identity",
  )
  if (hostManifest.executionCellCatalogSha256 !== null) {
    fail("host target executionCellCatalogSha256 must be null.")
  }
  const hostDatabaseBaselineSha256 = requireSha256(
    hostManifest.databaseBaselineSha256,
    "host target Distro current-schema baseline digest",
  )
  const hostDatabaseCatalogFingerprint = requireSha256(
    hostManifest.databaseCatalogFingerprint,
    "host target Distro current-schema catalog fingerprint",
  )
  if (
    input.expectedHostKind &&
    hostManifest.hostKind !== input.expectedHostKind
  ) {
    fail(
      `host kind ${String(hostManifest.hostKind)} is not ${input.expectedHostKind}.`,
    )
  }
  if (
    input.expectedPlatform &&
    hostManifest.platform !== input.expectedPlatform
  ) {
    fail(
      `host platform ${String(hostManifest.platform)} is not ${input.expectedPlatform}.`,
    )
  }
  if (input.expectedArch && hostManifest.architecture !== input.expectedArch) {
    fail(
      `host architecture ${String(hostManifest.architecture)} is not ${input.expectedArch}.`,
    )
  }
  const executablePath = path.join(
    gatewayRoot,
    hostManifest.executableRelativePath,
  )
  const releaseManifestPath = path.join(
    gatewayRoot,
    hostManifest.releaseManifestRelativePath,
  )
  const catalogPath = path.join(
    gatewayRoot,
    hostManifest.releaseCatalogRelativePath,
  )
  for (const [label, filePath, expected] of [
    ["executable", executablePath, hostManifest.executableSha256],
    [
      "release manifest",
      releaseManifestPath,
      hostManifest.releaseManifestSha256,
    ],
    ["release catalog", catalogPath, hostManifest.releaseCatalogSha256],
  ]) {
    normalizedRelativePath(gatewayRoot, filePath)
    if (
      !fs.existsSync(filePath) ||
      sha256File(filePath) !== requireSha256(expected, label)
    ) {
      fail(`staged ${label} identity has changed.`)
    }
  }
  const executableMode = fs.statSync(executablePath).mode & 0o111
  if (executableMode === 0) fail("staged Gateway executable is not executable.")
  const releaseManifest = requireRecord(
    readJson(releaseManifestPath, "staged release manifest"),
    "staged release manifest",
  )
  if (releaseManifest.schemaVersion !== "outer.gateway-executable-release.v6") {
    fail(
      `release manifest schema ${String(releaseManifest.schemaVersion)} is unsupported.`,
    )
  }
  const releaseIdentity = requireRecord(
    releaseManifest.releaseIdentity,
    "staged release identity",
  )
  const releaseMarketplaceIdentity = requireNullableSha256Pair(
    releaseIdentity,
    "marketplaceCatalogSha256",
    "marketplaceRosterSha256",
    "release marketplace identity",
  )
  if (
    canonicalJson(hostMarketplaceIdentity) !==
    canonicalJson(releaseMarketplaceIdentity)
  ) {
    fail("host target and release marketplace identities disagree.")
  }
  const releaseDatabaseBaseline = verifyDistroCurrentSchemaBaseline({
    manifest: releaseManifest,
    targetRoot: gatewayRoot,
  })
  if (
    hostDatabaseBaselineSha256 !== releaseDatabaseBaseline.sha256 ||
    hostDatabaseCatalogFingerprint !==
      releaseDatabaseBaseline.catalogFingerprint
  ) {
    fail("host target and release Distro current-schema identities disagree.")
  }
  verifyMarketplaceIdentity({ identity: releaseIdentity })
  if (!Array.isArray(hostManifest.files))
    fail("host target file roster is missing.")
  const actualFiles = listFiles(gatewayRoot).filter(
    (file) => file.path !== `manifest/${HOST_TARGET_MANIFEST_FILENAME}`,
  )
  if (
    actualFiles.length !== hostManifest.fileCount ||
    actualFiles.reduce((total, file) => total + file.bytes, 0) !==
      hostManifest.logicalBytes ||
    rosterIdentity(actualFiles) !== hostManifest.rosterSha256
  ) {
    fail("staged Gateway target roster has changed.")
  }
  return { gatewayRoot, hostManifestPath, hostManifest }
}
