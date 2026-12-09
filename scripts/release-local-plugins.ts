import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Option, Path, Schema, Stream } from "effect"
import { LOCAL_RELEASE_FEED_URL } from "#outer-desktop-local-update-feed"
import {
  APPLE_VIRTUALIZATION_RUNTIME_PACK_ID,
  APPLE_MACOS_RUNTIME_PACK_VERSION,
  APPLE_VIRTUALIZATION_RUNTIME_PACK_VERSION,
} from "#outer-apple-virtualization-runtime-pack"
import {
  APPLE_MACOS_BROKER_FILE,
  APPLE_MACOS_BUILDER_FILE,
  APPLE_MACOS_TOOLS_ARCHIVE_REPORT,
  APPLE_MACOS_TOOLS_PACK_ID,
} from "#outer-apple-macos-tools-pack"
import { resolveLocalReleaseRoot } from "#outer-local-releases"
import {
  VM_NETWORK_PROGRAM,
  vmNetworkProgramPath,
} from "#visor-network-program"
import {
  buildWorkspace,
  FIRECRACKER_FEED_MANIFEST,
  FIRECRACKER_KERNEL_CONFIG_FILE,
  FIRECRACKER_KERNEL_PINS_FILE,
  FIRECRACKER_PLUGIN_ID,
  localVersion,
  run,
  runAlongside,
  RUNTIME_PACKS_FOLDER,
} from "#outer-local-release-build"
import {
  type FirecrackerFile,
  type FirecrackerImage,
  firecrackerPins,
  publishedAppleLinuxTemplate,
  publishedFirecrackerImage,
  publishedFirecrackerPack,
  publishRuntimePacks,
  rebuildRuntimePack,
  reusableRuntimePacks,
  type RuntimePackDecision,
  type RuntimePackInputKeys,
  runtimePackInputKeys,
  vmImageKey,
} from "#outer-runtime-pack-feed"
import { commandText } from "#outer-workspace-dependency-build"
import * as BunServices from "@outer/utils/bun-services"

const excludedPlugins = (args: ReadonlyArray<string>) =>
  Effect.forEach(
    args.flatMap((arg, index) => (arg === "--exclude" ? [index] : [])),
    (index) => {
      const id = args[index + 1]?.trim()
      return id && !id.startsWith("--")
        ? Effect.succeed(id)
        : Effect.fail(new Error("--exclude needs a plugin id after it."))
    },
  )

const namedRoot = (args: ReadonlyArray<string>) => {
  const index = args.indexOf("--root")
  if (index === -1) return Effect.succeed(undefined)
  const folder = args[index + 1]?.trim()
  return folder && !folder.startsWith("--")
    ? Effect.succeed(folder)
    : Effect.fail(new Error("--root needs a folder after it."))
}

const ArchivedPackSchema = Schema.fromJsonString(
  Schema.Struct({
    archivePath: Schema.String,
    archiveSha256: Schema.String,
    provision: Schema.StructWithRest(
      Schema.Struct({
        packId: Schema.String,
        version: Schema.String,
        managedTargets: Schema.Array(
          Schema.StructWithRest(
            Schema.Struct({
              source: Schema.StructWithRest(
                Schema.Struct({ url: Schema.String }),
                [Schema.Record(Schema.String, Schema.Unknown)],
              ),
              files: Schema.Array(
                Schema.StructWithRest(
                  Schema.Struct({ path: Schema.String, sha256: Schema.String }),
                  [Schema.Record(Schema.String, Schema.Unknown)],
                ),
              ),
            }),
            [Schema.Record(Schema.String, Schema.Unknown)],
          ),
        ),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  }),
)

const ContainerInputsSchema = Schema.fromJsonString(
  Schema.Struct({ containerInputs: Schema.String }),
)

const containerInputsOf = (
  repoRoot: string,
  script: string,
  args: ReadonlyArray<string>,
) =>
  commandText(repoRoot, "bun", [
    "--conditions=development",
    script,
    ...args,
  ]).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ContainerInputsSchema)),
    Effect.map(({ containerInputs }) => containerInputs),
  )

