import { RuntimeExecutableIdentitySchema } from "#services/runtime-executable/types"
import { Context, type Effect, Schema } from "effect"

export const RUNTIME_EXECUTABLE_TARGET_ARTIFACT_SCHEMA_VERSION =
  "runtime-executable-target-artifact.v1" as const

export const RuntimeExecutableTargetSchema = Schema.Struct({
  platform: Schema.Literals(["darwin", "linux", "windows"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.NonEmptyString,
})
export type RuntimeExecutableTarget = Schema.Schema.Type<
  typeof RuntimeExecutableTargetSchema
>

export const RuntimeExecutableTargetArtifactSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    RUNTIME_EXECUTABLE_TARGET_ARTIFACT_SCHEMA_VERSION,
  ),
  identity: RuntimeExecutableIdentitySchema,
  byteCount: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(536_870_912),
  ),
  executableRelativePath: Schema.Literal("bin/outer"),
})
export type RuntimeExecutableTargetArtifact = Schema.Schema.Type<
  typeof RuntimeExecutableTargetArtifactSchema
>

export type RuntimeExecutableResolvedFile = {
  readonly executablePath: string
  readonly sha256: string
  readonly byteCount: number
}

export type RuntimeExecutableResolvedTargetArtifact = {
  readonly manifest: RuntimeExecutableTargetArtifact
  readonly executablePath: string
  readonly execServer: RuntimeExecutableResolvedFile
}

export class RuntimeExecutableTargetArtifacts extends Context.Service<
  RuntimeExecutableTargetArtifacts,
  {
    readonly describe: (
      target: RuntimeExecutableTarget,
    ) => Effect.Effect<RuntimeExecutableTargetArtifact, Error>
    readonly resolve: (
      target: RuntimeExecutableTarget,
    ) => Effect.Effect<RuntimeExecutableResolvedTargetArtifact, Error>
  }
>()("@outer/services/RuntimeExecutableTargetArtifacts") {}

export type LinuxExecutableLinkage =
  | { readonly kind: "static" }
  | { readonly kind: "dynamic"; readonly interpreter: string }

export const linuxExecutableLinkage = (
  bytes: Uint8Array,
  architecture: "arm64" | "x64",
): LinuxExecutableLinkage | null => {
  if (
    bytes.byteLength < 64 ||
    bytes[0] !== 0x7f ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0x4c ||
    bytes[3] !== 0x46 ||
    bytes[4] !== 2 ||
    bytes[5] !== 1
  )
    return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint16(18, true) !== (architecture === "arm64" ? 183 : 62))
    return null
  const offsetValue = view.getBigUint64(32, true)
  if (offsetValue > BigInt(bytes.byteLength)) return null
  const offset = Number(offsetValue)
  const entrySize = view.getUint16(54, true)
  const entryCount = view.getUint16(56, true)
  if (entrySize < 56 || offset + entrySize * entryCount > bytes.byteLength)
    return null
  let loadable = false
  for (let index = 0; index < entryCount; index += 1) {
    const entry = offset + index * entrySize
    const segmentType = view.getUint32(entry, true)
    if (segmentType === 1) loadable = true
    if (segmentType !== 3) continue
    const start = view.getBigUint64(entry + 8, true)
    const size = view.getBigUint64(entry + 32, true)
    if (start + size > BigInt(bytes.byteLength) || size > 128n || size < 1n)
      return null
    const text = new TextDecoder().decode(
      bytes.subarray(Number(start), Number(start + size)),
    )
    return text.endsWith("\u0000")
      ? { kind: "dynamic", interpreter: text.slice(0, -1) }
      : null
  }
  return loadable ? { kind: "static" } : null
}

const linuxMuslInterpreter = (architecture: "arm64" | "x64") =>
  `/lib/ld-musl-${architecture === "arm64" ? "aarch64" : "x86_64"}.so.1`

const linuxGlibcInterpreters = (architecture: "arm64" | "x64") =>
  architecture === "arm64"
    ? ["/lib/ld-linux-aarch64.so.1"]
    : ["/lib64/ld-linux-x86-64.so.2"]

export const isLinuxMuslExecutable = (
  bytes: Uint8Array,
  architecture: "arm64" | "x64",
): boolean => {
  const linkage = linuxExecutableLinkage(bytes, architecture)
  return (
    linkage !== null &&
    (linkage.kind === "static" ||
      linkage.interpreter === linuxMuslInterpreter(architecture))
  )
}

export const isLinuxGlibcExecutable = (
  bytes: Uint8Array,
  architecture: "arm64" | "x64",
): boolean => {
  const linkage = linuxExecutableLinkage(bytes, architecture)
  return (
    linkage !== null &&
    (linkage.kind === "static" ||
      linuxGlibcInterpreters(architecture).includes(linkage.interpreter))
  )
}

export const isLinuxTargetExecutable = (input: {
  readonly bytes: Uint8Array
  readonly architecture: "arm64" | "x64"
  readonly compatibilityTier: string
}): boolean =>
  input.compatibilityTier === "musl"
    ? isLinuxMuslExecutable(input.bytes, input.architecture)
    : isLinuxGlibcExecutable(input.bytes, input.architecture)
