#!/usr/bin/env bun

import { spawn, spawnSync } from "@outer/process-environment/native"
import {
  gatewayTraceSettings,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import { Effect, Schema } from "effect"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const executableName = path.parse(process.execPath).name
const defaultOuterHome =
  executableName === "outer"
    ? path.join(path.dirname(process.execPath), "..")
    : path.join(scriptDir, "..")
const outerHome = path.resolve(process.env.OUTER_HOME || defaultOuterHome)
const gatewayExecutable = path.join(outerHome, "bin", "gateway")
const manifestPath = path.join(outerHome, "manifest.json")
const versionPath = path.join(outerHome, "VERSION")

const defaultInstallRoot = path.resolve(
  process.env.OUTER_INSTALL_ROOT || path.join(os.homedir(), ".outer"),
)
const defaultRuntimeRoot = path.resolve(
  process.env.OUTER_RUNTIME_ROOT || path.join(defaultInstallRoot, "runtime"),
)
const defaultStateDir = path.resolve(
  process.env.OUTER_CLI_STATE_DIR || path.join(defaultInstallRoot, "run"),
)
const defaultLogDir = path.resolve(
  process.env.OUTER_LOG_DIR || path.join(defaultInstallRoot, "logs"),
)
const defaultLogFile = path.join(defaultLogDir, "gateway.log")
const defaultHost = process.env.OUTER_GATEWAY_HOST?.trim() || "127.0.0.1"
const defaultPort = process.env.OUTER_GATEWAY_PORT?.trim() || "4040"
const defaultBootTimeoutMs = 45_000
const defaultUpdateBaseUrl =
  process.env.OUTER_NATIVE_UPDATE_BASE_URL?.trim() ||
  "https://github.com/OuterMachines/outer/releases"
const defaultNativeSigningPublicKey = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAmfbbeRtDSrpmh/4YuhK+
X2+8uVmIPoYbuyWz9pWSKXMAwovMejAuayyD2jG77YNcFkd2+WJTZ+7zOA4cQrUl
MaH4jmhoyu0zgYi9puqXpdx8v3BAwHDeyR5RUH4iI1oRpi0pj0DkIrRSG9m3dqM2
OITyxSdx0NSouJoHCG7GEtENHai7BXe9iX4APAm+pjWyh0G6ThaVXIhHtKeEKeuj
xl2tbVzuMC0EDq7zRILmtZv/mYExMTDSEmQyJMLNynh0Xbe8jGzJNtJPQfJNV89J
2suEVsyQylCrk7NGlZQ1zfudTH4gfs8IiTPFdvc0UeWo6SeuHKTu53kYfWvAohPO
e2mjHpmNNFzm4lhMTouHLlGdbwgbquDbfU54NEdbwShU56RcVqX4lZhdEIpx0gZA
zsDDjusBsMdWxRxWwx0KkFxwFcopH/NzhBkXWcx2LL3g5BX/7V7T8MBGFBjRQtHv
LGCsqFt4GEYw+36TlWPDQwfws3GlB3z2Dy/aIwjHqrRZAgMBAAE=
-----END PUBLIC KEY-----`
const defaultServiceLabel =
  process.env.OUTER_SERVICE_LABEL?.trim() || "computer.outer.gateway"
const defaultSystemdUnit =
  process.env.OUTER_SYSTEMD_UNIT?.trim() || "outer-gateway.service"
const defaultLaunchdPlist = path.join(
  os.homedir(),
  "Library",
  "LaunchAgents",
  `${defaultServiceLabel}.plist`,
)
const defaultSystemdUnitPath = path.join(
  os.homedir(),
  ".config",
  "systemd",
  "user",
  defaultSystemdUnit,
)
const activationLockPath = path.join(defaultStateDir, "gateway-activation.lock")

function printHelp() {
  console.log(`Outer native gateway CLI

Usage:
  outer --version
  outer --manifest
  outer install [--manager launchd|systemd] [--runtime-root PATH]
  outer uninstall [--manager launchd|systemd]
  outer update [--check] [--version VERSION] [--base-url URL]
  outer serve [--host HOST] [--port PORT] [--runtime-root PATH]
  outer start [--foreground] [--host HOST] [--port PORT] [--runtime-root PATH]
  outer status [--json]
  outer stop
  outer logs [--path] [--tail LINES]
  outer web
  outer connections

Commands:
  start         Start or reuse the managed native Gateway generation.
  serve         Own the exact compiled Gateway in the current terminal.
  install       Register the gateway as a user launchd/systemd service.
  uninstall     Unregister the user launchd/systemd service.
  update        Check for and apply a native archive update.
  status        Report the redacted Gateway registration and readiness.
  stop          Stop only the Gateway owned by this native lifecycle.
  logs          Print the gateway log path or recent log lines.
  web           Resolve or start the exact Gateway and open its embedded shell.
  connections   Print agent and MCP connection helper endpoints.
`)
}

function fail(message, code = 1) {
  console.error(message)
  process.exit(code)
}

function readText(filePath) {
  return fs.readFileSync(filePath, "utf8")
}

function assertPathExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} missing at ${filePath}`)
  }
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
}

function writePrivateFile(filePath, contents) {
  ensureDir(path.dirname(filePath))
  fs.writeFileSync(filePath, contents, { mode: 0o600 })
  fs.chmodSync(filePath, 0o600)
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(readText(filePath))
  } catch {
    return null
  }
}

function normalizePort(value) {
  const port = String(value ?? "").trim()
  if (!/^\d+$/.test(port)) {
    throw new Error(`Invalid port: ${value}`)
  }
  const parsed = Number(port)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`Invalid port: ${value}`)
  }
  return String(parsed)
}

function baseUrlFor(input) {
  return `http://${input.host}:${input.port}`
}

function parseStartArgs(argv) {
  const parsed = {
    foreground: false,
    host: defaultHost,
    port: defaultPort,
    runtimeRoot: defaultRuntimeRoot,
    timeoutMs: defaultBootTimeoutMs,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--foreground") {
      parsed.foreground = true
      continue
    }
    if (arg === "--host") {
      parsed.host = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--host=")) {
      parsed.host = arg.slice("--host=".length)
      continue
    }
    if (arg === "--port") {
      parsed.port = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--port=")) {
      parsed.port = arg.slice("--port=".length)
      continue
    }
    if (arg === "--runtime-root") {
      parsed.runtimeRoot = path.resolve(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--runtime-root=")) {
      parsed.runtimeRoot = path.resolve(arg.slice("--runtime-root=".length))
      continue
    }
    if (arg === "--timeout-ms") {
      parsed.timeoutMs = Number(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--timeout-ms=")) {
      parsed.timeoutMs = Number(arg.slice("--timeout-ms=".length))
      continue
    }
    throw new Error(`Unexpected start argument: ${arg}`)
  }

  parsed.host = parsed.host.trim() || "127.0.0.1"
  parsed.port = normalizePort(parsed.port)
  if (!Number.isFinite(parsed.timeoutMs) || parsed.timeoutMs < 1000) {
    throw new Error("--timeout-ms must be at least 1000.")
  }
  return parsed
}

function parseLogsArgs(argv) {
  const parsed = { pathOnly: false, tail: 80 }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--path") {
      parsed.pathOnly = true
      continue
    }
    if (arg === "--tail") {
      parsed.tail = Number(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--tail=")) {
      parsed.tail = Number(arg.slice("--tail=".length))
      continue
    }
    throw new Error(`Unexpected logs argument: ${arg}`)
  }
  if (!Number.isFinite(parsed.tail) || parsed.tail < 1) {
    throw new Error("--tail must be a positive number.")
  }
  return parsed
}

function defaultServiceManager() {
  if (process.platform === "darwin") return "launchd"
  if (process.platform === "linux") return "systemd"
  throw new Error(
    `Native service install is not implemented for ${process.platform}.`,
  )
}

