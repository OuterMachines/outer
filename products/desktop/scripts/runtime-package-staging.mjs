import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

const DEVELOPMENT_DIRECTORY_NAMES = new Set([
  ".github",
  ".vscode",
  "benchmark",
  "benchmarks",
  "coverage",
  "docs",
  "documentation",
  "example",
  "examples",
  "fixture",
  "fixtures",
  "test",
  "tests",
  "__tests__",
])

const NON_RUNTIME_DOCUMENT_FILE_NAME =
  /^(?:CHANGELOG|CHANGES|DOCUMENTATION|DOCS|HISTORY|README|SECURITY)(?:[-_.].*)?$/i

const NON_RUNTIME_TEST_OR_FIXTURE_FILE_NAME =
  /(?:^|[-_.])(?:fixture|spec|test)(?:[-_.]|$)/i

const RUNTIME_SOURCE_EXCEPTIONS = new Set([
  "@outer/distro:src/gateway/http/openapi.json",
])

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"))
}

function normalizedRelativePath(value) {
  return value
    .replace(/^\.\//, "")
    .replaceAll("\\", "/")
    .replace(/\*.*$/, "")
    .replace(/\/$/, "")
}

function runtimeTargetValues(value, condition = "default") {
  if (typeof value === "string") {
    if (condition === "types" || condition === "development") return []
    return [value]
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => runtimeTargetValues(entry, condition))
  }
  if (!value || typeof value !== "object") return []
  return Object.entries(value).flatMap(([key, entry]) =>
    runtimeTargetValues(entry, key),
  )
}

function runtimeRootsFromManifest(manifest) {
  const roots = new Set(["package.json"])
  for (const entry of manifest.files ?? []) {
    if (typeof entry === "string" && entry.trim()) {
      roots.add(normalizedRelativePath(entry))
    }
  }
  for (const value of [
    manifest.main,
    manifest.module,
    manifest.bin,
    manifest.imports,
    manifest.exports,
  ]) {
    for (const target of runtimeTargetValues(value)) {
      const relativePath = normalizedRelativePath(target)
      if (!relativePath || relativePath.startsWith("../")) continue
      const firstSegment = relativePath.split("/")[0]
      if (firstSegment === "dist" || target.includes("*")) {
        roots.add(firstSegment || relativePath)
      } else {
        roots.add(relativePath)
      }
    }
  }
  return roots
}

function runtimeFilesFromManifest(manifest) {
  const files = new Set(["package.json"])
  for (const value of [
    manifest.main,
    manifest.module,
    manifest.bin,
    manifest.imports,
    manifest.exports,
  ]) {
    for (const target of runtimeTargetValues(value)) {
      const relativePath = normalizedRelativePath(target)
      if (
        relativePath &&
        !relativePath.startsWith("../") &&
        !target.includes("*")
      ) {
        files.add(relativePath)
      }
    }
  }
  return files
}

function pluginArtifactRoots(sourceRoot) {
  const integrityPath = path.join(sourceRoot, "integrity.json")
  if (!fs.existsSync(integrityPath)) return []
  const integrity = readJson(integrityPath)
  const roots = new Set([
    "bundle.json",
    "contributions.json",
    "integrity.json",
    "plugin.json",
  ])
  for (const relativePath of Object.keys(integrity.files ?? {})) {
    roots.add(normalizedRelativePath(relativePath))
  }
  return [...roots]
}

export function isDevelopmentArtifact(relativePath, packageName) {
  const normalized = relativePath.replaceAll("\\", "/")
  if (RUNTIME_SOURCE_EXCEPTIONS.has(`${packageName}:${normalized}`)) {
    return false
  }
  const parts = normalized.split("/")
  if (
    parts.some((part) => DEVELOPMENT_DIRECTORY_NAMES.has(part.toLowerCase()))
  ) {
    return true
  }
  const fileName = parts.at(-1) ?? ""
  if (
    NON_RUNTIME_TEST_OR_FIXTURE_FILE_NAME.test(fileName) ||
    /\.(?:d\.ts|d\.mts|d\.cts|map|tsbuildinfo)$/.test(fileName)
  ) {
    return true
  }
  if (/\.[cm]?tsx?$/.test(fileName)) return true
  return NON_RUNTIME_DOCUMENT_FILE_NAME.test(fileName)
}

