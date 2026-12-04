import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { randomBytes } from "node:crypto"
import * as os from "node:os"
import {
  type ComputerCapability,
  ComputerCapabilitySchema,
  type ComputerId,
  type ComputerIdentity,
  ComputerIdentitySchema,
  ComputerIdSchema,
  type ComputerPlatform,
  ComputerPlatformSchema,
} from "@outer/gate/contracts/computer-identity"
import { Config, Effect, Option, Schema } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const COMPUTER_IDENTITY_DIRECTORY = "data"
export const COMPUTER_IDENTITY_FILENAME = "computer.identity.json"
export const COMPUTER_KEY_FILENAME = "computer.key.json"

export const LocalComputerIdentityError = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type LocalComputerIdentityError = Schema.Schema.Type<
  typeof LocalComputerIdentityError
>

const decodeLocalComputerIdentityError = Schema.decodeUnknownSync(
  LocalComputerIdentityError,
)
const decodeComputerIdentityJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ComputerIdentitySchema),
)
const encodeComputerIdentityJson = Schema.encodeEffect(
  Schema.fromJsonString(ComputerIdentitySchema),
)
const decodeComputerId = Schema.decodeUnknownEffect(ComputerIdSchema)
const decodeComputerPlatform = Schema.decodeUnknownSync(ComputerPlatformSchema)
const decodeComputerCapability = Schema.decodeUnknownSync(
  ComputerCapabilitySchema,
)

export function localComputerIdentityError(
  code: string,
  message: string,
  details?: GatewayRecord,
): LocalComputerIdentityError {
  return decodeLocalComputerIdentityError({
    code,
    message,
    ...(details ? { details } : {}),
  })
}

function mapIdentityError(code: string, message: string) {
  return (error: GatewayUnknownValue): LocalComputerIdentityError =>
    localComputerIdentityError(code, message, {
      error: String(error),
      cause: error,
    })
}

function identityPathFor(
  path: EffectPath,
  substrateRoot: string,
  identityRoot?: string,
): string {
  return path.join(
    identityRoot
      ? path.resolve(identityRoot)
      : path.join(path.resolve(substrateRoot), COMPUTER_IDENTITY_DIRECTORY),
    COMPUTER_IDENTITY_FILENAME,
  )
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  )
}

function mintComputerId(
  randomBytesSource: () => Uint8Array = () => randomBytes(16),
): Effect.Effect<ComputerId, LocalComputerIdentityError> {
  return Effect.gen(function* () {
    const bytes = yield* Effect.sync(randomBytesSource).pipe(
      Effect.mapError(
        mapIdentityError(
          "computer_identity_random_failed",
          "Unable to mint a local computer id.",
        ),
      ),
    )
    if (bytes.byteLength < 16) {
      return yield* Effect.fail(
        localComputerIdentityError(
          "computer_identity_random_failed",
          "Local computer id randomness must contain at least 128 bits.",
          { byteLength: bytes.byteLength },
        ),
      )
    }
    return yield* decodeComputerId(
      `computer_${bytesToHex(bytes.subarray(0, 16))}`,
    ).pipe(
      Effect.mapError(
        mapIdentityError(
          "computer_identity_invalid",
          "Minted local computer id failed schema validation.",
        ),
      ),
    )
  })
}

export function inferLocalComputerPlatform(
  platform: NodeJS.Platform = os.platform(),
  hosted = false,
): ComputerPlatform {
  if (hosted) return decodeComputerPlatform("hosted-linux")
  if (platform === "darwin") return decodeComputerPlatform("macos")
  if (platform === "win32") return decodeComputerPlatform("windows")
  if (platform === "linux") return decodeComputerPlatform("linux")
  return decodeComputerPlatform("local-dev")
}

export function inferLocalComputerCapabilities(): ReadonlyArray<ComputerCapability> {
  return [decodeComputerCapability("gateway")]
}

export const ProvisionedComputerPlace = {
  computerId: "OUTER_COMPUTER_ID",
  displayName: "OUTER_COMPUTER_DISPLAY_NAME",
  approverKey: "OUTER_PAIRING_APPROVER_KEY",
  bootContract: "OUTER_BOOT_ENV_CONTRACT",
} as const

export const BOOT_CONTRACT_MODES = [
  "default",
  "hosted",
  "hosted-compose",
  "self-host",
] as const
export type BootContractMode = (typeof BOOT_CONTRACT_MODES)[number]

export function bootContractMode(
  contract: string | undefined,
): BootContractMode {
  const declared = contract?.trim().toLowerCase()
  if (declared === "hosted") return "hosted"
  if (declared === "hosted-compose") return "hosted-compose"
  if (declared === "self-host" || declared === "selfhost") return "self-host"
  return "default"
}

export function isHostedBootContract(contract: string): boolean {
  const mode = bootContractMode(contract)
  return mode === "hosted" || mode === "hosted-compose"
}

const provisionedComputer = Effect.gen(function* () {
  const declared = (name: string) =>
    Config.String(name).pipe(
      Config.option,
      Config.map((value) =>
        value.pipe(
          Option.map((text) => text.trim()),
          Option.filter((text) => text !== ""),
        ),
      ),
    )
  const computerId = yield* declared(ProvisionedComputerPlace.computerId)
  const displayName = yield* declared(ProvisionedComputerPlace.displayName)
  const bootContract = yield* declared(ProvisionedComputerPlace.bootContract)
  return {
    computerId: Option.isSome(computerId)
      ? Option.some(yield* decodeComputerId(computerId.value))
      : Option.none<ComputerId>(),
    displayName,
    hosted: Option.exists(bootContract, isHostedBootContract),
  }
}).pipe(
  Effect.mapError(
    mapIdentityError(
      "computer_identity_provisioning_invalid",
      "The provisioned computer declaration is not valid.",
    ),
  ),
)

