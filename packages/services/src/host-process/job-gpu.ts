import type { PlaceGpusSchema } from "@outer/gate/contracts/place-requirements"
import { Effect } from "effect"
import { constants } from "node:fs"
import { access, lstat, readdir, readFile, realpath } from "node:fs/promises"
import { basename } from "node:path"
import { hostProcessFingerprint } from "#services/host-process/process-identity"

type Gpus = typeof PlaceGpusSchema.Type
type Gpu = Gpus[number]

export const jobGpuPciAttributes = [
  "vendor",
  "device",
  "subsystem_vendor",
  "subsystem_device",
  "uevent",
] as const

const drivers = new Map([
  ["amdgpu", "AMD"],
  ["i915", "Intel"],
  ["xe", "Intel"],
  ["nouveau", "NVIDIA"],
])

async function attribute(path: string) {
  return (await readFile(path, "utf8")).trim()
}
async function bytes(path: string) {
  const text = await attribute(path).catch(() => "")
  const value = Number(text)
  return /^\d+$/u.test(text) && Number.isSafeInteger(value) ? value : undefined
}

function renderDevice(minor: number) {
  return Effect.gen(function* () {
    const root = "/sys/class/drm/renderD" + minor
    const node = "/dev/dri/renderD" + minor
    const hardware = yield* Effect.tryPromise(async () => {
      const info = await lstat(node)
      if (
        !info.isCharacterDevice() ||
        info.rdev !== 226 * 256 + minor ||
        (await attribute(root + "/dev")) !== "226:" + minor
      )
        return undefined
      const pci = await realpath(root + "/device")
      const driver = basename(await realpath(pci + "/driver"))
      const vendor = drivers.get(driver)
      if (!vendor || !pci.startsWith("/sys/devices/")) return undefined
      const selected = "/sys/dev/char/226:" + minor + "/device"
      if (
        (await realpath(selected)) !== pci ||
        (await realpath(pci + "/subsystem")) !== "/sys/bus/pci"
      )
        return undefined
      await Promise.all(
        jobGpuPciAttributes.map((field) =>
          access(selected + "/" + field, constants.R_OK),
        ),
      )
      const chip = await attribute(pci + "/device")
      if (!/^0x[0-9a-f]{4}$/u.test(chip)) return undefined
      await access(node, constants.R_OK | constants.W_OK)
      const total = await bytes(pci + "/mem_info_vram_total")
      const used = await bytes(pci + "/mem_info_vram_used")
      return { pci, driver, chip, vendor, total, used }
    })
    if (!hardware) return undefined
    const { pci, driver, chip, vendor, total, used } = hardware
    const id = yield* hostProcessFingerprint([
      "outer.drm.v1",
      pci,
      driver,
      chip,
    ])
    const gpu: Gpu = {
      device: "gpu:" + id.slice(7),
      name: vendor + " GPU (" + chip.slice(2).toUpperCase() + ")",
      ...(total ? { memoryBytes: total } : {}),
    }
    return {
      gpu,
      minor,
      available:
        total && used !== undefined && used <= total ? total - used : undefined,
    }
  }).pipe(Effect.orElseSucceed(() => undefined))
}

const renderDevices = Effect.gen(function* () {
  if (process.platform !== "linux") return []
  const entries = yield* Effect.tryPromise(() =>
    readdir("/sys/class/drm"),
  ).pipe(Effect.orElseSucceed((): string[] => []))
  const numbers = entries
    .filter((entry) => /^renderD[12][0-9]{2}$/u.test(entry))
    .map((entry) => Number(entry.slice(7)))
    .filter((n) => n >= 128 && n <= 255)
  const records = yield* Effect.forEach(numbers, renderDevice, {
    concurrency: 4,
  })
  return records
    .filter((entry) => entry !== undefined)
    .sort((a, b) =>
      a.gpu.device < b.gpu.device ? -1 : a.gpu.device === b.gpu.device ? 0 : 1,
    )
})

export const hostJobGpus = renderDevices.pipe(
  Effect.map((devices): Gpus | undefined => {
    const [first, ...others] = devices.map(({ gpu }) => gpu)
    return first &&
      !others.some(
        (gpu, index) => gpu.device === (others[index - 1] ?? first).device,
      )
      ? [first, ...others]
      : undefined
  }),
)

export function hostJobGpu(device: string, minimumMemoryBytes?: number) {
  return renderDevices.pipe(
    Effect.map((devices) => {
      const [gpu, duplicate] = devices.filter(
        (entry) => entry.gpu.device === device,
      )
      if (
        !gpu ||
        duplicate ||
        (minimumMemoryBytes !== undefined &&
          (gpu.available === undefined || gpu.available < minimumMemoryBytes))
      )
        return undefined
      return gpu.minor
    }),
  )
}