function parseServiceArgs(argv, { allowDryRun = false } = {}) {
  const parsed = {
    dryRun: false,
    host: defaultHost,
    installRoot: defaultInstallRoot,
    manager: defaultServiceManager(),
    port: defaultPort,
    runtimeRoot: defaultRuntimeRoot,
    serviceLabel: defaultServiceLabel,
    systemdUnit: defaultSystemdUnit,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (allowDryRun && arg === "--dry-run") {
      parsed.dryRun = true
      continue
    }
    if (arg === "--manager") {
      parsed.manager = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--manager=")) {
      parsed.manager = arg.slice("--manager=".length)
      continue
    }
    if (arg === "--host") {
      parsed.host = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--host=")) {
      parsed.host = arg.slice("--host=".length)
      continue
    }
    if (arg === "--port") {
      parsed.port = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--port=")) {
      parsed.port = arg.slice("--port=".length)
      continue
    }
    if (arg === "--runtime-root") {
      parsed.runtimeRoot = path.resolve(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--runtime-root=")) {
      parsed.runtimeRoot = path.resolve(arg.slice("--runtime-root=".length))
      continue
    }
    if (arg === "--install-root") {
      parsed.installRoot = path.resolve(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--install-root=")) {
      parsed.installRoot = path.resolve(arg.slice("--install-root=".length))
      continue
    }
    if (arg === "--service-label") {
      parsed.serviceLabel = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--service-label=")) {
      parsed.serviceLabel = arg.slice("--service-label=".length)
      continue
    }
    if (arg === "--systemd-unit") {
      parsed.systemdUnit = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--systemd-unit=")) {
      parsed.systemdUnit = arg.slice("--systemd-unit=".length)
      continue
    }
    throw new Error(`Unexpected service argument: ${arg}`)
  }

  parsed.manager = parsed.manager.trim()
  if (parsed.manager !== "launchd" && parsed.manager !== "systemd") {
    throw new Error("--manager must be launchd or systemd.")
  }
  parsed.host = parsed.host.trim() || "127.0.0.1"
  parsed.port = normalizePort(parsed.port)
  parsed.runtimeRoot = path.resolve(parsed.runtimeRoot)
  parsed.installRoot = path.resolve(parsed.installRoot)
  parsed.serviceLabel = parsed.serviceLabel.trim() || defaultServiceLabel
  parsed.systemdUnit = parsed.systemdUnit.trim() || defaultSystemdUnit
  if (!parsed.systemdUnit.endsWith(".service")) {
    parsed.systemdUnit = `${parsed.systemdUnit}.service`
  }
  return parsed
}

function serviceEnv(input) {
  return {
    OUTER_CLI_STATE_DIR: defaultStateDir,
    OUTER_GATEWAY_HOST: input.host,
    OUTER_GATEWAY_HOST_LIFETIME: "service",
    OUTER_GATEWAY_PORT: input.port,
    OUTER_INSTALL_ROOT: input.installRoot,
    OUTER_LOG_DIR: defaultLogDir,
    OUTER_RUNTIME_ROOT: input.runtimeRoot,
  }
}

function serviceNativeHome(input) {
  return path.resolve(input.nativeHome || outerHome)
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function renderLaunchdAgent(input) {
  const env = serviceEnv(input)
  const nativeHome = serviceNativeHome(input)
  const args = [
    path.join(nativeHome, "bin", "gateway"),
    "start",
    "--foreground",
    "--host",
    input.host,
    "--port",
    input.port,
    "--runtime-root",
    input.runtimeRoot,
  ]
  const strings = (values) =>
    values.map((value) => `    <string>${xmlEscape(value)}</string>`).join("\n")
  const envEntries = Object.entries(env)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([key, value]) =>
        `    <key>${xmlEscape(key)}</key>\n    <string>${xmlEscape(
          value,
        )}</string>`,
    )
    .join("\n")
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(input.serviceLabel)}</string>
  <key>ProgramArguments</key>
  <array>
${strings(args)}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envEntries}
  </dict>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(nativeHome)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(defaultLogFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(defaultLogFile)}</string>
</dict>
</plist>
`
}

function assertNoControlChars(value, label) {
  const text = String(value)
  if (/[\r\n\0]/.test(text)) {
    throw new Error(`${label} must not contain control characters or newlines.`)
  }
  return text
}

function systemdEscapePercent(text) {
  return text.replaceAll("%", "%%")
}

function systemdQuote(value) {
  const text = systemdEscapePercent(
    assertNoControlChars(value, "systemd value"),
  )
  if (/^[A-Za-z0-9_/:=.,@+-]+$/.test(text)) return text
  return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
}

function systemdWorkingDirectory(value) {
  return systemdEscapePercent(
    assertNoControlChars(value, "systemd WorkingDirectory"),
  )
}

function systemdEnv(value) {
  return systemdEscapePercent(
    assertNoControlChars(value, "systemd Environment"),
  )
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
}

function renderSystemdUserService(input) {
  const env = serviceEnv(input)
  const nativeHome = serviceNativeHome(input)
  const command = [
    path.join(nativeHome, "bin", "gateway"),
    "start",
    "--foreground",
    "--host",
    input.host,
    "--port",
    input.port,
    "--runtime-root",
    input.runtimeRoot,
  ]
    .map(systemdQuote)
    .join(" ")
  const envLines = Object.entries(env)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `Environment="${key}=${systemdEnv(value)}"`)
    .join("\n")
  return `[Unit]
Description=Outer Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdWorkingDirectory(nativeHome)}
${envLines}
ExecStart=${command}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`
}

function servicePaths(input) {
  if (input.manager === "launchd") {
    const label = assertNoControlChars(input.serviceLabel, "service label")
    if (!/^[A-Za-z0-9._-]+$/.test(label) || label.includes("..")) {
      throw new Error(`Invalid launchd service label: ${label}`)
    }
    return {
      manager: "launchd",
      serviceFile: path.join(
        os.homedir(),
        "Library",
        "LaunchAgents",
        `${label}.plist`,
      ),
    }
  }
  const unit = assertNoControlChars(input.systemdUnit, "systemd unit")
  if (!/^[A-Za-z0-9@._-]+\.service$/.test(unit) || unit.includes("..")) {
    throw new Error(`Invalid systemd unit name: ${unit}`)
  }
  return {
    manager: "systemd",
    serviceFile: path.join(os.homedir(), ".config", "systemd", "user", unit),
  }
}

function renderServiceFile(input) {
  return input.manager === "launchd"
    ? renderLaunchdAgent(input)
    : renderSystemdUserService(input)
}

function parseUpdateArgs(argv) {
  const parsed = {
    arch: process.arch,
    baseUrl: defaultUpdateBaseUrl,
    check: false,
    json: false,
    platform: process.platform,
    timeoutMs: defaultBootTimeoutMs,
    version: process.env.OUTER_NATIVE_UPDATE_VERSION?.trim() || "latest",
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--check") {
      parsed.check = true
      continue
    }
    if (arg === "--json") {
      parsed.json = true
      continue
    }
    if (arg === "--version") {
      parsed.version = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--version=")) {
      parsed.version = arg.slice("--version=".length)
      continue
    }
    if (arg === "--base-url") {
      parsed.baseUrl = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--base-url=")) {
      parsed.baseUrl = arg.slice("--base-url=".length)
      continue
    }
    if (arg === "--platform") {
      parsed.platform = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--platform=")) {
      parsed.platform = arg.slice("--platform=".length)
      continue
    }
    if (arg === "--arch") {
      parsed.arch = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--arch=")) {
      parsed.arch = arg.slice("--arch=".length)
      continue
    }
    if (arg === "--timeout-ms") {
      parsed.timeoutMs = Number(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--timeout-ms=")) {
      parsed.timeoutMs = Number(arg.slice("--timeout-ms=".length))
      continue
    }
    throw new Error(`Unexpected update argument: ${arg}`)
  }

  parsed.baseUrl = parsed.baseUrl.trim()
  parsed.version = parsed.version.trim()
  parsed.platform = parsed.platform.trim()
  parsed.arch = parsed.arch.trim()
  if (!parsed.baseUrl) throw new Error("--base-url must not be empty.")
  if (!parsed.version) throw new Error("--version must not be empty.")
  if (!parsed.platform) throw new Error("--platform must not be empty.")
  if (!parsed.arch) throw new Error("--arch must not be empty.")
  if (!Number.isFinite(parsed.timeoutMs) || parsed.timeoutMs < 1000) {
    throw new Error("--timeout-ms must be at least 1000.")
  }
  return parsed
}

function archiveNameForUpdate(input) {
  return `outer-native-${input.platform}-${input.arch}.tar.gz`
}

function childUrl(baseUrl, ...segments) {
  return new URL(
    segments.map((segment) => encodeURIComponent(segment)).join("/"),
    baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`,
  ).href
}

