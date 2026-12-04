import { OuterClientRouteDirectiveSchema } from "@outer/client/router-host"
import { Schema } from "effect"

export const DesktopClientRouteDirectiveSnapshotSchema =
  OuterClientRouteDirectiveSchema

export const DesktopClientRouteDirectiveInstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  installed: Schema.Literal(true),
})

export const ClientRouteDirectiveIpc = Object.freeze({
  snapshot: "outer:client-route-directive:snapshot",
  changed: "outer:client-route-directive:changed",
  installed: "outer:client-route-directive:installed",
})
