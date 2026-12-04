import { Schema } from "effect"

export const SERVED_PORT_RESOLVE_PATH = "/gateway/v1/served-ports/resolve"
export const APP_SERVED_PORT_RESOLVE_PATH =
  "/gateway/v1/apps/served-ports/resolve"

const PortNumberSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 65535 }),
)

export const ServedPortRefSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  placeId: Schema.NonEmptyString,
  port: PortNumberSchema,
}).annotate({
  identifier: "ServedPortRef",
  description:
    "A port a Task opened in one of its places: the Task that runs the server, the place it runs in, and the port the server listens on there.",
})
export type ServedPortRef = typeof ServedPortRefSchema.Type

export const ServedPortViewSchema = Schema.Struct({
  state: Schema.Literals(["open", "closed"]),
  web: Schema.Boolean,
  listens: Schema.String,
  url: Schema.NullOr(Schema.String),
  address: Schema.NullOr(
    Schema.Struct({ host: Schema.String, port: PortNumberSchema }),
  ),
  reason: Schema.NullOr(Schema.String),
}).annotate({
  identifier: "ServedPortView",
  description:
    "What a served port is for the caller asking now: open or closed, whether it is a web page, the address to show, the address to open when it is a web page, the host and port to connect to when it is not, and why it is closed or cannot be reached from here.",
})
export type ServedPortView = typeof ServedPortViewSchema.Type
