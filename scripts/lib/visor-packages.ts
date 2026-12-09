import { Effect, FileSystem, Path, Schema } from "effect"
import { capture, run, succeeded } from "#outer-local-release-build"
import {
  sha256,
  TOOL_TARGETS,
  type MacExecutable,
  type PlatformExtras,
  type ToolEffect,
  type ToolExtras,
  type ToolRelease,
  type ToolTarget,
} from "#outer-tool-packages"
import { VISOR_KERNEL_PINS } from "#visor-kernel-pins"

export const VISOR_TARGETS: ReadonlyArray<ToolTarget> = [
  "darwin-arm64",
  "linux-arm64",
  "linux-x64",
]
const LINUX: ReadonlyArray<ToolTarget> = ["linux-arm64", "linux-x64"]
const MAC: ReadonlyArray<ToolTarget> = ["darwin-arm64"]

const ASSETS_FOLDER = "share/visor"
const APPLE_ENTITLEMENTS =
  "packages/visor/apple/visor-apple-helper.entitlements"

const KERNEL_TARGETS = {
  "darwin-arm64": "apple-arm64",
  "darwin-x64": undefined,
  "linux-arm64": "firecracker-arm64",
  "linux-x64": "firecracker-x86_64",
} as const satisfies Record<ToolTarget, string | undefined>

const KERNEL_LICENSES = [
  "COPYING",
  "LICENSES/preferred/GPL-2.0",
  "LICENSES/exceptions/Linux-syscall-note",
]
const GO_LICENSE_FILE =
  /^(?:(?:LICEN[CS]E|COPYING|COPYRIGHT|NOTICE)(?:[-_.].*)?|(?:PATENTS|AUTHORS)(?:\.(?:md|txt))?)$/iu
const GO_GRANT_FILE = /^(?:LICEN[CS]E|COPYING)(?:[-_.].*)?$/iu
const GO_COPYRIGHT_FILE = /^COPYRIGHT(?:[-_.].*)?$/iu
const THIRD_PARTY_LICENSES = "THIRD-PARTY-LICENSES"
const KERNEL_LICENSE = "GPL-2.0-only WITH Linux-syscall-note"
const LICENSE_GRANTS: ReadonlyArray<readonly [string, RegExp]> = [
  ["Apache-2.0", /Apache License,? Version 2\.0/u],
  ["MIT", /Permission is hereby granted, free of charge/u],
  [
    "BSD-3-Clause",
    /Redistribution and use in source and binary forms.*(?:Neither the names?|names? of (?:its|the) contributors may (?:not )?be used)/u,
  ],
  [
    "BSD-2-Clause",
    /^(?!.*(?:Neither the names?|names? of (?:its|the) contributors may (?:not )?be used)).*Redistribution and use in source and binary forms/u,
  ],
  [
    "ISC",
    /Permission to use, copy, modify, and\/or distribute this software for any purpose/u,
  ],
]

const KernelManifestSchema = Schema.Struct({
  target: Schema.String,
  tarball: Schema.Struct({ sha256: Schema.String }),
  config: Schema.Struct({ sha256: Schema.String }),
  output: Schema.Struct({
    file: Schema.String,
    sha256: Schema.String,
    bytes: Schema.Number,
  }),
})

type VisorBuildStep = {
  readonly title: string
  readonly on: ReadonlyArray<ToolTarget>
  readonly perTarget: boolean
  readonly args: ReadonlyArray<string>
}

type VisorAsset = {
  readonly at: string
  readonly from: string
  readonly on: ReadonlyArray<ToolTarget>
  readonly executable: boolean
  readonly go?: true
  readonly mac?: { readonly entitlements: string | undefined }
}

