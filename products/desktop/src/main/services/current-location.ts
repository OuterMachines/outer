import {
  DesktopCurrentLocationSchema,
  type DesktopCurrentLocation,
} from "@outer/client/desktop-shell-contract"
import { execFileText } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect, Schema } from "effect"
import { app } from "electron"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

const LOCATION_HELPER_APP_NAME = "Outer Location.app"
const LOCATION_CAPTURE_TIMEOUT_MS = 130_000
const LOCATION_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices"

let pendingCapture: Promise<DesktopCurrentLocation> | undefined

const openerEnvironment = () =>
  Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_opener",
      managedPlatform: process.env,
    }),
  )

const locationHelperPath = () =>
  path.join(
    path.dirname(process.execPath),
    "..",
    "Helpers",
    LOCATION_HELPER_APP_NAME,
  )

const captureWithHelper = async (): Promise<DesktopCurrentLocation> => {
  const helperPath = locationHelperPath()
  const helperInstalled = await fs
    .stat(helperPath)
    .then((stat) => stat.isDirectory())
    .catch(() => false)
  if (process.platform !== "darwin" || !helperInstalled)
    return { status: "unsupported" }
  const resultPath = path.join(
    app.getPath("temp"),
    `outer-location-${crypto.randomUUID()}.json`,
  )
  try {
    await execFileText(
      "open",
      ["-W", "-n", "-a", helperPath, "--args", resultPath],
      { env: openerEnvironment(), timeout: LOCATION_CAPTURE_TIMEOUT_MS },
    )
    return Schema.decodeUnknownSync(
      Schema.fromJsonString(DesktopCurrentLocationSchema),
    )(await fs.readFile(resultPath, "utf8"))
  } finally {
    await fs.rm(resultPath, { force: true })
  }
}

export const captureCurrentLocation = () => {
  pendingCapture ??= captureWithHelper()
    .catch((): DesktopCurrentLocation => ({ status: "unavailable" }))
    .finally(() => {
      pendingCapture = undefined
    })
  return pendingCapture
}

export const openLocationSettings = async () => {
  if (process.platform !== "darwin") return
  await execFileText("open", [LOCATION_SETTINGS_URL], {
    env: openerEnvironment(),
  })
}
