import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
export function resourceFailure(
  code:
    | "not_found"
    | "denied"
    | "unsupported"
    | "stale_revision"
    | "invalid_request"
    | "unavailable",
  message: string,
): SpaceResourceFailure {
  const _tag = "SpaceResourceFailure"
  switch (code) {
    case "unavailable":
      return { _tag, code, message, next: "wait" }
    case "stale_revision":
      return { _tag, code, message, next: "refresh" }
    case "invalid_request":
      return { _tag, code, message, next: "correct" }
    default:
      return { _tag, code, message, next: "stop" }
  }
}
export const hiddenResource = () =>
  resourceFailure("not_found", "Resource not found.")
