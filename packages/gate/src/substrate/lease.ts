import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import type { Database } from "bun:sqlite"
import * as os from "node:os"
import type { ComputerId } from "@outer/gate/contracts/computer-identity"
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
import * as BunPath from "@effect/platform-bun/BunPath"
import type { Scope } from "effect"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import {
  type LocalComputerIdentityError,
  loadOrCreateLocalComputerIdentity,
  substrateLeaseHolderIdForComputerIdentity,
} from "./computer-identity.js"
import {
  liveLegacyLeaseHolder,
  removeLegacyLeaseFiles,
} from "./legacy-lease.js"
import { fileErrorDetails, readGatewayPointerEpoch } from "./pointer.js"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const GATEWAY_LOCK_FILENAME = "gateway.lock"

export const GATEWAY_ALREADY_RUNNING = "gateway_already_running"

export const EARLIER_GATEWAY_RUNNING = "earlier_gateway_running"

const GATEWAY_LOCK_WAIT_MS = 2_000

export const SubstrateLeaseError = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type SubstrateLeaseError = Schema.Schema.Type<typeof SubstrateLeaseError>

const decodeLeaseError = Schema.decodeUnknownSync(SubstrateLeaseError)

export function substrateLeaseError(
  code: string,
  message: string,
  details?: GatewayRecord,
): SubstrateLeaseError {
  return decodeLeaseError({
    code,
    message,
    ...(details ? { details } : {}),
  })
}

export interface SubstrateLeaseHold {
  readonly substrateRoot: string
  readonly identityRoot: string | undefined
  readonly lockPath: string
  readonly epoch: number
  readonly holderId: string
  readonly holderPid: number
  readonly computerId: ComputerId
}

export interface SubstrateLeaseServiceApi {
  readonly hold: SubstrateLeaseHold
}

export class SubstrateLeaseService extends EffectContext.Service<
  SubstrateLeaseService,
  SubstrateLeaseServiceApi
>()("@outer/gate/SubstrateLeaseService") {}

export interface SubstrateLeaseOptions {
  readonly substrateRoot: string
  readonly identityRoot?: string
}

export function defaultSubstrateLeaseHolderId(computerId: ComputerId): string
export function defaultSubstrateLeaseHolderId(): string
export function defaultSubstrateLeaseHolderId(computerId?: ComputerId): string {
  return computerId
    ? substrateLeaseHolderIdForComputerIdentity({ computerId })
    : `gateway@${os.hostname()}`
}

function mapComputerIdentityLeaseError(
  error: LocalComputerIdentityError,
): SubstrateLeaseError {
  return substrateLeaseError(error.code, error.message, error.details)
}

export function defaultSubstrateLeaseHolder(options: {
  readonly substrateRoot: string
  readonly identityRoot?: string
}): Effect.Effect<
  { readonly holderId: string; readonly computerId: ComputerId },
  SubstrateLeaseError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const identity = yield* loadOrCreateLocalComputerIdentity({
      substrateRoot: options.substrateRoot,
      ...(options.identityRoot ? { identityRoot: options.identityRoot } : {}),
    }).pipe(Effect.mapError(mapComputerIdentityLeaseError))
    return {
      holderId: defaultSubstrateLeaseHolderId(identity.computerId),
      computerId: identity.computerId,
    }
  })
}

function mapLeaseError(code: string, message: string) {
  return (error: GatewayUnknownValue): SubstrateLeaseError =>
    substrateLeaseError(code, message, fileErrorDetails(error))
}

function lockIsBusy(cause: GatewayUnknownValue): boolean {
  return (
    Predicate.hasProperty(cause, "code") &&
    (cause.code === "SQLITE_BUSY" ||
      (Predicate.hasProperty(cause, "errno") && cause.errno === 5))
  )
}

function alreadyRunning(substrateRoot: string): SubstrateLeaseError {
  return substrateLeaseError(
    GATEWAY_ALREADY_RUNNING,
    `Outer is already running on ${substrateRoot}. Stop that Gateway before starting another one on the same data.`,
    { substrateRoot },
  )
}

