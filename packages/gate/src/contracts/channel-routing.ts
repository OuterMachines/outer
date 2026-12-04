import { TargetShareSpaceRefSchema } from "#target-share-space-ref.js"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

export const ChannelProductOriginAnchorSchema = Schema.Struct({
  kind: Schema.Literal("product"),
})

export const ChannelSpaceOriginAnchorSchema = Schema.Struct({
  kind: Schema.Literal("space"),
  spaceRef: TargetShareSpaceRefSchema,
})

export const ChannelRootOriginAnchorSchema = Schema.Struct({
  kind: Schema.Literal("root"),
  rootRef: TaskRefSchema,
})

export const ChannelTaskOriginAnchorSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
})

export const ChannelOriginAnchorSchema = Schema.Union([
  ChannelProductOriginAnchorSchema,
  ChannelSpaceOriginAnchorSchema,
  ChannelRootOriginAnchorSchema,
  ChannelTaskOriginAnchorSchema,
])
export type ChannelOriginAnchor = Schema.Codec.Encoded<
  typeof ChannelOriginAnchorSchema
>
