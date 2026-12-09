import { currentRuntimeExecutablePath } from "#outer/runtime-executable/platform"
import {
  containedSidecarPayloadPath,
  hashSidecarPayload,
  nativeHelperRelativePath,
  SidecarNativeHelperSchema,
  SidecarPayloadHashSchema,
  SidecarPayloadRefSchema,
} from "@outer/authoring/sidecar-payload"
import { Effect, FileSystem, Path, Schema } from "effect"
import {
  GatewayExecutableReleaseManifestSchema,
  type ReleasedNativeHelper,
} from "#outer/runtime-executable/release"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

export const NativeHelperDeclarationSchema = Schema.Struct({
  id: Schema.String,
  ref: SidecarPayloadRefSchema,
  expectedHash: SidecarPayloadHashSchema,
  nativeHelper: SidecarNativeHelperSchema,
})
const PluginSchema = Schema.Struct({
  id: Schema.String,
  sidecars: Schema.optional(
    Schema.Array(
      Schema.Struct({
        nativeHelper: Schema.optional(SidecarNativeHelperSchema),
        id: Schema.String,
        ref: Schema.optional(SidecarPayloadRefSchema),
        expectedHash: Schema.optional(SidecarPayloadHashSchema),
      }),
    ),
  ),
})
type Declaration = Schema.Schema.Type<typeof NativeHelperDeclarationSchema>
const digest = (bytes: Uint8Array) =>
  Effect.flatMap(Crypto.Crypto, (crypto) =>
    crypto
      .digest("SHA-256", bytes)
      .pipe(Effect.map((value) => `sha256:${Hex.encode(value)}` as const)),
  ).pipe(Effect.provide(NodeCrypto.layer))
const failure = (message: string) => Effect.fail(new Error(message))

const inventoryNativeHelperTree = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const canonical = yield* fs.realPath(root)
    if (canonical !== path.resolve(root))
      return yield* failure("Native helper root traverses a symbolic link.")
    const inventory: Array<ReleasedNativeHelper["inventory"][number]> = []
    const visit = (relativePath: string): Effect.Effect<void, Error> =>
      Effect.gen(function* () {
        const current = path.join(root, relativePath)
        const link = yield* fs.readLink(current).pipe(Effect.option)
        const resolved = yield* fs.realPath(current)
        if (!containedSidecarPayloadPath(path, canonical, resolved))
          return yield* failure(
            "Native helper contains an escaping symbolic link.",
          )
        const info = yield* fs.stat(current)
        if (link._tag === "Some") {
          if (path.isAbsolute(link.value))
            return yield* failure(
              "Native helper symbolic links must be relative.",
            )
          inventory.push({
            relativePath,
            kind: "symlink",
            mode: 0,
            sha256: null,
            linkTarget: link.value,
          })
          return yield* Effect.void
        }
        if (info.type === "Directory") {
          inventory.push({
            relativePath,
            kind: "directory",
            mode: info.mode & 0o7777,
            sha256: null,
            linkTarget: null,
          })
          for (const entry of (yield* fs.readDirectory(current)).slice().sort())
            yield* visit(relativePath ? `${relativePath}/${entry}` : entry)
          return yield* Effect.void
        }
        if (info.type !== "File")
          return yield* failure("Native helper contains a special file.")
        inventory.push({
          relativePath,
          kind: "file",
          mode: info.mode & 0o7777,
          sha256: yield* digest(yield* fs.readFile(current)),
          linkTarget: null,
        })
        return yield* Effect.void
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) => new Error("Native helper inventory failed.", { cause }),
        ),
      )
    yield* visit("")
    return inventory
  })

