import * as NodePath from "@effect/platform-node/NodePath"
import { execFileSync, execFileText } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import type { CommandLine } from "electron"
import { type Cause, Effect, FileSystem, Option } from "effect"
import { Path } from "effect/Path"
import fs from "node:fs"
import {
  DESKTOP_BUNDLE_IDENTIFIER,
  DESKTOP_DEV_BUNDLE_IDENTIFIER,
  DESKTOP_DEV_PRODUCT_NAME,
  DESKTOP_PRODUCT_NAME,
} from "@main/services/branding"

const OUTER_URL_SCHEME = "outer"

const DEVICE_SCALE_SWITCH = "force-device-scale-factor"
const DEVICE_SCALE_FILE = "linux-device-scale-factor"
const WAYLAND_COLOR_MANAGER_FEATURE = "WaylandWpColorManagerV1"
const AFFECTED_HYPRLAND_RELEASES: ReadonlyMap<string, string> = new Map([
  ["0.48.0", "5ee35f914f921e5696030698e74fb5566a804768"],
  ["0.48.1", "29e2e59fdbab8ed2cc23a20e3c6043d5decb5cdc"],
  ["0.49.0", "9958d297641b5c84dcff93f9039d80a5ad37ab00"],
  ["0.50.0", "c4a4c341568944bd4fb9cd503558b2de602c0213"],
  ["0.50.1", "4e242d086e20b32951fdc0ebcbfb4d41b5be8dcc"],
])
const DESKTOP_EXEC_RESERVED = /[ \t\n"'\\><~|&;$*?#()`]/u
const FEATURE_NAME = /^\*?([^<:]+)/u
const COMMAND_TIMEOUT_MS = 5_000
const URL_HANDLER_ICON = "512x512.png"
const THEME_ICON = "256x256.png"

type LinuxCommandLine = Pick<
  CommandLine,
  "hasSwitch" | "getSwitchValue" | "appendSwitch"
>

type LinuxDesktopIdentity = {
  readonly applicationIdentifier: string
  readonly desktopEntryName: string
  readonly displayName: string
}

type LinuxDesktopLocations = {
  readonly applicationsDirectory: string
  readonly desktopEntryPath: string
  readonly urlHandlerIconPath: string
  readonly iconThemeRoot: string
  readonly deviceScalePath: string
}

type LinuxDesktopHost = {
  readonly packaged: boolean
  readonly environment: NodeJS.ProcessEnv
  readonly homePath: string
  readonly userDataPath: string
  readonly resourcesPath: string
  readonly executablePath: string
}

const linuxDesktopIdentity = (packaged: boolean): LinuxDesktopIdentity => {
  const applicationIdentifier = packaged
    ? DESKTOP_BUNDLE_IDENTIFIER
    : DESKTOP_DEV_BUNDLE_IDENTIFIER
  return {
    applicationIdentifier,
    desktopEntryName: `${applicationIdentifier}.desktop`,
    displayName: packaged ? DESKTOP_PRODUCT_NAME : DESKTOP_DEV_PRODUCT_NAME,
  }
}

const linuxDesktopLocations = (host: LinuxDesktopHost) =>
  Effect.runSync(
    Effect.gen(function* () {
      const path = yield* Path
      const identity = linuxDesktopIdentity(host.packaged)
      const configuredDataHome = host.environment.XDG_DATA_HOME?.trim()
      const dataHome =
        configuredDataHome && path.isAbsolute(configuredDataHome)
          ? configuredDataHome
          : path.join(host.homePath, ".local", "share")
      const applicationsDirectory = path.join(dataHome, "applications")
      return {
        applicationsDirectory,
        desktopEntryPath: path.join(
          applicationsDirectory,
          identity.desktopEntryName,
        ),
        urlHandlerIconPath: path.join(
          dataHome,
          "icons",
          `${identity.applicationIdentifier}.png`,
        ),
        iconThemeRoot: path.join(dataHome, "icons", "hicolor"),
        deviceScalePath: path.join(host.userDataPath, DEVICE_SCALE_FILE),
      } satisfies LinuxDesktopLocations
    }).pipe(Effect.provide(NodePath.layer)),
  )

const escapeDesktopString = (value: string) =>
  value
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")

const desktopExecArgument = (value: string) =>
  DESKTOP_EXEC_RESERVED.test(value)
    ? escapeDesktopString(
        `"${value
          .replaceAll("\\", "\\\\")
          .replaceAll("`", "\\`")
          .replaceAll("$", "\\$")
          .replaceAll('"', '\\"')
          .replaceAll("%", "%%")}"`,
      )
    : escapeDesktopString(value.replaceAll("%", "%%"))

const renderLinuxUrlHandlerEntry = (
  identity: LinuxDesktopIdentity,
  execTarget: string,
  iconPath: string,
) =>
  [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${escapeDesktopString(identity.displayName)}`,
    `Exec=${desktopExecArgument(execTarget)} %U`,
    `Icon=${escapeDesktopString(iconPath)}`,
    "Terminal=false",
    "NoDisplay=true",
    "StartupNotify=false",
    `MimeType=x-scheme-handler/${OUTER_URL_SCHEME};`,
    "",
  ].join("\n")

const linuxExecTarget = (host: LinuxDesktopHost) =>
  host.environment.APPIMAGE?.trim() || host.executablePath

const integrationEnvironment = (environment: NodeJS.ProcessEnv) =>
  makeHostProcessEnvironment({
    purpose: "desktop_integration",
    managedPlatform: environment,
  })

const switchValue = (commandLine: LinuxCommandLine, name: string) =>
  commandLine.hasSwitch(name)
    ? Option.some(commandLine.getSwitchValue(name).trim()).pipe(
        Option.filter((value) => value.length > 0),
      )
    : Option.none<string>()

const isPositiveScale = (value: string) =>
  value.trim().length > 0 && Number.isFinite(Number(value)) && Number(value) > 0

const readFileIfPresent = (filePath: string) =>
  Effect.try(() => fs.readFileSync(filePath)).pipe(Effect.option)

const writeFileWhenChanged = (filePath: string, contents: Buffer) =>
  Effect.gen(function* () {
    const current = yield* readFileIfPresent(filePath)
    if (Option.isSome(current) && current.value.equals(contents)) return false
    const path = yield* Path
    yield* Effect.try(() => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, contents, { mode: 0o644 })
    })
    return true
  })

const keepDeviceScale = (
  commandLine: LinuxCommandLine,
  locations: LinuxDesktopLocations,
) =>
  commandLine.hasSwitch(DEVICE_SCALE_SWITCH)
    ? Effect.gen(function* () {
        const requested = commandLine.getSwitchValue(DEVICE_SCALE_SWITCH)
        if (!isPositiveScale(requested)) return
        yield* writeFileWhenChanged(
          locations.deviceScalePath,
          Buffer.from(requested, "utf8"),
        )
      }).pipe(Effect.ignore)
    : readFileIfPresent(locations.deviceScalePath).pipe(
        Effect.map((contents) =>
          contents.pipe(
            Option.map((bytes) => bytes.toString("utf8").trim()),
            Option.filter(isPositiveScale),
          ),
        ),
        Effect.map(
          Option.map((scale) =>
            commandLine.appendSwitch(DEVICE_SCALE_SWITCH, scale),
          ),
        ),
      )

const featureNames = (value: string) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .flatMap((entry) => {
      const name = FEATURE_NAME.exec(entry)?.[1]
      return name === undefined ? [] : [name]
    })

const namesFeature = (value: Option.Option<string>) =>
  Option.exists(value, (features) =>
    featureNames(features).includes(WAYLAND_COLOR_MANAGER_FEATURE),
  )

const isHyprlandSession = (environment: NodeJS.ProcessEnv) =>
  (
    [environment.XDG_CURRENT_DESKTOP, environment.XDG_SESSION_DESKTOP]
      .map((value) => value?.trim() ?? "")
      .find((value) => value.length > 0) ?? ""
  )
    .split(":")
    .some((desktop) => desktop.trim().toLowerCase() === "hyprland")

const hyprlandField = (output: string, field: string) =>
  new RegExp(`"${field}"\\s*:\\s*"([^"]*)"`, "u").exec(output)?.[1]

