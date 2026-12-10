import { Schema } from "effect"

import { Protocol } from "../protocol/index.js"

const PasswordSourceKindSchema = Schema.Literals([
  "login",
  "token",
  "aws_sigv4",
])

const PasswordSourceStatusKindSchema = Schema.Literals([
  "ready",
  "locked",
  "unavailable",
])

export const RuntimePasswordSourceStatusInputSchema = Schema.Struct({
  spaceId: Schema.optional(Schema.String),
})

export const RuntimePasswordSourceStatusResultSchema = Schema.Struct({
  status: PasswordSourceStatusKindSchema,
  writable: Schema.Boolean,
  vault: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
})

export const RuntimePasswordSourceListInputSchema = Schema.Struct({
  spaceId: Schema.optional(Schema.String),
})

export const RuntimePasswordSourceEntrySchema = Schema.Struct({
  externalId: Schema.String,
  site: Schema.String,
  username: Schema.String,
  kind: PasswordSourceKindSchema,
  fields: Schema.optional(Schema.Array(Schema.String)),
  vault: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
  methods: Schema.optional(Schema.Array(Schema.String)),
  requireApproval: Schema.optional(Schema.Literal(true)),
})

export const RuntimePasswordSourceListResultSchema = Schema.Struct({
  entries: Schema.Array(RuntimePasswordSourceEntrySchema),
})

export const RuntimePasswordSourceOpenInputSchema = Schema.Struct({
  externalId: Schema.String,
  fields: Schema.optional(Schema.Array(Schema.String)),
  spaceId: Schema.optional(Schema.String),
})

export const RuntimePasswordSourceOpenResultSchema = Schema.Struct({
  secret: Schema.String,
  fields: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  oneTimeCode: Schema.optional(Schema.String),
})

export const RuntimePasswordSourceSaveInputSchema = Schema.Struct({
  site: Schema.String,
  username: Schema.String,
  kind: PasswordSourceKindSchema,
  secret: Schema.String,
  fields: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  vault: Schema.optional(Schema.String),
  spaceId: Schema.optional(Schema.String),
})

export const RuntimePasswordSourceSaveResultSchema = Schema.Struct({
  externalId: Schema.String,
  site: Schema.String,
  username: Schema.String,
  kind: PasswordSourceKindSchema,
  fields: Schema.optional(Schema.Array(Schema.String)),
  vault: Schema.optional(Schema.String),
})

/**
 * The external password source capability protocol (`RuntimePasswordSourceService`).
 */
export const PasswordSourceProtocol = Protocol.make({
  id: "outer.password-source",
  version: "1.0.0",
  summary:
    "Supplies credentials from an external password manager into Outer's password vault.",
  operations: {
    status: {
      summary:
        "Check whether the external password source is unlocked and writable.",
      request: RuntimePasswordSourceStatusInputSchema,
      response: RuntimePasswordSourceStatusResultSchema,
    },
    list: {
      summary:
        "List credential metadata (never secret values) exposed to this Space.",
      request: RuntimePasswordSourceListInputSchema,
      response: RuntimePasswordSourceListResultSchema,
    },
    open: {
      summary: "Open one credential on demand for a single scoped use or fill.",
      request: RuntimePasswordSourceOpenInputSchema,
      response: RuntimePasswordSourceOpenResultSchema,
    },
    save: {
      summary:
        "Save a new or updated credential back into the external password manager.",
      request: RuntimePasswordSourceSaveInputSchema,
      response: RuntimePasswordSourceSaveResultSchema,
    },
  },
  authority: [],
})

export {
  RuntimePasswordSourceService,
  type RuntimePasswordSourceServiceApi,
} from "./service.js"
