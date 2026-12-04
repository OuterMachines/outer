const WILDCARD_BINDS = new Set(["0.0.0.0", "::", "[::]"])

function ipv4FirstOctet(address: string) {
  const octets = address.split(".").map(Number)
  return octets.length === 4 &&
    octets.every(
      (octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255,
    )
    ? octets[0]
    : undefined
}

export function isLoopbackHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "")
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    ipv4FirstOctet(host) === 127
  )
}

export function isWildcardBind(host: string) {
  return WILDCARD_BINDS.has(host.trim().toLowerCase())
}
