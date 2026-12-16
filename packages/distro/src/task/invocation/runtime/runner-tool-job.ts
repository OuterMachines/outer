import { leadDigest } from "@outer/gate/contracts/lead"
import { McpToolCallResultSchema } from "@outer/gate/contracts/mcp"
import {
  type RunnerJobResult,
  type RunnerJobPayload,
} from "@outer/services/sandbox/runner"
import {
  TOOL_DISPATCH_PREFIX,
  toolCallIdSegment,
  toolCallRerunKey,
  type PublishedCallable,
} from "@outer/services/tool"
import { Effect, Schema } from "effect"
import type { McpToolCaller } from "#outer/apps/services/mcp-service"
import { heldProgram } from "#outer/task/invocation/runtime/program-resource-scope"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"

const refused = () =>
  new Error(
    "This tool needs an authorized Code Mode program with its original resource access.",
  )
const interrupted = () =>
  new Error(
    "No confirmed tool result was received. Check work() for the existing job before starting new work.",
  )

export function runnerToolJob(
  context: DistributionRunnerRpcHandlerContext,
  callable: PublishedCallable,
  submit: (
    request: RunnerJobPayload,
    signal: AbortSignal,
  ) => Promise<RunnerJobResult>,
): McpToolCaller {
  return (call) =>
    Effect.gen(function* () {
      const callId = call.toolCallId
      const publisher = callable.provenance.publisher
      if (
        !callId ||
        publisher.kind !== "dynamic_source" ||
        publisher.sourceKind !== "mcp_server" ||
        call.serverId !== publisher.sourceId ||
        call.toolName !== callable.name ||
        !context.live ||
        context.live.attempt.attemptId !== call.attempt.attemptId ||
        context.live.grant.grantId !== call.attempt.grantId
      )
        return yield* Effect.fail(refused())
      const segments = callId.split(":")
      if (
        segments.length !== 6 ||
        segments[0] !== TOOL_DISPATCH_PREFIX ||
        !/^runtime_\d+$/u.test(segments[4] ?? "") ||
        !/^\d+$/u.test(segments[5] ?? "")
      )
        return yield* Effect.fail(refused())
      const executions = Array.from(
        context.programScopes?.programs.keys() ?? [],
      ).filter(
        (id) =>
          toolCallIdSegment(id) === segments[3] && heldProgram(context, id),
      )
      const executionId = executions[0]
      const held = heldProgram(context, executionId)
      if (executions.length !== 1 || !executionId || !held)
        return yield* Effect.fail(refused())
      const invoke = (input: RunnerJobPayload["input"]) =>
        Effect.gen(function* () {
          const result = yield* Effect.tryPromise({
            try: (signal) =>
              submit(
                {
                  input,
                  executionId,
                  resourceScope: held.token,
                  callId: leadDigest(toolCallRerunKey(callId)),
                },
                signal,
              ),
            catch: interrupted,
          })
          if (!result.ok)
            return yield* Effect.fail(new Error(result.error.message))
          if (!("receiptId" in result)) return yield* Effect.fail(interrupted())
          return result
        })
      const args = yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
        call.arguments ?? {},
      ).pipe(Effect.mapError(refused))
      const submitted = yield* invoke({
        kind: "tool",
        callableAddress: callable.address,
        arguments: args,
      })
      const { receiptId } = submitted
      for (;;) {
        const status = yield* invoke({ kind: "wait", receiptId })
        if (status.receiptId !== receiptId)
          return yield* Effect.fail(interrupted())
        if (status.state === "admitted" || status.state === "running") continue
        const { toolResult: result, ...job } = status
        if (
          !result ||
          (status.state !== "completed" &&
            !(status.state === "failed" && result.isError))
        )
          return yield* Effect.fail(
            new Error(
              status.error?.message ??
                "Check the status of tool job " +
                  receiptId +
                  " before continuing.",
            ),
          )
        const answer = yield* Schema.decodeUnknownEffect(
          McpToolCallResultSchema,
        )({
          ...result,
          serverId: call.serverId,
          toolName: call.toolName,
        }).pipe(Effect.mapError(interrupted))
        return { ...answer, job }
      }
    })
}
