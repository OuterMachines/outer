import { Schema } from "effect"
import {
  PasswordSiteSchema,
  PasswordUsernameSchema,
} from "@outer/gate/contracts/passwords"

export const privateNetworkCanonicalHost = (host: string) => {
  const bare =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host
  if (bare.includes(":") && URL.canParse(`http://[${bare}]/`))
    return new URL(`http://[${bare}]/`).hostname.slice(1, -1)
  return bare.toLowerCase().replace(/\.$/u, "")
}

const HostSchema = Schema.String.check(
  Schema.makeFilter(
    (host) =>
      /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u.test(
        host,
      ) ||
      (host.includes(":") &&
        /^[0-9a-f:]+$/u.test(host) &&
        URL.canParse(`http://[${host}]/`) &&
        privateNetworkCanonicalHost(host) === host),
  ),
  Schema.isMaxLength(253),
)

export const PrivateNetworkDestinationSchema = Schema.Struct({
  host: HostSchema,
  ports: Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  ).check(Schema.isMinLength(1)),
})

export const PrivateNetworkConfigurationSchema = Schema.Struct({
  enabled: Schema.Boolean,
  credential: Schema.Struct({
    holder: Schema.Literal("space"),
    site: PasswordSiteSchema,
    username: PasswordUsernameSchema,
  }),
  allowedDestinations: Schema.Array(PrivateNetworkDestinationSchema).check(
    Schema.isMaxLength(128),
  ),
})

export type PrivateNetworkConfiguration =
  typeof PrivateNetworkConfigurationSchema.Type

export const PluginPrivateNetworkSchema = Schema.Struct({
  module: Schema.String.check(Schema.isPattern(/^dist\/[a-z0-9-]+\.mjs$/u)),
  nativeHelpers: Schema.Array(
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u)),
  ).check(
    Schema.isMinLength(1),
    Schema.makeFilter((entries) => new Set(entries).size === entries.length),
  ),
})

export type PluginPrivateNetwork = typeof PluginPrivateNetworkSchema.Type

export const PrivateNetworkStatusSchema = Schema.Struct({
  state: Schema.Literals(["connected", "disconnected"]),
  identity: Schema.String,
})

export type PrivateNetworkStatus = typeof PrivateNetworkStatusSchema.Type

export const privateNetworkHostMatches = (pattern: string, hostname: string) =>
  pattern.startsWith("*.")
    ? privateNetworkCanonicalHost(hostname).endsWith(pattern.slice(1)) &&
      privateNetworkCanonicalHost(hostname).length > pattern.length - 1
    : pattern === privateNetworkCanonicalHost(hostname)

export const OUTER_HOST_INTERNAL = "host.outer.internal"
const OUTER_COMPUTER_SUFFIX = ".outer"

export const outerComputerLabel = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 63)
    .replace(/-+$/u, "")

const distinctComputerLabel = (label: string, computerId: string) =>
  `${(label === "" ? "computer" : label).slice(0, 56).replace(/-+$/u, "")}-${computerId
    .replace(/^computer_/u, "")
    .replace(/[^a-z0-9]+/gu, "")
    .slice(0, 6)}`

export const outerComputerNames = (
  computers: ReadonlyArray<{
    readonly computerId: string
    readonly name: string
  }>,
): ReadonlyMap<string, string> => {
  const labelled = new Map(
    computers.map((computer) => [
      computer.computerId,
      outerComputerLabel(computer.name),
    ]),
  )
  const holders = new Map<string, number>()
  for (const label of labelled.values())
    holders.set(label, (holders.get(label) ?? 0) + 1)
  return new Map(
    [...labelled].map(([computerId, label]) => [
      computerId,
      (holders.get(label) ?? 0) > 1
        ? distinctComputerLabel(label, computerId)
        : label,
    ]),
  )
}

const OUTER_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u

export const OUTER_RESERVED_SERVICE_NAMES: ReadonlyArray<string> = [
  "host",
  "internal",
  "localhost",
  "outer",
]

