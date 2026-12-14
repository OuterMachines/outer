import { holdLocalExecEndpoint } from "@outer/exec-server"
import { placeError, type PlaceError } from "@outer/services/place"
import { Effect, Exit, FileSystem, Option, Path, Scope } from "effect"
import * as Net from "node:net"
import { openDescriptorHandover } from "#outer/local-places/descriptor-handover"

const HANDOVER_SOCKET_NAME = "v"
const NOTIFY_SOCKET_NAME = "n"
const MOST_HELD = 64
const NOTIFY_LINE_BYTES = 512

const listenAt = (
  socketPath: string,
  onConnection: (socket: Net.Socket) => void,
) =>
  Effect.acquireRelease(
    Effect.callback<Net.Server, PlaceError>((resume) => {
      const server = Net.createServer(onConnection)
      server.once("error", (cause) =>
        resume(
          Effect.fail(
            placeError({
              code: "profile_unavailable",
              message: `Outer could not listen at ${socketPath} for this computer's VMs: ${cause.message}`,
              cause,
            }),
          ),
        ),
      )
      server.listen(socketPath, () => resume(Effect.succeed(server)))
    }),
    (server) => Effect.sync(() => server.close()),
  )

export const ownSocketAt = (
  socketPath: string,
  onConnection: (socket: Net.Socket) => void,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.remove(socketPath, { force: true }).pipe(Effect.ignore)
    yield* listenAt(socketPath, onConnection)
    yield* fs.chmod(socketPath, 0o600).pipe(
      Effect.mapError((cause) =>
        placeError({
          code: "profile_unavailable",
          message: `Outer could not keep ${socketPath} to itself: ${cause.message}`,
          cause,
        }),
      ),
    )
    yield* Effect.addFinalizer(() =>
      fs.remove(socketPath, { force: true }).pipe(Effect.ignore),
    )
  })

type VmDialIn = {
  readonly handoverSocketPath: string
  readonly notifySocketPath: string
}

export type AdoptedVmStream = {
  readonly instanceId: string
  readonly served: (instanceId: string) => void
  readonly lost: () => void
}

const instanceOfNonce = (nonce: string) =>
  nonce.split("-").slice(0, -2).join("-")

export const openVmDialIn = (input: {
  readonly folder: string
  readonly onSocket: (socket: Net.Socket, adopted: AdoptedVmStream) => void
  readonly onLost: (instanceId: string) => void
  readonly onVmEnded: (instanceId: string) => void
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const handoverSocketPath = path.join(input.folder, HANDOVER_SOCKET_NAME)
    const notifySocketPath = path.join(input.folder, NOTIFY_SOCKET_NAME)
    const handover = yield* openDescriptorHandover(handoverSocketPath, {
      keepsUnexpected: MOST_HELD,
    })
    yield* ownSocketAt(notifySocketPath, (socket) => {
      let servedBy: string | undefined
      const adopt = (nonce: string) => {
        const taken = handover.take(nonce)
        if (Option.isSome(taken))
          input.onSocket(Net.connect({ fd: taken.value, port: 0 }), {
            instanceId: instanceOfNonce(nonce),
            served: (instanceId) => {
              servedBy = instanceId
            },
            lost: () => {
              if (servedBy !== undefined) input.onLost(servedBy)
            },
          })
      }
      let pending = ""
      socket.setEncoding("utf8")
      socket.on("error", () => socket.destroy())
      socket.on("close", () => {
        if (servedBy !== undefined) input.onVmEnded(servedBy)
      })
      socket.on("data", (chunk: string) => {
        pending += chunk
        for (
          let end = pending.indexOf("\n");
          end >= 0;
          end = pending.indexOf("\n")
        ) {
          adopt(pending.slice(0, end))
          pending = pending.slice(end + 1)
        }
        if (pending.length > NOTIFY_LINE_BYTES) socket.destroy()
      })
    })
    const opened: VmDialIn = { handoverSocketPath, notifySocketPath }
    return opened
  })

export const serveVmRelay = (input: {
  readonly socketPath: string
  readonly openStream: Effect.Effect<Net.Socket, PlaceError>
  readonly quietForMs: Effect.Effect<number>
  readonly run: (effect: Effect.Effect<void>) => void
}) =>
  Effect.gen(function* () {
    yield* ownSocketAt(input.socketPath, (client) => {
      client.pause()
      client.on("error", () => client.destroy())
      input.run(
        input.openStream.pipe(
          Effect.match({
            onFailure: () => client.destroy(),
            onSuccess: (stream) => {
              const end = () => {
                client.destroy()
                stream.destroy()
              }
              stream.on("error", end)
              stream.on("close", end)
              client.on("close", end)
              client.pipe(stream)
              stream.pipe(client)
              client.resume()
            },
          }),
        ),
      )
    })
    yield* holdLocalExecEndpoint(input.socketPath, {
      dial: input.openStream,
      quietForMs: input.quietForMs,
    })
  })

export const closeVmRelay = (
  relays: Map<
    string,
    { readonly scope: Scope.Closeable; readonly socketPath: string }
  >,
  instanceId: string,
) =>
  Effect.gen(function* () {
    const relay = relays.get(instanceId)
    relays.delete(instanceId)
    if (relay !== undefined) yield* Scope.close(relay.scope, Exit.void)
  })
