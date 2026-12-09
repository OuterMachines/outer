#!/usr/bin/env bun

import { spawnSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { verifyOuterRelease } from "./lib/outer-release-manifest.mjs"
import {
  assertOuterReleaseReadyToPublish,
  assertPublishedReleaseComplete,
  planOuterReleasePublication,
} from "#outer-release-publication"

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const valueOptions = new Set([
  "--asset-root",
  "--release-root",
  "--public-key-file",
  "--channel",
  "--repository",
  "--target",
])

function fail(message) {
  throw new Error(`Outer publication refused: ${message}`)
}

function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`
}

function commandResult(command, args, options = {}) {
  const spawnOptions = {
    cwd: repositoryRoot,
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "release_publisher",
        managedPlatform: process.env,
      }),
    ),
    maxBuffer: 64 * 1024 * 1024,
  }
  const result = options.binary
    ? spawnSync(command, args, { ...spawnOptions, encoding: "buffer" })
    : spawnSync(command, args, { ...spawnOptions, encoding: "utf8" })
  if (result.error) fail(`${command} could not start: ${result.error.message}`)
  return result
}

function run(command, args, options = {}) {
  const result = commandResult(command, args, options)
  if (result.status !== 0) {
    fail(
      `${command} ${args.join(" ")} exited ${String(result.status)}: ${String(result.stderr).trim()}`,
    )
  }
  return result.stdout
}

function missingRemote(result, label) {
  if (result.status === 0) return false
  if (/\b(?:404|not found)\b/iu.test(String(result.stderr))) {
    return true
  }
  return fail(`${label} lookup failed: ${String(result.stderr).trim()}`)
}

export function parseOuterPublicationArguments(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index]
    if (!valueOptions.has(option) || values.has(option)) {
      throw new Error(
        `Unknown or duplicate publication option ${option ?? ""}.`,
      )
    }
    const value = argv[index + 1]
    if (!value?.trim() || value.startsWith("--")) {
      throw new Error(`Publication option ${option} requires a value.`)
    }
    values.set(option, value.trim())
    index += 1
  }
  for (const option of valueOptions) {
    if (!values.has(option)) {
      throw new Error(`Missing publication option ${option}.`)
    }
  }
  const channel = values.get("--channel")
  if (!new Set(["latest", "beta"]).has(channel)) {
    throw new Error("Publication channel must be latest or beta.")
  }
  const repository = values.get("--repository")
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/u.test(repository)) {
    throw new Error("Publication repository must be owner/name.")
  }
  const target = values.get("--target")
  if (!/^[0-9a-f]{40}$/u.test(target)) {
    throw new Error("Publication target must be a full commit sha.")
  }
  return {
    repository,
    target,
    assetRoot: path.resolve(repositoryRoot, values.get("--asset-root")),
    releaseRoot: path.resolve(repositoryRoot, values.get("--release-root")),
    publicKeyFile: path.resolve(
      repositoryRoot,
      values.get("--public-key-file"),
    ),
    channel,
  }
}

function ordinaryFiles(root) {
  const files = []
  const visit = (directory) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const entryPath = path.join(directory, entry.name)
      const relativePath = path.relative(root, entryPath).replaceAll("\\", "/")
      if (entry.isSymbolicLink()) fail(`asset ${relativePath} is a symlink.`)
      if (entry.isDirectory()) {
        visit(entryPath)
      } else if (entry.isFile()) {
        files.push({ path: relativePath, absolutePath: entryPath })
      } else {
        fail(`asset ${relativePath} is not an ordinary file.`)
      }
    }
  }
  visit(root)
  return files
}

function expectedPublication(options) {
  const publicKeyPem = fs.readFileSync(options.publicKeyFile, "utf8")
  const manifest = verifyOuterRelease({
    assetRoot: options.assetRoot,
    releaseRoot: options.releaseRoot,
    publicKeyPem,
  })
  const assets = ordinaryFiles(options.assetRoot)
    .map((file) => ({
      name: path.basename(file.path),
      path: file.absolutePath,
      sha256: sha256(fs.readFileSync(file.absolutePath)),
    }))
    .sort((left, right) => left.name.localeCompare(right.name))
  return {
    repository: options.repository,
    releaseTarget: options.target,
    version: manifest.release.version,
    tag: manifest.release.tag,
    sourceCommit: manifest.release.sourceCommit,
    channel: options.channel,
    assets,
  }
}

function releaseNamed(repository, tag) {
  const published = commandResult("gh", [
    "api",
    `repos/${repository}/releases/tags/${tag}`,
  ])
  if (!missingRemote(published, "GitHub release")) {
    return JSON.parse(published.stdout)
  }
  const matches = JSON.parse(
    run("gh", [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repository}/releases?per_page=100`,
    ]),
  )
    .flat()
    .filter((entry) => entry.tag_name === tag)
  if (matches.length > 1) {
    fail(`${repository} has ${matches.length} releases named ${tag}.`)
  }
  return matches[0] ?? null
}

function githubRelease(repository, tag) {
  const release = releaseNamed(repository, tag)
  if (release === null) return null
  return {
    id: release.id,
    isDraft: release.draft,
    tagName: release.tag_name,
    targetCommitish: release.target_commitish,
    body: release.body ?? "",
    assets: release.assets,
  }
}