const runsAffectedHyprlandRelease = (environment: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const env = yield* integrationEnvironment(environment)
    const output = yield* Effect.try(() =>
      execFileSync("hyprctl", ["version", "-j"], {
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1_000,
        maxBuffer: 64 * 1024,
      }),
    )
    const version = hyprlandField(output, "version")
    return (
      version !== undefined &&
      AFFECTED_HYPRLAND_RELEASES.get(version) ===
        hyprlandField(output, "commit") &&
      hyprlandField(output, "tag") === `v${version}` &&
      /"dirty"\s*:\s*false/u.test(output)
    )
  }).pipe(Effect.orElseSucceed(() => false))

const avoidHyprlandColorManagerCrash = (
  commandLine: LinuxCommandLine,
  environment: NodeJS.ProcessEnv,
) =>
  Effect.gen(function* () {
    const disabled = switchValue(commandLine, "disable-features")
    if (
      Option.getOrUndefined(switchValue(commandLine, "ozone-platform")) !==
        "wayland" ||
      !isHyprlandSession(environment) ||
      namesFeature(switchValue(commandLine, "enable-features")) ||
      namesFeature(disabled)
    )
      return
    if (!(yield* runsAffectedHyprlandRelease(environment))) return
    commandLine.appendSwitch(
      "disable-features",
      Option.match(disabled, {
        onNone: () => WAYLAND_COLOR_MANAGER_FEATURE,
        onSome: (features) => `${features},${WAYLAND_COLOR_MANAGER_FEATURE}`,
      }),
    )
  })

