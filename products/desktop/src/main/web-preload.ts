import { DESKTOP_SHELL_BRIDGE_GLOBAL } from "@outer/client/desktop-shell-contract"
import { contextBridge, ipcRenderer } from "electron"
import { Effect } from "effect"
import {
  desktopBrowserPreviewBridge,
  desktopShellBridge,
} from "@main/desktop-shell-preload"
import { installStartupAppearance } from "@/shared/startup-appearance"
import {
  installStartupAccent,
  startupAccentChannel,
} from "@/shared/startup-accent"

const markDesktopShell = () => {
  const root = document.documentElement
  if (root === null) return false
  root.setAttribute("data-outer-platform", "desktop")
  root.setAttribute("data-outer-desktop-booting", "true")
  return true
}

if (!markDesktopShell()) {
  const observer = new MutationObserver(() => {
    if (markDesktopShell()) observer.disconnect()
  })
  observer.observe(document, { childList: true })
}

Effect.runSync(installStartupAppearance(process.argv, document))
Effect.runSync(
  installStartupAccent(process.argv, document, (accent) =>
    ipcRenderer.send(startupAccentChannel, accent),
  ),
)

contextBridge.exposeInMainWorld(DESKTOP_SHELL_BRIDGE_GLOBAL, {
  ...desktopShellBridge,
  browserPreview: desktopBrowserPreviewBridge,
})