export const outerServiceNamesProblem = (
  names: Readonly<Record<string, number>> | undefined,
) => {
  const problems = Object.keys(names ?? {}).flatMap((name) =>
    !OUTER_LABEL_PATTERN.test(name)
      ? [
          `${name} is not a service name: use lowercase letters, digits and dashes, starting and ending with a letter or digit.`,
        ]
      : OUTER_RESERVED_SERVICE_NAMES.includes(name)
        ? [`${name} is reserved; choose another service name.`]
        : [],
  )
  return problems.length === 0 ? undefined : problems.join(" ")
}

export const outerComputerDestination = (hostname: string) => {
  const host = privateNetworkCanonicalHost(hostname)
  if (host === OUTER_HOST_INTERNAL) return { kind: "this_computer" as const }
  if (!host.endsWith(OUTER_COMPUTER_SUFFIX)) return null
  const label = host.slice(0, -OUTER_COMPUTER_SUFFIX.length)
  return OUTER_LABEL_PATTERN.test(label)
    ? { kind: "named" as const, label }
    : null
}

export const COMPUTER_SERVICE_STREAM_PATH =
  "/gateway/v1/computers/computer-service"

export const ComputerServiceStreamRequestSchema = Schema.Struct({
  space: Schema.String.check(Schema.isMinLength(1)),
  task: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  place: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
}).annotate({
  description:
    "A paired computer asks this computer for a byte stream to one of its own listed services, for a Task of a Space, or with no Task for a program of the Space owner's on that computer, which only one of the owner's own computers may ask. With a place, from peer protocol 83, it asks instead for a port the Task opened in its place session on this computer, which the asking computer opened there; that stream counts its bytes with window frames. It is the query of a WebSocket upgrade signed with the asking computer's key.",
})

export const COMPUTER_SERVICE_STREAM_WINDOW_BYTES = 1_048_576

export const ComputerServiceStreamWindowSchema = Schema.Struct({
  window: Schema.Int.check(
    Schema.isBetween({
      minimum: 1,
      maximum: COMPUTER_SERVICE_STREAM_WINDOW_BYTES,
    }),
  ),
}).annotate({
  description:
    "A text frame of a stream to a Task's port: the side that sent it has passed on this many more of the other side's bytes, so the other side may send that many more. Each side may send 1 MiB before the first.",
})

export const ComputerServiceStreamDecisionSchema = Schema.Union([
  Schema.Struct({ open: Schema.Literal(true) }),
  Schema.Struct({
    refused: Schema.Struct({
      code: Schema.Literals(["destination", "transport"]),
      message: Schema.String,
    }),
  }),
]).annotate({
  description:
    "The first frame of a computer service stream: open, after which every binary frame is the service's bytes, or refused with why.",
})

export const ComputerServiceStreamEndSchema = Schema.Struct({
  end: Schema.Literal(true),
}).annotate({
  description:
    "A text frame saying the side that sent it has no more bytes to send; the stream stays open the other way.",
})

export const OUTER_NAMES_PATH = "/gateway/v1/internal/computer/outer-names"

export const OuterNamesOnThisComputerSchema = Schema.Struct({
  state: Schema.Literals(["on", "off", "unavailable"]),
  reason: Schema.optionalKey(Schema.String),
  install: Schema.String,
  undo: Schema.String,
}).annotate({
  description:
    "Whether .outer names work for every program on this Mac: on once its owner gave the administrator password for it, off until then and after its undo, unavailable on a computer that is not a Mac. install and undo are the exact scripts the administrator step runs.",
})
export type OuterNamesOnThisComputer =
  typeof OuterNamesOnThisComputerSchema.Type

export const OuterNamesChangeSchema = Schema.Struct({
  enabled: Schema.Boolean,
}).annotate({
  description:
    "Turn .outer names for every program on this Mac on or off; either way the Mac asks its owner for the administrator password once.",
})
