import { randomBytes } from "node:crypto"
import http from "node:http"
import net from "node:net"
import type { Duplex } from "node:stream"
import tls from "node:tls"
import { Effect, Option, Schema } from "effect"
import {
  driverError,
  type TailnetControlSchema,
} from "#environment-driver/contracts"
import type { SecureRouteAuthority } from "#environment-driver/extensions"

import { SCRIPTED_TAILNET_DOMAIN } from "#environment-driver/processes"
export { SCRIPTED_TAILNET_DOMAIN }
const SCRIPTED_TAILNET_LOGIN = "https://login.scripted-tailnet.test"
const HELPER_PROTOCOL = "outer-tailnet.v1"
const STATE_FORMAT = "outer-scripted-tailnet-state.v1"
const PERSON = "person@scripted.test"
const STRANGER = "someone-else@scripted.test"
const KEY_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000
const CERTIFICATE_DELAY_MS = 400
const RECORDED_REQUESTS = 200
const TAGGED_DEVICE_REASON =
  "This computer's tailnet device is tagged, so it belongs to no one person and cannot tell your devices from anyone else's; a Task's port is served over Tailscale only on a device signed in as you."
const REFUSAL =
  "This computer's Outer does not accept connections from this device.\n"
const HOSTNAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/u
const DROPPED_HEADERS = new Set(["forwarded", "x-real-ip"])

type Admit = "same-user" | "tailnet"

type Identity = {
  readonly nodeKey: string
  readonly address: string
  readonly user: string
  readonly label: string
  hostname: string
  dnsName: string | null
  tagged: boolean
  signedIn: boolean
  approved: boolean
  keyExpiry: number | null
  relayed: boolean
  notReadyUntil: number
  readonly certificates: Set<string>
  readonly dialed: Set<string>
}

type Front = { readonly socket: string; readonly token: string }

type ConnectionSocket = net.Socket | Duplex

type Served = {
  readonly server: net.Server
  readonly port: number
  readonly close: () => void
}

type Started = {
  readonly identity: Identity
  admit: Admit
  readonly front: Front | null
  readonly proxyToken: string
  authUrl: string | null
  readonly proxy: Served
  serving: Served | null
  fetching: boolean
  ports: ReadonlyMap<number, ServedPort>
  forwards: ReadonlyMap<number, number>
  readonly carried: Set<net.Socket>
}

type ServedPort = { readonly tls: boolean; readonly target: number }

type Helper = {
  readonly helperId: number
  readonly gateway: string
  readonly pid: number
  readonly channel: net.Socket
  generation: number
  saved: SavedState | null
  started: Started | null
  live: boolean
}

type ForwardedRequest = {
  readonly from: string
  readonly to: string
  readonly method: string
  readonly path: string
  readonly status: number
}

const SavedStateSchema = Schema.Struct({
  format: Schema.Literal(STATE_FORMAT),
  nodeKey: Schema.optional(Schema.String),
  hostname: Schema.optional(Schema.String),
  signedIn: Schema.optional(Schema.Boolean),
  keyExpiry: Schema.optional(Schema.NullOr(Schema.Number)),
  tagged: Schema.optional(Schema.Boolean),
  certificates: Schema.Array(Schema.String),
})
type SavedState = typeof SavedStateSchema.Type
const decodeSaved = Schema.decodeUnknownOption(
  Schema.fromJsonString(SavedStateSchema),
)

const StartSchema = Schema.Struct({
  hostname: Schema.String,
  state: Schema.NullOr(Schema.String),
  authKey: Schema.NullOr(Schema.String),
  admit: Schema.Literals(["same-user", "tailnet"]),
  front: Schema.NullOr(
    Schema.Struct({ socket: Schema.String, token: Schema.String }),
  ),
  proxyToken: Schema.String,
})
const PortsSchema = Schema.Struct({
  ports: Schema.Array(
    Schema.Struct({
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      tls: Schema.Boolean,
      target: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 65535 }),
      ),
    }),
  ).check(Schema.isMaxLength(64)),
})
const ForwardsSchema = Schema.Struct({
  forwards: Schema.Array(
    Schema.Struct({
      host: Schema.String,
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      target: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 65535 }),
      ),
    }),
  ).check(Schema.isMaxLength(16)),
})
const SettingsSchema = Schema.Struct({
  admit: Schema.Literals(["same-user", "tailnet"]),
})
const HelloSchema = Schema.Struct({
  token: Schema.String,
  gateway: Schema.String,
  pid: Schema.Int,
})
const ChannelRequestSchema = Schema.Struct({
  id: Schema.Int,
  method: Schema.String,
  path: Schema.String,
  body: Schema.NullOr(Schema.Json),
})
const decodeHello = Schema.decodeUnknownOption(
  Schema.fromJsonString(HelloSchema),
)
const decodeChannelRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(ChannelRequestSchema),
)

type TailnetControl = typeof TailnetControlSchema.Type

type Answer = { readonly status: number; readonly body: Schema.Json }

