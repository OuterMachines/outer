#!/usr/bin/env bun

import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  getProductVersion,
  setRootProductVersion,
} from "./product-version-lib.mjs"

const requestedVersion = process.argv[2]?.trim()

if (!requestedVersion) {
  console.error("Usage: bun scripts/set-product-version.mjs <semver>")
  process.exit(1)
}

setRootProductVersion(requestedVersion)
console.log(`Set root product version to ${getProductVersion()}.`)

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

execFileSync("bun", ["run", "version:sync"], {
  env: Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }),
  ),
  cwd: repoRoot,
  stdio: "inherit",
})

execFileSync("bun", ["run", "version:check"], {
  env: Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }),
  ),
  cwd: repoRoot,
  stdio: "inherit",
})
