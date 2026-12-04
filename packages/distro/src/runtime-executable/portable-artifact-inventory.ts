import { Data, Effect } from "effect"

export class PortableArtifactPayloadError extends Data.TaggedError(
  "PortableArtifactPayloadError",
)<{
  readonly relativePath: string
  readonly message: string
}> {}

const NATIVE_EXECUTABLE_MAGIC = [
  0x7f454c46, 0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe,
  0xbebafeca, 0xcafebabf, 0xbfbafeca,
]

function isNativePayload(bytes: Uint8Array) {
  if (bytes.byteLength >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a)
    return true
  if (bytes.byteLength < 4) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return NATIVE_EXECUTABLE_MAGIC.includes(view.getUint32(0, false))
}

export function verifyPortableArtifactFile(input: {
  readonly relativePath: string
  readonly bytes: Uint8Array
}): Effect.Effect<void, PortableArtifactPayloadError> {
  return isNativePayload(input.bytes)
    ? Effect.fail(
        new PortableArtifactPayloadError({
          relativePath: input.relativePath,
          message: `Portable release artifact contains a native runtime payload at ${input.relativePath}.`,
        }),
      )
    : Effect.void
}
