import type { KeyboardShortcuts } from "@outer/client/keyboard-shortcuts-data"
import {
  commandKeymapForSafari,
  commandKeymapFromKeybindings,
  loadOuterClientSessionCatalog,
  makeOuterClientSessionCatalogStore,
  type OuterClientSessionCatalogStore,
} from "@outer/client/session-catalog"
import type { ClientGatewayFetch } from "@outer/client/gateway-request"
import { Effect } from "effect"

import { desktopShell } from "@/client-desktop-shell"

/**
 * Safari on a Mac, outside the desktop app: it keeps ⌘1–9 for its tabs and
 * bookmarks and never hands the page their keydown. Every other browser on
 * a Mac names itself after "Safari/" in its user agent.
 */
const inSafari = () => {
  const agent = globalThis.navigator.userAgent
  return (
    desktopShell() === undefined &&
    agent.includes("Mac") &&
    agent.includes("Safari/") &&
    !/(Chrome|Chromium|CriOS|FxiOS|EdgiOS|Edg|OPR|Firefox)\//.test(agent)
  )
}

const sessionCatalogStore = (): OuterClientSessionCatalogStore => {
  const store = makeOuterClientSessionCatalogStore()
  return {
    ...store,
    set: (next) =>
      store.set(
        inSafari()
          ? {
              ...next,
              commandKeymap: commandKeymapForSafari(next.commandKeymap),
            }
          : next,
      ),
  }
}

export const outerClientSessionCatalog = sessionCatalogStore()

export const shellPlatform = Effect.gen(function* () {
  const shell = desktopShell()
  if (shell !== undefined)
    return yield* Effect.tryPromise(() => shell.getPlatform()).pipe(
      Effect.orElseSucceed(() => "unknown"),
    )
  return globalThis.navigator.userAgent.includes("Mac") ? "darwin" : "other"
})

export const refreshOuterClientSessionCatalog = (request: ClientGatewayFetch) =>
  shellPlatform.pipe(
    Effect.flatMap((platform) =>
      loadOuterClientSessionCatalog({ request, platform }),
    ),
    Effect.tap((catalog) =>
      Effect.sync(() => outerClientSessionCatalog.set(catalog)),
    ),
    Effect.ignore,
  )

export const applyOuterClientKeyboardShortcuts = (
  shortcuts: KeyboardShortcuts,
) =>
  outerClientSessionCatalog.set({
    ...outerClientSessionCatalog.get(),
    commandKeymap: commandKeymapFromKeybindings(shortcuts),
  })