function updateReleaseUrls(options) {
  const releaseUrl =
    options.version === "latest"
      ? childUrl(options.baseUrl, "latest", "download")
      : childUrl(
          options.baseUrl,
          "download",
          `outer-v${options.version.replace(/^v/u, "")}`,
        )
  const archiveName = archiveNameForUpdate(options)
  const archiveUrl = childUrl(releaseUrl, archiveName)
  return {
    archiveName,
    archiveUrl,
    checksumUrl: `${archiveUrl}.sha256`,
    manifestUrl: `${archiveUrl}.manifest.json`,
    releaseUrl,
  }
}

const feedReleaseVersion =
  /href="[^"]*?releases\/tag\/outer-v([0-9A-Za-z.-]+)"/gu
const stableReleaseVersion = /^\d+\.\d+\.\d+$/u
const betaReleaseVersion = /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/u

function compareVersionIdentifiers(left, right) {
  const leftNumber = /^\d+$/u.test(left)
  const rightNumber = /^\d+$/u.test(right)
  if (leftNumber && rightNumber) return Math.sign(Number(left) - Number(right))
  if (leftNumber !== rightNumber) return leftNumber ? -1 : 1
  return left === right ? 0 : left > right ? 1 : -1
}

function betaVersionIdentifiers(version) {
  const separator = version.indexOf("-")
  return [
    ...version.slice(0, separator).split("."),
    ...version.slice(separator + 1).split("."),
  ]
}

function compareBetaVersions(left, right) {
  const leftIdentifiers = betaVersionIdentifiers(left)
  const rightIdentifiers = betaVersionIdentifiers(right)
  const shared = Math.min(leftIdentifiers.length, rightIdentifiers.length)
  for (let index = 0; index < shared; index += 1) {
    const order = compareVersionIdentifiers(
      leftIdentifiers[index],
      rightIdentifiers[index],
    )
    if (order !== 0) return order
  }
  return Math.sign(leftIdentifiers.length - rightIdentifiers.length)
}

async function newestBetaWhileNoStable(input) {
  const feedUrl = `${input.baseUrl.replace(/\/+$/u, "")}.atom`
  let feed
  try {
    feed = await fetchUrlText(feedUrl)
  } catch (feedError) {
    throw new Error(
      `Could not read the latest Outer release at ${input.latestManifestUrl} or the release feed at ${feedUrl}.`,
      { cause: feedError },
    )
  }
  const versions = [...feed.matchAll(feedReleaseVersion)].map(
    (match) => match[1] ?? "",
  )
  if (versions.some((version) => stableReleaseVersion.test(version))) {
    throw input.latestError
  }
  const newest = versions
    .filter(
      (version) =>
        betaReleaseVersion.test(version) && !version.includes("-local."),
    )
    .reduce(
      (best, version) =>
        best === undefined || compareBetaVersions(version, best) > 0
          ? version
          : best,
      undefined,
    )
  if (newest === undefined) {
    throw new Error(`The release feed at ${feedUrl} lists no Outer release.`)
  }
  return newest
}

async function fetchUpdateManifest(options) {
  const urls = updateReleaseUrls(options)
  try {
    return {
      manifestBuffer: await fetchUrlBuffer(urls.manifestUrl),
      newestBeta: null,
      urls,
    }
  } catch (manifestError) {
    if (options.version !== "latest") throw manifestError
    const newestBeta = await newestBetaWhileNoStable({
      baseUrl: options.baseUrl,
      latestError: manifestError,
      latestManifestUrl: urls.manifestUrl,
    })
    const betaUrls = updateReleaseUrls({ ...options, version: newestBeta })
    return {
      manifestBuffer: await fetchUrlBuffer(betaUrls.manifestUrl),
      newestBeta,
      urls: betaUrls,
    }
  }
}

const MAX_UPDATE_DOWNLOAD_BYTES = 1024 * 1024 * 1024
const UPDATE_REQUEST_TIMEOUT_MS = 60_000

function fetchUrlBuffer(urlString, redirects = 0, originalProtocol = null) {
  const url = new URL(urlString)
  if (url.protocol === "file:") {
    if (redirects > 0) {
      return Promise.reject(
        new Error("Refusing redirect from network URL to file:// URL."),
      )
    }
    return fs.promises.readFile(fileURLToPath(url))
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return Promise.reject(
      new Error(`Unsupported update URL protocol: ${url.protocol}`),
    )
  }
  if (originalProtocol === "https:" && url.protocol !== "https:") {
    return Promise.reject(
      new Error(`Refusing HTTPS downgrade redirect to ${url.href}`),
    )
  }
  const initialProtocol = originalProtocol ?? url.protocol
  const transport = url.protocol === "https:" ? https : http
  return new Promise((resolve, reject) => {
    const request = transport.get(
      url,
      { timeout: UPDATE_REQUEST_TIMEOUT_MS },
      (response) => {
        const status = response.statusCode ?? 0
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume()
          if (redirects >= 5) {
            reject(
              new Error(
                `Update download for ${urlString} redirected too often.`,
              ),
            )
            return
          }
          let nextUrl
          try {
            nextUrl = new URL(response.headers.location, url)
          } catch (error) {
            reject(error)
            return
          }
          resolve(fetchUrlBuffer(nextUrl.href, redirects + 1, initialProtocol))
          return
        }
        if (
          (response.statusCode ?? 0) < 200 ||
          (response.statusCode ?? 0) > 299
        ) {
          response.resume()
          reject(
            new Error(
              `Update download failed for ${urlString}: HTTP ${response.statusCode}`,
            ),
          )
          return
        }
        const chunks = []
        let totalBytes = 0
        response.on("error", reject)
        response.on("data", (chunk) => {
          const buf = Buffer.from(chunk)
          totalBytes += buf.byteLength
          if (totalBytes > MAX_UPDATE_DOWNLOAD_BYTES) {
            response.destroy()
            request.destroy()
            reject(
              new Error(
                `Update download for ${urlString} exceeded maximum allowed size.`,
              ),
            )
            return
          }
          chunks.push(buf)
        })
        response.on("end", () => resolve(Buffer.concat(chunks)))
      },
    )
    request.on("timeout", () => {
      request.destroy(new Error(`Update download for ${urlString} timed out.`))
    })
    request.on("error", reject)
  })
}

async function fetchUrlText(urlString) {
  return (await fetchUrlBuffer(urlString)).toString("utf8")
}

function sha256Buffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex")
}

function nativeSigningPublicKey() {
  const filePath = process.env.OUTER_NATIVE_SIGNING_PUBLIC_KEY_FILE?.trim()
  if (filePath) return readText(path.resolve(filePath))
  const inline = process.env.OUTER_NATIVE_SIGNING_PUBLIC_KEY?.trim()
  return inline || defaultNativeSigningPublicKey
}

function compiledGatewayEnvironment() {
  return Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "gateway_host",
      managedPlatform: process.env,
      launchDeclaration: {
        ...gatewayTraceSettings(process.env),
        ...Object.fromEntries(
          [
            "OUTER_BOOT_ENV_CONTRACT",
            "OUTER_GATEWAY_HOST",
            "OUTER_GATEWAY_HOST_LIFETIME",
            "OUTER_GATEWAY_PORT",
            "OUTER_GATEWAY_INTERNAL_TOKEN",
            "OUTER_GATEWAY_SHUTDOWN_TOKEN",
            "OUTER_GATEWAY_SQLITE_PATH",
            "OUTER_LAUNCH_SOURCE",
            "OUTER_LOG_STREAM_REF",
            "OUTER_PROCESS_NAME",
            "OUTER_RUNTIME_ROOT",
            "OUTER_SECRET_STORE_BACKEND",
            "OUTER_SHARED_DATA_DIR",
            "OUTER_SHARED_STORE_DIR",
            "OUTER_SHARED_WORKSPACES_DIR",
            "OUTER_MARKETPLACE_ROOT",
            "OUTER_SERVED_WEB_APP_ROOT",
            "OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE",
            "OUTER_MANAGED_PROCESS_PARENT_PID",
            "OUTER_CLI_STATE_DIR",
            "OUTER_LOG_DIR",
          ].map((name) => [name, process.env[name]]),
        ),
      },
    }),
  )
}

