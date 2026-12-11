import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import { execFile } from "@outer/process-environment/native"

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
} from "node:crypto"
import { fstatSync, readSync } from "node:fs"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  decodeSecretStoreRef,
  RuntimeSecretStoreService,
  type RuntimeSecretStoreServiceApi,
  type SecretStoreGetInput,
  type SecretStoreGetOutput,
  type SecretStoreListInput,
  type SecretStoreRef,
  type SecretStoreRemoveInput,
  type SecretStoreScope,
  type SecretStoreSetInput,
} from "@outer/services/secret-store"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { and, asc, eq, sql } from "drizzle-orm"
import { Effect, Layer, Option, Schema, Semaphore } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import { outerSecretStoreRefs } from "#outer/database/runtime-service-local-schema"
import {
  outerRuntimeRoots,
  durableRuntimePathSegment,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"
import * as Crypto from "@outer/utils/crypto"

const PASSPHRASE_WRAP_SOURCE_KIND = "passphrase.v1" as const
const KMS_WRAP_SOURCE_KIND = "kms.v1" as const

const KEYCHAIN_SERVICE_NAME = "Outer Secret Store"
const ENCRYPTED_SECRET_KEY_FILENAME = "key.base64"
const ENCRYPTED_SECRET_WRAPPED_KEY_FILENAME = "key.wrap.json"
const ENCRYPTED_SECRET_FILE_VERSION = 1
const WRAPPED_SECRET_DEK_ENVELOPE_VERSION = 1
const ENCRYPTED_SECRET_FILE_MODE = 0o600
const AES_256_GCM_KEY_BYTES = 32
const AES_GCM_NONCE_BYTES = 12
const WRAPPED_SECRET_PASSPHRASE_SCRYPT_N = 16_384
const WRAPPED_SECRET_PASSPHRASE_SCRYPT_R = 8
const WRAPPED_SECRET_PASSPHRASE_SCRYPT_P = 1

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))
const EncryptedSecretFileSchema = Schema.Struct({
  version: Schema.Literal(ENCRYPTED_SECRET_FILE_VERSION),
  algorithm: Schema.Literal("aes-256-gcm"),
  iv: NonEmptyString,
  ciphertext: NonEmptyString,
  tag: NonEmptyString,
  updatedAt: NonEmptyString,
})
const decodeEncryptedSecretFile = Schema.decodeUnknownSync(
  Schema.fromJsonString(EncryptedSecretFileSchema),
)

type EncryptedSecretFile = Schema.Schema.Type<typeof EncryptedSecretFileSchema>

const WrappedSecretStoreDekEnvelopeSchema = Schema.Struct({
  version: Schema.Literal(WRAPPED_SECRET_DEK_ENVELOPE_VERSION),
  dekId: NonEmptyString,
  dekAlgorithm: Schema.Literal("AES-256-GCM"),
  wrapGeneration: Schema.Number,
  wrapSource: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal(KMS_WRAP_SOURCE_KIND),
      keyId: NonEmptyString,
      context: Schema.Record(Schema.String, Schema.String),
    }),
    Schema.Struct({
      kind: Schema.Literal(PASSPHRASE_WRAP_SOURCE_KIND),
      kdf: Schema.Literal("scrypt"),
      salt: NonEmptyString,
      n: Schema.Number,
      r: Schema.Number,
      p: Schema.Number,
    }),
  ]),
  wrappedDek: Schema.Struct({
    algorithm: Schema.Union([
      Schema.Literal("AES-256-GCM"),
      Schema.Literal("kms-native"),
    ]),
    nonce: Schema.optional(NonEmptyString),
    ciphertext: NonEmptyString,
    tag: Schema.optional(NonEmptyString),
  }),
  createdAt: NonEmptyString,
  rotatedAt: Schema.optional(NonEmptyString),
})
const decodeWrappedSecretStoreDekEnvelope = Schema.decodeUnknownSync(
  Schema.fromJsonString(WrappedSecretStoreDekEnvelopeSchema),
)

type WrappedSecretStoreDekEnvelope = Schema.Schema.Type<
  typeof WrappedSecretStoreDekEnvelopeSchema
>

type WrappedSecretStoreDekWrapSource =
  WrappedSecretStoreDekEnvelope["wrapSource"]
type WrappedSecretStoreDekPayload = WrappedSecretStoreDekEnvelope["wrappedDek"]

type SecretStoreBackendKind =
  | "macos-keychain"
  | "encrypted-file"
  | "wrapped-encrypted-file"

type SecretStoreValueBackend = {
  readonly kind: SecretStoreBackendKind
  readonly get: (ref: SecretStoreRef) => Effect.Effect<string | null, Error>
  readonly unlock: (refs: ReadonlyArray<SecretStoreRef>) => Effect.Effect<void>
  readonly set: (
    ref: SecretStoreRef,
    value: string,
  ) => Effect.Effect<void, Error>
  readonly remove: (ref: SecretStoreRef) => Effect.Effect<void, Error>
}

type KeychainSecretStoreExec = (
  args: ReadonlyArray<string>,
) => Effect.Effect<string, Error>

type SecretStoreBackendMigrationRefResult =
  | {
      readonly ref: SecretStoreRef
      readonly status: "migrated"
    }
  | {
      readonly ref: SecretStoreRef
      readonly reason: string
      readonly status: "failed"
    }

type SecretStoreBackendMigrationReport = {
  readonly failed: number
  readonly from: "macos-keychain"
  readonly migrated: number
  readonly refs: ReadonlyArray<SecretStoreBackendMigrationRefResult>
  readonly remaining: number
  readonly scanned: number
  readonly to: "encrypted-file"
}

export class SecretStoreBackendMigrationIncompleteError extends Error {
  readonly code = "secret_store_backend_migration_incomplete"
  readonly details: SecretStoreBackendMigrationReport

  constructor(report: SecretStoreBackendMigrationReport) {
    super(
      `Secret-store backend migration left ${report.remaining} ${report.from} ref(s); run secret-store:migrate-backend after resolving the reported failures.`,
    )
    this.details = report
  }
}

function selectDefaultSecretStoreBackendKind(input?: {
  readonly platform?: NodeJS.Platform
  readonly requested?: string
}): SecretStoreBackendKind {
  const requested = input?.requested?.trim()
  if (requested === "wrapped-encrypted-file") return "wrapped-encrypted-file"
  if (requested === "encrypted-file") return "encrypted-file"
  if (
    requested === "macos-keychain" &&
    (input?.platform ?? process.platform) === "darwin"
  ) {
    return "macos-keychain"
  }
  return (input?.platform ?? process.platform) === "darwin"
    ? "macos-keychain"
    : "encrypted-file"
}

export class SecretStoreOperationError extends Error {
  readonly code?: string
  readonly details?: object

  constructor(
    message: string,
    input?: {
      readonly code?: string
      readonly details?: object
    },
  ) {
    super(message)
    this.code = input?.code
    this.details = input?.details
  }
}

function secretStoreError(
  message: string,
  input?: {
    readonly code?: string
    readonly details?: object
  },
) {
  return new SecretStoreOperationError(message, input)
}

