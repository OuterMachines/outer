import fs from "node:fs"
import path from "node:path"

import { isDevelopmentArtifact } from "./runtime-package-staging.mjs"

const RELEASE_SIZE_BUDGET_SCHEMA_VERSION = 1

const RELEASE_SIZE_FIELDS = [
  "stagedGatewayLogicalBytes",
  "installedAppLogicalBytes",
  "appAsarBytes",
  "dmgBytes",
  "updaterZipBytes",
]

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"))
}

function jsonSource(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

function readReleaseSizeBudget(input) {
  const document = readJson(input.budgetPath)
  if (document.schemaVersion !== RELEASE_SIZE_BUDGET_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported release-size budget version ${document.schemaVersion}.`,
    )
  }
  const budget = document.platforms?.[input.platform]?.[input.arch]
  if (!budget || typeof budget !== "object") {
    throw new Error(
      `No release-size budget for ${input.platform}/${input.arch}.`,
    )
  }
  const fields =
    input.platform === "linux"
      ? [...RELEASE_SIZE_FIELDS, "appImageBytes", "debBytes"]
      : RELEASE_SIZE_FIELDS
  for (const field of fields) {
    if (!Number.isSafeInteger(budget[field]) || budget[field] <= 0) {
      throw new Error(
        `Release-size budget ${input.platform}/${input.arch}.${field} must be a positive integer.`,
      )
    }
  }
  return {
    schemaVersion: RELEASE_SIZE_BUDGET_SCHEMA_VERSION,
    platform: input.platform,
    arch: input.arch,
    limits: Object.fromEntries(fields.map((field) => [field, budget[field]])),
  }
}

function directorySizeIdentity(root) {
  let fileCount = 0
  let logicalBytes = 0
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(entryPath)
      } else if (entry.isFile()) {
        fileCount += 1
        logicalBytes += fs.statSync(entryPath).size
      }
    }
  }
  visit(root)
  return { fileCount, logicalBytes }
}

function readAsarHeader(asarPath) {
  const file = fs.openSync(asarPath, "r")
  try {
    const prefix = Buffer.alloc(16)
    if (fs.readSync(file, prefix, 0, prefix.length, 0) !== prefix.length) {
      throw new Error(`ASAR header is truncated at ${asarPath}.`)
    }
    const headerBytes = prefix.readUInt32LE(12)
    if (headerBytes <= 0 || headerBytes > 256 * 1024 * 1024) {
      throw new Error(`ASAR header length ${headerBytes} is invalid.`)
    }
    const source = Buffer.alloc(headerBytes)
    if (fs.readSync(file, source, 0, headerBytes, 16) !== headerBytes) {
      throw new Error(`ASAR JSON header is truncated at ${asarPath}.`)
    }
    return JSON.parse(source.toString("utf8"))
  } finally {
    fs.closeSync(file)
  }
}

function asarEntries(header) {
  const entries = []
  const visit = (files, parentPath = "") => {
    for (const [name, value] of Object.entries(files ?? {})) {
      const relativePath = parentPath ? `${parentPath}/${name}` : name
      if (value && typeof value === "object" && value.files) {
        visit(value.files, relativePath)
        continue
      }
      entries.push({
        relativePath,
        bytes: Number.isSafeInteger(value?.size) ? value.size : 0,
        unpacked: value?.unpacked === true,
      })
    }
  }
  visit(header.files)
  return entries.sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath),
  )
}

function forbiddenAsarPath(relativePath) {
  const parts = relativePath.split("/")
  const root = parts[0]
  if (
    !["LICENSE", "NOTICE", "node_modules", "out", "package.json"].includes(root)
  ) {
    return true
  }
  if (root === "out") {
    const section = parts[1]
    if (!["main", "preload", "renderer"].includes(section)) return true
  }
  if (parts.some((part) => part.endsWith(".app"))) return true
  if (/\.(?:dmg|zip|blockmap)$/i.test(relativePath)) return true
  return false
}

function packagedDependencyLocation(relativePath) {
  const parts = relativePath.split("/")
  const nodeModulesIndex = parts.lastIndexOf("node_modules")
  if (nodeModulesIndex < 0) return null
  const firstNamePart = parts[nodeModulesIndex + 1]
  if (!firstNamePart) return null
  if (firstNamePart.startsWith("@")) {
    const secondNamePart = parts[nodeModulesIndex + 2]
    if (!secondNamePart) return null
    return {
      packageName: `${firstNamePart}/${secondNamePart}`,
      relativePath: parts.slice(nodeModulesIndex + 3).join("/"),
    }
  }
  return {
    packageName: firstNamePart,
    relativePath: parts.slice(nodeModulesIndex + 2).join("/"),
  }
}

function auditAsarFile(asarPath) {
  const entries = asarEntries(readAsarHeader(asarPath))
  const forbiddenPaths = entries
    .map((entry) => entry.relativePath)
    .filter(forbiddenAsarPath)
  if (forbiddenPaths.length > 0) {
    throw new Error(
      `ASAR contains forbidden release payloads: ${forbiddenPaths.slice(0, 20).join(", ")}.`,
    )
  }
  const nonRuntimeDependencyPaths = entries
    .map((entry) => entry.relativePath)
    .filter((relativePath) => {
      const location = packagedDependencyLocation(relativePath)
      return (
        location !== null &&
        isDevelopmentArtifact(location.relativePath, location.packageName)
      )
    })
  if (nonRuntimeDependencyPaths.length > 0) {
    throw new Error(
      `ASAR contains non-runtime dependency payloads: ${nonRuntimeDependencyPaths.slice(0, 20).join(", ")}.`,
    )
  }
  const unpackedPaths = entries
    .filter((entry) => entry.unpacked)
    .map((entry) => entry.relativePath)
  if (unpackedPaths.length > 0) {
    throw new Error(
      `ASAR contains unpacked runtime paths instead of explicit resources: ${unpackedPaths.slice(0, 20).join(", ")}.`,
    )
  }
  return {
    fileBytes: fs.statSync(asarPath).size,
    entryCount: entries.length,
    logicalBytes: entries.reduce((total, entry) => total + entry.bytes, 0),
    roots: [
      ...new Set(entries.map((entry) => entry.relativePath.split("/")[0])),
    ],
  }
}

function auditPackagedResources(resourcesRoot) {
  let fileCount = 0
  let directoryCount = 1
  const nonRuntimeDependencyPaths = []

  const visit = (directory, parentPath = "") => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const relativePath = parentPath
        ? `${parentPath}/${entry.name}`
        : entry.name
      const entryPath = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        throw new Error(
          `Packaged Resources contains a symbolic-link authority: ${relativePath}.`,
        )
      }
      if (entry.isDirectory()) {
        directoryCount += 1
        visit(entryPath, relativePath)
        continue
      }
      if (!entry.isFile()) {
        throw new Error(
          `Packaged Resources contains a non-ordinary entry: ${relativePath}.`,
        )
      }
      fileCount += 1
      const location = packagedDependencyLocation(relativePath)
      if (
        location !== null &&
        isDevelopmentArtifact(location.relativePath, location.packageName)
      ) {
        nonRuntimeDependencyPaths.push(relativePath)
      }
    }
  }
  visit(resourcesRoot)

  if (nonRuntimeDependencyPaths.length > 0) {
    throw new Error(
      `Packaged Resources contains non-runtime dependency payloads: ${nonRuntimeDependencyPaths.slice(0, 20).join(", ")}.`,
    )
  }
  return {
    fileCount,
    directoryCount,
    symlinkCount: 0,
    nonRuntimeDependencyPathCount: 0,
  }
}

function artifactSizeIdentity(artifactPaths) {
  return artifactPaths
    .filter((artifactPath) => fs.existsSync(artifactPath))
    .map((artifactPath) => ({
      path: artifactPath,
      bytes: fs.statSync(artifactPath).size,
      kind: artifactPath.endsWith(".dmg")
        ? "dmg"
        : artifactPath.endsWith(".zip")
          ? "updaterZip"
          : artifactPath.endsWith(".AppImage")
            ? "appImage"
            : artifactPath.endsWith(".deb")
              ? "deb"
              : "other",
    }))
    .sort((left, right) => left.path.localeCompare(right.path))
}

function refuseOverBudget(value, limit, label) {
  if (value > limit) {
    throw new Error(
      `${label} exceeds its release-size budget: ${value} > ${limit}.`,
    )
  }
}

export function createReleaseSizeSnapshot(input) {
  const budget = readReleaseSizeBudget(input)
  const gateway = directorySizeIdentity(input.gatewayRoot)
  const app = directorySizeIdentity(input.appPath)
  const resourcesRoot =
    input.platform === "darwin"
      ? path.join(input.appPath, "Contents", "Resources")
      : path.join(input.appPath, "resources")
  const asar = auditAsarFile(path.join(resourcesRoot, "app.asar"))
  const resources = auditPackagedResources(resourcesRoot)
  const artifacts = artifactSizeIdentity(input.artifactPaths ?? [])
  refuseOverBudget(
    gateway.logicalBytes,
    budget.limits.stagedGatewayLogicalBytes,
    "staged compiled Gateway",
  )
  refuseOverBudget(
    app.logicalBytes,
    budget.limits.installedAppLogicalBytes,
    "installed app",
  )
  refuseOverBudget(asar.fileBytes, budget.limits.appAsarBytes, "app.asar")
  for (const artifact of artifacts) {
    if (artifact.kind === "dmg") {
      refuseOverBudget(artifact.bytes, budget.limits.dmgBytes, "DMG")
    }
    if (artifact.kind === "updaterZip") {
      refuseOverBudget(
        artifact.bytes,
        budget.limits.updaterZipBytes,
        "updater ZIP",
      )
    }
    if (artifact.kind === "appImage") {
      refuseOverBudget(artifact.bytes, budget.limits.appImageBytes, "AppImage")
    }
    if (artifact.kind === "deb") {
      refuseOverBudget(artifact.bytes, budget.limits.debBytes, "deb package")
    }
  }
  return { budget, gateway, app, asar, resources, artifacts }
}

export function writeReleaseSizeReport(reportPath, report) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true })
  fs.writeFileSync(reportPath, jsonSource(report))
}