const answer = (status: number, body: Schema.Json = null): Answer => ({
  status,
  body,
})
const refused = (status: number, error: string) => answer(status, { error })

function listen(server: net.Server) {
  const open = new Set<net.Socket>()
  server.on("connection", (socket: net.Socket) => {
    open.add(socket)
    socket.once("close", () => open.delete(socket))
  })
  const close = () => {
    server.close()
    for (const socket of open) socket.destroy()
  }
  return new Promise<Served>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string")
        reject(new Error("The scripted tailnet listener has no port."))
      else resolve({ server, port: address.port, close })
    })
  })
}

function readHead(
  socket: net.Socket,
  onHead: (head: string, rest: Buffer) => void,
) {
  let buffered = Buffer.alloc(0)
  const data = (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk])
    const end = buffered.indexOf("\r\n\r\n")
    if (end < 0) {
      if (buffered.byteLength > 65_536) socket.destroy()
      return
    }
    socket.off("data", data)
    onHead(
      buffered.subarray(0, end).toString("latin1"),
      buffered.subarray(end + 4),
    )
  }
  socket.on("data", data)
}

function forwardedHeaders(
  headers: http.IncomingHttpHeaders,
  front: Front,
  caller: string,
): http.OutgoingHttpHeaders {
  const kept: http.OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    if (name.startsWith("outer-front-") || DROPPED_HEADERS.has(name)) continue
    kept[name] = value
  }
  kept["Outer-Front-Token"] = front.token
  kept["Outer-Front-Caller"] = caller
  kept["Outer-Front-Scheme"] = "https"
  return kept
}

function forwardedHead(
  request: http.IncomingMessage,
  front: Front,
  caller: string,
) {
  const lines = [`${request.method} ${request.url} HTTP/1.1`]
  for (const [name, value] of Object.entries(
    forwardedHeaders(request.headers, front, caller),
  ))
    for (const each of Array.isArray(value) ? value : [value])
      lines.push(`${name}: ${String(each)}`)
  return `${lines.join("\r\n")}\r\n\r\n`
}

type HelperStatus = {
  readonly protocol: string
  readonly backend: string
  readonly authUrl: string | null
  readonly dnsName: string | null
  readonly addresses: ReadonlyArray<string>
  readonly certDomains: ReadonlyArray<string>
  readonly magicDNS: boolean
  readonly certificateReady: boolean
  readonly certificateExpiry: string | null
  readonly certificateError: string | null
  readonly keyExpiry: string | null
  readonly tagged: boolean
  readonly loginName: string | null
  readonly admit: string | null
  readonly serving: boolean
  readonly stateGeneration: number
  readonly proxyPort: number | null
  readonly health: ReadonlyArray<string>
  readonly peers: ReadonlyArray<{
    readonly dnsName: string
    readonly path: "direct" | "relayed"
  }>
}

