import { SpaceThreadLiveSignalSchema } from "@outer/client/space-thread-data"
import { Schema } from "effect"

export const ClientSpaceThreadLiveIpc = Object.freeze({
  command: "outer:client-space:live",
  signal: "outer:client-space:live-signal",
})

const WatchIdSchema = Schema.NonEmptyString

export const ClientSpaceThreadLiveCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("open"), watchId: WatchIdSchema }),
  Schema.Struct({
    kind: Schema.Literal("watch"),
    watchId: WatchIdSchema,
    spaces: Schema.Array(Schema.NonEmptyString),
  }),
  Schema.Struct({ kind: Schema.Literal("close"), watchId: WatchIdSchema }),
])
export type ClientSpaceThreadLiveCommand =
  typeof ClientSpaceThreadLiveCommandSchema.Type

export const ClientSpaceThreadLiveMessageSchema = Schema.Struct({
  watchId: WatchIdSchema,
  signal: SpaceThreadLiveSignalSchema,
})
export type ClientSpaceThreadLiveMessage =
  typeof ClientSpaceThreadLiveMessageSchema.Type
