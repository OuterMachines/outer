import { TaskIdSchema } from "@outer/gate/contracts/task-refs"
import { Context as EffectContext, Schema } from "effect"
import {
  type GatewayRecord,
  type GatewayServiceEffect,
  GatewayPageRequestSchema,
} from "@outer/gate/contracts/common"

const RunThreadIdSchema = Schema.toEncoded(TaskIdSchema)
const OptionalThreadFilterFields = {
  threadId: Schema.optional(RunThreadIdSchema),
  sessionId: Schema.optional(Schema.Never),
}

export const RunListInputSchema = Schema.Struct({
  limit: Schema.optional(GatewayPageRequestSchema.fields.limit),
  cursor: Schema.optional(GatewayPageRequestSchema.fields.cursor),
  ...OptionalThreadFilterFields,
  status: Schema.optional(Schema.String),
})

export const RunEnqueueInputSchema = Schema.Struct({
  threadId: RunThreadIdSchema,
  sessionId: Schema.optional(Schema.Never),
  payload: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

export type RunListInput = Schema.Schema.Type<typeof RunListInputSchema>
export type RunEnqueueInput = Schema.Schema.Type<typeof RunEnqueueInputSchema>

export type GatewayRunLog = {
  readonly id: string
  readonly runId: string
  readonly threadId: string
  readonly level: "debug" | "info" | "warn" | "error"
  readonly message: string
  readonly createdAt: string
  readonly metadata: GatewayRecord | null
}

export type GatewayProcessorRun = {
  readonly runId: string
  readonly userId: string
  readonly threadId: string
  readonly spaceSlug: string
  readonly chatJid: string | null
  readonly status: "queued" | "running" | "ok" | "error" | "aborted"
  readonly startedAt: string
  readonly finishedAt: string | null
  readonly heartbeatAt: string | null
  readonly error: string | null
  readonly logs?: ReadonlyArray<GatewayRunLog>
}

export type RunListResult = {
  readonly runs: ReadonlyArray<GatewayProcessorRun>
}

export type RunResult = {
  readonly run: GatewayProcessorRun | null
}

export type RunEnqueueResult = {
  readonly queued: true
  readonly run: GatewayProcessorRun
}

export type RunAbortResult = {
  readonly runId: string
  readonly aborted: boolean
  readonly run?: GatewayProcessorRun
}

export type RunServiceApi = {
  readonly list: (input: RunListInput) => GatewayServiceEffect<RunListResult>
  readonly get: (runId: string) => GatewayServiceEffect<RunResult>
  readonly enqueue: (
    input: RunEnqueueInput,
  ) => GatewayServiceEffect<RunEnqueueResult>
  readonly abort: (runId: string) => GatewayServiceEffect<RunAbortResult>
}

export class RunService extends EffectContext.Service<
  RunService,
  RunServiceApi
>()("@outer/gate/RunService") {}
