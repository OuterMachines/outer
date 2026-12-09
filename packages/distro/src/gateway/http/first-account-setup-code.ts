import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"

export const FIRST_ACCOUNT_SETUP_CODE_HEADER = "x-outer-setup-code"
const FIRST_ACCOUNT_SETUP_CODE_FILE = "first-account-setup-code"

const setupCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const setupCodeGroupLength = 4
const setupCodeGroups = 2

const platform = Layer.mergeAll(
  NodeCrypto.layer,
  BunFileSystem.layer,
  BunPath.layer,
)
const encoder = new TextEncoder()

const setupCodePath = (runtimeRoot?: string) =>
  Effect.gen(function* () {
    const path = yield* Path
    return path.join(
      runtimeRoot ?? outerRuntimeRoots(path).root,
      FIRST_ACCOUNT_SETUP_CODE_FILE,
    )
  })

const generateSetupCode = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto
  const characters: Array<string> = []
  for (let index = 0; index < setupCodeGroups * setupCodeGroupLength; index++) {
    const position = yield* crypto.randomIntBetween(
      0,
      setupCodeAlphabet.length,
      { halfOpen: true },
    )
    characters.push(setupCodeAlphabet[position] ?? "A")
  }
  return Array.from({ length: setupCodeGroups }, (_, group) =>
    characters
      .slice(group * setupCodeGroupLength, (group + 1) * setupCodeGroupLength)
      .join(""),
  ).join("-")
})

function canonicalSetupCode(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "")
}

const digest = (value: string) =>
  Crypto.Crypto.use((crypto) =>
    crypto.digest("SHA-256", encoder.encode(canonicalSetupCode(value))),
  )

function sameBytes(left: Uint8Array, right: Uint8Array) {
  let difference = left.length ^ right.length
  for (let index = 0; index < left.length; index++)
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  return difference === 0
}

export const readFirstAccountSetupCode = (runtimeRoot?: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const file = yield* setupCodePath(runtimeRoot)
    if (!(yield* fileSystem.exists(file))) return null
    const code = (yield* fileSystem.readFileString(file)).trim()
    return code === "" ? null : code
  }).pipe(
    Effect.orElseSucceed(() => null),
    Effect.provide(platform),
  )

export const issueFirstAccountSetupCode = Effect.gen(function* () {
  const existing = yield* readFirstAccountSetupCode()
  if (existing !== null) return existing
  const fileSystem = yield* FileSystem
  const file = yield* setupCodePath()
  const code = yield* generateSetupCode
  yield* fileSystem.writeFileString(file, `${code}\n`, { mode: 0o600 })
  return code
}).pipe(Effect.provide(platform))

export const acceptFirstAccountSetupCode = (provided: string | undefined) =>
  Effect.gen(function* () {
    const offered = provided?.trim()
    if (!offered) return false
    const expected = yield* readFirstAccountSetupCode()
    if (expected === null) return false
    return sameBytes(yield* digest(expected), yield* digest(offered))
  }).pipe(
    Effect.orElseSucceed(() => false),
    Effect.provide(platform),
  )

export const retireFirstAccountSetupCode = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  yield* fileSystem.remove(yield* setupCodePath(), { force: true })
}).pipe(Effect.ignore, Effect.provide(platform))
