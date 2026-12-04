import {
  connectRuntimeCommandSocket,
  type GatewayRuntimeEvent,
  type RuntimeCommandSocket,
} from "@outer/sdk/gate/client"
import {
  APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH,
  APP_UPLOAD_SCHEMA_VERSION,
} from "@outer/gate/contracts/apps"
import type { RuntimeRpcClientMethod } from "@outer/gate/contracts/runtime-rpc"
import { Effect, Schema, Semaphore } from "effect"
import { equivalent, isObject } from "#environment-driver/assertions"
import {
  DriverError,
  driverError,
  type Observation,
} from "#environment-driver/contracts"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"

const RUNTIME_LEASE_PATH = "/gateway/v1/internal/users/me/runtime/lease"
const MAX_CONNECTIONS = 8
const MAX_FRAMES = 256
const CONNECT_DEADLINE = "15 seconds"
const REPLY_DEADLINE = "30 seconds"

type Frame = { readonly index: number; readonly event: GatewayRuntimeEvent }

type DriverRuntimeSocket = Pick<RuntimeCommandSocket, "request"> & {
  readonly runtimeInstanceId: string | null
  readonly close: (code: number, reason: string) => void
}

type RuntimeSocketConnector = (input: {
  readonly spaceSlug: string
  readonly signal: AbortSignal
  readonly onEvent: (event: GatewayRuntimeEvent) => void
  readonly onClose: () => void
}) => Promise<DriverRuntimeSocket>

export const personRuntimeSocket =
  (connection: {
    readonly origin: string
    readonly token: string
  }): RuntimeSocketConnector =>
  (input) =>
    connectRuntimeCommandSocket({
      baseUrl: connection.origin,
      authToken: connection.token,
      runtimeLeasePath: RUNTIME_LEASE_PATH,
      shellMode: "desktop",
      profileKind: "local",
      ...input,
    })

type Arrival =
  | ({ readonly kind: "frame" } & Frame)
  | { readonly kind: "closed" }

type Connection = {
  readonly connectionId: string
  readonly spaceSlug: string
  readonly frames: Array<Frame>
  readonly arrivals: Array<Arrival>
  socket: DriverRuntimeSocket | null
  received: number
  state: "connecting" | "open" | "closed"
  wake: (() => void) | null
}

const asJson = Schema.decodeUnknownEffect(Schema.Json)

function holdsFields(observed: Schema.Json, wanted: Schema.Json): boolean {
  if (!isObject(wanted)) return equivalent(observed, wanted)
  return (
    isObject(observed) &&
    Object.entries(wanted).every(([field, value]) =>
      holdsFields(observed[field] ?? null, value),
    )
  )
}

