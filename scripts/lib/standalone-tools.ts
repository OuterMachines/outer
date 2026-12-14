import {
  CRYO_MIRROR_SOURCE,
  HOLO_MIRROR_SOURCE,
  TERMINALS_MIRROR_SOURCE,
  VISOR_MIRROR_SOURCE,
} from "#outer-public-mirror"
import {
  readCryoRepository,
  readHoloRepository,
  readTerminalsRepository,
  readVisorRepository,
} from "#outer-release-repository"
import { ALL_TOOL_TARGETS, type ToolPackaging } from "#outer-tool-packages"
import type { ToolPublishing } from "#outer-tool-publication"
import { VISOR_TARGETS, visorExtras } from "#outer-visor-packages"

const ENTITLEMENTS = "scripts/lib/bun-binary-entitlements.plist"

const SHARED_INPUTS = [
  "package.json",
  "scripts/lib/tool-packages.ts",
  "scripts/lib/tool-publication.ts",
  "scripts/lib/standalone-tools.ts",
  "scripts/lib/standalone-package.ts",
  "scripts/lib/public-mirror.ts",
  "scripts/lib/local-release-build.ts",
  "scripts/lib/release-repository.mjs",
  "scripts/lib/workspace-catalog.mjs",
  "scripts/lib/third-party/bun-LICENSE.md",
  "scripts/lib/third-party/Apache-2.0.txt",
  ENTITLEMENTS,
]

export const TERMINALS_PACKAGING: ToolPackaging = {
  command: "terminals",
  source: "packages/terminals",
  targets: ALL_TOOL_TARGETS,
  bunBuild: "baseline",
  entry: "src/cli.ts",
  launcher: "src/launcher.ts",
  glibc: true,
  runtimeDependencies: ["@effect/platform-bun", "effect", "ghostty-web"],
  releaseDefine: "TERMINALS_RELEASE_VERSION",
  shipped: ["src", "skills"],
  leftOut: [],
  imports: {
    "#terminals/*": "./src/*.ts",
    "#terminals-manifest": "./package.json",
  },
  nodeLibrary: undefined,
  exports: {
    "./library": {
      types: "./src/library.ts",
      bun: "./src/library.ts",
    },
    "./package.json": "./package.json",
  },
  entitlements: ENTITLEMENTS,
  extras: undefined,
}

export const TERMINALS_PUBLISHING: ToolPublishing = {
  packaging: TERMINALS_PACKAGING,
  script: "release:publish:terminals",
  signingKeyItem: "outermachines-terminals-signing-key",
  releaseHoldsTarballs: true,
  releaseInputs: [
    ...SHARED_INPUTS,
    "packages/terminals",
    "scripts/release-publish-terminals.ts",
  ],
  mirrorSource: TERMINALS_MIRROR_SOURCE,
  readRepository: readTerminalsRepository,
}

const HOLO_PACKAGING: ToolPackaging = {
  command: "holo",
  source: "packages/holo",
  targets: ALL_TOOL_TARGETS,
  bunBuild: "baseline",
  entry: "src/cli.ts",
  launcher: "src/launcher.ts",
  glibc: true,
  runtimeDependencies: ["@effect/platform-bun", "drizzle-orm", "effect"],
  releaseDefine: "HOLO_RELEASE_VERSION",
  shipped: ["src", "skills", "docs"],
  leftOut: [],
  imports: {
    "#holo/*": "./src/*.ts",
    "#holo-manifest": "./package.json",
    "#holo-store-sql": "./src/store/schema.sql",
  },
  nodeLibrary: undefined,
  exports: {
    "./library": {
      types: "./src/library.ts",
      bun: "./src/library.ts",
    },
    "./adapter": {
      types: "./src/adapter.ts",
      bun: "./src/adapter.ts",
    },
    "./package.json": "./package.json",
  },
  entitlements: ENTITLEMENTS,
  extras: undefined,
}

export const HOLO_PUBLISHING: ToolPublishing = {
  packaging: HOLO_PACKAGING,
  script: "release:publish:holo",
  signingKeyItem: "outermachines-holo-signing-key",
  releaseHoldsTarballs: false,
  releaseInputs: [
    ...SHARED_INPUTS,
    "packages/holo",
    "scripts/release-publish-holo.ts",
  ],
  mirrorSource: HOLO_MIRROR_SOURCE,
  readRepository: readHoloRepository,
}

