import net from "node:net"
import {
  EXEC_EGRESS_NO_PROXY,
  EXEC_EGRESS_PROXY_PORT,
} from "@outermachines/visor/agent/egress"
import {
  execEgressEnvironmentIssue,
  execEgressEnvironmentNameAllowed,
} from "@outer/exec-server/egress-environment"
import {
  placeError,
  type PlaceError,
  type PlaceExecEgress,
  type PlaceExecEgressConnection,
} from "@outer/services/place"
import { Effect, type Types } from "effect"
import { cellProxyGitCredentialReset } from "#outer/egress/cell-egress-broker"
import type { BoundCellEgressAttachment } from "#outer/execution-host/cell-egress-launch"
import {
  type NamedComputerService,
  serviceAddresses,
} from "#outer/private-network/service-forwarders"

const CELL_EGRESS_EXEC_BUFFER_BYTES = 1_048_576
const CELL_EGRESS_EXEC_CONNECT_TIMEOUT_MILLISECONDS = 10_000

function connectCellEgressExecStream(endpoint: {
  readonly address: string
  readonly port: number
}): Effect.Effect<PlaceExecEgressConnection, PlaceError> {
  return Effect.callback<PlaceExecEgressConnection, PlaceError>((resume) => {
    const socket = net.connect({ host: endpoint.address, port: endpoint.port })
    const chunks: Array<Buffer> = []
    let buffered = 0
    let ended = false
    let settled = false
    let waiters: Array<() => void> = []
    const wake = () => {
      const woken = waiters
      waiters = []
      for (const waiter of woken) waiter()
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      resume(
        Effect.fail(
          placeError({
            code: "transport_failed",
            message:
              "The cell egress broker did not accept an exec server stream.",
          }),
        ),
      )
    }, CELL_EGRESS_EXEC_CONNECT_TIMEOUT_MILLISECONDS)
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk)
      buffered += chunk.byteLength
      if (buffered >= CELL_EGRESS_EXEC_BUFFER_BYTES) socket.pause()
      wake()
    })
    socket.once("end", () => {
      ended = true
      wake()
    })
    socket.once("close", () => {
      ended = true
      wake()
    })
    socket.on("error", () => {
      ended = true
      wake()
    })
    socket.once("error", (cause) => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      resume(
        Effect.fail(
          placeError({
            code: "transport_failed",
            message: "The cell egress broker refused an exec server stream.",
            cause,
          }),
        ),
      )
    })
    socket.once("connect", () => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      resume(
        Effect.succeed({
          write: (bytes) =>
            Effect.sync(() => {
              if (!socket.destroyed && socket.writable) socket.write(bytes)
            }),
          readable: Effect.callback<void>((wakeReader) => {
            const waiter = () => wakeReader(Effect.void)
            waiters.push(waiter)
            if (chunks.length > 0 || ended) wake()
            return Effect.sync(() => {
              waiters = waiters.filter((candidate) => candidate !== waiter)
            })
          }),
          take: (maximumBytes) =>
            Effect.sync(() => {
              const parts: Array<Buffer> = []
              let taken = 0
              while (chunks.length > 0 && taken < maximumBytes) {
                const head = chunks[0]!
                const room = maximumBytes - taken
                if (head.byteLength <= room) {
                  parts.push(head)
                  chunks.shift()
                  taken += head.byteLength
                } else {
                  parts.push(head.subarray(0, room))
                  chunks[0] = head.subarray(room)
                  taken += room
                }
              }
              buffered -= taken
              if (buffered < CELL_EGRESS_EXEC_BUFFER_BYTES && socket.isPaused())
                socket.resume()
              return {
                data: new Uint8Array(Buffer.concat(parts, taken)),
                ended: ended && chunks.length === 0,
              }
            }),
          end: Effect.sync(() => {
            if (!socket.destroyed) socket.end()
          }),
          close: Effect.sync(() => {
            socket.destroy()
          }),
        }),
      )
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      if (!settled) socket.destroy()
    })
  })
}

const EXEC_EGRESS_ENVIRONMENT_EXCEEDED = "exec_egress_environment_exceeded"

export function cellEgressExecEgress(input: {
  readonly attachment: BoundCellEgressAttachment
  readonly port?: number
  readonly services?: ReadonlyArray<NamedComputerService>
  readonly fault?: PlaceExecEgress["fault"]
}): Effect.Effect<PlaceExecEgress, PlaceError> {
  const port = input.port ?? EXEC_EGRESS_PROXY_PORT
  const launch = input.attachment.launch
  return launch.routeConfiguration().pipe(
    Effect.flatMap((routes) => {
      const proxyEndpoint = { address: "127.0.0.1", port }
      const git = [
        ...routes.git,
        cellProxyGitCredentialReset(
          `http://${proxyEndpoint.address}:${proxyEndpoint.port}`,
        ),
      ]
      const environment = {
        ...launch.environment({
          certificateAuthorityPath: input.attachment.certificateAuthorityPath,
          proxyEndpoint,
          noProxy: EXEC_EGRESS_NO_PROXY,
        }),
        ...routes.githubCli,
        GIT_CONFIG_COUNT: String(git.length),
        ...Object.fromEntries(
          git.flatMap((entry, index) => [
            [`GIT_CONFIG_KEY_${index}`, entry.key],
            [`GIT_CONFIG_VALUE_${index}`, entry.value],
          ]),
        ),
      }
      const entries = Object.entries(environment)
        .filter(([name]) => execEgressEnvironmentNameAllowed(name))
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([name, value]) => ({ name, value }))
      const issue = execEgressEnvironmentIssue(entries)
      const egress: Types.Mutable<PlaceExecEgress> = {
        port,
        certificateAuthorityPem: launch.certificateAuthorityPem,
        environment: entries,
        connect: connectCellEgressExecStream(launch.outboundEndpoint),
      }
      if (input.services !== undefined && input.services.length > 0)
        egress.services = serviceAddresses(input.services)
      if (input.fault) egress.fault = input.fault
      return issue === undefined
        ? Effect.succeed(egress)
        : Effect.fail(
            placeError({
              code: "admission_refused",
              message: `${EXEC_EGRESS_ENVIRONMENT_EXCEEDED}: ${issue}`,
            }),
          )
    }),
  )
}