const SecretStoreCauseMessage = Schema.Struct({
  message: Schema.String,
})

function toSecretStoreError(error: unknown) {
  const decoded = Schema.decodeUnknownOption(SecretStoreCauseMessage)(error)
  return error instanceof Error
    ? error
    : secretStoreError(
        Option.match(decoded, {
          onNone: () => String(error),
          onSome: ({ message }) => message,
        }),
      )
}

type ParsedSecretRef = {
  readonly ref: SecretStoreRef
  readonly scope: SecretStoreScope
}

function parseSecretRef(ref: string): ParsedSecretRef {
  const decodedRef = decodeSecretStoreRef(ref)
  const slashIndex = decodedRef.indexOf("/")
  return {
    ref: decodedRef,
    scope: decodedRef.slice(0, slashIndex),
  }
}

function listRefsWhere(
  table: typeof outerSecretStoreRefs,
  input: SecretStoreListInput | undefined,
) {
  const filters = [
    ...(input?.scope ? [eq(table.scope, input.scope)] : []),
    ...(input?.prefix
      ? [sql`substr(${table.ref}, 1, ${input.prefix.length}) = ${input.prefix}`]
      : []),
  ]
  return filters.length === 0 ? undefined : and(...filters)
}

const keychainExec: KeychainSecretStoreExec = (args) => {
  return Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        execFile(
          "security",
          [...args],
          {
            env: Effect.runSync(
              makeRuntimeExecutableEnvironmentProjection({
                projectionClass: "kernel_service",
                launchDeclaration: {
                  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
                },
              }),
            ),
            encoding: "utf8",
            maxBuffer: 1024 * 1024,
            timeout: 5000,
          },
          (error, stdout) => {
            if (error) {
              reject(error)
              return
            }
            resolve(stdout)
          },
        )
      }),
    catch: toSecretStoreError,
  })
}

function makeMacOsKeychainSecretStoreBackend(input?: {
  readonly exec?: KeychainSecretStoreExec
}): SecretStoreValueBackend {
  const exec = input?.exec ?? keychainExec
  return {
    kind: "macos-keychain",
    unlock: () => Effect.void,
    get: (ref) =>
      exec([
        "find-generic-password",
        "-s",
        KEYCHAIN_SERVICE_NAME,
        "-a",
        ref,
        "-w",
      ]).pipe(
        Effect.map((value) => value.replace(/\r?\n$/, "")),
        Effect.map((value) => (value.length > 0 ? value : null)),
        Effect.catch(() => Effect.succeed(null)),
      ),
    set: (ref, value) =>
      exec([
        "add-generic-password",
        "-U",
        "-s",
        KEYCHAIN_SERVICE_NAME,
        "-a",
        ref,
        "-w",
        value,
      ]).pipe(Effect.asVoid),
    remove: (ref) =>
      exec([
        "delete-generic-password",
        "-s",
        KEYCHAIN_SERVICE_NAME,
        "-a",
        ref,
      ]).pipe(
        Effect.asVoid,
        Effect.catch(() => Effect.void),
      ),
  }
}

function secretStoreBackendErrorMessage(error: unknown) {
  const decoded = Schema.decodeUnknownOption(SecretStoreCauseMessage)(error)
  return Option.match(decoded, {
    onNone: () => String(error),
    onSome: ({ message }) => message,
  })
}

function encryptedFileSecretStoreRoot(input: {
  readonly path: EffectPath
  readonly roots: ReturnType<typeof outerRuntimeRoots>
}) {
  return input.path.join(input.roots.dataRoot, "secret-store", "encrypted-file")
}

function encryptedSecretHash(text: string) {
  return createHash("sha256").update(text).digest("hex")
}

function encryptedSecretScopeDirectory(input: {
  readonly path: EffectPath
  readonly root: string
  readonly scope: SecretStoreScope
}) {
  return Effect.gen(function* () {
    const scopeSegment = yield* durableRuntimePathSegment(input.scope, "scope")
    return input.path.join(input.root, scopeSegment)
  })
}

function encryptedSecretFilePath(input: {
  readonly path: EffectPath
  readonly root: string
  readonly ref: SecretStoreRef
}) {
  return Effect.gen(function* () {
    const scope = parseSecretRef(input.ref).scope
    const scopeDirectory = yield* encryptedSecretScopeDirectory({
      path: input.path,
      root: input.root,
      scope,
    })
    return input.path.join(
      scopeDirectory,
      `${encryptedSecretHash(input.ref)}.json`,
    )
  })
}

function encryptedSecretKeyPath(input: {
  readonly path: EffectPath
  readonly root: string
}) {
  return input.path.join(input.root, ENCRYPTED_SECRET_KEY_FILENAME)
}

function encryptedSecretWrappedKeyPath(input: {
  readonly path: EffectPath
  readonly root: string
}) {
  return input.path.join(input.root, ENCRYPTED_SECRET_WRAPPED_KEY_FILENAME)
}

function encryptedSecretScopeWrappedKeyPath(input: {
  readonly path: EffectPath
  readonly root: string
  readonly scope: SecretStoreScope
}) {
  return Effect.gen(function* () {
    const scopeDirectory = yield* encryptedSecretScopeDirectory({
      path: input.path,
      root: input.root,
      scope: input.scope,
    })
    return input.path.join(
      scopeDirectory,
      ENCRYPTED_SECRET_WRAPPED_KEY_FILENAME,
    )
  })
}

function decodeSecretDek(input: {
  readonly keyPath: string
  readonly raw: string
}) {
  const key = Buffer.from(input.raw.trim(), "base64")
  if (key.length === AES_256_GCM_KEY_BYTES) return key
  throw secretStoreError(
    `Invalid encrypted secret-store key at ${input.keyPath}; expected ${AES_256_GCM_KEY_BYTES} bytes.`,
    {
      code: "secret_store_invalid_dek",
      details: {
        keyPath: input.keyPath,
        expectedBytes: AES_256_GCM_KEY_BYTES,
        actualBytes: key.length,
      },
    },
  )
}

function ensureEncryptedKey(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly root: string
}) {
  return Effect.gen(function* () {
    const keyPath = encryptedSecretKeyPath(input)
    if (yield* input.fileSystem.exists(keyPath)) {
      const raw = yield* input.fileSystem.readFileString(keyPath)
      return yield* Effect.try({
        try: () => decodeSecretDek({ keyPath, raw }),
        catch: toSecretStoreError,
      })
    }

    const key = randomBytes(AES_256_GCM_KEY_BYTES)
    yield* input.fileSystem.makeDirectory(input.root, { recursive: true })
    yield* input.fileSystem.writeFileString(
      keyPath,
      `${key.toString("base64")}\n`,
      { mode: ENCRYPTED_SECRET_FILE_MODE },
    )
    yield* input.fileSystem.chmod(keyPath, ENCRYPTED_SECRET_FILE_MODE)
    return key
  }).pipe(Effect.mapError(toSecretStoreError))
}

function base64Url(input: Buffer) {
  return input.toString("base64url")
}

