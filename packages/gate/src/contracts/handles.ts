import { Schema } from "effect"

const Text = Schema.NonEmptyString
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const OUTER_VM_HANDLE_SERVER_ID = "outer:vm" as const
export const OUTER_PORT_HANDLE_SERVER_ID = "outer:port" as const
export const OUTER_JOB_HANDLE_SERVER_ID = "outer:job" as const

export const HANDLE_META = "outer/handle" as const

export const HandleScopeSchema = Schema.Literals(["place", "gateway"]).annotate(
  {
    identifier: "HandleScope",
    description:
      "Where a handle lives: place for a resource held inside one place or VM, gateway for a Space-scoped resource held on the Gateway and reachable from every place.",
  },
)
export type HandleScope = Schema.Schema.Type<typeof HandleScopeSchema>

export const HandleSharingSchema = Schema.Literals([
  "exclusive",
  "subtree",
  "space_person",
  "space",
]).annotate({
  identifier: "HandleSharing",
  description:
    "Which Tasks may attach to or address a handle: exclusive is only the creating Task, subtree is the creator and its descendants for the same person, space_person is any Task of the same person in the Space, and space is any Task in the Space.",
})
export type HandleSharing = Schema.Schema.Type<typeof HandleSharingSchema>

export const HandleInheritSchema = Schema.Literals([
  "none",
  "children",
]).annotate({
  identifier: "HandleInherit",
  description:
    "Whether child Tasks created under a holder inherit an attachment to this handle automatically.",
})
export type HandleInherit = Schema.Schema.Type<typeof HandleInheritSchema>

export const HandleReleaseOnSchema = Schema.Literals([
  "attempt_stop",
  "task_end",
]).annotate({
  identifier: "HandleReleaseOn",
  description:
    "When a Task's attachment to a handle is released: attempt_stop closes it when an Attempt is stopped or the Task ends, task_end keeps it across stops until the Task settles or is canceled.",
})
export type HandleReleaseOn = Schema.Schema.Type<typeof HandleReleaseOnSchema>

export const HandleDestroyWhenSchema = Schema.Literals([
  "owner_ended",
  "no_holders",
  "explicit",
]).annotate({
  identifier: "HandleDestroyWhen",
  description:
    "When the underlying handle ends: owner_ended when its creating Task ends, no_holders when its last attachment detaches, explicit only when closed directly or its plugin is retired.",
})
export type HandleDestroyWhen = Schema.Schema.Type<
  typeof HandleDestroyWhenSchema
>

export const HandleNotifyModeSchema = Schema.Literals([
  "trailer",
  "followUp",
  "steer",
  "interrupt",
]).annotate({
  identifier: "HandleNotifyMode",
  description:
    "How a handle owner may deliver an update to an attached Task: trailer appends a coalesced note to the next tool result without interrupting, followUp queues a coalesced next turn, steer delivers into a running Attempt or wakes an idle Task, and interrupt stops an in-flight command to deliver immediately.",
})
export type HandleNotifyMode = Schema.Schema.Type<typeof HandleNotifyModeSchema>

export const HandleNotifyFallbackSchema = Schema.Literals([
  "drop",
  "followUp",
]).annotate({
  identifier: "HandleNotifyFallback",
  description:
    "What happens to an unread trailer notification when a Task finishes its Attempt without making another tool call: drop discards it, followUp coalesces it into one follow-up turn before settlement.",
})
export type HandleNotifyFallback = Schema.Schema.Type<
  typeof HandleNotifyFallbackSchema
>

export const HandleObserveKindSchema = Schema.Literals([
  "files",
  "tool_calls",
]).annotate({
  identifier: "HandleObserveKind",
  description:
    "Passive non-blocking activity signals a handle owner receives for its attached Tasks.",
})
export type HandleObserveKind = Schema.Schema.Type<
  typeof HandleObserveKindSchema
>

export const HandleMetaActionSchema = Schema.Literals([
  "create",
  "attach",
  "detach",
  "close",
])
export type HandleMetaAction = Schema.Schema.Type<typeof HandleMetaActionSchema>

export const HandleRoleSchema = Schema.Literals([
  "owner",
  "member",
  "use",
  "claim",
])
export type HandleRole = Schema.Schema.Type<typeof HandleRoleSchema>

