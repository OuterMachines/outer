import {
  type PlaceCapabilities,
  type SpaceVmSize,
} from "@outer/gate/contracts/place-requirements"

export function spaceVmSizeAttemptCapacity(input: {
  readonly vmSize: SpaceVmSize | null
  readonly confinementClass: string | undefined
  readonly placeCapabilities:
    | Pick<
        PlaceCapabilities,
        "defaultAttemptCapacity" | "maximumAttemptCapacity"
      >
    | undefined
}): {
  readonly cpuMillis: number
  readonly memoryBytes: number
  readonly slots: number
  readonly fits: boolean
} | null {
  const defaults = input.placeCapabilities?.defaultAttemptCapacity
  if (
    input.vmSize === null ||
    input.confinementClass !== "vm_confined" ||
    defaults === undefined
  )
    return null
  const cpuMillis = input.vmSize.cpuCount * 1_000
  const memoryBytes = input.vmSize.memoryBytes
  const maximum = input.placeCapabilities?.maximumAttemptCapacity
  return {
    cpuMillis,
    memoryBytes,
    slots: Math.max(
      1,
      Math.ceil(cpuMillis / defaults.cpuMillis),
      Math.ceil(memoryBytes / defaults.memoryBytes),
    ),
    fits:
      maximum === undefined ||
      (cpuMillis <= maximum.cpuMillis && memoryBytes <= maximum.memoryBytes),
  }
}
