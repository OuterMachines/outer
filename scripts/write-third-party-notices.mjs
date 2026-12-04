#!/usr/bin/env bun

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import {
  SHIPPED_WORKSPACES,
  thirdPartyNoticesText,
} from "./lib/third-party-notices.mjs"

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const args = process.argv.slice(2)
const valuesOf = (flag) =>
  args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []))
const [out] = valuesOf("--out")

if (typeof out !== "string" || out.length === 0) {
  console.error(
    "Usage: write-third-party-notices.mjs --out <file> [--also-workspace <path>]...",
  )
  process.exit(1)
}

const targetPath = path.resolve(out)
fs.mkdirSync(path.dirname(targetPath), { recursive: true })
fs.writeFileSync(
  targetPath,
  thirdPartyNoticesText({
    repoRoot,
    workspaces: [...SHIPPED_WORKSPACES, ...valuesOf("--also-workspace")],
  }),
)
console.log(`Wrote ${path.relative(process.cwd(), targetPath)}.`)