export const HandleDeclarationSchema = Schema.Struct({
  routing: Schema.optionalKey(Schema.Literal("origin")).annotate({
    description:
      "A replay-safe Gateway server can serve inherited attachments on their original computer for other Task holders.",
  }),
  kind: Schema.optional(Text),
  scope: Schema.optional(HandleScopeSchema),
  argument: Text,
  list: Schema.optional(Text),
  sharing: Schema.optional(HandleSharingSchema),
  inherit: Schema.optional(HandleInheritSchema),
  releaseOn: Schema.optional(HandleReleaseOnSchema),
  destroyWhen: Schema.optional(HandleDestroyWhenSchema),
  blocksSettle: Schema.optional(Schema.Boolean),
  notify: Schema.optional(Schema.Array(HandleNotifyModeSchema)),
  observe: Schema.optional(Schema.Array(HandleObserveKindSchema)),
  initialContext: Schema.optional(Schema.Boolean),
}).annotate({
  identifier: "HandleDeclaration",
  description:
    "A tool server's declaration of the durable handles it hands out and their routing, sharing, inheritance, lifecycle, observation, and notification facets.",
})
export type HandleDeclaration = Schema.Schema.Type<
  typeof HandleDeclarationSchema
>

export const HandleMetaSchema = Schema.Struct({
  action: Schema.optional(HandleMetaActionSchema),
  id: Text,
  kind: Schema.optional(Text),
  label: Schema.optional(Text),
  mode: Schema.optional(
    Text.annotate({
      description:
        "A word the server chooses for how the thing was made, which the Gateway records with the id and says beside it when the place cannot be asked.",
    }),
  ),
  inherit: Schema.optional(HandleInheritSchema),
  sharing: Schema.optional(HandleSharingSchema),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
}).annotate({
  identifier: "HandleMeta",
  description:
    "What a tool server puts in a tool result's _meta under outer/handle when a call creates, attaches, detaches, or closes a handle.",
})
export type HandleMeta = Schema.Schema.Type<typeof HandleMetaSchema>

export const TaskHandlesOverrideSchema = Schema.Struct({
  inherit: Schema.optional(Schema.Boolean).annotate({
    description:
      "false opts this Task out of inheriting its parent's inheritable handles automatically.",
  }),
  attach: Schema.optional(
    Schema.Array(Text).check(Schema.isMaxLength(32)),
  ).annotate({
    description:
      "Additional handle ids the creator holds or is authorized to share, attached to this Task on creation.",
  }),
  detach: Schema.optional(
    Schema.Array(Text).check(Schema.isMaxLength(32)),
  ).annotate({
    description: "Inherited handle ids to exclude from this Task.",
  }),
}).annotate({
  identifier: "TaskHandlesOverride",
  description:
    "Per-node handle inheritance and attachment overrides on create_task.",
})
export type TaskHandlesOverride = Schema.Schema.Type<
  typeof TaskHandlesOverrideSchema
>

export const TaskHandleSummarySchema = Schema.Struct({
  handleId: Text,
  kind: Text,
  serverId: Text,
  location: HandleScopeSchema,
  hostComputerId: Schema.optionalKey(Text),
  place: Schema.optional(Text),
  label: Schema.optional(Text),
  mode: Schema.optional(Text),
  role: HandleRoleSchema,
  inherit: HandleInheritSchema,
  blocksSettle: Schema.Boolean,
}).annotate({
  identifier: "TaskHandleSummary",
  description: "Summary of one live handle attached to a Task.",
})
export type TaskHandleSummary = Schema.Schema.Type<
  typeof TaskHandleSummarySchema
>

export const HANDLE_ATTACHED_MCP_METHOD = "outer/handle_attached" as const

export const HandleAttachedAskSchema = Schema.Struct({
  handleId: Text,
  taskId: Text,
  parentTaskId: Schema.optional(Text),
  spaceId: Text,
  title: Schema.optional(Text),
  goal: Schema.optional(Text),
  role: HandleRoleSchema,
  inherited: Schema.Boolean,
  call: Schema.optional(Text).annotate({
    description:
      "The id under which a server the Gateway runs itself may ask for its plugin's data, as this Task in its Space, until it answers.",
  }),
})
export type HandleAttachedAsk = Schema.Schema.Type<
  typeof HandleAttachedAskSchema
>

export const HANDLE_DETACHED_MCP_METHOD = "outer/handle_detached" as const

export const HandleDetachedReasonSchema = Schema.Literals([
  "settled",
  "canceled",
  "stopped",
  "explicit",
])
export type HandleDetachedReason = Schema.Schema.Type<
  typeof HandleDetachedReasonSchema