const VISOR_BUILD_STEPS: ReadonlyArray<VisorBuildStep> = [
  {
    title: "Build visor's guest agent for Linux arm64 and x64 and macOS arm64",
    on: VISOR_TARGETS,
    perTarget: false,
    args: ["run", "build:agent"],
  },
  {
    title: "Build visor-network for every platform",
    on: VISOR_TARGETS,
    perTarget: false,
    args: ["run", "build:network"],
  },
  {
    title: "Build the Apple helper and macOS template builder",
    on: MAC,
    perTarget: false,
    args: ["run", "build:apple"],
  },
  {
    title: "Build the Firecracker broker for {target}",
    on: LINUX,
    perTarget: true,
    args: [
      "run",
      "build:firecracker-broker",
      "--architecture",
      "{arch}",
      "--output",
      ".build/firecracker/{target}/broker",
    ],
  },
  {
    title: "Build visor-init for Linux arm64 and x64",
    on: VISOR_TARGETS,
    perTarget: false,
    args: ["run", "build:init"],
  },
  {
    title: "Fetch the Linux source tarball, or take the one held at its pin",
    on: VISOR_TARGETS,
    perTarget: false,
    args: ["run", "build:kernel", "--source"],
  },
  {
    title: "Build visor's {kernel} kernel, or take the one built at its pin",
    on: VISOR_TARGETS,
    perTarget: true,
    args: ["run", "build:kernel", "--target", "{kernel}"],
  },
]

const VISOR_ASSETS: ReadonlyArray<VisorAsset> = [
  { at: "images", from: "images", on: VISOR_TARGETS, executable: false },
  {
    at: "agent/visor-agent-linux-{arch}",
    from: ".build/agent/visor-agent-linux-{arch}",
    on: VISOR_TARGETS,
    executable: true,
    go: true,
  },
  {
    at: "agent/visor-agent-darwin-arm64",
    from: ".build/agent/visor-agent-darwin-arm64",
    on: MAC,
    executable: true,
    go: true,
    mac: { entitlements: undefined },
  },
  {
    at: "apple/visor-apple-helper",
    from: ".build/apple/release/visor-apple-helper",
    on: MAC,
    executable: true,
    mac: { entitlements: APPLE_ENTITLEMENTS },
  },
  {
    at: "apple/visor-macos-template-builder",
    from: ".build/apple/release/visor-macos-template-builder",
    on: MAC,
    executable: true,
    mac: { entitlements: APPLE_ENTITLEMENTS },
  },
  {
    at: "apple/visor-network",
    from: ".build/visor-network-{target}/visor-network",
    on: MAC,
    executable: true,
    go: true,
    mac: { entitlements: undefined },
  },
  {
    at: "network/visor-network-{target}",
    from: ".build/visor-network-{target}/visor-network",
    on: LINUX,
    executable: true,
    go: true,
  },
  {
    at: "firecracker/broker-{target}",
    from: ".build/firecracker/{target}/broker",
    on: LINUX,
    executable: true,
    go: true,
  },
  {
    at: "init/visor-init-linux-{arch}",
    from: ".build/init/visor-init-linux-{arch}",
    on: VISOR_TARGETS,
    executable: true,
    go: true,
  },
  {
    at: "kernel/config-{kernel}",
    from: "kernel/config-{kernel}",
    on: VISOR_TARGETS,
    executable: false,
  },
  {
    at: "kernel/pins.json",
    from: "kernel/pins.json",
    on: VISOR_TARGETS,
    executable: false,
  },
  {
    at: "network/NOTICE",
    from: "network/NOTICE",
    on: VISOR_TARGETS,
    executable: false,
  },
  {
    at: "network/LICENSES",
    from: "network/LICENSES",
    on: VISOR_TARGETS,
    executable: false,
  },
]

const filled = (template: string, target: ToolTarget) =>
  template
    .replaceAll("{target}", target)
    .replaceAll("{arch}", TOOL_TARGETS[target].cpu)
    .replaceAll("{kernel}", KERNEL_TARGETS[target] ?? "")

type KernelSource = {
  readonly tarball: string
  readonly licenses: string
}

type Release = Pick<ToolRelease, "repository" | "tag">

const releasePage = (release: Release) =>
  `https://github.com/${release.repository}/releases/tag/${release.tag}`

const kernelConfigAsset = (kernel: string) => `kernel-config-${kernel}`