type LockFileIdentity = {
  readonly dev: bigint
  readonly ino: bigint | undefined
}

function lockFileIdentity(
  fileSystem: EffectFileSystem,
  lockPath: string,
): Effect.Effect<LockFileIdentity, SubstrateLeaseError> {
  return fileSystem.stat(lockPath).pipe(
    Effect.map((info) => ({
      dev: info.dev,
      ino: Option.getOrUndefined(info.ino),
    })),
    Effect.mapError(
      mapLeaseError(
        "gateway_lock_io_failed",
        "Unable to inspect the Gateway lock file.",
      ),
    ),
  )
}

function ensureLockFile(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly lockPath: string
}): Effect.Effect<LockFileIdentity, SubstrateLeaseError> {
  return Effect.gen(function* () {
    yield* input.fileSystem
      .makeDirectory(input.path.dirname(input.lockPath), { recursive: true })
      .pipe(
        Effect.mapError(
          mapLeaseError(
            "gateway_lock_io_failed",
            "Unable to create the runtime root.",
          ),
        ),
      )
    yield* input.fileSystem
      .writeFile(input.lockPath, new Uint8Array(), { flag: "a", mode: 0o600 })
      .pipe(
        Effect.mapError(
          mapLeaseError(
            "gateway_lock_io_failed",
            "Unable to create the Gateway lock file.",
          ),
        ),
      )
    return yield* lockFileIdentity(input.fileSystem, input.lockPath)
  })
}

function openExclusive(
  substrateRoot: string,
  lockPath: string,
  waitMs: number,
): Effect.Effect<Database, SubstrateLeaseError> {
  const lockFailed = (cause: GatewayUnknownValue) =>
    substrateLeaseError(
      "gateway_lock_failed",
      "Unable to take the Gateway lock.",
      { lockPath, ...fileErrorDetails(cause) },
    )
  return Effect.tryPromise({
    try: () => import("bun:sqlite"),
    catch: lockFailed,
  }).pipe(
    Effect.flatMap((sqlite) =>
      Effect.try({
        try: () => {
          const database = new sqlite.Database(lockPath)
          try {
            database.run(`PRAGMA busy_timeout = ${waitMs}`)
            database.run("PRAGMA journal_mode = OFF")
            database.run("BEGIN EXCLUSIVE")
            return database
          } catch (cause) {
            database.close()
            throw cause
          }
        },
        catch: (cause) =>
          lockIsBusy(cause) ? alreadyRunning(substrateRoot) : lockFailed(cause),
      }),
    ),
  )
}

function lockHeldElsewhere(
  lockPath: string,
): Effect.Effect<boolean, SubstrateLeaseError> {
  const readFailed = (cause: GatewayUnknownValue) =>
    substrateLeaseError(
      "gateway_lock_io_failed",
      "Unable to read the Gateway lock.",
      { lockPath, ...fileErrorDetails(cause) },
    )
  return Effect.tryPromise({
    try: () => import("bun:sqlite"),
    catch: readFailed,
  }).pipe(
    Effect.flatMap((sqlite) =>
      Effect.try({
        try: () => {
          const database = new sqlite.Database(lockPath, { readonly: true })
          try {
            database.run("PRAGMA busy_timeout = 0")
            database.query("SELECT count(*) FROM sqlite_master").get()
            return false
          } finally {
            database.close()
          }
        },
        catch: (cause): GatewayUnknownValue => cause,
      }).pipe(
        Effect.catch((cause) =>
          lockIsBusy(cause)
            ? Effect.succeed(true)
            : Effect.fail(readFailed(cause)),
        ),
      ),
    ),
  )
}

function closeLock(database: Database) {
  return Effect.sync(() => database.close())
}

