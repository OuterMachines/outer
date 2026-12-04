import {
  ComputerAddressOriginSchema,
  ComputerAddressRouteKindSchema,
  ComputerAddressTrustSchema,
} from "@outer/gate/contracts/computer-addresses"
import { Data, type Effect, type Option, Predicate, Schema } from "effect"
import type { Scope } from "effect"

export class NetworkOptionError extends Data.TaggedError("NetworkOptionError")<{
  readonly code:
    | "configuration"
    | "credential"
    | "helper"
    | "secret"
    | "transport"
  readonly message: string
}> {}

const Text = Schema.Trim.check(Schema.isMinLength(1))
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))
const IsoTimestamp = Schema.String.check(Schema.isMinLength(1))

export const NetworkOptionAddressSchema = Schema.Struct({
  url: ComputerAddressOriginSchema,
  label: Text,
  trust: ComputerAddressTrustSchema,
  routeKind: ComputerAddressRouteKindSchema,
  advertised: Schema.optional(Schema.Boolean).annotate({
    description:
      "Whether this computer tells its other computers this address. Left out, an encrypted address is told and a plain one is not.",
  }),
})
export type NetworkOptionAddress = typeof NetworkOptionAddressSchema.Type

const IpAddress = Schema.String.check(Schema.isPattern(/^[0-9a-f.:]+$/iu))

export const NetworkOptionHostSchema = Schema.Struct({
  address: IpAddress,
  label: Text,
  routeKind: ComputerAddressRouteKindSchema,
}).annotate({
  description:
    "An IP address the option holds for this computer that its operating system does not have, such as the address of a device the option runs itself. Nothing on this computer can bind it, so Outer listens there only through the session's forwardPorts.",
})
export type NetworkOptionHost = typeof NetworkOptionHostSchema.Type

export const NetworkOptionListenSchema = Schema.Struct({
  hostname: Schema.String.check(Schema.isMinLength(1)),
  port: Port,
  tls: Schema.Boolean,
})
export type NetworkOptionListen = typeof NetworkOptionListenSchema.Type

const DnsDomain = Schema.String.check(
  Schema.isPattern(
    /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/u,
  ),
)
const IpNetwork = Schema.String.check(
  Schema.isPattern(/^[0-9a-f.:]+\/\d{1,3}$/iu),
)

export const NetworkOptionReachSchema = Schema.Struct({
  domains: Schema.Array(DnsDomain).annotate({
    description:
      "DNS names the option reaches: a host that is one of them, or ends in a dot and one of them.",
  }),
  networks: Schema.Array(IpNetwork).annotate({
    description:
      "IP networks the option reaches, each an address and a prefix length, such as 100.64.0.0/10.",
  }),
}).annotate({
  description:
    "The hosts an http-proxy option reaches that this computer may not reach by itself. Outer sends a first contact with such a host through the option before it tries the host directly.",
})
export type NetworkOptionReach = typeof NetworkOptionReachSchema.Type

export const NetworkOptionDialSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("direct") }),
  Schema.Struct({
    kind: Schema.Literal("http-proxy"),
    url: Schema.String,
    authorization: Schema.String,
    reaches: Schema.optional(NetworkOptionReachSchema),
  }),
])
export type NetworkOptionDial = typeof NetworkOptionDialSchema.Type

const ApplicableActionsSchema = Schema.optional(Schema.Array(Text)).annotate({
  description:
    "The ids of the option's declared actions that apply in this state. Left out, every declared action applies.",
})

