import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  type GatewayHostLifetime,
  type GatewayHostRegistration,
  type GatewayHostReleaseIdentity,
  GatewayPointerDocument,
  GATEWAY_HOST_REGISTRATION_SCHEMA_VERSION,
} from "@outer/gate/host"
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
import * as BunPath from "@effect/platform-bun/BunPath"
import { Effect, Layer, Option, Predicate, Schema } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import type { SubstrateLeaseHold } from "./lease.js"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const PositiveInt = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const HttpUrlString = Schema.Trim.check(
  Schema.isPattern(/^https?:\/\/[^\s/?#]+[^\s]*$/),
)

export const GATEWAY_POINTER_FILENAME = "gateway.pointer"

export const GATEWAY_POINTER_STALE = "gateway_pointer_stale"

export const GatewayPointerError = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type GatewayPointerError = Schema.Schema.Type<typeof GatewayPointerError>

const decodePointerError = Schema.decodeUnknownSync(GatewayPointerError)

export function gatewayPointerError(
  code: string,
  message: string,
  details?: GatewayRecord,
): GatewayPointerError {
  return decodePointerError({
    code,
    message,
    ...(details ? { details } : {}),
  })
}

const decodePublishUrl = Schema.decodeUnknownEffect(HttpUrlString)
const decodePointerDocumentJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayPointerDocument),
)
const decodePreviousPointerJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ epoch: PositiveInt, instanceId: NonEmptyString }),
  ),
)
const encodePointerDocumentJson = Schema.encodeEffect(
  Schema.fromJsonString(GatewayPointerDocument),
)

function systemCodeOf(
  error: GatewayUnknownValue,
  depth = 0,
): string | undefined {
  if (depth > 8 || !Predicate.isObject(error)) return undefined
  return "code" in error && Predicate.isString(error.code)
    ? error.code
    : systemCodeOf(error["cause"], depth + 1)
}

export function fileErrorDetails(error: GatewayUnknownValue): GatewayRecord {
  const systemCode = systemCodeOf(error)
  return {
    error: String(error),
    ...(systemCode === undefined ? {} : { code: systemCode }),
  }
}

function mapPointerError(code: string, message: string) {
  return (error: GatewayUnknownValue): GatewayPointerError =>
    gatewayPointerError(code, message, fileErrorDetails(error))
}

export function gatewayPointerUrlForServer(server: {
  readonly host: string
  readonly port: number
}): string {
  const host =
    server.host === "0.0.0.0" || server.host === "::" || server.host === ""
      ? "127.0.0.1"
      : server.host
  const formattedHost = host.includes(":") ? `[${host}]` : host
  return `http://${formattedHost}:${server.port}`
}

function pointerPathFor(path: EffectPath, substrateRoot: string): string {
  return path.join(path.resolve(substrateRoot), GATEWAY_POINTER_FILENAME)
}

function writePointerDocument(
  fileSystem: EffectFileSystem,
  path: EffectPath,
  pointerPath: string,
  document: GatewayPointerDocument,
): Effect.Effect<void, GatewayPointerError> {
  return Effect.gen(function* () {
    const content = yield* encodePointerDocumentJson(document).pipe(
      Effect.mapError(
        mapPointerError(
          "gateway_pointer_document_invalid",
          "Unable to encode the gateway pointer document.",
        ),
      ),
    )
    yield* fileSystem
      .makeDirectory(path.dirname(pointerPath), { recursive: true })
      .pipe(
        Effect.mapError(
          mapPointerError(
            "gateway_pointer_io_failed",
            "Unable to create the substrate root.",
          ),
        ),
      )
    const tempPointerPath = path.join(
      path.dirname(pointerPath),
      `${path.basename(pointerPath)}.${crypto.randomUUID()}.tmp`,
    )
    yield* fileSystem
      .writeFileString(tempPointerPath, content)
      .pipe(
        Effect.mapError(
          mapPointerError(
            "gateway_pointer_io_failed",
            "Unable to write the gateway pointer document.",
          ),
        ),
      )
    yield* fileSystem
      .rename(tempPointerPath, pointerPath)
      .pipe(
        Effect.mapError(
          mapPointerError(
            "gateway_pointer_io_failed",
            "Unable to replace the gateway pointer document.",
          ),
        ),
        Effect.ensuring(
          fileSystem
            .remove(tempPointerPath, { force: true })
            .pipe(Effect.ignore),
        ),
      )
  })
}

function readPointerText(
  fileSystem: EffectFileSystem,
  pointerPath: string,
): Effect.Effect<string | undefined, GatewayPointerError> {
  return Effect.gen(function* () {
    const exists = yield* fileSystem
      .exists(pointerPath)
      .pipe(
        Effect.mapError(
          mapPointerError(
            "gateway_pointer_io_failed",
            "Unable to inspect the gateway pointer document.",
          ),
        ),
      )
    if (!exists) return undefined
    return yield* fileSystem
      .readFileString(pointerPath)
      .pipe(
        Effect.mapError(
          mapPointerError(
            "gateway_pointer_io_failed",
            "Unable to read the gateway pointer document.",
          ),
        ),
      )
  })
}

