import net from "node:net"
import { Effect, Schema } from "effect"

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))

export const HELD_EGRESS_AUTHORITIES_FOLDER = "authorities"
export const HELD_EGRESS_CLIENT_FOLDER = "client"
export const HELD_EGRESS_CLIENTS_FOLDER = "clients"
export const HELD_EGRESS_FORWARDER_FILE = "forwarder.json"
export const HELD_EGRESS_LISTENING_FILE = "listening.json"
export const HELD_EGRESS_SOCKET = "proxy.sock"
export const HELD_EGRESS_INSIDE = "--inside"
export const HELD_EGRESS_INSIDE_FILE = "inside.json"
export const HELD_EGRESS_PROGRAMS_FOLDER = "programs"
export const HELD_EGRESS_TRUST_FOLDER = "trust"

export const HeldEgressForwarderSchema = Schema.Struct({
  accepts: Schema.NonEmptyString,
  target: Schema.Struct({
    address: Schema.NonEmptyString,
    port: Port,
    authorization: Schema.NonEmptyString,
  }),
}).annotate({
  identifier: "HeldEgressForwarder",
  description:
    "What a held egress forwarder reads for each new connection: the Proxy-Authorization its clients must present, and the current Gateway's broker listener with the Proxy-Authorization of its current launch for the session, which the forwarder puts in its place. Removing the file stops the forwarder.",
})
export type HeldEgressForwarder = typeof HeldEgressForwarderSchema.Type

export const HELD_EGRESS_SERVES = ["port", "socket"] as const

export const HeldEgressListeningSchema = Schema.Struct({
  pid: Schema.Int,
  port: Port,
  serves: Schema.optional(Schema.Array(Schema.Literals(HELD_EGRESS_SERVES))),
}).annotate({
  identifier: "HeldEgressListening",
  description:
    "Which process forwards a held session's egress, the loopback port it listens on and what it serves (its port, and the proxy.sock socket in its folder that a Linux sandbox reaches it through), written by the forwarder once it listens. A forwarder whose record does not name everything this build's forwarder serves is from an older build and is replaced.",
})

export const KeptCellAuthoritySchema = Schema.Struct({
  launchId: Schema.NonEmptyString,
  certificateAuthorityPem: Schema.NonEmptyString,
  certificateAuthorityFingerprint: Schema.NonEmptyString,
  privateKeyPem: Schema.NonEmptyString,
  notBefore: Schema.NonEmptyString,
  notAfter: Schema.NonEmptyString,
}).annotate({
  identifier: "KeptCellAuthority",
  description:
    "A place session's certificate authority kept on disk, readable only by the person, while a Task's place server holds things that outlive the Gateway, so the next Gateway's broker mints certificates the processes started before it still trust.",
})

const API_CLIENT_SHIM_START = "#!/bin/sh\nNO_PROXY= no_proxy= exec '"
const API_CLIENT_SHIM_END = `' "$@"\n`

export const apiClientShim = (target: string) =>
  `${API_CLIENT_SHIM_START}${target.replaceAll("'", `'\\''`)}${API_CLIENT_SHIM_END}`

export const apiClientShimTarget = (text: string) => {
  if (
    !text.startsWith(API_CLIENT_SHIM_START) ||
    !text.endsWith(API_CLIENT_SHIM_END)
  )
    return undefined
  const quoted = text.slice(
    API_CLIENT_SHIM_START.length,
    -API_CLIENT_SHIM_END.length,
  )
  const target = quoted.replaceAll(`'\\''`, "'")
  return target.length === 0 || apiClientShim(target) !== text
    ? undefined
    : target
}

export const processAlive = (pid: number) =>
  Effect.try(() => process.kill(pid, 0)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )

export const loopbackAnswers = (port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = net.connect({ host: "127.0.0.1", port })
    socket.once("connect", () => {
      socket.destroy()
      resume(Effect.succeed(true))
    })
    socket.once("error", () => {
      socket.destroy()
      resume(Effect.succeed(false))
    })
    return Effect.sync(() => socket.destroy())
  })
