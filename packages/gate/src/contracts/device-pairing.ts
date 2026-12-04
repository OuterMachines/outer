import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { Schema } from "effect"

export const DEVICE_PAIRING_LIFETIME_MS = 600_000
export const DEVICE_PAIRING_WRONG_GUESS_LIMIT = 5
export const DEVICE_PAIRING_LINK_ROUTE = "/pair/"
export const COMPUTER_PAIRING_LINK_ROUTE = "/join/"

export const DevicePairingKindSchema = Schema.Literals(["client", "computer"])
export type DevicePairingKind = Schema.Schema.Type<
  typeof DevicePairingKindSchema
>

export const DevicePairingIdSchema = Schema.String.check(
  Schema.isPattern(/^device-pairing:[0-9a-f-]{36}$/),
)
export type DevicePairingId = Schema.Schema.Type<typeof DevicePairingIdSchema>

export const DevicePairingStatusSchema = Schema.Literals([
  "waiting",
  "used",
  "expired",
  "replaced",
  "spent",
])
export type DevicePairingStatus = Schema.Schema.Type<
  typeof DevicePairingStatusSchema
>

export const DevicePairingAddedSchema = Schema.Struct({
  kind: DevicePairingKindSchema,
  id: GatewayNonEmptyStringSchema,
  name: GatewayNonEmptyStringSchema,
})
export type DevicePairingAdded = Schema.Schema.Type<
  typeof DevicePairingAddedSchema
>

export const DevicePairingCreateInputSchema = Schema.Struct({
  kind: DevicePairingKindSchema,
  interactionRequestId: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The Connect a device card the code is for. The code is then made by the computer holding the card's Task, when that is another of the person's computers, so the code works where the card's conversation is held; this computer makes it when that computer cannot.",
  }),
})
export type DevicePairingCreateInput = Schema.Schema.Type<
  typeof DevicePairingCreateInputSchema
>

export const DevicePairingComputerSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
  name: GatewayNonEmptyStringSchema,
})
export type DevicePairingComputer = Schema.Schema.Type<
  typeof DevicePairingComputerSchema
>

const DevicePairingMadeSchema = Schema.Struct({
  pairingId: DevicePairingIdSchema,
  kind: DevicePairingKindSchema,
  code: GatewayNonEmptyStringSchema.annotate({
    description:
      "The code a new device enters, shown as XXXX-XXXX. It is returned once, when the pairing is made, and the Gateway keeps only its hash.",
  }),
  expiresAt: GatewayNonEmptyStringSchema,
})

export const DevicePairingCreatedSchema = Schema.Struct({
  ...DevicePairingMadeSchema.fields,
  computer: Schema.optional(DevicePairingComputerSchema).annotate({
    description:
      "The computer that made the code, when another of the person's computers made it: the one holding the card's Task. The code works only there, so a device connects to that computer's addresses, and the pairing's state is read with ?computer=<computerId>.",
  }),
  madeHere: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Why this computer made the code instead of the computer holding the card's Task, when that computer could not make it.",
  }),
})
export type DevicePairingCreated = Schema.Schema.Type<
  typeof DevicePairingCreatedSchema
>

export const DevicePairingStateSchema = Schema.Struct({
  pairingId: DevicePairingIdSchema,
  kind: DevicePairingKindSchema,
  status: DevicePairingStatusSchema,
  expiresAt: GatewayNonEmptyStringSchema,
  added: Schema.NullOr(DevicePairingAddedSchema),
})
export type DevicePairingState = Schema.Schema.Type<
  typeof DevicePairingStateSchema
>

export const PairingCodeSchema = Schema.Trim.check(
  Schema.isMinLength(8),
  Schema.isMaxLength(16),
)

const linkRoutes = {
  client: DEVICE_PAIRING_LINK_ROUTE,
  computer: COMPUTER_PAIRING_LINK_ROUTE,
} as const satisfies Record<DevicePairingKind, string>

export const DEVICE_APP_CONNECT_LINK = "outer-mobile:///v1/connect"

const CERTIFICATE_PIN = /^[a-f0-9]{64}$/u

export type DevicePairingAddresses = {
  readonly gateways: ReadonlyArray<string>
  readonly pin: string | null
}

const queryValue = (value: string) =>
  encodeURIComponent(value).replace(/%3A/gu, ":").replace(/%2F/gu, "/")

const queryOf = (entries: ReadonlyArray<readonly [string, string]>) =>
  entries.map(([key, value]) => `${key}=${queryValue(value)}`).join("&")

const addressEntries = (
  addresses: DevicePairingAddresses,
): ReadonlyArray<readonly [string, string]> => [
  ...addresses.gateways.map((gateway) => ["gateway", gateway] as const),
  ...(addresses.pin === null ? [] : [["pin", addresses.pin] as const]),
]