export function substrateLeaseHolderIdForComputerIdentity(
  identity: Pick<ComputerIdentity, "computerId">,
): string {
  return `gateway@${identity.computerId}`
}

export interface LocalComputerIdentityOptions {
  readonly substrateRoot: string
  /** Configured logical data root; defaults to `<substrateRoot>/data`. */
  readonly identityRoot?: string
  readonly displayName?: string
  readonly platform?: ComputerPlatform
  readonly now?: () => string
  readonly randomBytes?: () => Uint8Array
}

const identitiesRead = new Map<string, ComputerIdentity>()

export function readLocalComputerIdentity(options: {
  readonly substrateRoot: string
  readonly identityRoot?: string
}): Effect.Effect<
  ComputerIdentity | undefined,
  LocalComputerIdentityError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const identityPath = identityPathFor(
      path,
      options.substrateRoot,
      options.identityRoot,
    )
    const known = identitiesRead.get(identityPath)
    if (known !== undefined) return known
    const exists = yield* fileSystem
      .exists(identityPath)
      .pipe(
        Effect.mapError(
          mapIdentityError(
            "computer_identity_io_failed",
            "Unable to inspect the local computer identity document.",
          ),
        ),
      )
    if (!exists) return undefined
    const content = yield* fileSystem
      .readFileString(identityPath)
      .pipe(
        Effect.mapError(
          mapIdentityError(
            "computer_identity_io_failed",
            "Unable to read the local computer identity document.",
          ),
        ),
      )
    const identity = yield* decodeComputerIdentityJson(content).pipe(
      Effect.mapError(
        mapIdentityError(
          "computer_identity_invalid",
          "The local computer identity document is not decodable.",
        ),
      ),
    )
    identitiesRead.set(identityPath, identity)
    return identity
  })
}

const localHostName = () => os.hostname() || "gateway"

function writeLocalComputerIdentity(
  options: LocalComputerIdentityOptions,
  identity: ComputerIdentity,
): Effect.Effect<
  ComputerIdentity,
  LocalComputerIdentityError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const identityPath = identityPathFor(
      path,
      options.substrateRoot,
      options.identityRoot,
    )
    const identityDirectory = path.dirname(identityPath)
    const content = yield* encodeComputerIdentityJson(identity).pipe(
      Effect.mapError(
        mapIdentityError(
          "computer_identity_invalid",
          "Unable to encode the local computer identity document.",
        ),
      ),
    )

    yield* fileSystem
      .makeDirectory(identityDirectory, { recursive: true })
      .pipe(
        Effect.mapError(
          mapIdentityError(
            "computer_identity_io_failed",
            "Unable to create the local computer identity directory.",
          ),
        ),
      )
    const tempPath = path.join(
      identityDirectory,
      `${COMPUTER_IDENTITY_FILENAME}.${crypto.randomUUID()}.tmp`,
    )
    yield* fileSystem
      .writeFileString(tempPath, content)
      .pipe(
        Effect.mapError(
          mapIdentityError(
            "computer_identity_io_failed",
            "Unable to write the local computer identity document.",
          ),
        ),
      )
    yield* fileSystem
      .rename(tempPath, identityPath)
      .pipe(
        Effect.mapError(
          mapIdentityError(
            "computer_identity_io_failed",
            "Unable to replace the local computer identity document.",
          ),
        ),
        Effect.ensuring(
          fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore),
        ),
      )
    identitiesRead.set(identityPath, identity)
    return identity
  })
}

export function loadOrCreateLocalComputerIdentity(
  options: LocalComputerIdentityOptions,
): Effect.Effect<
  ComputerIdentity,
  LocalComputerIdentityError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const existing = yield* readLocalComputerIdentity({
      substrateRoot: options.substrateRoot,
      ...(options.identityRoot ? { identityRoot: options.identityRoot } : {}),
    })
    const provisioned = yield* provisionedComputer
    const now = options.now?.() ?? new Date().toISOString()
    if (existing) {
      if (
        Option.isSome(provisioned.computerId) &&
        provisioned.computerId.value !== existing.computerId
      )
        return yield* Effect.fail(
          localComputerIdentityError(
            "computer_identity_provisioning_mismatch",
            "This computer already holds a different computer identity than the one it was provisioned with.",
            {
              provisioned: provisioned.computerId.value,
              held: existing.computerId,
            },
          ),
        )
      if (
        Option.isSome(provisioned.displayName) ||
        existing.displayName !== `Outer ${localHostName()}`
      )
        return existing
      const renamed = {
        ...existing,
        displayName: localHostName(),
        updatedAt: now,
      }
      return yield* writeLocalComputerIdentity(options, renamed).pipe(
        Effect.orElseSucceed(() => renamed),
      )
    }

    const platform =
      options.platform ??
      inferLocalComputerPlatform(os.platform(), provisioned.hosted)
    const identity = yield* Schema.decodeUnknownEffect(ComputerIdentitySchema)({
      computerId: Option.isSome(provisioned.computerId)
        ? provisioned.computerId.value
        : yield* mintComputerId(options.randomBytes),
      displayName:
        options.displayName ??
        Option.getOrElse(provisioned.displayName, localHostName),
      platform,
      capabilities: [...inferLocalComputerCapabilities()],
      createdAt: now,
      updatedAt: now,
    }).pipe(
      Effect.mapError(
        mapIdentityError(
          "computer_identity_invalid",
          "Unable to create a schema-valid local computer identity.",
        ),
      ),
    )
    return yield* writeLocalComputerIdentity(options, identity)
  })
}