export const NetworkOptionStatusSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("starting"),
    message: Schema.optional(Text),
    actions: ApplicableActionsSchema,
  }),
  Schema.Struct({
    state: Schema.Literal("needs_you"),
    url: Schema.String,
    message: Text,
    actions: ApplicableActionsSchema,
  }),
  Schema.Struct({
    state: Schema.Literal("ready"),
    listen: Schema.Array(NetworkOptionListenSchema),
    addresses: Schema.Array(NetworkOptionAddressSchema),
    dial: NetworkOptionDialSchema,
    hosts: Schema.optional(Schema.Array(NetworkOptionHostSchema)).annotate({
      description:
        "The addresses Outer may ask the session's forwardPorts to listen on. forwardPorts is given every host:port Outer wants held, closes any other it holds, and for each listens there and passes every connection's bytes, unread and unchanged, to 127.0.0.1 at its target: it never terminates TLS, and it admits every device the option's network lets through, so whoever listens at the target proves who connected.",
    }),
    renewBy: Schema.optional(IsoTimestamp),
    notes: Schema.optional(Schema.Array(Text)),
    actions: ApplicableActionsSchema,
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    reason: Text,
    actions: ApplicableActionsSchema,
  }),
])
export type NetworkOptionStatus = typeof NetworkOptionStatusSchema.Type

export type NetworkOptionOpen = {
  readonly computer: {
    readonly computerId: string
    readonly displayName: string
  }
  readonly settings: Schema.JsonObject
  readonly gateway: {
    readonly mainHost: string
    readonly mainPort: number
    readonly tlsPort: number | null
  }
  readonly forward:
    | { readonly socket: string; readonly token: string }
    | undefined
  readonly credential: { readonly reveal: () => string } | undefined
  readonly secret: {
    readonly read: Effect.Effect<Option.Option<string>, NetworkOptionError>
    readonly write: (value: string) => Effect.Effect<void, NetworkOptionError>
  }
  readonly deviceIdentity: {
    readonly location: string
    readonly read: Effect.Effect<Option.Option<string>, NetworkOptionError>
    readonly write: (value: string) => Effect.Effect<void, NetworkOptionError>
  }
  readonly directory: string
  readonly spawn: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<void, NetworkOptionError, Scope.Scope>
}

export const NetworkOptionSettingsOutcomeSchema = Schema.Literals([
  "applied",
  "reopen",
]).annotate({
  description:
    "applied: the session took the changed settings while it runs. reopen: Outer must close the session and open it again with them.",
})
export type NetworkOptionSettingsOutcome =
  typeof NetworkOptionSettingsOutcomeSchema.Type

export type NetworkOptionServedPort = {
  readonly port: number
  readonly tls: boolean
  readonly target: number
}

export type NetworkOptionServedPortAnswer = {
  readonly port: number
  readonly served: boolean
  readonly reason: string | null
}

export type NetworkOptionForwardedPort = {
  readonly host: string
  readonly port: number
  readonly target: number
}

export type NetworkOptionForwardedPortAnswer = {
  readonly host: string
  readonly port: number
  readonly listening: boolean
  readonly reason: string | null
}

export type NetworkOptionSession = {
  readonly status: Effect.Effect<NetworkOptionStatus, NetworkOptionError>
  readonly servePorts?: (
    ports: ReadonlyArray<NetworkOptionServedPort>,
  ) => Effect.Effect<
    ReadonlyArray<NetworkOptionServedPortAnswer>,
    NetworkOptionError
  >
  readonly forwardPorts?: (
    ports: ReadonlyArray<NetworkOptionForwardedPort>,
  ) => Effect.Effect<
    ReadonlyArray<NetworkOptionForwardedPortAnswer>,
    NetworkOptionError
  >
  readonly act: (action: string) => Effect.Effect<void, NetworkOptionError>
  readonly applySettings?: (
    settings: Schema.JsonObject,
  ) => Effect.Effect<NetworkOptionSettingsOutcome, NetworkOptionError>
  readonly close: Effect.Effect<void, NetworkOptionError>
}

export type NetworkOption = {
  readonly open: (
    input: NetworkOptionOpen,
  ) => Effect.Effect<NetworkOptionSession, NetworkOptionError, Scope.Scope>
}

export const NetworkOptionModuleSchema = Schema.Struct({
  networkOption: Schema.Struct({
    open: Schema.declare<NetworkOption["open"]>(
      (value): value is NetworkOption["open"] => Predicate.isFunction(value),
    ),
  }),
})