function decodeBase64Url(input: {
  readonly field: string
  readonly value: string
}) {
  return Effect.try({
    try: () => Buffer.from(input.value, "base64url"),
    catch: (error) =>
      secretStoreError(`Invalid base64url field ${input.field}.`, {
        code: "secret_store_wrapped_key_invalid",
        details: {
          field: input.field,
          error: secretStoreBackendErrorMessage(error),
        },
      }),
  })
}

function validateSecretDek(input: {
  readonly key: Buffer
  readonly keyPath: string
}) {
  if (input.key.length === AES_256_GCM_KEY_BYTES)
    return Effect.succeed(input.key)
  return Effect.fail(
    secretStoreError(
      `Invalid wrapped secret-store key at ${input.keyPath}; expected ${AES_256_GCM_KEY_BYTES} bytes.`,
      {
        code: "secret_store_invalid_dek",
        details: {
          keyPath: input.keyPath,
          expectedBytes: AES_256_GCM_KEY_BYTES,
          actualBytes: input.key.length,
        },
      },
    ),
  )
}

function secretStoreWrapCredentialMissing(input: {
  readonly source: typeof PASSPHRASE_WRAP_SOURCE_KIND
}) {
  return secretStoreError(
    "Wrapped encrypted-file secret store requires OUTER_SECRET_STORE_WRAP_PASSPHRASE or OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE.",
    {
      code: "secret_store_key_missing",
      details: {
        backend: "wrapped-encrypted-file",
        source: input.source,
      },
    },
  )
}

function validScryptCost(input: {
  readonly n: number
  readonly p: number
  readonly r: number
}) {
  return (
    Number.isInteger(input.n) &&
    input.n > 1 &&
    (input.n & (input.n - 1)) === 0 &&
    Number.isInteger(input.r) &&
    input.r > 0 &&
    Number.isInteger(input.p) &&
    input.p > 0
  )
}

function derivePassphraseKek(input: {
  readonly passphrase: string
  readonly salt: Buffer
  readonly source: Extract<
    WrappedSecretStoreDekWrapSource,
    { readonly kind: typeof PASSPHRASE_WRAP_SOURCE_KIND }
  >
}): Effect.Effect<Buffer, Error> {
  if (!validScryptCost(input.source)) {
    return Effect.fail(
      secretStoreError("Invalid secret-store passphrase KDF parameters.", {
        code: "secret_store_wrapped_key_invalid",
        details: {
          n: input.source.n,
          r: input.source.r,
          p: input.source.p,
        },
      }),
    )
  }
  return Effect.callback<Buffer, Error>((resume) => {
    scrypt(
      input.passphrase,
      input.salt,
      AES_256_GCM_KEY_BYTES,
      {
        N: input.source.n,
        r: input.source.r,
        p: input.source.p,
        maxmem: 64 * 1024 * 1024,
      },
      (error, key) => resume(error ? Effect.fail(error) : Effect.succeed(key)),
    )
  })
}

function wrapDekWithPassphrase(input: {
  readonly dek: Buffer
  readonly passphrase: string
}): Effect.Effect<
  {
    readonly source: Extract<
      WrappedSecretStoreDekWrapSource,
      { readonly kind: typeof PASSPHRASE_WRAP_SOURCE_KIND }
    >
    readonly wrappedDek: WrappedSecretStoreDekPayload
  },
  Error
> {
  const salt = randomBytes(16)
  const source = {
    kind: PASSPHRASE_WRAP_SOURCE_KIND,
    kdf: "scrypt" as const,
    salt: base64Url(salt),
    n: WRAPPED_SECRET_PASSPHRASE_SCRYPT_N,
    r: WRAPPED_SECRET_PASSPHRASE_SCRYPT_R,
    p: WRAPPED_SECRET_PASSPHRASE_SCRYPT_P,
  }
  return derivePassphraseKek({
    passphrase: input.passphrase,
    salt,
    source,
  }).pipe(
    Effect.mapError((error) =>
      secretStoreError("Failed to wrap encrypted-file secret-store DEK.", {
        code: "secret_store_wrapped_key_wrap_failed",
        details: { error: secretStoreBackendErrorMessage(error) },
      }),
    ),
    Effect.flatMap((kek) =>
      Effect.try({
        try: () => {
          const nonce = randomBytes(AES_GCM_NONCE_BYTES)
          const cipher = createCipheriv("aes-256-gcm", kek, nonce)
          const ciphertext = Buffer.concat([
            cipher.update(input.dek),
            cipher.final(),
          ])
          return {
            source,
            wrappedDek: {
              algorithm: "AES-256-GCM" as const,
              nonce: base64Url(nonce),
              ciphertext: base64Url(ciphertext),
              tag: base64Url(cipher.getAuthTag()),
            },
          }
        },
        catch: (error) =>
          secretStoreError("Failed to wrap encrypted-file secret-store DEK.", {
            code: "secret_store_wrapped_key_wrap_failed",
            details: { error: secretStoreBackendErrorMessage(error) },
          }),
      }),
    ),
  )
}

function unwrapDekWithPassphrase(input: {
  readonly envelope: WrappedSecretStoreDekEnvelope
  readonly keyPath: string
  readonly passphrase: string
}): Effect.Effect<Buffer, Error> {
  return Effect.gen(function* () {
    const { wrapSource, wrappedDek } = input.envelope
    if (wrapSource.kind !== PASSPHRASE_WRAP_SOURCE_KIND) {
      return yield* Effect.fail(
        secretStoreError(
          "Wrapped secret-store DEK uses a non-passphrase source.",
          {
            code: "secret_store_wrap_source_mismatch",
            details: {
              envelopeSource: wrapSource.kind,
              configuredSource: PASSPHRASE_WRAP_SOURCE_KIND,
            },
          },
        ),
      )
    }
    if (
      wrappedDek.algorithm !== "AES-256-GCM" ||
      !wrappedDek.nonce ||
      !wrappedDek.tag
    ) {
      return yield* Effect.fail(
        secretStoreError(
          "Invalid passphrase-wrapped secret-store DEK payload.",
          {
            code: "secret_store_wrapped_key_invalid",
            details: {
              algorithm: wrappedDek.algorithm,
              hasNonce: Boolean(wrappedDek.nonce),
              hasTag: Boolean(wrappedDek.tag),
            },
          },
        ),
      )
    }
    const salt = yield* decodeBase64Url({
      field: "wrapSource.salt",
      value: wrapSource.salt,
    })
    const nonce = yield* decodeBase64Url({
      field: "wrappedDek.nonce",
      value: wrappedDek.nonce,
    })
    const ciphertext = yield* decodeBase64Url({
      field: "wrappedDek.ciphertext",
      value: wrappedDek.ciphertext,
    })
    const tag = yield* decodeBase64Url({
      field: "wrappedDek.tag",
      value: wrappedDek.tag,
    })
    const kek = yield* derivePassphraseKek({
      passphrase: input.passphrase,
      salt,
      source: wrapSource,
    }).pipe(
      Effect.mapError((error) =>
        secretStoreError("Failed to unwrap encrypted-file secret-store DEK.", {
          code: "secret_store_wrapped_key_unwrap_failed",
          details: { error: secretStoreBackendErrorMessage(error) },
        }),
      ),
    )
    const key = yield* Effect.try({
      try: () => {
        const decipher = createDecipheriv("aes-256-gcm", kek, nonce)
        decipher.setAuthTag(tag)
        return Buffer.concat([decipher.update(ciphertext), decipher.final()])
      },
      catch: (error) =>
        secretStoreError("Failed to unwrap encrypted-file secret-store DEK.", {
          code: "secret_store_wrapped_key_unwrap_failed",
          details: { error: secretStoreBackendErrorMessage(error) },
        }),
    })
    return yield* validateSecretDek({ key, keyPath: input.keyPath })
  })
}

