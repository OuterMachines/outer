import { Schema, type Types } from "effect"

import {
  OuterSpaceThreadSurfaceId,
  OuterSpaceThreadSurfaceInputSchema,
} from "#internal/space-thread-contract"
import {
  OuterAppearanceSettingsSurfaceId,
  OuterAppearanceSettingsSurfaceInputSchema,
} from "#internal/appearance-settings-contract"
import {
  OuterAppSettingsSurfaceId,
  OuterAppSettingsSurfaceInputSchema,
} from "#internal/app-settings-contract"
import {
  OuterPluginsSurfaceId,
  OuterPluginsSurfaceInputSchema,
} from "#internal/plugins-contract"
import {
  OuterComputersSurfaceId,
  OuterComputersSurfaceInputSchema,
} from "#internal/computers-contract"
import {
  OuterSpaceSettingsSurfaceId,
  OuterSpaceSettingsSurfaceInputSchema,
} from "#internal/space-settings-navigation"
import { SPACE_VIEW_PAGE_ID_PATTERN } from "@outer/gate/contracts/space-rules"

const appearanceSettingsInputEquivalent = Schema.toEquivalence(
  OuterAppearanceSettingsSurfaceInputSchema,
)
const decodeSpaceThreadInput = Schema.decodeUnknownSync(
  OuterSpaceThreadSurfaceInputSchema,
  { onExcessProperty: "error" },
)
const computersInputEquivalent = Schema.toEquivalence(
  OuterComputersSurfaceInputSchema,
)
const pluginsInputEquivalent = Schema.toEquivalence(
  OuterPluginsSurfaceInputSchema,
)
const appSettingsInputEquivalent = Schema.toEquivalence(
  OuterAppSettingsSurfaceInputSchema,
)
const decodeAppSettingsSection = Schema.decodeUnknownSync(
  OuterAppSettingsSurfaceInputSchema.fields.section,
)
const decodeSpaceSettingsInput = Schema.decodeUnknownSync(
  OuterSpaceSettingsSurfaceInputSchema,
  { onExcessProperty: "error" },
)
const spaceSettingsInputEquivalent = Schema.toEquivalence(
  OuterSpaceSettingsSurfaceInputSchema,
)
const spaceThreadInputEquivalent = Schema.toEquivalence(
  OuterSpaceThreadSurfaceInputSchema,
)

const decodeSegment = (segment: string): string | undefined => {
  try {
    const decoded = decodeURIComponent(segment)
    return decoded.length > 0 && !decoded.includes("/") ? decoded : undefined
  } catch {
    return undefined
  }
}

const parseSearch = (search: string): URLSearchParams | undefined => {
  try {
    if (search !== "" && !search.startsWith("?")) return undefined
    return new URLSearchParams(search)
  } catch {
    return undefined
  }
}

const hasOnly = (
  parameters: URLSearchParams,
  allowed: ReadonlySet<string>,
): boolean => [...parameters.keys()].every((key) => allowed.has(key))

const exactSearch = (
  parameters: URLSearchParams,
  allowed: ReadonlySet<string>,
  validate: (key: string, value: string) => boolean = () => true,
): boolean =>
  hasOnly(parameters, allowed) &&
  [...new Set(parameters.keys())].every(
    (key) => parameters.getAll(key).length === 1,
  ) &&
  [...parameters].every(([key, value]) => validate(key, value))

const appSettingsSections = new Set([
  "general",
  "voice",
  "agent-runtimes",
  "accounts",
  "computers",
  "settings",
  "providers",
  "usage",
  "vault",
  "budgets",
  "apps",
  "appearance",
  "keyboard",
  "developer",
  "updates",
  "data-retention",
  "servers",
  "fleet",
  "routing",
  "admin-settings",
])
const pluginDetailKinds = new Set([
  "contribution",
  "plugin",
  "skill",
  "tool",
  "space",
  "role",
])
const spaceSettingsSections = new Set([
  "general",
  "workspace",
  "folders",
  "instructions",
  "doctrine",
  "model",
  "retention",
  "services",
  "tools",
  "skills",
  "mcp-servers",
  "danger",
])

export const OuterClientInvalidRouteStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("invalid-route"),
  reason: Schema.Literals([
    "malformed-location",
    "invalid-route-input",
    "invalid-occurrence-state",
    "destination-not-installed",
    "unsupported-address",
    "retired-address",
  ]),
  redacted: Schema.Literal(true),
})