export function makeSockets(input: {
  readonly connect: RuntimeSocketConnector
  readonly append: (
    kind: string,
    value: Schema.Json,
  ) => Effect.Effect<Observation>
}) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope
    const crypto = yield* Crypto.Crypto
    const serial = yield* Semaphore.make(1)
    const connections = new Map<string, Connection>()
    const arrive = (connection: Connection, arrival: Arrival) => {
      connection.arrivals.push(arrival)
      const wake = connection.wake
      connection.wake = null
      wake?.()
    }
    const arrived = (connection: Connection) =>
      Effect.callback<void>((resume) => {
        if (connection.arrivals.length > 0) resume(Effect.void)
        else connection.wake = () => resume(Effect.void)
        return Effect.sync(() => {
          connection.wake = null
        })
      })
    const record = (connection: Connection) =>
      Effect.gen(function* () {
        for (;;) {
          yield* arrived(connection)
          for (const arrival of connection.arrivals.splice(0)) {
            if (arrival.kind === "closed") {
              yield* input.append("socket_closed", {
                connectionId: connection.connectionId,
                spaceSlug: connection.spaceSlug,
                received: connection.received,
              })
              return
            }
            yield* input.append("socket_frame", {
              connectionId: connection.connectionId,
              index: arrival.index,
              event: yield* asJson(arrival.event).pipe(
                Effect.orElseSucceed(() => null),
              ),
            })
          }
        }
      })
    const view = (connection: Connection) => ({
      connectionId: connection.connectionId,
      spaceSlug: connection.spaceSlug,
      runtimeInstanceId: connection.socket?.runtimeInstanceId ?? null,
      state: connection.state,
      received: connection.received,
    })
    const end = (connection: Connection) => {
      if (connection.state === "closed") return
      connection.state = "closed"
      arrive(connection, { kind: "closed" })
    }
    const status = Effect.sync(() => [...connections.values()].map(view))
    const find = (connectionId: string) =>
      Effect.suspend(() => {
        const connection = connections.get(connectionId)
        return connection === undefined
          ? Effect.fail(
              driverError(
                "unavailable",
                "The runtime socket connection is not open in this environment.",
              ),
            )
          : Effect.succeed(connection)
      })
    const close = (connectionId: string) =>
      serial.withPermits(1)(
        Effect.gen(function* () {
          const connection = yield* find(connectionId)
          connections.delete(connectionId)
          connection.socket?.close(1000, "driver_closed")
          end(connection)
          return { connectionId, closed: true }
        }),
      )
    const closeAll = Effect.suspend(() =>
      Effect.forEach([...connections.keys()], close, { discard: true }),
    ).pipe(Effect.orDie)
    yield* Effect.addFinalizer(() => closeAll)
    const open = (selection: { readonly spaceSlug: string }) =>
      serial.withPermits(1)(
        Effect.gen(function* () {
          if (connections.size >= MAX_CONNECTIONS)
            return yield* driverError(
              "limit_exceeded",
              "Close a runtime socket connection before opening more than eight.",
            )
          const connection: Connection = {
            connectionId: `socket_${yield* crypto.randomUUIDv4}`,
            spaceSlug: selection.spaceSlug,
            frames: [],
            arrivals: [],
            socket: null,
            received: 0,
            state: "connecting",
            wake: null,
          }
          const refused = (step: string) => (cause: unknown) =>
            driverError(
              "unavailable",
              `The runtime socket ${step}: ${cause instanceof Error ? cause.message : "no reason given"}`,
            )
          const socket = yield* Effect.tryPromise({
            try: (signal) =>
              input.connect({
                spaceSlug: selection.spaceSlug,
                signal,
                onEvent: (event) => {
                  connection.received += 1
                  const frame = { index: connection.received, event }
                  connection.frames.push(frame)
                  if (connection.frames.length > MAX_FRAMES)
                    connection.frames.shift()
                  arrive(connection, { kind: "frame", ...frame })
                },
                onClose: () => end(connection),
              }),
            catch: refused("did not connect"),
          }).pipe(
            Effect.timeoutOrElse({
              duration: CONNECT_DEADLINE,
              orElse: () =>
                Effect.fail(
                  driverError(
                    "deadline_exceeded",
                    "The runtime socket did not connect before its deadline.",
                  ),
                ),
            }),
          )
          connection.socket = socket
          yield* Effect.tryPromise({
            try: (signal) =>
              socket.request({
                action: "space.subscribe",
                payload: { spaceSlug: selection.spaceSlug },
                signal,
              }),
            catch: refused("refused the Space subscription"),
          }).pipe(
            Effect.timeoutOrElse({
              duration: CONNECT_DEADLINE,
              orElse: () =>
                Effect.fail(
                  driverError(
                    "deadline_exceeded",
                    "The Space subscription was not answered before its deadline.",
                  ),
                ),
            }),
            Effect.onError(() =>
              Effect.sync(() => socket.close(1000, "driver_closed")),
            ),
          )
          if (connection.state === "connecting") connection.state = "open"
          connections.set(connection.connectionId, connection)
          yield* input.append("socket_opened", view(connection))
          yield* record(connection).pipe(Effect.forkIn(scope))
          return view(connection)
        }),
      )
    const received = (selection: {
      readonly connectionId: string
      readonly type: string
      readonly after?: number | undefined
      readonly match?: Schema.JsonObject | undefined
    }) =>
      Effect.gen(function* () {
        const connection = yield* find(selection.connectionId)
        for (const candidate of connection.frames) {
          if (
            candidate.index <= (selection.after ?? 0) ||
            candidate.event.type !== selection.type
          )
            continue
          const event = yield* asJson(candidate.event).pipe(
            Effect.orElseSucceed(() => null),
          )
          if (
            selection.match === undefined ||
            holdsFields(event, selection.match)
          )
            return {
              connection: view(connection),
              frame: { index: candidate.index, event },
            }
        }
        return { connection: view(connection), frame: null }
      })
    const openSocket = (connectionId: string) =>
      Effect.gen(function* () {
        const connection = yield* find(connectionId)
        return connection.state === "open" && connection.socket !== null
          ? connection.socket
          : yield* driverError(
              "unavailable",
              "The runtime socket connection has closed.",
            )
      })
    const reply = (
      socket: DriverRuntimeSocket,
      method: RuntimeRpcClientMethod,
      params: Schema.Json,
    ) =>
      Effect.tryPromise({
        try: (signal) =>
          socket.request({ action: method, payload: params, signal }),
        catch: (cause) =>
          new DriverError({
            code: "operation_failed",
            message: `The runtime socket answered ${method} with an error: ${cause instanceof Error ? cause.message : "no reason given"}`,
            refusal: {
              code:
                cause instanceof Error &&
                "code" in cause &&
                typeof cause.code === "string"
                  ? cause.code
                  : null,
              status: null,
              source: "response_code",
            },
          }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: REPLY_DEADLINE,
          orElse: () =>
            Effect.fail(
              driverError(
                "deadline_exceeded",
                `The runtime socket did not answer ${method} before its deadline.`,
              ),
            ),
        }),
        Effect.flatMap(asJson),
      )
    const command = (selection: {
      readonly connectionId: string
      readonly method: RuntimeRpcClientMethod
      readonly params: Schema.Json
    }) =>
      Effect.gen(function* () {
        const socket = yield* openSocket(selection.connectionId)
        return {
          connectionId: selection.connectionId,
          reply: yield* reply(socket, selection.method, selection.params),
        }
      })
    const upload = (selection: {
      readonly connectionId: string
      readonly spaceSlug: string
      readonly fileName: string
      readonly mediaType: string
      readonly text: string
    }) =>
      Effect.gen(function* () {
        const socket = yield* openSocket(selection.connectionId)
        const bytes = new TextEncoder().encode(selection.text)
        const uploadId = `upload-${yield* crypto.randomUUIDv4}`
        const started = yield* reply(socket, "upload.start", {
          schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
          uploadId,
          idempotencyKey: uploadId,
          spaceSlug: selection.spaceSlug,
          fileName: selection.fileName,
          mediaType: selection.mediaType,
          sizeBytes: bytes.byteLength,
        })
        const chunks: Array<Schema.Json> = []
        for (
          let offset = 0;
          offset < bytes.byteLength;
          offset += APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH
        )
          chunks.push(
            yield* reply(socket, "upload.chunk", {
              uploadId,
              schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
              chunkIndex: chunks.length,
              offset,
              dataBase64: Base64.encode(
                bytes.subarray(
                  offset,
                  offset + APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH,
                ),
              ),
            }),
          )
        return {
          connectionId: selection.connectionId,
          uploadId,
          start: started,
          chunks,
          finish: yield* reply(socket, "upload.finish", {
            uploadId,
            schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
          }),
        }
      })
    return { open, close, status, received, command, upload, closeAll }
  })
}
