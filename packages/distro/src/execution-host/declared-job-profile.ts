import { DISPOSABLE_JOB_BROKER, type PlaceProfile } from "@outer/services/place"

type JobProfile = Pick<
  PlaceProfile,
  "claims" | "confinementClass" | "placeCapabilities"
>

export function declaredJobExecution(profile: JobProfile, packCount: number) {
  if (
    profile.confinementClass === "unconfined" ||
    profile.claims.network.direct !== "denied" ||
    profile.claims.filesystem !== "profile_enforced"
  )
    return undefined
  const capabilities = profile.placeCapabilities
  if (capabilities?.brokers.includes(DISPOSABLE_JOB_BROKER))
    return capabilities.guestOperatingSystem === "linux" &&
      profile.claims.resources === "kernel_enforced" &&
      profile.claims.transport === "local_authenticated" &&
      packCount === 0
      ? ("disposable" as const)
      : undefined
  return profile.confinementClass === "kernel_confined"
    ? ("host" as const)
    : undefined
}