function verifyDetachedSignature(input) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "outer-signature-"))
  try {
    const dataPath = path.join(workDir, "payload")
    const signaturePath = path.join(workDir, "payload.sig")
    const publicKeyPath = path.join(workDir, "public.pem")
    fs.writeFileSync(dataPath, input.data)
    fs.writeFileSync(signaturePath, input.signature)
    fs.writeFileSync(publicKeyPath, nativeSigningPublicKey())
    const result = spawnSync(
      "openssl",
      [
        "dgst",
        "-sha256",
        "-verify",
        publicKeyPath,
        "-signature",
        signaturePath,
        dataPath,
      ],
      {
        env: Effect.runSync(
          makeHostProcessEnvironment({
            purpose: "platform_observation",
            managedPlatform: process.env,
          }),
        ),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    )
    if (result.status !== 0) {
      throw new Error(`${input.label} signature verification failed.`)
    }
  } finally {
    fs.rmSync(workDir, { force: true, recursive: true })
  }
}

function checksumFromText(text, source) {
  const [checksum] = text.trim().split(/\s+/)
  if (!/^[a-f0-9]{64}$/i.test(checksum ?? "")) {
    throw new Error(`Invalid sha256 in ${source}.`)
  }
  return checksum.toLowerCase()
}

function readUpdateManifest(text, source) {
  let manifest
  try {
    manifest = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `Unable to parse update manifest ${source}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    )
  }
  if (
    !manifest ||
    typeof manifest !== "object" ||
    manifest.artifact !== "outer-native-gateway" ||
    typeof manifest.version !== "string" ||
    !manifest.version.trim() ||
    !manifest.archive ||
    typeof manifest.archive !== "object" ||
    typeof manifest.archive.name !== "string" ||
    typeof manifest.archive.sha256 !== "string"
  ) {
    throw new Error(`Invalid native gateway update manifest: ${source}`)
  }
  if (!/^[a-f0-9]{64}$/i.test(manifest.archive.sha256)) {
    throw new Error(`Invalid archive sha256 in ${source}.`)
  }
  const archiveName = manifest.archive.name
  if (
    !archiveName ||
    archiveName !== path.basename(archiveName) ||
    archiveName.includes("/") ||
    archiveName.includes("\\") ||
    archiveName === "." ||
    archiveName === ".."
  ) {
    throw new Error(`Invalid archive name "${archiveName}" in ${source}.`)
  }
  return manifest
}

function compareSemverStrings(left, right) {
  const parse = (value) => {
    const clean = String(value).replace(/^v/u, "")
    const [core, prerelease = ""] = clean.split("-", 2)
    const parts = core.split(".").map((n) => Number.parseInt(n, 10))
    if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0))
      return null
    return {
      parts,
      pre: prerelease ? prerelease.split(".") : [],
    }
  }
  const a = parse(left)
  const b = parse(right)
  if (!a || !b) return null
  for (let i = 0; i < 3; i += 1) {
    if (a.parts[i] !== b.parts[i]) return a.parts[i] - b.parts[i]
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  const len = Math.max(a.pre.length, b.pre.length)
  for (let i = 0; i < len; i += 1) {
    const x = a.pre[i]
    const y = b.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x) ? Number(x) : null
    const yn = /^\d+$/.test(y) ? Number(y) : null
    if (xn !== null && yn !== null) {
      if (xn !== yn) return xn - yn
    } else if (xn !== null) {
      return -1
    } else if (yn !== null) {
      return 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

async function fetchPublishedUpdate(options) {
  const { manifestBuffer, newestBeta, urls } =
    await fetchUpdateManifest(options)
  verifyDetachedSignature({
    data: manifestBuffer,
    label: "Update manifest",
    signature: await fetchUrlBuffer(`${urls.manifestUrl}.sig`),
  })
  const manifest = readUpdateManifest(
    manifestBuffer.toString("utf8"),
    urls.manifestUrl,
  )
  if (
    manifest.platform !== options.platform ||
    manifest.arch !== options.arch
  ) {
    throw new Error(
      `Update target ${manifest.platform}/${manifest.arch} does not match requested ${options.platform}/${options.arch}.`,
    )
  }
  if (options.version && options.version !== "latest") {
    const requestedVersion = options.version.replace(/^v/u, "")
    if (manifest.version.trim() !== requestedVersion) {
      throw new Error(
        `Update manifest version ${manifest.version} does not match requested version ${requestedVersion}.`,
      )
    }
  }
  const archiveUrl = childUrl(urls.releaseUrl, manifest.archive.name)
  const checksumUrl = `${archiveUrl}.sha256`
  const checksum = checksumFromText(
    await fetchUrlText(checksumUrl),
    checksumUrl,
  )
  const manifestChecksum = manifest.archive.sha256.toLowerCase()
  if (checksum !== manifestChecksum) {
    throw new Error(
      `Release checksum ${checksum} does not match manifest sha256 ${manifestChecksum}.`,
    )
  }
  return {
    archiveUrl,
    archiveSignatureUrl: `${archiveUrl}.sig`,
    checksum,
    checksumUrl,
    manifest,
    manifestUrl: urls.manifestUrl,
    newestBeta,
  }
}

function readNativeManifest(root = outerHome) {
  const manifest = readJsonFile(path.join(root, "manifest.json"))
  return manifest && typeof manifest === "object" ? manifest : null
}

async function runningGatewayVersion(timeoutMs) {
  const status = compiledGatewayStatus()
  if (!status || status.status !== "ready") return null
  const baseUrl = status.baseUrl
  try {
    const response = await httpRequest({
      url: `${baseUrl}/gateway/version`,
      timeoutMs: Math.min(timeoutMs, 2000),
    })
    if (response.statusCode < 200 || response.statusCode > 299) return null
    const body = JSON.parse(response.body)
    if (body && Schema.is(Schema.String)(body.version) && body.version.trim()) {
      return { baseUrl, source: "gateway", version: body.version.trim() }
    }
  } catch {
    return null
  }
  return null
}

async function currentUpdateVersion(options) {
  const gateway = await runningGatewayVersion(options.timeoutMs)
  if (gateway) return gateway
  const manifest = readNativeManifest()
  if (typeof manifest?.version === "string" && manifest.version.trim()) {
    return {
      source: "archive",
      version: manifest.version.trim(),
    }
  }
  return {
    source: "unknown",
    version: "unknown",
  }
}

function assertNativeLayoutAt(root) {
  for (const [label, relativePath] of [
    ["Outer supervisor", "bin/outer"],
    ["compiled Gateway executable", "bin/gateway"],
    ["archive manifest", "manifest.json"],
    ["version file", "VERSION"],
    [
      "compiled Gateway release manifest",
      path.join("manifest", "release.json"),
    ],
  ]) {
    assertPathExists(path.join(root, relativePath), label)
  }
  const manifest = readNativeManifest(root)
  if (
    manifest?.schemaVersion !== 3 ||
    manifest.artifact !== "outer-native-gateway" ||
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch ||
    manifest.command !== "bin/outer" ||
    !manifest.supervisor ||
    typeof manifest.supervisor !== "object" ||
    manifest.supervisor.executable !== "bin/outer" ||
    !/^sha256:[a-f0-9]{64}$/i.test(
      manifest.supervisor.executableSha256 ?? "",
    ) ||
    !manifest.gateway ||
    typeof manifest.gateway !== "object" ||
    manifest.gateway.executable !== "bin/gateway" ||
    manifest.gateway.releaseManifest !== "manifest/release.json" ||
    manifest.gateway.target !==
      `bun-${process.platform === "win32" ? "windows" : process.platform}-${process.arch}` ||
    !/^sha256:[a-f0-9]{64}$/i.test(manifest.gateway.executableSha256 ?? "") ||
    !/^sha256:[a-f0-9]{64}$/i.test(
      manifest.gateway.releaseManifestSha256 ?? "",
    ) ||
    !/^sha256:[a-f0-9]{64}$/i.test(manifest.gateway.releaseCatalogSha256 ?? "")
  ) {
    throw new Error(`Extracted archive is not an Outer native gateway: ${root}`)
  }
  const supervisorPath = path.join(root, manifest.supervisor.executable)
  const supervisorSha256 = `sha256:${sha256Buffer(
    fs.readFileSync(supervisorPath),
  )}`
  if (supervisorSha256 !== manifest.supervisor.executableSha256) {
    throw new Error(
      `Outer supervisor digest mismatch: expected ${manifest.supervisor.executableSha256}, got ${supervisorSha256}.`,
    )
  }
  const executablePath = path.join(root, manifest.gateway.executable)
  const releaseManifestPath = path.join(root, manifest.gateway.releaseManifest)
  const executableSha256 = `sha256:${sha256Buffer(
    fs.readFileSync(executablePath),
  )}`
  if (executableSha256 !== manifest.gateway.executableSha256) {
    throw new Error(
      `Compiled Gateway digest mismatch: expected ${manifest.gateway.executableSha256}, got ${executableSha256}.`,
    )
  }
  const releaseManifestSha256 = `sha256:${sha256Buffer(
    fs.readFileSync(releaseManifestPath),
  )}`
  if (releaseManifestSha256 !== manifest.gateway.releaseManifestSha256) {
    throw new Error(
      `Compiled Gateway release manifest digest mismatch: expected ${manifest.gateway.releaseManifestSha256}, got ${releaseManifestSha256}.`,
    )
  }
  const releaseManifest = readJsonFile(releaseManifestPath)
  const releaseIdentity = releaseManifest?.releaseIdentity
  const embeddedWebShell = releaseManifest?.embeddedWebShell
  const entryDocument = Array.isArray(embeddedWebShell?.assets)
    ? embeddedWebShell.assets.find(
        (asset) => asset?.routePath === embeddedWebShell.entryDocumentRoute,
      )
    : undefined
  if (
    releaseManifest?.schemaVersion !== "outer.gateway-executable-release.v6" ||
    !releaseIdentity ||
    typeof releaseIdentity !== "object" ||
    releaseIdentity.target !== manifest.gateway.target ||
    releaseIdentity.sha256 !== executableSha256 ||
    releaseManifest.executableRelativePath !== "bin/outer" ||
    !/^sha256:[a-f0-9]{64}$/i.test(releaseManifest.unsignedSha256 ?? "") ||
    (releaseManifest.signedSha256 !== null &&
      !/^sha256:[a-f0-9]{64}$/i.test(releaseManifest.signedSha256 ?? "")) ||
    (releaseManifest.signedSha256 ?? releaseManifest.unsignedSha256) !==
      executableSha256 ||
    !Array.isArray(releaseManifest.builtInBundles) ||
    releaseManifest.builtInBundles.length === 0 ||
    !Array.isArray(releaseManifest.requiredExternalResourceRoots) ||
    !/^sha256:[a-f0-9]{64}$/i.test(releaseIdentity.webShellSha256 ?? "") ||
    embeddedWebShell?.schemaVersion !== "outer.embedded-web-shell.v1" ||
    embeddedWebShell.sha256 !== releaseIdentity.webShellSha256 ||
    typeof embeddedWebShell.entryDocumentRoute !== "string" ||
    !/^sha256:[a-f0-9]{64}$/i.test(entryDocument?.sha256 ?? "")
  ) {
    throw new Error("Compiled Gateway release identity is invalid.")
  }
  for (const [field, nullable] of [
    ["releaseVersion", false],
    ["sourceRevision", false],
    ["gatewayContractVersion", false],
    ["webShellSha256", false],
    ["marketplaceCatalogSha256", true],
    ["marketplaceRosterSha256", true],
  ]) {
    const value = manifest.gateway[field]
    if (
      !((nullable && value === null) || (typeof value === "string" && value)) ||
      value !== releaseIdentity[field]
    ) {
      throw new Error(
        `Native archive and compiled release disagree on ${field}.`,
      )
    }
  }
  for (const retiredRoot of ["node", "backend", "cli"]) {
    if (fs.existsSync(path.join(root, retiredRoot))) {
      throw new Error(`Extracted archive contains retired ${retiredRoot} root.`)
    }
  }
  return {
    manifest,
    releaseIdentity,
    entryDocumentSha256: entryDocument.sha256,
  }
}

function uniqueTargetDir(baseDir) {
  if (!fs.existsSync(baseDir)) return baseDir
  return `${baseDir}.update-${process.pid}-${Date.now()}`
}

async function prepareUpdateArchive(input) {
  const archiveBuffer = await fetchUrlBuffer(input.archiveUrl)
  verifyDetachedSignature({
    data: archiveBuffer,
    label: "Update archive",
    signature: await fetchUrlBuffer(input.archiveSignatureUrl),
  })
  const actualSha256 = sha256Buffer(archiveBuffer)
  if (actualSha256 !== input.sha256) {
    throw new Error(
      `Update archive checksum mismatch: expected ${input.sha256}, got ${actualSha256}.`,
    )
  }

  const versionsDir = path.join(defaultInstallRoot, "versions")
  ensureDir(versionsDir)
  const workDir = fs.mkdtempSync(path.join(versionsDir, ".update-"))
  try {
    const archivePath = path.join(workDir, input.manifest.archive.name)
    fs.writeFileSync(archivePath, archiveBuffer)
    const result = spawnSync("tar", ["-xzf", archivePath, "-C", workDir], {
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "platform_observation",
          managedPlatform: process.env,
        }),
      ),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    if (result.status !== 0) {
      throw new Error(
        `Unable to extract update archive: ${result.stderr || result.stdout}`,
      )
    }
    const extractedRoots = fs
      .readdirSync(workDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(workDir, entry.name))
    if (extractedRoots.length !== 1) {
      throw new Error("Update archive must contain one top-level directory.")
    }
    const extractedRoot = extractedRoots[0]
    assertNativeLayoutAt(extractedRoot)
    const targetDir = uniqueTargetDir(
      path.join(versionsDir, path.basename(extractedRoot)),
    )
    fs.renameSync(extractedRoot, targetDir)
    return targetDir
  } catch (error) {
    fs.rmSync(workDir, { force: true, recursive: true })
    throw error
  } finally {
    fs.rmSync(workDir, { force: true, recursive: true })
  }
}

function currentLinkPath() {
  return path.join(defaultInstallRoot, "current")
}

function readCurrentLinkTarget() {
  const linkPath = currentLinkPath()
  if (!fs.existsSync(linkPath)) return null
  const stat = fs.lstatSync(linkPath)
  if (!stat.isSymbolicLink()) {
    throw new Error(`${linkPath} exists and is not a symlink.`)
  }
  return path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath))
}

function switchCurrentLink(targetDir) {
  const linkPath = currentLinkPath()
  const previousTarget = readCurrentLinkTarget()
  const tmpLink = `${linkPath}.update-${process.pid}-${Date.now()}`
  fs.symlinkSync(targetDir, tmpLink)
  try {
    fs.renameSync(tmpLink, linkPath)
  } catch (error) {
    fs.rmSync(tmpLink, { force: true })
    throw error
  }
  return previousTarget
}

function xmlUnescape(value) {
  return String(value)
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&")
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function plistStringForKey(contents, key) {
  const match = contents.match(
    new RegExp(
      `<key>${escapeRegExp(key)}</key>\\s*<string>([\\s\\S]*?)</string>`,
    ),
  )
  return match ? xmlUnescape(match[1]) : undefined
}

function systemdUnescape(value) {
  return String(value).replaceAll('\\"', '"').replaceAll("\\\\", "\\")
}

function systemdServiceEnv(contents) {
  const env = {}
  for (const match of contents.matchAll(
    /^Environment="([^=]+)=([\s\S]*?)"$/gm,
  )) {
    env[match[1]] = systemdUnescape(match[2])
  }
  return env
}

function launchdServiceEnv(contents) {
  return {
    OUTER_GATEWAY_HOST: plistStringForKey(contents, "OUTER_GATEWAY_HOST"),
    OUTER_GATEWAY_PORT: plistStringForKey(contents, "OUTER_GATEWAY_PORT"),
    OUTER_INSTALL_ROOT: plistStringForKey(contents, "OUTER_INSTALL_ROOT"),
    OUTER_RUNTIME_ROOT: plistStringForKey(contents, "OUTER_RUNTIME_ROOT"),
  }
}

function serviceOptionsFromInstalled(service, input) {
  const contents = fs.existsSync(service.serviceFile)
    ? readText(service.serviceFile)
    : ""
  const env =
    service.manager === "systemd"
      ? systemdServiceEnv(contents)
      : launchdServiceEnv(contents)
  return {
    host: env.OUTER_GATEWAY_HOST || defaultHost,
    installRoot: path.resolve(env.OUTER_INSTALL_ROOT || defaultInstallRoot),
    manager: service.manager,
    nativeHome: input.nativeHome,
    port: normalizePort(env.OUTER_GATEWAY_PORT || defaultPort),
    runtimeRoot: path.resolve(env.OUTER_RUNTIME_ROOT || defaultRuntimeRoot),
    serviceLabel:
      service.manager === "launchd"
        ? service.serviceLabel || plistStringForKey(contents, "Label")
        : defaultServiceLabel,
    systemdUnit:
      service.manager === "systemd"
        ? service.systemdUnit || defaultSystemdUnit
        : defaultSystemdUnit,
  }
}

function writeServiceFile(options) {
  const paths = servicePaths(options)
  ensureDir(path.dirname(paths.serviceFile))
  fs.writeFileSync(paths.serviceFile, renderServiceFile(options), {
    mode: 0o644,
  })
  return paths.serviceFile
}

async function startUpdatedService(options) {
  const paths = servicePaths(options)
  if (options.manager === "launchd") {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`
    await runServiceCommand("launchctl", [
      "bootstrap",
      domain,
      paths.serviceFile,
    ]).catch(() => {})
    await runServiceCommand("launchctl", [
      "kickstart",
      "-k",
      `${domain}/${options.serviceLabel}`,
    ])
    return
  }
  await runServiceCommand("systemctl", ["--user", "daemon-reload"])
  await runServiceCommand("systemctl", [
    "--user",
    "enable",
    "--now",
    options.systemdUnit,
  ])
  await runServiceCommand("systemctl", [
    "--user",
    "restart",
    options.systemdUnit,
  ])
}