const KernelPathSchema = Schema.fromJsonString(
  Schema.Struct({ kernelPath: Schema.String }),
)

const APPLE_LINUX_LABEL = "apple-linux"
const APPLE_MACOS_TOOLS_LABEL = "macos-tools"
const APPLE_VIRTUALIZATION_PLUGIN_FOLDER =
  "capabilities/plugins/place-apple-virtualization"
const APPLE_LINUX_TEMPLATE_FOLDER = "linux"

const publishArchivedPack = (input: {
  readonly report: string
  readonly releaseRoot: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const built = yield* Schema.decodeUnknownEffect(ArchivedPackSchema)(
      yield* fs.readFileString(input.report),
    )
    const digest = built.archiveSha256.replace(/^sha256:/u, "")
    const relative = [
      built.provision.packId,
      built.provision.version,
      digest,
      path.basename(built.archivePath),
    ].join("/")
    const published = path.join(
      input.releaseRoot,
      RUNTIME_PACKS_FOLDER,
      relative,
    )
    if (!(yield* fs.exists(published))) {
      yield* fs.makeDirectory(path.dirname(published), { recursive: true })
      yield* fs.copyFile(built.archivePath, `${published}.staged`)
      yield* fs.rename(`${published}.staged`, published)
    }
    return {
      file: relative,
      bytes: Number((yield* fs.stat(published)).size),
      files: built.provision.managedTargets.flatMap((target) =>
        target.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
      ),
      provision: {
        ...built.provision,
        managedTargets: built.provision.managedTargets.map((target) => ({
          ...target,
          source: { ...target.source, url: relative },
        })),
      },
    }
  })

const VISOR_APPLE_RELEASE = "packages/visor/.build/apple/release"

const signVirtualizationBinary = (input: {
  readonly repoRoot: string
  readonly name: string
  readonly file: string
  readonly label: string
}) =>
  runAlongside(
    `Signing ${input.name}`,
    "codesign",
    [
      "--force",
      "--options",
      "runtime",
      "--sign",
      "-",
      "--entitlements",
      "packages/visor/apple/visor-apple-helper.entitlements",
      input.file,
    ],
    { cwd: input.repoRoot, purpose: "artifact_builder", label: input.label },
  )