const kernelNotice = (input: {
  readonly kernel: string
  readonly file: string
  readonly release: Release
}) =>
  [
    "Linux kernel",
    "",
    `  share/visor/kernel/${input.kernel}/${input.file}`,
    `  is Linux ${VISOR_KERNEL_PINS.kernel.version}, the kernel visor boots guests with. It is licensed`,
    "  under the GNU General Public License, version 2 only, with the Linux",
    "  syscall note:",
    "  share/visor/kernel/COPYING says so, and share/visor/kernel/LICENSES holds",
    "  both texts (preferred/GPL-2.0 and exceptions/Linux-syscall-note), as",
    "  kernel.org's release tarball carries them. visor builds the kernel",
    "  reproducibly and unpatched from that tarball with the configuration in",
    `  share/visor/kernel/config-${input.kernel}; share/visor/kernel/pins.json`,
    "  records the tarball's sha256, the builder image and the kernel's own",
    "  sha256.",
    "",
    "  The kernel's complete source is that tarball and that configuration. Both",
    "  are attached to the release this package was published with,",
    `  ${releasePage(input.release)}`,
    `  as ${VISOR_KERNEL_PINS.kernel.url.split("/").at(-1) ?? ""} (sha256`,
    `  ${VISOR_KERNEL_PINS.kernel.sha256})`,
    `  and ${kernelConfigAsset(input.kernel)}, and the tarball is on kernel.org at`,
    `  ${VISOR_KERNEL_PINS.kernel.url}.`,
    "  scripts/build-kernel.ts in the same release's source rebuilds this kernel",
    "  from them.",
  ].join("\n")

const stageKernelSource = (input: {
  readonly stage: string
  readonly releaseFolder: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { source } = yield* visorSource
    const pin = VISOR_KERNEL_PINS.kernel
    const name = `linux-${pin.version}.tar.xz`
    const held = path.join(
      source,
      ".build",
      "kernel",
      "cache",
      `sha256-${pin.sha256}`,
      name,
    )
    const bytes = yield* fs.readFile(held)
    if (bytes.byteLength !== pin.bytes || sha256(bytes) !== pin.sha256)
      return yield* Effect.fail(
        new Error(
          `${held} is not the ${name} kernel/pins.json pins (sha256 ${pin.sha256}, ${String(pin.bytes)} bytes).`,
        ),
      )
    yield* fs.makeDirectory(input.releaseFolder, { recursive: true })
    const tarball = path.join(input.releaseFolder, name)
    yield* fs.writeFile(tarball, bytes)
    for (const target of VISOR_TARGETS) {
      const kernel = KERNEL_TARGETS[target]
      if (kernel === undefined) continue
      yield* fs.copyFile(
        path.join(source, "kernel", `config-${kernel}`),
        path.join(input.releaseFolder, kernelConfigAsset(kernel)),
      )
    }
    const extracted = path.join(input.stage, "kernel-source")
    yield* fs.makeDirectory(extracted, { recursive: true })
    const top = `linux-${pin.version}`
    yield* run(
      `Taking the kernel's license texts from ${name}`,
      "tar",
      [
        "-xJf",
        tarball,
        "-C",
        extracted,
        ...KERNEL_LICENSES.map((file) => `${top}/${file}`),
      ],
      { cwd: input.stage, purpose: "artifact_builder" },
    )
    return {
      tarball: name,
      licenses: path.join(extracted, top),
    } satisfies KernelSource
  })

