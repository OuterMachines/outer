import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import { execFileSync, spawn } from "@outer/process-environment/native"
import crypto from "node:crypto"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import {
  DESKTOP_DEV_BUNDLE_IDENTIFIER,
  DESKTOP_DEV_PRODUCT_NAME,
  DESKTOP_PRODUCT_NAME,
} from "#desktop-branding"
import {
  desktopPackageRoot,
  mirrorChildLifecycle,
  namedBunExecutable,
  resolveDesktopDevEnvironment,
} from "./dev-environment.mjs"
import { buildLocationHelperApp } from "./location-helper-app.mjs"

const childEnvironment = (environment) =>
  Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_development",
      managedPlatform: environment,
      launchDeclaration: {
        OUTER_TRACE_ENVIRONMENT: environment.OUTER_TRACE_ENVIRONMENT,
        OUTER_CLI_STATE_DIR: environment.OUTER_CLI_STATE_DIR,
        OUTER_DESKTOP_STATE_ROOT: environment.OUTER_DESKTOP_STATE_ROOT,
        OUTER_GATEWAY_HOST: environment.OUTER_GATEWAY_HOST,
        OUTER_GATEWAY_HOST_LIFETIME: environment.OUTER_GATEWAY_HOST_LIFETIME,
        OUTER_DESKTOP_APP_URL: environment.OUTER_DESKTOP_APP_URL,
        OUTER_WEB_DEV_GATEWAY_URL: environment.OUTER_WEB_DEV_GATEWAY_URL,
        OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET:
          environment.OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET,
        OUTER_GATEWAY_PORT: environment.OUTER_GATEWAY_PORT,
        OUTER_LOG_DIR: environment.OUTER_LOG_DIR,
        OUTER_RUNTIME_ROOT: environment.OUTER_RUNTIME_ROOT,
        OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET:
          environment.OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET,
        OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET:
          environment.OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET,
        OUTER_DESKTOP_STARTUP_RUN_ID: environment.OUTER_DESKTOP_STARTUP_RUN_ID,
        OUTER_GATEWAY_PARENT_PID: environment.OUTER_GATEWAY_PARENT_PID,
        OUTER_PRODUCT_DISTRIBUTION_FILE:
          environment.OUTER_PRODUCT_DISTRIBUTION_FILE,
        OUTER_PRODUCT_DISTRIBUTION_ROOT:
          environment.OUTER_PRODUCT_DISTRIBUTION_ROOT,
        OUTER_RUNTIME_SOURCE_ENTRYPOINT:
          environment.OUTER_RUNTIME_SOURCE_ENTRYPOINT,
        OUTER_DESKTOP_DEV_APP_BUNDLE_PATH:
          environment.OUTER_DESKTOP_DEV_APP_BUNDLE_PATH,
        ELECTRON_EXEC_PATH: environment.ELECTRON_EXEC_PATH,
      },
    }),
  )

const desktopPackageRequire = createRequire(
  path.join(desktopPackageRoot, "package.json"),
)

const DEV_APP_CACHE_ROOT = path.join(os.homedir(), "Applications")
const DEV_APP_PATH = path.join(
  DEV_APP_CACHE_ROOT,
  `${DESKTOP_DEV_PRODUCT_NAME}.app`,
)
const RETIRED_DEV_APP_PATH = path.join(
  DEV_APP_CACHE_ROOT,
  `${DESKTOP_PRODUCT_NAME}.app`,
)
const DEV_APP_EXECUTABLE_PATH = path.join(
  DEV_APP_PATH,
  "Contents",
  "MacOS",
  "Electron",
)
const LSREGISTER_PATH =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
const DEV_ICON_FILE_NAME = "icon.icns"
const DEV_METADATA_ROOT = path.join(
  os.homedir(),
  "Library",
  "Application Support",
  DESKTOP_DEV_BUNDLE_IDENTIFIER,
  "desktop-dev",
)
const DEV_METADATA_PATH = path.join(DEV_METADATA_ROOT, "metadata.json")
const LAUNCHER_VERSION = 6
const DesktopDevMetadataSchema = Schema.Struct({
  launcherVersion: Schema.Number,
  bundleIdentifier: Schema.String,
  electronVersion: Schema.String,
  iconFileName: Schema.String,
  iconMtimeMs: Schema.Number,
  productName: Schema.String,
})
const decodeDesktopDevMetadata = Schema.decodeUnknownOption(
  DesktopDevMetadataSchema,
  { onExcessProperty: "error" },
)
const iconPath = path.join(
  desktopPackageRoot,
  "assets",
  "app-icons",
  "dev",
  "icon.icns",
)

