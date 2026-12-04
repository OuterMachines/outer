import { isIP } from "node:net"
import {
  isFrontEntranceRequest,
  requestEntrance,
  requestUrl,
} from "@outer/gate/http"
import { Option, Schema } from "effect"
import type { HttpServerRequest } from "effect/http"

export { requestUrl }

export function arrivedEncryptedOrOnMain(
  request: HttpServerRequest.HttpServerRequest,
): boolean {
  const entrance = requestEntrance(request)
  return entrance.kind === "main" || entrance.scheme === "https"
}

export function requestShellOrigin(
  request: HttpServerRequest.HttpServerRequest,
): string {
  const url = requestUrl(request)
  return `${url.protocol}//${request.headers.host ?? url.host}`
}

function canonicalAddress(input: string): string {
  return input
    .trim()
    .replace(/^\[(.*)\]$/, "$1")
    .toLowerCase()
}

function isLoopbackAddress(input: string | undefined): boolean {
  if (!input) return false
  const address = canonicalAddress(input)
  if (address === "::1" || address === "0:0:0:0:0:0:0:1") return true
  if (address.startsWith("::ffff:")) {
    const mappedAddress = address.slice("::ffff:".length)
    return mappedAddress.startsWith("127.") && isIP(mappedAddress) === 4
  }
  if (address.startsWith("127.")) return isIP(address) === 4
  return false
}

function isPrivateNetworkAddress(input: string | undefined): boolean {
  if (!input) return false
  const address = canonicalAddress(input)
  if (isLoopbackAddress(address)) return true
  const mapped = address.startsWith("::ffff:")
    ? address.slice("::ffff:".length)
    : address
  if (isIP(mapped) === 4) {
    const octets = mapped.split(".").map(Number)
    const [first = -1, second = -1] = octets
    return (
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254)
    )
  }
  if (isIP(address) === 6) {
    const first = Number.parseInt(address.split(":")[0] ?? "", 16)
    return (
      (first >= 0xfc00 && first <= 0xfdff) ||
      (first >= 0xfe80 && first <= 0xfebf)
    )
  }
  return false
}

export function requestClientAddress(
  request: HttpServerRequest.HttpServerRequest,
): string | undefined {
  return Option.getOrUndefined(request.remoteAddress ?? Option.none())
}

export function isLoopbackRequest(
  request: HttpServerRequest.HttpServerRequest,
): boolean {
  return (
    !isFrontEntranceRequest(request) &&
    isLoopbackAddress(requestClientAddress(request))
  )
}

export function isPrivateNetworkRequest(
  request: HttpServerRequest.HttpServerRequest,
): boolean {
  return isPrivateNetworkAddress(requestClientAddress(request))
}

export function stringField(
  input: unknown,
  field: string,
  fallback = "",
): string {
  const decoded = Schema.decodeUnknownOption(Schema.JsonObject)(input)
  if (Option.isNone(decoded)) return fallback
  return Option.getOrElse(
    Schema.decodeUnknownOption(Schema.String)(decoded.value[field]),
    () => fallback,
  )
}

export function stringArrayField(input: unknown, field: string): string[] {
  const decoded = Schema.decodeUnknownOption(Schema.JsonObject)(input)
  if (Option.isNone(decoded)) return []
  const values = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(
    decoded.value[field],
  )
  return Option.isSome(values)
    ? values.value.filter(Schema.is(Schema.String))
    : []
}

export function nullableStringField(
  input: unknown,
  field: string,
): string | null {
  const decoded = Schema.decodeUnknownOption(Schema.JsonObject)(input)
  if (Option.isNone(decoded)) return null
  return Option.getOrNull(
    Schema.decodeUnknownOption(Schema.String)(decoded.value[field]),
  )
}

export function booleanField(
  input: unknown,
  field: string,
  fallback = false,
): boolean {
  const decoded = Schema.decodeUnknownOption(Schema.JsonObject)(input)
  if (Option.isNone(decoded)) return fallback
  return Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Boolean)(decoded.value[field]),
    () => fallback,
  )
}

export function objectField(
  input: unknown,
  field: string,
): Schema.JsonObject | null {
  const decoded = Schema.decodeUnknownOption(Schema.JsonObject)(input)
  if (Option.isNone(decoded)) return null
  return Option.getOrNull(
    Schema.decodeUnknownOption(Schema.JsonObject)(decoded.value[field]),
  )
}
