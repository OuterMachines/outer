#!/usr/bin/env bun

import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

function parseArgs(argv) {
  const positional = []
  let platform = ""

  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--platform") {
      platform = argv[index + 1] ?? ""
      index += 1
      continue
    }
    positional.push(arg)
  }

  const [primaryPath, secondaryPath, outputPath] = positional
  return { platform, primaryPath, secondaryPath, outputPath }
}

export function parseUpdateManifest(raw, sourcePath) {
  const manifest = {
    version: "",
    files: [],
    path: "",
    sha512: "",
    releaseDate: "",
  }
  let currentFile = null

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, "")
    if (!line) continue

    if (line.startsWith("version: ")) {
      manifest.version = parseScalar(line.slice("version: ".length))
      continue
    }
    if (line === "files:") {
      currentFile = null
      continue
    }
    if (line.startsWith("  - ")) {
      const file = {}
      const [key, value] = line.slice(4).split(/:\s+/, 2)
      file[key] = parseScalar(value)
      manifest.files.push(file)
      currentFile = file
      continue
    }
    if (line.startsWith("    ")) {
      if (!currentFile) {
        throw new Error(`Malformed updater manifest: ${sourcePath}`)
      }
      const [key, value] = line.trim().split(/:\s+/, 2)
      currentFile[key] = parseScalar(value)
      continue
    }
    if (line.startsWith("path: ")) {
      manifest.path = parseScalar(line.slice("path: ".length))
      continue
    }
    if (line.startsWith("sha512: ")) {
      manifest.sha512 = parseScalar(line.slice("sha512: ".length))
      continue
    }
    if (line.startsWith("releaseDate: ")) {
      manifest.releaseDate = parseScalar(line.slice("releaseDate: ".length))
    }
  }

  if (!manifest.version || manifest.files.length === 0) {
    throw new Error(`Invalid updater manifest: ${sourcePath}`)
  }

  return manifest
}

export function mergeUpdateManifests(primary, secondary) {
  if (primary.version !== secondary.version) {
    throw new Error(
      `Cannot merge updater manifests for different versions (${primary.version} vs ${secondary.version}).`,
    )
  }

  const mergedFiles = []
  const seenUrls = new Set()

  for (const file of [...primary.files, ...secondary.files]) {
    const url = file?.url
    if (typeof url !== "string" || seenUrls.has(url)) {
      continue
    }
    seenUrls.add(url)
    mergedFiles.push(file)
  }

  return {
    ...primary,
    files: mergedFiles,
  }
}

export function serializeUpdateManifest(manifest) {
  const lines = [`version: ${manifest.version}`, "files:"]

  for (const file of manifest.files) {
    const entries = Object.entries(file)
    for (const [index, [key, value]] of entries.entries()) {
      const prefix = index === 0 ? "  - " : "    "
      lines.push(`${prefix}${key}: ${serializeScalar(value)}`)
    }
  }

  if (manifest.path) {
    lines.push(`path: ${serializeScalar(manifest.path)}`)
  }
  if (manifest.sha512) {
    lines.push(`sha512: ${serializeScalar(manifest.sha512)}`)
  }
  if (manifest.releaseDate) {
    lines.push(`releaseDate: ${serializeScalar(manifest.releaseDate)}`)
  }

  return `${lines.join("\n")}\n`
}

function parseScalar(value) {
  if (value === undefined) {
    return ""
  }
  if (/^".*"$/.test(value) || /^'.*'$/.test(value)) {
    return value.slice(1, -1)
  }
  if (/^\d+$/.test(value)) {
    return Number(value)
  }
  return value
}

function serializeScalar(value) {
  if (typeof value === "number") {
    return String(value)
  }
  if (typeof value === "string" && value.includes(":")) {
    return JSON.stringify(value)
  }
  return String(value)
}

function main() {
  const args = parseArgs(process.argv)
  if (args.platform !== "mac" && args.platform !== "win") {
    throw new Error(`Invalid manifest platform "${args.platform}".`)
  }
  if (!args.primaryPath || !args.secondaryPath) {
    throw new Error(
      "Usage: bun scripts/merge-desktop-update-manifests.mjs --platform <mac|win> <primary> <secondary> [output]",
    )
  }

  const primaryPath = path.resolve(args.primaryPath)
  const secondaryPath = path.resolve(args.secondaryPath)
  const outputPath = path.resolve(args.outputPath ?? args.primaryPath)

  const merged = mergeUpdateManifests(
    parseUpdateManifest(fs.readFileSync(primaryPath, "utf8"), primaryPath),
    parseUpdateManifest(fs.readFileSync(secondaryPath, "utf8"), secondaryPath),
  )

  fs.writeFileSync(outputPath, serializeUpdateManifest(merged))
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
}
