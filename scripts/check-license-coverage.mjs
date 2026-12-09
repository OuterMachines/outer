#!/usr/bin/env bun

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { LEGAL_FILE_NAMES } from "./lib/legal-files.mjs"

const EXPECTED_LICENSE = "Apache-2.0"
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, "..")

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, relativePath), "utf8"))
}

function workspacePackageJsonPaths() {
  const rootPackage = readJson("package.json")
  const patterns = rootPackage.workspaces?.packages
  if (!Array.isArray(patterns)) {
    throw new Error("Root package.json must declare workspaces.packages.")
  }

  const packageJsonPaths = ["package.json"]
  for (const pattern of patterns) {
    if (typeof pattern !== "string" || !pattern.endsWith("/*")) {
      throw new Error(`Unsupported workspace package pattern: ${pattern}`)
    }

    const basePath = pattern.slice(0, -2)
    const absoluteBasePath = path.join(repoRoot, basePath)
    if (!fs.existsSync(absoluteBasePath)) continue

    for (const entry of fs.readdirSync(absoluteBasePath, {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) continue
      const relativePackageJsonPath = path.join(
        basePath,
        entry.name,
        "package.json",
      )
      if (fs.existsSync(path.join(repoRoot, relativePackageJsonPath))) {
        packageJsonPaths.push(relativePackageJsonPath)
      }
    }
  }

  return packageJsonPaths.sort((left, right) => left.localeCompare(right))
}

function checkLicenseCoverage() {
  const packageJsonPaths = workspacePackageJsonPaths()
  const errors = []

  for (const fileName of LEGAL_FILE_NAMES) {
    const filePath = path.join(repoRoot, fileName)
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
      errors.push(`${fileName}: missing or empty at the repository root`)
    }
  }

  for (const packageJsonPath of packageJsonPaths) {
    const packageJson = readJson(packageJsonPath)
    if (packageJson.license !== EXPECTED_LICENSE) {
      errors.push(
        `${packageJsonPath}: expected license ${EXPECTED_LICENSE}, received ${packageJson.license ?? "<missing>"}`,
      )
    }

    if (Array.isArray(packageJson.files)) {
      for (const requiredFile of LEGAL_FILE_NAMES) {
        if (!packageJson.files.includes(requiredFile)) {
          errors.push(`${packageJsonPath}: files must include ${requiredFile}`)
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`License coverage failed:\n${errors.join("\n")}`)
  }

  console.log(
    `Verified root legal files and ${EXPECTED_LICENSE} metadata for ${packageJsonPaths.length} package manifests.`,
  )
}

try {
  checkLicenseCoverage()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