>

export const HandleDetachedAskSchema = Schema.Struct({
  handleId: Text,
  taskId: Text,
  reason: HandleDetachedReasonSchema,
  remainingHolders: Count,
  call: Schema.optional(Text).annotate({
    description:
      "The id under which a server the Gateway runs itself may ask for its plugin's data, as this Task in its Space, until it answers.",
  }),
})
export type HandleDetachedAsk = Schema.Schema.Type<
  typeof HandleDetachedAskSchema
>

export const HANDLE_CLOSED_MCP_METHOD = "outer/handle_closed" as const

export const HandleClosedAskSchema = Schema.Struct({
  handleId: Text,
  reason: Text,
  call: Schema.optional(Text).annotate({
    description:
      "The id under which a server the Gateway runs itself may ask for its plugin's data, as the Task that made the handle, in its Space, until it answers.",
  }),
})
export type HandleClosedAsk = Schema.Schema.Type<typeof HandleClosedAskSchema>

export const HANDLE_CONTEXT_MCP_METHOD = "outer/handle_context" as const

export const HandleContextAskSchema = Schema.Struct({
  handleId: Text,
  taskId: Text,
  attemptId: Text,
  turn: Count,
})
export type HandleContextAsk = Schema.Schema.Type<typeof HandleContextAskSchema>

export const HandleContextAnswerSchema = Schema.Struct({
  content: Schema.optional(Schema.String),
})
export type HandleContextAnswer = Schema.Schema.Type<
  typeof HandleContextAnswerSchema
>

export const HANDLE_FILES_MCP_METHOD = "outer/handle_files" as const

export const HandleFilesAskSchema = Schema.Struct({
  taskId: Text,
  handleId: Schema.optionalKey(Text),
  callId: Schema.optionalKey(Text),
  resources: Schema.Array(Text).check(Schema.isMaxLength(2048)),
  aliases: Schema.Array(Text).check(Schema.isMaxLength(64)),
})

export const HandleFileViewSchema = Schema.Struct({
  revision: Text,
  workspace: Text,
  folders: Schema.Array(
    Schema.Struct({
      resource: Text,
      alias: Text,
      mode: Schema.Literals(["volume", "versioned"]),
      folderId: Text,
      native: Schema.Boolean,
      primary: Schema.Boolean,
    }),
  ),
})

export type HandleFileView = typeof HandleFileViewSchema.Type

export const HandleFileIdentitySchema = Schema.Struct({
  resource: Text,
  path: Text,
})

export const HANDLE_ACTIVITY_MCP_METHOD =
  "notifications/outer/handle_activity" as const

export const HandleActivityNoticeSchema = Schema.Struct({
  handleId: Text,
  taskId: Text,
  kind: HandleObserveKindSchema,
  toolName: Schema.optional(Text),
  paths: Schema.optional(Schema.Array(Text)),
  files: Schema.optionalKey(Schema.Array(HandleFileIdentitySchema)),
  write: Schema.optional(Schema.Boolean),
})
export type HandleActivityNotice = Schema.Schema.Type<
  typeof HandleActivityNoticeSchema
>

export const HANDLE_NOTIFY_MCP_METHOD = "outer/handle_notify" as const

export const HandleNotifyAskSchema = Schema.Struct({
  handleId: Text,
  taskId: Text,
  mode: HandleNotifyModeSchema,
  eventId: Schema.optional(Text),
  grantRevision: Schema.optionalKey(Text),
  fallback: Schema.optional(HandleNotifyFallbackSchema),
  key: Schema.optional(Text),
  text: Text,
})
export type HandleNotifyAsk = Schema.Schema.Type<typeof HandleNotifyAskSchema>

export const HandleNotifyAnswerSchema = Schema.Struct({
  delivered: Schema.Boolean,
  reason: Schema.optional(Text),
})
export type HandleNotifyAnswer = Schema.Schema.Type<
  typeof HandleNotifyAnswerSchema
>

export const HANDLE_NOTIFY_CLEAR_MCP_METHOD =
  "outer/handle_notify_clear" as const

export const HandleNotifyClearAskSchema = Schema.Struct({
  handleId: Text,
  taskId: Text,
  key: Schema.optional(Text),
})
export type HandleNotifyClearAsk = Schema.Schema.Type<
  typeof HandleNotifyClearAskSchema
>