async function waitForGatewayReadyAfterUpdate(input) {
  await waitForReady({
    baseUrl: baseUrlFor({ host: input.host, port: input.port }),
    timeoutMs: input.timeoutMs,
  })
}

async function startForegroundAfterUpdate(input) {
  const outer = path.join(currentLinkPath(), "bin", "outer")
  await runServiceCommand(outer, [
    "start",
    "--host",
    input.host,
    "--port",
    input.port,
    "--runtime-root",
    input.runtimeRoot,
    "--timeout-ms",
    String(input.timeoutMs),
  ])
}

async function restorePreviousUpdate(input) {
  if (input.serviceOptions?.manager === "launchd" && input.serviceFile) {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`
    await runServiceCommand("launchctl", [
      "bootout",
      domain,
      input.serviceFile,
    ]).catch(() => {})
  }
  if (input.previousTarget) {
    switchCurrentLink(input.previousTarget)
  }
  if (input.previousServiceFile) {
    writePrivateFile(input.serviceFile, input.previousServiceFile)
    fs.chmodSync(input.serviceFile, 0o644)
  }
  if (input.serviceOptions) {
    await startUpdatedService({
      ...input.serviceOptions,
      nativeHome: input.previousTarget || outerHome,
    }).catch(() => {})
    return
  }
  if (input.wasRunning) {
    await startForegroundAfterUpdate({
      host: input.host,
      port: input.port,
      runtimeRoot: input.runtimeRoot,
      timeoutMs: input.timeoutMs,
    }).catch(() => {})
  }
}

function printUpdateResult(result, json) {
  if (json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (result.status === "current") {
    console.log(`Outer Gateway is up to date (${result.currentVersion}).`)
    return
  }
  if (result.status === "available") {
    console.log(
      `Outer Gateway update available: ${result.currentVersion} -> ${result.availableVersion}`,
    )
    return
  }
  console.log(
    `Outer Gateway updated: ${result.previousVersion} -> ${result.version}`,
  )
  console.log(`Current: ${currentLinkPath()}`)
}

async function updateGateway(argv) {
  const options = parseUpdateArgs(argv)
  const published = await fetchPublishedUpdate(options)
  if (published.newestBeta && !options.json) {
    console.log(
      `No stable Outer release is published yet, so this follows the newest beta, ${published.newestBeta}.`,
    )
  }
  const current = await currentUpdateVersion(options)
  const availableVersion = published.manifest.version.trim()
  const isCurrent = current.version === availableVersion
  if (!options.version || options.version === "latest") {
    const order = compareSemverStrings(availableVersion, current.version)
    if (order !== null && order < 0) {
      throw new Error(
        `Refusing downgrade from ${current.version} to ${availableVersion}; pass --version ${availableVersion} explicitly to downgrade.`,
      )
    }
  }
  if (options.check || isCurrent) {
    printUpdateResult(
      {
        status: isCurrent ? "current" : "available",
        availableVersion,
        currentSource: current.source,
        currentVersion: current.version,
        manifestUrl: published.manifestUrl,
      },
      options.json,
    )
    return
  }

  const targetDir = await prepareUpdateArchive({
    archiveUrl: published.archiveUrl,
    archiveSignatureUrl: published.archiveSignatureUrl,
    manifest: published.manifest,
    sha256: published.checksum,
  })
  const service = installedService()
  const activeRegistration = compiledGatewayStatus()
  assertOwnedRegistration(activeRegistration, "update")
  const state = service ? null : activeRegistration
  const serviceFile = service?.serviceFile
  const previousServiceFile =
    serviceFile && fs.existsSync(serviceFile) ? readText(serviceFile) : null
  const currentLink = currentLinkPath()
  const serviceOptions = service
    ? serviceOptionsFromInstalled(service, { nativeHome: currentLink })
    : null
  const restartOptions = serviceOptions ?? {
    host: state?.host || defaultHost,
    port: normalizePort(state?.port ?? defaultPort),
    runtimeRoot: path.resolve(state?.runtimeRoot || defaultRuntimeRoot),
  }
  const wasRunning = Boolean(service || state)
  let previousTarget = null
  let stopped = false
  let switched = false
  try {
    if (service) {
      await stopInstalledService(service)
      stopped = true
    } else if (state) {
      await stopGateway()
      stopped = true
    }
    previousTarget = switchCurrentLink(targetDir)
    switched = true
    if (serviceOptions) {
      writeServiceFile(serviceOptions)
      await startUpdatedService(serviceOptions)
      await waitForGatewayReadyAfterUpdate({
        ...serviceOptions,
        timeoutMs: options.timeoutMs,
      })
    } else if (state) {
      await startForegroundAfterUpdate({
        ...restartOptions,
        timeoutMs: options.timeoutMs,
      })
    }
  } catch (error) {
    if (switched || stopped) {
      await restorePreviousUpdate({
        host: restartOptions.host,
        port: restartOptions.port,
        previousServiceFile,
        previousTarget: switched ? previousTarget : null,
        runtimeRoot: restartOptions.runtimeRoot,
        serviceFile,
        serviceOptions,
        timeoutMs: options.timeoutMs,
        wasRunning,
      })
    }
    throw error
  }

  printUpdateResult(
    {
      status: "updated",
      previousVersion: current.version,
      targetDir,
      version: availableVersion,
    },
    options.json,
  )
}

function installedService() {
  const launchdPath = defaultLaunchdPlist
  if (fs.existsSync(launchdPath)) {
    return {
      manager: "launchd",
      serviceFile: launchdPath,
      serviceLabel: defaultServiceLabel,
    }
  }
  const systemdPath = defaultSystemdUnitPath
  if (fs.existsSync(systemdPath)) {
    return {
      manager: "systemd",
      serviceFile: systemdPath,
      systemdUnit: defaultSystemdUnit,
    }
  }
  return null
}

function runServiceCommand(command, args, options = {}) {
  const result = spawn(command, args, {
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "desktop_opener",
        managedPlatform: process.env,
      }),
    ),
    stdio: options.stdio ?? "inherit",
  })
  return new Promise((resolve, reject) => {
    result.once("error", reject)
    result.once("close", (code) => {
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(`${command} ${args.join(" ")} exited with ${code}.`))
    })
  })
}

function httpRequest(input) {
  return new Promise((resolve, reject) => {
    const target = new URL(input.url)
    const transport = target.protocol === "https:" ? https : http
    const request = transport.request(
      target,
      {
        method: input.method ?? "GET",
        headers: input.headers ?? {},
        timeout: input.timeoutMs ?? 1000,
      },
      (response) => {
        let body = ""
        response.setEncoding("utf8")
        response.on("data", (chunk) => {
          body += chunk
        })
        response.on("end", () => {
          resolve({
            statusCode: response.statusCode ?? 0,
            body,
          })
        })
      },
    )
    request.on("timeout", () => {
      request.destroy(new Error(`Timed out requesting ${input.url}`))
    })
    request.on("error", reject)
    if (input.body) request.write(input.body)
    request.end()
  })
}

async function readyStatus(baseUrl, timeoutMs = 1000) {
  try {
    const response = await httpRequest({
      url: `${baseUrl}/gateway/ready`,
      timeoutMs,
    })
    return response.statusCode >= 200 && response.statusCode < 300
  } catch {
    return false
  }
}

async function waitForReady(input) {
  const deadline = Date.now() + input.timeoutMs
  while (Date.now() < deadline) {
    if (await readyStatus(input.baseUrl, 1000)) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for ${input.baseUrl}/gateway/ready.`)
}