type OuterClientRouteDisposition =
  | Readonly<{
      _tag: "surface"
      definitionId: typeof OuterAppearanceSettingsSurfaceId
      definitionVersion: 1
      input: Schema.Schema.Type<
        typeof OuterAppearanceSettingsSurfaceInputSchema
      >
    }>
  | Readonly<{
      _tag: "surface"
      definitionId: typeof OuterSpaceThreadSurfaceId
      definitionVersion: 1
      input: Schema.Schema.Type<typeof OuterSpaceThreadSurfaceInputSchema>
    }>
  | Readonly<{
      _tag: "surface"
      definitionId: typeof OuterAppSettingsSurfaceId
      definitionVersion: 1
      input: Schema.Schema.Type<typeof OuterAppSettingsSurfaceInputSchema>
    }>
  | Readonly<{
      _tag: "surface"
      definitionId: typeof OuterPluginsSurfaceId
      definitionVersion: 1
      input: Schema.Schema.Type<typeof OuterPluginsSurfaceInputSchema>
    }>
  | Readonly<{
      _tag: "surface"
      definitionId: typeof OuterComputersSurfaceId
      definitionVersion: 1
      input: Schema.Schema.Type<typeof OuterComputersSurfaceInputSchema>
    }>
  | Readonly<{
      _tag: "surface"
      definitionId: typeof OuterSpaceSettingsSurfaceId
      definitionVersion: 1
      input: Schema.Schema.Type<typeof OuterSpaceSettingsSurfaceInputSchema>
    }>
  | Readonly<{
      _tag: "redirect"
      pathname: "/tasks"
      search: ""
    }>
  | Readonly<{
      _tag: "shell"
      reason:
        | "destination-not-installed"
        | "retired-address"
        | "invalid-route-input"
    }>

export const haveEquivalentOuterClientRouteIdentity = (
  left: OuterClientRouteDisposition,
  right: OuterClientRouteDisposition,
): boolean =>
  left._tag === "surface" &&
  right._tag === "surface" &&
  left.definitionId === right.definitionId &&
  (left.definitionId === OuterAppearanceSettingsSurfaceId &&
  right.definitionId === OuterAppearanceSettingsSurfaceId
    ? appearanceSettingsInputEquivalent(left.input, right.input)
    : left.definitionId === OuterSpaceThreadSurfaceId &&
        right.definitionId === OuterSpaceThreadSurfaceId
      ? spaceThreadInputEquivalent(left.input, right.input)
      : left.definitionId === OuterAppSettingsSurfaceId &&
          right.definitionId === OuterAppSettingsSurfaceId
        ? appSettingsInputEquivalent(left.input, right.input)
        : left.definitionId === OuterPluginsSurfaceId &&
            right.definitionId === OuterPluginsSurfaceId
          ? pluginsInputEquivalent(left.input, right.input)
          : left.definitionId === OuterComputersSurfaceId &&
              right.definitionId === OuterComputersSurfaceId
            ? computersInputEquivalent(left.input, right.input)
            : left.definitionId === OuterSpaceSettingsSurfaceId &&
                right.definitionId === OuterSpaceSettingsSurfaceId
              ? spaceSettingsInputEquivalent(left.input, right.input)
              : false)

const shell = (
  reason: Extract<OuterClientRouteDisposition, { _tag: "shell" }>["reason"],
): OuterClientRouteDisposition => Object.freeze({ _tag: "shell", reason })

const computersInput = (
  computer: string | undefined,
  field: string | undefined,
): OuterClientRouteDisposition => {
  const input = { version: 1 }
  if (computer !== undefined) Object.assign(input, { computer })
  if (field !== undefined) Object.assign(input, { field })
  return Object.freeze({
    _tag: "surface",
    definitionId: OuterComputersSurfaceId,
    definitionVersion: 1,
    input: Schema.decodeUnknownSync(OuterComputersSurfaceInputSchema, {
      onExcessProperty: "error",
    })(input),
  })
}

const spaceThreadInput = (
  space: string,
  task?: string,
): OuterClientRouteDisposition => {
  try {
    return Object.freeze({
      _tag: "surface",
      definitionId: OuterSpaceThreadSurfaceId,
      definitionVersion: 1,
      input: decodeSpaceThreadInput({
        version: 1,
        space,
        ...(task === undefined ? {} : { task }),
      }),
    })
  } catch {
    return shell("invalid-route-input")
  }
}

