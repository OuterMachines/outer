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

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"])

export function parseUpdateManifest(raw, sourcePath) {
  let parsed
  try {
    parsed = Bun.YAML.parse(raw)
  } catch (error) {
    throw new Error(
      `Malformed updater manifest: ${sourcePath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid updater manifest: ${sourcePath}`)
  }
  const version =
    typeof parsed.version === "string" || typeof parsed.version === "number"
      ? String(parsed.version).trim()
      : ""
  if (!version || !Array.isArray(parsed.files) || parsed.files.length === 0) {
    throw new Error(`Invalid updater manifest: ${sourcePath}`)
  }
  const files = parsed.files.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Invalid file entry in updater manifest: ${sourcePath}`)
    }
    const clean = Object.create(null)
    for (const [key, value] of Object.entries(entry)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(
          `Forbidden key "${key}" in updater manifest: ${sourcePath}`,
        )
      }
      clean[key] = value
    }
    return clean
  })
  return {
    version,
    files,
    path: typeof parsed.path === "string" ? parsed.path : "",
    sha512: typeof parsed.sha512 === "string" ? parsed.sha512 : "",
    releaseDate:
      parsed.releaseDate instanceof Date
        ? parsed.releaseDate.toISOString()
        : typeof parsed.releaseDate === "string"
          ? parsed.releaseDate
          : "",
  }
}

export function mergeUpdateManifests(primary, secondary) {
  if (primary.version !== secondary.version) {
    throw new Error(
      `Cannot merge updater manifests for different versions (${primary.version} vs ${secondary.version}).`,
    )
  }

  const mergedFiles = []
  const seenByUrl = new Map()

  for (const file of [...primary.files, ...secondary.files]) {
    const url = file?.url
    if (typeof url !== "string" || !url) {
      continue
    }
    const existing = seenByUrl.get(url)
    if (existing !== undefined) {
      if (existing.sha512 !== file.sha512 || existing.size !== file.size) {
        throw new Error(
          `Conflicting updater manifest entries for ${url} (sha512/size mismatch).`,
        )
      }
      continue
    }
    seenByUrl.set(url, file)
    mergedFiles.push(file)
  }

  return {
    ...primary,
    files: mergedFiles,
  }
}

export function serializeUpdateManifest(manifest) {
  const lines = [`version: ${serializeScalar(manifest.version)}`, "files:"]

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

function serializeScalar(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value)
  }
  const text = String(value)
  if (
    text === "" ||
    /[\r\n:#"'`\\{}[\],&*?|>!%@]|^\s|\s$/u.test(text) ||
    /^(?:true|false|null|~|yes|no|on|off)$/iu.test(text)
  ) {
    return JSON.stringify(text)
  }
  return text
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