export const HandleNotifyClearAnswerSchema = Schema.Struct({
  cleared: Count,
})
export type HandleNotifyClearAnswer = Schema.Schema.Type<
  typeof HandleNotifyClearAnswerSchema
>

const target = {
  protocol: Schema.Literal(1),
  spaceId: Text,
  taskId: Text,
  hostComputerId: Text,
}
const endpoint = {
  serverId: Text,
  pluginId: Text,
  fingerprint: Text,
}
const bound = Schema.Struct({
  ...endpoint,
  handleId: Text,
  attachedAtMillis: Count,
})

export const GatewayHandleRequestSchema = Schema.Union([
  Schema.Struct({ ...target, kind: Schema.Literal("check"), digest: Text }),
  Schema.Struct({ ...target, kind: Schema.Literal("list") }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("select"),
    override: Schema.optionalKey(TaskHandlesOverrideSchema),
  }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("validate"),
    override: TaskHandlesOverrideSchema,
  }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("inherit"),
    childTaskId: Text,
    digest: Schema.optionalKey(Schema.NullOr(Text)),
    override: Schema.optionalKey(TaskHandlesOverrideSchema),
  }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("call"),
    ...endpoint,
    attemptId: Text,
    callId: Text,
    toolName: Text,
    args: Schema.JsonObject,
  }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("context"),
    attemptId: Text,
    turn: Count,
  }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("observe"),
    toolName: Text,
    input: Schema.JsonObject,
  }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("trailers"),
    operationId: Text,
  }),
  Schema.Struct({ ...target, kind: Schema.Literal("flush") }),
  Schema.Struct({ ...target, kind: Schema.Literal("settling") }),
  Schema.Struct({ ...target, kind: Schema.Literal("stop"), reason: Text }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("end"),
    reason: Schema.Literals(["settled", "canceled"]),
  }),
  Schema.Struct({
    ...target,
    kind: Schema.Literal("deliver"),
    serverId: Text,
    handleId: Text,
    key: Text,
    text: Text,
    mode: Schema.Literals(["followUp", "steer"]),
    holderVersion: Text,
  }),
])

export const GatewayHandleReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
  Schema.Struct({ kind: Schema.Literal("ok") }),
  Schema.Struct({
    kind: Schema.Literal("checked"),
    digest: Text,
    attachments: Schema.Array(bound),
  }),
  Schema.Struct({
    kind: Schema.Literal("selected"),
    digest: Schema.NullOr(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("listed"),
    handles: Schema.Array(TaskHandleSummarySchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("context"),
    content: Schema.optionalKey(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("trailers"),
    items: Schema.Array(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("result"),
    content: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optional(Schema.String),
        data: Schema.optional(Schema.String),
        mimeType: Schema.optional(Schema.String),
      }),
    ),
    structuredContent: Schema.optionalKey(Schema.JsonObject),
    isError: Schema.Boolean,
  }),
])

export type ResolvedHandleDefaults = {
  readonly kind: string
  readonly scope: HandleScope
  readonly argument: string
  readonly list: string | undefined
  readonly sharing: HandleSharing
  readonly inherit: HandleInherit
  readonly releaseOn: HandleReleaseOn
  readonly destroyWhen: HandleDestroyWhen
  readonly blocksSettle: boolean
  readonly notify: ReadonlyArray<HandleNotifyMode>
  readonly observe: ReadonlyArray<HandleObserveKind>
  readonly initialContext: boolean
}

export function resolveHandleDefaults(
  declaration: HandleDeclaration,
  input?: { readonly serverId?: string; readonly runsOnGateway?: boolean },
): ResolvedHandleDefaults {
  const scope: HandleScope =
    declaration.scope ?? (input?.runsOnGateway === true ? "gateway" : "place")
  return {
    kind:
      declaration.kind ?? declaration.argument ?? input?.serverId ?? "handle",
    scope,
    argument: declaration.argument,
    list: declaration.list,
    sharing: declaration.sharing ?? "exclusive",
    inherit: declaration.inherit ?? "none",
    releaseOn:
      declaration.releaseOn ??
      (scope === "gateway" ? "task_end" : "attempt_stop"),
    destroyWhen: declaration.destroyWhen ?? "owner_ended",
    blocksSettle: declaration.blocksSettle ?? false,
    notify: declaration.notify ?? [],
    observe: declaration.observe ?? [],
    initialContext: declaration.initialContext ?? false,
  }
}