function readMetadata() {
  try {
    const raw = fs.readFileSync(DEV_METADATA_PATH, "utf-8")
    return decodeDesktopDevMetadata(JSON.parse(raw)).pipe((decoded) =>
      decoded._tag === "Some" ? decoded.value : null,
    )
  } catch {
    return null
  }
}

function writeMetadata(metadata) {
  fs.mkdirSync(DEV_METADATA_ROOT, { recursive: true })
  fs.writeFileSync(DEV_METADATA_PATH, JSON.stringify(metadata, null, 2))
}

function updatePlistValue(plistPath, key, value) {
  execFileSync("plutil", ["-replace", key, "-string", value, plistPath], {
    encoding: "utf8",
    env: childEnvironment(process.env),
  })
}

function updatePlistJson(plistPath, key, value) {
  execFileSync(
    "plutil",
    ["-replace", key, "-json", JSON.stringify(value), plistPath],
    { encoding: "utf8", env: childEnvironment(process.env) },
  )
}

function isDevAppBundle(appBundlePath) {
  const bundleIdentifier = readPlistString(
    path.join(appBundlePath, "Contents", "Info.plist"),
    "CFBundleIdentifier",
  )
  return (
    bundleIdentifier === DESKTOP_DEV_BUNDLE_IDENTIFIER ||
    Boolean(bundleIdentifier?.startsWith(`${DESKTOP_DEV_BUNDLE_IDENTIFIER}.`))
  )
}

function removeRetiredDevAppBundle() {
  if (!fs.existsSync(RETIRED_DEV_APP_PATH)) return
  if (!isDevAppBundle(RETIRED_DEV_APP_PATH)) return
  if (fs.existsSync(LSREGISTER_PATH)) {
    execFileSync(LSREGISTER_PATH, ["-u", RETIRED_DEV_APP_PATH], {
      encoding: "utf8",
      env: childEnvironment(process.env),
    })
  }
  fs.rmSync(RETIRED_DEV_APP_PATH, { recursive: true, force: true })
}

function registerMacAppBundle(appBundlePath) {
  if (fs.existsSync(LSREGISTER_PATH)) {
    execFileSync(LSREGISTER_PATH, ["-f", appBundlePath], {
      encoding: "utf8",
      env: childEnvironment(process.env),
    })
  }
}

function readPlistString(plistPath, key) {
  try {
    return execFileSync("plutil", ["-extract", key, "raw", plistPath], {
      encoding: "utf8",
      env: childEnvironment(process.env),
    }).trim()
  } catch {
    return null
  }
}

function removeExistingDevAppBundle(appBundlePath) {
  if (!fs.existsSync(appBundlePath)) return
  if (!isDevAppBundle(appBundlePath)) {
    throw new Error(
      `Refusing to replace existing non-dev app bundle at ${appBundlePath}.`,
    )
  }
  fs.rmSync(appBundlePath, { recursive: true, force: true })
}