const stageKernel = (input: {
  readonly target: ToolTarget
  readonly folder: string
  readonly kernelSource: KernelSource
  readonly release: Release
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { source } = yield* visorSource
    const kernel = KERNEL_TARGETS[input.target]
    if (kernel === undefined) return undefined
    const built = path.join(source, ".build", "kernel", kernel)
    const manifest = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(KernelManifestSchema),
    )(yield* fs.readFileString(path.join(built, "manifest.json")))
    const pinned = VISOR_KERNEL_PINS.outputs[kernel]
    const kernelFolder = path.join(input.folder, ASSETS_FOLDER, "kernel")
    const config = sha256(
      yield* fs.readFile(path.join(kernelFolder, `config-${kernel}`)),
    )
    if (
      manifest.target !== kernel ||
      pinned === undefined ||
      manifest.output.sha256 !== pinned.sha256 ||
      manifest.output.bytes !== pinned.bytes ||
      manifest.tarball.sha256 !== VISOR_KERNEL_PINS.kernel.sha256 ||
      manifest.config.sha256 !== config
    )
      return yield* Effect.fail(
        new Error(
          `${built} does not hold the ${kernel} kernel kernel/pins.json pins, built from the pinned tarball with the config-${kernel} this package ships; build it with bun run --cwd packages/visor build:kernel -- --target ${kernel}.`,
        ),
      )
    const into = path.join(kernelFolder, kernel)
    yield* fs.makeDirectory(into, { recursive: true })
    yield* fs.copyFile(
      path.join(built, "manifest.json"),
      path.join(into, "manifest.json"),
    )
    const file = path.join(into, manifest.output.file)
    yield* fs.copyFile(path.join(built, manifest.output.file), file)
    yield* fs.chmod(file, 0o644)
    if (sha256(yield* fs.readFile(file)) !== pinned.sha256)
      return yield* Effect.fail(
        new Error(
          `${file} is not the sha256:${pinned.sha256} kernel it was copied as.`,
        ),
      )
    for (const license of KERNEL_LICENSES) {
      const to = path.join(kernelFolder, license)
      yield* fs.makeDirectory(path.dirname(to), { recursive: true })
      yield* fs.copyFile(path.join(input.kernelSource.licenses, license), to)
      yield* fs.chmod(to, 0o644)
    }
    return kernelNotice({
      kernel,
      file: manifest.output.file,
      release: input.release,
    })
  })

const GoEnvironmentSchema = Schema.fromJsonString(
  Schema.Struct({
    GOVERSION: Schema.String,
    GOROOT: Schema.String,
    GOMODCACHE: Schema.String,
    GOHOSTOS: Schema.String,
    GOHOSTARCH: Schema.String,
  }),
)

type GoModule = {
  readonly path: string
  readonly version: string
  readonly sum: string
}

type GoProgram = {
  readonly at: string
  readonly go: string
  readonly modules: ReadonlyArray<GoModule>
}

const escapedModulePath = (value: string) =>
  value.replace(/[A-Z]/gu, (letter) => `!${letter.toLowerCase()}`)

const goBuildInfo = (input: { readonly file: string; readonly at: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const result = yield* capture("go", ["version", "-m", input.file], {
      cwd: path.dirname(input.file),
      purpose: "artifact_builder",
    })
    if (!succeeded(result))
      return yield* Effect.fail(
        new Error(
          `go version -m could not read ${input.file}: ${result.stderr.trim()}`,
        ),
      )
    const [first = "", ...lines] = result.stdout.trimEnd().split("\n")
    const go = /: (go\d+\.\d+(?:\.\d+)?)$/u.exec(first)?.[1]
    if (go === undefined)
      return yield* Effect.fail(
        new Error(`${input.file} names no Go version: ${first}`),
      )
    const modules: Array<GoModule> = []
    for (const line of lines) {
      const [kind = "", module = "", version = "", sum = ""] = line
        .trim()
        .split("\t")
      if (kind === "dep" && sum === "")
        return yield* Effect.fail(
          new Error(
            `${input.file} names the Go module ${module} ${version} without a sum, so the module cache cannot show which source it was built from.`,
          ),
        )
      if (kind === "dep") modules.push({ path: module, version, sum })
      else if (kind === "=>")
        return yield* Effect.fail(
          new Error(
            `${input.file} replaces a Go module (${line.trim()}); its license cannot be read from the module cache by its version.`,
          ),
        )
    }
    return { at: input.at, go, modules } satisfies GoProgram
  })

const grantsOf = (text: string) => {
  const flat = text.replace(/\s+/gu, " ")
  return LICENSE_GRANTS.flatMap(([license, pattern]) =>
    pattern.test(flat) ? [license] : [],
  )
}