const nativeHelperExecutableArchitectures = (
  bytes: Uint8Array,
  platform: string,
): ReadonlyArray<string> => {
  if (bytes.length < 32) return []
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const cpu = (value: number) =>
    value === 0x0100000c
      ? "arm64"
      : value === 0x01000007
        ? "x64"
        : "unsupported"
  if (platform === "darwin") {
    const magic = view.getUint32(0)
    if (magic === 0xcffaedfe) return [cpu(view.getUint32(4, true))]
    if (magic === 0xfeedfacf) return [cpu(view.getUint32(4))]
    if (magic !== 0xcafebabe && magic !== 0xcafebabf) return []
    const count = view.getUint32(4)
    const width = magic === 0xcafebabf ? 32 : 20
    if (count < 1 || count > 16 || 8 + count * width > bytes.length) return []
    const architectures = []
    const ranges: Array<readonly [number, number]> = []
    for (let index = 0; index < count; index += 1) {
      const cursor = 8 + index * width
      const offset =
        width === 32
          ? Number(view.getBigUint64(cursor + 8))
          : view.getUint32(cursor + 8)
      const size =
        width === 32
          ? Number(view.getBigUint64(cursor + 16))
          : view.getUint32(cursor + 12)
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(size) ||
        offset < 8 + count * width ||
        size < 32 ||
        offset + size > bytes.length
      )
        return []
      if (ranges.some(([start, end]) => offset < end && offset + size > start))
        return []
      ranges.push([offset, offset + size])
      const architecture = cpu(view.getUint32(cursor))
      const sliceMagic = view.getUint32(offset)
      if (sliceMagic !== 0xcffaedfe && sliceMagic !== 0xfeedfacf) return []
      if (
        cpu(view.getUint32(offset + 4, sliceMagic === 0xcffaedfe)) !==
        architecture
      )
        return []
      architectures.push(architecture)
    }
    return architectures
  }
  if (
    platform === "linux" &&
    view.getUint32(0) === 0x7f454c46 &&
    bytes[4] === 2 &&
    bytes[5] === 1
  ) {
    const machine = view.getUint16(18, true)
    return machine === 183 ? ["arm64"] : machine === 62 ? ["x64"] : []
  }
  return []
}

const MACH_O_MAGIC = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
  0xcafebabf, 0xbfbafeca,
])

const isMachOBinary = (bytes: Uint8Array) =>
  bytes.byteLength >= 4 &&
  MACH_O_MAGIC.has(
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0),
  )

const verifyPayload = (
  root: string,
  sidecar: Declaration,
  options?: { readonly signed?: boolean },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const inventory = yield* inventoryNativeHelperTree(root)
    if (
      options?.signed !== true &&
      (yield* hashSidecarPayload({
        fileSystem: fs,
        pathApi: path,
        filePath: root,
      })) !== sidecar.expectedHash
    )
      return yield* failure(
        "Native helper payload digest disagrees with its declaration.",
      )
    const executable = yield* fs.realPath(
      path.join(root, sidecar.nativeHelper.executableRelativePath),
    )
    if (!containedSidecarPayloadPath(path, root, executable))
      return yield* failure("Native helper executable escapes its tree.")
    const info = yield* fs.stat(executable)
    if (info.type !== "File" || (info.mode & 0o111) === 0)
      return yield* failure("Native helper executable is not executable.")
    const architectures = nativeHelperExecutableArchitectures(
      yield* fs.readFile(executable),
      sidecar.nativeHelper.platform,
    )
    if (
      JSON.stringify([...architectures].sort()) !==
      JSON.stringify([...sidecar.nativeHelper.architectures].sort())
    )
      return yield* failure(
        "Native helper executable target differs from its declaration.",
      )
    return inventory
  })

