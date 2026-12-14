/// <reference path="./wasm.d.ts" />
import { isAbsolute } from "node:path"
import { fileURLToPath } from "node:url"
import cryoWasmFile from "#cryo-wasm" with { type: "file" }

import legacyWasmFile from "#cryo-wasm-legacy" with { type: "file" }

const assetPath = (file: string) =>
  isAbsolute(file) || file.startsWith("/$bunfs/")
    ? file
    : fileURLToPath(new URL(file, import.meta.url))

export const CRYO_WASM_FILE = assetPath(cryoWasmFile)
export const LEGACY_WASM_FILE = assetPath(legacyWasmFile)
export const LEGACY_WASM_SHA256 =
  "30d5cb35dcfa8ff006957177fb6da49f33c2ef9b15634195b29b11f71f00dc9c"