const writeUrlHandlerEntry = (
  host: LinuxDesktopHost,
  identity: LinuxDesktopIdentity,
  locations: LinuxDesktopLocations,
) =>
  Effect.gen(function* () {
    const path = yield* Path
    const icon = yield* readFileIfPresent(
      path.join(host.resourcesPath, "icons", URL_HANDLER_ICON),
    )
    if (Option.isSome(icon))
      yield* writeFileWhenChanged(locations.urlHandlerIconPath, icon.value)
    yield* writeFileWhenChanged(
      locations.desktopEntryPath,
      Buffer.from(
        renderLinuxUrlHandlerEntry(
          identity,
          linuxExecTarget(host),
          locations.urlHandlerIconPath,
        ),
        "utf8",
      ),
    )
  }).pipe(Effect.ignore)

export const configureLinuxDesktopStartup = (
  host: LinuxDesktopHost,
  commandLine: LinuxCommandLine,
) =>
  Effect.gen(function* () {
    const identity = linuxDesktopIdentity(host.packaged)
    const locations = linuxDesktopLocations(host)
    yield* keepDeviceScale(commandLine, locations)
    if (host.packaged) yield* writeUrlHandlerEntry(host, identity, locations)
    yield* avoidHyprlandColorManagerCrash(commandLine, host.environment)
  }).pipe(Effect.provide(NodePath.layer))

const runIntegrationCommand = (
  environment: NodeJS.ProcessEnv,
  command: string,
  args: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const env = yield* integrationEnvironment(environment)
    yield* Effect.tryPromise(() =>
      execFileText(command, args, { env, timeout: COMMAND_TIMEOUT_MS }),
    )
  })

const installThemeIcons = (
  host: LinuxDesktopHost,
  identity: LinuxDesktopIdentity,
  locations: LinuxDesktopLocations,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path
    const icon = yield* fileSystem.readFile(
      path.join(host.resourcesPath, "icons", THEME_ICON),
    )
    const appsDirectory = path.join(locations.iconThemeRoot, "256x256", "apps")
    const targets = [
      ...new Set([identity.displayName, identity.displayName.toLowerCase()]),
    ].map((name) => path.join(appsDirectory, `${name}.png`))
    let changed = false
    for (const target of targets) {
      const current = yield* fileSystem.readFile(target).pipe(Effect.option)
      if (
        Option.isSome(current) &&
        Buffer.from(current.value).equals(Buffer.from(icon))
      )
        continue
      yield* fileSystem.makeDirectory(appsDirectory, { recursive: true })
      yield* fileSystem.writeFile(target, icon, { mode: 0o644 })
      changed = true
    }
    const cachePath = path.join(locations.iconThemeRoot, "icon-theme.cache")
    const cache = yield* fileSystem.stat(cachePath).pipe(Effect.option)
    if (Option.isNone(cache)) return
    const cacheTime = Option.getOrUndefined(cache.value.mtime)?.getTime() ?? 0
    const newerIcons = yield* Effect.forEach(targets, (target) =>
      fileSystem.stat(target).pipe(
        Effect.map(
          (info) =>
            (Option.getOrUndefined(info.mtime)?.getTime() ?? 0) > cacheTime,
        ),
        Effect.orElseSucceed(() => false),
      ),
    )
    if (!changed && !newerIcons.includes(true)) return
    yield* runIntegrationCommand(host.environment, "gtk-update-icon-cache", [
      "-f",
      "-t",
      locations.iconThemeRoot,
    ])
  })

export const registerLinuxUrlHandler = (
  host: LinuxDesktopHost,
  warn: (step: string, cause: Cause.Cause<unknown>) => void,
) =>
  Effect.gen(function* () {
    const identity = linuxDesktopIdentity(host.packaged)
    const locations = linuxDesktopLocations(host)
    const attempt = <A, E, R>(step: string, effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tapCause((cause) => Effect.sync(() => warn(step, cause))),
        Effect.ignore,
      )
    yield* writeUrlHandlerEntry(host, identity, locations).pipe(
      Effect.provide(NodePath.layer),
    )
    yield* attempt(
      "install-theme-icons",
      installThemeIcons(host, identity, locations),
    )
    yield* attempt(
      "update-desktop-database",
      runIntegrationCommand(host.environment, "update-desktop-database", [
        locations.applicationsDirectory,
      ]),
    )
    yield* attempt(
      "set-default-handler",
      runIntegrationCommand(host.environment, "xdg-mime", [
        "default",
        identity.desktopEntryName,
        `x-scheme-handler/${OUTER_URL_SCHEME}`,
      ]),
    )
    return locations.desktopEntryPath
  })
