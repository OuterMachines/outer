import { FLEET_AUTHORITY_CLOCK_SKEW_MS } from "@outer/gate/contracts/context-identity"

export const latestPeerTime = (now: string) => {
  const at = Date.parse(now)
  return Number.isFinite(at)
    ? new Date(at + FLEET_AUTHORITY_CLOCK_SKEW_MS).toISOString()
    : now
}