function copySelectedRoot(input) {
  const sourcePath = path.join(input.sourceRoot, input.relativeRoot)
  if (!fs.existsSync(sourcePath)) return
  const targetPath = path.join(input.targetRoot, input.relativeRoot)
  const sourceStat = fs.lstatSync(sourcePath)
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  if (!sourceStat.isDirectory()) {
    if (
      input.runtimeFiles.has(input.relativeRoot) ||
      !isDevelopmentArtifact(input.relativeRoot, input.packageName)
    ) {
      fs.cpSync(sourcePath, targetPath, { dereference: true })
    }
    return
  }
  fs.cpSync(sourcePath, targetPath, {
    dereference: true,
    recursive: true,
    filter(candidate) {
      const relativePath = path
        .relative(input.sourceRoot, candidate)
        .replaceAll("\\", "/")
      return (
        input.runtimeFiles.has(relativePath) ||
        !isDevelopmentArtifact(relativePath, input.packageName)
      )
    },
  })
}

function copyWorkspaceRuntimePackageTree(input) {
  const manifestPath = path.join(input.sourceRoot, "package.json")
  const manifest = readJson(manifestPath)
  const packageName = manifest.name ?? input.sourceRoot
  const runtimeRoots = runtimeRootsFromManifest(manifest)
  const runtimeFiles = runtimeFilesFromManifest(manifest)
  for (const relativePath of pluginArtifactRoots(input.sourceRoot)) {
    runtimeRoots.add(relativePath)
  }
  for (const exception of RUNTIME_SOURCE_EXCEPTIONS) {
    const [exceptionPackageName, ...relativeParts] = exception.split(":")
    if (exceptionPackageName === packageName) {
      runtimeRoots.add(relativeParts.join(":"))
    }
  }

  fs.rmSync(input.targetRoot, { force: true, recursive: true })
  fs.mkdirSync(input.targetRoot, { recursive: true })
  for (const relativeRoot of [...runtimeRoots].sort((left, right) =>
    left.localeCompare(right),
  )) {
    copySelectedRoot({
      sourceRoot: input.sourceRoot,
      targetRoot: input.targetRoot,
      relativeRoot,
      packageName,
      runtimeFiles,
    })
  }
}

function copyPublishedRuntimePackageTree(input) {
  const manifest = readJson(path.join(input.sourceRoot, "package.json"))
  const packageName = manifest.name ?? input.sourceRoot
  fs.rmSync(input.targetRoot, { force: true, recursive: true })
  fs.mkdirSync(path.dirname(input.targetRoot), { recursive: true })
  fs.cpSync(input.sourceRoot, input.targetRoot, {
    dereference: true,
    recursive: true,
    filter(candidate) {
      const relativePath = path.relative(input.sourceRoot, candidate)
      return !isDevelopmentArtifact(relativePath, packageName)
    },
  })
}

function readRuntimeDependencies(packageRoot) {
  const manifestPath = path.join(packageRoot, "package.json")
  if (!fs.existsSync(manifestPath)) return []
  const manifest = readJson(manifestPath)
  const dependencies = new Map()
  for (const [field, optional, peer] of [
    ["dependencies", false, false],
    ["optionalDependencies", true, false],
    ["peerDependencies", true, true],
  ]) {
    const values = manifest[field]
    if (!values || typeof values !== "object") continue
    for (const packageName of Object.keys(values)) {
      const name = packageName.trim()
      if (name && !dependencies.has(name)) {
        dependencies.set(name, { name, optional, peer })
      }
    }
  }
  return [...dependencies.values()]
}

function packageRootFromResolvedManifest(packageName, manifestPath) {
  let current = path.dirname(manifestPath)
  while (true) {
    const packageJsonPath = path.join(current, "package.json")
    if (fs.existsSync(packageJsonPath)) {
      try {
        if (readJson(packageJsonPath).name === packageName) return current
      } catch {
        // Exported nested manifests can be intentionally minimal.
      }
    }
    const parent = path.dirname(current)
    if (parent === current) return path.dirname(manifestPath)
    current = parent
  }
}

function resolveViaRequire(packageName, fromRoot) {
  const requireFromRoot = createRequire(path.join(fromRoot, "package.json"))
  try {
    return packageRootFromResolvedManifest(
      packageName,
      requireFromRoot.resolve(`${packageName}/package.json`),
    )
  } catch {
    try {
      return packageRootFromResolvedManifest(
        packageName,
        requireFromRoot.resolve(packageName),
      )
    } catch {
      return null
    }
  }
}

const bunLockTextByRepoRoot = new Map()

