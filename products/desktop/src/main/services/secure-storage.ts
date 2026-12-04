import type { CommandLine } from "electron"
import { Effect } from "effect"

export const configureDesktopSecureStorage = (options: {
  readonly platform: NodeJS.Platform
  readonly environment: NodeJS.ProcessEnv
  readonly commandLine: Pick<CommandLine, "hasSwitch" | "appendSwitch">
}) =>
  Effect.sync(() => {
    if (
      options.platform !== "linux" ||
      options.commandLine.hasSwitch("password-store")
    )
      return

    const desktops = [
      options.environment.XDG_CURRENT_DESKTOP,
      options.environment.DESKTOP_SESSION,
    ]
      .join(":")
      .toLowerCase()
      .split(/[:/\s-]+/)
    if (
      desktops.some((desktop) => desktop === "kde" || desktop === "plasma") ||
      options.environment.KDE_FULL_SESSION === "true" ||
      options.environment.KDE_SESSION_VERSION
    )
      return

    options.commandLine.appendSwitch("password-store", "gnome-libsecret")
  })
