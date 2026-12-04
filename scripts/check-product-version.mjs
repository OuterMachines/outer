#!/usr/bin/env bun

import {
  collectVersionMismatches,
  getProductVersion,
} from "./product-version-lib.mjs"

const version = getProductVersion()
const mismatches = collectVersionMismatches(version)

if (mismatches.length > 0) {
  console.error(`Product version drift detected against ${version}:`)
  for (const mismatch of mismatches) {
    console.error(
      `- ${String(mismatch.relativePath)}: expected ${mismatch.expected}, found ${mismatch.actual}`,
    )
  }
  process.exit(1)
}

console.log(`Product version check passed for ${version}.`)