type SecretStoreDekWrapSource = {
  readonly kind: WrappedSecretStoreDekWrapSource["kind"]
  readonly unwrap: (
    envelope: WrappedSecretStoreDekEnvelope,
    keyPath: string,
  ) => Effect.Effect<Buffer, Error>
  readonly wrap: (input: {
    readonly dek: Buffer
    readonly now: string
  }) => Effect.Effect<
    Pick<
      WrappedSecretStoreDekEnvelope,
      "createdAt" | "dekAlgorithm" | "dekId" | "version" | "wrapGeneration"
    > & {
      readonly wrapSource: WrappedSecretStoreDekWrapSource
      readonly wrappedDek: WrappedSecretStoreDekPayload
    },
    Error
  >
}

type UnwrappedDeks = Map<string, Buffer>

function makePassphraseDekWrapSource(input: {
  readonly passphrase: string
  readonly unwrapped: UnwrappedDeks
}): SecretStoreDekWrapSource {
  return {
    kind: PASSPHRASE_WRAP_SOURCE_KIND,
    unwrap: (envelope, keyPath) => {
      const derivedFrom = encryptedSecretHash(
        JSON.stringify([
          input.passphrase,
          envelope.wrapSource,
          envelope.wrappedDek,
        ]),
      )
      const kept = input.unwrapped.get(derivedFrom)
      return kept === undefined
        ? unwrapDekWithPassphrase({
            envelope,
            keyPath,
            passphrase: input.passphrase,
          }).pipe(
            Effect.tap((dek) =>
              Effect.sync(() => input.unwrapped.set(derivedFrom, dek)),
            ),
          )
        : Effect.succeed(kept)
    },
    wrap: ({ dek, now }) =>
      wrapDekWithPassphrase({ dek, passphrase: input.passphrase }).pipe(
        Effect.map(({ source, wrappedDek }) => ({
          version: WRAPPED_SECRET_DEK_ENVELOPE_VERSION,
          dekId: `dek:${crypto.randomUUID()}`,
          dekAlgorithm: "AES-256-GCM" as const,
          wrapGeneration: 1,
          wrapSource: source,
          wrappedDek,
          createdAt: now,
        })),
      ),
  }
}

function makeUnavailableKmsDekWrapSource(input?: {
  readonly keyId?: string
}): SecretStoreDekWrapSource {
  const unavailable = () =>
    Effect.fail(
      secretStoreError(
        "KMS secret-store DEK wrap source is selected but no KMS/control-plane unwrap provider is configured in this runtime.",
        {
          code: "secret_store_kms_wrap_source_unavailable",
          details: {
            backend: "wrapped-encrypted-file",
            source: KMS_WRAP_SOURCE_KIND,
            ...(input?.keyId ? { keyId: input.keyId } : {}),
          },
        },
      ),
    )
  return {
    kind: KMS_WRAP_SOURCE_KIND,
    unwrap: unavailable,
    wrap: unavailable,
  }
}

const INHERITED_DESCRIPTOR_FILE = /^\/dev\/fd\/(?<descriptor>\d+)$/u

function readPassphraseFile(input: {
  readonly fileSystem: EffectFileSystem
  readonly file: string
}) {
  const descriptor = INHERITED_DESCRIPTOR_FILE.exec(input.file)?.groups
    ?.descriptor
  if (descriptor === undefined)
    return input.fileSystem.readFileString(input.file)
  return Effect.try({
    try: () => {
      const inherited = Number(descriptor)
      const bytes = Buffer.alloc(fstatSync(inherited).size)
      const read = readSync(inherited, bytes, 0, bytes.length, 0)
      return bytes.subarray(0, read).toString("utf8")
    },
    catch: toSecretStoreError,
  })
}

function readPassphraseCredential(input: {
  readonly fileSystem: EffectFileSystem
}) {
  return Effect.gen(function* () {
    const direct = process.env.OUTER_SECRET_STORE_WRAP_PASSPHRASE
    if (direct && direct.length > 0) return direct

    const passphraseFile =
      process.env.OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE?.trim()
    if (passphraseFile && passphraseFile.length > 0) {
      const fromFile = yield* readPassphraseFile({
        fileSystem: input.fileSystem,
        file: passphraseFile,
      })
      const normalized = fromFile.replace(/\r?\n$/, "")
      if (normalized.length > 0) return normalized
    }

    return yield* Effect.fail(
      secretStoreWrapCredentialMissing({ source: PASSPHRASE_WRAP_SOURCE_KIND }),
    )
  }).pipe(Effect.mapError(toSecretStoreError))
}

function resolveDekWrapSource(input: {
  readonly envelope?: WrappedSecretStoreDekEnvelope
  readonly fileSystem: EffectFileSystem
  readonly unwrapped?: UnwrappedDeks
}): Effect.Effect<SecretStoreDekWrapSource, Error> {
  return Effect.gen(function* () {
    const configured = process.env.OUTER_SECRET_STORE_WRAP_SOURCE?.trim()
    const envelopeSource = input.envelope?.wrapSource.kind
    const kind =
      configured && configured.length > 0
        ? configured
        : (envelopeSource ?? PASSPHRASE_WRAP_SOURCE_KIND)

    if (envelopeSource && kind !== envelopeSource) {
      return yield* Effect.fail(
        secretStoreError(
          "Configured secret-store wrap source does not match the envelope source.",
          {
            code: "secret_store_wrap_source_mismatch",
            details: {
              configuredSource: kind,
              envelopeSource,
            },
          },
        ),
      )
    }

    if (kind === PASSPHRASE_WRAP_SOURCE_KIND) {
      const passphrase = yield* readPassphraseCredential({
        fileSystem: input.fileSystem,
      })
      return makePassphraseDekWrapSource({
        passphrase,
        unwrapped: input.unwrapped ?? new Map(),
      })
    }

    if (kind === KMS_WRAP_SOURCE_KIND) {
      return makeUnavailableKmsDekWrapSource({
        keyId:
          input.envelope?.wrapSource.kind === KMS_WRAP_SOURCE_KIND
            ? input.envelope.wrapSource.keyId
            : process.env.OUTER_SECRET_STORE_KMS_KEY_ID,
      })
    }

    return yield* Effect.fail(
      secretStoreError(`Unsupported secret-store wrap source "${kind}".`, {
        code: "secret_store_wrap_source_unsupported",
        details: { source: kind },
      }),
    )
  })
}

