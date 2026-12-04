import type { ResourceObserverPublisher } from "@outer/constellation"
import { Effect, Layer, Schema } from "effect"

import {
  type PluginsCatalog,
  type PluginsCatalogEncoded,
  PluginsCatalogSchema,
} from "#internal/plugins-contract"
import {
  OuterClientPlugins,
  type OuterClientPluginsService,
  pluginsUnavailable,
} from "#internal/plugins"

export const PluginsFixtureId = "plugins-catalog" as const

const decodeCatalog = Schema.decodeUnknownSync(PluginsCatalogSchema, {
  onExcessProperty: "error",
})
const encodeCatalog = Schema.encodeSync(PluginsCatalogSchema)

/** The mock's marketplace: three bands of four, four of them installed. */
export const PLUGINS_FIXTURE_CATALOG: PluginsCatalog = decodeCatalog({
  version: 1,
  installed: ["github", "linear", "browser", "files"],
  inSpaces: ["slack", "notion"],
  marketplaces: [
    {
      id: "outer",
      label: "Outer",
      address: "http://127.0.0.1:47100/plugins/marketplace.json",
      personal: false,
      lastReadAt: "2026-10-27T18:00:00.000Z",
      reachable: true,
      error: null,
    },
  ],
  categories: [
    { id: "all", label: "All" },
    { id: "featured", label: "Featured" },
    { id: "orchestration", label: "Orchestration" },
    { id: "canvas", label: "Canvas" },
    { id: "support", label: "Support" },
    { id: "data", label: "Data & analytics" },
    { id: "design", label: "Design" },
    { id: "documents", label: "Documents & files" },
    { id: "finance", label: "Finance & legal" },
    { id: "collaboration", label: "Collaboration" },
    { id: "infrastructure", label: "Infrastructure" },
    { id: "mcp", label: "MCP" },
    { id: "productivity", label: "Productivity" },
    { id: "research", label: "Research" },
  ],
  sections: [
    {
      id: "featured",
      label: "Featured",
      plugins: [
        {
          id: "gmail",
          role: "space",
          default: false,
          name: "Gmail",
          description: "Search, read, draft, and manage email.",
          monogram: "M",
          color: "coral",
          categories: ["featured", "collaboration", "productivity"],
          setup: {
            label: "Sign in to Google",
            description: null,
            state: "needed",
          },
        },
        {
          id: "google-calendar",
          role: "space",
          default: false,
          name: "Google Calendar",
          description: "Find events and schedule meetings.",
          monogram: "31",
          color: "sky",
          categories: ["featured", "productivity"],
        },
        {
          id: "google-drive",
          role: "space",
          default: false,
          name: "Google Drive",
          description: "Read, create, and share files.",
          monogram: "D",
          color: "moss",
          categories: ["featured", "documents"],
        },
        {
          id: "slack",
          role: "space",
          default: false,
          name: "Slack",
          description: "Follow conversations and send updates.",
          monogram: "#",
          color: "violet",
          categories: ["featured", "collaboration"],
        },
      ],
    },
    {
      id: "automation",
      label: "Automation & data",
      plugins: [
        {
          id: "github",
          role: "space",
          default: true,
          name: "GitHub",
          description: "Repositories, pull requests, and issues.",
          monogram: "GH",
          categories: ["orchestration", "infrastructure"],
        },
        {
          id: "linear",
          role: "space",
          default: false,
          name: "Linear",
          description: "Issues, projects, and team activity.",
          monogram: "L",
          color: "violet",
          categories: ["orchestration", "collaboration"],
          version: "1.4.0",
          update: { version: "1.5.0" },
        },
        {
          id: "postgres",
          role: "space",
          default: false,
          name: "Postgres",
          description: "Query approved databases securely.",
          monogram: "DB",
          color: "sky",
          categories: ["data", "infrastructure"],
        },
        {
          id: "webhooks",
          role: "space",
          default: false,
          name: "Webhooks",
          description: "Wake work from external events.",
          monogram: "↗",
          color: "amber",
          categories: ["orchestration", "infrastructure", "mcp"],
        },
      ],
    },
    {
      id: "productivity",
      label: "Productivity",
      plugins: [
        {
          id: "notion",
          role: "space",
          default: false,
          name: "Notion",
          description: "Pages, databases, and project notes.",
          monogram: "N",
          categories: ["productivity", "documents"],
        },
        {
          id: "browser",
          role: "space",
          default: true,
          name: "Browser",
          description: "Web pages, extraction, and navigation.",
          monogram: "◎",
          color: "sky",
          categories: ["productivity", "research"],
        },
        {
          id: "figma",
          role: "space",
          default: false,
          name: "Figma",
          description: "Designs, components, and UI context.",
          monogram: "F",
          color: "coral",
          categories: ["design", "productivity"],
        },
        {
          id: "files",
          role: "space",
          default: true,
          name: "Files",
          description: "Local files and workspace access.",
          monogram: "▱",
          color: "amber",
          categories: ["documents", "productivity"],
          update: { version: "2.1.0" },
        },
      ],
    },
  ],
})

/**
 * An in-memory plugin catalog: every observer receives it as its initial
 * publication, and each install republishes it live with the plugin added.
 */
