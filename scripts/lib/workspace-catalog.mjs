import { Order, Schema } from "effect"
import fs from "node:fs"
import path from "node:path"

function readRecord(value) {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? value
    : undefined
}

function readRootPackageJson(repoRoot) {
  const packageJsonPath = path.join(repoRoot, "package.json")
  return {
    packageJsonPath,
    parsed: JSON.parse(fs.readFileSync(packageJsonPath, "utf8")),
  }
}

export function readWorkspaceCatalog(repoRoot) {
  const { packageJsonPath, parsed } = readRootPackageJson(repoRoot)
  const workspaceConfig = readRecord(parsed.workspaces)
  const workspaces =
    workspaceConfig && readRecord(workspaceConfig.catalog)
      ? workspaceConfig
      : parsed

  if (!readRecord(workspaces.catalog)) {
    throw new Error(
      `Expected workspaces.catalog in ${packageJsonPath} to be an object.`,
    )
  }

  return workspaces.catalog
}

export function readWorkspacePackageDirectories(repoRoot) {
  const { packageJsonPath, parsed } = readRootPackageJson(repoRoot)
  const workspaceConfig = readRecord(parsed.workspaces)
  const patterns = Array.isArray(workspaceConfig?.packages)
    ? workspaceConfig.packages
    : Array.isArray(parsed.workspaces)
      ? parsed.workspaces
      : null
  if (!patterns || patterns.some((pattern) => typeof pattern !== "string")) {
    throw new Error(
      `Expected workspace package patterns in ${packageJsonPath}.`,
    )
  }

  const relativeDirectories = []
  for (const pattern of patterns) {
    const normalized = pattern.replaceAll("\\", "/").replace(/\/+$/u, "")
    if (
      !normalized ||
      normalized.startsWith("/") ||
      normalized.includes("..")
    ) {
      throw new Error(
        `Workspace package pattern "${pattern}" must stay inside the repository.`,
      )
    }
    if (normalized.endsWith("/*")) {
      const parent = normalized.slice(0, -2)
      const absoluteParent = path.join(repoRoot, parent)
      if (!fs.existsSync(absoluteParent)) continue
      for (const entry of fs
        .readdirSync(absoluteParent, { withFileTypes: true })
        .sort((left, right) => left.name.localeCompare(right.name))) {
        if (entry.isDirectory()) {
          relativeDirectories.push(path.posix.join(parent, entry.name))
        }
      }
      continue
    }
    if (normalized.includes("*")) {
      throw new Error(
        `Workspace package pattern "${pattern}" uses an unsupported wildcard.`,
      )
    }
    relativeDirectories.push(normalized)
  }

  const byName = {}
  for (const relativeDirectory of [...new Set(relativeDirectories)].sort(
    Order.String,
  )) {
    const manifestPath = path.join(repoRoot, relativeDirectory, "package.json")
    if (!fs.existsSync(manifestPath)) continue
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    if (
      !Schema.is(
        Schema.Struct({
          name: Schema.String.check(
            Schema.makeFilter((name) => name.trim().length > 0),
          ),
        }),
      )(manifest)
    ) {
      throw new Error(`Workspace package ${manifestPath} has no name.`)
    }
    const existing = byName[manifest.name]
    if (existing && existing !== relativeDirectory) {
      throw new Error(
        `Workspace package ${manifest.name} is declared by both ${existing} and ${relativeDirectory}.`,
      )
    }
    byName[manifest.name] = relativeDirectory
  }
  return byName
}

export function resolveCatalogDependencies(dependencyMap, catalog, label) {
  if (!readRecord(dependencyMap)) {
    return {}
  }

  const resolved = {}
  for (const [packageName, specifier] of Object.entries(dependencyMap)) {
    if (typeof specifier !== "string" || !specifier.startsWith("catalog:")) {
      resolved[packageName] = specifier
      continue
    }

    const catalogName = specifier.slice("catalog:".length).trim()
    if (catalogName) {
      throw new Error(
        `${label} uses named catalog "${catalogName}", but only the default catalog is supported here.`,
      )
    }

    const resolvedSpecifier = catalog[packageName]
    if (typeof resolvedSpecifier !== "string" || !resolvedSpecifier.trim()) {
      throw new Error(
        `No catalog entry for "${packageName}" while resolving ${label}.`,
      )
    }

    resolved[packageName] = resolvedSpecifier.trim()
  }

  return resolved
}

export function sanitizeStandalonePackageManifest(input) {
  const packageJsonPath = path.join(input.packageRoot, "package.json")
  const parsed = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"))
  const removableWorkspacePackageNames = new Set(
    input.removableWorkspacePackageNames ?? [],
  )
  let didChange = false

  const inheritedFields = readRecord(input.inheritedManifestFields)
  if (inheritedFields) {
    for (const [fieldName, fieldValue] of Object.entries(inheritedFields)) {
      if (fieldValue === undefined) {
        continue
      }

      if (JSON.stringify(parsed[fieldName]) === JSON.stringify(fieldValue)) {
        continue
      }

      parsed[fieldName] = fieldValue
      didChange = true
    }
  }

  for (const key of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    const dependencyEntries = readRecord(parsed[key])
    if (!dependencyEntries) {
      continue
    }

    const nextEntries = {}
    for (const [packageName, specifier] of Object.entries(dependencyEntries)) {
      if (typeof specifier !== "string") {
        nextEntries[packageName] = specifier
        continue
      }

      const trimmedSpecifier = specifier.trim()
      if (
        removableWorkspacePackageNames.has(packageName) &&
        trimmedSpecifier.startsWith("workspace:")
      ) {
        didChange = true
        continue
      }

      if (trimmedSpecifier.startsWith("catalog:")) {
        const resolved = resolveCatalogDependencies(
          { [packageName]: trimmedSpecifier },
          input.catalog,
          input.label,
        )[packageName]
        nextEntries[packageName] = resolved
        if (resolved !== specifier) {
          didChange = true
        }
        continue
      }

      nextEntries[packageName] = specifier
    }

    if (Object.keys(nextEntries).length === 0) {
      delete parsed[key]
      didChange = true
      continue
    }

    parsed[key] = nextEntries
  }

  if (didChange) {
    fs.writeFileSync(packageJsonPath, `${JSON.stringify(parsed, null, 2)}\n`)
  }

  return {
    didChange,
    packageJson: parsed,
  }
}