function writeWrappedSecretDekEnvelope(input: {
  readonly envelope: WrappedSecretStoreDekEnvelope
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly root: string
  readonly wrapPath: string
}) {
  return Effect.gen(function* () {
    yield* input.fileSystem.makeDirectory(input.root, { recursive: true })
    const tempPath = `${input.wrapPath}.${process.pid}.${crypto.randomUUID()}.tmp`
    yield* Effect.gen(function* () {
      yield* input.fileSystem.writeFileString(
        tempPath,
        `${JSON.stringify(input.envelope, null, 2)}\n`,
        { mode: ENCRYPTED_SECRET_FILE_MODE },
      )
      yield* input.fileSystem.chmod(tempPath, ENCRYPTED_SECRET_FILE_MODE)
      yield* input.fileSystem.rename(tempPath, input.wrapPath)
      yield* input.fileSystem.chmod(input.wrapPath, ENCRYPTED_SECRET_FILE_MODE)
    }).pipe(
      Effect.onError(() =>
        input.fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore),
      ),
    )
  }).pipe(Effect.mapError(toSecretStoreError))
}

function encryptedSecretStoreHasCiphertexts(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly root: string
}): Effect.Effect<boolean, Error> {
  return Effect.gen(function* () {
    if (!(yield* input.fileSystem.exists(input.root))) return false
    const entries = yield* input.fileSystem.readDirectory(input.root)
    for (const entry of entries) {
      if (
        entry === ENCRYPTED_SECRET_KEY_FILENAME ||
        entry === ENCRYPTED_SECRET_WRAPPED_KEY_FILENAME
      ) {
        continue
      }
      const entryPath = input.path.join(input.root, entry)
      const stat = yield* input.fileSystem.stat(entryPath).pipe(Effect.option)
      if (Option.isNone(stat)) continue
      if (stat.value.type === "File" && entry.endsWith(".json")) return true
      if (stat.value.type === "Directory") {
        const childEntries = yield* input.fileSystem
          .readDirectory(entryPath)
          .pipe(Effect.catch(() => Effect.succeed(new Array<string>())))
        if (childEntries.some((child) => child.endsWith(".json"))) return true
      }
    }
    return false
  }).pipe(Effect.mapError(toSecretStoreError))
}

function ensureWrappedEncryptedKey(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly root: string
}) {
  return Effect.gen(function* () {
    const keyPath = encryptedSecretKeyPath(input)
    const wrapPath = encryptedSecretWrappedKeyPath(input)
    const hasWrappedKey = yield* input.fileSystem.exists(wrapPath)
    const hasPlaintextKey = yield* input.fileSystem.exists(keyPath)

    if (hasWrappedKey && hasPlaintextKey) {
      return yield* Effect.fail(
        secretStoreError(
          "Encrypted-file secret store has both key.wrap.json and key.base64; refusing silent plaintext fallback.",
          {
            code: "secret_store_wrapped_key_plaintext_conflict",
            details: { keyPath, wrapPath },
          },
        ),
      )
    }

    if (hasWrappedKey) {
      const raw = yield* input.fileSystem.readFileString(wrapPath)
      const envelope = yield* Effect.try({
        try: () => decodeWrappedSecretStoreDekEnvelope(raw),
        catch: toSecretStoreError,
      })
      const source = yield* resolveDekWrapSource({
        envelope,
        fileSystem: input.fileSystem,
      })
      return yield* source.unwrap(envelope, wrapPath)
    }

    if (hasPlaintextKey) {
      const raw = yield* input.fileSystem.readFileString(keyPath)
      const key = yield* Effect.try({
        try: () => decodeSecretDek({ keyPath, raw }),
        catch: toSecretStoreError,
      })
      const source = yield* resolveDekWrapSource({
        fileSystem: input.fileSystem,
      })
      const envelope = yield* source.wrap({
        dek: key,
        now: new Date().toISOString(),
      })
      yield* writeWrappedSecretDekEnvelope({
        envelope,
        fileSystem: input.fileSystem,
        path: input.path,
        root: input.root,
        wrapPath,
      })
      yield* input.fileSystem.remove(keyPath, { force: true })
      return key
    }

    if (yield* encryptedSecretStoreHasCiphertexts(input)) {
      return yield* Effect.fail(
        secretStoreError(
          "Encrypted-file secret store contains ciphertexts but no DEK envelope; refusing to generate a replacement key.",
          {
            code: "secret_store_wrapped_key_missing",
            details: { keyPath, wrapPath },
          },
        ),
      )
    }

    const source = yield* resolveDekWrapSource({
      fileSystem: input.fileSystem,
    })
    const key = randomBytes(AES_256_GCM_KEY_BYTES)
    const envelope = yield* source.wrap({
      dek: key,
      now: new Date().toISOString(),
    })
    yield* writeWrappedSecretDekEnvelope({
      envelope,
      fileSystem: input.fileSystem,
      path: input.path,
      root: input.root,
      wrapPath,
    })
    return key
  }).pipe(Effect.mapError(toSecretStoreError))
}

function readWrappedSecretDekEnvelope(input: {
  readonly fileSystem: EffectFileSystem
  readonly keyPath: string
}) {
  return Effect.gen(function* () {
    const raw = yield* input.fileSystem.readFileString(input.keyPath)
    return yield* Effect.try({
      try: () => decodeWrappedSecretStoreDekEnvelope(raw),
      catch: toSecretStoreError,
    })
  })
}

function unwrapWrappedSecretDekEnvelope(input: {
  readonly envelopePath: string
  readonly fileSystem: EffectFileSystem
  readonly unwrapped?: UnwrappedDeks
}) {
  return Effect.gen(function* () {
    const envelope = yield* readWrappedSecretDekEnvelope({
      fileSystem: input.fileSystem,
      keyPath: input.envelopePath,
    })
    const source = yield* resolveDekWrapSource({
      envelope,
      fileSystem: input.fileSystem,
      unwrapped: input.unwrapped,
    })
    return yield* source.unwrap(envelope, input.envelopePath)
  })
}

function encryptedSecretScopeCiphertextFiles(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly scopeDirectory: string
}): Effect.Effect<ReadonlyArray<string>, Error> {
  return Effect.gen(function* () {
    const entries = yield* input.fileSystem
      .readDirectory(input.scopeDirectory)
      .pipe(Effect.catch(() => Effect.succeed(new Array<string>())))
    const files: string[] = []
    for (const entry of entries) {
      if (
        entry === ENCRYPTED_SECRET_KEY_FILENAME ||
        entry === ENCRYPTED_SECRET_WRAPPED_KEY_FILENAME ||
        !entry.endsWith(".json")
      ) {
        continue
      }
      const entryPath = input.path.join(input.scopeDirectory, entry)
      const stat = yield* input.fileSystem.stat(entryPath).pipe(Effect.option)
      if (Option.isSome(stat) && stat.value.type === "File") {
        files.push(entryPath)
      }
    }
    return files.sort()
  }).pipe(Effect.mapError(toSecretStoreError))
}

