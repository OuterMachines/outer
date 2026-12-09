#!/usr/bin/env bun

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
  assembleOuterRelease,
  verifyOuterRelease,
} from "./lib/outer-release-manifest.mjs"

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const valueOptions = new Set([
  "--asset-root",
  "--release-root",
  "--source-commit",
  "--tag",
  "--version",
  "--private-key-file",
  "--public-key-file",
])

export function parseOuterReleaseArguments(argv) {
  const values = new Map()
  let verifyOnly = false
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === "--verify") {
      if (verifyOnly) throw new Error("Duplicate release option --verify.")
      verifyOnly = true
      continue
    }
    if (!valueOptions.has(argument) || values.has(argument)) {
      throw new Error(`Unknown or duplicate release option ${argument ?? ""}.`)
    }
    const value = argv[index + 1]
    if (!value?.trim() || value.startsWith("--")) {
      throw new Error(`Release option ${argument} requires a value.`)
    }
    values.set(argument, value.trim())
    index += 1
  }
  for (const required of [
    "--asset-root",
    "--release-root",
    "--public-key-file",
  ]) {
    if (!values.has(required))
      throw new Error(`Missing release option ${required}.`)
  }
  if (!verifyOnly) {
    for (const required of [
      "--source-commit",
      "--tag",
      "--version",
      "--private-key-file",
    ]) {
      if (!values.has(required))
        throw new Error(`Missing release option ${required}.`)
    }
  } else if (
    ["--source-commit", "--tag", "--version", "--private-key-file"].some(
      (option) => values.has(option),
    )
  ) {
    throw new Error("Release verification refuses assembly-only options.")
  }
  return {
    verifyOnly,
    assetRoot: path.resolve(repositoryRoot, values.get("--asset-root")),
    releaseRoot: path.resolve(repositoryRoot, values.get("--release-root")),
    publicKeyFile: path.resolve(
      repositoryRoot,
      values.get("--public-key-file"),
    ),
    ...(verifyOnly
      ? {}
      : {
          sourceCommit: values.get("--source-commit"),
          tag: values.get("--tag"),
          version: values.get("--version"),
          privateKeyFile: path.resolve(
            repositoryRoot,
            values.get("--private-key-file"),
          ),
        }),
  }
}

export function runOuterRelease(argv) {
  const options = parseOuterReleaseArguments(argv)
  const publicKeyPem = fs.readFileSync(options.publicKeyFile, "utf8")
  if (options.verifyOnly) {
    return verifyOuterRelease({
      assetRoot: options.assetRoot,
      releaseRoot: options.releaseRoot,
      publicKeyPem,
    })
  }
  return assembleOuterRelease({
    assetRoot: options.assetRoot,
    releaseRoot: options.releaseRoot,
    sourceCommit: options.sourceCommit,
    tag: options.tag,
    version: options.version,
    privateKeyPem: fs.readFileSync(options.privateKeyFile, "utf8"),
    publicKeyPem,
  })
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runOuterRelease(process.argv.slice(2))
}