export function deviceAppConnectLink(
  input: { readonly code: string } & DevicePairingAddresses,
) {
  return `${DEVICE_APP_CONNECT_LINK}?${queryOf([["code", input.code], ...addressEntries(input)])}`
}

export function devicePairingLink(
  input: {
    readonly origin: string
    readonly kind: DevicePairingKind
    readonly code: string
  } & Partial<DevicePairingAddresses>,
) {
  const link = `${input.origin.replace(/\/+$/u, "")}/#${linkRoutes[input.kind]}${encodeURIComponent(input.code)}`
  const entries = addressEntries({
    gateways: input.gateways ?? [],
    pin: input.pin ?? null,
  })
  return entries.length === 0 ? link : `${link}?${queryOf(entries)}`
}

export type DevicePairingLink = {
  readonly origin: string
  readonly kind: DevicePairingKind
  readonly code: string
} & DevicePairingAddresses

const gatewayOrigin = (text: string) => {
  if (!URL.canParse(text)) return undefined
  const url = new URL(text)
  return url.protocol === "https:" || url.protocol === "http:"
    ? url.origin
    : undefined
}

export type DeviceAppConnectLink = {
  readonly code: string
} & DevicePairingAddresses

export function parseDeviceAppConnectLink(
  text: string,
): DeviceAppConnectLink | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith(`${DEVICE_APP_CONNECT_LINK}?`)) return undefined
  const asked = new URLSearchParams(
    trimmed.slice(DEVICE_APP_CONNECT_LINK.length + 1),
  )
  const code = asked.get("code")?.trim() ?? ""
  const pin = asked.get("pin")
  const gateways = asked
    .getAll("gateway")
    .flatMap((gateway) => gatewayOrigin(gateway) ?? [])
  return code === "" || gateways.length === 0
    ? undefined
    : {
        code,
        gateways,
        pin: pin !== null && CERTIFICATE_PIN.test(pin) ? pin : null,
      }
}

export function parseDevicePairingLink(
  text: string,
): DevicePairingLink | undefined {
  if (!URL.canParse(text.trim())) return undefined
  const url = new URL(text.trim())
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
  const [route = "", query = ""] = url.hash.replace(/^#/u, "").split("?", 2)
  const asked = new URLSearchParams(query)
  const pin = asked.get("pin")
  for (const kind of DevicePairingKindSchema.literals) {
    const prefix = linkRoutes[kind]
    if (!route.startsWith(prefix)) continue
    const code = decodeURIComponent(route.slice(prefix.length)).trim()
    return code === ""
      ? undefined
      : {
          origin: url.origin,
          kind,
          code,
          gateways: asked
            .getAll("gateway")
            .flatMap((gateway) => gatewayOrigin(gateway) ?? []),
          pin: pin !== null && CERTIFICATE_PIN.test(pin) ? pin : null,
        }
  }
  return undefined
}

export const PairingSignInInputSchema = Schema.Struct({
  code: PairingCodeSchema,
  name: Schema.optional(GatewayNonEmptyStringSchema),
})
export type PairingSignInInput = Schema.Schema.Type<
  typeof PairingSignInInputSchema
>

export const PairingCodeRefusalCodeSchema = Schema.Literals([
  "pairing_code_required",
  "pairing_code_invalid",
  "pairing_code_expired",
  "pairing_code_used",
  "pairing_code_spent",
  "pairing_code_wrong_kind",
])
export type PairingCodeRefusalCode = Schema.Schema.Type<
  typeof PairingCodeRefusalCodeSchema
>

export const DEVICE_PAIRING_PEER_SCHEMA_VERSION = "device-pairing-peer.v1"
export const DEVICE_PAIRING_PEER_PATH = "/gateway/v1/computers/device-pairings"

export const DevicePairingPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(DEVICE_PAIRING_PEER_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  action: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("create"),
      pairingKind: DevicePairingKindSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("read"),
      pairingId: DevicePairingIdSchema,
    }),
  ]),
}).annotate({
  description:
    "Another computer of the person asks this computer to make a device pairing code for them, for a Connect a device card whose Task this computer holds, or reads the state of a pairing it asked for.",
})
export type DevicePairingPeerRequest = Schema.Schema.Type<
  typeof DevicePairingPeerRequestSchema
>

export const DevicePairingPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("created"),
    pairing: DevicePairingMadeSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("state"),
    state: DevicePairingStateSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("not-found") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: GatewayNonEmptyStringSchema,
  }),
])
export type DevicePairingPeerReply = Schema.Schema.Type<
  typeof DevicePairingPeerReplySchema
>