export function serveScriptedTailnet(input: {
  readonly authority: SecureRouteAuthority | undefined
}) {
  return Effect.gen(function* () {
    if (input.authority === undefined)
      return yield* driverError(
        "unavailable",
        "This product gives the driver no authority to serve a scripted tailnet.",
      )
    const issued = input.authority()
    const token = randomBytes(24).toString("base64url")
    const tailnet = {
      certificates: true,
      approval: false,
      issued: 0,
      nextAddress: 10,
    }
    const devices = new Map<string, Identity>()
    const helpers: Array<Helper> = []
    const gateways = new Set<string>()
    const callers = new Map<number, string>()
    const forwarded: Array<ForwardedRequest> = []
    const closers: Array<() => void> = []
    const contexts = new Map<string, tls.SecureContext>()
    const contextFor = (name: string) => {
      const held = contexts.get(name)
      if (held !== undefined) return held
      const made = issued.secureContextFor(name)
      contexts.set(name, made)
      return made
    }
    const makeIdentity = (fields: {
      readonly user: string
      readonly label: string
      readonly nodeKey?: string
    }): Identity => {
      tailnet.nextAddress += 1
      return {
        nodeKey: fields.nodeKey ?? randomBytes(16).toString("hex"),
        address: `100.64.0.${tailnet.nextAddress}`,
        user: fields.user,
        label: fields.label,
        hostname: fields.label,
        dnsName: null,
        tagged: false,
        signedIn: false,
        approved: false,
        keyExpiry: null,
        relayed: false,
        notReadyUntil: 0,
        certificates: new Set(),
        dialed: new Set(),
      }
    }
    const running = (identity: Identity, now: number) =>
      identity.signedIn &&
      identity.dnsName !== null &&
      (identity.keyExpiry === null || identity.keyExpiry > now) &&
      (!tailnet.approval || identity.approved)
    const byAddress = (address: string) =>
      [...devices.values()].find((identity) => identity.address === address)
    const assignName = (identity: Identity) => {
      const taken = new Set(
        [...devices.values()]
          .filter((other) => other !== identity && other.dnsName !== null)
          .map((other) => other.dnsName),
      )
      for (let suffix = 0; ; suffix++) {
        const label =
          suffix === 0 ? identity.hostname : `${identity.hostname}-${suffix}`
        const name = `${label}.${SCRIPTED_TAILNET_DOMAIN}`
        if (!taken.has(name)) {
          identity.dnsName = name
          return
        }
      }
    }
    const savedOf = (
      identity: Identity | null,
      certificates: ReadonlyArray<string>,
    ): SavedState =>
      identity === null
        ? { format: STATE_FORMAT, certificates }
        : {
            format: STATE_FORMAT,
            nodeKey: identity.nodeKey,
            hostname: identity.hostname,
            signedIn: identity.signedIn,
            keyExpiry: identity.keyExpiry,
            tagged: identity.tagged,
            certificates,
          }
    const remember = (helper: Helper) => {
      const identity = helper.started?.identity ?? null
      helper.saved = savedOf(
        identity,
        identity === null
          ? (helper.saved?.certificates ?? [])
          : [...identity.certificates],
      )
      helper.generation += 1
    }
    const loginLink = () =>
      `${SCRIPTED_TAILNET_LOGIN}/a/${randomBytes(8).toString("hex")}`
    const record = (entry: ForwardedRequest) => {
      forwarded.push(entry)
      if (forwarded.length > RECORDED_REQUESTS) forwarded.shift()
    }
    const forwardOf = (identity: Identity, port: number) => {
      const started = helpers.find(
        (helper) => helper.live && helper.started?.identity === identity,
      )?.started
      const target = started?.forwards.get(port)
      return started === undefined || started === null || target === undefined
        ? undefined
        : { started, target }
    }
    const carryForward = (input: {
      readonly from: Identity
      readonly client: net.Socket
      readonly target: string
      readonly rest: Buffer
      readonly answer: boolean
    }) => {
      const separator = input.target.lastIndexOf(":")
      const name = input.target
        .slice(0, separator)
        .toLowerCase()
        .replace(/\.$/u, "")
      const port = Number(input.target.slice(separator + 1))
      const now = Date.now()
      const peer = [...devices.values()].find(
        (identity) =>
          running(identity, now) &&
          (identity.dnsName === name || identity.address === name),
      )
      const forward = peer === undefined ? undefined : forwardOf(peer, port)
      if (
        peer === undefined ||
        forward === undefined ||
        !running(input.from, now)
      )
        return false
      record({
        from: input.from.dnsName ?? input.from.label,
        to: peer.dnsName ?? peer.hostname,
        method: "CONNECT",
        path: `:${String(port)}`,
        status: 200,
      })
      input.client.allowHalfOpen = true
      const upstream = net.connect({
        port: forward.target,
        host: "127.0.0.1",
        allowHalfOpen: true,
      })
      forward.started.carried.add(input.client)
      forward.started.carried.add(upstream)
      const forget = () => {
        forward.started.carried.delete(input.client)
        forward.started.carried.delete(upstream)
      }
      upstream.once("close", forget)
      upstream.once("connect", () => {
        if (input.answer)
          input.client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (input.rest.byteLength > 0) upstream.write(input.rest)
        input.client.pipe(upstream).pipe(input.client)
      })
      upstream.on("error", () => input.client.destroy())
      input.client.on("close", () => upstream.destroy())
      return true
    }
    const servingOf = (identity: Identity) =>
      helpers.find(
        (helper) =>
          helper.live &&
          helper.started?.identity === identity &&
          helper.started.serving !== null,
      )?.started ?? null
    const admits = (started: Started, caller: Identity | undefined) =>
      caller !== undefined &&
      (started.admit === "tailnet" ||
        started.identity.tagged ||
        (caller.user === started.identity.user && !caller.tagged))
    const authorized = (
      presented: string | undefined,
      authorization: string,
    ) => {
      if (presented === authorization) return true
      const [scheme = "", encoded = ""] = (presented ?? "").split(" ")
      if (scheme.toLowerCase() !== "basic") return false
      const decoded = Buffer.from(encoded, "base64").toString("utf8")
      const separator = decoded.indexOf(":")
      return (
        separator >= 0 &&
        `Bearer ${decoded.slice(separator + 1)}` === authorization
      )
    }
    const proxyServer = (owner: {
      readonly identity: Identity
      readonly authorization: string
    }) =>
      net.createServer((client) => {
        client.on("error", () => client.destroy())
        readHead(client, (head, rest) => {
          const [line = "", ...lines] = head.split("\r\n")
          const [method, target] = line.split(" ")
          const presented = lines
            .find((entry) =>
              entry.toLowerCase().startsWith("proxy-authorization:"),
            )
            ?.slice("proxy-authorization:".length)
            .trim()
          if (
            method === "CONNECT" &&
            authorized(presented, owner.authorization) &&
            carryForward({
              from: owner.identity,
              client,
              target: target ?? "",
              rest,
              answer: true,
            })
          )
            return
          const now = Date.now()
          const [host = "", portText = ""] = (target ?? "").split(":")
          const name = host.toLowerCase().replace(/\.$/u, "")
          const peer = [...devices.values()].find(
            (identity) =>
              running(identity, now) &&
              (identity.dnsName === name || identity.address === name),
          )
          const peerStarted = peer === undefined ? null : servingOf(peer)
          const exposed =
            peerStarted === null || portText === "443"
              ? undefined
              : peerStarted.ports.get(Number(portText))
          if (
            method === "CONNECT" &&
            authorized(presented, owner.authorization) &&
            running(owner.identity, now) &&
            peerStarted !== null &&
            exposed !== undefined
          ) {
            const ownDevice =
              !peerStarted.identity.tagged &&
              owner.identity.user === peerStarted.identity.user &&
              !owner.identity.tagged
            record({
              from: owner.identity.dnsName ?? owner.identity.label,
              to: peerStarted.identity.dnsName ?? peerStarted.identity.hostname,
              method: "CONNECT",
              path: `:${portText}`,
              status: ownDevice ? 200 : 403,
            })
            if (!ownDevice) {
              client.end(
                "HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n",
              )
              return
            }
            client.allowHalfOpen = true
            const upstream = net.connect({
              port: exposed.target,
              host: "127.0.0.1",
              allowHalfOpen: true,
            })
            upstream.once("connect", () => {
              client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
              if (exposed.tls) {
                const name =
                  peerStarted.identity.dnsName ??
                  `${peerStarted.identity.hostname}.${SCRIPTED_TAILNET_DOMAIN}`
                const secure = new tls.TLSSocket(client, {
                  isServer: true,
                  secureContext: contextFor(name),
                })
                secure.on("error", () => secure.destroy())
                secure.pipe(upstream).pipe(secure)
                if (rest.byteLength > 0) client.unshift(rest)
                return
              }
              if (rest.byteLength > 0) upstream.write(rest)
              client.pipe(upstream).pipe(client)
            })
            upstream.on("error", () => client.destroy())
            client.on("close", () => upstream.destroy())
            return
          }
          const served =
            peer === undefined ? null : (servingOf(peer)?.serving ?? null)
          const refusal =
            method !== "CONNECT"
              ? "405 Method Not Allowed"
              : !authorized(presented, owner.authorization)
                ? "407 Proxy Authentication Required"
                : !running(owner.identity, now)
                  ? "503 Service Unavailable"
                  : peer === undefined
                    ? "403 Forbidden"
                    : portText !== "443" || served === null
                      ? "502 Bad Gateway"
                      : null
          if (refusal !== null || served === null) {
            const challenge = refusal?.startsWith("407")
              ? 'proxy-authenticate: Bearer\r\nproxy-authenticate: Basic realm="Outer"\r\n'
              : ""
            client.end(
              `HTTP/1.1 ${refusal ?? "502 Bad Gateway"}\r\n${challenge}connection: close\r\ncontent-length: 0\r\n\r\n`,
            )
            return
          }
          const upstream = net.connect(served.port, "127.0.0.1", () => {
            if (peer?.dnsName !== null && peer?.dnsName !== undefined)
              owner.identity.dialed.add(peer.dnsName)
            const local = upstream.localPort ?? 0
            callers.set(local, owner.identity.address)
            upstream.once("close", () => callers.delete(local))
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
            if (rest.byteLength > 0) upstream.write(rest)
            client.pipe(upstream).pipe(client)
          })
          upstream.on("error", () => client.destroy())
          client.on("close", () => upstream.destroy())
        })
      })
    const terminator = (started: Started) => {
      const identity = started.identity
      const front = started.front
      const callerPorts = new WeakMap<ConnectionSocket, number>()
      const callerOf = (socket: ConnectionSocket) =>
        byAddress(callers.get(callerPorts.get(socket) ?? 0) ?? "")
      const server = http.createServer((request, response) => {
        const caller = callerOf(request.socket)
        const path = request.url ?? "/"
        const to = identity.dnsName ?? identity.hostname
        const from = caller?.dnsName ?? caller?.label ?? "unknown"
        if (front === null || !admits(started, caller)) {
          record({ from, to, method: request.method ?? "", path, status: 403 })
          response.writeHead(403, {
            "content-type": "text/plain",
            connection: "close",
          })
          response.end(REFUSAL)
          return
        }
        const upstream = http.request(
          {
            socketPath: front.socket,
            method: request.method,
            path,
            headers: forwardedHeaders(
              request.headers,
              front,
              caller?.address ?? "",
            ),
          },
          (reply) => {
            record({
              from,
              to,
              method: request.method ?? "",
              path,
              status: reply.statusCode ?? 502,
            })
            response.writeHead(reply.statusCode ?? 502, reply.headers)
            reply.pipe(response)
          },
        )
        upstream.on("error", () => {
          record({ from, to, method: request.method ?? "", path, status: 502 })
          if (!response.headersSent) response.writeHead(502)
          response.end()
        })
        request.pipe(upstream)
      })
      server.on("upgrade", (request, socket, head) => {
        const caller = callerOf(request.socket) ?? callerOf(socket)
        socket.on("error", () => socket.destroy())
        if (front === null || !admits(started, caller)) {
          socket.end(
            `HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n${REFUSAL}`,
          )
          return
        }
        const upstream = net.connect(front.socket, () => {
          upstream.write(forwardedHead(request, front, caller?.address ?? ""))
          if (head.byteLength > 0) upstream.write(head)
          socket.pipe(upstream).pipe(socket)
        })
        upstream.on("error", () => socket.destroy())
        socket.on("close", () => upstream.destroy())
      })
      return net.createServer((raw) => {
        const name =
          identity.dnsName ?? `${identity.hostname}.${SCRIPTED_TAILNET_DOMAIN}`
        const secure = new tls.TLSSocket(raw, {
          isServer: true,
          secureContext: contextFor(name),
        })
        callerPorts.set(secure, raw.remotePort ?? 0)
        secure.on("error", () => secure.destroy())
        server.emit("connection", secure)
      })
    }
    const stopServing = (started: Started) => {
      started.serving?.close()
      started.serving = null
    }
    const endStarted = (started: Started) => {
      stopServing(started)
      started.proxy.close()
      started.forwards = new Map()
      for (const socket of started.carried) socket.destroy()
      started.carried.clear()
    }
    const serve = (helper: Helper, started: Started) => {
      const name = started.identity.dnsName
      if (
        name === null ||
        started.front === null ||
        started.serving !== null ||
        started.fetching ||
        !tailnet.certificates
      )
        return
      if (!started.identity.certificates.has(name)) {
        started.fetching = true
        setTimeout(() => {
          started.fetching = false
          if (!helper.live || helper.started !== started) return
          tailnet.issued += 1
          started.identity.certificates.add(name)
          remember(helper)
          serve(helper, started)
        }, CERTIFICATE_DELAY_MS)
        return
      }
      started.fetching = true
      void listen(terminator(started)).then(
        (served) => {
          started.fetching = false
          if (!helper.live || helper.started !== started) served.close()
          else started.serving = served
        },
        () => {
          started.fetching = false
        },
      )
    }
    const backendOf = (identity: Identity, now: number) => {
      const expired = identity.keyExpiry !== null && identity.keyExpiry <= now
      if (!identity.signedIn || expired) return "NeedsLogin"
      return tailnet.approval && !identity.approved
        ? "NeedsMachineAuth"
        : "Running"
    }
    const advance = (helper: Helper) => {
      const started = helper.started
      if (
        started !== null &&
        backendOf(started.identity, Date.now()) === "Running"
      )
        serve(helper, started)
    }
    const describe = (helper: Helper): HelperStatus => {
      const started = helper.started
      const idle: HelperStatus = {
        protocol: HELPER_PROTOCOL,
        backend: "NoState",
        authUrl: null,
        dnsName: null,
        addresses: [],
        certDomains: [],
        magicDNS: false,
        certificateReady: false,
        certificateExpiry: null,
        certificateError: null,
        keyExpiry: null,
        tagged: false,
        loginName: null,
        admit: null,
        serving: false,
        stateGeneration: helper.generation,
        proxyPort: null,
        health: [],
        peers: [],
      }
      if (started === null) return idle
      const identity = started.identity
      const backend = backendOf(identity, Date.now())
      const runs = backend === "Running"
      const name = identity.dnsName
      const heldBack = identity.notReadyUntil > Date.now()
      return {
        ...idle,
        backend,
        authUrl: backend === "NeedsLogin" ? started.authUrl : null,
        dnsName: identity.signedIn ? name : null,
        addresses: identity.signedIn ? [identity.address] : [],
        certDomains:
          runs && tailnet.certificates && name !== null ? [name] : [],
        magicDNS: runs,
        certificateReady:
          runs && name !== null && identity.certificates.has(name) && !heldBack,
        certificateError: heldBack
          ? "the scripted tailnet holds the certificate back"
          : null,
        keyExpiry:
          identity.keyExpiry === null
            ? null
            : new Date(identity.keyExpiry).toISOString(),
        tagged: identity.tagged,
        loginName: identity.signedIn && !identity.tagged ? identity.user : null,
        admit: started.admit,
        serving: runs && started.serving !== null,
        proxyPort: started.proxy.port,
        peers: runs
          ? [...identity.dialed].toSorted().flatMap((dnsName) => {
              const peer = [...devices.values()].find(
                (candidate) =>
                  candidate.dnsName === dnsName &&
                  running(candidate, Date.now()),
              )
              return peer === undefined
                ? []
                : [
                    {
                      dnsName,
                      path:
                        identity.relayed || peer.relayed
                          ? ("relayed" as const)
                          : ("direct" as const),
                    },
                  ]
            })
          : [],
      }
    }
    const exported = (helper: Helper) => ({
      generation: helper.generation,
      state: Buffer.from(
        JSON.stringify(helper.saved ?? savedOf(null, [])),
      ).toString("base64"),
    })
    const restore = (state: string | null, hostname: string) => {
      if (state === null)
        return Option.some(makeIdentity({ user: PERSON, label: hostname }))
      const saved = decodeSaved(Buffer.from(state, "base64").toString("utf8"))
      if (Option.isNone(saved)) return Option.none<Identity>()
      const value = saved.value
      const known =
        value.nodeKey === undefined ? undefined : devices.get(value.nodeKey)
      const identity =
        known ??
        makeIdentity({
          user: PERSON,
          label: hostname,
          ...(value.nodeKey === undefined ? {} : { nodeKey: value.nodeKey }),
        })
      if (known === undefined) {
        identity.signedIn = value.signedIn ?? false
        identity.keyExpiry = value.keyExpiry ?? null
        identity.tagged = value.tagged ?? false
        identity.approved = identity.signedIn
      }
      for (const certificate of value.certificates)
        identity.certificates.add(certificate)
      return Option.some(identity)
    }
    const start = async (
      helper: Helper,
      body: Schema.Json,
    ): Promise<Answer> => {
      const request = Schema.decodeUnknownOption(StartSchema)(body)
      if (Option.isNone(request))
        return refused(400, "the start request is not valid JSON")
      const value = request.value
      if (!HOSTNAME_PATTERN.test(value.hostname))
        return refused(400, "hostname must be one lowercase DNS label")
      if (value.authKey !== null && !value.authKey.startsWith("tskey-"))
        return refused(400, "authKey is not a Tailscale key")
      if (value.proxyToken.length < 16)
        return refused(400, "proxyToken is too short")
      if (
        value.front !== null &&
        (!value.front.socket.startsWith("/") || value.front.token.length < 16)
      )
        return refused(400, "front must name an absolute socket and a token")
      if (helper.started !== null)
        return refused(409, "the device is already started")
      const restored = restore(value.state, value.hostname)
      if (Option.isNone(restored))
        return refused(400, "state is not a base64 tsnet state document")
      const identity = restored.value
      const renamed = identity.hostname !== value.hostname
      identity.hostname = value.hostname
      if (value.authKey !== null && !identity.signedIn) {
        identity.signedIn = true
        identity.approved = true
        identity.keyExpiry = Date.now() + KEY_LIFETIME_MS
      }
      if (identity.signedIn && (identity.dnsName === null || renamed))
        assignName(identity)
      if (identity.signedIn) devices.set(identity.nodeKey, identity)
      const authorization = `Bearer ${value.proxyToken}`
      const proxy = await listen(proxyServer({ identity, authorization }))
      helper.started = {
        identity,
        admit: value.admit,
        front: value.front,
        proxyToken: value.proxyToken,
        authUrl: identity.signedIn ? null : loginLink(),
        proxy,
        serving: null,
        fetching: false,
        ports: new Map(),
        forwards: new Map(),
        carried: new Set(),
      }
      helper.saved = savedOf(identity, [...identity.certificates])
      if (value.state === null || renamed) helper.generation += 1
      return answer(204)
    }
    const handle = async (
      helper: Helper,
      method: string,
      path: string,
      body: Schema.Json,
    ): Promise<Answer> => {
      const route = `${method} ${path}`
      if (route === "POST /v1/start") return start(helper, body)
      if (route === "GET /v1/status") {
        advance(helper)
        return answer(200, describe(helper))
      }
      if (route === "GET /v1/state")
        return helper.saved === null
          ? refused(409, "the device was never started")
          : answer(200, exported(helper))
      if (route === "POST /v1/settings") {
        const settings = Schema.decodeUnknownOption(SettingsSchema)(body)
        if (Option.isNone(settings))
          return refused(400, "admit must be same-user or tailnet")
        if (helper.started === null)
          return refused(409, "the device is not started")
        helper.started.admit = settings.value.admit
        return answer(204)
      }
      if (route === "POST /v1/ports") {
        const ports = Schema.decodeUnknownOption(PortsSchema)(body)
        if (
          Option.isNone(ports) ||
          ports.value.ports.some((port) => port.port === 443)
        )
          return refused(
            400,
            "a served port is between 1 and 65535 and is not 443",
          )
        if (helper.started === null)
          return refused(409, "the device is not started")
        const tagged = helper.started.identity.tagged
        helper.started.ports = tagged
          ? new Map()
          : new Map(
              ports.value.ports.map((port) => [
                port.port,
                { tls: port.tls, target: port.target },
              ]),
            )
        return answer(200, {
          ports: ports.value.ports.map((port) => ({
            port: port.port,
            served: !tagged,
            ...(tagged ? { reason: TAGGED_DEVICE_REASON } : {}),
          })),
        })
      }
      if (route === "POST /v1/forwards") {
        const forwards = Schema.decodeUnknownOption(ForwardsSchema)(body)
        if (
          Option.isNone(forwards) ||
          forwards.value.forwards.some((forward) => forward.port === 443)
        )
          return refused(
            400,
            "a forwarded port is between 1 and 65535 and is not 443",
          )
        const started = helper.started
        if (started === null) return refused(409, "the device is not started")
        const held = started.identity.signedIn ? started.identity.address : null
        const kept = forwards.value.forwards.filter(
          (forward) => forward.host === held,
        )
        started.forwards = new Map(
          kept.map((forward) => [forward.port, forward.target]),
        )
        return answer(200, {
          forwards: forwards.value.forwards.map(
            (forward): Schema.Json =>
              forward.host === held
                ? { host: forward.host, port: forward.port, listening: true }
                : {
                    host: forward.host,
                    port: forward.port,
                    listening: false,
                    reason: `This computer's tailnet device does not hold ${forward.host} now.`,
                  },
          ),
        })
      }
      if (route === "POST /v1/logout") {
        const started = helper.started
        if (started === null) return refused(409, "the device is not started")
        endStarted(started)
        started.identity.signedIn = false
        started.identity.dnsName = null
        devices.delete(started.identity.nodeKey)
        helper.started = null
        helper.saved = savedOf(null, [...started.identity.certificates])
        helper.generation += 1
        return answer(200, exported(helper))
      }
      return refused(404, "not found")
    }
    const attach = (channel: net.Socket) => {
      let buffered = ""
      let helper: Helper | null = null
      channel.setEncoding("utf8")
      channel.on("error", () => channel.destroy())
      channel.on("close", () => {
        if (helper === null) return
        helper.live = false
        if (helper.started !== null) endStarted(helper.started)
      })
      channel.on("data", (chunk: string) => {
        buffered += chunk
        for (;;) {
          const end = buffered.indexOf("\n")
          if (end < 0) return
          const line = buffered.slice(0, end)
          buffered = buffered.slice(end + 1)
          if (helper === null) {
            const hello = decodeHello(line)
            if (
              Option.isNone(hello) ||
              hello.value.token !== token ||
              !gateways.has(hello.value.gateway)
            ) {
              channel.destroy()
              return
            }
            const attached: Helper = {
              helperId: helpers.length + 1,
              gateway: hello.value.gateway,
              pid: hello.value.pid,
              channel,
              generation: 0,
              saved: null,
              started: null,
              live: true,
            }
            helpers.push(attached)
            helper = attached
            channel.write(`${JSON.stringify({ ready: true })}\n`)
            continue
          }
          const request = decodeChannelRequest(line)
          if (Option.isNone(request)) {
            channel.destroy()
            return
          }
          const current = helper
          const { id, method, path, body } = request.value
          void handle(current, method, path, body).then(
            (reply) => channel.write(`${JSON.stringify({ id, ...reply })}\n`),
            () =>
              channel.write(
                `${JSON.stringify({ id, ...refused(500, "the scripted tailnet failed") })}\n`,
              ),
          )
        }
      })
    }
    const channel = yield* Effect.tryPromise({
      try: () => listen(net.createServer(attach)),
      catch: () =>
        driverError(
          "operation_failed",
          "The scripted tailnet could not listen.",
        ),
    })
    closers.push(() => channel.server.close())
    const virtualIdentities = new Map<string, Identity>()
    const virtual = yield* Effect.forEach(
      [
        { label: "phone", user: PERSON },
        { label: "stranger", user: STRANGER },
      ],
      (device) =>
        Effect.tryPromise({
          try: async () => {
            const identity = makeIdentity({
              user: device.user,
              label: device.label,
            })
            identity.signedIn = true
            identity.approved = true
            assignName(identity)
            devices.set(identity.nodeKey, identity)
            virtualIdentities.set(device.label, identity)
            const authorization = `Bearer ${randomBytes(24).toString("base64url")}`
            const proxy = await listen(proxyServer({ identity, authorization }))
            closers.push(() => proxy.server.close())
            return {
              label: device.label,
              user: device.user,
              address: identity.address,
              proxy: `http://127.0.0.1:${proxy.port}`,
              authorization,
            }
          },
          catch: () =>
            driverError(
              "operation_failed",
              "The scripted tailnet could not listen.",
            ),
        }),
    )
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const helper of helpers) {
          if (helper.started !== null) endStarted(helper.started)
          helper.channel.destroy()
        }
        for (const close of closers) close()
      }),
    )
    const helperView = (helper: Helper) => ({
      helperId: helper.helperId,
      pid: helper.pid,
      live: helper.live,
      started: helper.started !== null,
    })
    const deviceView = (gateway: string) => {
      const current = helpers.findLast(
        (helper) => helper.gateway === gateway && helper.live,
      )
      const started = current?.started ?? null
      if (current === undefined || started === null) return null
      const described = describe(current)
      return {
        hostname: started.identity.hostname,
        dnsName: started.identity.dnsName,
        address: started.identity.address,
        user: started.identity.user,
        signedIn: started.identity.signedIn,
        tagged: started.identity.tagged,
        keyExpiry:
          started.identity.keyExpiry === null
            ? null
            : new Date(started.identity.keyExpiry).toISOString(),
        authUrl: started.authUrl,
        admit: started.admit,
        proxyPort: started.proxy.port,
        serving: started.serving !== null,
        backend: described.backend,
        relayed: started.identity.relayed,
        peers: described.peers,
        forwards: [...started.forwards].map(([port, target]) => ({
          port,
          target,
        })),
        stateGeneration: current.generation,
      }
    }
    const view = (gateway: string) => {
      const device = deviceView(gateway)
      const name = device?.dnsName ?? null
      return {
        tailnet: {
          domain: SCRIPTED_TAILNET_DOMAIN,
          certificates: tailnet.certificates,
          approval: tailnet.approval,
          certificatesIssued: tailnet.issued,
        },
        device,
        helpers: helpers
          .filter((helper) => helper.gateway === gateway)
          .map(helperView),
        liveHelpers: helpers.filter(
          (helper) => helper.gateway === gateway && helper.live,
        ).length,
        forwarded: forwarded
          .filter(
            (entry) =>
              name !== null && (entry.to === name || entry.from === name),
          )
          .slice(-50),
      }
    }
    const carry = (label: string, target: string) =>
      Effect.gen(function* () {
        const from = virtualIdentities.get(label)
        if (from === undefined)
          return yield* driverError(
            "invalid_input",
            `The scripted tailnet has no device ${label}; it has ${[...virtualIdentities.keys()].join(" and ")}.`,
          )
        const served = yield* Effect.tryPromise({
          try: () =>
            listen(
              net.createServer((client) => {
                client.on("error", () => client.destroy())
                if (
                  !carryForward({
                    from,
                    client,
                    target,
                    rest: Buffer.alloc(0),
                    answer: false,
                  })
                )
                  client.destroy()
              }),
            ),
          catch: () =>
            driverError(
              "operation_failed",
              "The scripted tailnet could not listen.",
            ),
        })
        closers.push(served.close)
        return `127.0.0.1:${String(served.port)}`
      })
    return {
      carry,
      certificateAuthorityPem: issued.certificateAuthorityPem,
      secrets: [token, ...virtual.map((device) => device.authorization)],
      devices: virtual,
      register: (gateway: string) => {
        gateways.add(gateway)
        return { address: `127.0.0.1:${channel.port}`, gateway, token }
      },
      control: (gateway: string, control: TailnetControl) =>
        Effect.gen(function* () {
          if (control.certificates !== undefined)
            tailnet.certificates = control.certificates
          if (control.approval !== undefined)
            tailnet.approval = control.approval
          const current = helpers.findLast(
            (helper) => helper.gateway === gateway && helper.live,
          )
          const started = current?.started ?? null
          const needsDevice =
            control.signIn === true ||
            control.expire === true ||
            control.approve === true ||
            control.tagged !== undefined ||
            control.relayed !== undefined ||
            control.notReadyForMs !== undefined
          if (needsDevice && (current === undefined || started === null))
            return yield* driverError(
              "unavailable",
              "This Gateway's Tailscale helper has not started a device yet.",
            )
          if (current !== undefined && started !== null) {
            const identity = started.identity
            const now = Date.now()
            if (control.signIn === true) {
              const expired =
                identity.keyExpiry !== null && identity.keyExpiry <= now
              if (identity.signedIn && !expired)
                return yield* driverError(
                  "invalid_input",
                  "This Gateway's device is already signed in.",
                )
              identity.signedIn = true
              identity.approved = !tailnet.approval
              identity.keyExpiry = now + KEY_LIFETIME_MS
              if (identity.dnsName === null) assignName(identity)
              devices.set(identity.nodeKey, identity)
              started.authUrl = null
              remember(current)
            }
            if (control.approve === true) identity.approved = true
            if (control.tagged !== undefined) identity.tagged = control.tagged
            if (control.relayed !== undefined)
              identity.relayed = control.relayed
            if (control.notReadyForMs !== undefined)
              identity.notReadyUntil = now + control.notReadyForMs
            if (control.expire === true) {
              if (!identity.signedIn)
                return yield* driverError(
                  "invalid_input",
                  "This Gateway's device is not signed in.",
                )
              identity.keyExpiry = now - 1000
              started.authUrl = loginLink()
            }
          }
          if (control.kill === true) {
            const live = helpers.filter(
              (helper) => helper.gateway === gateway && helper.live,
            )
            if (live.length === 0)
              return yield* driverError(
                "unavailable",
                "This Gateway runs no Tailscale helper.",
              )
            for (const helper of live) process.kill(helper.pid, "SIGKILL")
          }
          return view(gateway)
        }),
    }
  })
}

export type ScriptedTailnet = Effect.Success<
  ReturnType<typeof serveScriptedTailnet>
>
