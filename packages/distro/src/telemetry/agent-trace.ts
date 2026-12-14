import { AgentTracer } from "@outer/gate-adapters/opentelemetry"
import type { ModelEgressCallReceipt } from "@outer/services/model"
import { Cause, Clock, Context, Effect, Exit, Option, Tracer } from "effect"
import type { HarnessToolCallSeen } from "#outer/task/invocation/scheduler-programs/conversation-evidence"
import type { AttemptProviderResult } from "#outer/task/invocation/scheduler-programs/provider-dispatch"

type AgentTurn = {
  readonly taskId: string
  readonly attemptId: string
  readonly agentId: string | undefined
  readonly name: string
}

export const traceAgentTurn =
  (turn: AgentTurn) =>
  <E, R>(run: Effect.Effect<AttemptProviderResult, E, R>) =>
    Effect.gen(function* () {
      const tracer = yield* AgentTracer
      if (tracer === Tracer.nativeTracer) return yield* run
      return yield* Effect.acquireUseRelease(
        Effect.makeSpan(`invoke_agent ${turn.name}`, {
          root: true,
          attributes: {
            "gen_ai.operation.name": "invoke_agent",
            "gen_ai.agent.name": turn.name,
            ...(turn.agentId ? { "gen_ai.agent.id": turn.agentId } : {}),
            "gen_ai.conversation.id": turn.taskId,
            "outer.task.id": turn.taskId,
            "outer.attempt.id": turn.attemptId,
          },
        }).pipe(Effect.withTracer(tracer)),
        (root) => Effect.withParentSpan(run, root),
        (root, exit) =>
          Effect.gen(function* () {
            const outcome = Exit.isSuccess(exit)
              ? (exit.value.terminalOutcome ?? exit.value.lifecycle)
              : Cause.hasInterruptsOnly(exit.cause)
                ? "canceled"
                : "failed"
            root.attribute("outer.attempt.outcome", outcome)
            finish(
              root,
              yield* Clock.currentTimeNanos,
              outcome === "failed" ? "agent_failed" : undefined,
            )
          }),
      )
    })

function finish(span: Tracer.Span, end: bigint, error: string | undefined) {
  if (error) span.attribute("error.type", error)
  span.end(end, error ? Exit.fail(error) : Exit.void)
}

function nanos(ms: number) {
  return BigInt(Math.trunc(ms)) * 1_000_000n
}

export const agentCalls = Effect.gen(function* () {
  const tracer = yield* AgentTracer
  if (tracer === Tracer.nativeTracer) return undefined
  const parent = yield* Effect.option(Effect.currentSpan)
  if (Option.isNone(parent) || !parent.value.sampled) return undefined
  const child = (
    operation: string,
    target: string,
    start: number,
    kind: Tracer.SpanKind,
  ) => {
    const span = tracer.span({
      name: `${operation} ${target}`,
      parent,
      annotations: Context.empty(),
      links: [],
      startTime: nanos(start),
      kind,
      root: false,
      sampled: true,
    })
    span.attribute("gen_ai.operation.name", operation)
    return span
  }
  return {
    model(call: ModelEgressCallReceipt, requested: string | undefined) {
      const model = call.servedModel ?? call.usage?.model
      const operation =
        call.operation === "completion"
          ? "chat"
          : call.operation === "embedding"
            ? "embeddings"
            : call.operation
      const start = Date.parse(call.openedAt)
      const span = child(
        operation,
        requested ?? model ?? call.routeRef.routeId,
        start,
        "client",
      )
      span.attribute("gen_ai.provider.name", call.routeRef.accessProviderId)
      if (requested) span.attribute("gen_ai.request.model", requested)
      if (model) span.attribute("gen_ai.response.model", model)
      if (call.status !== null)
        span.attribute("http.response.status_code", call.status)
      if (call.usage) {
        span.attribute("gen_ai.usage.input_tokens", call.usage.inputTokens)
        span.attribute("gen_ai.usage.output_tokens", call.usage.outputTokens)
        span.attribute(
          "gen_ai.usage.cache_read.input_tokens",
          call.usage.cacheReadTokens,
        )
        span.attribute(
          "gen_ai.usage.cache_creation.input_tokens",
          call.usage.cacheWriteTokens,
        )
        span.attribute(
          "gen_ai.usage.reasoning.output_tokens",
          call.usage.reasoningTokens,
        )
      }
      const error =
        call.outcome === "completed" || call.outcome === "usage_not_reported"
          ? undefined
          : call.outcome
      const end = Date.parse(call.usage?.observedAt ?? call.settledAt)
      finish(span, nanos(Math.max(start, end)), error)
    },
    tool(call: HarnessToolCallSeen) {
      const span = child("execute_tool", call.name, call.start, "internal")
      span.attribute("gen_ai.tool.name", call.name)
      span.attribute("gen_ai.tool.call.id", call.toolCallId)
      finish(
        span,
        nanos(Math.max(call.start, call.end)),
        call.failed ? "tool_failed" : undefined,
      )
    },
  }
})