export const makePluginsFixtureLayer = (
  initial: PluginsCatalog = PLUGINS_FIXTURE_CATALOG,
): Layer.Layer<OuterClientPlugins> =>
  Layer.sync(OuterClientPlugins, () => {
    let catalog = initial
    const subscribers = new Set<
      ResourceObserverPublisher<PluginsCatalogEncoded>
    >()
    const publishCatalog = () => {
      const encoded = encodeCatalog(catalog)
      return Effect.forEach(
        Array.from(subscribers),
        (subscriber) => subscriber.live(encoded),
        { discard: true },
      )
    }
    const service: OuterClientPluginsService = {
      settings: ({ pluginId, values }) =>
        Effect.suspend(() => {
          catalog = {
            ...catalog,
            sections: catalog.sections.map((section) => ({
              ...section,
              plugins: section.plugins.map((plugin) =>
                plugin.id === pluginId && plugin.settings !== undefined
                  ? {
                      ...plugin,
                      settings: plugin.settings.map((field) =>
                        values[field.key] === undefined
                          ? field
                          : field.sensitive
                            ? { ...field, saved: values[field.key] !== "" }
                            : { ...field, value: values[field.key] },
                      ),
                    }
                  : plugin,
              ),
            })),
          }
          return publishCatalog()
        }),
      link: () => Effect.void,
      grantPermissions: () => Effect.void,
      accounts: () =>
        Effect.succeed({ signIn: null, accounts: null, accountId: null }),
      setup: ({ pluginId }) =>
        Effect.suspend(() => {
          catalog = {
            ...catalog,
            sections: catalog.sections.map((section) => ({
              ...section,
              plugins: section.plugins.map((plugin) =>
                plugin.id === pluginId && plugin.setup !== undefined
                  ? { ...plugin, setup: { ...plugin.setup, state: "ready" } }
                  : plugin,
              ),
            })),
          }
          return publishCatalog()
        }),
      rollback: () => publishCatalog(),
      editCopy: () => publishCatalog(),
      uninstall: ({ pluginId }) =>
        Effect.suspend(() => {
          catalog = {
            ...catalog,
            installed: catalog.installed.filter((id) => id !== pluginId),
          }
          return publishCatalog()
        }),
      setEnabledInSpace: ({ pluginId }) =>
        Effect.suspend(() =>
          catalog.installed.includes(pluginId)
            ? Effect.void
            : Effect.fail(pluginsUnavailable("plugin-not-found")),
        ),
      folder: (command) =>
        Effect.suspend(() => {
          if (command.kind === "add_folder")
            catalog = {
              ...catalog,
              folders: [
                ...(catalog.folders ?? []),
                { id: command.path, path: command.path, error: null },
              ],
            }
          if (command.kind === "remove_folder")
            catalog = {
              ...catalog,
              folders: catalog.folders?.filter(
                (folder) => folder.id !== command.id,
              ),
            }
          return publishCatalog()
        }),
      update: ({ pluginId }) =>
        Effect.suspend(() => {
          catalog = {
            ...catalog,
            sections: catalog.sections.map((section) => ({
              ...section,
              plugins: section.plugins.map((plugin) => {
                if (
                  plugin.update === undefined ||
                  (pluginId !== undefined && plugin.id !== pluginId)
                )
                  return plugin
                const { update, ...updated } = plugin
                return update.version === undefined
                  ? updated
                  : { ...updated, version: update.version }
              }),
            })),
          }
          return publishCatalog()
        }),
      marketplace: (command) =>
        Effect.suspend(() => {
          if (command.kind === "add_marketplace")
            catalog = {
              ...catalog,
              marketplaces: [
                ...(catalog.marketplaces ?? []),
                {
                  id: `personal-${command.address}`,
                  label: command.address,
                  address: command.address,
                  personal: true,
                  lastReadAt: new Date().toISOString(),
                  reachable: true,
                  error: null,
                },
              ],
            }
          else
            catalog = {
              ...catalog,
              marketplaces: catalog.marketplaces?.filter(
                (marketplace) => marketplace.id !== command.id,
              ),
            }
          return publishCatalog()
        }),
      refreshMarketplaces: () =>
        Effect.suspend(() => {
          catalog = {
            ...catalog,
            marketplaces: catalog.marketplaces?.map((marketplace) => ({
              ...marketplace,
              lastReadAt: new Date().toISOString(),
              reachable: true,
              error: null,
            })),
          }
          return publishCatalog()
        }),
      observe: ({ publish }) =>
        Effect.gen(function* () {
          yield* publish.initial(encodeCatalog(catalog))
          yield* publish.drain
          subscribers.add(publish)
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              subscribers.delete(publish)
            }),
          )
          yield* Effect.never
        }),
      install: ({ pluginId }) =>
        Effect.suspend(() => {
          const known = catalog.sections.some((section) =>
            section.plugins.some((plugin) => plugin.id === pluginId),
          )
          if (!known) return Effect.fail(pluginsUnavailable("plugin-not-found"))
          if (catalog.installed.includes(pluginId)) return Effect.void
          catalog = { ...catalog, installed: [...catalog.installed, pluginId] }
          return publishCatalog()
        }),
    }
    return service
  })