function bunLockHasStoreEntry(repoRoot, entry) {
  let lockText = bunLockTextByRepoRoot.get(repoRoot)
  if (lockText === undefined) {
    const lockPath = path.join(repoRoot, "bun.lock")
    lockText = fs.existsSync(lockPath)
      ? fs.readFileSync(lockPath, "utf8")
      : null
    bunLockTextByRepoRoot.set(repoRoot, lockText)
  }
  if (lockText === null) return true
  const versionAt = entry.lastIndexOf("@")
  if (versionAt <= 0) return true
  const name = entry.slice(0, versionAt).replaceAll("+", "/")
  const version = entry.slice(versionAt + 1).split("+")[0]
  return lockText.includes(`${name}@${version}`)
}

function resolveFromBunStore(repoRoot, packageName) {
  const storeRoot = path.join(repoRoot, "node_modules", ".bun")
  if (!fs.existsSync(storeRoot)) return null
  const encodedPrefix = `${packageName.replaceAll("/", "+")}@`
  const candidates = []
  for (const entry of fs
    .readdirSync(storeRoot)
    .filter((candidate) => candidate.startsWith(encodedPrefix))
    .sort((left, right) => left.localeCompare(right))) {
    if (!bunLockHasStoreEntry(repoRoot, entry)) continue
    const candidate = path.join(
      storeRoot,
      entry,
      "node_modules",
      ...packageName.split("/"),
    )
    if (fs.existsSync(path.join(candidate, "package.json"))) {
      candidates.push(candidate)
    }
  }
  if (candidates.length > 1) {
    throw new Error(
      `Runtime dependency "${packageName}" has ambiguous locked Bun-store package roots: ${candidates.join(", ")}.`,
    )
  }
  return candidates[0] ?? null
}

function packageRootExists(packageRoot) {
  try {
    fs.lstatSync(packageRoot)
    return true
  } catch (error) {
    if (error?.code === "ENOENT") return false
    throw error
  }
}

function admitRepositoryPackageRoot(repoRoot, packageRoot, packageName) {
  const canonicalRepositoryRoot = fs.realpathSync(repoRoot)
  let canonicalPackageRoot
  try {
    canonicalPackageRoot = fs.realpathSync(packageRoot)
  } catch (error) {
    throw new Error(
      `Runtime dependency "${packageName}" has an unavailable package root inside the declared repository: ${packageRoot}`,
      { cause: error },
    )
  }
  const relativePath = path.relative(
    canonicalRepositoryRoot,
    canonicalPackageRoot,
  )
  if (
    relativePath === "" ||
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(
      `Runtime dependency "${packageName}" resolved outside the declared repository: ${canonicalPackageRoot}`,
    )
  }
  return canonicalPackageRoot
}

function resolveRuntimePackageRoot(input) {
  const workspacePath = input.workspacePackageDirectoryByName[input.packageName]
  if (workspacePath) {
    return admitRepositoryPackageRoot(
      input.repoRoot,
      path.join(input.repoRoot, workspacePath),
      input.packageName,
    )
  }
  if (input.initialSourceRootAuthority === true) {
    const required = resolveViaRequire(input.packageName, input.fromRoot)
    return required
      ? admitRepositoryPackageRoot(input.repoRoot, required, input.packageName)
      : null
  }
  const declaredPackageRoot = path.join(
    input.repoRoot,
    "node_modules",
    ...input.packageName.split("/"),
  )
  if (
    input.preferDeclaredRepository !== false &&
    packageRootExists(declaredPackageRoot)
  ) {
    return admitRepositoryPackageRoot(
      input.repoRoot,
      declaredPackageRoot,
      input.packageName,
    )
  }
  const required = resolveViaRequire(input.packageName, input.fromRoot)
  if (required) {
    return admitRepositoryPackageRoot(
      input.repoRoot,
      required,
      input.packageName,
    )
  }
  if (packageRootExists(declaredPackageRoot)) {
    return admitRepositoryPackageRoot(
      input.repoRoot,
      declaredPackageRoot,
      input.packageName,
    )
  }
  if (input.peer) return null
  const bunStorePackageRoot = resolveFromBunStore(
    input.repoRoot,
    input.packageName,
  )
  return bunStorePackageRoot
    ? admitRepositoryPackageRoot(
        input.repoRoot,
        bunStorePackageRoot,
        input.packageName,
      )
    : null
}

function targetValueSupported(value, target) {
  if (!Array.isArray(value) || value.length === 0) return true
  const positives = value.filter((entry) => !String(entry).startsWith("!"))
  const negatives = value
    .filter((entry) => String(entry).startsWith("!"))
    .map((entry) => String(entry).slice(1))
  if (negatives.includes(target)) return false
  return positives.length === 0 || positives.includes(target)
}

