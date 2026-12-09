import { Effect, Schema } from "effect"

const HASH_VERSION = "pbkdf2-sha256-v1"
const SALT_BYTES = 16
const KEY_BYTES = 32
const ITERATIONS = 120_000

const StoredPasswordHashSchema = Schema.Struct({
  version: Schema.Literal(HASH_VERSION),
  iterations: Schema.Number,
  saltHex: Schema.String,
  keyHex: Schema.String,
})

type StoredPasswordHash = Schema.Schema.Type<typeof StoredPasswordHashSchema>

function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) {
    return null
  }
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

function randomSalt(): Uint8Array {
  const salt = new Uint8Array(SALT_BYTES)
  crypto.getRandomValues(salt)
  return salt
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  return copy.buffer
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!
  }
  return difference === 0
}

export class PasswordRefused extends Schema.TaggedError<PasswordRefused>()(
  "PasswordRefused",
  {
    code: Schema.Literal("password_invalid"),
    message: Schema.String,
  },
) {}

export function checkUserPassword(
  rawPassword: string,
): Effect.Effect<string, PasswordRefused> {
  return rawPassword.length < 1 || rawPassword.length > 1024
    ? Effect.fail(
        new PasswordRefused({
          code: "password_invalid",
          message: "The password must be 1 to 1,024 characters.",
        }),
      )
    : Effect.succeed(rawPassword)
}

function serializeStoredPasswordHash(hash: StoredPasswordHash): string {
  return [
    hash.version,
    String(hash.iterations),
    hash.saltHex,
    hash.keyHex,
  ].join("$")
}

function decodeStoredPasswordHash(input: string): StoredPasswordHash | null {
  const [version, iterations, saltHex, keyHex] = input.trim().split("$", 4)
  if (!version || !iterations || !saltHex || !keyHex) return null
  const iterationsNumber = Number(iterations)
  if (!Number.isSafeInteger(iterationsNumber) || iterationsNumber < 1) {
    return null
  }
  try {
    return Schema.decodeUnknownSync(StoredPasswordHashSchema)({
      version,
      iterations: iterationsNumber,
      saltHex,
      keyHex,
    })
  } catch {
    return null
  }
}

function derivePasswordKey(input: {
  readonly password: string
  readonly salt: Uint8Array
  readonly iterations: number
}): Effect.Effect<ArrayBuffer> {
  return Effect.promise(async () => {
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(input.password),
      "PBKDF2",
      false,
      ["deriveBits"],
    )
    return await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: bytesToArrayBuffer(input.salt),
        iterations: input.iterations,
      },
      keyMaterial,
      KEY_BYTES * 8,
    )
  })
}

export function hashUserPassword(
  rawPassword: string,
): Effect.Effect<string, PasswordRefused> {
  return Effect.gen(function* () {
    const password = yield* checkUserPassword(rawPassword)
    const salt = randomSalt()
    const key = yield* derivePasswordKey({
      password,
      salt,
      iterations: ITERATIONS,
    })
    return serializeStoredPasswordHash({
      version: HASH_VERSION,
      iterations: ITERATIONS,
      saltHex: bytesToHex(salt),
      keyHex: bytesToHex(key),
    })
  })
}

export function verifyUserPassword(input: {
  readonly rawPassword: string
  readonly passwordHash: string
}): Effect.Effect<boolean> {
  return Effect.gen(function* () {
    const stored = decodeStoredPasswordHash(input.passwordHash)
    if (!stored) return false
    const salt = hexToBytes(stored.saltHex)
    const expected = hexToBytes(stored.keyHex)
    if (!salt || !expected) return false
    const password = yield* checkUserPassword(input.rawPassword)
    const candidate = new Uint8Array(
      yield* derivePasswordKey({
        password,
        salt,
        iterations: stored.iterations,
      }),
    )
    return constantTimeEqual(candidate, expected)
  }).pipe(Effect.catch(() => Effect.succeed(false)))
}