const licenseTexts = (folder: string, named: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const texts: Array<string> = []
    const licenses = new Set<string>()
    const unclassifiedCopyrights: Array<string> = []
    for (const file of (yield* fs.readDirectory(folder)).toSorted()) {
      if (!GO_LICENSE_FILE.test(file)) continue
      const full = path.join(folder, file)
      if ((yield* fs.stat(full)).type !== "File") continue
      const text = (yield* fs.readFileString(full)).trimEnd()
      if (GO_GRANT_FILE.test(file)) {
        const grants = grantsOf(text)
        if (grants.length === 0)
          return yield* Effect.fail(
            new Error(
              `${named}'s ${file} in ${folder} is not a license visor's notices know (Apache-2.0, MIT, BSD-3-Clause, BSD-2-Clause, ISC).`,
            ),
          )
        for (const grant of grants) licenses.add(grant)
      } else if (GO_COPYRIGHT_FILE.test(file)) {
        const grants = grantsOf(text)
        if (grants.length === 0) unclassifiedCopyrights.push(file)
        else for (const grant of grants) licenses.add(grant)
      }
      texts.push(`---- ${file}\n\n${text}`)
    }
    if (licenses.size === 0 && unclassifiedCopyrights.length > 0)
      return yield* Effect.fail(
        new Error(
          `${named}'s ${unclassifiedCopyrights[0]} in ${folder} is not a license visor's notices know (Apache-2.0, MIT, BSD-3-Clause, BSD-2-Clause, ISC).`,
        ),
      )
    return { texts, licenses }
  })

const writeGoLicenses = (input: {
  readonly folder: string
  readonly programs: ReadonlyArray<{
    readonly at: string
    readonly file: string
  }>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const environment = yield* capture("go", ["env", "-json"], {
      cwd: input.folder,
      purpose: "artifact_builder",
    })
    if (!succeeded(environment))
      return yield* Effect.fail(
        new Error(`go env -json failed: ${environment.stderr.trim()}`),
      )
    const go = yield* Schema.decodeUnknownEffect(GoEnvironmentSchema)(
      environment.stdout,
    )
    const programs: Array<GoProgram> = []
    for (const program of input.programs)
      programs.push(yield* goBuildInfo(program))
    const sections: Array<string> = []
    const licenses = new Set<string>()
    const seen = new Set<string>()
    for (const program of programs) {
      const key = `go@${program.go}`
      if (seen.has(key)) continue
      seen.add(key)
      const root =
        program.go === go.GOVERSION
          ? go.GOROOT
          : path.join(
              go.GOMODCACHE,
              "golang.org",
              `toolchain@v0.0.1-${program.go}.${go.GOHOSTOS}-${go.GOHOSTARCH}`,
            )
      const found = yield* licenseTexts(root, `Go ${program.go}`)
      const texts = [...found.texts]
      for (const license of found.licenses) licenses.add(license)
      if (!texts.some((text) => text.startsWith("---- LICENSE\n"))) {
        const beside = path.join(path.dirname(root), "LICENSE")
        if (!(yield* fs.exists(beside)))
          return yield* Effect.fail(
            new Error(`Go ${program.go} in ${root} has no LICENSE.`),
          )
        const text = (yield* fs.readFileString(beside)).trimEnd()
        const grants = grantsOf(text)
        if (grants.length === 0)
          return yield* Effect.fail(
            new Error(
              `Go ${program.go}'s ${beside} is not a license visor's notices know.`,
            ),
          )
        for (const grant of grants) licenses.add(grant)
        texts.unshift(`---- LICENSE\n\n${text}`)
      }
      sections.push(
        [
          `Go standard library and runtime, ${program.go} (https://go.dev)`,
          "",
          ...texts,
        ].join("\n"),
      )
    }
    for (const program of programs)
      for (const module of program.modules) {
        const key = `${module.path}@${module.version}`
        if (seen.has(key)) continue
        seen.add(key)
        const download = path.join(
          go.GOMODCACHE,
          "cache",
          "download",
          escapedModulePath(module.path),
          "@v",
          `${escapedModulePath(module.version)}.ziphash`,
        )
        const held = yield* fs
          .readFileString(download)
          .pipe(Effect.orElseSucceed(() => ""))
        if (held.trim() !== module.sum)
          return yield* Effect.fail(
            new Error(
              `The Go module cache does not hold ${key} as ${module.sum}, the sum built into ${program.at}.`,
            ),
          )
        const found = yield* licenseTexts(
          path.join(
            go.GOMODCACHE,
            `${escapedModulePath(module.path)}@${escapedModulePath(module.version)}`,
          ),
          key,
        )
        if (found.licenses.size === 0)
          return yield* Effect.fail(
            new Error(
              `The Go module ${key}, built into ${program.at}, holds no LICENSE, COPYING or COPYRIGHT file.`,
            ),
          )
        for (const license of found.licenses) licenses.add(license)
        sections.push(
          [`${module.path} ${module.version}`, "", ...found.texts].join("\n"),
        )
      }
    const index = programs.flatMap((program) => [
      `share/visor/${program.at}, built with ${program.go}`,
      `  Go standard library and runtime ${program.go}`,
      ...program.modules.map((module) => `  ${module.path} ${module.version}`),
    ])
    const rule = "=".repeat(78)
    yield* fs.writeFileString(
      path.join(input.folder, ASSETS_FOLDER, THIRD_PARTY_LICENSES),
      `${[
        "Third-party software in visor's Go programs",
        "",
        "Each program below is built from visor's own Go source (Apache-2.0, see",
        "LICENSE) with the Go toolchain and the Go modules listed under it. Their",
        "license texts follow, once each, as their sources carry them.",
        "",
        ...index,
        ...sections.flatMap((section) => ["", rule, section]),
      ].join("\n")}\n`,
    )
    return { programs: programs.map((program) => program.at), licenses }
  })

