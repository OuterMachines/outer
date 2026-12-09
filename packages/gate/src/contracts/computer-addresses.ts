import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"

export const COMPUTER_ADDRESSES_SCHEMA_VERSION = "computer-addresses.v1"
export const COMPUTER_ADDRESSES_PEER_PATH = "/gateway/v1/computers/addresses"
export const COMPUTER_ADDRESSES_SIGNED_PATH = COMPUTER_ADDRESSES_PEER_PATH
export const COMPUTER_TLS_SERVER_NAME = "computer.outer.internal"
export const COMPUTER_CERTIFICATE_SECRET_REF = "network-option.core/certificate"
export const COMPUTER_ADDRESSES_MAXIMUM = 32

const Text = Schema.Trim.check(Schema.isMinLength(1))
const Sha256Hex = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
const Base64 = Schema.String.check(
  Schema.isMinLength(4),
  Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/u),
)
const Timestamp = GatewayNonEmptyStringSchema
const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export const ComputerAddressOriginSchema = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^/?#\s]+$/u),
).annotate({
  description:
    "An origin a computer is reached at: scheme, host and port, with no path.",
})

export const ComputerAddressTrustSchema = Schema.Literals([
  "public-certificate",
  "pinned-certificate",
  "none",
]).annotate({
  description:
    "How the other side knows it reached the right computer: a certificate any client trusts, a certificate carried in data the other side already trusts, or nothing (plain http).",
})
export type ComputerAddressTrust = typeof ComputerAddressTrustSchema.Type

export const ComputerAddressRouteKindSchema = Schema.Literals([
  "tailnet",
  "cloudflare-mesh",
  "private-network",
  "local",
  "public",
]).annotate({
  description: "The kind of network an address is on, for people.",
})
export type ComputerAddressRouteKind =
  typeof ComputerAddressRouteKindSchema.Type

export const ComputerAddressCertificateSchema = Schema.Struct({
  der: Base64,
  sha256: Sha256Hex,
})

export const SignedComputerAddressEntrySchema = Schema.Struct({
  url: ComputerAddressOriginSchema,
  optionId: GatewayNonEmptyStringSchema,
  label: Text,
  trust: ComputerAddressTrustSchema,
  routeKind: ComputerAddressRouteKindSchema,
})

export const ComputerAddressesPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_ADDRESSES_SCHEMA_VERSION),
  computer: ComputerIdentityRefSchema,
  keyId: GatewayNonEmptyStringSchema,
  generation: PositiveInt,
  issuedAt: Timestamp,
  certificate: Schema.NullOr(ComputerAddressCertificateSchema),
  addresses: Schema.Array(SignedComputerAddressEntrySchema).check(
    Schema.isMaxLength(COMPUTER_ADDRESSES_MAXIMUM),
  ),
})
export type ComputerAddressesPayload =
  typeof ComputerAddressesPayloadSchema.Type

export const SignedComputerAddressesSchema = Schema.Struct({
  payload: ComputerAddressesPayloadSchema,
  signature: GatewayNonEmptyStringSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .annotate({
    description:
      "The addresses a computer is reached at and the certificate its encrypted addresses serve, signed by its computer key.",
  })
export type SignedComputerAddresses = typeof SignedComputerAddressesSchema.Type

export const ComputerAddressesPeerRequestSchema = Schema.Struct({
  publish: Schema.NullOr(SignedComputerAddressesSchema),
})
export type ComputerAddressesPeerRequest =
  typeof ComputerAddressesPeerRequestSchema.Type

export const ComputerAddressesPeerReplySchema = Schema.Struct({
  addresses: SignedComputerAddressesSchema,
  holds: Schema.NullOr(PositiveInt).annotate({
    description:
      "The generation of the asking computer's addresses the answering computer now holds, or null when it holds none.",
  }),
})
export type ComputerAddressesPeerReply =
  typeof ComputerAddressesPeerReplySchema.Type
