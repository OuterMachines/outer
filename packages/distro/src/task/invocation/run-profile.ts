import type {
  AttemptProviderRef,
  ResolvedAttemptStartInput,
} from "@outer/gate/contracts/invocation"
import {
  type TaskAttemptDisplay,
  TaskAttemptDisplaySchema,
  type TaskAttemptDisplaySource,
  type TaskAttemptMetrics,
  TaskAttemptMetricsSchema,
} from "@outer/gate/contracts/task"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"

const decodeDisplay = Schema.decodeUnknownSync(TaskAttemptDisplaySchema)
const decodeMetrics = Schema.decodeUnknownSync(TaskAttemptMetricsSchema)
const decodeStringOption = Schema.decodeUnknownOption(Schema.String)

function stringField(
  record: ResolvedAttemptStartInput["input"],
  key: string,
): string | undefined {
  return Option.getOrUndefined(decodeStringOption(record[key]))
}

function humanizeIdentifier(value: string) {
  return value
    .split(/[:._/-]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ")
}

function providerLabel(provider: AttemptProviderRef) {
  return `${provider.kind}:${provider.providerId}`
}

function sourceForProvider(
  provider: AttemptProviderRef,
): TaskAttemptDisplaySource {
  switch (provider.kind) {
    case "tool":
      return "tool_call"
    default:
      return "host"
  }
}

function displayFromStart(
  input: ResolvedAttemptStartInput,
): TaskAttemptDisplay {
  if (input.display) return decodeDisplay(input.display)

  const toolCallName = stringField(input.input, "toolCallName")
  if (input.provider.kind === "tool" && toolCallName) {
    return decodeDisplay({
      label: toolCallName,
      groupId: "tools",
      groupLabel: "Tools",
      detail: providerLabel(input.provider),
      source: "tool_call",
    })
  }

  const label = providerLabel(input.provider)
  return decodeDisplay({
    label,
    groupId: input.provider.kind,
    groupLabel: humanizeIdentifier(input.provider.kind),
    detail: input.provider.providerId,
    source: sourceForProvider(input.provider),
  })
}

function durationMs(input: {
  readonly startedAt: string
  readonly completedAt: string
}): number {
  const started = Date.parse(input.startedAt)
  const completed = Date.parse(input.completedAt)
  if (!Number.isFinite(started) || !Number.isFinite(completed)) return 0
  return Math.max(0, completed - started)
}

function emptyMetrics(input: { readonly startedAt: string }) {
  return decodeMetrics({
    model: {
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    },
    tools: {
      requested: 0,
      completed: 0,
      failed: 0,
      syncKernel: 0,
      batchedRuntime: 0,
    },
    time: {
      startedAt: input.startedAt,
      completedAt: null,
      durationMs: null,
    },
  })
}

function completeMetrics(input: {
  readonly metrics: TaskAttemptMetrics
  readonly completedAt: string
}) {
  return decodeMetrics({
    ...input.metrics,
    time: {
      ...input.metrics.time,
      completedAt: input.completedAt,
      durationMs: durationMs({
        startedAt: input.metrics.time.startedAt,
        completedAt: input.completedAt,
      }),
    },
  })
}

export type TaskAttemptRunProfileServiceApi = {
  readonly displayFromStart: (
    input: ResolvedAttemptStartInput,
  ) => Effect.Effect<TaskAttemptDisplay>
  readonly emptyMetrics: (input: {
    readonly startedAt: string
  }) => Effect.Effect<TaskAttemptMetrics>
  readonly completeMetrics: (input: {
    readonly metrics: TaskAttemptMetrics
    readonly completedAt: string
  }) => Effect.Effect<TaskAttemptMetrics>
}

export class TaskAttemptRunProfileService extends EffectContext.Service<
  TaskAttemptRunProfileService,
  TaskAttemptRunProfileServiceApi
>()("@outer/distro/TaskAttemptRunProfileService") {}

export const taskAttemptRunProfileServiceLayer = Layer.succeed(
  TaskAttemptRunProfileService,
  TaskAttemptRunProfileService.of({
    displayFromStart: (input) => Effect.sync(() => displayFromStart(input)),
    emptyMetrics: (input) => Effect.sync(() => emptyMetrics(input)),
    completeMetrics: (input) => Effect.sync(() => completeMetrics(input)),
  }),
)
