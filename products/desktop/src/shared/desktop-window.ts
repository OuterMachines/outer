import { Match, Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))

const AppSettingsSectionSchema = Schema.Literals([
  "settings",
  "providers",
  "budgets",
  "apps",
  "appearance",
  "keyboard",
  "updates",
  "data-retention",
  "servers",
  "fleet",
  "routing",
  "admin-settings",
])

const AppSettingsItemKindSchema = Schema.Literals(["app-connection"])

const AppRouteSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("app-settings"),
    section: Schema.optional(AppSettingsSectionSchema),
    itemKind: Schema.optional(AppSettingsItemKindSchema),
    itemId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("space-home"),
    spaceSlug: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    kind: Schema.Literal("roots"),
  }),
  Schema.Struct({
    kind: Schema.Literal("space-task-detail"),
    spaceSlug: NonEmptyTrimmedString,
    taskId: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    kind: Schema.Literal("address-not-found"),
    address: NonEmptyTrimmedString,
    reason: Schema.optional(Schema.String),
  }),
])

const OpenAppRouteInputSchema = Schema.Struct({ route: AppRouteSchema })
export type AppRoute = typeof AppRouteSchema.Type
export type OpenAppRouteInput = typeof OpenAppRouteInputSchema.Type
export const decodeOpenAppRouteInput = Schema.decodeUnknownSync(
  OpenAppRouteInputSchema,
)

export function defaultAppRoute(): AppRoute {
  return { kind: "roots" }
}

function encodeRouteSegment(value: string): string {
  return encodeURIComponent(value.trim())
}

export function createAppRoutePath(route: AppRoute): string {
  return Match.value(route).pipe(
    Match.discriminatorsExhaustive("kind")({
      "app-settings": ({ section, itemKind, itemId }) => {
        const params = new URLSearchParams()
        if (section && section !== "settings") params.set("section", section)
        if (itemKind && itemId) {
          params.set("itemKind", itemKind)
          params.set("itemId", itemId)
        }
        const query = params.toString()
        return `/settings${query ? `?${query}` : ""}`
      },
      "space-home": ({ spaceSlug }) =>
        `/spaces/${encodeRouteSegment(spaceSlug)}`,
      roots: () => "/tasks",
      "space-task-detail": ({ spaceSlug, taskId }) =>
        `/spaces/${encodeRouteSegment(spaceSlug)}/tasks/${encodeRouteSegment(taskId)}`,
      "address-not-found": ({ address, reason }) => {
        const params = new URLSearchParams({ address })
        if (reason) params.set("reason", reason)
        return `/address-not-found?${params.toString()}`
      },
    }),
  )
}