export const stageNativeHelperResources = (input: {
  readonly targetRoot: string
  readonly authorityRoot: string
  readonly pluginRoots: ReadonlyArray<string>
  readonly platform: string
  readonly architecture: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const resources: Array<ReleasedNativeHelper> = []
    const identities = new Map<string, string>()
    for (const pluginRoot of new Set(input.pluginRoots)) {
      const plugin = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(PluginSchema),
      )(yield* fs.readFileString(path.join(pluginRoot, "plugin.json")))
      for (const sidecar of plugin.sidecars ?? []) {
        if (
          !sidecar.nativeHelper ||
          sidecar.nativeHelper.platform !== input.platform ||
          !sidecar.nativeHelper.architectures.some(
            (value) => value === input.architecture,
          )
        )
          continue
        const declaration = yield* Schema.decodeUnknownEffect(
          NativeHelperDeclarationSchema,
        )(sidecar)
        const identity = `${plugin.id}/${sidecar.id}`
        const binding = JSON.stringify(declaration)
        const existing = identities.get(identity)
        if (existing !== undefined) {
          if (existing !== binding)
            return yield* failure(
              "Native helper identity has conflicting declarations.",
            )
          continue
        }
        identities.set(identity, binding)
        const relative = nativeHelperRelativePath(
          declaration.expectedHash,
          declaration.ref,
        )
        const source = path.join(input.authorityRoot, relative)
        const inventory = yield* verifyPayload(source, declaration)
        const rootRelativePath = `resources/${relative}`
        const destination = path.join(input.targetRoot, rootRelativePath)
        if (!(yield* fs.exists(destination))) {
          yield* fs.makeDirectory(path.dirname(destination), {
            recursive: true,
          })
          for (const entry of inventory) {
            const target = path.join(destination, entry.relativePath)
            if (entry.kind === "directory") yield* fs.makeDirectory(target)
            else if (entry.kind === "symlink" && entry.linkTarget !== null)
              yield* fs.symlink(entry.linkTarget, target)
            else if (entry.kind === "file")
              yield* fs.copyFile(path.join(source, entry.relativePath), target)
          }
          for (const entry of inventory.slice().reverse()) {
            if (entry.kind !== "symlink")
              yield* fs.chmod(
                path.join(destination, entry.relativePath),
                entry.mode,
              )
          }
        }
        if (
          JSON.stringify(yield* verifyPayload(destination, declaration)) !==
          JSON.stringify(inventory)
        )
          return yield* failure(
            "Native helper staging changed its custody inventory.",
          )
        resources.push({
          pluginId: plugin.id,
          sidecarId: sidecar.id,
          ref: declaration.ref,
          expectedHash: declaration.expectedHash,
          nativeHelper: declaration.nativeHelper,
          rootRelativePath,
          inventory,
        })
      }
    }
    return resources.sort((left, right) =>
      `${left.pluginId}/${left.sidecarId}`.localeCompare(
        `${right.pluginId}/${right.sidecarId}`,
      ),
    )
  })

export const signDarwinNativeHelperResources = <E, R>(input: {
  readonly targetRoot: string
  readonly resources: ReadonlyArray<ReleasedNativeHelper>
  readonly signExecutable: (filePath: string) => Effect.Effect<void, E, R>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const updated: Array<ReleasedNativeHelper> = []
    const signedRelativePaths: Array<string> = []
    for (const resource of input.resources) {
      const helperRoot = path.join(input.targetRoot, resource.rootRelativePath)
      const signedEntries = new Set<string>()
      for (const entry of resource.inventory) {
        if (entry.kind !== "file") continue
        const filePath = path.join(helperRoot, entry.relativePath)
        const bytes = yield* fs.readFile(filePath)
        if (!isMachOBinary(bytes)) continue
        yield* input.signExecutable(filePath)
        signedEntries.add(entry.relativePath)
        signedRelativePaths.push(
          `${resource.rootRelativePath}/${entry.relativePath}`,
        )
      }
      if (!signedEntries.has(resource.nativeHelper.executableRelativePath))
        return yield* failure(
          "Darwin native helper executable is not a Mach-O binary.",
        )
      const inventory = yield* verifyPayload(
        helperRoot,
        { id: resource.sidecarId, ...resource },
        { signed: true },
      )
      if (
        inventory.length !== resource.inventory.length ||
        !inventory.every((entry, index) => {
          const previous = resource.inventory[index]
          return (
            previous !== undefined &&
            entry.relativePath === previous.relativePath &&
            entry.kind === previous.kind &&
            entry.mode === previous.mode &&
            entry.linkTarget === previous.linkTarget &&
            (signedEntries.has(entry.relativePath) ||
              entry.sha256 === previous.sha256)
          )
        })
      )
        return yield* failure(
          "Signing a Darwin native helper changed an unexpected custody entry.",
        )
      updated.push({ ...resource, inventory })
    }
    return { resources: updated, signedRelativePaths }
  })

export const verifyReleasedNativeHelper = (input: {
  readonly releaseRoot: string
  readonly resource: ReleasedNativeHelper
  readonly platform: string
  readonly architecture: string
  readonly signed?: boolean
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const resource = input.resource
    if (
      resource.rootRelativePath !==
        `resources/${nativeHelperRelativePath(resource.expectedHash, resource.ref)}` ||
      resource.nativeHelper.platform !== input.platform ||
      !resource.nativeHelper.architectures.some(
        (value) => value === input.architecture,
      )
    )
      return yield* failure(
        "Native helper release target or path binding is invalid.",
      )
    const sourcePath = path.join(input.releaseRoot, resource.rootRelativePath)
    const inventory = yield* verifyPayload(
      sourcePath,
      {
        id: resource.sidecarId,
        ...resource,
      },
      { signed: input.signed },
    )
    if (JSON.stringify(inventory) !== JSON.stringify(resource.inventory))
      return yield* failure("Native helper release inventory changed.")
    return { sourcePath }
  })

