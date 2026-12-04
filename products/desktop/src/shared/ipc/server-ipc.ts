import { DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION } from "@outer/gate/contracts/desktop-startup-progress"
import { Schema } from "effect"

export type ServerProfileKind = "local" | "remote"

export const ServerIpc = {
  profilesChanged: "outer:server:profiles:changed",
  startupProgressChanged: "outer:server:startup-progress:changed",
  startupProgressGet: "outer:server:startup-progress:get",
} as const

const DesktopStartupProgressPhaseSchema = Schema.Literals([
  "launching_desktop",
  "checking_plugins",
  "plugins_current",
  "preparing_plugins",
  "preparing_plugin",
  "building_gateway",
  "preparing_product",
  "starting_gateway",
  "updating_plugins",
  "waiting_for_gateway",
  "warming_runtime",
  "ready",
  "error",
])

export type DesktopStartupProgressPhase =
  typeof DesktopStartupProgressPhaseSchema.Type

const DesktopStartupProgressCountSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const DesktopStartupProgressSchema = Schema.Struct({
  schemaVersion: Schema.Literal(DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION),
  runId: Schema.String,
  eventId: Schema.String,
  phase: DesktopStartupProgressPhaseSchema,
  occurredAt: Schema.String,
  current: Schema.optional(DesktopStartupProgressCountSchema),
  total: Schema.optional(DesktopStartupProgressCountSchema),
  pluginPackageName: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  recentPlugins: Schema.optional(Schema.Array(Schema.String)),
})

export type DesktopStartupProgress = typeof DesktopStartupProgressSchema.Type

export interface ServerStatus {
  url: string
  profileID: string
  profileKind: ServerProfileKind
  authToken: string | null
  authUserId: string | null
}

export type ServerState = "idle" | "starting" | "ready" | "error"

/** Custom server URL set by user preferences (null to use local server) */
export type CustomServerUrl = string | null

export interface ServerProfile {
  id: string
  name: string
  kind: ServerProfileKind
  url: string
  pinned: boolean
  deletable: boolean
  active: boolean
}

export interface CreateRemoteServerProfileInput {
  name?: string
  url: string
  token?: string
}

export interface UpdateRemoteServerProfileInput {
  id: string
  name?: string
  url?: string
  token?: string
}

export interface ActiveProfileAuthStateInput {
  token?: string | null
  userId?: string | null
}
