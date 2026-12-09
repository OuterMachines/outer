import { hmac } from "@noble/hashes/hmac.js"
import { sha1 } from "@noble/hashes/legacy.js"
import { sha256, sha512 } from "@noble/hashes/sha2.js"
import { Option } from "effect"

const HASHES = { SHA1: sha1, SHA256: sha256, SHA512: sha512 } as const

type OneTimeCodeAlgorithm = keyof typeof HASHES

type OneTimeCodeSetup = {
  readonly key: Uint8Array
  readonly algorithm: OneTimeCodeAlgorithm
  readonly digits: number
  readonly periodSeconds: number
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

const base32Key = (text: string) => {
  const characters = text
    .replace(/[\s-]/gu, "")
    .replace(/=+$/u, "")
    .toUpperCase()
  const values = Array.from(characters, (character) =>
    BASE32_ALPHABET.indexOf(character),
  )
  if (values.length === 0 || values.includes(-1)) return Option.none()
  const bits = values
    .map((value) => value.toString(2).padStart(5, "0"))
    .join("")
  const bytes = Array.from(
    { length: Math.floor(bits.length / 8) },
    (_, index) => Number.parseInt(bits.slice(index * 8, index * 8 + 8), 2),
  )
  return bytes.length === 0
    ? Option.none<Uint8Array>()
    : Option.some(Uint8Array.from(bytes))
}

const isAlgorithm = (value: string): value is OneTimeCodeAlgorithm =>
  value in HASHES

const integerParameter = (
  value: string | null,
  fallback: number,
  accepted: (parsed: number) => boolean,
) => {
  if (value === null) return Option.some(fallback)
  const parsed = Number(value)
  return /^\d+$/u.test(value) && accepted(parsed)
    ? Option.some(parsed)
    : Option.none<number>()
}

const fromAddress = (address: URL) => {
  const secret = address.searchParams.get("secret")
  const algorithm = (
    address.searchParams.get("algorithm") ?? "SHA1"
  ).toUpperCase()
  if (address.hostname !== "totp" || secret === null || !isAlgorithm(algorithm))
    return Option.none<OneTimeCodeSetup>()
  return Option.all({
    key: base32Key(secret),
    digits: integerParameter(
      address.searchParams.get("digits"),
      6,
      (digits) => digits >= 6 && digits <= 8,
    ),
    periodSeconds: integerParameter(
      address.searchParams.get("period"),
      30,
      (period) => period >= 1 && period <= 300,
    ),
  }).pipe(Option.map((parts) => ({ ...parts, algorithm })))
}

export const oneTimeCodeSetup = (seed: string) => {
  const trimmed = seed.trim()
  if (!trimmed.toLowerCase().startsWith("otpauth:"))
    return base32Key(trimmed).pipe(
      Option.map(
        (key): OneTimeCodeSetup => ({
          key,
          algorithm: "SHA1",
          digits: 6,
          periodSeconds: 30,
        }),
      ),
    )
  return Option.liftThrowable(() => new URL(trimmed))().pipe(
    Option.flatMap(fromAddress),
  )
}

export const oneTimeCode = (setup: OneTimeCodeSetup, epochMillis: number) => {
  const counter = new Uint8Array(8)
  new DataView(counter.buffer).setBigUint64(
    0,
    BigInt(Math.floor(epochMillis / 1000 / setup.periodSeconds)),
  )
  const mac = hmac(HASHES[setup.algorithm], setup.key, counter)
  const offset = (mac.at(-1) ?? 0) & 0x0f
  const word = new DataView(mac.buffer, mac.byteOffset + offset, 4)
  const binary = word.getUint32(0) & 0x7fffffff
  return String(binary % 10 ** setup.digits).padStart(setup.digits, "0")
}