export function readGatewayPointer(options: {
  readonly substrateRoot: string
}): Effect.Effect<
  GatewayPointerDocument | undefined,
  GatewayPointerError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const text = yield* readPointerText(
      fileSystem,
      pointerPathFor(path, options.substrateRoot),
    )
    if (text === undefined) return undefined
    return Option.getOrUndefined(decodePointerDocumentJson(text))
  })
}

function readPreviousPointer(options: { readonly substrateRoot: string }) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const text = yield* readPointerText(
      fileSystem,
      pointerPathFor(path, options.substrateRoot),
    )
    if (text === undefined) return undefined
    return Option.getOrUndefined(decodePreviousPointerJson(text))
  })
}

export function readGatewayPointerEpoch(options: {
  readonly substrateRoot: string
}): Effect.Effect<
  number | undefined,
  GatewayPointerError,
  EffectFileSystem | EffectPath
> {
  return readPreviousPointer(options).pipe(
    Effect.map((previous) => previous?.epoch),
  )
}

export function publishGatewayPointer(options: {
  readonly substrateRoot: string
  readonly url: string
  readonly registration: {
    readonly identity: GatewayHostReleaseIdentity
    readonly instanceId: string
    readonly lifetime: GatewayHostLifetime
  }
  readonly hold: Pick<
    SubstrateLeaseHold,
    "epoch" | "holderId" | "holderPid" | "computerId"
  >
}): Effect.Effect<
  GatewayPointerDocument,
  GatewayPointerError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const url = yield* decodePublishUrl(options.url).pipe(
      Effect.mapError(
        mapPointerError(
          "gateway_pointer_request_invalid",
          "Invalid gateway pointer address.",
        ),
      ),
    )
    const substrateRoot = path.resolve(options.substrateRoot)
    const previous = yield* readPreviousPointer({ substrateRoot })
    const updatedAt = yield* Effect.sync(() => new Date().toISOString())
    const document: GatewayPointerDocument = {
      schemaVersion: GATEWAY_HOST_REGISTRATION_SCHEMA_VERSION,
      version: 3,
      url,
      identity: options.registration.identity,
      instanceId: options.registration.instanceId,
      successorOfInstanceId: previous?.instanceId ?? null,
      epoch: options.hold.epoch,
      readiness: "ready",
      lifetime: options.registration.lifetime,
      holderId: options.hold.holderId,
      computerId: options.hold.computerId,
      pid: options.hold.holderPid,
      updatedAt,
    }
    yield* writePointerDocument(
      fileSystem,
      path,
      pointerPathFor(path, substrateRoot),
      document,
    )
    return document
  })
}

export function invalidateGatewayPointer(options: {
  readonly substrateRoot: string
  readonly instanceId: string
}): Effect.Effect<
  GatewayPointerDocument,
  GatewayPointerError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const substrateRoot = path.resolve(options.substrateRoot)
    const existing = yield* readGatewayPointer({ substrateRoot })
    if (!existing || existing.instanceId !== options.instanceId) {
      return yield* Effect.fail(
        gatewayPointerError(
          GATEWAY_POINTER_STALE,
          "The Gateway pointer no longer belongs to this exact runtime instance.",
          {
            substrateRoot,
            instanceId: options.instanceId,
            pointerInstanceId: existing?.instanceId,
          },
        ),
      )
    }
    const document: GatewayPointerDocument = {
      ...existing,
      readiness: "terminated",
      updatedAt: yield* Effect.sync(() => new Date().toISOString()),
    }
    yield* writePointerDocument(
      fileSystem,
      path,
      pointerPathFor(path, substrateRoot),
      document,
    )
    return document
  })
}

export function gatewayHostRegistrationFromPointer(
  pointer: GatewayPointerDocument,
): GatewayHostRegistration {
  return {
    schemaVersion: pointer.schemaVersion,
    url: pointer.url,
    identity: pointer.identity,
    instanceId: pointer.instanceId,
    successorOfInstanceId: pointer.successorOfInstanceId,
    epoch: pointer.epoch,
    readiness: pointer.readiness,
    lifetime: pointer.lifetime,
  }
}

const pointerPlatformLayer = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

export function loadGatewayPointer(
  substrateRoot: string,
): Promise<GatewayPointerDocument | null> {
  return Effect.runPromise(
    readGatewayPointer({ substrateRoot }).pipe(
      Effect.map((document) => document ?? null),
      Effect.provide(pointerPlatformLayer),
    ),
  )
}