function encryptedSecretStoreScopeDirectories(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly root: string
}): Effect.Effect<ReadonlyArray<string>, Error> {
  return Effect.gen(function* () {
    if (!(yield* input.fileSystem.exists(input.root))) return []
    const entries = yield* input.fileSystem.readDirectory(input.root)
    const directories: string[] = []
    for (const entry of entries) {
      if (
        entry === ENCRYPTED_SECRET_KEY_FILENAME ||
        entry === ENCRYPTED_SECRET_WRAPPED_KEY_FILENAME
      ) {
        continue
      }
      const entryPath = input.path.join(input.root, entry)
      const stat = yield* input.fileSystem.stat(entryPath).pipe(Effect.option)
      if (Option.isSome(stat) && stat.value.type === "Directory") {
        directories.push(entryPath)
      }
    }
    return directories.sort()
  }).pipe(Effect.mapError(toSecretStoreError))
}

function migrateEncryptedSecretFileToScopeKey(input: {
  readonly filePath: string
  readonly fileSystem: EffectFileSystem
  readonly globalKey: Buffer
  readonly path: EffectPath
  readonly scopeKey: Buffer
}) {
  return Effect.gen(function* () {
    const raw = yield* input.fileSystem.readFileString(input.filePath)
    const decoded = yield* Effect.try({
      try: () => decodeEncryptedSecretFile(raw),
      catch: toSecretStoreError,
    })
    const scopedPlaintext = yield* Effect.try({
      try: () => decryptSecret({ key: input.scopeKey, file: decoded }),
      catch: toSecretStoreError,
    }).pipe(Effect.option)
    if (Option.isSome(scopedPlaintext)) return

    const globalPlaintext = yield* Effect.try({
      try: () => decryptSecret({ key: input.globalKey, file: decoded }),
      catch: (error) =>
        secretStoreError(
          "Secret ciphertext could not be decrypted by either the scope DEK or the legacy global DEK.",
          {
            code: "secret_store_scope_migration_decrypt_failed",
            details: {
              filePath: input.filePath,
              error: secretStoreBackendErrorMessage(error),
            },
          },
        ),
    })
    yield* writeEncryptedSecretFile({
      file: encryptSecret({
        key: input.scopeKey,
        value: globalPlaintext,
        updatedAt: new Date().toISOString(),
      }),
      filePath: input.filePath,
      fileSystem: input.fileSystem,
      path: input.path,
    })
  })
}

function ensureEncryptedSecretScopeKey(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly scope: SecretStoreScope
  readonly scopeKeyPath: string
}) {
  return Effect.gen(function* () {
    if (yield* input.fileSystem.exists(input.scopeKeyPath)) {
      return yield* unwrapWrappedSecretDekEnvelope({
        envelopePath: input.scopeKeyPath,
        fileSystem: input.fileSystem,
      })
    }
    const source = yield* resolveDekWrapSource({
      fileSystem: input.fileSystem,
    })
    const key = randomBytes(AES_256_GCM_KEY_BYTES)
    const envelope = yield* source.wrap({
      dek: key,
      now: new Date().toISOString(),
    })
    yield* writeWrappedSecretDekEnvelope({
      envelope,
      fileSystem: input.fileSystem,
      path: input.path,
      root: input.path.dirname(input.scopeKeyPath),
      wrapPath: input.scopeKeyPath,
    })
    return key
  })
}

function migrateGlobalEncryptedKeyToScopeKeys(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly root: string
}) {
  return Effect.gen(function* () {
    const globalKeyPath = encryptedSecretKeyPath(input)
    const globalWrappedKeyPath = encryptedSecretWrappedKeyPath(input)
    const hasGlobalPlaintextKey = yield* input.fileSystem.exists(globalKeyPath)
    const hasGlobalWrappedKey =
      yield* input.fileSystem.exists(globalWrappedKeyPath)
    if (!hasGlobalPlaintextKey && !hasGlobalWrappedKey) return

    const globalKey = yield* ensureWrappedEncryptedKey(input)
    const scopeDirectories = yield* encryptedSecretStoreScopeDirectories(input)
    for (const scopeDirectory of scopeDirectories) {
      const scopeKeyPath = input.path.join(
        scopeDirectory,
        ENCRYPTED_SECRET_WRAPPED_KEY_FILENAME,
      )
      const scope = scopeDirectory.slice(input.root.length + 1)
      const scopeKey = yield* ensureEncryptedSecretScopeKey({
        fileSystem: input.fileSystem,
        path: input.path,
        scope,
        scopeKeyPath,
      })
      const files = yield* encryptedSecretScopeCiphertextFiles({
        fileSystem: input.fileSystem,
        path: input.path,
        scopeDirectory,
      })
      for (const filePath of files) {
        yield* migrateEncryptedSecretFileToScopeKey({
          filePath,
          fileSystem: input.fileSystem,
          globalKey,
          path: input.path,
          scopeKey,
        })
      }
    }

    yield* input.fileSystem.remove(globalKeyPath, { force: true })
    yield* input.fileSystem.remove(globalWrappedKeyPath, { force: true })
  }).pipe(Effect.mapError(toSecretStoreError))
}

function encryptedSecretScopeHasCiphertexts(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly scopeDirectory: string
}) {
  return encryptedSecretScopeCiphertextFiles(input).pipe(
    Effect.map((files) => files.length > 0),
  )
}

function ensureWrappedEncryptedKeyForRef(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly ref: SecretStoreRef
  readonly root: string
  readonly unwrapped: UnwrappedDeks
}) {
  return Effect.gen(function* () {
    const scope = parseSecretRef(input.ref).scope
    const scopeDirectory = yield* encryptedSecretScopeDirectory({
      path: input.path,
      root: input.root,
      scope,
    })
    const scopeKeyPath = yield* encryptedSecretScopeWrappedKeyPath({
      path: input.path,
      root: input.root,
      scope,
    })

    yield* migrateGlobalEncryptedKeyToScopeKeys(input)

    if (yield* input.fileSystem.exists(scopeKeyPath)) {
      return yield* unwrapWrappedSecretDekEnvelope({
        envelopePath: scopeKeyPath,
        fileSystem: input.fileSystem,
        unwrapped: input.unwrapped,
      })
    }

    if (
      yield* encryptedSecretScopeHasCiphertexts({
        fileSystem: input.fileSystem,
        path: input.path,
        scopeDirectory,
      })
    ) {
      return yield* Effect.fail(
        secretStoreError(
          "Encrypted-file secret scope contains ciphertexts but no scope DEK envelope; refusing to generate a replacement key.",
          {
            code: "secret_store_scope_key_missing",
            details: {
              scope,
              scopeKeyPath,
            },
          },
        ),
      )
    }

    return yield* ensureEncryptedSecretScopeKey({
      fileSystem: input.fileSystem,
      path: input.path,
      scope,
      scopeKeyPath,
    })
  }).pipe(Effect.mapError(toSecretStoreError))
}