export const resolveReleasedNativeHelper = (input: {
  readonly sidecar: Declaration
  readonly pluginId: string
  readonly releaseRoot?: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const configured =
      input.releaseRoot ??
      process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT?.trim()
    const base = configured
      ? path.resolve(configured)
      : path.dirname(path.dirname(currentRuntimeExecutablePath()))
    const releaseRoot =
      configured &&
      !(yield* fs.exists(path.join(base, "manifest/release.json")))
        ? path.join(base, "targets", `bun-${process.platform}-${process.arch}`)
        : base
    const manifest = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GatewayExecutableReleaseManifestSchema),
    )(yield* fs.readFileString(path.join(releaseRoot, "manifest/release.json")))
    const matches = (manifest.nativeHelpers ?? []).filter(
      (resource) =>
        resource.pluginId === input.pluginId &&
        resource.sidecarId === input.sidecar.id,
    )
    const resource = matches[0]
    if (
      matches.length !== 1 ||
      !resource ||
      resource.ref !== input.sidecar.ref ||
      resource.expectedHash !== input.sidecar.expectedHash ||
      JSON.stringify(resource.nativeHelper) !==
        JSON.stringify(input.sidecar.nativeHelper) ||
      manifest.releaseIdentity.platform !== process.platform ||
      manifest.releaseIdentity.architecture !== process.arch
    )
      return yield* failure(
        "Installed release does not bind this native helper declaration.",
      )
    const signed = manifest.signedSha256 !== null
    if (
      signed &&
      !manifest.signingEnvelopeInventory.includes(
        `${resource.rootRelativePath}/${resource.nativeHelper.executableRelativePath}`,
      )
    )
      return yield* failure(
        "Signed release does not declare this native helper in its signing envelope.",
      )
    return yield* verifyReleasedNativeHelper({
      releaseRoot,
      resource,
      platform: process.platform,
      architecture: process.arch,
      signed,
    })
  })

export const resolvePreparedNativeHelper = (input: {
  readonly pluginRoot: string
  readonly sidecar: Declaration
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    if (
      input.sidecar.nativeHelper.platform !== process.platform ||
      !input.sidecar.nativeHelper.architectures.some(
        (architecture) => architecture === process.arch,
      )
    )
      return yield* failure("Native helper does not support this host.")
    const sourcePath = path.join(
      input.pluginRoot,
      nativeHelperRelativePath(input.sidecar.expectedHash, input.sidecar.ref),
    )
    yield* verifyPayload(sourcePath, input.sidecar)
    return { sourcePath }
  })

export const verifyNativeHelperRoster = (input: {
  readonly pluginRoots: ReadonlyArray<string>
  readonly resources: ReadonlyArray<ReleasedNativeHelper>
  readonly platform: string
  readonly architecture: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const expected: Array<string> = []
    for (const root of new Set(input.pluginRoots)) {
      const plugin = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(PluginSchema),
      )(yield* fs.readFileString(path.join(root, "plugin.json")))
      for (const sidecar of plugin.sidecars ?? []) {
        if (!sidecar.nativeHelper) continue
        const declaration = yield* Schema.decodeUnknownEffect(
          NativeHelperDeclarationSchema,
        )(sidecar)
        if (
          declaration.nativeHelper.platform !== input.platform ||
          !declaration.nativeHelper.architectures.some(
            (value) => value === input.architecture,
          )
        )
          continue
        expected.push(
          JSON.stringify([
            plugin.id,
            declaration.id,
            declaration.ref,
            declaration.expectedHash,
            declaration.nativeHelper,
          ]),
        )
      }
    }
    const actual = input.resources.map((resource) =>
      JSON.stringify([
        resource.pluginId,
        resource.sidecarId,
        resource.ref,
        resource.expectedHash,
        resource.nativeHelper,
      ]),
    )
    if (
      new Set(actual).size !== actual.length ||
      JSON.stringify([...new Set(expected)].sort()) !==
        JSON.stringify(actual.sort())
    )
      return yield* failure(
        "Native helper release roster differs from portable plugin declarations.",
      )
    return yield* Effect.void
  })
