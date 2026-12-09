#!/usr/bin/env bun

import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { verifyGatewayExecutableReleaseTarget } from "./lib/gateway-executable-release.mjs"
import { copyLegalFiles } from "./lib/legal-files.mjs"

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const ARCHIVE_WITHOUT_MAC_METADATA =
  process.platform === "darwin"
    ? ["--no-xattrs", "--no-mac-metadata"]
    : ["--no-xattrs"]
const PLACE_TARGETS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
])

const builderEnvironment = () =>
  Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }),
  )

function optionValue(argv, index, name) {
  const value = argv[index + 1]?.trim()
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value.`)
  }
  return value
}

function parseArgs(argv) {
  const environmentRoot =
    process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT?.trim() ?? ""
  const parsed = {
    platform: "",
    arch: "",
    outputDir: "",
    releaseRoot: environmentRoot ? path.resolve(environmentRoot) : "",
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--platform") {
      parsed.platform = optionValue(argv, index, arg)
      index += 1
    } else if (arg === "--arch") {
      parsed.arch = optionValue(argv, index, arg)
      index += 1
    } else if (arg === "--output-dir") {
      parsed.outputDir = path.resolve(optionValue(argv, index, arg))
      index += 1
    } else if (arg === "--release-root") {
      parsed.releaseRoot = path.resolve(optionValue(argv, index, arg))
      index += 1
    } else {
      throw new Error(`Unexpected argument: ${arg}`)
    }
  }
  if (!parsed.releaseRoot)
    throw new Error(
      "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT or --release-root names the compiled Gateway release the place package is made from.",
    )
  if (!parsed.outputDir) throw new Error("--output-dir is required.")
  if (!PLACE_TARGETS.has(`${parsed.platform}-${parsed.arch}`))
    throw new Error(
      `A place package is made for ${[...PLACE_TARGETS].join(", ")}; ${parsed.platform}-${parsed.arch} is none of them.`,
    )
  return parsed
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256")
  const descriptor = fs.openSync(filePath, "r")
  try {
    const buffer = Buffer.allocUnsafe(8 * 1024 * 1024)
    for (;;) {
      const read = fs.readSync(descriptor, buffer, 0, buffer.length, null)
      if (read === 0) break
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    fs.closeSync(descriptor)
  }
  return `sha256:${hash.digest("hex")}`
}

function copyExecutable(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(source, target)
  fs.chmodSync(target, 0o555)
}

function createPlaceLayout(input) {
  const verified = verifyGatewayExecutableReleaseTarget({
    releaseRoot: input.releaseRoot,
    target: `bun-${input.platform}-${input.arch}`,
  })
  const identity = verified.manifest.releaseIdentity
  const runtimeDigest = identity.sha256
  if (verified.executableSha256 !== runtimeDigest)
    throw new Error(
      `The ${input.platform}-${input.arch} runtime's bytes are not the ones its release names.`,
    )
  const execServerSource = path.join(
    verified.targetRoot,
    verified.manifest.execServer.relativePath,
  )
  if (sha256File(execServerSource) !== verified.manifest.execServer.sha256)
    throw new Error(
      `The ${input.platform}-${input.arch} exec server's bytes are not the ones its release names.`,
    )
  fs.rmSync(input.placeRoot, { force: true, recursive: true })
  fs.mkdirSync(input.placeRoot, { recursive: true })
  copyLegalFiles({ sourceRoot: repoRoot, targetRoot: input.placeRoot })
  const runtimeRelativePath = `runtime/${runtimeDigest.slice("sha256:".length)}`
  copyExecutable(
    execServerSource,
    path.join(input.placeRoot, "bin", "outer-exec-server"),
  )
  copyExecutable(
    verified.executablePath,
    path.join(input.placeRoot, runtimeRelativePath),
  )
  const manifest = {
    schemaVersion: 1,
    artifact: "outer-place",
    version: identity.releaseVersion,
    platform: input.platform,
    arch: input.arch,
    sourceRevision: identity.sourceRevision,
    execServer: {
      path: "bin/outer-exec-server",
      sha256: verified.manifest.execServer.sha256,
      bytes: verified.manifest.execServer.byteCount,
    },
    runtime: {
      path: runtimeRelativePath,
      sha256: runtimeDigest,
      bytes: verified.manifest.executableByteCount,
    },
  }
  fs.writeFileSync(
    path.join(input.placeRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  fs.writeFileSync(
    path.join(input.placeRoot, "VERSION"),
    `Outer place ${manifest.version} (${manifest.platform}/${manifest.arch})\n`,
  )
  return manifest
}

function verifyArchive(input) {
  const verifyRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "outer-place-verify-"),
  )
  try {
    execFileSync("tar", ["-xzf", input.archivePath, "-C", verifyRoot], {
      env: builderEnvironment(),
      stdio: "inherit",
    })
    const unpacked = path.join(verifyRoot, input.rootName)
    const roster = fs
      .readdirSync(unpacked)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    const expected = [
      "LICENSE",
      "NOTICE",
      "VERSION",
      "bin",
      "manifest.json",
      "runtime",
    ]
    if (JSON.stringify(roster) !== JSON.stringify(expected))
      throw new Error(`The place archive holds ${roster.join(", ")}.`)
    for (const file of [input.manifest.execServer, input.manifest.runtime]) {
      if (sha256File(path.join(unpacked, file.path)) !== file.sha256)
        throw new Error(
          `The place archive's ${file.path} changed while it was packed.`,
        )
    }
    if (input.platform === process.platform && input.arch === process.arch)
      execFileSync(
        path.join(unpacked, "bin", "outer-exec-server"),
        ["--help"],
        {
          env: builderEnvironment(),
          stdio: "ignore",
        },
      )
  } finally {
    fs.rmSync(verifyRoot, { force: true, recursive: true })
  }
}

