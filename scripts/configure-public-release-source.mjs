#!/usr/bin/env bun

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  nativeReleasesAddress,
  parseReleaseRepository,
  pluginCatalogAddress,
  PLUGIN_REPOSITORY_FIELD,
  readPluginRepository,
  readReleaseRepository,
  RELEASE_REPOSITORY_FIELD,
  releaseAssetsAddress,
  releaseRepositoryAddress,
  releaseRepositoryIssues,
  writeReleaseRepositoryFiles,
} from "#outer-release-repository"

const USAGE = [
  "Usage: bun scripts/configure-public-release-source.mjs [--repository <owner/name>] [--plugin-repository <owner/name>]",
  "       bun scripts/configure-public-release-source.mjs --check",
  "       bun scripts/configure-public-release-source.mjs --print <repository|server|native|assets|plugins|plugin-catalog|plugin-catalog-beta> [--tag <tag>]",
].join("\n")

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

function optionValue(argv, name) {
  const index = argv.indexOf(name)
  if (index === -1) return undefined
  const value = argv[index + 1]?.trim()
  if (!value || value.startsWith("--"))
    throw new Error(`${name} requires a value.\n${USAGE}`)
  return value
}

function setRepository(field, value) {
  const repository = parseReleaseRepository(value)
  const packagePath = path.join(repositoryRoot, "package.json")
  const manifest = JSON.parse(fs.readFileSync(packagePath, "utf8"))
  manifest[field] = repository.fullName
  fs.writeFileSync(packagePath, `${JSON.stringify(manifest, null, 2)}\n`)
}

function printed(kind, argv) {
  const repository = readReleaseRepository(repositoryRoot)
  switch (kind) {
    case "repository":
      return repository.fullName
    case "server":
      return releaseRepositoryAddress(repository)
    case "native":
      return nativeReleasesAddress(repository)
    case "assets": {
      const tag = optionValue(argv, "--tag")
      if (tag === undefined) throw new Error("--print assets needs --tag.")
      return releaseAssetsAddress(repository, tag)
    }
    case "plugins":
      return readPluginRepository(repositoryRoot).fullName
    case "plugin-catalog":
      return pluginCatalogAddress(
        readPluginRepository(repositoryRoot),
        "stable",
      )
    case "plugin-catalog-beta":
      return pluginCatalogAddress(readPluginRepository(repositoryRoot), "beta")
    default:
      throw new Error(`Unknown --print ${kind}.\n${USAGE}`)
  }
}

function main(argv) {
  const known = new Set([
    "--repository",
    "--plugin-repository",
    "--check",
    "--print",
    "--tag",
  ])
  for (const argument of argv.filter((value) => value.startsWith("--")))
    if (!known.has(argument))
      throw new Error(`Unknown argument ${argument}.\n${USAGE}`)
  const kind = optionValue(argv, "--print")
  if (kind !== undefined) {
    process.stdout.write(`${printed(kind, argv)}\n`)
    return
  }
  if (argv.includes("--check")) {
    const issues = releaseRepositoryIssues(repositoryRoot)
    if (issues.length > 0) throw new Error(issues.join("\n"))
    return
  }
  const requested = optionValue(argv, "--repository")
  if (requested !== undefined)
    setRepository(RELEASE_REPOSITORY_FIELD, requested)
  const plugins = optionValue(argv, "--plugin-repository")
  if (plugins !== undefined) setRepository(PLUGIN_REPOSITORY_FIELD, plugins)
  const { repository, files } = writeReleaseRepositoryFiles(repositoryRoot)
  console.log(
    `Releases live in ${releaseRepositoryAddress(repository)}; ${files.join(", ")} follow package.json ${RELEASE_REPOSITORY_FIELD}. Plugins live in ${releaseRepositoryAddress(readPluginRepository(repositoryRoot))}, read at ${pluginCatalogAddress(readPluginRepository(repositoryRoot))}.`,
  )
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