export const resolveOuterClientWebDesktopRoute = (input: {
  readonly pathname: string
  readonly search: string
}): OuterClientRouteDisposition => {
  const parameters = parseSearch(input.search)
  if (parameters === undefined) return shell("invalid-route-input")

  if (input.pathname === "/") {
    return parameters.size === 0
      ? Object.freeze({ _tag: "redirect", pathname: "/tasks", search: "" })
      : shell("invalid-route-input")
  }
  if (input.pathname === "/tasks") {
    return parameters.size === 0
      ? shell("destination-not-installed")
      : shell("invalid-route-input")
  }

  const taskMatch = /^\/spaces\/([^/]+)\/tasks\/([^/]+)$/u.exec(input.pathname)
  if (taskMatch !== null) {
    if (parameters.size !== 0) return shell("invalid-route-input")
    const spaceSlug = decodeSegment(taskMatch[1] ?? "")
    const rootId = decodeSegment(taskMatch[2] ?? "")
    return spaceSlug === undefined || rootId === undefined
      ? shell("invalid-route-input")
      : spaceThreadInput(spaceSlug, rootId)
  }

  if (input.pathname === "/address-not-found") {
    return shell("invalid-route-input")
  }

  if (
    input.pathname === "/sharing" ||
    /^\/spaces\/[^/]+\/(?:composition|activity)$/u.test(input.pathname)
  ) {
    return shell("retired-address")
  }

  if (input.pathname === "/settings") {
    const valid = exactSearch(
      parameters,
      new Set(["section", "itemKind", "itemId", "field"]),
      (key, value) =>
        key === "section"
          ? appSettingsSections.has(value)
          : key === "itemKind"
            ? value === "app-connection" ||
              value === "computer" ||
              value === "agent"
            : value.length > 0,
    )
    if (!valid) return shell("invalid-route-input")
    // A field names a row to highlight; pages that have no rows ignore it.
    const field = parameters.get("field") ?? undefined
    if (parameters.get("section") === "appearance") {
      if (parameters.size !== (field === undefined ? 1 : 2)) {
        return shell("invalid-route-input")
      }
      return Object.freeze({
        _tag: "surface",
        definitionId: OuterAppearanceSettingsSurfaceId,
        definitionVersion: 1,
        input: Schema.decodeUnknownSync(
          OuterAppearanceSettingsSurfaceInputSchema,
          { onExcessProperty: "error" },
        )({ version: 1 }),
      })
    }
    // Computers is its own Surface, optionally opened on one computer.
    if (parameters.get("section") === "computers") {
      const itemKind = parameters.get("itemKind") ?? undefined
      const itemId = parameters.get("itemId") ?? undefined
      if (itemKind === undefined && itemId === undefined) {
        return computersInput(undefined, field)
      }
      return itemKind === "computer" && itemId !== undefined
        ? computersInput(itemId, field)
        : shell("destination-not-installed")
    }
    // Item deep links (app connections) have no destination yet; every other
    // section is a page of the app-settings Surface, General by default.
    const agent =
      parameters.get("section") === "agent-runtimes" &&
      parameters.get("itemKind") === "agent"
        ? (parameters.get("itemId") ?? undefined)
        : undefined
    if (
      agent === undefined &&
      (parameters.has("itemKind") || parameters.has("itemId"))
    ) {
      return shell("destination-not-installed")
    }
    const settingsInput: Types.Mutable<
      typeof OuterAppSettingsSurfaceInputSchema.Encoded
    > = {
      version: 1,
      section: decodeAppSettingsSection(parameters.get("section") ?? "general"),
    }
    if (field !== undefined) settingsInput.field = field
    if (agent !== undefined) settingsInput.agent = agent
    return Object.freeze({
      _tag: "surface",
      definitionId: OuterAppSettingsSurfaceId,
      definitionVersion: 1,
      input: Schema.decodeUnknownSync(OuterAppSettingsSurfaceInputSchema, {
        onExcessProperty: "error",
      })(settingsInput),
    })
  }

  if (input.pathname === "/plugins") {
    const valid = exactSearch(
      parameters,
      new Set([
        "section",
        "detailKind",
        "detailSource",
        "detailRepoId",
        "detailBundleId",
        "detailInstalledId",
        "marketplaceView",
      ]),
      (key, value) => {
        if (key === "section") return value === "plugins"
        if (key === "detailKind") return pluginDetailKinds.has(value)
        if (key === "detailSource") {
          return value === "available" || value === "installed"
        }
        if (key === "marketplaceView") return value === "repositories"
        return value.length > 0
      },
    )
    if (!valid) return shell("invalid-route-input")
    const marketplace =
      parameters.size === 0 ||
      (parameters.size === 1 && parameters.get("section") === "plugins")
    const installedDetail =
      parameters.size === 3 &&
      parameters.get("detailKind") === "plugin" &&
      parameters.get("detailSource") === "installed" &&
      parameters.has("detailInstalledId")
    if (marketplace || installedDetail) {
      return Object.freeze({
        _tag: "surface",
        definitionId: OuterPluginsSurfaceId,
        definitionVersion: 1,
        input: Schema.decodeUnknownSync(OuterPluginsSurfaceInputSchema, {
          onExcessProperty: "error",
        })({ version: 1 }),
      })
    }
    return shell("destination-not-installed")
  }

  const spaceMatch = /^\/spaces\/([^/]+)$/u.exec(input.pathname)
  if (spaceMatch !== null) {
    if (
      !exactSearch(
        parameters,
        new Set(["create", "attach", "view", "page"]),
        (key, value) =>
          key === "view"
            ? value.length > 0
            : key === "page"
              ? SPACE_VIEW_PAGE_ID_PATTERN.test(value)
              : value === "folder",
      ) ||
      (parameters.has("page") && !parameters.has("view"))
    )
      return shell("invalid-route-input")
    const spaceSlug = decodeSegment(spaceMatch[1] ?? "")
    return spaceSlug === undefined
      ? shell("invalid-route-input")
      : spaceThreadInput(spaceSlug)
  }

  if (/^\/spaces\/[^/]+\/tasks$/u.test(input.pathname)) {
    return parameters.size === 0
      ? shell("destination-not-installed")
      : shell("invalid-route-input")
  }

  const spaceSettingsMatch = /^\/spaces\/([^/]+)\/settings$/u.exec(
    input.pathname,
  )
  if (spaceSettingsMatch !== null) {
    const space = decodeSegment(spaceSettingsMatch[1] ?? "")
    const section = parameters.get("section") ?? "general"
    if (
      space === undefined ||
      !exactSearch(
        parameters,
        new Set(["section", "serviceId", "plugin"]),
        (key, value) =>
          key === "serviceId" || key === "plugin"
            ? value.length > 0
            : spaceSettingsSections.has(value) ||
              value === "agents" ||
              value === "places" ||
              value === "plugins" ||
              value === "usage",
      )
    )
      return shell("invalid-route-input")
    if (
      !["general", "agents", "places", "plugins", "usage"].includes(section) ||
      parameters.has("serviceId")
    )
      return shell("destination-not-installed")
    const plugin = parameters.get("plugin")
    if (plugin !== null && section !== "plugins")
      return shell("invalid-route-input")
    try {
      return Object.freeze({
        _tag: "surface",
        definitionId: OuterSpaceSettingsSurfaceId,
        definitionVersion: 1,
        input: decodeSpaceSettingsInput(
          plugin === null
            ? { version: 1, space, section }
            : { version: 1, space, section, plugin },
        ),
      })
    } catch {
      return shell("invalid-route-input")
    }
  }

  if (
    /^\/spaces\/[^/]+\/tasks\/[^/]+\/task\/[^/]+(?:\/(?:trace\/[^/]+|runs\/[^/]+))?$/u.test(
      input.pathname,
    )
  ) {
    const valid = input.pathname.includes("/trace/")
      ? exactSearch(
          parameters,
          new Set(["fromAttemptID"]),
          (_key, value) => value.length > 0,
        )
      : exactSearch(
          parameters,
          new Set(["pane", "output", "folder", "attempt"]),
          (key, value) =>
            key === "pane"
              ? new Set(["diff", "result", "properties"]).has(value)
              : value.length > 0,
        )
    return valid
      ? shell("destination-not-installed")
      : shell("invalid-route-input")
  }

  if (
    input.pathname === "/workflows" ||
    input.pathname === "/usage" ||
    /^\/spaces\/[^/]+\/(?:overview|task|services)$/u.test(input.pathname) ||
    /^\/spaces\/[^/]+\/workflows\/[^/]+\/authoring\/[^/]+\/tasks\/[^/]+\/task\/[^/]+(?:\/proposals\/[^/]+)?$/u.test(
      input.pathname,
    ) ||
    /^\/spaces\/[^/]+\/workflows\/[^/]+\/engines\/[^/]+\/runs\/[^/]+$/u.test(
      input.pathname,
    )
  ) {
    return parameters.size === 0
      ? shell("destination-not-installed")
      : shell("invalid-route-input")
  }

  return shell("invalid-route-input")
}