const options = parseArgs(process.argv.slice(2))
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "outer-place-build-"))
try {
  const archiveName = `outer-place-${options.platform}-${options.arch}.tar.gz`
  const archivePath = path.join(options.outputDir, archiveName)
  const probe = verifyGatewayExecutableReleaseTarget({
    releaseRoot: options.releaseRoot,
    target: `bun-${options.platform}-${options.arch}`,
  })
  const rootName = `place-${probe.manifest.releaseIdentity.releaseVersion}-${options.platform}-${options.arch}`
  const placeRoot = path.join(workDir, rootName)
  const manifest = createPlaceLayout({
    releaseRoot: options.releaseRoot,
    platform: options.platform,
    arch: options.arch,
    placeRoot,
  })
  fs.mkdirSync(options.outputDir, { recursive: true })
  fs.rmSync(archivePath, { force: true })
  execFileSync(
    "tar",
    [
      ...ARCHIVE_WITHOUT_MAC_METADATA,
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "-czf",
      archivePath,
      "-C",
      workDir,
      rootName,
    ],
    {
      env: builderEnvironment(),
      stdio: "inherit",
    },
  )
  verifyArchive({
    archivePath,
    rootName,
    manifest,
    platform: options.platform,
    arch: options.arch,
  })
  const archiveSha256 = sha256File(archivePath).slice("sha256:".length)
  fs.writeFileSync(
    `${archivePath}.manifest.json`,
    `${JSON.stringify(
      {
        ...manifest,
        archive: {
          name: archiveName,
          root: rootName,
          bytes: fs.statSync(archivePath).size,
          sha256: archiveSha256,
        },
      },
      null,
      2,
    )}\n`,
  )
  fs.writeFileSync(
    `${archivePath}.sha256`,
    `${archiveSha256}  ${archiveName}\n`,
  )
  console.log(`Created ${archivePath}`)
} finally {
  fs.rmSync(workDir, { force: true, recursive: true })
}