function remoteAssets(repository, release) {
  const result = {}
  for (const asset of release.assets ?? []) {
    if (typeof asset.name !== "string" || !asset.name || result[asset.name]) {
      fail("draft contains a missing or duplicate asset identity.")
    }
    if (
      typeof asset.digest === "string" &&
      /^sha256:[a-f0-9]{64}$/u.test(asset.digest)
    ) {
      result[asset.name] = asset.digest
      continue
    }
    const bytes = run(
      "gh",
      [
        "api",
        "-H",
        "Accept: application/octet-stream",
        `repos/${repository}/releases/assets/${asset.id}`,
      ],
      { binary: true },
    )
    result[asset.name] = sha256(bytes)
  }
  return result
}

function remoteTagCommit(tag) {
  const result = commandResult("git", [
    "ls-remote",
    "origin",
    `refs/tags/${tag}`,
    `refs/tags/${tag}^{}`,
  ])
  if (result.status !== 0) {
    fail(`source tag lookup failed: ${result.stderr.trim()}`)
  }
  const lines = result.stdout.trim().split("\n").filter(Boolean)
  if (lines.length === 0) return null
  const peeled = lines.find((line) => line.endsWith("^{}")) ?? lines[0]
  const commit = peeled.split(/\s+/u)[0]
  if (!/^[a-f0-9]{40}$/u.test(commit)) fail("source tag is malformed.")
  return commit
}

function actualPublication(expected) {
  const draft = githubRelease(expected.repository, expected.tag)
  return {
    draft,
    assets: draft ? remoteAssets(expected.repository, draft) : {},
    tagCommit: remoteTagCommit(expected.tag),
  }
}

const UPLOAD_ATTEMPTS = 6

function pauseSeconds(seconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000)
}

function uploadAsset(expected, assetPath) {
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
    const result = commandResult("gh", [
      "release",
      "upload",
      expected.tag,
      assetPath,
      "--repo",
      expected.repository,
      "--clobber",
    ])
    if (result.status === 0) return
    const reason = String(result.stderr).trim()
    if (attempt === UPLOAD_ATTEMPTS) {
      fail(
        `${assetPath} could not be uploaded in ${UPLOAD_ATTEMPTS} attempts: ${reason}`,
      )
    }
    const wait = 10 * 2 ** (attempt - 1)
    process.stderr.write(
      `Uploading ${assetPath} failed (attempt ${attempt} of ${UPLOAD_ATTEMPTS}), trying again in ${wait} s: ${reason}\n`,
    )
    pauseSeconds(wait)
  }
}

function executePublicationAction(action, expected) {
  switch (action.type) {
    case "uploadAsset":
      uploadAsset(expected, action.asset.path)
      return
    default:
      fail(`unknown publication action ${String(action.type)}.`)
  }
}

function localTagCommit(tag) {
  const result = commandResult("git", [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/tags/${tag}^{commit}`,
  ])
  return result.status === 0 ? result.stdout.trim() : null
}

function publishSourceTag(expected) {
  const remote = remoteTagCommit(expected.tag)
  if (remote === expected.sourceCommit) return
  if (remote !== null) fail("source tag points at a different commit.")
  const local = localTagCommit(expected.tag)
  if (local === null) {
    run("git", ["cat-file", "-e", `${expected.sourceCommit}^{commit}`])
    run("git", ["tag", expected.tag, expected.sourceCommit])
  } else if (local !== expected.sourceCommit) {
    fail(`local tag ${expected.tag} points at a different commit.`)
  }
  run("git", ["push", "origin", `refs/tags/${expected.tag}`])
  if (remoteTagCommit(expected.tag) !== expected.sourceCommit) {
    fail("the pushed source tag does not name the selected source.")
  }
}

export function publishOuterRelease(argv) {
  const options = parseOuterPublicationArguments(argv)
  const expected = expectedPublication(options)
  const initial = actualPublication(expected)
  if (initial.draft?.isDraft === false) {
    assertPublishedReleaseComplete({ expected, actual: initial })
    publishSourceTag(expected)
    return { expected, actions: [] }
  }
  const actions = planOuterReleasePublication({
    expected,
    actual: initial,
  }).toSorted(
    (left, right) =>
      fs.statSync(left.asset.path).size - fs.statSync(right.asset.path).size,
  )
  const failed = []
  for (const [index, action] of actions.entries()) {
    process.stderr.write(
      `Uploading ${index + 1} of ${actions.length}: ${action.asset.name}\n`,
    )
    try {
      executePublicationAction(action, expected)
    } catch (error) {
      failed.push(action.asset.name)
      process.stderr.write(
        `${action.asset.name} did not upload; going on with the rest: ${error instanceof Error ? error.message : String(error)}\n`,
      )
    }
  }
  if (failed.length > 0) {
    fail(
      `${failed.length} of ${actions.length} files did not upload (${failed.join(", ")}); the draft keeps every file that went up, so run the same command again to upload the rest.`,
    )
  }

  const completed = actualPublication(expected)
  assertOuterReleaseReadyToPublish({ expected, actual: completed })
  run("gh", [
    "release",
    "edit",
    expected.tag,
    "--repo",
    expected.repository,
    "--draft=false",
    ...(expected.channel === "beta" ? ["--prerelease"] : ["--latest"]),
  ])
  assertPublishedReleaseComplete({
    expected,
    actual: actualPublication(expected),
  })
  publishSourceTag(expected)
  return { expected, actions }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  publishOuterRelease(process.argv.slice(2))
}
