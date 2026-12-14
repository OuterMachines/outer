import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { copyLegalFiles } from "../../../scripts/lib/legal-files.mjs"
import {
  THIRD_PARTY_NOTICES_FILE_NAME,
  writeThirdPartyNotices,
} from "../../../scripts/lib/third-party-notices.mjs"
import { readWorkspacePackageDirectories } from "../../../scripts/lib/workspace-catalog.mjs"
import { stageRuntimeDependencyClosure } from "./runtime-package-staging.mjs"

const DESKTOP_RELEASE_ROOT_MANIFEST_FILENAME =
  "desktop-release-root-manifest.json"

const DESKTOP_RUNTIME_DEPENDENCIES = [
  "@outer/gate",
  "@outer/sdk",
  "@outer/utils",
  "@effect/platform-node",
  "effect",
  "electron-updater",
]

const RELEASE_ROOT_NAMES = new Set([
  "LICENSE",
  "NOTICE",
  THIRD_PARTY_NOTICES_FILE_NAME,
  "build-assets",
  "node_modules",
  "out",
  "package.json",
  "resources",
  DESKTOP_RELEASE_ROOT_MANIFEST_FILENAME,
])

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"))
}

function sha256File(filePath) {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex")
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function verifyCommittedPngAsset(filePath, expected) {
  const bytes = fs.readFileSync(filePath)
  if (
    bytes.byteLength < 24 ||
    !bytes.subarray(0, PNG_SIGNATURE.byteLength).equals(PNG_SIGNATURE) ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new Error(`Committed build asset is not a valid PNG: ${filePath}.`)
  }
  const actual = {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  }
  if (
    actual.width !== expected.width ||
    actual.height !== expected.height ||
    actual.sha256 !== expected.sha256
  ) {
    throw new Error(
      `Committed PNG identity mismatch for ${filePath}: expected ${expected.width}x${expected.height} ${expected.sha256}, received ${actual.width}x${actual.height} ${actual.sha256}.`,
    )
  }
  return actual
}

function runtimePackageManifest(sourceManifest, packageManager) {
  return {
    name: sourceManifest.name,
    productName: sourceManifest.productName,
    version: sourceManifest.version,
    description: sourceManifest.description,
    homepage: sourceManifest.homepage,
    license: sourceManifest.license,
    main: sourceManifest.main,
    private: true,
    packageManager,
    dependencies: Object.fromEntries(
      DESKTOP_RUNTIME_DEPENDENCIES.map((packageName) => {
        const specifier = sourceManifest.dependencies?.[packageName]
        if (typeof specifier !== "string") {
          throw new Error(
            `Desktop runtime dependency ${packageName} is missing from package.json.`,
          )
        }
        return [packageName, specifier]
      }),
    ),
  }
}

function copyRequiredPath(sourcePath, targetPath, label) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Desktop release ${label} is missing at ${sourcePath}.`)
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  fs.cpSync(sourcePath, targetPath, { dereference: true, recursive: true })
}

function releaseRootEntries(root) {
  const entries = []
  const visit = (directory) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const entryPath = path.join(directory, entry.name)
      const relativePath = path.relative(root, entryPath).replaceAll("\\", "/")
      if (entry.isDirectory()) {
        visit(entryPath)
      } else if (entry.isFile()) {
        const stat = fs.statSync(entryPath)
        entries.push({
          relativePath,
          bytes: stat.size,
          mode: stat.mode & 0o777,
          sha256: sha256File(entryPath),
        })
      }
    }
  }
  visit(root)
  return entries
}

function forbiddenReleaseRootPath(relativePath) {
  const parts = relativePath.split("/")
  if (!RELEASE_ROOT_NAMES.has(parts[0])) return true
  if (
    parts[0] === "out" &&
    !["main", "preload", "renderer"].includes(parts[1])
  ) {
    return true
  }
  if (parts.some((part) => part.endsWith(".app"))) {
    return !/^resources\/gateway\/resources\/native-helpers\/[0-9a-f]{64}\/[^/]+\.app\//.test(
      relativePath,
    )
  }
  if (/\.(?:dmg|blockmap)$/i.test(relativePath)) return true
  if (/\.zip$/i.test(relativePath)) return true
  return false
}

function verifyDesktopReleaseRoot(releaseRoot) {
  const entries = releaseRootEntries(releaseRoot).filter(
    (entry) => entry.relativePath !== DESKTOP_RELEASE_ROOT_MANIFEST_FILENAME,
  )
  const forbiddenPaths = entries
    .map((entry) => entry.relativePath)
    .filter(forbiddenReleaseRootPath)
  if (forbiddenPaths.length > 0) {
    throw new Error(
      `Disposable desktop release root contains forbidden paths: ${forbiddenPaths.slice(0, 20).join(", ")}.`,
    )
  }
  for (const requiredPath of [
    "LICENSE",
    "NOTICE",
    THIRD_PARTY_NOTICES_FILE_NAME,
    "out/main/index.js",
    "out/preload/web.js",
    "out/preload/browser-preview-guest.js",
    "package.json",
  ]) {
    if (!fs.existsSync(path.join(releaseRoot, requiredPath))) {
      throw new Error(
        `Disposable desktop release root is missing ${requiredPath}.`,
      )
    }
  }
  return {
    fileCount: entries.length,
    logicalBytes: entries.reduce((total, entry) => total + entry.bytes, 0),
    sha256: crypto
      .createHash("sha256")
      .update(JSON.stringify(entries))
      .digest("hex"),
    roots: [
      ...new Set(entries.map((entry) => entry.relativePath.split("/")[0])),
    ],
  }
}

export function refreshDesktopReleaseRootManifest(input) {
  const identity = verifyDesktopReleaseRoot(input.releaseRoot)
  const manifest = {
    schemaVersion: 1,
    producer: "products/desktop/scripts/desktop-release-root.mjs",
    target: { platform: input.targetPlatform, arch: input.targetArch },
    allowedRoots: [...RELEASE_ROOT_NAMES].sort(),
    runtimeDependencies: [...DESKTOP_RUNTIME_DEPENDENCIES],
    identity,
  }
  fs.writeFileSync(
    path.join(input.releaseRoot, DESKTOP_RELEASE_ROOT_MANIFEST_FILENAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  return manifest
}

export function createDisposableDesktopReleaseRoot(input) {
  const releaseRoot =
    input.releaseRoot ??
    fs.mkdtempSync(path.join(os.tmpdir(), "outer-desktop-release-"))
  fs.rmSync(releaseRoot, { recursive: true, force: true })
  fs.mkdirSync(releaseRoot, { recursive: true })
  copyLegalFiles({ sourceRoot: input.repoRoot, targetRoot: releaseRoot })
  writeThirdPartyNotices({ repoRoot: input.repoRoot, targetRoot: releaseRoot })

  for (const section of ["main", "preload"]) {
    copyRequiredPath(
      path.join(input.desktopRoot, "out", section),
      path.join(releaseRoot, "out", section),
      `out/${section}`,
    )
  }
  const sourceManifest = readJson(path.join(input.desktopRoot, "package.json"))
  const packageManager = readJson(
    path.join(input.repoRoot, "package.json"),
  ).packageManager
  fs.writeFileSync(
    path.join(releaseRoot, "package.json"),
    `${JSON.stringify(runtimePackageManifest(sourceManifest, packageManager), null, 2)}\n`,
  )
  for (const [sourcePath, fileName] of input.buildAssets) {
    copyRequiredPath(
      sourcePath,
      path.join(releaseRoot, "build-assets", fileName),
      `build asset ${fileName}`,
    )
  }
  stageRuntimeDependencyClosure({
    repoRoot: input.repoRoot,
    sourcePackageRoot: releaseRoot,
    initialDependencyResolutionRoot: input.desktopRoot,
    targetPackageRoot: releaseRoot,
    targetPlatform: input.targetPlatform,
    targetArch: input.targetArch,
    omitOptionalNativeDependencies: true,
    workspacePackageDirectoryByName: readWorkspacePackageDirectories(
      input.repoRoot,
    ),
  })
  refreshDesktopReleaseRootManifest({
    releaseRoot,
    targetPlatform: input.targetPlatform,
    targetArch: input.targetArch,
  })
  return releaseRoot
}
