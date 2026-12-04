import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"

const LOCATION_HELPER_APP_NAME = "Outer Location.app"
const LOCATION_HELPER_EXECUTABLE = "outer-location"
const LOCATION_USAGE =
  "Allow Outer to attach your current location to a message you choose to send."

const helperSourcePath = path.resolve(
  import.meta.dirname,
  "..",
  "native",
  "current-location.swift",
)

const swiftTargets = {
  arm64: "arm64-apple-macos11",
  x64: "x86_64-apple-macos11",
}

const builderEnvironment = () =>
  Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_builder",
      managedPlatform: process.env,
    }),
  )

const run = (command, args) =>
  execFileSync(command, args, {
    env: builderEnvironment(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  })

const readPlist = (plistPath, key) =>
  run("plutil", ["-extract", key, "raw", plistPath]).trim()

const helperInfo = (bundleIdentifier, productName) => ({
  CFBundleIdentifier: `${bundleIdentifier}.location`,
  CFBundleName: productName,
  CFBundleDisplayName: productName,
  CFBundleExecutable: LOCATION_HELPER_EXECUTABLE,
  CFBundlePackageType: "APPL",
  CFBundleShortVersionString: "1.0",
  CFBundleVersion: "1",
  LSUIElement: true,
  LSMinimumSystemVersion: "11.0",
  NSLocationUsageDescription: LOCATION_USAGE,
  NSLocationWhenInUseUsageDescription: LOCATION_USAGE,
})

export function buildLocationHelperApp(appBundlePath, arch) {
  const targets =
    arch === "universal"
      ? Object.values(swiftTargets)
      : [swiftTargets[arch]].filter((target) => target !== undefined)
  if (targets.length === 0) {
    throw new Error(`No macOS location helper target for ${arch}.`)
  }
  const hostPlistPath = path.join(appBundlePath, "Contents", "Info.plist")
  const info = helperInfo(
    readPlist(hostPlistPath, "CFBundleIdentifier"),
    readPlist(hostPlistPath, "CFBundleName"),
  )
  const helperPath = path.join(
    appBundlePath,
    "Contents",
    "Helpers",
    LOCATION_HELPER_APP_NAME,
  )
  const helperPlistPath = path.join(helperPath, "Contents", "Info.plist")
  const executablePath = path.join(
    helperPath,
    "Contents",
    "MacOS",
    LOCATION_HELPER_EXECUTABLE,
  )
  if (
    fs.existsSync(executablePath) &&
    fs.existsSync(helperPlistPath) &&
    fs.statSync(executablePath).mtimeMs >=
      fs.statSync(helperSourcePath).mtimeMs &&
    readPlist(helperPlistPath, "CFBundleIdentifier") === info.CFBundleIdentifier
  ) {
    return helperPath
  }
  fs.rmSync(helperPath, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(executablePath), { recursive: true })
  const slices = targets.map((target) => {
    const slicePath =
      targets.length === 1 ? executablePath : `${executablePath}-${target}`
    run("xcrun", [
      "swiftc",
      "-O",
      "-target",
      target,
      "-o",
      slicePath,
      helperSourcePath,
    ])
    return slicePath
  })
  if (slices.length > 1) {
    run("lipo", ["-create", "-output", executablePath, ...slices])
    for (const slicePath of slices) fs.rmSync(slicePath)
  }
  const infoJsonPath = `${helperPlistPath}.json`
  fs.writeFileSync(infoJsonPath, JSON.stringify(info))
  run("plutil", ["-convert", "xml1", "-o", helperPlistPath, infoJsonPath])
  fs.rmSync(infoJsonPath)
  run("codesign", ["--force", "--sign", "-", helperPath])
  return helperPath
}