const buildAppleVirtualizationTools = (repoRoot: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const plugin = path.join(repoRoot, APPLE_VIRTUALIZATION_PLUGIN_FOLDER)
    yield* run(
      "Building visor's Apple helper",
      "bun",
      ["run", "--cwd", "packages/visor", "build:apple"],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
    yield* run(
      "Building the Apple Virtualization configure installer",
      "bun",
      ["run", "--cwd", plugin, "build:runtime-pack:installer"],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
  })

const buildVmNetwork = (repoRoot: string) =>
  run(
    "Building Outer's network for VMs",
    "bun",
    ["run", "--cwd", "packages/visor", "build:network"],
    { cwd: repoRoot, purpose: "artifact_builder" },
  )

const appleNetworkProgram = vmNetworkProgramPath({
  platform: "darwin",
  architecture: "arm64",
})

const appleLinuxTemplate = (input: {
  readonly repoRoot: string
  readonly releaseRoot: string
  readonly plugin: string
  readonly release: string
  readonly keys: RuntimePackInputKeys
  readonly force: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const step = {
      cwd: input.repoRoot,
      purpose: "artifact_builder",
      label: APPLE_LINUX_LABEL,
    } as const
    const key = vmImageKey({
      image: "apple-linux-template",
      sources: input.keys.imageSources.appleLinuxTemplate,
      containerInputs: yield* containerInputsOf(
        input.repoRoot,
        path.join(input.plugin, "scripts/build-linux-guest-template.ts"),
        ["--container-inputs"],
      ),
    })
    const templateRoot = path.join(input.release, APPLE_LINUX_TEMPLATE_FOLDER)
    const published = input.force
      ? Option.none()
      : yield* publishedAppleLinuxTemplate({
          releaseRoot: input.releaseRoot,
          key,
        })
    if (Option.isSome(published)) {
      yield* Effect.log(
        `Reusing the Linux guest template: its build inputs are unchanged (key ${key.slice(0, 12)}…)`,
      )
      yield* fs.makeDirectory(templateRoot, { recursive: true })
      yield* Effect.forEach(
        published.value.objects,
        (file) =>
          runAlongside(
            `Restoring ${file.path} from the feed`,
            "/bin/sh",
            [
              "-c",
              'gzip -dc "$1" > "$2"',
              "gzip",
              file.object,
              path.join(input.release, file.path),
            ],
            step,
          ),
        { concurrency: "unbounded" },
      )
      return { key, reused: published.value.template.files }
    }
    yield* Effect.log(
      `Building the Linux guest template: the feed holds none built from these inputs (key ${key.slice(0, 12)}…)`,
    )
    const inputsRoot = path.join(
      input.repoRoot,
      ".cache/outer/release-local/apple-virtualization-inputs",
    )
    yield* runAlongside(
      "Fetching the Linux guest's Ubuntu inputs",
      "bun",
      [
        "--conditions=development",
        path.join(input.plugin, "scripts/fetch-linux-build-inputs.ts"),
        "--inputs-root",
        inputsRoot,
      ],
      step,
    )
    yield* runAlongside(
      "Building the Linux guest template",
      "bun",
      [
        "--conditions=development",
        path.join(input.plugin, "scripts/build-linux-guest-template.ts"),
        "--inputs-root",
        inputsRoot,
        "--template-root",
        templateRoot,
      ],
      step,
    )
    return { key, reused: undefined }
  })

const appleVirtualizationRelease = (input: {
  readonly repoRoot: string
  readonly workRoot: string
  readonly releaseRoot: string
  readonly keys: RuntimePackInputKeys
  readonly force: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const plugin = path.join(input.repoRoot, APPLE_VIRTUALIZATION_PLUGIN_FOLDER)
    const work = path.join(input.workRoot, "apple-virtualization")
    const release = path.join(work, "release")
    const broker = path.join(release, "visor-apple-helper")
    yield* fs.makeDirectory(release, { recursive: true })
    yield* fs.copyFile(
      path.join(input.repoRoot, VISOR_APPLE_RELEASE, "visor-apple-helper"),
      broker,
    )
    yield* signVirtualizationBinary({
      repoRoot: input.repoRoot,
      name: "the Apple Virtualization broker",
      file: broker,
      label: APPLE_LINUX_LABEL,
    })
    const template = yield* appleLinuxTemplate({
      repoRoot: input.repoRoot,
      releaseRoot: input.releaseRoot,
      plugin,
      release,
      keys: input.keys,
      force: input.force,
    })
    const archiveRoot = path.join(work, "archive")
    yield* runAlongside(
      "Archiving the Apple Virtualization runtime pack",
      "bun",
      [
        "run",
        "--cwd",
        plugin,
        "build:runtime-pack:archive",
        JSON.stringify({
          templateRoot: path.join(release, APPLE_LINUX_TEMPLATE_FOLDER),
          helperPath: broker,
          networkPath: yield* appleNetworkProgram,
          installerPath: path.join(
            plugin,
            ".build/runtime-pack/configure-apple-virtualization",
          ),
          outputRoot: archiveRoot,
          candidate: false,
          sourceUrl: `${LOCAL_RELEASE_FEED_URL}${RUNTIME_PACKS_FOLDER}/${APPLE_VIRTUALIZATION_RUNTIME_PACK_ID}/${APPLE_VIRTUALIZATION_RUNTIME_PACK_VERSION}/archive.tar.gz`,
        }),
      ],
      {
        cwd: input.repoRoot,
        purpose: "artifact_builder",
        label: APPLE_LINUX_LABEL,
      },
    )
    const pack = yield* publishArchivedPack({
      report: path.join(archiveRoot, "runtime-pack-release.json"),
      releaseRoot: input.releaseRoot,
    })
    const files = pack.files.filter((file) =>
      file.path.startsWith(`${APPLE_LINUX_TEMPLATE_FOLDER}/`),
    )
    const digests = (list: ReadonlyArray<{ path: string; sha256: string }>) =>
      list
        .map((file) => `${file.path} ${file.sha256}`)
        .sort()
        .join("\n")
    if (
      template.reused !== undefined &&
      digests(template.reused) !== digests(files)
    )
      return yield* Effect.fail(
        new Error(
          "The Linux guest template restored from the feed does not match the one it recorded. Run again with --force-vm to build it afresh.",
        ),
      )
    return {
      file: pack.file,
      provision: pack.provision,
      template: { key: template.key, files },
    }
  })

const appleMacosToolsRelease = (input: {
  readonly repoRoot: string
  readonly workRoot: string
  readonly releaseRoot: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const virtualization = path.join(
      input.repoRoot,
      APPLE_VIRTUALIZATION_PLUGIN_FOLDER,
    )
    const macos = path.join(
      input.repoRoot,
      "capabilities/plugins/place-apple-macos",
    )
    const work = path.join(input.workRoot, "apple-macos-tools")
    const broker = path.join(work, APPLE_MACOS_BROKER_FILE)
    const builder = path.join(work, APPLE_MACOS_BUILDER_FILE)
    const step = {
      cwd: input.repoRoot,
      purpose: "artifact_builder",
      label: APPLE_MACOS_TOOLS_LABEL,
    } as const
    yield* fs.makeDirectory(work, { recursive: true })
    yield* runAlongside(
      "Building the macOS template builder",
      "bun",
      ["run", "--cwd", "packages/visor", "build:apple"],
      step,
    )
    yield* fs.copyFile(
      path.join(input.repoRoot, VISOR_APPLE_RELEASE, APPLE_MACOS_BROKER_FILE),
      broker,
    )
    yield* fs.copyFile(
      path.join(input.repoRoot, VISOR_APPLE_RELEASE, APPLE_MACOS_BUILDER_FILE),
      builder,
    )
    yield* signVirtualizationBinary({
      repoRoot: input.repoRoot,
      name: "the macOS setup tools' broker",
      file: broker,
      label: APPLE_MACOS_TOOLS_LABEL,
    })
    yield* signVirtualizationBinary({
      repoRoot: input.repoRoot,
      name: "the macOS template builder",
      file: builder,
      label: APPLE_MACOS_TOOLS_LABEL,
    })
    const archiveRoot = path.join(work, "archive")
    yield* fs.makeDirectory(archiveRoot, { recursive: true })
    yield* runAlongside(
      "Archiving the macOS setup tools",
      "bun",
      [
        "run",
        "--cwd",
        macos,
        "build:tools:archive",
        JSON.stringify({
          brokerPath: broker,
          builderPath: builder,
          networkPath: yield* appleNetworkProgram,
          installerPath: path.join(
            virtualization,
            ".build/runtime-pack/configure-apple-virtualization",
          ),
          outputRoot: archiveRoot,
          sourceUrl: `${LOCAL_RELEASE_FEED_URL}${RUNTIME_PACKS_FOLDER}/${APPLE_MACOS_TOOLS_PACK_ID}/${APPLE_MACOS_RUNTIME_PACK_VERSION}/archive.tar.gz`,
        }),
      ],
      step,
    )
    const pack = yield* publishArchivedPack({
      report: path.join(archiveRoot, APPLE_MACOS_TOOLS_ARCHIVE_REPORT),
      releaseRoot: input.releaseRoot,
    })
    return { file: pack.file, provision: pack.provision }
  })

const FIRECRACKER_ARCHES = [
  { arch: "arm64", goarch: "arm64" },
  { arch: "x64", goarch: "amd64" },
] as const

type FirecrackerUpstreamArchive = {
  readonly sha256: string
  readonly bytes: number
}

const sha256OfFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const hash = new Bun.CryptoHasher("sha256")
    yield* fs
      .stream(file)
      .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))))
    return hash.digest("hex")
  })