let cachedNativeLayoutContract

function assertNativeLayout() {
  cachedNativeLayoutContract ??= assertNativeLayoutAt(outerHome)
  return cachedNativeLayoutContract
}

async function installService(argv) {
  const options = parseServiceArgs(argv, { allowDryRun: true })
  assertNativeLayout()
  ensureDir(defaultStateDir)
  ensureDir(defaultLogDir)
  ensureDir(options.runtimeRoot)
  const paths = servicePaths(options)
  const contents = renderServiceFile(options)
  if (options.dryRun) {
    process.stdout.write(contents)
    return
  }
  ensureDir(path.dirname(paths.serviceFile))
  fs.writeFileSync(paths.serviceFile, contents, { mode: 0o644 })
  if (options.manager === "launchd") {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`
    await runServiceCommand("launchctl", [
      "bootout",
      domain,
      paths.serviceFile,
    ]).catch(() => {})
    await runServiceCommand("launchctl", [
      "bootstrap",
      domain,
      paths.serviceFile,
    ])
    await runServiceCommand("launchctl", [
      "enable",
      `${domain}/${options.serviceLabel}`,
    ]).catch(() => {})
  } else {
    await runServiceCommand("systemctl", ["--user", "daemon-reload"])
    await runServiceCommand("systemctl", [
      "--user",
      "enable",
      "--now",
      options.systemdUnit,
    ])
  }
  console.log(`Installed Outer Gateway ${options.manager} service.`)
  console.log(`Service file: ${paths.serviceFile}`)
}

async function uninstallService(argv) {
  const options = parseServiceArgs(argv)
  const paths = servicePaths(options)
  if (options.manager === "launchd") {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`
    await runServiceCommand("launchctl", [
      "bootout",
      domain,
      paths.serviceFile,
    ]).catch(() => {})
  } else {
    await runServiceCommand("systemctl", [
      "--user",
      "disable",
      "--now",
      options.systemdUnit,
    ]).catch(() => {})
  }
  fs.rmSync(paths.serviceFile, { force: true })
  if (options.manager === "systemd") {
    await runServiceCommand("systemctl", ["--user", "daemon-reload"]).catch(
      () => {},
    )
  }
  console.log(`Uninstalled Outer Gateway ${options.manager} service.`)
}