const visorSource = Effect.gen(function* () {
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..", "..")
  return { repoRoot, source: path.join(repoRoot, "packages", "visor") }
})

const noticeHeader = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { source } = yield* visorSource
  const text = yield* fs.readFileString(path.join(source, "NOTICE"))
  return text.split("\n\n")[0] ?? ""
})

const platformIntro = (header: string, target: ToolTarget) =>
  [
    header,
    "",
    `This package holds visor for ${TOOL_TARGETS[target].named}: the visor command in`,
    "bin/visor, and under share/visor the programs and files it runs VMs with.",
    "visor is licensed under the Apache License, Version 2.0 (LICENSE). Some of",
    "what this package holds is other people's software, under their own",
    "licenses:",
  ].join("\n")

const goNotice = (goPrograms: ReadonlyArray<string>) =>
  [
    "Go programs",
    "",
    ...goPrograms.map((at) => `  share/visor/${at}`),
    "  are built with Go and the Go modules each one names.",
    `  share/visor/${THIRD_PARTY_LICENSES} lists, for each program, its Go version`,
    "  and every module built into it, and holds the license texts of the Go",
    "  standard library and of each module, as their sources carry them.",
  ].join("\n")

const networkNotice = (network: string) =>
  [
    "Network card",
    "",
    `  share/visor/${network}`,
    "  is adapted from the Cua network gateway (cua-netgw, MIT License) and",
    "  includes software from gvisor-tap-vsock",
    "  (Apache License, Version 2.0). share/visor/network/NOTICE says which file",
    "  comes from which, and share/visor/network/LICENSES holds both licenses.",
  ].join("\n")

const mainNotice = (header: string, name: string) =>
  [
    header,
    "",
    "This package holds visor's launcher (bin/visor.js) and its client library",
    "(dist), built from visor's TypeScript source and licensed under the Apache",
    "License, Version 2.0 (LICENSE). npm installs its dependencies beside it,",
    "each under its own license. The visor command and the programs it runs VMs",
    `with are in the package for your platform, ${name}-<platform>-<arch>,`,
    "whose NOTICE names the third-party software in it and where its licenses",
    "are.",
  ].join("\n")

const runBuildSteps = Effect.gen(function* () {
  const { source } = yield* visorSource
  for (const step of VISOR_BUILD_STEPS) {
    const chosen = VISOR_TARGETS.filter((target) => step.on.includes(target))
    if (chosen.length === 0) continue
    const runs = step.perTarget ? chosen : chosen.slice(0, 1)
    for (const target of runs)
      yield* run(
        filled(step.title, target),
        "bun",
        step.args.map((argument) => filled(argument, target)),
        { cwd: source, purpose: "artifact_builder" },
      )
  }
})