export function acquireGatewayLock(options: {
  readonly substrateRoot: string
}): Effect.Effect<
  { readonly lockPath: string },
  SubstrateLeaseError,
  EffectFileSystem | EffectPath | Scope.Scope
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const substrateRoot = path.resolve(options.substrateRoot)
    const lockPath = path.join(substrateRoot, GATEWAY_LOCK_FILENAME)
    const before = yield* ensureLockFile({ fileSystem, path, lockPath })
    yield* Effect.acquireRelease(
      openExclusive(substrateRoot, lockPath, GATEWAY_LOCK_WAIT_MS),
      closeLock,
    )
    const after = yield* lockFileIdentity(fileSystem, lockPath)
    if (before.dev !== after.dev || before.ino !== after.ino) {
      return yield* Effect.fail(
        substrateLeaseError(
          "gateway_lock_replaced",
          "The Gateway lock file was replaced while it was being taken, so another Gateway may be using this data. Start Outer again.",
          { lockPath },
        ),
      )
    }
    return { lockPath }
  })
}

export function probeGatewayLock(options: {
  readonly substrateRoot: string
}): Effect.Effect<
  "free" | "held",
  SubstrateLeaseError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const substrateRoot = path.resolve(options.substrateRoot)
    const lockPath = path.join(substrateRoot, GATEWAY_LOCK_FILENAME)
    const exists = yield* fileSystem
      .exists(lockPath)
      .pipe(
        Effect.mapError(
          mapLeaseError(
            "gateway_lock_io_failed",
            "Unable to inspect the Gateway lock file.",
          ),
        ),
      )
    if (!exists) return "free" as const
    return (yield* lockHeldElsewhere(lockPath)) ? "held" : "free"
  })
}

export function earlierGatewayRunning(input: {
  readonly substrateRoot: string
  readonly pid: number
}): SubstrateLeaseError {
  return substrateLeaseError(
    EARLIER_GATEWAY_RUNNING,
    `An earlier Outer is still running on ${input.substrateRoot} as process ${input.pid}. Quit it, then start Outer again.`,
    { substrateRoot: input.substrateRoot, pid: input.pid },
  )
}

export function acquireSubstrateLease(
  options: SubstrateLeaseOptions,
): Effect.Effect<
  SubstrateLeaseServiceApi,
  SubstrateLeaseError,
  EffectFileSystem | EffectPath | Scope.Scope
> {
  return acquireCheckedSubstrateLease(options, Effect.void).pipe(
    Effect.map(({ lease }) => lease),
  )
}

export function acquireCheckedSubstrateLease<A, E, R>(
  options: SubstrateLeaseOptions,
  check: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const path = yield* Path
    const substrateRoot = path.resolve(options.substrateRoot)
    const identityRoot = options.identityRoot
      ? path.resolve(options.identityRoot)
      : undefined
    const { lockPath } = yield* acquireGatewayLock({ substrateRoot })
    const legacyHolder = yield* liveLegacyLeaseHolder({ substrateRoot })
    if (legacyHolder !== undefined)
      return yield* Effect.fail(
        earlierGatewayRunning({ substrateRoot, pid: legacyHolder.pid }),
      )
    const checked = yield* check
    yield* removeLegacyLeaseFiles({ substrateRoot }).pipe(
      Effect.mapError(
        mapLeaseError(
          "gateway_lock_io_failed",
          "Unable to remove the earlier Outer's lease files from the runtime root.",
        ),
      ),
    )
    const holder = yield* defaultSubstrateLeaseHolder({
      substrateRoot,
      ...(identityRoot ? { identityRoot } : {}),
    })
    const previousEpoch = yield* readGatewayPointerEpoch({ substrateRoot })
    const hold: SubstrateLeaseHold = {
      substrateRoot,
      identityRoot,
      lockPath,
      epoch: previousEpoch ?? 1,
      holderId: holder.holderId,
      holderPid: process.pid,
      computerId: holder.computerId,
    }
    return { lease: { hold }, checked }
  })
}

export function substrateLeaseLayer(
  options: SubstrateLeaseOptions,
): Layer.Layer<SubstrateLeaseService, SubstrateLeaseError> {
  return Layer.effect(
    SubstrateLeaseService,
    acquireSubstrateLease(options),
  ).pipe(Layer.provide(BunFileSystem.layer), Layer.provide(BunPath.layer))
}
