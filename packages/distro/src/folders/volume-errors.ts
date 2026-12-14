import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import type { VolumeError } from "@outermachines/volume"
export const inaccessible: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "not_found",
  next: "stop",
  message: "Volume or file unavailable.",
}
export const invalid: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "invalid_request",
  next: "correct",
  message: "Check the Volume, name, manifest and range.",
}
export const mismatch: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "identity_mismatch",
  next: "stop",
  message: "The bytes, operation or writer do not match.",
}
export const staleVolume: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "stale_revision",
  next: "refresh",
  message: "The Volume changed. Refresh its writer and revision.",
}
export const waitForVolume: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "unavailable",
  next: "wait",
  message:
    "The verified Volume or its lead cannot be reached. Check progress before retrying.",
}
export const asVolumeFailure = (error: VolumeError): SpaceResourceFailure => {
  switch (error.code) {
    case "mismatch":
      return mismatch
    case "invalid":
      return invalid
    case "missing":
    case "denied":
      return inaccessible
    case "stale":
      return staleVolume
    case "canceled":
      return {
        _tag: "SpaceResourceFailure",
        code: "canceled",
        next: "stop",
        message: error.message,
      }
    case "conflict":
      return {
        _tag: "SpaceResourceFailure",
        code: "conflict",
        next: "reconcile",
        message: error.message,
      }
    case "quota":
      return {
        ...waitForVolume,
        message: "Free storage before receiving this file.",
        missingRequirement: "storage",
      }
    default:
      return waitForVolume
  }
}
