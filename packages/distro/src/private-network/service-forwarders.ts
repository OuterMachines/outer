import net from "node:net"
import { EXEC_EGRESS_MAX_SERVICES } from "@outermachines/visor/agent/egress"
import { placeError } from "@outer/services/place"
import { Effect } from "effect"

const FORWARD_ADDRESS = "127.0.0.1"
const PROXY_ANSWER_LIMIT = 16_384
const PROXY_ANSWER_END = "\r\n\r\n"
const ESTABLISHED = /^HTTP\/1\.[01] 200 /u

export type NamedComputerService = {
  readonly name: string
  readonly port: number
}

export const forwardedServices = (
  services: ReadonlyArray<NamedComputerService>,
) =>
  services
    .toSorted((left, right) => (left.name < right.name ? -1 : 1))
    .slice(0, EXEC_EGRESS_MAX_SERVICES)

export const serviceAddresses = (
  services: ReadonlyArray<NamedComputerService>,
) =>
  forwardedServices(services).map((service, index) => ({
    host: `${service.name}.outer`,
    address: `127.77.0.${index + 1}`,
    port: service.port,
  }))

export const serviceEnvironmentName = (name: string, part: "HOST" | "PORT") =>
  `OUTER_SERVICE_${name.toUpperCase().replaceAll("-", "_")}_${part}`

export const serviceVariables = (
  addresses: ReadonlyArray<{
    readonly host: string
    readonly address: string
    readonly port: number
  }>,
) =>
  Object.fromEntries(
    addresses.flatMap((service) => {
      const name = service.host.replace(/\.outer$/u, "")
      return [
        [serviceEnvironmentName(name, "HOST"), service.address],
        [serviceEnvironmentName(name, "PORT"), String(service.port)],
      ]
    }),
  )

const PROXY_CONNECT_TIMEOUT_MS = 15_000

const tunnel = (input: {
  readonly client: net.Socket
  readonly proxy: URL
  readonly authority: string
  readonly activeSockets: Set<net.Socket>
}) => {
  const upstream = net.connect({
    host: input.proxy.hostname,
    port: Number(input.proxy.port),
    allowHalfOpen: true,
  })
  input.activeSockets.add(input.client)
  input.activeSockets.add(upstream)
  const cleanup = () => {
    input.activeSockets.delete(input.client)
    input.activeSockets.delete(upstream)
    clearTimeout(connectTimer)
  }
  const connectTimer = setTimeout(() => {
    if (!established) {
      upstream.destroy()
      input.client.destroy()
    }
  }, PROXY_CONNECT_TIMEOUT_MS)
  connectTimer.unref?.()
  let established = false
  input.client.pause()
  input.client.on("error", () => upstream.destroy())
  upstream.on("error", () => input.client.destroy())
  input.client.once("close", () => {
    cleanup()
    upstream.destroy()
  })
  upstream.once("close", () => {
    cleanup()
    input.client.destroy()
  })
  upstream.once("connect", () => {
    const credential = Buffer.from(
      `${decodeURIComponent(input.proxy.username)}:${decodeURIComponent(input.proxy.password)}`,
      "utf8",
    ).toString("base64")
    upstream.write(
      `CONNECT ${input.authority} HTTP/1.1\r\nHost: ${input.authority}\r\nProxy-Authorization: Basic ${credential}\r\n\r\n`,
    )
  })
  let answer = Buffer.alloc(0)
  const answered = (bytes: Buffer) => {
    answer = Buffer.concat([answer, bytes])
    const end = answer.indexOf(PROXY_ANSWER_END)
    if (end === -1) {
      if (answer.byteLength > PROXY_ANSWER_LIMIT) upstream.destroy()
      return
    }
    upstream.off("data", answered)
    clearTimeout(connectTimer)
    if (!ESTABLISHED.test(answer.subarray(0, end).toString("latin1"))) {
      upstream.destroy()
      return
    }
    established = true
    upstream.pause()
    const rest = answer.subarray(end + PROXY_ANSWER_END.length)
    if (rest.byteLength > 0) input.client.write(rest)
    input.client.pipe(upstream)
    upstream.pipe(input.client)
  }
  upstream.on("data", answered)
}

const listen = (input: {
  readonly service: NamedComputerService
  readonly port: number
  readonly proxy: URL
}) =>
  Effect.acquireRelease(
    Effect.callback<
      { readonly server: net.Server; readonly activeSockets: Set<net.Socket> },
      Error
    >((resume) => {
      const activeSockets = new Set<net.Socket>()
      const server = net.createServer({ allowHalfOpen: true }, (client) =>
        tunnel({
          client,
          proxy: input.proxy,
          authority: `${input.service.name}.outer:${input.service.port}`,
          activeSockets,
        }),
      )
      server.once("error", (cause) => resume(Effect.fail(cause)))
      server.listen({ host: FORWARD_ADDRESS, port: input.port }, () =>
        resume(Effect.succeed({ server, activeSockets })),
      )
    }),
    ({ server, activeSockets }) =>
      Effect.sync(() => {
        server.close()
        for (const socket of activeSockets) socket.destroy()
        activeSockets.clear()
      }),
  )

export const listenServiceForwarders = (input: {
  readonly services: ReadonlyArray<NamedComputerService>
  readonly ports: ReadonlyArray<number>
  readonly proxyUrl: string
}) =>
  Effect.gen(function* () {
    const proxy = new URL(input.proxyUrl)
    const environment: Record<string, string> = {}
    for (const [index, service] of input.services.entries()) {
      const listened = yield* listen({
        service,
        port: input.ports[index] ?? 0,
        proxy,
      }).pipe(
        Effect.catch((cause) =>
          placeError({
            code: "launch_failed",
            message: `${service.name}.outer could not be forwarded for this Task, so its session does not start without it: ${cause.message}`,
            cause,
          }),
        ),
      )
      const address = listened.server.address()
      if (address === null || typeof address === "string")
        return yield* placeError({
          code: "launch_failed",
          message: `${service.name}.outer's forwarder for this Task has no TCP port, so its session does not start without it.`,
        })
      environment[serviceEnvironmentName(service.name, "HOST")] =
        FORWARD_ADDRESS
      environment[serviceEnvironmentName(service.name, "PORT")] = String(
        address.port,
      )
    }
    return environment
  })
