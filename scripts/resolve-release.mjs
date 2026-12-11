#!/usr/bin/env bun

import { spawnSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  knownReleases,
  newestPublicBeta,
  nextBetaVersion,
  parseBaseVersion,
  parseReleaseTag,
  releaseSourceFromManifest,
  releaseTag,
  stableRelease,
} from "#outer-release-channels"

const USAGE =
  "Usage: bun scripts/resolve-release.mjs --channel <beta|stable> --repository <owner/name> [--folder <publication folder>] [--base <x.y.z>] [--version <version>] [--fallback-base <x.y.z>] [--public-key-file <pem>] [--github-output]"
const VALUE_OPTIONS = new Set([
  "--channel",
  "--repository",
  "--folder",
  "--base",
  "--version",
  "--fallback-base",
  "--public-key-file",
])
const MANIFEST_FILES = [
  "outer-release-manifest.json",
  "outer-release-manifest.sig",
]
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

function parseArguments(argv) {
  const values = new Map()
  let githubOutput = false
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index]
    if (option === "--github-output") {
      githubOutput = true
      continue
    }
    const value = argv[index + 1]?.trim()
    if (!VALUE_OPTIONS.has(option) || !value || value.startsWith("--"))
      throw new Error(`Unknown option or missing value at ${option}.\n${USAGE}`)
    values.set(option, value)
    index += 1
  }
  const channel = values.get("--channel")
  if (channel !== "beta" && channel !== "stable") throw new Error(USAGE)
  if (!values.has("--repository") && !values.has("--folder"))
    throw new Error(USAGE)
  const repository = values.get("--repository")
  if (
    repository !== undefined &&
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/u.test(repository)
  ) {
    throw new Error(`Invalid repository "${repository}".\n${USAGE}`)
  }
  return { channel, values, githubOutput }
}

function gh(args, options = {}) {
  const result = spawnSync("gh", args, {
    cwd: repositoryRoot,
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "release_publisher",
        managedPlatform: process.env,
      }),
    ),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0 && !options.allowFailure)
    throw new Error(`gh ${args.join(" ")} failed: ${result.stderr.trim()}`)
  return result
}

function folderReleases(folder) {
  const atom = path.join(folder, "releases.atom")
  if (!fs.existsSync(atom)) return []
  return [
    ...fs.readFileSync(atom, "utf8").matchAll(/releases\/tag\/([^"/]+)"/gu),
  ].map((match) => ({ tag: match[1], public: true }))
}

function repositoryReleases(repository) {
  return gh([
    "api",
    `repos/${repository}/releases`,
    "--paginate",
    "--jq",
    ".[] | [.tag_name, (.draft | tostring)] | @tsv",
  ])
    .stdout.split("\n")
    .filter(Boolean)
    .map((line) => {
      const [tag, draft] = line.split("\t")
      return { tag, public: draft === "false" }
    })
}

function readManifestPair(input) {
  if (input.folder !== undefined) {
    const download = path.join(input.folder, "releases", "download", input.tag)
    return {
      manifestBytes: fs.readFileSync(path.join(download, MANIFEST_FILES[0])),
      signatureText: fs.readFileSync(
        path.join(download, MANIFEST_FILES[1]),
        "utf8",
      ),
    }
  }
  const folder = fs.mkdtempSync(
    path.join(os.tmpdir(), "outer-release-manifest-"),
  )
  try {
    gh([
      "release",
      "download",
      input.tag,
      "--repo",
      input.repository,
      ...MANIFEST_FILES.flatMap((name) => ["--pattern", name]),
      "--dir",
      folder,
    ])
    return {
      manifestBytes: fs.readFileSync(path.join(folder, MANIFEST_FILES[0])),
      signatureText: fs.readFileSync(
        path.join(folder, MANIFEST_FILES[1]),
        "utf8",
      ),
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

export function resolveRelease(argv) {
  const { channel, values } = parseArguments(argv)
  const folder = values.get("--folder")
  const repository = values.get("--repository")
  const releases = knownReleases(
    folder !== undefined
      ? folderReleases(folder)
      : repositoryReleases(repository),
  )
  if (channel === "beta") {
    const requested = values.get("--version")
    const version =
      requested ??
      nextBetaVersion({
        releases,
        base: values.get("--base"),
        fallbackBase: values.get("--fallback-base"),
      })
    const parsed = parseReleaseTag(releaseTag(version))
    if (parsed?.beta === undefined)
      throw new Error(`${version} is not a <x.y.z>-beta.<n> version.`)
    if (releases.some((release) => release.tag === parsed.tag))
      throw new Error(`${parsed.tag} already exists.`)
    return { channel, version, tag: parsed.tag, base: parsed.base }
  }
  const requested = values.get("--version")
  if (requested !== undefined) {
    parseBaseVersion(requested)
    if (stableRelease(releases, requested) !== undefined)
      throw new Error(`${releaseTag(requested)} already exists.`)
    return {
      channel,
      version: requested,
      tag: releaseTag(requested),
      base: requested,
    }
  }
  const beta = newestPublicBeta(releases)
  if (beta === undefined)
    throw new Error("There is no public beta to promote; publish a beta first.")
  if (stableRelease(releases, beta.base) !== undefined)
    throw new Error(
      `${releaseTag(beta.base)} already exists; the newest public beta ${beta.tag} has nothing left to promote.`,
    )
  const publicKeyFile = values.get("--public-key-file")
  if (publicKeyFile === undefined)
    throw new Error(
      "A stable release reads its beta's signed manifest: pass --public-key-file.",
    )
  const { manifestBytes, signatureText } = readManifestPair({
    folder,
    repository,
    tag: beta.tag,
  })
  const source = releaseSourceFromManifest({
    tag: beta.tag,
    manifestBytes,
    signatureText,
    publicKeyPem: fs.readFileSync(publicKeyFile, "utf8"),
  })
  return {
    channel,
    version: beta.base,
    tag: releaseTag(beta.base),
    base: beta.base,
    beta: beta.tag,
    sourceCommit: source.sourceCommit,
  }
}

if (import.meta.main) {
  try {
    const { githubOutput } = parseArguments(process.argv.slice(2))
    const resolved = resolveRelease(process.argv.slice(2))
    if (githubOutput) {
      const output = process.env.GITHUB_OUTPUT?.trim()
      if (!output) throw new Error("--github-output needs GITHUB_OUTPUT.")
      fs.appendFileSync(
        output,
        Object.entries(resolved)
          .map(([key, value]) => `${key}=${value}\n`)
          .join(""),
      )
    }
    process.stdout.write(`${JSON.stringify(resolved)}\n`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
