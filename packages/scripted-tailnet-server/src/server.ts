import http from "node:http"
import net from "node:net"
import type { Duplex } from "node:stream"
import { Effect, FileSystem, Path, Schema } from "effect"
import { dnsReply } from "#scripted-tailnet/dns"

export const TAILNET_CONNECTOR_PROTOCOL_VERSION =
  "outer-tailnet-connector.v1" as const

export type ScriptedTailnetTarget = {
  readonly address: string
  readonly port: number
  readonly localPort: number
  readonly allowed: boolean
}

export type ScriptedTailnet = {
  readonly id: string
  readonly key: string
  readonly tags: ReadonlyArray<string>
  readonly dns: Readonly<Record<string, ReadonlyArray<string>>>
  readonly targets: ReadonlyArray<ScriptedTailnetTarget>
}

export type TailnetFault =
  | "none"
  | "expired"
  | "approval"
  | "dns"
  | "transport"
  | "offline"
export type TailnetEvent = {
  readonly operation: "enroll" | "dns" | "dial" | "logout" | "refused"
  readonly identity: string
  readonly tailnet: string | null
  readonly destination: string | null
}

const EnrollmentSchema = Schema.Struct({
  AuthKey: Schema.String,
  UpdatePrefs: Schema.Struct({
    Hostname: Schema.String,
    ShieldsUp: Schema.Literal(true),
    WantRunning: Schema.Literal(true),
    AdvertiseTags: Schema.Array(Schema.String),
  }),
})