function packageSupportsTarget(packageRoot, platform, arch) {
  const manifest = readJson(path.join(packageRoot, "package.json"))
  return (
    targetValueSupported(manifest.os, platform) &&
    targetValueSupported(manifest.cpu, arch)
  )
}

function packageContainsNativeBinary(packageRoot) {
  const pending = [packageRoot]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current) continue
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        pending.push(path.join(current, entry.name))
      } else if (entry.isFile() && /\.(?:node|dylib|so)$/i.test(entry.name)) {
        return true
      }
    }
  }
  return false
}

function packageIdentity(packageRoot) {
  const manifest = readJson(path.join(packageRoot, "package.json"))
  return `${manifest.name ?? packageRoot}@${manifest.version ?? "0"}:${fs.realpathSync(packageRoot)}`
}

export function stageRuntimeDependencyClosure(input) {
  const topLevelIdentityByPackageName = new Map()
  const stagedTargetRoots = new Set()
  const workspaceRoots = new Set(
    Object.values(input.workspacePackageDirectoryByName).map((relativePath) =>
      fs.realpathSync(path.join(input.repoRoot, relativePath)),
    ),
  )

  const stageDependency = (
    dependency,
    fromRoot,
    fromTargetRoot,
    initialSourceRootAuthority = false,
  ) => {
    if (input.excludedPackageNames?.has(dependency.name)) {
      return
    }
    if (
      dependency.optional &&
      input.excludedOptionalPackagePrefixes?.some((prefix) =>
        dependency.name.startsWith(prefix),
      )
    ) {
      return
    }
    const sourceRoot = resolveRuntimePackageRoot({
      packageName: dependency.name,
      fromRoot,
      peer: dependency.peer,
      repoRoot: input.repoRoot,
      initialSourceRootAuthority,
      preferDeclaredRepository: fromRoot === input.sourcePackageRoot,
      workspacePackageDirectoryByName: input.workspacePackageDirectoryByName,
    })
    if (!sourceRoot || !fs.existsSync(sourceRoot)) {
      if (dependency.optional || dependency.peer) return
      throw new Error(`Missing runtime dependency "${dependency.name}".`)
    }
    if (
      !packageSupportsTarget(sourceRoot, input.targetPlatform, input.targetArch)
    ) {
      if (dependency.optional || dependency.peer) return
      throw new Error(
        `Runtime dependency "${dependency.name}" does not support ${input.targetPlatform}/${input.targetArch}.`,
      )
    }
    if (
      dependency.optional &&
      input.omitOptionalNativeDependencies === true &&
      packageContainsNativeBinary(sourceRoot)
    ) {
      return
    }

    const identity = packageIdentity(sourceRoot)
    const topLevelTargetRoot = path.join(
      input.targetPackageRoot,
      "node_modules",
      ...dependency.name.split("/"),
    )
    const topLevelIdentity = topLevelIdentityByPackageName.get(dependency.name)
    const targetRoot =
      topLevelIdentity === undefined || topLevelIdentity === identity
        ? topLevelTargetRoot
        : path.join(
            fromTargetRoot,
            "node_modules",
            ...dependency.name.split("/"),
          )
    if (topLevelIdentity === undefined) {
      topLevelIdentityByPackageName.set(dependency.name, identity)
    }
    const targetKey = path.resolve(targetRoot)
    if (stagedTargetRoots.has(targetKey)) return
    stagedTargetRoots.add(targetKey)

    const isWorkspacePackage = workspaceRoots.has(fs.realpathSync(sourceRoot))
    ;(isWorkspacePackage
      ? copyWorkspaceRuntimePackageTree
      : copyPublishedRuntimePackageTree)({ sourceRoot, targetRoot })
    for (const child of readRuntimeDependencies(sourceRoot)) {
      stageDependency(child, sourceRoot, targetRoot)
    }
  }

  const initialDependencyResolutionRoot = input.initialDependencyResolutionRoot
    ? admitRepositoryPackageRoot(
        input.repoRoot,
        input.initialDependencyResolutionRoot,
        "<initial Desktop source workspace>",
      )
    : input.sourcePackageRoot
  for (const dependency of readRuntimeDependencies(input.sourcePackageRoot)) {
    stageDependency(
      dependency,
      initialDependencyResolutionRoot,
      input.targetPackageRoot,
      input.initialDependencyResolutionRoot !== undefined,
    )
  }
}