function encryptSecret(input: {
  readonly key: Buffer
  readonly value: string
  readonly updatedAt: string
}): EncryptedSecretFile {
  const iv = randomBytes(AES_GCM_NONCE_BYTES)
  const cipher = createCipheriv("aes-256-gcm", input.key, iv)
  const ciphertext = Buffer.concat([
    cipher.update(input.value, "utf8"),
    cipher.final(),
  ])
  return {
    version: ENCRYPTED_SECRET_FILE_VERSION,
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    updatedAt: input.updatedAt,
  }
}

function decryptSecret(input: {
  readonly key: Buffer
  readonly file: EncryptedSecretFile
}) {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    input.key,
    Buffer.from(input.file.iv, "base64"),
  )
  decipher.setAuthTag(Buffer.from(input.file.tag, "base64"))
  return Buffer.concat([
    decipher.update(Buffer.from(input.file.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8")
}

function writeEncryptedSecretFile(input: {
  readonly file: EncryptedSecretFile
  readonly filePath: string
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
}) {
  return Effect.gen(function* () {
    yield* input.fileSystem.makeDirectory(input.path.dirname(input.filePath), {
      recursive: true,
    })
    const tempPath = `${input.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
    yield* Effect.gen(function* () {
      yield* input.fileSystem.writeFileString(
        tempPath,
        `${JSON.stringify(input.file, null, 2)}\n`,
        { mode: ENCRYPTED_SECRET_FILE_MODE },
      )
      yield* input.fileSystem.chmod(tempPath, ENCRYPTED_SECRET_FILE_MODE)
      yield* input.fileSystem.rename(tempPath, input.filePath)
      yield* input.fileSystem.chmod(input.filePath, ENCRYPTED_SECRET_FILE_MODE)
    }).pipe(
      Effect.onError(() =>
        input.fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore),
      ),
    )
  }).pipe(Effect.mapError(toSecretStoreError))
}

function makeFileSecretStoreBackend(input: {
  readonly ensureKey: (input: {
    readonly fileSystem: EffectFileSystem
    readonly path: EffectPath
    readonly ref: SecretStoreRef
    readonly root: string
    readonly unwrapped: UnwrappedDeks
  }) => Effect.Effect<Buffer, Error, Crypto.Crypto>
  readonly kind: Extract<
    SecretStoreBackendKind,
    "encrypted-file" | "wrapped-encrypted-file"
  >
  readonly root: string
}): Effect.Effect<
  SecretStoreValueBackend,
  never,
  Crypto.Crypto | EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const unwrapped: UnwrappedDeks = new Map()
    const keyOnce = Semaphore.makeUnsafe(1)
    const keyOf = (ref: SecretStoreRef) =>
      keyOnce.withPermit(
        input
          .ensureKey({
            fileSystem,
            path,
            ref,
            root: input.root,
            unwrapped,
          })
          .pipe(Effect.provideService(Crypto.Crypto, crypto)),
      )
    return {
      kind: input.kind,
      unlock: (refs) =>
        Effect.forEach(
          new Map(refs.map((ref) => [parseSecretRef(ref).scope, ref])).values(),
          (ref) =>
            Effect.gen(function* () {
              const filePath = yield* encryptedSecretFilePath({
                path,
                root: input.root,
                ref,
              }).pipe(Effect.provideService(Crypto.Crypto, crypto))
              if (yield* fileSystem.exists(filePath)) yield* keyOf(ref)
            }).pipe(Effect.ignore),
          { discard: true },
        ),
      get: (ref) =>
        Effect.gen(function* () {
          const filePath = yield* encryptedSecretFilePath({
            path,
            root: input.root,
            ref,
          }).pipe(Effect.provideService(Crypto.Crypto, crypto))
          if (!(yield* fileSystem.exists(filePath))) return null
          const key = yield* keyOf(ref)
          const raw = yield* fileSystem.readFileString(filePath)
          const decoded = yield* Effect.try({
            try: () => decodeEncryptedSecretFile(raw),
            catch: toSecretStoreError,
          })
          return yield* Effect.try({
            try: () => decryptSecret({ key, file: decoded }),
            catch: toSecretStoreError,
          })
        }).pipe(Effect.mapError(toSecretStoreError)),
      set: (ref, value) =>
        Effect.gen(function* () {
          const filePath = yield* encryptedSecretFilePath({
            path,
            root: input.root,
            ref,
          }).pipe(Effect.provideService(Crypto.Crypto, crypto))
          const key = yield* keyOf(ref)
          const encrypted = encryptSecret({
            key,
            value,
            updatedAt: new Date().toISOString(),
          })
          yield* writeEncryptedSecretFile({
            file: encrypted,
            filePath,
            fileSystem,
            path,
          })
        }).pipe(Effect.mapError(toSecretStoreError)),
      remove: (ref) =>
        Effect.gen(function* () {
          const filePath = yield* encryptedSecretFilePath({
            path,
            root: input.root,
            ref,
          }).pipe(Effect.provideService(Crypto.Crypto, crypto))
          yield* fileSystem.remove(filePath, { force: true })
        }).pipe(Effect.mapError(toSecretStoreError)),
    }
  })
}

function makeEncryptedFileSecretStoreBackend(input: {
  readonly root: string
}): Effect.Effect<
  SecretStoreValueBackend,
  never,
  Crypto.Crypto | EffectFileSystem | EffectPath
> {
  return makeFileSecretStoreBackend({
    ensureKey: ensureEncryptedKey,
    kind: "encrypted-file",
    root: input.root,
  })
}

function makeWrappedEncryptedFileSecretStoreBackend(input: {
  readonly root: string
}): Effect.Effect<
  SecretStoreValueBackend,
  never,
  Crypto.Crypto | EffectFileSystem | EffectPath
> {
  return makeFileSecretStoreBackend({
    ensureKey: ensureWrappedEncryptedKeyForRef,
    kind: "wrapped-encrypted-file",
    root: input.root,
  })
}

function makeDefaultSecretStoreBackend(input: {
  readonly path: EffectPath
  readonly roots: ReturnType<typeof outerRuntimeRoots>
}) {
  const kind = selectDefaultSecretStoreBackendKind({
    requested: process.env.OUTER_SECRET_STORE_BACKEND,
  })
  if (kind === "macos-keychain") {
    return Effect.succeed(makeMacOsKeychainSecretStoreBackend())
  }
  if (kind === "wrapped-encrypted-file") {
    return makeWrappedEncryptedFileSecretStoreBackend({
      root: encryptedFileSecretStoreRoot(input),
    })
  }
  return makeEncryptedFileSecretStoreBackend({
    root: encryptedFileSecretStoreRoot(input),
  })
}

function secretStoreRefsForBackend(input: {
  readonly backend: SecretStoreBackendKind
  readonly sqlite: SqliteGatewayDatabaseService
}) {
  return input.sqlite.db
    .select({
      ref: outerSecretStoreRefs.ref,
      scope: outerSecretStoreRefs.scope,
      updatedAt: outerSecretStoreRefs.updatedAt,
    })
    .from(outerSecretStoreRefs)
    .where(eq(outerSecretStoreRefs.backend, input.backend))
    .orderBy(asc(outerSecretStoreRefs.ref))
    .all()
    .pipe(Effect.mapError(toSecretStoreError))
}

function secretStoreMigrateBackend(input: {
  readonly from: "macos-keychain"
  readonly sourceBackend?: SecretStoreValueBackend
  readonly targetBackend?: SecretStoreValueBackend
  readonly to: "encrypted-file"
}): Effect.Effect<
  SecretStoreBackendMigrationReport,
  Error,
  Crypto.Crypto | EffectFileSystem | EffectPath | SqliteGatewayDatabase
> {
  return Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const path = yield* Path
    const roots = outerRuntimeRoots(path)
    const sourceBackend =
      input.sourceBackend ?? makeMacOsKeychainSecretStoreBackend()
    const targetBackend =
      input.targetBackend ??
      (yield* makeEncryptedFileSecretStoreBackend({
        root: encryptedFileSecretStoreRoot({ path, roots }),
      }))
    const rows = yield* secretStoreRefsForBackend({
      backend: input.from,
      sqlite,
    })
    const refs: SecretStoreBackendMigrationRefResult[] = []

    for (const row of rows) {
      const ref = parseSecretRef(row.ref).ref
      const result = yield* Effect.gen(function* () {
        const value = yield* sourceBackend.get(ref)
        if (value === null) {
          return yield* Effect.fail(
            secretStoreError(`Source backend has no value for ref "${ref}".`, {
              code: "secret_store_source_value_missing",
            }),
          )
        }
        yield* targetBackend.set(ref, value)
        yield* sqlite.db
          .update(outerSecretStoreRefs)
          .set({
            backend: input.to,
            updatedAt: new Date().toISOString(),
          })
          .where(
            and(
              eq(outerSecretStoreRefs.ref, ref),
              eq(outerSecretStoreRefs.backend, input.from),
            ),
          )
          .run()
          .pipe(Effect.mapError(toSecretStoreError))
        return yield* sourceBackend.remove(ref)
      }).pipe(
        Effect.as({
          ref,
          status: "migrated" as const,
        }),
        Effect.catch((error) =>
          Effect.succeed({
            ref,
            reason: secretStoreBackendErrorMessage(error),
            status: "failed" as const,
          }),
        ),
      )
      refs.push(result)
    }

    const remaining = (yield* secretStoreRefsForBackend({
      backend: input.from,
      sqlite,
    })).length
    const failed = refs.filter((ref) => ref.status === "failed").length
    return {
      failed,
      from: input.from,
      migrated: refs.length - failed,
      refs,
      remaining,
      scanned: rows.length,
      to: input.to,
    }
  })
}

export function secretStoreMigrateBackendOrFail(input: {
  readonly from: "macos-keychain"
  readonly sourceBackend?: SecretStoreValueBackend
  readonly targetBackend?: SecretStoreValueBackend
  readonly to: "encrypted-file"
}): Effect.Effect<
  SecretStoreBackendMigrationReport,
  Error,
  Crypto.Crypto | EffectFileSystem | EffectPath | SqliteGatewayDatabase
> {
  return secretStoreMigrateBackend(input).pipe(
    Effect.flatMap((report) =>
      report.remaining > 0
        ? Effect.fail(new SecretStoreBackendMigrationIncompleteError(report))
        : Effect.succeed(report),
    ),
  )
}

function makeSecretStoreApi(input: {
  readonly sqlite: SqliteGatewayDatabaseService
  readonly backend: SecretStoreValueBackend
}): RuntimeSecretStoreServiceApi {
  const db = input.sqlite.db
  const kept = new Map<
    SecretStoreRef,
    { readonly updatedAt: string; readonly value: string }
  >()

  return {
    get: (
      request: SecretStoreGetInput,
    ): Effect.Effect<SecretStoreGetOutput, Error> =>
      Effect.gen(function* () {
        const { ref } = parseSecretRef(request.ref)
        const row = yield* db
          .select({ updatedAt: outerSecretStoreRefs.updatedAt })
          .from(outerSecretStoreRefs)
          .where(eq(outerSecretStoreRefs.ref, ref))
          .get()
          .pipe(Effect.mapError(toSecretStoreError))
        const held = kept.get(ref)
        if (row !== undefined && held?.updatedAt === row.updatedAt)
          return { ref, value: held.value }
        const value = yield* input.backend.get(ref)
        if (value === null) return null
        if (row !== undefined)
          kept.set(ref, { updatedAt: row.updatedAt, value })
        return { ref, value }
      }),
    set: (request: SecretStoreSetInput) =>
      Effect.gen(function* () {
        const { ref, scope } = parseSecretRef(request.ref)
        const updatedAt = new Date().toISOString()
        kept.delete(ref)
        yield* input.backend.set(ref, request.value)
        yield* db
          .insert(outerSecretStoreRefs)
          .values({
            ref,
            scope,
            backend: input.backend.kind,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: outerSecretStoreRefs.ref,
            set: {
              scope,
              backend: input.backend.kind,
              updatedAt,
            },
          })
          .run()
          .pipe(Effect.mapError(toSecretStoreError))
      }),
    remove: (request: SecretStoreRemoveInput) =>
      Effect.gen(function* () {
        const { ref } = parseSecretRef(request.ref)
        kept.delete(ref)
        yield* input.backend.remove(ref)
        yield* db
          .delete(outerSecretStoreRefs)
          .where(eq(outerSecretStoreRefs.ref, ref))
          .run()
          .pipe(Effect.mapError(toSecretStoreError))
      }),
    listRefs: (request?: SecretStoreListInput) =>
      Effect.gen(function* () {
        const where = listRefsWhere(outerSecretStoreRefs, request)
        const base = db
          .select({
            ref: outerSecretStoreRefs.ref,
            scope: outerSecretStoreRefs.scope,
            updatedAt: outerSecretStoreRefs.updatedAt,
          })
          .from(outerSecretStoreRefs)
        return yield* (where === undefined ? base : base.where(where))
          .orderBy(asc(outerSecretStoreRefs.ref))
          .all()
      }).pipe(Effect.mapError(toSecretStoreError)),
  }
}

export const outerSecretStoreServiceLayer = Layer.effect(
  RuntimeSecretStoreService,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const path = yield* Path
    const heldSubstrate = yield* Effect.serviceOption(SubstrateLeaseService)
    const roots = outerRuntimeRoots(
      path,
      Option.isSome(heldSubstrate)
        ? { substrateRoot: heldSubstrate.value.hold.substrateRoot }
        : undefined,
    )
    const backend = yield* makeDefaultSecretStoreBackend({ path, roots })
    yield* secretStoreRefsForBackend({ backend: backend.kind, sqlite }).pipe(
      Effect.flatMap((rows) => backend.unlock(rows.map((row) => row.ref))),
      Effect.ignore,
      Effect.forkScoped,
    )
    return RuntimeSecretStoreService.of(
      makeSecretStoreApi({
        sqlite,
        backend,
      }),
    )
  }),
).pipe(Layer.provide(BunFileSystem.layer), Layer.provide(BunPath.layer))
