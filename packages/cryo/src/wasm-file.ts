/// <reference path="./wasm.d.ts" />
import { isAbsolute } from "node:path"
import { fileURLToPath } from "node:url"
import cryoWasmFile from "#cryo-wasm" with { type: "file" }

export const CRYO_WASM_FILE: string =
  isAbsolute(cryoWasmFile) || cryoWasmFile.startsWith("/$bunfs/")
    ? cryoWasmFile
    : fileURLToPath(new URL(cryoWasmFile, import.meta.url))