export const serveScriptedTailnet = (
  tailnets: ReadonlyArray<ScriptedTailnet>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix: "outer-scripted-tailnet-",
    })
    yield* fs.chmod(directory, 0o700)
    const events: Array<TailnetEvent> = []
    const faults = new Map<string, TailnetFault>()
    const changed = new Set<() => void>()
    const announce = () => {
      for (const change of changed) change()
    }
    let sequence = 0

    const daemonAt = (requestedSocket?: string) =>
      Effect.gen(function* () {
        sequence += 1
        const identity = `scripted-node-${sequence}`
        const socket =
          requestedSocket ?? path.join(directory, `${sequence}.sock`)
        const streams = new Set<Duplex>()
        const tunnels = new Set<Duplex>()
        let enrolled: ScriptedTailnet | null = null
        let hostname = ""
        const fault = () =>
          enrolled === null ? "offline" : (faults.get(enrolled.id) ?? "none")
        const record = (
          operation: TailnetEvent["operation"],
          destination: string | null = null,
        ) =>
          events.push({
            operation,
            identity,
            tailnet: enrolled?.id ?? null,
            destination,
          })
        const watchers = new Set<http.ServerResponse>()
        const closeTraffic = () => {
          for (const watcher of watchers) watcher.end()
          watchers.clear()
          for (const stream of streams) stream.destroy()
          streams.clear()
        }
        const status = () => {
          const peers = Object.fromEntries(
            (enrolled?.targets ?? []).map((target, index) => [
              `peer-${index}`,
              {
                ID: `peer-${index}`,
                DNSName: "",
                TailscaleIPs: [target.address],
                PrimaryRoutes: [],
                Online: true,
              },
            ]),
          )
          return {
            BackendState:
              enrolled === null
                ? "NeedsLogin"
                : fault() === "approval"
                  ? "NeedsMachineAuth"
                  : fault() === "offline"
                    ? "Stopped"
                    : "Running",
            TUN: false,
            Self:
              enrolled === null
                ? null
                : {
                    ID: identity,
                    HostName: hostname,
                    Tags: [...enrolled.tags],
                    TailscaleIPs: ["100.64.255.1"],
                    Online: fault() !== "offline",
                    Expired: fault() === "expired",
                  },
            Peer: peers,
          }
        }
        let sent = ""
        const publish = () => {
          const line = JSON.stringify(status())
          if (line === sent) return
          sent = line
          for (const watcher of watchers) watcher.write(`${line}\n`)
          if (enrolled === null) {
            for (const watcher of watchers) watcher.end()
            watchers.clear()
          }
        }
        changed.add(publish)
        const server = http.createServer((request, response) => {
          const url = new URL(
            request.url ?? "/",
            "http://local-tailscaled.sock",
          )
          const reply = (body: Schema.Json, code = 200) => {
            response.writeHead(code, { "content-type": "application/json" })
            response.end(JSON.stringify(body))
          }
          if (
            url.pathname === "/private-network/v1/capabilities" &&
            request.method === "GET"
          ) {
            reply({
              protocol: TAILNET_CONNECTOR_PROTOCOL_VERSION,
              privateDial: true,
              statusWatch: true,
            })
            return
          }
          if (
            url.pathname === "/localapi/v0/start" &&
            request.method === "POST"
          ) {
            const chunks: Array<Buffer> = []
            let bytes = 0
            request.on("data", (chunk: Buffer) => {
              bytes += chunk.length
              if (bytes > 65536) request.destroy()
              else chunks.push(chunk)
            })
            request.once("end", () => {
              const parsed = Schema.decodeUnknownOption(
                Schema.fromJsonString(EnrollmentSchema),
              )(Buffer.concat(chunks).toString("utf8"))
              if (parsed._tag === "None" || enrolled !== null) {
                record("refused")
                reply({ refused: true }, 400)
                return
              }
              const selected = tailnets.find(
                (candidate) => candidate.key === parsed.value.AuthKey,
              )
              if (
                selected === undefined ||
                parsed.value.UpdatePrefs.AdvertiseTags.some(
                  (tag) => !selected.tags.includes(tag),
                )
              ) {
                record("refused")
                reply({ refused: true }, 401)
                return
              }
              enrolled = selected
              hostname = parsed.value.UpdatePrefs.Hostname
              record("enroll")
              publish()
              response.writeHead(204)
              response.end()
            })
            return
          }
          if (
            url.pathname === "/localapi/v0/logout" &&
            request.method === "POST"
          ) {
            record("logout")
            enrolled = null
            publish()
            for (const stream of tunnels) stream.destroy()
            tunnels.clear()
            response.writeHead(204)
            response.end()
            return
          }
          if (
            url.pathname === "/localapi/v0/status" &&
            request.method === "GET"
          ) {
            reply(status())
            return
          }
          if (
            url.pathname === "/private-network/v1/watch-status" &&
            request.method === "GET"
          ) {
            const line = JSON.stringify(status())
            response.writeHead(200, {
              "content-type": "application/x-ndjson",
            })
            response.write(`${line}\n`)
            if (enrolled === null) {
              response.end()
              return
            }
            watchers.add(response)
            response.once("close", () => watchers.delete(response))
            return
          }
          if (
            url.pathname === "/localapi/v0/dns-query" &&
            request.method === "GET" &&
            enrolled !== null
          ) {
            const name = url.searchParams.get("name") ?? ""
            record("dns", name)
            if (fault() === "dns") {
              reply({ refused: true }, 502)
              return
            }
            reply({
              Bytes: dnsReply(
                name,
                url.searchParams.get("type") ?? "A",
                enrolled.dns[name] ?? [],
              ),
            })
            return
          }
          reply({ refused: true }, 404)
        })
        server.on("connection", (stream) => {
          streams.add(stream)
          stream.once("close", () => streams.delete(stream))
        })
        server.on("upgrade", (request, client, head) => {
          const address = request.headers["dial-host"]
          const port = Number(request.headers["dial-port"])
          const selected = enrolled?.targets.find(
            (target) => target.address === address && target.port === port,
          )
          if (
            request.url !== "/localapi/v0/dial" ||
            request.method !== "POST" ||
            request.headers.upgrade !== "ts-dial" ||
            request.headers["dial-network"] !== "tcp" ||
            selected?.allowed !== true ||
            fault() !== "none"
          ) {
            record("refused")
            client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
            return
          }
          record("dial", `${selected.address}:${port}`)
          const upstream = net.connect({
            host: "127.0.0.1",
            port: selected.localPort,
          })
          tunnels.add(client)
          tunnels.add(upstream)
          streams.add(upstream)
          upstream.once("close", () => {
            streams.delete(upstream)
            tunnels.delete(upstream)
            client.destroy()
          })
          client.once("close", () => {
            tunnels.delete(client)
            upstream.destroy()
          })
          upstream.on("error", () => client.destroy())
          client.on("error", () => upstream.destroy())
          upstream.once("connect", () => {
            client.write(
              "HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: ts-dial\r\n\r\n",
            )
            if (head.length > 0) upstream.write(head)
            client.pipe(upstream).pipe(client)
          })
        })
        server.on("clientError", (_cause, socket) => socket.destroy())
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            changed.delete(publish)
            closeTraffic()
            server.close()
          }),
        )
        yield* Effect.callback<void, Error>((resume) => {
          server.once("error", (cause) => resume(Effect.fail(cause)))
          server.listen(socket, () => resume(Effect.void))
        })
        yield* fs.chmod(socket, 0o600)
        return socket
      })
    return {
      daemon: daemonAt(),
      daemonAt,
      events: Effect.sync(() => [...events]),
      setFault: (tailnet: string, fault: TailnetFault) =>
        Effect.sync(() => {
          faults.set(tailnet, fault)
          announce()
        }),
    }
  })