const publishFile = (input: {
  readonly releaseRoot: string
  readonly folder: string
  readonly file: string
  readonly name: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const sha256 = yield* sha256OfFile(input.file)
    const relative = [input.folder, sha256, input.name].join("/")
    const published = path.join(
      input.releaseRoot,
      RUNTIME_PACKS_FOLDER,
      relative,
    )
    if (!(yield* fs.exists(published))) {
      yield* fs.makeDirectory(path.dirname(published), { recursive: true })
      yield* fs.copyFile(input.file, `${published}.staged`)
      yield* fs.rename(`${published}.staged`, published)
    }
    return {
      path: relative,
      sha256: `sha256:${sha256}`,
      bytes: Number((yield* fs.stat(published)).size),
    }
  })

const firecrackerArchitecture = (input: {
  readonly repoRoot: string
  readonly workRoot: string
  readonly releaseRoot: string
  readonly keys: RuntimePackInputKeys
  readonly force: boolean
  readonly plugin: string
  readonly builderImage: string
  readonly upstreamRelease: string
  readonly upstreamArchive: FirecrackerUpstreamArchive
  readonly arch: (typeof FIRECRACKER_ARCHES)[number]["arch"]
  readonly goarch: (typeof FIRECRACKER_ARCHES)[number]["goarch"]
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { arch, plugin } = input
    const step = {
      cwd: input.repoRoot,
      purpose: "artifact_builder",
      label: `firecracker-${arch}`,
    } as const
    const work = path.join(input.workRoot, "firecracker", arch)
    const kernelTarget =
      arch === "arm64" ? "firecracker-arm64" : "firecracker-x86_64"
    yield* fs.makeDirectory(work, { recursive: true })
    const publish = (entry: {
      readonly role: string
      readonly file: string
      readonly name: string
    }) =>
      publishFile({
        releaseRoot: input.releaseRoot,
        folder: `firecracker/${arch}`,
        file: entry.file,
        name: entry.name,
      }).pipe(
        Effect.map(
          (file): FirecrackerFile => ({
            role: entry.role,
            name: entry.name,
            ...file,
          }),
        ),
      )
    const key = vmImageKey({
      image: `firecracker-${arch}`,
      sources: input.keys.imageSources.firecrackerImage,
      containerInputs: yield* containerInputsOf(
        input.repoRoot,
        path.join(plugin, "scripts/build-managed-guest-image.ts"),
        ["--container-inputs", arch],
      ),
    })
    const published = input.force
      ? Option.none<FirecrackerImage>()
      : yield* publishedFirecrackerImage({
          releaseRoot: input.releaseRoot,
          architecture: arch,
          key,
        })
    const buildImage = Effect.gen(function* () {
      yield* Effect.log(
        `Building the Firecracker guest image for ${arch}: the feed holds none built from these inputs (key ${key.slice(0, 12)}…)`,
      )
      yield* runAlongside(
        `Pulling the Firecracker guest image builder for ${arch}`,
        "docker",
        ["pull", "--platform", `linux/${input.goarch}`, input.builderImage],
        step,
      )
      const inputsRoot = path.join(
        input.repoRoot,
        `.cache/outer/release-local/firecracker-inputs-${arch}`,
      )
      yield* runAlongside(
        `Building visor's Firecracker kernel for ${arch} from its pinned kernel.org source`,
        "bun",
        [
          "--conditions=development",
          path.join(input.repoRoot, "packages/visor/scripts/build-kernel.ts"),
          "--target",
          kernelTarget,
        ],
        step,
      )
      const kernel = yield* commandText(input.repoRoot, "bun", [
        "--conditions=development",
        path.join(plugin, "scripts/build-managed-guest-image.ts"),
        "--kernel",
        arch,
      ]).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(KernelPathSchema)),
        Effect.map(({ kernelPath }) => kernelPath),
      )
      yield* runAlongside(
        `Fetching the Firecracker guest inputs for ${arch}`,
        "bun",
        [
          "--conditions=development",
          path.join(plugin, "scripts/fetch-managed-guest-inputs.ts"),
          "--architecture",
          arch,
          "--inputs-root",
          inputsRoot,
        ],
        step,
      )
      const image = path.join(work, "image")
      const request = path.join(work, "image-request.json")
      yield* fs.writeFileString(
        request,
        JSON.stringify({
          inputsRoot,
          kernelPath: kernel,
          outputRoot: image,
          builderExecutable: yield* fs.realPath(
            Bun.which("docker") ?? "docker",
          ),
        }),
      )
      yield* runAlongside(
        `Building the Firecracker guest image for ${arch}`,
        "bun",
        [
          "--conditions=development",
          path.join(plugin, "scripts/build-managed-guest-image.ts"),
          "--inputs",
          request,
          "--architecture",
          arch,
        ],
        step,
      )
      yield* runAlongside(
        `Compressing the Firecracker rootfs for ${arch}`,
        "gzip",
        ["-1", "-k", "-f", path.join(image, "rootfs.ext4")],
        { ...step, cwd: image },
      )
      return yield* Effect.forEach(
        [
          { role: "kernel", file: kernel, name: "vmlinux" },
          ...(yield* fs.readDirectory(image))
            .filter((name) => name !== "rootfs.ext4")
            .map((name) => ({
              role: name === "rootfs.ext4.gz" ? "rootfs" : "image",
              file: path.join(image, name),
              name,
            })),
        ],
        publish,
      )
    })
    const imageFiles = Option.isSome(published)
      ? yield* Effect.log(
          `Reusing the Firecracker guest image for ${arch}: its build inputs are unchanged (key ${key.slice(0, 12)}…)`,
        ).pipe(Effect.as(published.value.files))
      : yield* buildImage
    yield* runAlongside(
      `Building the Firecracker privileged broker for ${arch}`,
      "bun",
      [
        "--conditions=development",
        path.join(
          input.repoRoot,
          "packages/visor/scripts/build-firecracker-broker.ts",
        ),
        "--architecture",
        arch,
        "--output",
        path.join(work, "privileged-broker"),
      ],
      step,
    )
    yield* runAlongside(
      `Building the Firecracker privileged worker for ${arch}`,
      "bun",
      [
        "build",
        "--compile",
        `--target=bun-linux-${arch}`,
        "--conditions=development",
        "scripts/privileged-broker-worker.ts",
        "--outfile",
        path.join(work, "privileged-worker"),
      ],
      { ...step, cwd: plugin },
    )
    const upstreamArch = arch === "arm64" ? "aarch64" : "x86_64"
    const upstreamName = `firecracker-${input.upstreamRelease}-${upstreamArch}.tgz`
    const upstreamFile = path.join(
      input.repoRoot,
      ".cache/outer/release-local",
      upstreamName,
    )
    const pinned = (file: string) =>
      Effect.gen(function* () {
        const bytes = Number((yield* fs.stat(file)).size)
        return (
          bytes === input.upstreamArchive.bytes &&
          (yield* sha256OfFile(file)) === input.upstreamArchive.sha256
        )
      })
    if (!((yield* fs.exists(upstreamFile)) && (yield* pinned(upstreamFile)))) {
      yield* fs.makeDirectory(path.dirname(upstreamFile), { recursive: true })
      const staged = `${upstreamFile}.download`
      yield* runAlongside(
        `Downloading Firecracker ${input.upstreamRelease} for ${arch}`,
        "curl",
        [
          "-fsSL",
          "-o",
          staged,
          `https://github.com/firecracker-microvm/firecracker/releases/download/${input.upstreamRelease}/${upstreamName}`,
        ],
        step,
      )
      if (!(yield* pinned(staged))) {
        yield* fs.remove(staged, { force: true })
        return yield* Effect.fail(
          new Error(
            `The downloaded ${upstreamName} is not the pinned release: expected sha256 ${input.upstreamArchive.sha256} and ${String(input.upstreamArchive.bytes)} bytes.`,
          ),
        )
      }
      yield* fs.rename(staged, upstreamFile)
    }
    const toolFiles = yield* Effect.forEach(
      [
        {
          role: "firecracker-release",
          file: upstreamFile,
          name: upstreamName,
        },
        {
          role: "image",
          file: path.join(
            input.repoRoot,
            "packages/visor/kernel",
            `config-${kernelTarget}`,
          ),
          name: FIRECRACKER_KERNEL_CONFIG_FILE,
        },
        {
          role: "image",
          file: path.join(input.repoRoot, "packages/visor/kernel/pins.json"),
          name: FIRECRACKER_KERNEL_PINS_FILE,
        },
        {
          role: "broker",
          file: path.join(work, "privileged-broker"),
          name: "privileged-broker",
        },
        {
          role: "worker",
          file: path.join(work, "privileged-worker"),
          name: "privileged-worker",
        },
        {
          role: "network",
          file: yield* vmNetworkProgramPath({
            platform: "linux",
            architecture: arch,
          }),
          name: VM_NETWORK_PROGRAM,
        },
      ],
      publish,
    )
    return {
      arch,
      image: { key, files: imageFiles } satisfies FirecrackerImage,
      files: [
        ...imageFiles.filter((file) => file.role === "kernel"),
        ...toolFiles,
        ...imageFiles.filter((file) => file.role !== "kernel"),
      ],
    }
  })

