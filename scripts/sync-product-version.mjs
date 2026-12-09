#!/usr/bin/env bun

import {
  getProductVersion,
  syncManifestVersions,
} from "./product-version-lib.mjs"

const version = getProductVersion()
const updatedCount = syncManifestVersions(version)

console.log(
  `Synced ${updatedCount} product manifest${
    updatedCount === 1 ? "" : "s"
  } to ${version}.`,
)