const stageAssets = (target: ToolTarget, folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { source } = yield* visorSource
    const signed: Array<MacExecutable> = []
    const goPrograms: Array<{ readonly at: string; readonly file: string }> = []
    for (const asset of VISOR_ASSETS) {
      if (!asset.on.includes(target)) continue
      const from = path.join(source, filled(asset.from, target))
      const into = path.join(folder, ASSETS_FOLDER, filled(asset.at, target))
      if (!(yield* fs.exists(from)))
        return yield* Effect.fail(
          new Error(
            `${from} was not built, so ${target}'s package cannot hold ${filled(asset.at, target)}.`,
          ),
        )
      yield* fs.makeDirectory(path.dirname(into), { recursive: true })
      if ((yield* fs.stat(from)).type === "Directory")
        yield* fs.copy(from, into)
      else yield* fs.copyFile(from, into)
      if (asset.executable) yield* fs.chmod(into, 0o755)
      if (asset.go === true)
        goPrograms.push({ at: filled(asset.at, target), file: into })
      if (asset.mac !== undefined)
        signed.push({
          file: into,
          named: `${filled(asset.at, target)} for ${TOOL_TARGETS[target].named}`,
          target,
          entitlements: asset.mac.entitlements,
          runs: undefined,
        })
    }
    return { signed, goPrograms }
  })

const networkLicenses = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const licenses = path.join(folder, ASSETS_FOLDER, "network", "LICENSES")
    const grants: Array<string> = []
    for (const file of yield* fs.readDirectory(licenses)) {
      const found = grantsOf(
        yield* fs.readFileString(path.join(licenses, file)),
      )
      if (found.length === 0)
        return yield* Effect.fail(
          new Error(
            `${file} in the network card's licenses is not a license visor's notices know.`,
          ),
        )
      grants.push(...found)
    }
    return grants
  })

export const visorExtras = (input: {
  readonly stage: string
  readonly version: string
  readonly release: ToolRelease | undefined
}): ToolEffect<ToolExtras> =>
  Effect.gen(function* () {
    const release = input.release
    if (release === undefined)
      return yield* Effect.fail(
        new Error(
          "visor's packages name the release that carries the kernel's source, so they are built only by release:publish:visor.",
        ),
      )
    if (process.platform !== "darwin")
      return yield* Effect.fail(
        new Error(
          "visor's darwin-arm64 package holds the Apple helper, which builds only on a Mac.",
        ),
      )
    yield* runBuildSteps
    const kernelSource = yield* stageKernelSource({
      stage: input.stage,
      releaseFolder: release.folder,
    })
    const header = yield* noticeHeader
    const { source } = yield* visorSource
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const name = (yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ name: Schema.String })),
    )(yield* fs.readFileString(path.join(source, "package.json")))).name
    const platform = (staging: {
      readonly target: ToolTarget
      readonly folder: string
    }): ToolEffect<PlatformExtras> =>
      Effect.gen(function* () {
        const staged = yield* stageAssets(staging.target, staging.folder)
        const kernel = yield* stageKernel({
          target: staging.target,
          folder: staging.folder,
          kernelSource,
          release,
        })
        const go = yield* writeGoLicenses({
          folder: staging.folder,
          programs: staged.goPrograms,
        })
        const network = yield* networkLicenses(staging.folder)
        return {
          files: ["share"],
          macExecutables: staged.signed,
          licenses: [
            ...go.licenses,
            ...network,
            ...(kernel === undefined ? [] : [KERNEL_LICENSE]),
          ],
          noticeIntro: platformIntro(header, staging.target),
          noticeSections: [
            goNotice(go.programs),
            networkNotice(
              TOOL_TARGETS[staging.target].os === "darwin"
                ? "apple/visor-network"
                : `network/visor-network-${staging.target}`,
            ),
            ...(kernel === undefined ? [] : [kernel]),
          ],
        }
      })
    return { platform, mainNotice: mainNotice(header, name) }
  })