export const FLAUXDE_PACKAGING: ToolPackaging = {
  command: "flauxde",
  source: "packages/flauxde",
  targets: ALL_TOOL_TARGETS,
  bunBuild: "modern",
  entry: "src/cli.ts",
  launcher: "src/launcher.ts",
  glibc: false,
  runtimeDependencies: ["effect"],
  releaseDefine: undefined,
  shipped: [],
  leftOut: [],
  imports: undefined,
  nodeLibrary: { entries: ["src/client.ts"], importAlias: "#flauxde" },
  exports: {
    ".": { types: "./dist/client.d.ts", default: "./dist/client.js" },
    "./package.json": "./package.json",
  },
  entitlements: ENTITLEMENTS,
  extras: undefined,
}

export const FLAUXDE_RELEASE_INPUTS = [
  ...SHARED_INPUTS,
  "packages/flauxde",
  "scripts/release-flauxde.ts",
]

const VISOR_PACKAGING: ToolPackaging = {
  command: "visor",
  source: "packages/visor",
  targets: VISOR_TARGETS,
  bunBuild: "baseline",
  entry: "src/cli/main.ts",
  launcher: "src/cli/launcher.ts",
  glibc: true,
  runtimeDependencies: ["@effect/platform-bun", "effect"],
  releaseDefine: "VISOR_RELEASE_VERSION",
  shipped: [],
  leftOut: [],
  imports: undefined,
  nodeLibrary: { entries: ["src/client/visor.ts"], importAlias: "#visor" },
  exports: {
    ".": {
      types: "./dist/client/visor.d.ts",
      default: "./dist/client/visor.js",
    },
    "./client": {
      types: "./dist/client/visor.d.ts",
      default: "./dist/client/visor.js",
    },
    "./package.json": "./package.json",
  },
  entitlements: ENTITLEMENTS,
  extras: visorExtras,
}

export const VISOR_PUBLISHING: ToolPublishing = {
  packaging: VISOR_PACKAGING,
  script: "release:publish:visor",
  signingKeyItem: "outermachines-visor-signing-key",
  releaseHoldsTarballs: false,
  releaseInputs: [
    ...SHARED_INPUTS,
    "packages/visor",
    "scripts/lib/visor-packages.ts",
    "scripts/release-publish-visor.ts",
  ],
  mirrorSource: VISOR_MIRROR_SOURCE,
  readRepository: readVisorRepository,
}

export const CRYO_PACKAGING: ToolPackaging = {
  command: "cryo",
  source: "packages/cryo",
  targets: ALL_TOOL_TARGETS,
  bunBuild: "baseline",
  entry: "src/cli.ts",
  extraEntrypoints: ["src/worker-entry.ts"],
  launcher: "src/launcher.ts",
  glibc: true,
  runtimeDependencies: ["@effect/platform-bun", "effect", "typescript"],
  releaseDefine: "CRYO_RELEASE_VERSION",
  shipped: ["src", "assets", "csrc", "vendor"],
  leftOut: [],
  imports: {
    "#cryo/*": "./src/*.ts",
    "#cryo-manifest": "./package.json",
    "#cryo-wasm": "./assets/cryo.wasm",
    "#cryo-wasm-manifest": "./assets/cryo-wasm.json",
    "#cryo-wasm-legacy": "./assets/cryo-30d5cb35dcfa.wasm",
  },
  nodeLibrary: undefined,
  exports: {
    ".": {
      types: "./src/index.ts",
      bun: "./src/index.ts",
    },
    "./library": {
      types: "./src/library.ts",
      bun: "./src/library.ts",
    },
    "./effect": {
      types: "./src/effect.ts",
      bun: "./src/effect.ts",
    },
    "./package.json": "./package.json",
  },
  entitlements: ENTITLEMENTS,
  extras: undefined,
}

export const CRYO_PUBLISHING: ToolPublishing = {
  packaging: CRYO_PACKAGING,
  script: "release:publish:cryo",
  signingKeyItem: "outermachines-cryo-signing-key",
  releaseHoldsTarballs: false,
  releaseInputs: [
    ...SHARED_INPUTS,
    "packages/cryo",
    "scripts/release-publish-cryo.ts",
  ],
  mirrorSource: CRYO_MIRROR_SOURCE,
  readRepository: readCryoRepository,
}