function patchHelperBundleInfoPlists(appBundlePath, bundleIdentifier) {
  const frameworksPath = path.join(appBundlePath, "Contents", "Frameworks")
  if (!fs.existsSync(frameworksPath)) return

  for (const entry of fs.readdirSync(frameworksPath, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !entry.name.endsWith(".app") ||
      !entry.name.startsWith("Electron Helper")
    ) {
      continue
    }
    const plistPath = path.join(
      frameworksPath,
      entry.name,
      "Contents",
      "Info.plist",
    )
    if (!fs.existsSync(plistPath)) continue

    const suffix = entry.name
      .replace("Electron Helper", "")
      .replace(".app", "")
      .trim()
    const helperName = suffix
      ? `${DESKTOP_DEV_PRODUCT_NAME} Helper ${suffix}`
      : `${DESKTOP_DEV_PRODUCT_NAME} Helper`
    const helperBundleIdSuffix = suffix
      .replace(/[()]/g, "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
    const helperBundleIdentifier = helperBundleIdSuffix
      ? `${bundleIdentifier}.helper.${helperBundleIdSuffix}`
      : `${bundleIdentifier}.helper`
    updatePlistValue(plistPath, "CFBundleDisplayName", helperName)
    updatePlistValue(plistPath, "CFBundleName", helperName)
    updatePlistValue(plistPath, "CFBundleIdentifier", helperBundleIdentifier)
  }
}

function ensureBrandedDevAppBundle() {
  if (process.platform !== "darwin") return null
  if (!fs.existsSync(iconPath)) {
    throw new Error(`Unable to locate the macOS app icon at ${iconPath}`)
  }

  const electronExecutablePath = desktopPackageRequire("electron")
  const electronPackageJsonPath = desktopPackageRequire.resolve(
    "electron/package.json",
  )
  const electronPackageJson = JSON.parse(
    fs.readFileSync(electronPackageJsonPath, "utf-8"),
  )
  const sourceAppPath = path.resolve(electronExecutablePath, "..", "..", "..")
  const iconBuffer = fs.readFileSync(iconPath)
  const iconHash = crypto
    .createHash("sha256")
    .update(iconBuffer)
    .digest("hex")
    .slice(0, 12)
  const bundleIdentifier = `${DESKTOP_DEV_BUNDLE_IDENTIFIER}.${iconHash}`
  const expectedMetadata = {
    launcherVersion: LAUNCHER_VERSION,
    bundleIdentifier,
    electronVersion: electronPackageJson.version,
    iconFileName: DEV_ICON_FILE_NAME,
    iconMtimeMs: fs.statSync(iconPath).mtimeMs,
    productName: DESKTOP_DEV_PRODUCT_NAME,
  }
  removeRetiredDevAppBundle()
  const currentMetadata = readMetadata()
  const bundleIsCurrent =
    currentMetadata?.launcherVersion === expectedMetadata.launcherVersion &&
    currentMetadata?.bundleIdentifier === expectedMetadata.bundleIdentifier &&
    currentMetadata.electronVersion === expectedMetadata.electronVersion &&
    currentMetadata.iconFileName === expectedMetadata.iconFileName &&
    currentMetadata.iconMtimeMs === expectedMetadata.iconMtimeMs &&
    currentMetadata.productName === expectedMetadata.productName &&
    fs.existsSync(DEV_APP_EXECUTABLE_PATH)

  if (bundleIsCurrent) {
    buildLocationHelperApp(DEV_APP_PATH, process.arch)
    registerMacAppBundle(DEV_APP_PATH)
    return DEV_APP_EXECUTABLE_PATH
  }

  removeExistingDevAppBundle(DEV_APP_PATH)
  fs.mkdirSync(DEV_APP_CACHE_ROOT, { recursive: true })
  execFileSync("ditto", [sourceAppPath, DEV_APP_PATH], {
    encoding: "utf8",
    env: childEnvironment(process.env),
  })
  const plistPath = path.join(DEV_APP_PATH, "Contents", "Info.plist")
  const resourcesPath = path.join(DEV_APP_PATH, "Contents", "Resources")
  fs.writeFileSync(path.join(resourcesPath, DEV_ICON_FILE_NAME), iconBuffer)
  updatePlistValue(plistPath, "CFBundleDisplayName", DESKTOP_DEV_PRODUCT_NAME)
  updatePlistValue(plistPath, "CFBundleName", DESKTOP_DEV_PRODUCT_NAME)
  updatePlistValue(plistPath, "CFBundleIdentifier", bundleIdentifier)
  updatePlistValue(plistPath, "CFBundleIconFile", DEV_ICON_FILE_NAME)
  updatePlistValue(
    plistPath,
    "NSLocationUsageDescription",
    "Allow Outer to attach your current location to a message you choose to send.",
  )
  updatePlistValue(
    plistPath,
    "NSLocationWhenInUseUsageDescription",
    "Allow Outer to attach your current location to a message you choose to send.",
  )
  updatePlistJson(plistPath, "CFBundleURLTypes", [
    {
      CFBundleURLName: bundleIdentifier,
      CFBundleURLSchemes: ["outer"],
    },
  ])
  patchHelperBundleInfoPlists(DEV_APP_PATH, bundleIdentifier)
  buildLocationHelperApp(DEV_APP_PATH, process.arch)
  writeMetadata(expectedMetadata)
  registerMacAppBundle(DEV_APP_PATH)
  return DEV_APP_EXECUTABLE_PATH
}

const clientFixture = process.argv[2] === "--client-fixture"
const dev = clientFixture ? null : resolveDesktopDevEnvironment()
if (dev) {
  if (!dev.environment.OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET?.trim()) {
    throw new Error(
      "Start the live Constellation client with bun run dev:desktop from the repository root so it shares the workspace Gateway launch.",
    )
  }
  console.log(
    `[desktop:dev] Opening Constellation while the workspace Gateway starts at ${dev.gatewayUrl}`,
  )
}

const brandedExecutablePath = ensureBrandedDevAppBundle()
const desktopEnvironment = { ...(dev ? dev.environment : process.env) }
const webDevHost = "127.0.0.1"
const webDevPort = process.env.OUTER_DESKTOP_WEB_DEV_PORT?.trim() || "5180"
if (dev) {
  desktopEnvironment.OUTER_DESKTOP_APP_URL = `http://${webDevHost}:${webDevPort}`
  desktopEnvironment.OUTER_WEB_DEV_GATEWAY_URL =
    process.env.OUTER_WEB_DEV_GATEWAY_URL?.trim() || dev.gatewayUrl
  desktopEnvironment.OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET =
    dev.environment.OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET
  const web = spawn(
    "bun",
    [
      "run",
      "--cwd",
      path.join(desktopPackageRoot, "../web"),
      "dev",
      "--host",
      webDevHost,
      "--port",
      webDevPort,
      "--strictPort",
    ],
    {
      cwd: desktopPackageRoot,
      stdio: "inherit",
      env: childEnvironment(desktopEnvironment),
    },
  )
  web.once("error", (error) => {
    console.error(`[desktop:dev] Failed to start the web app: ${error.message}`)
  })
  process.once("exit", () => web.kill("SIGTERM"))
}
if (brandedExecutablePath) {
  desktopEnvironment.OUTER_DESKTOP_DEV_APP_BUNDLE_PATH = DEV_APP_PATH
}
desktopEnvironment.ELECTRON_EXEC_PATH =
  brandedExecutablePath ??
  desktopEnvironment.ELECTRON_EXEC_PATH ??
  desktopPackageRequire("electron")
const desktop = spawn(
  dev
    ? namedBunExecutable({
        runtimeRoot: dev.stateRoot,
        name: `${DESKTOP_PRODUCT_NAME} Desktop`,
      })
    : "bun",
  clientFixture
    ? [
        "--conditions=development",
        "node_modules/electron-vite/bin/electron-vite.js",
        "dev",
        "--config",
        "client-fixture/electron.vite.config.ts",
        "--outDir",
        "out/client-fixture",
        "--entry",
        "out/client-fixture/main/index.js",
        ...process.argv.slice(3),
      ]
    : [
        "--conditions=development",
        "node_modules/electron-vite/bin/electron-vite.js",
        "dev",
        ...process.argv.slice(2),
      ],
  {
    cwd: desktopPackageRoot,
    stdio: "inherit",
    env: childEnvironment(desktopEnvironment),
  },
)
desktop.once("error", (error) => {
  console.error(`[desktop:dev] Failed to start Electron: ${error.message}`)
})
await mirrorChildLifecycle(desktop)