const firecrackerRelease = (input: {
  readonly repoRoot: string
  readonly workRoot: string
  readonly releaseRoot: string
  readonly keys: RuntimePackInputKeys
  readonly force: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const plugin = path.join(
      input.repoRoot,
      "capabilities/plugins/place-firecracker",
    )
    const {
      pluginVersion,
      brokerProtocol,
      builderImage,
      upstreamRelease,
      upstreamArchives,
    } = yield* firecrackerPins(input.repoRoot)
    const built = yield* Effect.forEach(
      FIRECRACKER_ARCHES,
      ({ arch, goarch }) =>
        firecrackerArchitecture({
          ...input,
          plugin,
          builderImage,
          upstreamRelease,
          upstreamArchive: upstreamArchives[arch],
          arch,
          goarch,
        }),
      { concurrency: "unbounded" },
    )
    const manifest = path.join(
      input.releaseRoot,
      RUNTIME_PACKS_FOLDER,
      FIRECRACKER_FEED_MANIFEST,
    )
    yield* fs.writeFileString(
      `${manifest}.staged`,
      `${JSON.stringify(
        {
          schemaVersion: "outer.release-server-firecracker.v1",
          pluginVersion,
          brokerProtocol,
          architectures: Object.fromEntries(
            built.map(({ arch, files }) => [arch, { files }]),
          ),
        },
        null,
        2,
      )}\n`,
    )
    yield* fs.rename(`${manifest}.staged`, manifest)
    return {
      files: built.flatMap(({ files }) => files.map((file) => file.path)),
      images: Object.fromEntries(built.map(({ arch, image }) => [arch, image])),
    }
  })

