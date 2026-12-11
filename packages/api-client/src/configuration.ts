import { ApiBrokerTransport } from "#api-client/transport"
import { Result } from "effect"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import {
  API_CLIENT_MAX_CREDENTIAL_BYTES,
  ApiConnectionSchema,
  ApiCredentialSchema,
  type ApiConnection,
} from "#api-client/contracts"
import { apiClientError } from "#api-client/errors"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"

export const PROCESSOR_API_CONTEXT_SCHEMA_VERSION =
  "outer.processor-api-context.v1" as const

export function canonicalGatewayOrigin(value: string) {
  return Effect.try({
    try: () => {
      const url = new URL(value)
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/"
      )
        throw apiClientError(
          "invalid_configuration",
          "The selected Gateway must be an origin without credentials or a path.",
        )
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
        throw apiClientError(
          "invalid_configuration",
          "Remote Gateway connections require HTTPS.",
        )
      return { origin: url.origin, local }
    },
    catch: () =>
      apiClientError(
        "invalid_configuration",
        "The configured Gateway origin is invalid or insecure.",
      ),
  })
}

export function readPrivateJsonFile(file: string, userId: number | undefined) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      if (!path.isAbsolute(file))
        return yield* apiClientError(
          "invalid_configuration",
          "Client configuration and credential paths must be absolute.",
        )
      const isLink = yield* fileSystem.readLink(file).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
      if (isLink)
        return yield* apiClientError(
          "credential_unavailable",
          "Protected client files cannot be symbolic links.",
        )
      const resolved = yield* fileSystem.realPath(file)
      if (resolved !== path.normalize(file))
        return yield* apiClientError(
          "credential_unavailable",
          "Protected client files cannot be symbolic links.",
        )
      const handle = yield* fileSystem.open(file, { flag: "r" })
      const info = yield* handle.stat
      if (
        info.type !== "File" ||
        (info.mode & 0o077) !== 0 ||
        info.size > BigInt(API_CLIENT_MAX_CREDENTIAL_BYTES) ||
        (userId !== undefined && Option.getOrUndefined(info.uid) !== userId)
      )
        return yield* apiClientError(
          "credential_unavailable",
          "Client files must be bounded private files owned by the current user.",
        )
      const chunks: Array<Uint8Array> = []
      let size = 0
      while (true) {
        const next = yield* handle.readAlloc(65_536)
        if (Option.isNone(next)) break
        size += next.value.byteLength
        if (size > API_CLIENT_MAX_CREDENTIAL_BYTES)
          return yield* apiClientError(
            "credential_unavailable",
            "The protected client file is too large.",
          )
        chunks.push(next.value)
      }
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Json),
      )(new TextDecoder().decode(bytes))
    }),
  ).pipe(
    Effect.mapError(() =>
      apiClientError(
        "credential_unavailable",
        "The private client file could not be read or decoded.",
      ),
    ),
  )
}

export function loadApiConnection(input: {
  readonly file: string
  readonly userId: number | undefined
  readonly gatewayOverride?: string
}) {
  return Effect.gen(function* () {
    const connection = yield* Schema.decodeUnknownEffect(ApiConnectionSchema, {
      onExcessProperty: "error",
    })(yield* readPrivateJsonFile(input.file, input.userId)).pipe(
      Effect.mapError(() =>
        apiClientError(
          "invalid_configuration",
          "The selected connection does not satisfy the client configuration contract.",
        ),
      ),
    )
    const selected = yield* canonicalGatewayOrigin(connection.gatewayUrl)
    if (input.gatewayOverride !== undefined) {
      const override = yield* canonicalGatewayOrigin(input.gatewayOverride)
      if (override.origin !== selected.origin)
        return yield* apiClientError(
          "gateway_mismatch",
          "A Gateway override cannot move the selected principal to another origin.",
        )
    }
    return { ...connection, gatewayUrl: selected.origin }
  })
}

export function loadResidentApiContext(input: {
  readonly file: string
  readonly userId: number | undefined
}) {
  return Effect.gen(function* () {
    return yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        schemaVersion: Schema.Literal(PROCESSOR_API_CONTEXT_SCHEMA_VERSION),
        taskId: Schema.NonEmptyString,
        connectionFile: Schema.NonEmptyString,
      }),
      { onExcessProperty: "error" },
    )(yield* readPrivateJsonFile(input.file, input.userId))
  }).pipe(
    Effect.mapError(() =>
      apiClientError(
        "credential_unavailable",
        "This conversation process has no active Attempt API authority.",
      ),
    ),
  )
}

