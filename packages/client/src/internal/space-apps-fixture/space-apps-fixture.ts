import { Effect } from "effect"
import type { SpaceThreadApp } from "#internal/space-thread-contract"
import {
  type OuterClientSpaceThreadService,
  spaceThreadUnavailable,
} from "#internal/space-thread"

const SPACE_DOCUMENTS_APP_ID = "documents"

const gitImage = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#ffffff"/><svg viewBox="0 0 24 24" x="16" y="16" width="96" height="96" fill="#F05032"><path d="M13.09 23.549a1.54 1.54 0 0 1-2.18 0L.451 13.089a1.54 1.54 0 0 1 0-2.179l7.191-7.19 2.733 2.733a1.85 1.85 0 0 0 .964 2.326v6.66a1.849 1.849 0 1 0 1.54 0V8.957l2.508 2.508a1.85 1.85 0 1 0 1.09-1.09l-2.634-2.634a1.85 1.85 0 0 0-2.378-2.377L8.73 2.63 10.91.451a1.54 1.54 0 0 1 2.179 0l10.459 10.46a1.54 1.54 0 0 1 0 2.179z"/></svg></svg>',
)}`

const catalog: ReadonlyArray<SpaceThreadApp> = [
  {
    id: "auto-approve",
    name: "Auto Approve",
    description:
      "Reviews each request before it reaches you and answers only what its author clearly asked for.",
    default: true,
    enabled: true,
  },
  {
    id: "browser",
    name: "Browser",
    description: "Lets agents open and read web pages.",
    default: false,
    enabled: true,
  },
  {
    id: "cron",
    name: "Cron",
    description: "Runs routines on a schedule.",
    default: true,
    enabled: true,
  },
  {
    id: "discord",
    name: "Discord",
    description: "Talk to this space from a Discord channel.",
    default: false,
    enabled: false,
  },
  {
    id: SPACE_DOCUMENTS_APP_ID,
    name: "Documents",
    description: "Shared notes the space keeps in .outer/documents.",
    default: true,
    enabled: true,
  },
  {
    id: "git",
    name: "Git",
    description: "Clone, branch and commit in the space's repositories.",
    image: gitImage,
    default: false,
    enabled: true,
  },
  {
    id: "memory",
    name: "Memory",
    description: "Remembers what matters across conversations.",
    default: true,
    enabled: true,
  },
  {
    id: "passwords",
    name: "Passwords",
    description: "Lets agents sign in with passwords you save.",
    default: false,
    enabled: false,
  },
  {
    id: "telegram",
    name: "Telegram",
    description: "Talk to this space from Telegram.",
    default: false,
    enabled: false,
  },
]

export const makeSpaceAppsFixture = (options?: {
  readonly onChange?: (space: string) => void
}): Pick<OuterClientSpaceThreadService, "apps" | "setAppEnabled"> & {
  readonly documentsEnabled: (space: string) => boolean
} => {
  const changed = new Map<string, Map<string, boolean>>()
  const appsOf = (space: string): ReadonlyArray<SpaceThreadApp> =>
    catalog.map((app) => ({
      ...app,
      enabled: changed.get(space)?.get(app.id) ?? app.enabled,
    }))
  return {
    documentsEnabled: (space) =>
      appsOf(space).some(
        (app) => app.id === SPACE_DOCUMENTS_APP_ID && app.enabled,
      ),
    apps: ({ space }) => Effect.sync(() => appsOf(space)),
    setAppEnabled: ({ space, pluginId, enabled }) =>
      Effect.gen(function* () {
        if (!catalog.some((app) => app.id === pluginId))
          return yield* Effect.fail(
            spaceThreadUnavailable("thread-unavailable"),
          )
        const choices = changed.get(space) ?? new Map<string, boolean>()
        choices.set(pluginId, enabled)
        changed.set(space, choices)
        options?.onChange?.(space)
        return appsOf(space)
      }),
  }
}
