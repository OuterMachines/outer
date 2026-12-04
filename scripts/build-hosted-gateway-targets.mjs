#!/usr/bin/env bun

import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { stageGatewayExecutableReleaseTarget } from "#outer-gateway-executable-release"

const HOSTED_ARCHITECTURES = new Map([
  ["bun-linux-arm64", "arm64"],
  ["bun-linux-x64", "x64"],
])

function option(argv, name) {
  const index = argv.indexOf(name)
  const value = index === -1 ? undefined : argv[index + 1]?.trim()
  if (!value || value.startsWith("--"))
    throw new Error(`${name} requires a value.`)
  return path.resolve(value)
}

const argv = process.argv.slice(2)
const releaseRoot = option(argv, "--release-root")
const outputDir = option(argv, "--output-dir")
const catalog = JSON.parse(
  fs.readFileSync(
    path.join(releaseRoot, "manifest", "release-catalog.json"),
    "utf8",
  ),
)
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "outer-hosted-gateway-"))
const environment = Effect.runSync(
  makeHostProcessEnvironment({
    purpose: "artifact_builder",
    managedPlatform: process.env,
  }),
)

try {
  fs.mkdirSync(outputDir, { recursive: true })
  for (const { target } of catalog.targets) {
    const arch = HOSTED_ARCHITECTURES.get(target)
    if (!arch)
      throw new Error(
        `${releaseRoot} holds ${target}, which is not a hosted Linux Gateway target.`,
      )
    const staged = stageGatewayExecutableReleaseTarget({
      releaseRoot,
      target,
      outputRoot: path.join(workDir, target),
      hostKind: "hosted",
      platform: "linux",
      arch,
    })
    const archive = path.join(
      outputDir,
      `outer-hosted-gateway-${catalog.releaseVersion}-${target}.tar.gz`,
    )
    execFileSync(
      "tar",
      [
        "--format=ustar",
        "--owner=0",
        "--group=0",
        "--numeric-owner",
        "-czf",
        archive,
        "-C",
        staged.gatewayRoot,
        ".",
      ],
      { env: environment, stdio: "inherit" },
    )
    console.log(`Created ${archive}`)
  }
} finally {
  fs.rmSync(workDir, { recursive: true, force: true })
}
