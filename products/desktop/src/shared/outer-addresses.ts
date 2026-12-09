import {
  parseDeviceAppConnectLink,
  parseDevicePairingLink,
} from "@outer/gate/contracts/device-pairing"
import { Option, Schema } from "effect"
import {
  loopbackHost,
  OUTER_GATEWAY_DEFAULT_PORT,
  plainHttpAllowedHost,
} from "@/shared/network-host"

const CertificatePinSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
)

const OuterAddressTrustSchema = Schema.Literals([
  "pinned-certificate",
  "public-certificate",
  "none",
])
type OuterAddressTrust = typeof OuterAddressTrustSchema.Type

export const OuterAddressSchema = Schema.Struct({
  url: Schema.String,
  trust: OuterAddressTrustSchema,
  certificateSha256: Schema.NullOr(CertificatePinSchema),
  optionId: Schema.optionalKey(Schema.String),
})
export type OuterAddress = typeof OuterAddressSchema.Type

export const OuterComputerSchema = Schema.Struct({
  computerId: Schema.String,
  keyId: Schema.String,
  publicKeyMultibase: Schema.String,
  issuedAt: Schema.String,
  generation: Schema.Int,
})
export type OuterComputer = typeof OuterComputerSchema.Type

const TRUST_RANK = {
  "pinned-certificate": 0,
  "public-certificate": 1,
  none: 2,
} satisfies Readonly<Record<OuterAddressTrust, number>>

export const outerAddressHost = (url: string) =>
  URL.canParse(url)
    ? new URL(url).hostname.replace(/^\[|\]$/gu, "").toLowerCase()
    : ""

export const normalOuterAddress = (
  address: OuterAddress,
): OuterAddress | undefined => {
  if (!URL.canParse(address.url)) return undefined
  const url = new URL(address.url)
  if (url.username !== "" || url.password !== "") return undefined
  const encrypted = address.trust !== "none"
  if (url.protocol !== (encrypted ? "https:" : "http:")) return undefined
  if (address.trust === "pinned-certificate" && !address.certificateSha256)
    return undefined
  const normal: OuterAddress = {
    url: url.origin,
    trust: address.trust,
    certificateSha256:
      address.trust === "pinned-certificate" ? address.certificateSha256 : null,
  }
  return address.optionId === undefined
    ? normal
    : { ...normal, optionId: address.optionId }
}

export const outerAddressesInOrder = (
  addresses: ReadonlyArray<OuterAddress>,
  lastWorked: string | null,
): ReadonlyArray<OuterAddress> => {
  const encrypted = addresses.some((address) => address.trust !== "none")
  const ranked = addresses
    .filter(
      (address) =>
        address.trust !== "none" ||
        !encrypted ||
        loopbackHost(outerAddressHost(address.url)),
    )
    .map((address, index) => ({ address, index }))
    .toSorted(
      (left, right) =>
        TRUST_RANK[left.address.trust] - TRUST_RANK[right.address.trust] ||
        left.index - right.index,
    )
    .map(({ address }) => address)
  return [
    ...ranked.filter((address) => address.url === lastWorked),
    ...ranked.filter((address) => address.url !== lastWorked),
  ]
}

const outerAddressesFromGateways = (input: {
  readonly gateways: ReadonlyArray<string>
  readonly pin: string | null
}): ReadonlyArray<OuterAddress> =>
  input.gateways.flatMap((gateway) => {
    const address = normalOuterAddress(
      gateway.startsWith("https:")
        ? input.pin === null
          ? {
              url: gateway,
              trust: "public-certificate",
              certificateSha256: null,
            }
          : {
              url: gateway,
              trust: "pinned-certificate",
              certificateSha256: input.pin,
            }
        : { url: gateway, trust: "none", certificateSha256: null },
    )
    return address === undefined ? [] : [address]
  })

const BARE_LOCAL_HOST = /^(?:\d{1,3}\.){3}\d{1,3}$|^localhost$|^\[::1\]$/u

const typedOuterUrl = (value: string) => {
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value)) return value
  if (!URL.canParse(`http://${value}`)) return value
  const url = new URL(`http://${value}`)
  if (!BARE_LOCAL_HOST.test(url.hostname)) return `https://${value}`
  if (!/^[^/?#]*:\d+(?:[/?#]|$)/u.test(value))
    url.port = String(OUTER_GATEWAY_DEFAULT_PORT)
  return url.href
}

const CertificatePin = Schema.decodeUnknownOption(CertificatePinSchema)

type EnteredOuter =
  | {
      readonly kind: "addresses"
      readonly addresses: ReadonlyArray<OuterAddress>
      readonly code: string | null
    }
  | { readonly kind: "refused"; readonly message: string }

const ENTER_OUTER_ADDRESS =
  "Enter your Outer’s address, or paste the App link from Connect a device on that computer."

export const enteredOuter = (text: string): EnteredOuter => {
  const trimmed = text.trim()
  const app = parseDeviceAppConnectLink(trimmed)
  if (app !== undefined)
    return {
      kind: "addresses",
      addresses: outerAddressesFromGateways(app),
      code: app.code,
    }
  const linked = parseDevicePairingLink(trimmed)
  if (linked !== undefined)
    return {
      kind: "addresses",
      addresses: outerAddressesFromGateways({
        gateways:
          linked.gateways.length === 0 ? [linked.origin] : linked.gateways,
        pin: linked.pin,
      }),
      code: linked.code,
    }
  const typed = typedOuterUrl(trimmed)
  if (!URL.canParse(typed))
    return { kind: "refused", message: ENTER_OUTER_ADDRESS }
  const url = new URL(typed)
  if (url.username !== "" || url.password !== "")
    return { kind: "refused", message: ENTER_OUTER_ADDRESS }
  const pin = Option.getOrNull(CertificatePin(url.searchParams.get("pin")))
  if (url.protocol === "https:")
    return {
      kind: "addresses",
      addresses: [
        pin === null
          ? {
              url: url.origin,
              trust: "public-certificate",
              certificateSha256: null,
            }
          : {
              url: url.origin,
              trust: "pinned-certificate",
              certificateSha256: pin,
            },
      ],
      code: null,
    }
  if (url.protocol !== "http:")
    return { kind: "refused", message: ENTER_OUTER_ADDRESS }
  if (!plainHttpAllowedHost(url.hostname))
    return {
      kind: "refused",
      message: `${url.origin} is not encrypted, so Outer will not send your password there. On that computer, open Computers, choose Connect a device, and paste its App link here.`,
    }
  return {
    kind: "addresses",
    addresses: [{ url: url.origin, trust: "none", certificateSha256: null }],
    code: null,
  }
}
