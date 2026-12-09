import { Option } from "effect"

const BASE64_TEXT = /^[A-Za-z0-9+/]*={0,2}$/u

export function base64OfBytes(bytes: Uint8Array) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "base64",
  )
}

export function bytesOfBase64(text: string): Option.Option<Uint8Array> {
  if (text.length % 4 !== 0 || !BASE64_TEXT.test(text)) return Option.none()
  const decoded = Buffer.from(text, "base64")
  return Option.some(
    new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength),
  )
}