async function startInstalledService(service) {
  if (service.manager === "launchd") {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`
    await runServiceCommand("launchctl", [
      "bootstrap",
      domain,
      service.serviceFile,
    ]).catch(() => {})
    await runServiceCommand("launchctl", [
      "kickstart",
      `${domain}/${service.serviceLabel}`,
    ])
  } else {
    await runServiceCommand("systemctl", [
      "--user",
      "start",
      service.systemdUnit,
    ])
  }
  console.log(`Outer Gateway service started via ${service.manager}.`)
}

async function stopInstalledService(service) {
  if (service.manager === "launchd") {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`
    await runServiceCommand("launchctl", [
      "bootout",
      domain,
      service.serviceFile,
    ]).catch(() => {})
  } else {
    await runServiceCommand("systemctl", [
      "--user",
      "stop",
      service.systemdUnit,
    ])
  }
  console.log(`Outer Gateway service stopped via ${service.manager}.`)
}

async function withActivationLock(action, timeoutMs = defaultBootTimeoutMs) {
  ensureDir(defaultStateDir)
  const ownerFile = path.join(activationLockPath, "owner.json")
  const deadline = Date.now() + timeoutMs
  while (true) {
    try {
      fs.mkdirSync(activationLockPath, { mode: 0o700 })
      try {
        fs.writeFileSync(
          ownerFile,
          JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
          { mode: 0o600 },
        )
      } catch {}
      break
    } catch (error) {
      if (
        !error ||
        typeof error !== "object" ||
        !("code" in error) ||
        error.code !== "EEXIST"
      ) {
        throw error
      }
      const status = compiledGatewayStatus()
      if (status?.status === "ready") {
        assertOwnedRegistration(status, "start")
        return { reused: status }
      }
      try {
        const owner = readJsonFile(ownerFile)
        const ownerPid =
          owner && typeof owner === "object" && Number.isInteger(owner.pid)
            ? owner.pid
            : null
        let ownerAlive = false
        if (ownerPid !== null && ownerPid > 0) {
          try {
            process.kill(ownerPid, 0)
            ownerAlive = true
          } catch (killErr) {
            ownerAlive = killErr?.code === "EPERM"
          }
        }
        const lockStat = fs.statSync(activationLockPath)
        const lockAgeMs = Date.now() - lockStat.mtimeMs
        if (
          (ownerPid !== null && !ownerAlive) ||
          (ownerPid === null && lockAgeMs > 10_000)
        ) {
          fs.rmSync(activationLockPath, { force: true, recursive: true })
          continue
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw new Error(
          "Timed out behind another native Gateway activation; no process was replaced.",
          { cause: error },
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  try {
    return await action()
  } finally {
    fs.rmSync(activationLockPath, { force: true, recursive: true })
  }
}

async function startGateway(argv) {
  const options = parseStartArgs(argv)
  const service = installedService()
  if (service && !options.foreground) {
    const current = compiledGatewayStatus()
    if (current?.status === "ready") {
      assertOwnedRegistration(current, "start")
      console.log(
        JSON.stringify(
          { status: "already_running", url: current.baseUrl },
          null,
          2,
        ),
      )
      return
    }
    await startInstalledService(service)
    await waitForCompiledGatewayStatus(options.timeoutMs)
    return
  }
  assertNativeLayout()
  const launch = () => {
    const current = compiledGatewayStatus()
    if (current?.status === "ready") {
      assertOwnedRegistration(current, "start")
      return { reused: current }
    }
    const result = spawnSync(gatewayExecutable, ["start", ...argv], {
      cwd: outerHome,
      env: compiledGatewayEnvironment(),
      stdio: "inherit",
    })
    if (result.error) throw result.error
    if (result.status !== 0) {
      throw new Error(`Compiled Gateway start exited ${result.status}.`)
    }
    return { reused: null }
  }
  const outcome = options.foreground
    ? launch()
    : await withActivationLock(launch, options.timeoutMs)
  if (outcome.reused) {
    console.log(
      JSON.stringify(
        { status: "already_running", url: outcome.reused.baseUrl },
        null,
        2,
      ),
    )
  }
}

async function printStatus(argv) {
  assertNativeLayout()
  const result = spawnSync(gatewayExecutable, ["status", ...argv], {
    cwd: outerHome,
    env: compiledGatewayEnvironment(),
    stdio: "inherit",
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Compiled Gateway status exited ${result.status}.`)
  }
}

async function stopGateway(argv = []) {
  assertOwnedRegistration(compiledGatewayStatus(), "stop")
  const service = installedService()
  if (service) {
    await stopInstalledService(service)
    return
  }
  assertNativeLayout()
  const result = spawnSync(gatewayExecutable, ["stop", ...argv], {
    cwd: outerHome,
    env: compiledGatewayEnvironment(),
    stdio: "inherit",
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Compiled Gateway stop exited ${result.status}.`)
  }
}

async function printLogs(argv) {
  const options = parseLogsArgs(argv)
  const service = installedService()
  if (service?.manager === "systemd" && !options.pathOnly) {
    await runServiceCommand("journalctl", [
      "--user",
      "-u",
      service.systemdUnit,
      "-n",
      String(Math.trunc(options.tail)),
      "--no-pager",
    ])
    return
  }
  assertNativeLayout()
  const result = spawnSync(gatewayExecutable, ["logs", ...argv], {
    cwd: outerHome,
    env: compiledGatewayEnvironment(),
    stdio: "inherit",
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Compiled Gateway logs exited ${result.status}.`)
  }
}

function compiledGatewayStatus() {
  const contract = assertNativeLayout()
  const result = spawnSync(gatewayExecutable, ["status", "--json"], {
    cwd: outerHome,
    encoding: "utf8",
    env: compiledGatewayEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `Compiled Gateway status refused the active registration: ${
        result.stderr.trim() || `exit ${result.status}`
      }`,
    )
  }
  try {
    const status = JSON.parse(result.stdout)
    if (
      !status ||
      !Schema.is(Schema.Record(Schema.String, Schema.Unknown))(status)
    ) {
      throw new Error("status result is not an object")
    }
    if (status.status === "stopped") return null
    if (
      (status.status !== "starting" && status.status !== "ready") ||
      !Schema.is(Schema.String)(status.url)
    ) {
      throw new Error("status result has no admitted readiness or URL")
    }
    const url = new URL(status.url)
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("status URL is not HTTP(S)")
    }
    if (status.status === "ready") {
      const expected = contract.releaseIdentity
      const actual = status.identity
      if (
        !actual ||
        actual.releaseVersion !== expected.releaseVersion ||
        actual.sourceRevision !== expected.sourceRevision ||
        actual.gatewayContractVersion !== expected.gatewayContractVersion ||
        actual.executableSha256 !== expected.sha256
      ) {
        throw new Error(
          "status registration does not match the native release identity",
        )
      }
      if (
        !status.lifetime ||
        (status.lifetime.kind !== "foreground" &&
          status.lifetime.kind !== "service") ||
        (status.lifetime.relationship !== "owned" &&
          status.lifetime.relationship !== "foreign") ||
        !Schema.is(Schema.String)(status.lifetime.label)
      ) {
        throw new Error("status registration has no redacted lifetime")
      }
    }
    return {
      status: status.status,
      baseUrl: url.toString().replace(/\/$/, ""),
      identity: status.identity,
      instanceId: status.instanceId,
      generation: status.generation,
      lifetime: status.lifetime,
      host: url.hostname,
      port: normalizePort(
        url.port || (url.protocol === "https:" ? "443" : "80"),
      ),
      runtimeRoot: Schema.is(Schema.String)(status.runtimeRoot)
        ? path.resolve(status.runtimeRoot)
        : defaultRuntimeRoot,
    }
  } catch (error) {
    throw new Error(
      `Compiled Gateway status is malformed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    )
  }
}

function assertOwnedRegistration(status, operation) {
  if (status?.lifetime?.relationship === "foreign") {
    throw new Error(
      `Refusing to ${operation} foreign-managed Gateway ${status.instanceId ?? "registration"}; no process was replaced.`,
    )
  }
}

async function waitForCompiledGatewayStatus(timeoutMs = defaultBootTimeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const status = compiledGatewayStatus()
    if (status?.status === "ready" && (await readyStatus(status.baseUrl))) {
      return status
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error("Timed out waiting for the compiled Gateway registration.")
}

async function verifyEmbeddedWebShell(baseUrl) {
  const contract = assertNativeLayout()
  const response = await httpRequest({
    url: `${baseUrl}/`,
    timeoutMs: 2_000,
  })
  if (response.statusCode < 200 || response.statusCode > 299) {
    throw new Error(
      `Embedded browser shell request failed with HTTP ${response.statusCode}.`,
    )
  }
  const actualSha256 = `sha256:${sha256Buffer(Buffer.from(response.body))}`
  if (actualSha256 !== contract.entryDocumentSha256) {
    throw new Error(
      `Embedded browser shell digest mismatch: expected ${contract.entryDocumentSha256}, got ${actualSha256}.`,
    )
  }
}

async function openWeb(argv = []) {
  const options = parseStartArgs(argv)
  let status = compiledGatewayStatus()
  assertOwnedRegistration(status, "open")
  if (!status || status.status !== "ready") {
    await startGateway(argv)
    status = await waitForCompiledGatewayStatus(options.timeoutMs)
  }
  const baseUrl = status.baseUrl
  await verifyEmbeddedWebShell(baseUrl)
  console.log(baseUrl)
  if (process.env.OUTER_NATIVE_WEB_NO_OPEN === "1") return
  const command =
    process.platform === "darwin"
      ? ["open", [baseUrl]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", baseUrl]]
        : ["xdg-open", [baseUrl]]
  const child = spawn(command[0], command[1], {
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "desktop_opener",
        managedPlatform: process.env,
      }),
    ),
    detached: true,
    stdio: "ignore",
  })
  child.unref()
}

async function printConnectionHelpers() {
  const status = compiledGatewayStatus()
  if (!status || status.status !== "ready") {
    throw new Error("A compatible Gateway is not ready.")
  }
  const baseUrl = status.baseUrl
  const wsUrl = new URL("/gateway/v1/internal/runtime/command", baseUrl)
  wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:"
  wsUrl.searchParams.set("client", "web")
  const ready = await readyStatus(baseUrl)
  console.log(`Web URL: ${baseUrl}`)
  console.log(`Gateway ready: ${ready ? "yes" : "no"}`)
  console.log(
    `Agent runtime lease endpoint: ${baseUrl}/gateway/v1/internal/users/me/runtime/lease`,
  )
  console.log(`Runtime command socket: ${wsUrl.toString()}`)
  console.log(
    `MCP capabilities endpoint: ${baseUrl}/gateway/v1/internal/mcp/capabilities`,
  )
  console.log("Authenticated internal endpoints require an Outer user token.")
}

async function main(argv) {
  const command = argv[0]
  if (
    !command ||
    command === "help" ||
    command === "--help" ||
    command === "-h"
  ) {
    printHelp()
    return
  }
  if (command === "--version" || command === "version") {
    process.stdout.write(readText(versionPath))
    return
  }
  if (command === "--manifest" || command === "manifest") {
    process.stdout.write(readText(manifestPath))
    return
  }
  switch (command) {
    case "install":
      await installService(argv.slice(1))
      return
    case "uninstall":
      await uninstallService(argv.slice(1))
      return
    case "update":
      await updateGateway(argv.slice(1))
      return
    case "serve": {
      await startGateway(["--foreground", ...argv.slice(1)])
      return
    }
    case "start":
      await startGateway(argv.slice(1))
      return
    case "status":
      await printStatus(argv.slice(1))
      return
    case "stop":
      await stopGateway(argv.slice(1))
      return
    case "logs":
      await printLogs(argv.slice(1))
      return
    case "web":
      await openWeb(argv.slice(1))
      return
    case "connections":
    case "connect":
    case "agent":
    case "mcp":
      await printConnectionHelpers()
      return
    default:
      throw new Error(`Unknown command: ${command}`)
  }
}

export {
  assertNativeLayoutAt,
  parseUpdateArgs,
  parseServiceArgs,
  renderLaunchdAgent,
  renderSystemdUserService,
  servicePaths,
}

function isDirectExecution() {
  const entrypoint = process.argv[1]
  return (
    typeof entrypoint === "string" &&
    import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  )
}

if (isDirectExecution()) {
  main(process.argv.slice(2)).catch((error) => {
    fail(error instanceof Error ? error.message : String(error))
  })
}