const FORCED_REBUILD = rebuildRuntimePack("--force-vm was passed")

const announcePack = <A>(
  name: string,
  key: string,
  decision: RuntimePackDecision<A>,
) =>
  Effect.log(
    "reuse" in decision
      ? `Skipping the ${name} runtime pack: inputs unchanged (key ${key.slice(0, 12)}…)`
      : `Building the ${name} runtime pack: ${decision.reason} (key ${key.slice(0, 12)}…)`,
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const startedAt = Date.now()
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const args = process.argv.slice(2)
  const excluded = yield* excludedPlugins(args)
  const firecrackerExcluded = excluded.includes(FIRECRACKER_PLUGIN_ID)
  const buildVms = process.platform === "darwin" && !args.includes("--no-vm")
  const arch = process.arch === "x64" ? "x64" : "arm64"
  const keys = buildVms
    ? yield* runtimePackInputKeys({
        repoRoot,
        arch,
      })
    : undefined
  const version = yield* localVersion(repoRoot)
  const root = yield* namedRoot(args)
  const releaseRoot =
    root === undefined ? yield* resolveLocalReleaseRoot : path.resolve(root)
  const workRoot = path.join(releaseRoot, ".work", "plugins")
  yield* fs.makeDirectory(releaseRoot, { recursive: true })
  yield* fs.remove(workRoot, { recursive: true, force: true })
  yield* fs.makeDirectory(workRoot, { recursive: true })
  yield* Effect.log(
    `Building the plugin marketplace ${version}${buildVms ? " with the VM runtime packs" : ""}`,
  )
  yield* buildWorkspace(repoRoot)
  yield* run(
    "Publishing plugins to the local release feed",
    "bun",
    [
      "run",
      "--cwd",
      "products/outer",
      "publish:plugins",
      "--",
      "--root",
      releaseRoot,
      "--skip-prepare",
      ...excluded.flatMap((id) => ["--exclude", id]),
    ],
    { cwd: repoRoot, purpose: "artifact_builder" },
  )
  if (keys !== undefined) {
    const vmStartedAt = Date.now()
    const force = args.includes("--force-vm")
    const reusable = force
      ? {
          appleVirtualization: FORCED_REBUILD,
          appleMacosTools: FORCED_REBUILD,
          firecracker: FORCED_REBUILD,
        }
      : yield* reusableRuntimePacks({ releaseRoot, keys })
    yield* announcePack(
      "Apple Virtualization",
      keys.appleVirtualization,
      reusable.appleVirtualization,
    )
    yield* announcePack(
      "macOS setup tools",
      keys.appleMacosTools,
      reusable.appleMacosTools,
    )
    if (firecrackerExcluded)
      yield* Effect.log(
        `Skipping the Firecracker runtime pack: --exclude ${FIRECRACKER_PLUGIN_ID} was passed, so the feed keeps any Firecracker pack it already has.`,
      )
    else
      yield* announcePack("Firecracker", keys.firecracker, reusable.firecracker)
    const reusedApple =
      "reuse" in reusable.appleVirtualization
        ? reusable.appleVirtualization.reuse
        : undefined
    const reusedAppleMacosTools =
      "reuse" in reusable.appleMacosTools
        ? reusable.appleMacosTools.reuse
        : undefined
    const reusedFirecracker = firecrackerExcluded
      ? Option.getOrUndefined(yield* publishedFirecrackerPack(releaseRoot))
      : "reuse" in reusable.firecracker
        ? reusable.firecracker.reuse
        : undefined
    if (
      reusedApple === undefined ||
      reusedAppleMacosTools === undefined ||
      (reusedFirecracker === undefined && !firecrackerExcluded)
    )
      yield* buildVmNetwork(repoRoot)
    if (reusedApple === undefined || reusedAppleMacosTools === undefined)
      yield* buildAppleVirtualizationTools(repoRoot)
    const [apple, appleMacosTools, firecracker] = yield* Effect.all(
      [
        reusedApple === undefined
          ? appleVirtualizationRelease({
              repoRoot,
              workRoot,
              releaseRoot,
              keys,
              force,
            })
          : Effect.succeed(reusedApple),
        reusedAppleMacosTools === undefined
          ? appleMacosToolsRelease({ repoRoot, workRoot, releaseRoot })
          : Effect.succeed(reusedAppleMacosTools),
        reusedFirecracker !== undefined || firecrackerExcluded
          ? Effect.succeed(reusedFirecracker)
          : firecrackerRelease({
              repoRoot,
              workRoot,
              releaseRoot,
              keys,
              force,
            }).pipe(
              Effect.map((built) => ({ key: keys.firecracker, ...built })),
            ),
      ],
      { concurrency: "unbounded" },
    )
    yield* publishRuntimePacks({
      releaseRoot,
      version,
      keys,
      apple,
      appleMacosTools,
      firecracker,
    })
    const vmBytes = yield* Effect.forEach(
      [apple.file, appleMacosTools.file, ...(firecracker?.files ?? [])],
      (file) =>
        fs
          .stat(path.join(releaseRoot, RUNTIME_PACKS_FOLDER, file))
          .pipe(Effect.map((info) => Number(info.size))),
    ).pipe(
      Effect.map((sizes) => sizes.reduce((total, size) => total + size, 0)),
    )
    yield* Effect.log(
      `Published the VM runtime packs in ${Math.round((Date.now() - vmStartedAt) / 1000)} s, ${(vmBytes / 1024 ** 3).toFixed(2)} GB.`,
    )
  } else if (process.platform !== "darwin")
    yield* Effect.log(
      "The VM runtime packs are built on a Mac; this run published the plugins only.",
    )
  yield* fs.remove(workRoot, { recursive: true, force: true })
  yield* Effect.log(
    [
      `Published the plugin marketplace ${version} to ${releaseRoot} in ${Math.round((Date.now() - startedAt) / 1000)} s.`,
      "Apps on the Local channel read it while `bun run release:server` runs.",
    ].join("\n"),
  )
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