export function loadApiCredential(
  connection: ApiConnection,
  userId: number | undefined,
) {
  return readPrivateJsonFile(connection.credentialFile, userId).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(ApiCredentialSchema, {
        onExcessProperty: "error",
      }),
    ),
    Effect.mapError(() =>
      apiClientError(
        "credential_unavailable",
        "The protected principal handoff is unavailable or invalid.",
      ),
    ),
  )
}

function unixSocketOpens(path: string) {
  return Effect.tryPromise(() =>
    Bun.connect({ unix: path, socket: { data: () => undefined } }),
  ).pipe(
    Effect.tap((socket) => Effect.sync(() => socket.end())),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )
}

export function loadApiBrokerTransport(connection: ApiConnection) {
  return Effect.gen(function* () {
    const broker = connection.broker
    if (!broker) return undefined
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const crypto = yield* Crypto.Crypto
    const caIsLink = yield* fs.readLink(broker.certificateAuthorityFile).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
    if (
      caIsLink ||
      !path.isAbsolute(broker.certificateAuthorityFile) ||
      (yield* fs.realPath(broker.certificateAuthorityFile)) !==
        path.normalize(broker.certificateAuthorityFile)
    )
      return yield* apiClientError(
        "credential_unavailable",
        "The protected route trust path is invalid.",
      )
    const certificateAuthority = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fs.open(broker.certificateAuthorityFile, {
          flag: "r",
        })
        const info = yield* handle.stat
        if (info.type !== "File" || info.size > 262_144n)
          return yield* apiClientError(
            "credential_unavailable",
            "The protected route trust is unavailable.",
          )
        const chunks: Array<Uint8Array> = []
        let size = 0
        while (true) {
          const next = yield* handle.readAlloc(65_536)
          if (Option.isNone(next)) break
          size += next.value.byteLength
          if (size > 262_144)
            return yield* apiClientError(
              "credential_unavailable",
              "The protected route trust is too large.",
            )
          chunks.push(next.value)
        }
        const merged = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) {
          merged.set(chunk, offset)
          offset += chunk.byteLength
        }
        return new TextDecoder().decode(merged)
      }),
    )
    const decodedCertificate = Base64.decode(
      certificateAuthority.replace(
        /-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s/gu,
        "",
      ),
    )
    if (Result.isFailure(decodedCertificate))
      return yield* apiClientError(
        "credential_unavailable",
        "The protected route trust is malformed.",
      )
    const digest = yield* crypto.digest("SHA-256", decodedCertificate.success)
    if (
      `sha256:${Hex.encode(digest)}` !== broker.certificateAuthorityFingerprint
    )
      return yield* apiClientError(
        "credential_unavailable",
        "The protected route trust identity changed.",
      )
    const proxy = yield* Effect.try({
      try: () => new URL(broker.proxyUrl),
      catch: () =>
        apiClientError(
          "invalid_configuration",
          "The protected proxy URL is invalid.",
        ),
    })
    if (
      proxy.protocol !== "http:" ||
      proxy.pathname !== "/" ||
      proxy.search ||
      proxy.hash ||
      !proxy.username ||
      !proxy.password
    )
      return yield* apiClientError(
        "credential_unavailable",
        "The exact protected proxy binding is unavailable.",
      )
    const proxyAuthorization = yield* Effect.try({
      try: () =>
        `Basic ${Base64.encode(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`)}`,
      catch: () =>
        apiClientError(
          "credential_unavailable",
          "The exact protected proxy binding is unavailable.",
        ),
    })
    const apiSocket =
      broker.apiSocket !== undefined &&
      path.isAbsolute(broker.apiSocket) &&
      (yield* unixSocketOpens(broker.apiSocket))
        ? broker.apiSocket
        : undefined
    return ApiBrokerTransport.of({
      proxyUrl: broker.proxyUrl,
      proxyAuthorization,
      ...(apiSocket === undefined ? {} : { apiSocket }),
      certificateAuthority,
      endpoint: connection.gatewayUrl,
      attemptId: broker.attemptId,
      grantDigest: broker.grantDigest,
    })
  }).pipe(
    Effect.mapError(() =>
      apiClientError(
        "credential_unavailable",
        "The protected Attempt transport could not be loaded.",
      ),
    ),
  )
}
