#!/usr/bin/env bun

import { execFileSync, spawnSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  copyDirectoryTreePreservingModes,
  verifyGatewayExecutableReleaseTarget,
} from "./lib/gateway-executable-release.mjs"
import { copyLegalFiles } from "./lib/legal-files.mjs"
import {
  THIRD_PARTY_NOTICES_FILE_NAME,
  writeThirdPartyNotices,
} from "./lib/third-party-notices.mjs"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const ARCHIVE_WITHOUT_MAC_METADATA =
  process.platform === "darwin"
    ? ["--no-xattrs", "--no-mac-metadata"]
    : ["--no-xattrs"]
const repoRoot = path.resolve(scriptDir, "..")
const rootPackageJson = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
)
const nativeGatewayCliScript = path.join(
  repoRoot,
  "scripts",
  "native-gateway-cli.mjs",
)
const bunBinaryEntitlementsPath = path.join(
  repoRoot,
  "scripts",
  "lib",
  "bun-binary-entitlements.plist",
)

function parseArgs(argv) {
  const environmentReleaseRoot =
    process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT?.trim() ?? ""
  const parsed = {
    arch: process.arch,
    darwinSignIdentity: "",
    darwinSignTimestamp: false,
    keepWorkDir: false,
    outputDir: path.join(repoRoot, "dist", "native-gateway"),
    platform: process.platform,
    releaseRoot: environmentReleaseRoot
      ? path.resolve(environmentReleaseRoot)
      : "",
    workDir: "",
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--output-dir") {
      parsed.outputDir = path.resolve(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--output-dir=")) {
      parsed.outputDir = path.resolve(arg.slice("--output-dir=".length))
      continue
    }
    if (arg === "--work-dir") {
      parsed.workDir = path.resolve(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg === "--release-root") {
      const value = argv[index + 1]?.trim()
      if (!value || value.startsWith("--")) {
        throw new Error("--release-root requires a non-empty path.")
      }
      const releaseRoot = path.resolve(value)
      if (parsed.releaseRoot && parsed.releaseRoot !== releaseRoot) {
        throw new Error(
          "--release-root conflicts with OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT.",
        )
      }
      parsed.releaseRoot = releaseRoot
      index += 1
      continue
    }
    if (arg?.startsWith("--release-root=")) {
      const value = arg.slice("--release-root=".length).trim()
      if (!value) {
        throw new Error("--release-root requires a non-empty path.")
      }
      const releaseRoot = path.resolve(value)
      if (parsed.releaseRoot && parsed.releaseRoot !== releaseRoot) {
        throw new Error(
          "--release-root conflicts with OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT.",
        )
      }
      parsed.releaseRoot = releaseRoot
      continue
    }
    if (arg?.startsWith("--work-dir=")) {
      parsed.workDir = path.resolve(arg.slice("--work-dir=".length))
      continue
    }
    if (arg === "--platform") {
      parsed.platform = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--platform=")) {
      parsed.platform = arg.slice("--platform=".length)
      continue
    }
    if (arg === "--arch") {
      parsed.arch = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--arch=")) {
      parsed.arch = arg.slice("--arch=".length)
      continue
    }
    if (arg === "--keep-work-dir") {
      parsed.keepWorkDir = true
      continue
    }
    if (arg === "--darwin-sign-identity") {
      parsed.darwinSignIdentity = argv[index + 1]?.trim() ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--darwin-sign-identity=")) {
      parsed.darwinSignIdentity = arg
        .slice("--darwin-sign-identity=".length)
        .trim()
      continue
    }
    if (arg === "--darwin-sign-timestamp") {
      parsed.darwinSignTimestamp = true
      continue
    }
    throw new Error(`Unexpected argument: ${arg}`)
  }

  if (!parsed.outputDir) throw new Error("--output-dir must not be empty")
  if (!parsed.releaseRoot) {
    throw new Error(
      "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT or --release-root is required; native packaging never rebuilds or falls back to a source checkout.",
    )
  }
  if (!parsed.platform) throw new Error("--platform must not be empty")
  if (!parsed.arch) throw new Error("--arch must not be empty")
  if (parsed.darwinSignTimestamp && !parsed.darwinSignIdentity) {
    throw new Error("--darwin-sign-timestamp requires --darwin-sign-identity.")
  }
  if (archiveRunner(parsed.platform, parsed.arch) === undefined) {
    throw new Error(
      `Native gateway archive compilation must run on its target host, or on an Apple Silicon Mac with Rosetta for darwin/x64 or Docker for linux; requested ${parsed.platform}/${parsed.arch}, running ${process.platform}/${process.arch}.`,
    )
  }
  return parsed
}

const LINUX_VERIFY_IMAGE =
  "ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852"
const DOCKER_PLATFORMS = { arm64: "linux/arm64", x64: "linux/amd64" }

function archiveRunner(platform, arch) {
  if (platform === process.platform && arch === process.arch) {
    return { kind: "host" }
  }
  if (
    platform === "darwin" &&
    arch === "x64" &&
    process.platform === "darwin" &&
    process.arch === "arm64"
  ) {
    return { kind: "rosetta" }
  }
  if (platform === "linux" && Object.hasOwn(DOCKER_PLATFORMS, arch)) {
    return { kind: "docker", dockerPlatform: DOCKER_PLATFORMS[arch] }
  }
  return undefined
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "artifact_builder",
        managedPlatform: process.env,
      }),
    ),
    encoding: "utf8",
    stdio: options.stdio ?? "pipe",
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n")
    throw new Error(
      `${command} ${args.join(" ")} failed with exit ${result.status}${
        detail ? `\n${detail}` : ""
      }`,
    )
  }
  return result
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256")
  hash.update(fs.readFileSync(filePath))
  return hash.digest("hex")
}

function assertPathExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} missing at ${filePath}`)
  }
}

function listFiles(root) {
  const files = []
  const queue = [root]
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current) continue
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolutePath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        queue.push(absolutePath)
        continue
      }
      files.push(absolutePath)
    }
  }
  return files
}

function assertNoForbiddenHostedArtifacts(nativeRoot) {
  const forbidden = []
  for (const filePath of listFiles(nativeRoot)) {
    const relativePath = path.relative(nativeRoot, filePath).replace(/\\/g, "/")
    const basename = path.basename(relativePath)
    const lower = relativePath.toLowerCase()
    if (
      basename === "docker-compose.yml" ||
      basename === "Dockerfile" ||
      basename.endsWith(".dockerignore") ||
      basename === "Caddyfile" ||
      basename === "gateway.env.template" ||
      basename === "gateway.self-host.env.template" ||
      lower.includes("tailscale")
    ) {
      forbidden.push(relativePath)
    }
  }
  if (forbidden.length > 0) {
    throw new Error(
      `Native gateway archive contains hosted/Docker-only artifact(s): ${forbidden.join(
        ", ",
      )}`,
    )
  }
}

function pruneEmptyParents(filePath, stopRoot) {
  let current = path.dirname(filePath)
  while (current.startsWith(stopRoot) && current !== stopRoot) {
    if (fs.readdirSync(current).length > 0) return
    fs.rmdirSync(current)
    current = path.dirname(current)
  }
}

function pruneForbiddenHostedArtifacts(nativeRoot) {
  for (const filePath of listFiles(nativeRoot)) {
    if (!fs.existsSync(filePath)) continue
    const relativePath = path.relative(nativeRoot, filePath).replace(/\\/g, "/")
    const parts = relativePath.split("/")
    const basename = path.basename(relativePath)
    const lower = relativePath.toLowerCase()
    const devcontainerIndex = parts.indexOf(".devcontainer")
    if (devcontainerIndex >= 0) {
      const devcontainerPath = path.join(
        nativeRoot,
        ...parts.slice(0, devcontainerIndex + 1),
      )
      fs.rmSync(devcontainerPath, { force: true, recursive: true })
      pruneEmptyParents(devcontainerPath, nativeRoot)
      continue
    }
    if (
      basename === "docker-compose.yml" ||
      basename === "Dockerfile" ||
      basename.endsWith(".dockerignore") ||
      basename === "Caddyfile" ||
      basename === "gateway.env.template" ||
      basename === "gateway.self-host.env.template" ||
      lower.includes("tailscale")
    ) {
      fs.rmSync(filePath, { force: true })
      pruneEmptyParents(filePath, nativeRoot)
    }
  }
}

function compileOuterSupervisor(input) {
  const binDir = path.join(input.nativeRoot, "bin")
  fs.mkdirSync(binDir, { recursive: true })
  const crossTarget =
    input.platform !== process.platform || input.arch !== process.arch
  const supervisorPath = path.join(binDir, "outer")
  run(
    "bun",
    [
      "build",
      "--compile",
      ...(crossTarget
        ? [`--target=${executableTarget(input.platform, input.arch)}`]
        : []),
      nativeGatewayCliScript,
      "--outfile",
      supervisorPath,
    ],
    { stdio: "inherit" },
  )
  if (input.platform === "darwin" && input.darwinSignIdentity) {
    assertPathExists(bunBinaryEntitlementsPath, "Bun binary entitlements")
    run(
      "/usr/bin/codesign",
      [
        "--force",
        "--sign",
        input.darwinSignIdentity,
        "--options",
        "runtime",
        "--identifier",
        "outer.native-supervisor",
        "--entitlements",
        bunBinaryEntitlementsPath,
        input.darwinSignTimestamp ? "--timestamp" : "--timestamp=none",
        supervisorPath,
      ],
      { stdio: "inherit" },
    )
    run("/usr/bin/codesign", ["--verify", "--strict", supervisorPath], {
      stdio: "inherit",
    })
  }
}

function executableTarget(platform, arch) {
  const platformName = platform === "win32" ? "windows" : platform
  return `bun-${platformName}-${arch}`
}

function createNativeLayout(input) {
  const target = executableTarget(input.platform, input.arch)
  const verifiedTarget = verifyGatewayExecutableReleaseTarget({
    releaseRoot: input.releaseRoot,
    target,
  })
  const compiledTargetRoot = verifiedTarget.targetRoot
  assertPathExists(
    path.join(compiledTargetRoot, "bin", "outer"),
    "compiled Gateway executable",
  )
  assertPathExists(
    path.join(compiledTargetRoot, "manifest", "release.json"),
    "compiled Gateway release manifest",
  )

  fs.rmSync(input.nativeRoot, { force: true, recursive: true })
  fs.mkdirSync(input.nativeRoot, { recursive: true })
  copyLegalFiles({ sourceRoot: repoRoot, targetRoot: input.nativeRoot })
  writeThirdPartyNotices({ repoRoot, targetRoot: input.nativeRoot })
  copyDirectoryTreePreservingModes(compiledTargetRoot, input.nativeRoot)
  pruneForbiddenHostedArtifacts(input.nativeRoot)
  fs.renameSync(
    path.join(input.nativeRoot, "bin", "outer"),
    path.join(input.nativeRoot, "bin", "gateway"),
  )
  compileOuterSupervisor({
    nativeRoot: input.nativeRoot,
    platform: input.platform,
    arch: input.arch,
    darwinSignIdentity: input.darwinSignIdentity,
    darwinSignTimestamp: input.darwinSignTimestamp,
  })
  const releaseManifestPath = path.join(
    input.nativeRoot,
    "manifest",
    "release.json",
  )
  const releaseManifest = verifiedTarget.manifest
  const releaseIdentity = releaseManifest.releaseIdentity
  const executableSha256 = `sha256:${sha256File(
    path.join(input.nativeRoot, "bin", "gateway"),
  )}`
  if (verifiedTarget.executableSha256 !== executableSha256) {
    throw new Error(
      `Compiled Gateway digest mismatch: verified ${verifiedTarget.executableSha256}, copied ${executableSha256}.`,
    )
  }
  const releaseManifestSha256 = `sha256:${sha256File(releaseManifestPath)}`
  if (verifiedTarget.manifestSha256 !== releaseManifestSha256) {
    throw new Error(
      `Compiled Gateway release manifest digest mismatch: verified ${verifiedTarget.manifestSha256}, copied ${releaseManifestSha256}.`,
    )
  }
  const manifest = {
    schemaVersion: 3,
    artifact: "outer-native-gateway",
    version: rootPackageJson.version,
    platform: input.platform,
    arch: input.arch,
    buildId: input.buildId,
    createdAt: input.createdAt,
    command: "bin/outer",
    supervisor: {
      executable: "bin/outer",
      executableSha256: `sha256:${sha256File(
        path.join(input.nativeRoot, "bin", "outer"),
      )}`,
    },
    gateway: {
      executable: "bin/gateway",
      executableSha256,
      releaseManifest: "manifest/release.json",
      releaseManifestSha256,
      target: verifiedTarget.catalogTarget.target,
      releaseCatalogSha256: verifiedTarget.catalogSha256,
      releaseVersion: releaseIdentity.releaseVersion,
      sourceRevision: releaseIdentity.sourceRevision,
      gatewayContractVersion: releaseIdentity.gatewayContractVersion,
      webShellSha256: releaseIdentity.webShellSha256,
      marketplaceCatalogSha256: releaseIdentity.marketplaceCatalogSha256,
      marketplaceRosterSha256: releaseIdentity.marketplaceRosterSha256,
    },
    defaultRuntime: {
      contract: "self-host",
      runtimeRoot: "~/.outer/runtime",
      sharedDataDir: "~/.outer/runtime/data",
      sqlitePath: "~/.outer/runtime/gateway.sqlite",
    },
  }

  fs.writeFileSync(
    path.join(input.nativeRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  fs.writeFileSync(
    path.join(input.nativeRoot, "VERSION"),
    `Outer Gateway ${manifest.version} (${manifest.platform}/${manifest.arch})\n`,
  )
  assertPathExists(path.join(input.nativeRoot, "bin", "outer"), "outer CLI")
  assertPathExists(
    path.join(input.nativeRoot, "bin", "gateway"),
    "compiled Gateway executable",
  )
  const binRoster = fs
    .readdirSync(path.join(input.nativeRoot, "bin"))
    .sort((left, right) => left.localeCompare(right))
  if (JSON.stringify(binRoster) !== JSON.stringify(["gateway", "outer"])) {
    throw new Error(
      `Native archive has an unexpected executable roster: ${binRoster.join(", ")}.`,
    )
  }
  for (const retiredRoot of ["node", "backend", "cli"]) {
    if (fs.existsSync(path.join(input.nativeRoot, retiredRoot))) {
      throw new Error(`Native archive contains retired ${retiredRoot} root.`)
    }
  }
  assertNoForbiddenHostedArtifacts(input.nativeRoot)
  return manifest
}

function createArchive(input) {
  fs.mkdirSync(input.outputDir, { recursive: true })
  fs.rmSync(input.archivePath, { force: true })
  execFileSync(
    "tar",
    [
      ...ARCHIVE_WITHOUT_MAC_METADATA,
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "-czf",
      input.archivePath,
      "-C",
      input.workDir,
      input.rootName,
    ],
    {
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
      ),
      cwd: repoRoot,
      stdio: "inherit",
    },
  )
}

function verifyArchive(input) {
  const verifyRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "outer-native-gateway-verify-"),
  )
  try {
    execFileSync("tar", ["-xzf", input.archivePath, "-C", verifyRoot], {
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
      ),
      cwd: repoRoot,
      stdio: "inherit",
    })
    const wrapperPath = path.join(verifyRoot, input.rootName, "bin", "outer")
    assertPathExists(wrapperPath, "unpacked outer wrapper")
    for (const fileName of [
      "LICENSE",
      "NOTICE",
      THIRD_PARTY_NOTICES_FILE_NAME,
    ]) {
      assertPathExists(
        path.join(verifyRoot, input.rootName, fileName),
        `unpacked ${fileName}`,
      )
    }
    const runner = archiveRunner(input.platform, input.arch)
    const [command, ...args] =
      runner.kind === "rosetta"
        ? ["arch", "-x86_64", wrapperPath, "--version"]
        : runner.kind === "docker"
          ? [
              "docker",
              "run",
              "--rm",
              "--platform",
              runner.dockerPlatform,
              "--volume",
              `${verifyRoot}:/verify:ro`,
              LINUX_VERIFY_IMAGE,
              `/verify/${input.rootName}/bin/outer`,
              "--version",
            ]
          : [wrapperPath, "--version"]
    const output = execFileSync(command, args, {
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
      ),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
    if (!output.includes(rootPackageJson.version)) {
      throw new Error(
        `bin/outer --version did not report ${rootPackageJson.version}: ${output}`,
      )
    }
  } finally {
    fs.rmSync(verifyRoot, { force: true, recursive: true })
  }
}

const options = parseArgs(process.argv.slice(2))
const buildId =
  process.env.OUTER_NATIVE_GATEWAY_BUILD_ID?.trim() || crypto.randomUUID()
const createdAt = new Date().toISOString()
const rootName = `gateway-${rootPackageJson.version}-${options.platform}-${options.arch}`
const workDir =
  options.workDir ||
  fs.mkdtempSync(path.join(os.tmpdir(), "outer-native-gateway-build-"))
const nativeRoot = path.join(workDir, rootName)
const archiveName = `outer-native-${options.platform}-${options.arch}.tar.gz`
const archivePath = path.join(options.outputDir, archiveName)

try {
  const packageManifest = createNativeLayout({
    arch: options.arch,
    buildId,
    createdAt,
    darwinSignIdentity: options.darwinSignIdentity,
    darwinSignTimestamp: options.darwinSignTimestamp,
    nativeRoot,
    platform: options.platform,
    releaseRoot: options.releaseRoot,
    workDir,
  })
  createArchive({
    archivePath,
    outputDir: options.outputDir,
    rootName,
    workDir,
  })
  verifyArchive({
    archivePath,
    rootName,
    platform: options.platform,
    arch: options.arch,
  })

  const archiveSha256 = sha256File(archivePath)
  const releaseManifest = {
    ...packageManifest,
    archive: {
      name: archiveName,
      bytes: fs.statSync(archivePath).size,
      sha256: archiveSha256,
    },
  }
  const releaseManifestPath = `${archivePath}.manifest.json`
  fs.writeFileSync(
    releaseManifestPath,
    `${JSON.stringify(releaseManifest, null, 2)}\n`,
  )
  fs.writeFileSync(
    `${archivePath}.sha256`,
    `${archiveSha256}  ${archiveName}\n`,
  )

  console.log(`Created ${archivePath}`)
  console.log(`Created ${releaseManifestPath}`)
} finally {
  if (options.keepWorkDir) {
    console.log(`Kept native archive work directory at ${workDir}`)
  } else if (!options.workDir) {
    fs.rmSync(workDir, { force: true, recursive: true })
  }
}
